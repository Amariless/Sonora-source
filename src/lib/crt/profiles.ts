// Perfiles de fábrica de cool-retro-term.
//
// Copyright (c) 2013-2021 Filippo Scognamiglio — https://github.com/Swordfish90/cool-retro-term
// Valores copiados de ApplicationSettings.qml y reescritos en TypeScript para Sonora (diciembre de 2026).
// Licencia GPL-3.0-or-later; sin ninguna garantía. Texto completo en el archivo LICENSE.

/** Las mismas claves con las que cool-retro-term guarda un perfil. Escala 0..1 salvo las de líneas y fundido. */
export interface CrtProfile {
  ambientLight: number;
  backgroundColor: string;
  bloom: number;
  brightness: number;
  burnIn: number;
  chromaColor: number;
  contrast: number;
  flickering: number;
  fontColor: string;
  glowingLine: number;
  horizontalSync: number;
  jitter: number;
  rasterization: number;
  rgbShift: number;
  saturationColor: number;
  screenCurvature: number;
  screenRadius: number;
  staticNoise: number;
  margin: number;
  frameSize: number;
  frameColor: string;
  frameShininess: number;
  /** Líneas y fundido (formato de perfil versión 2). Los de fábrica dejan el aspecto original. */
  scanlineIntensity: number;
  scanlineSpacing: number;
  sweepThickness: number;
  sweepSpeed: number;
  sweepUp: boolean;
  fadeDuration: number;
  fadeIntensity: number;
  fadeCurve: number;
}

const V2_DEFAULTS = { scanlineIntensity: 1, scanlineSpacing: 1, sweepThickness: 120, sweepSpeed: 0.15, sweepUp: false, fadeDuration: 0, fadeIntensity: 1, fadeCurve: 1 };

