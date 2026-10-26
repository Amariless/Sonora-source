import { animate } from "motion";
import { clearAfter, popIn, slideIn, speedFactor, staggerIn } from "./motion";

// Cambio de vista (Biblioteca, "Ver por", inteligentes, playlists) sin salto:
// la vista vieja se desvanece rápido, y la nueva entra por piezas: la barra de búsqueda se estira o se encoge
// hasta su lugar nuevo, el título entra desde la izquierda y los botones que
// aparecen (columnas y filtros, ordenar, mostrar lista) "salen" de un costado.
// Las filas de canciones las anima la propia tabla (ver track-table.ts).

export interface ViewSnapshot {
  search: { left: number; top: number; width: number } | null;
  hasOptionsBtn: boolean;
  /** Se resuelve cuando la vista vieja ya se desvaneció. */
  faded: Promise<void>;
}

/** Cuánto tarda en desvanecerse la vista vieja (s, antes de aplicar la velocidad). */
const FADE_OUT = 0.1;

/**
 * Foto de la vista actual y salida rápida: llamar ANTES de reemplazar su
 * contenido y esperar `faded`. No se copia nada del DOM (una copia de cientos
 * de filas y portadas era lo que hacía lento cada clic).
 */
export function snapshotView(container: HTMLElement): ViewSnapshot | null {
  const k = speedFactor();
  if (k === 0 || !container.firstElementChild) return null;
  const sr = container.querySelector<HTMLElement>(".search-bar")?.getBoundingClientRect();
  const fade = animate(container, { opacity: [1, 0] }, { duration: FADE_OUT * k, ease: "easeIn" });
  return {
    search: sr ? { left: sr.left, top: sr.top, width: sr.width } : null,
    hasOptionsBtn: !!container.querySelector("#view-options-btn"),
    faded: fade.finished.then(() => {
      container.style.opacity = "0";
    }),
  };
}

/** La vista nueva no llegó (error): se deshace el desvanecido. */
export function discardSnapshot(container: HTMLElement) {
  container.style.removeProperty("opacity");
}

function clearInline(el: HTMLElement, ...props: string[]) {
  props.forEach((p) => el.style.removeProperty(p));
}

/** La barra de búsqueda viaja desde donde estaba hasta donde queda. */
function morphSearchBar(bar: HTMLElement, from: NonNullable<ViewSnapshot["search"]>, k: number) {
  const target = bar.getBoundingClientRect();
  if (target.width === 0) return;
  const widthDiff = Math.abs(from.width - target.width);
  const dy = from.top - target.top;
  // Si venía de otro lado de la pantalla (no estaba a la vista), solo aparece.
  if (Math.abs(dy) > 120) {
    slideIn(bar, 0, -8, 0.35, 0.05);
    return;
  }
  // Se parte con el ancho de antes y se mide dónde quedaría así: desde ahí a
  // su lugar final todo es lineal (ancho y desplazamiento), sin saltos.
  bar.style.width = `${from.width}px`;
  const start = bar.getBoundingClientRect();
  const dx = from.left - start.left;
  if (widthDiff < 3 && Math.abs(dx) < 3 && Math.abs(dy) < 3) {
    clearInline(bar, "width");
    return;
  }
  const controls = animate(
    bar,
    { width: [`${from.width}px`, `${target.width}px`], x: [dx, 0], y: [dy, 0] },
    { duration: 0.46 * k, ease: [0.2, 0.8, 0.2, 1] }
  );
  clearAfter(controls, [bar], ["width", "transform"]);
}

/** Entrada de la vista nueva: llamar cuando ya está armada. */
export function playViewEnter(container: HTMLElement, snap: ViewSnapshot | null) {
  const k = speedFactor();
  if (k === 0) {
    container.style.removeProperty("opacity");
    return;
  }
  // El contenedor vuelve a aparecer mientras cada pieza entra a su manera.
  const fade = animate(container, { opacity: [0, 1] }, { duration: 0.16 * k, ease: "easeOut" });
  clearAfter(fade, [container], ["opacity"]);
  // Seguro: pase lo que pase, la vista no puede quedar invisible.
  window.setTimeout(() => container.style.removeProperty("opacity"), 1500);

  slideIn(container.querySelector("h1"), -14, 0, 0.4, 0.04);

  const bar = container.querySelector<HTMLElement>(".search-bar");
  if (bar) {
    if (snap?.search) morphSearchBar(bar, snap.search, k);
    else slideIn(bar, 0, -8, 0.35, 0.05);
  }
  // El botón de columnas y filtros sale del extremo derecho de la barra
  // cuando la vista anterior no lo tenía.
  if (!snap?.hasOptionsBtn) popIn(container.querySelector("#view-options-btn"), 26, 0.22);

  // Con la lista cerrada no hay nada que animar (y animarla la mostraba a medias).
  const listWrap = container.querySelector(".grouped-browser.is-list-hidden")
    ? null
    : container.querySelector<HTMLElement>(".grouped-browser__list-wrap");
  if (listWrap) {
    slideIn(listWrap, -22, 0, 0.42, 0.06);
    staggerIn([...listWrap.querySelectorAll(".group-list__item")], 16, { y: 6, step: 0.016, delay: 0.16 });
  }
  popIn(container.querySelector(".grouped-browser__toggle"), -16, 0.2);
  if (listWrap) popIn(container.querySelector(".grouped-browser__list-sort-btn"), -10, 0.26);
}
