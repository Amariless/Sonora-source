import { api, type TrackRow } from "./invoke";
import { addPlaylist, removePlaylist, getVisiblePlaylists } from "./playlists-store";
import { getAllTracksCached } from "./track-cache";

// Punto (ronda E/F): playlists inteligentes DE VERDAD — a diferencia de
// las 3 auto-playlists fijas del sidebar (calculadas al vuelo, sin
// archivo), estas las arma el usuario con sus propias reglas y quedan
// como una playlist real (.m3u8 en disco, dada de alta en
// playlists-store como cualquier otra) que se recalcula sola: al
// crearla/editarla, al terminar un reescaneo, o a pedido con "Actualizar
// ahora".
//
// Punto 2 (ronda F): cada "grupo" de condiciones tiene su propio peso —
// un grupo entero (sus condiciones se combinan con Y adentro del grupo)
// aporta un subconjunto de canciones a la playlist. Grupos con el MISMO
// peso se mezclan entre sí (unión, ordenada junta); grupos con peso
// distinto aparecen en bloques separados y en orden (menor peso primero)
// — así se arma, por ejemplo, "primero nunca reproducidas (peso 1),
// después las que no sonaron hace tiempo (peso 2)".

export type SmartRule =
  | { kind: "min_plays"; count: number }
  | { kind: "max_plays"; count: number }
  | { kind: "added_within_days"; days: number }
  | { kind: "not_played_within_days"; days: number }
  | { kind: "never_played" }
  | { kind: "genre_is"; value: string }
  | { kind: "artist_is"; value: string }
  | { kind: "album_is"; value: string }
  | { kind: "album_artist_is"; value: string }
  | { kind: "title_contains"; value: string }
  | { kind: "folder_contains"; value: string }
  | { kind: "year_from"; value: number }
  | { kind: "year_to"; value: number }
  | { kind: "duration_under_mins"; value: number }
  | { kind: "duration_over_mins"; value: number }
  | { kind: "min_bitrate_kbps"; value: number }
  | { kind: "lyrics_status"; value: LyricsStatusFilter };

/** Estado de la letra de una canción (lo calcula Rust: `lyrics_status`). `needs_sync` junta los que
 * todavía necesitan trabajo: sin letra, texto sin marcas, sincronizada a medias y sincronía automática. */
export type LyricsStatusFilter = "needs_sync" | "none" | "plain" | "partial" | "auto" | "synced";

export const LYRICS_STATUS_LABELS: Record<LyricsStatusFilter, string> = {
  needs_sync: "Sin sincronizar bien (sin letra, sin marcas o automática)",
  none: "Sin letra",
  plain: "Letra sin sincronizar (texto plano)",
  partial: "Sincronizada a medias (quedan renglones sin marca)",
  auto: "Sincronía automática (marcas a intervalos iguales)",
  synced: "Sincronizada de verdad",
};

export const RULE_LABELS: Record<SmartRule["kind"], string> = {
  min_plays: "Mínimo de reproducciones",
  max_plays: "Máximo de reproducciones",
  added_within_days: "Agregadas en los últimos... días",
  not_played_within_days: "No sonaron en los últimos... días",
  never_played: "Nunca reproducidas",
  genre_is: "Género es",
  artist_is: "Artista es",
  album_is: "Álbum es",
  album_artist_is: "Artista del álbum es",
  title_contains: "Título contiene",
  folder_contains: "Carpeta contiene",
  year_from: "Año desde",
  year_to: "Año hasta",
  duration_under_mins: "Duración menor a... minutos",
  duration_over_mins: "Duración mayor a... minutos",
  min_bitrate_kbps: "Calidad mínima (kbps)",
  lyrics_status: "Letra",
};

