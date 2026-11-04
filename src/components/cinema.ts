import { api, type SyncedLyrics } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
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
import { followTranslateY } from "../lib/smooth-scroll";
import { loadLyricsForTrack, buildLyricsDisplayLines, findActiveLyricIndex, type LyricsDisplayLine } from "../lib/lyrics-loader";
import { showTrackContextMenu } from "./track-context-menu";
import { toggleAppFullscreen, exitAppFullscreen, isAppFullscreen } from "../lib/fullscreen";
import { coverImageSrc } from "../lib/cover-src";
import { playCinemaTransition } from "../lib/cinema-transition";
import type { RGB } from "../lib/welcome-shader";
import { openCoverLightbox } from "./cover-lightbox";
import { speedFactor, cssDurationMs } from "../lib/motion";
import { driveMelodyDots, type MelodyDotsHandle } from "../lib/melody-dots-viz";

// butterchurn: puerto en WebGL de MilkDrop, con miles de presets libres de
// la comunidad de Winamp/MilkDrop — la alternativa abierta que reemplaza a
// "tomar" los visualizadores cerrados de Poweramp (ver conversación).
import butterchurn from "butterchurn";
import measuredReactivity from "../lib/preset-reactivity.json";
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
import { createAmbientLights } from "../lib/ambient-shader";
import { t } from "../lib/i18n";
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

// Qué tanto reacciona un preset al audio:
//  2 = reacciona claramente, 1 = apenas, 0 = corre solo como simulación.
// Para los 472 presets incluidos viene MEDIDO (`preset-reactivity.json`:
// cada uno se dibujó con silencio y con música sintética y se comparó la
// imagen). Los presets propios de la carpeta no están ahí, y para esos se
// estima leyendo sus fórmulas y shaders (menos exacto: que una fórmula
// nombre los graves no prueba que se note).
type PresetReactivity = 0 | 1 | 2;
const AUDIO_VARS = /\b(bass|mid|treb|bass_att|mid_att|treb_att)\b/;
const reactivityCache = new WeakMap<object, PresetReactivity>();

function collectStrings(node: unknown, out: string[]) {
  if (typeof node === "string") out.push(node);
  else if (node && typeof node === "object") for (const v of Object.values(node)) collectStrings(v, out);
}

const MEASURED_REACTIVITY = measuredReactivity.levels as Record<string, PresetReactivity>;

