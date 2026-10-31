import { animate } from "motion";
import { clearAfter, popIn, slideIn, speedFactor, staggerIn, visibleCount } from "./motion";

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
  /** Copias de lo que tenía la vista a los lados de la barra, para despedirlo con un fundido. */
  ghosts: { kind: "toggle" | "hint"; node: HTMLElement; rect: DOMRect }[];
  /** Dónde estaba la vista: los fantasmas no pueden pintarse fuera de ella (sobre el panel lateral). */
  bounds: DOMRect;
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
    bounds: container.getBoundingClientRect(),
    ghosts: (
      [
        ["toggle", container.querySelector<HTMLElement>(".grouped-browser__toggle")],
        ["hint", container.querySelector<HTMLElement>(".view-hint")],
      ] as const
    ).flatMap(([kind, el]) => {
      const rect = el?.getBoundingClientRect();
      return el && rect && rect.width > 0 ? [{ kind, node: el.cloneNode(true) as HTMLElement, rect }] : [];
    }),
    faded: Promise.all(fades).then(() => {
      targets.forEach((t) => (t.style.opacity = "0"));
    }),
  };
}

/** La vista nueva no llegó (error): se deshace el desvanecido. */
export function discardSnapshot(container: HTMLElement) {
  armed?.disconnect();
  armed = null;
  contentOf(container).forEach((t) => t.style.removeProperty("opacity"));
}

function clearInline(el: HTMLElement, ...props: string[]) {
  props.forEach((p) => el.style.removeProperty(p));
}

const MORPH_STEPS = 12;
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3);

/**
 * La barra de búsqueda viaja desde donde estaba hasta donde queda. Solo usa
 * `transform` (corre en el compositor, no se traba aunque el hilo principal
 * esté armando filas): se traslada y se estira, y sus partes (lupa, texto,
 * botón) se contra-estiran para no deformarse. Si no cambia de lugar ni de
 * ancho, o venía de fuera de la vista (scroll), no se mueve.
 */
function morphSearchBar(bar: HTMLElement, from: NonNullable<ViewSnapshot["search"]>, k: number) {
  const target = bar.getBoundingClientRect();
  if (target.width === 0) return;
  const dx = from.left - target.left;
  const dy = from.top - target.top;
  const sx0 = from.width / target.width;
  if (Math.abs(dx) < 3 && Math.abs(dy) < 3 && Math.abs(sx0 - 1) < 0.01) return;
  // Una diferencia de pocos píxeles de ancho es la barra de scroll de la vista
  // que aparece o desaparece mientras llegan los datos: no es un cambio de lugar.
  if (Math.abs(dy) < 3 && Math.abs(dx) <= 20 && Math.abs(from.width - target.width) <= 20) return;
  // Venía de otro lado de la pantalla (no estaba a la vista): aparece en su lugar.
  if (from.top < 0 || Math.abs(dy) > 120) return;

  const frames = (counter: boolean) => {
    const out: Keyframe[] = [];
    for (let i = 0; i <= MORPH_STEPS; i++) {
      const e = easeOutCubic(i / MORPH_STEPS);
      const sx = sx0 + (1 - sx0) * e;
      out.push({
        transform: counter ? `scaleX(${1 / sx})` : `translate(${dx * (1 - e)}px, ${dy * (1 - e)}px) scaleX(${sx})`,
        offset: i / MORPH_STEPS,
      });
    }
    return out;
  };
  const options: KeyframeAnimationOptions = { duration: 230 * k, easing: "linear" };
  bar.style.transformOrigin = "0 0";
  bar.style.willChange = "transform";
  bar.animate(frames(false), options);
  [...bar.children].forEach((child, i, all) => {
    const el = child as HTMLElement;
    el.style.transformOrigin = i === all.length - 1 && el.tagName === "BUTTON" ? "100% 50%" : "0 50%";
    el.animate(frames(true), options);
  });
  window.setTimeout(() => {
    bar.style.removeProperty("transform-origin");
    bar.style.removeProperty("will-change");
    [...bar.children].forEach((c) => (c as HTMLElement).style.removeProperty("transform-origin"));
  }, 230 * k + 60);
}

/** Aparece sin moverse (para lo que está pegado a la barra de búsqueda). */
function fadeOnly(el: Element | null | undefined, k: number, delay: number) {
  if (!el) return;
  (el as HTMLElement).style.opacity = "0";
  const a = animate(el, { opacity: [0, 1] }, { duration: 0.16 * k, delay: delay * k, ease: "easeOut" });
  clearAfter(a, [el]);
}

