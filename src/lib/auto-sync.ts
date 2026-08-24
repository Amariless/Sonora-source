// Punto (pedido del usuario): "implementa el sistema que detecta de manera
// correcta la letra y las sincroniza" — ver auto_sync/mod.rs en el backend
// para cómo funciona de verdad (whisper.cpp reconociendo la voz + un
// algoritmo propio que alinea eso contra la letra real). Este archivo solo
// envuelve el evento de progreso que manda el backend mientras corre todo
// el proceso (descarga la primera vez, preparar el audio, transcribir,
// alinear) — mismo patrón que ya usa el resto de la app para eventos de
// Tauri (ver "media-key"/"smtc-button" en player-bar.ts).
import { listen } from "@tauri-apps/api/event";
import type { SyncedLyrics } from "./invoke";

export type AutoSyncStage = "whisper" | "extracting" | "model" | "preparing_audio" | "transcribing" | "aligning" | "done";

export interface AutoSyncProgress {
  stage: AutoSyncStage;
  /** 0..100, o -1 si esta etapa no tiene un porcentaje real (todo salvo las descargas). */
  pct: number;
  detail: string;
}

export const AUTO_SYNC_STAGE_LABELS: Record<AutoSyncStage, string> = {
  whisper: "Descargando whisper.cpp",
  extracting: "Descomprimiendo",
  model: "Descargando el modelo de voz (~1.5 GB, una sola vez)",
  preparing_audio: "Preparando el audio",
  transcribing: "Reconociendo la voz",
  aligning: "Alineando con la letra",
  done: "Listo",
};

export function onAutoSyncProgress(cb: (p: AutoSyncProgress) => void): Promise<() => void> {
  return listen<AutoSyncProgress>("auto-sync-progress", (e) => cb(e.payload));
}

// Convierte el resultado de auto_sync_lyrics directo a .lrc real — a
// diferencia del botón de a una canción (que llena la caja de "Editar
// canción" en formato de pantalla para que el usuario lo revise antes de
// guardar), el modo por lote (ver settings.ts) guarda derecho a disco sin
// pasar por ninguna caja, así que arma el .lrc final acá mismo.
export function syncedLyricsToLrc(lyrics: SyncedLyrics): string {
  return lyrics.lines
    .map((l) => {
      const ms = Math.max(0, Math.round(l.start_ms));
      const mm = Math.floor(ms / 60000);
      const ss = Math.floor((ms % 60000) / 1000);
      const cs = Math.floor((ms % 1000) / 10);
      return `[${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}.${String(cs).padStart(2, "0")}]${l.text}`;
    })
    .join("\n");
}

// Punto (pedido del usuario): "que tenga otro modo que sea solo a las
// canciones a las que no se les ha hecho eso" — qué canciones ya pasaron
// por la sincronización automática, para el modo "solo pendientes" del
// lote. Guardado en localStorage (mismo criterio liviano que el resto de
// marcas chicas de esta app, ej. "sonora:importedThemes") — no hace falta
// tocar la base de datos para esto.
const DONE_KEY = "sonora:autoSyncDonePaths";

export function getAutoSyncDonePaths(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(DONE_KEY) ?? "[]");
    return new Set(Array.isArray(raw) ? raw : []);
  } catch {
    return new Set();
  }
}

export function isAutoSyncDone(path: string): boolean {
  return getAutoSyncDonePaths().has(path);
}

export function markAutoSyncDone(path: string) {
  const set = getAutoSyncDonePaths();
  set.add(path);
  localStorage.setItem(DONE_KEY, JSON.stringify([...set]));
}
