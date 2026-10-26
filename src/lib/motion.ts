import { animate, stagger } from "motion";

// Micro-animaciones con Motion (MIT, ~18 KB). Todas respetan dos cosas:
// la preferencia "reducir movimiento" del sistema y la velocidad de
// transición que el usuario eligió en Configuración (0 = sin animaciones).
// Nada de esto se usa en las filas de canciones: seleccionar una no puede
// animar ni parpadear.

function speedFactor(): number {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return 0;
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--duration-medium").trim();
  const ms = parseFloat(raw);
  if (!Number.isFinite(ms)) return 1;
  return Math.min(1.6, Math.max(0, ms / 240));
}

/** Aparición escalonada (sube y se hace visible) de las primeras tarjetas. */
export function staggerIn(elements: Element[], max = 24) {
  const k = speedFactor();
  if (k === 0 || elements.length === 0) return;
  const targets = elements.slice(0, max);
  const controls = animate(
    targets,
    { opacity: [0, 1], y: [10, 0] },
    { duration: 0.32 * k, delay: stagger(0.022 * k), ease: [0.2, 0.8, 0.2, 1] }
  );
  // Al terminar se limpian los estilos en línea: la tarjeta vuelve a
  // depender solo del CSS (hover, selección).
  void controls.finished.then(() => {
    targets.forEach((el) => {
      (el as HTMLElement).style.removeProperty("opacity");
      (el as HTMLElement).style.removeProperty("transform");
    });
  });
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
  void controls.finished.then(() => {
    (el as HTMLElement).style.removeProperty("opacity");
    (el as HTMLElement).style.removeProperty("transform");
  });
}
