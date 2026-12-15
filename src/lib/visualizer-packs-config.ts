// Punto 126 (reporte del usuario): "carpetas" o tandas de visualizadores —
// el paquete butterchurn-presets ya trae varias colecciones separadas
// (antes solo se usaba "base", ver cinema.ts). Cada una se puede
// prender/apagar por separado desde la configuración general del
// visualizador, en vez de forzar todas encendidas.

// Punto 126 (reporte del usuario): "custom" no es una colección del
// paquete npm — son los presets que el usuario suma a mano a la carpeta
// `visualizer_presets` (ver botón "Abrir carpeta" en la config general del
// visualizador, cinema.ts).
export type VisualizerPackId = "base" | "extra" | "image" | "md1" | "minimal" | "nonMinimal" | "light" | "custom";

export const VISUALIZER_PACK_LABELS: Record<VisualizerPackId, string> = {
  base: "Base",
  extra: "Extra",
  image: "Con imagen",
  md1: "MilkDrop clásico",
  minimal: "Minimalistas",
  nonMinimal: "Recargados",
  light: "Ligeros (sin tarjeta gráfica)",
  custom: "Personalizados (carpeta)",
};

export const ALL_VISUALIZER_PACKS: VisualizerPackId[] = [
  "base",
  "extra",
  "image",
  "md1",
  "minimal",
  "nonMinimal",
  "light",
  "custom",
];

// La colección de visualizadores ligeros viene apagada: en el modo completo se suman solo si se piden.
const DEFAULT_PACKS: VisualizerPackId[] = ALL_VISUALIZER_PACKS.filter((p) => p !== "light");

const KEY = "sonora:enabledVisualizerPacks";

export function getEnabledVisualizerPacks(): VisualizerPackId[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!Array.isArray(raw)) return [...DEFAULT_PACKS];
    const valid = raw.filter((p): p is VisualizerPackId => (ALL_VISUALIZER_PACKS as string[]).includes(p));
    return valid.length > 0 ? valid : [...DEFAULT_PACKS];
  } catch {
    return [...DEFAULT_PACKS];
  }
}

export function saveEnabledVisualizerPacks(packs: VisualizerPackId[]): void {
  localStorage.setItem(KEY, JSON.stringify(packs));
  window.dispatchEvent(new CustomEvent("sonora:visualizer-packs-changed"));
}
