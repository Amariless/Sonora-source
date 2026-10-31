// Todos los textos visibles del Unwrapped. Salen de los archivos de idioma (`src/locales/*.json`,
// claves `uw.*`): así se traducen o se corrigen sin tocar el código. Entre llaves {así} va lo que se
// resalta con el color de la diapositiva; los valores que se rellenan desde el código van como
// {nombre} (ver `lib/i18n.ts`).

import { currentLanguage, t } from "../../lib/i18n";

const locale = () => (currentLanguage() === "es" ? "es-AR" : currentLanguage());
const n = (x: number) => Math.round(x).toLocaleString(locale());
const dec = (x: number, d = 1) => x.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d });
const u = (key: string, p?: Record<string, string | number>) => t(`uw.${key}`, p);
const list = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => u(`${prefix}.${i}`));

/** Textos sueltos, sin valores: `S.close`, `S.hint`… */
const SIMPLE = [
  "title", "close", "prev", "next", "soundOn", "soundOff", "hint", "allTime", "loading", "failed",
  "introKicker", "introGo", "introSince", "introPick", "emptyBody",
  "timeKicker", "minutes", "plays", "distinctTracks", "activeDays", "compAwake",
  "songKicker", "nowPlaying", "decadeHint", "pause", "resume", "volume", "paletteLabel", "playFailed",
  "songsKicker", "songsHint", "artistKicker", "artistTop", "artistsKicker", "artistsHint",
  "genreKicker", "genreHint", "albumsKicker", "albumsHint", "decadeKicker",
  "clockKicker", "daypartKicker", "daypartHint",
  "calendarKicker", "bestMonth", "bestWeekday", "bestDay", "streak", "monthsKicker", "monthsHint",
  "sessionKicker", "sessionCount", "sessionAvg",
  "discoverKicker", "newArtistsSub", "discoverLead", "firstSong", "lastSong",
  "personaKicker", "traitsKicker", "auraKicker",
  "citiesKicker", "citiesNote", "originsLoading", "originsSkip", "offlineTitle", "offlineBody", "offlineGo", "offlineCancel",
  "summaryKicker", "summaryBy", "replay", "export", "exportTitle", "exportStory", "exportSquare", "exportPdf", "exportMd",
  "exportCsv", "exportJson", "exportCopy", "exportCopied", "exportFailed",
] as const;
type SimpleKey = (typeof SIMPLE)[number];

const simple = {} as Record<SimpleKey, string>;
for (const k of SIMPLE) Object.defineProperty(simple, k, { get: () => u(k), enumerable: true });

const extras = {
  introYear: (y: number | null) => (y === null ? u("introYearAll") : String(y)),
  introLead: (y: number | null) => (y === null ? u("introLeadAll") : u("introLeadYear")),
  emptyTitle: (y: number | null) => (y === null ? u("emptyTitleAll") : u("emptyTitleYear", { year: y })),

  timeDays: (d: number) => u("timeDays", { n: dec(d) }),
  timeHours: (h: number) => u("timeHours", { n: dec(h) }),
  compAlbums: (x: number) => ({ n: n(x), label: u("compAlbums", { count: x }) }),
  compFilms: (x: number) => ({ n: n(x), label: u("compFilms", { count: x }) }),
  compAwakeVal: (pct: number) => ({ n: `${n(pct)} %`, label: u("compAwake") }),

  songPlays: (x: number) => u("songPlays", { count: x }),
  bingeLine: (x: number, date: string) => u("bingeLine", { n: x, date }),

  artistLine: (plays: number, minutes: number) => u("artistLine", { plays: n(plays), minutes: n(minutes) }),
  artistShare: (pct: number) => u("artistShare", { pct }),
  genreShare: (pct: number) => u("genreShare", { pct }),

  decadeName: (d: number) => u("decadeName", { n: d >= 2000 ? d : d - 1900 }),
  decadeLine: (pct: number, name: string) => u("decadeLine", { pct, name }),
  decadeShort: (d: number) => (d >= 2000 ? `${d}s` : `${String(d - 1900).padStart(2, "0")}s`),

  clockLine: (h: string) => u("clockLine", { h }),
  get clockNature() {
    return {
      night: u("clockNature.night"),
      morning: u("clockNature.morning"),
      afternoon: u("clockNature.afternoon"),
      evening: u("clockNature.evening"),
    };
  },
  get dayparts() {
    return list("daypart", 4);
  },
  get daypartRanges() {
    return list("daypartRange", 4);
  },
  daypartPlays: (x: number) => u("daypartPlays", { n: n(x) }),

  streakDays: (x: number) => u("streakDays", { count: x }),
  dayPlays: (x: number) => u("dayPlays", { n: x }),
  sessionLine: (date: string, plays: number) => u("sessionLine", { date, n: plays }),
  newArtists: (x: number) => u("newArtists", { count: x }),

  get traits() {
    return list("trait", 6);
  },
  get auraColors() {
    return list("auraColor", 12);
  },
  get auraTimes() {
    return list("auraTime", 4);
  },
  auraName: (color: string, time: string) => u("auraName", { color, time }),
  get auraWords() {
    return {
      explorer: u("auraWord.explorer"),
      loyal: u("auraWord.loyal"),
      night: u("auraWord.night"),
      steady: u("auraWord.steady"),
      varied: u("auraWord.varied"),
      intense: u("auraWord.intense"),
      calm: u("auraWord.calm"),
      focused: u("auraWord.focused"),
    };
  },
  auraLine: (a: string, b: string, c: string) => `${a} · ${b} · ${c}`,
  citiesBecause: (artists: string[], genres: string[]) => {
    const parts: string[] = [];
    if (artists.length) parts.push(artists.slice(0, 2).join(` ${u("and")} `));
    if (genres.length) parts.push(u("scene", { genres: genres.slice(0, 2).join(" / ").toLowerCase() }));
    return parts.join(" · ");
  },

  exportSaved: (where: string) => u("exportSaved", { where }),

  get months() {
    return list("month", 12);
  },
  get monthsShort() {
    return list("monthShort", 12);
  },
  get weekdays() {
    return list("weekday", 7);
  },
};

// Se copian los descriptores (no los valores): los getters tienen que leer el idioma cada vez.
export const S = Object.defineProperties(simple, Object.getOwnPropertyDescriptors(extras)) as typeof simple & typeof extras;

export const fmtInt = n;
export const fmtDec = dec;
