// El mini reproductor cuando el tema es una skin clásica de Winamp: ventana principal, ecualizador y lista,
// dibujados con los mapas de bits de la skin y conectados al motor y la cola de Sonora. Todo se dibuja en un
// solo lienzo, en coordenadas de la skin (275 de ancho); encima van los controles, invisibles, que son los que
// reciben el ratón y el teclado. Se ocupa del mismo hueco que el mini reproductor propio (`MiniPlayer`).
import "../styles/winamp.css";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type EqProfile, type TrackRow } from "../lib/invoke";
import {
  store,
  getFullQueueView,
  getInterpolatedPositionSecs,
  jumpToQueueIndex,
  removeFromQueue,
  addToEndOfQueue,
  setKnownPosition,
  setShuffleEnabled,
} from "../lib/store";
import { playTrackNow } from "../lib/playback";
import { getPersistedEqActive, getPersistedEqProfile, savePersistedEqActive, savePersistedEqProfile } from "../lib/eq-store";
import { getMiniPlayerConfig, saveMiniPlayerConfig, type MiniSize } from "../lib/mini-player-config";
import { tr } from "../lib/i18n";
import type { BitmapName, WinampSkin } from "../lib/winamp-skin";
import type { MiniPlayer } from "./mini-player";

const WIDTH = 275;
const MAIN_H = 116;
const EQ_H = 116;
const PL_STEP = 29;
const PL_CHROME = 58;
const ROW_H = 13;
const BARS = 19;
/** Frecuencias de las diez bandas del ecualizador de Winamp. */
const EQ_FREQS = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000];
const SCALE: Record<MiniSize, number> = { s: 1, m: 2, l: 3 };
const STATE_KEY = "sonora:winamp";

interface WinampState {
  eq: boolean;
  pl: boolean;
  /** Tramos de 29 px de la lista (2 = 116 px, el mínimo de Winamp). */
  plRows: number;
  /** 0 = sin visualizador, 1 = barras, 2 = osciloscopio. */
  vis: number;
  remaining: boolean;
  balance: number;
}

