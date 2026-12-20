import { open } from "@tauri-apps/plugin-dialog";
import { api, scansRunning } from "./invoke";

// Carpetas de la biblioteca guardadas — un valor dañado en localStorage no
// puede impedir que arranque el resto de la app.
export function readLibraryRoots(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem("sonora:libraryRoots") ?? "[]");
    return Array.isArray(raw) ? raw.filter((r): r is string => typeof r === "string") : [];
  } catch {
    return [];
  }
}

export function storeLibraryRoots(roots: string[]) {
  localStorage.setItem("sonora:libraryRoots", JSON.stringify(roots));
}

// ¿Hay un escaneo en marcha? Lo dicen los avisos de progreso (uno al terminar con scanned >= total).
// Antes del primer aviso se supone que sí durante unos segundos (el escaneo de arranque tarda en emitir).
const startedAt = performance.now();
let scanning = false;
let scanSeen = false;
let scanChecked = 0;
let scanTotal = 0;
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  void api.onScanProgress((p) => {
    scanSeen = true;
    scanChecked = p.scanned;
    scanTotal = p.totalCandidates;
    scanning = p.scanned < p.totalCandidates;
  });
}
listen();

export function scanState(): { active: boolean; checked: number; total: number } {
  const waitingFirst = !scanSeen && readLibraryRoots().length > 0 && performance.now() - startedAt < 8000;
  return { active: scanning || waitingFirst || scansRunning(), checked: scanChecked, total: scanTotal };
}

/** Pregunta por una carpeta de música, la guarda y la escanea. Devuelve false si se canceló. */
export async function addLibraryFolderAndScan(): Promise<boolean> {
  const selected = await open({ directory: true, multiple: false });
  if (!selected || Array.isArray(selected)) return false;
  const roots = readLibraryRoots();
  if (!roots.includes(selected)) {
    roots.push(selected);
    storeLibraryRoots(roots);
  }
  scanning = true;
  void api.scanLibrary(roots).catch((err) => {
    scanning = false;
    console.error("Sonora: no se pudo escanear:", err);
  });
  return true;
}
