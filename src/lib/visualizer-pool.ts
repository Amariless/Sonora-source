// Qué visualizadores tocan y cuál sigue, según lista negra, favoritos y filtro. Sin nada del navegador: lo usan el
// modo cine y el mini reproductor, y se prueba con `node --test`.

export type FavFilter = "off" | "favOnly" | "neutralOnly";

export interface PoolFilter {
  hidden: ReadonlySet<string>;
  liked: ReadonlySet<string>;
  favFilter: FavFilter;
  /** Filtro por reactividad al audio. */
  passes?: (name: string) => boolean;
}

export function inPool(name: string, f: PoolFilter): boolean {
  if (f.hidden.has(name)) return false;
  // «Solo favoritos» sin ningún favorito marcado no filtra: dejaría el visualizador sin nada que enseñar.
  if (f.favFilter === "favOnly" && f.liked.size > 0 && !f.liked.has(name)) return false;
  if (f.favFilter === "neutralOnly" && f.liked.has(name)) return false;
  return f.passes?.(name) ?? true;
}

/** El siguiente (`dir` 1) o anterior (-1) desde `current`, que puede haber quedado fuera (recién ocultado). Al azar,
 *  cualquiera menos el que está. `undefined` si ninguno cumple el filtro. */
export function nextVisualizer(names: readonly string[], f: PoolFilter, current: string | undefined, dir: 1 | -1, random = false, rand: () => number = Math.random): string | undefined {
  const pool = names.filter((n) => inPool(n, f));
  if (pool.length === 0) return undefined;
  if (random) {
    const others = pool.filter((n) => n !== current);
    return others.length ? others[Math.floor(rand() * others.length)] : pool[0];
  }
  const from = current === undefined ? -1 : names.indexOf(current);
  if (from < 0) return pool[dir > 0 ? 0 : pool.length - 1];
  for (let step = 1; step <= names.length; step++) {
    const name = names[(from + dir * step + names.length * step) % names.length]!;
    if (inPool(name, f)) return name;
  }
  return undefined;
}
