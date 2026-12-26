// La skin de Winamp del mini reproductor: una elección aparte del tema de la app. Importar o elegir una skin no
// cambia los colores de Sonora; solo decide cómo se ve el mini reproductor. Vacío = el mini reproductor propio.
import type { Theme } from "./invoke";

export const MINI_SKIN_KEY = "sonora:miniSkin";
export const MINI_SKIN_CHANGED = "sonora:mini-skin-changed";
/** Dónde buscar más. */
export const SKIN_MUSEUM_URL = "https://skins.webamp.org/";
export const WMP_ARCHIVE_URL = "https://wmpskinsarchive.neocities.org/";
/** La guía (en inglés): cómo usar Sonora y cómo hacer temas y skins. */
export const GUIDE_URL = "https://github.com/Amariless/Sonora-source/blob/main/GUIDE/README.md";
const IMPORTED_KEY = "sonora:importedThemes";
const THEME_KEY = "sonora:lastThemeId";

export const isSkinTheme = (theme: Theme) => theme.source === "WinampWsz" || theme.source === "WinampWal" || theme.source === "WmpWmz";

/** Temas y skins importados. Viven en localStorage; si ese texto se dañó, se ignora. */
export function importedThemes(): Theme[] {
  try {
    const list = JSON.parse(localStorage.getItem(IMPORTED_KEY) ?? "[]");
    // Solo quedan los formatos que la app sabe usar: una importación de un formato retirado no se muestra.
    return Array.isArray(list) ? list.filter((t) => ["Native", "WinampWsz", "WinampWal", "WmpWmz"].includes(t?.source)) : [];
  } catch {
    return [];
  }
}

export const installedSkins = () => importedThemes().filter((t) => isSkinTheme(t) && !!t.assets?.[0]?.image_path);

export function getMiniSkin(): Theme | null {
  const id = localStorage.getItem(MINI_SKIN_KEY);
  return id ? (installedSkins().find((t) => t.id === id) ?? null) : null;
}

export function setMiniSkin(id: string | null) {
  if (id) localStorage.setItem(MINI_SKIN_KEY, id);
  else localStorage.removeItem(MINI_SKIN_KEY);
  window.dispatchEvent(new CustomEvent(MINI_SKIN_CHANGED));
}

/** La saca de la lista de importadas; si era la del mini reproductor, este vuelve al propio. */
export function removeSkin(id: string) {
  localStorage.setItem(IMPORTED_KEY, JSON.stringify(importedThemes().filter((t) => t.id !== id)));
  if (localStorage.getItem(MINI_SKIN_KEY) === id) setMiniSkin(null);
}

/** Pasa a la siguiente: mini reproductor propio → cada skin instalada → vuelta a empezar. */
export function cycleMiniSkin() {
  const choices: (string | null)[] = [null, ...installedSkins().map((t) => t.id)];
  if (choices.length < 2) return;
  const at = choices.indexOf(getMiniSkin()?.id ?? null);
  setMiniSkin(choices[(at + 1) % choices.length]);
}

/**
 * Hasta la 1.0.1 una skin se elegía como tema de toda la app. Quien la tenga así la conserva en el mini
 * reproductor, y la app vuelve al tema de fábrica.
 */
export function migrateSkinTheme() {
  const id = localStorage.getItem(THEME_KEY);
  if (!id || !importedThemes().some((t) => t.id === id && isSkinTheme(t))) return;
  if (!localStorage.getItem(MINI_SKIN_KEY)) localStorage.setItem(MINI_SKIN_KEY, id);
  localStorage.setItem(THEME_KEY, "sonora-dark");
}
