import { animate } from "motion";
import { clearAfter, popIn, slideIn, speedFactor, staggerIn } from "./motion";

// Cambio de vista (Biblioteca, "Ver por", inteligentes, playlists) sin salto.
// Solo se mueve lo que de verdad cambia de una interfaz a la otra:
//  - lo que es igual en las dos (título, barra de búsqueda, botón de la lista)
//    se queda quieto, y si cambia de lugar viaja hasta el nuevo (sin parpadear);
//  - el contenido (tabla, lista) se desvanece rápido y la nueva entra;
//  - entre vistas con la MISMA interfaz (dos de "Ver por", dos inteligentes)
//    solo cambia el contenido y el texto del título.
// El contenedor nunca se desvanece entero (dejaba ver el fondo negro un instante).
// Las filas de canciones las anima la propia tabla (ver track-table.ts).

export interface ViewSnapshot {
  /** Familia de interfaz de la vista que se va ("flat", "grouped", "smart", "playlist"). */
  kind: string;
  title: string | null;
  hint: string | null;
  search: { left: number; top: number; width: number } | null;
  hasOptionsBtn: boolean;
  hasToggle: boolean;
  /** El cartel "Elegí un elemento…" se veía (si el nuevo también lo muestra, no se reinicia). */
  hintShown: boolean;
  /** Se resuelve cuando el contenido viejo ya se desvaneció. */
  faded: Promise<void>;
}

/** Lo que cambia de una vista a otra (todo lo demás es "marco" y no se desvanece). */
const CONTENT = "#track-table-container, .grouped-browser__list-wrap, .grouped-browser__hint";

/** Cuánto tarda en desvanecerse el contenido viejo (s, antes de aplicar la velocidad). */
const FADE_OUT = 0.1;

function contentOf(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(CONTENT)];
}

/**
 * Foto de la vista actual y salida rápida de su contenido: llamar ANTES de
 * reemplazar el contenedor y esperar `faded`. No se copia nada del DOM (una
 * copia de cientos de filas y portadas era lo que hacía lento cada clic).
 */
export function snapshotView(container: HTMLElement, kind: string): ViewSnapshot | null {
  const k = speedFactor();
  if (k === 0 || !container.firstElementChild) return null;
  const sr = container.querySelector<HTMLElement>(".search-bar")?.getBoundingClientRect();
  // El cartel de "Ver por" sin elemento elegido no se desvanece: si la vista
  // nueva también lo muestra, se queda quieto.
  const hintShown = !!container.querySelector(".grouped-browser__hint:not([hidden])");
  const targets = contentOf(container).filter((t) => !(hintShown && t.classList.contains("grouped-browser__hint")));
  const fades = targets.map((t) => animate(t, { opacity: [1, 0] }, { duration: FADE_OUT * k, ease: "easeIn" }).finished);
  return {
    kind,
    title: container.querySelector("h1")?.textContent ?? null,
    hint: container.querySelector(".view-hint")?.textContent ?? null,
    search: sr ? { left: sr.left, top: sr.top, width: sr.width } : null,
    hasOptionsBtn: !!container.querySelector("#view-options-btn"),
    hasToggle: !!container.querySelector(".grouped-browser__toggle"),
    hintShown,
    faded: Promise.all(fades).then(() => {
      targets.forEach((t) => (t.style.opacity = "0"));
    }),
  };
}

/** La vista nueva no llegó (error): se deshace el desvanecido. */
export function discardSnapshot(container: HTMLElement) {
  contentOf(container).forEach((t) => t.style.removeProperty("opacity"));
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
  // su lugar final todo es lineal (ancho y desplazamiento), sin saltos. En
  // "Ver por" la barra es `flex: 1` (su ancho no cuenta): se suelta mientras viaja.
  bar.style.flex = "0 0 auto";
  bar.style.width = `${from.width}px`;
  const start = bar.getBoundingClientRect();
  const dx = from.left - start.left;
  if (widthDiff < 3 && Math.abs(dx) < 3 && Math.abs(dy) < 3) {
    clearInline(bar, "width", "flex");
    return;
  }
  const controls = animate(
    bar,
    { width: [`${from.width}px`, `${target.width}px`], x: [dx, 0], y: [dy, 0] },
    { duration: 0.46 * k, ease: [0.2, 0.8, 0.2, 1] }
  );
  clearAfter(controls, [bar], ["width", "transform", "flex"]);
}

