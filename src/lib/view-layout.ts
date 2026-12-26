/** Cómo se reparten las ventanas de una skin dentro de la del mini. Puro: se prueba sin ventana. */

export type ViewBox = {
  width: number;
  height: number;
  /** Donde la pidió la skin, medido desde la ventana que la abrió (`openViewRelative`). */
  wanted?: { from: number; left: number; top: number };
};

type Rect = { x: number; y: number; width: number; height: number };

/** El conjunto se compara con un marco de esta forma: ni una tira a lo ancho ni una columna. */
const SHAPE = 1.5;

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** La esquina de cada ventana. La primera va en el origen y cada una siguiente se pega a las ya puestas donde el
 * conjunto quede más compacto, así abrir otra no mueve las que había. */
export function layoutViews(boxes: ViewBox[], maxWidth: number, maxHeight: number): [number, number][] {
  const placed: Rect[] = [];
  let width = 0;
  let height = 0;
  for (const box of boxes) {
    const at = (x: number, y: number): Rect => ({ x, y, width: box.width, height: box.height });
    const free = (r: Rect) => r.x >= 0 && r.y >= 0 && !placed.some((p) => overlaps(p, r));
    const from = box.wanted && placed[box.wanted.from];
    let best = from ? at(from.x + box.wanted!.left, from.y + box.wanted!.top) : undefined;
    if (!best || !free(best)) {
      const spots = placed.length
        ? placed.flatMap((p) => [at(p.x + p.width, p.y), at(p.x, p.y + p.height), at(p.x + p.width - box.width, p.y + p.height), at(p.x + p.width, p.y + p.height - box.height), at(0, p.y + p.height), at(p.x + p.width, 0)])
        : [at(0, 0)];
      // Primero lo que cabe en la pantalla; después el marco más chico; a igualdad, arriba y a la izquierda.
      const score = (r: Rect) => {
        const w = Math.max(width, r.x + r.width);
        const h = Math.max(height, r.y + r.height);
        return [w > maxWidth || h > maxHeight ? 1 : 0, Math.max(w / SHAPE, h), r.y, r.x];
      };
      best = spots
        .filter(free)
        .map((r) => [r, score(r)] as const)
        .sort(([, a], [, b]) => a.reduce((d, v, i) => d || v - b[i]!, 0))[0]![0];
    }
    placed.push(best);
    width = Math.max(width, best.x + best.width);
    height = Math.max(height, best.y + best.height);
  }
  return placed.map((r) => [r.x, r.y]);
}
