// Punto 101 (ronda H): atajos de teclado configurables. Antes no existía
// NINGÚN atajo propio (solo las teclas multimedia de hardware) — esto arma
// el catálogo completo desde cero: qué acciones tienen atajo, con qué
// tecla vienen por defecto (vacío para las menos típicas), y permite que
// una misma acción responda a VARIAS combinaciones a la vez (ej. Espacio Y
// Enter para reproducir/pausar).

export type ShortcutActionId =
  | "playPause"
  | "next"
  | "prev"
  | "seekForward"
  | "seekBackward"
  | "volumeUp"
  | "volumeDown"
  | "mute"
  | "shuffle"
  | "repeat"
  | "cinemaMode"
  | "consoleMode"
  | "consoleNextTheme"
  | "nextMiniSkin"
  | "cinemaBackground"
  | "cinemaLyrics"
  | "openUnwrapped"
  | "fullscreen"
  | "focusSearch"
  | "toggleSidePanel"
  | "toggleMiniPlayer"
  | "openSettings"
  | "goToLibrary"
  | "toggleEqBypass"
  | "showLyricsTab"
  | "showQueueTab"
  | "rate0"
  | "rate1"
  | "rate2"
  | "rate3"
  | "rate4"
  | "rate5";

export interface ShortcutActionDef {
  id: ShortcutActionId;
  label: string;
  group: string;
  defaults: string[];
}

// El "combo" es un string tipo "Ctrl+ArrowRight" armado a partir de
// KeyboardEvent.code (no .key) — así no depende de la distribución de
// teclado activa (KeyM siempre es la tecla física M, sin importar si el
// teclado está en español/inglés/etc).
export const SHORTCUT_ACTIONS: ShortcutActionDef[] = [
  { id: "playPause", label: "Reproducir / pausar", group: "Reproducción", defaults: ["Space", "Enter"] },
  { id: "next", label: "Siguiente canción", group: "Reproducción", defaults: ["Ctrl+ArrowRight"] },
  { id: "prev", label: "Canción anterior", group: "Reproducción", defaults: ["Ctrl+ArrowLeft"] },
  { id: "seekForward", label: "Adelantar 5 segundos", group: "Reproducción", defaults: ["ArrowRight"] },
  { id: "seekBackward", label: "Retroceder 5 segundos", group: "Reproducción", defaults: ["ArrowLeft"] },
  { id: "volumeUp", label: "Subir volumen", group: "Reproducción", defaults: ["ArrowUp"] },
  { id: "volumeDown", label: "Bajar volumen", group: "Reproducción", defaults: ["ArrowDown"] },
  { id: "mute", label: "Silenciar / restaurar volumen", group: "Reproducción", defaults: ["KeyM"] },
  { id: "shuffle", label: "Alternar aleatorio", group: "Reproducción", defaults: ["KeyS"] },
  { id: "repeat", label: "Ciclar modo repetir", group: "Reproducción", defaults: ["KeyR"] },
  { id: "cinemaMode", label: "Abrir modo cine", group: "Modos", defaults: ["KeyF"] },
  { id: "cinemaBackground", label: "Modo cine: cambiar el fondo", group: "Modos", defaults: ["KeyB"] },
  { id: "cinemaLyrics", label: "Modo cine: mostrar/ocultar letra", group: "Modos", defaults: ["KeyL"] },
  { id: "consoleMode", label: "Abrir modo consola", group: "Modos", defaults: ["KeyG"] },
  { id: "consoleNextTheme", label: "Modo consola: siguiente tema", group: "Modos", defaults: ["Shift+KeyG"] },
  { id: "toggleMiniPlayer", label: "Abrir o cerrar el mini reproductor", group: "Modos", defaults: ["KeyP"] },
  { id: "nextMiniSkin", label: "Mini reproductor: siguiente skin", group: "Modos", defaults: ["Shift+KeyP"] },
  { id: "openUnwrapped", label: "Abrir mi Unwrapped", group: "Modos", defaults: ["KeyU"] },
  { id: "fullscreen", label: "Pantalla completa", group: "Ventana", defaults: ["F11"] },
  { id: "focusSearch", label: "Buscar en la biblioteca", group: "Ventana", defaults: ["Ctrl+KeyF"] },
  { id: "toggleSidePanel", label: "Mostrar/ocultar panel lateral", group: "Ventana", defaults: [] },
  { id: "openSettings", label: "Abrir Configuración", group: "Ventana", defaults: ["Ctrl+Comma"] },
  { id: "goToLibrary", label: "Ir a la biblioteca completa", group: "Ventana", defaults: [] },
  { id: "showLyricsTab", label: "Panel lateral: mostrar letra", group: "Ventana", defaults: [] },
  { id: "showQueueTab", label: "Panel lateral: mostrar cola", group: "Ventana", defaults: [] },
  { id: "toggleEqBypass", label: "Prender/apagar el ecualizador", group: "Reproducción", defaults: [] },
  { id: "rate0", label: "Quitar calificación", group: "Calificación", defaults: ["Digit0"] },
  { id: "rate1", label: "Calificar 1 estrella", group: "Calificación", defaults: ["Digit1"] },
  { id: "rate2", label: "Calificar 2 estrellas", group: "Calificación", defaults: ["Digit2"] },
  { id: "rate3", label: "Calificar 3 estrellas", group: "Calificación", defaults: ["Digit3"] },
  { id: "rate4", label: "Calificar 4 estrellas", group: "Calificación", defaults: ["Digit4"] },
  { id: "rate5", label: "Calificar 5 estrellas", group: "Calificación", defaults: ["Digit5"] },
];

