// El mini reproductor con una skin clásica de Winamp elegida. Lo dibuja Webamp (ventana principal,
// ecualizador y lista, con sus animaciones y cursores), pero aquí es solo la vista: el sonido, la cola y el
// ecualizador siguen siendo los de Sonora. Ocupa el mismo hueco que el mini reproductor propio (`MiniPlayer`).
import { openMiniMenu } from "../lib/mini-menu";
import { getMiniZoom, MINI_ZOOM_CHANGED, wheelMiniZoom, wheelNotches } from "../lib/mini-zoom";
import { getSkinSmoothing, SKIN_SMOOTHING_CHANGED, SKIN_SMOOTHING_KEY } from "../lib/skin-smoothing";
import "../styles/winamp.css";
import Webamp, { type Middleware, type Track } from "webamp";
import { open, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type EqProfile, type TrackRow } from "../lib/invoke";
import {
  store,
  getFullQueueView,
  getInterpolatedPositionSecs,
  jumpToQueueIndex,
  removeFromQueue,
  clearUpcomingQueue,
  addToEndOfQueue,
  setKnownPosition,
  setShuffleEnabled,
  sortUpcomingQueue,
  type QueueViewEntry,
} from "../lib/store";
import { playTrackNow } from "../lib/playback";
import {
  gainAt,
  getPersistedEqActive,
  getPersistedEqProfile,
  reapplyPersistedEq,
  savePersistedEqActive,
  savePersistedEqProfile,
} from "../lib/eq-store";
import { getMiniPlayerConfig, saveMiniPlayerConfig, type MiniSize } from "../lib/mini-player-config";
import { tr } from "../lib/i18n";
import { byteSpectrum } from "../lib/spectrum";
import type { MiniFit, MiniPlayer } from "./mini-player";
import { screenFit } from "../lib/screen-room";

/** Medidas de Winamp, en píxeles de la skin. */
const WIDTH = 275;
const HEIGHT = 116;
const SHADE = 14;
const STEP_W = 25;
const STEP_H = 29;
/** Frecuencias de las diez bandas del ecualizador de Winamp. */
const EQ_FREQS = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000] as const;
const WINDOWS = ["main", "equalizer", "playlist"] as const;
const SCALE: Record<MiniSize, number> = { s: 1, m: 2, l: 3 };
/** La lista de Winamp muestra un tramo de la cola: con miles de canciones no se puede armar entera. */
const LIST_SIZE = 300;
const LIST_BEFORE = 50;
const STATE_KEY = "sonora:winamp";

interface WinampState {
  eq: boolean;
  pl: boolean;
  /** Tramos de 29 px de la lista (2 = 116 px de extra sobre el mínimo). */
  plRows: number;
  plCols: number;
  shade: Record<(typeof WINDOWS)[number], boolean>;
  /** Estilo del visualizador de Webamp; `null` = el suyo de fábrica. */
  vis: number | null;
  remaining: boolean;
  balance: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function readState(): WinampState {
  const base: WinampState = {
    eq: true,
    pl: true,
    plRows: 4,
    plCols: 0,
    shade: { main: false, equalizer: false, playlist: false },
    vis: null,
    remaining: false,
    balance: 0,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STATE_KEY) ?? "{}") as Partial<WinampState>;
    const s = { ...base, ...saved, shade: { ...base.shade, ...saved.shade } };
    s.plRows = clamp(Math.round(s.plRows) || base.plRows, 2, 10);
    s.plCols = clamp(Math.round(s.plCols) || 0, 0, 8);
    s.balance = clamp(Number(s.balance) || 0, -1, 1);
    return s;
  } catch {
    return base;
  }
}

/** Winamp mide las bandas de 0 a 100; Sonora, de -12 a +12 dB. */
const toDb = (value: number) => Math.round(((value / 100) * 24 - 12) * 10) / 10;
const fromDb = (db: number) => ((db + 12) / 24) * 100;

