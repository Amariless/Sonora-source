import { releaseThemeShape, themeShape } from "./theme-shape";

export type TransportButtonId = "sleep" | "shuffle" | "prev" | "play" | "next" | "repeat" | "cinema";

export const DEFAULT_BUTTON_ORDER: TransportButtonId[] = [
  "sleep",
  "shuffle",
  "prev",
  "play",
  "next",
  "repeat",
  "cinema",
];

export const BUTTON_LABELS: Record<TransportButtonId, string> = {
  sleep: "Temporizador de apagado",
  shuffle: "Aleatorio",
  prev: "Anterior",
  play: "Reproducir / Pausar",
  next: "Siguiente",
  repeat: "Repetir",
  cinema: "Modo cine / visualizador",
};

const ORDER_KEY = "sonora:playerBarButtonOrder";

export function getButtonOrder(): TransportButtonId[] {
  try {
    const raw = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "null");
    if (!Array.isArray(raw)) return [...DEFAULT_BUTTON_ORDER];
    // Validación: si falta algún botón o hay ids desconocidos (por una
    // versión vieja guardada), volvemos al default en vez de romper la UI.
    const valid =
      raw.length === DEFAULT_BUTTON_ORDER.length &&
      DEFAULT_BUTTON_ORDER.every((id) => raw.includes(id));
    return valid ? raw : [...DEFAULT_BUTTON_ORDER];
  } catch {
    return [...DEFAULT_BUTTON_ORDER];
  }
}

export function saveButtonOrder(order: TransportButtonId[]) {
  localStorage.setItem(ORDER_KEY, JSON.stringify(order));
  window.dispatchEvent(new CustomEvent("sonora:player-bar-order-changed"));
}

// Punto 9: los botones "esenciales" (play/pausa, anterior, siguiente) no se
// pueden desactivar — sin ellos no hay forma de controlar la reproducción
// desde la barra. El resto sí es opcional.
export const ALWAYS_VISIBLE_BUTTONS: TransportButtonId[] = ["prev", "play", "next"];

export type TransportButtonVisibility = Record<TransportButtonId, boolean>;

const VISIBILITY_KEY = "sonora:playerBarButtonVisibility";
export const DEFAULT_VISIBILITY: TransportButtonVisibility = {
  sleep: true,
  shuffle: true,
  prev: true,
  play: true,
  next: true,
  repeat: true,
  cinema: true,
};

export function getButtonVisibility(): TransportButtonVisibility {
  try {
    const stored = { ...DEFAULT_VISIBILITY, ...JSON.parse(localStorage.getItem(VISIBILITY_KEY) ?? "{}") };
    for (const id of ALWAYS_VISIBLE_BUTTONS) stored[id] = true;
    return stored;
  } catch {
    return { ...DEFAULT_VISIBILITY };
  }
}

export function saveButtonVisibility(visibility: TransportButtonVisibility) {
  for (const id of ALWAYS_VISIBLE_BUTTONS) visibility[id] = true;
  localStorage.setItem(VISIBILITY_KEY, JSON.stringify(visibility));
  window.dispatchEvent(new CustomEvent("sonora:button-visibility-changed"));
}

export interface ExtraInfoFields {
  album: boolean;
  year: boolean;
  genre: boolean;
  quality: boolean;
  /** Punto (pedido del usuario): estrellas de calificación, clickeables
   *  igual que en la biblioteca — junto al resto de la info extra en vez
   *  de un toggle aparte, mismo criterio "todo opcional" que ya tenían
   *  álbum/año/género/calidad. */
  rating: boolean;
}

const EXTRA_INFO_KEY = "sonora:nowPlayingExtraInfo";
export const DEFAULT_EXTRA_INFO: ExtraInfoFields = {
  album: false,
  year: false,
  genre: false,
  quality: false,
  rating: false,
};

export function getExtraInfoFields(): ExtraInfoFields {
  try {
    return { ...DEFAULT_EXTRA_INFO, ...JSON.parse(localStorage.getItem(EXTRA_INFO_KEY) ?? "{}") };
  } catch {
    return { ...DEFAULT_EXTRA_INFO };
  }
}

export function saveExtraInfoFields(fields: ExtraInfoFields) {
  localStorage.setItem(EXTRA_INFO_KEY, JSON.stringify(fields));
}

const SHOW_SEEK_DIAL_KEY = "sonora:showSeekDial";

// Apagado de fábrica: la barra de onda ya sirve para moverse por la canción.
export const DEFAULT_SHOW_SEEK_DIAL = false;

export function getShowSeekDial(): boolean {
  const raw = localStorage.getItem(SHOW_SEEK_DIAL_KEY);
  return raw === null ? DEFAULT_SHOW_SEEK_DIAL : raw === "true";
}

export function saveShowSeekDial(show: boolean) {
  localStorage.setItem(SHOW_SEEK_DIAL_KEY, String(show));
  window.dispatchEvent(new CustomEvent("sonora:seek-dial-config-changed"));
}

const SEEK_BAR_STYLE_KEY = "sonora:seekBarStyle";
export type SeekBarStyle = "line" | "waveform" | "reactive";

export const DEFAULT_SEEK_BAR_STYLE: SeekBarStyle = "waveform";

export function getSeekBarStyle(): SeekBarStyle {
  const raw = themeShape().seek ?? localStorage.getItem(SEEK_BAR_STYLE_KEY);
  return raw === "line" || raw === "waveform" || raw === "reactive" ? raw : DEFAULT_SEEK_BAR_STYLE;
}

export function saveSeekBarStyle(style: SeekBarStyle) {
  releaseThemeShape();
  localStorage.setItem(SEEK_BAR_STYLE_KEY, style);
  window.dispatchEvent(new CustomEvent("sonora:seek-bar-style-changed"));
}
