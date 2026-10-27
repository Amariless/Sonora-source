import type { UnwrappedReport } from "../../lib/invoke";

// "Ciudades musicales": de qué ciudades salen tus artistas y qué ciudades son
// la cuna de los géneros que más escuchaste. Sonora no sabe dónde vive nadie
// que escuche lo mismo que vos (no hay servidor ni cuentas), así que esto NO es
// un ranking de oyentes: es el mapa de dónde nace tu música, armado con una
// tabla chica de orígenes que viene dentro de la app.
//
// Las coordenadas son (latitud, longitud). El mapa de fondo es una trama de
// puntos con la silueta de los continentes (datos públicos de Natural Earth).

export interface City {
  id: string;
  name: string;
  country: string;
  lat: number;
  lon: number;
}

const C = (id: string, name: string, country: string, lat: number, lon: number): City => ({ id, name, country, lat, lon });

export const CITIES: Record<string, City> = Object.fromEntries(
  [
    C("londres", "Londres", "Reino Unido", 51.51, -0.13),
    C("manchester", "Manchester", "Reino Unido", 53.48, -2.24),
    C("liverpool", "Liverpool", "Reino Unido", 53.41, -2.98),
    C("oxford", "Oxford", "Reino Unido", 51.75, -1.26),
    C("sheffield", "Sheffield", "Reino Unido", 53.38, -1.47),
    C("bristol", "Bristol", "Reino Unido", 51.45, -2.59),
    C("birmingham", "Birmingham", "Reino Unido", 52.49, -1.89),
    C("teignmouth", "Teignmouth", "Reino Unido", 50.55, -3.5),
    C("dublin", "Dublín", "Irlanda", 53.35, -6.26),
    C("seattle", "Seattle", "Estados Unidos", 47.61, -122.33),
    C("sanfrancisco", "San Francisco", "Estados Unidos", 37.77, -122.42),
    C("losangeles", "Los Ángeles", "Estados Unidos", 34.05, -118.24),
    C("nuevayork", "Nueva York", "Estados Unidos", 40.71, -74.0),
    C("chicago", "Chicago", "Estados Unidos", 41.88, -87.63),
    C("detroit", "Detroit", "Estados Unidos", 42.33, -83.05),
    C("nashville", "Nashville", "Estados Unidos", 36.16, -86.78),
    C("nuevaorleans", "Nueva Orleans", "Estados Unidos", 29.95, -90.07),
    C("memphis", "Memphis", "Estados Unidos", 35.15, -90.05),
    C("atlanta", "Atlanta", "Estados Unidos", 33.75, -84.39),
    C("minneapolis", "Mineápolis", "Estados Unidos", 44.98, -93.27),
    C("vancouver", "Vancouver", "Canadá", 49.28, -123.12),
    C("toronto", "Toronto", "Canadá", 43.65, -79.38),
    C("montreal", "Montreal", "Canadá", 45.5, -73.57),
    C("mexico", "Ciudad de México", "México", 19.43, -99.13),
    C("guadalajara", "Guadalajara", "México", 20.67, -103.35),
    C("sanjuan", "San Juan", "Puerto Rico", 18.47, -66.1),
    C("lahabana", "La Habana", "Cuba", 23.13, -82.38),
    C("kingston", "Kingston", "Jamaica", 17.97, -76.79),
    C("bogota", "Bogotá", "Colombia", 4.71, -74.07),
    C("medellin", "Medellín", "Colombia", 6.24, -75.58),
    C("barranquilla", "Barranquilla", "Colombia", 10.96, -74.8),
    C("lima", "Lima", "Perú", -12.05, -77.04),
    C("santiago", "Santiago", "Chile", -33.45, -70.67),
    C("buenosaires", "Buenos Aires", "Argentina", -34.6, -58.38),
    C("montevideo", "Montevideo", "Uruguay", -34.9, -56.16),
    C("rio", "Río de Janeiro", "Brasil", -22.91, -43.17),
    C("saopaulo", "São Paulo", "Brasil", -23.55, -46.63),
    C("salvador", "Salvador", "Brasil", -12.97, -38.5),
    C("belohorizonte", "Belo Horizonte", "Brasil", -19.92, -43.94),
    C("madrid", "Madrid", "España", 40.42, -3.7),
    C("barcelona", "Barcelona", "España", 41.39, 2.17),
    C("sevilla", "Sevilla", "España", 37.39, -5.98),
    C("lisboa", "Lisboa", "Portugal", 38.72, -9.14),
    C("paris", "París", "Francia", 48.86, 2.35),
    C("bruselas", "Bruselas", "Bélgica", 50.85, 4.35),
    C("berlin", "Berlín", "Alemania", 52.52, 13.4),
    C("dusseldorf", "Düsseldorf", "Alemania", 51.23, 6.78),
    C("viena", "Viena", "Austria", 48.21, 16.37),
    C("roma", "Roma", "Italia", 41.9, 12.5),
    C("estocolmo", "Estocolmo", "Suecia", 59.33, 18.07),
    C("reikiavik", "Reikiavik", "Islandia", 64.15, -21.94),
    C("beirut", "Beirut", "Líbano", 33.89, 35.5),
    C("elcairo", "El Cairo", "Egipto", 30.04, 31.24),
    C("lagos", "Lagos", "Nigeria", 6.52, 3.38),
    C("dakar", "Dakar", "Senegal", 14.69, -17.45),
    C("bamako", "Bamako", "Mali", 12.64, -8.0),
    C("seul", "Seúl", "Corea del Sur", 37.57, 126.98),
    C("tokio", "Tokio", "Japón", 35.68, 139.69),
    C("sidney", "Sídney", "Australia", -33.87, 151.21),
    C("melbourne", "Melbourne", "Australia", -37.81, 144.96),
    C("perth", "Perth", "Australia", -31.95, 115.86),
    C("auckland", "Auckland", "Nueva Zelanda", -36.85, 174.76),
  ].map((c) => [c.id, c])
);