export function mountWebampPlayer(skin: Uint8Array, onResize: (fit: MiniFit) => void): MiniPlayer {
  const state = readState();
  const save = () => localStorage.setItem(STATE_KEY, JSON.stringify(state));
  const appWindow = getCurrentWindow();

  const root = document.createElement("div");
  root.className = "winamp";
  root.setAttribute("data-no-i18n", "");
  const stage = document.createElement("div");
  stage.className = "winamp__stage";
  root.appendChild(stage);
  document.body.appendChild(root);
  document.body.classList.add("winamp-on");
  document.documentElement.classList.add("winamp-on");

  /** Mayor que cero mientras se copia a Webamp lo que pasa en Sonora: lo que Webamp pida entonces se ignora. */
  let syncing = 1;
  let ready = false;
  let destroyed = false;
  let cssPx = 1;
  let lastSize = "";
  let menu: HTMLElement | null = null;
  let menuButton: Element | null = null;

  // ---- Ecualizador: se lee lo guardado y solo se escribe cuando el usuario mueve algo. ----
  const saved = getPersistedEqProfile();
  let gains: number[] = EQ_FREQS.map((hz) => (saved ? clamp(gainAt(saved, hz), -12, 12) : 0));
  let preamp = saved ? clamp(saved.preamp_db, -12, 12) : 0;
  let applyTimer = 0;
  function applyEq() {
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
  }
  /** Enciende o apaga con el perfil guardado tal cual: solo mover un deslizador lo reescribe. */
  function setEqActive(active: boolean) {
    savePersistedEqActive(active);
    void reapplyPersistedEq();
    store.set({ eqBypass: !active });
  }

  // ---- Lo que hacen los botones. ----
  const pressBar = (id: string) => document.querySelector<HTMLButtonElement>(id)?.click();
  function seek(position: number) {
    if (!store.get().currentTrack) return;
    setKnownPosition(position);
    void api.seekTo(position);
    emitTime();
  }
  const play = () => {
    if (!store.get().currentTrack) void pickFiles(false);
    else if (!store.get().isPlaying) pressBar("#btn-play");
    else seek(0);
  };
  const resume = () => {
    if (store.get().currentTrack && !store.get().isPlaying) pressBar("#btn-play");
  };
  const pause = () => {
    if (store.get().isPlaying) pressBar("#btn-play");
  };
  const stop = () => {
    pause();
    seek(0);
  };
  function setVolume(volume: number) {
    store.set({ volume });
    void api.setVolume(volume);
  }
  async function pickFiles(append: boolean) {
    const picked = await open({
      multiple: true,
      defaultPath: store.get().currentTrack?.path,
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
  function cycleRepeat() {
    const modes = ["off", "all", "one"] as const;
    store.set({ repeatMode: modes[(modes.indexOf(store.get().repeatMode) + 1) % modes.length] });
  }
  function cycleSize() {
    const cfg = getMiniPlayerConfig();
    const next: MiniSize = cfg.size === "s" ? "m" : cfg.size === "m" ? "l" : "s";
    saveMiniPlayerConfig({ ...cfg, size: next });
  }

  // ---- El "motor de audio" que ve Webamp: el de Sonora. ----
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const emitTime = () => listeners.get("timeupdate")?.forEach((l) => l());
  let samples = new Float32Array(0);
  const analyser = {
    fftSize: 2048,
    smoothingTimeConstant: 0,
    get frequencyBinCount() {
      return this.fftSize / 2;
    },
    getByteTimeDomainData(out: Uint8Array) {
      const live = store.get().isPlaying && samples.length > 0;
      for (let i = 0; i < out.length; i++) {
        out[i] = live ? clamp(Math.round(128 + samples[Math.floor((i / out.length) * samples.length)] * 128), 0, 255) : 128;
      }
    },
    getByteFrequencyData(out: Uint8Array) {
      if (store.get().isPlaying && samples.length) byteSpectrum(samples, out);
      else out.fill(0);
    },
  };

  class SonoraMedia {
    on(event: string, callback: (...args: unknown[]) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), callback]);
    }
    timeElapsed() {
      return getInterpolatedPositionSecs();
    }
    duration() {
      return store.get().currentTrack?.duration_secs ?? 0;
    }
    getAnalyser() {
      return analyser;
    }
    async play() {
      if (!syncing) resume();
    }
    pause() {
      if (!syncing) pause();
    }
    stop() {
      if (!syncing) stop();
    }
    seekToPercentComplete(percent: number) {
      if (!syncing) seek((percent / 100) * this.duration());
    }
    async loadFromUrl(url: string, autoPlay: boolean) {
      if (syncing || !autoPlay || !url.startsWith("sonora:")) return;
      const raw = Number(url.slice("sonora:".length));
      const current = getFullQueueView().find((e) => e.isCurrent)?.rawIndex ?? -1;
      // Fuera de este turno: aquí Webamp todavía está despachando la orden que nos trajo.
      queueMicrotask(() => {
        if (raw === current) return play();
        const track = jumpToQueueIndex(raw);
        if (track) playTrackNow(track);
      });
    }
    setVolume(volume: number) {
      if (!syncing) queueMicrotask(() => setVolume(clamp(volume / 100, 0, 1)));
    }
    setBalance(balance: number) {
      if (syncing) return;
      state.balance = clamp(balance / 100, -1, 1);
      save();
      void api.setBalance(state.balance).catch((err) => console.error(err));
    }
    setPreamp(value: number) {
      if (syncing) return;
      preamp = toDb(value);
      applyEq();
    }
    setEqBand(band: number, value: number) {
      if (syncing) return;
      const i = (EQ_FREQS as readonly number[]).indexOf(band);
      if (i < 0) return;
      gains[i] = toDb(value);
      applyEq();
    }
    enableEq() {
      if (!syncing) queueMicrotask(() => setEqActive(true));
    }
    disableEq() {
      if (!syncing) queueMicrotask(() => setEqActive(false));
    }
    dispose() {}
  }

  // ---- Lo que el usuario cambia dentro de Webamp y Sonora tiene que saber. ----
  /** La canción de Sonora (posición en la cola) detrás de cada fila de la lista de Webamp. */
  const rawById = new Map<number, number>();
  /** La lista de Webamp ya no coincide con la cola: se rehace en cuanto se suelte el ratón. */
  let listDirty = false;
  let skinRead = false;
  const mirror: Middleware = () => (next) => (action) => {
    const fromUser = !syncing;
    const result = next(action);
    if ((action as { type: string }).type === "SET_SKIN_DATA") skinRead = true;
    if (!fromUser || !ready) return result;
    const { type, ids } = action as { type: string; ids?: number[] };
    queueMicrotask(() => {
      if (destroyed) return;
      switch (type) {
        case "TOGGLE_SHUFFLE":
          setShuffleEnabled(!store.get().shuffleEnabled);
          break;
        case "TOGGLE_REPEAT":
          cycleRepeat();
          break;
        case "REMOVE_TRACKS":
          removeFromQueue((ids ?? []).map((id) => rawById.get(id) ?? -1).filter((i) => i >= 0));
          rebuildList();
          break;
        case "REMOVE_ALL_TRACKS":
          clearUpcomingQueue();
          rebuildList();
          break;
        case "DRAG_SELECTED":
          listDirty = true;
          break;
      }
    });
    return result;
  };

  const extraRows = state.plRows - 2;
  const webamp = new Webamp({
    initialSkin: { url: URL.createObjectURL(new Blob([skin.slice().buffer], { type: "application/zip" })) },
    zIndex: 900,
    handleTrackDropEvent: () => [],
    handleAddUrlEvent: () => [],
    handleLoadListEvent: () => null,
    handleSaveListEvent: () => null,
    windowLayout: {
      main: { position: { top: 0, left: 0 }, shadeMode: state.shade.main },
      equalizer: { position: { top: HEIGHT, left: 0 }, shadeMode: state.shade.equalizer, closed: !state.eq },
      playlist: {
        position: { top: HEIGHT * 2, left: 0 },
        shadeMode: state.shade.playlist,
        closed: !state.pl,
        size: { extraHeight: extraRows, extraWidth: state.plCols },
      },
    },
    __customMediaClass: SonoraMedia as never,
    __customMiddlewares: [mirror],
  });
  const skinUrl = webamp.options.initialSkin!.url;

  const view = () => webamp.store.getState();
  const dispatch = (action: Record<string, unknown>) => (webamp.store.dispatch as (a: unknown) => void)(action);
  function apply(change: () => void) {
    syncing++;
    try {
      change();
    } finally {
      syncing--;
    }
  }

  // ---- La lista: un tramo de la cola de Sonora. ----
  let listSig: unknown[] = [];
  let listRefs: unknown[] = [];
  let listStart = 0;
  let idByRaw = new Map<number, number>();

  function toWebamp(track: TrackRow, raw: number): Track {
    const title = track.title ?? track.path.split(/[\\/]/).pop() ?? "";
    return {
      url: `sonora:${raw}`,
      defaultName: title,
      duration: track.duration_secs,
      metaData: { title, artist: track.artist ?? "", album: track.album ?? "" },
    };
  }

  function syncList() {
    const s = store.get();
    const sig = [s.queue, s.shuffleOrder, s.shuffleEnabled, s.queueIndex, s.currentTrack?.path];
    if (sig.every((v, i) => v === listSig[i])) return;
    listSig = sig;
    let entries = getFullQueueView();
    if (!entries.length && s.currentTrack) entries = [{ track: s.currentTrack, rawIndex: -1, isCurrent: true, isPast: false }];
    const current = entries.findIndex((e) => e.isCurrent);
    const refs = [s.queue, s.shuffleOrder, s.shuffleEnabled];
    const outside = current >= 0 && (current < listStart || current >= listStart + LIST_SIZE);
    if (outside || refs.some((v, i) => v !== listRefs[i])) {
      listRefs = refs;
      listStart = clamp(current - LIST_BEFORE, 0, Math.max(0, entries.length - LIST_SIZE));
      const part = entries.slice(listStart, listStart + LIST_SIZE);
      dispatch({ type: "REMOVE_ALL_TRACKS" });
      webamp.appendTracks(part.map((e) => toWebamp(e.track, e.rawIndex)));
      const added = webamp.getPlaylistTracks();
      rawById.clear();
      idByRaw = new Map();
      part.forEach((e, i) => {
        const id = added[i]?.id;
        if (id === undefined) return;
        rawById.set(id, e.rawIndex);
        idByRaw.set(e.rawIndex, id);
      });
    }
    const entry = entries[current];
    const id = entry && idByRaw.get(entry.rawIndex);
    if (entry && id !== undefined) {
      dispatch({ type: "BUFFER_TRACK", id });
      // Webamp inventa la frecuencia y el bitrate de lo que no abre él: van los de verdad.
      const t = entry.track;
      dispatch({
        type: "SET_MEDIA_TAGS",
        id,
        title: t.title ?? t.path.split(/[\\/]/).pop(),
        artist: t.artist ?? "",
        album: t.album ?? "",
        sampleRate: t.sample_rate ?? undefined,
        bitrate: t.bitrate_kbps ? t.bitrate_kbps * 1000 : undefined,
        numberOfChannels: 2,
      });
    }
  }

  function rebuildList() {
    if (destroyed || !ready) return;
    listDirty = false;
    listSig = [];
    listRefs = [];
    syncFromSonora();
  }

  function syncFromSonora() {
    if (destroyed || !ready) return;
    const s = store.get();
    apply(() => {
      syncList();
      const wanted = !s.currentTrack ? "STOPPED" : s.isPlaying ? "PLAYING" : getInterpolatedPositionSecs() > 0.5 ? "PAUSED" : "STOPPED";
      if (view().media.status !== wanted) dispatch({ type: wanted === "PLAYING" ? "PLAY" : wanted === "PAUSED" ? "PAUSE" : "STOP" });
      const volume = Math.round(s.volume * 100);
      if (view().media.volume !== volume) dispatch({ type: "SET_VOLUME", volume });
      if (view().media.shuffle !== s.shuffleEnabled) dispatch({ type: "TOGGLE_SHUFFLE" });
      if (view().media.repeat !== (s.repeatMode !== "off")) dispatch({ type: "TOGGLE_REPEAT" });
      emitTime();
    });
    runClocks();
  }

  // ---- La ventana de Sonora se ajusta a las de Winamp, que van apiladas. ----
  function stack() {
    const gen = view().windows.genWindows;
    const positions: Record<string, { x: number; y: number }> = {};
    let height = 0;
    let width = WIDTH;
    for (const id of WINDOWS) {
      const w = gen[id];
      if (!w?.open) continue;
      const [cols, rows] = w.size ?? [0, 0];
      positions[id] = { x: 0, y: height };
      height += w.shade ? SHADE : id === "playlist" ? HEIGHT + STEP_H * rows : HEIGHT;
      if (id === "playlist") width = Math.max(width, WIDTH + STEP_W * cols);
    }
    return { width, height, positions };
  }

  /** Cada píxel de la skin ocupa un número entero de píxeles de pantalla: así se ve nítida a cualquier escala. */
  function scaleStage(natural?: { width: number; height: number }) {
    const dpr = window.devicePixelRatio || 1;
    cssPx = (Math.max(1, Math.round(SCALE[getMiniPlayerConfig().size] * dpr)) / dpr) * getMiniZoom();
    // Con un aumento que no da píxeles enteros, suavizada se ve mejor que con escalones.
    stage.classList.toggle("is-smooth", !Number.isInteger(Math.round(cssPx * dpr * 100) / 100));
    // En una pantalla chica manda que quepa, aunque deje de ser un número entero de píxeles.
    if (natural) cssPx *= screenFit(natural.width * cssPx, natural.height * cssPx);
    stage.style.zoom = String(cssPx);
  }

  /** Lo que pidió el cambio de ajustes o de aumento, hasta el siguiente ajuste de tamaño. */
  let nextFit: MiniFit | null = null;
  function fit() {
    if (destroyed || !ready) return;
    const { width, height, positions } = stack();
    scaleStage({ width, height });
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    const gen = view().windows.genWindows;
    if (Object.entries(positions).some(([id, p]) => gen[id as "main"].position.x !== p.x || gen[id as "main"].position.y !== p.y)) {
      apply(() => dispatch({ type: "UPDATE_WINDOW_POSITIONS", positions, absolute: true }));
    }
    const size = `${width * cssPx}x${height * cssPx}`;
    if (size !== lastSize) {
      // La primera vez va a su sitio; los cambios de la propia skin (abrir la lista) la dejan donde está.
      onResize(nextFit ?? (lastSize ? "grow" : "place"));
      lastSize = size;
      nextFit = null;
    }
  }

  /** Lo que Winamp recuerda entre una vez y otra. */
  function remember() {
    const { windows, display, media } = view();
    const gen = windows.genWindows;
    state.eq = gen.equalizer.open;
    state.pl = gen.playlist.open;
    state.plCols = gen.playlist.size?.[0] ?? 0;
    state.plRows = (gen.playlist.size?.[1] ?? 2) + 2;
    for (const id of WINDOWS) state.shade[id] = !!gen[id].shade;
    state.vis = display.visualizerStyle;
    state.remaining = media.timeMode === "REMAINING";
    save();
  }

  let scheduled = false;
  function onViewChange() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (destroyed || !ready) return;
      fit();
    });
  }
  /** Solo lo que mueve el usuario se guarda (el reloj y la marquesina cambian el estado sin parar). */
  let rememberTimer = 0;
  const rememberSoon = () => {
    window.clearTimeout(rememberTimer);
    rememberTimer = window.setTimeout(() => !destroyed && ready && remember(), 250);
  };

  // ---- Relojes: solo corren mientras suena. ----
  let visTimer = 0;
  let timeTimer = 0;
  let asking = false;
  function runClocks() {
    const run = store.get().isPlaying && !destroyed;
    if (run && !visTimer) {
      visTimer = window.setInterval(() => {
        if (document.hidden || asking) return;
        asking = true;
        void api
          .getVisualizerSamples()
          .then((data) => (samples = data))
          .finally(() => (asking = false));
      }, 33);
      timeTimer = window.setInterval(() => !document.hidden && apply(emitTime), 200);
    } else if (!run && visTimer) {
      window.clearInterval(visTimer);
      window.clearInterval(timeTimer);
      visTimer = 0;
    }
  }

  // ---- Menús propios, con la misma pinta para los ajustes del ecualizador y lo que Webamp no trae. ----
  interface Entry {
    label: string;
    run?: () => void;
  }
  function closeMenu() {
    menu?.remove();
    menu = null;
    menuButton = null;
  }
  /** Un segundo clic en el mismo botón lo cierra. Los renglones sin acción son solo texto. */
  function openMenu(button: Element, entries: Entry[]) {
    const again = menuButton === button;
    closeMenu();
    if (again || destroyed) return;
    const list = document.createElement("div");
    list.className = "winamp__menu";
    list.setAttribute("role", "menu");
    for (const entry of entries) {
      const item = document.createElement(entry.run ? "button" : "p");
      item.textContent = entry.label;
      if (entry.run) {
        item.setAttribute("type", "button");
        item.setAttribute("role", "menuitem");
        item.addEventListener("click", () => {
          closeMenu();
          entry.run!();
        });
      }
      list.appendChild(item);
    }
    menu = list;
    menuButton = button;
    root.appendChild(list);
    const rect = button.getBoundingClientRect();
    const box = root.getBoundingClientRect();
    // Junto al botón, hacia donde haya más sitio dentro de la ventana.
    const below = box.bottom - rect.bottom;
    const above = rect.top - box.top;
    if (below >= above) list.style.top = `${rect.bottom - box.top}px`;
    else list.style.bottom = `${box.bottom - rect.top}px`;
    list.style.maxHeight = `${Math.max(below, above) - 4}px`;
    if (rect.left - box.left < box.width / 2) list.style.left = `${rect.left - box.left}px`;
    else list.style.right = `${box.right - rect.right}px`;
    list.querySelector("button")?.focus();
  }

  async function openPresets(button: Element) {
    if (menuButton === button) return closeMenu();
    const presets = await api.getEqGenrePresets().catch(() => [] as EqProfile[]);
    openMenu(
      button,
      presets.map((preset) => ({
        label: tr(preset.name),
        run: () => {
          gains = EQ_FREQS.map((hz) => clamp(gainAt(preset, hz), -12, 12));
          preamp = clamp(preset.preamp_db, -12, 12);
          savePersistedEqActive(true);
          applyEq();
          store.set({ eqBypass: false });
          apply(() => {
            showEq();
            dispatch({ type: "SET_EQ_ON" });
          });
        },
      }))
    );
  }

  function showEq() {
    dispatch({ type: "SET_BAND_VALUE", band: "preamp", value: fromDb(preamp) });
    EQ_FREQS.forEach((hz, i) => dispatch({ type: "SET_BAND_VALUE", band: hz, value: fromDb(gains[i]) }));
  }

  // Lo que en Winamp está en «Misc»: ordenar, datos de la canción, quitar repetidas y guardar la lista.
  const nameOf = (track: TrackRow) => track.title ?? track.path.split(/[\\/]/).pop() ?? "";
  function sortBy(order: (upcoming: QueueViewEntry[]) => QueueViewEntry[]) {
    sortUpcomingQueue(order);
    rebuildList();
  }
  const byText = (text: (track: TrackRow) => string) => () =>
    sortBy((next) => [...next].sort((a, b) => text(a.track).localeCompare(text(b.track), undefined, { numeric: true })));
  const sortEntries = (): Entry[] => [
    { label: tr("Ordenar por título"), run: byText(nameOf) },
    { label: tr("Ordenar por artista"), run: byText((t) => `${t.artist ?? ""} ${nameOf(t)}`) },
    { label: tr("Ordenar por nombre de archivo"), run: byText((t) => t.path.split(/[\\/]/).pop() ?? "") },
    { label: tr("Ordenar por ruta"), run: byText((t) => t.path) },
    { label: tr("Invertir el orden"), run: () => sortBy((next) => [...next].reverse()) },
    {
      label: tr("Mezclar la lista"),
      run: () =>
        sortBy((next) => {
          const list = [...next];
          for (let i = list.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [list[i], list[j]] = [list[j], list[i]];
          }
          return list;
        }),
    },
  ];

  function removeDuplicates() {
    const entries = getFullQueueView();
    const seen = new Set<string>();
    const repeated = entries.filter((e) => {
      const twice = seen.has(e.track.path);
      seen.add(e.track.path);
      return twice;
    });
    removeFromQueue(repeated.map((e) => e.rawIndex));
    rebuildList();
  }

  function fileInfo(button: Element) {
    const id = view().playlist.selectedTracks[0];
    const raw = id === undefined ? undefined : rawById.get(id);
    const track = getFullQueueView().find((e) => e.rawIndex === raw)?.track ?? store.get().currentTrack;
    if (!track) return openMenu(button, [{ label: tr("No hay ninguna canción") }]);
    const length = Math.round(track.duration_secs);
    const quality = [
      track.path.split(".").pop()!.toUpperCase(),
      track.bitrate_kbps ? `${track.bitrate_kbps} kbps` : "",
      track.sample_rate ? `${track.sample_rate / 1000} kHz` : "",
      `${Math.floor(length / 60)}:${String(length % 60).padStart(2, "0")}`,
    ];
    openMenu(button, [
      { label: nameOf(track) },
      ...[track.artist, track.album].filter((v): v is string => !!v).map((label) => ({ label })),
      { label: quality.filter(Boolean).join(" · ") },
      { label: track.path },
      { label: tr("Mostrar en carpeta"), run: () => void api.revealInFolder(track.path).catch((err) => console.error(err)) },
    ]);
  }

  async function saveList() {
    const entries = getFullQueueView().map((e) => ({ path: e.track.path, duration_secs: e.track.duration_secs, display_title: nameOf(e.track) }));
    if (!entries.length) return;
    const path = await saveDialog({ defaultPath: `${tr("Lista")}.m3u8`, filters: [{ name: "M3U8", extensions: ["m3u8"] }] });
    if (!path) return;
    const name = path.split(/[\\/]/).pop()!.replace(/\.m3u8?$/i, "");
    await api.savePlaylistFile({ name, entries }, path).catch((err) => console.error(err));
  }

  const intercepted: Record<string, (el: Element) => void> = {
    "#previous": () => pressBar("#btn-prev"),
    "#next": () => pressBar("#btn-next"),
    "#eject": () => void pickFiles(false),
    "#play": () => (view().media.status === "PLAYING" ? seek(0) : play()),
    ".add-file": () => void pickFiles(true),
    ".add-dir": () => void pickFiles(true),
    ".add-url": () => {},
    ".load-list": () => void pickFiles(false),
    // Lo que Webamp no trae (saca un aviso en inglés) o solo ordenaría su copia de la lista, no la cola.
    ".save-list": () => void saveList(),
    ".file-info": fileInfo,
    ".remove-misc": (el) => openMenu(el, [{ label: tr("Quitar canciones repetidas"), run: removeDuplicates }]),
    ".sort-list": (el) => openMenu(el, sortEntries()),
    ".misc-options": () => void api.openSettingsWindow("mini"),
    "#about": (el) => openMenu(el, [{ label: "Webamp · Jordan Eldredge · MIT" }]),
    "#presets": (el) => void openPresets(el),
    "#option": () => void api.openSettingsWindow("mini"),
    "#button-o": () => void api.openSettingsWindow("mini"),
    // El botón "D" de Winamp duplicaba el tamaño: aquí recorre los tres tamaños del mini reproductor.
    "#button-d": cycleSize,
  };
  const selector = Object.keys(intercepted).join(",");

  function onClick(e: Event) {
    const target = (e.target as Element).closest(selector);
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    const match = Object.keys(intercepted).find((s) => target.matches(s))!;
    intercepted[match](target);
  }
  function onPress(e: Event) {
    const target = e.target as Element;
    if (menu && !menu.contains(target) && !menuButton?.contains(target)) closeMenu();
    // Webamp cambia al doble tamaño al soltar, no al hacer clic.
    if (target.closest("#button-d")) {
      e.stopPropagation();
      if (e.type === "pointerup") cycleSize();
    }
  }
  // El menú de Webamp ofrece cosas que aquí no aplican y no cabe en la ventana: va el del mini. Sobre el
  // visualizador, el clic derecho sigue siendo del visualizador: pasa al siguiente.
  function onContextMenu(e: Event) {
    e.preventDefault();
    e.stopPropagation();
    if ((e.target as Element).closest("#visualizer, canvas")) dispatch({ type: "TOGGLE_VISUALIZER_STYLE" });
    else openMiniMenu(e as MouseEvent);
  }

  function onMouseDown(e: MouseEvent) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    // Estirar la lista: Webamp mediría el arrastre sin contar el aumento.
    if (target.id === "playlist-resize-target") {
      e.stopPropagation();
      e.preventDefault();
      const [cols, rows] = view().windows.genWindows.playlist.size ?? [0, 0];
      const start = { x: e.screenX, y: e.screenY };
      const move = (ev: MouseEvent) => {
        const zoom = cssPx * (window.outerWidth / window.innerWidth || 1);
        const size = [
          clamp(cols + Math.round((ev.screenX - start.x) / (STEP_W * zoom)), 0, 8),
          clamp(rows + Math.round((ev.screenY - start.y) / (STEP_H * zoom)), 0, 8),
        ];
        const now = view().windows.genWindows.playlist.size ?? [0, 0];
        if (size[0] === now[0] && size[1] === now[1]) return;
        dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "playlist", size });
      };
      const up = () => {
        window.removeEventListener("mousemove", move);
        rememberSoon();
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up, { once: true });
      return;
    }
    // Las barras de título arrastran la ventana de Sonora, no las piezas de Winamp dentro de ella.
    if (!target.classList.contains("draggable")) return;
    const start = { x: e.screenX, y: e.screenY };
    const move = (ev: MouseEvent) => {
      if (Math.hypot(ev.screenX - start.x, ev.screenY - start.y) < 4) return;
      done();
      window.dispatchEvent(new MouseEvent("mouseup"));
      void api.dragMini();
    };
    const done = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", done);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", done);
  }

  // Las teclas de siempre de Winamp.
  function onKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const actions: Record<string, () => void> = {
      z: () => pressBar("#btn-prev"),
      x: play,
      c: () => (store.get().isPlaying ? pause() : resume()),
      v: stop,
      b: () => pressBar("#btn-next"),
    };
    const action = actions[e.key.toLowerCase()];
    if (!action) return;
    e.preventDefault();
    action();
  }
  const onRelease = () => {
    if (listDirty) queueMicrotask(rebuildList);
    rememberSoon();
  };
  const refit = (kind: MiniFit) => {
    nextFit = kind;
    scaleStage();
    lastSize = "";
    fit();
  };
  // Las piezas de Webamp solo pueden verse nítidas o suavizadas enteras.
  const onSmoothing = () => root.classList.toggle("is-soft", getSkinSmoothing() === "soft");
  const onStored = (e: StorageEvent) => e.key === SKIN_SMOOTHING_KEY && onSmoothing();
  onSmoothing();
  const onConfig = () => refit("place");
  const onZoom = () => refit("zoom");
  function onWheel(e: WheelEvent) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    wheelMiniZoom(wheelNotches(e));
  }

  root.addEventListener("click", onClick, true);
  root.addEventListener("pointerdown", onPress, true);
  root.addEventListener("pointerup", onPress, true);
  root.addEventListener("mousedown", onMouseDown, true);
  root.addEventListener("contextmenu", onContextMenu, true);
  root.addEventListener("wheel", onWheel, { capture: true, passive: false });
  window.addEventListener(MINI_ZOOM_CHANGED, onZoom);
  window.addEventListener(SKIN_SMOOTHING_CHANGED, onSmoothing);
  window.addEventListener("storage", onStored);
  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", rememberSoon);
  window.addEventListener("mouseup", onRelease);
  window.addEventListener("sonora:mini-player-config-changed", onConfig);
  window.addEventListener("sonora:track-metadata-updated", rebuildList);
  let unsubscribe = () => {};

  scaleStage();

  async function start() {
    await webamp.renderInto(stage);
    URL.revokeObjectURL(skinUrl);
    if (destroyed) return;
    // Si Webamp no pudo leerla sigue con la de fábrica, que aquí va vacía: se vería una ventana invisible.
    if (!skinRead) throw new Error("Webamp no pudo leer la skin");
    apply(() => {
      showEq();
      dispatch({ type: getPersistedEqActive() ? "SET_EQ_ON" : "SET_EQ_OFF" });
      dispatch({ type: "SET_BALANCE", balance: Math.round(state.balance * 100) });
      if (state.remaining !== (view().media.timeMode === "REMAINING")) dispatch({ type: "TOGGLE_TIME_MODE" });
      for (let i = 0; state.vis !== null && i < 4 && view().display.visualizerStyle !== state.vis; i++) {
        dispatch({ type: "TOGGLE_VISUALIZER_STYLE" });
      }
    });
    syncing--;
    ready = true;
    webamp.onWillClose((cancel) => {
      cancel();
      window.dispatchEvent(new CustomEvent("sonora:request-exit-compact-mode"));
    });
    webamp.onMinimize(() => void appWindow.minimize());
    webamp.__onStateChange(() => {
      if (!syncing) onViewChange();
    });
    unsubscribe = store.subscribe(syncFromSonora);
    if (state.balance) void api.setBalance(state.balance).catch((err) => console.error(err));
    syncFromSonora();
    fit();
  }

  start().catch((err) => {
    console.error("No se pudo abrir la skin:", err);
    if (!destroyed) window.dispatchEvent(new CustomEvent("sonora:request-exit-compact-mode"));
  });

  return {
    size() {
      if (ready) {
        const { width, height } = stack();
        return { width: width * cssPx, height: height * cssPx };
      }
      // Antes de que la skin termine de cargar: lo que se guardó la última vez.
      const one = (shade: boolean, height: number) => (shade ? SHADE : height);
      const height =
        one(state.shade.main, HEIGHT) +
        (state.eq ? one(state.shade.equalizer, HEIGHT) : 0) +
        (state.pl ? one(state.shade.playlist, HEIGHT + STEP_H * (state.plRows - 2)) : 0);
      return { width: (WIDTH + (state.pl ? STEP_W * state.plCols : 0)) * cssPx, height: height * cssPx };
    },
    destroy() {
      destroyed = true;
      unsubscribe();
      runClocks();
      window.clearTimeout(rememberTimer);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", rememberSoon);
      window.removeEventListener("mouseup", onRelease);
      window.removeEventListener("sonora:mini-player-config-changed", onConfig);
      window.removeEventListener(MINI_ZOOM_CHANGED, onZoom);
      window.removeEventListener(SKIN_SMOOTHING_CHANGED, onSmoothing);
      window.removeEventListener("storage", onStored);
      window.removeEventListener("sonora:track-metadata-updated", rebuildList);
      webamp.dispose();
      // Fuera de este modo no hay control de balance: vuelve al centro.
      void api.setBalance(0).catch(() => {});
      document.body.classList.remove("winamp-on");
      document.documentElement.classList.remove("winamp-on");
      root.remove();
    },
  };
}
