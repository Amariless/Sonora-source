import { api } from "./invoke";

export interface PlaylistRef {
  id: string;
  name: string;
  path: string; // ruta principal (la que se muestra/usa para leer)
  // Punto 14: si esta playlist tiene una contraparte en el otro formato
  // (una .mbp local Y una .m3u8 externa apuntando a la "misma" playlist),
  // acá va esa segunda ruta — así cada cambio se escribe en AMBAS y no se
  // queda como un cambio "local" que otra app no ve.
  siblingPath?: string;
  color?: string; // mini "ícono" de color que la distingue de las demás (punto 25)
  iconName?: PlaylistIconName; // ícono elegido para esta playlist (punto 6)
  /** Punto (pedido del usuario): las playlists inteligentes ya tenían
   *  descripción propia (ver SmartPlaylistDef) — las normales no tenían
   *  dónde guardar una. Vive acá (Sonora-side, como color/ícono) en vez
   *  de en el archivo .mbp/.m3u8, que no tiene un campo para esto. */
  description?: string;
  /** Copias de esta playlist que Sonora escribió en las carpetas de
   *  playlists del usuario (Configuración → Playlists → "Carpetas de
   *  playlists"), para que aparezca junto a las demás en esos archivos (el
   *  sync con otras apps/dispositivos). Solo aplica a playlists que Sonora
   *  creó y guarda en su propia carpeta de datos (las normales nuevas y las
   *  inteligentes): las que vienen de esas carpetas ya "viven" ahí. */
  exportedPaths?: string[];
}

// Set curado de íconos para elegir por playlist (punto 6) — un subconjunto
// con sentido temático, no todo el paquete de lucide.
export const PLAYLIST_ICON_OPTIONS = [
  "listMusic",
  "music",
  "star",
  "heart",
  "disc3",
  "headphones",
  "folderOpen",
  "pin",
  "thumbsUp",
  "tag",
  "shuffle",
  "repeat",
  "clock",
  "palette",
  // Punto 4: set situacional (entrenar, relajarse, estudiar, fiesta, etc.)
  "footprints",
  "dumbbell",
  "activity",
  "zap",
  "bike",
  "moon",
  "waves",
  "coffee",
  "leaf",
  "cloudRain",
  "partyPopper",
  "sparkles",
  "mic",
  "guitar",
  "bookOpen",
  "graduationCap",
  "briefcase",
  "plane",
  "car",
  "tent",
  "mountain",
  "palmtree",
  "gamepad",
  "film",
  "flame",
  "sunrise",
] as const;
export type PlaylistIconName = (typeof PLAYLIST_ICON_OPTIONS)[number];

/// Todas las rutas de disco a las que hay que escribir cuando cambia esta
/// playlist (punto 14) — la principal, y su par si tiene uno.
export function getPlaylistWritePaths(pl: Pick<PlaylistRef, "path" | "siblingPath" | "exportedPaths">): string[] {
  return [pl.path, ...(pl.siblingPath ? [pl.siblingPath] : []), ...(pl.exportedPaths ?? [])];
}

const KEY = "sonora:playlists";

// Lectura cruda, en el orden real de guardado (alta = se agrega al final).
// USO INTERNO SOLAMENTE: los mutadores de acá abajo parten de esta función
// (no de getVisiblePlaylists) para no terminar persistiendo el orden
// invertido de exhibición como si fuera el orden de guardado — si lo
// hicieran, cada guardado invertiría el orden real y quedaría oscilando.
export function getStoredPlaylistsRaw(): PlaylistRef[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch {
    return [];
  }
}

// Para mostrar en sidebar/Configuración: de la más nueva a la más vieja.
export function getVisiblePlaylists(): PlaylistRef[] {
  return getStoredPlaylistsRaw().slice().reverse();
}

function save(playlists: PlaylistRef[]) {
  localStorage.setItem(KEY, JSON.stringify(playlists));
  window.dispatchEvent(new CustomEvent("sonora:playlists-changed"));
}

export function addPlaylist(name: string, path: string, color?: string, siblingPath?: string) {
  const playlists = getStoredPlaylistsRaw();
  const id = crypto.randomUUID();
  playlists.push({ id, name, path, color, siblingPath });
  save(playlists);
  return id;
}

export function removePlaylist(id: string) {
  save(getStoredPlaylistsRaw().filter((p) => p.id !== id));
}