/** Artista (en minúsculas y sin tildes) -> ciudad donde nació la banda o el artista. */
const ARTIST_CITY: Record<string, string> = {
  radiohead: "oxford", "thom yorke": "oxford", muse: "teignmouth", coldplay: "londres", oasis: "manchester", blur: "londres",
  "the beatles": "liverpool", beatles: "liverpool", "the rolling stones": "londres", "rolling stones": "londres",
  "pink floyd": "londres", "led zeppelin": "londres", queen: "londres", "david bowie": "londres", "the clash": "londres",
  "joy division": "manchester", "new order": "manchester", "the smiths": "manchester", "the stone roses": "manchester",
  "the 1975": "manchester", "arctic monkeys": "sheffield", "massive attack": "bristol", portishead: "bristol",
  "black sabbath": "birmingham", "judas priest": "birmingham", "iron maiden": "londres", "the who": "londres",
  "the police": "londres", "elton john": "londres", adele: "londres", "amy winehouse": "londres", "dua lipa": "londres",
  gorillaz: "londres", bastille: "londres", "florence + the machine": "londres", "florence and the machine": "londres",
  u2: "dublin", "the cranberries": "dublin", "sinead o'connor": "dublin",
  nirvana: "seattle", "pearl jam": "seattle", soundgarden: "seattle", "alice in chains": "seattle", "foo fighters": "seattle",
  "jimi hendrix": "seattle", "system of a down": "losangeles", "red hot chili peppers": "losangeles", "the doors": "losangeles",
  "guns n' roses": "losangeles", "guns n roses": "losangeles", "linkin park": "losangeles", "rage against the machine": "losangeles",
  tool: "losangeles", "kendrick lamar": "losangeles", "dr. dre": "losangeles", "snoop dogg": "losangeles", "2pac": "losangeles",
  "billie eilish": "losangeles", "foster the people": "losangeles", metallica: "sanfrancisco", "green day": "sanfrancisco",
  "the strokes": "nuevayork", "the velvet underground": "nuevayork", ramones: "nuevayork", blondie: "nuevayork",
  "jay-z": "nuevayork", nas: "nuevayork", "wu-tang clan": "nuevayork", "beastie boys": "nuevayork", "lady gaga": "nuevayork",
  madonna: "nuevayork", "bob dylan": "nuevayork", "taylor swift": "nashville", eminem: "detroit", prince: "minneapolis",
  metric: "toronto", drake: "toronto", "the weeknd": "toronto", "justin bieber": "toronto", "bbno$": "vancouver",
  "arcade fire": "montreal", "leonard cohen": "montreal",
  "daft punk": "paris", air: "paris", justice: "paris", phoenix: "paris", stromae: "bruselas", rammstein: "berlin",
  kraftwerk: "dusseldorf", bjork: "reikiavik", "sigur ros": "reikiavik", abba: "estocolmo", avicii: "estocolmo",
  maneskin: "roma", "ennio morricone": "roma",
  "soda stereo": "buenosaires", "gustavo cerati": "buenosaires", "charly garcia": "buenosaires", "luis alberto spinetta": "buenosaires",
  spinetta: "buenosaires", "los fabulosos cadillacs": "buenosaires", babasonicos: "buenosaires", divididos: "buenosaires",
  "andres calamaro": "buenosaires", "los piojos": "buenosaires", bersuit: "buenosaires", "bersuit vergarabat": "buenosaires",
  "ruben rada": "montevideo", "jorge drexler": "montevideo", "la vela puerca": "montevideo", "no te va a gustar": "montevideo",
  "el cuarteto de nos": "montevideo", "eduardo mateo": "montevideo", "daniel viglietti": "montevideo", "los shakers": "montevideo",
  "cafe tacvba": "mexico", caifanes: "mexico", mana: "guadalajara", shakira: "barranquilla", juanes: "medellin",
  "j balvin": "medellin", "karol g": "medellin", maluma: "medellin", "bad bunny": "sanjuan", "daddy yankee": "sanjuan",
  "ricky martin": "sanjuan", residente: "sanjuan", "calle 13": "sanjuan",
  "gilberto gil": "salvador", "caetano veloso": "salvador", "tom jobim": "rio", "antonio carlos jobim": "rio", "seu jorge": "rio",
  sepultura: "belohorizonte", "violeta parra": "santiago", "victor jara": "santiago", "buena vista social club": "lahabana",
  "celia cruz": "lahabana", "compay segundo": "lahabana", "bob marley": "kingston", "bob marley & the wailers": "kingston",
  "peter tosh": "kingston", "damian marley": "kingston", shaggy: "kingston", "sean paul": "kingston",
  "fela kuti": "lagos", wizkid: "lagos", "youssou n'dour": "dakar", "salif keita": "bamako",
  bts: "seul", blackpink: "seul", psy: "seul", yoasobi: "tokio", "ryuichi sakamoto": "tokio",
  fairuz: "beirut", "umm kulthum": "elcairo", "ac/dc": "sidney", inxs: "sidney", "tame impala": "perth", gotye: "melbourne",
  "kylie minogue": "melbourne", "nick cave": "melbourne", lorde: "auckland",
};

