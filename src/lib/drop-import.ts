// Soltar archivos o carpetas encima de la ventana: las canciones (y listas .m3u/.pls) se reproducen y una
// carpeta se suma a la biblioteca; si esa carpeta ya estaba dentro, se reproduce lo que tiene. Una skin de Winamp
// queda en la lista de temas; en la ventana de Configuración solo se aceptan skins.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ALL_TRACKS, api } from "./invoke";
import { readLibraryRoots, storeLibraryRoots } from "./library-folders";
import { icon } from "./icons";
import { t } from "./i18n";
import { importSkin, isSkinFile } from "./skin-import";

interface Handlers {
  playFiles: (paths: string[]) => Promise<void>;
  rescan: () => unknown;
}

/** Con algo a pantalla completa encima (bienvenida, editores, Unwrapped, modo cine) no se acepta nada. */
const BUSY = ".welcome, .lyrics-sync, .cut-editor, .uw, .cinema";

function isInside(path: string, folder: string): boolean {
  const base = folder.replace(/[\\/]+$/, "");
  return path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}\\`);
}

export function installDropImport(handlers: Handlers | null) {
  const overlay = document.createElement("div");
  overlay.className = "drop-overlay";
  overlay.setAttribute("aria-hidden", "true");
  document.body.appendChild(overlay);

  const toast = document.createElement("div");
  toast.className = "drop-toast";
  toast.setAttribute("role", "status");
  document.body.appendChild(toast);
  let toastTimer = 0;

  const hide = () => overlay.classList.remove("is-visible");
  const say = (text: string) => {
    toast.textContent = text;
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 3500);
  };

  const acceptSkins = async (paths: string[]) => {
    let added = 0;
    let failed = 0;
    for (const path of paths) {
      try {
        if (await importSkin(path)) added++;
      } catch (err) {
        console.error("Sonora: no se pudo importar la skin:", err);
        failed++;
      }
    }
    if (failed > 0) say(t("drop.skinFailed"));
    else if (added > 0) say(t("drop.skin", { count: added, n: added }));
  };

  const accept = async (dropped: string[]) => {
    const skins = dropped.filter(isSkinFile);
    if (skins.length > 0) await acceptSkins(skins);
    const paths = dropped.filter((path) => !isSkinFile(path));
    if (!handlers || paths.length === 0) return;
    const { playFiles, rescan } = handlers;
    const { files, folders } = await api.classifyDropped(paths);
    const roots = readLibraryRoots();
    const fresh = folders.filter((f) => !roots.some((root) => isInside(f, root)));
    const known = folders.filter((f) => !fresh.includes(f));
    if (fresh.length > 0) {
      storeLibraryRoots([...roots, ...fresh]);
      say(t("drop.added", { count: fresh.length, n: fresh.length }));
      void rescan();
    }
    const toPlay = [...files];
    if (known.length > 0) {
      const tracks = await api.listTracks("", ALL_TRACKS, 0, "title_asc");
      toPlay.push(...tracks.filter((track) => known.some((f) => isInside(track.path, f))).map((track) => track.path));
    }
    if (toPlay.length > 0) await playFiles(toPlay);
    else if (fresh.length === 0) say(t("drop.nothing"));
  };

  void getCurrentWebview()
    .onDragDropEvent(({ payload }) => {
      if (payload.type === "leave") return hide();
      if (document.querySelector(BUSY)) return;
      if (payload.type === "enter") {
        // Arrastrar algo de la propia página (una portada, texto) llega sin rutas.
        if (payload.paths.length === 0) return;
        const onlySkins = payload.paths.every(isSkinFile);
        if (!handlers && !payload.paths.some(isSkinFile)) return;
        overlay.innerHTML = `<div class="drop-overlay__box">${icon(onlySkins ? "upload" : "music", 34)}<strong></strong><span></span></div>`;
        overlay.querySelector("strong")!.textContent = t("drop.title");
        overlay.querySelector("span")!.textContent = t(onlySkins ? "drop.skinHint" : "drop.hint");
        overlay.classList.add("is-visible");
      } else if (payload.type === "drop") {
        hide();
        void accept(payload.paths).catch((err) => console.error("Sonora: no se pudo abrir lo soltado:", err));
      }
    })
    .catch((err) => console.error("Sonora: no se puede recibir archivos arrastrados:", err));
}
