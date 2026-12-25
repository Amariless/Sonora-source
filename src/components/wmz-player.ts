// El mini reproductor con una skin de Windows Media Player (.wmz), experimental. La skin trae dibujos y guiones
// ajenos: corre entera en un iframe `sandbox="allow-scripts"` (origen opaco, sin Tauri) y sin red. Desde allí solo
// llegan mensajes, y cada uno se comprueba. El sonido, la cola y el ecualizador siguen siendo los de Sonora.
import page, { hash } from "virtual:wmz-page";
import "../styles/winamp.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type EqProfile, type TrackRow } from "../lib/invoke";
import { store, getFullQueueView, getInterpolatedPositionSecs, jumpToQueueIndex, setKnownPosition } from "../lib/store";
import { playTrackNow } from "../lib/playback";
import { gainAt, getPersistedEqActive, getPersistedEqProfile, savePersistedEqProfile } from "../lib/eq-store";
import { coverThumbSrc } from "../lib/cover-src";
import { cycleMiniSkin } from "../lib/mini-skin";
import { getMiniPlayerConfig, type MiniSize } from "../lib/mini-player-config";
import { getShortcutMap } from "../lib/shortcuts-config";
import { createLightAnalyzer } from "../lib/light-viz";
import { screenFit, screenRoomWidth } from "../lib/screen-room";
import { tr } from "../lib/i18n";
import { playSoundFile } from "../lib/theme-sounds";
import { icon } from "../lib/icons";
import type { MiniPlayer } from "./mini-player";

const SCALE: Record<MiniSize, number> = { s: 1, m: 1, l: 2 };
/** Las diez bandas del ecualizador de Windows Media Player. */
const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
const LIST_SIZE = 300;
const LIST_BEFORE = 50;
const MAX_PREFS = 32 * 1024;
/** Ventanas de una skin abiertas a la vez, y en total antes de sospechar que se llaman en círculo. */
const MAX_VIEWS = 8;
const MAX_OPENED = 60;
// Sin 'unsafe-inline' en los guiones: solo corre el nuestro (por su huella), también en los marcos que la skin cree.
const CSP = `default-src 'none'; script-src '${hash}' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'`;
/** Lo único que una skin puede hacer con el teclado: lo que ya hace con sus botones, y cerrar el mini. */
const KEY_ACTIONS = new Set(["playPause", "next", "prev", "seekForward", "seekBackward", "volumeUp", "volumeDown", "mute", "shuffle", "repeat", "toggleMiniPlayer", "nextMiniSkin"]);

// Una skin mal hecha puede quedarse en un bucle y colgar la ventana. Se anota antes de abrirla y se borra cuando
// responde; además Rust vigila el plazo y reinicia la ventana colgada. Una que siga anotada no se intenta otra vez.
const LOADING_KEY = "sonora:wmzLoading";

