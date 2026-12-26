import type { ConsolePalette } from "../../../lib/crt/palettes";
import { lcd } from "./lcd";
import { scope } from "./scope";
import { teletext } from "./teletext";
import type { ConsoleTheme } from "./types";
import { vhs } from "./vhs";

const THEMES: Partial<Record<NonNullable<ConsolePalette["decor"]>, ConsoleTheme>> = { teletext, vhs, scope, lcd };

/** Lo propio del tema elegido; vacío en los que solo cambian colores y letra. */
export const themeFor = (colors: ConsolePalette): ConsoleTheme => (colors.decor && THEMES[colors.decor]) || {};

export type { ConsoleTheme, Scene } from "./types";
