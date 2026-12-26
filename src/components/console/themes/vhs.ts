// Videoclub: la pantalla azul de un reproductor de cintas, el texto en pantalla con sombra, el contador y las
// rayas de «tracking» al cambiar de canción o dejar la cinta en pausa.
import { tr } from "../../../lib/i18n";
import { clockText, neighbor, playGlyph, type ConsoleTheme, type Scene } from "./types";

const WHITE = "#ffffff";
const SHADOW = "rgba(0, 0, 30, 0.85)";
const GLITCH_MS = 800;

let lastPath: string | null | undefined;
let changedAt = -1;

/** Texto como el que superpone el aparato: con su sombra desplazada. `size` multiplica el alto. */
function osd(s: Scene, text: string, x: number, y: number, size = 1) {
  const { ctx } = s.p;
  const align = ctx.textAlign;
  const color = ctx.fillStyle;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  ctx.textAlign = align;
  ctx.fillStyle = SHADOW;
  s.p.put(text, 2 / size, 2 / size);
  ctx.fillStyle = color;
  s.p.put(text, 0, 0);
  ctx.restore();
}

function header(s: Scene): number {
  const { p, margin } = s;
  const { ctx } = p;
  const left = margin;
  const right = s.width - margin;
  const y = margin + 12;
  ctx.font = p.font();
  ctx.textAlign = "left";
  ctx.fillStyle = WHITE;
  const word = s.playing ? "PLAY" : s.track ? "PAUSE" : "STOP";
  osd(s, word, left, y, 1.6);
  const after = left + p.measure(word) * 1.6 + 12;
  ctx.fillStyle = SHADOW;
  playGlyph(ctx, after + 2, y + 2, 17, s.playing);
  ctx.fillStyle = WHITE;
  playGlyph(ctx, after, y, 17, s.playing);
  p.hit(left, y - 14, after - left + 20, 28, s.playPause);

  ctx.textAlign = "right";
  osd(s, `SP  ${clockText(s.position)}`, right - 24, y, 1.25);
  s.exit(right - 6, y, WHITE);

  // La sección como un canal: la anterior y la siguiente a los lados.
  const row = margin + 48;
  ctx.textAlign = "left";
  let x = left;
  const piece = (at: number | null, text: string, size: number, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = WHITE;
    osd(s, text, x, row, size);
    ctx.globalAlpha = 1;
    const w = p.measure(text) * size;
    if (at !== null && at !== s.current) p.hit(x - 4, row - 14, w + 8, 28, () => s.go(at));
    x += w + 28;
  };
  const before = neighbor(s, -1);
  if (before !== null && before !== s.current) piece(before, `‹ ${tr(s.tabs[before].label)}`, 1, 0.55);
  if (s.tabs[s.current]) piece(s.current, tr(s.tabs[s.current].label).toUpperCase(), 1.5, 1);
  for (const by of [1, 2, 3]) {
    const at = neighbor(s, by);
    if (at === null || at === s.current) break;
    const text = `${tr(s.tabs[at].label)}${by === 1 ? " ›" : ""}`;
    if (x + p.measure(text) > right) break;
    piece(at, text, 1, by === 1 ? 0.55 : 0.35);
  }
  return row + 30;
}

function footer(s: Scene) {
  const { p, margin } = s;
  const { ctx } = p;
  const left = margin;
  const right = s.width - margin;
  const bottom = s.height - margin;
  if (!s.track) return;
  ctx.font = p.font();
  ctx.textAlign = "left";
  ctx.fillStyle = WHITE;
  const titleY = bottom - 34;
  const title = p.fit(s.title, (right - left) * 0.62);
  osd(s, title, left, titleY);
  const after = left + p.measure(title) + 18;
  if (s.track.artist && right - after > 40) {
    ctx.globalAlpha = 0.7;
    osd(s, p.fit(s.track.artist, right - after), after, titleY);
    ctx.globalAlpha = 1;
  }
  // El contador: barras como las del volumen de un televisor.
  const barY = bottom - 10;
  const from = clockText(s.position);
  const to = clockText(s.track.duration_secs);
  osd(s, from, left, barY);
  const barLeft = left + p.measure(from) + 14;
  ctx.textAlign = "right";
  osd(s, to, right, barY);
  const barW = right - p.measure(to) - 14 - barLeft;
  const count = Math.floor(barW / 11);
  const ratio = s.track.duration_secs > 0 ? Math.min(1, s.position / s.track.duration_secs) : 0;
  for (let i = 0; i < count; i++) {
    const on = i < Math.round(ratio * count);
    const x = barLeft + i * 11;
    ctx.fillStyle = SHADOW;
    ctx.fillRect(x + 2, barY + (on ? -6 : 0), 6, on ? 16 : 4);
    ctx.fillStyle = WHITE;
    ctx.fillRect(x, barY + (on ? -8 : -2), 6, on ? 16 : 4);
  }
  const duration = s.track.duration_secs;
  p.hit(barLeft, barY - 10, count * 11, 20, (at) => s.seek(((at - barLeft) / (count * 11)) * duration), true);
}

/** Una franja de cinta mal leída: lo que hay ahí, desplazado de lado, con nieve encima. */
function band(s: Scene, y: number, height: number, strength: number) {
  const { ctx } = s.p;
  const canvas = ctx.canvas;
  const k = canvas.height / s.height;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const slices = 6;
  for (let i = 0; i < slices; i++) {
    const sy = Math.round((y + (height * i) / slices) * k);
    const sh = Math.max(1, Math.round((height / slices) * k));
    if (sy < 0 || sy + sh > canvas.height) continue;
    const shift = Math.round((Math.random() - 0.4) * 28 * strength * k);
    ctx.drawImage(canvas, 0, sy, canvas.width, sh, shift, sy, canvas.width, sh);
  }
  ctx.fillStyle = WHITE;
  for (let i = 0; i < 90 * strength; i++) {
    ctx.globalAlpha = Math.random() * 0.7 * strength;
    ctx.fillRect(Math.random() * canvas.width, (y + Math.random() * height) * k, (4 + Math.random() * 40) * k, Math.max(1, k));
  }
  ctx.restore();
}

function overlay(s: Scene) {
  const path = s.track?.path ?? null;
  if (path !== lastPath) {
    if (lastPath !== undefined) changedAt = performance.now();
    lastPath = path;
  }
  if (s.still) return;
  const t = changedAt < 0 ? 1 : (performance.now() - changedAt) / GLITCH_MS;
  if (t < 1) {
    // Dos franjas que recorren la pantalla de arriba abajo y se van calmando.
    band(s, s.height * t, 46, 1 - t * 0.7);
    band(s, s.height * ((t + 0.45) % 1), 20, (1 - t) * 0.8);
  } else if (!s.playing && s.track) {
    band(s, s.height - s.margin - 92 + Math.sin(performance.now() / 90) * 2, 12, 0.35);
  }
}

export const vhs: ConsoleTheme = {
  background(s) {
    const { ctx } = s.p;
    ctx.fillStyle = "#0e0f8a";
    ctx.fillRect(0, 0, s.width, s.height);
  },
  header,
  footer: { height: 56, draw: footer },
  overlay,
  busy: (s) => !s.still && !!s.track && (!s.playing || (changedAt >= 0 && performance.now() - changedAt < GLITCH_MS + 100) || s.track.path !== lastPath),
};
