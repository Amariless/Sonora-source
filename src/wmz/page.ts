// La página de una skin de Windows Media Player. Corre en un iframe aislado (sin acceso a la app, a Tauri ni a la
// red): todo lo que sabe le llega por mensajes de `components/wmz-player.ts`, y desde aquí solo salen mensajes.
import "./lockdown";
import { queueMicrotask, setTimeout } from "./natives";
import { decodeGif, type Gif } from "./gif";
import { unzip } from "./engine/wmz";
import { decode, parse } from "./engine/wms";
import { EFFECTS } from "./engine/effects";
import { Skin, type Img } from "./engine/engine";

const host = (msg: Record<string, unknown>) => window.parent.postMessage(msg, "*");

// Las preferencias de la skin (el motor las pide a `localStorage`, que aquí no existe).
let prefs = new Map<string, string>();
(globalThis as Record<string, unknown>).__wmzStore = {
  getItem: (key: string) => prefs.get(String(key)) ?? null,
  setItem(key: string, value: string) {
    prefs.set(String(key), String(value));
    host({ type: "prefs", prefs: Object.fromEntries(prefs) });
  },
};

async function decodeImage(bytes: Uint8Array): Promise<Img> {
  // Sin gestión de color: los colores de recorte y de mapa tienen que quedar exactos.
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
  g.drawImage(bitmap, 0, 0);
  const { data } = g.getImageData(0, 0, bitmap.width, bitmap.height);
  return { width: bitmap.width, height: bitmap.height, data, bitmap };
}

/** Píxeles en total para los cuadros de todos los GIF animados de una skin; lo que no quepa se queda quieto. */
const ANIMATION_PIXELS = 24_000_000;

async function frameImages(gif: Gif): Promise<Img[]> {
  const { width, height } = gif;
  return Promise.all(
    gif.frames.map(async ({ data }) => ({ width, height, data, bitmap: await createImageBitmap(new ImageData(data, width, height), { premultiplyAlpha: "none" }) })),
  );
}

/** Cambia la imagen por la del cuadro siguiente, a su ritmo. */
function animate(images: Map<string, Img>, name: string, frames: Img[], gif: Gif) {
  let at = 0;
  let loop = 1;
  const next = () => {
    setTimeout(() => {
      if (!document.hidden) {
        if (at === frames.length - 1) {
          if (gif.loops && loop >= gif.loops) return;
          loop++;
        }
        at = (at + 1) % frames.length;
        images.set(name, frames[at]!);
        skin?.animate("all");
      }
      next();
    }, gif.frames[at]!.delay);
  };
  next();
}

let skin: Skin | null = null;
let zoom = 1;
let lastSize = "";

/** La vista puede crecer o encogerse (cajones): se avisa para que la ventana la siga. */
function resize() {
  if (!skin) return;
  const { width, height } = skin.canvas;
  skin.canvas.style.width = `${width * zoom}px`;
  skin.canvas.style.height = `${height * zoom}px`;
  if (`${width}x${height}` === lastSize) return;
  lastSize = `${width}x${height}`;
  host({ type: "size", width, height });
}

function send(msg: { type: string; [k: string]: unknown }) {
  if (msg.type === "shape") return queueMicrotask(resize);
  // Menú de visualizaciones: aquí cada clic derecho pasa a la siguiente.
  if (msg.type === "effectsMenu") return skin?.pickEffect((Number(msg.effect) + 1) % EFFECTS.length);
  // Una skin no abre enlaces ni elige qué se abre.
  if (msg.type === "launchUrl" || msg.type === "picker") return;
  host(msg);
}

async function load(zip: ArrayBuffer) {
  const files = await unzip(new Uint8Array(zip));
  const wms = [...files.keys()].find((name) => name.endsWith(".wms"));
  if (!wms) throw new Error("la skin no trae un archivo .wms");
  const images = new Map<string, Img>();
  const moving: [string, Img[], Gif][] = [];
  let budget = ANIMATION_PIXELS;
  await Promise.all(
    [...files]
      .filter(([name]) => /\.(bmp|gif|png|jpe?g)$/.test(name))
      .map(async ([name, bytes]) => {
        try {
          const gif = name.endsWith(".gif") ? decodeGif(bytes, budget) : null;
          if (gif && gif.frames.length > 1) {
            budget -= gif.width * gif.height * gif.frames.length;
            const frames = await frameImages(gif);
            images.set(name, frames[0]!);
            moving.push([name, frames, gif]);
          } else images.set(name, await decodeImage(bytes));
        } catch {
          console.warn(`skin: no se pudo leer ${name}`);
        }
      }),
  );
  const scripts = new Map([...files].filter(([name]) => name.endsWith(".js")).map(([name, bytes]) => [name, decode(bytes)]));
  skin = new Skin(parse(decode(files.get(wms)!)), images, send, scripts, `${wms}:`);
  document.body.append(skin.canvas);
  skin.start();
  for (const [name, frames, gif] of moving) animate(images, name, frames, gif);
  resize();
  if (!skin.canvas.width || !skin.canvas.height) throw new Error("la skin no dibuja nada");
  host({ type: "ready" });
}

let loading = false;
window.addEventListener("message", (e) => {
  if (e.source !== window.parent) return;
  const msg = e.data;
  if (msg?.type === "load" && !loading) {
    loading = true;
    prefs = new Map(Object.entries(msg.prefs ?? {}));
    load(msg.bytes).catch((err) => host({ type: "error", message: String(err) }));
    return;
  }
  if (msg?.type === "zoom") {
    zoom = msg.zoom;
    resize();
  } else if (!skin) return;
  else if (msg?.type === "state") skin.setState(msg.state);
  else if (msg?.type === "vis") skin.setFrame(msg.frame);
  else if (msg?.type === "art") skin.setArt(msg.image);
  else if (msg?.type === "snapshot") host({ type: "snapshot", url: skin.canvas.toDataURL("image/png") });
});

// El teclado y el clic derecho no salen solos del iframe.
window.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  if (!skin?.menu(e)) host({ type: "cycle" });
});
window.addEventListener("keydown", (e) => {
  e.preventDefault();
  host({ type: "key", code: e.code, key: e.key, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat });
});
// Hasta que alguien no toque la skin, sus guiones no cambian la reproducción ni el ecualizador (ver wmz-player.ts).
window.addEventListener("pointerdown", () => host({ type: "touched" }), { capture: true });

host({ type: "boot" });
