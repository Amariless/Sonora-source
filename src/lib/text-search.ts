// Búsqueda en las vistas que filtran solas (listas, «Ver por», inteligentes): sin mayúsculas ni tildes y con las
// palabras en cualquier orden. La biblioteca completa hace lo mismo en Rust (db::fold / sonora_match).
export const foldText = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Dice si TODAS las palabras de `query` aparecen en alguno de los campos. */
export function textMatcher(query: string) {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  return (...fields: (string | null | undefined)[]) => {
    if (!words.length) return true;
    const haystack = foldText(fields.filter(Boolean).join("\n"));
    return words.every((word) => haystack.includes(word));
  };
}
