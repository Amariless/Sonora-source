// Importar una skin de Winamp (.wsz o .wal), desde el botón de Temas o soltándola en la ventana.

import { api, type Theme } from "./invoke";

const KEY = "sonora:importedThemes";
/** Avisa a la página de temas de esta misma ventana; a las demás les llega el evento «storage». */
export const THEMES_IMPORTED = "sonora:themes-imported";

export const isSkinFile = (path: string) => /\.(wsz|wal)$/i.test(path);

function importedThemes(): Theme[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Carpeta donde quedó extraída: lleva el nombre del archivo importado. */
const skinFolder = (theme: Theme) => theme.assets[0]?.image_path.replace(/[^\\/]+$/, "");

/** La deja en la lista sin aplicarla: una skin cambia toda la app. Importar la misma otra vez la reemplaza. */
export async function importSkin(path: string): Promise<Theme> {
  const theme = await api.importThemeSkin(path);
  const all = importedThemes();
  const old = all.findIndex((other) => other.source === theme.source && skinFolder(other) === skinFolder(theme));
  if (old >= 0) {
    // Con el mismo id, si era el tema elegido lo sigue siendo.
    theme.id = all[old].id;
    all[old] = theme;
  } else all.push(theme);
  localStorage.setItem(KEY, JSON.stringify(all));
  window.dispatchEvent(new CustomEvent(THEMES_IMPORTED));
  return theme;
}
