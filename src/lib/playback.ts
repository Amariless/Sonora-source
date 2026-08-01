import type { PlayerState } from "./store";

/// Arranca la reproducción de una pista puntual — se usa desde el panel
/// lateral para saltar a una canción de la cola con un clic (punto 16).
/// Punto 12 (novena ronda): esto NO llama a api.playTrack directo — dispara
/// el mismo evento que ya escucha player-bar.ts para "siguiente"/"anterior"
/// y el doble clic en la biblioteca, así comparte el mismo tratamiento
/// (difuminado de portada/título, barra de progreso congelada mientras se
/// abre el dispositivo) en vez de tener una tercera copia de esa lógica.
export function playTrackNow(track: NonNullable<PlayerState["currentTrack"]>) {
  window.dispatchEvent(new CustomEvent("sonora:play-track-request", { detail: track }));
}
