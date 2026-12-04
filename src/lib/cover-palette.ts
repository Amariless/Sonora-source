// Color dominante de una portada. Funciones puras (sin DOM) para poder
// medirlas contra bibliotecas reales en Node.
//
// Idea: se ignoran los píxeles casi negros, casi blancos o grises (un fondo
// negro con una letra roja es "roja", no "sin color") y los demás votan por
// su matiz con un peso que premia lo vivo. Gana el matiz con más votos, y el
// color final es el promedio de los píxeles de ese matiz. Si la portada no
// tiene nada de color (blanco y negro), se devuelve un gris neutro en vez de
// "nada", así el resto de la app siempre tiene un color con el que teñirse.

export interface Hsl {
  h: number; // 0-360
  s: number; // 0-1
  l: number; // 0-1
}

function rgbToHsl(r: number, g: number, b: number): Hsl {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, l };
}

const BINS = 36;
/** Cantidad mínima de píxeles "con color" (de 1024) para fiarse del matiz. */
const MIN_COLORED_PIXELS = 6;

/** Reparte los píxeles con color en casilleros de matiz. */
function hueBins(pixels: Uint8ClampedArray) {
  const weight = new Float64Array(BINS);
  const sumR = new Float64Array(BINS);
  const sumG = new Float64Array(BINS);
  const sumB = new Float64Array(BINS);
  let colored = 0;
  let total = 0;
  let n = 0;
  let allR = 0;
  let allG = 0;
  let allB = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    n++;
    allR += r;
    allG += g;
    allB += b;
    const max = Math.max(r, g, b) / 255;
    const min = Math.min(r, g, b) / 255;
    const chroma = max - min;
    if (max < 0.18 || min > 0.9 || chroma < 0.1) continue;
    const sat = chroma / max;
    if (sat < 0.22) continue;
    const { h } = rgbToHsl(r, g, b);
    const bin = Math.min(BINS - 1, Math.floor((h / 360) * BINS));
    const w = Math.pow(chroma, 1.6) * (0.4 + 0.6 * max);
    weight[bin] += w;
    sumR[bin] += r * w;
    sumG[bin] += g * w;
    sumB[bin] += b * w;
    total += w;
    colored++;
  }
  // Los vecinos suman a medias: un mismo color suele caer en dos casilleros.
  const score = (b: number) => weight[b] + 0.5 * (weight[(b + BINS - 1) % BINS] + weight[(b + 1) % BINS]);
  const mixAround = (center: number): Hsl | null => {
    let w = 0;
    let r = 0;
    let g = 0;
    let bl = 0;
    for (const k of [center - 1, center, center + 1]) {
      const bin = (k + BINS) % BINS;
      w += weight[bin];
      r += sumR[bin];
      g += sumG[bin];
      bl += sumB[bin];
    }
    return w > 0 ? rgbToHsl(r / w, g / w, bl / w) : null;
  };
  return { weight, score, mixAround, colored, total, n, average: () => rgbToHsl(allR / n, allG / n, allB / n) };
}

export function dominantHsl(pixels: Uint8ClampedArray): Hsl {
  const bins = hueBins(pixels);
  if (bins.n === 0) return { h: 0, s: 0, l: 0.5 };
  if (bins.colored >= MIN_COLORED_PIXELS) {
    let best = 0;
    for (let b = 1; b < BINS; b++) if (bins.score(b) > bins.score(best)) best = b;
    const mixed = bins.mixAround(best);
    if (mixed) return mixed;
  }
  // Sin color que se destaque (blanco y negro, sepia, crema…): el promedio de
  // toda la imagen. Si tampoco tiene matiz, queda un gris neutro.
  return bins.average();
}

/** Segundo color de la portada, para el acento secundario: otro matiz que esté de verdad en la imagen
 * (a más de 50° del principal). Si la portada es de un solo color, un compañero cercano. */
export function companionHsl(pixels: Uint8ClampedArray, main: Hsl): Hsl {
  const bins = hueBins(pixels);
  const mainBin = Math.floor((main.h / 360) * BINS) % BINS;
  let best = -1;
  for (let b = 0; b < BINS; b++) {
    const apart = Math.min(Math.abs(b - mainBin), BINS - Math.abs(b - mainBin));
    if (apart >= 5 && (best < 0 || bins.score(b) > bins.score(best))) best = b;
  }
  if (best >= 0 && bins.colored >= MIN_COLORED_PIXELS && bins.score(best) >= bins.total * 0.12) {
    const mixed = bins.mixAround(best);
    if (mixed) return mixed;
  }
  return { h: (main.h + 42) % 360, s: main.s, l: main.l };
}

/** Ajusta el color de la portada para que se lea bien sobre el tema actual. */
export function toAccentCss(c: Hsl, dark: boolean): string {
  if (c.s < 0.08) {
    // Portada sin color: gris neutro, claro u oscuro según el tema.
    return `hsl(0 0% ${dark ? 66 : 38}%)`;
  }
  const s = Math.min(0.9, Math.max(0.45, c.s));
  const l = dark ? Math.min(0.72, Math.max(0.58, c.l)) : Math.min(0.46, Math.max(0.32, c.l));
  return `hsl(${Math.round(c.h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;
}
