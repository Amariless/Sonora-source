// Buscador de Configuración. Con texto escrito se ven, de TODAS las pestañas, solo los ajustes que lo mencionan.
//
// - Se busca desde el principio de una palabra ("min" encuentra «minimizar», «mini» no encuentra «administrar»).
// - Si hay coincidencias de la palabra entera («mini»), las que solo empiezan así («minimizar») no salen.
// - Las listas largas (atajos, gestos) se filtran fila por fila: basta marcar cada fila con `data-search-row`.
// - La palabra encontrada se resalta con la API de resaltado de CSS (sin tocar el texto de la página, que
//   así se sigue traduciendo igual).

const HIGHLIGHT = "settings-search";

interface Chunk {
  node: Text;
  /** Texto sin tildes ni mayúsculas. */
  folded: string;
  /** Para cada letra de `folded`, su posición en el texto original. */
  map: number[];
  /** Descripción (pesa menos que un título o el nombre de un control). */
  body: boolean;
}

function fold(text: string): { folded: string; map: number[] } {
  let folded = "";
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const piece = text[i]!.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (let j = 0; j < piece.length; j++) map.push(i);
    folded += piece;
  }
  return { folded, map };
}

/** Texto a la vista dentro de `root`; salta lo oculto y, si se pide, las filas (que se puntúan aparte). */
function chunksOf(root: Element, skipRows = false): Chunk[] {
  const out: Chunk[] = [];
  const walk = (el: Element, body: boolean) => {
    for (const child of el.childNodes) {
      if (child instanceof Text) {
        if (!child.data.trim()) continue;
        out.push({ node: child, ...fold(child.data), body });
        continue;
      }
      if (!(child instanceof HTMLElement)) continue;
      if (child.hidden || child.style.display === "none" || child.tagName === "SELECT") continue;
      if (skipRows && child.hasAttribute("data-search-row")) continue;
      walk(child, body || child.classList.contains("settings-desc"));
    }
  };
  walk(root, root.classList.contains("settings-desc"));
  return out;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Matcher {
  words: { start: RegExp; whole: RegExp }[];
  /** 3 = palabra entera en un título; 2 = entera en la descripción; 1 / 0,5 = solo el principio; 0 = nada. */
  score(chunks: Chunk[]): number;
}

function matcher(query: string): Matcher {
  const words = fold(query)
    .folded.split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const head = `(?<![\\p{L}\\p{N}])${escapeRegExp(word)}`;
      return { start: new RegExp(head, "gu"), whole: new RegExp(`${head}(?:e?s)?(?![\\p{L}\\p{N}])`, "u") };
    });
  return {
    words,
    score(chunks) {
      let worst = 3;
      for (const { start, whole } of words) {
        let best = 0;
        for (const chunk of chunks) {
          start.lastIndex = 0;
          if (!start.test(chunk.folded)) continue;
          best = Math.max(best, whole.test(chunk.folded) ? (chunk.body ? 2 : 3) : chunk.body ? 0.5 : 1);
        }
        worst = Math.min(worst, best);
      }
      return words.length ? worst : 0;
    },
  };
}

interface Row {
  el: HTMLElement;
  score: number;
}
interface Item {
  el: HTMLElement;
  panel: HTMLElement;
  label: HTMLElement | null;
  /** Puntuación por el nombre de la pestaña o el rótulo, y por el texto propio del ajuste. */
  score: number;
  rows: Row[];
}

export function clearSettingsSearch(container: HTMLElement) {
  container.querySelectorAll<HTMLElement>(".is-filtered-out").forEach((el) => el.classList.remove("is-filtered-out"));
  (CSS as any).highlights?.delete(HIGHLIGHT);
}

