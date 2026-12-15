/**
 * Entrada y salida del modo cine.
 *
 * Lo que se ve en el medio lo genera entero un shader (lib/cinema-fx.ts); aquí se decide cuándo pasa cada cosa:
 *  1. La marea sale del botón y tapa la ventana. Mientras viaja no se arma nada, para que no pierda cuadros.
 *  2. Ya tapada, se oculta la app de abajo, se carga la letra y arranca el visualizador (lo que traba, se
 *     traba sin que se note).
 *  3. En cuanto el destino dibujó sus primeros cuadros, la oscuridad se abre desde el centro y lo deja ver.
 *     Si el destino es la portada, la carátula de la barra vuela hasta el centro.
 * Salir es el camino inverso: los huecos se cierran y la marea vuelve al botón.
 *
 * Sin tarjeta gráfica (o sin WebGL) es un fundido.
 */

import { getCinemaFx } from "./cinema-fx";

const COVER = 560;
const OPEN = 760;
const CLOSE = 360;
const RETRACT = 520;
/** Si el destino no avisa que ya dibujó, se muestra igual pasado este tiempo. */
const READY_LIMIT = 1400;

const easeCover = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOpen = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeAway = (t: number) => 1 - Math.pow(1 - t, 2.2);

interface Point {
  x: number;
  y: number;
}

/** Hasta dónde iba la entrada cuando se la cortó. */
export interface FxState {
  cover: number;
  open: number;
}

export interface CinemaEnterOptions {
  /** El modo cine ya armado (`.cinema`). */
  node: HTMLElement;
  /** Velocidad elegida en Configuración (0 = sin animaciones). */
  k: number;
  /** Sin tarjeta gráfica útil: solo un fundido. */
  plain: boolean;
  /** Empieza lo pesado. */
  start: () => void;
  /** La ventana quedó tapada: momento para lo que, a la vista, se notaría como un tirón. Si devuelve una
   * promesa, se la espera (con tope) antes de abrir. */
  onCovered: () => Promise<unknown> | void;
  /** Se cumple cuando el destino ya dibujó sus primeros cuadros. */
  ready: Promise<void>;
  /** El destino empieza a verse (entran los controles). */
  onReveal: () => void;
  /** La entrada terminó. */
  onDone: () => void;
}

/** Corta la entrada. Devuelve hasta dónde iba (o `null` si no hay nada que continuar). */
export type CancelEnter = () => FxState | null;

