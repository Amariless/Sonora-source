import { convertFileSrc } from "@tauri-apps/api/core";
import type { TrackRow } from "./invoke";

// Punto 1/5 (reporte del usuario): editar una canción (desde "Editar
// canción" o con otro programa + reescaneo) puede cambiar los BYTES de la
// portada cacheada sin que la RUTA del archivo cambie — el navegador
// cachea imágenes por URL, así que sin esto la portada vieja se quedaba
// pegada en pantalla hasta reiniciar la app, aunque el resto de la
// metadata (título, artista, etc.) sí se actualizara en vivo.
// `file_mtime` cambia con cualquier escritura real al archivo, así que
// sirve como "cache buster" barato: misma ruta, query distinta, el
// navegador pide los bytes de nuevo en vez de servir la copia vieja.
export function coverImageSrc(track: Pick<TrackRow, "cover_cache_path" | "file_mtime">): string {
  if (!track.cover_cache_path) return "";
  return `${convertFileSrc(track.cover_cache_path)}?t=${track.file_mtime}`;
}