function loading(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(LOADING_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function guard(id: string, opening: boolean): Promise<void> {
  const rest = loading().filter((other) => other !== id);
  localStorage.setItem(LOADING_KEY, JSON.stringify(opening ? [...rest, id] : rest));
  return api.skinGuard(opening).catch((err) => console.error(err));
}

const clamp = (v: unknown, min: number, max: number) => Math.min(max, Math.max(min, Number(v) || 0));

/** Lo que decían al pasar por encima los botones que Windows Media Player traía hechos. */
function labels(): Record<string, string> {
  const names = { play: "Reproducir", pause: "Pausa", stop: "Detener", next: "Siguiente", prev: "Anterior", previous: "Anterior", mute: "Silenciar", minimize: "Minimizar", close: "Cerrar", return: "Volver a la ventana grande" };
  return Object.fromEntries(Object.entries(names).map(([role, text]) => [role, tr(text)]));
}

function sandbox(): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.className = "winamp__frame";
  frame.title = "Windows Media Player";
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><style>html,body{margin:0;overflow:hidden;background:transparent;user-select:none}canvas{display:block;image-rendering:pixelated}</style><body><script>${page}</script>`;
  return frame;
}

const prefsKey = (id: string) => `sonora:wmzPrefs:${id}`;

function readPrefs(id: string): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(prefsKey(id)) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** Una imagen de cómo abre la skin, para su tarjeta en Configuración: la dibuja el propio motor, aislada. */
export function snapshotWmz(id: string, skin: ArrayBuffer): Promise<string> {
  // De una en una: así, si una cuelga la ventana, se sabe cuál fue y las demás no quedan marcadas.
  const next = snapshots.catch(() => {}).then(() => takeSnapshot(id, skin));
  snapshots = next;
  return next;
}

let snapshots: Promise<unknown> = Promise.resolve();

function takeSnapshot(id: string, skin: ArrayBuffer): Promise<string> {
  if (loading().includes(id)) return Promise.reject(new Error("esta skin no respondió la última vez"));
  return new Promise((resolve, reject) => {
    const frame = sandbox();
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed; left:-9999px; top:0; width:800px; height:600px; visibility:hidden;";
    const finish = (url: string | null, why = "") => {
      window.clearTimeout(limit);
      window.removeEventListener("message", listen);
      frame.remove();
      void guard(id, false);
      if (url) resolve(url);
      else reject(new Error(why));
    };
    const listen = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return;
      const msg = e.data;
      if (msg?.type === "boot") void guard(id, true).then(() => frame.contentWindow?.postMessage({ type: "load", bytes: skin, prefs: readPrefs(id), snapshot: true }, "*"));
      else if (msg?.type === "ready") {
        void guard(id, false);
        window.setTimeout(() => frame.contentWindow?.postMessage({ type: "snapshot" }, "*"), 600);
      }
      else if (msg?.type === "snapshot" && typeof msg.url === "string" && msg.url.startsWith("data:image/png;base64,")) finish(msg.url);
      else if (msg?.type === "error") finish(null, String(msg.message));
    };
    const limit = window.setTimeout(() => finish(null, "la skin tardó demasiado"), 8000);
    window.addEventListener("message", listen);
    document.body.appendChild(frame);
  });
}

export function mountWmzPlayer(id: string, path: string, skin: ArrayBuffer, onResize: (keep: boolean) => void): MiniPlayer {
  if (loading().includes(id)) throw new Error("esta skin no respondió la última vez y no se vuelve a abrir");
  const appWindow = getCurrentWindow();
  const root = document.createElement("div");
  root.className = "winamp wmz";
  const corner = document.createElement("button");
  corner.type = "button";
  corner.className = "wmz__expand";
  corner.title = "Volver a la ventana grande (Esc)";
  corner.setAttribute("aria-label", corner.title);
  corner.innerHTML = icon("maximize", 12);
  root.append(corner);
  document.body.classList.add("winamp-on");
  document.documentElement.classList.add("winamp-on");

  const exit = () => window.dispatchEvent(new CustomEvent("sonora:request-exit-compact-mode"));
  corner.addEventListener("click", exit);
  /** Las ventanas de la skin: cada una es una página aislada, como en Windows Media Player, donde cada vista
   * corre su propio código. La primera es la que abre la skin. */
  type View = { id: string; frame: HTMLIFrameElement; width: number; height: number; ready: boolean; effects: boolean };
  const views: View[] = [];
  let opened = 0;
  /** Las que están abriéndose: el guardián de Rust no se suelta hasta que respondan todas. */
  const opening = new Set<View>();
  function answered(view: View) {
    if (opening.delete(view) && !opening.size) void guard(id, false);
  }
  function addView(viewId: string) {
    if (views.length >= MAX_VIEWS || ++opened > MAX_OPENED || (viewId && views.some((v) => v.id === viewId))) return;
    const view: View = { id: viewId, frame: sandbox(), width: 0, height: 0, ready: false, effects: false };
    view.frame.style.cssText = "position:absolute; left:0; top:0; width:0; height:0;";
    views.push(view);
    root.insertBefore(view.frame, corner);
  }
  function removeView(view: View) {
    const at = views.indexOf(view);
    if (at < 0) return;
    views.splice(at, 1);
    view.frame.remove();
    answered(view);
    effectsOn = views.some((v) => v.effects);
    runTimers();
    fit();
  }
  const send = (view: View, msg: Record<string, unknown>) => view.frame.contentWindow?.postMessage(msg, "*");
  const post = (msg: Record<string, unknown>) => views.forEach((v) => v.ready && send(v, msg));

  let destroyed = false;
  let ready = false;
  /** Hasta que no se toca la skin, sus guiones no cambian la reproducción. */
  let touched = false;
  let natural = { width: 320, height: 240 };
  /** Cuando la skin ya se abrió, sus cambios de tamaño no devuelven la ventana a la esquina. */
  let settled = false;
  let settle = 0;
  let blank = 0;
  let zoom = 1;
  let effectsOn = false;
  let stateTimer = 0;
  let visTimer = 0;
  let asking = false;
  let artFor = "";
  let balance = 0;
  /** El volumen que había antes de silenciar desde la skin. */
  let mutedFrom: number | null = null;
  const analyze = createLightAnalyzer();
  /** Los sonidos de la skin quedaron junto a ella al importarla. */
  const sounds = path.replace(/[^\\/]+$/, "sounds/");
  let lastSound = 0;
  function playSound(name: unknown) {
    const file = String(name).split(/[\\/]/).pop()!.toLowerCase();
    if (!file.endsWith(".wav") || performance.now() - lastSound < 80) return;
    lastSound = performance.now();
    void playSoundFile(sounds + file, mutedFrom === null ? store.get().volume : 0);
  }

  const profile = getPersistedEqProfile();
  const gains: number[] = EQ_FREQS.map((hz) => (profile ? clamp(gainAt(profile, hz), -12, 12) : 0));
  let applyTimer = 0;
  function applyEq() {
    const next: EqProfile = { name: "Windows Media Player", preamp_db: getPersistedEqProfile()?.preamp_db ?? 0, bands: EQ_FREQS.map((hz, i) => ({ hz, gain_db: gains[i]!, q: 1.41 })) };
    savePersistedEqProfile(next);
    window.clearTimeout(applyTimer);
    applyTimer = window.setTimeout(() => {
      void api
        .applyEqProfile(next)
        .then(() => api.setEqBypass(!getPersistedEqActive()))
        .catch((err) => console.error(err));
    }, 40);
  }

  // La lista: un tramo de la cola alrededor de la canción que suena.
  let entries: { track: TrackRow; rawIndex: number }[] = [];
  let currentIndex = 0;
  let listRefs: unknown[] = [];
  let listStart = 0;
  function syncList() {
    const s = store.get();
    let all = getFullQueueView();
    if (!all.length && s.currentTrack) all = [{ track: s.currentTrack, rawIndex: -1, isCurrent: true, isPast: false }];
    const current = all.findIndex((e) => e.isCurrent);
    const refs = [s.queue, s.shuffleOrder, s.shuffleEnabled, s.currentTrack && !s.queue.length ? s.currentTrack.path : ""];
    const outside = current >= 0 && (current < listStart || current >= listStart + LIST_SIZE);
    if (outside || refs.some((v, i) => v !== listRefs[i])) {
      listRefs = refs;
      listStart = clamp(current - LIST_BEFORE, 0, Math.max(0, all.length - LIST_SIZE));
      entries = all.slice(listStart, listStart + LIST_SIZE);
    }
    currentIndex = current < 0 ? 0 : current - listStart;
  }

  const title = (t: TrackRow) => t.title ?? t.path.split(/[\\/]/).pop() ?? "";

  function sendState() {
    if (!ready || destroyed) return;
    syncList();
    const s = store.get();
    const track = s.currentTrack;
    const time = getInterpolatedPositionSecs();
    post({
      type: "state",
      state: {
        playState: !track ? "stopped" : s.isPlaying ? "playing" : time > 0.5 ? "paused" : "stopped",
        channel: currentIndex,
        title: track ? title(track) : "",
        // Ni rutas ni direcciones: la skin no necesita saber dónde están los archivos.
        url: "",
        author: track?.artist ?? "",
        location: track?.album ?? "",
        link: "",
        items: entries.map((e) => title(e.track)),
        time,
        duration: track?.duration_secs ?? 0,
        volume: mutedFrom ?? s.volume,
        mute: mutedFrom !== null,
        balance,
        eq: gains,
        level: 0,
        covered: document.hidden,
      },
    });
    sendArt(track);
    runTimers();
  }

  function sendArt(track: TrackRow | null) {
    const src = track ? coverThumbSrc(track, 320) : "";
    if (src === artFor) return;
    artFor = src;
    if (!src) return post({ type: "art", image: null });
    void fetch(src)
      .then((r) => r.blob())
      .then(
        (blob) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          }),
      )
      .then((image) => src === artFor && post({ type: "art", image }))
      .catch((err) => console.warn("No se pudo pasar la portada a la skin:", err));
  }

  /** Los relojes solo corren mientras suena; el del espectro, además, con un visualizador a la vista. */
  function runTimers() {
    const playing = store.get().isPlaying && !destroyed;
    if (playing && !stateTimer) stateTimer = window.setInterval(() => !document.hidden && sendState(), 250);
    else if (!playing && stateTimer) {
      window.clearInterval(stateTimer);
      stateTimer = 0;
    }
    const vis = playing && effectsOn;
    if (vis && !visTimer) {
      visTimer = window.setInterval(() => {
        if (document.hidden || asking) return;
        asking = true;
        void api
          .getVisualizerSamples()
          .then((pcm) => {
            const { bands } = analyze(pcm, "", "");
            const wave = Array.from({ length: 128 }, (_, i) => 128 + Math.round(clamp(pcm[Math.floor((i * pcm.length) / 128)], -1, 1) * 127));
            post({ type: "vis", frame: { bars: Array.from(bands, (v) => Math.round(v * 255)), wave } });
          })
          .finally(() => (asking = false));
      }, 50);
    } else if (!vis && visTimer) {
      window.clearInterval(visTimer);
      visTimer = 0;
    }
  }

  /** Las que se ven, con la principal de la skin por delante (la de Alienware la abre la última). */
  const visibleViews = () => views.filter((v) => v.width && v.height).sort((a, b) => Number(b.id.includes("main")) - Number(a.id.includes("main")));

  /** La primera ventana en su sitio y las demás al lado, pasando abajo si no caben en la pantalla. */
  function fit() {
    const dpr = window.devicePixelRatio || 1;
    zoom = Math.max(1, Math.round(SCALE[getMiniPlayerConfig().size] * dpr)) / dpr;
    const shown = visibleViews();
    if (!shown.length) return;
    const limit = Math.max(screenRoomWidth() / zoom, ...shown.map((v) => v.width));
    let x = 0;
    let y = 0;
    let row = 0;
    let width = 0;
    const places = shown.map((v) => {
      if (x && x + v.width > limit) [x, y, row] = [0, y + row, 0];
      const place = [x, y] as const;
      x += v.width;
      row = Math.max(row, v.height);
      width = Math.max(width, x);
      return place;
    });
    natural = { width, height: y + row };
    zoom *= screenFit(natural.width * zoom, natural.height * zoom);
    shown.forEach((v, i) => {
      v.frame.style.cssText = `position:absolute; left:${places[i]![0] * zoom}px; top:${places[i]![1] * zoom}px; width:${v.width * zoom}px; height:${v.height * zoom}px;`;
    });
    root.style.width = `${natural.width * zoom}px`;
    root.style.height = `${natural.height * zoom}px`;
    post({ type: "zoom", zoom });
    onResize(settled);
    if (!settled && !settle) settle = window.setTimeout(() => (settled = true), 1500);
  }

  const press = (selector: string) => document.querySelector<HTMLButtonElement>(selector)?.click();
  function seek(position: number) {
    if (!store.get().currentTrack) return;
    setKnownPosition(position);
    void api.seekTo(position);
    sendState();
  }
  function setVolume(volume: number) {
    store.set({ volume });
    void api.setVolume(volume);
  }

  /** Órdenes que cambian lo que suena: solo cuando ya se tocó la skin. */
  function command(msg: Record<string, unknown>) {
    const playing = store.get().isPlaying;
    switch (msg.type) {
      case "play": return void (!playing && press("#btn-play"));
      case "pause": return void (playing && press("#btn-play"));
      case "stop": {
        if (playing) press("#btn-play");
        return seek(0);
      }
      case "next": return void press("#btn-next");
      case "previous": return void press("#btn-prev");
      case "seek": return seek(clamp(msg.seconds, 0, store.get().currentTrack?.duration_secs ?? 0));
      case "volume":
        mutedFrom = null;
        return setVolume(clamp(msg.value, 0, 1));
      case "mute":
        if (msg.value && mutedFrom === null) {
          mutedFrom = store.get().volume;
          setVolume(0);
        } else if (!msg.value && mutedFrom !== null) {
          setVolume(mutedFrom);
          mutedFrom = null;
        }
        return sendState();
      case "balance":
        balance = clamp(msg.value, -1, 1);
        return void api.setBalance(balance).catch((err) => console.error(err));
      case "eq": {
        const band = Number(msg.band);
        if (!Number.isInteger(band) || band < 0 || band >= EQ_FREQS.length) return;
        gains[band] = Math.round(clamp(msg.gain, -12, 12) * 10) / 10;
        return applyEq();
      }
      case "select": {
        const entry = entries[Number(msg.index)];
        if (!entry || Number(msg.index) === currentIndex) return;
        const track = jumpToQueueIndex(entry.rawIndex);
        if (track) playTrackNow(track);
        return;
      }
      case "minimize": return void appWindow.minimize();
    }
  }

  function fail(why: string) {
    console.error("No se pudo abrir la skin:", why);
    void guard(id, false);
    if (!destroyed) exit();
  }

  const listen = (e: MessageEvent) => {
    const view = views.find((v) => v.frame.contentWindow === e.source);
    if (!view || destroyed) return;
    const msg = e.data;
    const named = () => views.find((v) => v.id === String(msg.id).toLowerCase());
    switch (msg?.type) {
      case "boot":
        opening.add(view);
        return void guard(id, true).then(() => !destroyed && views.includes(view) && send(view, { type: "load", bytes: skin, prefs: readPrefs(id), view: view.id, labels: labels() }));
      case "ready":
        view.ready = true;
        view.id = String(msg.view);
        answered(view);
        if (!ready) {
          ready = true;
          window.clearTimeout(limit);
          // Una skin que al cabo de un momento no enseña ninguna ventana no sirve.
          blank = window.setTimeout(() => !views.some((v) => v.width && v.height) && fail("la skin no dibuja nada"), 10000);
        }
        fit();
        artFor = "?";
        return sendState();
      case "error":
        if (ready) return removeView(view);
        window.clearTimeout(limit);
        return fail(String(msg.message));
      case "noview": return removeView(view);
      case "size":
        view.width = Math.round(clamp(msg.width, 0, 2048));
        view.height = Math.round(clamp(msg.height, 0, 2048));
        return fit();
      case "openView":
        return void addView(String(msg.id).toLowerCase());
      case "closeView": {
        const other = named();
        if (!other) return;
        send(other, { type: "closing" });
        return void window.setTimeout(() => removeView(other), 100);
      }
      case "switchView": {
        if (String(msg.id).toLowerCase() === view.id) return;
        addView(String(msg.id).toLowerCase());
        return void window.setTimeout(() => removeView(view), 100);
      }
      case "touched":
        touched = true;
        return;
      case "drag": return void appWindow.startDragging();
      case "cycle": return cycleMiniSkin();
      case "sound": return void playSound(msg.name);
      case "effects":
        view.effects = !!msg.on;
        effectsOn = views.some((v) => v.effects);
        return runTimers();
      case "prefs": {
        const json = JSON.stringify(msg.prefs ?? {});
        if (json.length > MAX_PREFS) return;
        localStorage.setItem(prefsKey(id), json);
        for (const other of views) if (other !== view && other.ready) send(other, { type: "prefs", prefs: msg.prefs });
        return;
      }
      case "key": {
        const combo = [msg.ctrlKey && "Ctrl", msg.altKey && "Alt", msg.shiftKey && "Shift", String(msg.code)].filter(Boolean).join("+");
        if (msg.code !== "Escape" && !KEY_ACTIONS.has(getShortcutMap().get(combo) ?? "")) return;
        window.dispatchEvent(new KeyboardEvent("keydown", { code: String(msg.code), key: String(msg.key), ctrlKey: !!msg.ctrlKey, shiftKey: !!msg.shiftKey, altKey: !!msg.altKey, repeat: !!msg.repeat, bubbles: true, cancelable: true }));
        return;
      }
      case "return": return void (touched && exit());
      case "close": {
        if (!touched) return;
        // Cerrar una ventana añadida cierra solo esa; cerrar la principal (o la oculta que manda) vuelve a la app.
        const shown = visibleViews();
        return shown.indexOf(view) > 0 ? removeView(view) : exit();
      }
      default:
        if (touched) command(msg);
    }
  };

  window.addEventListener("message", listen);
  const unsubscribe = store.subscribe(sendState);
  // Cambiar tamaño o esquina en Configuración sí recoloca la ventana.
  const reconfigure = () => {
    settled = false;
    window.clearTimeout(settle);
    settle = 0;
    fit();
  };
  window.addEventListener("sonora:mini-player-config-changed", reconfigure);
  const limit = window.setTimeout(() => fail("la skin tardó demasiado"), 10000);
  document.body.appendChild(root);
  addView("");
  // El tamaño de partida, hasta que la skin diga el suyo.
  onResize(false);

  return {
    size: () => ({ width: natural.width * zoom, height: natural.height * zoom }),
    destroy() {
      destroyed = true;
      unsubscribe();
      window.clearTimeout(limit);
      window.clearTimeout(settle);
      window.clearTimeout(blank);
      // Cerrar a mitad de la carga no es que la skin se haya colgado.
      if (opening.size) void guard(id, false);
      window.clearInterval(stateTimer);
      window.clearInterval(visTimer);
      window.removeEventListener("message", listen);
      window.removeEventListener("sonora:mini-player-config-changed", reconfigure);
      if (balance) void api.setBalance(0).catch(() => {});
      document.body.classList.remove("winamp-on");
      document.documentElement.classList.remove("winamp-on");
      root.remove();
    },
  };
}
