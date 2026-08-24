import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getOutputDevice } from "./output-device-config";
import { getMinFileSizeKb } from "./scan-config";
import { getBitPerfectEnabled } from "./bit-perfect-config";

export interface TrackRow {
  id: number;
  path: string;
  title: string | null;
  artist: string | null;
  album: string | null;
  year: number | null;
  genre: string | null;
  duration_secs: number;
  sample_rate: number | null;
  bit_depth: number | null;
  bitrate_kbps: number | null;
  cover_cache_path: string | null;
  play_count: number;
  file_mtime: number;
  date_added_at: number;
  album_artist: string | null;
  last_played_at: number | null;
  embedded_rating: number | null;
}

export interface UnwrappedStats {
  total_tracks: number;
  total_plays: number;
  total_listening_secs: number;
  top_tracks: TrackRow[];
  top_artists: [string, number][];
  top_genre: string | null;
  member_since: number | null;
  period_year: number | null;
}

export interface EqBand {
  hz: number;
  gain_db: number;
  q: number;
}

export interface EqProfile {
  name: string;
  preamp_db: number;
  bands: EqBand[];
}

export interface LyricWord {
  start_ms: number;
  text: string;
}

export interface LyricLine {
  start_ms: number;
  text: string;
  words: LyricWord[] | null;
}

export interface SyncedLyrics {
  lines: LyricLine[];
  has_word_level_sync: boolean;
  // true si los tiempos son inventados (repartidos parejo a lo largo de la
  // duración) en vez de una sincronía real parseada de un LRC de verdad —
  // ver lyrics-loader.ts, que usa esto para no dejar que una letra
  // embebida sin sincronía real le gane el paso a LRCLIB.
  is_synthetic_sync: boolean;
}

export interface ThemeColorTokens {
  background: string;
  surface: string;
  surface_elevated: string;
  text_primary: string;
  text_secondary: string;
  accent: string;
  accent_secondary: string;
  border: string;
}

export interface SkinAsset {
  control: string;
  image_path: string;
  sprite_rect: [number, number, number, number] | null;
}

// Punto 3 (skins de verdad): un control dibujado en su posición REAL
// dentro del layout del skin, no reemplazando el ícono de un botón que
// Sonora ya dibuja en su propio lugar (eso es SkinAsset, arriba).
export interface SkinControl {
  role: string;
  left: number;
  top: number;
  width: number;
  height: number;
  image_path: string;
  hover_image_path: string | null;
  down_image_path: string | null;
  sprite_rect: [number, number, number, number] | null;
}

export interface SkinLayout {
  width: number;
  height: number;
  background_image_path: string | null;
  controls: SkinControl[];
}

export interface Theme {
  id: string;
  name: string;
  author: string | null;
  source: "Native" | "WinampWsz" | "WindowsMediaPlayerWmz";
  colors: ThemeColorTokens;
  font_display: string | null;
  font_body: string | null;
  corner_radius_px: number;
  assets: SkinAsset[];
  skin_layout: SkinLayout | null;
  extra: Record<string, string>;
}

export interface ScanProgressEvent {
  scanned: number;
  addedOrUpdated: number;
  removed: number;
  totalCandidates: number;
}

