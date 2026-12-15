/**
 * Visualizadores ligeros: dibujo 2D en un lienzo, sin WebGL. Cada uno recibe el mismo análisis del audio
 * (espectro en bandas logarítmicas, onda, niveles y golpes) y pinta un cuadro.
 *
 * Para que no cuesten caro: nada de `shadowBlur` ni filtros; los brillos son una imagen redonda dibujada
 * una vez y repetida, y las estelas salen de no borrar del todo el cuadro anterior (`fade`).
 * Los grosores y tamaños se multiplican por `u` (alto / 800) para verse igual en cualquier resolución.
 */

export const LIGHT_BANDS = 64;
const FFT_SIZE = 1024;

export interface LightFrame {
  /** Espectro en bandas de grave a agudo, 0..1, ya suavizado (sube rápido, baja despacio). */
  bands: Float32Array;
  /** La onda tal cual, -1..1 (vacía si no hay audio). */
  wave: Float32Array;
  bass: number;
  mid: number;
  treble: number;
  /** 1 justo en un golpe y va cayendo a 0. */
  beat: number;
  /** Verdadero solo en el cuadro del golpe. */
  onset: boolean;
  /** Segundos desde que se creó el analizador; avanza más rápido con graves fuertes. */
  time: number;
  /** Segundos desde el cuadro anterior. */
  dt: number;
  /** Colores de énfasis en "r, g, b". */
  accent: string;
  accent2: string;
}

export interface LightViz {
  id: string;
  name: string;
  /** Cuánto del cuadro anterior se borra (0..1). Sin definir = se borra entero; poco = estela larga. */
  fade?: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, f: LightFrame, state: Record<string, unknown>) => void;
}

// --- análisis ---------------------------------------------------------------------------------

/** FFT radix-2 en sitio (1024 puntos: cuesta décimas de milisegundo). */
function fft(re: Float32Array, im: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]!;
      re[i] = re[j]!;
      re[j] = t;
      t = im[i]!;
      im[i] = im[j]!;
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b]! * cr - im[b]! * ci;
        const xi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a]! += xr;
        im[a]! += xi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

export function createLightAnalyzer() {
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const win = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));
  // Bordes de cada banda en índices de la FFT, repartidos en escala logarítmica (≈ 40 Hz a 16 kHz a 44,1 kHz).
  const edges: number[] = [];
  for (let i = 0; i <= LIGHT_BANDS; i++) edges.push(Math.round(Math.pow(2, Math.log2(1) + (i / LIGHT_BANDS) * Math.log2(372))));
  const bands = new Float32Array(LIGHT_BANDS);
  const previous = new Float32Array(LIGHT_BANDS);
  let last = performance.now();
  let time = 0;
  // Golpes: cuánto sube de golpe la parte grave y media respecto de lo que venía subiendo.
  let usualRise = 0;
  let beat = 0;
  let sinceOnset = 1;
  const avg = (from: number, to: number) => {
    let s = 0;
    for (let i = from; i < to; i++) s += bands[i]!;
    return s / (to - from);
  };
  return (pcm: Float32Array, accent: string, accent2: string): LightFrame => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    re.fill(0);
    im.fill(0);
    const offset = FFT_SIZE - Math.min(FFT_SIZE, pcm.length);
    for (let i = offset; i < FFT_SIZE; i++) re[i] = pcm[i - offset]! * win[i]!;
    fft(re, im);
    // La caída se ajusta al tiempo real, así se ve igual a 30 o 60 cuadros.
    const fall = Math.pow(0.0018, dt);
    let rise = 0;
    for (let b = 0; b < LIGHT_BANDS; b++) {
      const from = Math.min(FFT_SIZE / 2 - 2, edges[b]! + b / 8 || 1) | 0;
      const to = Math.max(from + 1, edges[b + 1]! + (((b + 1) / 8) | 0));
      let peak = 0;
      for (let k = Math.max(1, from); k < to && k < FFT_SIZE / 2; k++) {
        const m = re[k]! * re[k]! + im[k]! * im[k]!;
        if (m > peak) peak = m;
      }
      // dB con un realce suave de agudos (la música tiene mucha menos energía ahí).
      const db = 10 * Math.log10(peak / ((FFT_SIZE / 4) * (FFT_SIZE / 4)) + 1e-9) + (b / LIGHT_BANDS) * 14;
      const v = Math.max(0, Math.min(1, (db + 52) / 46));
      if (b < 24) rise += Math.max(0, v - previous[b]!);
      previous[b] = v;
      bands[b] = v > bands[b]! ? bands[b]! + (v - bands[b]!) * 0.65 : Math.max(v, bands[b]! * fall);
    }
    rise /= 24;
    sinceOnset += dt;
    const onset = sinceOnset > 0.16 && rise > usualRise * 1.7 + 0.035;
    usualRise += (rise - usualRise) * Math.min(1, dt * 3);
    if (onset) sinceOnset = 0;
    beat = onset ? 1 : beat * Math.exp(-dt * 5.5);
    const bass = avg(0, 12);
    const mid = avg(12, 40);
    const treble = avg(40, LIGHT_BANDS);
    time += dt * (0.6 + bass * 1.4);
    return { bands, wave: pcm, bass, mid, treble, beat, onset, time, dt, accent, accent2 };
  };
}

// --- herramientas de dibujo -------------------------------------------------------------------

const rgba = (c: string, a: number) => `rgba(${c}, ${a})`;
const TAU = Math.PI * 2;
const WHITE = "255, 255, 255";

/** Mezcla dos colores "r, g, b". */
function mix(a: string, b: string, t: number): string {
  const x = a.split(",").map(Number);
  const y = b.split(",").map(Number);
  return x.map((v, i) => Math.round(v + (y[i]! - v) * t)).join(", ");
}

const unit = (h: number) => Math.max(0.5, h / 800);

/** Banda interpolada en una posición 0..1 del espectro. */
function at(bands: Float32Array, p: number): number {
  const x = Math.max(0, Math.min(1, p)) * (bands.length - 1);
  const i = Math.floor(x);
  const j = Math.min(bands.length - 1, i + 1);
  return bands[i]! + (bands[j]! - bands[i]!) * (x - i);
}