export const BUILTIN_PROFILES: { name: string; profile: CrtProfile }[] = [
  { name: "Default Amber", profile: { ...V2_DEFAULTS, ambientLight: 0.3, backgroundColor: "#000000", bloom: 0.6, brightness: 0.5, burnIn: 0.3, chromaColor: 0.2, contrast: 0.8, flickering: 0.1, fontColor: "#ff8100", glowingLine: 0.2, horizontalSync: 0.1, jitter: 0.2, rasterization: 0, rgbShift: 0, saturationColor: 0.2, screenCurvature: 0.2, screenRadius: 0.1, staticNoise: 0.1, margin: 0.3, frameSize: 0.1, frameColor: "#cfcfcf", frameShininess: 0.3 } },
  { name: "Monochrome Green", profile: { ...V2_DEFAULTS, ambientLight: 0.3, backgroundColor: "#000000", bloom: 0.5, brightness: 0.5, burnIn: 0.3, chromaColor: 0.0, contrast: 0.8, flickering: 0.1, fontColor: "#0ccc68", glowingLine: 0.2, horizontalSync: 0.1, jitter: 0.2, rasterization: 0, rgbShift: 0, saturationColor: 0.0, screenCurvature: 0.3, screenRadius: 0.2, staticNoise: 0.1, margin: 0.3, frameSize: 0.1, frameColor: "#d4d4d4", frameShininess: 0.1 } },
  { name: "Deep Blue", profile: { ...V2_DEFAULTS, ambientLight: 0.0, backgroundColor: "#000000", bloom: 0.6, brightness: 0.5, burnIn: 0.3, chromaColor: 1.0, contrast: 0.8, flickering: 0.1, fontColor: "#7fb4ff", glowingLine: 0.2, horizontalSync: 0.1, jitter: 0.2, rasterization: 0, rgbShift: 0, saturationColor: 0.2, screenCurvature: 0.4, screenRadius: 0.1, staticNoise: 0.1, margin: 0.3, frameSize: 0.1, frameColor: "#ffffff", frameShininess: 0.9 } },
  { name: "Commodore 64", profile: { ...V2_DEFAULTS, ambientLight: 0.4, backgroundColor: "#3b3b8f", bloom: 0.4, brightness: 0.6, burnIn: 0.1, chromaColor: 0.0, contrast: 0.7, flickering: 0.1, fontColor: "#a9a7ff", glowingLine: 0.1, horizontalSync: 0.0, jitter: 0.0, rasterization: 1, rgbShift: 0, saturationColor: 0, screenCurvature: 0.5, screenRadius: 0.1, staticNoise: 0.1, margin: 0.3, frameSize: 0.5, frameColor: "#999999", frameShininess: 0.0 } },
  { name: "Commodore PET", profile: { ...V2_DEFAULTS, ambientLight: 0.0, backgroundColor: "#000000", bloom: 0.4, brightness: 0.5, burnIn: 0.4, chromaColor: 0, contrast: 0.8, flickering: 0.2, fontColor: "#ffffff", glowingLine: 0.3, horizontalSync: 0.2, jitter: 0.15, rasterization: 1, rgbShift: 0.0, saturationColor: 0, screenCurvature: 0.7, screenRadius: 0.3, staticNoise: 0.2, margin: 0.2, frameSize: 0.5, frameColor: "#000000", frameShininess: 0.6 } },
  { name: "Apple ][", profile: { ...V2_DEFAULTS, ambientLight: 1.0, backgroundColor: "#001100", bloom: 0.3, brightness: 0.5, burnIn: 0.3, chromaColor: 0, contrast: 0.8, flickering: 0.2, fontColor: "#4dff6b", glowingLine: 0.3, horizontalSync: 0.2, jitter: 0.2, rasterization: 1, rgbShift: 0.0, saturationColor: 0, screenCurvature: 0.5, screenRadius: 0.3, staticNoise: 0.2, margin: 0.0, frameSize: 0.2, frameColor: "#ffffff", frameShininess: 0.8 } },
  { name: "Atari 400", profile: { ...V2_DEFAULTS, ambientLight: 0.1, backgroundColor: "#0f1f5a", bloom: 0.1, brightness: 0.6, burnIn: 0.2, chromaColor: 0, contrast: 0.9, flickering: 0.1, fontColor: "#8ed6ff", glowingLine: 0.1, horizontalSync: 0.0, jitter: 0.0, rasterization: 1, rgbShift: 0.0, saturationColor: 0, screenCurvature: 0.4, screenRadius: 0.2, staticNoise: 0.1, margin: 0.2, frameSize: 0.4, frameColor: "#cccccc", frameShininess: 0.3 } },
  { name: "IBM VGA 8x16", profile: { ...V2_DEFAULTS, ambientLight: 0.2, backgroundColor: "#000000", bloom: 0.2, brightness: 0.6, burnIn: 0.1, chromaColor: 0.5, contrast: 1.0, flickering: 0.1, fontColor: "#c0c0c0", glowingLine: 0.1, horizontalSync: 0.0, jitter: 0.0, rasterization: 1, rgbShift: 0.1, saturationColor: 0, screenCurvature: 0.3, screenRadius: 0.1, staticNoise: 0.0, margin: 0.2, frameSize: 0.1, frameColor: "#ffffff", frameShininess: 0.3 } },
  { name: "IBM 3278 Reborn", profile: { ...V2_DEFAULTS, ambientLight: 0.2, backgroundColor: "#000000", bloom: 0.2, brightness: 0.5, burnIn: 0.5, chromaColor: 0, contrast: 0.8, flickering: 0, fontColor: "#3cff7a", glowingLine: 0.0, horizontalSync: 0, jitter: 0, rasterization: 4, rgbShift: 0, saturationColor: 0, screenCurvature: 0, screenRadius: 0.0, staticNoise: 0.0, margin: 0.1, frameSize: 0, frameColor: "#ffffff", frameShininess: 0.2 } },
  { name: "Neon Cyan", profile: { ...V2_DEFAULTS, ambientLight: 0.1, backgroundColor: "#001018", bloom: 0.6, brightness: 0.6, burnIn: 0.1, chromaColor: 1, contrast: 0.9, flickering: 0.1, fontColor: "#52f7ff", glowingLine: 0.2, horizontalSync: 0.0, jitter: 0.1, rasterization: 4, rgbShift: 0.0, saturationColor: 0.6, screenCurvature: 0, screenRadius: 0.0, staticNoise: 0.1, margin: 0.1, frameSize: 0, frameColor: "#c3c3c3", frameShininess: 0.2 } },
  { name: "Ghost Terminal", profile: { ...V2_DEFAULTS, ambientLight: 0.3, backgroundColor: "#0b1014", bloom: 0.3, brightness: 0.6, burnIn: 0.2, chromaColor: 0, contrast: 0.5, flickering: 0.0, fontColor: "#a6b3c0", glowingLine: 0.1, horizontalSync: 0.0, jitter: 0.0, rasterization: 4, rgbShift: 0.0, saturationColor: 0.0, screenCurvature: 0, screenRadius: 0.0, staticNoise: 0.1, margin: 0.1, frameSize: 0, frameColor: "#a7a7a7", frameShininess: 0.2 } },
  { name: "Plasma", profile: { ...V2_DEFAULTS, ambientLight: 0.1, backgroundColor: "#070014", bloom: 0.7, brightness: 0.6, burnIn: 0.1, chromaColor: 1, contrast: 0.8, flickering: 0.1, fontColor: "#ff9bd6", glowingLine: 0.2, horizontalSync: 0.0, jitter: 0.1, rasterization: 4, rgbShift: 0.1, saturationColor: 0.8, screenCurvature: 0, screenRadius: 0.0, staticNoise: 0.1, margin: 0.1, frameSize: 0, frameColor: "#d0d0d0", frameShininess: 0.2 } },
  { name: "Boring", profile: { ...V2_DEFAULTS, ambientLight: 0.1, backgroundColor: "#000000", bloom: 0.5, brightness: 0.5, burnIn: 0.05, chromaColor: 1, contrast: 0.8, flickering: 0.0, fontColor: "#ffffff", glowingLine: 0.1, horizontalSync: 0, jitter: 0.0, rasterization: 4, rgbShift: 0, saturationColor: 0.0, screenCurvature: 0, screenRadius: 0.0, staticNoise: 0.0, margin: 0.0, frameSize: 0, frameColor: "#c0c0c0", frameShininess: 0.2 } },
  { name: "E-Ink", profile: { ...V2_DEFAULTS, ambientLight: 0.6, backgroundColor: "#f2f2ec", bloom: 0.0, brightness: 1.0, burnIn: 0.6, chromaColor: 0, contrast: 0.5, flickering: 0.0, fontColor: "#101010", glowingLine: 0.0, horizontalSync: 0.0, jitter: 0.0, rasterization: 4, rgbShift: 0, saturationColor: 0, screenCurvature: 0, screenRadius: 0.0, staticNoise: 0.0, margin: 0.1, frameSize: 0, frameColor: "#cdcdcd", frameShininess: 0.2 } },
];

