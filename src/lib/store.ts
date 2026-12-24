import type { TrackRow } from "./invoke";
import { getSmartShuffleSettings, type SmartShuffleSettings } from "./smart-shuffle-config";
import { getRating } from "./ratings";

export interface PlayerState {
  currentTrack: TrackRow | null;
  isPlaying: boolean;
  positionSecs: number;
  /// Timestamp (performance.now()) de cuándo se supo por última vez el
  /// valor REAL de positionSecs desde el backend. Junto con positionSecs,
  /// permite que cualquier componente (barra de reproducción, modo cine)
  /// calcule una posición interpolada consistente entre sí — antes cada
  /// uno interpolaba por su cuenta con relojes separados, y por eso la
  /// letra del modo cine podía desincronizarse de la barra de progreso.
  positionUpdatedAtMs: number;
  volume: number; // 0..1
  eqBypass: boolean;
  lyricsAutoScrollEnabled: boolean;
  shuffleEnabled: boolean;
  /// Cómo se comporta el aleatorio cuando está prendido (punto 17):
  /// "noRepeat" arma una cola de una sola vez y la recorre (así "anterior"
  /// vuelve de verdad sobre lo que ya sonó); "full" tira un número al azar
  /// en cada siguiente/anterior, sin memoria, pudiendo repetir canciones.
  shuffleStyle: "noRepeat" | "full";
  /// Orden aleatorio pre-armado (índices dentro de `queue`) para el modo
  /// "noRepeat", y posición actual dentro de ese orden (puntos 13/14/15).
  shuffleOrder: number[];
  shufflePos: number;
  repeatMode: "off" | "all" | "one";
  /// Lista de pistas "activa" (la última tabla desde la que se hizo play) y
  /// el índice actual dentro de ella — permite Siguiente/Anterior y el
  /// auto-avance al terminar una canción (puntos 20 y 29).
  queue: TrackRow[];
  queueIndex: number;
  /// Selección de una fila por clic simple (puntos 6/8) — independiente de
  /// cuál es la pista que efectivamente suena (punto 7).
  selectedTrackId: number | null;
  /// De qué playlist salió la `queue` actual (null = biblioteca general o
  /// una vista agrupada). Se usa para que "ir a la canción" desde el título
  /// pueda saltar directo a esa playlist en vez de a la biblioteca general.
  currentPlaylistId: string | null;
}

type Listener = (state: PlayerState) => void;

// Punto (reporte del usuario): aleatorio/repetir quedaban siempre apagados
// al reabrir la app, sin importar cómo los hubiera dejado la sesión
// anterior — a diferencia de "recordar canción y cola" (que sí es un
// toggle explícito en Configuración), esto no es opcional: son modos de
// reproducción, no la cola en sí, así que quedan guardados siempre.
const PLAYBACK_MODES_KEY = "sonora:playbackModes";

function loadPersistedPlaybackModes(): Pick<PlayerState, "shuffleEnabled" | "shuffleStyle" | "repeatMode"> {
  const defaults: Pick<PlayerState, "shuffleEnabled" | "shuffleStyle" | "repeatMode"> = {
    shuffleEnabled: false,
    shuffleStyle: "noRepeat",
    repeatMode: "off",
  };
  try {
    const raw = JSON.parse(localStorage.getItem(PLAYBACK_MODES_KEY) ?? "{}");
    if (typeof raw.shuffleEnabled === "boolean") defaults.shuffleEnabled = raw.shuffleEnabled;
    if (raw.shuffleStyle === "noRepeat" || raw.shuffleStyle === "full") defaults.shuffleStyle = raw.shuffleStyle;
    if (raw.repeatMode === "off" || raw.repeatMode === "all" || raw.repeatMode === "one") {
      defaults.repeatMode = raw.repeatMode;
    }
  } catch {
    /* corrupto o inexistente — se queda con los defaults de siempre */
  }
  return defaults;
}

