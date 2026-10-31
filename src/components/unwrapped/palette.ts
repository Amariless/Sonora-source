// Paletas del Unwrapped. Cada una cambia el fondo, el color de los textos y cómo se
// reparten los matices de las diapositivas (que siguen naciendo de las portadas, pero
// pasan por `mapHue` para quedar dentro de la gama de la paleta).

export type PaletteId = "aurora" | "midnight" | "light" | "sunset" | "ocean" | "forest";

export interface Palette {
  id: PaletteId;
  name: string;
  /** Tres colores de muestra para el selector. */
  swatch: [string, string, string];
  dark: boolean;
  /** Lleva un matiz de las portadas (0-360) a la gama de la paleta. */
  mapHue: (h: number) => number;
  /** Cuánto se separan entre sí los matices del fondo (1 = todo el arco de colores). */
  spread: number;
  /** Cuánto color lleva el fondo (0-1). */
  sat: number;
  /** Variables CSS que se ponen en la raíz del Unwrapped. */
  vars: Record<string, string>;
}

const wrap = (h: number) => ((h % 360) + 360) % 360;
const band = (from: number, width: number) => (h: number) => wrap(from + (wrap(h) / 360) * width);

const DARK_VARS = {
  "--uw-fg": "255 255 255",
  "--uw-fgc": "#fff",
  "--uw-on": "#111",
  "--uw-solid": "#fff",
  "--uw-solid-hover": "#eceaf6",
  "--uw-veil": "5 5 12",
  "--uw-veil-a0": "0.22",
  "--uw-veil-a1": "0.55",
};

export const PALETTES: Palette[] = [
  {
    id: "aurora",
    spread: 1,
    name: "Aurora",
    swatch: ["#7c4dff", "#ff4fa3", "#35d0ff"],
    dark: true,
    mapHue: (h) => wrap(h),
    sat: 1,
    vars: { ...DARK_VARS, "--uw-base": "#0b0b12", "--uw-sat": "92%", "--uw-lit": "74%" },
  },
  {
    id: "midnight",
    spread: 1,
    name: "Medianoche",
    swatch: ["#0d0d14", "#3a3d55", "#aab0d8"],
    dark: true,
    mapHue: (h) => wrap(h),
    sat: 0.38,
    vars: { ...DARK_VARS, "--uw-base": "#07070b", "--uw-sat": "46%", "--uw-lit": "80%", "--uw-veil-a0": "0.3", "--uw-veil-a1": "0.62" },
  },
  {
    id: "light",
    spread: 1,
    name: "Claro",
    swatch: ["#f4efe6", "#ffc9a8", "#8ab6ff"],
    dark: false,
    mapHue: (h) => wrap(h),
    sat: 0.7,
    vars: {
      "--uw-fg": "30 24 52",
      "--uw-fgc": "#1c1733",
      "--uw-on": "#fff",
      "--uw-solid": "#1c1733",
      "--uw-solid-hover": "#3a3160",
      "--uw-veil": "255 250 244",
      "--uw-veil-a0": "0.35",
      "--uw-veil-a1": "0.7",
      "--uw-base": "#f3eee6",
      "--uw-sat": "78%",
      "--uw-lit": "38%",
    },
  },
  {
    id: "sunset",
    spread: 0.3,
    name: "Atardecer",
    swatch: ["#ff5e62", "#ff9966", "#ffd166"],
    dark: true,
    mapHue: band(342, 56),
    sat: 1,
    vars: { ...DARK_VARS, "--uw-base": "#120a0c", "--uw-sat": "95%", "--uw-lit": "74%" },
  },
  {
    id: "ocean",
    spread: 0.5,
    name: "Océano",
    swatch: ["#0077b6", "#00b4d8", "#90e0ef"],
    dark: true,
    mapHue: band(168, 75),
    sat: 0.95,
    vars: { ...DARK_VARS, "--uw-base": "#050d12", "--uw-sat": "90%", "--uw-lit": "72%" },
  },
  {
    id: "forest",
    spread: 0.45,
    name: "Bosque",
    swatch: ["#2d6a4f", "#74c69d", "#d9ed92"],
    dark: true,
    mapHue: band(70, 100),
    sat: 0.85,
    vars: { ...DARK_VARS, "--uw-base": "#07100b", "--uw-sat": "70%", "--uw-lit": "72%" },
  },
];

const KEY = "sonora:unwrappedPalette";

export function getPalette(id?: string | null): Palette {
  return PALETTES.find((p) => p.id === id) ?? PALETTES[0];
}

export function savedPaletteId(): PaletteId {
  try {
    return getPalette(localStorage.getItem(KEY)).id;
  } catch {
    return "aurora";
  }
}

export function savePaletteId(id: PaletteId) {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* sin almacenamiento: vale solo para esta vez */
  }
}

/** Pone las variables de la paleta en la raíz del Unwrapped. */
export function applyPalette(root: HTMLElement, p: Palette) {
  root.dataset.palette = p.id;
  for (const [k, v] of Object.entries(p.vars)) root.style.setProperty(k, v);
}
