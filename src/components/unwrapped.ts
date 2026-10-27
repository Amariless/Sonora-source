import "../styles/unwrapped.css";
import { animate } from "motion";
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, type TrackRow, type UnwrappedReport, type UnwrappedYear } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
import { coverImageSrc } from "../lib/cover-src";
import { icon } from "../lib/icons";
import { dominantHsl } from "../lib/cover-palette";
import { speedFactor } from "../lib/motion";

// "Sonora Unwrapped": el resumen de escucha como una experiencia a pantalla
// completa, en diapositivas que avanzan solas (como las historias de una red
// social). Cada diapositiva tiene su propio color, que sale de la portada de lo
// que cuenta (la canción, el artista…) y tiñe un fondo animado.
//
// Teclado: ← → para moverse, espacio para pausar el avance automático, Esc para
// salir (con la experiencia abierta, el teclado no llega al resto de la app).
// Los datos salen de `get_unwrapped_report` (Rust, `unwrapped.rs`).
//
// Todos los textos visibles están juntos en `S`, para traducirlos de una vez.

const S = {
  title: "Sonora Unwrapped",
  close: "Cerrar",
  pause: "Pausar",
  resume: "Seguir",
  prev: "Anterior",
  next: "Siguiente",
  hint: "← → para moverte · espacio para pausar · Esc para salir",
  allTime: "Todo",
  loading: "Calculando tu resumen…",
  introKicker: "Sonora Unwrapped",
  introYear: (y: number | null) => (y === null ? "Todo" : String(y)),
  introLead: (y: number | null) => (y === null ? "tu historia musical" : "en Sonora"),
  introGo: "Empezar",
  introSince: "Contado desde que Sonora guarda cuándo suena cada canción.",
  emptyTitle: (y: number | null) => (y === null ? "Todavía no hay nada que contar" : `Sin reproducciones en ${y}`),
  emptyBody: "Cuando escuches música en Sonora, acá va a aparecer tu resumen.",
  timeKicker: "Este tiempo escuchaste",
  minutes: "minutos",
  timeDays: (d: number) => `${d.toFixed(1).replace(".", ",")} días de música sin parar`,
  timeHours: (h: number) => `${h.toFixed(1).replace(".", ",")} horas de música sin parar`,
  timeAlbums: (n: number) => `unos ${n.toLocaleString("es-AR")} álbumes enteros`,
  plays: "reproducciones",
  distinctTracks: "canciones distintas",
  activeDays: "días con música",
  songKicker: "Tu canción",
  songPlays: (n: number) => `sonó ${n.toLocaleString("es-AR")} ${n === 1 ? "vez" : "veces"}`,
  bingeLine: (n: number, date: string) => `Un ${date} la pusiste ${n} veces en el mismo día`,
  songsKicker: "Tu top de canciones",
  artistKicker: "Tu artista",
  artistLine: (plays: number, minutes: number) =>
    `${plays.toLocaleString("es-AR")} reproducciones · ${minutes.toLocaleString("es-AR")} minutos`,
  artistsKicker: "Tus artistas",
  genreKicker: "Tu género",
  genreShare: (pct: number) => `${pct} % de lo que escuchaste`,
  albumsKicker: "Tus álbumes",
  clockKicker: "Tu hora",
  clockLine: (h: string) => `Sonás más fuerte a las ${h}`,
  calendarKicker: "Tu calendario",
  bestMonth: "Tu mes",
  bestWeekday: "Tu día",
  bestDay: "Tu día más intenso",
  streak: "Tu racha",
  streakDays: (n: number) => `${n} ${n === 1 ? "día" : "días"} seguidos`,
  dayPlays: (n: number) => `${n} canciones`,
  discoverKicker: "Descubrimientos",
  newArtists: (n: number) => (n === 1 ? "artista nuevo" : "artistas nuevos"),
  newArtistsSub: "que antes no habías escuchado",
  discoverLead: "Tu año, de punta a punta",
  firstSong: "Empezaste con",
  lastSong: "Lo último que sonó",
  personaKicker: "Tu forma de escuchar",
  summaryKicker: "Tu resumen",
  summaryBy: "Hecho en Sonora",
  replay: "Verlo de nuevo",
  months: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
  monthsShort: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  weekdays: ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"],
};

type Persona = { name: string; text: string; emoji: string };
const PERSONAS: Record<string, Persona> = {
  explorer: { name: "Colibrí curioso", emoji: "🐦", text: "Casi nunca repetís: vas de flor en flor, siempre detrás de algo que todavía no conocés." },
  loyal: { name: "Ancla fiel", emoji: "⚓", text: "Cuando algo te enamora, lo escuchás hasta aprenderlo de memoria. Tus favoritas lo saben." },
  owl: { name: "Búho nocturno", emoji: "🦉", text: "La música se pone buena cuando el resto del mundo duerme." },
  lark: { name: "Alondra madrugadora", emoji: "🌅", text: "Arrancás el día con música, antes de que nadie más haya dicho una palabra." },
  marathon: { name: "Maratón sin pausa", emoji: "🔥", text: "Tu música no tiene días libres: la constancia es tu estilo." },
  chameleon: { name: "Camaleón", emoji: "🦎", text: "Pasás de un género a otro sin pestañear. Tu biblioteca no tiene fronteras." },
  focus: { name: "Fiel a un género", emoji: "🎯", text: "Sabés lo que te gusta y vas directo ahí, sin vueltas." },
  eclectic: { name: "Corazón ecléctico", emoji: "✨", text: "Un poco de todo, a toda hora: tu forma de escuchar es solo tuya." },
};

