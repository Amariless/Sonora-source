// Las listas que traen la línea "#SONORA:FAVORITES" (los «Me gusta» de Spotify que escribe Atelier) marcan sus
// canciones con el corazón. Solo se suma: cada canción se marca una vez, así que si el usuario le quita el corazón
// no vuelve a aparecer. Las que todavía no estén en la biblioteca se reintentan después del siguiente escaneo.
import { announceFavorites, setFavorite } from "./favorites";
import { api } from "./invoke";
import { getConfiguredPlaylistFolders, getPlaylistWritePaths, getStoredPlaylistsRaw } from "./playlists-store";
import { getAllTracksCached } from "./track-cache";

const SEEN_KEY = "sonora:favoritesImported";

/** Para comparar rutas: en Windows no importan las mayúsculas ni el sentido de la barra. */
function pathKey(path: string): string {
  const windows = /^[a-z]:|\\/i.test(path);
  const p = path.replace(/\\/g, "/");
  return windows ? p.toLowerCase() : p;
}

function readSeen(): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

let running = false;

export async function importFavoriteLists(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const { local, external } = getConfiguredPlaylistFolders();
    const dirs = [local, external].filter((d): d is string => !!d);
    const files = getStoredPlaylistsRaw().flatMap(getPlaylistWritePaths);
    if (!dirs.length && !files.length) return;
    const entries = await api.readFavoriteLists(dirs, files);
    const seen = readSeen();
    const pending = entries.filter((path) => !seen.has(path));
    if (!pending.length) return;
    const library = new Map((await getAllTracksCached()).map((t) => [pathKey(t.path), t.path]));
    let marked = 0;
    for (const path of pending) {
      const real = library.get(pathKey(path));
      if (!real) continue;
      setFavorite(real, true, false);
      seen.add(path);
      marked++;
    }
    if (!marked) return;
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
    announceFavorites();
  } catch (err) {
    console.error("Sonora: no se pudieron leer las listas de favoritas:", err);
  } finally {
    running = false;
  }
}

export function installFavoriteListImport() {
  let timer = 0;
  let last = 0;
  const soon = (ms: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      last = Date.now();
      void importFavoriteLists();
    }, ms);
  };
  soon(2500);
  // Tras cada escaneo (puede haber llegado música nueva) y al volver a la ventana.
  void api.onScanProgress((p) => {
    if (p.scanned >= p.totalCandidates) soon(800);
  });
  window.addEventListener("focus", () => {
    if (Date.now() - last > 15_000) soon(300);
  });
  window.addEventListener("storage", (e) => {
    if (e.key === "sonora:playlistsFolderExternal" || e.key === "sonora:playlists") soon(800);
  });
}