const sprites = new Map<string, HTMLCanvasElement>();
/** Un punto de luz redondo y suave del color pedido, dibujado una sola vez. */
function sprite(color: string): HTMLCanvasElement {
  let s = sprites.get(color);
  if (s) return s;
  if (sprites.size > 48) sprites.clear();
  s = document.createElement("canvas");
  s.width = s.height = 64;
  const g = s.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, rgba(color, 1));
  grad.addColorStop(0.18, rgba(color, 0.6));
  grad.addColorStop(0.45, rgba(color, 0.18));
  grad.addColorStop(1, rgba(color, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  sprites.set(color, s);
  return s;
}

function glow(ctx: CanvasRenderingContext2D, color: string, x: number, y: number, r: number, alpha: number) {
  if (alpha <= 0.004 || r <= 0) return;
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.drawImage(sprite(color), x - r, y - r, r * 2, r * 2);
  ctx.globalAlpha = 1;
}

/** Curva suave que pasa entre los puntos (x, y seguidos en la lista). */
function curve(ctx: CanvasRenderingContext2D, p: ArrayLike<number>, closed = false) {
  const n = p.length / 2;
  const X = (i: number) => p[((i + n) % n) * 2]!;
  const Y = (i: number) => p[((i + n) % n) * 2 + 1]!;
  if (closed) ctx.moveTo((X(-1) + X(0)) / 2, (Y(-1) + Y(0)) / 2);
  else ctx.moveTo(X(0), Y(0));
  const end = closed ? n : n - 1;
  for (let i = closed ? 0 : 1; i < end; i++) ctx.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
  if (closed) ctx.closePath();
  else ctx.lineTo(X(n - 1), Y(n - 1));
}

const hash = (x: number, y: number) => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
/** Ruido suave 0..1. */
function noise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const top = hash(xi, yi) + (hash(xi + 1, yi) - hash(xi, yi)) * u;
  const bottom = hash(xi, yi + 1) + (hash(xi + 1, yi + 1) - hash(xi, yi + 1)) * u;
  return top + (bottom - top) * v;
}

/** Guarda algo que se arma una sola vez por visualizador. */
function once<T>(state: Record<string, unknown>, key: string, make: () => T): T {
  return (state[key] as T | undefined) ?? (state[key] = make()) as T;
}

type Dot = { x: number; y: number; z: number; s: number };
const dots = (state: Record<string, unknown>, n: number): Dot[] =>
  once(state, "dots", () => Array.from({ length: n }, () => ({ x: Math.random(), y: Math.random(), z: Math.random(), s: Math.random() })));

// --- dibujos ----------------------------------------------------------------------------------

const bars: LightViz = {
  id: "bars",
  name: "Barras",
  draw(ctx, w, h, f) {
    const u = unit(h);
    const slot = 16 * u;
    const n = Math.max(24, Math.min(110, Math.floor((w * 0.86) / slot)));
    const x0 = (w - n * slot) / 2;
    const mid = h / 2;
    const reach = h * 0.33 * (1 + f.beat * 0.07);
    const grad = ctx.createLinearGradient(0, mid - reach, 0, mid + reach);
    grad.addColorStop(0, rgba(f.accent2, 1));
    grad.addColorStop(0.5, rgba(f.accent, 1));
    grad.addColorStop(1, rgba(f.accent2, 1));
    ctx.fillStyle = grad;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      // Espejo desde el centro: los graves en medio.
      const v = at(f.bands, Math.abs(i - (n - 1) / 2) / (n / 2));
      const half = Math.max(slot * 0.27, v * v * reach * 0.75 + v * reach * 0.25);
      ctx.roundRect(x0 + i * slot + slot * 0.23, mid - half, slot * 0.54, half * 2, slot * 0.27);
    }
    ctx.fill();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.16 + f.bass * 0.3;
    ctx.drawImage(sprite(f.accent), x0 - n * slot * 0.1, mid - reach * 0.45, n * slot * 1.2, reach * 0.9);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  },
};

const spectrum: LightViz = {
  id: "spectrum",
  name: "Espectro con reflejo",
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const n = Math.max(24, Math.min(80, Math.round(w / (22 * u))));
    const slot = (w * 0.9) / n;
    const x0 = w * 0.05;
    const base = h * 0.68;
    const caps = once(state, "caps", () => new Float32Array(96));
    const speed = once(state, "speed", () => new Float32Array(96));
    const grad = ctx.createLinearGradient(0, base - h * 0.52, 0, base);
    grad.addColorStop(0, rgba(f.accent2, 1));
    grad.addColorStop(1, rgba(f.accent, 0.9));
    const mirror = ctx.createLinearGradient(0, base, 0, base + h * 0.24);
    mirror.addColorStop(0, rgba(f.accent, 0.34));
    mirror.addColorStop(1, rgba(f.accent, 0));
    const r = Math.min(slot * 0.3, 7 * u);
    const bar = new Path2D();
    const reflection = new Path2D();
    const top = new Path2D();
    for (let i = 0; i < n; i++) {
      const v = at(f.bands, i / (n - 1));
      const bh = Math.max(3 * u, v * h * 0.5);
      const x = x0 + i * slot + slot * 0.15;
      bar.roundRect(x, base - bh, slot * 0.7, bh, [r, r, 0, 0]);
      reflection.roundRect(x, base + 4 * u, slot * 0.7, bh * 0.46, [0, 0, r, r]);
      // Las marcas de pico caen con gravedad.
      if (bh >= caps[i]!) {
        caps[i] = bh;
        speed[i] = 0;
      } else {
        speed[i]! += h * 1.6 * f.dt;
        caps[i] = Math.max(bh, caps[i]! - speed[i]! * f.dt);
      }
      top.roundRect(x, base - caps[i]! - 7 * u, slot * 0.7, 2.5 * u, 1.2 * u);
    }
    ctx.fillStyle = grad;
    ctx.fill(bar);
    ctx.fillStyle = mirror;
    ctx.fill(reflection);
    ctx.fillStyle = rgba(mix(f.accent2, WHITE, 0.6), 0.9);
    ctx.fill(top);
    ctx.fillStyle = rgba(f.accent, 0.35);
    ctx.fillRect(x0, base + 1.5 * u, slot * n, u);
  },
};