export function defaultRuleFor(kind: SmartRule["kind"]): SmartRule {
  switch (kind) {
    case "min_plays":
      return { kind, count: 5 };
    case "max_plays":
      return { kind, count: 2 };
    case "added_within_days":
      return { kind, days: 30 };
    case "not_played_within_days":
      return { kind, days: 60 };
    case "never_played":
      return { kind };
    case "genre_is":
    case "artist_is":
    case "album_is":
    case "album_artist_is":
    case "title_contains":
    case "folder_contains":
      return { kind, value: "" };
    case "year_from":
      return { kind, value: 2000 };
    case "year_to":
      return { kind, value: new Date().getFullYear() };
    case "duration_under_mins":
      return { kind, value: 3 };
    case "duration_over_mins":
      return { kind, value: 6 };
    case "min_bitrate_kbps":
      return { kind, value: 256 };
    case "lyrics_status":
      return { kind, value: "needs_sync" };
  }
}

export type SmartSortField = "play_count" | "date_added_at" | "last_played_at" | "title" | "random";

export interface SmartRuleGroup {
  id: string;
  /** Menor peso = aparece antes en la playlist. Grupos con el mismo peso
   * se mezclan (unión) en vez de quedar en bloques separados. */
  weight: number;
  /** Condiciones combinadas con Y dentro de este grupo. */
  rules: SmartRule[];
}

export interface SmartPlaylistDef {
  id: string;
  name: string;
  /** Punto (ronda H): descripción propia, opcional — a diferencia de las
   * 3 auto-playlists fijas del sidebar (con su texto fijo en
   * SMART_PLAYLIST_META de library.ts), estas las escribe el usuario. */
  description?: string;
  path: string;
  groups: SmartRuleGroup[];
  sortField: SmartSortField;
  sortDir: "asc" | "desc";
  limit: number; // 0 = sin límite
}

const KEY = "sonora:smartPlaylistDefs";
const DAY_SECS = 24 * 60 * 60;

