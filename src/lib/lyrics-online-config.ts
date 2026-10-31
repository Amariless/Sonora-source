// Buscar letras en internet (LRCLIB) cuando una canción no trae la suya. Apagado por defecto:
// Sonora funciona sin conexión y solo sale a internet si el usuario lo pide.
const KEY = "sonora:lyricsOnline";

export function getLyricsOnline(): boolean {
  return localStorage.getItem(KEY) === "true";
}

export function setLyricsOnline(on: boolean) {
  localStorage.setItem(KEY, String(on));
}
