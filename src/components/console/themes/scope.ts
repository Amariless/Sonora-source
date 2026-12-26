// Osciloscopio: la retícula del tubo, las lecturas de un instrumento y el trazo que dibuja la propia canción,
// en el sitio de la portada (cada muestra contra la de un poco después) y como barra de avance.
import { clockText, playGlyph, type ConsoleTheme, type Scene } from "./types";

const TRACE = "#a8ffba";
const DIM = "rgba(120, 255, 150, 0.4)";
const GRID = "rgba(120, 255, 150, 0.11)";
const AXIS = "rgba(120, 255, 150, 0.22)";
const DIVISION = 44;

let reference = 0.2;

/** La amplitud con la que se escala, para que una canción suave no quede en un punto. */
function scaleFor(samples: Float32Array): number {
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  reference = Math.max(0.06, peak, reference * 0.97);
  return 1 / reference;
}

function background(s: Scene) {
  const { ctx } = s.p;
  ctx.fillStyle = "#021207";
  ctx.fillRect(0, 0, s.width, s.height);
  const cx = Math.round(s.width / 2);
  const cy = Math.round(s.height / 2);
  ctx.fillStyle = GRID;
  for (let x = cx % DIVISION; x < s.width; x += DIVISION) ctx.fillRect(x, 0, 1, s.height);
  for (let y = cy % DIVISION; y < s.height; y += DIVISION) ctx.fillRect(0, y, s.width, 1);
  // Los dos ejes del centro, con sus marcas finas.
  ctx.fillStyle = AXIS;
  ctx.fillRect(cx, 0, 1, s.height);
  ctx.fillRect(0, cy, s.width, 1);
  const tick = DIVISION / 5;
  for (let x = cx % tick; x < s.width; x += tick) ctx.fillRect(Math.round(x), cy - 2, 1, 5);
  for (let y = cy % tick; y < s.height; y += tick) ctx.fillRect(cx - 2, Math.round(y), 5, 1);
}

function art(s: Scene, _image: HTMLImageElement | null, x: number, y: number, side: number) {
  const { p } = s;
  const { ctx } = p;
  ctx.fillStyle = "rgba(0, 12, 3, 0.75)";
  ctx.fillRect(x, y, side, side);
  ctx.strokeStyle = AXIS;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, side - 1, side - 1);
  const cx = x + side / 2;
  const cy = y + side / 2;
  ctx.fillStyle = GRID;
  for (let i = 1; i < 8; i++) {
    ctx.fillRect(Math.round(x + (side * i) / 8), y, 1, side);
    ctx.fillRect(x, Math.round(y + (side * i) / 8), side, 1);
  }
  const samples = s.playing ? s.samples() : new Float32Array();
  if (samples.length < 64) {
    ctx.fillStyle = TRACE;
    ctx.fillRect(cx - 2, cy - 2, 4, 4);
  } else {
    const gain = scaleFor(samples) * side * 0.44;
    // Cada muestra contra la de un milisegundo después: los tonos dibujan lazos, como una figura de Lissajous.
    const delay = 52;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, side, side);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.beginPath();
    for (let i = 0; i + delay < samples.length; i += 1) {
      const px = samples[i] * gain;
      const py = -samples[i + delay] * gain;
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
    }
    ctx.strokeStyle = TRACE;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.2;
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();
  }
  ctx.textAlign = "left";
  ctx.font = p.font(-3);
  ctx.fillStyle = DIM;
  p.put("X-Y", x + 6, y + 11);
}

function footer(s: Scene) {
  const { p, margin } = s;
  const { ctx } = p;
  const left = margin;
  const right = s.width - margin;
  const bottom = s.height - margin;
  if (!s.track) return;
  const titleY = bottom - 38;
  ctx.fillStyle = TRACE;
  playGlyph(ctx, left + 2, titleY, 12, !s.playing);
  p.hit(left - 6, titleY - 11, 28, 22, s.playPause);
  ctx.textAlign = "left";
  ctx.font = p.font();
  const status = s.playing ? "TRIG'D" : "STOP";
  ctx.textAlign = "right";
  ctx.fillStyle = s.playing ? TRACE : "#ffd27a";
  p.put(status, right, titleY);
  const statusLeft = right - p.measure(status) - 18;
  ctx.textAlign = "left";
  ctx.fillStyle = TRACE;
  const title = p.fit(s.title, (statusLeft - left - 24) * 0.66);
  p.put(title, left + 24, titleY);
  const after = left + 24 + p.measure(title) + 16;
  if (s.track.artist && statusLeft - after > 40) {
    ctx.fillStyle = DIM;
    p.put(p.fit(s.track.artist, statusLeft - after), after, titleY);
  }

  // El avance es el trazo mismo: lo recorrido, encendido.
  const barY = bottom - 10;
  const time = `${clockText(s.position)} / ${clockText(s.track.duration_secs)}`;
  ctx.font = p.font(-2);
  const barW = right - left - p.measure(time) - 16;
  const ratio = s.track.duration_secs > 0 ? Math.min(1, s.position / s.track.duration_secs) : 0;
  const samples = s.playing ? s.samples() : new Float32Array();
  const gain = samples.length ? scaleFor(samples) * 11 : 0;
  const trace = (from: number, to: number, color: string) => {
    ctx.beginPath();
    for (let x = from; x <= to; x += 2) {
      const at = Math.floor(((x - left) / barW) * (samples.length - 1));
      const y = barY - (samples[at] ?? 0) * gain;
      if (x === from) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };
  const head = left + barW * ratio;
  trace(left, head, TRACE);
  trace(head, left + barW, DIM);
  ctx.fillStyle = TRACE;
  ctx.fillRect(Math.round(head), barY - 12, 2, 24);
  ctx.textAlign = "right";
  p.put(time, right, barY);
  const duration = s.track.duration_secs;
  p.hit(left, barY - 12, barW, 24, (at) => s.seek(((at - left) / barW) * duration), true);
}

export const scope: ConsoleTheme = {
  background,
  art,
  footer: { height: 60, draw: footer },
  busy: (s) => s.playing && !s.still,
};
