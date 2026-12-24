import { convertFileSrc } from "@tauri-apps/api/core";
import { currentLanguage, tr } from "../../lib/i18n";
import type { TrackRow, UnwrappedReport, UnwrappedYear } from "../../lib/invoke";
import { escapeHtml } from "../../lib/escape-html";
import { coverImageSrc } from "../../lib/cover-src";
import { icon } from "../../lib/icons";
import { S, fmtInt } from "./strings";
import { accentText, breathe, burst, countUp, draw, float, fx, getLead, grow, isStatic, k as speed, lettersIn, pop, rise, scope, slide as slideIn, spin, SPRING, wipe, wordsIn } from "./anim";
import { DAYPART_ICONS, EMBLEMS, NOTE } from "./art";
import { isLand, MASK_H, MASK_W } from "./cities";
import type { Derived } from "./derived";
import { PALETTES } from "./palette";
import type { Mood, NatureKind, UwAudio } from "./sound";

// Las diapositivas del Unwrapped. Cada una arma su propio HTML (`build`) y, cuando
// ya está en pantalla, arranca sus animaciones y sonidos (`run`). El color de cada
// una (`--uw-hue`) sale de la portada de lo que cuenta; los datos vienen de
// `get_unwrapped_report` y de `derive` (rasgos, aura, ciudades).

export interface Built {
  el: HTMLElement;
  run: () => void;
}
export interface Slide {
  id: string;
  /** Matiz (0-360) del fondo; se afina con el color de la portada si hay una. */
  hue: number;
  cover?: string | null;
  mood?: Partial<Mood>;
  /** Canción que suena (con fundido) mientras se ve esta diapositiva; sin ella, queda el ambiente. */
  song?: TrackRow | null;
  nature?: NatureKind;
  build: () => Built;
}

export interface SlideCtx {
  r: UnwrappedReport;
  d: Derived;
  years: UnwrappedYear[];
  audio: UwAudio;
  reload: (year: number | null) => void;
  next: () => void;
  close: () => void;
  replay: () => void;
  exportMenu: (anchor: HTMLElement) => void;
  /** Registra una canción para que los elementos con `data-track="id"` la pongan a sonar al tocarlos. */
  reg: (t: TrackRow | null | undefined) => void;
  /** Espera (en ms, ya escalados) y ejecuta; se cancela al salir de la diapositiva. */
  later: (seconds: number, fn: () => void) => void;
  rootEl: () => HTMLElement;
  palette: { id: () => import("./palette").PaletteId; set: (id: import("./palette").PaletteId) => void };
}

const trackTitle = (t: TrackRow) => t.title ?? t.path.split(/[\\/]/).pop() ?? "";
const thumb = (path: string | null | undefined) => (path ? convertFileSrc(path) : "");
// En español, el formato de siempre; en los demás idiomas, el del idioma.
const dayMonth = (dt: Date) =>
  currentLanguage() === "es" ? `${dt.getDate()} de ${S.months[dt.getMonth()]}` : dt.toLocaleDateString(currentLanguage(), { day: "numeric", month: "long" });
const dateLabel = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return dayMonth(new Date(y, m - 1, d));
};
const hourLabel = (h: number) =>
  currentLanguage() === "es"
    ? `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "a. m." : "p. m."}`
    : new Date(2000, 0, 1, h).toLocaleTimeString(currentLanguage(), { hour: "numeric" });

function shell(html: string, className = ""): HTMLElement {
  const d = document.createElement("div");
  d.className = `uw-slide ${className}`.trim();
  d.innerHTML = html;
  return d;
}
const coverImg = (src: string, cls: string, fallbackSize = 40, round = false) =>
  src
    ? `<img class="uw-cover ${cls}${round ? " uw-cover--round" : ""}" src="${src}" alt="" draggable="false" />`
    : `<div class="uw-cover ${cls}${round ? " uw-cover--round" : ""} uw-cover--empty">${icon("music", fallbackSize)}</div>`;
const kicker = (text: string) => `<div class="uw-kicker" data-k>${escapeHtml(text)}</div>`;
const hint = (text: string) => `<div class="uw-hint2" data-hint>${icon("headphones", 14)}<span>${escapeHtml(text)}</span></div>`;
const nowPill = () =>
  `<div class="uw-now" data-now hidden>
     <span class="uw-eq"><i></i><i></i><i></i><i></i></span>
     <span class="uw-now__txt"><small>${S.nowPlaying}</small><b data-now-title></b><i data-now-artist></i></span>
     <button class="uw-now__btn" data-now-pause type="button"></button>
     <label class="uw-now__vol">${icon("volume2", 14)}<input type="range" min="0" max="100" step="1" data-now-vol aria-label="${S.volume}" /></label>
   </div>`;
const sameArtist = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Notitas decorativas que flotan de fondo. */
function floatingNotes(n = 7): string {
  return Array.from({ length: n }, (_, i) => {
    const x = 6 + ((i * 97) % 88);
    const y = 8 + ((i * 53) % 80);
    const s = 18 + ((i * 7) % 22);
    return `<span class="uw-fnote" data-depth="${-10 - (i % 3) * 8}" style="left:${x}%;top:${y}%;--s:${s}px;--i:${i}">${NOTE}</span>`;
  }).join("");
}
function animateNotes(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>(".uw-fnote").forEach((e, i) => {
    fx(e, [{ opacity: 0, transform: "scale(.4)" }, { opacity: 1, transform: "none" }], { delay: 0.4 + i * 0.1, duration: 0.8, ease: SPRING });
    float(e, 8 + (i % 3) * 5, 4 + (i % 4), i * 0.7);
  });
}

/** Equalizador decorativo hecho solo con CSS (animación infinita en el compositor). */
const equalizer = (bars = 36) =>
  `<div class="uw-equal" aria-hidden="true">${Array.from({ length: bars }, (_, i) => `<i style="--d:${(0.9 + ((i * 37) % 11) / 8).toFixed(2)}s;--o:${((i * 53) % 17) / 10}s;--h:${30 + ((i * 29) % 70)}%"></i>`).join("")}</div>`;

