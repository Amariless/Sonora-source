// Las imágenes de una skin. Algunas traen animaciones de cientos de cuadros sueltos (la de Alienware, 568): todos
// decodificados a la vez ocuparían cientos de megas, así que las secuencias largas se decodifican al usarse, un
// poco por delante, y solo se guardan las últimas.
import type { Img } from "./engine/engine";

const SEQUENCE = /^(.*?)(\d+)(\.(?:bmp|png|jpe?g))$/;
/** Más cuadros que esto ya no se decodifican de entrada. */
const LONG = 40;
const AHEAD = 12;
const KEEP = 60;

type Family = { names: string[]; at: number; shown?: Img };

export class SkinImages extends Map<string, Img> {
  private later = new Map<string, { bytes: Uint8Array; family: Family; at: number }>();
  private pending = new Set<string>();
  private kept: string[] = [];
  private wanted = "";

  constructor(
    private decode: (bytes: Uint8Array) => Promise<Img>,
    private arrived: () => void,
  ) {
    super();
  }

  /** Aparta las secuencias largas y devuelve el resto, que se decodifica ya. */
  defer(files: [string, Uint8Array][]): [string, Uint8Array][] {
    const groups = new Map<string, [number, string, Uint8Array][]>();
    for (const [name, bytes] of files) {
      const found = SEQUENCE.exec(name);
      const key = found ? `${found[1]}#${found[3]}` : name;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push([Number(found?.[2] ?? 0), name, bytes]);
    }
    const now: [string, Uint8Array][] = [];
    for (const group of groups.values()) {
      if (group.length <= LONG) {
        for (const [, name, bytes] of group) now.push([name, bytes]);
        continue;
      }
      group.sort((a, b) => a[0] - b[0]);
      const family: Family = { names: group.map(([, name]) => name), at: 0 };
      group.forEach(([, name, bytes], at) => this.later.set(name, { bytes, family, at }));
    }
    return now;
  }

  override get(name: string): Img | undefined {
    const entry = this.later.get(name);
    if (!entry) return super.get(name);
    const { family, at } = entry;
    // Las skins también las recorren hacia atrás (persianas que se cierran).
    const step = at < family.at ? -1 : 1;
    family.at = at;
    for (let i = 0; i < AHEAD; i++) {
      const next = family.names[at + i * step];
      if (next) this.fetch(next);
    }
    const image = super.get(name);
    if (image) return (family.shown = image);
    // Todavía no está: se sigue viendo el anterior y se repinta cuando llegue.
    this.wanted = name;
    return family.shown;
  }

  private fetch(name: string) {
    if (super.has(name) || this.pending.has(name)) return;
    this.pending.add(name);
    void this.decode(this.later.get(name)!.bytes)
      .then((image) => {
        this.set(name, image);
        this.kept.push(name);
        while (this.kept.length > KEEP) this.delete(this.kept.shift()!);
        if (name !== this.wanted) return;
        this.wanted = "";
        this.arrived();
      })
      .catch(() => console.warn(`skin: no se pudo leer ${name}`))
      .finally(() => this.pending.delete(name));
  }
}