/** De dónde sale (y a dónde vuelve) la marea: el botón de modo cine, o el centro si no se ve. */
function origin(): Point {
  const r = document.querySelector<HTMLElement>("#btn-cinema")?.getBoundingClientRect();
  if (r && r.width > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}

// Un pulso en el botón: de ahí sale (o ahí se recoge) todo.
function pulseButton(delay: number) {
  document.querySelector<HTMLElement>("#btn-cinema")?.animate(
    [{ transform: "scale(1)" }, { transform: "scale(1.35)", offset: 0.4 }, { transform: "scale(1)" }],
    { duration: 380, delay: Math.max(0, delay), easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
  );
}

/** El destino se acerca mientras se abre (o se aleja al cerrar). Solo `transform`: no repinta el lienzo. */
function drift(node: HTMLElement, entering: boolean, duration: number) {
  const near = { transform: "scale(1)" };
  const far = { transform: "scale(1.09)" };
  node.querySelector<HTMLElement>(".cinema__visualizer")?.animate(entering ? [far, near] : [near, far], {
    duration,
    easing: entering ? "cubic-bezier(0.2, 0.7, 0.2, 1)" : "ease-in",
    fill: entering ? "none" : "forwards",
  });
}

/** Caja de una carátula sin contar giros (el vinilo rota y su rectángulo crece). */
function coverBox(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  const size = el.offsetWidth || r.width;
  return { left: r.left + (r.width - size) / 2, top: r.top + (r.height - size) / 2, size };
}

/** Redondeo de las esquinas, en porcentaje del lado (así vale a cualquier escala). */
function radiusPct(el: HTMLElement, size: number) {
  const v = getComputedStyle(el).borderTopLeftRadius;
  return v.endsWith("%") ? parseFloat(v) : (parseFloat(v) / size) * 100;
}

/** Giro actual en grados, entre -180 y 180 (el vinilo está girando). */
function angleOf(el: HTMLElement) {
  const m = new DOMMatrix(getComputedStyle(el).transform);
  return (Math.atan2(m.b, m.a) * 180) / Math.PI;
}

/** Quita la carátula viajera y muestra la de verdad; con `fadeMs`, fundiendo una en la otra. */
type LandCover = (fadeMs?: number) => void;

/**
 * En el destino "portada": una copia de la carátula viaja entre la barra y el centro. La caja lleva el
 * recorrido y la imagen de dentro el giro y las esquinas, para salir y llegar idéntica a la que reemplaza.
 * Con `wait`, la copia aparece primero en el centro (mientras la oscuridad se cierra alrededor) y parte
 * después: la portada no deja de verse en ningún momento. Devuelve cómo aterrizarla, o `null` si no hay de
 * dónde a dónde.
 */
function flyCover(node: HTMLElement, toCinema: boolean, duration: number, wait = 0): LandCover | null {
  if (!node.querySelector(".cinema__cover-stage.is-visible")) return null;
  const art = node.querySelector<HTMLImageElement>("#cinema-cover-art");
  const bar = document.querySelector<HTMLImageElement>("#np-cover");
  const src = node.querySelector<HTMLImageElement>("#cinema-np-cover")?.getAttribute("src") || bar?.getAttribute("src");
  if (!art || !bar || !src || bar.offsetWidth === 0) return null;
  // Quien gira es el plato que sostiene la portada (con el vinilo, la portada es su etiqueta).
  const spinner = art.closest<HTMLElement>(".cinema__platter") ?? art;
  // Al entrar, el vinilo espera quieto y derecho: empieza a girar cuando la copia aterriza.
  if (toCinema) spinner.style.animation = "none";
  // Al salir se detiene donde está, para que la copia calce con ella.
  else spinner.style.animationPlayState = "paused";
  const a = coverBox(art);
  const b = coverBox(bar);
  if (a.size === 0) return null;
  const flight = document.createElement("div");
  flight.className = "cinema-flight";
  const img = document.createElement("img");
  img.alt = "";
  img.src = src;
  flight.appendChild(img);
  Object.assign(flight.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.size}px`, height: `${a.size}px` });
  const atBar = `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(${b.size / a.size})`;
  const inBar = { transform: `rotate(${angleOf(bar)}deg)`, borderRadius: `${radiusPct(bar, b.size)}%` };
  const inCinema = { transform: `rotate(${angleOf(spinner)}deg)`, borderRadius: `${radiusPct(art, a.size)}%` };
  document.body.appendChild(flight);
  const timing: KeyframeAnimationOptions = { duration, delay: wait, easing: "cubic-bezier(0.55, 0, 0.15, 1)", fill: "both" };
  flight.animate(toCinema ? [{ transform: atBar }, { transform: "none" }] : [{ transform: "none" }, { transform: atBar }], timing);
  img.animate(toCinema ? [inBar, inCinema] : [inCinema, inBar], timing);
  // Al salir, la de verdad se ve algo atenuada por el velo de la letra: la copia sube de brillo, sin golpe.
  if (!toCinema) img.animate([{ opacity: 0.65 }, { opacity: 1 }], { duration: duration * 0.4, delay: wait, easing: "ease-out", fill: "backwards" });
  // Con espera, la de verdad se va apagando con el resto mientras la copia aparece encima.
  if (wait > 0) flight.animate([{ opacity: 0 }, { opacity: 1 }], { duration: wait * 0.7, easing: "ease-out" });
  else art.style.visibility = "hidden";
  return (fadeMs = 0) => {
    art.style.removeProperty("visibility");
    spinner.style.removeProperty("animation");
    if (fadeMs <= 0) return flight.remove();
    const out = flight.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fadeMs, easing: "ease-in-out", fill: "forwards" });
    out.onfinish = out.oncancel = () => flight.remove();
  };
}

export function playCinemaEnter(opts: CinemaEnterOptions): CancelEnter {
  const { node, k } = opts;
  if (k === 0) {
    opts.start();
    opts.onCovered();
    opts.onReveal();
    const timer = window.setTimeout(opts.onDone, 0);
    return () => {
      window.clearTimeout(timer);
      return null;
    };
  }
  let cancelled = false;
  const timers: number[] = [];
  const later = (ms: number, fn: () => void) => timers.push(window.setTimeout(() => !cancelled && fn(), ms));
  const stopTimers = () => {
    cancelled = true;
    timers.forEach((t) => window.clearTimeout(t));
  };

  const fx = opts.plain ? null : getCinemaFx();
  if (!fx) {
    opts.onReveal();
    node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 * k, easing: "ease-out" });
    later(340 * k, () => {
      opts.start();
      opts.onCovered();
      opts.onDone();
    });
    return () => {
      stopTimers();
      return null;
    };
  }

  const o = origin();
  node.style.opacity = "0";
  fx.show(o, 0, 0);
  const covered = fx.to("cover", 1, COVER * k, easeCover);
  pulseButton(0);
  const landCover = flyCover(node, true, (COVER + 120) * k);

  let finished = false;
  const pause = (ms: number) => new Promise<void>((res) => later(ms, res));
  // Dos cuadros (o su tope, si la ventana no los está dando).
  const painted = () => new Promise<void>((res) => (requestAnimationFrame(() => requestAnimationFrame(() => res())), later(120, res)));
  const settled = covered.then(async () => {
    if (cancelled) return;
    node.style.removeProperty("opacity");
    const loading = opts.onCovered();
    opts.start();
    await Promise.race([Promise.resolve(loading), pause(300)]);
    // Lo recién puesto (la letra) se acomoda y se pinta todavía tapado.
    await painted();
  });
  const limit = pause(READY_LIMIT + COVER * k);
  void Promise.all([settled, Promise.race([opts.ready, limit])]).then(() => {
    if (cancelled) return;
    opts.onReveal();
    drift(node, true, (OPEN + 200) * k);
    void fx.to("open", 1, OPEN * k, easeOpen).then(() => {
      if (cancelled) return;
      finished = true;
      // La copia se queda encima hasta que todo está abierto, y recién ahí se funde con la de verdad.
      landCover?.(280 * k);
      fx.hide();
      opts.onDone();
    });
  });

  return () => {
    const reached = finished ? null : fx.state();
    stopTimers();
    landCover?.();
    return reached;
  };
}

export interface CinemaLeaveOptions {
  node: HTMLElement;
  k: number;
  plain: boolean;
  /** Lo que devolvió la cancelación de la entrada, si se cerró antes de que terminara. */
  from: FxState | null;
  onDone: () => void;
}

export function playCinemaLeave(opts: CinemaLeaveOptions): void {
  const { node, k } = opts;
  if (k === 0) return opts.onDone();
  const fx = opts.plain ? null : getCinemaFx();
  if (!fx) {
    const fade = node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260 * k, delay: 90 * k, easing: "ease-in", fill: "forwards" });
    fade.onfinish = opts.onDone;
    fade.oncancel = opts.onDone;
    return;
  }
  const o = origin();
  const from = opts.from ?? { cover: 1, open: 1 };
  fx.show(o, from.cover, from.open);
  // Cortada antes de tapar la ventana: el modo cine todavía no se veía y la marea vuelve desde donde iba.
  const hidden = from.cover < 0.999;
  if (hidden) node.style.opacity = "0";

  const open = !hidden && from.open > 0.001;
  const closing = open ? Math.max(120, CLOSE * from.open) * k : 0;
  const ms = Math.max(160, RETRACT * from.cover) * k;
  const landCover = hidden ? null : flyCover(node, false, ms, closing);

  const retract = () => {
    node.style.opacity = "0";
    pulseButton(ms - 160);
    void fx.to("cover", 0, ms, easeAway).then(() => {
      landCover?.();
      fx.hide();
      opts.onDone();
    });
  };

  if (!open) return retract();
  drift(node, false, closing);
  void fx.to("open", 0, closing, easeOpen).then(retract);
}
