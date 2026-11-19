// Puente con otros programas del escritorio (Linux): le cuenta a Rust qué suena (pista, portada, letra,
// aleatorio/repetir, volumen) para que salga por MPRIS (D-Bus) y por `$XDG_RUNTIME_DIR/sonora/now-playing.json`, y
// aplica lo que esos programas piden (aleatorio, repetir, volumen, saltar a un punto). Estas órdenes se aplican
// directo al estado, NO a través de los botones de la barra: funcionan igual aunque el botón esté oculto.
import { listen } from "@tauri-apps/api/event";
import { api, type TrackRow } from "./invoke";
import { store, setShuffleEnabled, setKnownPosition, getInterpolatedPositionSecs } from "./store";
import { loadLyricsForTrack } from "./lyrics-loader";
import { isExternalControlCaptured } from "./unwrapped-state";

interface ExternalCommand {
  kind: "shuffle" | "repeat" | "volume" | "seek" | "position";
  value: boolean | number | string;
}

interface LyricsInfo {
  plain: string | null;
  synced: { timeMs: number; text: string }[];
}

const isLinux = /linux/i.test(navigator.userAgent);

export function installExternalMedia() {
  if (!isLinux) return;

  let lyrics: LyricsInfo = { plain: null, synced: [] };
  let lyricsFor: string | null = null;
  let timer: number | undefined;

  function push() {
    timer = undefined;
    const s = store.get();
    const t: TrackRow | null = s.currentTrack;
    void api
      .setExternalMediaInfo({
        hasTrack: !!t,
        path: t?.path ?? null,
        title: t?.title ?? null,
        artist: t?.artist ?? null,
        album: t?.album ?? null,
        albumArtist: t?.album_artist ?? null,
        genre: t?.genre ?? null,
        year: t?.year ?? null,
        durationSecs: t?.duration_secs ?? 0,
        coverPath: t?.cover_cache_path ?? null,
        shuffle: s.shuffleEnabled,
        repeat: s.repeatMode,
        volume: s.volume,
        lyricsPlain: lyricsFor === t?.path ? lyrics.plain : null,
        lyricsSynced: lyricsFor === t?.path ? lyrics.synced : [],
      })
      .catch(() => {});
  }
  const schedulePush = () => {
    if (timer === undefined) timer = window.setTimeout(push, 120);
  };

  async function refreshLyrics(track: TrackRow | null) {
    lyrics = { plain: null, synced: [] };
    lyricsFor = track?.path ?? null;
    schedulePush();
    if (!track) return;
    const result = await loadLyricsForTrack(track).catch(() => null);
    if (store.get().currentTrack?.path !== track.path || !result?.lyrics) return;
    const l = result.lyrics;
    const texts = l.lines.map((x) => x.text.trim()).filter((x) => x && !/^[.\-–—*~♪\s]*$/.test(x));
    const plain = [...texts, ...(l.untimed ?? [])].join("\n");
    lyrics = {
      plain: plain || null,
      // Con marcas inventadas (repartidas parejo) no hay sincronía real que ofrecer: solo el texto.
      synced: l.is_synthetic_sync ? [] : l.lines.map((x) => ({ timeMs: x.start_ms, text: x.text })),
    };
    schedulePush();
  }

  let lastKey = "";
  let lastPath: string | null = null;
  store.subscribe((s) => {
    const t = s.currentTrack;
    if ((t?.path ?? null) !== lastPath) {
      lastPath = t?.path ?? null;
      void refreshLyrics(t);
    }
    const key = [t?.path, t?.title, t?.artist, t?.album, t?.cover_cache_path, s.shuffleEnabled, s.repeatMode, Math.round(s.volume * 100)].join("|");
    if (key !== lastKey) {
      lastKey = key;
      schedulePush();
    }
  });
  window.addEventListener("sonora:track-metadata-updated", (e) => {
    const p = (e as CustomEvent<{ path: string }>).detail?.path;
    if (p && p === store.get().currentTrack?.path) void refreshLyrics(store.get().currentTrack);
  });

  function seekTo(secs: number) {
    const t = store.get().currentTrack;
    if (!t) return;
    const pos = Math.min(t.duration_secs, Math.max(0, secs));
    setKnownPosition(pos);
    void api.seekTo(pos).catch(() => {});
  }

  void listen<ExternalCommand>("external-media", (event) => {
    const { kind, value } = event.payload;
    // Con el sincronizador de letras abierto (tiene su propia reproducción) saltar/mover la posición del
    // reproductor de fondo no tiene sentido.
    if (isExternalControlCaptured() && (kind === "seek" || kind === "position")) return;
    if (kind === "shuffle") setShuffleEnabled(value === true);
    else if (kind === "repeat" && (value === "off" || value === "all" || value === "one")) store.set({ repeatMode: value });
    else if (kind === "volume" && typeof value === "number") {
      const v = Math.min(1, Math.max(0, value));
      store.set({ volume: v });
      void api.setVolume(v).catch(() => {});
    } else if (kind === "seek" && typeof value === "number") seekTo(getInterpolatedPositionSecs() + value);
    else if (kind === "position" && typeof value === "number") seekTo(value);
  });

  schedulePush();
}
