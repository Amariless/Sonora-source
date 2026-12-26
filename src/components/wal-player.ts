// El mini reproductor con una skin moderna de Winamp (.wal) elegida, experimental. La skin se dibuja con
// webamp-modern dentro de un iframe (`wal.html`); el sonido, la cola y el ecualizador siguen siendo los de Sonora.
import { openMiniMenu } from "../lib/mini-menu";
import { getMiniZoom, MINI_ZOOM_CHANGED, wheelMiniZoom } from "../lib/mini-zoom";
import "../styles/winamp.css";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type EqProfile, type TrackRow } from "../lib/invoke";
import {
  store,
  getFullQueueView,
  getInterpolatedPositionSecs,
  jumpToQueueIndex,
  setKnownPosition,
  setShuffleEnabled,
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
import { coverThumbSrc } from "../lib/cover-src";
import { getMiniPlayerConfig, type MiniSize } from "../lib/mini-player-config";
import { tr } from "../lib/i18n";
import type { MiniFit, MiniPlayer } from "./mini-player";
import { screenFit } from "../lib/screen-room";
import { frameHolder, whileDragging } from "../lib/drag-freeze";

/** Las skins modernas ya son grandes: se amplían menos que las clásicas, y por números enteros para no deformarlas. */
const SCALE: Record<MiniSize, number> = { s: 1, m: 1, l: 2 };
const EQ_FREQS = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000] as const;
/** Como en las clásicas, la lista de la skin muestra un tramo de la cola. */
const LIST_SIZE = 300;
const LIST_BEFORE = 50;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function mountWalPlayer(skin: Uint8Array, onResize: (fit: MiniFit) => void): MiniPlayer {
  const appWindow = getCurrentWindow();
  const root = document.createElement("div");
  root.className = "winamp";
  root.setAttribute("data-no-i18n", "");
  const frame = document.createElement("iframe");
  frame.className = "winamp__frame";
  frame.title = "Winamp";
  root.appendChild(frame);
  document.body.appendChild(root);
  document.body.classList.add("winamp-on");
  document.documentElement.classList.add("winamp-on");

  const skinUrl = URL.createObjectURL(new Blob([skin.slice().buffer], { type: "application/zip" }));
  let destroyed = false;
  let ready = false;
  /** Tamaño de la skin sin ampliar. */
  let natural = { width: 400, height: 300 };
  let zoom = 1;
  let onSync = () => {};

  const profile = getPersistedEqProfile();
  const gains: number[] = EQ_FREQS.map((hz) => (profile ? clamp(gainAt(profile, hz), -12, 12) : 0));
  let preamp = profile ? clamp(profile.preamp_db, -12, 12) : 0;
  let balance = 0;
  let applyTimer = 0;
  function applyEq() {
    const next: EqProfile = { name: "Winamp", preamp_db: preamp, bands: EQ_FREQS.map((hz, i) => ({ hz, gain_db: gains[i], q: 1.41 })) };
    savePersistedEqProfile(next);
    window.clearTimeout(applyTimer);
    applyTimer = window.setTimeout(() => {
      void api
        .applyEqProfile(next)
        .then(() => api.setEqBypass(!getPersistedEqActive()))
        .catch((err) => console.error(err));
    }, 40);
  }

  // La lista: un tramo de la cola alrededor de la canción que suena.
  let entries: { track: TrackRow; rawIndex: number }[] = [];
  let version = 0;
  let currentIndex = -1;
  let listRefs: unknown[] = [];
  let listStart = 0;
  function syncList() {
    const s = store.get();
    let all = getFullQueueView();
    if (!all.length && s.currentTrack) all = [{ track: s.currentTrack, rawIndex: -1, isCurrent: true, isPast: false }];
    const current = all.findIndex((e) => e.isCurrent);
    const refs = [s.queue, s.shuffleOrder, s.shuffleEnabled, s.currentTrack && !s.queue.length ? s.currentTrack.path : ""];
    const outside = current >= 0 && (current < listStart || current >= listStart + LIST_SIZE);
    if (outside || refs.some((v, i) => v !== listRefs[i])) {
      listRefs = refs;
      listStart = clamp(current - LIST_BEFORE, 0, Math.max(0, all.length - LIST_SIZE));
      entries = all.slice(listStart, listStart + LIST_SIZE);
      version++;
    }
    currentIndex = current < 0 ? -1 : current - listStart;
  }

  const press = (id: string) => document.querySelector<HTMLButtonElement>(id)?.click();
  function seek(position: number) {
    if (!store.get().currentTrack) return;
    setKnownPosition(position);
    void api.seekTo(position);
  }
  async function pickFiles() {
    const picked = await open({
      multiple: true,
      defaultPath: store.get().currentTrack?.path,
      filters: [{ name: tr("Audio"), extensions: ["mp3", "flac", "ogg", "opus", "m4a", "aac", "wav", "aiff", "m3u", "m3u8", "pls"] }],
    });
    const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
    if (paths.length) window.dispatchEvent(new CustomEvent("sonora:open-files", { detail: paths }));
  }
  const exit = () => window.dispatchEvent(new CustomEvent("sonora:request-exit-compact-mode"));

  let samples = new Float32Array(0);
  let asking = false;
  let visTimer = 0;
  let clockTimer = 0;
  /** Avisar a la skin puede hacer que ella pida algo, y eso vuelve aquí: sin este cerrojo no paraba nunca. */
  let syncing = false;
  function sync() {
    if (destroyed || syncing) return;
    syncing = true;
    try {
      syncList();
      if (ready) onSync();
      runClocks();
    } finally {
      syncing = false;
    }
  }
  /** Los relojes solo corren mientras suena. */
  let dragging = false;
  /** Arrastrando la ventana: sin relojes y sin cuadros dentro de la skin. */
  function drag() {
    const skin = frame.contentWindow as (Window & typeof globalThis) | null;
    if (skin) {
      const holdFrames = frameHolder(skin);
      whileDragging(skin, (on) => {
        dragging = on;
        holdFrames(on);
        runClocks();
      });
    }
    void appWindow.startDragging();
  }
  function runClocks() {
    const run = store.get().isPlaying && !destroyed && !dragging;
    if (run && !visTimer) {
      visTimer = window.setInterval(() => {
        if (document.hidden || asking) return;
        asking = true;
        void api
          .getVisualizerSamples()
          .then((data) => (samples = data))
          .finally(() => (asking = false));
      }, 33);
      clockTimer = window.setInterval(() => !document.hidden && sync(), 250);
    } else if (!run && visTimer) {
      window.clearInterval(visTimer);
      window.clearInterval(clockTimer);
      visTimer = 0;
    }
  }

  let placed = false;
  function fit(kind?: MiniFit) {
    const dpr = window.devicePixelRatio || 1;
    zoom = (Math.max(1, Math.round(SCALE[getMiniPlayerConfig().size] * dpr)) / dpr) * getMiniZoom();
    zoom *= screenFit(natural.width * zoom, natural.height * zoom);
    frame.style.width = `${natural.width * zoom}px`;
    frame.style.height = `${natural.height * zoom}px`;
    const stage = frame.contentDocument?.getElementById("web-amp");
    if (stage) stage.style.transform = `scale(${zoom})`;
    onResize(kind ?? (placed ? "grow" : "place"));
    placed = ready;
  }

  // Lo que ve la skin (ver `vendor/webamp-modern/skin/AudioPlayer.ts`).
  const bridge = {
    skin: skinUrl,
    ready() {
      ready = true;
      URL.revokeObjectURL(skinUrl);
      sync();
    },
    menu(x: number, y: number) {
      const r = frame.getBoundingClientRect();
      openMiniMenu({ clientX: r.left + x, clientY: r.top + y });
    },
    zoomWheel: wheelMiniZoom,
    failed(reason: string) {
      console.error("No se pudo abrir la skin:", reason);
      if (!destroyed) exit();
    },
    onSync(callback: () => void) {
      onSync = callback;
    },
    resize(width: number, height: number) {
      natural = { width, height };
      fit();
    },
    state() {
      const s = store.get();
      return !s.currentTrack ? "stopped" : s.isPlaying ? "playing" : getInterpolatedPositionSecs() > 0.5 ? "paused" : "stopped";
    },
    time: () => getInterpolatedPositionSecs(),
    length: () => store.get().currentTrack?.duration_secs ?? 0,
    play() {
      if (!store.get().currentTrack) void pickFiles();
      else if (!store.get().isPlaying) press("#btn-play");
    },
    pause() {
      if (store.get().isPlaying) press("#btn-play");
    },
    stop() {
      this.pause();
      seek(0);
    },
    seek,
    next: () => press("#btn-next"),
    prev: () => press("#btn-prev"),
    eject: () => void pickFiles(),
    volume: () => store.get().volume,
    setVolume(volume: number) {
      if (!ready) return;
      const value = clamp(volume, 0, 1);
      if (Math.abs(value - store.get().volume) < 0.005) return;
      store.set({ volume: value });
      void api.setVolume(value);
    },
    balance: () => balance,
    setBalance(value: number) {
      if (!ready || Math.abs(value - balance) < 0.005) return;
      balance = clamp(value, -1, 1);
      void api.setBalance(balance).catch((err) => console.error(err));
    },
    eqEnabled: () => getPersistedEqActive(),
    setEqEnabled(active: boolean) {
      if (!ready || active === getPersistedEqActive()) return;
      savePersistedEqActive(active);
      void reapplyPersistedEq();
      store.set({ eqBypass: !active });
    },
    /** Las bandas van de 0 a 1 (0,5 = sin cambio). */
    eq: (kind: string) => ((kind === "preamp" ? preamp : gains[Number(kind) - 1] ?? 0) + 12) / 24,
    setEq(kind: string, value: number) {
      if (!ready) return;
      const db = Math.round((value * 24 - 12) * 10) / 10;
      if (db === (kind === "preamp" ? preamp : gains[Number(kind) - 1])) return;
      if (kind === "preamp") preamp = db;
      else gains[Number(kind) - 1] = db;
      applyEq();
    },
    samples: () => samples,
    tracks: () =>
      entries.map((e) => ({
        title: e.track.title ?? e.track.path.split(/[\\/]/).pop() ?? "",
        artist: e.track.artist ?? "",
        duration: e.track.duration_secs,
      })),
    tracksVersion: () => version,
    current: () => currentIndex,
    playIndex(index: number) {
      const entry = entries[index];
      if (!entry) return;
      if (index === currentIndex) return this.play();
      const track = jumpToQueueIndex(entry.rawIndex);
      if (track) playTrackNow(track);
    },
    cover() {
      const track = store.get().currentTrack;
      return track ? coverThumbSrc(track, 320) : "";
    },
    shuffle: () => store.get().shuffleEnabled,
    setShuffle(on: boolean) {
      if (ready && on !== store.get().shuffleEnabled) setShuffleEnabled(on);
    },
    /** Como en la skin: 0 sin repetir, 1 toda la lista, -1 la canción. */
    repeat: () => ({ off: 0, all: 1, one: -1 })[store.get().repeatMode],
    setRepeat(mode: number) {
      const next = mode > 0 ? "all" : mode < 0 ? "one" : "off";
      if (ready && next !== store.get().repeatMode) store.set({ repeatMode: next });
    },
    drag,
    minimize: () => void appWindow.minimize(),
    close: exit,
  };
  (window as unknown as { __sonoraWal?: typeof bridge }).__sonoraWal = bridge;

  syncList();
  const unsubscribe = store.subscribe(sync);
  const onConfig = () => fit("place");
  const onZoom = () => fit("zoom");
  window.addEventListener("sonora:mini-player-config-changed", onConfig);
  window.addEventListener(MINI_ZOOM_CHANGED, onZoom);
  frame.src = "wal.html";

  return {
    size: () => ({ width: natural.width * zoom, height: natural.height * zoom }),
    destroy() {
      destroyed = true;
      unsubscribe();
      runClocks();
      window.removeEventListener("sonora:mini-player-config-changed", onConfig);
      window.removeEventListener(MINI_ZOOM_CHANGED, onZoom);
      delete (window as unknown as { __sonoraWal?: typeof bridge }).__sonoraWal;
      URL.revokeObjectURL(skinUrl);
      void api.setBalance(0).catch(() => {});
      document.body.classList.remove("winamp-on");
      document.documentElement.classList.remove("winamp-on");
      root.remove();
    },
  };
}
