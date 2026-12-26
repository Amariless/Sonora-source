// El mini reproductor: una pantalla propia dentro de la ventana principal, achicada. Usa los colores y letras del
// tema elegido; el diseño, los botones y lo que muestra salen de lib/mini-player-config.ts. (Las skins de Winamp
// dibujan el suyo: webamp-player.ts y wal-player.ts.)
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openMiniMenu } from "../lib/mini-menu";
import { getMiniZoom, MINI_ZOOM_CHANGED, wheelMiniZoom, wheelNotches } from "../lib/mini-zoom";
import { api, type TrackRow } from "../lib/invoke";
import { store, getInterpolatedPositionSecs, setKnownPosition, setShuffleEnabled } from "../lib/store";
import { getMiniPlayerConfig, type MiniButtonId, type MiniPlayerConfig } from "../lib/mini-player-config";
import { coverImageSrc } from "../lib/cover-src";
import { getRating, setRating } from "../lib/ratings";
import { icon } from "../lib/icons";
import { tr } from "../lib/i18n";
import { nudgeSkip, setPlayPause, syncRepeat, syncShuffle } from "../lib/transport-motion";
import { buildLyricsDisplayLines, findActiveLyricIndex, loadLyricsForTrack, type LyricsDisplayLine } from "../lib/lyrics-loader";
import { screenFit } from "../lib/screen-room";
import { frameHolder, whileDragging } from "../lib/drag-freeze";

const WIDTHS = { card: 300, cover: 300, strip: 440 } as const;
const SCALES = { s: 0.82, m: 1, l: 1.3 } as const;

/** Cómo acomodar la ventana tras un cambio de tamaño: a su sitio, creciendo desde su esquina o desde su centro. */
export type MiniFit = "place" | "grow" | "zoom";

export interface MiniPlayer {
  /** Tamaño que necesita la ventana, en píxeles de la interfaz. */
  size(): { width: number; height: number };
  destroy(): void;
}

