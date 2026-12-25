// Los cuadros de un GIF animado. El motor web solo entrega el primero (no tiene `ImageDecoder`), así que se
// descomponen aquí: cada cuadro sale ya compuesto a tamaño completo, listo para dibujar.

export type Gif = {
  width: number;
  height: number;
  /** 0 = sin fin. */
  loops: number;
  frames: { data: Uint8ClampedArray<ArrayBuffer>; delay: number }[];
};

/** `null` si no es un GIF, está roto antes del primer cuadro o sus cuadros suman más de `maxPixels`. */
export function decodeGif(b: Uint8Array, maxPixels: number): Gif | null {
  if (b.length < 14 || b[0] !== 0x47 || b[1] !== 0x49 || b[2] !== 0x46) return null;
  const word = (at: number) => b[at]! | (b[at + 1]! << 8);
  const width = word(6);
  const height = word(8);
  if (!width || !height || width * height > maxPixels) return null;
  let p = 13;
  const palette = (size: number) => {
    const table = b.subarray(p, p + size * 3);
    p += size * 3;
    return table;
  };
  const global = b[10]! & 0x80 ? palette(2 << (b[10]! & 7)) : null;
  /** Los bloques de datos que siguen, unidos. */
  const blocks = () => {
    const parts: number[] = [];
    while (p < b.length && b[p]) {
      for (let i = 1; i <= b[p]!; i++) parts.push(b[p + i]!);
      p += b[p]! + 1;
    }
    p++;
    return parts;
  };

  const out: Gif = { width, height, loops: 1, frames: [] };
  const screen = new Uint8ClampedArray(width * height * 4);
  let delay = 0;
  let disposal = 0;
  let clear = -1;
  while (p < b.length) {
    const block = b[p++];
    if (block === 0x21) {
      const label = b[p++];
      if (label === 0xf9 && b[p] === 4) {
        const flags = b[p + 1]!;
        disposal = (flags >> 2) & 7;
        delay = word(p + 2) * 10;
        clear = flags & 1 ? b[p + 4]! : -1;
        blocks();
      } else {
        const data = blocks();
        // La extensión de Netscape: cuántas veces se repite.
        if (label === 0xff && String.fromCharCode(...data.slice(0, 11)) === "NETSCAPE2.0") out.loops = data[12]! | (data[13]! << 8);
      }
      continue;
    }
    if (block !== 0x2c) break;
    const [left, top, w, h] = [word(p), word(p + 2), word(p + 4), word(p + 6)];
    const flags = b[p + 8]!;
    p += 9;
    const table = flags & 0x80 ? palette(2 << (flags & 7)) : global;
    const bits = b[p++]!;
    const data = blocks();
    if (!table || bits < 2 || bits > 8 || w * h > maxPixels) break;
    if ((out.frames.length + 1) * width * height > maxPixels) return null;

    const pixels = lzw(data, bits, w * h);
    const before = disposal === 3 ? screen.slice() : null;
    // Entrelazado: las filas vienen en cuatro pasadas.
    const rows: number[] = [];
    if (flags & 0x40) for (const [from, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let y = from!; y < h; y += step!) rows.push(y);
    for (let i = 0; i < h; i++) {
      const y = top + (flags & 0x40 ? rows[i]! : i);
      if (y >= height) continue;
      for (let x = 0; x < w && left + x < width; x++) {
        const c = pixels[i * w + x]!;
        if (c === clear) continue;
        const at = (y * width + left + x) * 4;
        screen[at] = table[c * 3]!;
        screen[at + 1] = table[c * 3 + 1]!;
        screen[at + 2] = table[c * 3 + 2]!;
        screen[at + 3] = 255;
      }
    }
    // Como los navegadores: sin pausa (o casi) se entiende una décima.
    out.frames.push({ data: screen.slice(), delay: delay < 20 ? 100 : delay });
    if (disposal === 2) for (let y = top; y < Math.min(height, top + h); y++) screen.fill(0, (y * width + left) * 4, (y * width + Math.min(width, left + w)) * 4);
    else if (before) screen.set(before);
    delay = 0;
    disposal = 0;
    clear = -1;
  }
  return out.frames.length ? out : null;
}

/** La compresión LZW de GIF: devuelve `size` índices de color. */
function lzw(data: number[], bits: number, size: number): Uint8Array {
  const out = new Uint8Array(size);
  const prefix = new Int16Array(4096);
  const last = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  const stack = new Uint8Array(4097);
  const clear = 1 << bits;
  const end = clear + 1;
  for (let i = 0; i < clear; i++) {
    prefix[i] = -1;
    last[i] = first[i] = i;
  }
  let width = bits + 1;
  let next = end + 1;
  let previous = -1;
  let buffer = 0;
  let count = 0;
  let written = 0;
  for (let i = 0; written < size; ) {
    while (count < width && i < data.length) {
      buffer |= data[i++]! << count;
      count += 8;
    }
    if (count < width) break;
    const code = buffer & ((1 << width) - 1);
    buffer >>= width;
    count -= width;
    if (code === clear) {
      width = bits + 1;
      next = end + 1;
      previous = -1;
      continue;
    }
    if (code === end || code > next || (previous < 0 && code >= clear)) break;
    if (previous >= 0 && next < 4096) {
      prefix[next] = previous;
      first[next] = first[previous]!;
      last[next] = code === next ? first[previous]! : first[code]!;
      next++;
      if (next === 1 << width && width < 12) width++;
    }
    let depth = 0;
    for (let c = code; c >= 0 && depth < stack.length; c = prefix[c]!) stack[depth++] = last[c]!;
    while (depth && written < size) out[written++] = stack[--depth]!;
    previous = code;
  }
  return out;
}
