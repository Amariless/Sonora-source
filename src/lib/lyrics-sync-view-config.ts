// Punto (pedido del usuario): "guarda los valores de las configs que
// active entre sesiones (mostrando energía, realzar detalle, alto de
// onda...)" — antes estos eran controles de SESIÓN a propósito (el
// sincronizador de letra los reiniciaba cada vez que se abría, ver los
// comentarios viejos que quedaron en lyrics-sync-editor.ts) — el usuario
// pidió lo contrario: se guardan acá en localStorage, mismo patrón simple
// que el resto de las preferencias chicas de la app.
const KEY = "sonora:lyricsSyncViewConfig";

// Punto (pedido del usuario, ronda siguiente): "los botones de pico y
// realzar detalle parecen opuestos" — se unificaron en un solo control de
// 3 estados (ver lyrics-sync-editor.ts) en vez de dos booleanos
// independientes (`waveSource`/`contrastBoost`) que sí podían combinarse
// entre sí de formas confusas.
export type WaveDisplayMode = "default" | "rms" | "contrast";
export type WaveShape = "bars" | "line";

interface LyricsSyncViewConfig {
  waveDisplayMode: WaveDisplayMode;
  waveAmpScale: number;
  waveShape: WaveShape;
}

const DEFAULTS: LyricsSyncViewConfig = {
  waveDisplayMode: "default",
  waveAmpScale: 1,
  waveShape: "line",
};

export function getLyricsSyncViewConfig(): LyricsSyncViewConfig {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function setLyricsSyncViewConfig(partial: Partial<LyricsSyncViewConfig>): void {
  const current = getLyricsSyncViewConfig();
  localStorage.setItem(KEY, JSON.stringify({ ...current, ...partial }));
}
