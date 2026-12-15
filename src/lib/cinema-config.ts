// Configuración persistente del modo cine / visualizador. Antes estos
// valores vivían como claves sueltas de localStorage leídas directo desde
// cinema.ts, sin ninguna UI en Configuración para cambiarlas — quedaban
// pegadas siempre en su default. Este módulo centraliza todo en un solo
// objeto (mismo patrón que player-bar-config.ts) para que Configuración
// pueda leerlas/escribirlas.

export type CinemaWakeMode = "move" | "click";
export type CinemaAutoSwitchMode = "manual" | "time" | "track";
export type CinemaOpacityMode = "hideWithControls" | "semiAlways" | "opaqueAlways";
export type CinemaTransportExtraId = "shuffle" | "repeat";
export type CinemaTransportSide = "left" | "center" | "right";
/** Punto (reporte del usuario: el visualizador completo sigue lageando en
 *  esta máquina Linux incluso reducido) — motor alternativo, sin WebGL:
 *  "full" es Butterchurn (presets reales, el de siempre); "light" son
 *  barras reactivas simples por Canvas2D (mismo motor que ya usa la barra
 *  de progreso en su estilo "reactivo") — mucho más liviano porque nunca
 *  toca WebGL, a costa de no tener presets de verdad. */
export type CinemaVisualizerEngine = "full" | "light";
/** Calidad del visualizador completo: resolución interna y tope de cuadros
 *  por segundo. "high" = resolución completa a 60 cuadros; "medium" = 70%
 *  de resolución a 60; "low" = mitad de resolución a 30. */
export type CinemaVisualizerQuality = "high" | "medium" | "low";

/** Qué se ve detrás: el visualizador, el visualizador difuminado, la portada grande o el fondo liso. */
export type CinemaBackground = "normal" | "blurred" | "hidden" | "hiddenNoCover";
export type CoverLayout = "center" | "left" | "right";
export type CoverShape = "square" | "round" | "vinyl";
export type CoverBackdrop = "blur" | "gradient" | "black";
export type BlackStyle = "black" | "cover" | "aurora" | "sunset" | "ocean" | "forest" | "violet" | "custom";
export type SpinSpeed = "slow" | "normal" | "fast";

export interface CinemaSettings {
  /** Segundos sin actividad antes de ocultar controles. 0 = nunca ocultar. */
  autoHideSecs: number;
  /** Qué gesto vuelve a mostrar los controles una vez ocultos. */
  wakeMode: CinemaWakeMode;
  /** Cómo cambia de visualizador solo: nunca / cada X tiempo / con cada canción. */
  autoSwitchMode: CinemaAutoSwitchMode;
  autoSwitchIntervalSecs: number;
  /**
   * A cuántas líneas de distancia de la activa la letra empieza a
   * desaparecer del todo (opacity 0). 0 = nunca desaparecer, todas las
   * líneas quedan tenues pero visibles.
   */
  lyricsFadeLines: number;
  /**
   * Punto 6: además del límite duro de arriba, cuanto más lejos esté una
   * línea de la activa, más difuminada se ve (no solo más tenue) —
   * apagable acá si se prefiere el look anterior (solo opacidad).
   */
  lyricsBlurEnabled: boolean;
  /** Cuánto desenfoque (px) tiene la línea más lejana todavía visible. */
  lyricsBlurMaxPx: number;
  /** Escala de tamaño de la letra (Ctrl+Scroll en el visualizador, punto 16). */
  lyricsFontScale: number;
  /** Botones extra (aparte de anterior/pausa/siguiente) y su orden. */
  transportExtras: CinemaTransportExtraId[];
  /** De qué lado quedan agrupados los botones de transporte. */
  transportSide: CinemaTransportSide;
  /** Cómo se comportan los controles frente al auto-ocultado. */
  opacityMode: CinemaOpacityMode;
  /** Punto 121: evita que Windows dispare el protector de pantalla o apague
   *  la pantalla mientras el modo cine está abierto. */
  preventScreensaver: boolean;
  /** La portada, el título y el artista siguen a la vista aunque los controles se oculten. */
  keepNowPlaying: boolean;
  /** Con los controles "siempre semitransparentes", cuánto se ven (10 a 90 %). */
  semiOpacity: number;
  /** Fondo con el que abre el modo cine: el último usado o uno fijo. */
  openWith: "last" | CinemaBackground;
  // Modo portada.
  coverLayout: CoverLayout;
  coverShape: CoverShape;
  coverSpin: boolean;
  spinSpeed: SpinSpeed;
  /** Tamaño de la portada, en % del alto de la ventana (25 a 90). */
  coverScale: number;
  coverBackdrop: CoverBackdrop;
  /** Título y artista debajo de la portada (en lugar de arriba a la izquierda). */
  coverCaption: boolean;
  // Modo negro.
  blackStyle: BlackStyle;
  blackMotion: boolean;
  /** Los colores propios del modo negro: fondo y dos manchas. */
  blackColors: [string, string, string];
  /** Punto 126 (reporte del usuario): al cambiar de visualizador (flechas,
   *  auto-cambio, doble clic de canción) — en orden fijo (el que ya traía
   *  la lista) o salteando a uno al azar cada vez. */
  autoSwitchRandom: boolean;
  /** Ver el comentario grande en `CinemaVisualizerEngine` más arriba. */
  visualizerEngine: CinemaVisualizerEngine;
  visualizerQuality: CinemaVisualizerQuality;
}

