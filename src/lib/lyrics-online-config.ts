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
