import type { Theme } from "./invoke";

type ColorTokens = Theme["colors"];
type TokenKey = keyof ColorTokens;

// Punto 15 (ronda C): antes "personalizar" un tema nativo creaba un tema
// NUEVO entero (copiaba el original con otro id y lo guardaba en
// sonora:importedThemes) — la grilla de temas se llenaba de variantes
// "Frutiger Aero (personalizado)" sueltas. Ahora un recolor es sencillamente
// un override de algunos tokens de color GUARDADO POR ID DE TEMA, aplicado
// encima del tema base cada vez que se resuelve (ver theme-engine.ts) — no
// hay tema nuevo, ni entrada nueva en la grilla. Las plantillas (variantes
// de recolor guardadas con nombre) viven en la misma caja de personalizar,
// separadas por tema (punto 17: "por tipo de tema") — cada theme.id tiene su
// propia lista, así que Frutiger Aero y Windows 7 no se pisan entre sí.
export interface RecolorTemplate {
  id: string;
  name: string;
  colors: Partial<ColorTokens>;
}

const TEMPLATES_KEY = "sonora:themeRecolorTemplates";
const ACTIVE_KEY = "sonora:themeRecolorActive";

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const DEFAULT_CUSTOMIZABLE: TokenKey[] = ["accent", "accent_secondary"];

/** Qué tokens de color se pueden tocar para este tema — algunos temas
 * (PS2) casi no tienen margen, otros (Frutiger Aero) tienen varios. */
export function getCustomizableTokens(theme: Theme): TokenKey[] {
  const raw = theme.extra["customizable_tokens"];
  if (!raw) return DEFAULT_CUSTOMIZABLE;
  const keys = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is TokenKey => s.length > 0);
  return keys.length > 0 ? keys : DEFAULT_CUSTOMIZABLE;
}

export function getActiveRecolor(themeId: string): Partial<ColorTokens> {
  return readJson<Record<string, Partial<ColorTokens>>>(ACTIVE_KEY, {})[themeId] ?? {};
}

export function setActiveRecolor(themeId: string, colors: Partial<ColorTokens>): void {
  const all = readJson<Record<string, Partial<ColorTokens>>>(ACTIVE_KEY, {});
  all[themeId] = colors;
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(all));
}

export function clearActiveRecolor(themeId: string): void {
  const all = readJson<Record<string, Partial<ColorTokens>>>(ACTIVE_KEY, {});
  delete all[themeId];
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(all));
}

export function getTemplates(themeId: string): RecolorTemplate[] {
  return readJson<Record<string, RecolorTemplate[]>>(TEMPLATES_KEY, {})[themeId] ?? [];
}

export function saveTemplate(themeId: string, name: string, colors: Partial<ColorTokens>): void {
  const all = readJson<Record<string, RecolorTemplate[]>>(TEMPLATES_KEY, {});
  const list = all[themeId] ?? [];
  list.push({ id: `${Date.now()}`, name, colors });
  all[themeId] = list;
  localStorage.setItem(TEMPLATES_KEY, JSON.stringify(all));
}

export function deleteTemplate(themeId: string, templateId: string): void {
  const all = readJson<Record<string, RecolorTemplate[]>>(TEMPLATES_KEY, {});
  all[themeId] = (all[themeId] ?? []).filter((t) => t.id !== templateId);
  localStorage.setItem(TEMPLATES_KEY, JSON.stringify(all));
}

/** El tema base con el recolor activo (si hay uno) mezclado encima. */
export function withActiveRecolor(theme: Theme): Theme {
  const overrides = getActiveRecolor(theme.id);
  if (Object.keys(overrides).length === 0) return theme;
  return { ...theme, colors: { ...theme.colors, ...overrides } };
}
