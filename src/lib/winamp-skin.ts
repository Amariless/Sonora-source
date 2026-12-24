// Lee una skin clásica ya extraída (ver themes/winamp_wsz.rs): los mapas de bits de nombre fijo y los dos
// archivos de texto con colores. Las coordenadas de cada pieza son las del formato de Winamp 2.
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Theme } from "./invoke";

const BITMAPS = [
  "main", "cbuttons", "titlebar", "shufrep", "posbar", "volume", "balance",
  "monoster", "playpaus", "numbers", "nums_ex", "text", "eqmain", "pledit",
] as const;

export type BitmapName = (typeof BITMAPS)[number];

export interface SkinColors {
  /** 24 colores del visualizador (viscolor.txt). */
  vis: string[];
  /** Colores y letra de la lista (pledit.txt). */
  list: { normal: string; current: string; background: string; selected: string; font: string };
}

export interface WinampSkin extends SkinColors {
  images: Partial<Record<BitmapName, HTMLImageElement>>;
}

/** Los del skin de fábrica, para las skins que no traen viscolor.txt. */
const DEFAULT_VIS = [
  "0,0,0", "24,33,41", "239,49,16", "206,41,16", "214,90,0", "214,102,0", "214,115,0", "198,123,8",
  "222,165,24", "214,181,33", "189,222,41", "148,222,33", "41,206,16", "50,190,16", "57,181,16", "49,156,8",
  "41,148,0", "24,132,8", "255,255,255", "214,214,222", "181,189,189", "160,170,175", "148,156,165", "150,150,150",
].map((c) => `rgb(${c})`);

/** Un tema es una skin clásica si trae mapas de bits: la carpeta sale de la ruta de cualquiera de ellos. */
export function skinDir(theme: Theme): string | null {
  const path = theme.assets[0]?.image_path;
  if (!path) return null;
  return path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

async function loadText(url: string): Promise<string> {
  try {
    const response = await fetch(url);
    return response.ok ? await response.text() : "";
  } catch {
    return "";
  }
}

export function parseViscolor(raw: string): string[] {
  const colors: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const parts = line.match(/^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (parts) colors.push(`rgb(${parts[1]},${parts[2]},${parts[3]})`);
  }
  return DEFAULT_VIS.map((fallback, i) => colors[i] ?? fallback);
}

export function parsePledit(raw: string): SkinColors["list"] {
  const value = (key: string) => raw.match(new RegExp(`^\\s*${key}\\s*=\\s*"?([^"\\r\\n]+)`, "im"))?.[1].trim();
  const color = (key: string, fallback: string) => {
    const hex = value(key)?.match(/^#?([0-9a-f]{6})/i)?.[1];
    return hex ? `#${hex}` : fallback;
  };
  return {
    normal: color("Normal", "#00ff00"),
    current: color("Current", "#ffffff"),
    background: color("NormalBG", "#000000"),
    selected: color("SelectedBG", "#0000c6"),
    // El nombre va a una propiedad `font` del lienzo: solo letras, números, espacios y guiones.
    font: (value("Font") ?? "Arial").replace(/[^\p{L}\p{N} _-]/gu, "") || "Arial",
  };
}

export async function loadWinampSkin(theme: Theme): Promise<WinampSkin | null> {
  const dir = skinDir(theme);
  if (!dir) return null;
  const url = (file: string) => convertFileSrc(`${dir}/${file}`);
  const [bitmaps, viscolor, pledit] = await Promise.all([
    Promise.all(BITMAPS.map(async (name) => [name, await loadImage(url(`${name}.bmp`))] as const)),
    loadText(url("viscolor.txt")),
    loadText(url("pledit.txt")),
  ]);
  const images: WinampSkin["images"] = {};
  for (const [name, image] of bitmaps) if (image) images[name] = image;
  // Sin el fondo principal no hay nada que dibujar.
  if (!images.main) return null;
  return { images, vis: parseViscolor(viscolor), list: parsePledit(pledit) };
}
