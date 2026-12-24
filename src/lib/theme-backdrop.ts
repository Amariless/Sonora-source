// El fondo animado de los temas vivos: un lienzo chico detrás de toda la app, a pocos cuadros por segundo y solo
// mientras suena algo con la ventana a la vista (clase `anim-live`). En pausa, sin foco, en modo ligero o con
// «reducir movimiento» queda un cuadro fijo.
import { api } from "./invoke";
import { coverPalette } from "./cover-color";
import { coverThumbSrc } from "./cover-src";
import { store } from "./store";
import { makeColorReader } from "./welcome-shader";

export interface BackdropConfig {
  kind: "glow" | "horizon" | "rain" | "image";
  strength: number;
  music: boolean;
  cover: boolean;
  /** Dirección de la imagen (solo `image`). */
  image?: string;
}

type RGB = [number, number, number];
// Cuadros según lo rápido que se mueve cada uno: las manchas van despacio, la lluvia no.
const FRAME_MS = { glow: 110, horizon: 80, rain: 55, image: 100 };
const css = (c: RGB, a = 1) => `rgba(${c.map((v) => Math.round(v * 255)).join(",")},${a})`;
const mix = (a: RGB, b: RGB, t: number) => a.map((v, i) => v + (b[i] - v) * t) as RGB;

let cfg: BackdropConfig | null = null;
let layer: HTMLElement | null = null;
let ctx: CanvasRenderingContext2D | null = null;
let timer = 0;
let time = 0;
const level = { all: 0.2, bass: 0.2, treble: 0.1 };
const peak = { all: 0.05, bass: 0.05, treble: 0.02 };
let colors: { accent: string; second: string; third: string } = { accent: "#888", second: "#666", third: "#777" };
let coverKey = "";
let readColor: ReturnType<typeof makeColorReader> | null = null;
let sprites = new Map<string, HTMLCanvasElement>();
let drops: { x: number; y: number; z: number }[] = [];
let ripples: { x: number; y: number; age: number }[] = [];

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const live = () => !!cfg && document.body.classList.contains("anim-live") && !reduced();
const covered = () =>
  document.body.classList.contains("compact-mode") || !!document.querySelector('.app-shell[aria-hidden="true"], .uw');

function refreshColors() {
  if (!readColor || !cfg) return;
  const accent = readColor("--color-accent", [0.5, 0.5, 0.5]);
  const second = readColor("--color-accent-secondary", [0.4, 0.4, 0.4]);
  colors = { accent: css(accent), second: css(second), third: css(mix(accent, second, 0.5)) };
  sprites = new Map();
  const track = store.get().currentTrack;
  const src = cfg.cover && track ? coverThumbSrc(track, 96) : "";
  coverKey = src;
  if (!src) return;
  void coverPalette(src, document.documentElement.dataset.scheme !== "light").then((pair) => {
    if (!pair || coverKey !== src) return;
    colors = { accent: pair[0], second: pair[1], third: pair[0] };
    sprites = new Map();
    if (!live()) draw();
  });
}

/** Mancha de luz de un color: se pinta una vez y después solo se copia. */
function sprite(color: string): HTMLCanvasElement {
  let s = sprites.get(color);
  if (s) return s;
  s = document.createElement("canvas");
  s.width = s.height = 64;
  const g = s.getContext("2d")!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const [at, a] of [[0, 1], [0.35, 0.6], [0.7, 0.18], [1, 0]]) grad.addColorStop(at, `rgba(0,0,0,${a})`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, 64, 64);
  sprites.set(color, s);
  return s;
}

function drawGlow(w: number, h: number) {
  const list = [colors.accent, colors.second, colors.third, colors.accent];
  list.forEach((color, i) => {
    const x = w * (0.18 + 0.22 * i + 0.14 * Math.sin(time * 0.11 + i * 2.1));
    const y = h * (i % 2 ? 0.86 : 0.12) + h * 0.14 * Math.cos(time * 0.09 + i * 1.3);
    const r = Math.max(w, h) * (0.3 + 0.12 * level.bass + 0.04 * Math.sin(time * 0.2 + i));
    ctx!.globalAlpha = cfg!.strength * (0.26 + 0.3 * level.all);
    ctx!.drawImage(sprite(color), x - r, y - r, r * 2, r * 2);
  });
}

/** Arcos de carátula de casete desde la esquina de abajo a la derecha; el bombo los empuja. */
function drawHorizon(w: number, h: number) {
  const bands = [colors.accent, colors.third, colors.second, colors.accent];
  const base = Math.min(w, h) * 0.34;
  const thick = base * 0.085;
  ctx!.lineWidth = thick;
  bands.forEach((color, i) => {
    const r = base + i * thick * 1.55 + level.bass * thick * (1.2 + i * 0.35) + Math.sin(time * 0.8 - i * 0.7) * thick * 0.2;
    ctx!.globalAlpha = cfg!.strength * (0.5 - i * 0.07);
    ctx!.strokeStyle = color;
    ctx!.beginPath();
    ctx!.arc(w + thick, h * 0.9, r, Math.PI * 0.92, Math.PI * 1.55);
    ctx!.stroke();
  });
}