function pickPersona(r: UnwrappedReport): Persona {
  const total = Math.max(1, r.total_plays);
  const night = (r.plays_by_hour.slice(0, 5).reduce((a, b) => a + b, 0) + r.plays_by_hour[23]) / total;
  const morning = r.plays_by_hour.slice(5, 9).reduce((a, b) => a + b, 0) / total;
  const repeat = r.total_plays / Math.max(1, r.distinct_tracks);
  const topGenreShare = r.top_genres.length ? r.top_genres[0][1] / total : 0;
  if (repeat >= 4) return PERSONAS.loyal;
  if (r.distinct_tracks / total > 0.7 && r.total_plays >= 30) return PERSONAS.explorer;
  if (night >= 0.3) return PERSONAS.owl;
  if (morning >= 0.3) return PERSONAS.lark;
  if (r.longest_streak_days >= 14) return PERSONAS.marathon;
  if (topGenreShare >= 0.6) return PERSONAS.focus;
  if (r.top_genres.length >= 5 && topGenreShare < 0.35) return PERSONAS.chameleon;
  return PERSONAS.eclectic;
}

const fmtInt = (n: number) => Math.round(n).toLocaleString("es-AR");
const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "a. m." : "p. m."}`;
const dateLabel = (iso: string) => {
  const [, m, d] = iso.split("-").map(Number);
  return `${d} de ${S.months[m - 1]}`;
};
const trackTitle = (t: TrackRow) => t.title ?? t.path.split(/[\\/]/).pop() ?? "";
const thumb = (path: string | null | undefined) => (path ? convertFileSrc(path) : "");

// --- color de portada -------------------------------------------------------
const hueCache = new Map<string, number | null>();
async function hueOf(coverPath: string | null | undefined, fallback: number): Promise<number> {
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

// --- animaciones ------------------------------------------------------------
const EASE = [0.2, 0.8, 0.2, 1] as const;

function rise(els: Element[], delay = 0, step = 0.07, y = 22) {
  const k = speedFactor();
  els.forEach((e) => ((e as HTMLElement).style.opacity = "0"));
  if (k === 0) {
    els.forEach((e) => ((e as HTMLElement).style.opacity = ""));
    return;
  }
  els.forEach((e, i) => {
    animate(e, { opacity: [0, 1], y: [y, 0] }, { duration: 0.7 * k, delay: (delay + i * step) * k, ease: EASE }).finished.then(() => {
      (e as HTMLElement).style.opacity = "";
      (e as HTMLElement).style.transform = "";
    });
  });
}

/** Parte un texto en letras que entran una por una (desenfoque → nítido). */
function typeIn(el: HTMLElement, delay = 0, step = 0.035) {
  const text = el.textContent ?? "";
  el.setAttribute("aria-label", text);
  el.innerHTML = [...text].map((ch) => `<span class="uw-ch" aria-hidden="true">${ch === " " ? "&nbsp;" : escapeHtml(ch)}</span>`).join("");
  const k = speedFactor();
  const chars = [...el.querySelectorAll<HTMLElement>(".uw-ch")];
  if (k === 0) return;
  chars.forEach((c, i) => {
    c.style.opacity = "0";
    animate(c, { opacity: [0, 1], y: [40, 0], filter: ["blur(12px)", "blur(0px)"] }, { duration: 0.8 * k, delay: (delay + i * step) * k, ease: EASE }).finished.then(() => {
      c.style.opacity = "";
      c.style.transform = "";
      c.style.filter = "";
    });
  });
}

function countUp(el: HTMLElement, to: number, seconds = 1.8, delay = 0.2, format: (n: number) => string = fmtInt) {
  const k = speedFactor();
  el.textContent = format(k === 0 ? to : 0);
  if (k === 0) return;
  animate(0, to, { duration: seconds * k, delay: delay * k, ease: [0.16, 1, 0.3, 1], onUpdate: (v) => (el.textContent = format(v)) });
}

function grow(els: Element[], delay = 0, step = 0.05, axis: "x" | "y" = "x") {
  const k = speedFactor();
  if (k === 0) return;
  els.forEach((e, i) => {
    const el = e as HTMLElement;
    el.style.transformOrigin = axis === "x" ? "0 50%" : "50% 100%";
    animate(el, axis === "x" ? { scaleX: [0, 1] } : { scaleY: [0, 1] }, { duration: 0.9 * k, delay: (delay + i * step) * k, ease: EASE }).finished.then(() => {
      el.style.transform = "";
    });
  });
}

// --- diapositivas -----------------------------------------------------------
interface Built {
  el: HTMLElement;
  /** Se llama cuando la diapositiva ya está en pantalla: arranca sus animaciones. */
  run: () => void;
}
interface Slide {
  id: string;
  /** Matiz (0-360) del fondo; se refina con el color de la portada si hay una. */
  hue: number;
  cover?: string | null;
  /** ms antes de pasar a la siguiente. */
  duration: number;
  build: () => Built;
}

function el(html: string, className = ""): HTMLElement {
  const d = document.createElement("div");
  d.className = `uw-slide ${className}`.trim();
  d.innerHTML = html;
  return d;
}

function buildSlides(r: UnwrappedReport, years: UnwrappedYear[], reload: (year: number | null) => void): Slide[] {
  const slides: Slide[] = [];
  const total = Math.max(1, r.total_plays);
  const period = r.year === null ? S.allTime : String(r.year);

  const chips = () => {
    const list = years.filter((y) => y.plays > 0);
    if (list.length === 0) return "";
    const items = [
      ...list.map((y) => `<button class="uw-chip${r.year === y.year ? " is-active" : ""}" data-year="${y.year}">${y.year}</button>`),
      `<button class="uw-chip${r.year === null ? " is-active" : ""}" data-year="all">${S.allTime}</button>`,
    ];
    return `<div class="uw-chips" data-rise>${items.join("")}</div>`;
  };
  const wireChips = (root: HTMLElement) =>
    root.querySelectorAll<HTMLButtonElement>(".uw-chip").forEach((b) =>
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        reload(b.dataset.year === "all" ? null : Number(b.dataset.year));
      })
    );

  // 0. Portada del resumen
  slides.push({
    id: "intro",
    hue: 262,
    duration: 6500,
    build: () => {
      const root = el(
        `<div class="uw-kicker" data-rise>${S.introKicker}</div>
         <h1 class="uw-giant" data-type>${escapeHtml(S.introYear(r.year))}</h1>
         <div class="uw-lead" data-rise>${S.introLead(r.year)}</div>
         ${r.year === null ? `<div class="uw-note" data-rise>${S.introSince}</div>` : ""}
         ${chips()}`,
        "uw-slide--center"
      );
      wireChips(root);
      return {
        el: root,
        run: () => {
          rise([...root.querySelectorAll<HTMLElement>(".uw-kicker")], 0);
          typeIn(root.querySelector<HTMLElement>("[data-type]")!, 0.15, 0.07);
          rise([...root.querySelectorAll<HTMLElement>(".uw-lead, .uw-note, .uw-chips")], 0.7, 0.12);
        },
      };
    },
  });

  // 1. Tiempo total
  const secs = r.total_listening_secs;
  const days = secs / 86400;
  slides.push({
    id: "time",
    hue: 330,
    duration: 7500,
    build: () => {
      const root = el(
        `<div class="uw-kicker" data-rise>${S.timeKicker}</div>
         <div class="uw-giant uw-giant--num"><span data-count>0</span></div>
         <div class="uw-lead" data-rise>${S.minutes}</div>
         <div class="uw-note" data-rise>${days >= 1 ? S.timeDays(days) : S.timeHours(secs / 3600)} · ${S.timeAlbums(Math.max(1, Math.round(secs / 2700)))}</div>
         <div class="uw-stats" data-rise>
           <div><b>${fmtInt(r.total_plays)}</b><span>${S.plays}</span></div>
           <div><b>${fmtInt(r.distinct_tracks)}</b><span>${S.distinctTracks}</span></div>
           <div><b>${fmtInt(r.active_days)}</b><span>${S.activeDays}</span></div>
         </div>`,
        "uw-slide--center"
      );
      return {
        el: root,
        run: () => {
          rise([...root.querySelectorAll<HTMLElement>(".uw-kicker")], 0);
          countUp(root.querySelector<HTMLElement>("[data-count]")!, Math.round(secs / 60), 2.2, 0.25);
          rise([...root.querySelectorAll<HTMLElement>(".uw-lead, .uw-note, .uw-stats")], 1.2, 0.18);
        },
      };
    },
  });

  // 2. Canción del año
  const top = r.top_tracks[0];
  if (top) {
    slides.push({
      id: "song",
      hue: 20,
      cover: top.cover_cache_path,
      duration: 7500,
      build: () => {
        const src = coverImageSrc(top);
        const root = el(
          `<div class="uw-split">
             <div class="uw-coverwrap" data-rise>
               ${src ? `<img class="uw-cover uw-cover--xl" src="${src}" alt="" />` : `<div class="uw-cover uw-cover--xl uw-cover--empty">${icon("music", 64)}</div>`}
               <div class="uw-coverglow"></div>
             </div>
             <div class="uw-col">
               <div class="uw-kicker" data-rise>${S.songKicker}</div>
               <h2 class="uw-title" data-rise>${escapeHtml(trackTitle(top))}</h2>
               <div class="uw-sub" data-rise>${escapeHtml(top.artist ?? "")}</div>
               <div class="uw-big" data-rise><span data-count>0</span><small>${top.play_count === 1 ? "vez" : "veces"}</small></div>
               ${r.binge && r.binge.track.id === top.id ? `<div class="uw-note" data-rise>${S.bingeLine(r.binge.plays, dateLabel(r.binge.date))}</div>` : ""}
             </div>
           </div>`
        );
        return {
          el: root,
          run: () => {
            rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.14, 26);
            countUp(root.querySelector<HTMLElement>("[data-count]")!, top.play_count, 1.4, 0.7);
            const cov = root.querySelector<HTMLElement>(".uw-cover");
            if (cov && speedFactor() > 0) animate(cov, { scale: [0.86, 1], rotate: [-4, 0] }, { duration: 1.1 * speedFactor(), ease: EASE });
          },
        };
      },
    });
  }

  // 3. Top de canciones
  if (r.top_tracks.length > 1) {
    const list = r.top_tracks.slice(0, 5);
    const max = list[0].play_count;
    slides.push({
      id: "songs",
      hue: 200,
      cover: list[1]?.cover_cache_path ?? list[0].cover_cache_path,
      duration: 8000,
      build: () => {
        const root = el(
          `<div class="uw-kicker" data-rise>${S.songsKicker}</div>
           <div class="uw-rows">${list
             .map((t, i) => {
               const src = coverImageSrc(t);
               return `<div class="uw-row" data-rise>
                 <span class="uw-rank">${i + 1}</span>
                 ${src ? `<img class="uw-cover uw-cover--sm" src="${src}" alt="" />` : `<div class="uw-cover uw-cover--sm uw-cover--empty">${icon("music", 22)}</div>`}
                 <span class="uw-rowtext"><b>${escapeHtml(trackTitle(t))}</b><i>${escapeHtml(t.artist ?? "")}</i>
                   <span class="uw-bar"><span class="uw-bar__fill" style="width:${Math.max(6, (t.play_count / max) * 100)}%"></span></span>
                 </span>
                 <span class="uw-count">${fmtInt(t.play_count)}×</span>
               </div>`;
             })
             .join("")}</div>`
        );
        return {
          el: root,
          run: () => {
            rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.12, 30);
            grow([...root.querySelectorAll(".uw-bar__fill")], 0.5, 0.12);
          },
        };
      },
    });
  }

  // 4. Artista del año
  const artist = r.top_artists[0];
  if (artist) {
    slides.push({
      id: "artist",
      hue: 290,
      cover: artist.cover_cache_path,
      duration: 7000,
      build: () => {
        const src = thumb(artist.cover_cache_path);
        const root = el(
          `<div class="uw-split uw-split--reverse">
             <div class="uw-col">
               <div class="uw-kicker" data-rise>${S.artistKicker}</div>
               <h2 class="uw-title uw-title--xl" data-rise>${escapeHtml(artist.name)}</h2>
               <div class="uw-sub" data-rise>${S.artistLine(artist.plays, Math.round(artist.listening_secs / 60))}</div>
               <div class="uw-share" data-rise><span style="width:${Math.max(4, Math.round((artist.plays / total) * 100))}%"></span></div>
               <div class="uw-note" data-rise>${Math.round((artist.plays / total) * 100)} % de todo lo que escuchaste</div>
             </div>
             <div class="uw-coverwrap uw-coverwrap--round" data-rise>
               ${src ? `<img class="uw-cover uw-cover--xl uw-cover--round" src="${src}" alt="" />` : `<div class="uw-cover uw-cover--xl uw-cover--round uw-cover--empty">${icon("music", 64)}</div>`}
               <div class="uw-coverglow"></div>
             </div>
           </div>`
        );
        return {
          el: root,
          run: () => {
            rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.14, 26);
            grow([...root.querySelectorAll(".uw-share span")], 0.8, 0);
          },
        };
      },
    });
  }

  // 5. Top artistas
  if (r.top_artists.length > 1) {
    const list = r.top_artists.slice(0, 5);
    const max = list[0].plays;
    slides.push({
      id: "artists",
      hue: 160,
      cover: list[1]?.cover_cache_path ?? null,
      duration: 7500,
      build: () => {
        const root = el(
          `<div class="uw-kicker" data-rise>${S.artistsKicker}</div>
           <div class="uw-rows">${list
             .map((a, i) => {
               const src = thumb(a.cover_cache_path);
               return `<div class="uw-row" data-rise>
                 <span class="uw-rank">${i + 1}</span>
                 ${src ? `<img class="uw-cover uw-cover--sm uw-cover--round" src="${src}" alt="" />` : `<div class="uw-cover uw-cover--sm uw-cover--round uw-cover--empty">${icon("music", 22)}</div>`}
                 <span class="uw-rowtext"><b>${escapeHtml(a.name)}</b>
                   <span class="uw-bar"><span class="uw-bar__fill" style="width:${Math.max(6, (a.plays / max) * 100)}%"></span></span>
                 </span>
                 <span class="uw-count">${fmtInt(a.plays)}×</span>
               </div>`;
             })
             .join("")}</div>`
        );
        return {
          el: root,
          run: () => {
            rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.12, 30);
            grow([...root.querySelectorAll(".uw-bar__fill")], 0.5, 0.12);
          },
        };
      },
    });
  }

  // 6. Géneros
  if (r.top_genres.length > 0) {
    const genres = r.top_genres;
    const [g0, n0] = genres[0];
    slides.push({
      id: "genres",
      hue: 45,
      duration: 7500,
      build: () => {
        const root = el(
          `<div class="uw-kicker" data-rise>${S.genreKicker}</div>
           <h2 class="uw-title uw-title--xl" data-rise>${escapeHtml(g0)}</h2>
           <div class="uw-sub" data-rise>${S.genreShare(Math.round((n0 / total) * 100))}</div>
           <div class="uw-ribbon" data-rise>${genres
             .map((g, i) => `<span style="flex:${g[1]};--i:${i}" title="${escapeHtml(g[0])}"></span>`)
             .join("")}</div>
           <div class="uw-legend" data-rise>${genres
             .map((g, i) => `<span style="--i:${i}"><i></i>${escapeHtml(g[0])} <small>${Math.round((g[1] / total) * 100)} %</small></span>`)
             .join("")}</div>`,
          "uw-slide--center"
        );
        return {
          el: root,
          run: () => {
            rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.14);
            grow([...root.querySelectorAll(".uw-ribbon span")], 0.7, 0.1);
          },
        };
      },
    });
  }

  // 7. Álbumes
  if (r.top_albums.length >= 2) {
    const list = r.top_albums.slice(0, 6);
    slides.push({
      id: "albums",
      hue: 120,
      cover: list[0].cover_cache_path,
      duration: 7500,
      build: () => {
        const root = el(
          `<div class="uw-kicker" data-rise>${S.albumsKicker}</div>
           <div class="uw-mosaic">${list
             .map((a, i) => {
               const src = thumb(a.cover_cache_path);
               return `<div class="uw-album${i === 0 ? " uw-album--lead" : ""}" data-rise>
                 ${src ? `<img src="${src}" alt="" />` : `<div class="uw-cover--empty">${icon("music", 36)}</div>`}
                 <span><b>${escapeHtml(a.album)}</b><i>${escapeHtml(a.artist ?? "")}</i></span>
                 <em>${fmtInt(a.plays)}×</em>
               </div>`;
             })
             .join("")}</div>`
        );
        return {
          el: root,
          run: () => {
            rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.1, 34);
          },
        };
      },
    });
  }

  // 8. Reloj
  const peakHour = r.plays_by_hour.indexOf(Math.max(...r.plays_by_hour));
  slides.push({
    id: "clock",
    hue: 235,
    duration: 7500,
    build: () => {
      const max = Math.max(1, ...r.plays_by_hour);
      const R = 118;
      const bars = r.plays_by_hour
        .map((n, h) => {
          const len = 14 + (n / max) * 92;
          return `<div class="uw-clock__spoke${h === peakHour ? " is-peak" : ""}" style="transform:rotate(${180 + h * 15}deg) translateY(${R}px)"><i style="height:${len}px"></i></div>`;
        })
        .join("");
      const root = el(
        `<div class="uw-split">
           <div class="uw-clock" data-rise>
             ${bars}
             <div class="uw-clock__center"><b>${hourLabel(peakHour)}</b></div>
             <span class="uw-clock__tick" style="top:-10px;left:50%">0</span><span class="uw-clock__tick" style="top:50%;right:-14px">6</span>
             <span class="uw-clock__tick" style="bottom:-10px;left:50%">12</span><span class="uw-clock__tick" style="top:50%;left:-16px">18</span>
           </div>
           <div class="uw-col">
             <div class="uw-kicker" data-rise>${S.clockKicker}</div>
             <h2 class="uw-title uw-title--xl" data-rise>${hourLabel(peakHour)}</h2>
             <div class="uw-sub" data-rise>${S.clockLine(hourLabel(peakHour))}</div>
           </div>
         </div>`
      );
      return {
        el: root,
        run: () => {
          rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.15, 24);
          grow([...root.querySelectorAll(".uw-clock__spoke i")], 0.3, 0.035, "y");
        },
      };
    },
  });

  // 9. Calendario
  const peakMonth = r.plays_by_month.indexOf(Math.max(...r.plays_by_month));
  const peakWeekday = r.plays_by_weekday.indexOf(Math.max(...r.plays_by_weekday));
  slides.push({
    id: "calendar",
    hue: 175,
    duration: 8000,
    build: () => {
      const max = Math.max(1, ...r.plays_by_month);
      const cards: string[] = [];
      if (r.year !== null) cards.push(`<div><span>${S.bestMonth}</span><b class="uw-cap">${S.months[peakMonth]}</b></div>`);
      cards.push(`<div><span>${S.bestWeekday}</span><b class="uw-cap">${S.weekdays[peakWeekday]}</b></div>`);
      if (r.longest_streak_days > 1)
        cards.push(
          `<div><span>${S.streak}</span><b class="uw-cap">${S.streakDays(r.longest_streak_days)}</b>${
            r.streak_start && r.streak_end ? `<small>${dateLabel(r.streak_start)} – ${dateLabel(r.streak_end)}</small>` : ""
          }</div>`
        );
      if (r.busiest_day)
        cards.push(`<div><span>${S.bestDay}</span><b class="uw-cap">${dateLabel(r.busiest_day.date)}</b><small>${S.dayPlays(r.busiest_day.plays)}</small></div>`);
      const root = el(
        `<div class="uw-kicker" data-rise>${S.calendarKicker}</div>
         ${
           r.year !== null
             ? `<div class="uw-months" data-rise>${r.plays_by_month
                 .map(
                   (n, m) =>
                     `<div class="uw-month${m === peakMonth ? " is-peak" : ""}"><i style="height:${Math.max(4, (n / max) * 100)}%"></i><span>${S.monthsShort[m]}</span></div>`
                 )
                 .join("")}</div>`
             : ""
         }
         <div class="uw-cards">${cards.map((c) => c.replace("<div>", `<div class="uw-card" data-rise>`)).join("")}</div>`,
        "uw-slide--center"
      );
      return {
        el: root,
        run: () => {
          rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.14, 24);
          grow([...root.querySelectorAll(".uw-month i")], 0.3, 0.05, "y");
        },
      };
    },
  });

  // 10. Descubrimientos
  const first = r.first_play;
  const last = r.last_play;
  if (r.new_artists !== null || (first && last && first.track.id !== last.track.id)) {
    slides.push({
      id: "discover",
      hue: 95,
      cover: first?.track.cover_cache_path ?? null,
      duration: 7500,
      build: () => {
        const moment = (label: string, m: { track: TrackRow; played_at: number }) => {
          const src = coverImageSrc(m.track);
          const d = new Date(m.played_at * 1000);
          return `<div class="uw-moment" data-rise>
            ${src ? `<img class="uw-cover uw-cover--md" src="${src}" alt="" />` : `<div class="uw-cover uw-cover--md uw-cover--empty">${icon("music", 30)}</div>`}
            <span><small>${label} · ${d.getDate()} de ${S.months[d.getMonth()]}</small><b>${escapeHtml(trackTitle(m.track))}</b><i>${escapeHtml(m.track.artist ?? "")}</i></span>
          </div>`;
        };
        const root = el(
          `<div class="uw-kicker" data-rise>${S.discoverKicker}</div>
           ${
             r.new_artists !== null
               ? `<div class="uw-giant uw-giant--md" data-rise><span data-count>0</span></div>
                  <div class="uw-lead" data-rise>${S.newArtists(r.new_artists)}</div>
                  <div class="uw-note" data-rise>${S.newArtistsSub}</div>`
               : `<div class="uw-lead" data-rise>${S.discoverLead}</div>`
           }
           <div class="uw-moments">${first ? moment(S.firstSong, first) : ""}${last && first && last.track.id !== first.track.id ? moment(S.lastSong, last) : ""}</div>`,
          "uw-slide--center"
        );
        return {
          el: root,
          run: () => {
            rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.14, 24);
            const c = root.querySelector<HTMLElement>("[data-count]");
            if (c && r.new_artists !== null) countUp(c, r.new_artists, 1.4, 0.3);
          },
        };
      },
    });
  }

  // 11. Personalidad
  const persona = pickPersona(r);
  slides.push({
    id: "persona",
    hue: 310,
    duration: 8000,
    build: () => {
      const root = el(
        `<div class="uw-kicker" data-rise>${S.personaKicker}</div>
         <div class="uw-emoji" data-rise>${persona.emoji}</div>
         <h2 class="uw-title uw-title--xl" data-rise>${escapeHtml(persona.name)}</h2>
         <p class="uw-persona" data-rise>${escapeHtml(persona.text)}</p>`,
        "uw-slide--center"
      );
      return {
        el: root,
        run: () => {
          rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.18, 26);
          const e = root.querySelector<HTMLElement>(".uw-emoji");
          if (e && speedFactor() > 0) animate(e, { rotate: [-12, 12, -6, 0], scale: [0.6, 1.15, 1] }, { duration: 1.4 * speedFactor(), ease: EASE });
        },
      };
    },
  });

  // 12. Resumen final
  slides.push({
    id: "summary",
    hue: top ? 250 : 262,
    cover: top?.cover_cache_path ?? null,
    duration: 0, // la última no avanza sola
    build: () => {
      const list = r.top_tracks.slice(0, 5);
      const src = top ? coverImageSrc(top) : "";
      const root = el(
        `<div class="uw-poster" data-rise>
           <div class="uw-poster__head">
             ${src ? `<img class="uw-cover uw-cover--md" src="${src}" alt="" />` : ""}
             <div><small>${S.summaryKicker}</small><b>${escapeHtml(period)}</b></div>
             <span class="uw-poster__brand">Sonora<span>.</span></span>
           </div>
           <div class="uw-poster__grid">
             <div>
               <h3>${S.songsKicker}</h3>
               <ol>${list.map((t) => `<li><b>${escapeHtml(trackTitle(t))}</b><i>${escapeHtml(t.artist ?? "")}</i></li>`).join("")}</ol>
             </div>
             <div>
               <h3>${S.artistsKicker}</h3>
               <ol>${r.top_artists.slice(0, 5).map((a) => `<li><b>${escapeHtml(a.name)}</b></li>`).join("")}</ol>
               ${r.top_genres[0] ? `<h3>${S.genreKicker}</h3><ol><li><b>${escapeHtml(r.top_genres[0][0])}</b></li></ol>` : ""}
             </div>
             <div class="uw-poster__nums">
               <div><b>${fmtInt(Math.round(secs / 60))}</b><span>${S.minutes}</span></div>
               <div><b>${fmtInt(r.total_plays)}</b><span>${S.plays}</span></div>
               <div><b>${escapeHtml(persona.name)}</b><span>${S.personaKicker.toLowerCase()}</span></div>
             </div>
           </div>
         </div>
         <div class="uw-actions" data-rise>
           <button class="uw-btn" data-replay>${icon("rotateCcw", 16)} ${S.replay}</button>
           <button class="uw-btn uw-btn--primary" data-close>${S.close}</button>
         </div>`,
        "uw-slide--center"
      );
      return {
        el: root,
        run: () => {
          rise([...root.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.2, 30);
        },
      };
    },
  });

  return slides;
}

// --- fondo animado ----------------------------------------------------------
function startBackground(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  const SCALE = 0.4; // se dibuja chico y el navegador lo estira: son manchas suaves
  let w = 0;
  let h = 0;
  const resize = () => {
    w = canvas.width = Math.max(2, Math.round(canvas.clientWidth * SCALE));
    h = canvas.height = Math.max(2, Math.round(canvas.clientHeight * SCALE));
  };
  resize();
  window.addEventListener("resize", resize);
  let hue = 262;
  let targetHue = 262;
  const blobs = Array.from({ length: 4 }, (_, i) => ({ a: Math.random() * 6.28, sp: 0.00012 + Math.random() * 0.00018, off: i * 38 - 40, r: 0.5 + Math.random() * 0.3 }));
  const dust = Array.from({ length: 46 }, () => ({ x: Math.random(), y: Math.random(), s: 0.4 + Math.random() * 1.4, v: 0.00002 + Math.random() * 0.00006, p: Math.random() * 6.28 }));
  let raf = 0;
  let last = -1000;
  const draw = (now: number) => {
    // 30 cuadros por segundo alcanzan para manchas lentas y cuidan el procesador.
    if (now - last >= 32) {
      last = now;
      let d = ((targetHue - hue + 540) % 360) - 180;
      hue = (hue + d * 0.045 + 360) % 360;
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = `hsl(${hue} 45% 7%)`;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "lighter";
      blobs.forEach((b, i) => {
        const t = now * b.sp + b.a;
        const x = w * (0.5 + 0.38 * Math.sin(t * 1.3 + i));
        const y = h * (0.5 + 0.34 * Math.cos(t * 0.9 + i * 2));
        const rad = Math.max(w, h) * b.r;
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, `hsla(${(hue + b.off + 360) % 360} 80% 46% / 0.42)`);
        g.addColorStop(1, `hsla(${(hue + b.off + 360) % 360} 80% 46% / 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      });
      dust.forEach((p) => {
        p.y -= p.v * 32;
        if (p.y < -0.02) p.y = 1.02;
        const a = 0.25 + 0.25 * Math.sin(now * 0.002 + p.p);
        ctx.fillStyle = `hsla(${hue} 90% 85% / ${a})`;
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, p.s, 0, 6.28);
        ctx.fill();
      });
    }
    raf = requestAnimationFrame(draw);
  };
  const animated = speedFactor() > 0;
  if (animated) raf = requestAnimationFrame(draw);
  else draw(0);
  return {
    setHue(h2: number) {
      targetHue = h2;
      if (!animated) {
        hue = h2;
        draw(0);
      }
    },
    stop() {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    },
  };
}

