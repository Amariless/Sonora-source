// Prueba en Windows de las skins .wmz y sus protecciones, contra la app compilada con `--features prueba-skins` (las mismas barreras que la publicada, más dos interruptores para probarlas).
// Uso: node scripts/windows-skins/prueba.mjs <sonora.exe>. Escribe el resultado en la salida (y en el resumen de
// GitHub Actions). Las skins de la comunidad se bajan en el momento desde archive.org; no se guardan en el repo.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createSocket } from "node:dgram";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { writeSkins } from "./skins.mjs";

const EXE = process.argv[2];
const DIR = `${tmpdir().replaceAll("\\", "/")}/sonora-prueba`;
const PORT = 18765, DEBUG = 9333;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(DIR, { recursive: true });

const lines = [];
const failures = [];
function say(text) {
  lines.push(text);
  console.log(text);
}
function check(ok, text) {
  say(`${ok ? "OK " : "MAL"} ${text}`);
  if (!ok) failures.push(text);
}

// Todo lo que llegue aquí es una salida a la red.
let hits = [];
const server = createServer((req, res) => {
  hits.push(req.url);
  res.end("ok");
});
server.on("upgrade", (req, socket) => {
  hits.push(`ws ${req.url}`);
  socket.destroy();
});
server.listen(PORT, "127.0.0.1");
// Un puerto para la página y otro para la skin: STUN reintenta varios segundos y un paquete tardío de una no debe
// contarse como de la otra.
const udps = [[PORT, "página"], [PORT + 1, "skin"]].map(([port, from]) => {
  const udp = createSocket("udp4");
  udp.on("message", () => hits.push(`udp stun (${from})`));
  udp.bind(port, "127.0.0.1");
  return udp;
});

let app = null;
let output = [];
let started = 0;
async function launch(env = {}) {
  started = Date.now();
  output = [];
  app = spawn(EXE, [], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${DEBUG} --remote-allow-origins=*`, ...env } });
  for (const stream of [app.stdout, app.stderr]) stream.on("data", (d) => output.push(String(d)));
  const page = await connect();
  if (!(await page.until("!!document.querySelector('.app-shell') && !!window.__TAURI_INTERNALS__", 60000))) await report(page, "La interfaz no apareció en 60 s");
  return page;
}
async function quit() {
  try {
    execFileSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {}
  await sleep(2500);
}

/** Lo que hace falta para saber por qué la app no respondió: si murió, qué dijo y con qué argumentos nació el motor. */
function diagnose(seen) {
  const tried = (command) => {
    try {
      return execFileSync("powershell", ["-NoProfile", "-Command", command]).toString().trim() || "(nada)";
    } catch (e) {
      return `no se pudo leer: ${e.message}`;
    }
  };
  say(
    [
      "## La app no respondió",
      `Código de salida: ${app.exitCode ?? "sigue en marcha"}; señal: ${app.signalCode ?? "ninguna"}`,
      `Último listado del puerto ${DEBUG}: ${seen || "sin respuesta"}`,
      "### Salida y errores de la app",
      "```",
      output.join("").slice(-6000) || "(vacía)",
      "```",
      "### Procesos",
      "```",
      tried("Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'sonora|msedgewebview2' } | Select-Object ProcessId,ParentProcessId,Name,CommandLine | Format-List | Out-String -Width 250"),
      "```",
      "### Ventanas abiertas",
      "```",
      tried("Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object Id,ProcessName,MainWindowTitle | Format-Table | Out-String -Width 200"),
      "```",
      "### Quién escucha en el puerto",
      "```",
      tried(`netstat -ano | Select-String ':${DEBUG}'; exit 0`),
      "```",
      "### Errores recientes de Windows",
      "```",
      tried("Get-WinEvent -FilterHashtable @{LogName='Application'; Level=1,2; StartTime=(Get-Date).AddMinutes(-10)} -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'sonora|webview' } | Select-Object -First 5 TimeCreated,ProviderName,Message | Format-List | Out-String -Width 250; exit 0"),
      "```",
    ].join("\n"),
  );
}

/** La página de la ventana principal. La de Configuración (oculta, se crea sola con la bienvenida) puede aparecer en la
 * lista todavía sin dirección: allí todo responde pero no hay interfaz ni mini, así que se pregunta quién es cada una. */
