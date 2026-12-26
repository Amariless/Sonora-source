// Lo que comparten las pantallas propias del modo consola (letra, buscador, panel de ultrawide): con qué
// pintar sobre el lienzo y cómo reciben el teclado y la rueda.
import type { ConsolePalette } from "../../lib/crt/palettes";

export interface Painter {
  ctx: CanvasRenderingContext2D;
  colors: ConsolePalette;
  /** Alto de fila de la letra del tema. */
  row: number;
  font: (delta?: number, bold?: boolean) => string;
  measure: (text: string) => number;
  /** El texto recortado con «…» para que quepa. */
  fit: (text: string, width: number) => string;
  /** Escribe con el ancho de letra del tema, respetando `textAlign`. */
  put: (text: string, x: number, y: number) => void;
  /** Zona donde se puede hacer clic; `run` recibe la x del puntero. Con `drag`, además se puede arrastrar. */
  hit: (x: number, y: number, w: number, h: number, run: (at: number) => void, drag?: boolean) => void;
  /** Color del texto sobre la barra de lo elegido. */
  ink: string;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ConsoleView {
  enter(): void;
  leave(): void;
  draw(p: Painter, box: Box): void;
  /** `true` si la tecla era suya. */
  key(e: KeyboardEvent): boolean;
  wheel(step: number): void;
  /** Hay algo moviéndose y hay que volver a dibujar. */
  busy(): boolean;
  /** Algo se está desplazando: se dibuja en todos los cuadros para que no vaya a tirones. */
  moving?(): boolean;
}

/** Barra de lo elegido: tenue y con un borde encendido, para que el texto se lea en los temas de fósforo. */
export function chosenBar(p: Painter, x: number, y: number, w: number, h: number, edge = true) {
  p.ctx.fillStyle = p.colors.bar;
  p.ctx.fillRect(x, y, w, h);
  if (!edge) return;
  p.ctx.fillStyle = p.colors.barEdge;
  p.ctx.fillRect(x, y, 4, h);
}

/** Reparte un texto en renglones que quepan en `width`. */
export function wrap(p: Painter, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (!line || p.measure(next) <= width) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  // Una palabra (o un texto sin espacios) más ancha que la columna se recorta.
  return lines.length ? lines.map((l) => p.fit(l, width)) : [""];
}