/** Rango de cada número; lo que se salga se recorta. Lo que no está aquí va de 0 a 1. */
const RANGES: Partial<Record<keyof CrtProfile, [number, number]>> = {
  rasterization: [0, 4],
  scanlineSpacing: [0.5, 4],
  sweepThickness: [10, 400],
  sweepSpeed: [0, 2],
  fadeDuration: [0, 5],
  fadeCurve: [0.25, 4],
};

/** Claves del formato de archivo `crt-profile` que se llaman distinto en la aplicación. */
const FILE_KEYS: Record<string, keyof CrtProfile> = {
  background: "backgroundColor",
  text: "fontColor",
  frame: "frameColor",
  saturation: "saturationColor",
  chroma: "chromaColor",
  curvature: "screenCurvature",
  cornerRadius: "screenRadius",
  frameShine: "frameShininess",
  flicker: "flickering",
  // Versión 1: las claves nuevas (`lines`) mandan sobre estas.
  glow: "glowingLine",
  scanlines: "rasterization",
};

const LINE_TYPES = ["none", "scanline", "pixel", "subpixel", "modern"];
const MAX_VERSION = 2;
const MAX_SIZE = 64 * 1024;

export type CrtProfileResult =
  | { ok: true; name: string; profile: CrtProfile; clamped: string[] }
  | { ok: false; reason: "invalid" | "version" };

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});

