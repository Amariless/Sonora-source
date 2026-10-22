import type { IconName } from "./icons";

// Punto 4 (ronda C): antes "ver por" era fijo (artista/álbum/género, uno
// por uno hardcodeado en main.ts y library.ts) — ahora el usuario elige
// cuáles categorías quiere ver en la barra lateral, en qué orden, y puede
// sacar cualquiera (Configuración → Biblioteca). `field` es la columna real
// de `TrackRow` que se usa para agrupar.
export interface BrowseFieldDef {
  field: "artist" | "album" | "genre" | "album_artist" | "year" | "decade" | "quality" | "folder";
  label: string;
  icon: IconName;
}

export const AVAILABLE_BROWSE_FIELDS: BrowseFieldDef[] = [
  { field: "artist", label: "Artistas", icon: "user" },
  { field: "album", label: "Álbumes", icon: "disc3" },
  { field: "genre", label: "Géneros", icon: "tag" },
  // "Artista del álbum" (album_artist) es el artista "oficial" de un álbum
  // completo cuando difiere del artista de cada canción — el caso típico
  // es un álbum de varios artistas (soundtrack, compilado) o una canción
  // con invitado: "Álbum: Recopilación Rock 80s" (album_artist) vs.
  // "Artista: Queen" (artist) en una sola canción de esa recopilación.
  { field: "album_artist", label: "Artistas del álbum", icon: "mic" },
  { field: "year", label: "Años", icon: "calendar" },
  { field: "decade", label: "Décadas", icon: "clock" },
  { field: "quality", label: "Calidad de audio", icon: "sparkles" },
  { field: "folder", label: "Carpetas", icon: "folderOpen" },
];

export const DEFAULT_CATEGORIES = ["artist", "album", "genre"];
const STORAGE_KEY = "sonora:browseCategories";

export function getBrowseFieldDef(field: string): BrowseFieldDef | undefined {
  return AVAILABLE_BROWSE_FIELDS.find((d) => d.field === field);
}

/** Lista ordenada de fields activos — el orden acá es el orden en la barra lateral. */
export function getBrowseCategories(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [...DEFAULT_CATEGORIES];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_CATEGORIES];
    // Descarta ids que ya no existan (versión vieja guardada con un campo
    // que dejó de estar disponible).
    const valid = parsed.filter((f): f is string => typeof f === "string" && !!getBrowseFieldDef(f));
    // Si el filtrado dejó todo afuera pero había algo guardado (ids viejos/
    // inválidos, no un vacío a propósito), es un accidente — volvemos al
    // default en vez de dejar la barra lateral sin categorías. Un array
    // vacío guardado tal cual (el usuario apagó todo a mano) sí se respeta.
    if (valid.length === 0 && parsed.length > 0) return [...DEFAULT_CATEGORIES];
    return valid;
  } catch {
    return [...DEFAULT_CATEGORIES];
  }
}

export function saveBrowseCategories(fields: string[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(fields));
}
