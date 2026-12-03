/**
 * Entrada y salida del modo cine.
 *
 * Entrar son dos tiempos:
 *  1. La ola: un disco oscuro con un filo de color sale del botón y cubre la ventana. Mientras crece se arma
 *     lo pesado (el visualizador); ya tapada la ventana, se oculta la app de abajo y se carga la letra.
 *  2. El destino nace de su propia luz: en cuanto dibujó sus primeros cuadros, aparece primero lo más
 *     brillante y después las sombras. Como parte de la imagen real, se adapta sola a cada visualizador.
 *     Si el destino es la portada, la carátula de la barra vuela hasta el centro.
 * Salir es el camino inverso: lo oscuro se apaga primero, lo brillante al final, y la ola vuelve al botón.
 *
 * Es liviana a propósito: la ola y la carátula solo cambian `transform`/`opacity` (los mueve el compositor,
 * aunque el hilo principal esté ocupado), no hay lienzos ni shaders propios ni nada que calcular por cuadro.
 */

const WAVE_PX = 256;
/** Parte del disco que es opaca (ver `.cinema-wave` en global.css). */
const WAVE_CORE = 0.7;
const WAVE_IN = 430;
const EMERGE = 760;
const SINK = 240;
const WAVE_OUT = 430;
/** Si el destino no avisa que ya dibujó, se muestra igual pasado este tiempo. */
const READY_LIMIT = 1400;

interface Point {
  x: number;
  y: number;
}

export interface CinemaEnterOptions {
  /** El modo cine ya armado (`.cinema`). */
  node: HTMLElement;
  /** Velocidad elegida en Configuración (0 = sin animaciones). */
  k: number;
  /** Sin tarjeta gráfica útil: solo un fundido. */
  plain: boolean;
  /** Empieza lo pesado. Se llama con la ola ya en marcha. */
  start: () => void;
  /** La ventana quedó tapada: momento para lo que, a la vista, se notaría como un tirón. */
  onCovered: () => void;
  /** Se cumple cuando el destino ya dibujó sus primeros cuadros. */
  ready: Promise<void>;
  /** El destino empieza a verse (entran los controles). */
  onReveal: () => void;
  /** La entrada terminó. */
  onDone: () => void;
}

/** Corta la entrada. Devuelve el tamaño de la ola si el destino todavía no se había visto (si no, `null`). */
export type CancelEnter = () => number | null;

