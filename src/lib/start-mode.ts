// En qué modo se abre Sonora: la ventana de siempre, el mini reproductor o el modo consola.
export type StartMode = "normal" | "mini" | "console";

const KEY = "sonora:startMode";

export function getStartMode(): StartMode {
  const value = localStorage.getItem(KEY);
  return value === "mini" || value === "console" ? value : "normal";
}

export function setStartMode(mode: StartMode) {
  localStorage.setItem(KEY, mode);
}

export const START_MODE_OPTIONS: { value: StartMode; label: string }[] = [
  { value: "normal", label: "Ventana normal" },
  { value: "mini", label: "Mini reproductor" },
  { value: "console", label: "Modo consola" },
];