/** Lo que había alrededor de la barra y ya no está se va con un fundido corto (no desaparece de golpe). */
function ghostOut(ghost: HTMLElement, r: DOMRect, bounds: DOMRect, k: number) {
  ghost.removeAttribute("id");
  // Solo se ve la parte que estaba dentro de la vista: un botón asomando por el
  // borde (lista cerrada) no puede quedar pintado encima del panel lateral.
  const cut = (v: number) => Math.max(0, v);
  const clip = `inset(${cut(bounds.top - r.top)}px ${cut(r.right - bounds.right)}px ${cut(r.bottom - bounds.bottom)}px ${cut(bounds.left - r.left)}px)`;
  if (cut(bounds.left - r.left) >= r.width) return;
  ghost.style.cssText += `;position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;margin:0;pointer-events:none;z-index:50;transform:none;opacity:1;clip-path:${clip}`;
  document.body.appendChild(ghost);
  const a = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 130 * k, easing: "ease-in", fill: "forwards" });
  a.onfinish = () => ghost.remove();
  a.oncancel = () => ghost.remove();
}

/** El texto nuevo aparece subiendo unos píxeles (nada de saltos secos). */
function swapText(el: HTMLElement, k: number, delay: number) {
  el.style.opacity = "0";
  const a = animate(el, { opacity: [0, 1], y: [7, 0] }, { duration: 0.3 * k, delay: delay * k, ease: [0.2, 0.8, 0.2, 1] });
  clearAfter(a, [el], ["opacity", "transform"]);
}

// Lo que NO depende de los datos (título, descripción, barra de búsqueda, botones
// de al lado) entra en el mismo instante en que se arma la vista, antes de que se
// pinte el primer cuadro: así la barra nunca se ve un momento en su lugar final
// y después salta al de partida. Lo que sí depende de los datos (tabla, lista)
// entra después, en `playViewEnter`.
let armed: MutationObserver | null = null;
let earlyDone = false;

function earlyEnter(container: HTMLElement, snap: ViewSnapshot | null, kind: string) {
  earlyDone = true;
  const k = speedFactor();
  if (k === 0) return;
  const same = !!snap && snap.kind === kind;

  // Lo que la vista anterior tenía a los lados de la barra y esta no (botón de la
  // lista, descripción) se despide con un fundido.
  for (const g of snap?.ghosts ?? []) {
    const stays = g.kind === "toggle" ? container.querySelector(".grouped-browser__toggle") : container.querySelector(".view-hint");
    if (!stays && snap) ghostOut(g.node, g.rect, snap.bounds, k);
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
  // lugar ni de ancho, no se mueve).
  const bar = container.querySelector<HTMLElement>(".search-bar");
  if (bar) {
    if (snap?.search && !same) morphSearchBar(bar, snap.search, k);
    else if (!snap) slideIn(bar, 0, -8, 0.35, 0.05);
  }

  if (!same) {
    // Los botones que la vista anterior no tenía solo aparecen (sin moverse:
    // se mueven la barra y la lista).
    if (!snap?.hasOptionsBtn) fadeOnly(container.querySelector("#view-options-btn"), k, 0.14);
    if (!snap?.hasToggle) fadeOnly(container.querySelector(".grouped-browser__toggle"), k, 0.14);
  }
}

/**
 * Llamar justo ANTES de pedir la vista nueva: en cuanto su estructura llega al
 * contenedor se arranca la parte de la entrada que no espera datos.
 */
export function armViewEnter(container: HTMLElement, snap: ViewSnapshot | null, kind: string) {
  armed?.disconnect();
  earlyDone = false;
  const observer = new MutationObserver((records) => {
    if (!records.some((r) => r.addedNodes.length > 0)) return;
    observer.disconnect();
    if (armed === observer) armed = null;
    earlyEnter(container, snap, kind);
  });
  observer.observe(container, { childList: true });
  armed = observer;
}

/** Entrada de la vista nueva: llamar cuando ya está armada con sus datos. */
export function playViewEnter(container: HTMLElement, snap: ViewSnapshot | null, kind: string) {
  const k = speedFactor();
  const content = contentOf(container);
  if (armed) {
    // Nada alcanzó a dispararla (vista que no cambió el contenedor): se hace ahora.
    armed.disconnect();
    armed = null;
    if (!earlyDone) earlyEnter(container, snap, kind);
  }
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

  if (listWrap) {
    if (same) {
      // Misma interfaz: solo entran los elementos de la lista, de a uno.
      {
        const its = [...listWrap.querySelectorAll(".group-list__item")];
        staggerIn(its, visibleCount(its), { y: 6, step: 0.014, delay: 0.04 });
      }
    } else {
      slideIn(listWrap, -22, 0, 0.42, 0.06);
      {
        const its = [...listWrap.querySelectorAll(".group-list__item")];
        staggerIn(its, visibleCount(its), { y: 6, step: 0.016, delay: 0.16 });
      }
      popIn(container.querySelector(".grouped-browser__list-sort-btn"), -10, 0.26);
    }
  }
}
