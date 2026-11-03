import { store } from "./store";
import { coverThumbSrc } from "./cover-src";
import { dominantHsl, toAccentCss, type Hsl } from "./cover-palette";

// Color según la portada: saca el color dominante de la portada de la canción
// que suena y lo expone como variables CSS (`--cover-color`), que el panel
// lateral, el modo cine y (si se elige) todo el acento de la app usan para
// teñirse. Sin librerías: se dibuja la portada en 32x32 y se calcula su color
// dominante (ver cover-palette.ts, que se midió contra una biblioteca real).

export type CoverColorMode = "off" | "panel" | "app";

const MODE_KEY = "sonora:coverColorMode";
export const DEFAULT_COVER_COLOR_MODE: CoverColorMode = "panel";

export function getCoverColorMode(): CoverColorMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === "off" || v === "panel" || v === "app" ? v : DEFAULT_COVER_COLOR_MODE;
  } catch {
    return DEFAULT_COVER_COLOR_MODE;
  }
}

export function setCoverColorMode(mode: CoverColorMode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* sin almacenamiento: vale hasta cerrar */
  }
  syncBodyClasses();
  window.dispatchEvent(new CustomEvent("sonora:cover-color-mode-changed"));
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("no se pudo cargar la portada"));
    img.src = src;
  });
}

async function extractFromSrc(src: string): Promise<Hsl | null> {
  const img = await loadImage(src);
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, 32, 32);
  return dominantHsl(ctx.getImageData(0, 0, 32, 32).data);
}

function isDarkTheme(): boolean {
  const m = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g);
  if (!m || m.length < 3) return true;
  const [r, g, b] = m.map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 140;
}

function syncBodyClasses() {
  const mode = getCoverColorMode();
  document.body.classList.toggle("cover-color-on", mode !== "off");
  document.body.classList.toggle("cover-color-app", mode === "app");
}

function applyColor(c: Hsl | null) {
  const root = document.documentElement;
  // Sin portada (o sin color) no se apaga el efecto de golpe: el color
  // vuelve suavemente al acento del tema, igual que cualquier otro cambio.
  const css = c ? toAccentCss(c, isDarkTheme()) : getComputedStyle(root).getPropertyValue("--color-accent").trim();
  if (!css) return;
  root.style.setProperty("--cover-target", css);
  document.body.classList.add("has-cover-color");
  // La ventana de Configuración (otra ventana) lo toma de acá para teñirse igual.
  try {
    localStorage.setItem(TARGET_KEY, css);
  } catch {
    /* sin almacenamiento: la ventana de Configuración usa el acento del tema */
  }
}

const TARGET_KEY = "sonora:coverTarget";

/** Para la ventana de Configuración: sigue el color de portada que calcula la ventana principal. */
export function followCoverColor() {
  const apply = () => {
    syncBodyClasses();
    let c: string | null = null;
    try {
      c = localStorage.getItem(TARGET_KEY);
    } catch {
      /* nada */
    }
    if (c) {
      document.documentElement.style.setProperty("--cover-target", c);
      document.body.classList.add("has-cover-color");
    }
  };
  apply();
  window.addEventListener("storage", (e) => {
    if (e.key === TARGET_KEY || e.key === MODE_KEY) apply();
  });
  window.addEventListener("sonora:theme-applied", apply);
}

const cache = new Map<string, Hsl | null>();

/** Se engancha al store: cada vez que cambia la portada, recalcula el color. */
export function initCoverColor() {
  syncBodyClasses();
  let lastKey = "";
  let generation = 0;
  const update = () => {
    const track = store.get().currentTrack;
    const key = track?.cover_cache_path ? `${track.cover_cache_path}|${track.file_mtime}` : "";
    if (key === lastKey) return;
    lastKey = key;
    const myGeneration = ++generation;
    if (!track || !key) {
      applyColor(null);
      return;
    }
    const cached = cache.get(key);
    if (cached !== undefined) {
      applyColor(cached);
      return;
    }
    extractFromSrc(coverThumbSrc(track, 64))
      .catch(() => null)
      .then((color) => {
        if (cache.size > 200) cache.clear();
        cache.set(key, color);
        if (myGeneration === generation) applyColor(color);
      });
  };
  store.subscribe(update);
  update();
  // La ventana de Configuración es otra ventana: el cambio de modo llega por
  // el evento `storage` (localStorage compartido).
  window.addEventListener("storage", (e) => {
    if (e.key === MODE_KEY) syncBodyClasses();
  });
  // Al cambiar de tema el color tiene que reajustarse (claro u oscuro).
  window.addEventListener("sonora:theme-applied", () => {
    lastKey = "";
    update();
  });
}