function savePersistedPlaybackModes() {
  localStorage.setItem(
    PLAYBACK_MODES_KEY,
    JSON.stringify({
      shuffleEnabled: state.shuffleEnabled,
      shuffleStyle: state.shuffleStyle,
      repeatMode: state.repeatMode,
    })
  );
}

const state: PlayerState = {
  currentTrack: null,
  isPlaying: false,
  positionSecs: 0,
  positionUpdatedAtMs: performance.now(),
  volume: 0.8,
  eqBypass: false,
  lyricsAutoScrollEnabled: true,
  shuffleOrder: [],
  shufflePos: 0,
  queue: [],
  queueIndex: -1,
  selectedTrackId: null,
  currentPlaylistId: null,
  ...loadPersistedPlaybackModes(),
};

const listeners = new Set<Listener>();

export const store = {
  get: (): Readonly<PlayerState> => state,
  set: (patch: Partial<PlayerState>) => {
    // Al reanudar tras una pausa, el último valor de posición conocido es de
    // cuando se pausó: sin reiniciar su marca de tiempo, la interpolación
    // sumaba TODO el tiempo en pausa y la letra saltaba muy adelante hasta
    // que llegaba la posición real.
    if (patch.isPlaying === true && !state.isPlaying && !("positionUpdatedAtMs" in patch)) {
      patch = { ...patch, positionUpdatedAtMs: performance.now() };
    }
    Object.assign(state, patch);
    // Bug real: sin el try/catch, un listener suscripto que tira una
    // excepción cortaba el forEach entero — los listeners suscriptos
    // DESPUÉS de ese ni se enteraban del cambio de estado. Cada listener es
    // independiente, así que un error en uno no debería tapar a los demás.
    listeners.forEach((l) => {
      try {
        l(state);
      } catch (err) {
        console.error("Error en un listener de store.subscribe:", err);
      }
    });
    if ("shuffleEnabled" in patch || "shuffleStyle" in patch || "repeatMode" in patch) {
      savePersistedPlaybackModes();
    }
  },
  subscribe: (fn: Listener): (() => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/// Guarda un valor de posición que vino REALMENTE del backend (por ejemplo,
/// de sondear `get_position_secs` o al reposicionar con seek), junto con el
/// instante en que se supo — es la base para interpolar después.
///
/// `knownAtMs` es opcional y existe para el punto #22 (sincronía letra-
/// canción): cuando este valor viene de un `await` a un comando de Tauri
/// (IPC), el momento en que la respuesta LLEGA no es el mismo instante que
/// el backend efectivamente leyó — hay un viaje de ida y vuelta de por
/// medio (típicamente unos pocos ms, pero variable con la carga del
/// sistema). Si asumimos "ahora" como el instante de la lectura, cada
/// sondeo (cada 500ms) arranca la interpolación ya "adelantada" por esa
/// latencia, y se corrige de golpe en el siguiente sondeo — eso es
/// exactamente el patrón de "a veces se adelanta, a veces se atrasa" que
/// se veía en la letra sincronizada. El llamador puede pasar el instante
/// real (por ejemplo, el punto medio entre el pedido y la respuesta) en
/// vez de dejar que se use `performance.now()` de acá.
export function setKnownPosition(positionSecs: number, knownAtMs: number = performance.now()) {
  store.set({ positionSecs, positionUpdatedAtMs: knownAtMs });
}

// Punto 2 (letra desfasada): el motor de audio escribe el audio a un
// buffer de salida ANTES de que se escuche de verdad — la posición que
// reporta el backend corresponde a "samples ya entregados al buffer", no a
// "samples ya sonando", así que va sistemáticamente un poco adelantada al
// audio real. Cuánto exactamente depende del dispositivo/driver (no hay
// forma genérica de saberlo desde cpal), así que en vez de adivinar un
// valor fijo, se deja como una corrección manual en Configuración —
// negativo = la letra estaba adelantada, corregí atrasándola.
const LYRICS_SYNC_OFFSET_KEY = "sonora:lyricsSyncOffsetMs";

// Bug real: getInterpolatedPositionSecs() se llama desde loops de animación
// (hasta 60 veces por segundo) y hacía una lectura de localStorage en cada
// llamada solo para este offset, que casi nunca cambia. Se cachea en
// memoria con lectura perezosa (null = todavía no leído) y se actualiza acá
// mismo cuando se guarda un valor nuevo desde Configuración.
let cachedLyricsSyncOffsetMs: number | null = null;

export function getLyricsSyncOffsetMs(): number {
  if (cachedLyricsSyncOffsetMs === null) {
    cachedLyricsSyncOffsetMs = Number(localStorage.getItem(LYRICS_SYNC_OFFSET_KEY) ?? 0);
  }
  return cachedLyricsSyncOffsetMs;
}
export function setLyricsSyncOffsetMs(ms: number) {
  cachedLyricsSyncOffsetMs = ms;
  localStorage.setItem(LYRICS_SYNC_OFFSET_KEY, String(ms));
}

/// Posición interpolada al instante actual: si está reproduciendo, suma el
/// tiempo transcurrido desde el último valor real conocido. Es lo que debe
/// usar CUALQUIER UI que necesite la posición "en vivo" (barra de progreso,
/// letra sincronizada del modo cine, etc.) en vez de leer `positionSecs`
/// crudo, que solo se actualiza cada ~500ms.
export function getInterpolatedPositionSecs(): number {
  if (!state.isPlaying || !state.currentTrack) return state.positionSecs;
  // La posición real llega cada ~500 ms: más de unos segundos sin noticias
  // es un dato viejo, no tiempo que haya que sumar.
  const elapsed = Math.min(3, (performance.now() - state.positionUpdatedAtMs) / 1000);
  const offsetSecs = getLyricsSyncOffsetMs() / 1000;
  const corrected = state.positionSecs + elapsed - offsetSecs;
  return Math.min(Math.max(0, corrected), state.currentTrack.duration_secs);
}

// Punto 127 (reporte del usuario): "aleatorio inteligente" — cuánto pesa
// cada canción antes de barajar. 1 = peso neutro (igual que el azar
// puro de siempre). Combina las prioridades activas en un puntaje 0..1 y
// lo escala por la intensidad configurada.
function trackShuffleWeight(t: TrackRow, settings: SmartShuffleSettings): number {
  let score = 0;
  let count = 0;
  if (settings.favorLessPlayed) {
    // Escala logarítmica: 0 reproducciones pesa como 1 reproducción casi
    // igual (ambas "poco escuchadas"), pero aplasta fuerte a partir de
    // decenas de reproducciones — sin esto una canción con 1 play y otra
    // con 500 quedarían casi igual de "poco escuchadas" en escala lineal.
    score += 1 / (1 + Math.log2(1 + t.play_count));
    count++;
  }
  if (settings.favorHigherRated) {
    score += getRating(t) / 5;
    count++;
  }
  if (count === 0) return 1;
  return 1 + settings.intensity * (score / count) * 3;
}

/// Mejor esfuerzo, no una garantía matemática (punto 127, "evitar mismo
/// artista seguido"): recorre la cola una vez y, cada vez que dos canciones
/// consecutivas comparten artista, busca en una ventana chica más adelante
/// una candidata de un tercer artista para intercambiar. La ventana está
/// acotada a propósito — nada de buscar en toda la cola restante, que en
/// una biblioteca grande sería carísimo repetir en cada canción.
function spreadOutArtists(indices: number[]): number[] {
  const artistOf = (idx: number) => state.queue[idx]?.artist ?? "";
  const WINDOW = 12;
  for (let i = 1; i < indices.length; i++) {
    const prevArtist = artistOf(indices[i - 1]);
    const curArtist = artistOf(indices[i]);
    if (!curArtist || !prevArtist || curArtist !== prevArtist) continue;
    const end = Math.min(indices.length, i + WINDOW);
    for (let j = i + 1; j < end; j++) {
      const candidate = artistOf(indices[j]);
      if (candidate && candidate !== curArtist) {
        [indices[i], indices[j]] = [indices[j], indices[i]];
        break;
      }
    }
  }
  return indices;
}

/// Arma un orden aleatorio de los índices de `queue`, con la pista que está
/// sonando ahora puesta primera — así al armar la cola aleatoria no se
/// "pierde" lo que ya se estaba escuchando en este momento. Sin "aleatorio
/// inteligente" (o con una cola más grande que el umbral configurado, punto
/// 129) es un Fisher-Yates uniforme de siempre; con él activo, pesa cada
/// canción según las prioridades activas antes de barajar (punto 127).
function computeShuffleOrder(): number[] {
  const smart = getSmartShuffleSettings();
  const useSmart = smart.enabled && state.queue.length <= smart.largeQueueThreshold;

  let indices: number[];
  if (!useSmart) {
    indices = state.queue.map((_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [indices[i], indices[j]] = [indices[j], indices[i]];
    }
  } else {
    // Permutación pesada (algoritmo de Efraimidis-Spirakis): cada canción
    // saca una clave al azar elevada a 1/peso; ordenar de mayor a menor por
    // esa clave da un muestreo sin reemplazo proporcional al peso, sin el
    // costo de ir sacando una por una de una lista que se achica.
    indices = state.queue
      .map((t, i) => ({ i, key: Math.pow(Math.random(), 1 / trackShuffleWeight(t, smart)) }))
      .sort((a, b) => b.key - a.key)
      .map((e) => e.i);
    if (smart.avoidSameArtistBackToBack) indices = spreadOutArtists(indices);
  }

  if (state.queueIndex >= 0) {
    const curPos = indices.indexOf(state.queueIndex);
    if (curPos > 0) {
      indices.splice(curPos, 1);
      indices.unshift(state.queueIndex);
    }
  }
  return indices;
}

/// Si el aleatorio "sin repetir" ya está armado, lo vuelve a calcular con
/// la configuración actual de aleatorio inteligente — para que un cambio
/// desde Configuración (otra ventana) se note ya mismo en vez de recién en
/// la próxima vez que se prenda el aleatorio.
export function recomputeShuffleOrderIfActive() {
  if (!(state.shuffleEnabled && state.shuffleStyle === "noRepeat")) return;
  const newOrder = computeShuffleOrder();
  const pos = newOrder.indexOf(state.queueIndex);
  store.set({ shuffleOrder: newOrder, shufflePos: pos >= 0 ? pos : 0 });
}

/// Prende/apaga el aleatorio, armando (o limpiando) la cola real que lo
/// respalda. Usar esto en vez de `store.set({ shuffleEnabled })` directo.
export function setShuffleEnabled(enabled: boolean) {
  store.set({
    shuffleEnabled: enabled,
    shuffleOrder: enabled && state.shuffleStyle === "noRepeat" ? computeShuffleOrder() : [],
    shufflePos: 0,
  });
}

/// Cambia el modo de aleatorio (punto 17). Si ya está prendido y se pasa a
/// "noRepeat", arma la cola de una para arrancar a recorrerla ya mismo.
export function setShuffleStyle(shuffleStyle: PlayerState["shuffleStyle"]) {
  store.set({
    shuffleStyle,
    shuffleOrder: state.shuffleEnabled && shuffleStyle === "noRepeat" ? computeShuffleOrder() : [],
    shufflePos: 0,
  });
}

/// Arranca la reproducción de `tracks[index]`, dejando el resto de `tracks`
/// como cola para Siguiente/Anterior/auto-avance. `playlistId` identifica de
/// qué playlist salió esta cola (null = biblioteca general o una vista
/// agrupada), para que "ir a la canción" pueda saltar de vuelta ahí.
export function playFromQueue(tracks: TrackRow[], index: number, playlistId: string | null = null) {
  state.queue = tracks;
  state.queueIndex = index;
  state.currentPlaylistId = playlistId;
  state.shuffleOrder = state.shuffleEnabled && state.shuffleStyle === "noRepeat" ? computeShuffleOrder() : [];
  state.shufflePos = 0;
}

export function insertNextInQueue(track: TrackRow) {
  const insertAt = state.queueIndex >= 0 ? state.queueIndex + 1 : state.queue.length;
  state.queue = [...state.queue.slice(0, insertAt), track, ...state.queue.slice(insertAt)];
  // Punto 15: si hay una cola aleatoria armada, "reproducir a
  // continuación" tiene que respetarla también — no solo la lista cruda —
  // insertando la pista nueva justo después de la posición actual dentro
  // de ESE orden, y corriendo los índices que quedaron después del punto
  // de inserción en la lista cruda.
  if (state.shuffleOrder.length > 0) {
    const reindexed = state.shuffleOrder.map((idx) => (idx >= insertAt ? idx + 1 : idx));
    reindexed.splice(state.shufflePos + 1, 0, insertAt);
    state.shuffleOrder = reindexed;
  }
  store.set({});
}

export function addToEndOfQueue(track: TrackRow) {
  const newIndex = state.queue.length;
  state.queue = [...state.queue, track];
  if (state.queueIndex < 0) state.queueIndex = 0;
  // Punto 15: "añadir al final" también respeta la cola aleatoria — se
  // suma al final de ESE orden, no solo de la lista cruda.
  if (state.shuffleOrder.length > 0) {
    state.shuffleOrder = [...state.shuffleOrder, newIndex];
  }
  store.set({});
}

// ---- Edición de la cola ("A continuación") ----
//
// La cola real (`state.queue`) y el orden aleatorio (`shuffleOrder`, índices dentro de la cola) tienen
// que seguir diciendo lo mismo después de quitar o mover algo. Todo pasa por `rebuildQueue`: recibe los
// índices VIEJOS que se conservan, en el orden nuevo, y rehace cola, índice actual y orden aleatorio.
function rebuildQueue(keep: number[]) {
  const map = new Map<number, number>();
  keep.forEach((old, i) => map.set(old, i));
  const queue = keep.map((i) => state.queue[i]);
  const queueIndex = map.get(state.queueIndex) ?? (queue.length ? Math.min(state.queueIndex, queue.length - 1) : -1);
  let shuffleOrder: number[] = [];
  if (state.shuffleOrder.length > 0) {
    shuffleOrder = state.shuffleOrder.filter((i) => map.has(i)).map((i) => map.get(i)!);
  }
  const shufflePos = shuffleOrder.length > 0 ? Math.max(0, shuffleOrder.indexOf(queueIndex)) : 0;
  store.set({ queue, queueIndex, shuffleOrder, shufflePos });
}

/// Saca de la cola las canciones que están en esas posiciones "crudas". La que suena nunca se quita.
export function removeFromQueue(rawIndices: number[]) {
  const drop = new Set(rawIndices.filter((i) => i !== state.queueIndex));
  if (drop.size === 0) return;
  rebuildQueue(state.queue.map((_, i) => i).filter((i) => !drop.has(i)));
}

/// Vacía lo que viene después de la canción actual (lo ya sonado y la actual se quedan).
export function clearUpcomingQueue() {
  const keep = getFullQueueView()
    .filter((e) => e.isCurrent || e.isPast)
    .map((e) => e.rawIndex);
  if (keep.length === state.queue.length) return;
  if (state.shuffleEnabled && state.shuffleStyle === "noRepeat" && state.shuffleOrder.length === state.queue.length) {
    // Orden aleatorio armado: el "después" es lo que sigue en ESE orden, que se queda en el mismo orden.
    const set = new Set(keep);
    const kept = state.shuffleOrder.filter((i) => set.has(i));
    const map = new Map<number, number>();
    [...set].sort((a, b) => a - b).forEach((old, i) => map.set(old, i));
    const ordered = [...set].sort((a, b) => a - b);
    const queue = ordered.map((i) => state.queue[i]);
    const queueIndex = map.get(state.queueIndex) ?? -1;
    const shuffleOrder = kept.map((i) => map.get(i)!);
    store.set({ queue, queueIndex, shuffleOrder, shufflePos: Math.max(0, shuffleOrder.indexOf(queueIndex)) });
    return;
  }
  rebuildQueue([...keep].sort((a, b) => a - b));
}

/// Mueve una canción de la lista "A continuación" de una posición a otra (posiciones de la vista, la
/// misma lista que muestra `getFullQueueView`). Solo se mueve lo que viene después de la actual.
export function moveInQueueView(fromPos: number, toPos: number) {
  const view = getFullQueueView();
  const current = view.findIndex((e) => e.isCurrent);
  if (fromPos <= current || fromPos >= view.length) return;
  toPos = Math.max(current + 1, Math.min(view.length - 1, toPos));
  if (toPos === fromPos) return;
  if (state.shuffleEnabled && state.shuffleStyle === "noRepeat" && state.shuffleOrder.length === state.queue.length) {
    const order = [...state.shuffleOrder];
    const [moved] = order.splice(fromPos, 1);
    order.splice(toPos, 0, moved);
    store.set({ shuffleOrder: order, shufflePos: Math.max(0, order.indexOf(state.queueIndex)) });
    return;
  }
  const order = state.queue.map((_, i) => i);
  const [moved] = order.splice(fromPos, 1);
  order.splice(toPos, 0, moved);
  rebuildQueue(order);
}

/// Reordena lo que viene después de la canción actual (ordenar, invertir, barajar). `order` recibe esas
/// entradas y las devuelve en el orden nuevo.
export function sortUpcomingQueue(order: (upcoming: QueueViewEntry[]) => QueueViewEntry[]) {
  const view = getFullQueueView();
  const current = view.findIndex((e) => e.isCurrent);
  const head = view.slice(0, current + 1);
  const next = [...head, ...order(view.slice(current + 1))].map((e) => e.rawIndex);
  if (state.shuffleEnabled && state.shuffleStyle === "noRepeat" && state.shuffleOrder.length === state.queue.length) {
    store.set({ shuffleOrder: next, shufflePos: Math.max(0, next.indexOf(state.queueIndex)) });
    return;
  }
  rebuildQueue(next);
}

/// Salta directo a una posición puntual de la cola (clic en una canción de
/// la lista de "a continuación" del panel lateral — punto 16). Si el
/// aleatorio "sin repetir" está armado, también reubica `shufflePos` para
/// que siguiente/anterior sigan siendo consistentes desde ahí.
export function jumpToQueueIndex(rawIndex: number): TrackRow | null {
  if (rawIndex < 0 || rawIndex >= state.queue.length) return null;
  state.queueIndex = rawIndex;
  if (state.shuffleEnabled && state.shuffleStyle === "noRepeat") {
    const pos = state.shuffleOrder.indexOf(rawIndex);
    if (pos >= 0) state.shufflePos = pos;
  }
  return state.queue[rawIndex];
}

export interface QueueViewEntry {
  rawIndex: number;
  track: TrackRow;
  isCurrent: boolean;
  isPast: boolean;
}

/// Lista completa de la cola en el orden real de reproducción (respeta la
/// cola aleatoria si está armada) — incluye lo que ya pasó y la canción
/// actual, no solo lo que sigue (punto 21). Cada entrada trae el índice
/// "crudo" dentro de `queue`, para poder saltar con `jumpToQueueIndex`.
export function getFullQueueView(): QueueViewEntry[] {
  if (state.queue.length === 0) return [];

  if (state.shuffleEnabled && state.shuffleStyle === "full") {
    // "100% aleatorio" no arma cola real: se muestra la lista cruda tal
    // cual, solo marcando cuál es la actual.
    return state.queue.map((track, i) => ({
      rawIndex: i,
      track,
      isCurrent: i === state.queueIndex,
      isPast: false,
    }));
  }

  if (state.shuffleEnabled && state.shuffleStyle === "noRepeat" && state.shuffleOrder.length === state.queue.length) {
    return state.shuffleOrder.map((rawIndex, pos) => ({
      rawIndex,
      track: state.queue[rawIndex],
      isCurrent: pos === state.shufflePos,
      isPast: pos < state.shufflePos,
    }));
  }

  return state.queue.map((track, i) => ({
    rawIndex: i,
    track,
    isCurrent: i === state.queueIndex,
    isPast: i < state.queueIndex,
  }));
}

// Cuando "siguiente" depende del azar, lo ya sorteado se guarda: así mirar cuál viene (para dejarla
// preparada sin silencio) y avanzar de verdad dan la misma canción.
let drawnIndex: number | null = null;
let drawnOrder: number[] | null = null;

function drawIndex(): number {
  if (drawnIndex === null || drawnIndex >= state.queue.length) drawnIndex = Math.floor(Math.random() * state.queue.length);
  return drawnIndex;
}

function drawOrder(): number[] {
  if (!drawnOrder || drawnOrder.length !== state.queue.length) drawnOrder = computeShuffleOrder();
  return drawnOrder;
}

function advanceQueue(commit: boolean): TrackRow | null {
  if (state.queue.length === 0) return null;

  if (state.repeatMode === "one") {
    return state.queue[state.queueIndex] ?? null;
  }

  const go = (index: number, shufflePos = state.shufflePos): TrackRow => {
    if (commit) {
      state.queueIndex = index;
      state.shufflePos = shufflePos;
    }
    return state.queue[index];
  };

  if (state.shuffleEnabled) {
    if (state.shuffleStyle === "full") {
      // Punto 17, "100% aleatorio": sin cola ni memoria, cada siguiente es
      // un tiro de dados nuevo — puede repetir canciones ya sonadas.
      const index = drawIndex();
      if (commit) drawnIndex = null;
      return go(index);
    }
    // Puntos 13/14: "aleatorio sin repetir" camina por una cola pre-armada
    // en vez de tirar un número al azar en cada click — así "anterior"
    // (más abajo) puede volver de verdad sobre lo que ya sonó.
    if (state.shuffleOrder.length !== state.queue.length) {
      state.shuffleOrder = computeShuffleOrder();
      state.shufflePos = 0;
    }
    const nextPos = state.shufflePos + 1;
    if (nextPos >= state.shuffleOrder.length) {
      if (state.repeatMode !== "all") return null;
      const order = drawOrder();
      if (commit) {
        state.shuffleOrder = order;
        drawnOrder = null;
      }
      return go(order[0], 0);
    }
    return go(state.shuffleOrder[nextPos], nextPos);
  }

  const next = state.queueIndex + 1;
  if (next >= state.queue.length) return state.repeatMode === "all" ? go(0) : null;
  return go(next);
}

export function nextQueueTrack(): TrackRow | null {
  return advanceQueue(true);
}

/** La que vendría después, sin mover la cola. */
export function peekNextQueueTrack(): TrackRow | null {
  return advanceQueue(false);
}

export function prevQueueTrack(): TrackRow | null {
  if (state.queue.length === 0) return null;

  if (state.shuffleEnabled) {
    if (state.shuffleStyle === "full") {
      state.queueIndex = Math.floor(Math.random() * state.queue.length);
      return state.queue[state.queueIndex];
    }
    if (state.shuffleOrder.length !== state.queue.length) {
      state.shuffleOrder = computeShuffleOrder();
      state.shufflePos = 0;
    }
    // Punto 14: acá está el arreglo real — antes "anterior" ignoraba la
    // cola aleatoria y solo restaba 1 al índice de la lista cruda, así
    // que casi siempre caía en otra canción al azar en vez de la que
    // había sonado justo antes.
    const prevPos = state.shufflePos - 1;
    if (prevPos < 0) {
      if (state.repeatMode === "all") {
        state.shufflePos = state.shuffleOrder.length - 1;
        state.queueIndex = state.shuffleOrder[state.shufflePos];
        return state.queue[state.queueIndex];
      }
      return null;
    }
    state.shufflePos = prevPos;
    state.queueIndex = state.shuffleOrder[prevPos];
    return state.queue[state.queueIndex];
  }

  const prev = state.queueIndex - 1;
  if (prev < 0) return state.repeatMode === "all" ? state.queue[state.queue.length - 1] : null;
  state.queueIndex = prev;
  return state.queue[prev];
}
