import { convertFileSrc } from "@tauri-apps/api/core";
import { api, type Theme } from "./invoke";
import { deferEffect } from "./settings-pending";

const KEYS = {
  fontBody: "sonora:appearance:fontBody",
  rowPadding: "sonora:appearance:rowPadding",
  cornerRadius: "sonora:appearance:cornerRadius",
  sidebarWidth: "sonora:appearance:sidebarWidth",
  titlebarHeight: "sonora:appearance:titlebarHeight",
  coverSize: "sonora:appearance:coverSize",
  groupThumbSize: "sonora:appearance:groupThumbSize",
  seekBarThickness: "sonora:appearance:seekBarThickness",
  transitionSpeed: "sonora:appearance:transitionSpeed",
  rowFadePx: "sonora:appearance:rowFadePx",
};

const CSS_VAR_MAP: Record<keyof typeof KEYS, string> = {
  fontBody: "--font-body",
  rowPadding: "--row-padding",
  cornerRadius: "--radius",
  sidebarWidth: "--sidebar-width",
  titlebarHeight: "--titlebar-height",
  coverSize: "--cover-size",
  groupThumbSize: "--group-thumb-size",
  seekBarThickness: "--seek-bar-thickness",
  transitionSpeed: "--duration-fast",
  rowFadePx: "--track-row-fade-px",
};

const UNIT_MAP: Partial<Record<keyof typeof KEYS, string>> = {
  transitionSpeed: "ms",
};

// Punto 10 (ronda D): Roboto/Poppins/Nunito quedaron afuera — ninguna de
// las tres se cargaba de verdad (no estaban en el link de Google Fonts de
// index.html), así que elegirlas caía en la fuente del sistema por
// default sin que se notara ningún cambio real; de ahí que "todas se
// vieran iguales". La lista de abajo son todas fuentes que SÍ se cargan
// (ver index.html), elegidas para que se note la diferencia entre ellas a
// simple vista, no solo variaciones chicas del mismo estilo grotesco.
export const FONT_OPTIONS = [
  "Inter",
  "Space Grotesk",
  "Outfit",
  "Bricolage Grotesque",
  "Comfortaa",
  "Fraunces",
  "JetBrains Mono",
  "IBM Plex Mono",
  "Segoe UI",
  "Tahoma",
  "Verdana",
];

export function isFontLocked(theme: Theme): { locked: boolean; reason?: string } {
  if (theme.extra["lock_font"] === "true") {
    return { locked: true, reason: theme.extra["lock_font_reason"] };
  }
  return { locked: false };
}

/// Aplica los overrides guardados por el usuario (si los hay) por encima
/// de los valores que puso el tema activo. Se llama después de
/// `applyTheme()`. Si el tema bloquea la fuente, no se sobreescribe.
export function applyAppearanceOverrides(theme: Theme) {
  const root = document.documentElement.style;

  const font = localStorage.getItem(KEYS.fontBody);
  if (font && !isFontLocked(theme).locked) {
    root.setProperty("--font-body", `"${font}", sans-serif`);
  }

  const rowPadding = localStorage.getItem(KEYS.rowPadding);
  if (rowPadding) root.setProperty("--row-padding", `${rowPadding}px`);

  const cornerRadius = localStorage.getItem(KEYS.cornerRadius);
  if (cornerRadius) root.setProperty("--radius", `${cornerRadius}px`);

  const sidebarWidth = localStorage.getItem(KEYS.sidebarWidth);
  if (sidebarWidth) root.setProperty("--sidebar-width", `${sidebarWidth}px`);

  const titlebarHeight = localStorage.getItem(KEYS.titlebarHeight);
  if (titlebarHeight) root.setProperty("--titlebar-height", `${titlebarHeight}px`);

  const coverSize = localStorage.getItem(KEYS.coverSize);
  if (coverSize) root.setProperty("--cover-size", `${coverSize}px`);

  const groupThumbSize = localStorage.getItem(KEYS.groupThumbSize);
  if (groupThumbSize) root.setProperty("--group-thumb-size", `${groupThumbSize}px`);

  const seekBarThickness = localStorage.getItem(KEYS.seekBarThickness);
  if (seekBarThickness) root.setProperty("--seek-bar-thickness", `${seekBarThickness}px`);

  const rowFadePx = localStorage.getItem(KEYS.rowFadePx);
  if (rowFadePx) root.setProperty("--track-row-fade-px", `${rowFadePx}px`);

  const transitionSpeed = localStorage.getItem(KEYS.transitionSpeed);
  if (transitionSpeed) {
    root.setProperty("--duration-fast", `${transitionSpeed}ms`);
    root.setProperty("--duration-medium", `${Number(transitionSpeed) * 2}ms`);
  }

  // Punto (bloque de personalización, ronda H): negrita y scrollbars finas
  // no son variables CSS por tema — se reaplican acá mismo porque este es
  // el único punto que YA se llama de una en el arranque de las dos
  // ventanas (ver theme-engine.ts).
  applyBoldFont();
  applyThinScrollbars();
  applySmoothScroll();
  resetBrokenUiScale();
}

