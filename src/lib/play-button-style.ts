// Estilo del botón de reproducir (Configuración → Apariencia). Se guarda aparte de los temas: el elegido manda sobre el
// aspecto que cada tema le da al botón. "icon" es el de siempre (sin atributo en <body>, así los temas no cambian).

import { releaseThemeShape, themeShape } from "./theme-shape";

export type PlayButtonStyle = "icon" | "filled" | "solid" | "light" | "ring" | "accentRing" | "soft" | "square" | "pill";

export const PLAY_BUTTON_STYLES: { id: PlayButtonStyle; label: string }[] = [
  { id: "icon", label: "Solo icono" },
  { id: "filled", label: "Icono relleno" },
  { id: "solid", label: "Círculo de color" },
  { id: "light", label: "Círculo claro" },
  { id: "ring", label: "Aro" },
  { id: "accentRing", label: "Aro de color" },
  { id: "soft", label: "Cuadrado suave" },
  { id: "square", label: "Cuadrado de color" },
  { id: "pill", label: "Píldora" },
];

export const PLAY_BUTTON_STYLE_KEY = "sonora:appearance:playButtonStyle";
export const DEFAULT_PLAY_BUTTON_STYLE: PlayButtonStyle = "icon";

export function getPlayButtonStyle(): PlayButtonStyle {
  const v = themeShape().playButton ?? localStorage.getItem(PLAY_BUTTON_STYLE_KEY);
  return PLAY_BUTTON_STYLES.some((s) => s.id === v) ? (v as PlayButtonStyle) : DEFAULT_PLAY_BUTTON_STYLE;
}

export function setPlayButtonStyle(style: PlayButtonStyle): void {
  releaseThemeShape();
  localStorage.setItem(PLAY_BUTTON_STYLE_KEY, style);
}

/** Pone el estilo en <body> (la ventana principal lo llama al arrancar y cuando Configuración aplica un cambio). */
export function applyPlayButtonStyle(style: PlayButtonStyle = getPlayButtonStyle()): void {
  if (style === "icon") document.body.removeAttribute("data-play-style");
  else document.body.setAttribute("data-play-style", style);
}
