import type { TrackRow } from "./invoke";
import type { VisibleColumns } from "../components/track-table";
import { getRating } from "./ratings";
import { normalizeGenreKey } from "./genre-catalog";

// Punto 3/4 (ronda H): antes la visibilidad de columnas era un único ajuste
// GLOBAL en Configuración → Biblioteca, compartido por biblioteca, "ver
// por" y cada playlist. Ahora cada vista (identificada por su propio
// `viewKey`, ej. "library", "playlist:abc123", "smart:forgotten") puede
// tener sus propias columnas Y sus propios filtros de valores, guardados
// aparte — si nunca se tocó esa vista puntual, cae al valor global/por
// defecto como antes.
export interface ViewFilters {
  minRating: number; // 0 = sin filtro
  genre: string | null; // null = todos los géneros
  yearFrom: number | null;
  yearTo: number | null;
}

const DEFAULT_FILTERS: ViewFilters = { minRating: 0, genre: null, yearFrom: null, yearTo: null };

// Columnas visibles, su orden y sus anchos son UNA sola configuración para
// todas las vistas (biblioteca, "Ver por", inteligentes, playlists): cambiar
// el encabezado en una se ve en todas, y restablecer las restablece a todas.
// (`viewKey` se sigue recibiendo para no tocar a quien llama.)
function columnsKey(_viewKey: string): string {
  return "sonora:viewColumns:*";
}
function filtersKey(viewKey: string): string {
  return `sonora:viewFilters:${viewKey}`;
}

export function getViewColumns(viewKey: string, fallback: VisibleColumns): VisibleColumns {
  try {
    const raw = localStorage.getItem(columnsKey(viewKey));
    if (!raw) return { ...fallback };
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return { ...fallback };
  }
}

export function saveViewColumns(viewKey: string, cols: VisibleColumns): void {
  localStorage.setItem(columnsKey(viewKey), JSON.stringify(cols));
}

export function hasViewColumnsOverride(viewKey: string): boolean {
  return localStorage.getItem(columnsKey(viewKey)) !== null;
}

export function clearViewColumnsOverride(viewKey: string): void {
  localStorage.removeItem(columnsKey(viewKey));
}

function orderKey(_viewKey: string): string {
  return "sonora:viewColumnOrder:*";
}

// Punto 2 (ronda H, continuación): mismo criterio que las columnas
// visibles de arriba — el orden de columnas también pasa a ser por vista,
// arrastrando desde el propio menú "⋮" en vez de un único ajuste global.
export function getViewColumnOrder(viewKey: string, fallback: (keyof VisibleColumns)[]): (keyof VisibleColumns)[] {
  try {
    const raw = JSON.parse(localStorage.getItem(orderKey(viewKey)) ?? "null");
    if (!Array.isArray(raw) || raw.length !== fallback.length || !fallback.every((k) => raw.includes(k))) {
      return [...fallback];
    }
    return raw;
  } catch {
    return [...fallback];
  }
}

export function saveViewColumnOrder(viewKey: string, order: (keyof VisibleColumns)[]): void {
  localStorage.setItem(orderKey(viewKey), JSON.stringify(order));
}

export function hasViewColumnOrderOverride(viewKey: string): boolean {
  return localStorage.getItem(orderKey(viewKey)) !== null;
}

export function clearViewColumnOrderOverride(viewKey: string): void {
  localStorage.removeItem(orderKey(viewKey));
}

export function getViewFilters(viewKey: string): ViewFilters {
  try {
    const raw = localStorage.getItem(filtersKey(viewKey));
    if (!raw) return { ...DEFAULT_FILTERS };
    return { ...DEFAULT_FILTERS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_FILTERS };
  }
}

export function saveViewFilters(viewKey: string, filters: ViewFilters): void {
  localStorage.setItem(filtersKey(viewKey), JSON.stringify(filters));
}

export function hasActiveFilters(filters: ViewFilters): boolean {
  return filters.minRating > 0 || filters.genre !== null || filters.yearFrom !== null || filters.yearTo !== null;
}