const scope: LightViz = {
  id: "wave",
  name: "Osciloscopio",
  fade: 0.34,
  draw(ctx, w, h, f) {
    const u = unit(h);
    const mid = h / 2;
    // Retícula del instrumento.
    ctx.strokeStyle = rgba(f.accent2, 0.03);
    ctx.lineWidth = u;
    ctx.beginPath();
    const step = Math.min(w / 12, h / 8);
    for (let x = w / 2 % step; x < w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = mid % step; y < h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    for (let x = w / 2 % (step / 5); x < w; x += step / 5) {
      ctx.moveTo(x, mid - 4 * u);
      ctx.lineTo(x, mid + 4 * u);
    }
    ctx.stroke();
    const pcm = f.wave;
    // La onda se engancha en un cruce por cero hacia arriba: así no baila de lado a lado.
    let start = 0;
    // Un tramo corto (unos 12 ms): con más, los agudos se apelmazan y no se distingue la forma.
    const len = Math.floor(pcm.length / 4);
    for (let i = 1; i < len; i++) {
      if (pcm[i - 1]! < 0 && pcm[i]! >= 0) {
        start = i;
        break;
      }
    }
    const n = 300;
    const p = new Float32Array((n + 1) * 2);
    for (let i = 0; i <= n; i++) {
      const k = len ? start + Math.floor((i / n) * (len - 1)) : 0;
      // Media de unas pocas muestras: quita el pelo de los agudos sin cambiar la forma.
      let v = 0;
      if (len) for (let j = 0; j < 5; j++) v += pcm[Math.min(pcm.length - 1, k + j)]! / 5;
      p[i * 2] = (i / n) * w;
      p[i * 2 + 1] = mid - Math.tanh(v * 1.6) * h * 0.34;
    }
    ctx.lineJoin = "round";
    ctx.globalCompositeOperation = "lighter";
    for (const [width, color, alpha] of [
      [16, f.accent, 0.07],
      [6, f.accent, 0.22],
      [2.2, mix(f.accent, WHITE, 0.55), 0.95],
    ] as const) {
      ctx.beginPath();
      curve(ctx, p);
      ctx.strokeStyle = rgba(color, alpha);
      ctx.lineWidth = width * u;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  },
};

const sun: LightViz = {
  id: "radial",
  name: "Sol",
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const cx = w / 2;
    const cy = h / 2;
    const size = Math.min(w, h);
    const base = size * (0.15 + f.bass * 0.025 + f.beat * 0.012);
    // Cada corona usa el espectro de un momento anterior: se abren como una llama.
    const history = once<Float32Array[]>(state, "history", () => []);
    history.unshift(f.bands.slice());
    if (history.length > 16) history.pop();
    ctx.globalCompositeOperation = "lighter";
    glow(ctx, f.accent, cx, cy, base * 3.4, 0.22 + f.bass * 0.3);
    const n = 90;
    const p = new Float32Array(n * 2);
    for (let layer = 3; layer >= 0; layer--) {
      const bands = history[Math.min(history.length - 1, layer * 5)]!;
      for (let i = 0; i < n; i++) {
        const q = Math.abs(i / n - 0.5) * 2;
        const a = (i / n) * TAU - Math.PI / 2 + Math.sin(f.time * 0.13 + layer) * 0.25 * layer;
        const lick = noise(i * 0.22 + layer * 9, f.time * 1.3);
        const r = base * (1.02 + layer * 0.07) + at(bands, q * 0.8) * size * (0.07 + layer * 0.045) * (0.55 + lick * 0.9);
        p[i * 2] = cx + Math.cos(a) * r;
        p[i * 2 + 1] = cy + Math.sin(a) * r;
      }
      const color = mix(f.accent, f.accent2, layer / 3);
      ctx.beginPath();
      curve(ctx, p, true);
      ctx.fillStyle = rgba(color, 0.13);
      ctx.fill();
      ctx.strokeStyle = rgba(color, 0.55 - layer * 0.1);
      ctx.lineWidth = (2.4 - layer * 0.4) * u;
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
    const core = ctx.createRadialGradient(cx - base * 0.25, cy - base * 0.3, base * 0.1, cx, cy, base);
    core.addColorStop(0, rgba(mix(f.accent, WHITE, 0.85), 1));
    core.addColorStop(0.55, rgba(mix(f.accent, WHITE, 0.25), 1));
    core.addColorStop(1, rgba(mix(f.accent, "0, 0, 0", 0.25), 1));
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(cx, cy, base, 0, TAU);
    ctx.fill();
  },
};

type Drop = { x: number; y: number; age: number; power: number; color: boolean; fall: number };
const rain: LightViz = {
  id: "rings",
  name: "Ondas expansivas",
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const horizon = h * 0.3;
    const drops = once<Drop[]>(state, "drops", () => []);
    const water = ctx.createLinearGradient(0, horizon, 0, h);
    water.addColorStop(0, rgba(f.accent2, 0));
    water.addColorStop(1, rgba(f.accent2, 0.09 + f.bass * 0.08));
    ctx.fillStyle = water;
    ctx.fillRect(0, horizon, w, h - horizon);
    const spawn = (power: number) => {
      if (drops.length > 46) return;
      drops.push({ x: w * (0.06 + Math.random() * 0.88), y: Math.random(), age: 0, power, color: Math.random() < 0.5, fall: 0.28 });
    };
    if (f.onset) {
      spawn(0.6 + f.bass * 0.6);
      if (f.bass > 0.55) spawn(0.4);
    }
    // Llovizna entre golpes, para que nunca se quede quieto.
    if (Math.random() < f.dt * (0.8 + f.treble * 7)) spawn(0.22);
    ctx.globalCompositeOperation = "lighter";
    for (let i = drops.length - 1; i >= 0; i--) {
      const d = drops[i]!;
      // Perspectiva: cuanto más abajo, más cerca y más grande.
      const depth = 0.3 + d.y * 0.9;
      const y = horizon + (h - horizon) * (0.06 + d.y * 0.88);
      const color = d.color ? f.accent : f.accent2;
      if (d.fall > 0) {
        d.fall -= f.dt;
        const top = y - (Math.max(0, d.fall) / 0.28) * h * 0.4;
        const tail = ctx.createLinearGradient(0, top - 46 * u * depth, 0, top);
        tail.addColorStop(0, rgba(color, 0));
        tail.addColorStop(1, rgba(mix(color, WHITE, 0.5), 0.85));
        ctx.fillStyle = tail;
        ctx.fillRect(d.x - u * depth, top - 46 * u * depth, 2 * u * depth, 46 * u * depth);
        continue;
      }
      d.age += f.dt;
      const life = 1.4 + d.power * 1.6;
      if (d.age > life) {
        drops.splice(i, 1);
        continue;
      }
      const left = 1 - d.age / life;
      glow(ctx, color, d.x, y, 34 * u * depth * d.power, left * left * left);
      for (let k = 0; k < 4; k++) {
        const r = (d.age * 150 - k * 24) * u * depth * (0.6 + d.power);
        if (r <= 0) break;
        ctx.strokeStyle = rgba(color, left * left * (0.85 - k * 0.19) * Math.min(1, 0.35 + d.power));
        ctx.lineWidth = (2.6 - k * 0.45) * u * depth;
        ctx.beginPath();
        ctx.ellipse(d.x, y, r, r * 0.3, 0, 0, TAU);
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = "source-over";
  },
};

const ridges: LightViz = {
  id: "ridges",
  name: "Cordillera",
  draw(ctx, w, h, f, state) {
    // Líneas apiladas: la de abajo nace con el espectro y las demás van subiendo.
    const u = unit(h);
    const rows = 30;
    const cols = 64;
    const hist = once<Float32Array[]>(state, "hist", () => []);
    let phase = ((state.phase as number | undefined) ?? 1) + f.dt * 12;
    if (phase >= 1 || !hist.length) {
      phase %= 1;
      const row = new Float32Array(cols + 1);
      for (let i = 0; i <= cols; i++) {
        const p = i / cols;
        const env = Math.pow(Math.sin(p * Math.PI), 2.6);
        row[i] = (at(f.bands, Math.abs(p - 0.5) * 1.5) * (0.6 + noise(i * 0.45, f.time * 5) * 0.8) + noise(i * 1.7, f.time) * 0.06) * env;
      }
      hist.unshift(row);
      if (hist.length > rows) hist.pop();
    }
    state.phase = phase;
    const width = Math.min(w * 0.6, h * 1.15);
    const x0 = (w - width) / 2;
    const step = (h * 0.62) / rows;
    const bottom = h * 0.84;
    const ink = mix(f.accent2, WHITE, 0.55);
    const p = new Float32Array((cols + 1) * 2);
    for (let r = hist.length - 1; r >= 0; r--) {
      const y = bottom - (r + phase) * step;
      const row = hist[r]!;
      for (let i = 0; i <= cols; i++) {
        p[i * 2] = x0 + (i / cols) * width;
        p[i * 2 + 1] = y - row[i]! * step * 8;
      }
      // Relleno negro debajo: cada línea tapa a las de atrás.
      ctx.beginPath();
      curve(ctx, p);
      ctx.lineTo(x0 + width, y + step * 1.6);
      ctx.lineTo(x0, y + step * 1.6);
      ctx.fillStyle = "#000";
      ctx.fill();
      const fadeOut = Math.min(1, (rows - r - phase) / 8) * Math.min(1, (r + phase) * 1.5);
      const line = ctx.createLinearGradient(x0, 0, x0 + width, 0);
      line.addColorStop(0, rgba(ink, 0));
      line.addColorStop(0.2, rgba(ink, 0.85 * fadeOut));
      line.addColorStop(0.5, rgba(mix(f.accent, WHITE, 0.45), fadeOut));
      line.addColorStop(0.8, rgba(ink, 0.85 * fadeOut));
      line.addColorStop(1, rgba(ink, 0));
      ctx.beginPath();
      curve(ctx, p);
      ctx.strokeStyle = line;
      ctx.lineWidth = 1.7 * u;
      ctx.stroke();
    }
  },
};

type Blade = { x: number; tall: number; lean: number; wide: number; s: number };
const fireflies: LightViz = {
  id: "particles",
  name: "Luciérnagas",
  fade: 0.4,
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const warm = mix(f.accent, "255, 226, 130", 0.55);
    const night = ctx.createLinearGradient(0, h * 0.55, 0, h);
    night.addColorStop(0, rgba(f.accent2, 0));
    night.addColorStop(1, rgba(f.accent2, 0.1));
    ctx.fillStyle = night;
    ctx.fillRect(0, h * 0.55, w, h * 0.45);
    ctx.globalCompositeOperation = "lighter";
    for (const d of dots(state, 80)) {
      // Vuelo errante: el rumbo lo da un ruido suave, no una recta.
      const heading = noise(d.s * 40, f.time * 0.28 + d.z * 7) * TAU * 2.2;
      const speed = (0.012 + d.z * 0.04) * (1 + f.beat * 1.6);
      d.x += Math.cos(heading) * speed * f.dt;
      d.y += Math.sin(heading) * speed * f.dt * 1.4 - 0.004 * f.dt;
      if (d.x < -0.03) d.x = 1.03;
      if (d.x > 1.03) d.x = -0.03;
      if (d.y < 0.08) d.y = 0.95;
      if (d.y > 0.98) d.y = 0.1;
      // Cada una se enciende a su ritmo; la música las aviva.
      const blink = Math.pow(Math.max(0, Math.sin(f.time * (0.9 + d.s * 1.8) + d.s * 40)), 3);
      const light = 0.12 + blink * 0.6 + at(f.bands, d.s * 0.7) * 0.35 * (0.4 + f.beat);
      const x = d.x * w;
      const y = d.y * h;
      const near = d.z * d.z;
      glow(ctx, warm, x, y, (10 + near * 38) * u * (0.8 + light * 0.5), light * 0.9);
      ctx.fillStyle = rgba(mix(warm, WHITE, 0.6), Math.min(1, light * 1.2));
      ctx.beginPath();
      ctx.arc(x, y, (0.9 + near * 2.8) * u, 0, TAU);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
    // Hierba a contraluz, que se mece.
    const blades = once<Blade[]>(state, "blades", () =>
      Array.from({ length: 260 }, (_, i) => ({ x: (i + Math.random()) / 260, tall: 0.03 + Math.random() ** 2 * 0.17, lean: Math.random() - 0.5, wide: 2 + Math.random() * 7, s: Math.random() }))
    );
    ctx.fillStyle = "#000";
    ctx.beginPath();
    for (const b of blades) {
      const x = b.x * w;
      const sway = (noise(b.x * 6, f.time * 0.4) - 0.5) * (1 + f.bass * 1.5);
      const tipX = x + (b.lean * 0.6 + sway) * b.tall * h * 0.7;
      const tipY = h - b.tall * h;
      ctx.moveTo(x - b.wide * u, h);
      ctx.quadraticCurveTo(x - b.wide * u * 0.3, h - b.tall * h * 0.6, tipX, tipY);
      ctx.quadraticCurveTo(x + b.wide * u * 0.5, h - b.tall * h * 0.55, x + b.wide * u, h);
    }
    ctx.fill();
  },
};

const silk: LightViz = {
  id: "ribbons",
  name: "Cintas",
  draw(ctx, w, h, f) {
    const u = unit(h);
    const lines = 46;
    const n = 72;
    const p = new Float32Array((n + 1) * 2);
    ctx.globalCompositeOperation = "lighter";
    ctx.lineWidth = 1.25 * u;
    for (let ribbon = 0; ribbon < 2; ribbon++) {
      const level = ribbon ? f.mid : f.bass;
      const t = f.time * (ribbon ? -0.33 : 0.42);
      const amp = h * (0.1 + level * 0.2);
      for (let i = 0; i < lines; i++) {
        const s = i / (lines - 1);
        for (let k = 0; k <= n; k++) {
          const q = k / n;
          const env = Math.pow(Math.sin(q * Math.PI), 0.8);
          // El ancho de la tela cambia a lo largo: al cruzarse consigo misma parece girar.
          const twist = Math.sin(q * Math.PI * (2.2 + ribbon) + t * 1.4) * h * (0.11 + f.treble * 0.08);
          p[k * 2] = q * w;
          p[k * 2 + 1] =
            h / 2 +
            env * (Math.sin(q * Math.PI * (2.4 - ribbon * 0.6) + t + s * 0.55) * amp + Math.sin(q * Math.PI * 5 - t * 1.7 + s * 1.9) * amp * 0.22 + (s - 0.5) * twist) +
            (ribbon - 0.5) * h * 0.05 * env;
        }
        const color = mix(ribbon ? f.accent2 : f.accent, ribbon ? f.accent : f.accent2, s);
        ctx.strokeStyle = rgba(color, 0.1 + Math.pow(Math.sin(s * Math.PI), 2) * 0.2 + (i === 0 || i === lines - 1 ? 0.45 : 0));
        ctx.beginPath();
        curve(ctx, p);
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = "source-over";
  },
};

const matrix: LightViz = {
  id: "matrix",
  name: "Matriz LED",
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const cw = 22 * u;
    const ch = 11 * u;
    const cols = Math.max(12, Math.floor((w * 0.84) / cw));
    const rows = Math.max(12, Math.floor((h * 0.6) / ch));
    const x0 = (w - cols * cw) / 2;
    const y0 = (h - rows * ch) / 2;
    const peaks = once(state, "peaks", () => new Float32Array(256));
    const held = once(state, "held", () => new Float32Array(256));
    const off = new Path2D();
    const zones = [new Path2D(), new Path2D(), new Path2D()];
    const tips = new Path2D();
    for (let c = 0; c < cols; c++) {
      const lit = Math.round(at(f.bands, c / (cols - 1)) * rows);
      if (lit >= peaks[c]!) {
        peaks[c] = lit;
        held[c] = 0.45;
      } else if ((held[c]! -= f.dt) <= 0) peaks[c] = Math.max(lit, peaks[c]! - f.dt * rows * 0.9);
      const x = x0 + c * cw + 2 * u;
      for (let r = 0; r < rows; r++) {
        const y = y0 + (rows - 1 - r) * ch + u;
        const path = r < lit ? zones[r > rows * 0.8 ? 2 : r > rows * 0.55 ? 1 : 0]! : off;
        path.roundRect(x, y, cw - 4 * u, ch - 2.5 * u, 2 * u);
      }
      const peak = Math.min(rows - 1, Math.round(peaks[c]!));
      if (peak > 0) tips.roundRect(x, y0 + (rows - 1 - peak) * ch + u, cw - 4 * u, ch - 2.5 * u, 2 * u);
    }
    ctx.fillStyle = "rgba(255, 255, 255, 0.045)";
    ctx.fill(off);
    [f.accent2, mix(f.accent2, f.accent, 0.6), f.accent].forEach((color, i) => {
      ctx.fillStyle = rgba(color, 0.95);
      ctx.fill(zones[i]!);
    });
    ctx.fillStyle = rgba(mix(f.accent, WHITE, 0.7), 0.95);
    ctx.fill(tips);
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.1 + f.bass * 0.16;
    ctx.drawImage(sprite(f.accent2), x0 - cols * cw * 0.15, y0 + rows * ch * 0.45, cols * cw * 1.3, rows * ch * 1.1);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  },
};

const stars: LightViz = {
  id: "stars",
  name: "Viaje estelar",
  fade: 0.45,
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const cx = w / 2 + Math.sin(f.time * 0.13) * w * 0.05;
    const cy = h / 2 + Math.cos(f.time * 0.17) * h * 0.05;
    const speed = (0.09 + f.bass * f.bass * 0.9 + f.beat * 0.35) * f.dt;
    ctx.globalCompositeOperation = "lighter";
    glow(ctx, f.accent2, cx, cy, Math.min(w, h) * (0.3 + f.mid * 0.25), 0.05 + f.mid * 0.1);
    ctx.lineCap = "round";
    for (const d of dots(state, 420)) {
      const z0 = d.z;
      d.z -= speed * (0.4 + d.s);
      if (d.z <= 0.03) {
        d.z = 1;
        d.x = Math.random();
        d.y = Math.random();
        continue;
      }
      const X = (z: number) => cx + ((d.x - 0.5) * w * 0.34) / z;
      const Y = (z: number) => cy + ((d.y - 0.5) * h * 0.34) / z;
      const near = 1 - d.z;
      const color = d.s < 0.18 ? f.accent : d.s < 0.36 ? f.accent2 : "226, 234, 255";
      ctx.strokeStyle = rgba(color, Math.min(1, near * 1.5));
      ctx.lineWidth = (0.4 + near * near * 3.4) * u;
      ctx.beginPath();
      ctx.moveTo(X(Math.min(1, z0 + speed * 2.5)), Y(Math.min(1, z0 + speed * 2.5)));
      ctx.lineTo(X(d.z), Y(d.z));
      ctx.stroke();
      if (near > 0.82 && d.s < 0.36) glow(ctx, color, X(d.z), Y(d.z), 14 * u, (near - 0.82) * 4);
    }
    ctx.globalCompositeOperation = "source-over";
  },
};

/** Una columna de cortina: transparente arriba, color en el medio y un borde encendido abajo. */
function curtain(state: Record<string, unknown>, key: string, high: string, low: string): HTMLCanvasElement {
  const cached = state[key] as { id: string; canvas: HTMLCanvasElement } | undefined;
  if (cached?.id === high + low) return cached.canvas;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 256;
  const g = canvas.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, rgba(high, 0));
  grad.addColorStop(0.4, rgba(high, 0.2));
  grad.addColorStop(0.72, rgba(low, 0.52));
  grad.addColorStop(0.86, rgba(mix(low, WHITE, 0.55), 0.95));
  grad.addColorStop(0.9, rgba(low, 0.4));
  grad.addColorStop(1, rgba(low, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 1, 256);
  state[key] = { id: high + low, canvas };
  return canvas;
}

const aurora: LightViz = {
  id: "aurora",
  name: "Aurora",
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    for (const d of dots(state, 150)) {
      ctx.fillStyle = rgba(WHITE, (0.12 + d.z * 0.35) * (0.6 + Math.sin(f.time * (1 + d.s * 3) + d.s * 50) * 0.4));
      ctx.fillRect(d.x * w, d.y * h * 0.8, (0.8 + d.s) * u, (0.8 + d.s) * u);
    }
    ctx.globalCompositeOperation = "lighter";
    const step = Math.max(3, 5 * u);
    const green = mix(f.accent2, "90, 255, 170", 0.35);
    const layers = [
      { strip: curtain(state, "far", f.accent, f.accent2), base: 0.55, speed: 0.05, scale: 0.0021, alpha: 0.4, seed: 17 },
      { strip: curtain(state, "near", f.accent, green), base: 0.68, speed: 0.08, scale: 0.0031, alpha: 0.75, seed: 3 },
    ];
    for (const layer of layers) {
      for (let x = 0; x < w; x += step) {
        const q = x / u;
        const bend = noise(q * layer.scale + layer.seed, f.time * layer.speed * 3);
        const fold = noise(q * layer.scale * 3.3 + layer.seed, f.time * layer.speed * 5);
        // Rayos verticales que corren por la cortina.
        const ray = noise(q * 0.045 + layer.seed, f.time * 0.9);
        const level = at(f.bands, Math.abs(x / w - 0.5) * 1.5);
        const base = h * (layer.base + (bend - 0.5) * 0.3 + (fold - 0.5) * 0.09);
        const tall = h * (0.16 + level * 0.34 + ray * 0.16);
        ctx.globalAlpha = Math.min(1, layer.alpha * (0.25 + ray * ray * 0.9 + level * 0.45) * (0.35 + fold));
        ctx.drawImage(layer.strip, x, base - tall * 0.88, step + 1, tall);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  },
};

type Star = { r: number; a: number; s: number; size: number };
const galaxy: LightViz = {
  id: "spiral",
  name: "Galaxia",
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const cx = w / 2;
    const cy = h / 2;
    const size = Math.min(w * 0.46, h * 0.62);
    const list = once<Star[]>(state, "list", () =>
      Array.from({ length: 2400 }, (_, i) => {
        const r = Math.pow(Math.random(), 0.75);
        // Tres brazos, más dispersos cuanto más lejos; una parte va suelta entre ellos.
        const loose = i % 7 === 0;
        const jitter = (Math.random() - 0.5) * (Math.random() - 0.5) * (loose ? 14 : 2.4);
        return { r: r * (1 + (Math.random() - 0.5) * 0.14), a: ((i % 3) * TAU) / 3 + r * 5.4 + jitter, s: Math.random(), size: Math.random() ** 3 };
      })
    );
    const spin = ((state.spin as number | undefined) ?? 0) + f.dt * (0.35 + f.bass * 0.5);
    state.spin = spin;
    const tilt = -0.32;
    const cos = Math.cos(tilt);
    const sin = Math.sin(tilt);
    ctx.globalCompositeOperation = "lighter";
    const core = mix(f.accent, "255, 236, 200", 0.65);
    glow(ctx, f.accent2, cx, cy, size * 1.05, 0.14 + f.mid * 0.14);
    const colors = [mix(core, WHITE, 0.3), mix(f.accent, WHITE, 0.25), f.accent, mix(f.accent2, WHITE, 0.2), f.accent2];
    const paths = colors.map(() => new Path2D());
    for (const star of list) {
      // El centro gira más rápido que las puntas, sin llegar a enredar los brazos.
      const a = star.a - spin * (0.34 + 0.12 / (star.r + 0.22));
      const x = Math.cos(a) * star.r * size;
      const y = Math.sin(a) * star.r * size * 0.46;
      const px = cx + x * cos - y * sin;
      const py = cy + x * sin + y * cos;
      const level = at(f.bands, star.r * 0.85);
      const d = (0.7 + star.size * 2.6 + level * star.s * 2.2) * u;
      const color = star.r < 0.2 ? 0 : star.s < 0.5 ? (star.r < 0.55 ? 1 : 2) : star.r < 0.55 ? 3 : 4;
      paths[color]!.rect(px - d / 2, py - d / 2, d, d);
      if (star.size > 0.9) glow(ctx, colors[color]!, px, py, d * 5, 0.25 + level * 0.6);
    }
    paths.forEach((path, i) => {
      ctx.fillStyle = rgba(colors[i]!, i === 0 ? 0.95 : 0.8);
      ctx.fill(path);
    });
    glow(ctx, core, cx, cy, size * (0.34 + f.bass * 0.1 + f.beat * 0.04), 0.7);
    glow(ctx, WHITE, cx, cy, size * (0.09 + f.bass * 0.04), 0.85);
    ctx.globalCompositeOperation = "source-over";
  },
};

const horizon: LightViz = {
  id: "horizon",
  name: "Horizonte",
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const line = h * 0.6;
    const cx = w / 2;
    const r = Math.min(w * 0.2, h * 0.26) * (1 + f.bass * 0.07);
    const sky = ctx.createLinearGradient(0, 0, 0, line);
    sky.addColorStop(0, "rgba(0, 0, 0, 0)");
    sky.addColorStop(1, rgba(f.accent2, 0.18 + f.mid * 0.12));
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, line);
    ctx.globalCompositeOperation = "lighter";
    glow(ctx, f.accent, cx, line - r * 0.45, r * 2.3, 0.3 + f.beat * 0.2);
    ctx.globalCompositeOperation = "source-over";
    // El sol, con franjas que se ensanchan hacia abajo.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, line);
    ctx.clip();
    const disc = ctx.createLinearGradient(0, line - r * 1.6, 0, line);
    disc.addColorStop(0, rgba(mix(f.accent, WHITE, 0.55), 1));
    disc.addColorStop(1, rgba(f.accent2, 1));
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(cx, line - r * 0.6, r, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#000";
    for (let i = 0; i < 6; i++) ctx.fillRect(cx - r, line - r * 0.78 + i * r * 0.14, r * 2, (1.5 + i * 1.7) * u);
    ctx.restore();
    // Montañas: el espectro, a los dos lados del sol.
    const n = 40;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(cx + side * r * 0.7, line);
      for (let i = 0; i <= n; i++) {
        const q = i / n;
        const rough = 0.55 + noise(i * 0.9 + (side > 0 ? 40 : 0), 0.5) * 0.9;
        const height = (at(f.bands, q * 0.85) * 0.2 + 0.03) * h * rough * Math.min(1, q * 2.4);
        ctx.lineTo(cx + side * (r * 0.7 + q * (w / 2 - r * 0.7)), line - height);
      }
      ctx.lineTo(cx + side * (w / 2), line);
      ctx.closePath();
      ctx.fillStyle = "#000";
      ctx.fill();
      ctx.strokeStyle = rgba(f.accent2, 0.9);
      ctx.lineWidth = 1.6 * u;
      ctx.stroke();
    }
    // El suelo: una cuadrícula en perspectiva que avanza hacia quien mira.
    const run = (((state.run as number | undefined) ?? 0) + f.dt * (0.9 + f.bass * 2.2)) % 1;
    state.run = run;
    const floor = ctx.createLinearGradient(0, line, 0, h);
    floor.addColorStop(0, rgba(f.accent, 0.12));
    floor.addColorStop(0.25, rgba(f.accent, 0.75));
    floor.addColorStop(1, rgba(f.accent, 0.95));
    ctx.strokeStyle = floor;
    ctx.lineWidth = 1.4 * u;
    ctx.beginPath();
    for (let k = 1; k <= 14; k++) {
      const z = (k - run) / 14;
      const y = line + (h - line) * z * z;
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    for (let i = -14; i <= 14; i++) {
      ctx.moveTo(cx + i * w * 0.012, line);
      ctx.lineTo(cx + i * w * 0.16, h);
    }
    ctx.stroke();
    ctx.fillStyle = rgba(mix(f.accent2, WHITE, 0.4), 0.9);
    ctx.fillRect(0, line - u, w, 2 * u);
  },
};

/** Figuras de Chladni: arena sobre una placa que vibra. Se acumula donde la placa está quieta. */
const PLATES: [number, number, 1 | -1][] = [
  [1, 2, 1], [2, 3, -1], [1, 4, 1], [3, 5, 1], [2, 5, -1], [4, 5, 1], [3, 4, -1], [1, 6, 1], [5, 6, 1], [3, 7, -1], [4, 7, 1], [2, 7, 1],
];

/** Puntos repartidos parejo sobre las líneas quietas: se sortean en toda la placa y se quedan los que caen cerca. */
function chladniTargets(count: number, [n, m, sign]: (typeof PLATES)[number]): Float32Array {
  const a = n * Math.PI;
  const b = m * Math.PI;
  const out = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    let x = 0;
    let y = 0;
    for (let attempt = 0; attempt < 80; attempt++) {
      x = Math.random();
      y = Math.random();
      const cax = Math.cos(a * x);
      const cbx = Math.cos(b * x);
      const cay = Math.cos(a * y);
      const cby = Math.cos(b * y);
      const v = cax * cby + sign * cbx * cay;
      const dx = -a * Math.sin(a * x) * cby - sign * b * Math.sin(b * x) * cay;
      const dy = -b * cax * Math.sin(b * y) - sign * a * cbx * Math.sin(a * y);
      const slope = dx * dx + dy * dy;
      // Distancia aproximada a la línea; donde la pendiente es casi nula (cruces) la cuenta no sirve.
      if (slope > 4 && v * v < slope * 0.000025) {
        x -= (v * dx) / slope;
        y -= (v * dy) / slope;
        break;
      }
    }
    out[i * 2] = x;
    out[i * 2 + 1] = y;
  }
  return out;
}

const chladni: LightViz = {
  id: "chladni",
  name: "Cimática",
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const side = Math.min(w, h) * 0.78;
    const x0 = (w - side) / 2;
    const y0 = (h - side) / 2;
    const grains = dots(state, 5200);
    let plate = (state.plate as number | undefined) ?? 0;
    let hits = (state.hits as number | undefined) ?? 0;
    let held = ((state.held as number | undefined) ?? 0) + f.dt;
    if (f.onset) hits++;
    // Cambia de figura tras unos cuantos golpes, dando tiempo a que la anterior se forme.
    if ((hits >= 6 && held > 3.5) || held > 9) {
      plate = (plate + 1 + Math.floor(Math.random() * (PLATES.length - 1))) % PLATES.length;
      hits = 0;
      held = 0;
    }
    state.plate = plate;
    state.hits = hits;
    state.held = held;
    // Cada grano tiene su sitio repartido a lo largo de las líneas quietas de la figura; al cambiar de figura vuela
    // al nuevo. (Dejarlos "caer" por la placa los amontonaba en los cruces.)
    let targets = state.targets as Float32Array | undefined;
    if (!targets || state.formed !== plate) {
      targets = chladniTargets(grains.length, PLATES[plate]!);
      state.targets = targets;
      state.formed = plate;
    }
    const jump = 0.0016 + f.beat * f.bass * 0.022;
    const sand = [new Path2D(), new Path2D()];
    let i = 0;
    for (const g of grains) {
      const pace = 1 - Math.exp(-f.dt * (2 + g.z * 4));
      g.x += (targets[i++]! - g.x) * pace + (Math.random() - 0.5) * jump;
      g.y += (targets[i++]! - g.y) * pace + (Math.random() - 0.5) * jump;
      const d = (1.1 + g.s * 1.3) * u;
      sand[g.s < 0.7 ? 0 : 1]!.rect(x0 + g.x * side, y0 + g.y * side, d, d);
    }
    ctx.strokeStyle = rgba(f.accent2, 0.3);
    ctx.lineWidth = 1.5 * u;
    ctx.strokeRect(x0 - 8 * u, y0 - 8 * u, side + 16 * u, side + 16 * u);
    ctx.fillStyle = rgba(mix(f.accent, WHITE, 0.6), 0.95);
    ctx.fill(sand[0]!);
    ctx.fillStyle = rgba(f.accent2, 0.95);
    ctx.fill(sand[1]!);
    ctx.globalCompositeOperation = "lighter";
    glow(ctx, f.accent, w / 2, h / 2, side * 0.75, f.bass * 0.09 + f.beat * 0.06);
    ctx.globalCompositeOperation = "source-over";
  },
};

