// Punto (pedido del usuario): editor de sincronización de letra a pantalla
// completa — "cambiar estos botones" (el 7mo botón) solo cambia QUÉ TECLA
// dispara cada acción, no reordena ni oculta nada (a diferencia del editor
// de botones de la barra de reproducción) — mismo criterio elegido por el
// usuario al preguntarle. Mismo patrón chico de config que el resto de la
// app (localStorage + evento para avisar a quien esté escuchando).

export type LyricsSyncActionId = "back" | "forward" | "line" | "melodic" | "pause";

export const LYRICS_SYNC_ACTION_LABELS: Record<LyricsSyncActionId, string> = {
  back: "Retroceder unos segundos",
  forward: "Avanzar unos segundos",
  line: "Marcar salto de línea",
  melodic: "Marcar tramo instrumental (puntos)",
  pause: "Pausar / reanudar",
};

// Punto: "2 para retroceder/avanzar (flechitas y A-D por defecto)" — cada
// una de esas dos acciones arranca con DOS teclas por defecto (la flecha Y
// la letra), a diferencia del resto que arranca con una sola.
//
// Punto (pedido del usuario, teclas por defecto reajustadas): Espacio pasó
// de "marcar renglón" a "pausar/reanudar" (el uso más frecuente merece la
// tecla más grande y accesible) — "marcar renglón" e "instrumental" se
// mueven a Z/X, junto a A/D en el teclado, para poder ajustar todo sin
// mover la mano del bloque de teclas de la izquierda.
export const DEFAULT_LYRICS_SYNC_KEYS: Record<LyricsSyncActionId, string[]> = {
  back: ["ArrowLeft", "a"],
  forward: ["ArrowRight", "d"],
  line: ["z"],
  melodic: ["x"],
  pause: [" "],
};

const STORAGE_KEY = "sonora:lyricsSyncKeys";

// Punto (pedido del usuario): "permite ajustar cuanto quiero que se
// retroceda/avance" — antes el salto de "back"/"forward" era un número fijo
// (3s) escrito a mano en lyrics-sync-editor.ts. Vive en Config del diálogo
// "Editar canción" (junto al botón "Sincronizar con la canción" — ver
// track-context-menu.ts) en vez de en el propio editor de pantalla completa,
// porque es más una preferencia general que algo que se cambia canción a
// canción.
const SEEK_NUDGE_KEY = "sonora:lyricsSyncSeekNudgeSecs";
const DEFAULT_SEEK_NUDGE_SECS = 3;

export function getLyricsSyncSeekNudgeSecs(): number {
  const raw = Number(localStorage.getItem(SEEK_NUDGE_KEY));
  return raw > 0 && isFinite(raw) ? raw : DEFAULT_SEEK_NUDGE_SECS;
}

export function setLyricsSyncSeekNudgeSecs(secs: number) {
  const clamped = Math.max(0.5, Math.min(15, secs));
  localStorage.setItem(SEEK_NUDGE_KEY, String(clamped));
}

export function getLyricsSyncKeys(): Record<LyricsSyncActionId, string[]> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LYRICS_SYNC_KEYS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_LYRICS_SYNC_KEYS, ...parsed };
  } catch {
    return { ...DEFAULT_LYRICS_SYNC_KEYS };
  }
}

export function setLyricsSyncKey(action: LyricsSyncActionId, keys: string[]) {
  const current = getLyricsSyncKeys();
  current[action] = keys;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
}

export function resetLyricsSyncKeys() {
  localStorage.removeItem(STORAGE_KEY);
}

// Normaliza un KeyboardEvent a la misma forma en que se guardan las teclas
// acá (event.key en minúscula para letras, tal cual para flechas/espacio).
export function normalizeSyncKey(e: KeyboardEvent): string {
  return e.key === " " ? " " : e.key.length === 1 ? e.key.toLowerCase() : e.key;
}

export function findSyncAction(e: KeyboardEvent, keys: Record<LyricsSyncActionId, string[]>): LyricsSyncActionId | null {
  const k = normalizeSyncKey(e);
  for (const action of Object.keys(keys) as LyricsSyncActionId[]) {
    if (keys[action].includes(k)) return action;
  }
  return null;
}

export function keyDisplayName(key: string): string {
  if (key === " ") return "Espacio";
  if (key.startsWith("Arrow")) return key.replace("Arrow", "") === "Left" ? "←" : key.replace("Arrow", "") === "Right" ? "→" : key.replace("Arrow", "") === "Up" ? "↑" : "↓";
  return key.length === 1 ? key.toUpperCase() : key;
}