// Punto 2 (reporte del usuario): el orden de canciones (clic en columna,
// más el "sin filtro" cronológico de la biblioteca / de agregado de las
// playlists) era otro ajuste GLOBAL más — en Configuración → Biblioteca, o
// un único par de claves `sonora:sortKey`/`sonora:sortDir` compartido por
// TODA la app. Mismo criterio que columnas/filtros arriba: pasa a ser por
// vista (`viewKey`), así cada playlist puede quedar ordenada como el
// usuario quiera sin afectar a las demás.
export type SortKey = "title" | "artist" | "album" | "year" | "genre" | "duration_secs" | "rating" | "quality";
export type SortDir = "asc" | "desc";
export type LibrarySortField = "mtime" | "added";

export interface ViewSort {
  /** null = "sin filtro" -> usa defaultField/defaultDir (biblioteca) o el
   *  orden de agregado a la playlist (afuera de acá, ver track-table.ts). */
  columnKey: SortKey | null;
  columnDir: SortDir;
  /** Solo aplica a la vista "library" cuando columnKey es null. */
  defaultField: LibrarySortField;
  /** Biblioteca: asc/desc de defaultField. Playlists: asc = orden de
   *  agregado tal cual, desc = invertido. */
  defaultDir: SortDir;
}

// Los defaults difieren entre biblioteca (cronológico, más reciente
// primero) y playlists (orden de agregado tal cual) — mismo comportamiento
// de siempre que tenían como global, ahora como valor por defecto por vista.
export function defaultLibrarySort(): ViewSort {
  return { columnKey: null, columnDir: "asc", defaultField: "mtime", defaultDir: "desc" };
}
export function defaultPlaylistSort(): ViewSort {
  return { columnKey: null, columnDir: "asc", defaultField: "mtime", defaultDir: "asc" };
}

function sortKeyStorageKey(viewKey: string): string {
  return `sonora:viewSort:${viewKey}`;
}

export function getViewSort(viewKey: string, fallback: ViewSort): ViewSort {
  try {
    const raw = localStorage.getItem(sortKeyStorageKey(viewKey));
    if (!raw) return { ...fallback };
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return { ...fallback };
  }
}

export function saveViewSort(viewKey: string, sort: ViewSort): void {
  localStorage.setItem(sortKeyStorageKey(viewKey), JSON.stringify(sort));
}

export function hasViewSortOverride(viewKey: string): boolean {
  return localStorage.getItem(sortKeyStorageKey(viewKey)) !== null;
}

export function clearViewSortOverride(viewKey: string): void {
  localStorage.removeItem(sortKeyStorageKey(viewKey));
}

/// Traduce a la cadena que espera `list_tracks` en Rust (solo tiene sentido
/// para la vista "library" — la única que pasa por ese comando). Un orden
/// por COLUMNA (título/artista/etc) no tiene equivalente indexado ahí — el
/// backend sigue trayendo por orden cronológico como aproximación (mismo
/// comportamiento de siempre: el reorden real por columna ya lo hacía el
/// cliente sobre la página ya traída, no el backend).
export function viewSortToBackendString(sort: ViewSort): string {
  if (sort.columnKey !== null) return "mtime_desc";
  return `${sort.defaultField === "added" ? "added" : "mtime"}_${sort.defaultDir}`;
}

export function matchesViewFilters(t: TrackRow, filters: ViewFilters): boolean {
  if (filters.minRating > 0 && getRating(t) < filters.minRating) return false;
  // Punto (pedido del usuario): "que no importe para los generos las
  // mayusculas, tildes y cosas asi" — normalizeGenreKey saca acentos
  // además de bajar a minúsculas, así "Cumbia" encuentra "Cumbiá" (y
  // viceversa), no solo "CUMBIA"/"cumbia".
  if (filters.genre !== null && !normalizeGenreKey(t.genre ?? "").includes(normalizeGenreKey(filters.genre))) return false;
  if (filters.yearFrom !== null && (!t.year || t.year < filters.yearFrom)) return false;
  if (filters.yearTo !== null && (!t.year || t.year > filters.yearTo)) return false;
  return true;
}