const city: LightViz = {
  id: "city",
  name: "Ciudad de sonido",
  draw(ctx, w, h, f, state) {
    const cols = 17;
    const rows = 13;
    const hist = once<Float32Array[]>(state, "hist", () => []);
    let phase = ((state.phase as number | undefined) ?? 1) + f.dt * 11;
    if (phase >= 1 || !hist.length) {
      phase %= 1;
      const row = new Float32Array(cols);
      for (let c = 0; c < cols; c++) row[c] = at(f.bands, Math.abs(c - (cols - 1) / 2) / (cols / 2));
      hist.unshift(row);
      if (hist.length > rows) hist.pop();
    }
    state.phase = phase;
    // Vista isométrica: las filas nacen al fondo a la derecha y avanzan hacia delante.
    const tw = Math.min((w * 1.7) / (cols + rows), (h * 2.6) / (cols + rows));
    const th = tw * 0.52;
    const ox = w / 2 - ((cols - rows) * tw) / 4;
    const oy = h / 2 - ((cols + rows) * th) / 4 + h * 0.07;
    const low = mix(f.accent2, "0, 0, 0", 0.45);
    for (let r = 0; r < Math.min(rows, hist.length); r++) {
      const row = hist[r]!;
      for (let c = 0; c < cols; c++) {
        const v = row[c]!;
        const height = th * 0.25 + v * v * h * 0.24;
        const x = ox + ((c - r) * tw) / 2;
        const y = oy + ((c + r) * th) / 2;
        const top = y - height;
        const half = (tw / 2) * 0.84;
        const quarter = (th / 2) * 0.84;
        const body = v > 0.5 ? mix(f.accent2, f.accent, (v - 0.5) * 2) : mix(low, f.accent2, v * 2);
        const face = (color: string, points: number[]) => {
          ctx.fillStyle = `rgb(${color})`;
          ctx.beginPath();
          ctx.moveTo(points[0]!, points[1]!);
          for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i]!, points[i + 1]!);
          ctx.fill();
        };
        face(mix(body, "0, 0, 0", 0.45), [x - half, top, x, top + quarter, x, y + quarter, x - half, y]);
        face(mix(body, "0, 0, 0", 0.68), [x + half, top, x, top + quarter, x, y + quarter, x + half, y]);
        face(mix(body, WHITE, v * 0.45), [x, top - quarter, x + half, top, x, top + quarter, x - half, top]);
      }
    }
    ctx.globalCompositeOperation = "lighter";
    glow(ctx, f.accent, w / 2, h / 2, Math.min(w, h) * 0.55, f.beat * 0.13);
    ctx.globalCompositeOperation = "source-over";
  },
};

