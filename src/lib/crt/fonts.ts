// Las letras de los temas CRT. Los nombres (TERMINESS_SCALED, IBM_3278…) son los de cool-retro-term, para que
// sus perfiles se lean tal cual. Los archivos salen de app/qml/fonts del fork con scripts/fuentes-crt.py; la
// licencia de cada uno va a su lado en assets/crt/fonts.
// Con `glob` y no con `import`: quien empaquete en una distribución puede borrar las letras que no son libres
// (ver README) y la app sigue compilando.
const FILES = import.meta.glob("../../assets/crt/fonts/*.{ttf,woff}", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

export interface CrtFont {
  label: string;
  url: string;
  /** Alto de la letra en píxeles del contenido (la pantalla mide unos 440). */
  size: number;
  /** Las de 8×8 se dibujan al doble de alto, como en una pantalla de la época. */
  width: number;
}

/** Si falta el archivo, el tema usa la letra por defecto (con sus medidas). */
function crtFont(label: string, file: string, size: number, width: number): CrtFont {
  const url = FILES[`../../assets/crt/fonts/${file}`];
  return url ? { label, url, size, width } : { label, url: FILES["../../assets/crt/fonts/terminess.woff"], size: 15, width: 1 };
}

export const CRT_FONTS: Record<string, CrtFont> = {
  TERMINESS_SCALED: crtFont("Terminess", "terminess.woff", 15, 1),
  BIGBLUE_TERMINAL_SCALED: crtFont("BigBlue Terminal", "bigblue.woff", 12, 1),
  DEPARTURE_MONO_SCALED: crtFont("Departure Mono", "departure.woff", 14, 1),
  IBM_VGA_8x16: crtFont("IBM VGA 8x16", "ibm-vga.ttf", 16, 1),
  IBM_3278: crtFont("IBM 3278", "ibm-3278.woff", 16, 1),
  COMMODORE_PET_SCALED: crtFont("Commodore PET", "pet-me.ttf", 16, 0.5),
  COMMODORE_64_SCALED: crtFont("Commodore 64", "pet-me-64.ttf", 16, 0.5),
  APPLE_II_SCALED: crtFont("Apple ][", "print-char-21.ttf", 16, 0.5),
  ATARI_400_SCALED: crtFont("Atari 400-800", "atari-classic.ttf", 16, 0.5),
  HACK: crtFont("Hack", "hack.woff", 14, 1),
  FIRA_CODE: crtFont("Fira Code", "fira-code.woff", 14, 1),
  IOSEVKA: crtFont("Iosevka", "iosevka.woff", 15, 1),
  JETBRAINS_MONO: crtFont("JetBrains Mono", "jetbrains-mono.woff", 14, 1),
};

export const DEFAULT_CRT_FONT = "TERMINESS_SCALED";

/** El nombre de una letra de un perfil de fuera, o `null` si no la tenemos. */
export function knownFont(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const key = name === "TERMINESS" ? DEFAULT_CRT_FONT : name;
  return Object.prototype.hasOwnProperty.call(CRT_FONTS, key) ? key : null;
}

const loaded = new Map<string, Promise<string>>();

/** Carga la letra (una vez) y devuelve su familia CSS. */
export function loadCrtFont(name: string): Promise<string> {
  const key = knownFont(name) ?? DEFAULT_CRT_FONT;
  let ready = loaded.get(key);
  if (!ready) {
    const family = `crt-${key}`;
    const face = new FontFace(family, `url(${JSON.stringify(CRT_FONTS[key].url)})`);
    document.fonts.add(face);
    ready = face.load().then(
      () => family,
      (err) => {
        console.warn("No se pudo cargar la letra CRT", key, err);
        return family;
      }
    );
    loaded.set(key, ready);
  }
  return ready;
}
