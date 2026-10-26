// Punto 115 (repesca, reporte del usuario): el mini-visualizador reactivo
// ahora es un estilo más de la barra de progreso (junto a "línea"/"onda",
// ver player-bar-config.ts SeekBarStyle) en vez de un toggle aparte
// superpuesto a la línea clásica — se veía feo de fondo y no avanzaba con
// la canción como la onda sí hace. Acá solo quedan sus 3 ajustes finos.

export interface ReactiveVizSettings {
  // Bug real (reporte del usuario): esto era antes una CANTIDAD fija de
  // barras — se veía bien a un tamaño de ventana/resolución puntual, pero
  // "se dañaba completamente" al cambiar de resolución o simplemente
  // redimensionar la ventana (la misma cantidad fija, repartida en un
  // ancho distinto, se ve gorda o flaca en vez de mantener el mismo
  // aspecto). Ahora se guarda el ANCHO objetivo de cada barra (+ su
  // espacio) en píxeles reales de pantalla — la cantidad de barras se
  // recalcula sola en cada resize dividiendo el ancho disponible por
  // esto (ver computeBarCount más abajo), así el aspecto visual se
  // mantiene consistente sin importar cuánto ancho haya.
  /** Ancho objetivo de cada barra + su espacio, en píxeles reales. */
  barWidthPx: number;
  /** Multiplicador de qué tan alto salta cada barra por el mismo nivel de audio. */
  sensitivity: number;
  /** Qué tan rápido baja cada barra después de un pico — más alto, más "nervioso". */
  decaySpeed: number;
  /** Cuadros por segundo del visualizador: 60 es más fluido, 30 gasta la mitad de CPU/GPU. */
  fps: 30 | 60;
}

export const DEFAULT_REACTIVE_VIZ_SETTINGS: ReactiveVizSettings = {
  barWidthPx: 8,
  sensitivity: 2.2,
  decaySpeed: 0.15,
  fps: 60,
};

const KEY = "sonora:reactiveVizSettings";

export function getReactiveVizSettings(): ReactiveVizSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...DEFAULT_REACTIVE_VIZ_SETTINGS, ...raw };
  } catch {
    return { ...DEFAULT_REACTIVE_VIZ_SETTINGS };
  }
}

export function saveReactiveVizSettings(patch: Partial<ReactiveVizSettings>): ReactiveVizSettings {
  const next = { ...getReactiveVizSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent("sonora:reactive-viz-changed"));
  return next;
}

/// Cuántas barras entran en `containerWidthPx` manteniendo el ancho
/// objetivo por barra — mínimo 6, para que una ventana angostísima no se
/// quede sin ninguna.
export function computeBarCount(containerWidthPx: number, barWidthPx: number): number {
  return Math.max(6, Math.round(containerWidthPx / Math.max(1, barWidthPx)));
}