/** El color y el ícono también viajan dentro del archivo de la playlist (pasa a leerse en otro equipo o al reinstalar). */
function writeMetaToFiles(id: string, icon: string | null, color: string | null) {
  const pl = getStoredPlaylistsRaw().find((p) => p.id === id);
  if (!pl) return;
  void api.writePlaylistMeta(getPlaylistWritePaths(pl), icon, color).catch(() => {});
}

export function setPlaylistColor(id: string, color: string) {
  save(getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, color } : p)));
  writeMetaToFiles(id, null, color);
}

export function setPlaylistIcon(id: string, iconName: PlaylistIconName | "") {
  save(getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, iconName: iconName || undefined } : p)));
  writeMetaToFiles(id, iconName, null);
}

export function setPlaylistDescription(id: string, description: string) {
  save(getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, description: description || undefined } : p)));
}

export function setPlaylistName(id: string, name: string) {
  save(getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, name } : p)));
}

// Punto extra 4: "resetear a valores por defecto" en vez de borrar la
// playlist entera (ya no hace falta un botón de eliminar en Configuración
// → Playlists; la playlist sigue viniendo de la carpeta escaneada).
export function resetPlaylistCustomization(id: string) {
  save(
    getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, color: undefined, iconName: undefined } : p))
  );
  writeMetaToFiles(id, "", "");
}

// Punto 1: qué carpeta usar como "fuente primaria" (la que se lee para
// mostrar la playlist) cuando una playlist tiene par en ambas — la otra
// sigue recibiendo cada cambio igual (getPlaylistWritePaths escribe en
// las dos), esto solo afecta cuál se usa para LEER.
const PREFERRED_SOURCE_KEY = "sonora:playlistPreferredSource";
export type PlaylistPreferredSource = "local" | "external";

// Siempre se lee de la local (la externa es solo una copia): el ajuste "leer de" ya no existe.
export function getPlaylistPreferredSource(): PlaylistPreferredSource {
  return "local";
}

export function savePlaylistPreferredSource(source: PlaylistPreferredSource) {
  localStorage.setItem(PREFERRED_SOURCE_KEY, source);
}

// Punto 1: completar el sibling de una playlist ya agregada, para cuando
// la carpeta local/externa que le faltaba recién se configura después.
export function setPlaylistSibling(id: string, siblingPath: string) {
  save(getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, siblingPath } : p)));
}

// Resultado de mergeDuplicatePlaylists, para poder mostrarle al usuario
// cuántas entradas se limpiaron.
export interface MergeDuplicatesResult {
  mergedCount: number;
  totalBefore: number;
  totalAfter: number;
}

/// Arregla playlists que quedaron duplicadas en localStorage de rondas
/// anteriores (antes de que existiera el pareo local/externa, o por haber
/// agregado la misma carpeta dos veces) — no alcanza con evitar duplicados
/// NUEVOS, esto limpia los que ya están guardados.
///
/// Dos pasadas:
/// 1) Duplicados exactos: dos entradas con la MISMA ruta — nos quedamos
///    con una sola.
/// 2) Duplicados "lógicos": dos entradas con el MISMO nombre pero rutas
///    distintas (típicamente una .mbp local y una .m3u8 externa que
///    deberían haber quedado como una sola playlist con sibling, y en vez
///    de eso quedaron como dos entradas sueltas) — se fusionan en una,
///    preservando color/ícono si alguna de las dos ya tenía, y guardando
///    la ruta sobrante como sibling en vez de perderla.
export function mergeDuplicatePlaylists(): MergeDuplicatesResult {
  const raw = getStoredPlaylistsRaw();
  const totalBefore = raw.length;

  const seenPaths = new Set<string>();
  const dedupedByPath: PlaylistRef[] = [];
  for (const p of raw) {
    if (seenPaths.has(p.path)) continue;
    seenPaths.add(p.path);
    dedupedByPath.push(p);
  }

  const groups = new Map<string, PlaylistRef[]>();
  for (const p of dedupedByPath) {
    const key = p.name.trim().toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p);
  }

  const merged: PlaylistRef[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      merged.push(group[0]);
      continue;
    }
    // Preferimos como base la entrada que ya tenga personalización (color
    // o ícono elegido) para no perderla al fusionar; si ninguna la tiene,
    // la primera.
    const base = group.find((p) => p.color || p.iconName) ?? group[0];
    const otherWithSibling = group.find((p) => p.path !== base.path && (p.path !== base.siblingPath));
    // Bug real: PlaylistRef solo tiene lugar para UN siblingPath. Con 3+
    // duplicados del mismo nombre, la fusión solo puede conservar la ruta
    // de `base` y la de `otherWithSibling` — el resto queda huérfano en
    // silencio. No vale la pena rediseñar PlaylistRef para N siblings (caso
    // raro), pero al menos dejamos un rastro diagnosticable.
    if (group.length > 2) {
      const lostPaths = group
        .map((p) => p.path)
        .filter((path) => path !== base.path && path !== otherWithSibling?.path);
      console.warn(
        `mergeDuplicatePlaylists: "${base.name}" tenía ${group.length} duplicados: se pierden ${lostPaths.length} ruta(s) al fusionar:`,
        lostPaths
      );
    }
    merged.push({
      ...base,
      siblingPath: base.siblingPath ?? otherWithSibling?.path,
    });
  }

  save(merged);
  return { mergedCount: totalBefore - merged.length, totalBefore, totalAfter: merged.length };
}