function readDefsRaw(): unknown[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Punto 2 (ronda F): las primeras playlists inteligentes (antes de que
// existieran los grupos con peso) se guardaron con `rules: SmartRule[]`
// suelto en vez de `groups`. Se migran solas a un único grupo de peso 0,
// sin que el usuario tenga que volver a armarlas.
function migrateDef(raw: unknown): SmartPlaylistDef | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (Array.isArray(r.groups)) return r as unknown as SmartPlaylistDef;
  if (Array.isArray(r.rules)) {
    return {
      id: r.id as string,
      name: r.name as string,
      path: r.path as string,
      groups: [{ id: "legacy", weight: 0, rules: r.rules as SmartRule[] }],
      sortField: (r.sortField as SmartSortField) ?? "play_count",
      sortDir: (r.sortDir as "asc" | "desc") ?? "desc",
      limit: (r.limit as number) ?? 100,
    };
  }
  return null;
}

function readDefs(): SmartPlaylistDef[] {
  return readDefsRaw()
    .map(migrateDef)
    .filter((d): d is SmartPlaylistDef => d !== null);
}
function writeDefs(defs: SmartPlaylistDef[]) {
  localStorage.setItem(KEY, JSON.stringify(defs));
}

export function getSmartPlaylistDefs(): SmartPlaylistDef[] {
  return readDefs();
}

export function getSmartPlaylistDef(id: string): SmartPlaylistDef | undefined {
  return readDefs().find((d) => d.id === id);
}

export function saveSmartPlaylistDef(def: SmartPlaylistDef) {
  const defs = readDefs();
  const idx = defs.findIndex((d) => d.id === def.id);
  if (idx >= 0) defs[idx] = def;
  else defs.push(def);
  writeDefs(defs);
}

// Bug real (encontrado al agregar borrado de playlists normales, mismo
// pedido del usuario): esto sacaba la definición y la entrada del store,
// pero nunca el .m3u8 real en disco — quedaba huérfano para siempre en la
// carpeta de playlists inteligentes.
export async function deleteSmartPlaylistDef(id: string): Promise<void> {
  const def = getSmartPlaylistDef(id);
  writeDefs(readDefs().filter((d) => d.id !== id));
  removePlaylist(id);
  if (def) {
    await api.deletePlaylistFile(def.path).catch(() => {
      /* si ya no existía en disco, no hay nada más que hacer */
    });
  }
}

function matchesRule(t: TrackRow, rule: SmartRule, lyrics: Map<string, string>): boolean {
  const nowSecs = Date.now() / 1000;
  switch (rule.kind) {
    case "min_plays":
      return t.play_count >= rule.count;
    case "max_plays":
      return t.play_count <= rule.count;
    case "added_within_days":
      return nowSecs - t.date_added_at <= rule.days * DAY_SECS;
    case "not_played_within_days":
      // "Hace tiempo que no suena" solo tiene sentido si alguna vez sonó
      // — si nunca se reprodujo, eso lo cubre "never_played" aparte.
      return t.last_played_at !== null && nowSecs - t.last_played_at > rule.days * DAY_SECS;
    case "never_played":
      return t.play_count === 0;
    case "genre_is":
      return (t.genre ?? "").toLowerCase() === rule.value.toLowerCase();
    case "artist_is":
      return (t.artist ?? "").toLowerCase() === rule.value.toLowerCase();
    case "album_is":
      return (t.album ?? "").toLowerCase() === rule.value.toLowerCase();
    case "album_artist_is":
      return (t.album_artist ?? "").toLowerCase() === rule.value.toLowerCase();
    case "title_contains":
      return (t.title ?? "").toLowerCase().includes(rule.value.toLowerCase());
    case "folder_contains":
      return t.path.toLowerCase().includes(rule.value.toLowerCase());
    case "year_from":
      return (t.year ?? 0) >= rule.value;
    case "year_to":
      return (t.year ?? 9999) <= rule.value;
    case "duration_under_mins":
      return t.duration_secs < rule.value * 60;
    case "duration_over_mins":
      return t.duration_secs > rule.value * 60;
    case "min_bitrate_kbps":
      return (t.bitrate_kbps ?? 0) >= rule.value;
    case "lyrics_status": {
      const status = lyrics.get(t.path) ?? "none";
      return rule.value === "needs_sync" ? status !== "synced" : status === rule.value;
    }
  }
}

function matchesGroup(t: TrackRow, group: SmartRuleGroup, lyrics: Map<string, string>): boolean {
  return group.rules.length > 0 && group.rules.every((r) => matchesRule(t, r, lyrics));
}

/** Estado de la letra de cada canción, pedido a Rust por tandas (solo si alguna regla lo usa). */
async function loadLyricsStatuses(def: SmartPlaylistDef, tracks: TrackRow[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!def.groups.some((g) => g.rules.some((r) => r.kind === "lyrics_status"))) return map;
  const CHUNK = 400;
  for (let i = 0; i < tracks.length; i += CHUNK) {
    const part = await api.getLyricsStatuses(tracks.slice(i, i + CHUNK).map((t) => t.path)).catch(() => ({}) as Record<string, string>);
    for (const [path, status] of Object.entries(part)) map.set(path, status);
  }
  return map;
}

function sortTracks(tracks: TrackRow[], field: SmartSortField, dir: "asc" | "desc"): TrackRow[] {
  if (field === "random") {
    const shuffled = tracks.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
  }
  const mul = dir === "asc" ? 1 : -1;
  return tracks.slice().sort((a, b) => {
    if (field === "title") return mul * (a.title ?? "").localeCompare(b.title ?? "");
    const av = field === "last_played_at" ? (a[field] ?? 0) : a[field];
    const bv = field === "last_played_at" ? (b[field] ?? 0) : b[field];
    return mul * ((av as number) - (bv as number));
  });
}

export async function evaluateSmartPlaylist(def: SmartPlaylistDef): Promise<TrackRow[]> {
  // Bug real: esto pedía la biblioteca entera directo de la API, ignorando
  // la caché en memoria de track-cache.ts que existe justo para esto — cada
  // recálculo de playlist inteligente (al crearla/editarla, al terminar un
  // reescaneo, con "Actualizar ahora") repetía el viaje de IPC completo aun
  // cuando otra vista ya lo había pedido segundos antes.
  const allTracks = await getAllTracksCached();
  const lyrics = await loadLyricsStatuses(def, allTracks);
  const weights = [...new Set(def.groups.map((g) => g.weight))].sort((a, b) => a - b);
  const seen = new Set<string>();
  const blocks: TrackRow[] = [];
  for (const w of weights) {
    const groupsAtWeight = def.groups.filter((g) => g.weight === w);
    const matched = allTracks.filter((t) => !seen.has(t.path) && groupsAtWeight.some((g) => matchesGroup(t, g, lyrics)));
    matched.forEach((t) => seen.add(t.path));
    blocks.push(...sortTracks(matched, def.sortField, def.sortDir));
  }
  return def.limit > 0 ? blocks.slice(0, def.limit) : blocks;
}

/** Recalcula y reescribe el archivo .m3u8 real de una playlist inteligente. */
export async function refreshSmartPlaylistFile(def: SmartPlaylistDef): Promise<void> {
  const tracks = await evaluateSmartPlaylist(def);
  const playlistData = {
    name: def.name,
    entries: tracks.map((t) => ({
      path: t.path,
      duration_secs: t.duration_secs,
      display_title: `${t.artist ?? ""} - ${t.title ?? t.path.split(/[\\/]/).pop()}`,
    })),
  };
  // Si el usuario prendió "incluir en mis carpetas de playlists", las
  // copias de ahí se mantienen al día junto con el archivo propio.
  const ref = getVisiblePlaylists().find((p) => p.id === def.id);
  await api.savePlaylistFile(playlistData, def.path);
  for (const extra of ref?.exportedPaths ?? []) {
    await api.savePlaylistFile(playlistData, extra).catch((err) => {
      console.error("No se pudo actualizar la copia de la playlist en la carpeta:", err);
    });
  }
}

export async function refreshAllSmartPlaylists(): Promise<void> {
  for (const def of getSmartPlaylistDefs()) {
    await refreshSmartPlaylistFile(def).catch((err) => {
      console.error(`No se pudo actualizar la playlist inteligente "${def.name}":`, err);
    });
  }
}

/** Crea una playlist inteligente nueva: archivo real en disco + entrada
 * normal en playlists-store (aparece en el sidebar como cualquier otra). */
export async function createSmartPlaylist(
  name: string,
  groups: SmartRuleGroup[],
  sortField: SmartSortField,
  sortDir: "asc" | "desc",
  limit: number,
  description?: string
): Promise<SmartPlaylistDef> {
  const dir = await api.getSmartPlaylistsDir();
  const safeName = name.replace(/[^a-zA-Z0-9_\-áéíóúÁÉÍÓÚñÑ ]+/g, "_").trim() || "playlist";
  const path = `${dir.replace(/[\\/]+$/, "")}/${safeName}-${Date.now()}.m3u8`;
  const id = addPlaylist(name, path);
  const def: SmartPlaylistDef = { id, name, description: description || undefined, path, groups, sortField, sortDir, limit };
  saveSmartPlaylistDef(def);
  try {
    await refreshSmartPlaylistFile(def);
  } catch (err) {
    // Bug real: si este último paso falla, `addPlaylist` y
    // `saveSmartPlaylistDef` ya habían quedado guardados apuntando a un
    // .m3u8 que nunca se llegó a escribir — una entrada huérfana en el
    // sidebar que nunca muestra canciones. Deshacemos los dos pasos
    // anteriores antes de propagar el error.
    await deleteSmartPlaylistDef(id);
    throw err;
  }
  return def;
}
