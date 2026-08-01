// Punto 7: orden por defecto de la biblioteca (sin ninguna columna
// ordenada a mano) y de las playlists (sin ordenar por columna) —
// configurable en Configuración → Biblioteca.

export type LibrarySortField = "mtime" | "added";
export type SortDir = "asc" | "desc";

const KEY_FIELD = "sonora:librarySortField";
const KEY_DIR = "sonora:librarySortDir";
const KEY_PLAYLIST_DIR = "sonora:playlistSortDir";

export function getLibrarySortField(): LibrarySortField {
  return (localStorage.getItem(KEY_FIELD) as LibrarySortField) ?? "mtime";
}
export function setLibrarySortField(field: LibrarySortField) {
  localStorage.setItem(KEY_FIELD, field);
}

// Default "desc": más reciente primero — mismo comportamiento de siempre.
export function getLibrarySortDir(): SortDir {
  return (localStorage.getItem(KEY_DIR) as SortDir) ?? "desc";
}
export function setLibrarySortDir(dir: SortDir) {
  localStorage.setItem(KEY_DIR, dir);
}

/// El string que espera `list_tracks` en Rust para el ORDER BY — ver
/// commands.rs.
export function getBackendDefaultSort(): string {
  return `${getLibrarySortField() === "added" ? "added" : "mtime"}_${getLibrarySortDir()}`;
}

// Playlists: "sin filtro" es el orden de adición a la playlist en sí (no
// hay fecha de modificación de archivo que tenga sentido acá) — solo la
// dirección es configurable. Default "asc": tal como se agregaron,
// comportamiento de siempre.
export function getPlaylistSortDir(): SortDir {
  return (localStorage.getItem(KEY_PLAYLIST_DIR) as SortDir) ?? "asc";
}
export function setPlaylistSortDir(dir: SortDir) {
  localStorage.setItem(KEY_PLAYLIST_DIR, dir);
}
