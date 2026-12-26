import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getOutputDevice } from "./output-device-config";
import { getMinFileSizeKb } from "./scan-config";
import { getBitPerfectEnabled } from "./bit-perfect-config";
import { getReplayGainMode, type ReplayGainMode } from "./playback-config";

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

export interface UnwrappedYear {
  year: number;
  plays: number;
}

export interface UnwrappedArtist {
  name: string;
  plays: number;
  listening_secs: number;
  cover_cache_path: string | null;
  /** Su canción más escuchada del período (para ponerla a sonar). */
  top_track: TrackRow | null;
}

export interface UnwrappedAlbum {
  album: string;
  artist: string | null;
  plays: number;
  cover_cache_path: string | null;
  top_track: TrackRow | null;
}

export interface UnwrappedGenre {
  name: string;
  plays: number;
  top_track: TrackRow | null;
}

/** Una canción con las veces que sonó dentro de un tramo (parte del día, mes…). */
export interface ArtistOrigin {
  artist: string;
  city: string;
  country: string;
  lat: number;
  lon: number;
}

export interface UnwrappedPick {
  track: TrackRow;
  plays: number;
}

export interface UnwrappedReport {
  /** `null` = todo lo registrado con fecha. */
  year: number | null;
  total_plays: number;
  total_listening_secs: number;
  distinct_tracks: number;
  distinct_artists: number;
  total_tracks: number;
  /** En `play_count` va cuántas veces sonó dentro del período. */
  top_tracks: TrackRow[];
  top_artists: UnwrappedArtist[];
  top_albums: UnwrappedAlbum[];
  top_genres: UnwrappedGenre[];
  /** [década, reproducciones], de la más vieja a la más nueva. */
  decades: [number, number][];
  decade_tracks: (UnwrappedPick | null)[];
  /** Madrugada, mañana, tarde, noche. */
  daypart_tracks: (UnwrappedPick | null)[];
  daypart_plays: number[];
  /** Enero = 0 … diciembre = 11. */
  month_tracks: (UnwrappedPick | null)[];
  session_count: number;
  longest_session: { start: number; plays: number; secs: number } | null;
  avg_session_secs: number;
  plays_by_hour: number[];
  /** Lunes = 0 … domingo = 6. */
  plays_by_weekday: number[];
  /** Enero = 0 … diciembre = 11. */
  plays_by_month: number[];
  active_days: number;
  busiest_day: { date: string; plays: number } | null;
  longest_streak_days: number;
  streak_start: string | null;
  streak_end: string | null;
  binge: { track: TrackRow; date: string; plays: number } | null;
  first_play: { track: TrackRow; played_at: number } | null;
  last_play: { track: TrackRow; played_at: number } | null;
  new_artists: number | null;
  member_since: number | null;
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

export interface LyricsSyncProgress {
  done: number;
  total: number;
  written: number;
}

export interface SyncedLyrics {
  lines: LyricLine[];
  has_word_level_sync: boolean;
  // true si los tiempos son inventados (repartidos parejo a lo largo de la
  // duración) en vez de una sincronía real parseada de un LRC de verdad —
  // ver lyrics-loader.ts, que usa esto para no dejar que una letra
  // embebida sin sincronía real le gane el paso a LRCLIB.
  is_synthetic_sync: boolean;
  // Renglones del .lrc sin marca de tiempo (lo que falta por sincronizar): se conservan, pero no suenan ni mueven la letra.
  untimed?: string[];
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

export interface Theme {
  id: string;
  name: string;
  author: string | null;
  // Temas nativos y skins de Winamp (.wsz).
  source: "Native" | "WinampWsz" | "WinampWal" | "WmpWmz";
  colors: ThemeColorTokens;
  font_display: string | null;
  font_body: string | null;
  corner_radius_px: number;
  assets: SkinAsset[];
  extra: Record<string, string>;
}

export interface ScanProgressEvent {
  scanned: number;
  addedOrUpdated: number;
  removed: number;
  totalCandidates: number;
}

// Punto (pedido del usuario): además del pico de siempre, RMS por bucket —
// un limitador digital de verdad recorta el PICO a un techo fijo, así que
// una canción muy masterizada se ve toda "cuadrada" ahí (no hay detalle
// que estirar, el dato real es así); el RMS sigue variando con la energía
// real de la mezcla aunque el pico esté siempre pegado al techo. Ver
// `lsync-wave-source` en lyrics-sync-editor.ts.
export interface WaveformData {
  peaks: number[];
  rms: number[];
}

/** "Sin tope" para `listTracks`: la biblioteca muestra TODAS las canciones (antes pedía solo 200). */
export const ALL_TRACKS = 1_000_000;

/** Cuántos escaneos pedidos desde esta ventana siguen en marcha (la biblioteca vacía los usa para decir «Buscando…»). */
let scansInFlight = 0;
export const scansRunning = () => scansInFlight > 0;

export const api = {
  scanLibrary: (roots: string[], forceFullReread = false, minFileSizeKb = getMinFileSizeKb()) => {
    scansInFlight++;
    return invoke<void>("scan_library", { roots, forceFullReread, minFileSizeKb }).finally(() => scansInFlight--);
  },
  onScanProgress: (cb: (p: ScanProgressEvent) => void) =>
    listen<ScanProgressEvent>("scan-progress", (e) => cb(e.payload)),
  getTrackByPath: (path: string) => invoke<TrackRow | null>("get_track_by_path", { path }),
  // El stream nuevo nace en pausa (ver `reopenOutput` en player-bar.ts).
  reopenOutputStream: (path: string, volume: number) =>
    invoke<void>("reopen_output_stream", {
      path,
      volume,
      outputDevice: getOutputDevice(),
      bitPerfect: getBitPerfectEnabled(),
      replayGain: getReplayGainMode(),
    }),
  // `numPeaks` opcional (default 200 del lado de Rust) — el sincronizador
  // de letra pide más resolución (ver lyrics-sync-editor.ts).
  getWaveformPeaks: (path: string, numPeaks?: number) =>
    invoke<WaveformData>("get_waveform_peaks", { path, numPeaks }),
  // `removed`: tramos de ADENTRO de [startSecs, endSecs] que no entran en el
  // archivo resultante (pares [desde, hasta] en segundos, ya ordenados y sin
  // superposiciones).
  cutTrack: (path: string, startSecs: number, endSecs: number, overwrite: boolean, removed: [number, number][] = []) =>
    invoke<string>("cut_track", { path, startSecs, endSecs, overwrite, removed }),
  /** `above`: que quede encima de la ventana principal (modo cine, pantalla completa). */
  setMiniOpen: (open: boolean) => invoke<void>("set_mini_open", { open }),
  openConsole: (tune: boolean) => invoke<void>("open_console", { tune }),
  openSettingsWindow: (section?: string) => invoke<void>("open_settings_window", { section: section ?? null }),
  settingsWindowShown: (pinned: boolean) => invoke<boolean>("settings_window_shown", { pinned }),
  setSettingsPinned: (pinned: boolean) => invoke<boolean>("set_settings_pinned", { pinned }),
  /** Coloca la ventana principal (mini reproductor). `false` si el escritorio no deja. */
  arrangeWindow: (corner: "tl" | "tr" | "bl" | "br" | "center" | "keep", keepAbove: boolean, width: number, height: number) =>
    invoke<boolean>("arrange_window", { corner, keepAbove, width, height }),
  /** Cómo se sujeta la ventana al cambiar de tamaño: su esquina (skins que abren paneles), su centro o el punto bajo el puntero. */
  anchorWindow: (mode: "off" | "corner" | "center" | "pointer") => invoke<void>("anchor_window", { mode }),
  /** Arrastra la ventana desde el mini reproductor (en Linux, sin pintarla mientras tanto). */
  dragMini: () => invoke<void>("drag_mini"),
  /** Crea Configuración (oculta) por adelantado, para que abrirla después sea instantáneo. */
  prepareSettingsWindow: () => invoke<void>("prepare_settings_window"),
  /** Pone la ventana principal a ese tamaño (recortado a la pantalla) con su mínimo; devuelve el usado. */
  fitMainWindow: (width: number, height: number) => invoke<[number, number]>("fit_main_window", { width, height }),
  settingsWindowReady: () => invoke<void>("settings_window_ready"),

  listTracks: (search: string, limit = 200, offset = 0, defaultSort = "mtime_desc") =>
    invoke<TrackRow[]>("list_tracks", { search, limit, offset, defaultSort }),

  playTrack: (path: string, volume: number, startPaused = false) =>
    invoke<void>("play_track", {
      path,
      volume,
      outputDevice: getOutputDevice(),
      bitPerfect: getBitPerfectEnabled(),
      startPaused,
      replayGain: getReplayGainMode(),
    }),
  crossfadeTo: (path: string, fadeSecs: number, targetVolume: number) =>
    invoke<void>("crossfade_to", {
      path,
      fadeSecs,
      targetVolume,
      outputDevice: getOutputDevice(),
      replayGain: getReplayGainMode(),
    }),
  /** Deja la siguiente pegada a la actual; `null` = no se pudo (ver `queue_next` en Rust). */
  queueNext: (path: string) => invoke<number | null>("queue_next", { path, replayGain: getReplayGainMode() }),
  classifyDropped: (paths: string[]) => invoke<{ files: string[]; folders: string[] }>("classify_dropped", { paths }),
  clearNext: () => invoke<void>("clear_next"),
  getTrackTransitions: () => invoke<number>("get_track_transitions"),
  recordPlay: (path: string) => invoke<void>("record_play", { path }),
  setReplayGain: (path: string, mode: ReplayGainMode) => invoke<void>("set_replay_gain", { path, mode }),
  isBitPerfectActive: () => invoke<boolean>("is_bit_perfect_active"),
  setVolumeNormalization: (enabled: boolean) => invoke<void>("set_volume_normalization", { enabled }),
  setVolumeNormalizationGain: (gainDb: number) => invoke<void>("set_volume_normalization_gain", { gainDb }),
  setPreventScreensaver: (enabled: boolean) => invoke<void>("set_prevent_screensaver", { enabled }),
  getTopTracks: (limit: number) => invoke<TrackRow[]>("get_top_tracks", { limit }),
  getForgottenFavorites: (limit: number) => invoke<TrackRow[]>("get_forgotten_favorites", { limit }),
  getUnwrappedReport: (year: number | null = null) => invoke<UnwrappedReport>("get_unwrapped_report", { year }),
  getUnwrappedYears: () => invoke<UnwrappedYear[]>("get_unwrapped_years"),
  /** Desde Configuración: muestra la ventana principal y abre ahí el Unwrapped a pantalla completa. */
  openUnwrapped: (year: number | null = null) => invoke<void>("open_unwrapped", { year }),
  setVolume: (volume: number) => invoke<void>("set_volume", { volume }),
  setBalance: (balance: number) => invoke<void>("set_balance", { balance }),
  walSkinBytes: (path: string) =>
    invoke<ArrayBuffer | number[]>("wal_skin_bytes", { path }).then((raw) => (raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer)),
  /** Avisa que se empieza (o se termina) de abrir una skin ajena: si no termina, Rust reinicia la ventana colgada. */
  skinGuard: (opening: boolean) => invoke<void>("skin_guard", { opening }),
  /** El zip de una skin .wmz importada. */
  wmzSkinBytes: (path: string) =>
    invoke<ArrayBuffer | number[]>("wmz_skin_bytes", { path }).then((raw) => (raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer)),
  /** PNG con cómo se ve una skin importada (`path`: su `main.bmp` o su `skin.wal`). */
  skinPreview: (path: string) =>
    invoke<ArrayBuffer | number[]>("skin_preview", { path }).then((raw) => (raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer)),
  /** La skin de Winamp importada cuyo `main.bmp` es `mainPath`, empaquetada de nuevo como .wsz. */
  winampSkinZip: (mainPath: string) =>
    invoke<ArrayBuffer | number[]>("winamp_skin_zip", { mainPath }).then((raw) => (raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer)),
  /** Devuelve `false` si no había ninguna canción cargada en el motor de audio. */
  setPaused: (paused: boolean) => invoke<boolean>("set_paused", { paused }),
  stopPlayback: () => invoke<void>("stop_playback"),
  getPositionSecs: () => invoke<number>("get_position_secs"),
  /** Ventana de audio que suena ahora (vacía si no suena nada). Llega en binario, ver `get_visualizer_samples`. */
  getVisualizerSamples: () =>
    invoke<ArrayBuffer | number[]>("get_visualizer_samples").then(
      // Si el puente cae a su modo de repuesto, los bytes llegan como lista de números.
      (raw) => new Float32Array(raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer),
    ),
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

  // Actualizaciones desde el repo público de instaladores (firmadas) — ver
  // src-tauri/src/updater.rs.
  updateCheck: () =>
    invoke<{
      current_version: string;
      available: boolean;
      new_version: string | null;
      notes: string | null;
      can_self_install: boolean;
      /** Si no puede instalarse sola: comando para actualizar desde una terminal (Linux). */
      command: string | null;
    }>("update_check"),
  updateInstall: () => invoke<void>("update_install"),
  isTrackEnded: () => invoke<boolean>("is_track_ended"),
  isOutputLost: () => invoke<boolean>("is_output_lost"),

  // Punto 126 (reporte del usuario): carpeta para sumar visualizadores
  // propios (ya convertidos al formato de Butterchurn) a mano.
  openVisualizerPresetsFolder: () => invoke<void>("open_visualizer_presets_folder"),
  listVisualizerPresetFiles: () => invoke<{ name: string; json: string }[]>("list_visualizer_preset_files"),

  getEqGenrePresets: () => invoke<EqProfile[]>("get_eq_genre_presets"),
  getEqBandExplanations: () => invoke<[number, string][]>("get_eq_band_explanations"),
  applyEqProfile: (profile: EqProfile) => invoke<void>("apply_eq_profile", { profile }),
  setEqBypass: (bypass: boolean) => invoke<void>("set_eq_bypass", { bypass }),

  checkOnline: () => invoke<boolean>("check_online"),
  lookupArtistOrigins: (artists: string[], want: number, allowNetwork: boolean) =>
    invoke<ArtistOrigin[]>("lookup_artist_origins", { artists, want, allowNetwork }),
  // Sonido del Unwrapped (mezclador nativo, ver audio/uw_mixer.rs)
  uwAudioOpen: (device: string | null) => invoke<number>("uw_audio_open", { device }),
  uwAudioClose: () => invoke<void>("uw_audio_close"),
  uwAudioLoad: (id: number, samples: Float32Array) => invoke<void>("uw_audio_load", samples.buffer as ArrayBuffer, { headers: { id: String(id) } }),
  uwAudioSong: (sample: number, path: string, startSecs: number, seconds: number) =>
    invoke<number>("uw_audio_song", { sample, path, startSecs, seconds }),
  uwAudioFree: (sample: number) => invoke<void>("uw_audio_free", { sample }),
  uwAudioPlay: (voice: number, sample: number, gain: number, looping: boolean, tailSecs: number) =>
    invoke<void>("uw_audio_play", { voice, sample, gain, looping, tailSecs }),
  uwAudioFade: (voice: number, target: number, secs: number, stop: boolean) => invoke<void>("uw_audio_fade", { voice, target, secs, stop }),
  uwAudioPause: (voice: number, paused: boolean) => invoke<void>("uw_audio_pause", { voice, paused }),
  uwAudioMaster: (gain: number) => invoke<void>("uw_audio_master", { gain }),
  setSmoothScrolling: (enabled: boolean) => invoke<void>("set_smooth_scrolling", { enabled }),
  listOutputDevices: () => invoke<{ name: string; label: string }[]>("list_output_devices"),
  getHeadphoneEqProfiles: () => invoke<EqProfile[]>("get_headphone_eq_profiles"),
  matchEqProfileForDevice: (deviceName: string) =>
    invoke<EqProfile | null>("match_eq_profile_for_device", { deviceName }),

  loadPlaylistFile: (path: string) => invoke<unknown>("load_playlist_file", { path }),
  readFavoriteLists: (dirs: string[], files: string[]) => invoke<string[]>("read_favorite_lists", { dirs, files }),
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
  scanPlaylistsFolder: (dir: string) =>
    invoke<{ name: string; path: string; icon: string | null; color: string | null }[]>("scan_playlists_folder", { dir }),
  /** Guarda ícono/color dentro de los archivos de la playlist ("" = quitar, null = no tocar). */
  writePlaylistMeta: (paths: string[], icon: string | null, color: string | null) =>
    invoke<void>("write_playlist_meta", { paths, icon, color }),
  savePlaylistFile: (playlistData: unknown, path: string) =>
    invoke<void>("save_playlist_file", { playlistData, path }),
  getSmartPlaylistsDir: () => invoke<string>("get_smart_playlists_dir"),
  getUserPlaylistsDir: () => invoke<string>("get_user_playlists_dir"),
  trayUpdate: (playing: boolean, tooltip: string) => invoke<void>("tray_update", { playing, tooltip }),
  setCloseToTray: (enabled: boolean) => invoke<void>("set_close_to_tray", { enabled }),
  /** Textos de la bandeja y la barra de tareas: texto en español → texto en el idioma elegido. */
  setNativeLabels: (labels: Record<string, string>) => invoke<void>("set_native_labels", { labels }),
  takeLaunchFiles: () => invoke<string[]>("take_launch_files"),
  getTrackForFile: (path: string) => invoke<TrackRow | null>("get_track_for_file", { path }),
  getRenderMode: () => invoke<"gpu" | "software">("get_render_mode"),
  setShareLyrics: (choice: boolean | null) => invoke<boolean>("set_share_lyrics", { choice }),
  setPerformanceMode: (mode: string) => invoke<void>("set_performance_mode", { mode }),
  getMachineInfo: () => invoke<{ cores: number; ramMb: number | null; softwareGpu: boolean }>("get_machine_info"),
  deletePlaylistFile: (path: string) => invoke<void>("delete_playlist_file", { path }),

  // Importación de skins .wsz de Winamp.
  importThemeSkin: (path: string) => invoke<Theme>("import_theme_skin", { path }),
  getBuiltinThemes: () => invoke<Theme[]>("get_builtin_themes"),
  installTheme: (path: string, replace = false) => invoke<{ dir: string; manifest: string }>("install_theme", { path, replace }),
  removeInstalledTheme: (dir: string) => invoke<void>("remove_installed_theme", { dir }),

  fetchLyrics: (artist: string, title: string, album: string | null, durationSecs: number | null) =>
    invoke<SyncedLyrics | null>("fetch_lyrics", { artist, title, album, durationSecs }),
  getLyricsStatuses: (paths: string[]) => invoke<Record<string, string>>("get_lyrics_statuses", { paths }),
  getLocalLyrics: (audioPath: string) => invoke<SyncedLyrics | null>("get_local_lyrics", { audioPath }),
  setDeviceBehavior: (onConnect: string, onDisconnect: string, manualDevice: boolean) =>
    invoke<void>("set_device_behavior", { onConnect, onDisconnect, manualDevice }),
  setExternalMediaInfo: (info: Record<string, unknown>) => invoke<void>("set_external_media_info", { info }),
  saveLocalLyrics: (audioPath: string, lrcText: string) => invoke<void>("save_local_lyrics", { audioPath, lrcText }),
  readUserLanguages: () => invoke<{ file: string; text: string }[]>("read_user_languages"),
  writeUserLanguage: (file: string, text: string) => invoke<string>("write_user_language", { file, text }),
  openLanguagesFolder: () => invoke<string>("open_languages_folder"),
  setDefaultPlayer: () => invoke<string>("set_default_player"),
  openLogsFolder: () => invoke<string>("open_logs_folder"),
  revealInFolder: (path: string) => invoke<void>("reveal_in_folder", { path }),
  searchLyrics: (audioPath: string, artist: string | null, title: string | null, album: string | null, durationSecs: number | null) =>
    invoke<SyncedLyrics | null>("search_lyrics", { audioPath, artist, title, album, durationSecs }),
  syncAllLyrics: (online: boolean) => invoke<LyricsSyncProgress>("sync_all_lyrics", { online }),
  cancelLyricsSync: () => invoke<void>("cancel_lyrics_sync"),
  onLyricsSyncProgress: (cb: (p: LyricsSyncProgress) => void) => listen<LyricsSyncProgress>("lyrics-sync-progress", (e) => cb(e.payload)),

  // Ícono personalizado de la app (ventana, bandeja, accesos directos). Sin
  // ruta, vuelve al original. Devuelve un texto con lo que se actualizó.
  // La interfaz ya dibujó la primera pantalla: muestra la ventana y cierra la carga.
  // Responde `true` si la carga se animó dentro de la propia ventana (Linux).
  appReady: () => invoke<void>("app_ready"),
  startupLog: (stage: string) => invoke<void>("startup_log", { stage }),
  logFrontend: (level: "error" | "warn", message: string) => invoke<void>("log_frontend", { level, message }),
  quitApp: () => invoke<void>("quit_app"),
  setCustomIcon: (sourcePath: string | null) => invoke<string>("set_custom_icon", { sourcePath }),
};
