import type { IconName } from "./icons";

// Punto (ronda E): las 3 auto-playlists calculadas en vivo (no archivos,
// se recalculan solas desde estadísticas de reproducción) ahora se pueden
// activar/desactivar y reordenar en la barra lateral, igual que "ver por"
// (ver browse-categories-config.ts, mismo patrón).
export interface SmartNavDef {
  id: "top" | "recent" | "forgotten" | "favorites" | "unplayed";
  label: string;
  icon: IconName;
}

export const AVAILABLE_SMART_NAV: SmartNavDef[] = [
  { id: "top", label: "Más escuchadas", icon: "flame" },
  { id: "recent", label: "Recientes", icon: "clock" },
  { id: "forgotten", label: "Redescubrimientos", icon: "sunrise" },
  // Favoritas ya no es una inteligente: vive en el grupo de la Biblioteca (ver FAVORITES_NAV).
  { id: "unplayed", label: "Nunca escuchadas", icon: "eyeOff" },
];

/** Favoritas: aparece en el menú junto a «Biblioteca» (no entre las inteligentes). */
export const FAVORITES_NAV: SmartNavDef = { id: "favorites", label: "Favoritas", icon: "heart" };

export const DEFAULT_IDS = ["top", "recent", "forgotten"];
const STORAGE_KEY = "sonora:smartNavItems";

export function getSmartNavDef(id: string): SmartNavDef | undefined {
  return AVAILABLE_SMART_NAV.find((d) => d.id === id);
}

const FAV_SHOWN_KEY = "sonora:favoritesNavShown";

/** Quien ya tenía «Favoritas» entre las inteligentes la conserva, ahora junto a la Biblioteca. */
export function migrateFavoritesNav(): void {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (Array.isArray(raw) && raw.includes("favorites")) {
      localStorage.setItem(FAV_SHOWN_KEY, "1");
      localStorage.setItem(STORAGE_KEY, JSON.stringify(raw.filter((x) => x !== "favorites")));
    }
  } catch {
    /* valor dañado: getSmartNavItems ya lo trata */
  }
}

export function isFavoritesNavShown(): boolean {
  return localStorage.getItem(FAV_SHOWN_KEY) === "1";
}

export function getSmartNavItems(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [...DEFAULT_IDS];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_IDS];
    const valid = parsed.filter((f): f is string => typeof f === "string" && !!getSmartNavDef(f));
    // Mismo criterio que browse-categories-config.ts: solo cae al default
    // cuando el filtrado vació algo que SÍ tenía contenido guardado (ids
    // viejos/inválidos) — un array vacío guardado a propósito se respeta.
    if (valid.length === 0 && parsed.length > 0) return [...DEFAULT_IDS];
    return valid;
  } catch {
    return [...DEFAULT_IDS];
  }
}

export function saveSmartNavItems(ids: string[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(ids));
}
