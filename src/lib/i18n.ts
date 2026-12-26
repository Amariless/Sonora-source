// Idiomas de Sonora.
//
// Cada idioma es UN archivo JSON plano: `src/locales/<código>.json` (los que vienen con la app) o
// `<carpeta de datos>/languages/<código>.json` (los que agrega o corrige el usuario; si el código
// coincide con uno de la app, lo suyo manda). Ver `docs/idiomas.md`.
//
//   { "_meta": { "name": "English", "native": "English" },
//     "nav.settings": "Settings",           ← texto con clave: t("nav.settings")
//     "Configuración": "Settings" }         ← texto tal cual está escrito en español en la interfaz
//
// Dos maneras de traducir, que conviven:
//  - `t("clave", { valor })` para los textos armados desde el código (con números, plurales…).
//    El español base está en `locales/es.json`; lo que falte en un idioma cae al español.
//  - "Traducción por texto": los textos fijos de la interfaz (menús, botones, ayudas) se traducen
//    por su texto en español, sin tocar el código de cada pantalla. Solo dentro de las zonas
//    marcadas (`SCOPES`: nunca la biblioteca, canciones ni listas del usuario) y solo si el idioma
//    tiene una entrada con ese texto exacto.
//
// Rendimiento: en español no hace nada (cero observadores). En otro idioma, el diccionario es un
// objeto plano (una búsqueda por texto) y los cambios de la página se traducen por lotes. Cambiar
// de idioma es en vivo: se recarga el diccionario y se vuelve a pasar por las zonas abiertas.

import { api } from "./invoke";

export type Params = Record<string, string | number>;
type Dict = Record<string, string>;

export const BASE_LANG = "es";
const KEY = "sonora:language";

export interface LangInfo {
  code: string;
  name: string;
  /** Viene con la app (true) o es un archivo del usuario (false). */
  builtin: boolean;
  /** El usuario tiene un archivo propio con este código (agrega o corrige). */
  custom: boolean;
}

const bundled = import.meta.glob<{ default: Dict }>("../locales/*.json");
const bundledCode = (path: string) => path.replace(/^.*\//, "").replace(/\.json$/, "");

let base: Dict = {};
let dict: Dict = {};
let code = BASE_LANG;
let rules = new Intl.PluralRules(BASE_LANG);
const userFiles = new Map<string, Dict>();
const listeners = new Set<(code: string) => void>();

/** Zonas donde la traducción por texto está permitida (todo lo demás es contenido del usuario). */
const SCOPES = [
  ".settings-window-view",
  ".settings-window__titlebar-label",
  ".settings-window__pin",
  ".welcome",
  ".skin-explorer",
  ".titlebar",
  ".sidebar",
  ".side-panel__tabs",
  ".side-panel__lyrics-hint",
  ".player-bar",
  ".main-view h1",
  ".main-view .themes-text",
  ".main-view .theme-card",
  ".main-view .theme-grid-section__toggle",
  ".main-view .track-table thead",
  ".main-view .grouped-browser__hint",
  ".main-view .search-bar",
  ".main-view .empty-state",
  ".main-view .view-head",
  ".main-view .grouped-title",
  ".main-view .selection-bar",
  ".side-panel .queue-head",
  ".side-panel .queue-label",
  ".side-panel .queue-past-toggle",
  ".side-panel .queue-item__remove",
  ".side-panel .queue-item__grip",
  "#settings-window-close",
  ".sidebar__resize-handle",
  ".side-panel__resize-handle",
  ".grouped-browser__resize-handle",
  "body > :not(#app):not(.uw):not(script):not(style)",
].join(",");
/** Dentro de una zona, esto NUNCA se traduce (nombres de canciones, artistas, playlists…). */
const SKIP =
  "[data-no-i18n], input, textarea, .nav-item--playlist, .track-row, code, pre, .cinema__lyrics, .cinema__now-playing-title, .cinema__now-playing-artist, .lyrics-sync__lyrics-track, .lyrics-sync__title-main, .lyrics-sync__title-sub, .cover-lightbox, .edit-track-dialog__lyrics, .edit-track-dialog__lyrics-gutter";
/** Zonas que solo traducen atributos (title, placeholder…): su texto visible es contenido del usuario. */
const ATTRS_ONLY = ".player-bar";
const ATTRS = ["title", "placeholder", "aria-label", "alt"] as const;
/** Avisos de la app ("nada sonando", "sin letra") que viven donde lo demás es contenido del usuario: sí se traducen. */
const NOTICES =
  ".now-playing-mini.is-empty, .side-panel__info.is-empty, .side-panel__empty, .cinema__lyrics-solo.is-notice, .sleep-timer__menu, .lyrics-sync__pending-empty";

// --- t() -------------------------------------------------------------------------------------

const get = (key: string): string | undefined => dict[key] ?? base[key];

export function t(key: string, params?: Params): string {
  let s: string | undefined;
  if (params && typeof params.count === "number") s = get(`${key}_${rules.select(params.count)}`) ?? get(`${key}_other`);
  s ??= get(key) ?? key;
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (params[k] !== undefined ? String(params[k]) : m));
}

