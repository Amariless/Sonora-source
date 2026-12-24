// Las letras de los temas CRT. Los nombres (TERMINESS_SCALED, IBM_3278…) son los de cool-retro-term, para que
// sus perfiles se lean tal cual. Los archivos salen de app/qml/fonts del fork con scripts/fuentes-crt.py; la
// licencia de cada uno va a su lado en assets/crt/fonts.
import atari from "../../assets/crt/fonts/atari-classic.ttf";
import bigblue from "../../assets/crt/fonts/bigblue.woff";
import departure from "../../assets/crt/fonts/departure.woff";
import firaCode from "../../assets/crt/fonts/fira-code.woff";
import hack from "../../assets/crt/fonts/hack.woff";
import ibm3278 from "../../assets/crt/fonts/ibm-3278.woff";
import ibmVga from "../../assets/crt/fonts/ibm-vga.ttf";
import iosevka from "../../assets/crt/fonts/iosevka.woff";
import jetbrains from "../../assets/crt/fonts/jetbrains-mono.woff";
import petMe64 from "../../assets/crt/fonts/pet-me-64.ttf";
import petMe from "../../assets/crt/fonts/pet-me.ttf";
import printChar from "../../assets/crt/fonts/print-char-21.ttf";
import terminess from "../../assets/crt/fonts/terminess.woff";

export interface CrtFont {
  label: string;
  url: string;
  /** Alto de la letra en píxeles del contenido (la pantalla mide unos 440). */
  size: number;
  /** Las de 8×8 se dibujan al doble de alto, como en una pantalla de la época. */
  width: number;
}

export const CRT_FONTS: Record<string, CrtFont> = {
  TERMINESS_SCALED: { label: "Terminess", url: terminess, size: 15, width: 1 },
  BIGBLUE_TERMINAL_SCALED: { label: "BigBlue Terminal", url: bigblue, size: 12, width: 1 },
  DEPARTURE_MONO_SCALED: { label: "Departure Mono", url: departure, size: 14, width: 1 },
  IBM_VGA_8x16: { label: "IBM VGA 8x16", url: ibmVga, size: 16, width: 1 },
  IBM_3278: { label: "IBM 3278", url: ibm3278, size: 16, width: 1 },
  COMMODORE_PET_SCALED: { label: "Commodore PET", url: petMe, size: 16, width: 0.5 },
  COMMODORE_64_SCALED: { label: "Commodore 64", url: petMe64, size: 16, width: 0.5 },
  APPLE_II_SCALED: { label: "Apple ][", url: printChar, size: 16, width: 0.5 },
  ATARI_400_SCALED: { label: "Atari 400-800", url: atari, size: 16, width: 0.5 },
  HACK: { label: "Hack", url: hack, size: 14, width: 1 },
  FIRA_CODE: { label: "Fira Code", url: firaCode, size: 14, width: 1 },
  IOSEVKA: { label: "Iosevka", url: iosevka, size: 15, width: 1 },
  JETBRAINS_MONO: { label: "JetBrains Mono", url: jetbrains, size: 14, width: 1 },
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
