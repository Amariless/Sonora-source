// Revelado orgánico para abrir/cerrar el modo cine: en vez de un círculo
// perfecto, una mancha de bordes irregulares (lóbulos que cambian mientras
// crece) que sale del botón. Alrededor van dos capas de color que la siguen
// con otra forma y otro ritmo, así el borde se ve como un líquido con grosor
// distinto en cada lado. Cada apertura sale diferente (las ondas se sortean).
// Al cerrar la mancha se recoge girando, como un remolino, hacia el botón.

export interface Origin {
  x: number;
  y: number;
}

interface Shape {
  /** Número de lóbulos de cada onda. */
  k: number[];
  amp: number[];
  phase: number[];
  /** Cuánto avanza la fase con el tiempo (rad por unidad de progreso). */
  drift: number[];
}

const POINTS = 128;

function makeShape(): Shape {
  const k = [2, 3, 4, 6, 9];
  const raw = k.map((_, i) => (0.5 + Math.random()) / (1 + i * 0.55));
  const total = raw.reduce((a, b) => a + b, 0);
  return {
    k,
    amp: raw.map((a) => a / total),
    phase: k.map(() => Math.random() * Math.PI * 2),
    drift: k.map(() => (Math.random() < 0.5 ? -1 : 1) * (1.2 + Math.random() * 2.4)),
  };
}

/** Radios de una mancha de radio medio `r`, uno por punto del contorno. */
function radii(r: number, irregularity: number, s: Shape, p: number, swirl: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < POINTS; i++) {
    const a = (i / POINTS) * Math.PI * 2;
    let v = 0;
    for (let j = 0; j < s.k.length; j++) v += s.amp[j] * Math.sin(s.k[j] * (a + swirl) + s.phase[j] + s.drift[j] * p);
    out.push(Math.max(0, r * (1 + irregularity * v)));
  }
  return out;
}

/** Ruido suave de -1 a 1 por punto (para variar el grosor de las bandas). */
function noise(s: Shape, p: number): number[] {
  return radii(1, 1, s, p, 0).map((x) => x - 1);
}

