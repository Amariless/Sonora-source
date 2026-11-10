import { getLyricsOnline, getLyricsSearch } from "./lyrics-online-config";
import { api, type LyricLine, type SyncedLyrics, type TrackRow } from "./invoke";

export type LyricsMode = "synced" | "percent" | "none";

// Punto L: tramos largos sin canto (intro, solo instrumental, outro) antes
// dejaban la letra "colgada" en la última línea cantada durante todo el
// tramo. Se comparte entre el modo cine y el panel lateral una única lista
// "de exhibición" que intercala marcadores de instrumental entre las líneas
// reales, todos con su propio momento de activación — así ambos lugares
// resaltan/centran el marcador cuando la canción efectivamente está en ese
// tramo, con la misma lógica que ya usaban para las líneas cantadas.
export const INSTRUMENTAL_GAP_MS = 8000;

export type LyricsDisplayLine = { kind: "line"; line: LyricLine; startMs: number } | { kind: "gap"; startMs: number };

// Punto 4: algunas letras (sobre todo las que vienen de LRCLIB) traen
// renglones "reales" con marca de tiempo propia pero sin texto cantado —
// vacíos o con solo puntos ("...", "…") a modo de placeholder del tramo
// instrumental. Antes se mostraban tal cual (una línea en blanco, o
// literalmente "...", en el medio de la letra) — acá se tratan como el
// mismo indicador de melodía que ya existía para huecos largos sin ninguna
// línea de por medio.
// Punto 3 (ronda C): distintas fuentes de .lrc usan distintos rellenos para
// marcar "acá no se canta" — no solo puntos/puntos suspensivos, también
// guiones sueltos, asteriscos, virgulillas y el símbolo de nota musical
// (a veces repetido con espacios: "♪ ♪ ♪", "- - -", "***").
function isBlankOrEllipsisLine(text: string): boolean {
  return /^[.\-–—*~♪\s]*$/.test(text);
}

/// Letras por segundo con que se canta ESTA canción: mediana de los renglones que tienen al siguiente cerca
/// (los que tienen un hueco largo detrás no sirven: no se sabe cuándo terminaron de cantarse).
function typicalCharsPerSec(lines: LyricLine[]): number {
  const rates: number[] = [];
  lines.forEach((l, i) => {
    const next = lines[i + 1];
    if (!next) return;
    const dt = next.start_ms - l.start_ms;
    const len = l.text.trim().length;
    if (dt > 500 && dt < INSTRUMENTAL_GAP_MS && len > 8) rates.push(len / (dt / 1000));
  });
  if (rates.length < 3) return 12;
  rates.sort((a, b) => a - b);
  return rates[rates.length >> 1]!;
}

/// Mínimo de tiempo que debe quedar para que valga la pena mostrar los puntos de instrumental.
const MIN_GAP_SHOWN_MS = 3000;

export function buildLyricsDisplayLines(lines: LyricLine[], durationSecs?: number): LyricsDisplayLine[] {
  const raw: LyricsDisplayLine[] = [];
  const trackEndMs = durationSecs ? durationSecs * 1000 : undefined;
  const cps = typicalCharsPerSec(lines);
  if (lines.length > 0 && lines[0].start_ms > INSTRUMENTAL_GAP_MS) {
    raw.push({ kind: "gap", startMs: 0 });
  }
  lines.forEach((line, i) => {
    const blank = isBlankOrEllipsisLine(line.text);
    raw.push(blank ? { kind: "gap", startMs: line.start_ms } : { kind: "line", line, startMs: line.start_ms });
    const nextStart = lines[i + 1]?.start_ms ?? trackEndMs;
    if (!blank && nextStart !== undefined && nextStart - line.start_ms > INSTRUMENTAL_GAP_MS) {
      // El .lrc solo dice cuándo EMPIEZA cada renglón, no cuándo termina de cantarse. Los puntos no pueden
      // aparecer antes de que la frase termine (cortaba "All the noise and information…" por la mitad): se
      // esperan al punto medio del tramo o a la duración estimada del renglón (según el ritmo de la canción),
      // lo que llegue DESPUÉS. Si ya queda poco tiempo, no se muestran: es mejor no marcar nada que cortar la frase.
      const estimatedEnd = line.start_ms + (line.text.trim().length / cps) * 1000 * 1.15;
      const gapStart = Math.max(line.start_ms + (nextStart - line.start_ms) / 2, estimatedEnd);
      if (nextStart - gapStart >= MIN_GAP_SHOWN_MS) raw.push({ kind: "gap", startMs: gapStart });
    }
  });
  // Varios renglones vacíos/"..." seguidos (o uno de esos pegado al hueco
  // calculado arriba) no deben verse como varios indicadores de melodía
  // seguidos — solo el primero, que ya marca desde cuándo empieza el tramo.
  const out: LyricsDisplayLine[] = [];
  for (const dl of raw) {
    if (dl.kind === "gap" && out[out.length - 1]?.kind === "gap") continue;
    out.push(dl);
  }
  return out;
}

