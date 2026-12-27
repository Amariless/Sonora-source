// La página de una skin de Windows Media Player. Corre en un iframe aislado (sin acceso a la app, a Tauri ni a la
// red): todo lo que sabe le llega por mensajes de `components/wmz-player.ts`, y desde aquí solo salen mensajes.
import { bridgeOpen } from "./lockdown";
import { createSmoother, type Smoother } from "./smooth";
import { clearTimeout, queueMicrotask, setTimeout } from "./natives";
import { decodeGif, type Gif } from "./gif";
import { named, SkinImages } from "./frames";
import type { Library } from "./engine/library";
import { baseName, filePath, unzip } from "./engine/wmz";
import { decode, parse } from "./engine/wms";
import { EFFECTS, external } from "./engine/effects";
import { Skin, type Img } from "./engine/engine";

const host = (msg: Record<string, unknown>) => window.parent.postMessage(msg, "*");

// Las preferencias de la skin (el motor las pide a `localStorage`, que aquí no existe).
let prefs = new Map<string, string>();
(globalThis as Record<string, unknown>).__wmzStore = {
  getItem: (key: string) => prefs.get(String(key)) ?? null,
  // Se avisa solo de lo que cambia: mandando todas, la copia atrasada de una ventana pisaba la orden de cerrar un panel
  // que acababa de dar otra, y el panel se volvía a abrir.
  setItem(key: string, value: string) {
    if (prefs.get(String(key)) === String(value)) return;
    prefs.set(String(key), String(value));
    host({ type: "prefs", key: String(key), value: String(value) });
  },
};

async function decodeImage(source: Blob | Uint8Array): Promise<Img> {
  // Sin gestión de color: los colores de recorte y de mapa tienen que quedar exactos.
  const bitmap = await createImageBitmap(source instanceof Blob ? source : new Blob([source as BlobPart]), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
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
        // Solo si está a la vista: muchas skins traen decenas de GIF en paneles cerrados o botones sin tocar.
        if (skin?.shows(name)) skin.animate("all");
      }
      next();
    }, gif.frames[at]!.delay);
  };
  next();
}

let skin: Skin | null = null;
let zoom = 1;
let smoothing = "edges";
let smoother: Smoother | null | undefined;
let lastSize = "";
/** Para la vista previa de Configuración: la imagen de la primera ventana, por si no llega a dibujarse sola. */
let still: Img | undefined;
let snapshot = false;

/** La vista puede crecer o encogerse (cajones): se avisa para que la ventana la siga. */
function resize() {
  if (!skin) return;
  const { width, height } = skin.size;
  skin.canvas.style.width = `${width * zoom}px`;
  skin.canvas.style.height = `${height * zoom}px`;
  // Con un aumento que no da píxeles enteros, suavizada se ve mejor que con escalones.
  const whole = Number.isInteger(Math.round(zoom * devicePixelRatio * 100) / 100);
  skin.canvas.style.imageRendering = smoothing === "soft" || !whole ? "auto" : "";
  smooth();
  skin.placeInputs();
  if (`${width}x${height}` === lastSize) return;
  lastSize = `${width}x${height}`;
  host({ type: "size", width, height });
}

/** La capa de bordes suavizados sobre la skin, solo cuando se ve más grande de lo que es. */
function smooth() {
  if (!skin) return;
  const { width, height } = skin.size;
  const k = zoom * devicePixelRatio;
  const wanted = smoothing === "edges" && k > 1.01 && width > 0 && height > 0 && !snapshot;
  if (wanted && smoother === undefined) {
    smoother = createSmoother(skin.canvas);
    if (smoother) {
      smoother.canvas.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;image-rendering:auto";
      // Justo detrás del lienzo: los campos de texto, que van después, quedan encima.
      skin.canvas.after(smoother.canvas);
    }
  }
  const on = wanted && !!smoother;
  // El de abajo sigue recibiendo el ratón aunque no se vea.
  skin.canvas.style.opacity = on ? "0" : "";
  if (smoother) smoother.canvas.style.display = on ? "block" : "none";
  if (!on) return;
  smoother!.canvas.style.width = `${width * zoom}px`;
  smoother!.canvas.style.height = `${height * zoom}px`;
  smoother!.draw(Math.round(width * k), Math.round(height * k));
}

let menuAt = { x: 0, y: 0 };

