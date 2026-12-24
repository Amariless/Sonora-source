// Diseño de la barra de reproducción (Configuración → Apariencia). Los cuatro usan los mismos controles; cambia cómo
// se reparten (global.css, `body[data-bar-layout]`). "classic" es la de siempre y va sin atributo, así los temas no cambian.

import { releaseThemeShape, themeShape } from "./theme-shape";

export type PlayerBarLayout = "classic" | "wide" | "line" | "float";

export const PLAYER_BAR_LAYOUTS: { id: PlayerBarLayout; label: string }[] = [
  { id: "classic", label: "Clásica" },
  { id: "wide", label: "Onda de lado a lado" },
  { id: "line", label: "Una sola línea" },
  { id: "float", label: "Flotante con portada" },
];

export const PLAYER_BAR_LAYOUT_KEY = "sonora:appearance:playerBarLayout";
export const DEFAULT_PLAYER_BAR_LAYOUT: PlayerBarLayout = "classic";

export function getPlayerBarLayout(): PlayerBarLayout {
  const v = themeShape().bar ?? localStorage.getItem(PLAYER_BAR_LAYOUT_KEY);
  return PLAYER_BAR_LAYOUTS.some((l) => l.id === v) ? (v as PlayerBarLayout) : DEFAULT_PLAYER_BAR_LAYOUT;
}

export function setPlayerBarLayout(layout: PlayerBarLayout): void {
  releaseThemeShape();
  localStorage.setItem(PLAYER_BAR_LAYOUT_KEY, layout);
}

/** Pone el diseño en <body> (la ventana principal lo llama al arrancar y cuando Configuración lo cambia). */
export function applyPlayerBarLayout(layout: PlayerBarLayout = getPlayerBarLayout()): void {
  if (layout === "classic") document.body.removeAttribute("data-bar-layout");
  else document.body.setAttribute("data-bar-layout", layout);
}
