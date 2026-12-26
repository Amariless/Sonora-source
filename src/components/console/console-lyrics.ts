// La letra en el modo consola: centrada, con los colores del tema, el renglón que suena sobre la barra y los
// puntos de instrumental moviéndose con la música. ↑/↓ recorren la letra e Intro salta ahí.
import { api } from "../../lib/invoke";
import { isLightMode } from "../../lib/perf-mode";
import { tr } from "../../lib/i18n";
import { buildLyricsDisplayLines, findActiveLyricIndex, loadLyricsForTrack, type LyricsDisplayLine } from "../../lib/lyrics-loader";
import { driveMelodyDots, type MelodyDotsHandle } from "../../lib/melody-dots-viz";
import { getInterpolatedPositionSecs, setKnownPosition, store } from "../../lib/store";
import { chosenBar, wrap, type Box, type ConsoleView, type Painter } from "./console-view";

const DOTS = 3;
/** Sin tocar nada durante este tiempo, la letra vuelve a seguir a la canción. */
const BROWSE_MS = 4000;

/** Un punto de instrumental: el controlador de siempre escribe en él como en un elemento de la página. */
function dot() {
  const d = {
    level: 0,
    style: { setProperty: (_name: string, value: string) => (d.level = Number(value)) },
  };
  return d;
}

