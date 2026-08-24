// Punto 127/129 (reporte del usuario): "aleatorio inteligente" — se monta
// sobre el modo "no reorganizar la cola" que ya existía (ver
// setShuffleStyle/computeShuffleOrder en store.ts): en vez de un orden
// puramente al azar, pesa cada canción según las prioridades activas antes
// de barajar, así las menos escuchadas / mejor calificadas tienden a salir
// más temprano — sin dejar de ser "aleatorio" del todo, controlado por la
// intensidad.

export interface SmartShuffleSettings {
  enabled: boolean;
  /** 0 = igual que el aleatorio de siempre (sin peso). 1 = las prioridades mandan casi del todo. */
  intensity: number;
  favorLessPlayed: boolean;
  favorHigherRated: boolean;
  avoidSameArtistBackToBack: boolean;
  /** Punto 129: por encima de esta cantidad de canciones en la cola, se usa
   *  el aleatorio plano de siempre — pesar/reordenar miles de canciones no
   *  vale la pena para un efecto que igual no se nota tanto a esa escala. */
  largeQueueThreshold: number;
}

export const DEFAULT_SMART_SHUFFLE_SETTINGS: SmartShuffleSettings = {
  enabled: false,
  intensity: 0.6,
  favorLessPlayed: true,
  favorHigherRated: true,
  avoidSameArtistBackToBack: true,
  largeQueueThreshold: 500,
};

const KEY = "sonora:smartShuffleSettings";

export function getSmartShuffleSettings(): SmartShuffleSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...DEFAULT_SMART_SHUFFLE_SETTINGS, ...raw };
  } catch {
    return { ...DEFAULT_SMART_SHUFFLE_SETTINGS };
  }
}

export function saveSmartShuffleSettings(patch: Partial<SmartShuffleSettings>): SmartShuffleSettings {
  const next = { ...getSmartShuffleSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent("sonora:smart-shuffle-changed"));
  return next;
}
