// Punto 4 (ronda H, continuación): lista de géneros predeterminada para el
// filtro de género del menú "⋮" — nombres sacados de la whitelist real de
// géneros de Alejo Tools (MusicMetadataUpdater/genres.json), que es la
// fuente de verdad de qué géneros puede tener una canción del usuario.
// Solo se toma "name" de cada entrada (los aliases son para que ESE otro
// programa reconozca variantes al escribir metadata, acá alcanza con un
// nombre por género para elegir en una lista).
export const BUILTIN_GENRES: string[] = [
  "Rock",
  "Classic Rock",
  "Hard Rock",
  "Soft Rock",
  "Alternative Rock",
  "Indie Rock",
  "Punk Rock",
  "Post-Punk",
  "Pop Punk",
  "Garage Rock",
  "Psychedelic Rock",
  "Progressive Rock",
  "Art Rock",
  "Glam Rock",
  "Southern Rock",
  "Blues Rock",
  "Folk Rock",
  "Surf Rock",
  "Math Rock",
  "Post-Rock",
  "Space Rock",
  "Stoner Rock",
  "Grunge",
  "Emo",
  "Screamo",
  "Gothic Rock",
  "Industrial Rock",
  "Rap Rock",
  "Rock en Español",
  "Rockabilly",
  "Yacht Rock",
  "Krautrock",
  "Noise Rock",
  "Shoegaze",
  "Britpop",
  "Arena Rock",
  "Roots Rock",
  "Post-Hardcore",
  "Hardcore Punk",
  "Crust Punk",
  "Ska Punk",
  "Horror Punk",
  "Riot Grrrl",
  "Metal",
  "Heavy Metal",
  "Thrash Metal",
  "Death Metal",
  "Black Metal",
  "Doom Metal",
  "Power Metal",
  "Progressive Metal",
  "Nu Metal",
  "Metalcore",
  "Deathcore",
  "Symphonic Metal",
  "Folk Metal",
  "Groove Metal",
  "Sludge Metal",
  "Industrial Metal",
  "Glam Metal",
  "Speed Metal",
  "Gothic Metal",
  "Melodic Death Metal",
  "Viking Metal",
  "Post-Metal",
  "Pop",
  "Pop Rock",
  "Dance Pop",
  "Synth-pop",
  "Electropop",
  "Dream Pop",
  "Indie Pop",
  "Teen Pop",
  "Bubblegum Pop",
  "Art Pop",
  "Bedroom Pop",
  "K-Pop",
  "J-Pop",
  "C-Pop",
  "Mandopop",
  "Cantopop",
  "Europop",
  "City Pop",
  "Power Pop",
  "Chamber Pop",
  "Hip-Hop",
  "Rap",
  "Trap",
  "Drill",
  "Boom Bap",
  "Gangsta Rap",
  "Conscious Hip-Hop",
  "Old School Hip-Hop",
  "Southern Hip-Hop",
  "East Coast Hip-Hop",
  "West Coast Hip-Hop",
  "Cloud Rap",
  "Emo Rap",
  "Latin Trap",
  "Grime",
  "UK Drill",
  "Hyphy",
  "Horrorcore",
  "Jazz Rap",
  "R&B",
  "Contemporary R&B",
  "Soul",
  "Neo-Soul",
  "Funk",
  "Motown",
  "Quiet Storm",
  "New Jack Swing",
  "Doo-wop",
  "Electronic",
  "EDM",
  "House",
  "Deep House",
  "Tech House",
  "Progressive House",
  "Electro House",
  "Tropical House",
  "Techno",
  "Trance",
  "Progressive Trance",
  "Psytrance",
  "Drum & Bass",
  "Dubstep",
  "Future Bass",
  "Downtempo",
  "Ambient",
  "Dark Ambient",
  "IDM",
  "Synthwave",
  "Vaporwave",
  "Chillwave",
  "Lo-Fi",
  "Breakbeat",
  "Big Beat",
  "Electro",
  "Disco",
  "Nu-Disco",
  "Eurodance",
  "Hardstyle",
  "UK Garage",
  "Jungle",
  "Industrial",
  "Glitch",
  "Chillout",
  "Electroclash",
  "Witch House",
  "Future Funk",
  "New Age",
  "Jazz",
  "Smooth Jazz",
  "Bebop",
  "Swing",
  "Cool Jazz",
  "Free Jazz",
  "Jazz Fusion",
  "Latin Jazz",
  "Vocal Jazz",
  "Big Band",
  "Dixieland",
  "Acid Jazz",
  "Bossa Nova",
  "Nu Jazz",
  "Gypsy Jazz",
  "Blues",
  "Delta Blues",
  "Chicago Blues",
  "Electric Blues",
  "Country Blues",
  "Country",
  "Country Pop",
  "Outlaw Country",
  "Bluegrass",
  "Americana",
  "Folk",
  "Contemporary Folk",
  "Indie Folk",
  "Singer-Songwriter",
  "Alt-Country",
  "Honky Tonk",
  "Western Swing",
  "Classical",
  "Baroque",
  "Romantic",
  "Opera",
  "Chamber Music",
  "Orchestral",
  "Contemporary Classical",
  "Minimalism",
  "Choral",
  "Renaissance",
  "Medieval",
  "Neoclassical",
  "Salsa",
  "Bachata",
  "Merengue",
  "Reggaetón",
  "Cumbia",
  "Vallenato",
  "Bolero",
  "Latin Pop",
  "Latin Rock",
  "Samba",
  "Tango",
  "Ranchera",
  "Mariachi",
  "Banda",
  "Corridos",
  "Norteño",
  "Dembow",
  "Tejano",
  "Flamenco",
  "Son Cubano",
  "Timba",
  "Cha-cha-chá",
  "Reggae",
  "Dancehall",
  "Dub",
  "Ska",
  "Rocksteady",
  "Roots Reggae",
  "Reggae Fusion",
  "Afrobeat",
  "Afropop",
  "Highlife",
  "Soukous",
  "Celtic",
  "Klezmer",
  "Bhangra",
  "Qawwali",
  "Fado",
  "Balkan Music",
  "World Music",
  "Gospel",
  "Christian Rock",
  "Contemporary Christian",
  "Christian Hip-Hop",
  "Worship",
  "Soundtrack",
  "Video Game Music",
  "Musical",
  "TV Theme",
  "Anime",
  "Easy Listening",
  "Lounge",
  "Exotica",
  "Oldies",
  "Spoken Word",
  "Comedy",
  "A Cappella",
  "Instrumental",
];

