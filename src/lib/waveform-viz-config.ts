// Punto 7 (reporte del usuario): la onda de la canción (SeekBarStyle
// "waveform" en player-bar-config.ts) no tenía ningún ajuste propio, a
// diferencia del mini-visualizador reactivo (ver reactive-viz-config.ts,
// mismo criterio de 3 sliders). El backend siempre manda 200 picos fijos
// (ver get_waveform_peaks en commands.rs) — achicar la cantidad de barras
// mostradas es puro remuestreo del lado del cliente (agrupar de a varios
// picos en una sola barra), sin tener que volver a pedirle nada a Rust ni
// invalidar el cache de picos ya calculados.

export interface WaveformVizSettings {
  // Bug real (reporte del usuario): esto era antes una CANTIDAD fija de
  // barras — se veía bien a un tamaño de ventana/resolución puntual, pero
  // "se dañaba completamente" al cambiar de resolución (la misma cantidad
  // fija, repartida en un ancho distinto, se ve gorda o flaca en vez de
  // mantener el mismo aspecto). Ahora se guarda el ANCHO objetivo de cada
  // barra en píxeles reales — la cantidad de barras (y cuántos de los 200
  // picos del backend se agrupan en cada una) se recalcula sola en cada
  // resize (ver computeBarCount en reactive-viz-config.ts, mismo helper
  // compartido), así el aspecto visual se mantiene consistente sin
  // importar cuánto ancho haya.
  /** Ancho objetivo de cada barra + su espacio, en píxeles reales. */
  barWidthPx: number;
  /** Multiplicador de alto de cada barra — sube el contraste entre picos y valles. */
  amplitude: number;
  /** Qué fracción del ancho de cada barra queda como espacio vacío (0 = pegadas). */
  gapRatio: number;
}

export const DEFAULT_WAVEFORM_VIZ_SETTINGS: WaveformVizSettings = {
  barWidthPx: 4,
  amplitude: 1,
  gapRatio: 0.25,
};

const KEY = "sonora:waveformVizSettings";

export function getWaveformVizSettings(): WaveformVizSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...DEFAULT_WAVEFORM_VIZ_SETTINGS, ...raw };
  } catch {
    return { ...DEFAULT_WAVEFORM_VIZ_SETTINGS };
  }
}

export function saveWaveformVizSettings(patch: Partial<WaveformVizSettings>): WaveformVizSettings {
  const next = { ...getWaveformVizSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent("sonora:waveform-viz-changed"));
  return next;
}
