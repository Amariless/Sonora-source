import { api, type SyncedLyrics } from "../lib/invoke";
import { store, getInterpolatedPositionSecs, setKnownPosition, setShuffleEnabled } from "../lib/store";
import { icon } from "../lib/icons";
import {
  getCinemaSettings,
  saveCinemaSettings,
  getLastPresetName,
  saveLastPresetName,
  type CinemaTransportExtraId,
  type CinemaAutoSwitchMode,
} from "../lib/cinema-config";
import { loadLyricsForTrack, buildLyricsDisplayLines, type LyricsDisplayLine } from "../lib/lyrics-loader";
import { showTrackContextMenu } from "./track-context-menu";
import { toggleAppFullscreen, exitAppFullscreen, isAppFullscreen } from "../lib/fullscreen";
import { coverImageSrc } from "../lib/cover-src";
import { driveMelodyDots, type MelodyDotsHandle } from "../lib/melody-dots-viz";

// butterchurn: puerto en WebGL de MilkDrop, con miles de presets libres de
// la comunidad de Winamp/MilkDrop — la alternativa abierta que reemplaza a
// "tomar" los visualizadores cerrados de Poweramp (ver conversación).
import butterchurn from "butterchurn";
// Punto 126 (reporte del usuario): el paquete "butterchurn-presets" trae
// varias colecciones aparte (base ~107, extra ~186, imagen ~151, MilkDrop 1
// ~87, minimal, nonMinimal) — antes solo se usaba "base". Se importan las 6
// por separado (en vez de "all" junto) para poder prender/apagar cada una
// desde la config general del visualizador — ver PACK_SOURCES más abajo y
// visualizer-packs-config.ts.
//
// Bug real (reporte del usuario: "ya no abre el visualizador"): los
// archivos de la RAÍZ del paquete (`butterchurn-presets/base`, etc.) son
// código fuente sin procesar, con un `require(...)` literal por cada
// preset — pensados para que WEBPACK los reprocese, no para importarse tal
// cual. El build de producción (Rollup) no logra convertir todos esos
// `require()` a imports estáticos (los nombres de preset tienen `$`, `+`,
// comillas, etc.) y deja cientos de `require()` sueltos en el bundle final
// — que revientan con "require is not defined" apenas se evalúa el chunk,
// o sea, apenas se intenta abrir el modo cine. Los archivos de `dist/` en
// cambio son el bundle YA armado por el propio webpack del paquete (UMD,
// sin requires sueltos) — son los que hay que usar.
import basePresets from "butterchurn-presets/dist/base";
import extraPresets from "butterchurn-presets/dist/extra";
import imagePresets from "butterchurn-presets/dist/image";
import md1Presets from "butterchurn-presets/dist/md1";
import minimalPresets from "butterchurn-presets/dist/minimal";
import nonMinimalPresets from "butterchurn-presets/dist/nonMinimal";
import {
  getEnabledVisualizerPacks,
  saveEnabledVisualizerPacks,
  ALL_VISUALIZER_PACKS,
  VISUALIZER_PACK_LABELS,
  type VisualizerPackId,
} from "../lib/visualizer-packs-config";

const PACK_SOURCES: Record<Exclude<VisualizerPackId, "custom">, Record<string, unknown>> = {
  base: basePresets,
  extra: extraPresets,
  image: imagePresets,
  md1: md1Presets,
  minimal: minimalPresets,
  nonMinimal: nonMinimalPresets,
};

// Punto 126 (reporte del usuario): visualizadores propios, sumados a mano a
// la carpeta `visualizer_presets` (botón "Abrir carpeta" en la config
// general) — a diferencia de los packs de arriba, esto se lee del disco en
// caliente, así que vive en una variable aparte (no en PACK_SOURCES) que se
// repuebla con `loadCustomPresets()`.
let customPresetsCache: Record<string, unknown> = {};

async function loadCustomPresets(): Promise<void> {
  try {
    const files = await api.listVisualizerPresetFiles();
    const parsed: Record<string, unknown> = {};
    for (const f of files) {
      try {
        parsed[f.name] = JSON.parse(f.json);
      } catch {
        // Archivo suelto que no es un preset de Butterchurn válido — se
        // ignora en vez de tirar abajo el resto de la carpeta.
      }
    }
    customPresetsCache = parsed;
  } catch {
    customPresetsCache = {};
  }
}

function getActivePresets(): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const pack of getEnabledVisualizerPacks()) {
    if (pack === "custom") Object.assign(merged, customPresetsCache);
    else Object.assign(merged, PACK_SOURCES[pack]);
  }
  return merged;
}

// Punto 126 (reporte del usuario, continuación): el <select> nativo del
// modo de auto-cambio se veía ilegible en la app real (WebView2 en Windows
// dibuja el popup de opciones con su propio control nativo, que ignora el
// CSS de la página — ni `color-scheme: dark` lo arregla) — se reemplaza
// por un menú propio (mismo mecanismo que el menú contextual de arriba),
// así queda 100% bajo control del tema de la app.
const AUTOSWITCH_MODE_LABELS: Record<CinemaAutoSwitchMode, string> = {
  manual: "Manual (no cambia solo)",
  time: "Por tiempo",
  track: "Con cada canción",
};

