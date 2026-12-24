import { animate, stagger } from "motion";

// Micro-animaciones con Motion (MIT, ~18 KB). Todas respetan dos cosas:
// la preferencia "reducir movimiento" del sistema y la velocidad de
// transición que el usuario eligió en Configuración (0 = sin animaciones).
// Nada de esto se usa en las filas de canciones: seleccionar una no puede
// animar ni parpadear.

/** Duración CSS ("240ms", ".24s", "0s") en milisegundos; NaN si no se entiende. */
export function cssDurationMs(raw: string): number {
  const v = raw.trim();
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return NaN;
  return v.endsWith("ms") ? n : v.endsWith("s") ? n * 1000 : n;
}

export function speedFactor(): number {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--duration-medium");
  const ms = cssDurationMs(raw);
  if (!Number.isFinite(ms)) return 1;
  return Math.min(1.6, Math.max(0, ms / 240));
}

const ICON_ANIMATIONS_KEY = "sonora:iconAnimations";
export function getIconAnimationsEnabled(): boolean {
  return localStorage.getItem(ICON_ANIMATIONS_KEY) !== "0";
}
export function setIconAnimationsEnabled(enabled: boolean): void {
  localStorage.setItem(ICON_ANIMATIONS_KEY, enabled ? "1" : "0");
}
/** Velocidad de las animaciones de los iconos: 0 si están apagadas en Configuración (o por lo que diga `speedFactor`). */
export function iconSpeed(): number {
  return getIconAnimationsEnabled() ? speedFactor() : 0;
}

/** Quita los estilos en línea que deja una animación, ya con ella terminada. */
export function clearAfter(controls: { finished: Promise<unknown> }, targets: Element[], props = ["opacity", "transform"]) {
  // Motion escribe los valores finales justo al terminar: se limpia un
  // instante después, si no la limpieza llega antes y no sirve de nada.
  void controls.finished.then(() =>
    window.setTimeout(() => {
      targets.forEach((el) => props.forEach((p) => (el as HTMLElement).style.removeProperty(p)));
    }, 0)
  );
}

export interface CascadeOptions {
  /** Cuánto suben al aparecer, en px. */
  y?: number;
  /** Retraso entre un elemento y el siguiente, en segundos. */
  step?: number;
  /** Espera antes del primero, en segundos. */
  delay?: number;
}

/**
 * Cuántos de estos elementos se ven ahora en pantalla (incluido el último, que asoma cortado por
 * el borde de abajo): la cascada anima justo esos, sea cual sea el alto de la pantalla.
 */
export function visibleCount(elements: Element[], cap = 120): number {
  const limit = window.innerHeight;
  let n = 0;
  for (const el of elements) {
    if (n >= cap) break;
    if (el.getBoundingClientRect().top >= limit) break;
    n++;
  }
  return Math.max(1, n);
}

/** Aparición escalonada (sube y se hace visible) de los primeros elementos. */
export function staggerIn(elements: Element[], max = 24, options: CascadeOptions = {}) {
  const k = speedFactor();
  if (k === 0 || elements.length === 0) return;
  const targets = elements.slice(0, max);
  // Con muchos elementos (pantallas altas) la cascada no se alarga: el paso se achica.
  const step = Math.min(options.step ?? 0.022, 0.75 / targets.length);
  // Ocultos desde ya: mientras esperan su turno (retraso) no pueden verse.
  targets.forEach((el) => ((el as HTMLElement).style.opacity = "0"));
  const controls = animate(
    targets,
    { opacity: [0, 1], y: [options.y ?? 10, 0] },
    {
      duration: 0.32 * k,
      delay: stagger(step * k, { startDelay: (options.delay ?? 0) * k }),
      ease: [0.2, 0.8, 0.2, 1],
    }
  );
  // Al terminar se limpian los estilos en línea: la tarjeta vuelve a
  // depender solo del CSS (hover, selección).
  clearAfter(controls, targets);
}

/** Rebote corto de un ícono al cambiar de estado (play/pausa, por ejemplo). */
export function popIcon(el: Element | null | undefined) {
  const k = speedFactor();
  if (!el || k === 0) return;
  animate(el, { scale: [0.72, 1], opacity: [0.4, 1] }, { type: "spring", stiffness: 520, damping: 18 });
}

/** Aparición suave de una imagen o bloque que acaba de cambiar de contenido. */
export function fadeIn(el: Element | null | undefined) {
  const k = speedFactor();
  if (!el || k === 0) return;
  const controls = animate(el, { opacity: [0, 1], scale: [0.97, 1] }, { duration: 0.35 * k, ease: "easeOut" });
  clearAfter(controls, [el]);
}

/** Un botón que "sale" desde un costado con un rebote corto. */
export function popIn(el: Element | null | undefined, fromX = 0, delay = 0) {
  const k = speedFactor();
  if (!el || k === 0) return;
  (el as HTMLElement).style.opacity = "0";
  const controls = animate(
    el,
    { opacity: [0, 1], scale: [0.45, 1], x: [fromX, 0] },
    { type: "spring", stiffness: 420, damping: 24, delay: delay * k }
  );
  clearAfter(controls, [el]);
}

/** Un bloque que se desliza hacia su lugar mientras aparece. */
export function slideIn(el: Element | null | undefined, x: number, y: number, duration = 0.4, delay = 0) {
  const k = speedFactor();
  if (!el || k === 0) return;
  (el as HTMLElement).style.opacity = "0";
  const controls = animate(
    el,
    { opacity: [0, 1], x: [x, 0], y: [y, 0] },
    { duration: duration * k, delay: delay * k, ease: [0.2, 0.8, 0.2, 1] }
  );
  clearAfter(controls, [el]);
}
