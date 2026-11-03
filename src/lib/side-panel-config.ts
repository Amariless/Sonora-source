// Config del panel lateral nuevo (punto 16): qué info de la pista mostrar
// arriba, y en qué pestaña se queda por defecto (letra / cola).

import { uiZoom } from "./ui-zoom";

export type SidePanelInfoField = "album" | "year" | "genre" | "quality";

export const ALL_SIDE_PANEL_FIELDS: SidePanelInfoField[] = ["album", "year", "genre", "quality"];

export const SIDE_PANEL_FIELD_LABELS: Record<SidePanelInfoField, string> = {
  album: "Álbum",
  year: "Año",
  genre: "Género",
  quality: "Calidad (sample rate / bit / bitrate)",
};

export type SidePanelTab = "lyrics" | "queue";

// Punto 100 (ronda H): antes era un objeto de flags SIN orden — la línea de
// metadata siempre salía en el mismo orden fijo (álbum, año, género,
// calidad) sin importar cuáles estaban tildados. Ahora es una lista
// ordenada: los campos activos, en el orden en que se muestran.
const FIELDS_KEY = "sonora:sidePanelFieldOrder";
const LEGACY_INFO_KEY = "sonora:sidePanelInfoFields";
export const DEFAULT_SIDE_PANEL_FIELD_ORDER: SidePanelInfoField[] = ["album"];

function isValidField(f: string): f is SidePanelInfoField {
  return (ALL_SIDE_PANEL_FIELDS as string[]).includes(f);
}

export function getSidePanelFieldOrder(): SidePanelInfoField[] {
  const raw = localStorage.getItem(FIELDS_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter(isValidField);
    } catch {
      /* cae al default de abajo */
    }
  }
  // Migración de la config vieja (un objeto {album,year,genre,quality:
  // boolean}, sin orden) — se corre una sola vez, respetando cuáles ya
  // estaban tildados, en el orden fijo que tenían antes.
  const legacyRaw = localStorage.getItem(LEGACY_INFO_KEY);
  if (legacyRaw) {
    try {
      const legacy = JSON.parse(legacyRaw) as Partial<Record<SidePanelInfoField, boolean>>;
      return ALL_SIDE_PANEL_FIELDS.filter((f) => legacy[f]);
    } catch {
      /* cae al default de abajo */
    }
  }
  return [...DEFAULT_SIDE_PANEL_FIELD_ORDER];
}

export function saveSidePanelFieldOrder(order: SidePanelInfoField[]) {
  localStorage.setItem(FIELDS_KEY, JSON.stringify(order));
}

const VISIBLE_KEY = "sonora:sidePanelVisible";

export function getSidePanelVisible(): boolean {
  return localStorage.getItem(VISIBLE_KEY) !== "false"; // default: visible
}

export function saveSidePanelVisible(visible: boolean) {
  localStorage.setItem(VISIBLE_KEY, String(visible));
}

// Punto 10: ancho del panel, arrastrable con el mouse como una ventana o un
// panel de Photoshop.
const WIDTH_KEY = "sonora:sidePanelWidth";
export const SIDE_PANEL_MIN_WIDTH = 240;
export const SIDE_PANEL_MAX_WIDTH = 480;
const SIDE_PANEL_DEFAULT_WIDTH = 300;

/** Límites en px CSS. Se definen como ancho de PANTALLA a escala 100 % y se achican con la escala de la
 *  interfaz: a 150 % el panel no puede ocupar 1,5 veces más de la ventana que a 100 %. */
export function sidePanelLimits(): { min: number; max: number } {
  const z = uiZoom();
  return { min: Math.max(170, Math.round(SIDE_PANEL_MIN_WIDTH / z)), max: Math.round(SIDE_PANEL_MAX_WIDTH / z) };
}

export function clampSidePanelWidth(px: number): number {
  const { min, max } = sidePanelLimits();
  return Math.min(max, Math.max(min, px));
}

export function getSidePanelWidth(): number {
  const raw = Number(localStorage.getItem(WIDTH_KEY));
  if (!raw || Number.isNaN(raw)) return clampSidePanelWidth(Math.round(SIDE_PANEL_DEFAULT_WIDTH / uiZoom()));
  return clampSidePanelWidth(raw);
}

export function saveSidePanelWidth(width: number) {
  localStorage.setItem(WIDTH_KEY, String(clampSidePanelWidth(width)));
}

// Tamaño de la portada (px CSS) arrastrando el separador entre la portada y la letra; 0 = ocupa todo el ancho.
const COVER_KEY = "sonora:sidePanelCoverSize";
export const SIDE_PANEL_COVER_MIN = 88;

export function getSidePanelCoverSize(): number {
  const raw = Number(localStorage.getItem(COVER_KEY));
  return raw > 0 ? Math.max(SIDE_PANEL_COVER_MIN, raw) : 0;
}

export function saveSidePanelCoverSize(px: number) {
  if (px > 0) localStorage.setItem(COVER_KEY, String(Math.round(px)));
  else localStorage.removeItem(COVER_KEY);
}
