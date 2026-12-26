// Filtros para las portadas grandes. Cada tema trae el suyo (1-bit trama a blanco y negro, Turbo reduce colores) y
// en «Personalizar» se puede elegir otro para ese tema. La portada de verdad no se toca: se enseña una copia tratada.

export type CoverFilter =
  | "none"
  | "gray"
  | "sepia"
  | "duotone"
  | "film"
  | "cyanotype"
  | "halftone"
  | "comic"
  | "poster"
  | "atkinson"
  | "pixel"
  | "phosphor"
  | "vhs";

export const COVER_FILTERS: [CoverFilter, string][] = [
  ["none", "Original"],
  ["gray", "Blanco y negro"],
  ["sepia", "Sepia"],
  ["duotone", "Duotono del tema"],
  ["film", "Película"],
  ["cyanotype", "Cianotipo"],
  ["halftone", "Semitono"],
  ["comic", "Cómic"],
  ["poster", "Póster"],
  ["atkinson", "1 bit"],
  ["pixel", "Píxeles"],
  ["phosphor", "Fósforo"],
  ["vhs", "Cinta VHS"],
];

export const COVER_FILTER_KEY = "sonora:coverFilter";
const BIG_COVERS = "#sp-cover, #np-cover, .view-head img, .mini__art img, .cinema__cover img";
const DEFAULTS: Record<string, CoverFilter> = { bit: "atkinson", "bit-dark": "atkinson", turbo: "poster" };
/** Estos se ven a puntos a propósito: se agrandan sin suavizar. */
const CRISP: CoverFilter[] = ["atkinson", "poster", "pixel"];

export const defaultCoverFilter = (themeId: string): CoverFilter => DEFAULTS[themeId] ?? "none";

