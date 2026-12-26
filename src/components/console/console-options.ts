// Lo que se elige del modo consola aparte del tema de pantalla: qué pestañas hay, si dan la vuelta, dónde sale
// el panel de la portada y con cuánta resolución se dibuja. Lo leen la consola y Configuración.
import type { IconName } from "../../lib/icons";
import { isLightMode } from "../../lib/perf-mode";

export const CONSOLE_HIDDEN_TABS_KEY = "sonora:consoleHiddenTabs";
export const CONSOLE_TAB_LOOP_KEY = "sonora:consoleTabLoop";
export const CONSOLE_PANEL_KEY = "sonora:consolePanel";
export const CONSOLE_RESOLUTION_KEY = "sonora:consoleResolution";
export const CONSOLE_OPTION_KEYS = [CONSOLE_HIDDEN_TABS_KEY, CONSOLE_TAB_LOOP_KEY, CONSOLE_PANEL_KEY, CONSOLE_RESOLUTION_KEY];

/** Las pestañas en su orden. `page` es el número que tienen en el tema de teletexto. */
export const CONSOLE_TABS: { id: string; label: string; icon: IconName; page: number }[] = [
  { id: "now", label: "Ahora suena", icon: "headphones", page: 100 },
  { id: "lyrics", label: "Letra", icon: "captions", page: 101 },
  { id: "search", label: "Buscar", icon: "search", page: 102 },
  { id: "songs", label: "Canciones", icon: "music", page: 200 },
  { id: "playlists", label: "Playlists", icon: "listMusic", page: 210 },
  { id: "artists", label: "Artistas", icon: "mic", page: 300 },
  { id: "albums", label: "Álbumes", icon: "disc3", page: 310 },
  { id: "genres", label: "Géneros", icon: "tag", page: 320 },
  { id: "favorites", label: "Favoritas", icon: "heart", page: 220 },
  { id: "queue", label: "Cola", icon: "listVideo", page: 110 },
  { id: "profile", label: "Perfil", icon: "user", page: 400 },
  { id: "screen", label: "Pantalla", icon: "monitor", page: 500 },
];
/** «Pantalla» no se puede quitar: desde ella se vuelven a poner las demás y se sale. */
export const FIXED_TAB = "screen";

export function hiddenTabs(): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(CONSOLE_HIDDEN_TABS_KEY) ?? "[]");
    return new Set(Array.isArray(list) ? list.filter((id) => id !== FIXED_TAB) : []);
  } catch {
    return new Set();
  }
}

export function setTabShown(id: string, shown: boolean) {
  if (id === FIXED_TAB) return;
  const hidden = hiddenTabs();
  if (shown) hidden.delete(id);
  else hidden.add(id);
  localStorage.setItem(CONSOLE_HIDDEN_TABS_KEY, JSON.stringify([...hidden]));
}

/** Si al pasar de la última pestaña se vuelve a la primera. */
export const tabsLoop = () => localStorage.getItem(CONSOLE_TAB_LOOP_KEY) === "1";
export const setTabsLoop = (on: boolean) => localStorage.setItem(CONSOLE_TAB_LOOP_KEY, on ? "1" : "0");

export type PanelMode = "now" | "all" | "never";
export const PANEL_MODES: { value: PanelMode; label: string }[] = [
  { value: "now", label: "Solo en «Ahora suena»" },
  { value: "all", label: "En todas las pestañas" },
  { value: "never", label: "Nunca" },
];
export function panelMode(): PanelMode {
  const value = localStorage.getItem(CONSOLE_PANEL_KEY);
  return value === "all" || value === "never" ? value : "now";
}
export const setPanelMode = (value: string) => localStorage.setItem(CONSOLE_PANEL_KEY, value);

export type Resolution = "classic" | "high" | "native";
export const RESOLUTIONS: { value: Resolution; label: string }[] = [
  { value: "classic", label: "De época (la más ligera)" },
  { value: "high", label: "Alta" },
  { value: "native", label: "La de tu pantalla" },
];
export function resolution(): Resolution {
  const value = localStorage.getItem(CONSOLE_RESOLUTION_KEY);
  if (value === "classic" || value === "high" || value === "native") return value;
  // Sin elegir: nítida, y en equipos modestos la de siempre.
  return isLightMode() ? "classic" : "native";
}
export const setResolution = (value: string) => localStorage.setItem(CONSOLE_RESOLUTION_KEY, value);

/** Puntos dibujados por cada punto de la maqueta, sabiendo cuántos píxeles de pantalla ocupa uno. */
export function density(devicePixelsPerPoint: number): number {
  const mode = resolution();
  if (mode === "classic") return 1;
  return Math.max(1, Math.min(mode === "high" ? 2 : 4, devicePixelsPerPoint));
}
