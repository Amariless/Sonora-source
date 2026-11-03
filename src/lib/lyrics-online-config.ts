// Sincronizar las letras automáticamente: al sonar una canción sin letra sincronizada, Sonora la
// busca en LRCLIB (gratis y público) y, si solo hay texto, lo reparte de forma aproximada a lo largo
// de la canción. Es la elección del usuario al abrir la app por primera vez (por defecto, activado).
// Desactivado, Sonora no usa internet para esto: las letras se sincronizan a mano, con "Sincronizar
// todas" en Configuración o con "Sincronizar solo esta canción" al editarla.
const KEY = "sonora:lyricsOnline";

export function getLyricsOnline(): boolean {
  return localStorage.getItem(KEY) !== "false";
}

export function setLyricsOnline(on: boolean) {
  localStorage.setItem(KEY, String(on));
}

// Buscar las letras por mí: si una canción no tiene letra, Sonora la busca en internet (LRCLIB y
// NetEase) con "artista - canción", tomando los datos de las etiquetas o del nombre del archivo.
// Es independiente de "sincronizar automáticamente" (que solo reparte en el tiempo una letra que ya
// existe). Si nunca se eligió, sigue lo que se eligió para la sincronía (quien la apagó por no usar
// internet no empieza a usarlo sin querer).
const SEARCH_KEY = "sonora:lyricsSearch";

export function getLyricsSearch(): boolean {
  const v = localStorage.getItem(SEARCH_KEY);
  return v === null ? getLyricsOnline() : v !== "false";
}

export function setLyricsSearch(on: boolean) {
  localStorage.setItem(SEARCH_KEY, String(on));
}