function drawRain(w: number, h: number, moving: boolean) {
  const count = Math.min(150, Math.round((w * h) / 4200));
  while (drops.length < count) drops.push({ x: Math.random() * w, y: Math.random() * h, z: 0.35 + Math.random() * 0.65 });
  drops.length = count;
  ctx!.strokeStyle = colors.accent;
  ctx!.lineWidth = 1;
  for (const d of drops) {
    if (moving) {
      d.y += (5 + 9 * d.z) * (0.7 + level.all * 0.9);
      d.x -= 0.6 * d.z;
      if (d.y > h) {
        d.y = -12;
        d.x = Math.random() * (w + 40);
      }
    }
    ctx!.globalAlpha = cfg!.strength * d.z * 0.75;
    ctx!.beginPath();
    ctx!.moveTo(d.x, d.y);
    ctx!.lineTo(d.x - d.z, d.y + 6 + 8 * d.z);
    ctx!.stroke();
  }
  if (moving && (Math.random() < 0.06 || level.treble > 0.75) && ripples.length < 14) {
    ripples.push({ x: Math.random() * w, y: h * (0.55 + Math.random() * 0.4), age: 0 });
  }
  ctx!.strokeStyle = colors.second;
  ripples = ripples.filter((r) => r.age < 1);
  for (const r of ripples) {
    if (moving) r.age += 0.045;
    const size = 4 + r.age * 34;
    ctx!.globalAlpha = cfg!.strength * Math.max(0, 1 - r.age) * 0.7;
    ctx!.beginPath();
    ctx!.ellipse(r.x, r.y, size, size * 0.3, 0, 0, Math.PI * 2);
    ctx!.stroke();
  }
}

function draw(moving = false) {
  if (!cfg || !layer) return;
  if (cfg.kind === "image") {
    layer.style.opacity = String(Math.min(1, cfg.strength * (0.85 + 0.3 * level.bass)));
    return;
  }
  if (!ctx) return;
  const { width: w, height: h } = ctx.canvas;
  ctx.clearRect(0, 0, w, h);
  if (cfg.kind === "glow") drawGlow(w, h);
  else if (cfg.kind === "horizon") drawHorizon(w, h);
  else drawRain(w, h, moving);
  ctx.globalAlpha = 1;
}

async function listen() {
  const samples = await api.getVisualizerSamples().catch(() => null);
  if (!samples?.length) return;
  let all = 0, low = 0, high = 0, smooth = 0, last = 0;
  for (const v of samples) {
    smooth += (v - smooth) * 0.08;
    all += v * v;
    low += smooth * smooth;
    high += (v - last) * (v - last);
    last = v;
  }
  for (const [key, sum] of [["all", all], ["bass", low], ["treble", high]] as const) {
    const value = Math.sqrt(sum / samples.length);
    // Ganancia automática: relativo a lo más fuerte de los últimos segundos.
    peak[key] = Math.max(value, peak[key] * 0.994, 0.01);
    level[key] = Math.max(value / peak[key], level[key] * 0.75);
  }
}

function tick() {
  timer = 0;
  if (!live()) return;
  if (covered()) {
    timer = window.setTimeout(tick, 500);
    return;
  }
  const step = FRAME_MS[cfg!.kind];
  time += step / 1000;
  if (cfg!.music) void listen();
  draw(true);
  timer = window.setTimeout(tick, step);
}

function wake() {
  if (live() && !timer) tick();
}

function resize() {
  if (!cfg) return;
  if (ctx) {
    const scale = cfg.kind === "glow" ? 8 : 2;
    ctx.canvas.width = Math.ceil(window.innerWidth / scale);
    ctx.canvas.height = Math.ceil(window.innerHeight / scale);
  }
  draw();
}

function remove() {
  window.clearTimeout(timer);
  timer = 0;
  layer?.remove();
  layer = null;
  ctx = null;
  drops = [];
  ripples = [];
  document.body.classList.remove("has-backdrop");
}

export function setBackdrop(next: BackdropConfig | null) {
  const shell = document.querySelector<HTMLElement>(".app-shell");
  if (!next || !shell) {
    cfg = null;
    remove();
    return;
  }
  if (!cfg || cfg.kind !== next.kind || !layer?.isConnected) {
    remove();
    layer = document.createElement(next.kind === "image" ? "div" : "canvas");
    layer.className = `theme-backdrop theme-backdrop--${next.kind}`;
    layer.setAttribute("aria-hidden", "true");
    shell.prepend(layer);
    if (layer instanceof HTMLCanvasElement) ctx = layer.getContext("2d");
  }
  cfg = next;
  if (next.image && layer) layer.style.backgroundImage = `url("${next.image}")`;
  readColor ??= makeColorReader(document.body);
  document.body.classList.add("has-backdrop");
  refreshColors();
  resize();
  wake();
}

export function installBackdrop() {
  window.addEventListener("resize", resize);
  window.addEventListener("sonora:accent-changed", () => {
    refreshColors();
    draw();
  });
  store.subscribe(() => {
    const track = store.get().currentTrack;
    if (cfg?.cover && track && coverThumbSrc(track, 96) !== coverKey) refreshColors();
  });
  new MutationObserver(wake).observe(document.body, { attributes: true, attributeFilter: ["class"] });
}