/** Género (pistas de texto, ya sin tildes y en minúsculas) -> ciudades donde se cocinó esa escena. */
const GENRE_RULES: [RegExp, string[]][] = [
  [/grunge/, ["seattle"]],
  [/trip.?hop/, ["bristol"]],
  [/k-?pop/, ["seul"]],
  [/j-?pop|city pop/, ["tokio"]],
  [/bossa|samba|mpb|pagode|brasil/, ["rio", "salvador"]],
  [/forro|axe/, ["salvador"]],
  [/tango|milonga/, ["buenosaires"]],
  [/candombe|murga/, ["montevideo"]],
  [/cumbia/, ["bogota", "buenosaires"]],
  [/reggaeton|urbano|trap latino/, ["sanjuan", "medellin"]],
  [/salsa|son cubano|bolero/, ["lahabana", "sanjuan"]],
  [/mariachi|ranchera|norteno/, ["mexico", "guadalajara"]],
  [/rock en espanol|rock latino|rock nacional/, ["buenosaires", "mexico"]],
  [/flamenco/, ["sevilla"]],
  [/fado/, ["lisboa"]],
  [/afrobeat/, ["lagos"]],
  [/reggae|ska|dancehall|dub/, ["kingston"]],
  [/techno/, ["berlin", "detroit"]],
  [/house/, ["chicago"]],
  [/electro|edm|dance|trance|synth/, ["berlin", "londres"]],
  [/ambient|chill|downtempo/, ["reikiavik"]],
  [/hip.?hop|rap/, ["nuevayork", "losangeles", "atlanta"]],
  [/r&b|rnb|soul|motown/, ["detroit", "memphis"]],
  [/funk/, ["nuevaorleans", "detroit"]],
  [/disco/, ["nuevayork"]],
  [/jazz/, ["nuevaorleans", "nuevayork", "paris"]],
  [/blues/, ["chicago", "memphis"]],
  [/country|bluegrass/, ["nashville"]],
  [/folk|celtic|celta/, ["dublin", "nashville"]],
  [/metal/, ["birmingham", "sanfrancisco"]],
  [/punk|hardcore/, ["nuevayork", "londres"]],
  [/indie|alternativ|shoegaze|dream pop|britpop/, ["manchester", "nuevayork"]],
  [/rock/, ["londres", "liverpool", "losangeles"]],
  [/classical|clasic|orquest|baroque|sinfon/, ["viena"]],
  [/opera/, ["roma"]],
  [/soundtrack|score|banda sonora|bso/, ["losangeles"]],
  [/latin|latino/, ["mexico", "bogota"]],
  [/pop/, ["londres", "estocolmo", "losangeles"]],
];

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();