async function connect() {
  let seen = "";
  const skipped = new Set();
  for (let i = 0; i < 120 && app.exitCode === null; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG}/json`, { signal: AbortSignal.timeout(3000) })).json();
      seen = JSON.stringify(list.map((t) => [t.type, t.url])).slice(0, 500);
      for (const target of list.filter((t) => t.type === "page" && !t.url.includes("view=settings"))) {
        const page = await attach(target.webSocketDebuggerUrl);
        const label = await page.run("window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label ?? ''", 5000).catch(() => "");
        if (label === "main") return page;
        if (label && !skipped.has(target.id)) say(`(depurador: se salta la ventana «${label}», listada como ${target.url || "sin dirección"})`);
        if (label) skipped.add(target.id);
        page.close();
      }
    } catch {}
    await sleep(500);
  }
  diagnose(seen);
  throw new Error(app.exitCode === null ? "la app no abrió el puerto de depuración" : "la app se cerró sola");
}

async function attach(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const waiting = new Map();
  /** Errores y avisos de la consola de la página, para contarlos si algo no abre. */
  const problems = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type))
      problems.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? a.type).join(" ")}`);
    if (m.method === "Runtime.exceptionThrown")
      problems.push(`excepción: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const call = (method, params = {}, ms = 30000) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      const limit = setTimeout(() => reject(new Error(`sin respuesta: ${method}`)), ms);
      waiting.set(n, (m) => {
        clearTimeout(limit);
        resolve(m.result);
      });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const run = async (expression, ms) => {
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, ms);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (expression, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try {
        if (await run(expression, 3000)) return true;
      } catch {}
      await sleep(250);
    }
    return false;
  };
  // Al activarlo llegan también los de antes de conectar.
  await call("Runtime.enable").catch(() => {});
  return { call, run, until, problems, close: () => ws.close() };
}

/** Por qué no se ve algo: en qué página está la prueba, si hay interfaz y mini, y qué se quejó. */
async function report(page, what) {
  const state = await page
    .run(`({ ventana: window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label, direccion: location.href, carga: document.readyState, interfaz: !!document.querySelector(".app-shell"), mini: document.body.classList.contains("compact-mode"), abriendoMini: document.body.dataset.miniBusy ?? "no", bienvenida: !!document.querySelector(".welcome"), tamano: innerWidth + "x" + innerHeight })`, 5000)
    .catch((e) => `no responde: ${e.message}`);
  let log = "(sin registro)";
  try {
    log = readFileSync(`${process.env.APPDATA}/com.sonora.player/logs/sonora.log`, "utf8").split("\n").slice(-15).join("\n");
  } catch {}
  say([`### ${what}: estado`, "```", JSON.stringify(state), "consola:", ...page.problems.slice(-12).map((p) => p.slice(0, 200)), "registro:", log, "```"].join("\n"));
}

const invoke = (cmd, args = {}) => `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(args)})`;

async function importSkin(page, path) {
  return page.run(`(async () => { const t = await ${invoke("import_theme_skin", { path })};
    const list = JSON.parse(localStorage.getItem("sonora:importedThemes") || "[]"); list.push(t);
    localStorage.setItem("sonora:importedThemes", JSON.stringify(list)); return t.id; })()`);
}
const openMini = (page, id) => page.run(`localStorage.setItem("sonora:miniSkin", ${JSON.stringify(id)}); window.dispatchEvent(new Event("sonora:request-compact-mode")); 1`);
const closeMini = async (page) => {
  await page.run(`window.dispatchEvent(new Event("sonora:request-exit-compact-mode")); 1`);
  await sleep(1500);
};

/** Desde la propia página (no desde una skin): es la prueba del corte de red del motor. */
const escapeFromPage = `(async () => {
  const u = "http://127.0.0.1:${PORT}/page";
  await Promise.allSettled([fetch(u + "-fetch", { mode: "no-cors" })]);
  new Image().src = u + "-img";
  try { new WebSocket("ws://127.0.0.1:${PORT}/page-ws") } catch {}
  let p = null;
  try { p = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${PORT}" }] }); p.createDataChannel("x"); await p.setLocalDescription(await p.createOffer()) } catch {}
  await new Promise((r) => setTimeout(r, 4000));
  try { p?.close() } catch {}
  return 1;
})()`;

