// Cómo es el mini reproductor: diseño, tamaño, en qué esquina aparece, qué botones tiene y qué muestra.
// Los colores y las letras salen del tema principal.

export type MiniLayout = "card" | "cover" | "strip";
export type MiniSize = "s" | "m" | "l";
export type MiniCorner = "here" | "free" | "tl" | "tr" | "bl" | "br";
export type MiniButtonId = "shuffle" | "prev" | "play" | "next" | "repeat" | "volume";

export interface MiniPlayerConfig {
  layout: MiniLayout;
  size: MiniSize;
  corner: MiniCorner;
  /** Dónde aparecen las skins: por defecto, centradas donde estaba la ventana grande. */
  skinCorner: MiniCorner;
  onTop: boolean;
  /** Todos los botones en el orden elegido; los de `hiddenButtons` no se muestran. */
  buttonOrder: MiniButtonId[];
  hiddenButtons: MiniButtonId[];
  align: "center" | "left";
  showCover: boolean;
  showTitle: boolean;
  showArtist: boolean;
  showAlbum: boolean;
  showRating: boolean;
  showProgress: boolean;
  showTimes: boolean;
  /** El renglón de la letra que está sonando. */
  showLyric: boolean;
}

const KEY = "sonora:miniPlayerConfig";

export const MINI_BUTTONS: MiniButtonId[] = ["shuffle", "prev", "play", "next", "repeat", "volume"];

export const DEFAULT_MINI_PLAYER_CONFIG: MiniPlayerConfig = {
  layout: "card",
  size: "m",
  corner: "br",
  skinCorner: "here",
  onTop: true,
  buttonOrder: [...MINI_BUTTONS],
  hiddenButtons: ["volume"],
  align: "center",
  showCover: true,
  showTitle: true,
  showArtist: true,
  showAlbum: false,
  showRating: false,
  showProgress: true,
  showTimes: true,
  showLyric: false,
};

export function getMiniPlayerConfig(): MiniPlayerConfig {
  try {
    const merged: MiniPlayerConfig = { ...DEFAULT_MINI_PLAYER_CONFIG, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
    const order = merged.buttonOrder.filter((id) => MINI_BUTTONS.includes(id));
    merged.buttonOrder = [...order, ...MINI_BUTTONS.filter((id) => !order.includes(id))];
    return merged;
  } catch {
    return { ...DEFAULT_MINI_PLAYER_CONFIG };
  }
}

export function saveMiniPlayerConfig(config: MiniPlayerConfig) {
  localStorage.setItem(KEY, JSON.stringify(config));
  window.dispatchEvent(new CustomEvent("sonora:mini-player-config-changed"));
}