const waterfall: LightViz = {
  id: "waterfall",
  name: "Cascada",
  draw(ctx, w, h, f, state) {
    // Espectrograma: cada instante es una línea; lo anterior va cayendo.
    const cw = 240;
    const ch = 260;
    const sheet = once(state, "sheet", () => {
      const canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      return canvas;
    });
    const g = sheet.getContext("2d")!;
    let owed = ((state.owed as number | undefined) ?? 0) + f.dt * 90;
    const lines = Math.min(6, Math.floor(owed));
    owed -= lines;
    state.owed = owed;
    if (lines > 0) {
      g.drawImage(sheet, 0, lines);
      for (let x = 0; x < cw; x++) {
        const v = at(f.bands, x / (cw - 1));
        const color = v < 0.45 ? mix("0, 0, 0", f.accent2, v / 0.45) : v < 0.78 ? mix(f.accent2, f.accent, (v - 0.45) / 0.33) : mix(f.accent, WHITE, (v - 0.78) / 0.3);
        g.fillStyle = `rgb(${color})`;
        g.fillRect(x, 0, 1, lines);
      }
    }
    const width = w * 0.84;
    const x0 = (w - width) / 2;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(sheet, x0, h * 0.14, width, h * 0.74);
    const shade = ctx.createLinearGradient(0, h * 0.14, 0, h * 0.88);
    shade.addColorStop(0, "rgba(0, 0, 0, 0)");
    shade.addColorStop(1, "rgba(0, 0, 0, 1)");
    ctx.fillStyle = shade;
    ctx.fillRect(x0 - 1, h * 0.14, width + 2, h * 0.74 + 1);
    ctx.fillStyle = rgba(mix(f.accent, WHITE, 0.6), 0.9);
    ctx.fillRect(x0, h * 0.14 - 2 * unit(h), width, 2 * unit(h));
  },
};

