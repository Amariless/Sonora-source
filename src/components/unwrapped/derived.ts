import { convertFileSrc } from "@tauri-apps/api/core";
import type { ArtistOrigin, TrackRow, UnwrappedReport } from "../../lib/invoke";
import { dominantHsl } from "../../lib/cover-palette";
import { computeCities, type CityMatch } from "./cities";
import type { EmblemId } from "./art";
import { S } from "./strings";

// Todo lo que se deduce del informe para las diapositivas "de personalidad"
// (forma de escuchar, rasgos, aura, ciudades) y para la exportación. Se calcula
// una sola vez por informe, así la pantalla y los archivos exportados coinciden.

export interface Persona {
  id: EmblemId;
  name: string;
  text: string;
}

const PERSONAS: Record<EmblemId, Persona> = {
  explorer: { id: "explorer", name: "Colibrí curioso", text: "Casi nunca repetís: vas de flor en flor, siempre detrás de algo que todavía no conocés." },
  loyal: { id: "loyal", name: "Ancla fiel", text: "Cuando algo te enamora, lo escuchás hasta aprenderlo de memoria. Tus favoritas lo saben." },
  owl: { id: "owl", name: "Búho nocturno", text: "La música se pone buena cuando el resto del mundo duerme." },
  lark: { id: "lark", name: "Alondra madrugadora", text: "Arrancás el día con música, antes de que nadie más haya dicho una palabra." },
  marathon: { id: "marathon", name: "Maratón sin pausa", text: "Tu música no tiene días libres: la constancia es tu estilo." },
  chameleon: { id: "chameleon", name: "Camaleón", text: "Pasás de un género a otro sin pestañear. Tu biblioteca no tiene fronteras." },
  focus: { id: "focus", name: "Fiel a un género", text: "Sabés lo que te gusta y vas directo ahí, sin vueltas." },
  eclectic: { id: "eclectic", name: "Corazón ecléctico", text: "Un poco de todo, a toda hora: tu forma de escuchar es solo tuya." },
};

/** Seis rasgos de 0 a 100, en el orden de `S.traits`. */
export type Traits = [number, number, number, number, number, number];

export interface Aura {
  /** Hasta cuatro matices (0-360) que mezclan el orbe. */
  hues: number[];
  name: string;
  words: [string, string, string];
}

export interface Derived {
  persona: Persona;
  traits: Traits;
  aura: Aura;
  cities: CityMatch[];
  /** Hora con más reproducciones. */
  peakHour: number;
  nature: "night" | "morning" | "afternoon" | "evening";
}

const clamp = (x: number) => Math.max(0, Math.min(100, x));
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function computeTraits(r: UnwrappedReport): Traits {
  const total = Math.max(1, r.total_plays);
  const night = (r.plays_by_hour.slice(0, 6).reduce((a, b) => a + b, 0) + r.plays_by_hour[22] + r.plays_by_hour[23]) / total;
  const top5 = r.top_tracks.slice(0, 5).reduce((a, t) => a + t.play_count, 0) / total;
  // Constancia: días con música sobre los días que van de la primera a la última reproducción.
  let span = 1;
  if (r.first_play && r.last_play) span = Math.max(1, Math.round((r.last_play.played_at - r.first_play.played_at) / 86400) + 1);
  const constancy = r.active_days / span;
  // Variedad: qué tan repartido está el tiempo entre géneros (entropía sobre los 6 principales + el resto).
  const gs = r.top_genres.map((g) => g.plays);
  const rest = Math.max(0, total - gs.reduce((a, b) => a + b, 0));
  const parts = [...gs, rest].filter((x) => x > 0);
  const sum = parts.reduce((a, b) => a + b, 0);
  const entropy = sum > 0 && parts.length > 1 ? -parts.reduce((a, x) => a + (x / sum) * Math.log(x / sum), 0) / Math.log(parts.length) : 0;
  const perDay = r.total_plays / Math.max(1, r.active_days);
  return [
    clamp((r.distinct_tracks / total) * 115),
    clamp(top5 * 230),
    clamp(night * 170),
    clamp(constancy * 100),
    gs.length ? clamp(entropy * 100) : 40,
    clamp((perDay / 14) * 100),
  ] as Traits;
}

