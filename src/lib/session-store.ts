import { store } from "./store";
import type { TrackRow } from "./invoke";

interface SavedSession {
  queue: TrackRow[];
  queueIndex: number;
  positionSecs: number;
}

const KEY = "sonora:lastSession";

// Bug real: esto guardaba `state.queue` completo (objetos TrackRow enteros,
// no solo rutas) cada 5 segundos sin importar el tamaño — con una cola
// grande (ej. "toda la biblioteca" como cola) se puede acercar bastante a
// la cuota de localStorage, y el `catch` de abajo se traga el error sin
// dejar rastro. En vez de reconstruir TrackRow completos desde rutas al
// arrancar (tocaría main.ts, fuera de este alcance), la solución simple:
// si la cola es muy grande, guardamos solo una ventana alrededor de la
// canción actual — alcanza para retomar sin arrastrar toda la biblioteca.
const MAX_SAVED_QUEUE_LENGTH = 2000;

function truncateQueueForSave(
  queue: TrackRow[],
  queueIndex: number
): { queue: TrackRow[]; queueIndex: number } {
  if (queue.length <= MAX_SAVED_QUEUE_LENGTH) return { queue, queueIndex };
  const half = Math.floor(MAX_SAVED_QUEUE_LENGTH / 2);
  let start = Math.max(0, queueIndex - half);
  let end = Math.min(queue.length, start + MAX_SAVED_QUEUE_LENGTH);
  start = Math.max(0, end - MAX_SAVED_QUEUE_LENGTH);
  return { queue: queue.slice(start, end), queueIndex: queueIndex - start };
}

const POS_KEY = "sonora:lastSession:pos";
let lastSavedQueue: unknown = null;
let lastSavedIndex = -1;
let lastSavedPos = -1;

export function saveSession() {
  const s = store.get();
  if (!s.currentTrack || s.queue.length === 0) return;
  try {
    // La cola (hasta 2000 canciones, ~1 MB) solo se reescribe si cambió; cada 5 s se guarda
    // únicamente la posición, que es un número. Antes se serializaba la cola entera cada vez.
    const { queue, queueIndex } = truncateQueueForSave(s.queue, s.queueIndex);
    if (s.queue !== lastSavedQueue || s.queueIndex !== lastSavedIndex) {
      const session: SavedSession = { queue, queueIndex, positionSecs: s.positionSecs };
      localStorage.setItem(KEY, JSON.stringify(session));
      lastSavedQueue = s.queue;
      lastSavedIndex = s.queueIndex;
      lastSavedPos = -1;
    }
    const pos = Math.floor(s.positionSecs);
    if (pos !== lastSavedPos) {
      localStorage.setItem(POS_KEY, JSON.stringify({ queueIndex, positionSecs: s.positionSecs }));
      lastSavedPos = pos;
    }
  } catch {
    /* localStorage lleno o similar — no es crítico, seguimos sin guardar */
  }
}

export function loadSession(): SavedSession | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedSession;
    if (!Array.isArray(parsed.queue) || parsed.queueIndex < 0 || parsed.queueIndex >= parsed.queue.length) return null;
    // La posición más reciente va en una clave aparte (ver saveSession); vale si es de esta misma canción.
    try {
      const p = JSON.parse(localStorage.getItem(POS_KEY) ?? "null") as { queueIndex?: number; positionSecs?: number } | null;
      if (p && p.queueIndex === parsed.queueIndex && typeof p.positionSecs === "number") parsed.positionSecs = p.positionSecs;
    } catch {
      /* sin posición aparte: se usa la de la sesión */
    }
    return parsed;
  } catch {
    return null;
  }
}

/// Guarda periódicamente (además de al cerrar) porque cerrar "a la fuerza"
/// (matar el proceso, apagar la PC) no siempre dispara beforeunload.
export function startSessionAutoSave() {
  window.addEventListener("beforeunload", saveSession);
  setInterval(saveSession, 5000);
}

// Punto 105 (ronda H): "recordar canción/cola" siempre fue automático y no
// se podía apagar. Se agrega como preferencia — apagado, la app arranca
// siempre limpia en la "Vista al iniciar" elegida, sin retomar nada.
const REMEMBER_KEY = "sonora:rememberSession";

export function getRememberSession(): boolean {
  return localStorage.getItem(REMEMBER_KEY) !== "false";
}

export function setRememberSession(enabled: boolean) {
  localStorage.setItem(REMEMBER_KEY, String(enabled));
}

// Punto 105: la decisión original (ver comentario en main.ts) era arrancar
// siempre en pausa a propósito, para no reproducir sola de golpe al abrir
// la app — se mantiene así por defecto, esto es un opt-in para quien
// prefiera lo contrario.
const AUTO_RESUME_KEY = "sonora:autoResumePlayback";

export function getAutoResumePlayback(): boolean {
  return localStorage.getItem(AUTO_RESUME_KEY) === "true";
}

export function setAutoResumePlayback(enabled: boolean) {
  localStorage.setItem(AUTO_RESUME_KEY, String(enabled));
}
