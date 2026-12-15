// Punto 133: gestos de audífonos Bluetooth (y cualquier control remoto AVRCP
// — auriculares, algunos volantes de auto, etc.) configurables. Windows
// traduce esos gestos (un toque, doble toque, mantener presionado...) a
// eventos de las System Media Transport Controls (SMTC) ANTES de que
// lleguen a Sonora — el sistema operativo ya los separó en botones
// distintos (Play/Pause/Next/Previous/Stop/FastForward/Rewind), Sonora solo
// necesita decidir qué hace cada uno. Ver smtc.rs (evento "smtc-button") y
// el listener en player-bar.ts.
//
// Reusa el mismo catálogo de acciones (ShortcutActionId) que los atajos de
// teclado configurables — así "lo que hace" un gesto se elige de la misma
// lista ya conocida, sin inventar un vocabulario aparte.

import type { ShortcutActionId } from "./shortcuts-config";

export type SmtcButtonId = "playPause" | "next" | "prev" | "stop" | "fastForward" | "rewind";

export const SMTC_BUTTON_LABELS: Record<SmtcButtonId, string> = {
  playPause: "Reproducir / pausar",
  next: "Siguiente (típicamente: doble toque)",
  prev: "Anterior (típicamente: triple toque)",
  stop: "Detener",
  fastForward: "Avanzar (típicamente: mantener presionado)",
  rewind: "Retroceder (típicamente: mantener presionado)",
};

// Qué gesto envía cada auricular específico para cada botón depende del
// fabricante (y de su app/firmware) — estas etiquetas son la convención más
// común, no una promesa.
export const DEFAULT_BLUETOOTH_GESTURES: Record<SmtcButtonId, ShortcutActionId> = {
  playPause: "playPause",
  next: "next",
  prev: "prev",
  stop: "playPause",
  fastForward: "seekForward",
  rewind: "seekBackward",
};

const KEY = "sonora:bluetoothGestures";

export function getBluetoothGestures(): Record<SmtcButtonId, ShortcutActionId> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...DEFAULT_BLUETOOTH_GESTURES, ...raw };
  } catch {
    return { ...DEFAULT_BLUETOOTH_GESTURES };
  }
}

// Reasignar es opcional: apagado, cada gesto hace lo suyo de siempre. Quien ya los había cambiado lo
// encuentra encendido.
const ENABLED_KEY = "sonora:bluetoothGesturesEnabled";

export function isBluetoothRemapOn(): boolean {
  const stored = localStorage.getItem(ENABLED_KEY);
  if (stored !== null) return stored === "true";
  const current = getBluetoothGestures();
  return (Object.keys(current) as SmtcButtonId[]).some((b) => current[b] !== DEFAULT_BLUETOOTH_GESTURES[b]);
}

export function setBluetoothRemapOn(on: boolean) {
  localStorage.setItem(ENABLED_KEY, String(on));
}

/** Lo que hace cada gesto de verdad, contando si la reasignación está encendida. */
export function effectiveBluetoothGestures(): Record<SmtcButtonId, ShortcutActionId> {
  return isBluetoothRemapOn() ? getBluetoothGestures() : { ...DEFAULT_BLUETOOTH_GESTURES };
}

export function setBluetoothGesture(button: SmtcButtonId, action: ShortcutActionId) {
  const next = { ...getBluetoothGestures(), [button]: action };
  localStorage.setItem(KEY, JSON.stringify(next));
}

export function resetBluetoothGesture(button: SmtcButtonId) {
  const next = { ...getBluetoothGestures() };
  next[button] = DEFAULT_BLUETOOTH_GESTURES[button];
  localStorage.setItem(KEY, JSON.stringify(next));
}