function readState(): WinampState {
  const base: WinampState = { eq: true, pl: true, plRows: 4, vis: 1, remaining: false, balance: 0 };
  try {
    const s = { ...base, ...JSON.parse(localStorage.getItem(STATE_KEY) ?? "{}") } as WinampState;
    s.plRows = Math.min(10, Math.max(2, Math.round(s.plRows) || base.plRows));
    s.balance = Math.min(1, Math.max(-1, Number(s.balance) || 0));
    return s;
  } catch {
    return base;
  }
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function trackLine(track: TrackRow): string {
  const title = track.title ?? track.path.split(/[\\/]/).pop() ?? "";
  return track.artist ? `${track.artist} - ${title}` : title;
}

// ---- La letra de mapa de bits (text.bmp): celdas de 5x6 en tres filas. ----
const GLYPHS: Record<string, [number, number]> = (() => {
  const map: Record<string, [number, number]> = {};
  const row = (r: number, from: number, chars: string) => [...chars].forEach((c, i) => (map[c] = [r, from + i]));
  row(0, 0, 'abcdefghijklmnopqrstuvwxyz"@');
  row(0, 30, " ");
  row(1, 0, "0123456789….:()-'!_+\\/[]^&%,=$#");
  row(2, 0, "åöä?*");
  map["<"] = map["{"] = map["["];
  map[">"] = map["}"] = map["]"];
  map["·"] = map["."];
  map["’"] = map["‘"] = map["'"];
  map["“"] = map["”"] = map['"'];
  map["–"] = map["—"] = map["-"];
  map["¿"] = map["¡"] = map[" "];
  return map;
})();

/** Minúsculas y sin tildes (la letra de las skins no las tiene); `null` si quedan signos que no existen en ella. */
function bitmapText(text: string): string | null {
  const plain = text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  return [...plain].every((c) => c in GLYPHS) ? plain : null;
}

/** Interpola en escala logarítmica la ganancia de un perfil cualquiera en una frecuencia. */
function gainAt(profile: EqProfile, hz: number): number {
  const bands = [...profile.bands].sort((a, b) => a.hz - b.hz);
  if (!bands.length) return 0;
  if (hz <= bands[0].hz) return bands[0].gain_db;
  for (let i = 1; i < bands.length; i++) {
    if (hz > bands[i].hz) continue;
    const [a, b] = [bands[i - 1], bands[i]];
    const t = Math.log(hz / a.hz) / Math.log(b.hz / a.hz || 1);
    return a.gain_db + (b.gain_db - a.gain_db) * t;
  }
  return bands[bands.length - 1].gain_db;
}

/** Magnitudes de una transformada de Fourier chica (tamaño potencia de 2) con ventana de Hann. */
function spectrum(samples: Float32Array, size: number): Float32Array {
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  const start = Math.max(0, samples.length - size);
  for (let i = 0; i < size; i++) re[i] = (samples[start + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j |= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let len = 2; len <= size; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    for (let i = 0; i < size; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const cos = Math.cos(angle * k);
        const sin = Math.sin(angle * k);
        const [a, b] = [i + k, i + k + len / 2];
        const tr_ = re[b] * cos - im[b] * sin;
        const ti = re[b] * sin + im[b] * cos;
        re[b] = re[a] - tr_;
        im[b] = im[a] - ti;
        re[a] += tr_;
        im[a] += ti;
      }
    }
  }
  const mags = new Float32Array(size / 2);
  for (let i = 0; i < mags.length; i++) mags[i] = Math.hypot(re[i], im[i]) / (size / 4);
  return mags;
}

interface Control {
  el: HTMLElement;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function mountWinampPlayer(skin: WinampSkin, onResize: () => void): MiniPlayer {
  const state = readState();
  const save = () => localStorage.setItem(STATE_KEY, JSON.stringify(state));
  const root = document.createElement("div");
  root.className = "winamp";
  root.setAttribute("data-no-i18n", "");
  const canvas = document.createElement("canvas");
  canvas.setAttribute("data-tauri-drag-region", "");
  const layer = document.createElement("div");
  layer.className = "winamp__controls";
  root.append(canvas, layer);
  document.body.appendChild(root);
  document.body.classList.add("winamp-on");
  const ctx = canvas.getContext("2d")!;
  const appWindow = getCurrentWindow();

  let pressed = "";
  let focused = document.hasFocus();
  let marquee = 0;
  let blink = false;
  let marqueeKey = "";
  let plScroll = 0;
  let plSelected = -1;
  let plFollow = -1;
  let presetsMenu: HTMLElement | null = null;
  let scale = 2;
  let cssPx = 1;

  // ---- Ecualizador: se lee lo guardado y solo se escribe cuando el usuario mueve algo. ----
  let gains: number[] = [];
  let preamp = 0;
  const readEq = () => {
    const profile = getPersistedEqProfile();
    gains = EQ_FREQS.map((hz) => (profile ? clamp(gainAt(profile, hz), -12, 12) : 0));
    preamp = profile ? clamp(profile.preamp_db, -12, 12) : 0;
  };
  readEq();
  let applyTimer = 0;
  const applyEq = () => {
    const profile: EqProfile = { name: "Winamp", preamp_db: preamp, bands: EQ_FREQS.map((hz, i) => ({ hz, gain_db: gains[i], q: 1.41 })) };
    savePersistedEqProfile(profile);
    window.clearTimeout(applyTimer);
    applyTimer = window.setTimeout(() => {
      // Aplicar un perfil activa el ecualizador: si está apagado, se vuelve a apagar.
      void api
        .applyEqProfile(profile)
        .then(() => api.setEqBypass(!getPersistedEqActive()))
        .catch((err) => console.error(err));
    }, 40);
  };

  const height = () => MAIN_H + (state.eq && skin.images.eqmain ? EQ_H : 0) + (plOpen() ? plHeight() : 0);
  const plOpen = () => state.pl && !!skin.images.pledit;
  const plHeight = () => PL_CHROME + PL_STEP * state.plRows;
  const plTop = () => MAIN_H + (state.eq && skin.images.eqmain ? EQ_H : 0);

  // ---- Dibujo ----
  function blit(name: BitmapName, sx: number, sy: number, w: number, h: number, dx: number, dy: number) {
    const image = skin.images[name];
    if (image) ctx.drawImage(image, sx, sy, w, h, dx, dy, w, h);
  }

  function text(value: string, x: number, y: number, width: number, offset = 0) {
    const plain = bitmapText(value);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, width, 6);
    ctx.clip();
    if (plain === null) {
      // Otros alfabetos: la skin no los tiene, van con la letra del sistema.
      ctx.font = "7px sans-serif";
      ctx.textBaseline = "top";
      ctx.fillStyle = skin.list.normal;
      const chars = [...value];
      ctx.fillText(chars.slice(offset % Math.max(1, chars.length)).join(""), x, y);
    } else {
      const chars = [...plain];
      for (let i = 0; i * 5 < width; i++) {
        const c = offset ? chars[(i + offset) % chars.length] : chars[i];
        if (c === undefined) break;
        const [row, col] = GLYPHS[c];
        blit("text", col * 5, row * 6, 5, 6, x + i * 5, y);
      }
    }
    ctx.restore();
  }

  function digit(value: number, x: number, y: number) {
    blit(skin.images.nums_ex ? "nums_ex" : "numbers", value * 9, 0, 9, 13, x, y);
  }

  function titleText(): { key: string; value: string } {
    const track = store.get().currentTrack;
    if (!track) return { key: "", value: "Sonora" };
    const position = getFullQueueView().findIndex((e) => e.isCurrent);
    const value = `${position >= 0 ? `${position + 1}. ` : ""}${trackLine(track)} (${clock(track.duration_secs)})`;
    return { key: track.path, value };
  }

  function drawTitle() {
    const { key, value } = titleText();
    if (key !== marqueeKey) {
      marqueeKey = key;
      marquee = 0;
    }
    // Solo se desplaza lo que no cabe (31 caracteres).
    const long = [...value].length > 31;
    text(long ? `${value}  ***  ` : value, 111, 27, 154, long ? marquee : 0);
  }

  function drawMain() {
    const s = store.get();
    const track = s.currentTrack;
    blit("main", 0, 0, WIDTH, MAIN_H, 0, 0);
    // Barra de título y sus botones.
    blit("titlebar", 27, focused ? 0 : 15, WIDTH, 14, 0, 0);
    blit("titlebar", 0, pressed === "options" ? 9 : 0, 9, 9, 6, 3);
    blit("titlebar", 9, pressed === "minimize" ? 9 : 0, 9, 9, 244, 3);
    blit("titlebar", pressed === "shade" ? 9 : 0, 18, 9, 9, 254, 3);
    blit("titlebar", 18, pressed === "close" ? 9 : 0, 9, 9, 264, 3);
    blit("titlebar", 304, 0, 8, 43, 10, 22);

    if (track) {
      const stopped = !s.isPlaying && getInterpolatedPositionSecs() < 0.5;
      blit("playpaus", s.isPlaying ? 0 : stopped ? 18 : 9, 0, 9, 9, 26, 28);
      const position = getInterpolatedPositionSecs();
      if (!stopped && (s.isPlaying || !blink)) {
        const shown = Math.floor(state.remaining ? Math.max(0, track.duration_secs - position) : position);
        const minutes = Math.min(99, Math.floor(shown / 60));
        const seconds = shown % 60;
        if (state.remaining) {
          if (skin.images.nums_ex) blit("nums_ex", 99, 0, 9, 13, 38, 26);
          else blit("numbers", 20, 6, 5, 1, 40, 32);
        }
        digit(Math.floor(minutes / 10), 48, 26);
        digit(minutes % 10, 60, 26);
        digit(Math.floor(seconds / 10), 78, 26);
        digit(seconds % 10, 90, 26);
      }
      text(String(track.bitrate_kbps ?? "").padStart(3, " ").slice(-3), 111, 43, 15);
      text(track.sample_rate ? String(Math.round(track.sample_rate / 1000)).padStart(2, " ").slice(-2) : "", 156, 43, 10);
    }
    drawTitle();
    blit("monoster", 29, 12, 27, 12, 212, 41);
    blit("monoster", 0, track ? 0 : 12, 29, 12, 239, 41);

    // Volumen y balance.
    blit("volume", 0, Math.round(s.volume * 27) * 15, 68, 13, 107, 57);
    blit("volume", pressed === "volume" ? 0 : 15, 422, 14, 11, 107 + Math.round(s.volume * 54), 58);
    const balanceSheet: BitmapName = skin.images.balance ? "balance" : "volume";
    blit(balanceSheet, 9, Math.round(Math.abs(state.balance) * 27) * 15, 38, 13, 177, 57);
    blit(balanceSheet, pressed === "balance" ? 0 : 15, 422, 14, 11, 177 + Math.round(((state.balance + 1) / 2) * 24), 58);

    blit("shufrep", 219 - 219, 61 + (s.eqBypass ? 0 : 0), 0, 0, 0, 0);
    blit("shufrep", pressed === "eq" ? 46 : 0, state.eq ? 73 : 61, 23, 12, 219, 58);
    blit("shufrep", pressed === "pl" ? 69 : 23, state.pl ? 73 : 61, 23, 12, 242, 58);

    // Barra de avance.
    blit("posbar", 0, 0, 248, 10, 16, 72);
    if (track && track.duration_secs > 0) {
      const ratio = clamp(getInterpolatedPositionSecs() / track.duration_secs, 0, 1);
      blit("posbar", pressed === "seek" ? 278 : 248, 0, 29, 10, 16 + Math.round(ratio * 219), 72);
    }

    // Transporte.
    const down = (name: string) => (pressed === name ? 18 : 0);
    blit("cbuttons", 0, down("prev"), 23, 18, 16, 88);
    blit("cbuttons", 23, down("play"), 23, 18, 39, 88);
    blit("cbuttons", 46, down("pause"), 23, 18, 62, 88);
    blit("cbuttons", 69, down("stop"), 23, 18, 85, 88);
    blit("cbuttons", 92, down("next"), 22, 18, 108, 88);
    blit("cbuttons", 114, pressed === "eject" ? 16 : 0, 22, 16, 136, 89);
    blit("shufrep", 28, (s.shuffleEnabled ? 30 : 0) + (pressed === "shuffle" ? 15 : 0), 47, 15, 164, 89);
    blit("shufrep", 0, (s.repeatMode !== "off" ? 30 : 0) + (pressed === "repeat" ? 15 : 0), 28, 15, 210, 89);
    drawVisualizer();
  }

  // ---- Visualizador (76x16 en 24,43) ----
  let samples = new Float32Array(0);
  const bars = new Float32Array(BARS);
  const peaks = new Float32Array(BARS);

  function drawVisualizer() {
    if (!state.vis) return;
    ctx.fillStyle = skin.vis[0];
    ctx.fillRect(24, 43, 76, 16);
    ctx.fillStyle = skin.vis[1];
    for (let x = 0; x < 76; x += 2) for (let y = 1; y < 16; y += 2) ctx.fillRect(24 + x, 43 + y, 1, 1);
    if (!store.get().isPlaying || !samples.length) return;
    if (state.vis === 2) {
      let last = -1;
      for (let x = 0; x < 75; x++) {
        const value = samples[Math.floor((x / 75) * (samples.length - 1))];
        const y = clamp(Math.round(8 - value * 12), 0, 15);
        const [from, to] = last < 0 ? [y, y] : [Math.min(y, last), Math.max(y, last)];
        ctx.fillStyle = skin.vis[18 + Math.min(4, Math.floor(Math.abs(y - 8) / 2))];
        ctx.fillRect(24 + x, 43 + from, 1, to - from + 1);
        last = y;
      }
      return;
    }
    for (let i = 0; i < BARS; i++) {
      const h = Math.round(bars[i]);
      for (let row = 16 - h; row < 16; row++) {
        ctx.fillStyle = skin.vis[2 + row];
        ctx.fillRect(24 + i * 4, 43 + row, 3, 1);
      }
      if (peaks[i] >= 1) {
        ctx.fillStyle = skin.vis[23];
        ctx.fillRect(24 + i * 4, 43 + 16 - Math.min(16, Math.round(peaks[i])), 3, 1);
      }
    }
  }

  function feedBars() {
    const size = 512;
    const mags = spectrum(samples, size);
    for (let i = 0; i < BARS; i++) {
      // Reparto logarítmico entre los primeros 200 armónicos (lo de arriba casi no se mueve).
      const from = Math.floor(Math.pow(200, i / BARS));
      const to = Math.max(from + 1, Math.floor(Math.pow(200, (i + 1) / BARS)));
      let peak = 0;
      for (let k = from; k < to && k < mags.length; k++) peak = Math.max(peak, mags[k]);
      const target = clamp((20 * Math.log10(peak + 1e-6) + 55) * (16 / 50), 0, 16);
      bars[i] = target > bars[i] ? target : Math.max(target, bars[i] - 1.2);
      peaks[i] = bars[i] >= peaks[i] ? bars[i] : peaks[i] - 0.35;
    }
  }

  // ---- Ecualizador ----
  function drawEq(top: number) {
    blit("eqmain", 0, 0, WIDTH, EQ_H, 0, top);
    blit("eqmain", 0, focused ? 134 : 149, WIDTH, 14, 0, top);
    blit("eqmain", 0, pressed === "eqclose" ? 125 : 116, 9, 9, 264, top + 3);
    const on = getPersistedEqActive();
    blit("eqmain", on ? (pressed === "eqon" ? 187 : 69) : pressed === "eqon" ? 128 : 10, 119, 26, 12, 14, top + 18);
    blit("eqmain", 36, 119, 32, 12, 40, top + 18);
    blit("eqmain", 224, pressed === "presets" ? 176 : 164, 44, 12, 217, top + 18);
    // Curva.
    blit("eqmain", 0, 294, 113, 19, 86, top + 17);
    const line = (db: number) => clamp(Math.round(9 - (db / 12) * 9), 0, 18);
    blit("eqmain", 0, 314, 113, 1, 86, top + 17 + line(preamp));
    const profile: EqProfile = { name: "", preamp_db: 0, bands: EQ_FREQS.map((hz, i) => ({ hz, gain_db: gains[i], q: 1 })) };
    let last = -1;
    for (let x = 0; x < 109; x++) {
      const hz = EQ_FREQS[0] * Math.pow(EQ_FREQS[9] / EQ_FREQS[0], x / 108);
      const y = line(gainAt(profile, hz));
      const [from, to] = last < 0 ? [y, y] : [Math.min(y, last), Math.max(y, last)];
      for (let row = from; row <= to; row++) blit("eqmain", 115, 294 + row, 1, 1, 88 + x, top + 17 + row);
      last = y;
    }
    const slider = (value: number, x: number, name: string) => {
      const n = Math.round(((value + 12) / 24) * 27);
      blit("eqmain", 13 + (n % 14) * 15, 164 + Math.floor(n / 14) * 65, 14, 63, x, top + 38);
      blit("eqmain", 0, pressed === name ? 176 : 164, 11, 11, x + 1, top + 38 + Math.round((1 - (value + 12) / 24) * 52));
    };
    slider(preamp, 21, "preamp");
    gains.forEach((value, i) => slider(value, 78 + i * 18, `band${i}`));
  }

  // ---- Lista ----
  const visibleRows = () => Math.floor((PL_STEP * state.plRows) / ROW_H);

  function drawPlaylist(top: number) {
    const h = plHeight();
    const body = PL_STEP * state.plRows;
    const title = focused ? 0 : 21;
    blit("pledit", 0, title, 25, 20, 0, top);
    for (let x = 25; x < 250; x += 25) blit("pledit", 127, title, 25, 20, x, top);
    blit("pledit", 26, title, 100, 20, 87, top);
    blit("pledit", 153, title, 25, 20, 250, top);
    if (pressed === "plclose") blit("pledit", 52, 42, 9, 9, 264, top + 3);
    for (let i = 0; i < state.plRows; i++) {
      blit("pledit", 0, 42, 12, PL_STEP, 0, top + 20 + i * PL_STEP);
      blit("pledit", 31, 42, 20, PL_STEP, 255, top + 20 + i * PL_STEP);
    }
    blit("pledit", 0, 72, 125, 38, 0, top + h - 38);
    blit("pledit", 126, 72, 150, 38, 125, top + h - 38);

    ctx.fillStyle = skin.list.background;
    ctx.fillRect(12, top + 20, 243, body);
    const view = getFullQueueView();
    const current = view.findIndex((e) => e.isCurrent);
    const rows = visibleRows();
    // La lista sigue a la canción cuando cambia; mientras tanto manda lo que se haya desplazado a mano.
    if (current !== plFollow) {
      plFollow = current;
      if (current >= 0 && (current < plScroll || current >= plScroll + rows)) plScroll = current - Math.floor(rows / 2);
    }
    plScroll = clamp(plScroll, 0, Math.max(0, view.length - rows));
    ctx.save();
    ctx.beginPath();
    ctx.rect(12, top + 20, 243, body);
    ctx.clip();
    ctx.font = `8px "${skin.list.font}", sans-serif`;
    ctx.textBaseline = "middle";
    for (let i = 0; i < rows && plScroll + i < view.length; i++) {
      const at = plScroll + i;
      const entry = view[at];
      const y = top + 20 + i * ROW_H;
      if (at === plSelected) {
        ctx.fillStyle = skin.list.selected;
        ctx.fillRect(12, y, 243, ROW_H);
      }
      ctx.fillStyle = entry.isCurrent ? skin.list.current : skin.list.normal;
      const duration = clock(entry.track.duration_secs);
      ctx.textAlign = "right";
      ctx.fillText(duration, 252, y + ROW_H / 2 + 0.5);
      ctx.textAlign = "left";
      const room = 252 - 15 - ctx.measureText(duration).width - 6;
      let label = `${at + 1}. ${trackLine(entry.track)}`;
      if (ctx.measureText(label).width > room) {
        while (label.length > 1 && ctx.measureText(`${label}…`).width > room) label = label.slice(0, -1);
        label += "…";
      }
      ctx.fillText(label, 15, y + ROW_H / 2 + 0.5);
    }
    ctx.restore();

    const max = Math.max(0, view.length - rows);
    const handle = max ? Math.round((plScroll / max) * (body - 18)) : 0;
    blit("pledit", pressed === "plscroll" ? 61 : 52, 53, 8, 18, 260, top + 20 + handle);
    const total = view.reduce((sum, e) => sum + e.track.duration_secs, 0);
    const picked = view[plSelected]?.track.duration_secs ?? 0;
    text(`${clock(picked)}/${clock(total)}`, 133, top + h - 28, 90);
  }

  let frame = 0;
  function draw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      ctx.clearRect(0, 0, WIDTH, height());
      drawMain();
      if (state.eq && skin.images.eqmain) drawEq(MAIN_H);
      if (plOpen()) drawPlaylist(plTop());
      paintAria();
    });
  }

  // ---- Controles ----
  const controls: Control[] = [];

  function place(control: Control) {
    const { el, x, y, w, h } = control;
    el.style.left = `${x * cssPx}px`;
    el.style.top = `${y * cssPx}px`;
    el.style.width = `${w * cssPx}px`;
    el.style.height = `${h * cssPx}px`;
  }

  function add(el: HTMLElement, x: number, y: number, w: number, h: number, label: string): HTMLElement {
    if (label) {
      el.setAttribute("aria-label", tr(label));
      el.title = tr(label);
    }
    const control = { el, x, y, w, h };
    controls.push(control);
    layer.appendChild(el);
    place(control);
    return el;
  }

  function press(el: HTMLElement, name: string) {
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      pressed = name;
      draw();
      window.addEventListener(
        "pointerup",
        () => {
          pressed = "";
          draw();
        },
        { once: true }
      );
    });
  }

  function button(name: string, x: number, y: number, w: number, h: number, label: string, action: () => void) {
    const el = document.createElement("button");
    el.type = "button";
    el.dataset.wa = name;
    press(el, name);
    el.addEventListener("click", action);
    return add(el, x, y, w, h, label);
  }

  interface SliderOptions {
    name: string;
    label: string;
    vertical?: boolean;
    /** Largo de la perilla: el recorrido útil es el del control menos esto. */
    thumb: number;
    min: number;
    max: number;
    step: number;
    value: () => number;
    change: (value: number) => void;
    commit?: (value: number) => void;
    reset?: number;
  }
  const sliders: { el: HTMLElement; value: () => number; min: number; max: number }[] = [];

  function slider(x: number, y: number, w: number, h: number, o: SliderOptions) {
    const el = document.createElement("div");
    el.setAttribute("role", "slider");
    el.tabIndex = 0;
    el.dataset.wa = o.name;
    el.setAttribute("aria-valuemin", String(o.min));
    el.setAttribute("aria-valuemax", String(o.max));
    if (o.vertical) el.setAttribute("aria-orientation", "vertical");
    const fromPointer = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      const length = o.vertical ? h : w;
      const at = o.vertical ? ((e.clientY - rect.top) / rect.height) * length : ((e.clientX - rect.left) / rect.width) * length;
      let ratio = clamp((at - o.thumb / 2) / (length - o.thumb), 0, 1);
      if (o.vertical) ratio = 1 - ratio;
      return o.min + ratio * (o.max - o.min);
    };
    let dragged = o.min;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      pressed = o.name;
      el.setPointerCapture(e.pointerId);
      dragged = fromPointer(e);
      o.change(dragged);
      draw();
    });
    el.addEventListener("pointermove", (e) => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      dragged = fromPointer(e);
      o.change(dragged);
      draw();
    });
    el.addEventListener("pointerup", () => {
      if (pressed !== o.name) return;
      pressed = "";
      o.commit?.(dragged);
      draw();
    });
    el.addEventListener("keydown", (e) => {
      const dir = e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -1 : 0;
      if (!dir) return;
      e.preventDefault();
      e.stopPropagation();
      const value = clamp(o.value() + dir * o.step, o.min, o.max);
      o.change(value);
      o.commit?.(value);
      draw();
    });
    if (o.reset !== undefined) {
      el.addEventListener("dblclick", () => {
        o.change(o.reset!);
        o.commit?.(o.reset!);
        draw();
      });
    }
    sliders.push({ el, value: o.value, min: o.min, max: o.max });
    return add(el, x, y, w, h, o.label);
  }

  function paintAria() {
    for (const s of sliders) s.el.setAttribute("aria-valuenow", String(Math.round(s.value() * 100) / 100));
  }

  // ---- Acciones ----
  const pressBar = (id: string) => document.querySelector<HTMLButtonElement>(id)?.click();
  const play = () => {
    if (!store.get().isPlaying) pressBar("#btn-play");
    else seek(0);
  };
  const pause = () => {
    if (store.get().currentTrack) pressBar("#btn-play");
  };
  const stop = () => {
    if (store.get().isPlaying) pressBar("#btn-play");
    seek(0);
  };
  function seek(position: number) {
    if (!store.get().currentTrack) return;
    setKnownPosition(position);
    void api.seekTo(position);
    draw();
  }
  async function pickFiles(append: boolean) {
    const picked = await open({
      multiple: true,
      filters: [{ name: tr("Audio"), extensions: ["mp3", "flac", "ogg", "opus", "m4a", "aac", "wav", "aiff", "m3u", "m3u8", "pls"] }],
    });
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (!paths.length) return;
    if (!append) {
      window.dispatchEvent(new CustomEvent("sonora:open-files", { detail: paths }));
      return;
    }
    for (const path of paths) {
      const track = await api.getTrackForFile(path).catch(() => null);
      if (track) addToEndOfQueue(track);
    }
  }
  function playRow(at: number) {
    const entry = getFullQueueView()[at];
    const track = entry && jumpToQueueIndex(entry.rawIndex);
    if (track) playTrackNow(track);
  }
  function removeSelected() {
    const entry = getFullQueueView()[plSelected];
    if (entry) removeFromQueue([entry.rawIndex]);
  }
  function select(at: number) {
    const length = getFullQueueView().length;
    plSelected = clamp(at, 0, length - 1);
    const rows = visibleRows();
    if (plSelected < plScroll) plScroll = plSelected;
    if (plSelected >= plScroll + rows) plScroll = plSelected - rows + 1;
    draw();
  }
  function setBalance(value: number) {
    state.balance = Math.abs(value) < 0.12 ? 0 : value;
    void api.setBalance(state.balance).catch((err) => console.error(err));
  }
  function cycleSize() {
    const cfg = getMiniPlayerConfig();
    const next: MiniSize = cfg.size === "s" ? "m" : cfg.size === "m" ? "l" : "s";
    saveMiniPlayerConfig({ ...cfg, size: next });
  }
  function toggle(key: "eq" | "pl") {
    state[key] = !state[key];
    save();
    layout();
    onResize();
  }

  function closePresets() {
    presetsMenu?.remove();
    presetsMenu = null;
  }
  async function openPresets(x: number, y: number) {
    if (presetsMenu) return closePresets();
    const presets = await api.getEqGenrePresets().catch(() => [] as EqProfile[]);
    const menu = document.createElement("div");
    menu.className = "winamp__menu";
    menu.setAttribute("role", "menu");
    // El primero de fábrica es el plano.
    for (const preset of presets) {
      const item = document.createElement("button");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.textContent = tr(preset.name);
      item.addEventListener("click", () => {
        gains = EQ_FREQS.map((hz) => clamp(gainAt(preset, hz), -12, 12));
        preamp = clamp(preset.preamp_db, -12, 12);
        savePersistedEqActive(true);
        applyEq();
        closePresets();
        draw();
      });
      menu.appendChild(item);
    }
    presetsMenu = menu;
    root.appendChild(menu);
    menu.style.right = `${(WIDTH - x) * cssPx}px`;
    menu.style.top = `${y * cssPx}px`;
    menu.style.maxHeight = `${(height() - y - 4) * cssPx}px`;
    menu.querySelector("button")?.focus();
  }

  function buildControls() {
    controls.length = 0;
    sliders.length = 0;
    layer.replaceChildren();
    // Barra de título (arrastra la ventana salvo en sus botones).
    button("options", 6, 3, 9, 9, "Ajustar el mini reproductor", () => void api.openSettingsWindow("mini"));
    button("minimize", 244, 3, 9, 9, "Minimizar", () => void appWindow.minimize());
    button("shade", 254, 3, 9, 9, "Mostrar u ocultar ecualizador y lista", () => {
      const open = state.eq || state.pl;
      state.eq = !open;
      state.pl = !open;
      save();
      layout();
      onResize();
    });
    button("close", 264, 3, 9, 9, "Volver a la ventana grande (Esc)", () =>
      window.dispatchEvent(new CustomEvent("sonora:request-exit-compact-mode"))
    );
    button("size", 10, 47, 8, 8, "Cambiar el tamaño", cycleSize);
    button("vis", 24, 43, 76, 16, "Cambiar el visualizador", () => {
      state.vis = (state.vis + 1) % 3;
      save();
      tick();
      draw();
    });
    button("time", 36, 26, 63, 13, "Tiempo transcurrido o restante", () => {
      state.remaining = !state.remaining;
      save();
      draw();
    });
    slider(107, 57, 68, 13, {
      name: "volume", label: "Volumen", thumb: 14, min: 0, max: 1, step: 0.05,
      value: () => store.get().volume,
      change: (v) => {
        store.set({ volume: v });
        void api.setVolume(v);
      },
    });
    slider(177, 57, 38, 13, {
      name: "balance", label: "Balance", thumb: 14, min: -1, max: 1, step: 0.2, reset: 0,
      value: () => state.balance,
      change: setBalance,
      commit: save,
    });
    button("eq", 219, 58, 23, 12, "Ecualizador", () => toggle("eq")).setAttribute("aria-pressed", String(state.eq));
    button("pl", 242, 58, 23, 12, "Lista", () => toggle("pl")).setAttribute("aria-pressed", String(state.pl));
    let seekTo = 0;
    slider(16, 72, 248, 10, {
      name: "seek", label: "Posición", thumb: 29, min: 0, max: 1, step: 0.02,
      value: () => {
        const track = store.get().currentTrack;
        return track && track.duration_secs > 0 ? getInterpolatedPositionSecs() / track.duration_secs : 0;
      },
      change: (v) => {
        const track = store.get().currentTrack;
        if (!track) return;
        seekTo = v * track.duration_secs;
        setKnownPosition(seekTo);
      },
      commit: () => seek(seekTo),
    });
    button("prev", 16, 88, 23, 18, "Anterior", () => pressBar("#btn-prev"));
    button("play", 39, 88, 23, 18, "Reproducir", play);
    button("pause", 62, 88, 23, 18, "Pausar", pause);
    button("stop", 85, 88, 23, 18, "Detener", stop);
    button("next", 108, 88, 22, 18, "Siguiente", () => pressBar("#btn-next"));
    button("eject", 136, 89, 22, 16, "Abrir archivos", () => void pickFiles(false));
    button("shuffle", 164, 89, 47, 15, "Aleatorio", () => setShuffleEnabled(!store.get().shuffleEnabled));
    button("repeat", 210, 89, 28, 15, "Repetir", () => {
      const modes = ["off", "all", "one"] as const;
      store.set({ repeatMode: modes[(modes.indexOf(store.get().repeatMode) + 1) % modes.length] });
    });

    if (state.eq && skin.images.eqmain) {
      const top = MAIN_H;
      button("eqclose", 264, top + 3, 9, 9, "Cerrar el ecualizador", () => toggle("eq"));
      button("eqon", 14, top + 18, 26, 12, "Activar el ecualizador", () => {
        const active = !getPersistedEqActive();
        savePersistedEqActive(active);
        const profile = getPersistedEqProfile();
        if (active && profile) applyEq();
        else void api.setEqBypass(!active);
        store.set({ eqBypass: !active });
      });
      button("presets", 217, top + 18, 44, 12, "Ajustes predefinidos", () => void openPresets(261, top + 31));
      const band = (x: number, name: string, label: string, get: () => number, set: (v: number) => void) =>
        slider(x, top + 38, 14, 63, {
          name, label, vertical: true, thumb: 11, min: -12, max: 12, step: 1, reset: 0,
          value: get,
          change: (v) => {
            set(Math.abs(v) < 0.6 ? 0 : Math.round(v * 10) / 10);
            applyEq();
          },
        });
      band(21, "preamp", "Preamplificador", () => preamp, (v) => (preamp = v));
      EQ_FREQS.forEach((hz, i) => {
        const el = band(78 + i * 18, `band${i}`, "", () => gains[i], (v) => (gains[i] = v));
        const name = hz < 1000 ? `${hz} Hz` : `${hz / 1000} kHz`;
        el.title = name;
        el.setAttribute("aria-label", name);
      });
    }

    if (plOpen()) {
      const top = plTop();
      const h = plHeight();
      const body = PL_STEP * state.plRows;
      button("plclose", 264, top + 3, 9, 9, "Cerrar la lista", () => toggle("pl"));
      const list = add(document.createElement("div"), 12, top + 20, 243, body, "");
      list.tabIndex = 0;
      list.dataset.wa = "list";
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", tr("Lista"));
      const rowAt = (e: MouseEvent) => plScroll + Math.floor(((e.clientY - list.getBoundingClientRect().top) / cssPx) / ROW_H);
      list.addEventListener("click", (e) => select(rowAt(e)));
      list.addEventListener("dblclick", (e) => playRow(rowAt(e)));
      list.addEventListener("keydown", (e) => {
        const handled = () => {
          e.preventDefault();
          e.stopPropagation();
        };
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          handled();
          select(plSelected < 0 ? plFollow : plSelected + (e.key === "ArrowUp" ? -1 : 1));
        } else if (e.key === "Enter") {
          handled();
          playRow(plSelected);
        } else if (e.key === "Delete") {
          handled();
          removeSelected();
        }
      });
      // Barra de desplazamiento.
      const bar = add(document.createElement("div"), 260, top + 20, 8, body, "");
      const scrollTo = (e: PointerEvent) => {
        const rect = bar.getBoundingClientRect();
        const ratio = clamp(((e.clientY - rect.top) / cssPx - 9) / (body - 18), 0, 1);
        plScroll = Math.round(ratio * Math.max(0, getFullQueueView().length - visibleRows()));
        draw();
      };
      press(bar, "plscroll");
      bar.addEventListener("pointerdown", (e) => {
        bar.setPointerCapture(e.pointerId);
        scrollTo(e);
      });
      bar.addEventListener("pointermove", (e) => {
        if (bar.hasPointerCapture(e.pointerId)) scrollTo(e);
      });
      button("pladd", 14, top + h - 30, 22, 18, "Añadir archivos a la lista", () => void pickFiles(true));
      button("plrem", 43, top + h - 30, 22, 18, "Quitar de la lista", removeSelected);
      // Esquina para estirar la lista, de a 29 px.
      const grip = add(document.createElement("div"), 255, top + h - 20, 20, 20, "Cambiar el alto de la lista");
      grip.classList.add("winamp__grip");
      grip.addEventListener("pointerdown", (e) => {
        const startY = e.screenY;
        const startRows = state.plRows;
        grip.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => {
          const rows = clamp(startRows + Math.round((ev.screenY - startY) / (PL_STEP * cssPx)), 2, 10);
          if (rows === state.plRows) return;
          state.plRows = rows;
          resize();
          grip.style.top = `${(plTop() + plHeight() - 20) * cssPx}px`;
          draw();
        };
        const up = () => {
          grip.removeEventListener("pointermove", move);
          save();
          layout();
          onResize();
        };
        grip.addEventListener("pointermove", move);
        grip.addEventListener("pointerup", up, { once: true });
      });
    }
  }

  /** Cada píxel de la skin ocupa un número entero de píxeles de pantalla: así se ve nítida a cualquier escala. */
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    scale = Math.max(1, Math.round(SCALE[getMiniPlayerConfig().size] * dpr));
    cssPx = scale / dpr;
    canvas.width = WIDTH * scale;
    canvas.height = height() * scale;
    canvas.style.width = `${WIDTH * cssPx}px`;
    canvas.style.height = `${height() * cssPx}px`;
    root.style.width = canvas.style.width;
    root.style.height = canvas.style.height;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.imageSmoothingEnabled = false;
  }

  function layout() {
    closePresets();
    resize();
    buildControls();
    draw();
  }

  // ---- Relojes: solo corren mientras hacen falta. ----
  let visTimer = 0;
  let asking = false;
  function tick() {
    const run = state.vis !== 0 && store.get().isPlaying;
    if (run && !visTimer) {
      visTimer = window.setInterval(() => {
        if (document.hidden || asking) return;
        asking = true;
        void api
          .getVisualizerSamples()
          .then((data) => {
            samples = data;
            if (state.vis === 1) feedBars();
            drawVisualizer();
          })
          .finally(() => (asking = false));
      }, 33);
    } else if (!run && visTimer) {
      window.clearInterval(visTimer);
      visTimer = 0;
      bars.fill(0);
      peaks.fill(0);
    }
  }
  const clockTimer = window.setInterval(() => {
    const s = store.get();
    if (!s.currentTrack || document.hidden) return;
    marquee += 1;
    blink = !s.isPlaying && marquee % 4 < 2;
    draw();
  }, 250);

  root.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const y = e.clientY - root.getBoundingClientRect().top;
      if (plOpen() && y / cssPx >= plTop()) {
        plScroll += Math.sign(e.deltaY) * 3;
      } else {
        const volume = clamp(store.get().volume + (e.deltaY < 0 ? 0.05 : -0.05), 0, 1);
        store.set({ volume });
        void api.setVolume(volume);
      }
      draw();
    },
    { passive: false }
  );
  // Las teclas de siempre de Winamp.
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const actions: Record<string, () => void> = {
      z: () => pressBar("#btn-prev"),
      x: play,
      c: pause,
      v: stop,
      b: () => pressBar("#btn-next"),
    };
    const action = actions[e.key.toLowerCase()];
    if (!action) return;
    e.preventDefault();
    action();
  };
  const onDown = (e: PointerEvent) => {
    const target = e.target as HTMLElement;
    if (presetsMenu && !presetsMenu.contains(target) && target.dataset.wa !== "presets") closePresets();
  };
  const onFocus = () => {
    focused = true;
    draw();
  };
  const onBlur = () => {
    focused = false;
    draw();
  };
  const onConfig = () => {
    layout();
    onResize();
  };
  window.addEventListener("keydown", onKey);
  window.addEventListener("pointerdown", onDown);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
  window.addEventListener("sonora:mini-player-config-changed", onConfig);
  window.addEventListener("sonora:track-metadata-updated", draw);
  const unsubscribe = store.subscribe(() => {
    tick();
    draw();
  });

  if (state.balance) void api.setBalance(state.balance).catch((err) => console.error(err));
  layout();
  tick();

  return {
    size: () => ({ width: WIDTH * cssPx, height: height() * cssPx }),
    destroy() {
      unsubscribe();
      window.clearInterval(clockTimer);
      window.clearInterval(visTimer);
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("sonora:mini-player-config-changed", onConfig);
      window.removeEventListener("sonora:track-metadata-updated", draw);
      // Fuera de este modo no hay control de balance: vuelve al centro.
      void api.setBalance(0).catch(() => {});
      document.body.classList.remove("winamp-on");
      root.remove();
    },
  };
}
