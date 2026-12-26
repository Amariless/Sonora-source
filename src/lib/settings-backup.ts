import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { emit } from "@tauri-apps/api/event";

/**
 * Copia de seguridad de los ajustes: todo lo que la app guarda en `localStorage` con el prefijo
 * `sonora:`, menos lo que solo vale en ESTE equipo (carpetas, dispositivo de salida, sesión, depuración).
 * Las claves de Last.fm/ListenBrainz/Discord viven en `accounts.json`, nunca aquí.
 */
const PREFIX = "sonora:";
const FORMAT = 1;

const EXCLUDED_EXACT = new Set([
  "sonora:lastSession",
  "sonora:lastSession:pos",
  "sonora:lastSeenVersion",
  "sonora:updateSkipped",
  "sonora:libraryRoots",
  "sonora:playlists",
  "sonora:playlistsFolderLocal",
  "sonora:playlistsFolderExternal",
  "sonora:playlistsModeApplied",
  "sonora:customIconPath",
  "sonora:outputDeviceName",
  "sonora:appliedZoom",
  "sonora:lastView",
  "sonora:welcomeDone",
  "sonora:unwrappedSnoozeDay",
  "sonora:coverColorModeBeforeSong",
]);
const EXCLUDED_PREFIX = ["sonora:wmzPreview", "sonora:debug", "sonora:pending", "sonora:skip", "sonora:rating:path:", "sonora:favorite", "sonora:lastGroup:"];

export function isBackupKey(key: string): boolean {
  if (!key.startsWith(PREFIX) || EXCLUDED_EXACT.has(key)) return false;
  return !EXCLUDED_PREFIX.some((p) => key.startsWith(p));
}

export function collectSettings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !isBackupKey(key)) continue;
    const value = localStorage.getItem(key);
    if (value !== null) out[key] = value;
  }
  return out;
}

/** Valida el contenido de un archivo; devuelve los ajustes aceptados o `null` si no es una copia de Sonora. */
export function parseBackup(text: string): Record<string, string> | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const d = data as { app?: unknown; format?: unknown; settings?: unknown };
  if (d.app !== "sonora" || typeof d.format !== "number" || d.format > FORMAT) return null;
  if (!d.settings || typeof d.settings !== "object" || Array.isArray(d.settings)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(d.settings as Record<string, unknown>)) {
    if (typeof v === "string" && isBackupKey(k)) out[k] = v;
  }
  return out;
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Guarda los ajustes en un archivo. Devuelve la ruta, o `null` si se canceló. */
export async function exportSettingsToFile(): Promise<string | null> {
  const path = await save({
    defaultPath: `sonora-ajustes-${stamp()}.json`,
    filters: [{ name: "Sonora", extensions: ["json"] }],
  });
  if (!path) return null;
  const body = { app: "sonora", format: FORMAT, exportedAt: new Date().toISOString(), settings: collectSettings() };
  await writeTextFile(path, JSON.stringify(body, null, 1));
  return path;
}

export type ImportPick = { settings: Record<string, string>; count: number } | "invalid" | null;

/** Elige y lee un archivo de ajustes (sin aplicarlo). `null` = canceló; `"invalid"` = no es de Sonora. */
export async function pickSettingsFile(): Promise<ImportPick> {
  const path = await open({ multiple: false, filters: [{ name: "Sonora", extensions: ["json"] }] });
  if (!path || Array.isArray(path)) return null;
  const settings = parseBackup(await readTextFile(path));
  if (!settings || Object.keys(settings).length === 0) return "invalid";
  return { settings, count: Object.keys(settings).length };
}

/**
 * Aplica los ajustes leídos: reemplaza lo que hay en las claves del archivo (lo que el archivo no trae
 * se queda como está) y pide a la ventana principal que recargue la interfaz para que todo lo lea de nuevo.
 */
export async function applySettings(settings: Record<string, string>): Promise<void> {
  for (const [k, v] of Object.entries(settings)) localStorage.setItem(k, v);
  await emit("settings-imported");
  window.setTimeout(() => location.reload(), 150);
}