export function createCinemaMode(): { open: () => void; close: () => void } {
  let el: HTMLElement | null = null;
  let audioCtx: AudioContext | null = null;
  let visualizer: ReturnType<typeof butterchurn.createVisualizer> | null = null;
  let rafId = 0;
  let currentLyrics: SyncedLyrics | null = null;
  let lyricsMode: "synced" | "percent" | "none" = "none";
  let lastActiveLyricIdx = -1;
  let lyricsDisplayLines: LyricsDisplayLine[] = [];
  let controlsHidden = false;
  let cinemaUnsubscribe: (() => void) | null = null;
  let latestPcm: Float32Array = new Float32Array();
  let visualizerPollHandle: number | undefined;
  let melodyDots: MelodyDotsHandle | null = null;

  function hideControls() {
    controlsHidden = true;
    el?.classList.add("controls-hidden");
  }
  function showControls() {
    controlsHidden = false;
    el?.classList.remove("controls-hidden");
  }

  let autoHideTimer: number | undefined;
  let autoSwitchTimer: number | undefined;

  function setupAutoSwitch() {
    window.clearInterval(autoSwitchTimer);
    const { autoSwitchMode, autoSwitchIntervalSecs } = getCinemaSettings();
    if (autoSwitchMode === "time" && autoSwitchIntervalSecs > 0) {
      autoSwitchTimer = window.setInterval(() => cyclePreset(1), autoSwitchIntervalSecs * 1000);
    }
  }

  function armAutoHideTimer() {
    showControls();
    window.clearTimeout(autoHideTimer);
    const { autoHideSecs } = getCinemaSettings();
    if (autoHideSecs <= 0) return; // 0 = nunca ocultar
    autoHideTimer = window.setTimeout(hideControls, autoHideSecs * 1000);
  }

  function setupAutoHide() {
    armAutoHideTimer();
    el?.addEventListener("mousemove", () => {
      const { wakeMode } = getCinemaSettings();
      if (wakeMode === "move" || controlsHidden) armAutoHideTimer();
    });
    el?.addEventListener("click", () => {
      const { wakeMode } = getCinemaSettings();
      if (wakeMode === "click" || controlsHidden) armAutoHideTimer();
    });
  }

  // Punto 40: los botones de transporte/controles pueden, además de
  // ocultarse con el auto-hide, quedar siempre semi-transparentes o
  // siempre opacos — se aplica como clase modificadora en el contenedor.
  function applyOpacityMode() {
    if (!el) return;
    const { opacityMode } = getCinemaSettings();
    el.classList.remove("cinema--opacity-semi", "cinema--opacity-opaque");
    if (opacityMode === "semiAlways") el.classList.add("cinema--opacity-semi");
    else if (opacityMode === "opaqueAlways") el.classList.add("cinema--opacity-opaque");
  }

  function applyLyricsFontScale(scale: number) {
    el?.style.setProperty("--cinema-lyrics-scale", String(scale));
  }

  // Punto 15: antes no se podía saber de quién era la canción con el modo
  // cine abierto — se oculta junto con el resto de controles (mismo grupo
  // CSS que .cinema__controls/.cinema__transport).
  function updateNowPlayingLabel() {
    const track = store.get().currentTrack;
    const titleEl = el?.querySelector<HTMLDivElement>("#cinema-np-title");
    const artistEl = el?.querySelector<HTMLDivElement>("#cinema-np-artist");
    if (titleEl) titleEl.textContent = track?.title ?? track?.path.split(/[\\/]/).pop() ?? "";
    if (artistEl) artistEl.textContent = track?.artist ?? "";
    updateCoverStage();
  }

  // Punto 135: "Modo Ahora Suena" — reutiliza el mismo botón de "difuminar/
  // quitar fondo" (viz-visibility) que ya existía: en vez de dejar la
  // pantalla en negro cuando el visualizador se oculta del todo, muestra la
  // portada de la canción actual, grande y centrada, sobre una versión
  // difuminada de sí misma de fondo — como el "ahora suena" de cualquier
  // reproductor moderno.
  function updateCoverStage() {
    const track = store.get().currentTrack;
    const bg = el?.querySelector<HTMLDivElement>("#cinema-cover-bg");
    const art = el?.querySelector<HTMLImageElement>("#cinema-cover-art");
    if (!bg || !art) return;
    art.classList.toggle("is-vinyl", getCinemaSettings().vinylCoverEnabled);
    if (!track?.cover_cache_path) {
      bg.style.backgroundImage = "";
      art.src = "";
      return;
    }
    const src = coverImageSrc(track);
    bg.style.backgroundImage = `url('${src}')`;
    art.src = src;
  }

  function transportExtraButtonHtml(extraId: CinemaTransportExtraId): string {
    if (extraId === "shuffle") {
      return `<button class="cinema__transport-btn" id="cinema-shuffle" title="Aleatorio">${icon("shuffle", 16)}</button>`;
    }
    return `<button class="cinema__transport-btn" id="cinema-repeat" title="Repetir">${icon("repeat", 16)}</button>`;
  }

  function buildDom() {
    const { transportExtras, transportSide } = getCinemaSettings();
    const extrasHtml = transportExtras.map(transportExtraButtonHtml).join("");

    el = document.createElement("div");
    el.className = "cinema";
    el.innerHTML = `
      <div class="cinema__drag-region" data-tauri-drag-region></div>
      <div class="cinema__visualizer">
        <canvas id="cinema-canvas"></canvas>
        <div class="cinema__cover-stage" id="cinema-cover-stage">
          <div class="cinema__cover-stage-bg" id="cinema-cover-bg"></div>
          <img class="cinema__cover-stage-art" id="cinema-cover-art" alt="" />
        </div>
        <div class="cinema__lyrics" id="cinema-lyrics"></div>
      </div>
      <div class="cinema__transport cinema__transport--${transportSide}">
        <div class="cinema__transport-buttons">
          <button class="cinema__transport-btn" id="cinema-prev" title="Anterior">${icon("skipBack", 18)}</button>
          <button class="cinema__transport-btn" id="cinema-play" title="Reproducir/Pausar">${icon("play", 18)}</button>
          <button class="cinema__transport-btn" id="cinema-next" title="Siguiente">${icon("skipForward", 18)}</button>
          ${extrasHtml}
        </div>
        <div class="cinema__transport-seek" id="cinema-seek-bar">
          <div class="cinema__transport-seek-track"></div>
          <div class="cinema__transport-seek-fill" id="cinema-seek-fill"></div>
        </div>
      </div>
      <div class="cinema__now-playing" id="cinema-now-playing">
        <div class="cinema__now-playing-title" id="cinema-np-title"></div>
        <div class="cinema__now-playing-artist" id="cinema-np-artist"></div>
      </div>
      <div class="cinema__controls">
        <button class="cinema__chip" id="preset-list-btn" title="Ver todos los visualizadores">${icon("listVideo", 15)}</button>
        <button class="cinema__chip" id="preset-prev" title="Preset anterior">${icon("chevronLeft", 15)}</button>
        <button class="cinema__chip" id="preset-next" title="Siguiente preset">${icon("chevronRight", 15)}</button>
        <button class="cinema__chip" id="preset-like" title="Me gusta este visualizador">${icon("thumbsUp", 15)}</button>
        <button class="cinema__chip" id="preset-favonly" title="Ciclar solo entre favoritos">${icon("star", 15)}</button>
        <button class="cinema__chip" id="viz-visibility" title="Difuminar / quitar fondo">${icon("eyeOff", 15)}</button>
        <button class="cinema__chip is-active" id="lyrics-toggle" title="Letra">${icon("music", 14)}</button>
        <button class="cinema__chip" id="close-cinema" title="Salir (Esc)">${icon("x", 15)}</button>
      </div>
      <div class="cinema__preset-list" id="preset-list"></div>
    `;
    document.body.appendChild(el);

    const canvas = el.querySelector<HTMLCanvasElement>("#cinema-canvas")!;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    el.querySelector("#cinema-play")!.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelector<HTMLButtonElement>("#btn-play")?.click();
    });
    el.querySelector("#cinema-prev")!.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelector<HTMLButtonElement>("#btn-prev")?.click();
    });
    el.querySelector("#cinema-next")!.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelector<HTMLButtonElement>("#btn-next")?.click();
    });
    el.querySelector<HTMLDivElement>("#cinema-seek-bar")!.addEventListener("click", async (e) => {
      e.stopPropagation();
      const track = store.get().currentTrack;
      if (!track) return;
      const bar = e.currentTarget as HTMLDivElement;
      const rect = bar.getBoundingClientRect();
      const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const newPos = pct * track.duration_secs;
      setKnownPosition(newPos);
      await api.seekTo(newPos);
    });
    el.querySelector("#cinema-shuffle")?.addEventListener("click", (e) => {
      e.stopPropagation();
      setShuffleEnabled(!store.get().shuffleEnabled);
    });
    el.querySelector("#cinema-repeat")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const modes: Array<"off" | "all" | "one"> = ["off", "all", "one"];
      const next = modes[(modes.indexOf(store.get().repeatMode) + 1) % modes.length];
      store.set({ repeatMode: next });
    });

    let lastTrackPathForLyrics = store.get().currentTrack?.path ?? null;
    cinemaUnsubscribe = store.subscribe((s) => {
      const playBtn = el?.querySelector<HTMLButtonElement>("#cinema-play");
      if (playBtn) playBtn.innerHTML = icon(s.isPlaying ? "pause" : "play", 18);
      el?.querySelector<HTMLImageElement>("#cinema-cover-art")?.classList.toggle("is-playing", s.isPlaying);

      const shuffleBtn = el?.querySelector<HTMLButtonElement>("#cinema-shuffle");
      shuffleBtn?.classList.toggle("is-active", s.shuffleEnabled);
      const repeatBtn = el?.querySelector<HTMLButtonElement>("#cinema-repeat");
      if (repeatBtn) {
        repeatBtn.classList.toggle("is-active", s.repeatMode !== "off");
        repeatBtn.innerHTML = icon(s.repeatMode === "one" ? "music" : "repeat", 16);
      }

      const newPath = s.currentTrack?.path ?? null;
      if (newPath !== lastTrackPathForLyrics) {
        lastTrackPathForLyrics = newPath;
        loadLyricsForCurrentTrack();
        updateNowPlayingLabel();
        if (getCinemaSettings().autoSwitchMode === "track") cyclePreset(1);
      }
    });
    const initialPlayBtn = el.querySelector<HTMLButtonElement>("#cinema-play")!;
    initialPlayBtn.innerHTML = icon(store.get().isPlaying ? "pause" : "play", 18);
    updateNowPlayingLabel();
    el.querySelector<HTMLImageElement>("#cinema-cover-art")?.classList.toggle("is-playing", store.get().isPlaying);
    el.querySelector("#cinema-shuffle")?.classList.toggle("is-active", store.get().shuffleEnabled);
    const initialRepeatBtn = el.querySelector<HTMLButtonElement>("#cinema-repeat");
    if (initialRepeatBtn) {
      initialRepeatBtn.classList.toggle("is-active", store.get().repeatMode !== "off");
      initialRepeatBtn.innerHTML = icon(store.get().repeatMode === "one" ? "music" : "repeat", 16);
    }

    el.querySelector("#close-cinema")!.addEventListener("click", close);
    el.querySelector("#preset-next")!.addEventListener("click", () => cyclePreset(1));
    el.querySelector("#preset-prev")!.addEventListener("click", () => cyclePreset(-1));
    el.querySelector("#preset-like")!.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleLikeCurrentPreset();
    });
    el.querySelector("#preset-favonly")!.addEventListener("click", (e) => {
      e.stopPropagation();
      // Punto 6 (reporte del usuario): un solo clic cicla el modo de
      // filtro; 3 clics rápidos saltan directo a la lista negra en vez de
      // seguir ciclando — se espera un instante antes de aplicar el modo
      // normal, por si el clic resulta ser el primero de una tanda de 3.
      favBtnClickCount++;
      if (favBtnClickCount >= 3) {
        window.clearTimeout(favBtnClickTimer);
        favBtnClickCount = 0;
        showingBlacklist = true;
        showingSettings = false;
        if (el?.querySelector<HTMLDivElement>("#preset-list")?.classList.contains("is-visible")) {
          renderPresetListResults(el?.querySelector<HTMLInputElement>("#preset-list-search-input")?.value ?? "");
        }
        return;
      }
      if (favBtnClickCount === 1) {
        window.clearTimeout(favBtnClickTimer);
        favBtnClickTimer = window.setTimeout(() => {
          favBtnClickCount = 0;
          const order: PresetFilterMode[] = ["off", "favOnly", "neutralOnly"];
          presetFilterMode = order[(order.indexOf(presetFilterMode) + 1) % order.length];
          updateFavOnlyButtonUI();
          if (el?.querySelector<HTMLDivElement>("#preset-list")?.classList.contains("is-visible") && !showingBlacklist) {
            renderPresetListResults(el?.querySelector<HTMLInputElement>("#preset-list-search-input")?.value ?? "");
          }
        }, 300);
      }
    });
    el.querySelector("#viz-visibility")!.addEventListener("click", (e) => {
      e.stopPropagation();
      cycleVisualizerVisibility();
    });
    el.querySelector("#preset-list-btn")!.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePresetList();
    });
    el.querySelector("#lyrics-toggle")!.addEventListener("click", toggleLyricsVisibility);
    updateFavOnlyButtonUI();

    applyOpacityMode();
    applyLyricsFontScale(getCinemaSettings().lyricsFontScale);

    // Punto 31: sin botón de "ocultar controles" — se ocultan solos tras
    // un tiempo configurable, y vuelven con clic o con mover el mouse
    // (también configurable cuál de las dos).
    setupAutoHide();
    // Punto 35: auto-cambio de visualizador (manual / por tiempo / por
    // cambio de canción — este último se dispara en el store.subscribe de
    // arriba, cuando cambia el path de la canción actual).
    setupAutoSwitch();
    el.addEventListener(
      "wheel",
      (e) => {
        // Punto 5 (décima ronda), bug real: esto capturaba CUALQUIER
        // scroll dentro del modo cine para mover el volumen — incluido el
        // que pasa arriba del propio menú de presets de visualizador
        // (`.cinema__preset-list`, que tiene su scroll nativo de toda la
        // vida). Con el preventDefault de acá pisando todo, ese scroll
        // nunca le llegaba a la lista. Si el mouse está sobre la lista, se
        // la deja scrollear normal en vez de tocar el volumen.
        if ((e.target as HTMLElement).closest(".cinema__preset-list")) return;
        e.preventDefault();
        if (e.ctrlKey) {
          // Punto 16: Ctrl+Scroll cambia el tamaño de la letra en vez del
          // volumen.
          const { lyricsFontScale } = getCinemaSettings();
          const next = Math.min(1.8, Math.max(0.6, lyricsFontScale + (e.deltaY < 0 ? 0.05 : -0.05)));
          saveCinemaSettings({ lyricsFontScale: next });
          applyLyricsFontScale(next);
          return;
        }
        // Punto 34: scroll en cualquier parte del visualizador controla el volumen.
        const current = store.get().volume;
        const nextVol = Math.min(1, Math.max(0, current + (e.deltaY < 0 ? 0.05 : -0.05)));
        store.set({ volume: nextVol });
        api.setVolume(nextVol);
      },
      { passive: false }
    );

    // Punto 3: doble clic en un espacio vacío del visualizador (no en un
    // botón/control) entra a pantalla completa.
    el.addEventListener("dblclick", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("button, .cinema__preset-list")) return;
      void toggleAppFullscreen().then(syncDragRegionForFullscreen);
    });

    // Punto (pedido del usuario): clic derecho en el visualizador abre el
    // mismo menú contextual que una canción en la biblioteca (editar,
    // añadir a lista, etc.), para la canción que está sonando ahora —
    // mismo criterio ya usado en la barra de reproducción (ver
    // player-bar.ts).
    el.addEventListener("contextmenu", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("button, .cinema__preset-list")) return;
      const current = store.get().currentTrack;
      if (!current) return;
      e.preventDefault();
      e.stopPropagation();
      showTrackContextMenu(e.clientX, e.clientY, { track: current });
    });

    window.addEventListener("keydown", onKeydown);
    window.addEventListener("resize", onResize);
    window.addEventListener("sonora:track-metadata-updated", onMetadataUpdated);
    window.addEventListener("sonora:visualizer-packs-changed", refreshActivePresetKeys);

    setupVisualizer(canvas);
    loadLyricsForCurrentTrack();
    void syncDragRegionForFullscreen();
    // Punto 126 (reporte del usuario): los personalizados de la carpeta se
    // leen de disco (async) — no se puede esperar acá sin volver todo
    // buildDom() async, así que setupVisualizer arranca sin ellos y, en
    // cuanto están listos, se refresca la lista (si el pack "custom" está
    // activo, entran a jugar recién ahí).
    void loadCustomPresets().then(refreshActivePresetKeys);
    tick();
  }

  // Punto 4 (reporte del usuario, con captura de pantalla): la franja
  // invisible de arriba (.cinema__drag-region) sirve para poder mover la
  // ventana en modo cine SIN pantalla completa (no hay barra de título
  // nativa ahí) — pero seguía funcionando también en pantalla completa. Un
  // arrastre sin querer sobre esa franja movía la ventana fuera del
  // rectángulo exacto del monitor que arma native_fullscreen.rs, dejando
  // expuesto lo que hubiera detrás (otra ventana, el escritorio) en el
  // hueco que quedaba — exactamente lo que se veía en la captura. Se saca
  // el atributo que Tauri usa para reconocer la franja como arrastrable
  // mientras esté en pantalla completa nativa, y se vuelve a poner al
  // salir. F11 y el atajo configurable también pasan por acá vía
  // `onResize` (todo cambio de pantalla completa dispara un resize real).
  async function syncDragRegionForFullscreen() {
    const dragRegion = el?.querySelector<HTMLElement>(".cinema__drag-region");
    if (!dragRegion) return;
    const fs = await isAppFullscreen();
    if (fs) dragRegion.removeAttribute("data-tauri-drag-region");
    else dragRegion.setAttribute("data-tauri-drag-region", "");
  }

  let presetKeys: string[] = [];
  let presetIndex = 0;
  // Punto 6 (reporte del usuario): el botón de "estrella" ahora cicla entre
  // 3 modos con un solo clic — "off" (todos, salvo lista negra), "favOnly"
  // (solo favoritos) y "neutralOnly" (solo los que NO son favoritos NI
  // están en la lista negra — para explorar lo que todavía no calificaste).
  // Triple clic rápido (mismo mecanismo que un doble clic del navegador,
  // pero contando 3) salta directo a la vista de lista negra.
  type PresetFilterMode = "off" | "favOnly" | "neutralOnly";
  let presetFilterMode: PresetFilterMode = "off";
  let favBtnClickCount = 0;
  let favBtnClickTimer: number | undefined;
  // Punto 6 (reporte del usuario): la lista de visualizadores puede ponerse
  // en modo "gestionar lista negra" — mientras está prendido, la lista
  // muestra SOLO los ocultos (con un botón para sacarlos de ahí) en vez de
  // los visualizadores normales.
  let showingBlacklist = false;
  // Punto 126 (reporte del usuario): botón junto al buscador que entra a la
  // config general del visualizador (colecciones activas, auto-cambio,
  // resumen de favoritos/lista negra) — reemplaza ese tramo de la lista en
  // vez de abrir un panel aparte.
  let showingSettings = false;
  let visualizerVisibility: "normal" | "blurred" | "hidden" = "normal";

  const LIKED_PRESETS_KEY = "sonora:likedPresets";
  function getLikedPresets(): Set<string> {
    try {
      return new Set(JSON.parse(localStorage.getItem(LIKED_PRESETS_KEY) ?? "[]"));
    } catch {
      return new Set();
    }
  }
  function saveLikedPresets(set: Set<string>) {
    localStorage.setItem(LIKED_PRESETS_KEY, JSON.stringify([...set]));
  }

  // Punto 6 (reporte del usuario): visualizadores que el usuario no quiere
  // volver a ver — ni al ciclar con las flechas/auto-cambio, ni al azar, ni
  // en la lista normal de todos. Se sacan por completo salvo que se entre
  // al modo "ver lista negra" (botón al fondo del panel) para restaurarlos.
  const BLACKLISTED_PRESETS_KEY = "sonora:blacklistedPresets";
  function getBlacklistedPresets(): Set<string> {
    try {
      return new Set(JSON.parse(localStorage.getItem(BLACKLISTED_PRESETS_KEY) ?? "[]"));
    } catch {
      return new Set();
    }
  }
  function saveBlacklistedPresets(set: Set<string>) {
    localStorage.setItem(BLACKLISTED_PRESETS_KEY, JSON.stringify([...set]));
  }
  function blacklistPreset(name: string) {
    const blacklisted = getBlacklistedPresets();
    blacklisted.add(name);
    saveBlacklistedPresets(blacklisted);
    // Si el que se está viendo ahora mismo quedó oculto, hay que salir de
    // él ya mismo — no tiene sentido "ocultarlo" y dejarlo sonando.
    if (presetKeys[presetIndex] === name) cyclePreset(1);
  }
  function unblacklistPreset(name: string) {
    const blacklisted = getBlacklistedPresets();
    blacklisted.delete(name);
    saveBlacklistedPresets(blacklisted);
  }

  function updatePresetNameUI() {
    const listBtn = el?.querySelector<HTMLButtonElement>("#preset-list-btn");
    const likeBtn = el?.querySelector<HTMLButtonElement>("#preset-like");
    if (!listBtn || presetKeys.length === 0) return;
    const name = presetKeys[presetIndex];
    listBtn.title = `Visualizador actual: ${name} (ver todos)`;
    const liked = getLikedPresets().has(name);
    likeBtn?.classList.toggle("is-active", liked);
  }

  function toggleLikeCurrentPreset() {
    if (presetKeys.length === 0) return;
    const name = presetKeys[presetIndex];
    const liked = getLikedPresets();
    if (liked.has(name)) liked.delete(name);
    else liked.add(name);
    saveLikedPresets(liked);
    updatePresetNameUI();
  }

  // Punto 6 (reporte del usuario): refleja el modo de filtro actual en el
  // ícono/título del botón — 3 estados distintos, para que se note de un
  // vistazo cuál está activo sin tener que abrir la lista.
  function updateFavOnlyButtonUI() {
    const btn = el?.querySelector<HTMLButtonElement>("#preset-favonly");
    if (!btn) return;
    btn.classList.toggle("is-active", presetFilterMode !== "off");
    const iconByMode = { off: "star", favOnly: "star", neutralOnly: "starOff" } as const;
    const titleByMode = {
      off: "Ciclar entre todos (clic para ver solo favoritos)",
      favOnly: "Ciclando solo favoritos (clic para ver solo sin marcar)",
      neutralOnly: "Ciclando solo sin marcar — ni favoritos ni ocultos (clic para quitar el filtro)",
    } as const;
    btn.innerHTML = icon(iconByMode[presetFilterMode], 15);
    btn.title = titleByMode[presetFilterMode] + " — triple clic: ver lista negra";
  }

  // Difuminar o quitar por completo el fondo del visualizador, para cuando
  // se quiere que solo quede la letra (o nada) en pantalla.
  function cycleVisualizerVisibility() {
    const canvas = el?.querySelector<HTMLCanvasElement>("#cinema-canvas");
    const btn = el?.querySelector<HTMLButtonElement>("#viz-visibility");
    const coverStage = el?.querySelector<HTMLDivElement>("#cinema-cover-stage");
    if (!canvas) return;
    const order: typeof visualizerVisibility[] = ["normal", "blurred", "hidden"];
    visualizerVisibility = order[(order.indexOf(visualizerVisibility) + 1) % order.length];
    canvas.classList.toggle("is-blurred", visualizerVisibility === "blurred");
    canvas.classList.toggle("is-hidden-viz", visualizerVisibility === "hidden");
    // Punto 135: "Modo Ahora Suena" — con el fondo del todo oculto, mostrar
    // la portada de la canción en vez de dejar la pantalla en negro.
    coverStage?.classList.toggle("is-visible", visualizerVisibility === "hidden");
    if (visualizerVisibility === "hidden") updateCoverStage();
    // Punto 52: el ícono refleja el estado actual en vez de quedarse
    // siempre igual, para que se note de un vistazo qué modo está activo.
    if (btn) {
      const iconByState = { normal: "eye", blurred: "eyeDashed", hidden: "eyeClosed" } as const;
      const titleByState = {
        normal: "Fondo visible (clic para difuminar)",
        blurred: "Fondo difuminado (clic para ocultar)",
        hidden: "Fondo oculto (clic para mostrar)",
      } as const;
      btn.innerHTML = icon(iconByState[visualizerVisibility], 15);
      btn.title = titleByState[visualizerVisibility];
    }
  }

  // Punto 6 (ronda H): el clic afuera de la lista nunca la cerraba (nada
  // escuchaba clics fuera de ella) — se agrega acá, en fase de captura para
  // no depender de que ningún otro handler haga/no haga stopPropagation.
  function onDocClickClosePresetList(e: MouseEvent) {
    const list = el?.querySelector<HTMLDivElement>("#preset-list");
    if (!list) return;
    // Bug real (reporte del usuario: "el botón para cerrar la lista no la
    // cierra"): el botón tiene un <svg> adentro (el ícono) — un clic real
    // casi siempre aterriza en ESE hijo, no en el <button> mismo, así que
    // chequear contra el botón puntual daba false y esto trataba el clic
    // como "de afuera", cerrando la lista acá mismo un instante antes de
    // que el propio handler del botón (más abajo, fase bubble) la volviera
    // a abrir — el resultado neto era que nunca se veía cerrar.
    //
    // Además (reporte del usuario: el filtro de favoritos/triple clic no
    // hacía nada con la lista abierta): el botón de estrella vive en
    // `.cinema__controls`, AFUERA de `#preset-list` — cualquier clic ahí
    // (pensado para afectar a la lista YA abierta, en caliente) se
    // consideraba "de afuera" y la cerraba antes de que el ciclo de
    // filtro/triple-clic pudiera aplicarse. Se excluye TODA la barra de
    // controles, no solo el botón de abrir/cerrar — son controles
    // pensados para usarse con la lista abierta.
    if (list.contains(e.target as Node) || (e.target as HTMLElement).closest?.(".cinema__controls")) return;
    closePresetList();
  }

  function closePresetList() {
    el?.querySelector<HTMLDivElement>("#preset-list")?.classList.remove("is-visible");
    document.removeEventListener("click", onDocClickClosePresetList, { capture: true });
    closePresetContextMenu();
  }

  function renderPresetListResults(searchTerm: string, scrollToActive = false) {
    const list = el?.querySelector<HTMLDivElement>("#preset-list");
    const results = list?.querySelector<HTMLDivElement>("#preset-list-results");
    const footerBtn = list?.querySelector<HTMLButtonElement>("#preset-list-blacklist-btn");
    if (!list || !results) return;
    const liked = getLikedPresets();
    const blacklisted = getBlacklistedPresets();

    if (footerBtn) {
      footerBtn.innerHTML = showingBlacklist
        ? `${icon("chevronLeft", 13)} Volver a la lista`
        : `${icon("eyeOff", 13)} Lista negra (${blacklisted.size})`;
      footerBtn.classList.toggle("is-active", showingBlacklist);
      footerBtn.disabled = !showingBlacklist && blacklisted.size === 0;
    }

    // Punto 6 (reporte del usuario): en modo normal, los ocultos ni
    // aparecen — para eso está el botón del fondo, que muestra SOLO esos
    // (con la opción de sacarlos de la lista negra uno por uno).
    let visibleNames = showingBlacklist ? presetKeys.filter((name) => blacklisted.has(name)) : presetKeys.filter((name) => !blacklisted.has(name));
    // Punto 53: el filtro "ciclar solo entre favoritos" solo afectaba a
    // las flechas siguiente/anterior — la lista completa seguía mostrando
    // TODOS los presets, favoritos y no favoritos mezclados. Ahora, con el
    // filtro activo, la lista también se limita a los favoritos.
    if (!showingBlacklist && presetFilterMode === "favOnly" && liked.size > 0) {
      visibleNames = visibleNames.filter((name) => liked.has(name));
    } else if (!showingBlacklist && presetFilterMode === "neutralOnly") {
      // Punto 6 (reporte del usuario): "sin filtro" en el sentido de no
      // estar marcado ni de favorito ni de oculto — los ocultos ya están
      // afuera por el filtro de arriba, acá solo hace falta sacar además
      // los que sí son favoritos.
      visibleNames = visibleNames.filter((name) => !liked.has(name));
    }
    // Punto 6 (ronda H): con miles de presets disponibles, encontrar uno
    // puntual a pura vista/scroll era poco práctico — buscador simple por
    // nombre.
    const term = searchTerm.trim().toLowerCase();
    if (term) visibleNames = visibleNames.filter((name) => name.toLowerCase().includes(term));

    results.innerHTML =
      visibleNames.length === 0
        ? `<div class="cinema__preset-list-empty">${showingBlacklist ? "No hay visualizadores ocultos." : "Sin resultados."}</div>`
        : visibleNames
            .map((name) => {
              const i = presetKeys.indexOf(name);
              return `
              <button class="cinema__preset-list-item${i === presetIndex ? " is-active" : ""}" data-index="${i}" data-name="${name.replace(/"/g, "&quot;")}" title="${
                showingBlacklist ? "Clic para sacar de la lista negra" : "Clic derecho para ocultar"
              }">
                <span>${showingBlacklist ? icon("x", 12) : liked.has(name) ? icon("thumbsUp", 12) : ""}</span>
                <span>${name}</span>
              </button>`;
            })
            .join("");
    results.querySelectorAll<HTMLButtonElement>(".cinema__preset-list-item").forEach((itemBtn) => {
      const name = itemBtn.dataset.name!;
      if (showingBlacklist) {
        // Punto 6: en modo lista negra, el clic normal SACA de la lista
        // negra en vez de reproducir el preset — es la única acción que
        // tiene sentido acá.
        itemBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          unblacklistPreset(name);
          renderPresetListResults(searchTerm, false);
        });
        return;
      }
      itemBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        presetIndex = Number(itemBtn.dataset.index);
        const presets = getActivePresets();
        visualizer?.loadPreset(presets[presetKeys[presetIndex]], 1.0);
        saveLastPresetName(presetKeys[presetIndex]);
        updatePresetNameUI();
        closePresetList();
      });
      // Punto 6 (continuación, reporte del usuario): clic derecho ya NO
      // manda directo a la lista negra — abre un menú chico con las
      // acciones relevantes (favorito, ocultar), igual que el resto de
      // los menús contextuales de la app.
      itemBtn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openPresetContextMenu(name, e.clientX, e.clientY, () => renderPresetListResults(searchTerm, false));
      });
    });

    // Punto 5 (reporte del usuario): al abrir la lista, que el scroll ya
    // esté puesto en el visualizador que está sonando ahora, en vez de
    // arrancar siempre desde arriba del todo y obligar a buscarlo a mano.
    if (scrollToActive) {
      results.querySelector<HTMLButtonElement>(".cinema__preset-list-item.is-active")?.scrollIntoView({ block: "center" });
    }
  }

  // Punto 6 (continuación, reporte del usuario): menú contextual chico con
  // las acciones relevantes de un visualizador puntual — antes el clic
  // derecho ocultaba directo, sin dar opción a elegir. `onChanged` deja
  // que quien lo abrió (la lista normal, la vista de lista negra) se
  // refresque a sí misma después de una acción, sin que este menú necesite
  // saber en qué modo está la lista de atrás.
  function closePresetContextMenu() {
    document.querySelector<HTMLDivElement>("#preset-context-menu")?.remove();
    document.removeEventListener("click", closePresetContextMenu, { capture: true });
  }
  function openPresetContextMenu(name: string, x: number, y: number, onChanged: () => void) {
    closePresetContextMenu();
    closeAutoSwitchModeMenu();
    const liked = getLikedPresets().has(name);
    const blacklisted = getBlacklistedPresets().has(name);
    const menu = document.createElement("div");
    menu.id = "preset-context-menu";
    menu.className = "cinema__preset-context-menu";
    menu.innerHTML = `
      <div class="cinema__preset-context-menu-title">${name}</div>
      <button type="button" data-act="like">${icon("thumbsUp", 13)} ${liked ? "Quitar de favoritos" : "Marcar como favorito"}</button>
      <button type="button" data-act="blacklist">${icon("eyeOff", 13)} ${blacklisted ? "Sacar de la lista negra" : "Ocultar (lista negra)"}</button>
    `;
    menu.addEventListener("click", (e) => e.stopPropagation());
    menu.querySelector('[data-act="like"]')!.addEventListener("click", () => {
      const likedSet = getLikedPresets();
      if (likedSet.has(name)) likedSet.delete(name);
      else likedSet.add(name);
      saveLikedPresets(likedSet);
      updatePresetNameUI();
      closePresetContextMenu();
      onChanged();
    });
    menu.querySelector('[data-act="blacklist"]')!.addEventListener("click", () => {
      if (blacklisted) unblacklistPreset(name);
      else blacklistPreset(name);
      closePresetContextMenu();
      onChanged();
    });
    // Bug real (reporte del usuario: "el clic derecho ya no funciona"): iba
    // como hijo de `#preset-list`, que tiene `backdrop-filter` — eso crea un
    // nuevo "containing block" para los descendientes `position: fixed`
    // (misma familia de gotcha que `transform`/`filter`/`will-change`), así
    // que el `left`/`top` de acá abajo (calculados en coordenadas de
    // PANTALLA, vía `x`/`y` que vienen de `e.clientX/clientY`) se aplicaban
    // relativos a la ESQUINA DE LA LISTA en vez de a la ventana — el menú
    // terminaba renderizado bien lejos de donde se hizo clic, muchas veces
    // fuera de donde el usuario podía verlo/notarlo. Colgarlo de
    // `document.body` (sin backdrop-filter/transform de por medio) hace que
    // el `position: fixed` sea de verdad relativo a la ventana, como se
    // esperaba.
    document.body.appendChild(menu);
    // Se posiciona después de armarlo (para conocer su tamaño real) y se
    // recorta para no salirse de la pantalla si el clic fue cerca del borde.
    const menuRect = menu.getBoundingClientRect();
    const left = Math.min(x, window.innerWidth - menuRect.width - 8);
    const top = Math.min(y, window.innerHeight - menuRect.height - 8);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
    document.addEventListener("click", closePresetContextMenu, { capture: true });
  }

  // Punto 6 (reporte del usuario, continuación): el <select> nativo del
  // modo de auto-cambio quedaba con fondo blanco y texto negro/blanco
  // ilegible en la app real (WebView2 dibuja el popup con un control nativo
  // de Windows que ignora el CSS de la página, incluso `color-scheme`) —
  // reemplazado por este menú propio, mismo mecanismo que el de arriba.
  function closeAutoSwitchModeMenu() {
    document.querySelector<HTMLDivElement>("#preset-autoswitch-mode-menu")?.remove();
    document.removeEventListener("click", closeAutoSwitchModeMenu, { capture: true });
  }
  function openAutoSwitchModeMenu(anchor: HTMLElement) {
    closeAutoSwitchModeMenu();
    closePresetContextMenu();
    const current = getCinemaSettings().autoSwitchMode;
    const menu = document.createElement("div");
    menu.id = "preset-autoswitch-mode-menu";
    menu.className = "cinema__preset-context-menu";
    menu.innerHTML = (Object.keys(AUTOSWITCH_MODE_LABELS) as CinemaAutoSwitchMode[])
      .map(
        (value) =>
          `<button type="button" data-value="${value}">${value === current ? icon("check", 13) : ""} ${AUTOSWITCH_MODE_LABELS[value]}</button>`
      )
      .join("");
    menu.addEventListener("click", (e) => e.stopPropagation());
    menu.querySelectorAll<HTMLButtonElement>("button[data-value]").forEach((optBtn) => {
      optBtn.addEventListener("click", () => {
        const mode = optBtn.dataset.value as CinemaAutoSwitchMode;
        saveCinemaSettings({ autoSwitchMode: mode });
        setupAutoSwitch();
        closeAutoSwitchModeMenu();
        renderPresetSettingsView();
      });
    });
    document.body.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.min(rect.left, window.innerWidth - menuRect.width - 8);
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${rect.bottom + 4}px`;
    document.addEventListener("click", closeAutoSwitchModeMenu, { capture: true });
  }

  // Punto 126 (reporte del usuario): config general del visualizador —
  // reemplaza el tramo de resultados de la lista (mismo lugar, mismo
  // panel) con las colecciones activas, el auto-cambio (movido acá desde
  // Configuración → Modo cine, redundante tenerlo en las dos partes) y un
  // resumen de favoritos/lista negra.
  function renderPresetSettingsView() {
    const list = el?.querySelector<HTMLDivElement>("#preset-list");
    const results = list?.querySelector<HTMLDivElement>("#preset-list-results");
    const footerBtn = list?.querySelector<HTMLButtonElement>("#preset-list-blacklist-btn");
    if (!list || !results) return;

    if (footerBtn) {
      footerBtn.innerHTML = `${icon("chevronLeft", 13)} Volver a la lista`;
      footerBtn.classList.add("is-active");
      footerBtn.disabled = false;
    }

    const enabledPacks = new Set(getEnabledVisualizerPacks());
    const liked = getLikedPresets();
    const blacklisted = getBlacklistedPresets();
    const cinemaS = getCinemaSettings();

    results.innerHTML = `
      <div class="cinema__preset-settings">
        <div class="cinema__preset-settings-title">Colecciones</div>
        <div class="cinema__preset-settings-hint">Qué tandas de visualizadores están disponibles para ciclar.</div>
        ${ALL_VISUALIZER_PACKS.map((pack) => {
          const count = pack === "custom" ? Object.keys(customPresetsCache).length : Object.keys(PACK_SOURCES[pack]).length;
          return `
          <label class="cinema__preset-settings-row">
            <input type="checkbox" data-pack="${pack}" ${enabledPacks.has(pack) ? "checked" : ""} />
            <span>${VISUALIZER_PACK_LABELS[pack]}</span>
            <span class="cinema__preset-settings-count">${count}</span>
          </label>`;
        }).join("")}
        <button type="button" class="cinema__preset-settings-link" id="preset-settings-open-folder">
          ${icon("folderOpen", 13)} Abrir carpeta de visualizadores personalizados
        </button>

        <div class="cinema__preset-settings-title">Auto-cambio de visualizador</div>
        <button type="button" class="cinema__preset-settings-select-btn" id="preset-settings-autoswitch-mode-btn">
          <span>${AUTOSWITCH_MODE_LABELS[cinemaS.autoSwitchMode]}</span>
          ${icon("chevronDown", 12)}
        </button>
        <div class="cinema__preset-settings-row" id="preset-settings-autoswitch-interval-wrap" style="${cinemaS.autoSwitchMode === "time" ? "" : "display:none;"}">
          <input type="number" id="preset-settings-autoswitch-interval" min="5" max="600" step="5" value="${cinemaS.autoSwitchIntervalSecs}" />
          <span>segundos entre cambios</span>
        </div>
        <label class="cinema__preset-settings-row">
          <input type="checkbox" id="preset-settings-autoswitch-random" ${cinemaS.autoSwitchRandom ? "checked" : ""} />
          <span>Reproducción aleatoria</span>
        </label>
        <div class="cinema__preset-settings-hint">Aplica también a las flechas de siguiente/anterior visualizador — apagado, van en el orden fijo de la lista; prendido, saltan a uno al azar cada vez.</div>

        <div class="cinema__preset-settings-title">Resumen</div>
        <div class="cinema__preset-settings-stats">
          <span>${presetKeys.length} activos</span>
          <span>${liked.size} favoritos</span>
          <span>${blacklisted.size} en lista negra</span>
        </div>

        <div class="cinema__preset-settings-hint">Para sumar más: bajá los .json ya convertidos de la colección de abajo (miles, gratis) y ponelos en la carpeta de personalizados (botón de arriba).</div>
        <a class="cinema__preset-settings-link" href="https://github.com/ansorre/tens-of-thousands-milkdrop-presets-for-butterchurn" target="_blank" rel="noopener noreferrer">
          ${icon("externalLink", 13)} Miles de presets ya convertidos (.json)
        </a>
      </div>
    `;

    results.querySelectorAll<HTMLInputElement>("[data-pack]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const current = new Set(getEnabledVisualizerPacks());
        const pack = cb.dataset.pack as VisualizerPackId;
        if (cb.checked) current.add(pack);
        else current.delete(pack);
        // Al menos una colección tiene que quedar prendida — sin ninguna
        // no habría ningún preset para mostrar.
        if (current.size === 0) {
          cb.checked = true;
          return;
        }
        saveEnabledVisualizerPacks([...current]);
        renderPresetSettingsView();
      });
    });

    // Punto 126 (reporte del usuario): abre la carpeta donde se pueden
    // sumar presets propios (ya convertidos al formato de Butterchurn) con
    // el explorador de archivos, para que el usuario los suelte ahí a
    // mano. No hace falta refrescar nada acá — recién sirven cuando el
    // usuario vuelve a este panel (se releen del disco al abrirlo).
    results.querySelector<HTMLButtonElement>("#preset-settings-open-folder")!.addEventListener("click", () => {
      void api.openVisualizerPresetsFolder();
    });

    const modeBtn = results.querySelector<HTMLButtonElement>("#preset-settings-autoswitch-mode-btn")!;
    const intervalWrap = results.querySelector<HTMLDivElement>("#preset-settings-autoswitch-interval-wrap")!;
    const intervalInput = results.querySelector<HTMLInputElement>("#preset-settings-autoswitch-interval")!;
    const randomCheckbox = results.querySelector<HTMLInputElement>("#preset-settings-autoswitch-random")!;
    modeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openAutoSwitchModeMenu(modeBtn);
    });
    intervalInput.addEventListener("change", () => {
      saveCinemaSettings({ autoSwitchIntervalSecs: Math.max(5, Number(intervalInput.value) || 30) });
      setupAutoSwitch();
    });
    randomCheckbox.addEventListener("change", () => {
      saveCinemaSettings({ autoSwitchRandom: randomCheckbox.checked });
    });
  }

  // Clic en el ícono de lista abre todos los visualizadores disponibles
  // (marcando los que tienen 👍), para saltar directo a cualquiera.
  function togglePresetList() {
    const list = el?.querySelector<HTMLDivElement>("#preset-list");
    const btn = el?.querySelector<HTMLButtonElement>("#preset-list-btn");
    if (!list || !btn) return;
    if (list.classList.contains("is-visible")) {
      closePresetList();
      return;
    }
    list.classList.add("is-visible");

    // Punto 49: el panel se anclaba al borde derecho de todo el contenedor
    // de controles, muy lejos del botón real (que es el primero, más a la
    // izquierda, de esa fila) — ahora se posiciona en base a la posición
    // real del botón en pantalla, abriendo hacia la izquierda de este.
    const rect = btn.getBoundingClientRect();
    list.style.top = `${rect.bottom + 8}px`;
    list.style.right = `${window.innerWidth - rect.right}px`;
    list.style.left = "auto";

    showingBlacklist = false;
    showingSettings = false;
    list.innerHTML = `
      <div class="cinema__preset-list-search">
        ${icon("search", 14)}
        <input id="preset-list-search-input" placeholder="Buscar visualizador..." autocomplete="off" />
        <button class="cinema__preset-list-settings-btn" id="preset-list-settings-btn" title="Configuración general del visualizador">${icon("settings", 14)}</button>
      </div>
      <div class="cinema__preset-list-results" id="preset-list-results"></div>
      <button class="cinema__preset-list-blacklist-btn" id="preset-list-blacklist-btn"></button>
    `;
    renderPresetListResults("", true);
    const searchInput = list.querySelector<HTMLInputElement>("#preset-list-search-input")!;
    searchInput.addEventListener("click", (e) => e.stopPropagation());
    searchInput.addEventListener("input", () => {
      // Mientras se ve la config general, el buscador no filtra nada ahí —
      // ignorar lo que se escriba hasta volver a la lista normal.
      if (showingSettings) return;
      renderPresetListResults(searchInput.value);
    });
    searchInput.focus();
    list.querySelector<HTMLButtonElement>("#preset-list-blacklist-btn")!.addEventListener("click", (e) => {
      e.stopPropagation();
      if (showingSettings) {
        showingSettings = false;
        renderPresetListResults(searchInput.value);
        return;
      }
      showingBlacklist = !showingBlacklist;
      renderPresetListResults(searchInput.value);
    });
    list.querySelector<HTMLButtonElement>("#preset-list-settings-btn")!.addEventListener("click", async (e) => {
      e.stopPropagation();
      showingSettings = true;
      showingBlacklist = false;
      // Punto 126 (reporte del usuario): se re-lee la carpeta de
      // personalizados cada vez que se entra acá, para que el conteo (y la
      // lista, si el pack está activo) reflejen lo que el usuario haya
      // soltado en el explorador mientras tanto.
      await loadCustomPresets();
      refreshActivePresetKeys();
      renderPresetSettingsView();
    });

    document.addEventListener("click", onDocClickClosePresetList, { capture: true });
  }

  function setupVisualizer(canvas: HTMLCanvasElement) {
    audioCtx = new AudioContext();
    visualizer = butterchurn.createVisualizer(audioCtx, canvas, {
      width: canvas.width,
      height: canvas.height,
    });

    // Alimentamos el visualizador con el audio REAL que suena (viene del
    // motor de Rust/cpal, no del contexto de audio del navegador). Como el
    // ida y vuelta de IPC es demasiado lento para llamarlo desde el
    // callback de audio en tiempo real, se hace en dos partes:
    //  1) Se sondea `get_visualizer_samples` a cada frame (rAF, ~60/s) y se
    //     guarda en `latestPcm` (buffer local, sin bloquear nada).
    //  2) Un ScriptProcessorNode (simple y suficiente para esto; la API
    //     moderna sería un AudioWorklet, pero requeriría un módulo aparte)
    //     escribe ese buffer en su salida en cada `onaudioprocess` — con
    //     ganancia 0 antes de destino, para no duplicar el sonido (el
    //     audio real ya suena vía cpal), solo para que Butterchurn tenga
    //     una señal de verdad de la cual sacar su análisis de frecuencia.
    const bufferSize = 2048;
    const processor = audioCtx.createScriptProcessor(bufferSize, 1, 1);
    let readPos = 0;
    processor.onaudioprocess = (e) => {
      const out = e.outputBuffer.getChannelData(0);
      const src = latestPcm;
      if (src.length === 0) {
        out.fill(0);
        return;
      }
      for (let i = 0; i < out.length; i++) {
        out[i] = src[readPos % src.length];
        readPos++;
      }
    };
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    processor.connect(silentGain).connect(audioCtx.destination);
    visualizer.connectAudio(processor);

    visualizerPollHandle = window.setInterval(async () => {
      try {
        const samples = await api.getVisualizerSamples();
        if (samples.length > 0) latestPcm = new Float32Array(samples);
      } catch {
        /* sin reproducción activa todavía */
      }
    }, 16);

    const presets = getActivePresets();
    presetKeys = Object.keys(presets);
    // Punto 42/7: recordar el último visualizador usado en vez de siempre
    // caer en uno al azar — quedó fijo (siempre activo), sin toggle.
    // Punto 6 (reporte del usuario): si ese último quedó en la lista negra
    // mientras tanto (o el random cae justo ahí), no arrancar en uno oculto.
    const blacklisted = getBlacklistedPresets();
    const lastName = getLastPresetName();
    const lastIdx = lastName && !blacklisted.has(lastName) ? presetKeys.indexOf(lastName) : -1;
    if (lastIdx >= 0) {
      presetIndex = lastIdx;
    } else {
      const available = presetKeys.filter((k) => !blacklisted.has(k));
      const pick = available.length > 0 ? available[Math.floor(Math.random() * available.length)] : presetKeys[0];
      presetIndex = presetKeys.indexOf(pick);
    }
    // Guardar acá también (no solo en cyclePreset/preset-list): si nunca
    // se guarda la elección inicial, la primera apertura de cada sesión
    // sigue cayendo en random para siempre, porque nunca hay nada guardado
    // todavía.
    saveLastPresetName(presetKeys[presetIndex]);
    visualizer.loadPreset(presets[presetKeys[presetIndex]], 0.0);
    updatePresetNameUI();
  }

  function cyclePreset(dir: number) {
    if (!visualizer || presetKeys.length === 0) return;
    const liked = getLikedPresets();
    const blacklisted = getBlacklistedPresets();
    // Punto 6 (reporte del usuario): ciclar (flechas, auto-cambio, botones
    // siguiente/anterior) nunca debe caer en un visualizador oculto.
    const notBlacklisted = presetKeys.filter((k) => !blacklisted.has(k));
    const pool =
      presetFilterMode === "favOnly" && liked.size > 0
        ? notBlacklisted.filter((k) => liked.has(k))
        : presetFilterMode === "neutralOnly"
          ? notBlacklisted.filter((k) => !liked.has(k))
          : notBlacklisted;
    if (pool.length === 0) return;

    const currentName = presetKeys[presetIndex];
    let nextName: string;
    if (getCinemaSettings().autoSwitchRandom && pool.length > 1) {
      // Punto 126 (reporte del usuario): "reproducción aleatoria" — en vez
      // del orden fijo de la lista, salta a uno al azar (nunca repite el
      // que ya está sonando). Aplica a flechas, auto-cambio y cambio de
      // canción por igual: todo pasa por acá.
      let randIdx = Math.floor(Math.random() * pool.length);
      if (pool[randIdx] === currentName) randIdx = (randIdx + 1) % pool.length;
      nextName = pool[randIdx];
    } else {
      let poolIdx = pool.indexOf(currentName);
      poolIdx = (poolIdx + dir + pool.length) % pool.length;
      nextName = pool[poolIdx];
    }
    presetIndex = presetKeys.indexOf(nextName);
    saveLastPresetName(nextName);

    const presets = getActivePresets();
    visualizer.loadPreset(presets[presetKeys[presetIndex]], 1.5);
    updatePresetNameUI();
  }

  // Punto 126 (reporte del usuario): al prender/apagar una colección desde
  // la config general del visualizador, la lista de presets disponibles
  // cambia en caliente — si el que está sonando ahora quedó afuera (su
  // colección se apagó), hay que saltar a otro válido en vez de seguir
  // mostrando un preset que ya no existe en el set activo.
  function refreshActivePresetKeys() {
    const currentName = presetKeys[presetIndex];
    presetKeys = Object.keys(getActivePresets());
    const keptIdx = presetKeys.indexOf(currentName);
    if (keptIdx >= 0) {
      presetIndex = keptIdx;
    } else if (presetKeys.length > 0) {
      presetIndex = 0;
      const presets = getActivePresets();
      visualizer?.loadPreset(presets[presetKeys[0]], 1.0);
      saveLastPresetName(presetKeys[0]);
    } else {
      presetIndex = 0;
    }
    updatePresetNameUI();
  }

  function tick() {
    if (!visualizer) return;
    visualizer.render();
    updateLyrics();
    updateCinemaSeekBar();
    rafId = requestAnimationFrame(tick);
  }

  function updateCinemaSeekBar() {
    const fill = el?.querySelector<HTMLDivElement>("#cinema-seek-fill");
    const track = store.get().currentTrack;
    if (!fill || !track || track.duration_secs <= 0) return;
    const pct = Math.min(1, Math.max(0, getInterpolatedPositionSecs() / track.duration_secs));
    fill.style.width = `${pct * 100}%`;
  }

  async function loadLyricsForCurrentTrack() {
    const track = store.get().currentTrack;
    const trackPathAtStart = track?.path ?? null;
    currentLyrics = null;
    lyricsMode = "none";
    lastActiveLyricIdx = -1;
    // Limpiar de inmediato: si no hacemos esto acá y la búsqueda de abajo
    // tarda o falla (sobre todo la de LRCLIB, que depende de internet), la
    // letra de la canción anterior se quedaba pegada en pantalla hasta que
    // la nueva búsqueda tuviera éxito — o para siempre, si fallaba en
    // silencio (punto 39).
    renderLyricsPlaceholder(track ? `<div class="loading-spinner"></div>` : "Sin letra disponible");
    if (!track) return;

    // Punto 1: loadLyricsForTrack cachea por ruta y dedupea pedidos en
    // vuelo — si el panel lateral (siempre montado) ya está buscando esta
    // misma canción, acá se reusa esa misma búsqueda en vez de disparar
    // una segunda a LRCLIB en paralelo.
    const result = await loadLyricsForTrack(track);
    // La canción pudo cambiar de nuevo mientras esperábamos la respuesta.
    if (store.get().currentTrack?.path !== trackPathAtStart) return;
    currentLyrics = result.lyrics;
    lyricsMode = result.mode;
    if (currentLyrics && lyricsMode === "synced") {
      setupLyricsDom();
    } else if (currentLyrics && lyricsMode === "percent") {
      // El fallback por % se dibuja solo en updateLyrics; acá solo hace
      // falta que deje de mostrar el estado de "buscando".
      const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
      if (container) container.innerHTML = "";
    } else {
      renderLyricsPlaceholder("Sin letra disponible");
    }
  }

  function renderLyricsPlaceholder(message: string) {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    if (container) container.innerHTML = `<div class="cinema__lyric-line">${message}</div>`;
  }

  // Punto 48: para el modo "synced" armamos TODAS las líneas una sola vez
  // como filas de un carril vertical (en vez de reconstruir 3 líneas de
  // HTML en cada cuadro, que es lo que causaba el salto brusco). A partir
  // de acá, cambiar de línea activa es solo trasladar el carril con
  // `transform` — con una transición CSS de duración fija. Lo que sí varía
  // es CUÁNDO se dispara ese traslado, porque sigue el timestamp real de
  // cada línea: un silencio largo deja la línea activa quieta más tiempo,
  // y dos líneas seguidas cambian rápido — la "velocidad" percibida ya
  // varía sola porque sigue el ritmo real de la canción, no un intervalo
  // constante.
  function setupLyricsDom() {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    if (!container || lyricsMode !== "synced" || !currentLyrics) return;
    const durationSecs = store.get().currentTrack?.duration_secs;
    lyricsDisplayLines = buildLyricsDisplayLines(currentLyrics.lines, durationSecs);
    const track = document.createElement("div");
    track.className = "cinema__lyrics-track";
    track.id = "cinema-lyrics-track";
    lyricsDisplayLines.forEach((dl) => {
      const row = document.createElement("div");
      if (dl.kind === "gap") {
        row.className = "cinema__lyric-line cinema__lyric-line--gap";
        row.innerHTML = `<span class="cinema__gap-wave"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></span>`;
      } else if (dl.line.words && dl.line.words.length > 0) {
        row.className = "cinema__lyric-line";
        row.innerHTML = dl.line.words
          .map((w) => `<span class="cinema__word" data-start="${w.start_ms}">${w.text}</span>`)
          .join(" ");
      } else {
        row.className = "cinema__lyric-line";
        row.textContent = dl.line.text;
      }
      track.appendChild(row);
    });
    container.innerHTML = "";
    container.appendChild(track);
    lastActiveLyricIdx = -1;

    // Punto 20: centrar de una acá mismo — si no, quedaba "subida" hasta
    // que el primer cambio real de línea disparara el centrado dentro de
    // updateLyrics (que corre en el loop de render, no apenas se arma el
    // carril).
    const positionMs = getInterpolatedPositionSecs() * 1000;
    const initialIdx = lyricsDisplayLines.reduce((acc, dl, i) => (dl.startMs <= positionMs ? i : acc), 0);
    lastActiveLyricIdx = initialIdx;
    applyActiveLyricLine(track, container, initialIdx);
  }

  // Punto 20: se llama tanto desde setupLyricsDom (una vez, apenas se arma
  // el carril) como desde updateLyrics (cada vez que cambia la línea
  // activa) — antes solo se centraba en updateLyrics, así que quedaba
  // "subida" hasta el primer cambio real de línea al abrir el modo cine.
  function applyActiveLyricLine(trackEl: HTMLDivElement, container: HTMLDivElement, activeIdx: number) {
    const { lyricsFadeLines, lyricsBlurEnabled, lyricsBlurMaxPx } = getCinemaSettings();
    Array.from(trackEl.children).forEach((rowEl, i) => {
      const dist = Math.abs(i - activeIdx);
      const el = rowEl as HTMLElement;
      el.classList.toggle("is-active", i === activeIdx);
      el.classList.toggle("is-near", dist === 1);
      // A partir de cuántas líneas de distancia la letra ya no se muestra
      // (0 = nunca desaparece).
      const hidden = lyricsFadeLines > 0 && dist > lyricsFadeLines;
      el.style.opacity = hidden ? "0" : "";
      // Punto 6: además de ir desapareciendo, cuanto más lejos de la línea
      // activa más difuminada se ve — la progresión va de 0 (la activa)
      // hasta el límite de arriba (o un techo razonable si no hay límite).
      if (!hidden && lyricsBlurEnabled && dist > 0) {
        const maxDist = lyricsFadeLines > 0 ? lyricsFadeLines : 6;
        const t = Math.min(1, dist / maxDist);
        el.style.filter = `blur(${(t * lyricsBlurMaxPx).toFixed(2)}px)`;
      } else {
        el.style.filter = "";
      }
    });
    const activeRow = trackEl.children[activeIdx] as HTMLElement | undefined;
    const centerOffset = activeRow
      ? activeRow.offsetTop + activeRow.offsetHeight / 2 - container.clientHeight / 2
      : 0;
    trackEl.style.transform = `translateY(${-centerOffset}px)`;
  }

  function updateLyrics() {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    if (!container) return;
    if (container.style.display === "none") return;
    // Punto 2: la ondita del marcador de instrumental solo debe animarse
    // mientras la canción efectivamente está sonando en ese tramo — sin
    // esto seguía animando aunque estuviera en pausa o el tema todavía no
    // hubiera llegado ahí.
    container.classList.toggle("is-playing", store.get().isPlaying);
    if (!currentLyrics || currentLyrics.lines.length === 0 || !store.get().lyricsAutoScrollEnabled) return;

    const track = store.get().currentTrack;
    const positionMs = getInterpolatedPositionSecs() * 1000;

    if (lyricsMode === "synced") {
      const trackEl = container.querySelector<HTMLDivElement>("#cinema-lyrics-track");
      if (!trackEl) return;
      const activeIdx = lyricsDisplayLines.reduce((acc, dl, i) => (dl.startMs <= positionMs ? i : acc), 0);

      if (activeIdx !== lastActiveLyricIdx) {
        lastActiveLyricIdx = activeIdx;
        applyActiveLyricLine(trackEl, container, activeIdx);
      }

      // Karaoke por palabra dentro de la línea activa: se actualiza cada
      // cuadro (barato, son pocos <span>) para que el resaltado siga el
      // audio con precisión, sin reconstruir el resto del carril. Las filas
      // de instrumental no tienen <span> de palabra, así que esto no hace
      // nada en ellas.
      const activeRow = trackEl.children[activeIdx] as HTMLElement | undefined;
      activeRow?.querySelectorAll<HTMLSpanElement>(".cinema__word").forEach((w) => {
        const start = Number(w.dataset.start);
        w.classList.toggle("is-sung", start <= positionMs);
      });
    } else if (lyricsMode === "percent" && track && track.duration_secs > 0) {
      // Sin sincronía real no hay timestamps de los que interpolar, así
      // que el fallback (punto 7) se queda con el swap discreto de
      // siempre, repartiendo las líneas uniformemente en la duración.
      const pct = positionMs / 1000 / track.duration_secs;
      const idx = Math.min(
        currentLyrics.lines.length - 1,
        Math.floor(pct * currentLyrics.lines.length)
      );
      if (idx !== lastActiveLyricIdx) {
        lastActiveLyricIdx = idx;
        container.innerHTML = `<div class="cinema__lyric-line is-active">${currentLyrics.lines[idx]?.text ?? ""}</div>`;
      }
    }
  }

  function toggleLyricsVisibility() {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    const btn = el?.querySelector<HTMLButtonElement>("#lyrics-toggle");
    if (!container || !btn) return;
    const nowHidden = container.style.display !== "none";
    container.style.display = nowHidden ? "none" : "block";
    btn.innerHTML = icon("music", 14);
    btn.classList.toggle("is-active", !nowHidden);
  }

  function onKeydown(e: KeyboardEvent) {
    // Punto 3 (reporte del usuario): estas 3 combos son justo las que el
    // listener global de atajos (player-bar.ts) le cede al modo cine para
    // evitar el doble disparo — pero eso solo vale para la versión SIN
    // modificadores. Sin este freno, Ctrl+flecha (atajo configurable de
    // siguiente/anterior canción) también hacía ciclar el visualizador acá
    // al mismo tiempo.
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "Escape") close();
    if (e.key === "ArrowRight") cyclePreset(1);
    if (e.key === "ArrowLeft") cyclePreset(-1);
    // F11 ya no se maneja acá: es un atajo global (lib/fullscreen.ts) que
    // funciona igual dentro y fuera del modo cine (punto 32). Manejarlo acá
    // también causaría un doble-toggle si ambos listeners de "keydown" en
    // `window` dispararan a la vez.
  }

  // Punto 3 (ronda G): igual que en side-panel.ts — si se edita la
  // metadata/letra de la canción que está sonando ahora, hay que volver a
  // buscarla (la cache vieja de lyrics-loader.ts ya se invalidó desde
  // track-context-menu.ts).
  function onMetadataUpdated(e: Event) {
    const updated = (e as CustomEvent<{ path: string }>).detail;
    if (updated?.path === store.get().currentTrack?.path) loadLyricsForCurrentTrack();
  }

  function onResize() {
    if (!el || !visualizer) return;
    const canvas = el.querySelector<HTMLCanvasElement>("#cinema-canvas")!;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    visualizer.setRendererSize(canvas.width, canvas.height);
    void syncDragRegionForFullscreen();
  }

  function open() {
    if (el) return;
    buildDom();
    // Punto 121: mientras el visualizador está abierto, que Windows no
    // apague la pantalla ni dispare el protector de pantalla solo — igual
    // que hace cualquier reproductor de video en pantalla completa.
    if (getCinemaSettings().preventScreensaver) void api.setPreventScreensaver(true);
    // Punto (pedido del usuario): los puntos de instrumental funcionan
    // como un mini visualizador real — ver driveMelodyDots. Se le pasan
    // TODOS los tramos de instrumental que existan ahora mismo (no solo
    // el activo) para que el driver pueda apagar despacio el que deja de
    // estarlo en vez de dejarlo congelado o tapado con opacity:0.
    melodyDots = driveMelodyDots(() => {
      const isPlaying = el!.querySelector("#cinema-lyrics.is-playing") !== null;
      return Array.from(el!.querySelectorAll<HTMLElement>(".cinema__lyric-line--gap")).map((line) => ({
        dots: line.querySelectorAll<HTMLElement>(".cinema__gap-wave span"),
        active: isPlaying && line.classList.contains("is-active"),
      }));
    });
  }

  function close() {
    cancelAnimationFrame(rafId);
    window.clearInterval(visualizerPollHandle);
    window.clearInterval(autoSwitchTimer);
    window.clearTimeout(autoHideTimer);
    window.removeEventListener("keydown", onKeydown);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("sonora:track-metadata-updated", onMetadataUpdated);
    window.removeEventListener("sonora:visualizer-packs-changed", refreshActivePresetKeys);
    document.removeEventListener("click", onDocClickClosePresetList, { capture: true });
    closePresetContextMenu();
    cinemaUnsubscribe?.();
    cinemaUnsubscribe = null;
    audioCtx?.close();
    audioCtx = null;
    visualizer = null;
    melodyDots?.stop();
    melodyDots = null;
    el?.remove();
    el = null;
    void api.setPreventScreensaver(false);
    void exitAppFullscreen();
  }

  return { open, close };
}
