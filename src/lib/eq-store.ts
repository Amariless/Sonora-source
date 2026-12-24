import { api, type EqProfile } from "./invoke";

// Punto (ronda H): el motor de audio arma un `EqEngine` NUEVO (sin ningún
// perfil aplicado) cada vez que arranca una reproducción — cada canción
// nueva, cada crossfade, cada reapertura del dispositivo de salida (ver
// engine.rs, `EqEngine::new(...)` dentro de `run_audio_thread`). Antes de
// esto, nada volvía a aplicar el perfil elegido después de esos momentos —
// se sentía como "el ecualizador no persiste, ni entre canciones ni entre
// reinicios". `sonora:volumeNormalization` ya resolvía este mismo problema
// para la normalización de volumen (reaplicándola después de cada
// `playTrack`, ver player-bar.ts) — esto hace lo mismo para el EQ.
const PROFILE_KEY = "sonora:eqCurrentProfile";
const BYPASS_KEY = "sonora:eqBypass";

export function getPersistedEqProfile(): EqProfile | null {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    return raw ? (JSON.parse(raw) as EqProfile) : null;
  } catch {
    return null;
  }
}

export function savePersistedEqProfile(profile: EqProfile): void {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
}

/** true = ecualizador ACTIVO (no bypasseado). Punto (pedido del usuario):
 * apagado por defecto en una instalación nueva (sin nada guardado
 * todavía) — una vez que el usuario lo prende o apaga a mano desde
 * Configuración, esa elección se respeta y persiste entre sesiones como
 * siempre (el checkbox pasa a mandar él, no este default). */
export function getPersistedEqActive(): boolean {
  return localStorage.getItem(BYPASS_KEY) === "true";
}

export function savePersistedEqActive(active: boolean): void {
  localStorage.setItem(BYPASS_KEY, String(active));
}

/** Vuelve a aplicar el perfil (y el estado activo/bypass) guardados —
 * llamar después de cualquier cosa que reabra el motor de audio con un
 * `EqEngine` en blanco (reproducir una canción, crossfade, reabrir el
 * dispositivo de salida tras un cambio). Si nunca se eligió un perfil, no
 * hace nada (el motor ya arranca sin EQ por defecto). */
export async function reapplyPersistedEq(): Promise<void> {
  const profile = getPersistedEqProfile();
  if (profile) {
    await api
      .applyEqProfile(profile)
      .catch((err) => console.error("No se pudo reaplicar el perfil de EQ guardado:", err));
  }
  await api
    .setEqBypass(!getPersistedEqActive())
    .catch((err) => console.error("No se pudo reaplicar el estado activo/bypass del EQ guardado:", err));
}

/** Interpola en escala logarítmica la ganancia de un perfil cualquiera en una frecuencia. */
export function gainAt(profile: EqProfile, hz: number): number {
  const bands = [...profile.bands].sort((a, b) => a.hz - b.hz);
  if (!bands.length) return 0;
  if (hz <= bands[0].hz) return bands[0].gain_db;
  for (let i = 1; i < bands.length; i++) {
    if (hz > bands[i].hz) continue;
    const [a, b] = [bands[i - 1], bands[i]];
    const t = Math.log(hz / a.hz) / Math.log(b.hz / a.hz || 1);
    return a.gain_db + (b.gain_db - a.gain_db) * t;
  }
  return bands[bands.length - 1].gain_db;
}
