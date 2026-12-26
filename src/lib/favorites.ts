// Favoritas: el corazón de cada canción, aparte de las estrellas. Se guarda por ruta de archivo.
import { isFavoritesNavShown } from "./smart-nav-config";

const PREFIX = "sonora:favorite:path:";

// La vista «Favoritas» (junto a «Biblioteca» en el menú) aparece sola con la primera favorita; si luego se quitan todas, se queda.
function revealFavoritesView() {
  if (isFavoritesNavShown()) return;
  localStorage.setItem("sonora:favoritesNavShown", "1");
  window.dispatchEvent(new Event("sonora:smart-nav-changed"));
}

/** Si la vista Favoritas enseña también las canciones con estrellas (apagado: solo las del corazón). */
// El nombre no empieza por `sonora:favorite`: la copia de seguridad se salta las claves que empiezan así.
export const FAVORITES_STARS_KEY = "sonora:ratedInFavorites";
export const favoritesIncludeStars = () => localStorage.getItem(FAVORITES_STARS_KEY) === "1";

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
