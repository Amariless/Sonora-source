/**
 * Transición de entrada y salida del modo cine: se revela (o se recoge) el modo cine REAL, recortado por una
 * mancha líquida que nace del botón (o vuelve a él).
 *
 * - Al ABRIR la mancha crece de adentro hacia afuera y lo que se ve dentro es el propio modo cine, vivo.
 * - Al CERRAR hace el camino contrario: el borde parte de las esquinas y se recoge, de afuera hacia adentro,
 *   hasta el botón, y deja ver la app.
 *
 * Antes la mancha era un lienzo WebGL aparte con un fondo "inventado" (luces de la portada): no coincidía con el
 * fondo real del modo cine (visualizador, portada, colores), tenía que compilar un shader y crear otro contexto
 * WebGL justo al hacer clic (la pausa del principio) y la salida repetía la entrada. Recortar el propio modo cine
 * hace que lo que se ve sea, por construcción, lo que hay debajo.
 *
 * El reloj nunca salta: cada cuadro avanza como mucho 1/30 s, así que un bloqueo del hilo (armar el DOM, arrancar
 * WebGL) estira la animación en vez de comerse la mitad de golpe.
 */

export interface RevealOptions {
  direction: "in" | "out";
  /** Punto de origen (el botón de modo cine), en px de la ventana. */
  origin: { x: number; y: number };
  /** Radio que cubre toda la ventana desde el origen. */
  full: number;
  /** ms ya multiplicados por la velocidad elegida. */
  ms: number;
  onDone: () => void;
}

const POINTS = 120;
const MAX_DT = 1000 / 30;

const easeOutQuint = (t: number) => 1 - Math.pow(1 - t, 4.2);
const easeInOutSoft = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Corre la transición sobre `node` (position:fixed a pantalla completa). Devuelve la función que la corta. */
export function revealCinema(node: HTMLElement, opts: RevealOptions): () => void {
  const seed = Math.random() * 10;
  const { x: ox, y: oy } = opts.origin;
  const out = opts.direction === "out";
  let raf = 0;
  let stopped = false;
  let elapsed = 0;
  let last = -1;

  const shape = (R: number, irr: number, clock: number) => {
    const pts: string[] = [];
    for (let i = 0; i < POINTS; i++) {
      const a = (i / POINTS) * Math.PI * 2;
      // Lóbulos grandes que derivan: el borde "respira" como un líquido y es distinto cada vez.
      let lob = 0.5 * Math.sin(2 * a + seed * 6 + clock * 0.9);
      lob += 0.36 * Math.sin(3 * a + seed * 11 - clock * 1.3);
      lob += 0.26 * Math.sin(5 * a + seed * 17 + clock * 1.7);
      lob += 0.16 * Math.sin(8 * a + seed * 23 - clock * 2.1);
      const r = Math.max(0, R * (1 + irr * lob * 0.6));
      pts.push(`${(ox + Math.cos(a) * r).toFixed(1)}px ${(oy + Math.sin(a) * r).toFixed(1)}px`);
    }
    return `polygon(${pts.join(",")})`;
  };

  const apply = (t: number, clock: number) => {
    let R: number;
    let irr: number;
    if (!out) {
      // Crece rápido y se asienta; el borde se calma al llegar.
      R = opts.full * 1.12 * easeOutQuint(t);
      irr = 0.55 * Math.pow(1 - t, 0.9) * smooth(0, 0.06, t + 0.02);
    } else {
      // Parte de afuera (cubre todo) y se recoge hacia el botón: lento al principio, rápido al final.
      R = opts.full * 1.12 * (1 - easeInOutSoft(t));
      irr = 0.5 * Math.sin(Math.PI * clamp01(t * 1.05)) * 0.9 + 0.12 * t;
    }
    node.style.clipPath = shape(R, irr, clock);
  };

  const finish = () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };

  const frame = (now: number) => {
    if (stopped) return;
    if (last >= 0) elapsed += Math.min(now - last, MAX_DT);
    last = now;
    const t = clamp01(elapsed / opts.ms);
    if (t >= 1) {
      finish();
      if (out) node.style.clipPath = "polygon(0 0, 0 0, 0 0)";
      else node.style.removeProperty("clip-path");
      opts.onDone();
      return;
    }
    apply(t, elapsed / 1000);
    raf = requestAnimationFrame(frame);
  };

  // Estado inicial ya, antes del primer cuadro: abrir parte de nada, cerrar parte de todo.
  apply(0, 0);
  raf = requestAnimationFrame(frame);
  return () => {
    if (!stopped) finish();
  };
}