function time(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const BUTTON_META: Record<MiniButtonId, { icon: Parameters<typeof icon>[0]; label: string; size: number }> = {
  shuffle: { icon: "shuffle", label: "Aleatorio", size: 16 },
  prev: { icon: "skipBack", label: "Anterior", size: 18 },
  play: { icon: "play", label: "Reproducir/Pausar", size: 20 },
  next: { icon: "skipForward", label: "Siguiente", size: 18 },
  repeat: { icon: "repeat", label: "Repetir", size: 16 },
  volume: { icon: "volume2", label: "Volumen", size: 16 },
};

/** Lo que se ve, según los ajustes. Lo usan el mini y su muestra en Configuración. */
export function miniMarkup(cfg: MiniPlayerConfig, forcedRepeat = false): string {
  const hidden = new Set(cfg.hiddenButtons);
  const buttons = cfg.buttonOrder.filter((id) => !hidden.has(id) || (id === "repeat" && forcedRepeat));
  const art = cfg.showCover || cfg.layout === "cover";
  const info = [
    cfg.showTitle ? `<div class="mini__title" data-no-i18n></div>` : "",
    cfg.showArtist ? `<div class="mini__artist" data-no-i18n></div>` : "",
    cfg.showAlbum ? `<div class="mini__album" data-no-i18n></div>` : "",
    cfg.showRating && cfg.layout !== "strip"
      ? `<div class="mini__rating">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}" aria-label="${n}/5">${icon("star", 14)}</button>`).join("")}</div>`
      : "",
    cfg.showLyric ? `<div class="mini__lyric" data-no-i18n></div>` : "",
  ].join("");
  const buttonHtml = (id: MiniButtonId) => {
    const meta = BUTTON_META[id];
    return `<button type="button" class="mini__btn mini__btn--${id}" data-mini="${id}" title="${meta.label}" aria-label="${meta.label}">${icon(meta.icon, meta.size)}</button>`;
  };
  return `
      <div class="mini__body">
        ${art ? `<div class="mini__art"><img alt="" draggable="false" /><span class="mini__art-empty">${icon("music", 48)}</span></div>` : ""}
        <div class="mini__panel">
          <div class="mini__info">${info}</div>
          ${
            cfg.showProgress
              ? `<div class="mini__progress">
                  ${cfg.showTimes ? `<span class="mini__time mini__time--now">0:00</span>` : ""}
                  <div class="mini__seek" role="slider" aria-label="Posición"><div class="mini__seek-track"><div class="mini__seek-fill"></div></div></div>
                  ${cfg.showTimes ? `<span class="mini__time mini__time--total">0:00</span>` : ""}
                </div>`
              : ""
          }
          <div class="mini__buttons">${buttons.map(buttonHtml).join("")}</div>
          <input type="range" class="mini__volume" min="0" max="1" step="0.01" aria-label="Volumen" hidden />
        </div>
      </div>`;
}

export const miniWidth = (cfg: MiniPlayerConfig) => WIDTHS[cfg.layout];

/** `onResize`: cambió lo que se ve, los ajustes o el aumento y la ventana necesita otro tamaño o sitio. */
export function mountMiniPlayer(onResize: (fit: MiniFit) => void): MiniPlayer {
  const root = document.createElement("div");
  document.body.appendChild(root);
  let cfg: MiniPlayerConfig = getMiniPlayerConfig();
  let lyrics: LyricsDisplayLine[] = [];
  let lyricsFor = "";
  let trackKey = "";
  let forcedRepeat = false;

  const q = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T & HTMLElement>(sel);

  function applyScale(k: number) {
    root.style.setProperty("--mini-k", String(k));
    root.style.width = `${WIDTHS[cfg.layout] * k}px`;
  }

  /** El tamaño elegido, encogido si en esta pantalla no cabe. */
  function fittedSize(): { width: number; height: number } {
    const height = () => root.querySelector<HTMLElement>(".mini__body")!.offsetHeight;
    let k: number = SCALES[cfg.size] * getMiniZoom();
    applyScale(k);
    // Márgenes y bordes no encogen en la misma proporción: se acerca en varias pasadas.
    for (let pass = 0; pass < 6; pass++) {
      const fit = screenFit(WIDTHS[cfg.layout] * k, height());
      if (fit >= 1) break;
      applyScale((k *= fit * 0.995));
    }
    return { width: Math.ceil(WIDTHS[cfg.layout] * k), height: Math.ceil(height()) };
  }

  function render() {
    cfg = getMiniPlayerConfig();
    // «Repetir canción» puesto se ve siempre, aunque el botón esté quitado: si no, no se sabe por qué no avanza.
    forcedRepeat = cfg.hiddenButtons.includes("repeat") && store.get().repeatMode === "one";
    root.className = `mini mini--${cfg.layout} mini--${cfg.align}`;
    applyScale(SCALES[cfg.size] * getMiniZoom());
    root.innerHTML = `${miniMarkup(cfg, forcedRepeat)}
      <div class="mini__corner">
        <button type="button" data-mini="settings" title="Ajustar el mini reproductor" aria-label="Ajustar el mini reproductor">${icon("settings", 14)}</button>
        <button type="button" data-mini="expand" title="Volver a la ventana grande (Esc)" aria-label="Volver a la ventana grande (Esc)">${icon("maximize", 14)}</button>
      </div>`;
    trackKey = "";
    lyricsFor = "";
    paintTrack();
    paintState();
    paintProgress();
  }

  function paintTrack() {
    const track = store.get().currentTrack;
    const key = track ? `${track.path}|${track.file_mtime}|${track.title}|${track.artist}` : "";
    if (key === trackKey) return;
    trackKey = key;
    const set = (sel: string, text: string) => {
      const node = q(sel);
      if (node) node.textContent = text;
    };
    set(".mini__title", track ? (track.title ?? track.path.split(/[\\/]/).pop() ?? "") : tr("Nada sonando"));
    set(".mini__artist", track?.artist ?? "");
    set(".mini__album", track?.album ?? "");
    const img = q<HTMLImageElement>(".mini__art img") as HTMLImageElement | null;
    if (img) {
      const src = track?.cover_cache_path ? coverImageSrc(track) : "";
      img.parentElement!.classList.toggle("has-cover", !!src);
      if (src) img.src = src;
      else img.removeAttribute("src");
    }
    set(".mini__time--total", time(track?.duration_secs ?? 0));
    paintRating();
    if (cfg.showLyric) void loadLyric(track);
  }

  async function loadLyric(track: TrackRow | null) {
    const line = q(".mini__lyric");
    if (line) line.textContent = "";
    lyrics = [];
    lyricsFor = track?.path ?? "";
    if (!track) return;
    const result = await loadLyricsForTrack(track);
    if (lyricsFor !== track.path || result.mode !== "synced" || !result.lyrics) return;
    lyrics = buildLyricsDisplayLines(result.lyrics.lines, track.duration_secs);
    paintProgress();
  }

  function paintRating() {
    const track = store.get().currentTrack;
    const rating = track ? getRating(track) : 0;
    root.querySelectorAll<HTMLElement>("[data-star]").forEach((b) => b.classList.toggle("is-on", Number(b.dataset.star) <= rating));
  }

  function paintState() {
    const s = store.get();
    if (forcedRepeat !== (s.repeatMode === "one" && cfg.hiddenButtons.includes("repeat"))) {
      render();
      onResize("place");
      return;
    }
    const play = q('[data-mini="play"]');
    if (play) setPlayPause(play, s.isPlaying, 20);
    const shuffle = q('[data-mini="shuffle"]');
    if (shuffle) syncShuffle(shuffle, s.shuffleEnabled, 16);
    const repeat = q('[data-mini="repeat"]');
    if (repeat) syncRepeat(repeat, s.repeatMode, 16);
    const slider = q<HTMLInputElement>(".mini__volume") as HTMLInputElement | null;
    if (slider && document.activeElement !== slider) slider.value = String(s.volume);
  }

  function paintProgress() {
    const track = store.get().currentTrack;
    const pos = track ? getInterpolatedPositionSecs() : 0;
    const fill = q(".mini__seek-fill");
    if (fill) fill.style.width = `${track && track.duration_secs > 0 ? Math.min(100, (pos / track.duration_secs) * 100) : 0}%`;
    const now = q(".mini__time--now");
    if (now) now.textContent = time(pos);
    const line = q(".mini__lyric");
    if (line && lyrics.length) {
      const row = lyrics[findActiveLyricIndex(lyrics, pos * 1000)];
      const text = row && row.kind === "line" && row.startMs <= pos * 1000 ? row.line.text : "♪";
      if (line.textContent !== text) line.textContent = text;
    }
  }

  root.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const star = target.closest<HTMLElement>("[data-star]");
    const track = store.get().currentTrack;
    if (star && track) {
      const value = Number(star.dataset.star);
      setRating(track, getRating(track) === value ? 0 : value);
      return;
    }
    const seek = target.closest<HTMLElement>(".mini__seek");
    if (seek && track) {
      const rect = seek.getBoundingClientRect();
      const position = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * track.duration_secs;
      setKnownPosition(position);
      void api.seekTo(position);
      paintProgress();
      return;
    }
    const btn = target.closest<HTMLElement>("[data-mini]");
    if (!btn) return;
    // Los de transporte pulsan los de la barra (oculta), que ya llevan toda la lógica.
    const press = (id: string) => document.querySelector<HTMLButtonElement>(id)?.click();
    switch (btn.dataset.mini as MiniButtonId | "settings" | "expand") {
      case "play":
        press("#btn-play");
        break;
      case "prev":
        nudgeSkip(btn, -1);
        press("#btn-prev");
        break;
      case "next":
        nudgeSkip(btn, 1);
        press("#btn-next");
        break;
      case "shuffle":
        setShuffleEnabled(!store.get().shuffleEnabled);
        break;
      case "repeat": {
        const modes = ["off", "all", "one"] as const;
        store.set({ repeatMode: modes[(modes.indexOf(store.get().repeatMode) + 1) % modes.length] });
        break;
      }
      case "volume": {
        const slider = q<HTMLInputElement>(".mini__volume")!;
        slider.hidden = !slider.hidden;
        btn.classList.toggle("is-active", !slider.hidden);
        onResize("place");
        break;
      }
      case "settings":
        void api.openSettingsWindow("mini");
        break;
      case "expand":
        window.dispatchEvent(new CustomEvent("sonora:request-exit-compact-mode"));
        break;
    }
  });

  root.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    openMiniMenu(e);
  });
  const holdFrames = frameHolder(window);
  // Se arrastra desde cualquier parte que no sea un control (la portada también).
  root.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, .mini__seek")) return;
    e.preventDefault();
    whileDragging(window, holdFrames);
    void getCurrentWindow().startDragging();
  });

  const setVolume = (volume: number) => {
    store.set({ volume });
    void api.setVolume(volume);
  };
  root.addEventListener("input", (e) => {
    const target = e.target as HTMLInputElement;
    if (target.classList.contains("mini__volume")) setVolume(Number(target.value));
  });
  root.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      if (e.ctrlKey) return wheelMiniZoom(wheelNotches(e));
      setVolume(Math.min(1, Math.max(0, store.get().volume + (e.deltaY < 0 ? 0.05 : -0.05))));
    },
    { passive: false }
  );

  const unsubscribe = store.subscribe(() => {
    paintTrack();
    paintState();
  });
  const tick = window.setInterval(() => {
    if (store.get().isPlaying) paintProgress();
  }, 200);
  const onConfig = () => {
    render();
    onResize("place");
  };
  const onZoom = () => {
    render();
    onResize("zoom");
  };
  const onMetadata = () => {
    trackKey = "";
    paintTrack();
  };
  window.addEventListener("sonora:mini-player-config-changed", onConfig);
  window.addEventListener(MINI_ZOOM_CHANGED, onZoom);
  window.addEventListener("sonora:track-metadata-updated", onMetadata);
  window.addEventListener("sonora:rating-changed", paintRating);
  render();

  return {
    size: fittedSize,
    destroy() {
      unsubscribe();
      window.clearInterval(tick);
      window.removeEventListener("sonora:mini-player-config-changed", onConfig);
      window.removeEventListener(MINI_ZOOM_CHANGED, onZoom);
      window.removeEventListener("sonora:track-metadata-updated", onMetadata);
      window.removeEventListener("sonora:rating-changed", paintRating);
      root.remove();
    },
  };
}