/** Crea una playlist NORMAL nueva: archivo .m3u8 real y vacío (o con una
 * canción ya adentro, si se pasa) en la carpeta de playlists propias de
 * Sonora (`getUserPlaylistsDir`, separada de la de las inteligentes) +
 * entrada normal en este store — aparece en el sidebar como cualquier
 * otra. Mismo patrón que `createSmartPlaylist` en smart-playlist-store.ts. */
export async function createNewNormalPlaylist(
  name: string,
  initialTracks: { path: string; duration_secs: number; display_title: string | null }[] = []
): Promise<PlaylistRef> {
  const dir = (await api.getUserPlaylistsDir()).replace(/[\\/]+$/, "");
  const safeName = name.replace(/[^a-zA-Z0-9_\-áéíóúÁÉÍÓÚñÑ ]+/g, "_").trim() || "playlist";
  const path = `${dir}/${safeName}-${Date.now()}.m3u8`;
  await api.savePlaylistFile({ name, entries: initialTracks }, path);
  const id = addPlaylist(name, path);
  return { id, name, path };
}

/** Borra una playlist normal de verdad — el/los archivo(s) reales en
 * disco (ver getPlaylistWritePaths) además de la entrada acá. A
 * diferencia de `resetPlaylistCustomization`, esto SÍ hace que la
 * playlist desaparezca del todo (no vuelve a aparecer sola en el próximo
 * escaneo, porque el archivo ya no existe). */
export async function deleteNormalPlaylist(pl: PlaylistRef): Promise<void> {
  for (const path of getPlaylistWritePaths(pl)) {
    await api.deletePlaylistFile(path).catch(() => {
      /* si ya no existía en disco (borrada a mano por fuera), igual se
         saca la entrada de acá — no tiene sentido dejarla "fantasma". */
    });
  }
  removePlaylist(pl.id);
}

// Punto (pedido del usuario): "que al escanear, automáticamente busque y
// fusione playlists duplicadas, y borra el botón en config" — antes había
// que acordarse de apretar un botón a mano en Configuración. Mismo
// criterio que track-cache.ts: se suscribe sola al fin de cada escaneo en
// vez de que cada lugar que podría necesitarlo tenga que acordarse.
void api.onScanProgress((p) => {
  if (p.scanned >= p.totalCandidates) mergeDuplicatePlaylists();
});


// --- "Incluir en mis carpetas de playlists" (sync con otras apps) ---------
const LOCAL_FOLDER_KEY = "sonora:playlistsFolderLocal";
const EXTERNAL_FOLDER_KEY = "sonora:playlistsFolderExternal";

function normPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function getConfiguredPlaylistFolders(): { local: string | null; external: string | null } {
  return {
    local: localStorage.getItem(LOCAL_FOLDER_KEY),
    external: localStorage.getItem(EXTERNAL_FOLDER_KEY),
  };
}

/** ¿Esta playlist ya vive dentro de alguna de las carpetas del usuario (la
 *  principal, el par, o una copia exportada)? Si sí, el interruptor de
 *  "incluir en mis carpetas" no aplica: ya está ahí desde el principio. */
