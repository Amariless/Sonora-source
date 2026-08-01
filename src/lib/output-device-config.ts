// Punto 2 (novena ronda): dispositivo de salida elegido a mano en
// Configuración → Reproducción — vacío/null significa "predeterminado del
// sistema" (comportamiento de siempre).

const KEY = "sonora:outputDeviceName";

export function getOutputDevice(): string | undefined {
  return localStorage.getItem(KEY) || undefined;
}

export function setOutputDevice(name: string | null) {
  if (name) localStorage.setItem(KEY, name);
  else localStorage.removeItem(KEY);
}