function send(msg: { type: string; [k: string]: unknown }) {
  if (msg.type === "shape") return queueMicrotask(resize);
  // Menú de visualizaciones: lo muestra Sonora, donde fue el clic.
  if (msg.type === "effectsMenu") {
    const builtin = EFFECTS.filter((e) => e.type !== "Sonora").map((e) => e.title);
    return void host({ type: "effectsMenu", effect: msg.effect, builtin, x: menuAt.x, y: menuAt.y });
  }
  // Una skin no abre enlaces ni elige qué se abre.
  if (msg.type === "launchUrl" || msg.type === "picker") return;
  if (msg.type === "popup") return void host({ ...msg, x: Number(msg.x) * zoom, y: Number(msg.y) * zoom });
  // La vista previa no abre más ventanas.
  if (snapshot && /View$/.test(msg.type)) return;
  host(msg);
}

// Fuera de `load` a propósito: una función que sobrevive a la carga y nace dentro de ella retendría el archivo entero.
const repaint = () => skin?.animate("all");

async function load(file: Blob, view: string, labels: Record<string, string>, presets: { title: string; gains: number[] }[], visualizers: string[]) {
  // Se lee entero para abrir el zip y se suelta al terminar; lo que espera queda como trozos del mismo archivo.
  // Los visualizadores de Sonora van detrás de los de la skin, como si fueran otros efectos.
  EFFECTS.push(...visualizers.map((title, preset) => ({ type: "Sonora", preset, title })));
  const whole = new Uint8Array(await file.arrayBuffer());
  const files = await unzip(whole);
  const wms = [...files.keys()].find((name) => name.endsWith(".wms"));
  if (!wms) throw new Error("la skin no trae un archivo .wms");
  const scripts = new Map([...files].filter(([name]) => /\.(js|pod|wms_js|wmx|pl|tm|video)$/.test(name)).map(([name, bytes]) => [name, decode(bytes)]));
  // Y por su nombre suelto, para los que se piden sin carpeta.
  for (const [name, code] of [...scripts]) if (!scripts.has(baseName(name))) scripts.set(baseName(name), code);
  const theme = parse(decode(files.get(wms)!));
  const views = theme.children.filter((n) => n.tag === "view");
  const node = view ? views.find((n) => n.attrs.id?.toLowerCase() === view) : views[0];
  if (view && !node) return host({ type: "noview" });
  const images = new SkinImages(decodeImage, repaint);
  const moving: [string, Img[], Gif][] = [];
  let budget = ANIMATION_PIXELS;
  await Promise.all(
    images
      .defer(
        [...files].filter(([name]) => /\.(bmp|gif|png|jpe?g)$/.test(name)),
        named(node, scripts.values()),
        (bytes) => (bytes.buffer === whole.buffer ? file.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) : new Blob([bytes as BlobPart])),
      )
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
  // Buscador o lista de playlists: hace falta la biblioteca antes de que corra su `onLoad`.
  const wantsLibrary = (n: typeof theme): boolean => n.tag === "editbox" || n.tag === "listbox" || (n.tag === "playlist" && n.attrs.playlistitemsvisible?.toLowerCase() === "false") || n.children.some(wantsLibrary);
  const library = node && !snapshot && wantsLibrary(node) ? await askLibrary() : null;
  skin = new Skin(theme, images, send, scripts, `${wms}:`, view);
  if (library) skin.library = library;
  if (!snapshot) skin.loadLibrary = askLibrary;
  skin.labels = labels;
  skin.presets = presets;
  skin.eager = snapshot;
  still = images.get(filePath(views[0]?.attrs.backgroundimage ?? ""));
  document.body.append(skin.canvas);
  skin.onPaint = smooth;
  skin.start();
  for (const [name, frames, gif] of moving) animate(images, name, frames, gif);
  resize();
  host({ type: "ready", view: skin.viewId });
}

/** El dibujo sin los márgenes transparentes: hay vistas mucho mayores que la skin (Hard Boiled) y salía arrinconada. */
function trimmed(c: HTMLCanvasElement): HTMLCanvasElement {
  const { data } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
  let left = c.width, top = c.height, right = 0, bottom = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 8) continue;
    const x = (i >> 2) % c.width;
    const y = ((i >> 2) / c.width) | 0;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + 1);
    bottom = Math.max(bottom, y + 1);
  }
  if (right <= left || (right - left === c.width && bottom - top === c.height)) return c;
  const out = document.createElement("canvas");
  out.width = right - left;
  out.height = bottom - top;
  out.getContext("2d")!.drawImage(c, -left, -top);
  return out;
}