export function pickPersona(r: UnwrappedReport): Persona {
  const total = Math.max(1, r.total_plays);
  const night = (r.plays_by_hour.slice(0, 5).reduce((a, b) => a + b, 0) + r.plays_by_hour[23]) / total;
  const morning = r.plays_by_hour.slice(5, 9).reduce((a, b) => a + b, 0) / total;
  const repeat = r.total_plays / Math.max(1, r.distinct_tracks);
  const topGenreShare = r.top_genres.length ? r.top_genres[0].plays / total : 0;
  if (repeat >= 4) return PERSONAS.loyal;
  if (r.distinct_tracks / total > 0.7 && r.total_plays >= 30) return PERSONAS.explorer;
  if (night >= 0.3) return PERSONAS.owl;
  if (morning >= 0.3) return PERSONAS.lark;
  if (r.longest_streak_days >= 14) return PERSONAS.marathon;
  if (topGenreShare >= 0.6) return PERSONAS.focus;
  if (r.top_genres.length >= 5 && topGenreShare < 0.35) return PERSONAS.chameleon;
  return PERSONAS.eclectic;
}

// --- matiz de una portada -----------------------------------------------------
const hueCache = new Map<string, number | null>();
/** Matiz dominante (0-360) de una portada, o `fallback` si no tiene color (o no se puede leer). */
export async function hueOf(coverPath: string | null | undefined, fallback: number): Promise<number> {
  if (!coverPath) return fallback;
  if (hueCache.has(coverPath)) return hueCache.get(coverPath) ?? fallback;
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.crossOrigin = "anonymous";
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("portada"));
      i.src = convertFileSrc(coverPath);
    });
    const c = document.createElement("canvas");
    c.width = c.height = 32;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0, 32, 32);
    const hsl = dominantHsl(ctx.getImageData(0, 0, 32, 32).data);
    const hue = hsl.s < 0.1 ? null : hsl.h;
    hueCache.set(coverPath, hue);
    return hue ?? fallback;
  } catch {
    hueCache.set(coverPath, null);
    return fallback;
  }
}

function auraOf(r: UnwrappedReport, traits: Traits, hues: number[], peakHour: number): Aura {
  // El matiz principal es el de las portadas que más sonaron (promedio circular ponderado por reproducciones).
  let sx = 0;
  let sy = 0;
  hues.forEach((h, i) => {
    const w = 1 / (i + 1);
    sx += Math.cos((h * Math.PI) / 180) * w;
    sy += Math.sin((h * Math.PI) / 180) * w;
  });
  const main = hues.length ? (Math.atan2(sy, sx) * 180) / Math.PI : 262;
  const hue = (main + 360) % 360;
  const stops = [0, 25, 45, 75, 130, 170, 195, 225, 255, 285, 320, 345];
  let ci = 0;
  let best = 999;
  stops.forEach((s, i) => {
    const d = Math.min(Math.abs(hue - s), 360 - Math.abs(hue - s));
    if (d < best) {
      best = d;
      ci = i;
    }
  });
  const part = peakHour < 6 || peakHour >= 22 ? 0 : peakHour < 12 ? 1 : peakHour < 18 ? 2 : 3;
  const W = S.auraWords;
  // Tres palabras: los rasgos más marcados.
  const cand: [number, string][] = [
    [traits[0], W.explorer],
    [traits[1], W.loyal],
    [traits[2], W.night],
    [traits[3], W.steady],
    [traits[4], W.varied],
    [traits[5], W.intense],
    [100 - traits[5], W.calm],
    [100 - traits[4], W.focused],
  ];
  const words = cand
    .sort((a, b) => b[0] - a[0])
    .slice(0, 3)
    .map((c) => c[1]) as [string, string, string];
  const base = hues.length ? hues : [hue];
  // Cuatro matices para el orbe: los de las portadas, completados con vecinos del principal.
  const mix = [...base];
  for (const off of [40, -40, 80]) if (mix.length < 4) mix.push((hue + off + 360) % 360);
  return { hues: mix.slice(0, 4), name: S.auraName(S.auraColors[ci], S.auraTimes[part]), words };
}

export async function derive(r: UnwrappedReport, origins: ArtistOrigin[] = []): Promise<Derived> {
  const peakHour = Math.max(0, r.plays_by_hour.indexOf(Math.max(...r.plays_by_hour)));
  const traits = computeTraits(r);
  const covers = r.top_tracks.slice(0, 5).map((t: TrackRow) => t.cover_cache_path);
  const found = await Promise.all(covers.map((c) => hueOf(c, -1)));
  const hues = found.filter((h) => h >= 0);
  const nature = peakHour < 6 || peakHour >= 22 ? "night" : peakHour < 12 ? "morning" : peakHour < 18 ? "afternoon" : "evening";
  return { persona: pickPersona(r), traits, aura: auraOf(r, traits, hues, peakHour), cities: computeCities(r, origins), peakHour, nature };
}

export const share = (part: number, total: number) => clamp01(part / Math.max(1, total));
