import { store } from "./store";
import { coverThumbSrc } from "./cover-src";
import { companionHsl, dominantHsl, toAccentCss, type Hsl } from "./cover-palette";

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

const BEFORE_SONG_KEY = "sonora:coverColorModeBeforeSong";

/** "Acento según la canción" es el modo que tiñe toda la app: se ofrece también donde se eligen los
 * acentos (Temas y la bienvenida). */
export const isSongAccent = () => getCoverColorMode() === "app";

export function setSongAccent(on: boolean) {
  if (on === isSongAccent()) return;
  let next: CoverColorMode = "app";
  try {
    if (on) localStorage.setItem(BEFORE_SONG_KEY, getCoverColorMode());
    else next = localStorage.getItem(BEFORE_SONG_KEY) === "off" ? "off" : DEFAULT_COVER_COLOR_MODE;
  } catch {
    if (!on) next = DEFAULT_COVER_COLOR_MODE;
  }
  setCoverColorMode(next);
}

export function setCoverColorMode(mode: CoverColorMode) {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* sin almacenamiento: vale hasta cerrar */
  }
  syncBodyClasses();
  window.dispatchEvent(new CustomEvent("sonora:cover-color-mode-changed"));
  announceAccent();
}

let announceHandle = 0;
/** Avisa que el acento cambió, ya terminada la transición: lo dibujado en lienzos se repinta. */
function announceAccent() {
  window.clearTimeout(announceHandle);
  announceHandle = window.setTimeout(() => window.dispatchEvent(new CustomEvent("sonora:accent-changed")), 1100);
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

export interface CoverColors {
  main: Hsl;
  second: Hsl;
}

async function extractFromSrc(src: string): Promise<CoverColors | null> {
  const img = await loadImage(src);
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, 32, 32);
  const { data } = ctx.getImageData(0, 0, 32, 32);
  const main = dominantHsl(data);
  return { main, second: companionHsl(data, main) };
}

/** Los dos colores de una portada concreta (para el fondo de los temas vivos, sin depender del ajuste). */
export async function coverPalette(src: string, dark: boolean): Promise<[string, string] | null> {
  const c = await extractFromSrc(src).catch(() => null);
  return c ? [toAccentCss(c.main, dark), toAccentCss(c.second, dark)] : null;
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

function applyColor(c: CoverColors | null) {
  const root = document.documentElement;
  // Sin portada (o sin color) no se apaga el efecto de golpe: el color
  // vuelve suavemente a los acentos del tema, igual que cualquier otro cambio.
  const themed = (name: string) => getComputedStyle(root).getPropertyValue(name).trim();
  const dark = isDarkTheme();
  const css = c ? toAccentCss(c.main, dark) : themed("--color-accent");
  const second = c ? toAccentCss(c.second, dark) : themed("--color-accent-secondary");
  if (!css) return;
  root.style.setProperty("--cover-target", css);
  root.style.setProperty("--cover-target-2", second || css);
  document.body.classList.add("has-cover-color");
  // La ventana de Configuración (otra ventana) lo toma de acá para teñirse igual.
  try {
    localStorage.setItem(TARGET_KEY, css);
    localStorage.setItem(TARGET2_KEY, second || css);
  } catch {
    /* sin almacenamiento: la ventana de Configuración usa el acento del tema */
  }
  announceAccent();
}

const TARGET_KEY = "sonora:coverTarget";
const TARGET2_KEY = "sonora:coverTarget2";

/** Los dos colores de la canción que suena (o `null` si todavía no hay). */
export function currentSongColors(): [string, string] | null {
  try {
    const a = localStorage.getItem(TARGET_KEY);
    return a ? [a, localStorage.getItem(TARGET2_KEY) ?? a] : null;
  } catch {
    return null;
  }
}

/** Para la ventana de Configuración: sigue el color de portada que calcula la ventana principal. */
export function followCoverColor() {
  const apply = () => {
    syncBodyClasses();
    const song = currentSongColors();
    if (song) {
      document.documentElement.style.setProperty("--cover-target", song[0]);
      document.documentElement.style.setProperty("--cover-target-2", song[1]);
      document.body.classList.add("has-cover-color");
    }
  };
  apply();
  window.addEventListener("storage", (e) => {
    if (e.key === TARGET_KEY || e.key === TARGET2_KEY || e.key === MODE_KEY) apply();
  });
  window.addEventListener("sonora:theme-applied", apply);
}

const cache = new Map<string, CoverColors | null>();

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
    if (e.key !== MODE_KEY) return;
    syncBodyClasses();
    announceAccent();
  });
  // Al cambiar de tema el color tiene que reajustarse (claro u oscuro).
  window.addEventListener("sonora:theme-applied", () => {
    lastKey = "";
    update();
  });
}
