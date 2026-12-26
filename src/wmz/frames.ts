// Las imágenes de una skin. Cada ventana es una página aparte, así que solo decodifica de entrada lo que ella
// nombra (su parte del .wms y los guiones), y hasta un tope; lo demás, al usarse. Los bytes pendientes son trozos
// del mismo archivo, que comparten todas las ventanas: aquí no se guarda ninguna copia.
// Algunas skins traen además animaciones de cientos de cuadros sueltos (la de Alienware, 568): todos a la vez
// ocuparían cientos de megas, así que de las secuencias largas solo se guardan los últimos.
import type { Img } from "./engine/engine";
import { baseName, filePath } from "./engine/wmz";
import type { Node } from "./engine/wms";

const SEQUENCE = /^(.*?)(\d+)(\.(?:bmp|png|jpe?g))$/;
const QUOTED = /["']([^"'\r\n]+\.(?:bmp|gif|png|jpe?g))["']/gi;
/** Más cuadros que esto ya no se decodifican de entrada. */
const LONG = 40;
const AHEAD = 12;
const KEEP = 60;
/** Píxeles que una ventana decodifica de entrada (cada uno ocupa 8 bytes: los datos y el mapa de bits). */
const EAGER_PIXELS = 40_000_000;

type Family = { names: string[]; at: number; shown?: Img };
type Later = { source: Blob; family?: Family; at: number };


/** Los nombres de imagen que aparecen en una ventana (con sus hijos) y en los guiones. */
export function named(view: Node | undefined, scripts: Iterable<string>): Set<string> {
  const names = new Set<string>();
  const scan = (text: string) => {
    for (const [, name] of text.matchAll(QUOTED)) names.add(filePath(name!)).add(baseName(name!));
  };
  const walk = (node: Node) => {
    for (const value of Object.values(node.attrs)) {
      names.add(filePath(value)).add(baseName(value));
      scan(value);
    }
    node.children.forEach(walk);
  };
  if (view) walk(view);
  for (const text of scripts) scan(text);
  return names;
}

/** Ancho por alto según la cabecera, sin decodificar. 0 si no se reconoce. */
function pixels(b: Uint8Array): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 26) return 0;
  if (b[0] === 0x42 && b[1] === 0x4d) return Math.abs(v.getInt32(18, true) * v.getInt32(22, true));
  if (b[0] === 0x89 && b[1] === 0x50) return v.getUint32(16) * v.getUint32(20);
  if (b[0] === 0x47 && b[1] === 0x49) return v.getUint16(6, true) * v.getUint16(8, true);
  for (let i = 2; b[0] === 0xff && i + 9 < b.length; ) {
    const mark = b[i + 1]!;
    if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) return v.getUint16(i + 5) * v.getUint16(i + 7);
    i += 2 + v.getUint16(i + 2);
  }
  return 0;
}

export class SkinImages extends Map<string, Img> {
  private later = new Map<string, Later>();
  /** Nombre suelto -> la primera ruta que lo tiene: las skins citan «back.bmp» aunque esté en una carpeta. */
  private alias = new Map<string, string>();
  private pending = new Set<string>();
  private kept: string[] = [];
  private wanted = "";

  constructor(
    private decode: (source: Blob) => Promise<Img>,
    private arrived: () => void,
  ) {
    super();
  }

  /**
   * Aparta lo que puede esperar y devuelve el resto, que se decodifica ya. `keep` da el trozo del archivo donde
   * están esos bytes. Los GIF van siempre: tienen su propio tope.
   */
  defer(files: [string, Uint8Array][], used: Set<string>, keep: (bytes: Uint8Array) => Blob): [string, Uint8Array][] {
    const groups = new Map<string, [number, string, Uint8Array][]>();
    for (const [name, bytes] of files) {
      const base = baseName(name);
      if (!this.alias.has(base)) this.alias.set(base, name);
      const found = SEQUENCE.exec(name);
      const key = found ? `${found[1]}#${found[3]}` : name;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push([Number(found?.[2] ?? 0), name, bytes]);
    }
    const now: [string, Uint8Array][] = [];
    let budget = EAGER_PIXELS;
    const isNamed = (name: string) => used.has(name) || (this.alias.get(baseName(name)) === name && used.has(baseName(name)));
    for (const group of groups.values()) {
      // A los cuadros de una animación los arma el guion, casi nunca se nombran uno a uno. Las skins «Redux» numeran
      // todos sus recursos (1959.bmp, 1961.bmp…) y los nombran: tratarlos como serie pintaba unas imágenes por otras.
      if (group.length > LONG && group.filter(([, name]) => isNamed(name)).length <= group.length / 10) {
        group.sort((a, b) => a[0] - b[0]);
        const family: Family = { names: group.map(([, name]) => name), at: 0 };
        group.forEach(([, name, bytes], at) => this.later.set(name, { source: keep(bytes), family, at }));
        continue;
      }
      for (const [, name, bytes] of group) {
        const size = pixels(bytes);
        const wanted = isNamed(name);
        if (name.endsWith(".gif") || (wanted && size <= budget)) {
          budget -= size;
          now.push([name, bytes]);
        } else this.later.set(name, { source: keep(bytes), at: 0 });
      }
    }
    return now;
  }

  private find(name: string): string {
    return super.has(name) || this.later.has(name) ? name : (this.alias.get(baseName(name)) ?? name);
  }

  override has(name: string): boolean {
    const found = this.find(name);
    return super.has(found) || this.later.has(found);
  }

  override get(wantedName: string): Img | undefined {
    const name = this.find(wantedName);
    const entry = this.later.get(name);
    if (!entry) return super.get(name);
    const { family, at } = entry;
    if (!family) {
      const image = super.get(name);
      if (!image) this.fetch(name);
      return image;
    }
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
    const { source, family } = this.later.get(name)!;
    void this.decode(source)
      .then((image) => {
        this.set(name, image);
        // Las sueltas se quedan: solo se decodifican las que de verdad se dibujan.
        if (!family) return this.arrived();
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