const vector: LightViz = {
  id: "vector",
  name: "Vectorscopio",
  fade: 0.22,
  draw(ctx, w, h, f, state) {
    // La onda contra sí misma un instante después: dibuja figuras que respiran con la música.
    const u = unit(h);
    const pcm = f.wave;
    const lag = 36;
    let peak = 0.05;
    for (let i = 0; i < pcm.length; i += 4) peak = Math.max(peak, Math.abs(pcm[i]!));
    const gain = Math.max(peak, (state.gain as number | undefined) ?? peak);
    state.gain = gain * Math.exp(-f.dt * 0.8);
    const r = (Math.min(w, h) * 0.38) / gain;
    const turn = f.time * 0.12;
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const n = 260;
    const p = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      // Medio tramo de la onda, promediado: la figura se lee en vez de ser una madeja.
      const k = pcm.length ? Math.floor((i / n) * (pcm.length / 2)) : 0;
      let a = 0;
      let b = 0;
      if (pcm.length) {
        for (let j = 0; j < 8; j++) {
          a += pcm[k + j]! / 8;
          b += pcm[k + lag + j]! / 8;
        }
      }
      p[i * 2] = w / 2 + (a * cos - b * sin) * r;
      p[i * 2 + 1] = h / 2 + (a * sin + b * cos) * r;
    }
    ctx.globalCompositeOperation = "lighter";
    ctx.lineJoin = "round";
    ctx.beginPath();
    curve(ctx, p);
    ctx.strokeStyle = rgba(f.accent2, 0.07);
    ctx.lineWidth = 8 * u;
    ctx.stroke();
    ctx.strokeStyle = rgba(f.accent, 0.5);
    ctx.lineWidth = 1.5 * u;
    ctx.stroke();
    glow(ctx, f.accent, w / 2, h / 2, Math.min(w, h) * 0.16, f.beat * 0.4);
    ctx.globalCompositeOperation = "source-over";
  },
};