export const CINEMA_EXTRA_LABELS: Record<CinemaTransportExtraId, string> = {
  shuffle: "Aleatorio",
  repeat: "Repetir",
};

export const DEFAULT_CINEMA_SETTINGS: CinemaSettings = {
  autoHideSecs: 4,
  wakeMode: "move",
  autoSwitchMode: "manual",
  autoSwitchIntervalSecs: 30,
  lyricsFadeLines: 4,
  lyricsBlurEnabled: true,
  lyricsBlurMaxPx: 3,
  lyricsFontScale: 1,
  transportExtras: ["shuffle", "repeat"],
  transportSide: "left",
  opacityMode: "hideWithControls",
  preventScreensaver: true,
  keepNowPlaying: false,
  semiOpacity: 45,
  openWith: "last",
  coverLayout: "center",
  coverShape: "square",
  coverSpin: true,
  spinSpeed: "normal",
  coverScale: 46,
  coverBackdrop: "blur",
  coverCaption: false,
  blackStyle: "black",
  blackMotion: true,
  blackColors: ["#05060A", "#3B6CFF", "#B23BFF"],
  autoSwitchRandom: false,
  visualizerEngine: "full",
  visualizerQuality: "high",
};

const KEY = "sonora:cinemaSettings";

export function getCinemaSettings(): CinemaSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const merged = { ...DEFAULT_CINEMA_SETTINGS, ...raw };
    // "Portada como vinilo" (hasta la 0.1.4) era una portada redonda que giraba.
    if (raw.vinylCoverEnabled && !("coverShape" in raw)) merged.coverShape = "round";
    // Punto (reporte del usuario: lag de verdad con el motor completo en
    // esta máquina — WebGL corre por software, ver el comentario grande
    // en cinema.ts) — si todavía no eligió nada a mano (`raw` no trae la
    // clave), el default sensato en Linux es el motor liviano; en
    // Windows/Mac (GPU de verdad) el completo sigue siendo el default de
    // siempre. Una vez que el usuario elige algo a mano, eso se respeta
    // siempre — esto SOLO decide el default de un perfil nuevo.
    if (!("visualizerEngine" in raw) && document.body.classList.contains("is-software-render")) {
      merged.visualizerEngine = "light";
    }
    // Hasta aquí había tres tamaños fijos.
    if (raw.coverSize && !("coverScale" in raw)) merged.coverScale = { s: 32, m: 46, l: 62 }[raw.coverSize as "s" | "m" | "l"] ?? 46;
    return merged;
  } catch {
    return { ...DEFAULT_CINEMA_SETTINGS };
  }
}

export function saveCinemaSettings(patch: Partial<CinemaSettings>): CinemaSettings {
  const next = { ...getCinemaSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent("sonora:cinema-settings-changed"));
  return next;
}

// Punto 42: recordar el último visualizador (preset de Butterchurn) usado,
// para no caer en uno al azar cada vez que se abre el modo cine.
const LAST_PRESET_KEY = "sonora:cinemaLastPreset";

export function getLastPresetName(): string | null {
  return localStorage.getItem(LAST_PRESET_KEY);
}

export function saveLastPresetName(name: string) {
  localStorage.setItem(LAST_PRESET_KEY, name);
}

// Lo que se elige con los botones del propio modo cine (fondo, letra, filtros) se recuerda entre aperturas. Va
// aparte de los ajustes: guardarlo no debe avisar "cambió la configuración".
export interface CinemaState {
  background: CinemaBackground;
  lyrics: boolean;
  reactiveFilter: "off" | "reactive" | "strong";
  favFilter: "off" | "favOnly" | "neutralOnly";
}

const STATE_KEY = "sonora:cinemaState";
const DEFAULT_STATE: CinemaState = { background: "normal", lyrics: true, reactiveFilter: "off", favFilter: "off" };

export function getCinemaState(): CinemaState {
  try {
    return { ...DEFAULT_STATE, ...JSON.parse(localStorage.getItem(STATE_KEY) ?? "{}") };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function saveCinemaState(patch: Partial<CinemaState>) {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify({ ...getCinemaState(), ...patch }));
  } catch {
    /* sin almacenamiento: vale hasta cerrar */
  }
}
