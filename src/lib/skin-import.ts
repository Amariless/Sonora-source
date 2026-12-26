// Importar una skin de Winamp (.wsz, .wal o .wmz), desde el botón de Temas o soltándola en la ventana.

import { confirmDialog } from "../components/confirm-dialog";
import { escapeHtml } from "./escape-html";
import { t } from "./i18n";
import { api, type Theme } from "./invoke";

const KEY = "sonora:importedThemes";
/** Avisa a la página de temas de esta misma ventana; a las demás les llega el evento «storage». */
export const THEMES_IMPORTED = "sonora:themes-imported";

export const isSkinFile = (path: string) => /\.(wsz|wal|wmz)$/i.test(path);

function importedThemes(): Theme[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Carpeta donde quedó extraída una skin: lleva el nombre del archivo importado. */
export const skinFolder = (theme: Theme) => /[\\/]themes[\\/]([^\\/]+)/.exec(theme.assets[0]?.image_path ?? "")?.[1];

/** Sin extensión, sin el « (1)» que añaden las descargas repetidas y sin mayúsculas. */
export const skinKey = (name: string) => name.replace(/\s*\(\d+\)$/, "").replace(/_/g, " ").trim().toLowerCase();

/**
 * La deja en la lista sin aplicarla: una skin cambia toda la app. Si ya estaba, pregunta antes de
 * reemplazarla; devuelve null si se decide dejar la que había.
 */
export async function importSkin(path: string): Promise<Theme | null> {
  const key = skinKey(path.replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, ""));
  const known = importedThemes().find((other) => skinKey(skinFolder(other) ?? "") === key);
  if (known) {
    const replace = await confirmDialog(
      t("dup.skinTitle"),
      escapeHtml(t("dup.skinBody", { name: known.name })),
      t("dup.replace")
    );
    if (!replace) return null;
  }
  const theme = await api.importThemeSkin(path);
  // Se relee: pudo cambiar mientras se preguntaba.
  const all = importedThemes();
  const old = all.findIndex((other) => other.id === known?.id);
  if (old >= 0) {
    // Con el mismo id, si era el tema elegido lo sigue siendo.
    theme.id = all[old].id;
    all[old] = theme;
  } else all.push(theme);
  // Volver a importar una .wmz cambia sus dibujos y sus preferencias dejan de valer.
  if (theme.source === "WmpWmz") {
    localStorage.removeItem(`sonora:wmzPreview3:${theme.id}`);
    localStorage.removeItem(`sonora:wmzPrefs:${theme.id}`);
  }
  localStorage.setItem(KEY, JSON.stringify(all));
  window.dispatchEvent(new CustomEvent(THEMES_IMPORTED));
  return theme;
}