// Punto (reporte urgente del usuario): "Tamaño de la interfaz" (zoom de
// página) se sacó por completo — a diferencia de rem/em, `zoom` en
// Chromium no reconcilia el tamaño real de la ventana nativa (fija, la
// controla Tauri) con el viewport lógico que ve el CSS: por debajo de
// 100% dejaba una franja vacía (pintada del fondo de la ventana, no de la
// app — de ahí que se viera "negra") del lado que sobraba, y por encima de
// 100% el contenido se desbordaba y se comía la barra de título o la de
// reproducción según cuál quedara más cerca del borde. Esto limpia
// cualquier valor guardado de una versión anterior para que a quien ya lo
// haya tocado se le arregle solo, sin tener que ir a buscar el control
// (que ya no existe) para volver a ponerlo en 100%.
function resetBrokenUiScale() {
  const KEY = "sonora:appearance:uiScale";
  if (localStorage.getItem(KEY) !== null) localStorage.removeItem(KEY);
  (document.documentElement.style as unknown as { zoom: string }).zoom = "";
}

export function setFontBody(font: string | null) {
  if (font) localStorage.setItem(KEYS.fontBody, font);
  else localStorage.removeItem(KEYS.fontBody);
}
export function getFontBody(): string | null {
  return localStorage.getItem(KEYS.fontBody);
}

export function setAppearanceVar(key: keyof typeof KEYS, value: number) {
  localStorage.setItem(KEYS[key], String(value));
  const unit = key === "fontBody" ? "" : (UNIT_MAP[key] ?? "px");
  document.documentElement.style.setProperty(CSS_VAR_MAP[key], `${value}${unit}`);
  if (key === "transitionSpeed") {
    document.documentElement.style.setProperty("--duration-medium", `${value * 2}ms`);
  }
  // Algunos controles (ej. la onda de la barra de progreso) necesitan
  // recalcular un <canvas> cuando cambia el tamaño real en pantalla, algo
  // que cambiar la variable CSS sola no dispara.
  window.dispatchEvent(new CustomEvent("sonora:appearance-var-changed", { detail: key }));
}

export function getAppearanceVar(key: keyof typeof KEYS, fallback: number): number {
  const raw = localStorage.getItem(KEYS[key]);
  return raw ? Number(raw) : fallback;
}

export interface CustomFont {
  name: string;
  path: string;
}

const CUSTOM_FONTS_KEY = "sonora:appearance:customFonts";

export function getCustomFonts(): CustomFont[] {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_FONTS_KEY) ?? "[]");
  } catch {
    return [];
  }
}

