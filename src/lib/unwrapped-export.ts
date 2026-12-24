import { save } from "@tauri-apps/plugin-dialog";
import { writeFile, writeTextFile } from "@tauri-apps/plugin-fs";
import type { TrackRow, UnwrappedReport } from "./invoke";
import { coverImageSrc } from "./cover-src";
import type { Derived } from "../components/unwrapped/derived";
import { S } from "../components/unwrapped/strings";
import { currentLanguage, tr, t as tt } from "./i18n";

// Exportar el resumen del Unwrapped. Imágenes (PNG para historias y cuadrada) y
// PDF se dibujan en un <canvas>; Markdown, CSV, JSON y texto salen directo de los
// datos. Se guarda con el diálogo "Guardar como" del sistema. Nada sale de la
// computadora: no hay servidor de por medio.

export type ExportKind = "story" | "square" | "pdf" | "md" | "csv" | "json" | "copy";

const title = (t: TrackRow) => t.title ?? t.path.split(/[\\/]/).pop() ?? "";
const period = (r: UnwrappedReport) => (r.year === null ? S.allTime : String(r.year));
const x = (key: string, p?: Record<string, string | number>) => tt(`uw.x.${key}`, p);
const fileBase = (r: UnwrappedReport) => `Sonora-Unwrapped-${r.year ?? x("fileAll")}`;
const num = (n: number) => Math.round(n).toLocaleString(currentLanguage() === "es" ? "es-AR" : currentLanguage());

// --- texto ---------------------------------------------------------------------------
function summaryLines(r: UnwrappedReport, d: Derived): string[] {
  const peak = d.peakHour;
  const lines = [
    `Sonora Unwrapped · ${period(r)}`,
    "",
    `${num(r.total_listening_secs / 60)} ${S.minutes} · ${num(r.total_plays)} ${S.plays} · ${num(r.distinct_tracks)} ${S.distinctTracks} · ${num(r.active_days)} ${S.activeDays}`,
    "",
    `${x("persona")}: ${d.persona.name}`,
    `${x("aura")}: ${d.aura.name} (${d.aura.words.join(", ")})`,
    `${x("hour")}: ${x("hourAt", { h: peak })}`,
  ];
  if (d.cities.length) lines.push(`${x("cities")}: ${d.cities.map((c) => tr(c.city.name)).join(", ")}`);
  lines.push("", `${x("songs")}:`);
  r.top_tracks.slice(0, 5).forEach((t, i) => lines.push(`  ${i + 1}. ${title(t)} — ${t.artist ?? "?"} (${t.play_count}×)`));
  lines.push("", `${x("artists")}:`);
  r.top_artists.slice(0, 5).forEach((a, i) => lines.push(`  ${i + 1}. ${a.name} (${a.plays}×)`));
  if (r.top_genres.length) lines.push("", `${x("genre")}: ${r.top_genres[0].name}`);
  lines.push("", S.summaryBy);
  return lines;
}

function markdown(r: UnwrappedReport, d: Derived): string {
  const out: string[] = [`# Sonora Unwrapped · ${period(r)}`, ""];
  out.push(`**${num(r.total_listening_secs / 60)}** ${S.minutes} · **${num(r.total_plays)}** ${S.plays} · **${num(r.distinct_tracks)}** ${S.distinctTracks} · **${num(r.active_days)}** ${S.activeDays}`, "");
  out.push(`- **${x("persona")}:** ${d.persona.name} — ${d.persona.text}`);
  out.push(`- **${x("aura")}:** ${d.aura.name} (${d.aura.words.join(", ")})`);
  out.push(`- **${x("hour")}:** ${x("hourAt", { h: d.peakHour })}`);
  if (r.longest_streak_days > 1) out.push(`- **${x("streak")}:** ${x("streakDays", { count: r.longest_streak_days })}`);
  if (d.cities.length) out.push(`- **${x("cities")}:** ${d.cities.map((c) => `${tr(c.city.name)} (${tr(c.city.country)})`).join(", ")}`);
  out.push("", `## ${x("traits")}`, "");
  d.traits.forEach((v, i) => out.push(`- ${S.traits[i]}: ${Math.round(v)}/100`));
  out.push("", `## ${x("songs")}`, "");
  r.top_tracks.forEach((t, i) => out.push(`${i + 1}. **${title(t)}** — ${t.artist ?? "?"} · ${t.play_count}×`));
  out.push("", `## ${x("artists")}`, "");
  r.top_artists.forEach((a, i) => out.push(`${i + 1}. **${a.name}** · ${a.plays}×`));
  out.push("", `## ${x("albums")}`, "");
  r.top_albums.forEach((a, i) => out.push(`${i + 1}. **${a.album}**${a.artist ? ` — ${a.artist}` : ""} · ${a.plays}×`));
  out.push("", `## ${x("genres")}`, "");
  r.top_genres.forEach((g, i) => out.push(`${i + 1}. ${g.name} · ${g.plays}×`));
  out.push("", "---", `*${S.summaryBy}*`, "");
  return out.join("\n");
}