const flow: LightViz = {
  id: "flow",
  name: "Corrientes",
  fade: 0.075,
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const paths = [new Path2D(), new Path2D(), new Path2D()];
    const drift = f.time * 0.06;
    const speed = (26 + f.bass * 150 + f.beat * 120) * f.dt * u;
    for (const d of dots(state, 1500)) {
      const x = d.x * w;
      const y = d.y * h;
      const angle = noise(x / (260 * u) + drift, y / (260 * u)) * TAU * 2 + noise(x / (700 * u), y / (700 * u) - drift) * TAU;
      const nx = x + Math.cos(angle) * speed * (0.5 + d.z);
      const ny = y + Math.sin(angle) * speed * (0.5 + d.z);
      const path = paths[d.s < 0.46 ? 0 : d.s < 0.92 ? 1 : 2]!;
      path.moveTo(x, y);
      path.lineTo(nx, ny);
      d.x = nx / w;
      d.y = ny / h;
      d.z -= f.dt * 0.12;
      // Renace en otro sitio al salirse o al cumplir su tiempo: así no se apelmazan.
      if (d.x < 0 || d.x > 1 || d.y < 0 || d.y > 1 || d.z <= 0) {
        d.x = Math.random();
        d.y = Math.random();
        d.z = 0.4 + Math.random() * 0.6;
      }
    }
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    [
      [f.accent, 0.42, 1.3],
      [f.accent2, 0.42, 1.3],
      [mix(f.accent, WHITE, 0.7), 0.8, 2],
    ].forEach(([color, alpha, width], i) => {
      ctx.strokeStyle = rgba(color as string, alpha as number);
      ctx.lineWidth = (width as number) * u;
      ctx.stroke(paths[i]!);
    });
    ctx.globalCompositeOperation = "source-over";
  },
};

