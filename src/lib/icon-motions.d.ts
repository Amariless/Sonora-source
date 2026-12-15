/** Cada animación recibe el <svg> y sus figuras, y devuelve f(k), con k de 0 a 1 (0 y 1 = icono en reposo). */
export type IconMotion = (svg: SVGSVGElement, parts: SVGElement[]) => (k: number) => void;
/** Nombre del archivo de lucide → [animación, milisegundos por vuelta]. */
export const ANIMS: Record<string, [IconMotion, number]>;