/** De dónde sale (y a dónde vuelve) la ola: el botón de modo cine, o el centro si no se ve. */
function origin(): Point {
  const r = document.querySelector<HTMLElement>("#btn-cinema")?.getBoundingClientRect();
  if (r && r.width > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}

/** Escala con la que la parte opaca del disco llega a la esquina más lejana. */
function fullScale(o: Point) {
  const reach = Math.hypot(Math.max(o.x, window.innerWidth - o.x), Math.max(o.y, window.innerHeight - o.y));
  return ((reach + 8) * 2) / (WAVE_PX * WAVE_CORE);
}

const SMALL = 0.12;

function makeWave(o: Point): HTMLElement {
  const wave = document.createElement("div");
  wave.className = "cinema-wave";
  wave.setAttribute("aria-hidden", "true");
  wave.style.left = `${o.x}px`;
  wave.style.top = `${o.y}px`;
  document.body.appendChild(wave);
  return wave;
}

// La app de abajo se aleja un poco al abrir (y vuelve al cerrar): da profundidad.
function recedeApp(entering: boolean, o: Point, duration: number, delay = 0) {
  const shell = document.querySelector<HTMLElement>(".app-shell");
  if (!shell) return;
  const away = { transform: "scale(0.955)", opacity: 0.45 };
  const here = { transform: "scale(1)", opacity: 1 };
  shell.style.transformOrigin = `${o.x}px ${o.y}px`;
  shell.animate(entering ? [here, away] : [away, here], {
    duration,
    delay,
    easing: "cubic-bezier(0.3, 0.6, 0.2, 1)",
    fill: entering ? "none" : "backwards",
  });
  window.setTimeout(() => shell.style.removeProperty("transform-origin"), duration + delay + 80);
}

// Un pulso en el botón: de ahí sale (o ahí se recoge) todo.
function pulseButton(delay: number) {
  document.querySelector<HTMLElement>("#btn-cinema")?.animate(
    [{ transform: "scale(1)" }, { transform: "scale(1.35)", offset: 0.4 }, { transform: "scale(1)" }],
    { duration: 380, delay: Math.max(0, delay), easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
  );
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
 * Devuelve cómo aterrizarla, o `null` si no hay de dónde a dónde.
 */
function flyCover(node: HTMLElement, toCinema: boolean, duration: number): LandCover | null {
  if (!node.querySelector(".cinema__cover-stage.is-visible")) return null;
  const art = node.querySelector<HTMLImageElement>("#cinema-cover-art");
  const bar = document.querySelector<HTMLImageElement>("#np-cover");
  const src = node.querySelector<HTMLImageElement>("#cinema-np-cover")?.getAttribute("src") || bar?.getAttribute("src");
  if (!art || !bar || !src || bar.offsetWidth === 0) return null;
  // Al entrar, el vinilo espera quieto y derecho: empieza a girar cuando la copia aterriza.
  if (toCinema) art.style.animation = "none";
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
  const inCinema = { transform: `rotate(${angleOf(art)}deg)`, borderRadius: `${radiusPct(art, a.size)}%` };
  document.body.appendChild(flight);
  const timing: KeyframeAnimationOptions = { duration, easing: "cubic-bezier(0.55, 0, 0.15, 1)", fill: "both" };
  flight.animate(toCinema ? [{ transform: atBar }, { transform: "none" }] : [{ transform: "none" }, { transform: atBar }], timing);
  img.animate(toCinema ? [inBar, inCinema] : [inCinema, inBar], timing);
  // Al salir, la de verdad se ve algo atenuada por el velo de la letra: la copia sube de brillo, sin golpe.
  if (!toCinema) img.animate([{ opacity: 0.65 }, { opacity: 1 }], { duration: duration * 0.4, easing: "ease-out" });
  art.style.visibility = "hidden";
  return (fadeMs = 0) => {
    art.style.removeProperty("visibility");
    art.style.removeProperty("animation");
    if (fadeMs <= 0) return flight.remove();
    const out = flight.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fadeMs, easing: "ease-in-out", fill: "forwards" });
    out.onfinish = out.oncancel = () => flight.remove();
  };
}

/** El destino aparece desde su propia luz: con mucho contraste y poco brillo solo asoma lo más claro. */
function emerge(node: HTMLElement, duration: number) {
  const easing = "cubic-bezier(0.25, 0.6, 0.3, 1)";
  const cover = node.querySelector<HTMLElement>(".cinema__cover-stage.is-visible .cinema__cover-stage-bg");
  cover?.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing, fill: "backwards" });
  const canvas = node.querySelector<HTMLCanvasElement>("#cinema-canvas");
  if (!canvas || canvas.classList.contains("is-hidden-viz")) return;
  const frames = canvas.classList.contains("is-blurred")
    ? [
        { filter: "blur(24px) brightness(0)", transform: "scale(1.09)" },
        { filter: "blur(24px) brightness(0.6)", transform: "scale(1)" },
      ]
    : [
        { filter: "brightness(0) contrast(2.6)", transform: "scale(1.09)" },
        { filter: "brightness(0.78) contrast(1.75)", transform: "scale(1.03)", offset: 0.4 },
        { filter: "brightness(1) contrast(1)", transform: "scale(1)" },
      ];
  // Arranque más pausado que el del resto: así se alcanza a ver que primero asoman las luces.
  canvas.animate(frames, { duration, easing: "cubic-bezier(0.4, 0.1, 0.4, 1)", fill: "backwards" });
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

  if (opts.plain) {
    opts.onReveal();
    node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 * k, easing: "ease-out" });
    later(340 * k, () => {
      opts.start();
      opts.onCovered();
      opts.onDone();
    });
    return () => {
      cancelled = true;
      timers.forEach((t) => window.clearTimeout(t));
      return null;
    };
  }

  const o = origin();
  const wave = makeWave(o);
  const full = fullScale(o);
  // Latido en el centro por si el visualizador tarda (equipo lento): empieza solo cuando la ola ya cubrió.
  const pulse = document.createElement("div");
  pulse.className = "cinema-wave-pulse";
  pulse.style.animationDelay = `${(WAVE_IN * k + 200) / 1000}s`;
  document.body.appendChild(pulse);
  node.style.opacity = "0";
  const grow = wave.animate([{ transform: `scale(${SMALL})` }, { transform: `scale(${full})` }], {
    duration: WAVE_IN * k,
    easing: "cubic-bezier(0.5, 0, 0.2, 1)",
    fill: "forwards",
  });
  recedeApp(true, o, WAVE_IN * k);
  pulseButton(0);
  const landCover = flyCover(node, true, (WAVE_IN + 120) * k);

  // Dos cuadros: la ola ya está en manos del compositor antes de ocupar el hilo principal.
  let started = false;
  const startOnce = () => {
    if (started || cancelled) return;
    started = true;
    opts.start();
  };
  requestAnimationFrame(() => requestAnimationFrame(startOnce));
  later(120, startOnce);

  let revealed = false;
  // Antes que lo de abajo: ocultar la app cuesta un instante, y aquí la tapa la ola.
  void grow.finished.then(() => !cancelled && opts.onCovered()).catch(() => {});
  const limit = new Promise<void>((res) => later(READY_LIMIT + WAVE_IN * k, res));
  void Promise.all([grow.finished.catch(() => {}), Promise.race([opts.ready, limit])]).then(() => {
    if (cancelled) return;
    revealed = true;
    node.style.removeProperty("opacity");
    wave.remove();
    pulse.remove();
    opts.onReveal();
    emerge(node, EMERGE * k);
    // La carátula aterriza un instante después de que aparezca su fondo.
    if (landCover) later(140 * k, () => landCover(280 * k));
    later(EMERGE * k, opts.onDone);
  });

  return () => {
    const covering = revealed ? null : new DOMMatrix(getComputedStyle(wave).transform).a;
    cancelled = true;
    timers.forEach((t) => window.clearTimeout(t));
    grow.cancel();
    wave.remove();
    pulse.remove();
    landCover?.();
    return covering;
  };
}

