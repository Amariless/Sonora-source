// El buscador del modo consola: teclado en pantalla a la izquierda y resultados a la derecha. Con el teclado
// del equipo se escribe directamente; con flechas o ratón se usa el de la pantalla, como en una consola.
import { tr } from "../../lib/i18n";
import type { TrackRow } from "../../lib/invoke";
import { playTrackNow } from "../../lib/playback";
import { playFromQueue } from "../../lib/store";
import { textMatcher } from "../../lib/text-search";
import { getAllTracksCached } from "../../lib/track-cache";
import { chosenBar, type Box, type ConsoleView, type Painter } from "./console-view";

const LETTERS = ["1234567890", "qwertyuiop", "asdfghjklñ", "zxcvbnm,.-"].map((row) => [...row]);
/** La última fila: teclas anchas. */
const ACTIONS = ["space", "delete", "clear"] as const;
const ROWS = LETTERS.length + 1;
const COLUMNS = 10;
const MAX_RESULTS = 200;

export function createSearchView(options: {
  redraw: () => void;
  /** Sonido de moverse, de teclear o de elegir. */
  sound: (name: "move" | "select" | "open") => void;
  titleOf: (track: TrackRow) => string;
}): ConsoleView {
  // Lo escrito y dónde se estaba se conservan al cambiar de pestaña.
  let query = "";
  let inResults = false;
  /** Si las flechas mueven el teclado en pantalla. Al entrar no: se baja a él, y arriba del todo se sale. */
  let inside = false;
  let kx = 0;
  let ky = 1;
  let selected = 0;
  let first = 0;
  let results: TrackRow[] = [];
  let ticket = 0;
  let visible = 8;

  async function search() {
    const mine = ++ticket;
    const matches = textMatcher(query);
    const all = query.trim() ? await getAllTracksCached() : [];
    if (mine !== ticket) return;
    results = all.filter((t) => matches(options.titleOf(t), t.artist, t.album, t.album_artist)).slice(0, MAX_RESULTS);
    selected = first = 0;
    if (!results.length) inResults = false;
    options.redraw();
  }

  function type(text: string) {
    query = text;
    options.sound("move");
    options.redraw();
    void search();
  }

  function press(row: number, column: number) {
    if (row < LETTERS.length) return type(query + LETTERS[row][column]);
    const action = ACTIONS[column];
    if (action === "space") type(`${query} `);
    else if (action === "delete") type([...query].slice(0, -1).join(""));
    else type("");
  }

  function play(index: number) {
    if (!results[index]) return;
    options.sound("select");
    playFromQueue(results, index, null);
    playTrackNow(results[index]);
    options.redraw();
  }

  /** La última fila tiene tres teclas anchas: a qué columna de letras corresponde cada una y al revés. */
  const wide = (column: number) => (column < 5 ? 0 : column < 8 ? 1 : 2);
  const narrow = [2, 6, 8];

  /** `false` si no es suya (arriba sin estar dentro). */
  function vertical(by: number): boolean {
    if (!inside) {
      if (by < 0) return true;
      inside = true;
      inResults = false;
      // Se llega desde arriba: a la primera fila.
      if (ky === LETTERS.length) kx = narrow[kx];
      ky = 0;
    } else if (inResults) {
      if (by < 0 && selected === 0) inside = inResults = false;
      else selected = Math.min(results.length - 1, Math.max(0, selected + by));
    } else {
      const next = ky + by;
      if (next < 0) inside = false;
      else if (next >= ROWS) {
        if (!results.length) return true;
        inResults = true;
      } else {
        if (ky < LETTERS.length && next === LETTERS.length) kx = wide(kx);
        else if (ky === LETTERS.length && next < LETTERS.length) kx = narrow[kx];
        ky = next;
      }
    }
    options.sound("move");
    options.redraw();
    return true;
  }

  /** `false` si se sale por el borde: entonces las flechas cambian de pestaña. */
  function horizontal(by: number): boolean {
    if (!inside) return false;
    if (inResults) {
      if (by > 0) return false;
      inResults = false;
    } else {
      const last = ky < LETTERS.length ? COLUMNS - 1 : ACTIONS.length - 1;
      if (kx + by < 0) return false;
      if (kx + by > last) {
        if (!results.length) return false;
        inResults = true;
      } else kx += by;
    }
    options.sound("move");
    options.redraw();
    return true;
  }

  function draw(p: Painter, box: Box) {
    const { ctx, colors } = p;
    const width = box.right - box.left;
    const keysWidth = Math.min(Math.floor(width * 0.46), 320);
    const cell = Math.floor(keysWidth / COLUMNS);
    const fieldHeight = p.row + 10;
    const keyHeight = Math.min(p.row + 6, Math.floor((box.bottom - box.top - fieldHeight - 10) / ROWS));

    // Lo que se lleva escrito.
    // Más apagada que la barra de lo elegido: lo que se escribe va encima y tiene que leerse.
    ctx.save();
    ctx.globalAlpha *= colors.inverse ? 1 : 0.55;
    ctx.fillStyle = colors.bar;
    ctx.fillRect(box.left, box.top, cell * COLUMNS, fieldHeight);
    ctx.restore();
    ctx.fillStyle = colors.barEdge;
    ctx.fillRect(box.left, box.top + fieldHeight - 2, cell * COLUMNS, 2);
    ctx.textAlign = "left";
    ctx.font = p.font(2);
    ctx.fillStyle = query || colors.inverse ? p.ink : colors.text;
    ctx.globalAlpha = query ? 1 : colors.inverse ? 0.75 : 0.5;
    // Si no cabe, se ve el final, que es lo que se está escribiendo.
    let shown = query;
    while (shown && p.measure(shown) > cell * COLUMNS - 22) shown = shown.slice(1);
    const y = box.top + fieldHeight / 2;
    p.put(query ? shown : tr("Escribe para buscar"), box.left + 8, y);
    ctx.globalAlpha = 1;
    if (query) ctx.fillRect(box.left + 10 + p.measure(shown), box.top + 6, 2, fieldHeight - 12);

    // Teclado. Atenuado mientras las flechas siguen arriba, en las pestañas.
    ctx.save();
    if (!inside) ctx.globalAlpha *= colors.inverse || colors.decor === "lcd" ? 0.9 : 0.7;
    const keysTop = box.top + fieldHeight + 10;
    ctx.textAlign = "center";
    ctx.font = p.font();
    const key = (x: number, yy: number, w: number, label: string, chosen: boolean, run: () => void) => {
      if (chosen) {
        chosenBar(p, x + 1, yy + 1, w - 2, keyHeight - 2, false);
        ctx.strokeStyle = colors.barEdge;
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 2, yy + 2, w - 4, keyHeight - 4);
      }
      ctx.fillStyle = chosen ? p.ink : colors.text;
      const base = ctx.globalAlpha;
      ctx.globalAlpha = base * (chosen ? 1 : 0.8);
      p.put(p.fit(label, w - 4), x + w / 2, yy + keyHeight / 2);
      ctx.globalAlpha = base;
      p.hit(x, yy, w, keyHeight, run);
    };
    LETTERS.forEach((row, r) =>
      row.forEach((letter, c) =>
        key(box.left + c * cell, keysTop + r * keyHeight, cell, letter, inside && !inResults && ky === r && kx === c, () => {
          inside = true;
          inResults = false;
          ky = r;
          kx = c;
          press(r, c);
        }),
      ),
    );
    const labels = [tr("Espacio"), tr("Borrar"), tr("Limpiar")];
    const spans = [5, 3, 2];
    let column = 0;
    ACTIONS.forEach((_, i) => {
      key(box.left + column * cell, keysTop + LETTERS.length * keyHeight, spans[i] * cell, labels[i], inside && !inResults && ky === LETTERS.length && kx === i, () => {
        inside = true;
        inResults = false;
        ky = LETTERS.length;
        kx = i;
        press(ky, i);
      });
      column += spans[i];
    });

    ctx.restore();

    // Resultados.
    const listLeft = box.left + cell * COLUMNS + 18;
    const listWidth = box.right - listLeft;
    visible = Math.max(1, Math.floor((box.bottom - box.top) / p.row));
    ctx.textAlign = "left";
    ctx.font = p.font();
    if (!results.length) {
      ctx.fillStyle = colors.text;
      ctx.globalAlpha = 0.5;
      p.put(p.fit(query.trim() ? tr("Sin resultados.") : tr("Los resultados salen aquí."), listWidth - 8), listLeft + 4, box.top + p.row / 2);
      ctx.globalAlpha = 1;
      return;
    }
    first = Math.min(Math.max(first, selected - visible + 1), selected);
    for (let i = first; i < results.length && i < first + visible; i++) {
      const track = results[i];
      const rowY = box.top + (i - first) * p.row;
      const chosen = inside && inResults && i === selected;
      if (chosen) chosenBar(p, listLeft, rowY + 1, listWidth, p.row - 2);
      ctx.font = p.font(0, chosen);
      const title = p.fit(options.titleOf(track), listWidth * 0.64);
      ctx.fillStyle = chosen ? p.ink : colors.text;
      ctx.globalAlpha = chosen ? 1 : 0.85;
      p.put(title, listLeft + 10, rowY + p.row / 2);
      const titleWidth = p.measure(title);
      ctx.font = p.font(-2);
      ctx.fillStyle = chosen && colors.inverse ? p.ink : colors.detail;
      const rest = listWidth - titleWidth - 30;
      if (track.artist && rest > 40) p.put(p.fit(track.artist, rest), listLeft + 22 + titleWidth, rowY + p.row / 2);
      ctx.globalAlpha = 1;
      p.hit(listLeft, rowY, listWidth, p.row, () => {
        inside = true;
        inResults = true;
        selected = i;
        play(i);
      });
    }
  }

  return {
    enter() {
      inside = inResults = false;
      // La biblioteca pudo cambiar desde la última vez.
      if (query) void search();
    },
    leave() {},
    draw,
    key(e) {
      if (e.key.length === 1) type(query + e.key.toLowerCase());
      else if (e.key === "Backspace") type([...query].slice(0, -1).join(""));
      else if (e.key === "Escape") {
        if (query) type("");
        else if (inside) {
          inside = inResults = false;
          options.redraw();
        } else return false;
      } else if (e.key === "Enter") {
        if (e.repeat) return true;
        if (!inside) {
          // Escrito con el teclado del equipo: Intro lleva a lo encontrado; si no, al teclado en pantalla.
          inside = true;
          inResults = results.length > 0;
          options.redraw();
        } else if (inResults) play(selected);
        else press(ky, kx);
      } else if (e.key === "ArrowUp") return vertical(-1);
      else if (e.key === "ArrowDown") return vertical(1);
      else if (e.key === "ArrowLeft") return horizontal(-1);
      else if (e.key === "ArrowRight") return horizontal(1);
      else if ((e.key === "PageUp" || e.key === "PageDown") && results.length) {
        inside = inResults = true;
        selected = Math.min(results.length - 1, Math.max(0, selected + (e.key === "PageUp" ? -visible : visible)));
        options.redraw();
      } else return false;
      return true;
    },
    wheel(step) {
      if (!results.length) return;
      inside = inResults = true;
      selected = Math.min(results.length - 1, Math.max(0, selected + step));
      options.sound("move");
      options.redraw();
    },
    busy: () => false,
  };
}
