// Los temas vivos de fábrica y las opciones que cada tema (de fábrica o instalado) deja elegir.
import aurora from "../themes/aurora.json";
import casete from "../themes/casete.json";
import lluvia from "../themes/lluvia.json";
import type { Theme } from "./invoke";
import { currentLanguage } from "./i18n";
import { manifestTheme, mergeManifest, parseManifest, type Manifest } from "./theme-manifest";

export function livingThemes(base: Theme[]): Theme[] {
  const out: Theme[] = [];
  for (const raw of [aurora, casete, lluvia]) {
    const manifest = parseManifest(raw, true);
    const parent = [...base, ...out].find((t) => t.id === manifest.extends) ?? base[0];
    if (parent) out.push(manifestTheme(manifest, parent, null, manifest.id));
  }
  return out;
}

/** La ficha que trae un tema, o `null` si no es un tema vivo. Se vuelve a validar: viene de `localStorage`. */
export function manifestOf(theme: Theme): Manifest | null {
  if (!theme.extra.manifest) return null;
  try {
    return parseManifest(JSON.parse(theme.extra.manifest), !theme.extra.dir);
  } catch {
    return null;
  }
}

export const THEME_OPTIONS_KEY = "sonora:themeOptions";
type Stored = Record<string, Record<string, boolean>>;

function stored(): Stored {
  try {
    const v = JSON.parse(localStorage.getItem(THEME_OPTIONS_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export function setThemeOption(themeId: string, optionId: string, value: boolean) {
  const all = stored();
  all[themeId] = { ...all[themeId], [optionId]: value };
  localStorage.setItem(THEME_OPTIONS_KEY, JSON.stringify(all));
}

export interface OptionView {
  id: string;
  label: string;
  value: boolean;
}

export function themeOptions(theme: Theme): OptionView[] {
  const manifest = manifestOf(theme);
  if (!manifest) return [];
  const list: { id: string; label: string; default: boolean }[] = [];
  if (manifest.bar || manifest.playButton || manifest.seek) {
    list.push({ id: "shape", label: "Usar la barra y los botones del tema", default: true });
  }
  const lang = currentLanguage();
  for (const o of manifest.options ?? []) {
    const label = typeof o.label === "string" ? o.label : (o.label[lang] ?? o.label.en ?? Object.values(o.label)[0]);
    list.push({ id: o.id, label, default: o.default });
  }
  if (manifest.sounds) list.push({ id: "sounds", label: "Sonidos del tema", default: false });
  const mine = stored()[theme.id] ?? {};
  return list.map((o) => ({ id: o.id, label: o.label, value: mine[o.id] ?? o.default }));
}

/** La ficha con las opciones del usuario puestas; también devuelve lo que suman las opciones (para los colores). */
export function effectiveManifest(theme: Theme): { manifest: Manifest; added: Partial<Manifest> } | null {
  let manifest = manifestOf(theme);
  if (!manifest) return null;
  const values = new Map(themeOptions(theme).map((o) => [o.id, o.value]));
  let added: Partial<Manifest> = {};
  for (const option of manifest.options ?? []) {
    if (values.get(option.id)) added = mergeManifest(added, option.on);
  }
  manifest = mergeManifest(manifest, added) as Manifest;
  if (values.get("shape") === false) {
    delete manifest.bar;
    delete manifest.playButton;
    delete manifest.seek;
  }
  if (!values.get("sounds")) delete manifest.sounds;
  return { manifest, added };
}
