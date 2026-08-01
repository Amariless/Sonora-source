// Punto 6 (ronda H): en memoria nomás (no localStorage) — alcanza con que
// sobreviva mientras la app sigue abierta y se cambia de pestaña/vista;
// no hace falta que sobreviva a un reinicio de Sonora.
const positions = new Map<string, number>();

export function getScrollPosition(key: string): number {
  return positions.get(key) ?? 0;
}

export function saveScrollPosition(key: string, pos: number) {
  positions.set(key, pos);
}