type Hoop = { z: number; shape: Float32Array };
const tunnel: LightViz = {
  id: "tunnel",
  name: "Túnel",
  fade: 0.5,
  draw(ctx, w, h, f, state) {
    const u = unit(h);
    const sides = 14;
    const hoops = once<Hoop[]>(state, "hoops", () => []);
    const speed = (0.16 + f.bass * 0.55 + f.beat * 0.2) * f.dt;
    for (const hoop of hoops) hoop.z -= speed;
    if (!hoops.length || hoops[hoops.length - 1]!.z < 0.95) {
      // Cada aro guarda la forma del sonido del momento en que nació.
      const shape = new Float32Array(sides);
      for (let i = 0; i < sides; i++) shape[i] = at(f.bands, (Math.abs(i - sides / 2) / (sides / 2)) * 0.8);
      hoops.push({ z: 1.05, shape });
    }
    while (hoops.length && hoops[0]!.z < 0.06) hoops.shift();
    const base = Math.min(w, h) * 0.11;
    const vertex = (hoop: Hoop, i: number): [number, number] => {
      const z = hoop.z;
      const bend = z * z;
      const a = (i / sides) * TAU + z * 2.2 + f.time * 0.11;
      const r = (base * (1 + hoop.shape[i % sides]! * 0.75)) / z;
      return [w / 2 + Math.sin(f.time * 0.23) * w * 0.14 * bend + Math.cos(a) * r, h / 2 + Math.cos(f.time * 0.31) * h * 0.14 * bend + Math.sin(a) * r];
    };
    ctx.globalCompositeOperation = "lighter";
    for (let k = hoops.length - 1; k >= 0; k--) {
      const hoop = hoops[k]!;
      const near = Math.min(1, (1.05 - hoop.z) * 1.6) * Math.min(1, (hoop.z - 0.06) * 5);
      const color = mix(f.accent2, f.accent, 1 - hoop.z);
      ctx.strokeStyle = rgba(color, near);
      ctx.lineWidth = (0.6 + (1 - hoop.z) * 2.6) * u;
      ctx.beginPath();
      for (let i = 0; i <= sides; i++) {
        const [x, y] = vertex(hoop, i % sides);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      const behind = hoops[k + 1];
      if (behind) {
        for (let i = 0; i < sides; i += 2) {
          ctx.moveTo(...vertex(hoop, i));
          ctx.lineTo(...vertex(behind, i));
        }
      }
      ctx.stroke();
    }
    glow(ctx, mix(f.accent, WHITE, 0.4), w / 2 + Math.sin(f.time * 0.23) * w * 0.14, h / 2 + Math.cos(f.time * 0.31) * h * 0.14, base * (1 + f.beat * 0.8), 0.35 + f.bass * 0.4);
    ctx.globalCompositeOperation = "source-over";
  },
};

export const LIGHT_VIZ: LightViz[] = [
  bars, spectrum, scope, sun, rain, ridges, fireflies, silk, matrix, stars, aurora, galaxy,
  horizon, chladni, city, waterfall, vector, flow, tunnel,
];
