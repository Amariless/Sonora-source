// Punto 7 (continuación, reporte del usuario): la línea clásica de la
// barra de progreso (SeekBarStyle "line") no tenía ningún ajuste propio,
// a diferencia de la onda y el mini-visualizador reactivo — mismo
// criterio de 3 sliders, aplicados como variables CSS (ver
// applyLineVizSettings, llamado desde player-bar.ts).

export interface LineVizSettings {
  /** Diámetro del círculo que marca la posición actual — 0 lo oculta del todo. */
  handleSize: number;
  /** Qué tan marcado es el resplandor de color alrededor de la parte ya reproducida. */
  glowStrength: number;
  /** Qué tan redondeadas quedan las puntas de la barra (0 = cuadradas). */
  roundness: number;
}

export const DEFAULT_LINE_VIZ_SETTINGS: LineVizSettings = {
  handleSize: 12,
  glowStrength: 8,
  roundness: 3,
};

const KEY = "sonora:lineVizSettings";

export function getLineVizSettings(): LineVizSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...DEFAULT_LINE_VIZ_SETTINGS, ...raw };
  } catch {
    return { ...DEFAULT_LINE_VIZ_SETTINGS };
  }
}

export function saveLineVizSettings(patch: Partial<LineVizSettings>): LineVizSettings {
  const next = { ...getLineVizSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  applyLineVizSettings(next);
  window.dispatchEvent(new CustomEvent("sonora:line-viz-changed"));
  return next;
}

export function applyLineVizSettings(settings: LineVizSettings = getLineVizSettings()): void {
  const root = document.documentElement.style;
  root.setProperty("--line-seek-handle-size", `${Math.max(1, settings.handleSize)}px`);
  root.setProperty("--line-seek-glow", `${settings.glowStrength}px`);
  root.setProperty("--line-seek-radius", `${settings.roundness}px`);
  // handleSize 0 = "sin manija" — un círculo de 0px igual dejaría ver su
  // aro de resplandor (box-shadow), así que se oculta del todo en vez de
  // solo achicarlo a nada.
  document.querySelectorAll<HTMLElement>(".seek-bar__handle").forEach((el) => {
    el.style.display = settings.handleSize <= 0 ? "none" : "";
  });
}
