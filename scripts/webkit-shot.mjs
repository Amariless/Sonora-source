// Captura cuadros de la app REAL (WebKitGTK) desde el inspector, sin depender
// de qué ventana tenga el foco. Uso (con la app de prueba ya abierta):
//   WS=ws://127.0.0.1:9223/socket/1/1/WebPage node scripts/webkit-shot.mjs <prefijo> <cuadros> <ms entre cuadros> ["js previo"]
// Guarda <prefijo>-1.png, <prefijo>-2.png… (cada captura tarda ~100 ms).
import { writeFileSync } from "node:fs";
const [prefix, framesArg, gapArg, preJs] = process.argv.slice(2);
const frames = Number(framesArg || 6), gap = Number(gapArg || 100);
const ws = new WebSocket(process.env.WS || "ws://127.0.0.1:9223/socket/1/1/WebPage");
let id = 0; const pending = new Map(); let targetId = null;
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === "Target.targetCreated" && !m.params.targetInfo.isProvisional) targetId = m.params.targetInfo.targetId;
  if (m.method === "Target.dispatchMessageFromTarget") { const inner = JSON.parse(m.params.message); if (inner.id && pending.has(inner.id)) { pending.get(inner.id)(inner); pending.delete(inner.id); } return; }
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
await new Promise((r) => (ws.onopen = r));
await new Promise((r) => setTimeout(r, 500));
function call(method, params) {
  const msgId = ++id;
  const inner = JSON.stringify({ id: msgId, method, params });
  const p = new Promise((res) => pending.set(msgId, res));
  if (targetId) ws.send(JSON.stringify({ id: ++id, method: "Target.sendMessageToTarget", params: { targetId, message: inner } })); else ws.send(inner);
  return p;
}
const dims = (await call("Runtime.evaluate", { expression: "JSON.stringify([innerWidth*devicePixelRatio,innerHeight*devicePixelRatio].map(Math.round))", returnByValue: true })).result.result.value;
const [W, H] = JSON.parse(dims);
if (preJs) await call("Runtime.evaluate", { expression: preJs, returnByValue: true });
const t0 = Date.now();
for (let i = 1; i <= frames; i++) {
  const r = await call("Page.snapshotRect", { x: 0, y: 0, width: W, height: H, coordinateSystem: "Viewport" });
  const url = r.result?.dataURL;
  if (!url) { console.log("sin imagen", JSON.stringify(r).slice(0, 200)); break; }
  writeFileSync(`${prefix}-${i}.png`, Buffer.from(url.split(",")[1], "base64"));
  console.log(i, Date.now() - t0, "ms");
  await new Promise((r) => setTimeout(r, gap));
}
ws.close();