export const api = {
  scanLibrary: (roots: string[], forceFullReread = false, minFileSizeKb = getMinFileSizeKb()) =>
    invoke<void>("scan_library", { roots, forceFullReread, minFileSizeKb }),
  onScanProgress: (cb: (p: ScanProgressEvent) => void) =>
    listen<ScanProgressEvent>("scan-progress", (e) => cb(e.payload)),
  getTrackByPath: (path: string) => invoke<TrackRow | null>("get_track_by_path", { path }),
  reopenOutputStream: (path: string, volume: number) => invoke<void>("reopen_output_stream", { path, volume }),
  getWaveformPeaks: (path: string) => invoke<number[]>("get_waveform_peaks", { path }),
  cutTrack: (path: string, startSecs: number, endSecs: number) =>
    invoke<string>("cut_track", { path, startSecs, endSecs }),
  openSettingsWindow: () => invoke<void>("open_settings_window"),

  listTracks: (search: string, limit = 200, offset = 0, defaultSort = "mtime_desc") =>
    invoke<TrackRow[]>("list_tracks", { search, limit, offset, defaultSort }),

  playTrack: (path: string, volume: number, startPaused = false) =>
    invoke<void>("play_track", {
      path,
      volume,
      outputDevice: getOutputDevice(),
      bitPerfect: getBitPerfectEnabled(),
      startPaused,
    }),
  crossfadeTo: (path: string, fadeSecs: number, targetVolume: number) =>
    invoke<void>("crossfade_to", { path, fadeSecs, targetVolume, outputDevice: getOutputDevice() }),
  isBitPerfectActive: () => invoke<boolean>("is_bit_perfect_active"),
  setVolumeNormalization: (enabled: boolean) => invoke<void>("set_volume_normalization", { enabled }),
  setVolumeNormalizationGain: (gainDb: number) => invoke<void>("set_volume_normalization_gain", { gainDb }),
  setPreventScreensaver: (enabled: boolean) => invoke<void>("set_prevent_screensaver", { enabled }),
  getTopTracks: (limit: number) => invoke<TrackRow[]>("get_top_tracks", { limit }),
  getForgottenFavorites: (limit: number) => invoke<TrackRow[]>("get_forgotten_favorites", { limit }),
  getUnwrappedStats: (year: number | null = null) => invoke<UnwrappedStats>("get_unwrapped_stats", { year }),
  getUnwrappedYears: () => invoke<number[]>("get_unwrapped_years"),
  setVolume: (volume: number) => invoke<void>("set_volume", { volume }),
  setPaused: (paused: boolean) => invoke<void>("set_paused", { paused }),
  getPositionSecs: () => invoke<number>("get_position_secs"),
  getVisualizerSamples: () => invoke<number[]>("get_visualizer_samples"),
  seekTo: (positionSecs: number) => invoke<void>("seek_to", { positionSecs }),
  // Extras 1/2: controles en la vista previa de la barra de tareas +
  // soporte para el modo "multimedia" de KDE Connect. Se puede llamar
  // siempre, en cualquier plataforma — en Linux/macOS son no-ops del lado
  // de Rust (ver src-tauri/src/smtc.rs).
  smtcUpdateMetadata: (title: string, artist: string, album: string, coverPath: string | null) =>
    invoke<void>("smtc_update_metadata", { title, artist, album, coverPath }),
  smtcSetPlaying: (playing: boolean) => invoke<void>("smtc_set_playing", { playing }),
  smtcUpdateTimeline: (positionSecs: number, durationSecs: number) =>
    invoke<void>("smtc_update_timeline", { positionSecs, durationSecs }),
  // Botones superpuestos a la vista previa de la app en la barra de tareas
  // (ITaskbarList3) — API de Windows distinta a SMTC, ver
  // src-tauri/src/taskbar_media.rs. No-op fuera de Windows.
  taskbarMediaSetPlaying: (playing: boolean) => invoke<void>("taskbar_media_set_playing", { playing }),
  taskbarMediaSetExtraButtons: (shuffle: boolean, repeat: boolean) =>
    invoke<void>("taskbar_media_set_extra_buttons", { shuffle, repeat }),
  taskbarMediaSetActionStates: (shuffleActive: boolean, repeatActive: boolean) =>
    invoke<void>("taskbar_media_set_action_states", { shuffleActive, repeatActive }),
  nativeFullscreenToggle: () => invoke<void>("native_fullscreen_toggle"),
  nativeFullscreenExit: () => invoke<void>("native_fullscreen_exit"),
  nativeFullscreenIsActive: () => invoke<boolean>("native_fullscreen_is_active"),

  // Actualizador desde el build de desarrollo (solo tiene efecto real en
  // Windows, en la máquina de desarrollo — ver src-tauri/src/dev_updater.rs).
  devUpdateCheck: () =>
    invoke<{ dev_dir_found: boolean; install_dir_found: boolean; has_changes: boolean }>("dev_update_check"),
  devUpdateRun: () => invoke<void>("dev_update_run"),
  isTrackEnded: () => invoke<boolean>("is_track_ended"),

  // Punto 126 (reporte del usuario): carpeta para sumar visualizadores
  // propios (ya convertidos al formato de Butterchurn) a mano.
  openVisualizerPresetsFolder: () => invoke<void>("open_visualizer_presets_folder"),
  listVisualizerPresetFiles: () => invoke<{ name: string; json: string }[]>("list_visualizer_preset_files"),

  getEqGenrePresets: () => invoke<EqProfile[]>("get_eq_genre_presets"),
  getEqBandExplanations: () => invoke<[number, string][]>("get_eq_band_explanations"),
  applyEqProfile: (profile: EqProfile) => invoke<void>("apply_eq_profile", { profile }),
  setEqBypass: (bypass: boolean) => invoke<void>("set_eq_bypass", { bypass }),

  listOutputDevices: () => invoke<string[]>("list_output_devices"),
  getHeadphoneEqProfiles: () => invoke<EqProfile[]>("get_headphone_eq_profiles"),
  matchEqProfileForDevice: (deviceName: string) =>
    invoke<EqProfile | null>("match_eq_profile_for_device", { deviceName }),

  loadPlaylistFile: (path: string) => invoke<unknown>("load_playlist_file", { path }),
  deleteTrackFile: (path: string) => invoke<void>("delete_track_file", { path }),
  renameTrackFile: (oldPath: string, newFileName: string) =>
    invoke<string>("rename_track_file", { oldPath, newFileName }),
  updateTrackMetadata: (
    path: string,
    title: string | null,
    artist: string | null,
    album: string | null,
    year: number | null,
    genre: string | null
  ) => invoke<void>("update_track_metadata", { path, title, artist, album, year, genre }),
  scanPlaylistsFolder: (dir: string) => invoke<{ name: string; path: string }[]>("scan_playlists_folder", { dir }),
  savePlaylistFile: (playlistData: unknown, path: string) =>
    invoke<void>("save_playlist_file", { playlistData, path }),
  getSmartPlaylistsDir: () => invoke<string>("get_smart_playlists_dir"),
  getUserPlaylistsDir: () => invoke<string>("get_user_playlists_dir"),

  importThemeSkin: (path: string) => invoke<Theme>("import_theme_skin", { path }),
  /** Configuración de una sola vez por skin: lo aplica en el Windows Media
   *  Player legacy real y le saca la marca de "descargado de internet" (ver
   *  src-tauri/src/legacy_wmp.rs para el mecanismo completo, verificado a
   *  mano). `wmzPath` sale de `theme.extra["skin_wmz_path"]`. */
  registerLegacyWmpSkin: (wmzPath: string) => invoke<void>("register_legacy_wmp_skin", { wmzPath }),
  /** Le pasa el mando a WMP con esta cola (rutas de archivo, en orden desde
   *  la canción actual) — sin mencionar el skin: ya quedó puesto por
   *  `registerLegacyWmpSkin`. Esconde la ventana de Sonora y la vuelve a
   *  mostrar sola cuando el usuario cierra WMP. */
  enterLegacyWmpMode: (tracks: string[]) => invoke<void>("enter_legacy_wmp_mode", { tracks }),
  getBuiltinThemes: () => invoke<Theme[]>("get_builtin_themes"),

  fetchLyrics: (artist: string, title: string, album: string | null, durationSecs: number | null) =>
    invoke<SyncedLyrics | null>("fetch_lyrics", { artist, title, album, durationSecs }),
  getLocalLyrics: (audioPath: string) => invoke<SyncedLyrics | null>("get_local_lyrics", { audioPath }),
  saveLocalLyrics: (audioPath: string, lrcText: string) => invoke<void>("save_local_lyrics", { audioPath, lrcText }),

  // Punto (pedido del usuario): "implementa el sistema que detecta de
  // manera correcta la letra y las sincroniza" — ver auto_sync/mod.rs en
  // el backend. `autoSyncStatus` avisa si whisper.cpp + el modelo YA están
  // descargados (para no sorprender con una descarga de ~1.5GB sin avisar
  // antes); el progreso real de todo el proceso llega por el evento
  // "auto-sync-progress" (ver lib/auto-sync.ts), no acá.
  autoSyncStatus: () => invoke<boolean>("auto_sync_status"),
  autoSyncLyrics: (audioPath: string, referenceText: string) =>
    invoke<SyncedLyrics>("auto_sync_lyrics", { audioPath, referenceText }),

  // Punto 23: persiste el ícono elegido en icons/ (dev) para el próximo build.
  savePermanentAppIcon: (sourcePath: string) => invoke<void>("save_permanent_app_icon", { sourcePath }),
};