const CUSTOM_GENRES_KEY = "sonora:customGenres";

export function getCustomGenres(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_GENRES_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((g): g is string => typeof g === "string") : [];
  } catch {
    return [];
  }
}

function saveCustomGenres(list: string[]): void {
  localStorage.setItem(CUSTOM_GENRES_KEY, JSON.stringify(list));
}

// Punto (pedido del usuario): "haz que no importe para los generos las
// mayusculas, tildes y cosas asi" — "Rock", "rock" y "ROCK" (o "Cumbia" y
// "Cumbiá", con o sin tilde) tienen que contar como el mismo género tanto
// al comparar/filtrar como al armar la lista adaptativa de abajo. Quitar
// diacríticos vía NFD es el truco estándar: separa cada letra acentuada en
// "letra base + marca de acento" como dos caracteres, y el regex se queda
// solo con la marca para borrarla.
// Construido con RegExp + fromCharCode (nunca esos caracteres tipeados
// directo en un regex literal) a propósito: son caracteres combinantes de
// verdad — un literal en el código fuente corre el riesgo de que
// cualquier paso intermedio que normalice/edite el archivo de texto se
// los "aplique" a la letra de al lado en vez de dejarlos como el patrón
// del regex.
const DIACRITIC_MARKS_RE = new RegExp(`[${String.fromCharCode(0x0300)}-${String.fromCharCode(0x036f)}]`, "g");

export function normalizeGenreKey(s: string): string {
  return s.normalize("NFD").replace(DIACRITIC_MARKS_RE, "").toLowerCase().trim();
}

export function isCustomGenre(name: string): boolean {
  const key = normalizeGenreKey(name);
  return getCustomGenres().some((g) => normalizeGenreKey(g) === key);
}

/** Agrega un género personalizado — no hace nada si ya existe (predeterminado o custom). */
export function addCustomGenre(name: string): void {
  const trimmed = name.trim();
  if (!trimmed) return;
  const key = normalizeGenreKey(trimmed);
  if (getAllGenres().some((g) => normalizeGenreKey(g) === key)) return;
  saveCustomGenres([...getCustomGenres(), trimmed]);
}

export function removeCustomGenre(name: string): void {
  const key = normalizeGenreKey(name);
  saveCustomGenres(getCustomGenres().filter((g) => normalizeGenreKey(g) !== key));
}

/** Predeterminados + personalizados, en ese orden (los personalizados quedan al final, recién agregados). */
export function getAllGenres(): string[] {
  return [...BUILTIN_GENRES, ...getCustomGenres()];
}

export interface AdaptiveGenreList {
  /** Géneros con al menos una canción en la biblioteca — lo que de verdad
   *  importa mostrar primero, en vez de una lista fija de cientos de
   *  géneros que el usuario nunca va a tener todos. */
  detected: string[];
  /** Del catálogo (predeterminados + propios), los que no tiene ninguna
   *  canción todavía — se muestran aparte, colapsados, para no perder la
   *  lista de referencia pero sin que tape lo que sí es útil filtrar. */
  unused: string[];
}

// Punto (pedido del usuario): "hazlo adaptativo a los generos de las
// canciones detectadas, no con esa lista de generos, estos se pueden
// dejar, pero bajo un dropdown al final que diga algo como 'sin
// canciones'". `trackGenres` es el campo `genre` crudo de cada canción de
// la biblioteca (tal cual viene del archivo, sin tocar) — se arma un mapa
// normalizado → nombre a mostrar, prefiriendo el nombre "prolijo" del
// catálogo si existe uno que coincide (mismo género, pero con
// mayúsculas/tildes consistentes) en vez del texto crudo del tag.
export function buildAdaptiveGenreList(trackGenres: (string | null | undefined)[]): AdaptiveGenreList {
  const catalog = getAllGenres();
  const catalogByKey = new Map<string, string>();
  for (const g of catalog) catalogByKey.set(normalizeGenreKey(g), g);

  const detectedByKey = new Map<string, string>();
  for (const raw of trackGenres) {
    const trimmed = (raw ?? "").trim();
    if (!trimmed) continue;
    const key = normalizeGenreKey(trimmed);
    if (detectedByKey.has(key)) continue;
    detectedByKey.set(key, catalogByKey.get(key) ?? trimmed);
  }

  const detected = [...detectedByKey.values()].sort((a, b) => a.localeCompare(b, "es"));
  const unused = catalog.filter((g) => !detectedByKey.has(normalizeGenreKey(g))).sort((a, b) => a.localeCompare(b, "es"));
  return { detected, unused };
}
