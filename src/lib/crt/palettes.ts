// Los colores con que el modo consola pinta su menú. Los temas monocromos van en blanco y los tiñe el fósforo;
// los temas a color dan un tono a cada parte y, para que se vean, dejan el color original del contenido al máximo.

export interface ConsolePalette {
  text: string;
  brand: string;
  clock: string;
  /** Un tono por categoría (se repiten si hay más categorías que tonos). */
  categories: string[];
  /** Fondo y borde de la fila elegida. */
  bar: string;
  barEdge: string;
  detail: string;
  mark: string;
  progress: string;
  /** Algo propio de ese tema: franjas, cabecera o el orbe. */
  decor?: "bars" | "c64" | "dos" | "stripes" | "acid" | "ribbon" | "core" | "teletext" | "vhs" | "scope" | "lcd";
  /** Texto sobre la fila elegida (si no, blanco) y, si la barra es opaca, que todo lo de la fila use ese. */
  ink?: string;
  inverse?: boolean;
  /** Letra lisa en vez de las de ordenador, y sonidos propios. */
  face?: string;
  sounds?: "soft" | "deep";
}

export const MONOCHROME: ConsolePalette = {
  text: "#ffffff",
  brand: "#ffffff",
  clock: "#ffffff",
  categories: ["#ffffff"],
  bar: "#1e1e1e",
  barEdge: "#ffffff",
  detail: "#ffffff",
  mark: "#ffffff",
  progress: "#ffffff",
};

const palette = (
  text: string,
  brand: string,
  clock: string,
  categories: string[],
  bar: string,
  barEdge: string,
  detail: string,
  progress: string,
  decor?: ConsolePalette["decor"]
): ConsolePalette => ({ text, brand, clock, categories, bar, barEdge, detail, mark: barEdge, progress, decor });

/** Por nombre de perfil de fábrica. */
export const PALETTES: Record<string, ConsolePalette> = {
  "Colour Television": palette("#f2f2f2", "#ffe14d", "#4de8ff", ["#ff5a5a", "#ffa53d", "#ffe14d", "#6dff6d", "#4de8ff", "#6c96ff", "#c77dff", "#ff7ad1"], "#1b2b80", "#ffe14d", "#4de8ff", "#ff5a5a", "bars"),
  "Worn Television": palette("#f1e2c0", "#ff9d5c", "#9fd0c4", ["#e8735a", "#e9a04e", "#e6cf6a", "#9fc27a", "#7fbfb2", "#8aa6d6", "#b79ad0", "#d88aa6"], "#4a2e1e", "#ffb56b", "#9fd0c4", "#e8735a", "bars"),
  "Commodore 64": palette("#c2c0ff", "#ffffff", "#eef08a", ["#ffffff", "#aaffee", "#eeee77", "#aaff66", "#ff9a9a", "#d8a0ff", "#f0a070", "#cccccc"], "#1c1c66", "#eeee77", "#aaffee", "#aaff66", "c64"),
  "Atari 400": palette("#cfe8ff", "#ffb347", "#ff8fb0", ["#ff6f5e", "#ff9f45", "#ffd34d", "#9ee06a", "#5fd7ff", "#8ca8ff", "#c38bff", "#ff8fb0"], "#24429e", "#ffd34d", "#8ed6ff", "#ff9f45", "stripes"),
  "IBM VGA 8x16": palette("#c0c0c0", "#000000", "#000000", ["#ff5555", "#ff55ff", "#ffff55", "#55ff55", "#55ffff", "#7f7fff", "#ffffff", "#aaaaaa"], "#0000aa", "#55ffff", "#55ffff", "#ffff55", "dos"),
  "Clean LCD": palette("#d8dee9", "#88c0d0", "#ebcb8b", ["#d0717a", "#d08770", "#ebcb8b", "#a3be8c", "#88c0d0", "#81a1c1", "#b48ead", "#8fbcbb"], "#2b3542", "#88c0d0", "#81a1c1", "#a3be8c"),
  "Neon Cyan": palette("#d7fdff", "#ff4fd8", "#f8ff6a", ["#52f7ff", "#ff4fd8", "#f8ff6a"], "#06324a", "#ff4fd8", "#f8ff6a", "#52f7ff"),
  "Plasma": palette("#ffd6ef", "#ff5fd2", "#5ff2ff", ["#ff4fa3", "#ff5fd2", "#d36bff", "#9d7bff", "#6c9bff", "#4fd0ff", "#5ff2c8", "#ffe36b"], "#3a0b52", "#ff5fd2", "#5ff2ff", "#ff9bd6"),
  "Acid Orb": palette("#dcffc4", "#c6ff2e", "#f4ffd8", ["#b6ff1a", "#e4ff7a", "#6fe05a", "#d4ff3f"], "#2c6600", "#e4ff7a", "#9be34a", "#b6ff1a", "acid"),
  Teletext: {
    ...palette("#ffffff", "#ffff00", "#ffff00", ["#00ffff"], "#00ffff", "#00ffff", "#00ff00", "#ffff00", "teletext"),
    mark: "#ff0000",
    ink: "#000000",
    inverse: true,
  },
  "VHS Rental": { ...palette("#ffffff", "#ffffff", "#ffffff", ["#ffffff"], "#ffffff", "#ffffff", "#ffffff", "#ffffff", "vhs"), ink: "#04044a", inverse: true },
  Oscilloscope: {
    ...palette("#a8ffba", "#dfffe4", "#a8ffba", ["#a8ffba"], "rgba(80,255,120,0.17)", "#c8ffd2", "#69d97f", "#a8ffba", "scope"),
    ink: "#effff1",
  },
  "Pocket LCD": { ...palette("#222c17", "#222c17", "#222c17", ["#222c17"], "#222c17", "#222c17", "#222c17", "#222c17", "lcd"), ink: "#c6d090", inverse: true },
  "Blue Ribbon": {
    ...palette("#eef4ff", "#ffffff", "#ffffff", ["#ffffff"], "rgba(255,255,255,0.13)", "#ffffff", "#c4d6ff", "#ffffff", "ribbon"),
    face: 'Inter, "Noto Sans", "Segoe UI", system-ui, sans-serif',
    sounds: "soft",
  },
  "Green Core": {
    ...palette("#e6ffd8", "#a6ff4d", "#d8ffc0", ["#a6ff4d", "#d4ff8a", "#6fe05a"], "rgba(120,255,60,0.17)", "#a6ff4d", "#9be34a", "#a6ff4d", "core"),
    face: '"Exo 2", "Noto Sans", "Segoe UI", system-ui, sans-serif',
    sounds: "deep",
  },
};

export const paletteFor = (profile: string): ConsolePalette =>
  Object.prototype.hasOwnProperty.call(PALETTES, profile) ? PALETTES[profile] : MONOCHROME;
