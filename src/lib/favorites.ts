// Favoritas: el corazón de cada canción, aparte de las estrellas. Se guarda por ruta de archivo.
import { getSmartNavItems, saveSmartNavItems } from "./smart-nav-config";

const PREFIX = "sonora:favorite:path:";

// La vista «Favoritas» viene oculta del menú: aparece sola con la primera favorita (si luego se quita, no vuelve).
function revealFavoritesView() {
  if (localStorage.getItem("sonora:favoritesNavShown")) return;
  localStorage.setItem("sonora:favoritesNavShown", "1");
  const items = getSmartNavItems();
  if (items.includes("favorites")) return;
  saveSmartNavItems(["favorites", ...items]);
  window.dispatchEvent(new Event("sonora:smart-nav-changed"));
}

export function isFavorite(t: { path: string }): boolean {
  return localStorage.getItem(PREFIX + t.path) === "1";
}

/** `detail` del aviso: la ruta que cambió, o `null` si cambiaron varias. */
export function setFavorite(path: string, on: boolean, announce = true) {
  if (on) localStorage.setItem(PREFIX + path, "1");
  else localStorage.removeItem(PREFIX + path);
  if (on) revealFavoritesView();
  if (announce) announceFavorites(path);
}

export function announceFavorites(path: string | null = null) {
  window.dispatchEvent(new CustomEvent("sonora:favorite-changed", { detail: path }));
}