export function buildSlides(c: SlideCtx): Slide[] {
  const { r, d, audio } = c;
  const slides: Slide[] = [];
  const total = Math.max(1, r.total_plays);
  const secs = r.total_listening_secs;
  const top = r.top_tracks[0];
  const fav = top ?? null;
  const period = r.year === null ? S.allTime : String(r.year);
  r.top_tracks.forEach((t) => c.reg(t));

  const chips = () => {
    const list = c.years.filter((y) => y.plays > 0);
    if (list.length === 0) return "";
    const items = [
      ...list.map((y) => `<button class="uw-chip${r.year === y.year ? " is-active" : ""}" data-year="${y.year}">${y.year}</button>`),
      `<button class="uw-chip${r.year === null ? " is-active" : ""}" data-year="all">${S.allTime}</button>`,
    ];
    return `<div class="uw-chips" data-rise>${items.join("")}</div>`;
  };
  const wireChips = (root: HTMLElement) =>
    root.querySelectorAll<HTMLButtonElement>(".uw-chip").forEach((b) =>
      b.addEventListener("click", () => {
        audio.pop();
        c.reload(b.dataset.year === "all" ? null : Number(b.dataset.year));
      })
    );

  const palettes = () =>
    `<div class="uw-palettes" data-rise><span>${S.paletteLabel}</span>${PALETTES.map(
      (p) =>
        `<button class="uw-pal${c.palette.id() === p.id ? " is-active" : ""}" data-pal="${p.id}"><i class="uw-pal__sw" style="background:linear-gradient(135deg, ${p.swatch.join(", ")})"></i>${tr(p.name)}</button>`
    ).join("")}</div>`;
  const wirePalettes = (root: HTMLElement) =>
    root.querySelectorAll<HTMLButtonElement>(".uw-pal").forEach((b) =>
      b.addEventListener("click", () => {
        c.palette.set(b.dataset.pal as import("./palette").PaletteId);
        root.querySelectorAll(".uw-pal").forEach((o) => o.classList.toggle("is-active", o === b));
      })
    );

  // 1. Portada ---------------------------------------------------------------
  slides.push({
    id: "intro",
    hue: 262,
    mood: { minor: false, bright: 0.55, density: 0.5 },
    build: () => {
      const root = shell(
        `<div class="uw-rings" aria-hidden="true" data-depth="-16">
           <svg viewBox="0 0 400 400" fill="none" stroke="currentColor" stroke-width="1.6">
             <circle data-draw pathLength="1" cx="200" cy="200" r="190" class="uw-rings__a"/>
             <circle data-draw pathLength="1" cx="200" cy="200" r="150" class="uw-rings__b"/>
             <circle data-draw pathLength="1" cx="200" cy="200" r="110" class="uw-rings__c"/>
             <circle cx="200" cy="200" r="172" stroke-dasharray="1 14" stroke-width="3" opacity=".6"/>
           </svg>
         </div>
         ${floatingNotes(8)}
         <div class="uw-kicker" data-k>${S.introKicker}</div>
         <h1 class="uw-giant uw-shine" data-type>${escapeHtml(S.introYear(r.year))}</h1>
         <div class="uw-lead" data-rise>${S.introLead(r.year)}</div>
         ${r.year === null ? `<div class="uw-note" data-rise>${S.introSince}</div>` : ""}
         ${c.years.some((y) => y.plays > 0) ? `<div class="uw-note uw-note--faint" data-rise>${S.introPick}</div>` : ""}
         ${chips()}
         ${palettes()}
         <button class="uw-btn uw-btn--primary uw-cta" data-next>${S.introGo} ${icon("chevronRight", 18)}</button>`,
        "uw-slide--center"
      );
      wireChips(root);
      wirePalettes(root);
      root.querySelector("[data-next]")!.addEventListener("click", () => c.next());
      return {
        el: root,
        run: () => {
          draw(root, 0, 0.25, 1.8);
          root.querySelectorAll<SVGElement>(".uw-rings circle").forEach((e, i) => spin(e, 50 + i * 30, i % 2 === 1));
          rise(root.querySelector(".uw-kicker")!, 0);
          lettersIn(root.querySelector<HTMLElement>("[data-type]")!, 0.15, 0.08);
          rise(root.querySelectorAll(".uw-lead, .uw-note"), 0.8, 0.12);
          rise(root.querySelector(".uw-chips") ?? [], 1.1);
          rise(root.querySelector(".uw-palettes")!, 1.25);
          pop(root.querySelector(".uw-cta")!, 1.3);
          animateNotes(root);
          // El latido espera a que termine la entrada (dos animaciones de `transform` a la vez se pisan).
          c.later(2.2, () => {
            const cta = root.querySelector(".uw-cta");
            if (cta) breathe(cta, 1.05, 1.6);
          });
          c.later(0.35, () => audio.swell(0.05));
        },
      };
    },
  });

  // 2. Tiempo ------------------------------------------------------------------
  {
    const days = secs / 86400;
    const comps = [
      S.compAlbums(Math.max(1, Math.round(secs / 2700))),
      S.compFilms(Math.max(1, Math.round(secs / 7200))),
      ...(r.active_days >= 3 ? [S.compAwakeVal(Math.min(100, (secs / (r.active_days * 16 * 3600)) * 100))] : []),
    ];
    slides.push({
      id: "time",
      hue: 330,
      mood: { minor: true, bright: 0.5, density: 0.6 },
      build: () => {
        const root = shell(
          `${equalizer(44)}
           ${kicker(S.timeKicker)}
           <div class="uw-giant uw-giant--num"><span data-count>0</span></div>
           <div class="uw-lead" data-rise>${S.minutes}</div>
           <div class="uw-note uw-note--big" data-rise>${accentText(days >= 1 ? S.timeDays(days) : S.timeHours(secs / 3600))}</div>
           <div class="uw-comps">${comps.map((x) => `<div class="uw-comp" data-pop><b>${x.n}</b><span>${x.label}</span></div>`).join("")}</div>
           <div class="uw-stats" data-rise>
             <div><b data-c1>0</b><span>${S.plays}</span></div>
             <div><b data-c2>0</b><span>${S.distinctTracks}</span></div>
             <div><b data-c3>0</b><span>${S.activeDays}</span></div>
           </div>`,
          "uw-slide--center"
        );
        return {
          el: root,
          run: () => {
            rise(root.querySelector("[data-k]")!, 0);
            countUp(root.querySelector<HTMLElement>("[data-count]")!, Math.round(secs / 60), { seconds: 2.4, delay: 0.25, onTick: (f) => audio.tick(f) });
            rise(root.querySelectorAll(".uw-lead, .uw-note--big"), 1.2, 0.14);
            pop(root.querySelectorAll("[data-pop]"), 1.6, 0.14, 0.7);
            rise(root.querySelector(".uw-stats")!, 2.0);
            countUp(root.querySelector<HTMLElement>("[data-c1]")!, r.total_plays, { seconds: 1.6, delay: 2.1 });
            countUp(root.querySelector<HTMLElement>("[data-c2]")!, r.distinct_tracks, { seconds: 1.6, delay: 2.2 });
            countUp(root.querySelector<HTMLElement>("[data-c3]")!, r.active_days, { seconds: 1.6, delay: 2.3 });
            fx(root.querySelector(".uw-equal")!, [{ opacity: 0, transform: "translateY(40px)" }, { opacity: 1, transform: "none" }], { delay: 0.6, duration: 1.2 });
            c.later(2.6, () => audio.sparkle());
          },
        };
      },
    });
  }

  // 3. Canción del año -----------------------------------------------------------
  if (top) {
    slides.push({
      id: "song",
      hue: 20,
      cover: top.cover_cache_path,
      song: fav,
      mood: { minor: false, bright: 0.65, density: 0.3 },
      build: () => {
        const src = coverImageSrc(top);
        const root = shell(
          `<div class="uw-split">
             <div class="uw-vinylwrap" data-depth="12">
               <div class="uw-vinyl__slide" aria-hidden="true"><div class="uw-vinyl"><i class="uw-vinyl__label">${src ? `<img src="${src}" alt=""/>` : ""}</i></div></div>
               <div class="uw-coverwrap" data-cover>
                 ${coverImg(src, "uw-cover--xl", 64)}
                 <div class="uw-coverglow"></div>
                 <span class="uw-badge1">1</span>
               </div>
             </div>
             <div class="uw-col">
               ${kicker(S.songKicker)}
               <h2 class="uw-title" data-words>${escapeHtml(trackTitle(top))}</h2>
               <div class="uw-sub" data-rise>${escapeHtml(top.artist ?? "")}</div>
               <div class="uw-big" data-rise><span data-count>0</span><small>${S.songPlays(top.play_count)}</small></div>
               ${r.binge && r.binge.track.id === top.id ? `<div class="uw-note" data-rise>${accentText(S.bingeLine(r.binge.plays, dateLabel(r.binge.date)))}</div>` : ""}
               ${nowPill()}
             </div>
           </div>`
        );
        return {
          el: root,
          run: () => {
            const cover = root.querySelector<HTMLElement>("[data-cover]")!;
            fx(cover, [{ opacity: 0, transform: "scale(.7) rotate(-8deg)" }, { opacity: 1, transform: "none" }], { duration: 1.1, ease: SPRING });
            fx(root.querySelector(".uw-vinyl__slide")!, [{ transform: "translateX(-34%)", opacity: 0 }, { transform: "none", opacity: 1 }], { delay: 0.7, duration: 1.2 });
            spin(root.querySelector(".uw-vinyl")!, 9);
            fx(root.querySelector(".uw-badge1")!, [{ transform: "scale(0) rotate(-90deg)" }, { transform: "none" }], { delay: 1.3, duration: 0.7, ease: SPRING });
            rise(root.querySelector("[data-k]")!, 0.2);
            wordsIn(root.querySelector<HTMLElement>("[data-words]")!, 0.4, 0.09);
            rise(root.querySelectorAll("[data-rise]"), 0.9, 0.16, 26);
            countUp(root.querySelector<HTMLElement>("[data-count]")!, top.play_count, { seconds: 1.6, delay: 1.1, onTick: (f) => audio.tick(f) });
            c.later(0.4, () => audio.swell(0.06));
            c.later(1.2, () => audio.sparkle());
          },
        };
      },
    });
  }

  // 4. Top de canciones --------------------------------------------------------
  if (r.top_tracks.length > 1) {
    const list = r.top_tracks.slice(0, 5);
    const max = list[0].play_count;
    slides.push({
      id: "songs",
      hue: 200,
      cover: list[1]?.cover_cache_path ?? list[0].cover_cache_path,
      song: fav,
      mood: { minor: false, bright: 0.55, density: 0.4 },
      build: () => {
        const root = shell(
          `${kicker(S.songsKicker)}
           <div class="uw-rows">${list
             .map((t, i) => {
               const src = coverImageSrc(t);
               return `<button class="uw-row" data-track="${t.id}" data-i="${i}">
                 <span class="uw-rank">${i + 1}</span>
                 ${coverImg(src, "uw-cover--sm", 22)}
                 <span class="uw-rowtext"><b>${escapeHtml(trackTitle(t))}</b><i>${escapeHtml(t.artist ?? "")}</i>
                   <span class="uw-bar"><span class="uw-bar__fill" style="width:${Math.max(6, (t.play_count / max) * 100)}%"></span></span>
                 </span>
                 <span class="uw-count">${fmtInt(t.play_count)}×</span>
                 <span class="uw-row__eq" aria-hidden="true"><i></i><i></i><i></i></span>
               </button>`;
             })
             .join("")}</div>
           ${hint(S.songsHint)}
           ${nowPill()}`
        );
        return {
          el: root,
          run: () => {
            rise(root.querySelector("[data-k]")!, 0);
            const rows = [...root.querySelectorAll<HTMLElement>(".uw-row")];
            // Cada fila entra desde un lado y suena una nota de la escala, subiendo hacia el #1.
            rows.slice().reverse().forEach((row, j) => {
              const i = rows.length - 1 - j;
              fx(row, [{ opacity: 0, transform: `translateX(${i % 2 ? 70 : -70}px) scale(.94)` }, { opacity: 1, transform: "none" }], { delay: 0.25 + j * 0.28, duration: 0.8 });
              c.later(0.25 + j * 0.28 + 0.15, () => audio.note(j, 0.09));
            });
            grow(root.querySelectorAll(".uw-bar__fill"), 1.0, 0.1);
            rise(root.querySelector("[data-hint]")!, 1.9);
          },
        };
      },
    });
  }

  // 5. Artista del año -----------------------------------------------------------
  const artist = r.top_artists[0];
  if (artist) {
    c.reg(artist.top_track);
    const pct = Math.round((artist.plays / total) * 100);
    const circ = 2 * Math.PI * 54;
    slides.push({
      id: "artist",
      hue: 290,
      cover: artist.cover_cache_path,
      song: sameArtist(artist.name, fav?.artist) ? fav : null,
      mood: { minor: true, bright: 0.5, density: 0.4 },
      build: () => {
        const src = thumb(artist.cover_cache_path);
        const t = artist.top_track;
        const root = shell(
          `<div class="uw-split uw-split--reverse">
             <div class="uw-col">
               ${kicker(S.artistKicker)}
               <h2 class="uw-title uw-title--xl" data-words>${escapeHtml(artist.name)}</h2>
               <div class="uw-sub" data-rise>${S.artistLine(artist.plays, Math.round(artist.listening_secs / 60))}</div>
               <div class="uw-donutrow" data-rise>
                 <svg class="uw-donut" viewBox="0 0 120 120"><circle cx="60" cy="60" r="54" class="uw-donut__bg"/><circle cx="60" cy="60" r="54" class="uw-donut__fg" stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${(circ * (1 - Math.max(0.03, pct / 100))).toFixed(1)}" transform="rotate(-90 60 60)"/></svg>
                 <div class="uw-note uw-note--big">${accentText(S.artistShare(pct))}</div>
               </div>
               ${
                 t
                   ? `<button class="uw-chiptrack" data-track="${t.id}" data-rise>
                        ${coverImg(coverImageSrc(t), "uw-cover--xs", 16)}
                        <span><small>${S.artistTop}</small><b>${escapeHtml(trackTitle(t))}</b></span>
                        <span class="uw-row__eq" aria-hidden="true"><i></i><i></i><i></i></span>
                      </button>`
                   : ""
               }
               ${nowPill()}
             </div>
             <div class="uw-coverwrap uw-coverwrap--round" data-cover data-depth="14">
               <div class="uw-orbit" aria-hidden="true"><i></i><i></i><i></i></div>
               ${coverImg(src, "uw-cover--xl", 64, true)}
               <div class="uw-coverglow"></div>
             </div>
           </div>`
        );
        return {
          el: root,
          run: () => {
            const cover = root.querySelector<HTMLElement>("[data-cover]")!;
            fx(cover, [{ opacity: 0, transform: "scale(.6)" }, { opacity: 1, transform: "none" }], { duration: 1.2, ease: SPRING });
            root.querySelectorAll<HTMLElement>(".uw-orbit i").forEach((o, i) => spin(o, 14 + i * 7, i % 2 === 1));
            rise(root.querySelector("[data-k]")!, 0.1);
            wordsIn(root.querySelector<HTMLElement>("[data-words]")!, 0.3, 0.1);
            rise(root.querySelectorAll("[data-rise]"), 0.9, 0.16, 24);
            const fg = root.querySelector<SVGElement>(".uw-donut__fg");
            if (fg) fx(fg, [{ strokeDashoffset: String(circ) }, { strokeDashoffset: (circ * (1 - Math.max(0.03, pct / 100))).toFixed(1) }], { delay: 1.1, duration: 1.5, ease: "cubic-bezier(.2,.8,.2,1)" });
            c.later(0.5, () => audio.swell(0.06));
          },
        };
      },
    });
  }

  // 6. Top artistas (burbujas) ---------------------------------------------------
  if (r.top_artists.length > 1) {
    const list = r.top_artists.slice(0, 5);
    list.forEach((a) => c.reg(a.top_track));
    const max = list[0].plays;
    slides.push({
      id: "artists",
      hue: 160,
      cover: list[1]?.cover_cache_path ?? null,
      mood: { minor: false, bright: 0.5, density: 0.5 },
      build: () => {
        const root = shell(
          `${kicker(S.artistsKicker)}
           <div class="uw-bubbles">${list
             .map((a, i) => {
               const ratio = 0.5 + 0.5 * Math.sqrt(a.plays / max);
               return `<button class="uw-bubble" ${a.top_track ? `data-track="${a.top_track.id}"` : ""} data-i="${i}" style="--r:${ratio.toFixed(3)}">
                 <span class="uw-bubble__pic">${coverImg(thumb(a.cover_cache_path), "uw-cover--fill", 30, true)}<span class="uw-bubble__rank">${i + 1}</span><span class="uw-bubble__eq uw-row__eq" aria-hidden="true"><i></i><i></i><i></i></span></span>
                 <b>${escapeHtml(a.name)}</b>
                 <small>${fmtInt(a.plays)}×</small>
               </button>`;
             })
             .join("")}</div>
           ${hint(S.artistsHint)}
           ${nowPill()}`,
          "uw-slide--center"
        );
        return {
          el: root,
          run: () => {
            rise(root.querySelector("[data-k]")!, 0);
            const bs = [...root.querySelectorAll<HTMLElement>(".uw-bubble")];
            bs.forEach((b, i) => {
              fx(b, [{ opacity: 0, transform: "translateY(60px) scale(.3)" }, { opacity: 1, transform: "none" }], { delay: 0.3 + i * 0.16, duration: 0.95, ease: SPRING });
              float(b.querySelector(".uw-bubble__pic")!, 5 + (i % 3) * 3, 3.5 + i * 0.5, i * 0.6);
              c.later(0.4 + i * 0.16, () => audio.note(i * 1, 0.08));
            });
            rise(root.querySelector("[data-hint]")!, 1.5);
          },
        };
      },
    });
  }

  // 7. Géneros (interactivo) -----------------------------------------------------
  if (r.top_genres.length > 0) {
    const genres = r.top_genres;
    genres.forEach((g) => c.reg(g.top_track));
    const g0 = genres[0];
    slides.push({
      id: "genres",
      hue: 45,
      mood: { minor: false, bright: 0.6, density: 0.5 },
      build: () => {
        const root = shell(
          `${kicker(S.genreKicker)}
           <h2 class="uw-title uw-title--xl" data-words>${escapeHtml(g0.name)}</h2>
           <div class="uw-sub" data-rise>${accentText(S.genreShare(Math.round((g0.plays / total) * 100)))}</div>
           <div class="uw-ribbon" data-ribbon>${genres.map((g, i) => `<span style="flex:${g.plays};--i:${i}" data-gi="${i}" ${g.top_track ? `data-track="${g.top_track.id}"` : ""} title="${escapeHtml(g.name)}"></span>`).join("")}</div>
           <div class="uw-genres">${genres
             .map(
               (g, i) =>
                 `<button class="uw-genre" data-gi="${i}" ${g.top_track ? `data-track="${g.top_track.id}"` : ""} style="--i:${i}"><i></i>${escapeHtml(g.name)} <small>${Math.round((g.plays / total) * 100)} %</small><span class="uw-row__eq" aria-hidden="true"><i></i><i></i><i></i></span></button>`
             )
             .join("")}</div>
           ${hint(S.genreHint)}
           ${nowPill()}`,
          "uw-slide--center"
        );
        // Al elegir un género se enciende su tramo de la cinta.
        root.querySelectorAll<HTMLElement>(".uw-genre, .uw-ribbon span").forEach((b) =>
          b.addEventListener("click", () => {
            root.querySelectorAll(".uw-ribbon span").forEach((s) => s.classList.toggle("is-on", (s as HTMLElement).dataset.gi === b.dataset.gi));
          })
        );
        return {
          el: root,
          run: () => {
            rise(root.querySelector("[data-k]")!, 0);
            wordsIn(root.querySelector<HTMLElement>("[data-words]")!, 0.2, 0.1);
            rise(root.querySelector("[data-rise]")!, 0.7);
            grow(root.querySelectorAll(".uw-ribbon span"), 0.8, 0.12, "x", 1.1);
            pop(root.querySelectorAll(".uw-genre"), 1.2, 0.1, 0.5);
            rise(root.querySelector("[data-hint]")!, 2.0);
            genres.forEach((_, i) => c.later(0.9 + i * 0.12, () => audio.note(i, 0.07)));
          },
        };
      },
    });
  }

  // 8. Álbumes (interactivo) -----------------------------------------------------
  if (r.top_albums.length >= 2) {
    const list = r.top_albums.slice(0, 6);
    list.forEach((a) => c.reg(a.top_track));
    slides.push({
      id: "albums",
      hue: 120,
      cover: list[0].cover_cache_path,
      mood: { minor: false, bright: 0.55, density: 0.5 },
      build: () => {
        const root = shell(
          `${kicker(S.albumsKicker)}
           <div class="uw-mosaic">${list
             .map((a, i) => {
               const src = thumb(a.cover_cache_path);
               return `<button class="uw-album${i === 0 ? " uw-album--lead" : ""}" ${a.top_track ? `data-track="${a.top_track.id}"` : ""} data-i="${i}">
                 ${src ? `<img src="${src}" alt="" draggable="false"/>` : `<div class="uw-cover--empty">${icon("music", 36)}</div>`}
                 <span><b>${escapeHtml(a.album)}</b><i>${escapeHtml(a.artist ?? "")}</i></span>
                 <em>${fmtInt(a.plays)}×</em>
                 <span class="uw-album__eq uw-row__eq" aria-hidden="true"><i></i><i></i><i></i></span>
               </button>`;
             })
             .join("")}</div>
           ${hint(S.albumsHint)}
           ${nowPill()}`
        );
        return {
          el: root,
          run: () => {
            rise(root.querySelector("[data-k]")!, 0);
            const al = [...root.querySelectorAll<HTMLElement>(".uw-album")];
            al.forEach((a, i) => {
              fx(a, [{ opacity: 0, transform: `translateY(${40 + (i % 3) * 20}px) rotate(${(i % 2 ? 1 : -1) * 6}deg) scale(.8)` }, { opacity: 1, transform: "none" }], {
                delay: 0.25 + i * 0.12,
                duration: 0.9,
                ease: SPRING,
              });
              c.later(0.3 + i * 0.12, () => audio.note(i + 2, 0.07));
            });
            rise(root.querySelector("[data-hint]")!, 1.4);
          },
        };
      },
    });
  }

  // 9. Época (décadas) -----------------------------------------------------------
  {
    const dec = r.decades;
    const decTotal = dec.reduce((a, x) => a + x[1], 0);
    if (dec.length >= 1 && decTotal >= Math.max(10, total * 0.3)) {
      const best = dec.reduce((a, x) => (x[1] > a[1] ? x : a), dec[0]);
      const max = best[1];
      // Todas las décadas entre la más vieja y la más nueva (las vacías quedan en cero).
      const first = dec[0][0];
      const last = dec[dec.length - 1][0];
      const all: [number, number][] = [];
      for (let y = first; y <= last; y += 10) all.push([y, dec.find((x) => x[0] === y)?.[1] ?? 0]);
      // La canción más escuchada de cada década (se toca la barra para oírla).
      const decPick = (y: number) => r.decade_tracks[dec.findIndex((x) => x[0] === y)]?.track ?? null;
      all.forEach(([y]) => c.reg(decPick(y)));
      slides.push({
        id: "decades",
        hue: 35,
        mood: { minor: true, bright: 0.35, density: 0.45 },
        build: () => {
          const root = shell(
            `${kicker(S.decadeKicker)}
             <h2 class="uw-title uw-title--xl uw-cap" data-words>${escapeHtml(S.decadeName(best[0]))}</h2>
             <div class="uw-sub" data-rise>${accentText(S.decadeLine(Math.round((best[1] / decTotal) * 100), S.decadeName(best[0])))}</div>
             <div class="uw-decades" data-rise>${all
               .map(
                 ([y, n]) =>
                   `<${decPick(y) ? "button" : "div"} class="uw-decade${y === best[0] ? " is-peak" : ""}" ${decPick(y) ? `data-track="${decPick(y)!.id}" title="${escapeHtml(trackTitle(decPick(y)!))}"` : ""}><i style="height:${n ? Math.max(5, (n / max) * 100) : 2}%"></i><b>${S.decadeShort(y)}</b><small>${n ? fmtInt(n) : ""}</small></${decPick(y) ? "button" : "div"}>`
               )
               .join("")}</div>
             ${decPick(best[0]) ? hint(S.decadeHint) : ""}
             ${nowPill()}`,
            "uw-slide--center"
          );
          return {
            el: root,
            run: () => {
              rise(root.querySelector("[data-k]")!, 0);
              wordsIn(root.querySelector<HTMLElement>("[data-words]")!, 0.2, 0.1);
              rise(root.querySelector(".uw-sub")!, 0.7);
              rise(root.querySelector(".uw-decades")!, 0.9, 0, 20);
              grow(root.querySelectorAll(".uw-decade i"), 1.1, 0.12, "y", 1.1);
              all.forEach((_, i) => c.later(1.15 + i * 0.12, () => audio.note(i, 0.07)));
              const h = root.querySelector("[data-hint]");
              if (h) rise(h, 1.8);
            },
          };
        },
      });
    }
  }

  // 10. Reloj ----------------------------------------------------------------------
  {
    const peakHour = d.peakHour;
    const max = Math.max(1, ...r.plays_by_hour);
    const R = 118;
    slides.push({
      id: "clock",
      hue: 235,
      nature: d.nature,
      mood: { minor: d.nature === "night" || d.nature === "evening", bright: d.nature === "night" ? 0.25 : d.nature === "morning" ? 0.8 : 0.55, density: 0.35 },
      build: () => {
        const spokes = r.plays_by_hour
          .map((n, h) => {
            const len = 14 + (n / max) * 92;
            return `<div class="uw-clock__spoke${h === peakHour ? " is-peak" : ""}" style="transform:rotate(${180 + h * 15}deg) translateY(${R}px)"><i style="height:${len}px"></i></div>`;
          })
          .join("");
        const root = shell(
          `<div class="uw-split">
             <div class="uw-clock" data-rise data-depth="10">
               ${spokes}
               <div class="uw-clock__hand" style="--a:${peakHour * 15}deg"><i></i></div>
               <div class="uw-clock__center"><b>${hourLabel(peakHour)}</b></div>
               <span class="uw-clock__tick" style="top:-10px;left:50%">0</span><span class="uw-clock__tick" style="top:50%;right:-14px">6</span>
               <span class="uw-clock__tick" style="bottom:-10px;left:50%">12</span><span class="uw-clock__tick" style="top:50%;left:-16px">18</span>
             </div>
             <div class="uw-col">
               ${kicker(S.clockKicker)}
               <h2 class="uw-title uw-title--xl" data-words>${hourLabel(peakHour)}</h2>
               <div class="uw-sub" data-rise>${accentText(S.clockLine(hourLabel(peakHour)))}</div>
               <div class="uw-natural" data-rise>${icon(d.nature === "night" ? "moon" : d.nature === "morning" ? "sunrise" : d.nature === "afternoon" ? "leaf" : "waves", 18)}<span>${S.clockNature[d.nature]}</span></div>
             </div>
           </div>`
        );
        return {
          el: root,
          run: () => {
            rise(root.querySelector(".uw-clock")!, 0, 0, 10);
            grow(root.querySelectorAll(".uw-clock__spoke i"), 0.3, 0.035, "y", 1);
            const hand = root.querySelector<HTMLElement>(".uw-clock__hand")!;
            fx(hand, [{ transform: "rotate(0deg)" }, { transform: `rotate(${peakHour * 15}deg)` }], { delay: 1.0, duration: 1.8, ease: "cubic-bezier(.3,.7,.2,1)" });
            rise(root.querySelector("[data-k]")!, 0.2);
            wordsIn(root.querySelector<HTMLElement>("[data-words]")!, 0.4, 0.1);
            rise(root.querySelectorAll("[data-rise]:not(.uw-clock)"), 0.9, 0.15, 24);
            for (let i = 0; i < 8; i++) c.later(1.0 + i * 0.22, () => audio.tick(i / 8));
          },
        };
      },
    });
  }

  // 11. Tu día en canciones -------------------------------------------------------
  {
    const picks = r.daypart_tracks;
    const have = picks.filter(Boolean).length;
    if (have >= 2) {
      picks.forEach((p) => c.reg(p?.track));
      const best = r.daypart_plays.indexOf(Math.max(...r.daypart_plays));
      slides.push({
        id: "dayparts",
        hue: 205,
        mood: { minor: false, bright: 0.5, density: 0.45 },
        build: () => {
          const root = shell(
            `${kicker(S.daypartKicker)}
             <div class="uw-dayparts">${picks
               .map((p, i) => {
                 if (!p) return "";
                 const t = p.track;
                 return `<button class="uw-daypart${i === best ? " is-best" : ""}" data-track="${t.id}" data-i="${i}">
                   ${DAYPART_ICONS[i]}
                   <b>${S.dayparts[i]}</b><small>${S.daypartRanges[i]}</small>
                   <span class="uw-daypart__pic">${coverImg(coverImageSrc(t), "uw-cover--fill", 26)}<span class="uw-bubble__eq uw-row__eq" aria-hidden="true"><i></i><i></i><i></i></span></span>
                   <span class="uw-daypart__t">${escapeHtml(trackTitle(t))}</span>
                   <i class="uw-daypart__a">${escapeHtml(t.artist ?? "")}</i>
                   <em>${S.daypartPlays(r.daypart_plays[i])}</em>
                 </button>`;
               })
               .join("")}</div>
             ${hint(S.daypartHint)}
             ${nowPill()}`,
            "uw-slide--center"
          );
          return {
            el: root,
            run: () => {
              rise(root.querySelector("[data-k]")!, 0);
              const cols = [...root.querySelectorAll<HTMLElement>(".uw-daypart")];
              cols.forEach((col, i) => {
                fx(col, [{ opacity: 0, transform: "translateY(70px) scale(.9)" }, { opacity: 1, transform: "none" }], { delay: 0.3 + i * 0.2, duration: 0.95, ease: SPRING });
                const ic = col.querySelector(".uw-daypart__icon");
                if (ic) fx(ic, [{ transform: "rotate(-60deg) scale(.3)", opacity: 0 }, { transform: "none", opacity: 1 }], { delay: 0.6 + i * 0.2, duration: 1, ease: SPRING });
                c.later(0.4 + i * 0.2, () => audio.note(i * 2, 0.08));
              });
              rise(root.querySelector("[data-hint]")!, 1.4);
            },
          };
        },
      });
    }
  }

  // 12. Calendario ------------------------------------------------------------------
  {
    const peakMonth = r.plays_by_month.indexOf(Math.max(...r.plays_by_month));
    const peakWeekday = r.plays_by_weekday.indexOf(Math.max(...r.plays_by_weekday));
    slides.push({
      id: "calendar",
      hue: 175,
      mood: { minor: false, bright: 0.6, density: 0.5 },
      build: () => {
        const max = Math.max(1, ...r.plays_by_month);
        const wmax = Math.max(1, ...r.plays_by_weekday);
        const cards: string[] = [];
        if (r.year !== null) cards.push(`<div class="uw-card" data-pop><span>${S.bestMonth}</span><b class="uw-cap">${S.months[peakMonth]}</b></div>`);
        cards.push(`<div class="uw-card" data-pop><span>${S.bestWeekday}</span><b class="uw-cap">${S.weekdays[peakWeekday]}</b></div>`);
        if (r.longest_streak_days > 1)
          cards.push(
            `<div class="uw-card uw-card--streak" data-pop><span>${S.streak}</span><b class="uw-cap">${S.streakDays(r.longest_streak_days)}</b>${
              r.streak_start && r.streak_end ? `<small>${dateLabel(r.streak_start)} – ${dateLabel(r.streak_end)}</small>` : ""
            }<div class="uw-streakdots">${Array.from({ length: Math.min(r.longest_streak_days, 30) }, (_, i) => `<i style="--i:${i}"></i>`).join("")}</div></div>`
          );
        if (r.busiest_day)
          cards.push(`<div class="uw-card" data-pop><span>${S.bestDay}</span><b class="uw-cap">${dateLabel(r.busiest_day.date)}</b><small>${S.dayPlays(r.busiest_day.plays)}</small></div>`);
        const root = shell(
          `${kicker(S.calendarKicker)}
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
           <div class="uw-week" data-rise>${r.plays_by_weekday
             .map((n, i) => `<div class="${i === peakWeekday ? "is-peak" : ""}"><i style="height:${Math.max(6, (n / wmax) * 100)}%"></i><span>${S.weekdays[i].slice(0, 3)}</span></div>`)
             .join("")}</div>
           <div class="uw-cards">${cards.join("")}</div>`,
          "uw-slide--center"
        );
        return {
          el: root,
          run: () => {
            rise(root.querySelector("[data-k]")!, 0);
            rise(root.querySelectorAll("[data-rise]"), 0.2, 0.15, 24);
            grow(root.querySelectorAll(".uw-month i"), 0.4, 0.06, "y", 1);
            grow(root.querySelectorAll(".uw-week i"), 0.9, 0.06, "y", 0.9);
            pop(root.querySelectorAll("[data-pop]"), 1.3, 0.16, 0.7);
            root.querySelectorAll<HTMLElement>(".uw-streakdots i").forEach((dot, i) => fx(dot, [{ transform: "scale(0)" }, { transform: "none" }], { delay: 1.7 + i * 0.04, duration: 0.4, ease: SPRING }));
            for (let i = 0; i < 5; i++) c.later(1.3 + i * 0.16, () => audio.note(i, 0.08));
          },
        };
      },
    });
  }

  // 13. El año mes a mes ----------------------------------------------------------------
  if (r.year !== null && r.month_tracks.filter(Boolean).length >= 3) {
    r.month_tracks.forEach((p) => c.reg(p?.track));
    slides.push({
      id: "months",
      hue: 150,
      mood: { minor: false, bright: 0.55, density: 0.5 },
      build: () => {
        const root = shell(
          `${kicker(S.monthsKicker)}
           <div class="uw-monthgrid" style="--cols:${Math.min(6, r.month_tracks.filter(Boolean).length)}">${r.month_tracks
             .map((p, m) => {
               if (!p) return "";
               return `<button class="uw-mtile" data-track="${p.track.id}" data-i="${m}">
                 <span class="uw-mtile__pic">${coverImg(coverImageSrc(p.track), "uw-cover--fill", 22)}<span class="uw-bubble__eq uw-row__eq" aria-hidden="true"><i></i><i></i><i></i></span></span>
                 <b>${S.monthsShort[m]}</b>
                 <span class="uw-mtile__t">${escapeHtml(trackTitle(p.track))}</span>
               </button>`;
             })
             .join("")}</div>
           ${hint(S.monthsHint)}
           ${nowPill()}`
        );
        return {
          el: root,
          run: () => {
            rise(root.querySelector("[data-k]")!, 0);
            root.querySelectorAll<HTMLElement>(".uw-mtile").forEach((t, i) => {
              fx(t, [{ opacity: 0, transform: "translateY(30px) scale(.7)" }, { opacity: 1, transform: "none" }], { delay: 0.2 + i * 0.07, duration: 0.7, ease: SPRING });
              if (!t.classList.contains("is-empty")) c.later(0.25 + i * 0.07, () => audio.note(i % 10, 0.05));
            });
            rise(root.querySelector("[data-hint]")!, 1.2);
          },
        };
      },
    });
  }

  // 14. Sesión más larga ----------------------------------------------------------------
  if (r.longest_session && r.longest_session.secs >= 600) {
    const ls = r.longest_session;
    const hours = Math.floor(ls.secs / 3600);
    const mins = Math.round((ls.secs % 3600) / 60);
    const when = new Date(ls.start * 1000);
    const dots = Math.min(ls.plays, 48);
    slides.push({
      id: "session",
      hue: 355,
      mood: { minor: true, bright: 0.45, density: 0.55 },
      build: () => {
        const root = shell(
          `${kicker(S.sessionKicker)}
           <div class="uw-giant uw-giant--num uw-time"><span data-h>0</span><small>h</small><span data-m>0</span><small>min</small></div>
           <div class="uw-sub" data-rise>${accentText(S.sessionLine(`${when.getDate()} de ${S.months[when.getMonth()]}`, ls.plays))}</div>
           <div class="uw-track" data-rise aria-hidden="true">${Array.from({ length: dots }, (_, i) => `<i style="--i:${i}"></i>`).join("")}</div>
           <div class="uw-stats" data-rise>
             <div><b>${fmtInt(r.session_count)}</b><span>${S.sessionCount}</span></div>
             <div><b>${fmtInt(Math.round(r.avg_session_secs / 60))} min</b><span>${S.sessionAvg}</span></div>
           </div>`,
          "uw-slide--center"
        );
        return {
          el: root,
          run: () => {
            rise(root.querySelector("[data-k]")!, 0);
            countUp(root.querySelector<HTMLElement>("[data-h]")!, hours, { seconds: 1.4, delay: 0.3 });
            countUp(root.querySelector<HTMLElement>("[data-m]")!, mins, { seconds: 1.8, delay: 0.4, onTick: (f) => audio.tick(f) });
            rise(root.querySelectorAll("[data-rise]"), 1.0, 0.18, 24);
            root.querySelectorAll<HTMLElement>(".uw-track i").forEach((dot, i) => {
              fx(dot, [{ opacity: 0, transform: "scale(0)" }, { opacity: 1, transform: "none" }], { delay: 1.1 + i * 0.035, duration: 0.5, ease: SPRING });
            });
            for (let i = 0; i < 8; i++) c.later(1.1 + i * 0.2, () => audio.note(i, 0.06));
          },
        };
      },
    });
  }

  // 15. Descubrimientos --------------------------------------------------------------------
  {
    const first = r.first_play;
    const last = r.last_play;
    if (r.new_artists !== null || (first && last && first.track.id !== last.track.id)) {
      c.reg(first?.track);
      c.reg(last?.track);
      slides.push({
        id: "discover",
        hue: 95,
        cover: first?.track.cover_cache_path ?? null,
        mood: { minor: false, bright: 0.65, density: 0.55 },
        build: () => {
          const moment = (label: string, m: { track: TrackRow; played_at: number }) => {
            const dt = new Date(m.played_at * 1000);
            return `<button class="uw-moment" data-track="${m.track.id}">
              ${coverImg(coverImageSrc(m.track), "uw-cover--md", 30)}
              <span><small>${label} · ${dayMonth(dt)}</small><b>${escapeHtml(trackTitle(m.track))}</b><i>${escapeHtml(m.track.artist ?? "")}</i></span>
              <span class="uw-row__eq" aria-hidden="true"><i></i><i></i><i></i></span>
            </button>`;
          };
          const root = shell(
            `${kicker(S.discoverKicker)}
             ${
               r.new_artists !== null
                 ? `<div class="uw-giant uw-giant--md" data-rise><span data-count>0</span></div>
                    <div class="uw-lead" data-rise>${S.newArtists(r.new_artists)}</div>
                    <div class="uw-note" data-rise>${S.newArtistsSub}</div>`
                 : `<div class="uw-lead" data-rise>${S.discoverLead}</div>`
             }
             <div class="uw-moments">${first ? moment(S.firstSong, first) : ""}${last && first && last.track.id !== first.track.id ? moment(S.lastSong, last) : ""}</div>
             ${nowPill()}`,
            "uw-slide--center"
          );
          return {
            el: root,
            run: () => {
              rise(root.querySelector("[data-k]")!, 0);
              rise(root.querySelectorAll("[data-rise]"), 0.2, 0.15, 24);
              const ct = root.querySelector<HTMLElement>("[data-count]");
              if (ct && r.new_artists !== null) countUp(ct, r.new_artists, { seconds: 1.4, delay: 0.4, onTick: (f) => audio.tick(f) });
              root.querySelectorAll<HTMLElement>(".uw-moment").forEach((m, i) => slideIn(m, i ? 1 : -1, 1.0 + i * 0.2));
              c.later(1.1, () => audio.sparkle());
            },
          };
        },
      });
    }
  }

  // 16. Personalidad musical ---------------------------------------------------------------
  {
    const R0 = 118;
    const cx = 170;
    const pt = (i: number, v: number) => {
      const a = (-90 + i * 60) * (Math.PI / 180);
      const rr = (v / 100) * R0;
      return [cx + rr * Math.cos(a), cx + rr * Math.sin(a)] as const;
    };
    const poly = (vals: number[]) => vals.map((v, i) => pt(i, v).map((x) => x.toFixed(1)).join(",")).join(" ");
    slides.push({
      id: "persona",
      hue: 310,
      mood: { minor: d.persona.id === "owl", bright: 0.6, density: 0.65 },
      build: () => {
        const grid = [25, 50, 75, 100].map((v) => `<polygon points="${poly(Array(6).fill(v))}" class="uw-radar__ring"/>`).join("");
        const axes = d.traits.map((_, i) => `<line x1="${cx}" y1="${cx}" x2="${pt(i, 100)[0].toFixed(1)}" y2="${pt(i, 100)[1].toFixed(1)}" class="uw-radar__axis"/>`).join("");
        const labels = d.traits
          .map((v, i) => {
            const [x, y] = pt(i, 128);
            const anchor = Math.abs(x - cx) < 6 ? "middle" : x > cx ? "start" : "end";
            void v;
            return `<text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="${anchor}" class="uw-radar__label">${S.traits[i]}<tspan class="uw-radar__val" x="${x.toFixed(1)}" dy="15">0</tspan></text>`;
          })
          .join("");
        // Nace colapsado en el centro (los valores reales se despliegan en run()).
        const dots = d.traits.map((_, i) => `<circle cx="${cx}" cy="${cx}" r="4.5" class="uw-radar__dot" data-i="${i}"/>`).join("");
        const root = shell(
          `<div class="uw-split">
             <div class="uw-radarwrap">
               <svg viewBox="-60 -16 460 372" class="uw-radar" aria-label="${S.traitsKicker}">
                 ${grid}${axes}
                 <g class="uw-radar__data"><polygon points="${poly(Array(6).fill(0))}" class="uw-radar__shape"/>${dots}</g>
                 ${labels}
               </svg>
             </div>
             <div class="uw-col">
               ${kicker(S.personaKicker)}
               <div class="uw-emblem" data-emblem>${EMBLEMS[d.persona.id]}</div>
               <h2 class="uw-title uw-title--xl" data-words>${escapeHtml(d.persona.name)}</h2>
               <p class="uw-persona" data-rise>${escapeHtml(d.persona.text)}</p>
             </div>
           </div>`
        );
        return {
          el: root,
          run: () => {
            // El gráfico se dibuja con los valores de verdad: cada vértice sale del centro hasta
            // su valor (uno tras otro, con un pequeño rebote) y los números suben con él.
            const shape = root.querySelector<SVGPolygonElement>(".uw-radar__shape")!;
            const dotEls = [...root.querySelectorAll<SVGCircleElement>(".uw-radar__dot")];
            const valEls = [...root.querySelectorAll<SVGTSpanElement>(".uw-radar__val")];
            const paint = (vals: number[]) => {
              shape.setAttribute("points", poly(vals));
              vals.forEach((v, i) => {
                const [x, y] = pt(i, Math.max(0, v));
                dotEls[i]?.setAttribute("cx", x.toFixed(1));
                dotEls[i]?.setAttribute("cy", y.toFixed(1));
                if (valEls[i]) valEls[i].textContent = String(Math.round(Math.max(0, v)));
              });
            };
            if (isStatic()) paint(d.traits);
            else {
              const f = speed();
              const t0 = performance.now() + (450 + getLead() * 1000) * f;
              const dur = 1100 * f;
              const gap = 120 * f;
              const back = (p: number) => {
                const c1 = 1.4;
                const c3 = c1 + 1;
                return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
              };
              let raf = 0;
              const tick = (now: number) => {
                const vals = d.traits.map((v, i) => {
                  const p = Math.min(1, Math.max(0, (now - t0 - i * gap) / dur));
                  return v * back(p);
                });
                paint(vals);
                if (now - t0 < dur + gap * d.traits.length) raf = requestAnimationFrame(tick);
                else paint(d.traits);
              };
              raf = requestAnimationFrame(tick);
              scope.add(() => cancelAnimationFrame(raf));
            }
            fx(root.querySelector(".uw-radar")!, [{ opacity: 0 }, { opacity: 1 }], { duration: 0.6 });
            rise(root.querySelector("[data-k]")!, 0.2);
            draw(root.querySelector("[data-emblem]")!, 0.5, 0.2, 1.5);
            const em = root.querySelector("[data-emblem]");
            if (em) float(em, 6, 4.5);
            wordsIn(root.querySelector<HTMLElement>("[data-words]")!, 0.9, 0.12);
            rise(root.querySelector(".uw-persona")!, 1.4);
            c.later(0.7, () => audio.swell(0.07));
            c.later(1.0, () => audio.sparkle());
            c.later(0.9, () => burst(c.rootEl(), { x: window.innerWidth * 0.72, y: window.innerHeight * 0.4 }, 310, 70));
          },
        };
      },
    });
  }

  // 17. Aura -------------------------------------------------------------------------------
  slides.push({
    id: "aura",
    hue: d.aura.hues[0] ?? 270,
    mood: { minor: false, bright: 0.7, density: 0.7 },
    build: () => {
      const hs = d.aura.hues;
      const root = shell(
        `<div class="uw-orbwrap" data-depth="14">
           <div class="uw-orb" style="--h1:${hs[0]};--h2:${hs[1] ?? hs[0] + 40};--h3:${hs[2] ?? hs[0] - 40};--h4:${hs[3] ?? hs[0] + 80}">
             <div class="uw-orb__spin a"><i class="b1"></i><i class="b2"></i></div>
             <div class="uw-orb__spin b"><i class="b3"></i><i class="b4"></i></div>
             <div class="uw-orb__shine"></div>
           </div>
           <span class="uw-orb__ring r1"></span><span class="uw-orb__ring r2"></span>
         </div>
         ${kicker(S.auraKicker)}
         <h2 class="uw-title uw-title--xl" data-words>${escapeHtml(d.aura.name)}</h2>
         <div class="uw-words" data-rise>${d.aura.words.map((w) => `<span>${escapeHtml(w)}</span>`).join("")}</div>
         <div class="uw-swatches" data-rise>${hs.map((h) => `<i style="background:hsl(${h} 85% 60%)"></i>`).join("")}</div>`,
        "uw-slide--center"
      );
      return {
        el: root,
        run: () => {
          const orb = root.querySelector<HTMLElement>(".uw-orbwrap")!;
          fx(orb, [{ opacity: 0, transform: "scale(.2)" }, { opacity: 1, transform: "none" }], { duration: 1.5, ease: SPRING });
          root.querySelectorAll<HTMLElement>(".uw-orb__spin").forEach((s, i) => spin(s, 16 + i * 9, i === 1));
          breathe(root.querySelector(".uw-orb")!, 1.04, 4);
          root.querySelectorAll<HTMLElement>(".uw-orb__ring").forEach((rg, i) => {
            fx(rg, [{ transform: "scale(1)", opacity: 0.5 }, { transform: "scale(1.5)", opacity: 0 }], { duration: 3.2, delay: i * 1.6, ease: "ease-out", iterations: Infinity, fill: "none" });
          });
          rise(root.querySelector("[data-k]")!, 0.8);
          wordsIn(root.querySelector<HTMLElement>("[data-words]")!, 1.0, 0.1);
          rise(root.querySelectorAll("[data-rise]"), 1.5, 0.2);
          pop(root.querySelectorAll(".uw-swatches i"), 1.9, 0.12, 0.2);
          c.later(0.4, () => audio.swell(0.08));
          c.later(1.6, () => audio.sparkle());
        },
      };
    },
  });

  // 18. Ciudades musicales -----------------------------------------------------------------
  if (d.cities.length >= 2) {
    const cities = d.cities;
    const LAT_TOP = 78;
    const LAT_SPAN = 134; // de 78° N a 56° S
    const pos = (lat: number, lon: number) => ({ x: ((lon + 180) / 360) * 100, y: ((LAT_TOP - lat) / LAT_SPAN) * 100 });
    slides.push({
      id: "cities",
      hue: 195,
      mood: { minor: false, bright: 0.6, density: 0.6 },
      build: () => {
        const pins = cities.map((m, i) => ({ m, p: pos(m.city.lat, m.city.lon), i }));
        const root = shell(
          `<div class="uw-split uw-split--wide">
             <div class="uw-mapwrap" data-rise>
               <canvas class="uw-map"></canvas>
               <svg class="uw-arcs" viewBox="0 0 1000 372" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="1.6">
                 ${pins
                   .slice(1)
                   .map((q) => {
                     const a = pins[0].p;
                     const b = q.p;
                     const ax = a.x * 10;
                     const ay = a.y * 3.72;
                     const bx = b.x * 10;
                     const by = b.y * 3.72;
                     const lift = Math.min(120, Math.hypot(bx - ax, by - ay) * 0.3);
                     return `<path data-draw pathLength="1" d="M${ax.toFixed(1)} ${ay.toFixed(1)} Q${((ax + bx) / 2).toFixed(1)} ${(((ay + by) / 2) - lift).toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}"/>`;
                   })
                   .join("")}
               </svg>
               ${pins.map((q) => `<span class="uw-pin uw-pin--${["top", "bottom", "left", "right", "top"][q.i % 5]}${q.i === 0 ? " is-lead" : ""}" data-city="${q.i}" style="left:${q.p.x}%;top:${q.p.y}%"><i></i><b>${escapeHtml(tr(q.m.city.name))}</b></span>`).join("")}
             </div>
             <div class="uw-col">
               ${kicker(S.citiesKicker)}
               <ol class="uw-citylist">${cities
                 .map(
                   (m, i) =>
                     `<li data-city="${i}"><span class="uw-citylist__n">${i + 1}</span><span><b>${escapeHtml(tr(m.city.name))}</b><small>${escapeHtml(tr(m.city.country))}</small><i>${escapeHtml(S.citiesBecause(m.artists, m.genres))}</i></span></li>`
                 )
                 .join("")}</ol>
               <div class="uw-note uw-note--small" data-rise>${S.citiesNote}</div>
             </div>
           </div>`
        );
        // Al pasar por una ciudad de la lista se enciende su pin.
        root.querySelectorAll<HTMLElement>(".uw-citylist li").forEach((li) => {
          li.addEventListener("pointerenter", () => {
            audio.note(Number(li.dataset.city) + 3, 0.05);
            root.querySelectorAll<HTMLElement>(".uw-pin").forEach((p) => p.classList.toggle("is-hot", p.dataset.city === li.dataset.city));
          });
          li.addEventListener("pointerleave", () => root.querySelectorAll(".uw-pin").forEach((p) => p.classList.remove("is-hot")));
        });
        const paintMap = () => {
          const cv = root.querySelector<HTMLCanvasElement>(".uw-map");
          if (!cv || !cv.clientWidth) return;
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          cv.width = cv.clientWidth * dpr;
          cv.height = cv.clientHeight * dpr;
          const ctx = cv.getContext("2d")!;
          ctx.scale(dpr, dpr);
          const W = cv.clientWidth;
          const H = cv.clientHeight;
          const row0 = (90 - LAT_TOP) / 2.5;
          const row1 = (90 + (LAT_SPAN - LAT_TOP)) / 2.5;
          const cell = W / MASK_W;
          const accent = getComputedStyle(root).getPropertyValue("--uw-accent") || "#fff";
          ctx.fillStyle = accent.trim() || "#fff";
          for (let rr = Math.ceil(row0); rr < Math.min(MASK_H, row1); rr++) {
            for (let col = 0; col < MASK_W; col++) {
              if (!isLand(col, rr)) continue;
              const x = (col + 0.5) * cell;
              const y = ((rr + 0.5 - row0) / (row1 - row0)) * H;
              ctx.globalAlpha = 0.42;
              ctx.beginPath();
              ctx.arc(x, y, Math.max(0.9, cell * 0.28), 0, 6.28);
              ctx.fill();
            }
          }
        };
        return {
          el: root,
          run: () => {
            paintMap();
            const onResize = () => paintMap();
            window.addEventListener("resize", onResize);
            scope.add(() => window.removeEventListener("resize", onResize));
            fx(root.querySelector(".uw-map")!, [{ opacity: 0, transform: "scale(1.06)" }, { opacity: 1, transform: "none" }], { duration: 1.2 });
            draw(root.querySelector(".uw-arcs")!, 1.1, 0.25, 1.6);
            root.querySelectorAll<HTMLElement>(".uw-pin").forEach((p, i) => {
              fx(p, [{ opacity: 0, transform: "translate(-50%,-50%) scale(0)" }, { opacity: 1, transform: "translate(-50%,-50%)" }], { delay: 0.9 + i * 0.25, duration: 0.8, ease: SPRING });
              c.later(0.95 + i * 0.25, () => audio.note(i * 2, 0.08));
            });
            rise(root.querySelector("[data-k]")!, 0.2);
            slideIn(root.querySelectorAll(".uw-citylist li"), 1, 0.5, 0.14, 50);
            rise(root.querySelector(".uw-note--small")!, 1.8);
          },
        };
      },
    });
  }

  // 19. Resumen final --------------------------------------------------------------------------
  slides.push({
    id: "summary",
    hue: top ? 250 : 262,
    cover: top?.cover_cache_path ?? null,
    mood: { minor: false, bright: 0.7, density: 0.6 },
    build: () => {
      const list = r.top_tracks.slice(0, 5);
      const src = top ? coverImageSrc(top) : "";
      const city = d.cities[0];
      const root = shell(
        `<div class="uw-poster" data-poster>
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
               ${r.top_genres[0] ? `<h3>${S.genreKicker}</h3><ol><li><b>${escapeHtml(r.top_genres[0].name)}</b></li></ol>` : ""}
             </div>
             <div class="uw-poster__nums">
               <div><b>${fmtInt(Math.round(secs / 60))}</b><span>${S.minutes}</span></div>
               <div><b>${fmtInt(r.total_plays)}</b><span>${S.plays}</span></div>
               <div><b>${escapeHtml(d.persona.name)}</b><span>${S.personaKicker.toLowerCase()}</span></div>
               <div><b>${escapeHtml(d.aura.name)}</b><span>${S.auraKicker.toLowerCase()}</span></div>
               ${city ? `<div><b>${escapeHtml(tr(city.city.name))}</b><span>${S.citiesKicker.toLowerCase()}</span></div>` : ""}
             </div>
           </div>
         </div>
         <div class="uw-actions" data-rise>
           <button class="uw-btn uw-btn--primary" data-export>${icon("upload", 16)} ${S.export}</button>
           <button class="uw-btn" data-replay>${icon("rotateCcw", 16)} ${S.replay}</button>
           <button class="uw-btn" data-close>${S.close}</button>
         </div>`,
        "uw-slide--center"
      );
      root.querySelector("[data-export]")!.addEventListener("click", (e) => c.exportMenu(e.currentTarget as HTMLElement));
      root.querySelector("[data-replay]")!.addEventListener("click", () => c.replay());
      root.querySelector("[data-close]")!.addEventListener("click", () => c.close());
      return {
        el: root,
        run: () => {
          const poster = root.querySelector<HTMLElement>("[data-poster]")!;
          fx(poster, [{ opacity: 0, transform: "translateY(60px) scale(.92) rotate(-1.5deg)" }, { opacity: 1, transform: "none" }], { duration: 1.1, ease: SPRING });
          root.querySelectorAll<HTMLElement>(".uw-poster li").forEach((li, i) => fx(li, [{ opacity: 0, transform: "translateX(-14px)" }, { opacity: 1, transform: "none" }], { delay: 0.7 + i * 0.05, duration: 0.5 }));
          wipe(root.querySelector(".uw-poster__head")!, 0.3, 0, 0.9);
          rise(root.querySelector(".uw-actions")!, 1.3);
          c.later(0.3, () => audio.swell(0.09));
          c.later(0.6, () => audio.sparkle());
          c.later(0.5, () => burst(c.rootEl(), { x: window.innerWidth / 2, y: window.innerHeight * 0.55 }, 250, 130));
        },
      };
    },
  });

  return slides;
}
