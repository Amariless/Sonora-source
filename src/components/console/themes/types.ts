// Lo que un tema de consola puede dibujar a su manera. Lo que no traiga se pinta como siempre.
import type { TrackRow } from "../../../lib/invoke";
import type { Painter } from "../console-view";

export interface ThemeTab {
  id: string;
  label: string;
  /** El número de la pestaña en teletexto. */
  page: number;
}

export interface Scene {
  p: Painter;
  width: number;
  height: number;
  margin: number;
  tabs: ThemeTab[];
  /** La pestaña elegida (posición en `tabs`). */
  current: number;
  loop: boolean;
  go: (index: number) => void;
  track: TrackRow | null;
  title: string;
  playing: boolean;
  position: number;
  volume: number;
  /** Lo último que sonó, para dibujarlo (vacío si no hay nada). */
  samples: () => Float32Array;
  still: boolean;
  /** Las cifras tecleadas de una página de teletexto. */
  pageEntry: string;
  playPause: () => void;
  seek: (secs: number) => void;
  /** La X para salir, centrada en ese punto. */
  exit: (x: number, y: number, color: string) => void;
}

export interface ConsoleTheme {
  background?: (scene: Scene, time: number) => void;
  /** Cabecera y pestañas. Devuelve dónde empieza el contenido. */
  header?: (scene: Scene) => number;
  /** Pie propio con lo que suena: cuánto alto pide y cómo se dibuja. */
  footer?: { height: number; draw: (scene: Scene) => void };
  /** La portada (o lo que el tema ponga en su sitio) en un cuadrado. */
  art?: (scene: Scene, image: HTMLImageElement | null, x: number, y: number, side: number) => void;
  /** Encima de todo. */
  overlay?: (scene: Scene) => void;
  /** Hay algo moviéndose aunque lo demás no cambie. */
  busy?: (scene: Scene) => boolean;
}

export const clockText = (secs: number) => {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** La pestaña a `by` lugares de la elegida; `null` si no hay (sin vuelta, en los extremos). */
export function neighbor(s: Scene, by: number): number | null {
  const at = s.current + by;
  if (s.loop) return ((at % s.tabs.length) + s.tabs.length) % s.tabs.length;
  return at >= 0 && at < s.tabs.length ? at : null;
}

/** Triángulo de reproducir o barras de pausa, dibujados para no depender de la letra. */
export function playGlyph(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, playing: boolean) {
  const h = size;
  if (playing) {
    ctx.beginPath();
    ctx.moveTo(x, y - h / 2);
    ctx.lineTo(x + h * 0.85, y);
    ctx.lineTo(x, y + h / 2);
    ctx.fill();
  } else {
    ctx.fillRect(x, y - h / 2, h * 0.3, h);
    ctx.fillRect(x + h * 0.55, y - h / 2, h * 0.3, h);
  }
}