export interface CityMatch {
  city: City;
  weight: number;
  /** Por qué aparece: artistas que nacieron ahí y géneros de la escena. */
  artists: string[];
  genres: string[];
}

/** Hasta 5 ciudades con más peso en el año; vacío si no se reconoce ningún artista ni género. */
export function computeCities(r: UnwrappedReport): CityMatch[] {
  const acc = new Map<string, CityMatch>();
  const get = (id: string) => {
    let m = acc.get(id);
    if (!m) acc.set(id, (m = { city: CITIES[id], weight: 0, artists: [], genres: [] }));
    return m;
  };
  for (const a of r.top_artists) {
    const id = ARTIST_CITY[fold(a.name)];
    if (!id || !CITIES[id]) continue;
    const m = get(id);
    m.weight += a.plays * 2; // lo que sale de un artista concreto pesa más que una escena en general
    m.artists.push(a.name);
  }
  for (const g of r.top_genres) {
    const name = fold(g.name);
    const rule = GENRE_RULES.find(([re]) => re.test(name));
    if (!rule) continue;
    rule[1].forEach((id, i) => {
      if (!CITIES[id]) return;
      const m = get(id);
      m.weight += (g.plays / rule[1].length) * (i === 0 ? 1.1 : 0.9);
      if (!m.genres.includes(g.name)) m.genres.push(g.name);
    });
  }
  return [...acc.values()].sort((a, b) => b.weight - a.weight || a.city.name.localeCompare(b.city.name)).slice(0, 5);
}

