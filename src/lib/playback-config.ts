// Ajustes de cómo se pasa de una canción a otra. Se leen en cada cambio: no hace falta avisar a nadie.

export type ReplayGainMode = "off" | "track" | "album";

export const GAPLESS_KEY = "sonora:gapless";
export const REPLAY_GAIN_KEY = "sonora:replayGain";

/** Pegar una canción con la siguiente sin silencio (activado salvo que se apague). */
export function getGapless(): boolean {
  return localStorage.getItem(GAPLESS_KEY) !== "0";
}

export function setGapless(enabled: boolean): void {
  localStorage.setItem(GAPLESS_KEY, enabled ? "1" : "0");
}

/** Emparejar el volumen con las etiquetas ReplayGain de los archivos. */
export function getReplayGainMode(): ReplayGainMode {
  const value = localStorage.getItem(REPLAY_GAIN_KEY);
  return value === "track" || value === "album" ? value : "off";
}

export function setReplayGainMode(mode: ReplayGainMode): void {
  localStorage.setItem(REPLAY_GAIN_KEY, mode);
}
