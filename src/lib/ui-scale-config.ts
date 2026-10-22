// Punto (rediseño visual, pedido del usuario: "que el programa se adapte
// mejor a escalas más grandes"): esto NO es el mismo mecanismo que se
// sacó antes por roto (ver el comentario grande de `resetBrokenUiScale()`
// en appearance-store.ts) — usa una clave de localStorage distinta a
// propósito, y a diferencia de aquel intento, quien aplica la escala
// (main.ts) también redimensiona la ventana real de Tauri en el mismo
// momento (ver `applyUiScale`), así que el viewport CSS y el tamaño nativo
// de la ventana quedan de acuerdo — la franja en blanco / el recorte de
// contenido pasaba justo porque antes no se hacía esto.
const KEY = "sonora:uiScale";

export const UI_SCALE_OPTIONS = [100, 110, 125, 150] as const;
export type UiScale = (typeof UI_SCALE_OPTIONS)[number];

export function getUiScale(): UiScale {
  const raw = Number(localStorage.getItem(KEY));
  return (UI_SCALE_OPTIONS as readonly number[]).includes(raw) ? (raw as UiScale) : 100;
}

export function setUiScale(scale: UiScale): void {
  localStorage.setItem(KEY, String(scale));
}

// Mismo tamaño "normal" que ya usa title-bar.ts (NORMAL_SIZE), pero
// escalado — un solo lugar para este cálculo, para que main.ts (al
// arrancar o al cambiar la escala desde Configuración) y title-bar.ts (al
// salir del modo compacto) siempre coincidan en qué tamaño le corresponde
// a la ventana normal con la escala activa.
const BASE_WIDTH = 1280;
const BASE_HEIGHT = 800;

export function scaledNormalSize(scale: UiScale = getUiScale()): { width: number; height: number } {
  return { width: Math.round((BASE_WIDTH * scale) / 100), height: Math.round((BASE_HEIGHT * scale) / 100) };
}