const edge = (o: Origin, rs: number[], i: number) => {
  const a = (i / POINTS) * Math.PI * 2;
  return `${(o.x + rs[i] * Math.cos(a)).toFixed(1)} ${(o.y + rs[i] * Math.sin(a)).toFixed(1)}`;
};
/** Contorno cerrado en sintaxis de `path()`. */
function ring(o: Origin, rs: number[]): string {
  let d = `M${edge(o, rs, 0)}`;
  for (let i = 1; i < POINTS; i++) d += `L${edge(o, rs, i)}`;
  return `${d}Z`;
}
/** Polígono CSS de una mancha. */
function blob(o: Origin, r: number, irregularity: number, s: Shape, p: number, swirl: number): string {
  if (r < 0.5) return `circle(0px at ${o.x}px ${o.y}px)`;
  const rs = radii(r, irregularity, s, p, swirl);
  const pts: string[] = [];
  for (let i = 0; i < POINTS; i++) pts.push(edge(o, rs, i).replace(" ", "px ") + "px");
  return `polygon(${pts.join(",")})`;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export interface BlobOptions {
  /** Capa que se recorta con la mancha (el modo cine). */
  node: HTMLElement;
  origin: Origin;
  /** Radio que cubre toda la pantalla desde el origen. */
  full: number;
  direction: "in" | "out";
  /** ms, ya multiplicados por la velocidad elegida. */
  duration: number;
  /** ms de espera antes de empezar (la capa queda tal cual hasta entonces). */
  delay?: number;
  onDone: () => void;
}

function makeRim(className: string, z: number, background: string): HTMLDivElement {
  const el = document.createElement("div");
  el.className = className;
  el.style.cssText = `position:fixed;inset:0;z-index:${z};pointer-events:none;background:${background};opacity:0`;
  document.body.appendChild(el);
  return el;
}

/** Corre el revelado. Devuelve una función que lo corta en seco. */
export function playBlob(opts: BlobOptions): () => void {
  const { node, origin: o, full, direction, duration, onDone } = opts;
  const delay = opts.delay ?? 0;
  const entering = direction === "in";

  const body = makeShape();
  const rim = makeShape();
  const hot = makeShape();
  const x = `${o.x}px ${o.y}px`;
  // Las capas de color: un degradado en giro alrededor del botón, con el color
  // de la portada virando hacia rosa y celeste (--cover-target).
  const accent = "var(--cover-target, #8f7dff)";
  const rimGradient = (deg: number) =>
    `conic-gradient(from ${deg}deg at ${x}, ${accent}, color-mix(in srgb, ${accent} 45%, #ff5acb), color-mix(in srgb, ${accent} 45%, #5ad7ff), color-mix(in srgb, ${accent} 70%, #fff), ${accent})`;
  const hotGradient = (deg: number) =>
    `conic-gradient(from ${deg}deg at ${x}, #fff, color-mix(in srgb, ${accent} 30%, #fff), #fff, color-mix(in srgb, ${accent} 55%, #fff), #fff)`;
  // Al abrir las bandas van debajo del modo cine; al cerrar, encima.
  const rimEl = makeRim("cinema__rim", entering ? 998 : 1002, rimGradient(0));
  const hotEl = makeRim("cinema__rim cinema__rim--hot", entering ? 997 : 1001, hotGradient(0));
  const W = window.innerWidth;
  const H = window.innerHeight;

  // Al abrir, la capa nace ya recortada a nada (si no, se vería entera un cuadro).
  if (entering) node.style.clipPath = `circle(0px at ${x})`;
  const start = performance.now() + delay;
  let raf = 0;
  let stopped = false;

  const cleanup = () => {
    rimEl.remove();
    hotEl.remove();
  };

  const frame = (now: number) => {
    if (stopped) return;
    const t = clamp01((now - start) / duration);
    if (now < start) {
      // Espera: al abrir la capa todavía no se ve; al cerrar se ve entera.
      raf = requestAnimationFrame(frame);
      return;
    }
    if (entering) {
      // Sale rápido y se frena; los lóbulos son enormes al principio y se
      // calman al llegar a los bordes.
      const r = full * (1 - Math.pow(1 - t, 3.1));
      const irregular = 0.62 * Math.pow(1 - t, 0.9) * smooth(0, 0.1, t + 0.02);
      const fade = 1 - smooth(0.62, 1, t);
      node.style.clipPath = blob(o, r, irregular, body, t, 0);
      rimEl.style.clipPath = blob(o, r * 1.04 + 16 * (1 - t), irregular * 1.15, rim, t * 1.3, 0);
      hotEl.style.clipPath = blob(o, r * 1.075 + 30 * (1 - t) * (1 - t), irregular * 1.3, hot, t * 1.7, 0);
      rimEl.style.background = rimGradient(t * 260);
      hotEl.style.background = hotGradient(-t * 340);
      rimEl.style.opacity = String(fade * 0.95);
      hotEl.style.opacity = String(fade * 0.4);
    } else {
      // Salida: el modo cine se queda entero y se abre un hueco irregular que
      // sale del botón y deja ver la app; el borde del hueco es líquido, con
      // dos bandas de color. Nada de formas que giran y se achican.
      const r = full * (1 - Math.pow(1 - t, 2.5));
      const irregular = 0.5 * Math.pow(1 - t, 0.8) * smooth(0, 0.12, t + 0.03);
      const swirl = 0.7 * t;
      const hole = radii(r, irregular, body, t * 1.2, swirl);
      const wob = noise(rim, t * 1.5);
      const wob2 = noise(hot, t * 2);
      const band = 7 + 26 * (1 - t);
      const band2 = 4 + 16 * (1 - t);
      const outer = hole.map((v, i) => v + band * (0.55 + 0.45 * wob[i]));
      const outer2 = outer.map((v, i) => v + band2 * (0.55 + 0.45 * wob2[i]));
      const fade = 1 - smooth(0.8, 1, t);
      node.style.clipPath = `path(evenodd,"M0 0H${W}V${H}H0Z${ring(o, hole)}")`;
      rimEl.style.clipPath = `path(evenodd,"${ring(o, outer)}${ring(o, hole)}")`;
      hotEl.style.clipPath = `path(evenodd,"${ring(o, outer2)}${ring(o, outer)}")`;
      rimEl.style.background = rimGradient(-t * 220);
      hotEl.style.background = hotGradient(t * 300);
      rimEl.style.opacity = String(fade * 0.95);
      hotEl.style.opacity = String(fade * 0.6);
    }

    if (t >= 1) {
      cleanup();
      if (entering) node.style.removeProperty("clip-path");
      onDone();
      return;
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    cleanup();
    if (entering) node.style.removeProperty("clip-path");
  };
}
