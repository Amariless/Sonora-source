// Lo que se sabe de cada visualizador (favorito, lista negra, fallado, cuánto reacciona) y dónde se guarda. Uno solo
// para el modo cine y el mini reproductor: lo que se marca en uno se ve en el otro.
import measuredReactivity from "./preset-reactivity.json";

const LIKED_KEY = "sonora:likedPresets";
const BLACKLISTED_KEY = "sonora:blacklistedPresets";
const BROKEN_KEY = "sonora:brokenPresets";

function readSet(key: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) ?? "[]"));
  } catch {
    return new Set();
  }
}
function writeSet(key: string, set: Set<string>) {
  localStorage.setItem(key, JSON.stringify([...set]));
}

export const getLikedPresets = () => readSet(LIKED_KEY);
export const saveLikedPresets = (set: Set<string>) => writeSet(LIKED_KEY, set);
export const getBlacklistedPresets = () => readSet(BLACKLISTED_KEY);
export const saveBlacklistedPresets = (set: Set<string>) => writeSet(BLACKLISTED_KEY, set);

export function toggleLikedPreset(name: string) {
  const liked = getLikedPresets();
  if (!liked.delete(name)) liked.add(name);
  saveLikedPresets(liked);
}

export function hidePreset(name: string) {
  saveBlacklistedPresets(getBlacklistedPresets().add(name));
}

// Visualizadores que fallaron al cargarse o dibujarse. Se ocultan igual que la lista negra (se saltan al ciclar) pero
// quedan marcados «falló» ahí, y sacarlos de la lista negra los devuelve.
export const getBrokenPresets = () => readSet(BROKEN_KEY);
export const saveBrokenPresets = (set: Set<string>) => writeSet(BROKEN_KEY, set);

export function unmarkBroken(name: string) {
  const broken = getBrokenPresets();
  if (broken.delete(name)) saveBrokenPresets(broken);
}

export function unhidePreset(name: string) {
  const hidden = getBlacklistedPresets();
  hidden.delete(name);
  saveBlacklistedPresets(hidden);
  unmarkBroken(name);
}

// Qué tanto reacciona un preset al audio:
//  2 = reacciona claramente, 1 = apenas, 0 = corre solo como simulación.
// Para los 472 presets incluidos viene MEDIDO (`preset-reactivity.json`:
// cada uno se dibujó con silencio y con música sintética y se comparó la
// imagen). Los presets propios de la carpeta no están ahí, y para esos se
// estima leyendo sus fórmulas y shaders (menos exacto: que una fórmula
// nombre los graves no prueba que se note).
export type PresetReactivity = 0 | 1 | 2;
export const REACTIVITY_LABELS: Record<PresetReactivity, string> = { 0: "No reactivo", 1: "Reactivo", 2: "Muy reactivo" };
const AUDIO_VARS = /\b(bass|mid|treb|bass_att|mid_att|treb_att)\b/;
const reactivityCache = new WeakMap<object, PresetReactivity>();

function collectStrings(node: unknown, out: string[]) {
  if (typeof node === "string") out.push(node);
  else if (node && typeof node === "object") for (const v of Object.values(node)) collectStrings(v, out);
}

const MEASURED_REACTIVITY = measuredReactivity.levels as Record<string, PresetReactivity>;

// Categoría puesta a mano por el usuario (clic derecho en un visualizador).
// Manda sobre la medida y sobre la estimación, y sirve sobre todo para los
// presets propios.
const REACTIVITY_OVERRIDES_KEY = "sonora:presetReactivityOverrides";
export function getReactivityOverrides(): Record<string, PresetReactivity> {
  try {
    const parsed = JSON.parse(localStorage.getItem(REACTIVITY_OVERRIDES_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
export function setReactivityOverride(name: string, level: PresetReactivity | null) {
  const all = getReactivityOverrides();
  if (level === null) delete all[name];
  else all[name] = level;
  try {
    localStorage.setItem(REACTIVITY_OVERRIDES_KEY, JSON.stringify(all));
  } catch {
    /* sin almacenamiento: la categoría vale solo hasta cerrar */
  }
}

export function presetReactivity(name: string, preset: unknown): PresetReactivity {
  const manual = getReactivityOverrides()[name];
  if (manual !== undefined) return manual;
  if ((preset as { light?: unknown } | undefined)?.light) return 2; // los ligeros se dibujan a partir del audio
  const measured = MEASURED_REACTIVITY[name];
  if (measured !== undefined) return measured;
  if (!preset || typeof preset !== "object") return 0;
  const cached = reactivityCache.get(preset);
  if (cached !== undefined) return cached;
  const p = preset as { baseVals?: { wave_a?: number }; waves?: { baseVals?: { enabled?: number } }[] };
  const texts: string[] = [];
  collectStrings(preset, texts);
  let level: PresetReactivity = 0;
  if (AUDIO_VARS.test(texts.join("\n"))) level = 2;
  else if ((p.baseVals?.wave_a ?? 0) > 0.001 || (p.waves ?? []).some((w) => w.baseVals?.enabled)) level = 1;
  reactivityCache.set(preset, level);
  return level;
}