function picture(): string {
  const { width, height } = skin!.size;
  if (width && height) return trimmed(skin!.canvas).toDataURL("image/png");
  if (!still) return "";
  const c = document.createElement("canvas");
  c.width = still.width;
  c.height = still.height;
  // Con sus colores de recorte: sin esto la portada de algunas skins salía sobre un fondo magenta.
  c.getContext("2d")!.drawImage(skin!.keyedImage(still, skin!.view.color("transparencycolor"), skin!.view.color("clippingcolor")), 0, 0);
  return c.toDataURL("image/png");
}

let gotLibrary: ((library: Library) => void) | null = null;
/** Si la app no contesta, la skin abre igual, con el buscador vacío. */
function askLibrary(): Promise<Library | null> {
  return new Promise((resolve) => {
    const limit = setTimeout(() => resolve(null), 4000);
    gotLibrary = (library) => {
      clearTimeout(limit);
      resolve(library);
    };
    host({ type: "library" });
  });
}

let loading = false;
window.addEventListener("message", (e) => {
  if (e.source !== window.parent) return;
  const msg = e.data;
  if (msg?.type === "load" && !loading) {
    loading = true;
    if (bridgeOpen) return host({ type: "error", message: "la caja aislada no se pudo cerrar: la skin no se abre" });
    prefs = new Map(Object.entries(msg.prefs ?? {}));
    snapshot = !!msg.snapshot;
    load(msg.bytes, String(msg.view ?? ""), msg.labels ?? {}, msg.presets ?? [], msg.visualizers ?? []).catch((err) => host({ type: "error", message: String(err) }));
    return;
  }
  if (msg?.type === "library") return gotLibrary?.(msg.library);
  if (msg?.type === "prefs") {
    // Otra ventana de la skin guardó algo: así se hablan entre ellas.
    prefs.set(String(msg.key), String(msg.value));
  } else if (msg?.type === "zoom") {
    zoom = msg.zoom;
    smoothing = String(msg.smoothing ?? smoothing);
    resize();
  } else if (!skin) return;
  else if (msg?.type === "state") skin.setState(msg.state);
  else if (msg?.type === "vis") skin.setFrame(msg.frame);
  else if (msg?.type === "art") skin.setArt(msg.image);
  else if (msg?.type === "closing") skin.closing();
  else if (msg?.type === "popupPick") skin.popupPick(msg.index);
  else if (msg?.type === "pickEffect") skin.pickEffect(msg.index);
  else if (msg?.type === "setSonora") skin.showSonora(Number(msg.preset));
  else if (msg?.type === "sonoraHidden") skin.sonoraHidden = new Set(msg.presets);
  else if (msg?.type === "vframe") {
    external.image?.close();
    external.image = msg.bitmap;
    skin.animate("fx");
  }
  else if (msg?.type === "snapshot") host({ type: "snapshot", url: picture() });
});

// El teclado y el clic derecho no salen solos del iframe.
window.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  menuAt = { x: e.clientX, y: e.clientY };
  if (!skin?.menu(e)) host({ type: "menu", x: e.clientX, y: e.clientY });
});
window.addEventListener(
  "wheel",
  (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    const legacy = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
    host({ type: "zoomWheel", delta: legacy ? -legacy / 120 : Math.sign(e.deltaY) });
  },
  { capture: true, passive: false },
);
window.addEventListener("keydown", (e) => {
  // Lo que se escribe en una caja de la skin se queda en ella (Escape la suelta).
  if (e.target instanceof HTMLInputElement) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  e.preventDefault();
  // La tecla de menú (o Mayús+F10) abre el de visualizaciones, como el clic derecho sobre ellas.
  if (e.isTrusted && (e.key === "ContextMenu" || (e.shiftKey && e.code === "F10"))) {
    host({ type: "touched" });
    menuAt = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    if (!skin?.keyboardMenu()) host({ type: "menu", ...menuAt });
    return;
  }
  host({ type: "key", code: e.code, key: e.key, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, repeat: e.repeat });
});
// Hasta que alguien no toque la skin, sus guiones no cambian la reproducción ni el ecualizador (ver wmz-player.ts).
window.addEventListener("pointerdown", () => host({ type: "touched" }), { capture: true });

host({ type: "boot" });
