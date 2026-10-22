// Punto (rediseño visual "Blueprint Sonora"): "Vista de biblioteca" —
// Lista o Cuadrícula con portada por canción. Es una preferencia general,
// agnóstica de tema — vale para los 5 temas de fábrica y para Surco/Traza/
// Nativo por igual, no es exclusiva de ninguno.
const KEY = "sonora:libraryViewMode";

export type LibraryViewMode = "list" | "grid";

export function getLibraryViewMode(): LibraryViewMode {
  return localStorage.getItem(KEY) === "grid" ? "grid" : "list";
}

export function setLibraryViewMode(mode: LibraryViewMode): void {
  localStorage.setItem(KEY, mode);
}