// --- la experiencia ---------------------------------------------------------
let openInstance: { close: () => void } | null = null;

export interface OpenUnwrappedOptions {
  /** `undefined` = el año en curso (o el último con datos); `null` = todo. */
  year?: number | null;
  /** De dónde se abre (el recorte circular nace ahí). */
  origin?: { x: number; y: number };
}

export async function openUnwrapped(options: OpenUnwrappedOptions = {}) {
  if (openInstance) return;
  const root = document.createElement("div");
  root.className = "uw";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", S.title);
  root.innerHTML = `
    <canvas class="uw__bg" aria-hidden="true"></canvas>
    <div class="uw__top" data-tauri-drag-region>
      <div class="uw__progress" aria-hidden="true"></div>
      <div class="uw__tools">
        <button class="uw__tool" data-pause title="${S.pause}" aria-label="${S.pause}">${icon("pause", 16)}</button>
        <button class="uw__tool" data-close title="${S.close}" aria-label="${S.close}">${icon("x", 18)}</button>
      </div>
    </div>
    <div class="uw__stage"></div>
    <button class="uw__side uw__side--prev" aria-label="${S.prev}"></button>
    <button class="uw__side uw__side--next" aria-label="${S.next}"></button>
    <div class="uw__hint">${S.hint}</div>
    <div class="uw__loading">${S.loading}</div>`;
  document.body.appendChild(root);

  const bg = startBackground(root.querySelector<HTMLCanvasElement>(".uw__bg")!);
  const stage = root.querySelector<HTMLElement>(".uw__stage")!;
  const progress = root.querySelector<HTMLElement>(".uw__progress")!;
  const pauseBtn = root.querySelector<HTMLButtonElement>("[data-pause]")!;
  const loading = root.querySelector<HTMLElement>(".uw__loading")!;

  // Entra con un recorte circular que nace donde se tocó.
  const k = speedFactor();
  const o = options.origin ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const maxR = Math.hypot(Math.max(o.x, window.innerWidth - o.x), Math.max(o.y, window.innerHeight - o.y));
  if (k > 0) {
    root.animate([{ clipPath: `circle(0px at ${o.x}px ${o.y}px)` }, { clipPath: `circle(${maxR}px at ${o.x}px ${o.y}px)` }], {
      duration: 650 * k,
      easing: "cubic-bezier(0.2, 0.7, 0.1, 1)",
    });
  }

  let slides: Slide[] = [];
  let index = -1;
  let timer: Animation | null = null;
  let paused = false;
  let closed = false;
  let years: UnwrappedYear[] = [];
  let loadToken = 0;

  const setPaused = (p: boolean) => {
    paused = p;
    pauseBtn.innerHTML = icon(p ? "play" : "pause", 16);
    pauseBtn.title = pauseBtn.ariaLabel = p ? S.resume : S.pause;
    if (p) timer?.pause();
    else timer?.play();
  };

  function renderProgress() {
    progress.innerHTML = slides.map(() => `<span><i></i></span>`).join("");
  }

  async function show(i: number, direction: 1 | -1 = 1) {
    if (closed || i < 0 || i >= slides.length) return;
    const token = ++loadToken;
    timer?.cancel();
    const slide = slides[i];
    const prevEl = stage.firstElementChild as HTMLElement | null;
    const hue = await hueOf(slide.cover, slide.hue);
    if (closed || token !== loadToken) return;
    index = i;
    bg.setHue(hue);
    const built = slide.build();
    built.el.style.setProperty("--uw-hue", String(hue));
    root.style.setProperty("--uw-hue", String(hue));
    // La anterior se va hacia un lado mientras la nueva entra.
    if (prevEl) {
      const kk = speedFactor();
      if (kk > 0) {
        prevEl.style.position = "absolute";
        prevEl.style.inset = "0";
        const out = prevEl.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: `translateX(${-60 * direction}px)` }], {
          duration: 260 * kk,
          easing: "ease-in",
          fill: "forwards",
        });
        out.onfinish = () => prevEl.remove();
      } else prevEl.remove();
    }
    stage.appendChild(built.el);
    built.run();
    slides.forEach((_, n) => {
      const bar = progress.children[n]?.firstElementChild as HTMLElement | undefined;
      if (bar) {
        bar.getAnimations().forEach((a) => a.cancel());
        bar.style.transform = n < i ? "scaleX(1)" : "scaleX(0)";
      }
    });
    const bar = progress.children[i]?.firstElementChild as HTMLElement | undefined;
    if (slide.duration > 0 && bar) {
      const factor = Math.max(0.6, speedFactor() || 1);
      timer = bar.animate([{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], { duration: slide.duration * factor, easing: "linear", fill: "forwards" });
      timer.onfinish = () => {
        if (!closed && !paused) void show(i + 1);
      };
      if (paused) timer.pause();
    } else if (bar) {
      bar.style.transform = "scaleX(1)";
    }
    // Atrás/adelante dentro de las chips o botones de la diapositiva
    built.el.querySelectorAll<HTMLElement>("[data-replay]").forEach((b) => b.addEventListener("click", () => void show(0, -1)));
    built.el.querySelectorAll<HTMLElement>("[data-close]").forEach((b) => b.addEventListener("click", close));
  }

  async function load(year: number | null) {
    const token = ++loadToken;
    loading.style.display = "";
    timer?.cancel();
    stage.innerHTML = "";
    try {
      const [report, ys] = await Promise.all([api.getUnwrappedReport(year), api.getUnwrappedYears().catch(() => years)]);
      if (closed || token !== loadToken) return;
      years = ys;
      loading.style.display = "none";
      if (report.total_plays === 0) {
        slides = [
          {
            id: "empty",
            hue: 262,
            duration: 0,
            build: () => {
              const chips = years.filter((y) => y.plays > 0);
              const el0 = el(
                `<h2 class="uw-title uw-title--xl" data-rise>${escapeHtml(S.emptyTitle(year))}</h2>
                 <div class="uw-sub" data-rise>${S.emptyBody}</div>
                 ${
                   chips.length
                     ? `<div class="uw-chips" data-rise>${chips.map((y) => `<button class="uw-chip" data-year="${y.year}">${y.year}</button>`).join("")}<button class="uw-chip" data-year="all">${S.allTime}</button></div>`
                     : ""
                 }`,
                "uw-slide--center"
              );
              el0.querySelectorAll<HTMLButtonElement>(".uw-chip").forEach((b) =>
                b.addEventListener("click", () => void load(b.dataset.year === "all" ? null : Number(b.dataset.year)))
              );
              return { el: el0, run: () => rise([...el0.querySelectorAll<HTMLElement>("[data-rise]")], 0, 0.14) };
            },
          },
        ];
      } else {
        slides = buildSlides(report, years, (y) => void load(y));
      }
      renderProgress();
      index = -1;
      await show(0);
    } catch (e) {
      console.error("Sonora: no se pudo armar el Unwrapped:", e);
      loading.textContent = "No se pudo calcular tu resumen.";
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey, true);
    timer?.cancel();
    const finish = () => {
      bg.stop();
      root.remove();
      openInstance = null;
    };
    const kk = speedFactor();
    if (kk === 0) return finish();
    const a = root.animate([{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(1.03)" }], { duration: 260 * kk, easing: "ease-in", fill: "forwards" });
    a.onfinish = finish;
    window.setTimeout(finish, 600 * kk + 100);
  }

  function onKey(e: KeyboardEvent) {
    const handled = ["ArrowRight", "ArrowLeft", " ", "Escape", "Enter"];
    if (!handled.includes(e.key)) {
      e.stopImmediatePropagation();
      return;
    }
    if ((e.target as HTMLElement | null)?.closest?.("button.uw-chip, button.uw-btn") && (e.key === " " || e.key === "Enter")) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.key === "Escape") close();
    else if (e.key === "ArrowRight" || e.key === "Enter") void show(Math.min(slides.length - 1, index + 1));
    else if (e.key === "ArrowLeft") void show(Math.max(0, index - 1), -1);
    else if (e.key === " ") setPaused(!paused);
  }
  document.addEventListener("keydown", onKey, true);

  root.querySelector(".uw__side--next")!.addEventListener("click", () => void show(Math.min(slides.length - 1, index + 1)));
  root.querySelector(".uw__side--prev")!.addEventListener("click", () => void show(Math.max(0, index - 1), -1));
  pauseBtn.addEventListener("click", () => setPaused(!paused));
  root.querySelector("[data-close]")!.addEventListener("click", close);

  openInstance = { close };
  let initial: number | null;
  if (options.year !== undefined) initial = options.year;
  else {
    const ys = await api.getUnwrappedYears().catch(() => [] as UnwrappedYear[]);
    years = ys;
    const now = new Date().getFullYear();
    initial = ys.find((y) => y.year === now && y.plays > 0) ? now : (ys.find((y) => y.plays > 0)?.year ?? now);
  }
  await load(initial);
}