/** Para textos que a veces se arman a mano: devuelve la traducción de un texto en español, o el mismo texto. */
export const tr = (source: string): string => dict[source] ?? source;

export const currentLanguage = () => code;
export const onLanguageChange = (fn: (code: string) => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// --- carga ------------------------------------------------------------------------------------

function clean(raw: unknown): Dict {
  const out: Dict = {};
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!k.startsWith("_") && typeof v === "string") out[k] = v;
    }
  }
  return out;
}

const metaName = (raw: unknown, fallback: string): string => {
  const m = (raw as { _meta?: { name?: string; native?: string } } | undefined)?._meta;
  return m?.native || m?.name || fallback;
};

/** Lee los archivos de la carpeta del usuario (se puede repetir en cualquier momento para recargarlos). */
export async function reloadUserLanguages(): Promise<void> {
  userFiles.clear();
  userNames.clear();
  try {
    for (const f of await api.readUserLanguages()) {
      try {
        const raw = JSON.parse(f.text);
        const c = f.file.replace(/\.json$/i, "");
        if (c.startsWith("_")) continue; // _plantilla.json y similares no son idiomas
        userFiles.set(c, clean(raw));
        userNames.set(c, metaName(raw, c));
      } catch (e) {
        console.warn(`Sonora: el idioma ${f.file} no es un JSON válido:`, e);
      }
    }
  } catch {
    /* sin carpeta de idiomas: solo los de la app */
  }
}

const userNames = new Map<string, string>();
const builtinNames = new Map<string, string>();

async function loadBuiltin(c: string): Promise<{ dict: Dict; name: string } | null> {
  const loader = bundled[`../locales/${c}.json`];
  if (!loader) return null;
  const mod = (await loader()).default;
  return { dict: clean(mod), name: metaName(mod, c) };
}

async function buildDict(c: string): Promise<Dict> {
  // Lo del usuario manda sobre lo que trae la app (también en español: así se puede retocar el base).
  const b = c === BASE_LANG ? { dict: base } : await loadBuiltin(c);
  return { ...(b?.dict ?? {}), ...(userFiles.get(c) ?? {}) };
}

export async function listLanguages(): Promise<LangInfo[]> {
  const out = new Map<string, LangInfo>();
  out.set(BASE_LANG, { code: BASE_LANG, name: "Español", builtin: true, custom: userFiles.has(BASE_LANG) });
  for (const path of Object.keys(bundled)) {
    const c = bundledCode(path);
    if (c === BASE_LANG || c.startsWith("_")) continue;
    if (!builtinNames.has(c)) builtinNames.set(c, (await loadBuiltin(c))?.name ?? c);
    out.set(c, { code: c, name: builtinNames.get(c)!, builtin: true, custom: userFiles.has(c) });
  }
  for (const [c, name] of userNames) if (!out.has(c)) out.set(c, { code: c, name, builtin: false, custom: true });
  return [...out.values()].sort((a, b) => (a.code === BASE_LANG ? -1 : b.code === BASE_LANG ? 1 : a.name.localeCompare(b.name)));
}