export function playlistLivesInUserFolders(pl: PlaylistRef): boolean {
  const { local, external } = getConfiguredPlaylistFolders();
  const roots = [local, external].filter((d): d is string => !!d).map(normPath);
  const inRoots = (p: string) => roots.some((r) => normPath(p).startsWith(r + "/"));
  return inRoots(pl.path) || (pl.siblingPath ? inRoots(pl.siblingPath) : false);
}

export type ExportToFoldersResult = "ok" | "no-folders" | "error";

/** Prende/apaga la copia de esta playlist en las carpetas del usuario.
 *  Prendido: escribe `<carpeta local>/<nombre>.mbp` y `<carpeta externa>/
 *  <nombre>.m3u8` (las que estén configuradas) y de ahí en más cada cambio
 *  se escribe también ahí (ver getPlaylistWritePaths). Apagado: borra esas
 *  copias (nunca el archivo propio de Sonora). */
export async function setPlaylistExportToFolders(pl: PlaylistRef, enabled: boolean): Promise<ExportToFoldersResult> {
  const current = getStoredPlaylistsRaw().find((p) => p.id === pl.id);
  if (!current) return "error";
  if (!enabled) {
    for (const path of current.exportedPaths ?? []) {
      await api.deletePlaylistFile(path).catch(() => {
        /* ya no estaba (borrada a mano) — nada más que hacer */
      });
    }
    save(getStoredPlaylistsRaw().map((p) => (p.id === pl.id ? { ...p, exportedPaths: undefined } : p)));
    return "ok";
  }
  const { local, external } = getConfiguredPlaylistFolders();
  if (!local && !external) return "no-folders";
  try {
    const parsed = (await api.loadPlaylistFile(current.path)) as { name: string; entries: unknown[] };
    const safeName = current.name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "playlist";
    const targets: { dir: string; ext: string }[] = [];
    if (local) targets.push({ dir: local, ext: "mbp" });
    if (external) targets.push({ dir: external, ext: "m3u8" });
    const exported: string[] = [];
    for (const { dir, ext } of targets) {
      const existingNames = new Set((await api.scanPlaylistsFolder(dir)).map((f) => f.name.toLowerCase()));
      // Nunca pisar un archivo del usuario que casualmente se llame igual.
      let fileName = safeName;
      for (let n = 2; existingNames.has(fileName.toLowerCase()); n++) fileName = `${safeName} (${n})`;
      const target = `${dir.replace(/[\\/]+$/, "")}/${fileName}.${ext}`;
      await api.savePlaylistFile(parsed, target);
      exported.push(target);
    }
    save(getStoredPlaylistsRaw().map((p) => (p.id === pl.id ? { ...p, exportedPaths: exported } : p)));
    return "ok";
  } catch (err) {
    console.error("No se pudo copiar la playlist a las carpetas:", err);
    return "error";
  }
}


// --- Dónde se guardan las playlists: solo locales, o también en una carpeta externa -------------------
const MODE_KEY = "sonora:playlistsMode";
const MODE_APPLIED_KEY = "sonora:playlistsModeApplied";
export type PlaylistsMode = "local" | "external";

/** Lo que el usuario eligió (puede estar sin aplicar). Sin elección: "externa" si ya había una carpeta externa. */
export function getPlaylistsMode(): PlaylistsMode {
  const v = localStorage.getItem(MODE_KEY);
  if (v === "local" || v === "external") return v;
  return localStorage.getItem(EXTERNAL_FOLDER_KEY) ? "external" : "local";
}
export function setPlaylistsMode(mode: PlaylistsMode) {
  localStorage.setItem(MODE_KEY, mode);
}
/** Lo que ya está aplicado en las carpetas de verdad. */
export function getAppliedPlaylistsMode(): PlaylistsMode {
  const v = localStorage.getItem(MODE_APPLIED_KEY);
  if (v === "local" || v === "external") return v;
  return localStorage.getItem(EXTERNAL_FOLDER_KEY) ? "external" : "local";
}

const inFolder = (path: string, dir: string) => normPath(path).startsWith(normPath(dir) + "/");

/** Cuántas playlists (archivos) hay hoy en la carpeta externa. */
export async function countExternalPlaylistFiles(): Promise<number> {
  const { external } = getConfiguredPlaylistFolders();
  if (!external) return 0;
  return (await api.scanPlaylistsFolder(external)).length;
}

