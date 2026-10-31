// Revisa los archivos de idioma: qué le falta a cada uno respecto del español base.
//   node scripts/i18n-check.mjs [carpeta con archivos extra, p. ej. la de idiomas del usuario]
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../src/locales/", import.meta.url));
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const base = read(join(dir, "es.json"));
const literals = existsSync(join(dir, "_literals.json")) ? read(join(dir, "_literals.json")) : [];
const want = [...Object.keys(base).filter((k) => !k.startsWith("_")), ...literals];
const places = [dir, ...process.argv.slice(2)];
for (const place of places) {
  for (const f of readdirSync(place).filter((n) => n.endsWith(".json") && !n.startsWith("_") && n !== "es.json")) {
    let d;
    try {
      d = read(join(place, f));
    } catch (e) {
      console.log(`${f}: JSON no válido (${e.message})`);
      continue;
    }
    const missing = want.filter((k) => !(k in d));
    const same = want.filter((k) => k in d && d[k] === (base[k] ?? k)).length;
    const extra = Object.keys(d).filter((k) => !k.startsWith("_") && !want.includes(k)).length;
    console.log(`${f}: ${want.length - missing.length}/${want.length} textos (${Math.round(((want.length - missing.length) / want.length) * 100)} %), ${missing.length} faltan, ${same} iguales al español, ${extra} que ya no existen`);
  }
}
