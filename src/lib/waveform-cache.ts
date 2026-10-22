// Punto 123 (precarga): mismo patrón que lyrics-loader.ts — cache por ruta
// de archivo para no volver a decodificar el archivo entero (caro, hasta 1-2
// segundos en canciones largas) cada vez que se necesitan sus picos de onda,
// y para poder precargar la de la PRÓXIMA canción mientras suena la actual
// (ver `peekNextQueueTrack` en store.ts) sin duplicar el pedido si ya está
// en vuelo.

import { api } from "./invoke";

const cache = new Map<string, Promise<number[]>>();
const CACHE_LIMIT = 30;

export function getWaveformPeaksCached(path: string): Promise<number[]> {
  const cached = cache.get(path);
  if (cached) return cached;

  // La barra mini de progreso solo necesita el pico de siempre — el RMS
  // (ver WaveformData en invoke.ts) lo usa nada más el sincronizador de
  // letra, que llama a `api.getWaveformPeaks` directo, sin pasar por este
  // cache.
  const promise = api
    .getWaveformPeaks(path)
    .then((data) => data.peaks)
    .catch((err) => {
      console.error("Error decodificando la onda:", err);
      cache.delete(path);
      throw err;
    });
  cache.set(path, promise);
  if (cache.size > CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  return promise;
}