/// Índice de la última línea cuyo inicio ya pasó (0 si ninguna todavía). La
/// lista siempre viene ordenada por tiempo, así que alcanza con una búsqueda
/// binaria en vez de recorrerla entera en cada cuadro de animación.
export function findActiveLyricIndex(lines: { startMs: number }[], positionMs: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.startMs <= positionMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export interface LyricsLoadResult {
  lyrics: SyncedLyrics | null;
  mode: LyricsMode;
}

// Punto 1: el modo cine y el panel lateral (que ahora siempre está montado)
// buscaban la letra cada uno por su cuenta — dos pedidos en paralelo a
// LRCLIB para la MISMA canción, cada uno pagando el viaje de red completo
// (hasta 2 requests seguidos si falla la búsqueda exacta). Con esta cache
// por ruta de archivo, el segundo consumidor reusa la misma promesa en
// vuelo (o el resultado ya resuelto) en vez de duplicar la búsqueda.
const cache = new Map<string, Promise<LyricsLoadResult>>();
const CACHE_LIMIT = 50;

// Punto 3 (ronda G), bug real: esta cache vive toda la sesión, atada
// solo a la RUTA del archivo — si el usuario corrige artista/título desde
// "Editar canción" (o guarda una letra a mano), una búsqueda vieja
// cacheada como "no encontrada" antes de la corrección quedaba pegada
// para siempre, sin volver a intentarse nunca. Cualquier lugar que
// cambie la letra o la metadata de una pista debe llamar a esto para esa
// ruta antes de volver a pedirla.
export function invalidateLyricsCache(path: string): void {
  cache.delete(path);
}

/// Busca la letra de una pista: primero local (embebida / .lrc al lado del
/// archivo), después remota (LRCLIB). Punto 16: se comparte entre el modo
/// cine y el panel lateral nuevo para no repetir esta lógica dos veces.
export function loadLyricsForTrack(
  track: Pick<TrackRow, "path" | "artist" | "title" | "album" | "duration_secs"> | null,
  opts: { force?: boolean } = {}
): Promise<LyricsLoadResult> {
  if (!track) return Promise.resolve({ lyrics: null, mode: "none" });
  // "Sincronizar solo esta canción": busca y aproxima aunque la sincronía automática esté apagada.
  if (opts.force) return fetchLyricsUncached(track, true, true).catch(() => ({ lyrics: null, mode: "none" as const }));

  const cached = cache.get(track.path);
  if (cached) return cached;

  // Punto M-5: un error real (sin conexión, LRCLIB caído) no es lo mismo
  // que "esta canción no tiene letra" — antes ambos casos terminaban
  // cacheados igual, así que un problema de red pasajero dejaba la canción
  // marcada "sin letra" por el resto de la sesión, sin volver a intentar.
  // Acá solo se cachea un resultado genuino (encontrada o realmente no
  // encontrada); si hubo una excepción, se saca de la cache para que el
  // próximo pedido reintente solo.
  const promise = fetchLyricsUncached(track, getLyricsOnline(), getLyricsSearch()).catch((err) => {
    console.error("Error buscando letra:", err);
    cache.delete(track.path);
    return { lyrics: null, mode: "none" as const };
  });
  cache.set(track.path, promise);
  if (cache.size > CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  return promise;
}

// Bug real (reporte del usuario): "antes sentía que la mayoría de
// canciones estaban muy bien sincronizadas de manera predeterminada, ahora
// es como que ninguna lo está sin hacerlo manual". Causa: `getLocalLyrics`
// empezó a devolver también letra EMBEBIDA en el archivo (tag del editor
// de metadata externo) como respaldo del .lrc local — pero esa letra casi
// siempre es texto plano sin ninguna sincronía real, y como esto se
// consultaba ANTES que LRCLIB y cortaba la búsqueda ahí apenas hubiera
// ALGO en el tag, tapaba la sincronía DE VERDAD que LRCLIB sí tenía para
// la mayoría de canciones. Ahora: una sincronía local REAL (.lrc de
// verdad, o un tag embebido con timestamps de verdad) se sigue usando de
// una — no hace falta salir a la red para algo ya confiable. Pero una
// local SINTÉTICA (inventada, `is_synthetic_sync`) ya no corta el camino:
// se prueba LRCLIB igual, y solo si LRCLIB no tiene nada se cae de vuelta
// a esa sintética local (mejor que nada, pero como último recurso).
async function fetchLyricsUncached(
  track: Pick<TrackRow, "path" | "artist" | "title" | "album" | "duration_secs">,
  auto: boolean,
  search: boolean
): Promise<LyricsLoadResult> {
  const local = await api.getLocalLyrics(track.path);
  if (local && local.lines.length > 0 && !local.is_synthetic_sync) {
    return { lyrics: local, mode: local.lines.length > 1 ? "synced" : "percent" };
  }
  // Sin búsqueda ni sincronía automática: solo cuentan las letras ya sincronizadas de verdad.
  if (!auto && !search) return { lyrics: null, mode: "none" };

  // Búsqueda en internet (LRCLIB + NetEase) por "artista - canción", de las etiquetas o del nombre
  // del archivo. Un texto sin tiempos solo se acepta si la sincronía automática lo va a repartir.
  if (search) {
    const remote = await api.searchLyrics(track.path, track.artist, track.title, track.album, track.duration_secs);
    if (remote && remote.lines.length > 0 && (auto || !remote.is_synthetic_sync)) {
      return { lyrics: remote, mode: remote.lines.length > 1 ? "synced" : "percent" };
    }
  }

  // La búsqueda no halló nada (o está apagada): la sintética local, si había una, sigue siendo
  // mejor que texto plano sin avanzar en absoluto.
  if (auto && local && local.lines.length > 0) {
    return { lyrics: local, mode: local.lines.length > 1 ? "synced" : "percent" };
  }
  return { lyrics: null, mode: "none" };
}
