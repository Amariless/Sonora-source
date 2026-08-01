import { store } from "./store";
import type { TrackRow } from "./invoke";

interface SavedSession {
  queue: TrackRow[];
  queueIndex: number;
  positionSecs: number;
}

const KEY = "sonora:lastSession";

export function saveSession() {
  const s = store.get();
  if (!s.currentTrack || s.queue.length === 0) return;
  const session: SavedSession = { queue: s.queue, queueIndex: s.queueIndex, positionSecs: s.positionSecs };
  try {
    localStorage.setItem(KEY, JSON.stringify(session));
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