/** El texto nuevo aparece subiendo unos píxeles (nada de saltos secos). */
function swapText(el: HTMLElement, k: number, delay: number) {
  el.style.opacity = "0";
  const a = animate(el, { opacity: [0, 1], y: [7, 0] }, { duration: 0.3 * k, delay: delay * k, ease: [0.2, 0.8, 0.2, 1] });
  clearAfter(a, [el], ["opacity", "transform"]);
}

/** Entrada de la vista nueva: llamar cuando ya está armada. */
export function playViewEnter(container: HTMLElement, snap: ViewSnapshot | null, kind: string) {
  const k = speedFactor();
  const content = contentOf(container);
  if (k === 0) {
    content.forEach((t) => t.style.removeProperty("opacity"));
    return;
  }
  const same = !!snap && snap.kind === kind;
  // Seguro: pase lo que pase, el contenido no puede quedar invisible.
  window.setTimeout(() => content.forEach((t) => t.style.removeProperty("opacity")), 1500);

  // El contenido nuevo aparece (la lista de "Ver por" lo hace por su cuenta
  // cuando la interfaz cambió).
  const listWrap = container.querySelector(".grouped-browser.is-list-hidden")
    ? null
    : container.querySelector<HTMLElement>(".grouped-browser__list-wrap");
  for (const t of content) {
    if (t === listWrap && !same) continue;
    if (same && snap?.hintShown && t.classList.contains("grouped-browser__hint") && !t.hidden) continue;
    const fade = animate(t, { opacity: [0, 1] }, { duration: 0.2 * k, ease: "easeOut" });
    clearAfter(fade, [t], ["opacity"]);
  }

  // Título y descripción: no se mueven de lugar; si cambia el texto, el nuevo
  // sube suave desde un poco más abajo.
  const h1 = container.querySelector<HTMLElement>("h1");
  if (h1) {
    if (!snap) slideIn(h1, -14, 0, 0.4, 0.04);
    else if (snap.title !== h1.textContent) swapText(h1, k, 0);
  }
  const hint = container.querySelector<HTMLElement>(".view-hint");
  if (hint && snap && snap.hint !== hint.textContent) swapText(hint, k, 0.06);

  // La barra de búsqueda viaja de donde estaba a donde queda (si no cambia de
  // lugar ni de ancho, no se mueve): también entre vistas de la misma familia,
  // porque la lista de "Ver por" abierta o cerrada la desplaza.
  const bar = container.querySelector<HTMLElement>(".search-bar");
  if (bar) {
    if (snap?.search) morphSearchBar(bar, snap.search, k);
    else if (!same) slideIn(bar, 0, -8, 0.35, 0.05);
  }

  if (same) {
    // Misma interfaz: solo entran los elementos de la lista, de a uno.
    if (listWrap) staggerIn([...listWrap.querySelectorAll(".group-list__item")], 14, { y: 6, step: 0.014, delay: 0.04 });
    return;
  }

  // Los botones que la vista anterior no tenía salen de su costado.
  if (!snap?.hasOptionsBtn) popIn(container.querySelector("#view-options-btn"), 26, 0.22);
  if (!snap?.hasToggle) popIn(container.querySelector(".grouped-browser__toggle"), -16, 0.2);

  if (listWrap) {
    slideIn(listWrap, -22, 0, 0.42, 0.06);
    staggerIn([...listWrap.querySelectorAll(".group-list__item")], 16, { y: 6, step: 0.016, delay: 0.16 });
    popIn(container.querySelector(".grouped-browser__list-sort-btn"), -10, 0.26);
  }
}
