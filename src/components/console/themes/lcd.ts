// Portátil LCD: cuatro tonos de una pantalla reflectante, texto oscuro sobre claro, pestañas en una fila con
// marco y las portadas tramadas punto a punto.
import { icon, type IconName } from "../../../lib/icons";
import { tr } from "../../../lib/i18n";
import { CONSOLE_TABS } from "../console-options";
import { clockText, playGlyph, type ConsoleTheme, type Scene } from "./types";

const DARK = "#222c17";
const MID = "#55693a";
const LIGHT = "#93a362";
const PALE = "#c6d090";
const TONES = [DARK, MID, LIGHT, PALE].map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));

const DITHER = 80;
const dithered = new WeakMap<HTMLImageElement, HTMLCanvasElement>();
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function dither(image: HTMLImageElement): HTMLCanvasElement {
  let out = dithered.get(image);
  if (out) return out;
  out = document.createElement("canvas");
  out.width = out.height = DITHER;
  const g = out.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(image, 0, 0, DITHER, DITHER);
  const data = g.getImageData(0, 0, DITHER, DITHER);
  const light = new Float32Array(DITHER * DITHER);
  for (let i = 0; i < light.length; i++) light[i] = (data.data[i * 4] * 0.3 + data.data[i * 4 + 1] * 0.59 + data.data[i * 4 + 2] * 0.11) / 255;
  // Se estira el contraste: con cuatro tonos, una portada apagada quedaría en dos.
  const sorted = [...light].sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.03)];
  const range = Math.max(0.2, sorted[Math.floor(sorted.length * 0.97)] - low);
  for (let i = 0; i < light.length; i++) {
    const x = i % DITHER;
    const y = (i / DITHER) | 0;
    const value = Math.min(1, Math.max(0, (light[i] - low) / range)) * 3 + (BAYER[(y % 4) * 4 + (x % 4)] / 16 - 0.5);
    const tone = TONES[Math.min(3, Math.max(0, Math.round(value)))];
    data.data.set([tone[0], tone[1], tone[2], 255], i * 4);
  }
  g.putImageData(data, 0, 0);
  dithered.set(image, out);
  return out;
}

const icons = new Map<string, HTMLImageElement>();
function iconImage(name: IconName, color: string): HTMLImageElement {
  let image = icons.get(name + color);
  if (!image) {
    image = new Image();
    const svg = icon(name, 48)
      .replace(/currentColor/g, color)
      .replace(/(<svg\s[^>]*?style="[^"]*")([^>]*)>/, (_, head, rest) => `${head}${rest.replace(/\s(width|height)="[^"]*"/g, "")}>`);
    image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    icons.set(name + color, image);
  }
  return image;
}

function header(s: Scene): number {
  const { p, margin } = s;
  const { ctx } = p;
  const left = margin;
  const right = s.width - margin;
  ctx.fillStyle = DARK;
  ctx.fillRect(left, margin, right - left, 22);
  const y = margin + 11;
  ctx.font = p.font();
  ctx.textAlign = "left";
  ctx.fillStyle = PALE;
  p.put("SONORA", left + 8, y);
  ctx.textAlign = "right";
  p.put(new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }), right - 28, y);
  s.exit(right - 12, y, PALE);
  // El volumen, como el indicador de pilas de una portátil.
  const cells = Math.round(s.volume * 5);
  const from = left + 8 + p.measure("SONORA") + 18;
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = i < cells ? PALE : MID;
    ctx.fillRect(from + i * 8, margin + 7, 6, 9);
  }

  // Las pestañas, en una ventana de doble línea.
  const top = margin + 30;
  const size = Math.min(44, Math.floor((right - left - 12) / s.tabs.length));
  const boxW = size * s.tabs.length + 12;
  const boxX = left + Math.floor((right - left - boxW) / 2);
  ctx.strokeStyle = DARK;
  ctx.lineWidth = 2;
  ctx.strokeRect(boxX, top, boxW, 40);
  ctx.lineWidth = 1;
  ctx.strokeRect(boxX + 3.5, top + 3.5, boxW - 7, 33);
  s.tabs.forEach((tab, i) => {
    const x = boxX + 6 + i * size;
    const chosen = i === s.current;
    if (chosen) {
      ctx.fillStyle = DARK;
      ctx.fillRect(x + 1, top + 6, size - 2, 28);
    }
    const image = iconImage(CONSOLE_TABS.find((t) => t.id === tab.id)!.icon, chosen ? PALE : DARK);
    const glyph = Math.min(20, size - 6);
    if (image.complete && image.naturalWidth) ctx.drawImage(image, x + (size - glyph) / 2, top + 20 - glyph / 2, glyph, glyph);
    p.hit(x, top, size, 40, () => s.go(i));
  });
  const tab = s.tabs[s.current];
  ctx.textAlign = "center";
  ctx.font = p.font(0, true);
  ctx.fillStyle = DARK;
  if (tab) p.put(`— ${tr(tab.label)} —`, s.width / 2, top + 54);
  return top + 68;
}

function footer(s: Scene) {
  const { p, margin } = s;
  const { ctx } = p;
  const left = margin;
  const right = s.width - margin;
  const bottom = s.height - margin;
  ctx.fillStyle = DARK;
  for (let x = left; x < right; x += 8) ctx.fillRect(x, bottom - 52, 4, 2);
  if (!s.track) return;
  const titleY = bottom - 34;
  playGlyph(ctx, left + 2, titleY, 12, !s.playing);
  p.hit(left - 6, titleY - 11, 28, 22, s.playPause);
  ctx.textAlign = "left";
  ctx.font = p.font();
  const title = p.fit(s.title, (right - left) * 0.62);
  p.put(title, left + 24, titleY);
  const after = left + 24 + p.measure(title) + 16;
  if (s.track.artist && right - after > 40) {
    ctx.fillStyle = MID;
    p.put(p.fit(s.track.artist, right - after), after, titleY);
  }
  const time = `${clockText(s.position)} / ${clockText(s.track.duration_secs)}`;
  const barY = bottom - 10;
  ctx.font = p.font(-2);
  const barW = right - left - p.measure(time) - 16;
  const count = Math.floor(barW / 10);
  const ratio = s.track.duration_secs > 0 ? Math.min(1, s.position / s.track.duration_secs) : 0;
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = i < Math.round(ratio * count) ? DARK : LIGHT;
    ctx.fillRect(left + i * 10, barY - 6, 8, 12);
  }
  ctx.textAlign = "right";
  ctx.fillStyle = DARK;
  p.put(time, right, barY);
  const duration = s.track.duration_secs;
  p.hit(left, barY - 9, count * 10, 18, (at) => s.seek(((at - left) / (count * 10)) * duration), true);
}

export const lcd: ConsoleTheme = {
  background(s) {
    s.p.ctx.fillStyle = PALE;
    s.p.ctx.fillRect(0, 0, s.width, s.height);
  },
  header,
  footer: { height: 56, draw: footer },
  art(s, image, x, y, side) {
    const { ctx } = s.p;
    // Múltiplo entero del tamaño de la trama: así los puntos salen todos iguales.
    const inner = DITHER * Math.max(1, Math.floor((side - 8) / DITHER));
    const fit = inner >= side * 0.7 ? inner : side - 8;
    ctx.strokeStyle = DARK;
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 1.5, y + 1.5, fit + 5, fit + 5);
    ctx.fillStyle = LIGHT;
    ctx.fillRect(x + 4, y + 4, fit, fit);
    if (!image) return;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(dither(image), x + 4, y + 4, fit, fit);
    ctx.imageSmoothingEnabled = true;
  },
};
