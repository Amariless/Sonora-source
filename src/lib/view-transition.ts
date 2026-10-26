import { animate } from "motion";
import { clearAfter, popIn, slideIn, speedFactor, staggerIn } from "./motion";

// Cambio de vista (Biblioteca, "Ver por", inteligentes, playlists) sin salto:
// la vista vieja se queda de "fantasma" encima mientras la nueva se arma y se
// desvanece cuando está lista; la barra de búsqueda se estira o se encoge
// hasta su lugar nuevo, el título entra desde la izquierda y los botones que
// aparecen (columnas y filtros, ordenar, mostrar lista) "salen" de un costado.
// Las filas de canciones las anima la propia tabla (ver track-table.ts).

export interface ViewSnapshot {
  ghost: HTMLElement | null;
  search: { left: number; top: number; width: number } | null;
  hasOptionsBtn: boolean;
}

/** Foto de la vista actual: llamar ANTES de reemplazar su contenido. */
export function snapshotView(container: HTMLElement): ViewSnapshot | null {
  if (speedFactor() === 0 || !container.firstElementChild) return null;
  const rect = container.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return null;

  const ghost = container.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("id");
  ghost.querySelectorAll("[id]").forEach((e) => e.removeAttribute("id"));
  ghost.querySelectorAll("img").forEach((img) => img.setAttribute("loading", "eager"));
  ghost.classList.remove("view-enter");
  ghost.classList.add("view-ghost");
  Object.assign(ghost.style, {
    position: "fixed",
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    boxSizing: "border-box",
    margin: "0",
    overflow: "hidden",
    pointerEvents: "none",
    zIndex: "5",
  });
  ghost.setAttribute("aria-hidden", "true");
  document.body.appendChild(ghost);
  ghost.scrollTop = container.scrollTop;
  ghost.scrollLeft = container.scrollLeft;

  const search = container.querySelector<HTMLElement>(".search-bar");
  const sr = search?.getBoundingClientRect();
  return {
    ghost,
    search: sr ? { left: sr.left, top: sr.top, width: sr.width } : null,
    hasOptionsBtn: !!container.querySelector("#view-options-btn"),
  };
}

/** Quita el fantasma sin animar (error al cargar la vista nueva). */
export function discardSnapshot(snap: ViewSnapshot | null) {
  snap?.ghost?.remove();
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
  const ghost = snap?.ghost ?? null;
  if (k === 0) {
    ghost?.remove();
    return;
  }

  if (ghost) {
    const fade = animate(ghost, { opacity: [1, 0], y: [0, -6] }, { duration: 0.22 * k, ease: "easeOut" });
    void fade.finished.then(() => ghost.remove());
  }

  slideIn(container.querySelector("h1"), -14, 0, 0.4, 0.04);

  const bar = container.querySelector<HTMLElement>(".search-bar");
  if (bar) {
    if (snap?.search) morphSearchBar(bar, snap.search, k);
    else slideIn(bar, 0, -8, 0.35, 0.05);
  }
  // El botón de columnas y filtros sale del extremo derecho de la barra
  // cuando la vista anterior no lo tenía.
  if (!snap?.hasOptionsBtn) popIn(container.querySelector("#view-options-btn"), 26, 0.22);

  const listWrap = container.querySelector<HTMLElement>(".grouped-browser__list-wrap");
  if (listWrap) {
    slideIn(listWrap, -22, 0, 0.42, 0.06);
    staggerIn([...listWrap.querySelectorAll(".group-list__item")], 16, { y: 6, step: 0.016, delay: 0.16 });
  }
  popIn(container.querySelector(".grouped-browser__toggle"), -16, 0.2);
  popIn(container.querySelector(".grouped-browser__list-sort-btn"), -10, 0.26);
}
