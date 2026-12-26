// En pantallas muy anchas (ultrawide) el menú dejaba media pantalla vacía: a la derecha va un panel fijo con
// la portada, lo que suena, un vúmetro y las siguientes de la cola.
import { api, type TrackRow } from "../../lib/invoke";
import { tr } from "../../lib/i18n";
import { getFullQueueView, jumpToQueueIndex, store } from "../../lib/store";
import { playTrackNow } from "../../lib/playback";
import { wrap, type Box, type Painter } from "./console-view";

const BARS = 24;
const FETCH_MS = 50;

export function createSidePanel(options: {
  titleOf: (track: TrackRow) => string;
  cover: (track: TrackRow) => HTMLImageElement | null;
  still: () => boolean;
}) {
  const levels = new Array<number>(BARS).fill(0);
  let lastFetch = 0;
  let reference = 0.3;

  function sample() {
    const now = performance.now();
    if (now - lastFetch < FETCH_MS || !store.get().isPlaying || options.still()) return;
    lastFetch = now;
    void api
      .getVisualizerSamples()
      .then((samples) => {
        if (!samples.length) return;
        const size = Math.max(1, Math.floor(samples.length / BARS));
        const peaks = levels.map((_, i) => {
          let peak = 0;
          for (let j = i * size; j < (i + 1) * size && j < samples.length; j++) peak = Math.max(peak, Math.abs(samples[j]));
          return peak;
        });
        // Relativo a lo más fuerte de los últimos segundos, para que no se quede al tope ni plano.
        reference = Math.max(0.12, ...peaks, reference * 0.99);
        peaks.forEach((peak, i) => {
          const target = Math.min(1, (peak / reference) ** 1.6);
          levels[i] += (target - levels[i]) * (target > levels[i] ? 0.7 : 0.25);
        });
      })
      .catch(() => {});
  }

  /** `themeArt`: el tema puede poner otra cosa donde va la portada. */
  function draw(p: Painter, box: Box, themeArt?: (image: HTMLImageElement | null, x: number, y: number, side: number) => void) {
    const { ctx, colors } = p;
    const track = store.get().currentTrack;
    const width = box.right - box.left;
    ctx.textAlign = "left";
    if (!track) {
      ctx.font = p.font();
      ctx.fillStyle = colors.text;
      ctx.globalAlpha = 0.5;
      p.put(p.fit(tr("No está sonando nada."), width), box.left, box.top + p.row / 2);
      ctx.globalAlpha = 1;
      return;
    }
    sample();
    if (!store.get().isPlaying) levels.forEach((v, i) => (levels[i] = v * 0.85));

    // Dos columnas: la portada a toda la altura y, al lado, qué es, el vúmetro y lo que viene.
    const side = Math.min(box.bottom - box.top, Math.floor(width * 0.54));
    const art = options.cover(track);
    if (themeArt) themeArt(art, box.left, box.top, side);
    else {
      ctx.fillStyle = colors.bar;
      ctx.fillRect(box.left, box.top, side, side);
      if (art) ctx.drawImage(art, box.left, box.top, side, side);
    }

    const x = box.left + side + 16;
    const room = box.right - x;
    let y = box.top + p.row / 2;
    ctx.font = p.font(2, true);
    ctx.fillStyle = colors.text;
    for (const line of wrap(p, options.titleOf(track), room).slice(0, 2)) {
      p.put(line, x, y);
      y += p.row;
    }
    ctx.font = p.font(-1);
    ctx.fillStyle = colors.detail;
    for (const text of [track.artist, track.album]) {
      if (!text) continue;
      p.put(p.fit(text, room), x, y);
      y += p.row;
    }

    const meter = 34;
    const step = room / BARS;
    ctx.fillStyle = colors.progress;
    levels.forEach((level, i) => {
      const h = Math.max(2, Math.round(level * meter));
      ctx.fillRect(Math.round(x + i * step), y + meter - h, Math.max(1, Math.round(step) - 2), h);
    });
    y += meter + 6 + p.row / 2;

    const next = getFullQueueView()
      .filter((e) => !e.isPast && !e.isCurrent)
      .slice(0, 6);
    const bottom = box.bottom - p.row / 2;
    if (!next.length || y + p.row > bottom) return;
    ctx.fillStyle = colors.barEdge;
    p.put(p.fit(tr("A continuación"), room), x, y);
    for (const entry of next) {
      y += p.row;
      if (y > bottom) break;
      ctx.fillStyle = colors.text;
      ctx.globalAlpha = 0.75;
      p.put(p.fit(options.titleOf(entry.track), room), x, y);
      ctx.globalAlpha = 1;
      p.hit(x, y - p.row / 2, room, p.row, () => {
        const picked = jumpToQueueIndex(entry.rawIndex);
        if (picked) playTrackNow(picked);
      });
    }
  }

  /** Hay algo que mover: suena, o las barras aún están bajando. */
  const busy = () => !options.still() && (store.get().isPlaying || levels.some((v) => v > 0.03));

  return { draw, busy };
}
