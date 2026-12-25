// Punto 103: botones extra configurables en la barra de título. Los tres de
// siempre (minimizar/maximizar/cerrar) no se pueden sacar — son necesarios
// para manejar la ventana. "Fijar" (pin) ya existía siempre visible; ahora
// es opcional, y se pueden agregar accesos directos a Configuración y modo
// cine sin tener que ir a buscarlos en la barra de reproducción.

export type TitlebarExtraId = "pin" | "settings" | "cinema" | "console" | "mini";

export const TITLEBAR_EXTRA_LABELS: Record<TitlebarExtraId, string> = {
  pin: "Mantener siempre visible (fijar)",
  settings: "Abrir Configuración",
  cinema: "Abrir modo cine",
  console: "Abrir modo consola",
  mini: "Abrir el mini reproductor",
};

export interface TitlebarConfig {
  visible: TitlebarExtraId[];
}

export const DEFAULT_TITLEBAR_CONFIG: TitlebarConfig = { visible: ["pin", "console"] };

const KEY = "sonora:titlebarConfig";

export function getTitlebarConfig(): TitlebarConfig {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { ...DEFAULT_TITLEBAR_CONFIG, ...raw };
  } catch {
    return { ...DEFAULT_TITLEBAR_CONFIG };
  }
}

export function saveTitlebarConfig(patch: Partial<TitlebarConfig>): TitlebarConfig {
  const next = { ...getTitlebarConfig(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent("sonora:titlebar-config-changed"));
  return next;
}