export interface CinemaLeaveOptions {
  node: HTMLElement;
  k: number;
  plain: boolean;
  /** Lo que devolvió la cancelación de la entrada, si se cerró antes de ver el destino. */
  covering: number | null;
  onDone: () => void;
}

export function playCinemaLeave(opts: CinemaLeaveOptions): void {
  const { node, k, covering } = opts;
  if (k === 0) return opts.onDone();
  if (opts.plain) {
    const fade = node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260 * k, delay: 90 * k, easing: "ease-in", fill: "forwards" });
    fade.onfinish = opts.onDone;
    fade.oncancel = opts.onDone;
    return;
  }
  const o = origin();
  const full = fullScale(o);

  const collapse = (from: number, ms: number) => {
    const wave = makeWave(o);
    const shrink = wave.animate([{ transform: `scale(${from})` }, { transform: "scale(0)" }], {
      duration: ms,
      easing: "cubic-bezier(0.55, 0, 0.35, 1)",
      fill: "forwards",
    });
    recedeApp(false, o, ms);
    pulseButton(ms - 160);
    const end = () => {
      wave.remove();
      opts.onDone();
    };
    shrink.onfinish = end;
    shrink.oncancel = end;
  };

  // Se cerró antes de llegar a ver nada: la ola vuelve desde donde iba.
  if (covering !== null) {
    node.style.opacity = "0";
    return collapse(covering, WAVE_OUT * 0.7 * k);
  }

  const lead = 60 * k;
  const canvas = node.querySelector<HTMLCanvasElement>("#cinema-canvas");
  if (canvas && !canvas.classList.contains("is-hidden-viz")) {
    const frames = canvas.classList.contains("is-blurred")
      ? [{ filter: "blur(24px) brightness(0.6)" }, { filter: "blur(24px) brightness(0)" }]
      : [
          { filter: "brightness(1) contrast(1)", transform: "scale(1)" },
          { filter: "brightness(0.78) contrast(1.75)", transform: "scale(1.02)", offset: 0.55 },
          { filter: "brightness(0) contrast(2.6)", transform: "scale(1.05)" },
        ];
    canvas.animate(frames, { duration: SINK * k, delay: lead, easing: "ease-in", fill: "forwards" });
  }
  window.setTimeout(() => {
    const landCover = flyCover(node, false, WAVE_OUT * k);
    // La ola nace cubriéndolo todo, detrás del modo cine (mismo negro), que se funde sobre ella.
    node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 130 * k, easing: "ease-out", fill: "forwards" });
    collapse(full, WAVE_OUT * k);
    if (landCover) window.setTimeout(() => landCover(), WAVE_OUT * k);
  }, lead + SINK * k);
}