/** Elección «automática»: no se guarda idioma y se sigue al del sistema. */
export const AUTO_LANG = "auto";

/** Lo que eligió la persona: un código de idioma o «automático». */
export function languageChoice(): string {
  try {
    return localStorage.getItem(KEY) ?? AUTO_LANG;
  } catch {
    return AUTO_LANG;
  }
}

/** Las opciones para elegir idioma: primero «Automático (el que de verdad se usaría)». */
export async function languageOptions(): Promise<{ code: string; name: string }[]> {
  const langs = await listLanguages();
  const detected = await detectLanguage();
  const name = langs.find((l) => l.code === detected)?.name ?? "Español";
  return [{ code: AUTO_LANG, name: t("lang.auto", { name }) }, ...langs];
}

/** El idioma del sistema, si Sonora lo tiene; si no (o si el sistema no dice ninguno), inglés. */
export async function detectLanguage(): Promise<string> {
  const have = new Set((await listLanguages()).map((l) => l.code));
  for (const l of navigator.languages ?? [navigator.language]) {
    const short = l.toLowerCase().split("-")[0];
    if (have.has(short)) return short;
  }
  return have.has("en") ? "en" : BASE_LANG;
}

let started = false;

/** Arranque: carga el español base y el idioma guardado. Llamar antes de armar la interfaz. */
export async function initI18n(): Promise<void> {
  if (started) return;
  started = true;
  base = (await loadBuiltin(BASE_LANG))?.dict ?? {};
  await reloadUserLanguages();
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {
    /* sin almacenamiento */
  }
  await apply(saved ?? (await detectLanguage()), false);
  // Otra ventana (Configuración ↔ principal) cambió el idioma.
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    void (async () => {
      const next = e.newValue ?? (await detectLanguage());
      if (next !== code) await apply(next, false);
    })();
  });
}

async function apply(c: string, persist: boolean): Promise<void> {
  const next = await buildDict(c);
  code = c;
  dict = next;
  buildPatterns();
  rules = new Intl.PluralRules(c === BASE_LANG ? "es" : c);
  document.documentElement.lang = c;
  if (persist) {
    try {
      localStorage.setItem(KEY, c);
    } catch {
      /* se aplica igual, solo no se recuerda */
    }
  }
  refreshScopes();
  for (const fn of listeners) fn(c);
}

/** Cambia de idioma en vivo (y lo recuerda). */
export async function setLanguage(c: string): Promise<void> {
  if (c !== AUTO_LANG) return apply(c, true);
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* sin almacenamiento */
  }
  await apply(await detectLanguage(), false);
}

/** Vuelve a leer los archivos del usuario y aplica el idioma actual (por si se editaron a mano). */
export async function reloadLanguages(): Promise<void> {
  await reloadUserLanguages();
  builtinNames.clear();
  await apply(code, false);
}

// --- traducción por texto (zonas) ------------------------------------------------------------------

/** Qué había escrito la app (src) y qué dejé yo en su lugar (out), para poder cambiar de idioma. */
interface Written {
  src: string;
  out: string;
}
const textLog = new WeakMap<Text, Written>();
const attrLog = new WeakMap<Element, Map<string, Written>>();
let observer: MutationObserver | null = null;
const pendingNodes = new Set<Node>();
let flushTimer = 0;
let everTranslated = false;