/**
 * Lee un perfil: el formato de archivo `crt-profile` (versiones 1 y 2) o el JSON que exporta cool-retro-term
 * (suelto o como `{ name, obj_string }`). Es un archivo de fuera: solo se leen claves conocidas, cada valor se
 * recorta a su rango (y se anota en `clamped`) y lo que falte o no valga queda como el primero de fábrica.
 */
export function parseCrtProfile(text: string): CrtProfileResult {
  const invalid = { ok: false, reason: "invalid" } as const;
  if (text.length > MAX_SIZE) return invalid;
  let data: Json;
  try {
    data = object(JSON.parse(text));
    if (typeof data.obj_string === "string") data = { ...data, ...object(JSON.parse(data.obj_string)) };
  } catch {
    return invalid;
  }
  const name = String(data.name ?? data.text ?? "").slice(0, 64);
  const values: Json = {};
  if (data.format === "crt-profile") {
    const version = data.formatVersion;
    if (typeof version !== "number" || version < 1) return invalid;
    if (version > MAX_VERSION) return { ok: false, reason: "version" };
    const parameters = object(data.parameters);
    for (const [key, value] of Object.entries(parameters)) {
      if (Object.prototype.hasOwnProperty.call(FILE_KEYS, key)) values[FILE_KEYS[key]] = value;
      else if (Object.prototype.hasOwnProperty.call(BUILTIN_PROFILES[0].profile, key)) values[key] = value;
    }
    const lines = object(parameters.lines);
    const sweep = object(lines.sweep);
    const fade = object(parameters.fade);
    if (lines.type !== undefined) values.rasterization = lines.type;
    if (lines.intensity !== undefined) values.scanlineIntensity = lines.intensity;
    if (lines.spacing !== undefined) values.scanlineSpacing = lines.spacing;
    if (sweep.intensity !== undefined) values.glowingLine = sweep.intensity;
    if (sweep.thickness !== undefined) values.sweepThickness = sweep.thickness;
    if (sweep.speed !== undefined) values.sweepSpeed = sweep.speed;
    if (sweep.direction !== undefined) values.sweepUp = sweep.direction === "up";
    if (fade.duration !== undefined) values.fadeDuration = fade.duration;
    if (fade.intensity !== undefined) values.fadeIntensity = fade.intensity;
    if (fade.curve !== undefined) values.fadeCurve = fade.curve;
    if (typeof values.rasterization === "string") values.rasterization = LINE_TYPES.indexOf(values.rasterization);
    if (values.rasterization === -1) delete values.rasterization;
  } else if (typeof data.fontColor === "string") {
    Object.assign(values, data);
  } else {
    return invalid;
  }

  const profile = { ...BUILTIN_PROFILES[0].profile };
  const target = profile as unknown as Record<string, number | string | boolean>;
  const clamped: string[] = [];
  for (const [key, fallback] of Object.entries(profile)) {
    if (!Object.prototype.hasOwnProperty.call(values, key)) continue;
    const value = values[key];
    if (typeof fallback === "string") {
      if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) target[key] = value;
    } else if (typeof fallback === "boolean") {
      if (typeof value === "boolean") target[key] = value;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      const [min, max] = RANGES[key as keyof CrtProfile] ?? [0, 1];
      const inside = Math.min(max, Math.max(min, value));
      if (inside !== value) clamped.push(key);
      target[key] = key === "rasterization" ? Math.round(inside) : inside;
    }
  }
  return { ok: true, name, profile, clamped };
}

