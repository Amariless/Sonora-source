// Sonora: sin Milkdrop dentro de las skins (la página aislada no puede cargar más código). Sustituye al archivo
// original de nts-desktop-wmp; `effects.ts` sigue importando estos tres nombres.
export const PRESETS: string[] = [];
export type Milk = never;
export function milkdrop(..._args: unknown[]) {}
