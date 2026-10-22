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
  { id: "recent", label: "Añadidas recientemente", icon: "clock" },
  { id: "forgotten", label: "Redescubrimientos", icon: "sunrise" },
  // Punto (ronda H, continuación): dos auto-playlists nuevas, mismo
  // criterio que las 3 de arriba (se calculan solas, sin archivo).
  { id: "favorites", label: "Favoritas", icon: "heart" },
  { id: "unplayed", label: "Nunca escuchadas", icon: "eyeOff" },
];

export const DEFAULT_IDS = ["top", "recent", "forgotten"];
const STORAGE_KEY = "sonora:smartNavItems";

export function getSmartNavDef(id: string): SmartNavDef | undefined {
  return AVAILABLE_SMART_NAV.find((d) => d.id === id);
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
