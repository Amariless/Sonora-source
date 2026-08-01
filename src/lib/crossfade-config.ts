// Punto 122 (ronda H): si el crossfade real (audio superpuesto, ver
// crossfade_to en Rust) también se aplica cuando el usuario salta a mano
// (Siguiente/Anterior/doble clic) o solo en la transición automática entre
// canciones. Antes esto era fijo (siempre sí) — sigue siendo el default.
const KEY = "sonora:crossfadeOnManualSkip";

export function getCrossfadeOnManualSkip(): boolean {
  return localStorage.getItem(KEY) !== "false";
}

export function setCrossfadeOnManualSkip(enabled: boolean) {
  localStorage.setItem(KEY, String(enabled));
}
