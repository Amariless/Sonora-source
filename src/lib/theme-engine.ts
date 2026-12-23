import { listen } from "@tauri-apps/api/event";
import { api, type Theme } from "./invoke";
import { applyAppearanceOverrides } from "./appearance-store";
import { withActiveRecolor } from "./theme-recolor-store";

/// Escribe los tokens de color/tipografía/radio de un Theme como variables
/// CSS en :root. Es el único lugar donde un tema "toca" el DOM — el resto
/// de la UI simplemente usa var(--color-...) y no le importa si el tema es
/// nativo o vino de un .wsz importado.
///
/// `persist` controla si esto pasa a ser "el tema de la app" (se guarda en
/// sonora:lastThemeId, y las demás ventanas lo copian) — en `false` para el
/// caso del skin propio del mini-reproductor (punto J), que pinta la
/// pantalla pero no debe pisar cuál es el tema "real" de la ventana normal.
let currentTheme: Theme | null = null;

export function applyTheme(theme: Theme, persist: boolean = true) {
  const root = document.documentElement.style;
  root.setProperty("--color-bg", theme.colors.background);
  root.setProperty("--color-surface", theme.colors.surface);
  root.setProperty("--color-surface-elevated", theme.colors.surface_elevated);
  root.setProperty("--color-text-primary", theme.colors.text_primary);
  root.setProperty("--color-text-secondary", theme.colors.text_secondary);
  root.setProperty("--color-accent", theme.colors.accent);
  root.setProperty("--color-accent-secondary", theme.colors.accent_secondary);
  // Los resplandores salen del acento (antes eran un naranja fijo en theme.css y, con un acento propio, seguían
  // naranjas en sombras y halos).
  root.setProperty("--color-accent-glow", `color-mix(in srgb, ${theme.colors.accent} 35%, transparent)`);
  root.setProperty("--color-accent-secondary-glow", `color-mix(in srgb, ${theme.colors.accent_secondary} 35%, transparent)`);
  root.setProperty("--color-border", theme.colors.border);
  root.setProperty("--color-titlebar-bg", theme.extra["titlebar_bg"] ?? theme.colors.surface);
  // Punto 14 (ronda C): igual que titlebar_bg, pero para la barra de
  // reproducción — algunos temas estructurales (Aero, PS2) la quieren
  // translúcida ("vidrio") sobre un fondo animado, en vez del sólido de
  // siempre; el resto de la app sigue usando --color-surface tal cual.
  root.setProperty("--color-playerbar-bg", theme.extra["playerbar_bg"] ?? theme.colors.surface);
  root.setProperty("--color-sidebar-bg", theme.extra["sidebar_bg"] ?? theme.colors.surface);
  root.setProperty("--radius", `${theme.corner_radius_px}px`);

  if (theme.font_display) root.setProperty("--font-display", `"${theme.font_display}", sans-serif`);
  if (theme.font_body) root.setProperty("--font-body", `"${theme.font_body}", sans-serif`);

  document.documentElement.dataset.theme = theme.id;
  document.documentElement.dataset.themeSource = theme.source;
  document.documentElement.dataset.scheme = theme.extra["scheme"] ?? (theme.id === "sonora-light" ? "light" : "dark");

  if (persist) localStorage.setItem("sonora:lastThemeId", theme.id);

  applyAppearanceOverrides(theme);

  currentTheme = theme;
  // Punto J (skins): player-bar.ts escucha esto para saber cuándo redibujar
  // los botones con los gráficos del skin activo (si los tiene).
  window.dispatchEvent(new CustomEvent("sonora:theme-applied", { detail: theme }));
}

/// El tema pintado ahora mismo en esta ventana — lo usa player-bar.ts para
/// saber si el tema activo trae gráficos de skin para los botones.
export function getCurrentTheme(): Theme | null {
  return currentTheme;
}

/// Busca entre los temas de fábrica y los importados (Winamp, o un
/// nativo personalizado guardado por el usuario) el que tenga este id.
async function resolveTheme(themeId: string | null): Promise<Theme | null> {
  const builtin = await api.getBuiltinThemes();
  const importedRaw = localStorage.getItem("sonora:importedThemes");
  let imported: Theme[] = [];
  try {
    imported = importedRaw ? JSON.parse(importedRaw) : [];
  } catch {
    /* datos corruptos, se ignoran */
  }
  const found = [...builtin, ...imported].find((t) => t.id === themeId) ?? builtin[0] ?? null;
  return found ? withActiveRecolor(found) : null;
}

/// Carga y aplica el tema "principal" de la app (el elegido en Temas) — se
/// usa tanto en la ventana principal como en la de Configuración, para que
/// las dos arranquen con el mismo look.
///
/// Pintar el tema activo es LEER la elección, no hacerla: solo la ventana principal anota algo, y solo
/// cuando lo guardado no sirve (primera vez, o un tema que ya no existe). Antes se reescribía siempre, y
/// en Configuración eso quedaba como "cambio sin aplicar" que tapaba lo elegido después en la app: la
/// ventana se quedaba en el tema anterior (p. ej. clara con la app en oscuro).
export async function applyActiveTheme() {
  const saved = localStorage.getItem("sonora:lastThemeId");
  const theme = await resolveTheme(saved);
  if (!theme) return;
  const isSettings = new URLSearchParams(window.location.search).get("view") === "settings";
  applyTheme(theme, !isSettings && theme.id !== saved);
}

/** Con el tema «Sistema» puesto, lo vuelve a pintar cuando cambian los colores del escritorio. */
export function installSystemThemeSync() {
  let timer = 0;
  const repaint = () => {
    if (localStorage.getItem("sonora:lastThemeId") !== "system") return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void applyActiveTheme(), 120);
  };
  // Linux: avisa Rust. Windows: claro/oscuro llega por la consulta de medios y el acento se relee al volver.
  void listen("system-colors-changed", repaint);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", repaint);
  if (navigator.userAgent.includes("Windows")) window.addEventListener("focus", repaint);
}

/** ¿El tema elegido es un skin con gráficos propios (Winamp)? Esos dibujan su propio mini reproductor. */
export async function activeThemeHasSkin(): Promise<boolean> {
  const theme = await resolveTheme(localStorage.getItem("sonora:lastThemeId"));
  return !!theme && theme.assets.length > 0;
}

/// Los assets gráficos de un skin importado (botones/sliders recortados de
/// un spritesheet) se aplican por control puntual desde el componente que
/// renderiza ese control (ver player-bar.ts), no acá — este módulo solo
/// maneja la parte de tokens de color/tipografía que afecta a toda la app.
export function findAssetImage(theme: Theme, control: string): SkinAssetLookup | null {
  const asset = theme.assets.find((a) => a.control === control);
  if (!asset) return null;
  return { path: asset.image_path, rect: asset.sprite_rect };
}

export interface SkinAssetLookup {
  path: string;
  rect: [number, number, number, number] | null;
}