const csvCell = (v: string | number | null | undefined) => {
  const s = String(v ?? "");
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function csv(r: UnwrappedReport): string {
  const [hType, hPos, hName, hArtist, hPlays] = x("csvHeaders").split("|");
  const [kSong, kArtist, kAlbum, kGenre, kHour, kWeekday, kMonth] = x("csvTypes").split("|");
  const rows: (string | number | null)[][] = [[hType, hPos, hName, hArtist, hPlays]];
  r.top_tracks.forEach((t, i) => rows.push([kSong, i + 1, title(t), t.artist, t.play_count]));
  r.top_artists.forEach((a, i) => rows.push([kArtist, i + 1, a.name, "", a.plays]));
  r.top_albums.forEach((a, i) => rows.push([kAlbum, i + 1, a.album, a.artist, a.plays]));
  r.top_genres.forEach((g, i) => rows.push([kGenre, i + 1, g.name, "", g.plays]));
  r.plays_by_hour.forEach((n, h) => rows.push([kHour, h, `${h}:00`, "", n]));
  r.plays_by_weekday.forEach((n, w) => rows.push([kWeekday, w + 1, S.weekdays[w], "", n]));
  r.plays_by_month.forEach((n, m) => rows.push([kMonth, m + 1, S.months[m], "", n]));
  // El BOM al principio hace que Excel entienda los acentos.
  return "﻿" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

function json(r: UnwrappedReport, d: Derived): string {
  const t = (x: TrackRow) => ({ title: title(x), artist: x.artist, album: x.album, plays: x.play_count });
  return JSON.stringify(
    {
      app: "Sonora",
      period: r.year ?? "all",
      summary: {
        minutes: Math.round(r.total_listening_secs / 60),
        plays: r.total_plays,
        distinct_tracks: r.distinct_tracks,
        distinct_artists: r.distinct_artists,
        active_days: r.active_days,
        longest_streak_days: r.longest_streak_days,
        new_artists: r.new_artists,
      },
      persona: d.persona.name,
      traits: Object.fromEntries(S.traits.map((n, i) => [n, Math.round(d.traits[i])])),
      aura: { name: d.aura.name, words: d.aura.words, hues: d.aura.hues },
      cities: d.cities.map((c) => ({ city: tr(c.city.name), country: tr(c.city.country), artists: c.artists, genres: c.genres })),
      top_tracks: r.top_tracks.map(t),
      top_artists: r.top_artists.map((a) => ({ name: a.name, plays: a.plays, minutes: Math.round(a.listening_secs / 60) })),
      top_albums: r.top_albums.map((a) => ({ album: a.album, artist: a.artist, plays: a.plays })),
      top_genres: r.top_genres.map((g) => ({ name: g.name, plays: g.plays })),
      decades: r.decades.map(([decade, plays]) => ({ decade, plays })),
      plays_by_hour: r.plays_by_hour,
      plays_by_weekday: r.plays_by_weekday,
      plays_by_month: r.plays_by_month,
    },
    null,
    2
  );
}

// --- imagen -------------------------------------------------------------------------------
function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const i = new Image();
    i.crossOrigin = "anonymous";
    i.onload = () => resolve(i);
    i.onerror = () => resolve(null);
    i.src = src;
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fit(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
  return t + "…";
}

async function renderCanvas(r: UnwrappedReport, d: Derived, W: number, H: number, withCovers: boolean): Promise<HTMLCanvasElement> {
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  const story = H > W * 1.3;
  const hue = d.aura.hues[0] ?? 262;
  const font = getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
  const display = getComputedStyle(document.documentElement).getPropertyValue("--font-display").trim() || font;

  // fondo
  ctx.fillStyle = `hsl(${hue} 45% 7%)`;
  ctx.fillRect(0, 0, W, H);
  const glows: [number, number, number, number][] = [
    [0.15, 0.1, 0.8, d.aura.hues[0] ?? hue],
    [0.9, 0.35, 0.7, d.aura.hues[1] ?? hue + 40],
    [0.2, 0.85, 0.8, d.aura.hues[2] ?? hue - 40],
    [0.85, 0.95, 0.6, d.aura.hues[3] ?? hue + 80],
  ];
  ctx.globalCompositeOperation = "lighter";
  for (const [gx, gy, gr, gh] of glows) {
    const g = ctx.createRadialGradient(W * gx, H * gy, 0, W * gx, H * gy, Math.max(W, H) * gr * 0.7);
    g.addColorStop(0, `hsla(${gh} 80% 46% / .5)`);
    g.addColorStop(1, `hsla(${gh} 80% 46% / 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.globalCompositeOperation = "source-over";

  const pad = Math.round(W * 0.075);
  const accent = `hsl(${hue} 92% 74%)`;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "rgba(255,255,255,.85)";
  ctx.font = `700 ${Math.round(W * 0.028)}px ${font}`;
  ctx.letterSpacing = `${Math.round(W * 0.008)}px`;
  ctx.fillText("SONORA UNWRAPPED", pad, pad + W * 0.02);
  ctx.letterSpacing = "0px";

  // año (a la izquierda) y portada de la canción del año (a la derecha)
  const top = r.top_tracks[0];
  const coverSize = Math.round(W * (story ? 0.32 : 0.2));
  const cx = W - pad - coverSize;
  const cy = Math.round(pad * (story ? 0.9 : 0.75));
  const yearBase = pad + W * (story ? 0.28 : 0.19);
  ctx.fillStyle = "#fff";
  ctx.font = `800 ${Math.round(W * (story ? 0.2 : 0.17))}px ${display}`;
  ctx.fillText(period(r), pad - 4, yearBase);
  const img = withCovers && top ? await loadImage(coverImageSrc(top)) : null;
  if (top) {
    ctx.save();
    roundRect(ctx, cx, cy, coverSize, coverSize, coverSize * 0.1);
    ctx.shadowColor = "rgba(0,0,0,.5)";
    ctx.shadowBlur = 40;
    ctx.fillStyle = "rgba(255,255,255,.1)";
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.clip();
    if (img) ctx.drawImage(img, cx, cy, coverSize, coverSize);
    ctx.restore();
  }

  // canción del año
  let y = Math.max(yearBase, cy + coverSize) + W * (story ? 0.085 : 0.075);
  if (top) {
    ctx.fillStyle = accent;
    ctx.font = `700 ${Math.round(W * 0.024)}px ${font}`;
    ctx.fillText(S.songKicker.toUpperCase(), pad, y);
    ctx.fillStyle = "#fff";
    ctx.font = `700 ${Math.round(W * 0.052)}px ${display}`;
    ctx.fillText(fit(ctx, title(top), W - pad * 2), pad, y + W * 0.07);
    ctx.fillStyle = "rgba(255,255,255,.75)";
    ctx.font = `500 ${Math.round(W * 0.034)}px ${font}`;
    ctx.fillText(fit(ctx, `${top.artist ?? ""} · ${top.play_count}×`, W - pad * 2), pad, y + W * 0.12);
    y += W * 0.23;
  }

  // números grandes
  const stat = (x: number, big: string, small: string) => {
    ctx.fillStyle = "#fff";
    ctx.font = `800 ${Math.round(W * 0.075)}px ${display}`;
    ctx.fillText(big, x, y);
    ctx.fillStyle = "rgba(255,255,255,.65)";
    ctx.font = `500 ${Math.round(W * 0.026)}px ${font}`;
    ctx.fillText(small, x, y + W * 0.045);
  };
  const colW = (W - pad * 2) / 3;
  stat(pad, num(r.total_listening_secs / 60), S.minutes);
  stat(pad + colW, num(r.total_plays), S.plays);
  stat(pad + colW * 2, num(r.active_days), S.activeDays);
  y += W * 0.15;

  // listas (cuantas filas entren sin pisar el pie)
  const footerTop = H - pad * 0.7 - W * 0.06;
  const rowH = W * 0.062;
  const n = Math.max(2, Math.min(5, Math.floor((footerTop - y - W * 0.07 - (story ? W * 0.4 : 0)) / rowH)));
  const list = (x: number, w: number, heading: string, items: string[]) => {
    ctx.fillStyle = accent;
    ctx.font = `700 ${Math.round(W * 0.024)}px ${font}`;
    ctx.fillText(heading.toUpperCase(), x, y);
    items.forEach((it, i) => {
      ctx.fillStyle = "rgba(255,255,255,.5)";
      ctx.font = `800 ${Math.round(W * 0.034)}px ${display}`;
      ctx.fillText(String(i + 1), x, y + W * 0.065 + i * rowH);
      ctx.fillStyle = "#fff";
      ctx.font = `600 ${Math.round(W * 0.033)}px ${font}`;
      ctx.fillText(fit(ctx, it, w - W * 0.06), x + W * 0.05, y + W * 0.065 + i * rowH);
    });
  };
  const half = (W - pad * 2 - W * 0.04) / 2;
  list(pad, half, S.songsKicker, r.top_tracks.slice(0, n).map(title));
  list(pad + half + W * 0.04, half, S.artistsKicker, r.top_artists.slice(0, n).map((a) => a.name));
  y += W * 0.065 + n * rowH + W * 0.03;

  // personalidad / aura / ciudad
  const chips: [string, string][] = [
    [S.personaKicker, d.persona.name],
    [S.auraKicker, d.aura.name],
  ];
  if (r.top_genres[0]) chips.push([S.genreKicker, r.top_genres[0].name]);
  if (story && d.cities[0]) chips.push([S.citiesKicker, tr(d.cities[0].city.name)]);
  const chipH = W * 0.105;
  const maxChips = Math.max(0, Math.floor((footerTop - y) / (chipH + W * 0.02)));
  chips.slice(0, maxChips).forEach(([label, value]) => {
    ctx.save();
    roundRect(ctx, pad, y, W - pad * 2, chipH, W * 0.025);
    ctx.fillStyle = "rgba(255,255,255,.09)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.18)";
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = accent;
    ctx.font = `700 ${Math.round(W * 0.02)}px ${font}`;
    ctx.fillText(label.toUpperCase(), pad + W * 0.03, y + chipH * 0.38);
    ctx.fillStyle = "#fff";
    ctx.font = `700 ${Math.round(W * 0.04)}px ${display}`;
    ctx.fillText(fit(ctx, value, W - pad * 2 - W * 0.06), pad + W * 0.03, y + chipH * 0.8);
    y += chipH + W * 0.02;
  });

  // pie
  ctx.fillStyle = "rgba(255,255,255,.8)";
  ctx.font = `700 ${Math.round(W * 0.034)}px ${display}`;
  const brand = "Sonora.";
  ctx.fillText(brand, W - pad - ctx.measureText(brand).width, H - pad * 0.7);
  ctx.fillStyle = "rgba(255,255,255,.45)";
  ctx.font = `500 ${Math.round(W * 0.022)}px ${font}`;
  ctx.fillText(S.summaryBy, pad, H - pad * 0.7);
  return cv;
}

async function canvasBlob(cv: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => cv.toBlob((b) => (b ? resolve(b) : reject(new Error("sin imagen"))), type, quality));
}

/** Dibuja el póster; si las portadas "ensucian" el lienzo (no se pueden exportar), lo repite sin ellas. */
async function poster(r: UnwrappedReport, d: Derived, W: number, H: number, type: string, quality?: number): Promise<Blob> {
  const cv = await renderCanvas(r, d, W, H, true);
  try {
    return await canvasBlob(cv, type, quality);
  } catch {
    return canvasBlob(await renderCanvas(r, d, W, H, false), type, quality);
  }
}

// --- PDF: una página con la imagen (JPEG) ---------------------------------------------------
function pdfWithJpeg(jpeg: Uint8Array, wPx: number, hPx: number): Uint8Array {
  const enc = new TextEncoder();
  const wPt = Math.round(wPx * 0.5);
  const hPt = Math.round(hPx * 0.5);
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Uint8Array | string) => {
    const u = typeof b === "string" ? enc.encode(b) : b;
    parts.push(u);
    len += u.length;
  };
  const obj = (n: number, body: string | Uint8Array[]) => {
    offsets[n] = len;
    push(`${n} 0 obj\n`);
    if (typeof body === "string") push(body);
    else body.forEach(push);
    push("\nendobj\n");
  };
  push("%PDF-1.4\n%âãÏÓ\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  obj(4, [
    enc.encode(`<< /Type /XObject /Subtype /Image /Width ${wPx} /Height ${hPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),
    jpeg,
    enc.encode("\nendstream"),
  ]);
  const content = `q ${wPt} 0 0 ${hPt} 0 0 cm /Im0 Do Q`;
  obj(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  const xref = len;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => String(offsets[n]).padStart(10, "0") + " 00000 n \n").join("")}`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// --- guardar -------------------------------------------------------------------------------------
const filters = (): Record<Exclude<ExportKind, "copy">, { name: string; ext: string }> => ({
  story: { name: x("filterPng"), ext: "png" },
  square: { name: x("filterPng"), ext: "png" },
  pdf: { name: x("filterPdf"), ext: "pdf" },
  md: { name: "Markdown", ext: "md" },
  csv: { name: x("filterCsv"), ext: "csv" },
  json: { name: "JSON", ext: "json" },
});

/** El contenido de un archivo exportado (texto o bytes), sin guardarlo. */
export async function buildExport(kind: Exclude<ExportKind, "copy">, r: UnwrappedReport, d: Derived): Promise<string | Uint8Array> {
  if (kind === "md") return markdown(r, d);
  if (kind === "csv") return csv(r);
  if (kind === "json") return json(r, d);
  const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
  if (kind === "story") return bytes(await poster(r, d, 1080, 1920, "image/png"));
  if (kind === "square") return bytes(await poster(r, d, 1080, 1080, "image/png"));
  return pdfWithJpeg(await bytes(await poster(r, d, 1080, 1920, "image/jpeg", 0.93)), 1080, 1920);
}

/** Exporta el resumen. Devuelve a dónde se guardó, `"clipboard"` si se copió, o `null` si se canceló. */
export async function exportSummary(kind: ExportKind, r: UnwrappedReport, d: Derived): Promise<string | null> {
  if (kind === "copy") {
    await navigator.clipboard.writeText(summaryLines(r, d).join("\n"));
    return "clipboard";
  }
  const f = filters()[kind];
  const suffix = kind === "story" ? `-${x("fileStory")}` : kind === "square" ? `-${x("fileSquare")}` : "";
  const path = await save({ defaultPath: `${fileBase(r)}${suffix}.${f.ext}`, filters: [{ name: f.name, extensions: [f.ext] }] });
  if (!path) return null;
  const content = await buildExport(kind, r, d);
  if (typeof content === "string") await writeTextFile(path, content);
  else await writeFile(path, content);
  return path;
}
