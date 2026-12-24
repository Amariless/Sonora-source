// La ficha de un tema vivo (`theme.json`). Solo valores con nombre de una lista cerrada: nada de código ni de
// CSS suelto, así un tema instalado no puede ejecutar nada ni pedir cosas a internet. Lo que no se reconoce se
// ignora. Los temas de fábrica (`src/themes/*.json`) usan el mismo formato que los que se instalan.
import type { Theme, ThemeColorTokens as ColorTokens } from "./invoke";

export type BackdropKind = "none" | "glow" | "horizon" | "rain" | "image";
export type ControlShape = "soft" | "sharp" | "pill";
export type SoundPreset = "tick" | "clack" | "drop" | "chime";

export interface Manifest {
  id: string;
  name: string;
  author?: string;
  extends?: string;
  scheme?: "dark" | "light";
  colors?: Partial<ColorTokens>;
  /** Fondos de la barra de título, el menú y la barra de reproducción (pueden ser translúcidos). */
  surfaces?: { titlebar?: string; sidebar?: string; playerbar?: string };
  fonts?: { display?: string; body?: string };
  radius?: number;
  controls?: ControlShape;
  bar?: "classic" | "wide" | "line" | "float";
  playButton?: string;
  /** Visualizador de la barra de progreso. */
  seek?: "line" | "waveform" | "reactive";
  backdrop?: { kind?: BackdropKind; image?: string; react?: "music" | "none"; colors?: "theme" | "cover"; strength?: number };
  /** Duración de las transiciones, en ms. */
  transitionMs?: number;
  cursors?: { default?: string; pointer?: string };
  sounds?: { click?: string; track?: string };
  options?: ThemeOption[];
}

export interface ThemeOption {
  id: string;
  label: string | Record<string, string>;
  default: boolean;
  /** Lo que se suma a la ficha con la opción encendida. */
  on: Partial<Manifest>;
}