function choices(): Record<string, CoverFilter> {
  try {
    return JSON.parse(localStorage.getItem(COVER_FILTER_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function coverFilterFor(themeId: string): CoverFilter {
  const chosen = choices()[themeId];
  return COVER_FILTERS.some(([id]) => id === chosen) ? chosen : defaultCoverFilter(themeId);
}

/** `null` (o el de fábrica) borra la elección de ese tema. */
export function setCoverFilter(themeId: string, filter: CoverFilter | null) {
  const all = choices();
  if (!filter || filter === defaultCoverFilter(themeId)) delete all[themeId];
  else all[themeId] = filter;
  localStorage.setItem(COVER_FILTER_KEY, JSON.stringify(all));
  window.dispatchEvent(new CustomEvent("sonora:cover-filter-changed"));
}

export const hasCoverFilterChoice = (themeId: string) => coverFilterFor(themeId) !== defaultCoverFilter(themeId);

type Rgb = [number, number, number];

const lum = (d: Uint8ClampedArray, p: number) => 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];

/** Difusión de Atkinson (la de los primeros Macintosh): blanco y negro puros, con la luz repartida en puntos. */
export function atkinson(data: Uint8ClampedArray, w: number, h: number) {
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (lum(data, i * 4) - 128) * 1.2 + 140;
  const spread = [1, 2, w - 1, w, w + 1, 2 * w];
  for (let i = 0; i < gray.length; i++) {
    const out = gray[i] < 128 ? 0 : 255;
    const err = (gray[i] - out) / 8;
    for (const d of spread) if (i + d < gray.length) gray[i + d] += err;
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = out;
    data[i * 4 + 3] = 255;
  }
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Cuatro niveles por canal (64 colores) con una trama suave: aire de tarjeta gráfica vieja sin perder la portada. */
export function posterize(data: Uint8ClampedArray, w: number) {
  for (let p = 0; p < data.length; p += 4) {
    const i = p / 4;
    const bias = (BAYER[((i / w) & 3) * 4 + (i % w & 3)] / 16 - 0.47) * 48;
    for (let c = 0; c < 3; c++) data[p + c] = Math.round((data[p + c] + bias) / 85) * 85;
  }
}

/** Pasa la luz de cada punto a una escala entre dos colores. */
function duotone(data: Uint8ClampedArray, dark: Rgb, light: Rgb) {
  for (let p = 0; p < data.length; p += 4) {
    const t = Math.min(1, Math.max(0, ((lum(data, p) - 128) * 1.15 + 130) / 255));
    for (let c = 0; c < 3; c++) data[p + c] = dark[c] + (light[c] - dark[c]) * t;
  }
}

function gray(data: Uint8ClampedArray) {
  for (let p = 0; p < data.length; p += 4) data[p] = data[p + 1] = data[p + 2] = (lum(data, p) - 128) * 1.15 + 128;
}

function sepia(data: Uint8ClampedArray) {
  for (let p = 0; p < data.length; p += 4) {
    const v = lum(data, p);
    data[p] = v * 1.05 + 22;
    data[p + 1] = v * 0.92 + 10;
    data[p + 2] = v * 0.72;
  }
}

/** Foto de carrete: negros levantados, tono cálido, esquinas apagadas y grano. */
function film(data: Uint8ClampedArray, w: number, h: number) {
  let seed = 7;
  for (let p = 0; p < data.length; p += 4) {
    const i = p / 4;
    const dx = (i % w) / w - 0.5;
    const dy = Math.floor(i / w) / h - 0.5;
    const shade = 1 - (dx * dx + dy * dy) * 0.55;
    seed = (seed * 16807) % 2147483647;
    const grain = (seed % 29) - 14;
    const v = lum(data, p);
    const mix = (c: number, gain: number, lift: number) => (c * 0.78 + v * 0.22) * gain * shade + lift + grain;
    data[p] = mix(data[p], 0.96, 26);
    data[p + 1] = mix(data[p + 1], 0.9, 20);
    data[p + 2] = mix(data[p + 2], 0.78, 22);
  }
}

/** Colores planos con los contornos marcados en negro. */
function comic(data: Uint8ClampedArray, w: number) {
  const light = new Float32Array(data.length / 4);
  for (let i = 0; i < light.length; i++) light[i] = lum(data, i * 4);
  for (let i = 0; i < light.length; i++) {
    const p = i * 4;
    const edge = i >= w && Math.abs(light[i] - light[i - 1]) + Math.abs(light[i] - light[i - w]) > 42;
    for (let c = 0; c < 3; c++) {
      const vivid = light[i] + (data[p + c] - light[i]) * 1.35;
      data[p + c] = edge ? 12 : Math.round(vivid / 51) * 51;
    }
  }
}

function phosphor(data: Uint8ClampedArray, w: number) {
  const line = Math.max(2, Math.round(w / 130));
  duotone(data, [3, 16, 7], [140, 255, 160]);
  for (let p = 0; p < data.length; p += 4) {
    if (Math.floor(p / 4 / w) % (line * 2) < line) continue;
    for (let c = 0; c < 3; c++) data[p + c] *= 0.62;
  }
}

/** Cinta gastada: rojo y azul corridos de lado, líneas de barrido y color algo lavado. */
function vhs(data: Uint8ClampedArray, w: number) {
  const source = data.slice();
  const shift = Math.max(1, Math.round(w / 110)) * 4;
  const line = Math.max(1, Math.round(w / 220));
  for (let p = 0; p < data.length; p += 4) {
    const row = Math.floor(p / 4 / w);
    const from = row * w * 4;
    const to = from + (w - 1) * 4;
    const red = Math.max(from, p - shift);
    const blue = Math.min(to, p + shift);
    const shade = row % (line * 2) < line ? 1 : 0.78;
    data[p] = (source[red] * 0.9 + 18) * shade;
    data[p + 1] = (source[p + 1] * 0.88 + 16) * shade;
    data[p + 2] = (source[blue + 2] * 0.92 + 24) * shade;
  }
}

/** Puntos de imprenta, cada uno del color de su trozo de portada, sobre papel. */
function halftone(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const { data } = ctx.getImageData(0, 0, w, h);
  const cell = Math.max(3, Math.round(w / 72));
  ctx.fillStyle = "#f3eee1";
  ctx.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += cell) {
    for (let x = 0; x < w; x += cell) {
      const p = (Math.min(h - 1, y + (cell >> 1)) * w + Math.min(w - 1, x + (cell >> 1))) * 4;
      const dark = 1 - lum(data, p) / 255;
      ctx.fillStyle = `rgb(${data[p] * 0.92},${data[p + 1] * 0.92},${data[p + 2] * 0.92})`;
      ctx.beginPath();
      ctx.arc(x + cell / 2, y + cell / 2, cell * (0.36 + 0.36 * Math.sqrt(dark)), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function pixelate(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const small = document.createElement("canvas");
  small.width = Math.min(w, 72);
  small.height = Math.max(1, Math.round((small.width * h) / w));
  const s = small.getContext("2d")!;
  s.drawImage(ctx.canvas, 0, 0, small.width, small.height);
  const pixels = s.getImageData(0, 0, small.width, small.height);
  for (let p = 0; p < pixels.data.length; p += 4) for (let c = 0; c < 3; c++) pixels.data[p + c] = Math.round(pixels.data[p + c] / 36) * 36;
  s.putImageData(pixels, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, w, h);
}

/** Cualquier color CSS como [r, g, b]. */
function rgb(color: string, fallback: Rgb): Rgb {
  const ctx = document.createElement("canvas").getContext("2d")!;
  ctx.fillStyle = `rgb(${fallback.join(",")})`;
  ctx.fillStyle = color.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(String(ctx.fillStyle))?.[1];
  return hex ? (([0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))) as Rgb) : fallback;
}

/** Los dos colores del duotono: con fondo oscuro, del fondo al acento aclarado; con fondo claro, del acento oscurecido al fondo. */
export function duotoneColors(background: string, accent: string): [Rgb, Rgb] {
  const bg = rgb(background, [20, 20, 24]);
  const ac = rgb(accent, [232, 163, 61]);
  const to = (c: Rgb, target: number, amount: number) => c.map((v) => Math.round(v + (target - v) * amount)) as Rgb;
  const darkTheme = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2] < 128;
  return darkTheme ? [to(bg, 0, 0.2), to(ac, 255, 0.45)] : [to(ac, 0, 0.55), to(bg, 255, 0.3)];
}

/** La portada tratada como imagen lista para usar. `size` es el lado mayor, en puntos de pantalla. */
export function treatedCover(source: HTMLImageElement, filter: CoverFilter, size: number, duo?: [Rgb, Rgb]): string {
  // La trama de 1-bit y la de Póster llevan un punto cada 1,5 de pantalla: se ve el grano sin perder la portada.
  const wanted = filter === "atkinson" || filter === "poster" ? size / 1.5 : Math.min(size, 900);
  const k = wanted / Math.max(source.naturalWidth, source.naturalHeight);
  const canvas = document.createElement("canvas");
  const w = (canvas.width = Math.max(1, Math.round(source.naturalWidth * k)));
  const h = (canvas.height = Math.max(1, Math.round(source.naturalHeight * k)));
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, w, h);
  if (filter === "halftone") halftone(ctx, w, h);
  else if (filter === "pixel") pixelate(ctx, w, h);
  else if (filter !== "none") {
    const pixels = ctx.getImageData(0, 0, w, h);
    const d = pixels.data;
    if (filter === "atkinson") atkinson(d, w, h);
    else if (filter === "poster") posterize(d, w);
    else if (filter === "gray") gray(d);
    else if (filter === "sepia") sepia(d);
    else if (filter === "duotone") duotone(d, ...(duo ?? duotoneColors("", "")));
    else if (filter === "cyanotype") duotone(d, [10, 38, 82], [228, 240, 252]);
    else if (filter === "film") film(d, w, h);
    else if (filter === "comic") comic(d, w);
    else if (filter === "phosphor") phosphor(d, w);
    else vhs(d, w);
    ctx.putImageData(pixels, 0, 0);
  }
  const photo = filter === "gray" || filter === "sepia" || filter === "duotone" || filter === "film" || filter === "cyanotype" || filter === "vhs";
  return photo ? canvas.toDataURL("image/jpeg", 0.92) : canvas.toDataURL();
}

// ---- Las portadas de la ventana principal ----

let observer: MutationObserver | null = null;
let current: CoverFilter = "none";
let duo: [Rgb, Rgb] | undefined;
let pending = 0;

function undo(img: HTMLImageElement) {
  if (!img.dataset.treated) return;
  delete img.dataset.treated;
  delete img.dataset.coverFilter;
  img.style.content = "";
  img.classList.remove("is-dithered");
}

function treat(img: HTMLImageElement) {
  const filter = current;
  const src = img.getAttribute("src") ?? "";
  if (!src || src.startsWith("data:") || filter === "none") return undo(img);
  const size = Math.round(Math.max(img.clientWidth, img.clientHeight) * devicePixelRatio);
  if (size < 24) return;
  const key = `${filter} ${size} ${filter === "duotone" ? duo!.join() : ""} ${src}`;
  if (img.dataset.treated === key) return;
  img.dataset.treated = key;
  const source = new Image();
  source.crossOrigin = "anonymous";
  source.onload = () => {
    if (img.dataset.treated !== key || current !== filter) return;
    // `content` cambia lo que se ve sin tocar `src`: la app sigue comparando y ampliando la portada de verdad.
    img.style.content = `url(${treatedCover(source, filter, size, duo)})`;
    img.classList.add("is-dithered");
    if (CRISP.includes(filter)) img.dataset.coverFilter = "crisp";
    else img.dataset.coverFilter = "smooth";
  };
  source.src = src;
}

function treatAll() {
  clearTimeout(pending);
  pending = window.setTimeout(() => document.querySelectorAll<HTMLImageElement>(BIG_COVERS).forEach(treat), 60);
}

function apply() {
  observer?.disconnect();
  observer = null;
  current = coverFilterFor(document.documentElement.dataset.themeId ?? "");
  document.documentElement.dataset.covers = current;
  if (current === "none") {
    document.querySelectorAll<HTMLImageElement>("img[data-treated]").forEach(undo);
    return;
  }
  if (current === "duotone") {
    const style = getComputedStyle(document.body);
    duo = duotoneColors(style.getPropertyValue("--color-bg"), style.getPropertyValue("--color-accent"));
  }
  observer = new MutationObserver((changes) => {
    if (changes.some((c) => c.type === "attributes" || [...c.addedNodes].some((n) => n instanceof Element))) treatAll();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
  treatAll();
}

export function installCoverFilter() {
  window.addEventListener("sonora:theme-applied", apply);
  window.addEventListener("sonora:cover-filter-changed", apply);
  window.addEventListener("sonora:accent-changed", () => current === "duotone" && apply());
  window.addEventListener("storage", (e) => e.key === COVER_FILTER_KEY && apply());
  window.addEventListener("resize", () => current !== "none" && treatAll());
  apply();
}