/** El perfil como archivo `crt-profile` versión 2, el que leen cool-retro-term y Sonora. */
export function formatCrtProfile(name: string, p: CrtProfile): string {
  const parameters = {
    background: p.backgroundColor,
    text: p.fontColor,
    frame: p.frameColor,
    saturation: p.saturationColor,
    contrast: p.contrast,
    chroma: p.chromaColor,
    rgbShift: p.rgbShift,
    brightness: p.brightness,
    curvature: p.screenCurvature,
    cornerRadius: p.screenRadius,
    margin: p.margin,
    frameSize: p.frameSize,
    frameShine: p.frameShininess,
    ambientLight: p.ambientLight,
    bloom: p.bloom,
    staticNoise: p.staticNoise,
    flicker: p.flickering,
    horizontalSync: p.horizontalSync,
    jitter: p.jitter,
    burnIn: p.burnIn,
    lines: {
      type: LINE_TYPES[p.rasterization] ?? "none",
      intensity: p.scanlineIntensity,
      spacing: p.scanlineSpacing,
      sweep: { intensity: p.glowingLine, thickness: p.sweepThickness, speed: p.sweepSpeed, direction: p.sweepUp ? "up" : "down" },
    },
    fade: { duration: p.fadeDuration, intensity: p.fadeIntensity, curve: p.fadeCurve },
  };
  return JSON.stringify({ format: "crt-profile", formatVersion: MAX_VERSION, name, parameters }, null, 2);
}

// ---- Lo que cool-retro-term calcula a partir del perfil (ApplicationSettings.qml, ShaderTerminal.qml, TerminalFrame.qml). ----

export type Rgb = [number, number, number];

const lint = (a: number, b: number, t: number) => (1 - t) * a + t * b;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [lint(a[0], b[0], t), lint(a[1], b[1], t), lint(a[2], b[2], t)];
const rgb = (hex: string): Rgb => [0, 2, 4].map((i) => parseInt(hex.substring(i + 1, i + 3), 16) / 256) as Rgb;

/** Todo lo que no depende del tamaño de la ventana. */
export function deriveProfile(p: CrtProfile) {
  const saturated = mix(rgb(p.fontColor), [1, 1, 1], p.saturationColor * 0.5);
  const fontColor = mix(rgb(p.backgroundColor), saturated, 0.7 + p.contrast * 0.3);
  const backgroundColor = mix(saturated, rgb(p.backgroundColor), 0.7 + p.contrast * 0.3);
  const staticFrame = rgb(p.frameColor).map((c) => Math.min(1, c + 0.1)) as Rgb;
  const light = mix(fontColor, backgroundColor, 0.2).map((c) => c * 0.2) as Rgb;
  const screenRadius = lint(4, 120, p.screenRadius);
  return {
    fontColor,
    backgroundColor,
    frameColor: mix(light, staticFrame, 0.125 + 0.75 * p.ambientLight),
    screenRadius,
    margin: lint(1, 40, p.margin) + (1 - Math.SQRT1_2) * screenRadius,
    frameShininess: p.frameShininess * 0.5,
    // Una duración puesta en el perfil (versión 2) manda sobre la que sale de `burnIn`.
    burnInTime: 1 / (p.fadeDuration > 0 ? p.fadeDuration : lint(0.16, 1.6, p.burnIn)),
    bloom: p.bloom * 2.5,
    brightness: lint(0.5, 1.5, p.brightness),
    glowingLine: p.glowingLine * 0.2,
    horizontalSyncStrength: lint(0.05, 0.35, p.horizontalSync),
    frameEnabled: p.ambientLight > 0 || p.frameSize > 0 || p.screenCurvature > 0,
  };
}

/** Curvatura y grosor del marco, que se ajustan al tamaño de la ventana (en píxeles de interfaz). */
export function deriveGeometry(p: CrtProfile, width: number, height: number) {
  const scale = 1024 / (0.5 * width + 0.5 * height);
  return { screenCurvature: p.screenCurvature * 0.6 * scale, frameSize: p.frameSize * 0.05 * scale };
}