const KEY = "sonora:shortcuts";

type Bindings = Partial<Record<ShortcutActionId, string[]>>;

function readBindings(): Bindings {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}

function writeBindings(bindings: Bindings) {
  localStorage.setItem(KEY, JSON.stringify(bindings));
}

export function getShortcutKeys(action: ShortcutActionId): string[] {
  const bindings = readBindings();
  const stored = bindings[action];
  if (stored) return stored;
  // Una tecla de fábrica que ya diste a otra acción sigue siendo de esa: no hay choques al añadir atajos nuevos.
  const taken = new Set(Object.values(bindings).flat());
  return (SHORTCUT_ACTIONS.find((a) => a.id === action)?.defaults ?? []).filter((combo) => !taken.has(combo));
}

/// Todo el mapa combo -> acción, para el listener global (una sola pasada
/// por evento en vez de recorrer las 21 acciones en cada tecla).
export function getShortcutMap(): Map<string, ShortcutActionId> {
  const map = new Map<string, ShortcutActionId>();
  for (const def of SHORTCUT_ACTIONS) {
    for (const combo of getShortcutKeys(def.id)) map.set(combo, def.id);
  }
  return map;
}

/// null si el combo está libre; si no, la acción que ya lo tiene asignado.
export function findConflict(combo: string, excludeAction?: ShortcutActionId): ShortcutActionId | null {
  for (const def of SHORTCUT_ACTIONS) {
    if (def.id === excludeAction) continue;
    if (getShortcutKeys(def.id).includes(combo)) return def.id;
  }
  return null;
}

export function addShortcutKey(action: ShortcutActionId, combo: string) {
  const bindings = readBindings();
  const current = bindings[action] ?? getShortcutKeys(action);
  if (current.includes(combo)) return;
  bindings[action] = [...current, combo];
  writeBindings(bindings);
}

export function removeShortcutKey(action: ShortcutActionId, combo: string) {
  const bindings = readBindings();
  const current = bindings[action] ?? getShortcutKeys(action);
  bindings[action] = current.filter((c) => c !== combo);
  writeBindings(bindings);
}

export function resetShortcut(action: ShortcutActionId) {
  const bindings = readBindings();
  delete bindings[action];
  writeBindings(bindings);
}

/// Arma el string de combo a partir de un KeyboardEvent — null si la tecla
/// sola es un modificador (Ctrl/Shift/Alt/Meta), que no cuenta como atajo.
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"].includes(e.code)) {
    return null;
  }
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(e.code);
  return parts.join("+");
}

const CODE_DISPLAY: Record<string, string> = {
  Space: "Espacio",
  Enter: "Enter",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
  Comma: ",",
};

export function comboToDisplay(combo: string): string {
  return combo
    .split("+")
    .map((part) => {
      if (CODE_DISPLAY[part]) return CODE_DISPLAY[part];
      if (part.startsWith("Key")) return part.slice(3);
      if (part.startsWith("Digit")) return part.slice(5);
      return part;
    })
    .join("+");
}

/// true si el foco está en algo donde escribir texto normalmente — ahí los
/// atajos de una sola tecla (M, S, R, flechas, números...) no deben
/// disparar, solo interferirían con lo que se está escribiendo.
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}
