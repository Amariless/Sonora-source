// Qué hacer con los escalones de una skin agrandada. Las de Windows Media Player se pueden suavizar solo en los
// bordes; el Winamp clásico se dibuja con piezas sueltas y ahí solo cabe «nítido» o «suave».
export type SkinSmoothing = "edges" | "sharp" | "soft";

export const SKIN_SMOOTHINGS: [SkinSmoothing, string][] = [["edges", "Bordes suavizados"], ["sharp", "Píxeles nítidos"], ["soft", "Todo suave"]];
export const SKIN_SMOOTHING_KEY = "sonora:skinSmoothing";
export const SKIN_SMOOTHING_CHANGED = "sonora:skin-smoothing-changed";

export function getSkinSmoothing(): SkinSmoothing {
  const value = localStorage.getItem(SKIN_SMOOTHING_KEY);
  if (value === "edges" || value === "sharp" || value === "soft") return value;
  // En un equipo lento, sin el dibujo de más.
  return document.body.classList.contains("is-light") ? "sharp" : "edges";
}

export function setSkinSmoothing(value: SkinSmoothing) {
  localStorage.setItem(SKIN_SMOOTHING_KEY, value);
  window.dispatchEvent(new CustomEvent(SKIN_SMOOTHING_CHANGED));
}
