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

// Miniatura de una portada (esquema `sonora-thumb://`, ver library/thumbs.rs
// en Rust): para listas y cuadrículas, donde la portada se dibuja de 40-180px
// — pedir la original (varios cientos de KB, a veces MB) y decodificarla
// entera por cada cuadradito era lo que hacía lenta la carga de "Ver por".
// `size` es el lado máximo en píxeles reales (pedir ~2x lo que se dibuja para
// que se vea nítida en pantallas de alta densidad).
export function coverThumbSrc(
  track: Pick<TrackRow, "cover_cache_path" | "file_mtime">,
  size = 160
): string {
  if (!track.cover_cache_path) return "";
  return `${convertFileSrc(track.cover_cache_path, "sonora-thumb")}?s=${size}&t=${track.file_mtime}`;
}

/// Versión grande (hasta 1024 px) de una portada ya visible, para ampliarla:
/// la barra de reproducción solo tiene la miniatura chica y el panel lateral la
/// original completa (pesada de decodificar). Ambas pasan por `sonora-thumb`.
export function coverLargeSrc(src: string): string {
  if (!src) return src;
  const [base, query = ""] = src.split("?");
  const t = new URLSearchParams(query).get("t");
  const swapped = base.replace(/^((?:https?:\/\/)?)(?:asset|sonora-thumb)(?=[:.])/, "$1sonora-thumb");
  return `${swapped}?s=1024${t ? `&t=${t}` : ""}`;
}

/// La portada original (sin reducir), para ver los detalles al hacer zoom dentro del visor.
export function coverOriginalSrc(src: string): string {
  if (!src) return src;
  const [base, query = ""] = src.split("?");
  const t = new URLSearchParams(query).get("t");
  const swapped = base.replace(/^((?:https?:\/\/)?)sonora-thumb(?=[:.])/, "$1asset");
  return t ? `${swapped}?t=${t}` : swapped;
}
