// Un dibujo de cómo reparte la barra de reproducción cada diseño (Configuración y la bienvenida).
import type { PlayerBarLayout } from "./player-bar-layout";

/** Dibujo en miniatura de cada diseño de barra: portada, texto, onda y botones. */
export function barLayoutSketch(layout: PlayerBarLayout): string {
  const box = (x: number, y: number, w: number, h: number, o: number, r = 1.5) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" opacity="${o}"/>`;
  const wave = (x: number, w: number, mid: number, max: number) => {
    const n = Math.floor(w / 4);
    return Array.from({ length: n }, (_, i) => {
      const h = max * (0.3 + 0.7 * Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23)));
      return box(x + i * 4, mid - h / 2, 2.4, h, i < n * 0.35 ? 0.95 : 0.35, 1);
    }).join("");
  };
  const dot = (x: number, y: number, r: number, o: number) => `<circle cx="${x}" cy="${y}" r="${r}" opacity="${o}"/>`;
  const buttons = (cx: number, y: number) => dot(cx - 13, y, 2.5, 0.5) + dot(cx, y, 6, 0.95) + dot(cx + 13, y, 2.5, 0.5);
  const song = (x: number, y: number, size: number) =>
    box(x, y, size, size, 0.6, 3) + box(x + size + 5, y + size / 2 - 6, 30, 4, 0.8) + box(x + size + 5, y + size / 2 + 2, 20, 4, 0.4);
  const frame = (x: number, y: number, w: number, h: number, r: number, fill = 0.07) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" opacity="${fill}"/>`;
  const body = {
    classic: frame(0, 4, 220, 40, 6) + song(8, 14, 20) + buttons(112, 17) + wave(70, 84, 34, 8) + dot(196, 24, 3, 0.5) + dot(208, 24, 3, 0.5),
    wide: frame(0, 0, 220, 48, 6) + wave(8, 204, 10, 12) + song(8, 22, 20) + buttons(116, 32) + box(172, 30, 18, 4, 0.7) + dot(198, 32, 3, 0.5) + dot(210, 32, 3, 0.5),
    line: frame(0, 10, 220, 28, 6) + song(8, 14, 20) + buttons(94, 24) + wave(118, 78, 24, 10) + dot(206, 24, 3, 0.5),
    float: frame(5, 4, 210, 40, 10, 0.16) + box(5, 4, 40, 40, 0.6, 8) + box(52, 11, 34, 4, 0.8) + box(90, 11, 18, 4, 0.4) + wave(52, 80, 31, 14) + buttons(165, 24) + dot(200, 24, 3, 0.5),
  }[layout];
  return `<svg viewBox="0 0 220 48" fill="currentColor" aria-hidden="true">${body}</svg>`;
}