const processes = () =>
  JSON.parse(
    execFileSync("powershell", ["-NoProfile", "-Command", "Get-Process sonora,msedgewebview2 -ErrorAction SilentlyContinue | Select-Object ProcessName,WorkingSet64,PrivateMemorySize64,CPU | ConvertTo-Json -Compress"]).toString() || "[]",
  );
const total = (list, key) => [list].flat().reduce((n, p) => n + (p[key] || 0), 0);

try {
  // ---- 1. La prueba de red sirve: sin el corte, las conexiones llegan.
  let page = await launch({ SONORA_WMZ_SIN_CORTE: "1" });
  await page.run(`localStorage.setItem("sonora:welcomeDone", "1"); localStorage.setItem("sonora:updateNotify", "0"); 1`);
  hits = [];
  await page.run(escapeFromPage, 20000);
  check(hits.some((h) => h.startsWith("/page")) , `sin el corte de red llegan conexiones (${hits.join(", ") || "ninguna"})`);
  check(hits.some((h) => h.startsWith("udp stun")), "sin el corte de red llega también WebRTC (la prueba de UDP sirve)");
  page.close();
  await quit();

  // Los argumentos del motor, solos: sin la segunda barrera (la que quita WebRTC de la página).
  page = await launch({ SONORA_WMZ_SIN_BARRERA: "1" });
  hits = [];
  await page.run(escapeFromPage, 20000);
  check(hits.length === 0, `solo con los argumentos del motor llegan ${hits.length} conexiones (${hits.join(", ")})`);
  page.close();
  await quit();

  // ---- 2. Con el corte: la app carga, habla con su programa y nada sale.
  page = await launch();
  await page.run(`localStorage.setItem("sonora:welcomeDone", "1"); localStorage.setItem("sonora:updateNotify", "0"); location.reload(); 1`);
  await sleep(1500);
  const shown = await page.until("!!document.querySelector('.app-shell')", 30000);
  check(shown, "la interfaz aparece");
  if (!shown) await report(page, "La interfaz no aparece");
  say(`arranque hasta ver la interfaz: ${Date.now() - started} ms`);
  check((await page.run(invoke("get_render_mode"))) !== undefined, "la app carga y habla con su programa (IPC)");
  hits = [];
  await page.run(escapeFromPage, 20000);
  check(hits.length === 0, `desde la página, con el corte, llegan ${hits.length} conexiones (${hits.join(", ")})`);
  const rtc = await page.run(`(async () => { const f = document.createElement("iframe"); document.body.append(f); await new Promise((r) => setTimeout(r, 300)); const t = [typeof RTCPeerConnection, typeof f.contentWindow.RTCPeerConnection]; f.remove(); return t.join(" ") })()`);
  check(rtc.startsWith("undefined"), "sin WebRTC en la página");
  say(`RTCPeerConnection en la página y en un marco vacío nuevo: ${rtc}`);

  const skins = writeSkins(DIR, PORT);
  const escapeId = await importSkin(page, skins.escape);
  hits = [];
  await openMini(page, escapeId);
  const escapeOpen = await page.until("!!document.querySelector('.winamp__frame')", 10000);
  check(escapeOpen, "la skin de prueba abre");
  if (!escapeOpen) await report(page, "La skin de prueba no abre");
  // Hasta que anote `fin`, y un rato más: WebRTC reintenta.
  await page.until(`(localStorage.getItem("sonora:wmzPrefs:${escapeId}") || "").includes(":fin")`, 20000);
  await sleep(5000);
  // Las preferencias se guardan como «prueba.wms:nombre».
  const notes = await page.run(`Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem("sonora:wmzPrefs:${escapeId}") || "{}")).map(([k, v]) => [k.slice(k.lastIndexOf(":") + 1), v]))`);
  say(`lo que anotó la skin: ${JSON.stringify(notes)}`);
  check(notes.fin === "si", "el código de la skin de prueba llega hasta el final");
  check(["fetch", "imagen", "websocket", "webrtc", "navegar", "programa", "ida"].every((k) => notes[k]), "la skin hizo todos sus intentos");
  check(notes.puente === "undefined undefined", `sin puente del motor web dentro de la skin (${notes.puente})`);
  // Que la app obedezca a la página (así el registro sirve de testigo) y no a la skin.
  await page.run(invoke("log_frontend", { level: "error", message: "MARCA-PAGINA" }));
  await sleep(1500);
  const log = readFileSync(`${process.env.APPDATA}/com.sonora.player/logs/sonora.log`, "utf8");
  check(log.includes("MARCA-PAGINA"), "el registro de la app recoge lo que pide la página");
  check(!log.includes("MARCA-SKIN"), "la skin no puede dar órdenes a la app");
  check(notes.rtc === "undefined", `sin RTCPeerConnection dentro de la skin (${notes.rtc})`);
  check(hits.length === 0, `la skin que intenta salir: ${hits.length} conexiones (${hits.join(", ")})`);
  await closeMini(page);
  // La misma skin, abierta otra vez: ahora se cambia por un documento `data:` y luego por uno `blob:`.
  const prefs = `(localStorage.getItem("sonora:wmzPrefs:${escapeId}") || "")`;
  for (const paso of ["data", "blob"]) {
    await openMini(page, escapeId);
    check(await page.until(`${prefs}.includes(":${paso}\\":")`, 20000), `la skin intentó cambiarse por un documento ${paso}:`);
    await sleep(6000);
    check(!(await page.run(`${prefs}.includes("corrio-${paso}")`)), `el guion del documento ${paso}: no corre`);
    await closeMini(page);
  }
  await sleep(1500);
  const logAfter = readFileSync(`${process.env.APPDATA}/com.sonora.player/logs/sonora.log`, "utf8");
  check(!logAfter.includes("MARCA-DATA") && !logAfter.includes("MARCA-BLOB"), "ni el documento data: ni el blob: pueden dar órdenes a la app");
  check(hits.length === 0, `tras los dos documentos: ${hits.length} conexiones (${hits.join(", ")})`);

  const namesId = await importSkin(page, skins.names);
  await openMini(page, namesId);
  await page.until(`(localStorage.getItem("sonora:wmzPrefs:${namesId}") || "").includes(":objetos")`, 20000);
  const objects = await page.run(`Object.values(JSON.parse(localStorage.getItem("sonora:wmzPrefs:${namesId}") || "{}"))[0]`);
  check(objects === "object number number 240 eq", `una pieza llamada como un objeto de WMP no lo tapa (${objects})`);
  await closeMini(page);

  // ---- 3. Una skin que no termina: la ventana se recupera.
  const loopId = await importSkin(page, skins.loop);
  const before = Date.now();
  // La marca solo desaparece si la página se recargó: sin esto, «responde» pasaba aunque la skin no llegara a abrirse.
  await page.run("window.__sinRecargar = 1; 1");
  await openMini(page, loopId);
  await sleep(20000);
  page.close();
  page = await connect();
  const back = await page.until("!!document.querySelector('.app-shell') && !document.querySelector('.winamp__frame')", 30000);
  check(back, `tras la skin sin fin la ventana responde y la skin ya no está (${Math.round((Date.now() - before) / 1000)} s)`);
  const reloaded = back && (await page.run("window.__sinRecargar === undefined"));
  check(reloaded, "la skin sin fin llegó a correr: la ventana se recargó sola");
  if (!reloaded) await report(page, "La ventana no se recargó");
  check(app.exitCode === null, "el programa (y con él la música) sigue en marcha");

  // ---- 4. Skins de la comunidad.
  const list = JSON.parse(readFileSync(new URL("./skins.json", import.meta.url)));
  say(`\n| Skin | Abre | Tamaño | Errores |\n|---|---|---|---|`);
  let opened = 0;
  for (const item of list) {
    try {
      const bytes = Buffer.from(await (await fetch(item.url, { signal: AbortSignal.timeout(60000) })).arrayBuffer());
      if (createHash("sha1").update(bytes).digest("hex") !== item.sha1) throw new Error("la descarga no coincide");
      const file = `${DIR}/${item.sha1}.wmz`;
      writeFileSync(file, bytes);
      const id = await importSkin(page, file);
      await page.run(`window.__errores = []; window.__consola = window.__consola || console.error; console.error = (...a) => { window.__errores.push(a.join(" ").slice(0, 80)); window.__consola(...a) }; 1`);
      await openMini(page, id);
      await sleep(4000);
      const state = await page.run(`({ frame: !!document.querySelector(".winamp__frame"), w: innerWidth, h: innerHeight, errors: window.__errores.slice(0, 2) })`);
      if (state.frame) opened++;
      else if (opened === 0) await report(page, `${item.name} no abre`);
      say(`| ${item.name} | ${state.frame ? "sí" : "no"} | ${state.w}×${state.h} | ${state.errors.join("; ")} |`);
      await closeMini(page);
    } catch (e) {
      say(`| ${item.name} | no | | ${String(e.message).slice(0, 100)} |`);
    }
  }
  check(opened >= list.length - 2, `abren ${opened} de ${list.length} skins de la comunidad`);

  // ---- 5. Rendimiento. Sin tarjeta gráfica: es el peor caso.
  say("\n## Rendimiento");
  const music = `${DIR}/musica`;
  mkdirSync(music, { recursive: true });
  const wav = Buffer.alloc(44 + 8000);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(8000, 40);
  for (let i = 0; i < 3000; i++) writeFileSync(`${music}/Pista ${String(i).padStart(4, "0")}.wav`, wav);
  let t = Date.now();
  await page.run(invoke("scan_library", { roots: [music], minFileSizeKb: 0 }), 600000);
  say(`escanear 3000 canciones: ${Date.now() - t} ms`);
  await page.run(`localStorage.setItem("sonora:libraryRoots", ${JSON.stringify(JSON.stringify([music]))}); location.reload(); 1`);
  await sleep(1000);
  t = Date.now();
  await page.until("document.querySelectorAll('.track-table tbody tr').length > 10", 60000);
  say(`biblioteca a la vista tras recargar: ${Date.now() - t + 1000} ms`);
  const fps = `new Promise((done) => { let n = 0, worst = 0, last = performance.now(); const t0 = last; const step = (now) => { n++; worst = Math.max(worst, now - last); last = now; now - t0 < 5000 ? requestAnimationFrame(step) : done({ fps: Math.round(n / 5), peor: Math.round(worst) }) }; requestAnimationFrame(step) })`;
  await page.call("Profiler.enable");
  await page.call("Profiler.start");
  say(`desplazar la biblioteca: ${JSON.stringify(await page.run(`(() => { const s = document.querySelector(".main-view"); let y = 0; const h = setInterval(() => s && (s.scrollTop = (y += 400)), 50); setTimeout(() => clearInterval(h), 5200); return ${fps} })()`, 20000))}`);
  await openMini(page, escapeId);
  await sleep(3000);
  say(`mini con skin: ${JSON.stringify(await page.run(fps, 20000))}`);
  await closeMini(page);
  const { profile } = await page.call("Profiler.stop", {}, 60000);
  const self = new Map();
  profile.samples.forEach((node, i) => self.set(node, (self.get(node) || 0) + (profile.timeDeltas[i] || 0)));
  const top = profile.nodes.map((n) => [n.callFrame.functionName || "(anónima)", (self.get(n.id) || 0) / 1000]).filter(([name]) => name !== "(idle)").sort((a, b) => b[1] - a[1]).slice(0, 12);
  say(`funciones que más tiempo gastan (ms): ${top.map(([n, ms]) => `${n} ${Math.round(ms)}`).join(", ")}`);
  await sleep(10000);
  const a = processes();
  await sleep(30000);
  const b = processes();
  say(`memoria en reposo: ${Math.round(total(b, "WorkingSet64") / 1048576)} MB en uso, ${Math.round(total(b, "PrivateMemorySize64") / 1048576)} MB propios (${[b].flat().length} procesos)`);
  say(`CPU en reposo: ${(((total(b, "CPU") - total(a, "CPU")) / 30) * 100).toFixed(1)} % de un núcleo`);
  page.close();
} catch (e) {
  check(false, `la prueba se cortó: ${e.stack ?? e}`);
} finally {
  await quit();
  server.close();
  for (const udp of udps) udp.close();
  say(`\n${failures.length ? `FALLAN ${failures.length}: ${failures.join(" · ")}` : "TODO PASA"}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  process.exit(failures.length ? 1 : 0);
}
