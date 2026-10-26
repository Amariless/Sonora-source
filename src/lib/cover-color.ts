import { store } from "./store";
import { coverThumbSrc } from "./cover-src";

// Color según la portada: saca el color dominante de la portada de la canción
// que suena y lo expone como variables CSS (`--cover-color`), que el panel
// lateral, el modo cine y (si se elige) todo el acento de la app usan para
// teñirse. Sin librerías: se dibuja la portada en 32x32 y se pesa cada píxel
// por lo "vivo" que es (saturación y luminosidad media), así un fondo gris o
// un blanco no le ganan al color que realmente identifica a la portada.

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

export interface Hsl {
  h: number; // 0-360
  s: number; // 0-1
  l: number; // 0-1
}

function rgbToHsl(r: number, g: number, b: number): Hsl {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, l };
}

const BINS = 24;

/** Color dominante de una imagen RGBA, o `null` si es (casi) gris. */
export function dominantHsl(pixels: Uint8ClampedArray): Hsl | null {
  const weight = new Float64Array(BINS);
  const sumR = new Float64Array(BINS);
  const sumG = new Float64Array(BINS);
  const sumB = new Float64Array(BINS);
  let counted = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    counted++;
    const { h, s, l } = rgbToHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
    if (l < 0.12 || l > 0.92) continue;
    const w = s * s * (1 - Math.abs(l - 0.5) * 1.4);
    if (w <= 0) continue;
    const bin = Math.min(BINS - 1, Math.floor((h / 360) * BINS));
    weight[bin] += w;
    sumR[bin] += pixels[i] * w;
    sumG[bin] += pixels[i + 1] * w;
    sumB[bin] += pixels[i + 2] * w;
  }
  if (counted === 0) return null;
  let best = -1;
  let bestScore = 0;
  for (let b = 0; b < BINS; b++) {
    // Los vecinos suman a medias: un mismo color suele caer en dos casilleros.
    const score = weight[b] + 0.5 * (weight[(b + BINS - 1) % BINS] + weight[(b + 1) % BINS]);
    if (score > bestScore) {
      bestScore = score;
      best = b;
    }
  }
  // Menos de ~2 % de "color vivo" en toda la imagen: se la considera gris.
  if (best < 0 || bestScore / counted < 0.02) return null;
  const w = weight[best];
  if (w <= 0) return null;
  return rgbToHsl(sumR[best] / w, sumG[best] / w, sumB[best] / w);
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

/** Ajusta el color de la portada para que se lea bien sobre el tema actual. */
export function toAccentCss(c: Hsl, dark: boolean): string {
  const s = Math.min(0.9, Math.max(0.5, c.s));
  const l = dark ? Math.min(0.72, Math.max(0.58, c.l)) : Math.min(0.46, Math.max(0.32, c.l));
  return `hsl(${Math.round(c.h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;
}

function syncBodyClasses() {
  const mode = getCoverColorMode();
  document.body.classList.toggle("cover-color-on", mode !== "off");
  document.body.classList.toggle("cover-color-app", mode === "app");
}

function applyColor(c: Hsl | null) {
  const root = document.documentElement;
  if (!c) {
    document.body.classList.remove("has-cover-color");
    return;
  }
  root.style.setProperty("--cover-color", toAccentCss(c, isDarkTheme()));
  document.body.classList.add("has-cover-color");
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