// --- mapa -------------------------------------------------------------------
// Máscara de tierra de 144 x 72 celdas (2,5° por celda), un bit por celda, en
// base64. Generada una vez a partir de "Natural Earth" (dominio público).
const MASK_B64 =
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPi///8DAAAAAAAAAAAAAAAACPzz//8A4AIAAAABAAAAAACABPnw//8AAAAAA4AfAAAAAADABTwA/P8AAABgAP4fAAAAAAIAPvQH/D8AAAAg2P//7x8AwP//a9wc+B8AgH+g////////z////z98+AMC4L/+////////wP///y8YeAAB8P7///////9/wP///wMGcAAAfP7//////38fgAP+/wd+AAAAfPz//////wEBAAH4/x9+AABAKP//////f8ABAADw/3//AQDw+P///////8AAAADg////AwDA/v///////wEAAADA//8vBwCA/////////wAAAADA//8/AACA/6/v////fwAAAADA//8PAACA1wf3////PwMAAADA//8HAADw4Wfv////DwEAAACA//8DAADwQPnP//9/BAEAAACA//8DAAAAD+D/////yAAAAAAA/v8BAADgD8D/////MAAAAAAA+n8AAADwf9f/////AQAAAAAA+IMAAADw///3////AQAAAAAA8IEAAAD8/7/P////AAAAAAAA4AEAAAD8/79/+P9/AQAAAAAAwBEAAAD+/3//8OcHAAAAAAAAwBsIAAD8/39/4MMLAAAAAAAAAB4AAAD+//8e4IEHAQAAAAAAAHAAAAD+//8HwIAPAAAAAAAAAAAUAAD8//8JwIAGAAAAAAAAAAD+AAD4//8PAAAABAAAAAAAAAD+AQDw/f8PAAABAAAAAAAAAAD+DwAA8P8HAIBhAAAAAAAAAAD/DwAA8P8DAABzAAAAAAAAAAD/PwAA8P8BAABzIQAAAAAAAAD//wEA8P8AAAACwQMAAAAAAAD//wMA4P8AAAAAgAcAAAAAAAD//wMA4P8AAAAAAAEAAAAAAAD+/wEA4P8AAAAAAAAAAAAAAAD+/wAA4P8IAAAAMAAAAAAAAAD4/wAA4P8MAAAAfgIAAAAAAADw/wAA4D8MAAAA/gcAAAAAAADw/wAA4D8GAADA/w8AAAAAAADwPwAAwD8GAADg/w8AAAAAAADwHwAAwB8AAADg/x8AAAAAAAD4DwAAgB8AAADA/x8AAAAAAAD4DwAAgA8AAADA/x8AAAAAAAD4BwAAgAMAAADAwR8AAAAAAAD4AQAAAAAAAAAAAA8AAAAAAAD4AAAAAAAAAAAAAARAAAAAAAA8AAAAAAAAAAAAAAQgAAAAAAA4AAAAAAAAAAAAAAAQAAAAAAAcAAAAAAAAAAAAAAAIAAAAAAAcAAAAAAAAAAAAAAAAAAAAAAAMAQAAAAAAAAAAAAAAAAAAAAAYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAABgAAAiAAAAAAAAAAAgAAAAACD+j////x8AAAAAAAB8AACg////5/////8PAAAAgP99AAD8//////////8HAOD///8PAMD///////////8BAP3///8DcPz///////////8DAPj/////EP7///////////8AAPj///////////////////8P////////////////////////////////////////////////";
export const MASK_W = 144;
export const MASK_H = 72;

let maskBits: Uint8Array | null = null;
function bits(): Uint8Array {
  if (!maskBits) {
    const bin = atob(MASK_B64);
    maskBits = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  }
  return maskBits;
}
export const isLand = (col: number, row: number) => {
  const i = row * MASK_W + col;
  return (bits()[i >> 3] & (1 << (i & 7))) !== 0;
};

/** Longitud/latitud -> posición en el mapa, en fracciones 0-1. */
export const project = (lat: number, lon: number) => ({ x: (lon + 180) / 360, y: (90 - lat) / 180 });
