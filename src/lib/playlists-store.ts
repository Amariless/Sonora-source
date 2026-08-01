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
export function getPlaylistWritePaths(pl: Pick<PlaylistRef, "path" | "siblingPath">): string[] {
  return pl.siblingPath ? [pl.path, pl.siblingPath] : [pl.path];
}

const KEY = "sonora:playlists";

// Lectura cruda, en el orden real de guardado (alta = se agrega al final).
// USO INTERNO SOLAMENTE: los mutadores de acá abajo parten de esta función
// (no de getVisiblePlaylists) para no terminar persistiendo el orden
// invertido de exhibición como si fuera el orden de guardado — si lo
// hicieran, cada guardado invertiría el orden real y quedaría oscilando.
function getStoredPlaylistsRaw(): PlaylistRef[] {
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

export function setPlaylistColor(id: string, color: string) {
  save(getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, color } : p)));
}

export function setPlaylistIcon(id: string, iconName: PlaylistIconName | "") {
  save(getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, iconName: iconName || undefined } : p)));
}

// Punto extra 4: "resetear a valores por defecto" en vez de borrar la
// playlist entera (ya no hace falta un botón de eliminar en Configuración
// → Playlists; la playlist sigue viniendo de la carpeta escaneada).
export function resetPlaylistCustomization(id: string) {
  save(
    getStoredPlaylistsRaw().map((p) => (p.id === id ? { ...p, color: undefined, iconName: undefined } : p))
  );
}

// Punto 1: qué carpeta usar como "fuente primaria" (la que se lee para
// mostrar la playlist) cuando una playlist tiene par en ambas — la otra
// sigue recibiendo cada cambio igual (getPlaylistWritePaths escribe en
// las dos), esto solo afecta cuál se usa para LEER.
const PREFERRED_SOURCE_KEY = "sonora:playlistPreferredSource";
export type PlaylistPreferredSource = "local" | "external";

export function getPlaylistPreferredSource(): PlaylistPreferredSource {
  return (localStorage.getItem(PREFERRED_SOURCE_KEY) as PlaylistPreferredSource) || "local";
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
    merged.push({
      ...base,
      siblingPath: base.siblingPath ?? otherWithSibling?.path,
    });
  }

  save(merged);
  return { mergedCount: totalBefore - merged.length, totalBefore, totalAfter: merged.length };
}