let customFontStyleEl: HTMLStyleElement | null = null;
function injectCustomFontFace(font: CustomFont) {
  if (!customFontStyleEl) {
    customFontStyleEl = document.createElement("style");
    document.head.appendChild(customFontStyleEl);
  }
  customFontStyleEl.appendChild(
    document.createTextNode(`@font-face { font-family: "${font.name}"; src: url("${convertFileSrc(font.path)}"); }`)
  );
}

export function addCustomFont(font: CustomFont) {
  const fonts = getCustomFonts();
  if (fonts.some((f) => f.name === font.name)) return;
  fonts.push(font);
  localStorage.setItem(CUSTOM_FONTS_KEY, JSON.stringify(fonts));
  injectCustomFontFace(font);
}

export function removeCustomFont(name: string) {
  localStorage.setItem(CUSTOM_FONTS_KEY, JSON.stringify(getCustomFonts().filter((f) => f.name !== name)));
}

/// Se llama una vez al arrancar la app (y al abrir Configuración) para que
/// las fuentes agregadas por el usuario estén disponibles como @font-face
/// antes de que algo intente usarlas.
export function loadAllCustomFontFaces() {
  for (const font of getCustomFonts()) injectCustomFontFace(font);
}

// Punto (bloque de personalización, ronda H): fuente en negrita — a
// diferencia del tamaño de arriba, esto SÍ se puede resolver con una clase
// en <body> + `!important` bien acotado, sin tocar cientos de reglas de
// font-weight sueltas por todo global.css.
const BOLD_FONT_KEY = "sonora:appearance:boldFont";

export function getBoldFontEnabled(): boolean {
  return localStorage.getItem(BOLD_FONT_KEY) === "true";
}

export function applyBoldFont(enabled: boolean = getBoldFontEnabled()): void {
  document.body.classList.toggle("bold-font-enabled", enabled);
}

export function setBoldFontEnabled(enabled: boolean): void {
  localStorage.setItem(BOLD_FONT_KEY, String(enabled));
  applyBoldFont(enabled);
}

// Punto (bloque de personalización, ronda H): scrollbars finas — igual
// patrón, clase en <body> que angosta el ::-webkit-scrollbar global.
const THIN_SCROLLBARS_KEY = "sonora:appearance:thinScrollbars";

export function getThinScrollbarsEnabled(): boolean {
  return localStorage.getItem(THIN_SCROLLBARS_KEY) === "true";
}

export function applyThinScrollbars(enabled: boolean = getThinScrollbarsEnabled()): void {
  document.body.classList.toggle("thin-scrollbars", enabled);
}

export function setThinScrollbarsEnabled(enabled: boolean): void {
  localStorage.setItem(THIN_SCROLLBARS_KEY, String(enabled));
  applyThinScrollbars(enabled);
}

// Portada pequeña junto al título en la lista de canciones (miniatura chica: más liviana que la original).
const TITLE_COVER_KEY = "sonora:appearance:titleCover";

export function getTitleCoverEnabled(): boolean {
  return localStorage.getItem(TITLE_COVER_KEY) === "true";
}

export function setTitleCoverEnabled(enabled: boolean): void {
  localStorage.setItem(TITLE_COVER_KEY, String(enabled));
}

// Scroll de la rueda: suave (con inercia) o por saltos. Por defecto suave.
const SMOOTH_SCROLL_KEY = "sonora:appearance:smoothScroll";

export function getSmoothScrollEnabled(): boolean {
  return localStorage.getItem(SMOOTH_SCROLL_KEY) !== "false";
}

export function applySmoothScroll(enabled: boolean = getSmoothScrollEnabled()): void {
  void api.setSmoothScrolling(enabled).catch(() => {});
}

export function setSmoothScrollEnabled(enabled: boolean): void {
  localStorage.setItem(SMOOTH_SCROLL_KEY, String(enabled));
  // El ajuste nativo se aplica al pulsar "Aplicar" (ver settings-pending.ts).
  deferEffect("smooth-scroll", [SMOOTH_SCROLL_KEY], () => applySmoothScroll());
}