const inScope = (el: Element | null): boolean => !!el && (!!el.closest(NOTICES) || (!!el.closest(SCOPES) && !el.closest(SKIP)));
/** Los campos de texto no se tocan (lo que se escribe es del usuario), pero su `placeholder` y `title` sí. */
const SKIP_ATTRS = SKIP.replace("input, textarea, ", "");
const inScopeAttrs = (el: Element | null): boolean => !!el && !!el.closest(SCOPES) && !el.closest(SKIP_ATTRS);

const resolve = (log: Written | undefined, current: string) => (log && log.out === current ? log.src : current);
/** Los textos con valores variables ("Escaneando: {a}/{b}") se traducen con una plantilla: `{nombre}` captura cualquier cosa. */
interface Pattern {
  re: RegExp;
  names: string[];
  out: string;
}
let patterns: Pattern[] = [];
const buildPatterns = () => {
  patterns = [];
  for (const [k, v] of Object.entries(dict)) {
    if (!k.includes("{") || k.startsWith("uw.") || /^[\w.]+$/.test(k)) continue;
    const names: string[] = [];
    const body = k
      .replace(/[.*+?^$()|[\]\\]/g, "\\$&")
      .replace(/\{(\w+)\}/g, (_m, n: string) => {
        names.push(n);
        return "(.+?)";
      });
    patterns.push({ re: new RegExp(`^${body}$`), names, out: v });
  }
};
const fromPattern = (src: string): string | undefined => {
  for (const p of patterns) {
    const m = p.re.exec(src);
    if (m) return p.out.replace(/\{(\w+)\}/g, (_x, n: string) => m[p.names.indexOf(n) + 1] ?? `{${n}}`);
  }
  return undefined;
};
const render = (src: string) => dict[src] ?? fromPattern(src) ?? src;
/** Espacios y saltos de línea del HTML se tratan como un solo espacio. */
const norm = (s: string) => s.replace(/\s+/g, " ");
/** ¿Hay algo que traducir por texto? (En español sin archivo propio, no: cero trabajo.) */
const translating = () => code !== BASE_LANG || userFiles.has(BASE_LANG);

function translateText(node: Text) {
  const parent = node.parentElement;
  if (!inScope(parent) || (parent!.closest(ATTRS_ONLY) && !parent!.closest(NOTICES))) return;
  const raw = node.data;
  const trimmed = raw.trim();
  if (!trimmed) return;
  const src = resolve(textLog.get(node), norm(trimmed));
  const out = render(src);
  // Solo se toca el texto si cambia (así los saltos de línea originales se conservan si no hay traducción).
  if (out !== norm(trimmed)) node.data = raw.replace(trimmed, out);
  if (out !== src) textLog.set(node, { src, out });
  else textLog.delete(node);
}

function translateAttrs(el: Element) {
  if (!inScopeAttrs(el)) return;
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    if (!v) continue;
    const log = attrLog.get(el)?.get(a);
    const src = resolve(log, norm(v));
    const out = render(src);
    if (out !== norm(v)) el.setAttribute(a, out);
    let m = attrLog.get(el);
    if (out !== src) {
      if (!m) attrLog.set(el, (m = new Map()));
      m.set(a, { src, out });
    } else m?.delete(a);
  }
}

/** Recorre los textos de un subárbol, saltándose lo que es contenido del usuario. */
function walkTexts(root: Node, cb: (t: Text) => void) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.nodeType === Node.TEXT_NODE ? NodeFilter.FILTER_ACCEPT : (n as Element).matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP,
  });
  let n: Node | null = w.nextNode();
  while (n) {
    cb(n as Text);
    n = w.nextNode();
  }
}

const ATTR_SELECTOR = ATTRS.map((a) => `[${a}]`).join(",");

function translateTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) return translateText(root as Text);
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  // Fuera de toda zona traducible (filas de canciones, listas del usuario): una sola comprobación y fuera, en vez
  // de revisar cada texto y atributo. Al desplazarse por la biblioteca era el 14 % del trabajo.
  if (!el.closest(SCOPES) && !el.closest(NOTICES) && !el.querySelector(SCOPES) && !el.querySelector(NOTICES)) return;
  if (el.matches(ATTR_SELECTOR)) translateAttrs(el);
  el.querySelectorAll(ATTR_SELECTOR).forEach(translateAttrs);
  walkTexts(el, translateText);
}

function flush() {
  flushTimer = 0;
  const nodes = [...pendingNodes];
  pendingNodes.clear();
  observer?.disconnect();
  for (const n of nodes) if (n.isConnected) translateTree(n);
  observe();
}

function observe() {
  if (!document.body) return;
  if (!observer) {
    observer = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === "childList") r.addedNodes.forEach((n) => pendingNodes.add(n));
        else pendingNodes.add(r.target);
      }
      // Enseguida (antes de pintar): esperar unos ms dejaba ver el texto en español un instante al abrir algo.
      flush();
    });
  }
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] });
}

/** Vuelve a pasar por las zonas que ya están en pantalla (al cambiar de idioma). */
function refreshScopes() {
  observer?.disconnect();
  if (!document.body) return;
  if (!translating() && !everTranslated) {
    observer = null;
    return;
  }
  if (translating()) everTranslated = true;
  // También al volver al español: se restauran los textos originales.
  document.querySelectorAll(`${SCOPES},${NOTICES}`).forEach(translateTree);
  if (!translating()) {
    observer = null; // de vuelta en español: nada que vigilar
    return;
  }
  observe();
}

/** Los textos fijos de la interfaz que se ven ahora (en español), para armar o completar un idioma. */
export function collectVisibleTexts(): string[] {
  const out = new Set<string>();
  const add = (v: string | null | undefined, log?: Written) => {
    const s = resolve(log, norm((v ?? "").trim()));
    if (s.length > 1 && /[A-Za-zÁÉÍÓÚáéíóúñÑ]{2,}/.test(s) && !/^[\d\s.,:%/·–-]+$/.test(s)) out.add(s);
  };
  document.querySelectorAll(SCOPES).forEach((z) => {
    if (z.closest(SKIP)) return;
    walkTexts(z, (tx) => {
      if (!tx.parentElement?.closest(ATTRS_ONLY)) add(tx.data, textLog.get(tx));
    });
    [z, ...z.querySelectorAll(ATTR_SELECTOR)].forEach((e) => {
      if (e.closest(SKIP_ATTRS)) return;
      for (const a of ATTRS) add(e.getAttribute(a), attrLog.get(e)?.get(a));
    });
  });
  return [...out];
}

// --- herramientas para armar o corregir idiomas ------------------------------------------------------

/** Archivo para empezar un idioma nuevo: todas las claves y todos los textos de la interfaz, en español. */
export async function buildTemplate(): Promise<string> {
  const literals = ((await import("../locales/_literals.json")).default as unknown as string[]) ?? [];
  const out: Record<string, unknown> = {
    _meta: {
      name: "My language",
      native: "Mi idioma",
      author: "",
      comment: "Traduce solo lo que está a la derecha de cada línea. Lo que dejes sin traducir se verá en español.",
    },
  };
  Object.assign(out, base);
  for (const s of literals) out[s] ??= s;
  return JSON.stringify(out, null, 1);
}

/** El idioma que se está usando, completo, para corregirlo a mano (el archivo del usuario manda sobre el de la app). */
export async function buildCurrentFile(): Promise<{ file: string; text: string }> {
  const literals = ((await import("../locales/_literals.json")).default as unknown as string[]) ?? [];
  const out: Record<string, unknown> = { _meta: { name: code, native: userNames.get(code) ?? builtinNames.get(code) ?? code } };
  Object.assign(out, base);
  for (const s of literals) out[s] ??= s;
  Object.assign(out, dict);
  return { file: `${code}.json`, text: JSON.stringify(out, null, 1) };
}