/** Pasa las playlists al modo pedido. "local": borra las de la carpeta externa. "external": copia las que faltan allí. */
export async function applyPlaylistsMode(mode: PlaylistsMode): Promise<{ removed: number; created: number }> {
  const { external } = getConfiguredPlaylistFolders();
  let removed = 0;
  let created = 0;
  if (!external) {
    localStorage.setItem(MODE_APPLIED_KEY, mode);
    return { removed, created };
  }
  if (mode === "local") {
    for (const f of await api.scanPlaylistsFolder(external)) {
      await api.deletePlaylistFile(f.path).then(() => removed++).catch(() => {});
    }
    const next: PlaylistRef[] = [];
    for (const p of getStoredPlaylistsRaw()) {
      const lives = inFolder(p.path, external);
      const sibling = p.siblingPath && !inFolder(p.siblingPath, external) ? p.siblingPath : undefined;
      const exported = (p.exportedPaths ?? []).filter((x) => !inFolder(x, external));
      if (lives && !sibling) continue; // era solo externa: su archivo ya se borró
      next.push({ ...p, path: lives ? sibling! : p.path, siblingPath: lives ? undefined : sibling, exportedPaths: exported.length ? exported : undefined });
    }
    save(next);
  } else {
    const plist = getStoredPlaylistsRaw();
    const existing = new Set((await api.scanPlaylistsFolder(external)).map((f) => f.name.toLowerCase()));
    const next: PlaylistRef[] = [];
    for (const p of plist) {
      const paths = getPlaylistWritePaths(p);
      if (paths.some((x) => inFolder(x, external))) {
        next.push(p);
        continue;
      }
      try {
        const parsed = (await api.loadPlaylistFile(p.path)) as { name: string; entries: unknown[] };
        const safe = p.name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "playlist";
        let fileName = safe;
        for (let n = 2; existing.has(fileName.toLowerCase()); n++) fileName = `${safe} (${n})`;
        existing.add(fileName.toLowerCase());
        const target = `${external.replace(/[\\/]+$/, "")}/${fileName}.m3u8`;
        await api.savePlaylistFile(parsed, target);
        created++;
        next.push({ ...p, exportedPaths: [...(p.exportedPaths ?? []), target] });
      } catch (err) {
        console.error("No se pudo copiar la playlist a la carpeta externa:", p.name, err);
        next.push(p);
      }
    }
    save(next);
  }
  localStorage.setItem(MODE_APPLIED_KEY, mode);
  return { removed, created };
}

/** Agrega a Sonora las playlists que ya haya en las carpetas elegidas (la local .mbp y, si hay, su par externo .m3u8). */
export async function importPlaylistsFromFolders(): Promise<void> {
  const { local, external } = getConfiguredPlaylistFolders();
  const localFiles = local ? (await api.scanPlaylistsFolder(local)).filter((f) => f.path.toLowerCase().endsWith(".mbp")) : [];
  const externalFiles =
    external && getPlaylistsMode() === "external"
      ? (await api.scanPlaylistsFolder(external)).filter((f) => /\.m3u8?$/i.test(f.path))
      : [];
  const byExternal = new Map(externalFiles.map((f) => [f.name.toLowerCase(), f]));
  const known = new Set(getStoredPlaylistsRaw().flatMap((p) => getPlaylistWritePaths(p)));
  const paired = new Set<string>();
  for (const lf of localFiles) {
    const match = byExternal.get(lf.name.toLowerCase());
    if (match) paired.add(match.name.toLowerCase());
    if (known.has(lf.path)) continue;
    const id = addPlaylist(lf.name, lf.path, lf.color ?? match?.color ?? undefined, match?.path);
    applyFileIcon(id, lf.icon ?? match?.icon);
  }
  for (const ef of externalFiles) {
    if (paired.has(ef.name.toLowerCase()) || known.has(ef.path)) continue;
    const id = addPlaylist(ef.name, ef.path, ef.color ?? undefined);
    applyFileIcon(id, ef.icon);
  }
}

/** Ícono que traía el archivo de la playlist (solo si es uno de los que Sonora conoce). */
function applyFileIcon(id: string, icon: string | null | undefined) {
  if (icon && (PLAYLIST_ICON_OPTIONS as readonly string[]).includes(icon)) {
    save(getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, iconName: icon as PlaylistIconName } : p)));
  }
}
