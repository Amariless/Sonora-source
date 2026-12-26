// Los temas de pantalla del modo consola: cuáles hay, cómo se llaman y cuál está elegido. Aparte de la pantalla
// para que Configuración y la bienvenida puedan ofrecerlos sin cargar el efecto CRT.
import { BUILTIN_PROFILES, type CrtProfile } from "../../lib/crt/profiles";
import { tr } from "../../lib/i18n";

export const CONSOLE_PROFILE_KEY = "sonora:consoleProfile";
export const CONSOLE_CUSTOM_KEY = "sonora:consoleCustomProfiles";
export const CONSOLE_SOUNDS_KEY = "sonora:consoleSounds";

/** Los temas que no llevan nombre de marca se muestran traducidos; el nombre guardado no cambia. */
const THEME_LABELS: Record<string, string> = {
  "Default Amber": "Ámbar de fábrica",
  "Amber Monitor": "Monitor ámbar",
  "Green Phosphor Monitor": "Monitor de fósforo verde",
  "Colour Television": "Televisor en color",
  "Worn Television": "Televisor gastado",
  "Long Persistence": "Persistencia larga",
  "Clean LCD": "LCD limpio",
  "Acid Orb": "Orbe ácido",
  "Blue Ribbon": "Cinta azul",
  "Green Core": "Núcleo verde",
  Teletext: "Teletexto",
  "VHS Rental": "Videoclub VHS",
  Oscilloscope: "Osciloscopio",
  "Pocket LCD": "Portátil LCD",
};
export const themeLabel = (name: string) => (Object.prototype.hasOwnProperty.call(THEME_LABELS, name) ? tr(THEME_LABELS[name]) : name);

export interface CustomProfile {
  name: string;
  profile: CrtProfile;
}

export function customProfiles(): CustomProfile[] {
  try {
    const list = JSON.parse(localStorage.getItem(CONSOLE_CUSTOM_KEY) ?? "[]");
    if (!Array.isArray(list)) return [];
    // Lo que le falte a un perfil propio se toma del ámbar clásico de tubo, no del tema de fábrica (que es plano).
    const tube = (BUILTIN_PROFILES.find((p) => p.name === "Default Amber") ?? BUILTIN_PROFILES[0]).profile;
    return list.map((p: CustomProfile) => ({ name: String(p.name), profile: { ...tube, ...p.profile } }));
  } catch {
    return [];
  }
}

export const allProfiles = () => [...BUILTIN_PROFILES, ...customProfiles()];

/** El perfil elegido, sin retoques. */
export function baseProfile(): CustomProfile {
  const name = localStorage.getItem(CONSOLE_PROFILE_KEY);
  return allProfiles().find((p) => p.name === name) ?? BUILTIN_PROFILES[0];
}

/** Las pantallas disponibles y la elegida, para escogerla desde fuera de la consola (bienvenida). */
export const consoleProfileChoices = () => allProfiles().map((p) => ({ value: p.name, label: themeLabel(p.name) }));
export const getConsoleProfileName = () => baseProfile().name;
export const setConsoleProfileName = (name: string) => localStorage.setItem(CONSOLE_PROFILE_KEY, name);

