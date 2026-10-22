// Recuerda la última elección del usuario en "Cortar canción": sobrescribir
// el original (por defecto, false) o guardar el corte como copia aparte —
// mismo patrón simple que session-store.ts (getRememberSession/etc.), un
// solo booleano en localStorage.
const KEY = "sonora:cutSaveAsCopy";

export function getCutSaveAsCopy(): boolean {
  return localStorage.getItem(KEY) === "true";
}

export function setCutSaveAsCopy(value: boolean): void {
  localStorage.setItem(KEY, value ? "true" : "false");
}