export function createLyricsView(redraw: () => void): ConsoleView {
  let path: string | null = null;
  let lines: LyricsDisplayLine[] = [];
  let loading = false;
  let gaps = new Map<number, ReturnType<typeof dot>[]>();
  let driver: MelodyDotsHandle | null = null;
  let active = 0;
  let browse: number | null = null;
  let browsedAt = 0;
  let scroll = 0;
  let target = 0;
  let snap = true;
  let lastDraw = 0;
  /** Los renglones ya repartidos: medir toda la letra en cada cuadro la hacía ir a tirones. */
  let wrapped = new Map<string, string[]>();
  let wrapStamp = "";
  const still = () => isLightMode() || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function load() {
    const track = store.get().currentTrack;
    const wanted = track?.path ?? null;
    if (wanted === path) return;
    path = wanted;
    lines = [];
    gaps = new Map();
    wrapped = new Map();
    browse = null;
    snap = true;
    loading = !!track;
    if (!track) return;
    void loadLyricsForTrack(track).then(({ lyrics }) => {
      if (path !== wanted) return;
      loading = false;
      lines = lyrics ? buildLyricsDisplayLines(lyrics.lines, track.duration_secs) : [];
      lines.forEach((line, i) => {
        if (line.kind === "gap") gaps.set(i, Array.from({ length: DOTS }, dot));
      });
      redraw();
    });
  }

  function seek(index: number) {
    const line = lines[index];
    if (!line) return;
    setKnownPosition(line.startMs / 1000);
    void api.seekTo(line.startMs / 1000);
    browse = null;
    redraw();
  }

  function step(by: number) {
    if (!lines.length) return;
    browse = Math.min(lines.length - 1, Math.max(0, (browse ?? active) + by));
    browsedAt = performance.now();
    redraw();
  }

  function draw(p: Painter, box: Box) {
    load();
    const { ctx, colors } = p;
    const cx = (box.left + box.right) / 2;
    const width = box.right - box.left - 24;
    ctx.textAlign = "center";
    ctx.font = p.font();
    if (!lines.length) {
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = colors.text;
      const why = !path ? tr("No está sonando nada.") : loading ? tr("Buscando la letra…") : tr("No hay letra para esta canción.");
      p.put(p.fit(why, width), cx, (box.top + box.bottom) / 2);
      ctx.globalAlpha = 1;
      return;
    }
    active = findActiveLyricIndex(lines, getInterpolatedPositionSecs() * 1000);
    if (browse !== null && performance.now() - browsedAt > BROWSE_MS) browse = null;
    const focus = browse ?? active;

    // Alturas: cada renglón se reparte en las líneas que necesite; el que suena va más grande.
    ctx.font = p.font();
    const stamp = `${width}|${ctx.font}|${p.measure("MMMM")}`;
    if (stamp !== wrapStamp) {
      wrapStamp = stamp;
      wrapped = new Map();
    }
    const blocks = lines.map((line, i) => {
      if (line.kind === "gap") return { rows: [] as string[], height: p.row + 8 };
      const key = `${i}|${i === active}`;
      let rows = wrapped.get(key);
      if (!rows) {
        ctx.font = p.font(i === active ? 3 : 0, i === active);
        rows = wrap(p, line.line.text, width);
        wrapped.set(key, rows);
      }
      return { rows, height: rows.length * p.row + 8 };
    });
    let offset = 0;
    const tops = blocks.map((b) => {
      const top = offset;
      offset += b.height;
      return top;
    });
    target = tops[focus] + blocks[focus].height / 2;
    // Frenado por tiempo, no por cuadro: se asienta igual de rápido vaya a 30 o a 60.
    const now = performance.now();
    const dt = Math.min(34, now - lastDraw);
    lastDraw = now;
    if (snap || still() || Math.abs(target - scroll) <= 0.5) scroll = target;
    else scroll += (target - scroll) * (1 - Math.exp(-dt / 60));
    snap = false;

    const middle = (box.top + box.bottom) / 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
    ctx.clip();
    blocks.forEach((block, i) => {
      const y = Math.round(middle + tops[i] - scroll);
      if (y > box.bottom || y + block.height < box.top) return;
      const current = i === active;
      // Lo que queda lejos del centro se apaga poco a poco.
      const distance = Math.abs(y + block.height / 2 - middle) / ((box.bottom - box.top) / 2);
      const fade = Math.max(0.35, 1 - distance * 0.6);
      if (i === focus) chosenBar(p, box.left, y + 2, box.right - box.left, block.height - 4, !current || browse !== null);
      ctx.globalAlpha = current ? 1 : i < active ? fade * 0.6 : fade * 0.85;
      if (lines[i].kind === "gap") {
        const levels = gaps.get(i)!;
        // Sobre una barra opaca los puntos van en el color que contrasta con ella.
        ctx.fillStyle = current ? (colors.inverse && i === focus ? p.ink : colors.barEdge) : colors.text;
        levels.forEach((d, n) => {
          const level = current ? d.level : 0;
          const size = Math.round(5 + level * 8);
          const x = Math.round(cx + (n - (DOTS - 1) / 2) * 24);
          ctx.fillRect(x - size / 2, Math.round(y + block.height / 2 - size / 2 - level * 6), size, size);
        });
      } else {
        ctx.font = p.font(current ? 3 : 0, current);
        // Al recorrer la letra, el renglón que suena puede no ser el de la barra: fuera de ella no usa su color de encima.
        ctx.fillStyle = i === focus && (current || colors.inverse) ? p.ink : current ? colors.barEdge : colors.text;
        block.rows.forEach((row, n) => p.put(row, cx, y + 4 + n * p.row + p.row / 2));
      }
      ctx.globalAlpha = 1;
      if (y >= box.top - 4 && y + block.height <= box.bottom + 4) p.hit(box.left, y, box.right - box.left, block.height, () => seek(i));
    });
    ctx.restore();
  }

  return {
    enter() {
      path = null;
      driver?.stop();
      driver = driveMelodyDots(() =>
        [...gaps].map(([i, dots]) => ({ dots: dots as unknown as HTMLElement[], active: i === active && store.get().isPlaying })),
      );
    },
    leave() {
      driver?.stop();
      driver = null;
      browse = null;
    },
    draw,
    key(e) {
      if (e.key === "ArrowUp") step(-1);
      else if (e.key === "ArrowDown") step(1);
      else if (e.key === "Enter" && lines.length) seek(browse ?? active);
      else return false;
      return true;
    },
    wheel: step,
    moving: () => Math.abs(target - scroll) > 0.5,
    busy() {
      // Al cambiar de canción, mientras se centra la letra, al soltar la que se recorría o con los puntos vivos.
      if ((store.get().currentTrack?.path ?? null) !== path) return true;
      if (Math.abs(target - scroll) > 0.5) return true;
      if (browse !== null && performance.now() - browsedAt > BROWSE_MS) return true;
      if (!lines.length) return false;
      if (findActiveLyricIndex(lines, getInterpolatedPositionSecs() * 1000) !== active) return true;
      return [...gaps].some(([i, dots]) => (i === active && store.get().isPlaying) || dots.some((d) => d.level > 0.01));
    },
  };
}
