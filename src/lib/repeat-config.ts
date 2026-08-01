// Punto 4 (ronda H, continuación): el botón de repetir (barra de
// reproducción + vista previa de la barra de tareas) antes ciclaba los 3
// modos (apagado -> loop -> una vez -> apagado) con cada clic — ahora es
// un simple apagado/prendido, y esto decide qué modo real es "prendido".
// El atajo de teclado configurable sigue ciclando los 3 como siempre (ver
// cycleRepeatMode en player-bar.ts) — a propósito no comparten código para
// que este cambio no lo afecte.
export type RepeatButtonMode = "all" | "one";

const KEY = "sonora:repeatButtonMode";

export function getRepeatButtonMode(): RepeatButtonMode {
  return localStorage.getItem(KEY) === "one" ? "one" : "all";
}

export function setRepeatButtonMode(mode: RepeatButtonMode) {
  localStorage.setItem(KEY, mode);
}