export const THEME_FONTS = [
  "Inter", "Space Grotesk", "Bricolage Grotesque", "Comfortaa", "Fraunces",
  "IBM Plex Mono", "JetBrains Mono", "Outfit",
];

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.\s,%]+\))$/i;
/** Un archivo suelto de la carpeta del tema: sin rutas. */
const FILE = /^[\p{L}\p{N}_ -][\p{L}\p{N}_ .-]{0,60}\.(png|jpe?g|webp|cur|ogg|wav|mp3|flac)$/iu;
const COLOR_KEYS: (keyof ColorTokens)[] = [
  "background", "surface", "surface_elevated", "text_primary", "text_secondary", "accent", "accent_secondary", "border",
];
const PRESETS: SoundPreset[] = ["tick", "clack", "drop", "chime"];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list.includes(v as T) ? (v as T) : undefined);
const color = (v: unknown) => (typeof v === "string" && COLOR.test(v.trim()) ? v.trim() : undefined);
const file = (v: unknown) => (typeof v === "string" && FILE.test(v) ? v : undefined);
/** Los nombres se pintan en la interfaz: fuera lo que pueda abrir una etiqueta. */
const label = (v: unknown, max = 60) => (typeof v === "string" ? v.replace(/[<>&"'`]/g, "").trim().slice(0, max) : "");

function clean<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}

/** `builtin`: los de fábrica pueden traer cursores dibujados dentro de la propia ficha (`data:`). */
function body(raw: Obj, builtin: boolean): Partial<Manifest> {
  const colors = obj(raw.colors);
  const surfaces = obj(raw.surfaces);
  const fonts = obj(raw.fonts);
  const backdrop = obj(raw.backdrop);
  const cursors = obj(raw.cursors);
  const sounds = obj(raw.sounds);
  const cursor = (v: unknown) =>
    builtin && typeof v === "string" && v.startsWith("data:image/svg+xml,") ? v : file(v);
  const sound = (v: unknown) => oneOf(v, PRESETS) ?? file(v);
  const number = (v: unknown, min: number, max: number) => (typeof v === "number" ? Math.min(max, Math.max(min, v)) : undefined);
  const group = <T extends Obj>(o: T) => (Object.keys(clean(o)).length ? o : undefined);
  return clean({
    scheme: oneOf(raw.scheme, ["dark", "light"] as const),
    colors: group(Object.fromEntries(COLOR_KEYS.map((k) => [k, color(colors[k])]))),
    surfaces: group({ titlebar: color(surfaces.titlebar), sidebar: color(surfaces.sidebar), playerbar: color(surfaces.playerbar) }),
    fonts: group({ display: oneOf(fonts.display, THEME_FONTS), body: oneOf(fonts.body, THEME_FONTS) }),
    radius: number(raw.radius, 0, 28),
    controls: oneOf(raw.controls, ["soft", "sharp", "pill"] as const),
    bar: oneOf(raw.bar, ["classic", "wide", "line", "float"] as const),
    playButton: oneOf(raw.playButton, ["icon", "filled", "solid", "light", "ring", "accentRing", "soft", "square", "pill"]),
    seek: oneOf(raw.seek, ["line", "waveform", "reactive"] as const),
    backdrop: group({
      kind: oneOf(backdrop.kind, ["none", "glow", "horizon", "rain", "image"] as const),
      image: file(backdrop.image),
      react: oneOf(backdrop.react, ["music", "none"] as const),
      colors: oneOf(backdrop.colors, ["theme", "cover"] as const),
      strength: number(backdrop.strength, 0, 1),
    }),
    transitionMs: number(raw.transitionMs, 0, 600),
    cursors: group({ default: cursor(cursors.default), pointer: cursor(cursors.pointer) }),
    sounds: group({ click: sound(sounds.click), track: sound(sounds.track) }),
  }) as Partial<Manifest>;
}

/** Valida una ficha; lanza un error con el motivo si ni siquiera tiene nombre e identificador. */
export function parseManifest(raw: unknown, builtin = false): Manifest {
  const source = obj(raw);
  const id = typeof source.id === "string" && ID.test(source.id) ? source.id : "";
  const name = label(source.name);
  if (!id || !name) throw new Error("La ficha del tema necesita «id» (minúsculas, números y guiones) y «name».");
  const options = (Array.isArray(source.options) ? source.options : []).slice(0, 8).flatMap((entry): ThemeOption[] => {
    const o = obj(entry);
    const text =
      typeof o.label === "string"
        ? label(o.label)
        : Object.fromEntries(Object.entries(obj(o.label)).map(([lang, v]) => [lang, label(v)]));
    if (typeof o.id !== "string" || !ID.test(o.id) || o.id === "sounds" || !Object.keys(text).length) return [];
    return [{ id: o.id, label: text, default: o.default === true, on: body(obj(o.on), builtin) }];
  });
  return clean({
    ...body(source, builtin),
    id,
    name,
    author: label(source.author) || undefined,
    extends: typeof source.extends === "string" && ID.test(source.extends) ? source.extends : undefined,
    options: options.length ? options : undefined,
  }) as unknown as Manifest;
}

/** Suma `over` a `base`: los grupos (colores, fondo…) se mezclan campo a campo. */
export function mergeManifest<T extends Partial<Manifest>>(base: T, over: Partial<Manifest>): T {
  const out = { ...base } as Obj;
  for (const [key, value] of Object.entries(over)) {
    const current = out[key];
    out[key] = value && typeof value === "object" && !Array.isArray(value) && current ? { ...(current as Obj), ...(value as Obj) } : value;
  }
  return out as T;
}

/**
 * La ficha como tema de la app. `parent` es el tema del que hereda (`extends`), si existe; `dir`, la carpeta de
 * un tema instalado.
 */
export function manifestTheme(manifest: Manifest, parent: Theme, dir: string | null, themeId: string): Theme {
  const inherited: Partial<Manifest> = parent.extra.manifest ? (JSON.parse(parent.extra.manifest) as Manifest) : {};
  const merged = mergeManifest(inherited, manifest) as Manifest;
  const extra: Record<string, string> = { ...parent.extra, manifest: JSON.stringify(merged) };
  delete extra.customizable_tokens;
  extra.customizable_tokens = "accent,accent_secondary,border";
  if (merged.scheme) extra.scheme = merged.scheme;
  if (dir) extra.dir = dir;
  const surfaces = merged.surfaces ?? {};
  for (const [key, value] of [["titlebar_bg", surfaces.titlebar], ["sidebar_bg", surfaces.sidebar], ["playerbar_bg", surfaces.playerbar]] as const) {
    if (value) extra[key] = value;
    else delete extra[key];
  }
  return {
    ...parent,
    id: themeId,
    name: manifest.name,
    author: manifest.author ?? null,
    source: "Native",
    colors: { ...parent.colors, ...merged.colors },
    font_display: merged.fonts?.display ?? parent.font_display,
    font_body: merged.fonts?.body ?? parent.font_body,
    corner_radius_px: merged.radius ?? parent.corner_radius_px,
    assets: [],
    extra,
  };
}
