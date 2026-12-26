// Lo que los temas «1-bit» y «Turbo» no pueden hacer solo con CSS (styles/retro.css): nombres de las ventanas, la barra
// de atajos de Turbo y las portadas grandes (tramadas a blanco y negro en 1-bit, con menos colores en Turbo). Con
// cualquier otro tema no corre nada.
import { onLanguageChange, tr } from "./i18n";
import { comboToDisplay, getShortcutKeys, type ShortcutActionId } from "./shortcuts-config";

const BIG_COVERS = "#sp-cover, #np-cover, .view-head img, .mini__art img, .cinema__cover img";

const STATUS: [ShortcutActionId, string][] = [
  ["playPause", "Reproducir/Pausar"],
  ["next", "Siguiente"],
  ["focusSearch", "Buscar"],
  ["toggleMiniPlayer", "Mini reproductor"],
  ["fullscreen", "Pantalla completa"],
  ["openSettings", "Configuración"],
];

let observer: MutationObserver | null = null;
const theme = () => document.documentElement.dataset.theme;

function setTitles() {
  document.querySelector(".sidebar")?.setAttribute("data-window-title", tr("Menú"));
  document.querySelector(".side-panel__clip")?.setAttribute("data-window-title", tr("Ahora suena"));
}

function renderStatus() {
  const shell = document.querySelector(".app-shell");
  let bar = document.querySelector<HTMLElement>(".turbo-status");
  if (theme() !== "turbo" || !shell) return bar?.remove();
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "turbo-status";
    bar.dataset.noI18n = "";
    shell.appendChild(bar);
  }
  const entry = (keys: string, label: string) => {
    const span = document.createElement("span");
    const b = document.createElement("b");
    b.textContent = keys;
    span.append(b, label);
    return span;
  };
  bar.replaceChildren(
    ...STATUS.flatMap(([action, label]) => {
      const [key] = getShortcutKeys(action);
      return key ? [entry(tr(comboToDisplay(key)), tr(label))] : [];
    }),
    entry("?", tr("Atajos de teclado"))
  );
}

/** Difusión de Atkinson (la de los primeros Macintosh): blanco y negro puros, con la luz repartida en puntos. */
export function atkinson(data: Uint8ClampedArray, w: number, h: number) {
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    const p = i * 4;
    const v = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    gray[i] = (v - 128) * 1.2 + 140;
  }
  const spread = [1, 2, w - 1, w, w + 1, 2 * w];
  for (let i = 0; i < gray.length; i++) {
    const out = gray[i] < 128 ? 0 : 255;
    const err = (gray[i] - out) / 8;
    for (const d of spread) if (i + d < gray.length) gray[i + d] += err;
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = out;
    data[i * 4 + 3] = 255;
  }
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Cuatro niveles por canal (64 colores) con una trama suave: aire de tarjeta gráfica vieja sin perder la portada. */
export function posterize(data: Uint8ClampedArray, w: number) {
  for (let p = 0; p < data.length; p += 4) {
    const i = p / 4;
    const bias = (BAYER[((i / w) & 3) * 4 + (i % w & 3)] / 16 - 0.47) * 48;
    for (let c = 0; c < 3; c++) data[p + c] = Math.round((data[p + c] + bias) / 85) * 85;
  }
}

/** El tratamiento de las portadas grandes de cada tema. `size` es el lado mayor del lienzo, en puntos. */
export function treatedCover(source: HTMLImageElement, kind: "bit" | "turbo", size: number): string {
  const k = size / Math.max(source.naturalWidth, source.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.naturalWidth * k));
  canvas.height = Math.max(1, Math.round(source.naturalHeight * k));
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (kind === "bit") atkinson(pixels.data, canvas.width, canvas.height);
  else posterize(pixels.data, canvas.width);
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL();
}

const treatment = () => (theme() === "bit" || theme() === "turbo" ? (theme() as "bit" | "turbo") : null);

function dither(img: HTMLImageElement) {
  const src = img.getAttribute("src") ?? "";
  if (!src || src.startsWith("data:")) return undo(img);
  // Un punto de la trama cada 1,5 px de pantalla: se ve el grano sin perder la portada.
  const size = Math.round((Math.max(img.clientWidth, img.clientHeight) * devicePixelRatio) / 1.5);
  if (size < 16) return;
  const kind = treatment();
  if (!kind) return;
  const key = `${kind} ${size} ${src}`;
  if (img.dataset.dithered === key) return;
  img.dataset.dithered = key;
  const source = new Image();
  source.crossOrigin = "anonymous";
  source.onload = () => {
    if (img.dataset.dithered !== key || treatment() !== kind) return;
    // `content` cambia lo que se ve sin tocar `src`: la app sigue comparando y ampliando la portada de verdad.
    img.style.content = `url(${treatedCover(source, kind, size)})`;
    img.classList.add("is-dithered");
  };
  source.src = src;
}

function undo(img: HTMLImageElement) {
  if (!img.dataset.dithered) return;
  delete img.dataset.dithered;
  img.style.content = "";
  img.classList.remove("is-dithered");
}

let pending = 0;
function ditherAll() {
  clearTimeout(pending);
  pending = window.setTimeout(() => document.querySelectorAll<HTMLImageElement>(BIG_COVERS).forEach(dither), 60);
}

function apply() {
  observer?.disconnect();
  observer = null;
  const id = theme();
  if (id === "bit" || id === "turbo") setTitles();
  renderStatus();
  if (!treatment()) {
    document.querySelectorAll<HTMLImageElement>("img.is-dithered").forEach(undo);
    return;
  }
  observer = new MutationObserver((changes) => {
    if (changes.some((c) => c.type === "attributes" || [...c.addedNodes].some((n) => n instanceof Element))) ditherAll();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
  ditherAll();
}

export function installRetroThemes() {
  window.addEventListener("sonora:theme-applied", apply);
  window.addEventListener("storage", (e) => e.key?.startsWith("sonora:shortcut") && renderStatus());
  window.addEventListener("resize", () => treatment() && ditherAll());
  onLanguageChange(() => theme() && (theme() === "bit" || theme() === "turbo") && (setTitles(), renderStatus()));
  apply();
}