// Categoría puesta a mano por el usuario (clic derecho en un visualizador).
// Manda sobre la medida y sobre la estimación, y sirve sobre todo para los
// presets propios.
const REACTIVITY_OVERRIDES_KEY = "sonora:presetReactivityOverrides";
function getReactivityOverrides(): Record<string, PresetReactivity> {
  try {
    const parsed = JSON.parse(localStorage.getItem(REACTIVITY_OVERRIDES_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function setReactivityOverride(name: string, level: PresetReactivity | null) {
  const all = getReactivityOverrides();
  if (level === null) delete all[name];
  else all[name] = level;
  try {
    localStorage.setItem(REACTIVITY_OVERRIDES_KEY, JSON.stringify(all));
  } catch {
    /* sin almacenamiento: la categoría vale solo hasta cerrar */
  }
}
const REACTIVITY_LABELS: Record<PresetReactivity, string> = { 0: "No reactivo", 1: "Reactivo", 2: "Muy reactivo" };

function presetReactivity(name: string, preset: unknown): PresetReactivity {
  const manual = getReactivityOverrides()[name];
  if (manual !== undefined) return manual;
  const measured = MEASURED_REACTIVITY[name];
  if (measured !== undefined) return measured;
  if (!preset || typeof preset !== "object") return 0;
  const cached = reactivityCache.get(preset);
  if (cached !== undefined) return cached;
  const p = preset as { baseVals?: { wave_a?: number }; waves?: { baseVals?: { enabled?: number } }[] };
  const texts: string[] = [];
  collectStrings(preset, texts);
  let level: PresetReactivity = 0;
  if (AUDIO_VARS.test(texts.join("\n"))) level = 2;
  else if ((p.baseVals?.wave_a ?? 0) > 0.001 || (p.waves ?? []).some((w) => w.baseVals?.enabled)) level = 1;
  reactivityCache.set(preset, level);
  return level;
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

// Bug real (reporte del usuario: el visualizador se relentiza en pantalla
// completa y llega a mostrar "cuadrados extraños" y rastros de cuadros
// viejos): en esta máquina Linux, WebGL corre por software
// (LIBGL_ALWAYS_SOFTWARE=1 — ver el comentario grande en run() de lib.rs,
// necesario para que la ventana no se cierre sola con este driver NVIDIA +
// Wayland). En pantalla completa el canvas pasa a medir la resolución
// entera del monitor; sombrear los shaders de butterchurn ahí por software,
// a cada cuadro, es demasiada carga de CPU — y bajo esa carga, el
// compositor de WebKitGTK (que sin DMA-BUF pinta el canvas en mosaicos de
// memoria compartida en vez de vía GPU) llega a mostrar mosaicos viejos o a
// medio pintar: exactamente los "cuadrados" y "rastros" del reporte, no un
// efecto del propio visualizador.
//
// Dos frenos, solo en Linux (en Windows/con GPU de verdad no hacen falta):
//  1) Bajar la resolución INTERNA del canvas (la que ve butterchurn al
//     renderizar) sin tocar su tamaño en pantalla — `.cinema__visualizer
//     canvas` en global.css ya lo escala al 100% del contenedor por CSS,
//     independiente del `width`/`height` que le pongamos acá. Menos
//     píxeles por cuadro alivia tanto la lentitud como los mosaicos
//     viejos (hay menos datos que el compositor tenga que alcanzar a
//     mandar a tiempo).
//  2) Limitar el visualizador a ~30fps en vez de seguir el refresco real
//     de la pantalla (60Hz o más) — butterchurn calcula su animación por
//     tiempo real transcurrido (`performance.now()`, no por cuenta de
//     cuadros), así que se ve más lento pero fluido en vez de más rápido
//     y entrecortado. La letra y la barra de progreso (`tick()`, más
//     abajo) NO se frenan — siguen a cuadro completo, no dependen de
//     WebGL para nada.
// Punto (reporte del usuario, continuación): 0.65 no alcanzaba — se baja
// más, a 0.5 (un cuarto de los píxeles originales en vez de ~40%). A este
// tamaño de contenido (formas de color en movimiento, no texto ni detalle
// fino) la diferencia de nitidez es chica; la diferencia de CPU no.
//
// Punto (reporte del usuario, sigue lento/con artefactos): una escala FIJA
// no tiene en cuenta la resolución real del monitor — en un 4K, la mitad
// de los píxeles sigue siendo una cantidad enorme para sombrear por
// software a cada cuadro; en un monitor chico, la misma escala es más
// conservadora de lo que hace falta (nitidez tirada a la basura sin
// necesidad). Ahora se apunta a un PRESUPUESTO de píxeles fijo para el
// canvas interno, y se calcula la escala que hace falta para no pasarse
// de ahí — con piso y techo razonables para no irse a extremos. El caso
// que el reporte original describía ("cuadrados extraños") era
// específicamente PANTALLA COMPLETA de verdad (el canvas mide la
// resolución entera del monitor, no la ventana) — ahí se apunta más bajo
// todavía.
const LINUX_VISUALIZER_PIXEL_BUDGET = 480_000; // ~800x600
const LINUX_VISUALIZER_PIXEL_BUDGET_FULLSCREEN = 300_000; // ~630x480
const LINUX_VISUALIZER_MIN_SCALE = 0.28;
const LINUX_VISUALIZER_MAX_SCALE = 0.6;
const LINUX_VISUALIZER_MIN_FRAME_MS = 1000 / 30;

// Solo el modo seguro de Linux (todo dibujado por CPU, ver run() en lib.rs)
// necesita los dos frenos de arriba; con aceleración de GPU el visualizador
// va a resolución completa y al refresco real de la ventana.
function isLinuxEnv(): boolean {
  return document.body.classList.contains("is-software-render");
}

// `--duration-medium` es configurable por el usuario (Configuración →
// Apariencia → velocidad de transición, ver appearance-store.ts) — se lee
// el valor real en vez de asumir el default de 240ms, para que el fade de
// portada/letra respete esa misma configuración.
function getFadeDurationMs(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--duration-medium");
  const n = cssDurationMs(raw);
  return Number.isFinite(n) && n > 0 ? n : 240;
}

// `isAppFullscreen()` (lib/fullscreen.ts) es async: consulta el estado
// real de la ventana por IPC a Rust. `visualizerCanvasSize()` necesita la
// respuesta YA, de forma sincrónica (se llama en medio de construir/
// redimensionar el DOM) — se aproxima con la propia API sincrónica del
// navegador: si el tamaño interno de la ventana llega o supera al de la
// pantalla física, está en pantalla completa de verdad. Puede diferir del
// estado nativo por un cuadro en el momento exacto de la transición, pero
// eso no importa acá (solo decide QUÉ TAN chico renderizar el próximo
// cuadro, no ningún estado persistente).
function isLikelyTrueFullscreen(): boolean {
  // outer* y screen.* están en píxeles reales; inner* en px de la interfaz (distintos con la escala).
  return window.outerWidth >= window.screen.width && window.outerHeight >= window.screen.height;
}

// Calidad elegida en Configuración (solo con aceleración por GPU; el modo
// seguro de Linux usa sus propios topes de más arriba).
const QUALITY_PROFILES = {
  high: { scale: 1, minFrameMs: 1000 / 60 },
  medium: { scale: 0.7, minFrameMs: 1000 / 60 },
  low: { scale: 0.5, minFrameMs: 1000 / 30 },
} as const;

function visualizerCanvasSize(): { width: number; height: number } {
  if (!isLinuxEnv()) {
    const { scale } = QUALITY_PROFILES[getCinemaSettings().visualizerQuality] ?? QUALITY_PROFILES.high;
    return {
      width: Math.max(1, Math.round(window.innerWidth * scale)),
      height: Math.max(1, Math.round(window.innerHeight * scale)),
    };
  }
  const totalPixels = Math.max(1, window.innerWidth * window.innerHeight);
  const budget = isLikelyTrueFullscreen() ? LINUX_VISUALIZER_PIXEL_BUDGET_FULLSCREEN : LINUX_VISUALIZER_PIXEL_BUDGET;
  const scale = Math.min(LINUX_VISUALIZER_MAX_SCALE, Math.max(LINUX_VISUALIZER_MIN_SCALE, Math.sqrt(budget / totalPixels)));
  return {
    width: Math.max(1, Math.round(window.innerWidth * scale)),
    height: Math.max(1, Math.round(window.innerHeight * scale)),
  };
}

export function createCinemaMode(): { open: () => void; close: () => void } {
  let el: HTMLElement | null = null;
  let visualizer: ReturnType<typeof butterchurn.createVisualizer> | null = null;
  let rafId = 0;
  let lastVisualizerRenderTime = 0;
  // Tope de cuadros del visualizador según la calidad elegida (se relee solo
  // cuando cambia la configuración, no en cada cuadro).
  let vizMinFrameMs = (QUALITY_PROFILES[getCinemaSettings().visualizerQuality] ?? QUALITY_PROFILES.high).minFrameMs;
  function onCinemaSettingsChanged() {
    vizMinFrameMs = (QUALITY_PROFILES[getCinemaSettings().visualizerQuality] ?? QUALITY_PROFILES.high).minFrameMs;
    rebuildTransportRow();
    onResize(); // la resolución interna también depende de la calidad
  }
  let currentLyrics: SyncedLyrics | null = null;
  let lyricsMode: "synced" | "percent" | "none" = "none";
  let lastActiveLyricIdx = -1;
  let lyricsDisplayLines: LyricsDisplayLine[] = [];
  let controlsHidden = false;
  let cinemaUnsubscribe: (() => void) | null = null;
  let latestPcm: Float32Array = new Float32Array();
  let visualizerPollHandle: number | undefined;
  let melodyDots: MelodyDotsHandle | null = null;
  // Última portada mostrada en el modo "fondo oculto" — evita re-desvanecer
  // cuando updateCoverStage se llama de nuevo sin que la portada real haya
  // cambiado (ver el comentario grande ahí mismo).
  let lastCoverStageSrc: string | null = null;
  // Bug real (auditoría): dos cambios de canción seguidos, más rápido que
  // la duración del fade, dejaban DOS setTimeout de updateCoverStage en
  // vuelo — el primero (con la portada ya vieja) podía aplicarse DESPUÉS
  // del segundo, pisando la portada correcta con una desactualizada. Se
  // guarda el handle (mismo patrón que `progressRewindHandle` en
  // player-bar.ts) para cancelar el timeout anterior antes de programar
  // uno nuevo.
  let coverStageFadeHandle: number | undefined;
  // Ver el comentario grande en `ensureVisualizerEngineLoaded` más abajo:
  // ninguno de los dos motores (completo o liviano) se construye hasta que
  // hace falta de verdad — esto trackea si ya se hizo, para no repetirlo.
  let visualizerEngineLoaded = false;
  // Motor liviano (barras reactivas por Canvas2D, sin WebGL — ver
  // CinemaVisualizerEngine en cinema-config.ts). Nulo mientras el motor
  // completo (Butterchurn) esté activo en su lugar.
  let lightVizCtx: CanvasRenderingContext2D | null = null;
  let lightVizBars: number[] = [];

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
    updateNowPlayingCover();
    updateCoverStage();
  }

  // Punto (pedido del usuario, fuera de tema): portada chica junto al
  // nombre/artista. Sin portada (canción sin carátula embebida), se oculta
  // del todo en vez de dejar un ícono de imagen rota.
  function updateNowPlayingCover() {
    const track = store.get().currentTrack;
    const coverEl = el?.querySelector<HTMLImageElement>("#cinema-np-cover");
    if (!coverEl) return;
    const src = track ? coverImageSrc(track) : "";
    coverEl.src = src;
    // Sin portada real, o en el estado "hidden" (la portada GRANDE de
    // #cinema-cover-stage ya cumple ese rol) — `visualizerVisibility`
    // persiste entre aperturas del modo cine, así que esto tiene que
    // reflejar el estado actual también al construir la ventana de una,
    // no solo cuando cycleVisualizerVisibility() lo cambia en caliente.
    coverEl.classList.toggle("is-hidden", !src || visualizerVisibility === "hidden");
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
    const src = track?.cover_cache_path ? coverImageSrc(track) : "";
    // Bug real (pedido del usuario: "transición suave... para las
    // portadas en modo sin fondo"): esto pisaba `backgroundImage`/`src`
    // de una, sin transición, de una portada a la otra de un salto seco.
    // Ahora se desvanece la actual, se cambia la fuente ya invisible, y
    // se vuelve a desvanecer hacia adentro. El guard evita un parpadeo
    // sin sentido cuando esto se llama de nuevo con la misma portada (p.
    // ej. al prender/apagar el vinilo).
    //
    // Bug real #2 (reporte del usuario: "no parece que esté la
    // transición"): la primera versión de esto cambiaba la fuente Y
    // sacaba la clase de fade en el mismo `requestAnimationFrame` que
    // agregaba la clase un cuadro antes — con solo un cuadro de por
    // medio, WebKitGTK a veces nunca llega a PINTAR el estado
    // intermedio (opacity:0) antes de que el siguiente cambio lo
    // reemplace, y la transición CSS se salta entera (el navegador no
    // anima algo que nunca renderizó). `setTimeout` con la duración real
    // del token (no un cuadro cualquiera) le da tiempo de verdad al
    // desvanecido de salida antes de cambiar el contenido.
    if (src === lastCoverStageSrc) return;
    lastCoverStageSrc = src;
    if (coverStageFadeHandle !== undefined) window.clearTimeout(coverStageFadeHandle);
    bg.classList.add("cinema__cover-stage-bg--fade");
    art.classList.add("cinema__cover-stage-art--fade");
    coverStageFadeHandle = window.setTimeout(() => {
      coverStageFadeHandle = undefined;
      bg.style.backgroundImage = src ? `url('${src}')` : "";
      art.src = src;
      bg.classList.remove("cinema__cover-stage-bg--fade");
      art.classList.remove("cinema__cover-stage-art--fade");
    }, getFadeDurationMs());
  }

  function transportExtraButtonHtml(extraId: CinemaTransportExtraId): string {
    if (extraId === "shuffle") {
      return `<button class="cinema__transport-btn" id="cinema-shuffle" title="Aleatorio" aria-label="Aleatorio">${icon("shuffle", 16)}</button>`;
    }
    return `<button class="cinema__transport-btn" id="cinema-repeat" title="Repetir" aria-label="Repetir">${icon("repeat", 16)}</button>`;
  }

  // Punto (conectado con `sonora:cinema-settings-changed`, disparado desde
  // cinema-config.ts): el contenido de la fila de transporte (qué extras
  // aparecen — aleatorio/repetir — y de qué lado) depende de
  // getCinemaSettings(). Se separa del resto de buildDom() para poder
  // reconstruir SOLO esta fila cuando la config cambia en caliente (otra
  // ventana, ej. Configuración), sin rearmar el modo cine entero (que
  // reiniciaría el visualizador, la letra, etc.).
  function transportButtonsInnerHtml(): string {
    const { transportExtras } = getCinemaSettings();
    const extrasHtml = transportExtras.map(transportExtraButtonHtml).join("");
    return `
          <button class="cinema__transport-btn" id="cinema-prev" title="Anterior" aria-label="Anterior">${icon("skipBack", 18)}</button>
          <button class="cinema__transport-btn" id="cinema-play" title="Reproducir/Pausar" aria-label="Reproducir/Pausar">${icon("play", 18)}</button>
          <button class="cinema__transport-btn" id="cinema-next" title="Siguiente" aria-label="Siguiente">${icon("skipForward", 18)}</button>
          ${extrasHtml}`;
  }

  // Cablea los listeners de la fila de transporte y pinta su estado
  // inicial (ícono de play/pausa, aleatorio/repetir activos) — se llama
  // tanto tras buildDom() como tras cada reconstrucción por
  // `sonora:cinema-settings-changed` (rebuildTransportRow), porque
  // reemplazar el innerHTML tira los listeners viejos junto con los nodos.
  function wireTransportRow() {
    el!.querySelector("#cinema-play")!.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelector<HTMLButtonElement>("#btn-play")?.click();
    });
    el!.querySelector("#cinema-prev")!.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelector<HTMLButtonElement>("#btn-prev")?.click();
    });
    el!.querySelector("#cinema-next")!.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelector<HTMLButtonElement>("#btn-next")?.click();
    });
    el!.querySelector("#cinema-shuffle")?.addEventListener("click", (e) => {
      e.stopPropagation();
      setShuffleEnabled(!store.get().shuffleEnabled);
    });
    el!.querySelector("#cinema-repeat")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const modes: Array<"off" | "all" | "one"> = ["off", "all", "one"];
      const next = modes[(modes.indexOf(store.get().repeatMode) + 1) % modes.length];
      store.set({ repeatMode: next });
    });

    const playBtn = el!.querySelector<HTMLButtonElement>("#cinema-play")!;
    playBtn.innerHTML = icon(store.get().isPlaying ? "pause" : "play", 18);
    const shuffleBtn = el!.querySelector<HTMLButtonElement>("#cinema-shuffle");
    shuffleBtn?.classList.toggle("is-active", store.get().shuffleEnabled);
    const repeatBtn = el!.querySelector<HTMLButtonElement>("#cinema-repeat");
    if (repeatBtn) {
      repeatBtn.classList.toggle("is-active", store.get().repeatMode !== "off");
      repeatBtn.innerHTML = icon(store.get().repeatMode === "one" ? "music" : "repeat", 16);
    }
  }

  function rebuildTransportRow() {
    if (!el) return; // modo cine no abierto ahora mismo — la próxima open() ya lee el valor fresco
    const { transportSide } = getCinemaSettings();
    const transportEl = el.querySelector<HTMLDivElement>(".cinema__transport");
    const buttonsWrap = el.querySelector<HTMLDivElement>(".cinema__transport-buttons");
    if (!transportEl || !buttonsWrap) return;
    transportEl.className = `cinema__transport cinema__transport--${transportSide}`;
    buttonsWrap.innerHTML = transportButtonsInnerHtml();
    wireTransportRow();
  }

  let stopAmbient: (() => void) | null = null;

  function buildDom() {
    const { transportSide } = getCinemaSettings();

    el = document.createElement("div");
    // `is-ambient` nace puesta: añadirla después (tras leer el layout) hacía que las
    // luces de fondo entraran con una transición lenta y la mancha se viera negra.
    el.className = "cinema is-ambient";
    el.innerHTML = `
      <div class="cinema__drag-region" data-tauri-drag-region></div>
      <div class="cinema__ambient" id="cinema-ambient"></div>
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
          ${transportButtonsInnerHtml()}
        </div>
        <div class="cinema__transport-seek" id="cinema-seek-bar">
          <div class="cinema__transport-seek-track"></div>
          <div class="cinema__transport-seek-fill" id="cinema-seek-fill"></div>
        </div>
      </div>
      <!-- Punto (pedido del usuario, fuera de tema): portada chica junto al
           nombre/artista — se oculta en modo "fondo oculto" (la portada
           GRANDE de #cinema-cover-stage ya cumple ese rol ahí) y vuelve a
           aparecer en el nuevo estado "fondo oculto sin portada" (ver
           cycleVisualizerVisibility), donde no queda nada más para
           identificar qué está sonando. -->
      <div class="cinema__now-playing" id="cinema-now-playing">
        <img class="cinema__now-playing-cover" id="cinema-np-cover" alt="" title="Ver portada" />
        <div class="cinema__now-playing-text">
          <div class="cinema__now-playing-title" id="cinema-np-title"></div>
          <div class="cinema__now-playing-artist" id="cinema-np-artist"></div>
        </div>
      </div>
      <div class="cinema__controls">
        <button class="cinema__chip" id="preset-list-btn" title="Ver todos los visualizadores">${icon("listVideo", 15)}</button>
        <button class="cinema__chip" id="preset-prev" title="Preset anterior">${icon("chevronLeft", 15)}</button>
        <button class="cinema__chip" id="preset-next" title="Siguiente preset">${icon("chevronRight", 15)}</button>
        <span class="cinema__chip-sep"></span>
        <button class="cinema__chip" id="preset-like" title="Me gusta este visualizador">${icon("thumbsUp", 15)}</button>
        <button class="cinema__chip" id="preset-reactive" title="Visualizadores: todos">${icon("waves", 15)}</button>
        <button class="cinema__chip" id="preset-favonly" title="Ciclar solo entre favoritos">${icon("star", 15)}</button>
        <span class="cinema__chip-sep"></span>
        <button class="cinema__chip" id="viz-visibility" title="Difuminar / quitar fondo">${icon("eyeOff", 15)}</button>
        <button class="cinema__chip is-active" id="lyrics-toggle" title="Letra">${icon("music", 14)}</button>
        <span class="cinema__chip-sep"></span>
        <button class="cinema__chip" id="close-cinema" title="Salir (Esc)">${icon("x", 15)}</button>
      </div>
      <div class="cinema__preset-list" id="preset-list"></div>
    `;
    document.body.appendChild(el);
    stopAmbient?.();
    stopAmbient = el.querySelector<HTMLElement>("#cinema-ambient") ? createAmbientLights(el.querySelector<HTMLElement>("#cinema-ambient")!) : null;
    // Hallazgo 4 (auditoría): sin esto, abrir el modo cine no movía el foco
    // a ningún lado — quedaba en el botón que lo abrió (tapado por el
    // overlay) en vez de entrar al overlay mismo. Se hace acá, no en open(),
    // porque en este punto `el` ya es el <div> recién creado (TypeScript no
    // logra mantener ese mismo hecho más allá de la llamada a buildDom()
    // desde open(), por el `if (el) return;` de ahí).
    el.querySelector<HTMLButtonElement>("#close-cinema")?.focus();

    const canvas = el.querySelector<HTMLCanvasElement>("#cinema-canvas")!;
    const initialCanvasSize = visualizerCanvasSize();
    canvas.width = initialCanvasSize.width;
    canvas.height = initialCanvasSize.height;
    // Hallazgo (auditoría, al agregar la portada chica): `visualizerVisibility`
    // persiste entre aperturas del modo cine (ver el comentario grande en
    // ensureVisualizerEngineLoaded), pero las clases que reflejan ese
    // estado en el DOM (canvas difuminado/oculto, portada grande visible)
    // solo se aplicaban DENTRO de cycleVisualizerVisibility() — en un
    // buildDom() fresco con el estado ya en "hidden"/"hiddenNoCover" de una
    // sesión anterior, quedaban sin aplicar hasta el próximo clic. Se
    // repite acá la misma pinta inicial.
    canvas.classList.toggle("is-blurred", visualizerVisibility === "blurred");
    canvas.classList.toggle("is-hidden-viz", isBackgroundHidden());
    paintVisibilityButton();
    el.querySelector<HTMLDivElement>("#cinema-cover-stage")?.classList.toggle("is-visible", visualizerVisibility === "hidden");

    wireTransportRow();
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
    // Punto (pedido del usuario): "que se pueda hacer clic para expandir"
    // — mismo lightbox que ya usan la barra de reproducción y el panel
    // lateral.
    el.querySelector<HTMLImageElement>("#cinema-np-cover")!.addEventListener("click", (e) => {
      e.stopPropagation();
      const coverEl = e.currentTarget as HTMLImageElement;
      if (coverEl.src) openCoverLightbox(coverEl.src, coverEl);
    });
    el.querySelector("#preset-next")!.addEventListener("click", () => cyclePreset(1));
    el.querySelector("#preset-prev")!.addEventListener("click", () => cyclePreset(-1));
    el.querySelector("#preset-like")!.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleLikeCurrentPreset();
    });
    el.querySelector("#preset-reactive")!.addEventListener("click", (e) => {
      e.stopPropagation();
      const order: ReactiveFilter[] = ["off", "reactive", "strong"];
      presetReactiveFilter = order[(order.indexOf(presetReactiveFilter) + 1) % order.length];
      updateReactiveButtonUI();
      if (el?.querySelector<HTMLDivElement>("#preset-list")?.classList.contains("is-visible") && !showingBlacklist) {
        renderPresetListResults(el?.querySelector<HTMLInputElement>("#preset-list-search-input")?.value ?? "");
      }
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
    updateReactiveButtonUI();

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
    window.addEventListener("sonora:cinema-settings-changed", onCinemaSettingsChanged);

    void syncDragRegionForFullscreen();
    // Lo pesado (armar WebGL, compilar el primer preset, buscar la letra,
    // leer los presets propios del disco) espera a que termine la animación
    // de apertura: hacerlo antes congelaba la pantalla y la transición solo
    // se veía al final. Mientras tanto se ve el fondo negro y los controles.
    runAfterEnter(() => {
      if (!el) return;
      if (!isBackgroundHidden()) {
        ensureVisualizerEngineLoaded(canvas);
        canvas.classList.add("is-live");
      }
      // Las luces de fondo se funden con el visualizador que entra (mismo
      // tiempo) y después se quitan: una capa invisible no puede seguir pintando.
      if (el.classList.contains("is-ambient")) {
        const node = el;
        node.classList.add("is-live");
        window.setTimeout(() => {
          stopAmbient?.();
          stopAmbient = null;
          node.querySelector(".cinema__ambient")?.remove();
        }, 1900 * speedFactor());
      }
      loadLyricsForCurrentTrack();
      // Punto 126 (reporte del usuario): los personalizados de la carpeta se
      // leen de disco (async) — setupVisualizer arranca sin ellos y, en
      // cuanto están listos, se refresca la lista (si el pack "custom" está
      // activo, entran a jugar recién ahí).
      void loadCustomPresets().then(refreshActivePresetKeys);
    });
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
  // Filtro por audioreactividad (botón junto al de favoritos): "off" = todos,
  // "reactive" = salvo los que corren solos, "strong" = solo los que usan
  // graves/medios/agudos. Se combina con el de favoritos.
  type ReactiveFilter = "off" | "reactive" | "strong";
  let presetReactiveFilter: ReactiveFilter = "off";
  function passesReactiveFilter(name: string): boolean {
    if (presetReactiveFilter === "off") return true;
    const level = presetReactivity(name, getActivePresets()[name]);
    return presetReactiveFilter === "reactive" ? level >= 1 : level >= 2;
  }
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
  // Punto (pedido del usuario, fuera de tema): "añade una manera para en
  // el modo sin fondo, quitar también la portada... y al hacer esto, pon
  // otra vez la portada al lado del nombre" — "hiddenNoCover" es un 4to
  // estado nuevo: mismo fondo negro que "hidden", pero SIN la portada
  // grande de #cinema-cover-stage tampoco — como no queda nada más para
  // identificar qué está sonando, la portada chica de junto al
  // nombre/artista (que "hidden" sí esconde) vuelve a aparecer ahí.
  type VisualizerVisibility = "normal" | "blurred" | "hidden" | "hiddenNoCover";
  let visualizerVisibility: VisualizerVisibility = "normal";
  // Fondo (canvas del visualizador) efectivamente invisible en cualquiera
  // de los dos estados "ocultos" — se usa en todos los chequeos que solo
  // les importa "¿hay algo dibujándose de fondo ahora mismo?", no CUÁL de
  // los dos estados es.
  function isBackgroundHidden(v: VisualizerVisibility = visualizerVisibility): boolean {
    return v === "hidden" || v === "hiddenNoCover";
  }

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
    unmarkBroken(name);
  }

  // Visualizadores que fallaron al cargarse o dibujarse. Se ocultan igual
  // que la lista negra (se saltean al ciclar) pero quedan marcados "falló"
  // ahí, y sacarlos de la lista negra los devuelve.
  const BROKEN_PRESETS_KEY = "sonora:brokenPresets";
  function getBrokenPresets(): Set<string> {
    try {
      return new Set(JSON.parse(localStorage.getItem(BROKEN_PRESETS_KEY) ?? "[]"));
    } catch {
      return new Set();
    }
  }
  function unmarkBroken(name: string) {
    const broken = getBrokenPresets();
    if (!broken.delete(name)) return;
    localStorage.setItem(BROKEN_PRESETS_KEY, JSON.stringify([...broken]));
  }

  // Presets incluidos que se comprobó que fallan en cada cuadro. Se ocultan
  // una sola vez, así el usuario puede devolverlos desde la lista negra.
  function hideKnownBrokenPresets() {
    const FLAG = "sonora:knownBrokenHidden";
    if (localStorage.getItem(FLAG) === "1") return;
    const known = measuredReactivity.broken;
    const blacklisted = getBlacklistedPresets();
    known.forEach((n) => blacklisted.add(n));
    saveBlacklistedPresets(blacklisted);
    const broken = getBrokenPresets();
    known.forEach((n) => broken.add(n));
    localStorage.setItem(BROKEN_PRESETS_KEY, JSON.stringify([...broken]));
    localStorage.setItem(FLAG, "1");
  }

  function showVizNotice(text: string) {
    if (!el) return;
    el.querySelector(".cinema__viz-notice")?.remove();
    const note = document.createElement("div");
    note.className = "cinema__viz-notice";
    note.textContent = text;
    el.appendChild(note);
    window.setTimeout(() => note.remove(), 4000);
  }

  // Un preset que lanza una excepción (al cargarse o en cada cuadro) antes
  // cortaba el ciclo de dibujado entero. Ahora se lo marca como roto y se
  // pasa al siguiente. Si fallan 5 seguidos el problema no es de los presets
  // (contexto de WebGL perdido, por ejemplo): se deja de dibujar y se
  // deshacen las marcas, para no ocultar visualizadores sanos.
  let presetFailStreak = 0;
  let presetFailedNames: string[] = [];
  let framesRenderedOk = 0;
  let vizGaveUp = false;
  function reportPresetFailure(name: string | undefined, err: unknown) {
    framesRenderedOk = 0;
    if (vizGaveUp || !name || getBrokenPresets().has(name)) return;
    console.error(`El visualizador "${name}" falló:`, err);
    if (++presetFailStreak > 4) {
      vizGaveUp = true;
      presetFailedNames.forEach(unmarkBroken);
      const blacklisted = getBlacklistedPresets();
      presetFailedNames.forEach((n) => blacklisted.delete(n));
      saveBlacklistedPresets(blacklisted);
      presetFailedNames = [];
      showVizNotice("El visualizador dejó de responder. Cerrá y volvé a abrir el modo cine.");
      return;
    }
    presetFailedNames.push(name);
    const broken = getBrokenPresets();
    broken.add(name);
    localStorage.setItem(BROKEN_PRESETS_KEY, JSON.stringify([...broken]));
    showVizNotice(`"${name}" falló y se salteó`);
    blacklistPreset(name);
  }

  function loadPresetByName(name: string, blendTime: number) {
    const preset = getActivePresets()[name];
    if (!visualizer || !preset) return;
    try {
      // loadPreset es asíncrono: un fallo llega como promesa rechazada, que
      // un try/catch común no atrapa.
      Promise.resolve(visualizer.loadPreset(preset, blendTime)).catch((err) => reportPresetFailure(name, err));
    } catch (err) {
      reportPresetFailure(name, err);
    }
  }

  function updatePresetNameUI() {
    const listBtn = el?.querySelector<HTMLButtonElement>("#preset-list-btn");
    const likeBtn = el?.querySelector<HTMLButtonElement>("#preset-like");
    if (!listBtn || presetKeys.length === 0) return;
    const name = presetKeys[presetIndex];
    listBtn.title = t("cinema.tipCurrent", { name });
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
  function updateReactiveButtonUI() {
    const btn = el?.querySelector<HTMLButtonElement>("#preset-reactive");
    if (!btn) return;
    btn.classList.toggle("is-active", presetReactiveFilter !== "off");
    btn.innerHTML = icon(({ off: "waves", reactive: "activity", strong: "zap" } as const)[presetReactiveFilter], 15);
    btn.title = {
      off: t("cinema.tipReactAll"),
      reactive: t("cinema.tipReactSome"),
      strong: t("cinema.tipReactStrong"),
    }[presetReactiveFilter];
  }

  function updateFavOnlyButtonUI() {
    const btn = el?.querySelector<HTMLButtonElement>("#preset-favonly");
    if (!btn) return;
    btn.classList.toggle("is-active", presetFilterMode !== "off");
    const iconByMode = { off: "star", favOnly: "star", neutralOnly: "starOff" } as const;
    const titleByMode = {
      off: t("cinema.tipFavAll"),
      favOnly: t("cinema.tipFavOnly"),
      neutralOnly: t("cinema.tipFavNeutral"),
    } as const;
    btn.innerHTML = icon(iconByMode[presetFilterMode], 15);
    btn.title = titleByMode[presetFilterMode];
  }

  // Difuminar o quitar por completo el fondo del visualizador, para cuando
  // se quiere que solo quede la letra (o nada) en pantalla. 4 estados: ver
  // el comentario grande sobre VisualizerVisibility/isBackgroundHidden más
  // arriba para el porqué de "hiddenNoCover".
  // Punto 52: el ícono refleja el estado actual en vez de quedarse siempre
  // igual, para que se note de un vistazo qué modo está activo. Se usa también
  // al abrir el modo cine (el estado se recuerda entre aperturas).
  function paintVisibilityButton() {
    const btn = el?.querySelector<HTMLButtonElement>("#viz-visibility");
    if (!btn) return;
    const iconByState = { normal: "eye", blurred: "eyeDashed", hidden: "eyeClosed", hiddenNoCover: "eyeOff" } as const;
    const titleByState = {
      normal: t("cinema.tipBgNormal"),
      blurred: t("cinema.tipBgBlur"),
      hidden: t("cinema.tipBgHidden"),
      hiddenNoCover: t("cinema.tipBgNone"),
    } as const;
    btn.innerHTML = icon(iconByState[visualizerVisibility], 15);
    btn.title = titleByState[visualizerVisibility];
  }

  function cycleVisualizerVisibility() {
    const canvas = el?.querySelector<HTMLCanvasElement>("#cinema-canvas");
    const btn = el?.querySelector<HTMLButtonElement>("#viz-visibility");
    const coverStage = el?.querySelector<HTMLDivElement>("#cinema-cover-stage");
    const npCover = el?.querySelector<HTMLImageElement>("#cinema-np-cover");
    if (!canvas) return;
    const order: VisualizerVisibility[] = ["normal", "blurred", "hidden", "hiddenNoCover"];
    visualizerVisibility = order[(order.indexOf(visualizerVisibility) + 1) % order.length];
    // Ver el comentario grande en ensureVisualizerEngineLoaded: si esto es
    // la primera vez que se sale de "oculto" (nunca se cargó nada antes),
    // recién ACÁ se construye el motor — no en cada apertura del modo cine.
    if (!isBackgroundHidden()) ensureVisualizerEngineLoaded(canvas);
    canvas.classList.toggle("is-blurred", visualizerVisibility === "blurred");
    canvas.classList.toggle("is-hidden-viz", isBackgroundHidden());
    // Punto 135: "Modo Ahora Suena" — con el fondo del todo oculto, mostrar
    // la portada de la canción en vez de dejar la pantalla en negro.
    // Punto (pedido del usuario): salvo en "hiddenNoCover" — ahí la
    // portada GRANDE también se quita, queda negro puro.
    coverStage?.classList.toggle("is-visible", visualizerVisibility === "hidden");
    // La portada CHICA de junto al nombre/artista hace el papel contrario:
    // sobra mientras la grande ya está mostrando lo mismo ("hidden"), pero
    // vuelve en cualquier otro estado — incluido "hiddenNoCover", donde es
    // lo único que queda para identificar la canción.
    npCover?.classList.toggle("is-hidden", visualizerVisibility === "hidden");
    if (visualizerVisibility === "hidden") updateCoverStage();
    if (isBackgroundHidden()) stopMelodyDots();
    else startMelodyDots();
    paintVisibilityButton();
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
    const broken = getBrokenPresets();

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
    if (!showingBlacklist) visibleNames = visibleNames.filter(passesReactiveFilter);
    const term = searchTerm.trim().toLowerCase();
    if (term) visibleNames = visibleNames.filter((name) => name.toLowerCase().includes(term));

    results.innerHTML =
      visibleNames.length === 0
        ? `<div class="cinema__preset-list-empty">${showingBlacklist ? "No hay visualizadores ocultos." : "Sin resultados."}</div>`
        : visibleNames
            .map((name) => {
              const i = presetKeys.indexOf(name);
              return `
              <button class="cinema__preset-list-item${i === presetIndex ? " is-active" : ""}" data-index="${i}" data-name="${escapeHtml(name)}" title="${
                showingBlacklist
                  ? broken.has(name)
                    ? t("cinema.tipBroken")
                    : t("cinema.tipBlacklisted")
                  : t("cinema.tipHide")
              }">
                <span>${showingBlacklist ? icon("x", 12) : liked.has(name) ? icon("thumbsUp", 12) : ""}</span>
                <span>${escapeHtml(name)}${showingBlacklist && broken.has(name) ? ' <em class="cinema__preset-list-tag">falló</em>' : ""}</span>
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
        loadPresetByName(presetKeys[presetIndex], 1.0);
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
    const currentLevel = presetReactivity(name, getActivePresets()[name]);
    const hasOverride = getReactivityOverrides()[name] !== undefined;
    const menu = document.createElement("div");
    menu.id = "preset-context-menu";
    menu.className = "cinema__preset-context-menu";
    menu.innerHTML = `
      <div class="cinema__preset-context-menu-title">${escapeHtml(name)}</div>
      <button type="button" data-act="like">${icon("thumbsUp", 13)} ${liked ? "Quitar de favoritos" : "Marcar como favorito"}</button>
      <button type="button" data-act="blacklist">${icon("eyeOff", 13)} ${blacklisted ? "Sacar de la lista negra" : "Ocultar (lista negra)"}</button>
      <div class="cinema__preset-context-menu-title">Reactividad al audio</div>
      ${([0, 1, 2] as PresetReactivity[])
        .map(
          (lvl) =>
            `<button type="button" data-react="${lvl}">${icon(lvl === 0 ? "waves" : lvl === 1 ? "activity" : "zap", 13)} ${REACTIVITY_LABELS[lvl]}${lvl === currentLevel ? " (actual)" : ""}</button>`
        )
        .join("")}
      ${hasOverride ? `<button type="button" data-react="auto">${icon("rotateCcw", 13)} Volver a automática</button>` : ""}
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
    menu.querySelectorAll<HTMLButtonElement>("[data-react]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const v = btn.dataset.react!;
        setReactivityOverride(name, v === "auto" ? null : (Number(v) as PresetReactivity));
        closePresetContextMenu();
        onChanged();
      });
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
        <div class="cinema__preset-settings-hint">Colecciones disponibles para ciclar.</div>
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
        <div class="cinema__preset-settings-hint">Vale también para las flechas. Apagado, siguen el orden de la lista; prendido, saltan al azar.</div>

        <div class="cinema__preset-settings-title">Resumen</div>
        <div class="cinema__preset-settings-stats">
          <span>${presetKeys.length} activos</span>
          <span>${liked.size} favoritos</span>
          <span>${blacklisted.size} en lista negra</span>
        </div>

        <div class="cinema__preset-settings-hint">Para sumar más, bajá .json de la colección de abajo y ponelos en la carpeta de personalizados.</div>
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

  // Bug real (reporte del usuario: lista de visualizadores "sin
  // resultados" hasta entrar y salir de la config, y el visualizador en
  // negro): en Linux, con WEBKIT_DISABLE_DMABUF_RENDERER activado (ver el
  // comentario grande en run() de lib.rs — necesario para que la ventana
  // no se cierre sola en varios compositores Wayland con GPU NVIDIA),
  // WebGL se queda sin contexto utilizable. `butterchurn.createVisualizer`
  // no lo chequea antes de usarlo y termina lanzando una excepción ASYNC
  // sin capturar bien adentro de su propio código
  // ("this.gl.createFramebuffer" sobre null) — como nunca se ve (una
  // promise rejection que nadie escucha), el resto de `setupVisualizer`
  // (incluido poblar `presetKeys`, la lista) se cortaba a la mitad sin
  // ningún aviso, dejando la lista vacía hasta que ALGO MÁS la recalculara
  // (entrar/salir de la config del visualizador llama a
  // `refreshActivePresetKeys()` por su cuenta, que no depende de WebGL —
  // por eso "se arreglaba solo" al volver de ahí).
  //
  // Se prueba la disponibilidad real de WebGL ACÁ, en un canvas aparte
  // (nunca tocando el real — pedirle un contexto a un <canvas> lo
  // "compromete" a ese tipo para siempre) antes de llamar a butterchurn
  // para nada, así el resto de esta función corre siempre igual. Si no hay
  // WebGL, se cae al modo "fondo oculto, mostrar la portada" que ya existe
  // para cuando el usuario lo elige a mano (ver cycleVisualizerVisibility).
  function isWebglAvailable(): boolean {
    try {
      const probe = document.createElement("canvas");
      return !!(probe.getContext("webgl2") || probe.getContext("webgl") || probe.getContext("experimental-webgl"));
    } catch {
      return false;
    }
  }

  // Ver el comentario grande en `ensureVisualizerEngineLoaded` más abajo:
  // el sondeo de samples de audio por IPC (`get_visualizer_samples`) lo
  // necesitan LOS DOS motores (completo, para alimentar a Butterchurn; y
  // liviano, que calcula sus barras directo de estos samples) — se
  // comparte acá en vez de duplicarlo.
  // Punto (auditoría): antes esto era un `setInterval` de 16ms sin esperar
  // a que el pedido anterior resolviera — si un pedido IPC tardaba más de
  // 16ms (nada raro bajo carga), dos o más quedaban en vuelo al mismo
  // tiempo, sin orden garantizado de respuesta. Ahora es una recursión de
  // `setTimeout` disparada recién cuando el pedido anterior termina (éxito
  // o error) — mismo intervalo de 16ms entre el FIN de uno y el INICIO del
  // siguiente, pero nunca superpuestos. `visualizerPollHandle` sigue
  // usándose como bandera de "¿ya está corriendo?" (startVisualizerSamplePolling
  // no debe arrancar una segunda cadena), aunque ahora guarda el handle de
  // un timeout en vez de un interval.
  function pollVisualizerSampleOnce() {
    // Punto (reporte del usuario): no tiene sentido seguir pidiendo
    // samples por IPC ~60 veces por segundo si el visualizador está
    // oculto (opacidad 0, nadie ve el resultado) — se saltea el pedido
    // entero, no solo el dibujado.
    const proceed = () => {
      visualizerPollHandle = window.setTimeout(pollVisualizerSampleOnce, 16);
    };
    if (isBackgroundHidden()) {
      proceed();
      return;
    }
    api
      .getVisualizerSamples()
      .then((samples) => {
        // También cuando viene vacío (pausa): el visualizador debe quedar en silencio.
        latestPcm = new Float32Array(samples);
      })
      .catch(() => {
        /* sin reproducción activa todavía */
      })
      .finally(proceed);
  }

  function startVisualizerSamplePolling() {
    if (visualizerPollHandle !== undefined) return; // ya corriendo
    // Bandera sincrónica de "ya está corriendo" ANTES de que el primer
    // pedido (async) siquiera arranque — si no, dos llamadas a esta función
    // en el mismo instante (ej. ensureVisualizerEngineLoaded seguido de un
    // cambio de visibilidad) verían las dos `visualizerPollHandle ===
    // undefined` todavía y arrancarían dos cadenas en paralelo.
    visualizerPollHandle = -1;
    pollVisualizerSampleOnce();
  }

  // El motor liviano no tiene "presets" de Butterchurn — se ocultan (no
  // solo deshabilitan) los controles que no hacen nada sin ellos, para no
  // dejar botones fantasma en la barra de controles.
  function setPresetControlsVisible(visible: boolean) {
    for (const id of ["preset-list-btn", "preset-prev", "preset-next", "preset-like", "preset-favonly"]) {
      const btn = el?.querySelector<HTMLButtonElement>(`#${id}`);
      if (btn) btn.style.display = visible ? "" : "none";
    }
  }

  // Bug real (reporte del usuario: "el visualizador completo sigue
  // lageando incluso reducido") — motor alternativo, SIN WebGL de
  // ningún tipo: barras reactivas por Canvas2D, mismo cálculo de picos
  // que ya usa la barra de progreso en su estilo "reactivo" (ver
  // player-bar.ts, `reactiveFrame`/`drawReactive`) pero a pantalla
  // completa. Canvas2D acá ni siquiera pasa por Mesa/WebGL — es
  // composición 2D nativa, muchísimo más liviana en esta máquina
  // (LIBGL_ALWAYS_SOFTWARE=1, ver el comentario grande en run() de
  // lib.rs) que cualquier shader. El costo real: sin presets de verdad,
  // solo barras — por eso es una alternativa, no un reemplazo del motor
  // completo.
  const LIGHT_VIZ_BAR_WIDTH_PX = 16;
  const LIGHT_VIZ_SENSITIVITY = 2.4;
  const LIGHT_VIZ_DECAY = 0.12;
  let lightVizAccentColor = "#5ec8e0";

  function drawLightVisualizer(canvas: HTMLCanvasElement) {
    const ctx = lightVizCtx;
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (w === 0 || h === 0) return;

    const barCount = Math.max(8, Math.round(w / LIGHT_VIZ_BAR_WIDTH_PX));
    if (lightVizBars.length !== barCount) lightVizBars = new Array(barCount).fill(0);

    const samples = latestPcm;
    const perBar = samples.length > 0 ? Math.max(1, Math.floor(samples.length / barCount)) : 0;
    for (let i = 0; i < barCount; i++) {
      let target = 0;
      if (perBar > 0) {
        let peak = 0;
        const start = i * perBar;
        for (let j = start; j < start + perBar && j < samples.length; j++) {
          const v = samples[j] < 0 ? -samples[j] : samples[j];
          if (v > peak) peak = v;
        }
        target = Math.min(1, peak * LIGHT_VIZ_SENSITIVITY);
      }
      // Ataque fijo y rápido, decaimiento configurable — look de
      // VU-metro en vez de un temblor nervioso (mismo criterio que
      // player-bar.ts). Sin audio (pausado), decaen solas a 0 en vez de
      // quedar congeladas en el último valor.
      lightVizBars[i] += (target - lightVizBars[i]) * (target > lightVizBars[i] ? 0.6 : LIGHT_VIZ_DECAY);
    }

    ctx.fillStyle = lightVizAccentColor;
    const midY = h / 2;
    const slot = w / barCount;
    const barWidth = Math.max(1, slot * 0.7);
    for (let i = 0; i < barCount; i++) {
      const barH = Math.max(2, lightVizBars[i] * h * 0.4);
      ctx.fillRect(i * slot + (slot - barWidth) / 2, midY - barH, barWidth, barH * 2);
    }
  }

  function loadLightEngine(canvas: HTMLCanvasElement) {
    // `alpha: false` (el fondo de `.cinema` ya es negro sólido detrás):
    // le evita al navegador tener que componer con transparencia a cada
    // cuadro, un respaldo opaco es más barato de pintar en el compositor
    // sin DMA-BUF de esta máquina (mismo motivo que LINUX_VISUALIZER_*
    // más arriba).
    lightVizCtx = canvas.getContext("2d", { alpha: false });
    lightVizBars = [];
    const styles = getComputedStyle(document.documentElement);
    lightVizAccentColor = styles.getPropertyValue("--color-accent-secondary").trim() || "#5ec8e0";
    setPresetControlsVisible(false);
    startVisualizerSamplePolling();
  }

  function loadFullEngine(canvas: HTMLCanvasElement) {
    vizGaveUp = false;
    presetFailStreak = 0;
    presetFailedNames = [];
    hideKnownBrokenPresets();
    const webglAvailable = isWebglAvailable();
    if (webglAvailable) {
      // Bug real (investigado a fondo — WebGL "andaba" pero el
      // visualizador seguía en negro): butterchurn arma su canvas interno
      // de render con `OffscreenCanvas` cuando existe (`if
      // (window.OffscreenCanvas) ...`), y en este WebKitGTK puntual
      // `OffscreenCanvas.getContext('webgl2')` devuelve `null` SIN tirar
      // ningún error — mientras que el mismo `webgl2` sobre un `<canvas>`
      // común funciona perfecto (confirmado a mano, comparando los dos
      // directamente). Butterchurn YA trae ese camino de respaldo (usa un
      // `<canvas>` normal si `OffscreenCanvas` no existe) — alcanza con
      // esconderlo un instante antes de construir el visualizador para
      // que caiga solo ahí, sin tocar la librería.
      const isLinux = document.body.classList.contains("is-linux");
      const savedOffscreenCanvas = isLinux ? window.OffscreenCanvas : undefined;
      if (isLinux) {
        // @ts-expect-error truco deliberado — se restaura en el finally
        window.OffscreenCanvas = undefined;
      }
      try {
        visualizer = butterchurn.createVisualizer(null, canvas, {
          width: canvas.width,
          height: canvas.height,
        });
      } catch (err) {
        console.error("No se pudo iniciar el visualizador (WebGL falló al usarse):", err);
        visualizer = null;
      } finally {
        if (isLinux) window.OffscreenCanvas = savedOffscreenCanvas!;
      }
    } else {
      visualizer = null;
    }
    if (!visualizer) {
      // Punto (reporte del usuario, continuación): antes esto caía
      // directo a "oculto" (solo portada) sin alternativa. Ahora que
      // existe el motor liviano (sin WebGL de ningún tipo, prácticamente
      // nunca falla), tiene más sentido caer ahí que dejar a alguien sin
      // visualizador de ningún tipo solo porque WebGL no anda en esta
      // máquina puntual.
      loadLightEngine(canvas);
      return;
    }

    // El audio REAL que suena viene del motor de Rust, no del navegador:
    // se sondea `get_visualizer_samples` (ver startVisualizerSamplePolling)
    // y cada cuadro se le entrega directo a butterchurn como ventana mono
    // de 1024 muestras (`currentAudioLevels`). Antes pasaba por un
    // AudioContext + ScriptProcessor que repetía y cortaba trozos de
    // audio (ruido en el análisis) y abría una salida de audio extra.
    startVisualizerSamplePolling();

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
    loadPresetByName(presetKeys[presetIndex], 0.0);
    updatePresetNameUI();
  }

  // Bug real (reporte del usuario: "que no cargue ningún visualizador
  // cuando se está en modo portada"): esto antes se construía SIEMPRE al
  // abrir el modo cine, sin importar si arrancaba oculto —
  // `visualizerVisibility` persiste entre aperturas dentro de la misma
  // sesión de la app (se declara una sola vez arriba de todo, `open()`/
  // `close()` no la resetean), así que alguien que prefiere "solo
  // portada" terminaba de todos modos con un contexto WebGL entero
  // (o el motor liviano) construido y corriendo en segundo plano cada vez
  // que reabría el modo cine. Ahora es de verdad perezoso: no se
  // construye nada hasta la primera vez que hace falta mostrar algo —
  // acá mismo (si ya arranca visible) o al salir de "oculto" con el botón
  // (ver cycleVisualizerVisibility). `visualizerEngineLoaded` lo hace
  // idempotente, así no importa si se llega a llamar más de una vez.
  function ensureVisualizerEngineLoaded(canvas: HTMLCanvasElement) {
    if (visualizerEngineLoaded) return;
    visualizerEngineLoaded = true;
    if (getCinemaSettings().visualizerEngine === "light") loadLightEngine(canvas);
    else loadFullEngine(canvas);
  }

  function cyclePreset(dir: number) {
    if (!visualizer || presetKeys.length === 0) return;
    const liked = getLikedPresets();
    const blacklisted = getBlacklistedPresets();
    // Punto 6 (reporte del usuario): ciclar (flechas, auto-cambio, botones
    // siguiente/anterior) nunca debe caer en un visualizador oculto.
    const notBlacklisted = presetKeys.filter((k) => !blacklisted.has(k));
    const byFavorites =
      presetFilterMode === "favOnly" && liked.size > 0
        ? notBlacklisted.filter((k) => liked.has(k))
        : presetFilterMode === "neutralOnly"
          ? notBlacklisted.filter((k) => !liked.has(k))
          : notBlacklisted;
    const pool = byFavorites.filter(passesReactiveFilter);
    if (pool.length === 0) {
      showVizNotice("Ningún visualizador cumple el filtro");
      return;
    }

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

    loadPresetByName(presetKeys[presetIndex], 1.5);
    updatePresetNameUI();
  }

  // Punto 126 (reporte del usuario): al prender/apagar una colección desde
  // la config general del visualizador, la lista de presets disponibles
  // cambia en caliente — si el que está sonando ahora quedó afuera (su
  // colección se apagó), hay que saltar a otro válido en vez de seguir
  // mostrando un preset que ya no existe en el set activo.
  function refreshActivePresetKeys() {
    if (!visualizer) return; // motor liviano (o sin cargar todavía): no hay presets que refrescar
    const currentName = presetKeys[presetIndex];
    presetKeys = Object.keys(getActivePresets());
    const keptIdx = presetKeys.indexOf(currentName);
    if (keptIdx >= 0) {
      presetIndex = keptIdx;
    } else if (presetKeys.length > 0) {
      presetIndex = 0;
      loadPresetByName(presetKeys[0], 1.0);
      saveLastPresetName(presetKeys[0]);
    } else {
      presetIndex = 0;
    }
    updatePresetNameUI();
  }

  // Ventana de audio en el formato que espera butterchurn: 1024 bytes con
  // el silencio en 128. Se reutilizan los arreglos para no generar basura
  // en cada cuadro.
  const levelsBytes = new Uint8Array(1024);
  const audioLevelsBuffers = { timeByteArray: levelsBytes, timeByteArrayL: levelsBytes, timeByteArrayR: levelsBytes };
  function currentAudioLevels() {
    const pcm = latestPcm;
    const offset = levelsBytes.length - pcm.length;
    for (let i = 0; i < levelsBytes.length; i++) {
      const v = i < offset ? 0 : pcm[i - offset];
      levelsBytes[i] = 128 + Math.round(Math.max(-1, Math.min(1, v)) * 127);
    }
    return audioLevelsBuffers;
  }

  // Colores de las cuatro esquinas del visualizador (0..1), muestreados justo después de dibujar (una
  // vez terminado el cuadro, un lienzo WebGL ya no se puede leer).
  let vizColors: RGB[] | null = null;
  let vizSampleCounter = 0;
  let sampleCtx: CanvasRenderingContext2D | null = null;
  function sampleVizColors() {
    const canvas = el?.querySelector<HTMLCanvasElement>("#cinema-canvas");
    if (!canvas || canvas.width === 0) return;
    try {
      if (!sampleCtx) {
        const c = document.createElement("canvas");
        c.width = c.height = 8;
        sampleCtx = c.getContext("2d", { willReadFrequently: true });
      }
      if (!sampleCtx) return;
      sampleCtx.drawImage(canvas, 0, 0, 8, 8);
      const d = sampleCtx.getImageData(0, 0, 8, 8).data;
      const q: RGB[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const i = (y * 8 + x) * 4;
          const c = q[(y >> 2) * 2 + (x >> 2)];
          c[0] += d[i] / 255 / 16;
          c[1] += d[i + 1] / 255 / 16;
          c[2] += d[i + 2] / 255 / 16;
        }
      }
      vizColors = q;
    } catch {
      /* sin lectura: la transición usa las luces de la portada */
    }
  }

  function drawBackground() {
    if (isBackgroundHidden()) return;
    if (visualizer) {
      if (vizGaveUp) return;
      // Ver el comentario grande sobre LINUX_VISUALIZER_MIN_FRAME_MS más
      // arriba: el freno de cuadros solo aplica en el modo seguro de Linux
      // (todo por CPU); con GPU, cuadro completo.
      const minFrameMs = isLinuxEnv() ? LINUX_VISUALIZER_MIN_FRAME_MS : vizMinFrameMs;
      const now = performance.now();
      // -2ms de tolerancia: con rAF a 60Hz (16.7ms) un tope de 33.3ms
      // exacto se pasaba de largo por jitter y terminaba en ~20fps en vez de 30.
      if (now - lastVisualizerRenderTime < minFrameMs - 2) return;
      lastVisualizerRenderTime = now;
      try {
        visualizer.render({ audioLevels: currentAudioLevels() });
        // Cada ~1,5 s se guardan los colores del visualizador (para que al cerrar la transición los use).
        if (++vizSampleCounter % 45 === 0) sampleVizColors();
        // 3 segundos sanos seguidos: la racha de fallos no era sistemática.
        if (++framesRenderedOk >= 90) {
          presetFailStreak = 0;
          presetFailedNames = [];
        }
      } catch (err) {
        reportPresetFailure(presetKeys[presetIndex], err);
      }
    } else if (lightVizCtx) {
      // Motor liviano (Canvas2D): no necesita el freno de cuadros.
      const canvas = el?.querySelector<HTMLCanvasElement>("#cinema-canvas");
      if (canvas) drawLightVisualizer(canvas);
    }
  }

  let tickErrorLogged = false;
  function tick() {
    // El visualizador no puede frenar la letra ni la barra de progreso (no
    // dependen de WebGL), y ninguna excepción puede cortar el ciclo:
    // el siguiente cuadro se agenda siempre.
    try {
      drawBackground();
      updateLyrics();
      updateCinemaSeekBar();
    } catch (err) {
      if (!tickErrorLogged) {
        tickErrorLogged = true;
        console.error("Error en el ciclo del modo cine:", err);
      }
    } finally {
      rafId = requestAnimationFrame(tick);
    }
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
      fadeInLyricsContent();
    } else {
      renderLyricsPlaceholder("Sin letra disponible");
    }
  }

  function renderLyricsPlaceholder(message: string) {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    if (container) container.innerHTML = `<div class="cinema__lyric-line">${message}</div>`;
    fadeInLyricsContent();
  }

  // Bug real (pedido del usuario: "transición suave... para las letras...
  // en modo sin fondo"): cada cambio de canción reconstruía el carril de
  // letra entero de un salto (container.innerHTML = "" + append). Truco
  // estándar de transición CSS disparada por JS: se agrega la clase (que
  // pone opacity:0) DESPUÉS de que el contenido nuevo ya está en el DOM,
  // se espera un cuadro real (el primer rAF solo asegura que el navegador
  // ya pintó ese opacity:0; recién en el segundo se saca la clase) y ahí
  // sí se dispara la transición hacia opacity:1 — si se sacara en el mismo
  // cuadro en el que se puso, el navegador puede fusionar ambos cambios y
  // saltar la animación entera.
  function fadeInLyricsContent() {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    if (!container) return;
    container.classList.add("cinema__lyrics--fade");
    // Ver el comentario grande en updateCoverStage sobre por qué esto usa
    // setTimeout en vez de un doble requestAnimationFrame — acá alcanza
    // con un retraso chico (el contenido ya está puesto, solo hace falta
    // asegurar que el navegador pinte el opacity:0 una vez antes de
    // empezar a animar hacia 1).
    window.setTimeout(() => container.classList.remove("cinema__lyrics--fade"), 20);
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
          .map((w) => `<span class="cinema__word" data-start="${w.start_ms}">${escapeHtml(w.text)}</span>`)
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
    // Armado sin transiciones: si no, el carril "caía" desde su posición
    // inicial hasta la línea activa (y la activa crecía de golpe) mientras
    // se abría. La entrada de la letra es una animación aparte (is-intro).
    container.classList.add("is-setup");

    // Punto 20: centrar de una acá mismo — si no, quedaba "subida" hasta
    // que el primer cambio real de línea disparara el centrado dentro de
    // updateLyrics (que corre en el loop de render, no apenas se arma el
    // carril).
    const positionMs = getInterpolatedPositionSecs() * 1000;
    const initialIdx = lyricsDisplayLines.reduce((acc, dl, i) => (dl.startMs <= positionMs ? i : acc), 0);
    lastActiveLyricIdx = initialIdx;
    applyActiveLyricLine(track, container, initialIdx, true);
    void track.offsetHeight; // se asienta sin transición
    Array.from(track.children).forEach((row, i) => {
      (row as HTMLElement).style.setProperty("--k", String(Math.min(6, Math.abs(i - initialIdx))));
    });
    container.classList.add("is-intro");
    window.setTimeout(() => container.classList.remove("is-setup"), 60);
    window.setTimeout(() => container.classList.remove("is-intro"), 1500);
    fadeInLyricsContent();
  }

  // Punto 20: se llama tanto desde setupLyricsDom (una vez, apenas se arma
  // el carril) como desde updateLyrics (cada vez que cambia la línea
  // activa) — antes solo se centraba en updateLyrics, así que quedaba
  // "subida" hasta el primer cambio real de línea al abrir el modo cine.
  // Para no tocar el estilo de TODAS las filas de la letra en cada cambio de
  // línea (con cientos de filas y el desenfoque prendido eran cientos de
  // capas con `filter` recalculándose): solo se actualizan las que están
  // cerca de la línea activa nueva y de la anterior; las lejanas ya tienen
  // su estilo de "lejos" puesto desde el primer pase completo.
  let lastStyledTrackEl: HTMLElement | null = null;
  let lastStyledIdx = -1;
  let lastStyledSettingsKey = "";
  function applyActiveLyricLine(trackEl: HTMLDivElement, container: HTMLDivElement, activeIdx: number, instant = false) {
    const { lyricsFadeLines, lyricsBlurEnabled, lyricsBlurMaxPx } = getCinemaSettings();
    const rows = trackEl.children;
    const reach = (lyricsFadeLines > 0 ? lyricsFadeLines : 6) + 2;
    // Si el usuario cambió el desvanecido/desenfoque con esto abierto, todas
    // las filas tienen que re-pintarse (no solo las cercanas).
    const settingsKey = `${lyricsFadeLines}|${lyricsBlurEnabled}|${lyricsBlurMaxPx}`;
    const fullPass = lastStyledTrackEl !== trackEl || lastStyledIdx < 0 || settingsKey !== lastStyledSettingsKey;
    lastStyledSettingsKey = settingsKey;
    const near = (i: number) => Math.abs(i - activeIdx) <= reach || Math.abs(i - lastStyledIdx) <= reach;
    for (let i = 0; i < rows.length; i++) {
      if (!fullPass && !near(i)) continue;
      const dist = Math.abs(i - activeIdx);
      const el = rows[i] as HTMLElement;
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
    }
    lastStyledTrackEl = trackEl;
    lastStyledIdx = activeIdx;
    const activeRow = rows[activeIdx] as HTMLElement | undefined;
    const centerOffset = activeRow
      ? activeRow.offsetTop + activeRow.offsetHeight / 2 - container.clientHeight / 2
      : 0;
    followTranslateY(trackEl, -centerOffset, instant);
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
      const activeIdx = findActiveLyricIndex(lyricsDisplayLines, positionMs);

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
        container.innerHTML = `<div class="cinema__lyric-line is-active">${escapeHtml(currentLyrics.lines[idx]?.text ?? "")}</div>`;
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
    if (!el) return;
    // Bug real (encontrado al agregar el motor liviano): esto se cortaba
    // entero (ni siquiera `syncDragRegionForFullscreen`) apenas
    // `!visualizer` — que ahora es el caso normal en modo "oculto" Y en
    // el motor liviano, no solo cuando WebGL falla. El tamaño del canvas
    // sí hay que actualizarlo para los dos motores (si no, el liviano
    // queda con la resolución interna vieja tras un resize real); lo que
    // es específico de Butterchurn es `setRendererSize`.
    const canvas = el.querySelector<HTMLCanvasElement>("#cinema-canvas");
    if (canvas) {
      const { width, height } = visualizerCanvasSize();
      canvas.width = width;
      canvas.height = height;
      visualizer?.setRendererSize(width, height);
    }
    void syncDragRegionForFullscreen();
  }

  // Punto (pedido del usuario): los puntos de instrumental funcionan como
  // un mini visualizador real — ver driveMelodyDots. Se le pasan TODOS
  // los tramos de instrumental que existan ahora mismo (no solo el
  // activo) para que el driver pueda apagar despacio el que deja de
  // estarlo en vez de dejarlo congelado o tapado con opacity:0.
  //
  // Bug real (reporte del usuario: "el modo de fondo oculto no debería
  // cargar nada de visualizador"): esto arrancaba SIEMPRE en `open()`, sin
  // importar `visualizerVisibility` — el driver sondea audio real por IPC
  // (~30/s) igual que el visualizador liviano, así que "fondo oculto"
  // (pensado como el modo ligero de verdad) seguía teniendo ese costo de
  // fondo aunque el visualizador en sí estuviera apagado. Ahora el driver
  // se prende/apaga junto con `visualizerVisibility` (ver
  // cycleVisualizerVisibility), no solo con abrir/cerrar el modo cine.
  function startMelodyDots() {
    if (melodyDots) return;
    melodyDots = driveMelodyDots(() => {
      const isPlaying = el!.querySelector("#cinema-lyrics.is-playing") !== null;
      return Array.from(el!.querySelectorAll<HTMLElement>(".cinema__lyric-line--gap")).map((line) => ({
        dots: line.querySelectorAll<HTMLElement>(".cinema__gap-wave span"),
        active: isPlaying && line.classList.contains("is-active"),
      }));
    });
  }
  function stopMelodyDots() {
    melodyDots?.stop();
    melodyDots = null;
  }

  // Hallazgo 4 (auditoría): abrir el modo cine no movía el foco ni impedía
  // que Tab/lectores de pantalla siguieran navegando el resto de la app
  // detrás del overlay (biblioteca, barra de reproducción, etc. — todas
  // siguen montadas debajo, el modo cine solo se agrega encima). `inert` en
  // cada hijo directo de <body> salvo el propio overlay saca a todo lo
  // demás del árbol de accesibilidad y del orden de tabulación mientras
  // está abierto.
  function setBackgroundInert(inert: boolean) {
    Array.from(document.body.children).forEach((child) => {
      if (child === el) return;
      if (inert) child.setAttribute("inert", "");
      else child.removeAttribute("inert");
    });
  }

  let enterTimer: number | undefined;
  /** Ejecuta `fn` cuando termina la animación de apertura (o ya, sin animación). */
  function runAfterEnter(fn: () => void) {
    window.clearTimeout(enterTimer);
    const wait = speedFactor() === 0 ? 0 : ENTER_MS * speedFactor() + 40;
    enterTimer = window.setTimeout(() => {
      enterTimer = undefined;
      fn();
      // La app de abajo ya no se ve: se deja de pintar mientras el modo cine está abierto.
      if (el) document.body.classList.add("cinema-open");
    }, wait);
  }

  // Origen de la apertura/cierre: el botón de modo cine de la barra de
  // reproducción (si se ve) o el centro de la pantalla.
  function transitionOrigin() {
    const btn = document.querySelector<HTMLElement>("#btn-cinema");
    const r = btn?.getBoundingClientRect();
    if (r && r.width > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  }
  function revealRadius(o: { x: number; y: number }) {
    return Math.hypot(Math.max(o.x, window.innerWidth - o.x), Math.max(o.y, window.innerHeight - o.y)) + 8;
  }
  // La app de abajo se aleja un poco al abrir (y vuelve al cerrar): da
  // profundidad a la mancha que sale del botón.
  function recedeApp(entering: boolean, o: { x: number; y: number }, duration: number, delay = 0) {
    const shell = document.querySelector<HTMLElement>(".app-shell");
    if (!shell) return;
    const away = { transform: "scale(0.955)", opacity: 0.45 };
    const here = { transform: "scale(1)", opacity: 1 };
    shell.animate(entering ? [here, away] : [away, here], {
      duration,
      delay,
      easing: "cubic-bezier(0.3, 0.6, 0.2, 1)",
      fill: entering ? "none" : "backwards",
    });
    shell.style.transformOrigin = `${o.x}px ${o.y}px`;
    window.setTimeout(() => shell.style.removeProperty("transform-origin"), duration + delay + 80);
  }

  // Un pulso en el botón de modo cine: de ahí sale (o ahí se recoge) todo.
  function pulseButton(delay: number) {
    document.querySelector<HTMLElement>("#btn-cinema")?.animate(
      [{ transform: "scale(1)" }, { transform: "scale(1.35)", offset: 0.4 }, { transform: "scale(1)" }],
      { duration: 380, delay, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
    );
  }

  // Al abrir: una mancha líquida (distinta cada vez, dibujada con un shader en un lienzo aparte) crece desde el
  // botón con las luces de color de la portada; al cubrirlo todo, el modo cine (escondido hasta entonces) se
  // destapa debajo —con esas mismas luces de fondo— y el lienzo se disuelve. Los controles, la portada pequeña y
  // la letra entran justo ahí. Lo pesado (WebGL del visualizador) arranca cuando la mancha ya casi lo cubre todo.
  // Sin GPU (render por software) o sin WebGL solo se desvanece.
  const REVEAL_IN = 620;
  const FADE_IN = 300;
  const ENTER_MS = 500; // cuándo arranca lo pesado (ver runAfterEnter)
  function showEntering(node: HTMLElement, k: number) {
    node.style.removeProperty("visibility");
    node.classList.add("is-entering");
    window.setTimeout(() => node.classList.remove("is-entering"), 1300 * k);
  }
  function playEnter(node: HTMLElement) {
    const k = speedFactor();
    if (k === 0) return;
    const plainFade = () => {
      showEntering(node, k);
      node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 * k, easing: "ease-out" });
    };
    if (document.body.classList.contains("is-software-render")) return plainFade();
    const o = transitionOrigin();
    node.style.visibility = "hidden";
    const stop = playCinemaTransition({
      direction: "in",
      origin: o,
      full: revealRadius(o),
      revealMs: REVEAL_IN * k,
      fadeMs: FADE_IN * k,
      onCovered: () => showEntering(node, k),
      onDone: () => (cancelBlob = null),
    });
    if (!stop) return plainFade();
    pulseButton(0);
    recedeApp(true, o, REVEAL_IN * k);
    cancelBlob = () => {
      stop();
      node.style.removeProperty("visibility");
    };
  }

  // Al cerrar: la letra se deshace (se desenfoca, se abre y sube, de a poco desde las líneas lejanas a la
  // activa) y los controles se van hacia sus bordes; el lienzo se funde encima con los colores que tenía el
  // visualizador y de ahí se abre un hueco líquido hacia el botón, que deja ver la app.
  const REVEAL_OUT = 560;
  const FADE_OUT = 240;
  const LEAVE_MS = REVEAL_OUT + FADE_OUT;
  function playLeave(node: HTMLElement, done: () => void) {
    const k = speedFactor();
    node.classList.add("is-leaving");
    cancelBlob?.();
    cancelBlob = null;
    if (k === 0) {
      done();
      return;
    }
    const rows = node.querySelectorAll<HTMLElement>("#cinema-lyrics-track > .cinema__lyric-line");
    const active = Math.max(0, lastActiveLyricIdx);
    rows.forEach((row, i) => {
      const dist = Math.abs(i - active);
      // Las más lejanas se van primero y la activa al final.
      row.style.setProperty("--d", String(Math.max(0, 5 - dist)));
      if (dist > 7) row.style.display = "none";
    });
    const wait = 90 * k;
    const plainFade = () => {
      const anim = node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260 * k, delay: wait, easing: "ease-in", fill: "forwards" });
      anim.onfinish = done;
      anim.oncancel = done;
    };
    if (document.body.classList.contains("is-software-render")) return plainFade();
    const o = transitionOrigin();
    const colors = isBackgroundHidden() ? null : vizColors;
    let stop: (() => void) | null = null;
    const startTimer = window.setTimeout(() => {
      stop = playCinemaTransition({
        direction: "out",
        origin: o,
        full: revealRadius(o),
        revealMs: REVEAL_OUT * k,
        fadeMs: FADE_OUT * k,
        vizColors: colors,
        onCovered: () => (node.style.visibility = "hidden"),
        onDone: done,
      });
      if (!stop) plainFade();
    }, wait);
    recedeApp(false, o, REVEAL_OUT * k, wait + FADE_OUT * k);
    pulseButton(wait + LEAVE_MS * k - 120);
    cancelBlob = () => {
      window.clearTimeout(startTimer);
      stop?.();
    };
  }
  let cancelBlob: (() => void) | null = null;

  let closing = false;
  let reopenAfterClose = false;
  function open() {
    // Si todavía se está yendo, se vuelve a abrir apenas termine.
    if (closing) {
      reopenAfterClose = true;
      return;
    }
    if (el) return;
    buildDom();
    if (el) playEnter(el);
    setBackgroundInert(true);
    // Punto 121: mientras el visualizador está abierto, que Windows no
    // apague la pantalla ni dispare el protector de pantalla solo — igual
    // que hace cualquier reproductor de video en pantalla completa.
    if (getCinemaSettings().preventScreensaver) void api.setPreventScreensaver(true);
    if (!isBackgroundHidden()) startMelodyDots();
  }

  // Cerrar tiene dos tiempos: lo que ya no corresponde se corta en el acto
  // (atajos, pantalla encendida, app de abajo visible) y el visualizador
  // sigue vivo, moviéndose, hasta que la animación de salida lo tapa del todo.
  function close() {
    if (!el || closing) return;
    closing = true;
    window.clearTimeout(enterTimer);
    enterTimer = undefined;
    document.body.classList.remove("cinema-open");
    window.clearInterval(autoSwitchTimer);
    window.clearTimeout(autoHideTimer);
    window.removeEventListener("keydown", onKeydown);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("sonora:track-metadata-updated", onMetadataUpdated);
    window.removeEventListener("sonora:visualizer-packs-changed", refreshActivePresetKeys);
    window.removeEventListener("sonora:cinema-settings-changed", onCinemaSettingsChanged);
    document.removeEventListener("click", onDocClickClosePresetList, { capture: true });
    closePresetContextMenu();
    closeAutoSwitchModeMenu();
    stopMelodyDots();
    setBackgroundInert(false);
    void api.setPreventScreensaver(false);
    const leaving = el;
    playLeave(leaving, () => finishClose(leaving));
  }

  function finishClose(leaving: HTMLElement) {
    cancelAnimationFrame(rafId);
    // Punto (auditoría): el sondeo pasó de `setInterval` a una recursión de
    // `setTimeout` (ver pollVisualizerSampleOnce) — `clearTimeout` es lo
    // que corresponde ahora para cortar la cadena.
    window.clearTimeout(visualizerPollHandle);
    // Bug real que esto habría introducido: `startVisualizerSamplePolling`
    // chequea `visualizerPollHandle !== undefined` para no duplicar el
    // intervalo — sin resetearlo acá, el número viejo (ya cancelado)
    // seguía ahí, y la PRÓXIMA apertura del modo cine pensaba que el
    // sondeo "ya estaba corriendo" y nunca arrancaba uno de verdad.
    visualizerPollHandle = undefined;
    cinemaUnsubscribe?.();
    cinemaUnsubscribe = null;
    visualizer = null;
    lightVizCtx = null;
    lightVizBars = [];
    visualizerEngineLoaded = false;
    // Los elementos de portada se recrean de cero en la próxima apertura
    // (buildDom) — sin resetear esto, si la MISMA canción sigue sonando al
    // reabrir, updateCoverStage vería "la portada no cambió" y dejaría los
    // <img>/<div> nuevos, vacíos, sin la fuente puesta.
    lastCoverStageSrc = null;
    if (coverStageFadeHandle !== undefined) window.clearTimeout(coverStageFadeHandle);
    coverStageFadeHandle = undefined;
    leaving.remove();
    stopAmbient?.();
    stopAmbient = null;
    el = null;
    closing = false;
    void exitAppFullscreen();
    if (reopenAfterClose) {
      reopenAfterClose = false;
      open();
    }
  }

  return { open, close };
}
