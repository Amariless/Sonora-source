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

/** Polígono CSS de una mancha de radio medio `r` centrada en `o`. */
function blob(o: Origin, r: number, irregularity: number, s: Shape, p: number, swirl: number): string {
  if (r < 0.5) return `circle(0px at ${o.x}px ${o.y}px)`;
  const pts: string[] = [];
  for (let i = 0; i < POINTS; i++) {
    const a = (i / POINTS) * Math.PI * 2;
    let v = 0;
    for (let j = 0; j < s.k.length; j++) v += s.amp[j] * Math.sin(s.k[j] * (a + swirl) + s.phase[j] + s.drift[j] * p);
    const rr = r * (1 + irregularity * v);
    pts.push(`${(o.x + rr * Math.cos(a)).toFixed(1)}px ${(o.y + rr * Math.sin(a)).toFixed(1)}px`);
  }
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
  const rimEl = makeRim("cinema__rim", 998, rimGradient(0));
  const hotEl = makeRim("cinema__rim cinema__rim--hot", 997, hotGradient(0));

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
    let r: number;
    let irregular: number;
    let swirl = 0;
    let rimR: number;
    let hotR: number;
    let fade: number;
    if (entering) {
      // Sale rápido y se frena; las lóbulos son enormes al principio y se
      // calman al llegar a los bordes.
      r = full * (1 - Math.pow(1 - t, 3.1));
      irregular = 0.62 * Math.pow(1 - t, 0.9) * smooth(0, 0.1, t + 0.02);
      rimR = r * 1.04 + 16 * (1 - t);
      hotR = r * 1.075 + 30 * (1 - t) * (1 - t);
      fade = 1 - smooth(0.62, 1, t);
    } else {
      // Se recoge despacio y se acelera al final, girando.
      r = full * (1 - Math.pow(t, 2.1));
      irregular = 0.55 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 0.92 + 0.04)), 0.6);
      swirl = 1.9 * t * t;
      rimR = r * 1.05 + 22 * Math.sin(Math.PI * t);
      hotR = r * 1.1 + 40 * Math.sin(Math.PI * t) * (1 - t);
      fade = 1 - smooth(0.9, 1, t);
    }
    node.style.clipPath = blob(o, r, irregular, body, t, swirl);
    rimEl.style.clipPath = blob(o, rimR, irregular * 1.15, rim, t * 1.3, swirl * 1.2);
    hotEl.style.clipPath = blob(o, hotR, irregular * 1.3, hot, t * 1.7, swirl * 1.5);
    rimEl.style.background = rimGradient((entering ? 1 : -1) * t * 260);
    hotEl.style.background = hotGradient((entering ? -1 : 1) * t * 340);
    rimEl.style.opacity = String(fade * 0.95);
    hotEl.style.opacity = String(fade * 0.55);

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
