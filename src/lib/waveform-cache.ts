// Punto 123 (precarga): mismo patrón que lyrics-loader.ts — cache por ruta
// de archivo para no volver a decodificar el archivo entero (caro, hasta 1-2
// segundos en canciones largas) cada vez que se necesitan sus picos de onda,
// y para poder precargar la de la PRÓXIMA canción mientras suena la actual
// (ver `peekNextQueueTrack` en store.ts) sin duplicar el pedido si ya está
// en vuelo.

import { api } from "./invoke";

const cache = new Map<string, Promise<number[]>>();
const CACHE_LIMIT = 30;

/**
 * Los picos de una canción actual están casi todos al tope y la «onda» salía como un bloque macizo. Con
 * el volumen de cada tramo, estirado entre sus valores bajos y altos, se distinguen estrofas, subidas y
 * silencios. El margen mínimo evita convertir en montañas una canción que de verdad es pareja.
 */
function shapeForBar(rms: number[]): number[] {
  const sorted = [...rms].sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.04)] ?? 0;
  const range = Math.max(0.18, (sorted[Math.floor(sorted.length * 0.98)] ?? 1) - lo);
  return rms.map((v) => 0.08 + 0.92 * Math.min(1, Math.max(0, (v - lo) / range)) ** 1.5);
}

export function getWaveformPeaksCached(path: string): Promise<number[]> {
  const cached = cache.get(path);
  if (cached) return cached;

  // La barra de progreso dibuja el volumen (RMS) de cada tramo; el sincronizador
  // de letra llama a `api.getWaveformPeaks` directo, sin pasar por este cache.
  const promise = api
    .getWaveformPeaks(path)
    .then((data) => shapeForBar(data.rms))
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
