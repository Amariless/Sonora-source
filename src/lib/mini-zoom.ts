// Ctrl + rueda sobre un mini reproductor: lo agranda o encoge. Cada uno (el propio y cada skin) recuerda el suyo.
// Al llegar a su tamaño original se queda ahí un momento, para que no se pase de largo.
import { getMiniSkin } from "./mini-skin";

export const MINI_ZOOM_CHANGED = "sonora:mini-zoom-changed";
export const MINI_ZOOMS = [0.75, 1, 1.25, 1.5, 2];
const MIN = 0.6;
const MAX = 3;
const STEP = 0.1;
const HOLD_MS = 450;
const KEY = "sonora:miniZoom";

const id = () => getMiniSkin()?.id ?? "sonora";

function all(): Record<string, number> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function getMiniZoom(): number {
  const z = all()[id()];
  return Number.isFinite(z) ? Math.min(MAX, Math.max(MIN, z!)) : 1;
}

export function setMiniZoom(zoom: number) {
  const next = Math.round(Math.min(MAX, Math.max(MIN, zoom)) * 100) / 100;
  if (next === getMiniZoom()) return;
  localStorage.setItem(KEY, JSON.stringify({ ...all(), [id()]: next }));
  window.dispatchEvent(new CustomEvent(MINI_ZOOM_CHANGED));
}

let heldUntil = 0;
/** Los movimientos seguidos y finos (panel táctil, ruedas suaves) se juntan hasta valer una muesca. */
let pending = 0;
let lastAt = 0;

/** Muescas de la rueda, positivas hacia abajo. No vale `deltaY`: WebKitGTK lo calcula según el alto de la
 * ventana, y en un mini bajo una muesca daba tan pocos píxeles que hacían falta varias para un paso. */
export const wheelNotches = (e: WheelEvent) => {
  const legacy = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
  return legacy ? -legacy / 120 : Math.sign(e.deltaY);
};

export function wheelMiniZoom(notches: number) {
  const at = performance.now();
  if (!notches || at < heldUntil) return;
  const alone = at - lastAt > 150; // una muesca suelta da un paso, por poco que traiga
  lastAt = at;
  if (alone || Math.sign(notches) !== Math.sign(pending)) pending = 0;
  pending += notches;
  if (!alone && Math.abs(pending) < 1) return;
  const direction = pending < 0 ? 1 : -1;
  pending = 0;
  const now = getMiniZoom();
  let next = now + direction * STEP;
  // Al cruzar el original, para en él.
  if (now !== 1 && (now - 1) * (next - 1) <= 0.001) {
    next = 1;
    heldUntil = performance.now() + HOLD_MS;
  }
  setMiniZoom(next);
}