/** Aplica la búsqueda y dice si algo coincidió. */
export function searchSettings(container: HTMLElement, query: string): boolean {
  clearSettingsSearch(container);
  const match = matcher(query);
  const items: Item[] = [];
  const labels: HTMLElement[] = [];

  container.querySelectorAll<HTMLElement>(".tab-panel").forEach((panel) => {
    if (panel.classList.contains("reset-tab-footer") || panel.classList.contains("settings-group-label")) {
      panel.style.display = "none";
      return;
    }
    panel.style.display = "";
    const tab = container.querySelector(`.tab[data-tab="${panel.dataset.tabGroup}"]`);
    const tabScore = tab ? match.score(chunksOf(tab)) : 0;
    const whole = panel.classList.contains("panel") || panel.children.length === 0;
    let label: HTMLElement | null = null;
    let labelScore = 0;
    for (const el of whole ? [panel] : ([...panel.children] as HTMLElement[])) {
      if (el.classList.contains("settings-group-label")) {
        label = el;
        labels.push(el);
        labelScore = match.score(chunksOf(el));
        continue;
      }
      // Lo que ya está oculto (un ajuste que depende de otro apagado) no cuenta.
      if (el.hidden || el.style.display === "none") {
        el.classList.add("is-filtered-out");
        continue;
      }
      const inherited = Math.max(tabScore, labelScore);
      const rows = [...el.querySelectorAll<HTMLElement>("[data-search-row]")].map((row) => {
        const group = row.parentElement?.querySelector(":scope > .settings-group-label");
        return { el: row, score: Math.max(inherited, match.score(chunksOf(row)), group ? match.score(chunksOf(group)) : 0) };
      });
      items.push({ el, panel, label, score: Math.max(inherited, match.score(chunksOf(el, true))), rows });
    }
  });

  const best = Math.max(0, ...items.flatMap((i) => [i.score, ...i.rows.map((r) => r.score)]));
  // Habiendo palabras enteras, lo que solo empieza igual sobra.
  const threshold = best >= 2 ? 2 : 0.5;
  const shownLabels = new Set<HTMLElement>();
  const shownPanels = new Set<HTMLElement>();
  const shown: HTMLElement[] = [];

  for (const item of items) {
    const own = item.score >= threshold;
    const rows = item.rows.filter((r) => r.score >= threshold);
    if (!own && !rows.length) {
      item.el.classList.add("is-filtered-out");
      continue;
    }
    if (!own) {
      for (const row of item.rows) row.el.classList.toggle("is-filtered-out", row.score < threshold);
      for (const group of new Set(item.rows.map((r) => r.el.parentElement!))) {
        group.classList.toggle("is-filtered-out", !group.querySelector(":scope > [data-search-row]:not(.is-filtered-out)"));
      }
    }
    if (item.label) shownLabels.add(item.label);
    shownPanels.add(item.panel);
    shown.push(item.el);
  }
  for (const label of labels) label.classList.toggle("is-filtered-out", !shownLabels.has(label));
  container.querySelectorAll<HTMLElement>(".tab-panel:not(.reset-tab-footer):not(.settings-group-label)").forEach((panel) => {
    if (!shownPanels.has(panel)) panel.style.display = "none";
  });
  highlight([...shownLabels, ...shown], match);
  return shown.length > 0;
}

function highlight(roots: Element[], match: Matcher) {
  const registry = (CSS as any).highlights;
  const Highlight = (window as any).Highlight;
  if (!registry || !Highlight) return;
  const ranges: Range[] = [];
  for (const root of roots) {
    for (const chunk of chunksOf(root)) {
      if ((chunk.node.parentElement as HTMLElement).closest(".is-filtered-out")) continue;
      for (const { start } of match.words) {
        for (const found of chunk.folded.matchAll(start)) {
          const from = chunk.map[found.index];
          const to = chunk.map[found.index + found[0].length - 1];
          if (from === undefined || to === undefined) continue;
          const range = document.createRange();
          range.setStart(chunk.node, from);
          range.setEnd(chunk.node, to + 1);
          ranges.push(range);
        }
      }
    }
  }
  registry.set(HIGHLIGHT, new Highlight(...ranges));
}
