// Teletexto: ocho colores, sin degradados, páginas numeradas, el nombre de la sección a doble altura y los
// cuatro enlaces de color abajo. La portada se convierte en gráficos de mosaico.
import { tr } from "../../../lib/i18n";
import { clockText, neighbor, playGlyph, type ConsoleTheme, type Scene } from "./types";

const WHITE = "#ffffff";
const RED = "#ff0000";
const GREEN = "#00ff00";
const YELLOW = "#ffff00";
const BLUE = "#0000ff";
const CYAN = "#00ffff";

const MOSAIC = 72;
const mosaics = new WeakMap<HTMLImageElement, HTMLCanvasElement>();
/** Matriz de Bayer 4×4, para repartir los tonos entre los ocho colores. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

function mosaic(image: HTMLImageElement): HTMLCanvasElement {
  let out = mosaics.get(image);
  if (out) return out;
  out = document.createElement("canvas");
  out.width = out.height = MOSAIC;
  const g = out.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(image, 0, 0, MOSAIC, MOSAIC);
  const data = g.getImageData(0, 0, MOSAIC, MOSAIC);
  // Se estira el contraste: con solo «encendido o apagado» por color, una portada oscura salía casi negra.
  const lights = Array.from({ length: MOSAIC * MOSAIC }, (_, i) => Math.max(data.data[i * 4], data.data[i * 4 + 1], data.data[i * 4 + 2])).sort((a, b) => a - b);
  const low = lights[Math.floor(lights.length * 0.04)];
  const gain = 255 / Math.max(60, lights[Math.floor(lights.length * 0.96)] - low);
  for (let y = 0; y < MOSAIC; y++)
    for (let x = 0; x < MOSAIC; x++) {
      const at = (y * MOSAIC + x) * 4;
      const offset = (BAYER[(y % 4) * 4 + (x % 4)] / 16 - 0.5) * 110;
      for (let c = 0; c < 3; c++) data.data[at + c] = (data.data[at + c] - low) * gain + offset > 120 ? 255 : 0;
    }
  g.putImageData(data, 0, 0);
  mosaics.set(image, out);
  return out;
}

function header(s: Scene): number {
  const { p, margin } = s;
  const { ctx } = p;
  const left = margin;
  const right = s.width - margin;
  const y = margin + 8;
  const tab = s.tabs[s.current];
  const now = new Date();
  ctx.textAlign = "left";
  ctx.font = p.font();
  let x = left;
  const say = (text: string, color: string, gap = 14) => {
    ctx.fillStyle = color;
    p.put(text, x, y);
    x += p.measure(text) + gap;
  };
  say(`P${s.pageEntry ? s.pageEntry.padEnd(3, ".") : tab?.page ?? 100}`, WHITE);
  ctx.fillStyle = BLUE;
  ctx.fillRect(x, y - p.row / 2 + 2, p.measure(" SONORATEXT "), p.row - 4);
  say(" SONORATEXT ", YELLOW);
  // Mientras se busca una página, el contador corre como en los televisores.
  say(String(s.pageEntry ? 100 + (Math.floor(performance.now() / 45) % 800) : tab?.page ?? 100), WHITE);
  const date = now.toLocaleDateString(undefined, { weekday: "short", day: "2-digit", month: "short" });
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}/${String(now.getSeconds()).padStart(2, "0")}`;
  ctx.textAlign = "right";
  ctx.fillStyle = YELLOW;
  p.put(time, right - 22, y);
  const timeWidth = p.measure(time);
  if (right - 34 - timeWidth - p.measure(date) > x) {
    ctx.fillStyle = GREEN;
    p.put(date, right - 34 - timeWidth, y);
  }
  s.exit(right - 6, y, WHITE);

  // La sección, a doble altura sobre una banda azul.
  const top = margin + 22;
  const band = p.row * 2;
  ctx.fillStyle = BLUE;
  ctx.fillRect(left, top, right - left, band);
  ctx.textAlign = "left";
  ctx.font = p.font(0, true);
  const label = (tab ? tr(tab.label) : "").toUpperCase();
  ctx.save();
  ctx.translate(left + 10, top + band / 2);
  ctx.scale(1, 2);
  ctx.fillStyle = YELLOW;
  p.put(label, 0, 0);
  ctx.restore();
  const used = left + 10 + p.measure(label) + 24;

  // Las páginas de al lado, para ir con un clic.
  ctx.font = p.font(-2);
  ctx.textAlign = "right";
  let end = right - 10;
  for (const by of [2, 1, -1]) {
    const at = neighbor(s, by);
    if (at === null || at === s.current) continue;
    const next = s.tabs[at];
    const text = `${by < 0 ? "‹ " : ""}${next.page} ${tr(next.label)}${by > 0 ? " ›" : ""}`;
    const w = p.measure(text);
    if (end - w < used) break;
    ctx.fillStyle = CYAN;
    p.put(text, end, top + band / 2);
    p.hit(end - w - 4, top, w + 8, band, () => s.go(at));
    end -= w + 22;
  }
  return top + band + 10;
}

function footer(s: Scene) {
  const { p, margin } = s;
  const { ctx } = p;
  const left = margin;
  const right = s.width - margin;
  const bottom = s.height - margin;

  // Fastext: cuatro enlaces de color (anterior, siguiente y dos atajos), sin repetir página.
  const fastY = bottom - 8;
  const used = new Set<number | null>([s.current]);
  const link = (...wanted: (number | string | null)[]) => {
    for (const w of wanted) {
      const at = typeof w === "string" ? s.tabs.findIndex((t) => t.id === w) : w;
      if (at === null || at < 0 || used.has(at)) continue;
      used.add(at);
      return at;
    }
    return null;
  };
  const links: [string, number | null][] = [
    [RED, link(neighbor(s, -1), "screen")],
    [GREEN, link(neighbor(s, 1), "now")],
    [YELLOW, link("queue", "songs", "now")],
    [CYAN, link("lyrics", "search", "albums")],
  ];
  const cell = (right - left) / 4;
  ctx.textAlign = "center";
  ctx.font = p.font();
  links.forEach(([color, at], i) => {
    if (at === null || at < 0) return;
    ctx.fillStyle = color;
    p.put(p.fit(tr(s.tabs[at].label), cell - 10), left + cell * i + cell / 2, fastY);
    p.hit(left + cell * i, fastY - p.row / 2, cell, p.row, () => s.go(at));
  });

  if (!s.track) return;
  const titleY = bottom - 58;
  ctx.fillStyle = WHITE;
  playGlyph(ctx, left + 2, titleY, 13, !s.playing);
  p.hit(left - 6, titleY - 11, 28, 22, s.playPause);
  ctx.textAlign = "left";
  const title = p.fit(s.title, (right - left) * 0.62);
  p.put(title, left + 24, titleY);
  const after = left + 24 + p.measure(title) + 16;
  if (s.track.artist && right - after > 40) {
    ctx.fillStyle = CYAN;
    p.put(p.fit(s.track.artist, right - after), after, titleY);
  }

  // La barra, hecha de bloques de mosaico.
  const time = `${clockText(s.position)}/${clockText(s.track.duration_secs)}`;
  const barY = bottom - 36;
  const barW = right - left - p.measure(time) - 14;
  const count = Math.floor(barW / 9);
  const ratio = s.track.duration_secs > 0 ? Math.min(1, s.position / s.track.duration_secs) : 0;
  for (let i = 0; i < count; i++) {
    ctx.fillStyle = i < Math.round(ratio * count) ? YELLOW : BLUE;
    ctx.fillRect(left + i * 9, barY - 5, 7, 10);
  }
  ctx.textAlign = "right";
  ctx.fillStyle = WHITE;
  p.put(time, right, barY);
  const duration = s.track.duration_secs;
  p.hit(left, barY - 9, count * 9, 18, (at) => s.seek(((at - left) / (count * 9)) * duration), true);
}

export const teletext: ConsoleTheme = {
  background(s) {
    s.p.ctx.fillStyle = "#000000";
    s.p.ctx.fillRect(0, 0, s.width, s.height);
  },
  header,
  footer: { height: 84, draw: footer },
  art(s, image, x, y, side) {
    const { ctx } = s.p;
    ctx.fillStyle = BLUE;
    ctx.fillRect(x, y, side, side);
    if (!image) return;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mosaic(image), x, y, side, side);
    ctx.imageSmoothingEnabled = true;
  },
  // El reloj con segundos y el contador de página.
  busy: (s) => !!s.pageEntry,
};
