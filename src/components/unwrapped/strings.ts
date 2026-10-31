// Todos los textos visibles del Unwrapped, juntos para poder traducirlos de una vez.
// Entre llaves {así} va lo que se resalta con el color de la diapositiva.

const n = (x: number) => Math.round(x).toLocaleString("es-AR");
const dec = (x: number, d = 1) => x.toFixed(d).replace(".", ",");

export const S = {
  title: "Sonora Unwrapped",
  close: "Cerrar",
  prev: "Anterior",
  next: "Siguiente",
  soundOn: "Sonido activado",
  soundOff: "Sonido apagado",
  hint: "← → para moverte · M para silenciar · Esc para salir",
  allTime: "Todo",
  loading: "Calculando tu resumen…",
  failed: "No se pudo calcular tu resumen.",

  introKicker: "Sonora Unwrapped",
  introYear: (y: number | null) => (y === null ? "Todo" : String(y)),
  introLead: (y: number | null) => (y === null ? "tu historia musical" : "tu año en Sonora"),
  introGo: "Empezar",
  introSince: "Contado desde que Sonora guarda cuándo suena cada canción.",
  introPick: "Elegí qué período ver",
  emptyTitle: (y: number | null) => (y === null ? "Todavía no hay nada que contar" : `Sin reproducciones en ${y}`),
  emptyBody: "Cuando escuches música en Sonora, acá va a aparecer tu resumen.",

  timeKicker: "Este tiempo escuchaste",
  minutes: "minutos",
  timeDays: (d: number) => `{${dec(d)} días} de música sin parar`,
  timeHours: (h: number) => `{${dec(h)} horas} de música sin parar`,
  compAlbums: (x: number) => ({ n: n(x), label: x === 1 ? "álbum entero" : "álbumes enteros" }),
  compFilms: (x: number) => ({ n: n(x), label: x === 1 ? "película de 2 horas" : "películas de 2 horas" }),
  compAwake: (pct: number) => ({ n: `${n(pct)} %`, label: "de tus horas despierto, los días que hubo música" }),
  plays: "reproducciones",
  distinctTracks: "canciones distintas",
  activeDays: "días con música",

  songKicker: "Tu canción del año",
  songPlays: (x: number) => (x === 1 ? "vez" : "veces"),
  bingeLine: (x: number, date: string) => `Un ${date} la pusiste {${x} veces} en el mismo día`,
  nowPlaying: "Sonando",
  pause: "Pausar",
  resume: "Seguir",
  volume: "Volumen",
  paletteLabel: "Paleta",
  playFailed: "No se pudo reproducir esa canción acá",

  songsKicker: "Tu top de canciones",
  songsHint: "Tocá una canción para escucharla",
  artistKicker: "Tu artista del año",
  artistLine: (plays: number, minutes: number) => `${n(plays)} reproducciones · ${n(minutes)} minutos`,
  artistShare: (pct: number) => `{${pct} %} de todo lo que escuchaste`,
  artistTop: "Su canción más escuchada",
  artistsKicker: "Tus artistas",
  artistsHint: "Tocá un artista para escuchar su canción más escuchada",

  genreKicker: "Tu género del año",
  genreShare: (pct: number) => `{${pct} %} de lo que escuchaste`,
  genreHint: "Tocá un género para escuchar su canción más escuchada",
  albumsKicker: "Tus álbumes",
  albumsHint: "Tocá un álbum para escuchar su canción más escuchada",

  decadeKicker: "Tu época",
  decadeName: (d: number) => (d >= 2000 ? `los ${d}` : `los ${d - 1900}`),
  decadeLine: (pct: number, name: string) => `{${pct} %} de lo que escuchaste salió en ${name}`,
  decadeShort: (d: number) => (d >= 2000 ? `${d}s` : `${String(d - 1900).padStart(2, "0")}s`),

  clockKicker: "Tu hora",
  clockLine: (h: string) => `Tu música suena más fuerte a las {${h}}`,
  clockNature: {
    night: "De noche, con grillos de fondo",
    morning: "De mañana, con pájaros de fondo",
    afternoon: "De tarde, con brisa de fondo",
    evening: "Al atardecer, con campanillas de fondo",
  },
  daypartKicker: "Tu día en canciones",
  dayparts: ["Madrugada", "Mañana", "Tarde", "Noche"],
  daypartRanges: ["0 a 6 h", "6 a 12 h", "12 a 19 h", "19 a 24 h"],
  daypartHint: "Tocá una para escucharla",
  daypartPlays: (x: number) => `${n(x)} reproducciones`,

  calendarKicker: "Tu calendario",
  bestMonth: "Tu mes",
  bestWeekday: "Tu día",
  bestDay: "Tu día más intenso",
  streak: "Tu racha",
  streakDays: (x: number) => `${x} ${x === 1 ? "día" : "días"} seguidos`,
  dayPlays: (x: number) => `${x} canciones`,
  monthsKicker: "Tu año, mes a mes",
  monthsHint: "Tocá un mes para escuchar su canción",
  sessionKicker: "Tu sesión más larga",
  sessionLine: (date: string, plays: number) => `El ${date}, con {${plays} canciones} seguidas`,
  sessionCount: "sesiones de escucha",
  sessionAvg: "promedio por sesión",

  discoverKicker: "Descubrimientos",
  newArtists: (x: number) => (x === 1 ? "artista nuevo" : "artistas nuevos"),
  newArtistsSub: "que antes no habías escuchado",
  discoverLead: "Tu año, de punta a punta",
  firstSong: "Empezaste con",
  lastSong: "Lo último que sonó",

  personaKicker: "Tu personalidad musical",
  traitsKicker: "Así sos cuando escuchás",
  traits: ["Exploración", "Lealtad", "Nocturnidad", "Constancia", "Variedad", "Intensidad"],
  auraKicker: "Tu aura musical",
  auraColors: ["rojo", "naranja", "ámbar", "lima", "verde", "turquesa", "celeste", "azul", "índigo", "violeta", "magenta", "rosa"],
  auraTimes: ["nocturna", "matinal", "solar", "crepuscular"],
  auraName: (color: string, time: string) => `Aura ${color} ${time}`,
  auraWords: {
    explorer: "Curiosa",
    loyal: "Leal",
    night: "Nocturna",
    steady: "Constante",
    varied: "Ecléctica",
    intense: "Intensa",
    calm: "Serena",
    focused: "Enfocada",
  },
  auraLine: (a: string, b: string, c: string) => `${a} · ${b} · ${c}`,
  citiesKicker: "Tus ciudades musicales",
  citiesNote: "De dónde nacieron tus artistas y las escenas de tus géneros. No es un ranking de oyentes: Sonora no sabe dónde vive nadie más.",
  citiesBecause: (artists: string[], genres: string[]) => {
    const parts: string[] = [];
    if (artists.length) parts.push(artists.slice(0, 2).join(" y "));
    if (genres.length) parts.push(`escena ${genres.slice(0, 2).join(" / ").toLowerCase()}`);
    return parts.join(" · ");
  },

  summaryKicker: "Tu resumen",
  summaryBy: "Hecho en Sonora",
  replay: "Verlo de nuevo",
  export: "Compartir / exportar",
  exportTitle: "Guardar tu resumen",
  exportStory: "Imagen para historias (PNG)",
  exportSquare: "Imagen cuadrada (PNG)",
  exportPdf: "Documento (PDF)",
  exportMd: "Texto con formato (Markdown)",
  exportCsv: "Hoja de cálculo (CSV)",
  exportJson: "Todos los datos (JSON)",
  exportCopy: "Copiar como texto",
  exportSaved: (where: string) => `Guardado en ${where}`,
  exportCopied: "Copiado al portapapeles",
  exportFailed: "No se pudo guardar el archivo",

  months: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
  monthsShort: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  weekdays: ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"],
};

export const fmtInt = n;
export const fmtDec = dec;
