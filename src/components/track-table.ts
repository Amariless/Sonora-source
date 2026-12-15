import { syncStickyHeader } from "../lib/sticky-header-guard";
import { appShown, markFirstContent } from "../lib/boot";
import { speedFactor, staggerIn, slideIn, visibleCount } from "../lib/motion";
import { api, ALL_TRACKS, type TrackRow } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
import { dropTableSkeleton } from "../lib/table-skeleton";
import { store, playFromQueue } from "../lib/store";
import { icon } from "../lib/icons";
import { coverThumbSrc } from "../lib/cover-src";
import { getTitleCoverEnabled } from "../lib/appearance-store";
import { getUiScale } from "../lib/ui-scale-config";
import { getRating, setRating } from "../lib/ratings";
import { isFavorite, setFavorite } from "../lib/favorites";
import { showTrackContextMenu } from "./track-context-menu";
import { t as translate, tr as translateText } from "../lib/i18n";
import { createEmptyState, noResultsState, type EmptyStateConfig } from "./empty-state";
import { swapActiveLibraryView } from "../lib/active-library-view";
import { glideScrollTo } from "../lib/smooth-scroll";
import {
  getViewSort,
  saveViewSort,
  defaultLibrarySort,
  defaultPlaylistSort,
  viewSortToBackendString,
  type SortKey,
  type ViewSort,
} from "../lib/view-options-store";

// Máscaras (una sola vez) de los íconos que se repiten en cada fila: un <svg> por fila pesaba mucho
// al redistribuir cientos de filas; con máscara CSS es una caja cualquiera.
const maskUrl = (name: "star" | "disc3" | "heart", padRight = 0) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    icon(name, 24)
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\s(width|height|style|viewBox)="[^"]*"/g, "")
      .replace("<svg", `<svg width="${24 + padRight}" height="24" viewBox="0 0 ${24 + padRight} 24"`)
      .replace(/currentColor/g, "#000")
  )}")`;
document.documentElement.style.setProperty("--disc-mask", maskUrl("disc3"));
document.documentElement.style.setProperty("--heart-mask", maskUrl("heart"));
// La misma forma rellena, para las que ya son favoritas.
document.documentElement.style.setProperty("--heart-full-mask", maskUrl("heart").replace(encodeURIComponent('fill="none"'), encodeURIComponent('fill="black"')));

// Máscara de las estrellas de la columna de valoración (ver `.star-strip` en global.css).
// Cada casilla de estrella lleva 1/13 de margen a la derecha: la separación va DENTRO de la máscara, y el relleno
// (acento) termina en ese margen, así no se "escapa" color a la estrella de al lado con escalas fraccionarias.
document.documentElement.style.setProperty("--star-mask", maskUrl("star", 24 / 13));

export interface VisibleColumns {
  title: boolean;
  artist: boolean;
  album: boolean;
  year: boolean;
  genre: boolean;
  duration: boolean;
  quality: boolean;
  rating: boolean;
}

export const COLUMN_LABELS: [keyof VisibleColumns, string][] = [
  ["title", "Título"],
  ["artist", "Artista"],
  ["album", "Álbum"],
  ["year", "Año"],
  ["genre", "Género"],
  ["duration", "Duración"],
  ["quality", "Calidad (sample rate / bit depth / bitrate)"],
  ["rating", "Calificación (estrellas)"],
];

// Punto (pedido del usuario): de predeterminado, "calificación" es más útil
// para la mayoría que "calidad" (sample rate/bit depth/bitrate) — quien la
// quiera la puede prender a mano desde el menú de columnas, igual que
// cualquier otra.
const DEFAULT_COLUMNS: VisibleColumns = {
  title: true,
  artist: true,
  album: true,
  year: true,
  genre: false,
  duration: true,
  quality: false,
  rating: true,
};

const COLUMN_TO_SORT_KEY: Partial<Record<keyof VisibleColumns, SortKey>> = {
  title: "title",
  artist: "artist",
  album: "album",
  year: "year",
  genre: "genre",
  duration: "duration_secs",
  quality: "quality",
  rating: "rating",
};

/** Valor por el que se ordena una canción según la columna elegida. */
function sortValue(t: TrackRow, key: SortKey): string | number | null {
  if (key === "rating") return getRating(t);
  if (key === "quality") {
    const score = (t.sample_rate ?? 0) * 100 + (t.bit_depth ?? 0) + (t.bitrate_kbps ?? 0) / 10000;
    return score > 0 ? score : null;
  }
  return (t[key as keyof TrackRow] as string | number | null | undefined) ?? null;
}

export function loadVisibleColumns(): VisibleColumns {
  const raw = localStorage.getItem("sonora:visibleColumns");
  if (!raw) return { ...DEFAULT_COLUMNS };
  try {
    return { ...DEFAULT_COLUMNS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_COLUMNS };
  }
}

export function saveVisibleColumns(cols: VisibleColumns) {
  localStorage.setItem("sonora:visibleColumns", JSON.stringify(cols));
}

const DEFAULT_COLUMN_ORDER: (keyof VisibleColumns)[] = [
  "title",
  "artist",
  "album",
  "year",
  "genre",
  "duration",
  "quality",
  "rating",
];

const COLUMN_ORDER_KEY = "sonora:columnOrder";

// Punto 8: esto YA se guardaba desde Configuración → Biblioteca (con los
// botones de subir/bajar), pero nada en esta tabla lo leía nunca —
// renderHeader() y renderRows() recorrían un array de columnas con orden
// fijo hardcodeado. Reordenar en Configuración no cambiaba nada en la
// tabla real. Ahora sí se lee y se usa acá.
export function getColumnOrder(): (keyof VisibleColumns)[] {
  try {
    const raw = JSON.parse(localStorage.getItem(COLUMN_ORDER_KEY) ?? "null");
    if (!Array.isArray(raw)) return [...DEFAULT_COLUMN_ORDER];
    const valid = raw.length === DEFAULT_COLUMN_ORDER.length && DEFAULT_COLUMN_ORDER.every((k) => raw.includes(k));
    return valid ? raw : [...DEFAULT_COLUMN_ORDER];
  } catch {
    return [...DEFAULT_COLUMN_ORDER];
  }
}

export function saveColumnOrder(order: (keyof VisibleColumns)[]) {
  localStorage.setItem(COLUMN_ORDER_KEY, JSON.stringify(order));
}

// Anchos de columna arrastrables. Se guardan como "pesos" relativos (no
// porcentajes finales) para que ocultar/mostrar columnas no deje viejos
// porcentajes que ya no suman 100 — el porcentaje real de cada columna se
// recalcula siempre sobre el total de pesos de las columnas VISIBLES.
const DEFAULT_COLUMN_WEIGHTS: Record<keyof VisibleColumns, number> = {
  title: 3,
  artist: 2,
  album: 2,
  year: 1,
  genre: 1.3,
  duration: 1,
  quality: 1.6,
  // Bug real (reporte del usuario, con captura, dos rondas): probé con un
  // peso relativo normal (como el resto de las columnas) y también con uno
  // chico — ninguno de los dos anda bien, porque el sistema de "pesos" solo
  // puede repartir espacio SOBRANTE entre columnas de texto que sí lo
  // aprovechan (más ancho = más lugar para texto largo). El contenido de
  // acá SIEMPRE mide lo mismo (5 estrellas fijas): con pocas columnas
  // visibles un peso normal deja un hueco enorme al lado; con un peso
  // chico, en una ventana con MUCHAS columnas visibles el reparto le toca
  // tan poco que las estrellas quedan recortadas. Este valor quedó sin
  // usar — el ancho real ahora es FIJO en píxeles (ver
  // getRatingColumnWidthPx más abajo), no relativo a las demás columnas.
  // Se deja en el record solo porque el tipo lo pide.
  rating: 1,
};
const COLUMN_WEIGHTS_KEY = "sonora:columnWeights";

/** Vuelve los anchos de columna a los de fábrica (en todas las vistas). */
export function resetColumnWidths() {
  localStorage.removeItem(COLUMN_WEIGHTS_KEY);
  localStorage.removeItem("sonora:ratingColumnWidthPx");
}

function getColumnWeights(): Record<keyof VisibleColumns, number> {
  try {
    return { ...DEFAULT_COLUMN_WEIGHTS, ...JSON.parse(localStorage.getItem(COLUMN_WEIGHTS_KEY) ?? "{}") };
  } catch {
    return { ...DEFAULT_COLUMN_WEIGHTS };
  }
}
function saveColumnWeights(weights: Record<keyof VisibleColumns, number>) {
  localStorage.setItem(COLUMN_WEIGHTS_KEY, JSON.stringify(weights));
}

// Ancho FIJO en píxeles de la columna de rating (no un peso relativo — ver
// el comentario grande arriba de por qué). 5 estrellas de 13px + 4 huecos
// de 1px + el padding de celda (12px a cada lado) necesitan ~93px; el
// mínimo/default de acá le dan un poco de aire sin importar cuántas otras
// columnas estén visibles ni cuán ancha sea la ventana.
const RATING_COLUMN_WIDTH_KEY = "sonora:ratingColumnWidthPx";
const RATING_COLUMN_MIN_PX = 94;
const RATING_COLUMN_DEFAULT_PX = 104;
const RATING_COLUMN_MAX_PX = 220;

function getRatingColumnWidthPx(): number {
  const saved = Number(localStorage.getItem(RATING_COLUMN_WIDTH_KEY));
  return Number.isFinite(saved) && saved > 0
    ? Math.min(RATING_COLUMN_MAX_PX, Math.max(RATING_COLUMN_MIN_PX, saved))
    : RATING_COLUMN_DEFAULT_PX;
}
function saveRatingColumnWidthPx(px: number) {
  localStorage.setItem(RATING_COLUMN_WIDTH_KEY, String(Math.round(px)));
}

// Ancho mínimo (px) que necesita cada columna para leerse. Si la tabla queda
// más angosta que la suma de las columnas visibles (ventana chica + lista de
// "Ver por" + barra lateral), en vez de apretarlas hasta volverlas ilegibles
// se esconden de a una las menos importantes (ver `computeAutoHidden`) —
// vuelven solas apenas hay lugar. No cambia lo que el usuario eligió en el
// menú de columnas: solo es una adaptación al ancho de este momento.
const COLUMN_MIN_PX: Record<keyof VisibleColumns, number> = {
  title: 170,
  artist: 120,
  album: 120,
  year: 56,
  genre: 100,
  duration: 66,
  quality: 150,
  rating: RATING_COLUMN_MIN_PX,
};
// De la primera a esconder a la última (el título nunca se esconde).
const COLUMN_HIDE_PRIORITY: (keyof VisibleColumns)[] = [
  "quality",
  "genre",
  "year",
  "album",
  "rating",
  "artist",
  "duration",
];

function formatDuration(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatQuality(t: TrackRow): string {
  const parts: string[] = [];
  if (t.sample_rate) parts.push(`${(t.sample_rate / 1000).toFixed(1)}kHz`);
  if (t.bit_depth) parts.push(`${t.bit_depth}bit`);
  if (t.bitrate_kbps) parts.push(`${t.bitrate_kbps}kbps`);
  return parts.join(" · ");
}


const HEADER_LABELS: Record<keyof VisibleColumns, string> = {
  title: "Título",
  artist: "Artista",
  album: "Álbum",
  year: "Año",
  genre: "Género",
  duration: "Duración",
  quality: "Calidad",
  rating: "Valoración",
};

export function createTrackTable(
  container: HTMLElement,
  columns: VisibleColumns,
  // Punto 2 (reporte del usuario): identifica esta vista puntual para el
  // orden (ver más abajo) — mismo `viewKey` que ya usan columnas/filtros
  // (setupViewOptionsMenu). Va ANTES de `fetchTracks` porque su valor por
  // defecto lo necesita.
  viewKey: string,
  fetchTracks: (search: string) => Promise<TrackRow[]> = (search) =>
    api.listTracks(search, ALL_TRACKS, 0, viewSortToBackendString(getViewSort(viewKey, defaultLibrarySort()))),
  playlistContext?: { path: string; siblingPath?: string; playlistId?: string },
  // Punto 2 (ronda H, continuación): antes el orden de columnas era un
  // único ajuste global (`getColumnOrder()`, leído directo acá) — ahora
  // quien monta la tabla puede pasar el orden de ESA vista puntual. Se
  // guarda en una variable local mutable (no una constante) para que
  // `setOrder()` pueda cambiarlo en caliente, igual que ya hacía
  // `setColumns` con `columns`.
  initialOrder?: (keyof VisibleColumns)[],
  // Las playlists inteligentes ("Más escuchadas", "Redescubrimientos"...)
  // traen su propio orden: "sin filtro" respeta ese orden en vez de
  // reordenar por fecha como la biblioteca.
  options: {
    keepDataOrder?: boolean;
    /** Qué cartel mostrar cuando no hay canciones (según la búsqueda). Sin esto: «sin resultados» o un aviso genérico. */
    emptyState?: (search: string) => EmptyStateConfig | null;
    /** Columnas que sobran en esta vista (por ejemplo la del propio «Ver por»: todas las filas dirían lo mismo). */
    hiddenColumns?: () => (keyof VisibleColumns)[];
  } = {}
) {
  const wrapper = document.createElement("div");
  wrapper.className = "track-table-wrapper";
  const table = document.createElement("table");
  table.className = "track-table";
  wrapper.appendChild(table);
  container.appendChild(wrapper);

  let order: (keyof VisibleColumns)[] = initialOrder ?? getColumnOrder();
  let lastTracks: TrackRow[] = [];
  // Qué hace cada fila (reproducirse, su canción): lo usa el teclado sin buscar nada en la lista.
  const rowActions = new WeakMap<HTMLElement, { play: () => void; track: TrackRow }>();
  // Hallazgo 4 (auditoría): antes refreshPlayingHighlight recorría
  // lastTracks entero con .find() por CADA fila visible en pantalla, en
  // cada notificación del store (~cada 500ms mientras suena algo) — con
  // miles de canciones eso es un recorrido cuadrático innecesario. El Map
  // se arma una sola vez, cuando lastTracks cambia de verdad (dentro de
  // renderRows), y acá solo se lee con .get().
  let lastTracksById: Map<string, TrackRow> = new Map();
  // Punto 2 (reporte del usuario): el orden (clic en columna + el "sin
  // filtro" cronológico/de agregado) pasa a guardarse por vista, no en un
  // único par de claves global compartido por toda la app — así cada
  // playlist puede quedar ordenada distinto sin afectar a las demás.
  const fallbackSort = playlistContext || options.keepDataOrder ? defaultPlaylistSort() : defaultLibrarySort();
  const initialSort = getViewSort(viewKey, fallbackSort);
  let sortKey: SortKey | null = initialSort.columnKey;
  let sortDir: "asc" | "desc" = initialSort.columnDir;

  function currentViewSort(): ViewSort {
    const s = getViewSort(viewKey, fallbackSort);
    s.columnKey = sortKey;
    s.columnDir = sortDir;
    return s;
  }

  // Bug real (reporte del usuario: "no puedo mover las columnas con el |,
  // solo la de rating"): las columnas que NO son rating usaban un ancho
  // `calc((100% - Xpx) * peso)` puesto directo en `th.style.width`. En
  // table-layout:fixed, el algoritmo que reparte el ancho de columnas
  // (distinto del cálculo normal de `width` de un elemento cualquiera) NO
  // entiende `calc()` acá — lo trata como si no tuviera ancho especificado
  // y reparte TODAS las columnas en ese caso por igual, sin importar el
  // peso. Confirmado a mano: seis columnas con pesos 0.8/0.05/etc todas
  // terminaban con el mismo ancho renderizado. Como "rating" sí usa un
  // valor `px` plano (sin calc), es la única que quedaba respondiendo al
  // arrastre. Arreglo: calcular el ancho en PÍXELES acá mismo en JS (nunca
  // calc()) y volver a calcularlo con un ResizeObserver cuando cambia el
  // ancho disponible, en vez de depender de que el navegador resuelva un
  // porcentaje/calc por su cuenta.
  // Ancho mínimo para que el NOMBRE de la columna se lea entero (texto + espacio
  // de la celda + flechita de orden). Se mide con el mismo estilo que el
  // encabezado y se recuerda; se vuelve a medir cuando cargan las fuentes.
  const labelMinCache = new Map<string, number>();
  let measureEl: HTMLElement | null = null;
  function columnMinPx(key: keyof VisibleColumns, isFirst: boolean): number {
    const cacheKey = `${key}|${isFirst}`;
    const cached = labelMinCache.get(cacheKey);
    if (cached !== undefined) return cached;
    if (!measureEl) {
      measureEl = document.createElement("span");
      measureEl.className = "track-table__th-measure";
      wrapper.appendChild(measureEl);
    }
    measureEl.textContent = HEADER_LABELS[key];
    const text = measureEl.getBoundingClientRect().width;
    const sortable = COLUMN_TO_SORT_KEY[key] ? 15 : 0;
    const px = Math.ceil(text + 24 + sortable + (isFirst ? 16 : 0) + 6);
    const min = key === "rating" ? Math.max(px, RATING_COLUMN_MIN_PX) : px;
    if (text > 0) labelMinCache.set(cacheKey, min);
    return min;
  }
  void document.fonts?.ready.then(() => {
    labelMinCache.clear();
    reflowColumnWidths();
  });

  // Reparte el ancho de la tabla entre las columnas visibles según sus pesos,
  // pero ninguna baja de lo que necesita su nombre: las que no entran se
  // quedan en su mínimo y el resto se reparte lo que sobra.
  function computeColumnWidthsPx(headers: [keyof VisibleColumns, string][]): Partial<Record<keyof VisibleColumns, number>> {
    const weights = getColumnWeights();
    const total = widthOverride ?? wrapper.getBoundingClientRect().width;
    const result: Partial<Record<keyof VisibleColumns, number>> = {};
    const mins = new Map(headers.map(([key], i) => [key, columnMinPx(key, i === 0)] as const));
    let free = headers.map(([key]) => key).filter((key) => key !== "rating");
    let fixedTotal = 0;
    if (headers.some(([key]) => key === "rating")) {
      const px = Math.max(getRatingColumnWidthPx(), mins.get("rating") ?? 0);
      result.rating = px;
      fixedTotal += px;
    }
    for (;;) {
      const avail = total - fixedTotal;
      const weightSum = free.reduce((sum, key) => sum + weights[key], 0) || 1;
      const tooSmall = free.filter((key) => (avail * weights[key]) / weightSum < (mins.get(key) ?? 0));
      if (tooSmall.length === 0) {
        for (const key of free) result[key] = (avail * weights[key]) / weightSum;
        break;
      }
      for (const key of tooSmall) {
        result[key] = mins.get(key) ?? 0;
        fixedTotal += result[key] as number;
      }
      free = free.filter((key) => !tooSmall.includes(key));
      if (free.length === 0) break;
    }
    return result;
  }

  // Vuelve a repartir el ancho de las columnas visibles ante un cambio de
  // tamaño del contenedor (ventana, panel lateral, etc.) — reemplaza la
  // elasticidad que antes daban los porcentajes/calc() de CSS "gratis".
  function reflowColumnWidths() {
    const theadEl = table.querySelector("thead");
    if (!theadEl) return;
    const ths = [...theadEl.querySelectorAll<HTMLElement>("th")];
    if (!ths.length) return;
    const headers = ths.map((th) => [th.dataset.columnKey as keyof VisibleColumns, ""] as [keyof VisibleColumns, string]);
    const widths = computeColumnWidthsPx(headers);
    ths.forEach((th) => {
      const key = th.dataset.columnKey as keyof VisibleColumns;
      const px = widths[key];
      if (px != null) th.style.width = `${px}px`;
    });
  }

  let resizeObserver: ResizeObserver | null = null;

  // Columnas elegidas por el usuario que no entran en el ancho actual.
  let autoHidden = new Set<keyof VisibleColumns>();
  // Ancho final de la tabla mientras un panel se abre/cierra (null = el real).
  let widthOverride: number | null = null;
  function computeAutoHidden(): Set<keyof VisibleColumns> {
    const hidden = new Set<keyof VisibleColumns>(options.hiddenColumns?.() ?? []);
    const available = widthOverride ?? wrapper.clientWidth;
    if (available <= 0) return hidden; // contenedor todavía sin medir/oculto
    const shown = new Set(order.filter((key) => columns[key] && !hidden.has(key)));
    const needed = () => [...shown].reduce((sum, key) => sum + COLUMN_MIN_PX[key], 0);
    for (const key of COLUMN_HIDE_PRIORITY) {
      if (needed() <= available) break;
      if (!shown.has(key)) continue;
      shown.delete(key);
      hidden.add(key);
    }
    return hidden;
  }
  const sameSet = <T,>(a: Set<T>, b: Set<T>) => a.size === b.size && [...a].every((v) => b.has(v));

  function renderHeader() {
    const labels = HEADER_LABELS;
    const headers: [keyof VisibleColumns, string][] = order
      .map((key) => [key, labels[key]] as [keyof VisibleColumns, string])
      .filter(([key]) => columns[key] && !autoHidden.has(key));
    const widthsPx = computeColumnWidthsPx(headers);
    function widthStyleFor(key: keyof VisibleColumns): string {
      return `${widthsPx[key] ?? 0}px`;
    }

    const thead = document.createElement("thead");
    const tr = document.createElement("tr");
    headers.forEach(([key, label], i) => {
      const th = document.createElement("th");
      th.dataset.columnKey = key;
      th.style.width = widthStyleFor(key);
      const sortableKey = COLUMN_TO_SORT_KEY[key];
      if (sortableKey) {
        th.classList.add("is-sortable");
        th.innerHTML = `<span class="track-table__th-inner"><span>${label}</span><span class="track-table__th-arrow${
          sortKey === sortableKey ? " is-visible" : ""
        }">${icon(sortDir === "asc" ? "chevronDown" : "chevronUp", 11)}</span></span>`;
        th.addEventListener("click", () => {
          // Ciclo de 3 clics: 1) alfabético ascendente, 2) descendente,
          // 3) sin filtro (vuelve al orden cronológico por defecto).
          if (sortKey !== sortableKey) {
            sortKey = sortableKey;
            sortDir = "asc";
          } else if (sortDir === "asc") {
            sortDir = "desc";
          } else {
            sortKey = null;
          }
          saveViewSort(viewKey, currentViewSort());
          thead.replaceWith(renderHeader());
          renderRows(lastSearch);
        });
      } else {
        th.innerHTML = `<span class="track-table__th-inner"><span>${label}</span></span>`;
      }

      // Separador arrastrable entre columnas — solo vive en la fila del
      // header (no baja hasta las filas de canciones). El último visible
      // no tiene, no hay nada a su derecha para repartir espacio.
      if (i < headers.length - 1) {
        const nextKey = headers[i + 1][0];
        const handle = document.createElement("div");
        handle.className = "track-table__col-resize";
        // Punto 2 (reporte del usuario): el navegador sintetiza un evento
        // "click" propio al soltar el mouse después de arrastrar (el
        // pointerdown de abajo solo frena la propagación de SÍ MISMO, no
        // la del "click" que llega después) — ese click subía por el DOM
        // hasta el <th> y disparaba el orden de esa columna, como si se
        // hubiera hecho clic en el header en vez de arrastrado el borde.
        handle.addEventListener("click", (e) => e.stopPropagation());
        handle.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          e.preventDefault();
          // El separador solo reparte ancho entre las DOS columnas que toca:
          // todas las demás se quedan exactamente donde están (se fijan sus
          // anchos actuales), la suma no cambia (no aparece scroll horizontal)
          // y cada columna respeta su mínimo.
          const ths = [...tr.children] as HTMLElement[];
          const startPx = ths.map((t) => t.getBoundingClientRect().width);
          ths.forEach((t, idx) => (t.style.width = `${startPx[idx]}px`));
          const a = i;
          const b = i + 1;
          const sum = startPx[a] + startPx[b];
          // Mínimo al arrastrar: lo bastante para que el nombre de la columna se lea.
          const minOf = (k: keyof VisibleColumns) => columnMinPx(k, headers[0][0] === k);
          const maxOf = (k: keyof VisibleColumns) => (k === "rating" ? RATING_COLUMN_MAX_PX : Infinity);
          const lo = Math.max(minOf(key), sum - maxOf(nextKey));
          const hi = Math.min(maxOf(key), sum - minOf(nextKey));
          const startX = e.clientX;
          try {
            handle.setPointerCapture(e.pointerId);
          } catch {
            /* sin captura (puntero ya soltado): el arrastre sigue por los eventos del propio separador */
          }
          handle.classList.add("is-dragging");
          document.body.classList.add("is-col-resizing");

          const onMove = (ev: PointerEvent) => {
            const wanted = startPx[a] + (ev.clientX - startX);
            const widthA = lo <= hi ? Math.min(hi, Math.max(lo, wanted)) : startPx[a];
            ths[a].style.width = `${widthA}px`;
            ths[b].style.width = `${sum - widthA}px`;
          };
          const onUp = () => {
            handle.classList.remove("is-dragging");
            document.body.classList.remove("is-col-resizing");
            handle.removeEventListener("pointermove", onMove);
            handle.removeEventListener("pointerup", onUp);
            handle.removeEventListener("pointercancel", onUp);
            // Se guarda lo que quedó: el ancho fijo del rating y los pesos del
            // resto (en la misma escala que ya tenían, así las columnas
            // ocultas no se desacomodan).
            const px = ths.map((t) => parseFloat(t.style.width));
            const ratingIdx = headers.findIndex(([k]) => k === "rating");
            if (ratingIdx >= 0) saveRatingColumnWidthPx(px[ratingIdx]);
            const weights = getColumnWeights();
            const idxs = headers.map((_, idx) => idx).filter((idx) => headers[idx][0] !== "rating");
            const oldSum = idxs.reduce((s2, idx) => s2 + weights[headers[idx][0]], 0);
            const pxSum = idxs.reduce((s2, idx) => s2 + px[idx], 0);
            if (pxSum > 0) {
              for (const idx of idxs) weights[headers[idx][0]] = (px[idx] * oldSum) / pxSum;
              saveColumnWeights(weights);
            }
          };
          handle.addEventListener("pointermove", onMove);
          handle.addEventListener("pointerup", onUp);
          handle.addEventListener("pointercancel", onUp);
        });
        th.appendChild(handle);
      }

      tr.appendChild(th);
    });
    thead.appendChild(tr);
    return thead;
  }

  function sortTracks(tracks: TrackRow[]): TrackRow[] {
    if (sortKey === null) {
      const viewSort = getViewSort(viewKey, fallbackSort);
      if (playlistContext || options.keepDataOrder) {
        // Punto 13/7/2: en una playlist, "sin filtro" es el orden de
        // adición a ESA playlist — tal cual el orden en que ya vienen (ver
        // renderPlaylistView en library.ts). Solo la dirección es
        // configurable, y por vista (punto 2): "desc" la muestra al revés.
        return viewSort.defaultDir === "desc" ? [...tracks].reverse() : tracks;
      }
      // Punto 7/2: por defecto es cronológico (canción modificada más
      // recientemente arriba), pero el campo (modificación de archivo vs.
      // fecha de adición a la biblioteca) y la dirección son configurables
      // por vista, desde el menú "⋮" junto al buscador.
      const field = viewSort.defaultField === "added" ? "date_added_at" : "file_mtime";
      const dir = viewSort.defaultDir;
      const sorted = [...tracks].sort((a, b) => a[field] - b[field]);
      return dir === "asc" ? sorted : sorted.reverse();
    }
    const key = sortKey;
    const sorted = [...tracks].sort((a, b) => {
      const av = sortValue(a, key);
      const bv = sortValue(b, key);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "string" && typeof bv === "string") {
        return av.localeCompare(bv, undefined, { sensitivity: "base" });
      }
      return (av as number) - (bv as number);
    });
    return sortDir === "asc" ? sorted : sorted.reverse();
  }

  // La primera vez que la tabla se dibuja, el encabezado y las filas entran
  // juntos, de arriba hacia abajo (y esperan a que la ventana se muestre si
  // es el arranque). Las búsquedas y refrescos siguientes no animan.
  let firstReveal = true;
  function revealFirstRender(tbody: HTMLElement) {
    markFirstContent();
    dropTableSkeleton(container);
    if (!firstReveal) return;
    firstReveal = false;
    const head = table.querySelector<HTMLElement>("thead");
    const rows = [...tbody.querySelectorAll(".track-row")];
    void appShown.then(() => {
      if (!head) return;
      if (speedFactor() === 0) head.style.removeProperty("opacity");
      else slideIn(head, 0, -6, 0.3);
      staggerIn(rows, visibleCount(rows), { y: 8, step: 0.016, delay: 0.06 });
    });
  }

  // ── Selección (una o varias) ──
  // Va por ruta del archivo, no por fila: las filas que salen de la vista dejan de existir.
  const picked = new Set<string>();
  let anchorIndex = -1; // desde dónde se extiende con Mayús
  const selectionBar = document.createElement("div");
  selectionBar.className = "selection-bar";
  selectionBar.hidden = true;
  selectionBar.innerHTML = `
    <span class="selection-bar__count" role="status"></span>
    <button type="button" class="selection-bar__play">${icon("play", 14)}<span>Reproducir</span></button>
    <button type="button" class="selection-bar__more" aria-haspopup="menu">${icon("listPlus", 14)}<span>Añadir a…</span></button>
    <button type="button" class="selection-bar__clear" title="Quitar la selección" aria-label="Quitar la selección">${icon("x", 14)}</button>
  `;
  wrapper.appendChild(selectionBar);

  /** Las seleccionadas, en el orden en que se ven. */
  function selectedTracks(): TrackRow[] {
    const seen = new Set<string>();
    return (view?.tracks ?? []).filter((t) => picked.has(t.path) && !seen.has(t.path) && !!seen.add(t.path));
  }

  function updateSelectionBar() {
    const count = picked.size;
    selectionBar.hidden = count < 2;
    if (count < 2) return;
    selectionBar.querySelector(".selection-bar__count")!.textContent = translate("selection.count", { count, n: count });
  }

  function paintSelection() {
    if (view) for (const [i, row] of view.rows) row.classList.toggle("is-selected", picked.has(view.tracks[i].path));
    updateSelectionBar();
  }

  function clearSelection() {
    picked.clear();
    anchorIndex = -1;
    store.set({ selectedTrackId: null });
    paintSelection();
  }

  function selectRange(to: number, add: boolean) {
    if (!view) return;
    if (anchorIndex < 0) anchorIndex = to;
    if (!add) picked.clear();
    for (let i = Math.min(anchorIndex, to); i <= Math.max(anchorIndex, to); i++) picked.add(view.tracks[i].path);
    paintSelection();
  }

  function playTracks(tracks: TrackRow[]) {
    if (tracks.length === 0) return;
    playFromQueue(tracks, 0, playlistContext?.playlistId ?? null);
    window.dispatchEvent(new CustomEvent("sonora:play-track-request", { detail: tracks[0] }));
  }

  /** Clic derecho (o tecla de menú): sobre una de las seleccionadas actúa en todas; si no, en esa sola. */
  function openRowMenu(x: number, y: number, row: HTMLElement, t: TrackRow, play: () => void, fromKeyboard = false) {
    const many = picked.size > 1 && picked.has(t.path);
    if (!many) selectRowEl(row, t, false);
    const tracks = many ? selectedTracks() : undefined;
    showTrackContextMenu(x, y, {
      track: t,
      tracks,
      playlistContext,
      onChanged: () => renderRows(lastSearch),
      play: tracks ? () => playTracks(tracks) : play,
      fromKeyboard,
    });
  }

  selectionBar.querySelector(".selection-bar__play")!.addEventListener("click", () => playTracks(selectedTracks()));
  selectionBar.querySelector(".selection-bar__clear")!.addEventListener("click", clearSelection);
  selectionBar.querySelector(".selection-bar__more")!.addEventListener("click", (e) => {
    e.stopPropagation();
    const tracks = selectedTracks();
    const from = (e.currentTarget as HTMLElement).getBoundingClientRect();
    showTrackContextMenu(from.left, from.top - 8, {
      track: tracks[0],
      tracks,
      playlistContext,
      onChanged: () => renderRows(lastSearch),
      play: () => playTracks(tracks),
    });
  });

  // Ctrl+A elige toda la lista y Escape suelta la selección. Con algo encima (diálogos, editores, menú
  // abierto) o escribiendo en un campo, esas teclas no son de la lista. En captura: así Escape ve el menú
  // contextual antes de que se cierre y no se lleva también la selección.
  const onSelectionKeys = (e: KeyboardEvent) => {
    if (!table.isConnected || !view) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.("input, textarea, select, [contenteditable]")) return;
    if (document.querySelector(".ctx-menu, .confirm-overlay, .welcome, .lyrics-sync, .cut-editor, .cinema, .uw")) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyA") {
      e.preventDefault();
      e.stopPropagation();
      view.tracks.forEach((t) => picked.add(t.path));
      anchorIndex = 0;
      paintSelection();
    } else if (e.key === "Escape" && picked.size > 1) {
      e.preventDefault();
      e.stopPropagation();
      clearSelection();
    }
  };
  document.addEventListener("keydown", onSelectionKeys, true);

  // Fila seleccionada (clic o teclado): es también la única parada de Tab de la lista.
  function selectRowEl(tr: HTMLElement, t: TrackRow, flash: boolean) {
    store.set({ selectedTrackId: t.id });
    picked.clear();
    picked.add(t.path);
    anchorIndex = Number(tr.dataset.index);
    updateSelectionBar();
    container.querySelectorAll(".track-row").forEach((row) => {
      row.classList.remove("is-selected", "just-selected");
      if (row !== tr) (row as HTMLElement).tabIndex = -1;
    });
    tr.tabIndex = 0;
    tr.classList.add("is-selected");
    if (!flash) return;
    // El destello del contorno es solo para el momento del clic (no
    // para cada vez que la fila se vuelve a dibujar con la clase fija).
    void tr.offsetWidth;
    tr.classList.add("just-selected");
    tr.addEventListener("animationend", () => tr.classList.remove("just-selected"), { once: true });
  }

  // ── Solo se dibujan las filas a la vista ──
  // La lista entera vive en memoria; en pantalla están las filas visibles más un margen, y dos filas vacías
  // (arriba y abajo) ocupan el alto de las que faltan para que la barra de desplazamiento sea la de siempre.
  // Con cientos de filas dibujadas, desplazarse iba a ~20 cuadros por segundo.
  const OVERSCAN = 24; // filas de más a cada lado
  const MARGIN = 8; // se redibuja cuando quedan menos que estas por delante de lo visible
  interface RowWindow {
    tracks: TrackRow[];
    tbody: HTMLTableSectionElement;
    top: HTMLTableCellElement;
    bottom: HTMLTableCellElement;
    rows: Map<number, HTMLTableRowElement>;
    start: number;
    end: number;
    build: (index: number) => HTMLTableRowElement;
  }
  let view: RowWindow | null = null;
  let rowHeight = 37; // aproximado hasta medir la primera tanda
  let scroller: HTMLElement | null = null;
  // Fila que tiene el teclado: sigue valiendo aunque se haya salido de lo dibujado.
  let keyboardIndex = -1;
  let sizeObserver: ResizeObserver | null = null;

  const onScroll = () => renderWindow();
  function attachScroller(): HTMLElement | null {
    if (scroller?.isConnected && scroller.contains(wrapper)) return scroller;
    for (let el = wrapper.parentElement; el; el = el.parentElement) {
      const overflow = getComputedStyle(el).overflowY;
      if (overflow !== "auto" && overflow !== "scroll") continue;
      scroller?.removeEventListener("scroll", onScroll);
      scroller = el;
      el.addEventListener("scroll", onScroll, { passive: true });
      sizeObserver?.disconnect();
      sizeObserver = new ResizeObserver(() => renderWindow());
      sizeObserver.observe(el);
      return el;
    }
    return null;
  }

  const headHeight = () => table.querySelector<HTMLElement>("thead")?.offsetHeight ?? 40;
  /** Píxeles desde el borde de arriba de la vista hasta la primera canción (negativo: ya se pasó). */
  const listOffset = (sc: HTMLElement) =>
    table.getBoundingClientRect().top + headHeight() - sc.getBoundingClientRect().top;

  function setSpacers(v: RowWindow) {
    const set = (cell: HTMLTableCellElement, px: number) => {
      cell.style.height = `${px}px`;
      cell.parentElement!.hidden = px <= 0;
    };
    set(v.top, v.start * rowHeight);
    set(v.bottom, (v.tracks.length - v.end) * rowHeight);
  }

  function measureRows(v: RowWindow) {
    if (v.end - v.start < 2) return;
    const first = v.rows.get(v.start)!;
    const last = v.rows.get(v.end - 1)!;
    const h = (last.offsetTop + last.offsetHeight - first.offsetTop) / (v.end - v.start);
    if (h > 8 && Math.abs(h - rowHeight) > 0.05) {
      rowHeight = h;
      setSpacers(v);
    }
  }

  function renderWindow(force = false) {
    const v = view;
    if (!v || v.tbody.parentNode !== table) return;
    const n = v.tracks.length;
    const sc = attachScroller();
    // Una tabla recién redibujada (o la lista que cambió de alto) puede estar ya pegada sin que haya habido scroll.
    syncStickyHeader(table);
    const height = sc?.clientHeight || window.innerHeight;
    const visible = Math.ceil(height / rowHeight) + 1;
    const first = Math.max(0, Math.min(n - 1, Math.floor(-(sc ? listOffset(sc) : 0) / rowHeight)));
    if (!force && Math.max(0, first - MARGIN) >= v.start && Math.min(n, first + visible + MARGIN) <= v.end) return;
    const start = Math.max(0, Math.min(first, n - visible) - OVERSCAN);
    const end = Math.min(n, first + visible + OVERSCAN);

    for (const [i, tr] of v.rows) {
      if (i >= start && i < end) continue;
      // Si la fila con el teclado se va, el foco se queda en la tabla (si no, las flechas pasarían al volumen).
      if (tr === document.activeElement && tr.matches(":focus-visible")) {
        keyboardIndex = i;
        table.focus({ preventScroll: true });
      }
      tr.remove();
      v.rows.delete(i);
    }
    let before: ChildNode = v.bottom.parentElement!;
    for (let i = end - 1; i >= start; i--) {
      let tr = v.rows.get(i);
      if (!tr) {
        tr = v.build(i);
        v.tbody.insertBefore(tr, before);
        v.rows.set(i, tr);
      }
      before = tr;
    }
    v.start = start;
    v.end = end;
    setSpacers(v);
    measureRows(v);
    if (document.activeElement === table) v.rows.get(keyboardIndex)?.focus({ preventScroll: true });
    ensureTabStop();
  }

  /** Desplaza la vista hasta la canción `index` y la deja dibujada. */
  function scrollToIndex(index: number, block: "nearest" | "center"): HTMLTableRowElement | null {
    const sc = attachScroller();
    if (!view || !sc) return null;
    const rowTop = sc.scrollTop + listOffset(sc) + index * rowHeight;
    if (block === "center") {
      const target = Math.max(0, rowTop - (sc.clientHeight - rowHeight) / 2);
      // Un salto largo va de golpe hasta cerca y solo el último tramo se desliza.
      const gap = target - sc.scrollTop;
      if (Math.abs(gap) > sc.clientHeight) sc.scrollTop = target - Math.sign(gap) * sc.clientHeight * 0.5;
      glideScrollTo(sc, target);
    } else if (rowTop - 44 < sc.scrollTop) {
      sc.scrollTop = rowTop - 44; // 44: el encabezado pegado arriba
    } else if (rowTop + rowHeight + 12 > sc.scrollTop + sc.clientHeight) {
      sc.scrollTop = rowTop + rowHeight + 12 - sc.clientHeight;
    }
    renderWindow();
    return view.rows.get(index) ?? null;
  }

  function ensureTabStop() {
    if (!view || table.querySelector('.track-row[tabindex="0"]')) return;
    const sc = scroller;
    const firstVisible = sc ? Math.max(0, Math.ceil(-listOffset(sc) / rowHeight)) : 0;
    (
      table.querySelector<HTMLElement>(".track-row.is-selected") ??
      view.rows.get(Math.max(view.start, Math.min(view.end - 1, firstVisible)))
    )?.setAttribute("tabindex", "0");
  }

  // Manejo con teclado: Tab entra a la lista (una sola parada); con el foco en una fila, ↑/↓ cambian de
  // canción, Re Pág/Av Pág saltan 10, Inicio/Fin van a los extremos, Intro reproduce y la tecla de menú
  // (o Mayús+F10) abre el clic derecho. Solo cuando el foco llegó por teclado: tras un clic, las flechas
  // siguen siendo volumen y Intro sigue siendo pausa, como siempre.
  table.tabIndex = -1;
  table.addEventListener("pointerdown", () => (keyboardIndex = -1));
  table.addEventListener("keydown", (e) => {
    const row = e.target instanceof HTMLElement && e.target.classList.contains("track-row") ? e.target : null;
    // `e.target === table`: la fila con el teclado quedó fuera de lo dibujado (se desplazó con el mouse).
    if (!view || (!row && e.target !== table)) return;
    const index = row ? Number(row.dataset.index) : keyboardIndex;
    const count = view.tracks.length;
    if (index < 0 || index >= count) return;
    const viaKeyboard = (() => {
      if (!row) return true;
      try {
        return row.matches(":focus-visible");
      } catch {
        return true;
      }
    })();
    const move = (to: number) => {
      const target = Math.max(0, Math.min(count - 1, to));
      if (target === index && row) return;
      e.preventDefault();
      e.stopPropagation();
      const el = scrollToIndex(target, "nearest");
      const entry = el ? rowActions.get(el) : undefined;
      if (!el || !entry) return;
      keyboardIndex = target;
      if (e.shiftKey) {
        // Mayús+flechas extienden desde donde se empezó.
        if (anchorIndex < 0) anchorIndex = index;
        selectRange(target, false);
        table.querySelectorAll<HTMLElement>(".track-row").forEach((r) => (r.tabIndex = r === el ? 0 : -1));
      } else {
        selectRowEl(el, entry.track, false);
      }
      el.focus({ preventScroll: true });
    };
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      const el = row ?? scrollToIndex(index, "nearest");
      const info = el ? rowActions.get(el) : undefined;
      if (!el || !info) return;
      const r = el.getBoundingClientRect();
      openRowMenu(r.left + 48, r.bottom - 4, el, info.track, info.play, true);
      return;
    }
    if (!viaKeyboard || e.ctrlKey || e.altKey || e.metaKey) return;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp":
        // En los extremos tampoco cambia el volumen: con el foco en la lista, las flechas son de la lista.
        e.preventDefault();
        e.stopPropagation();
        move(index + (e.key === "ArrowDown" ? 1 : -1));
        break;
      case "PageDown":
        move(index + 10);
        break;
      case "PageUp":
        move(index - 10);
        break;
      case "Home":
        move(0);
        break;
      case "End":
        move(count - 1);
        break;
      case "Enter": {
        e.preventDefault();
        e.stopPropagation();
        const el = row ?? scrollToIndex(index, "nearest");
        (el ? rowActions.get(el) : undefined)?.play();
        break;
      }
    }
  });

  // Cartel de «no hay nada que mostrar» (búsqueda sin resultados, playlist vacía, biblioteca sin música…).
  function showEmptyState(count: number, search: string) {
    wrapper.querySelectorAll(".empty-state").forEach((n) => n.remove());
    table.classList.toggle("is-empty", count === 0);
    if (count > 0) return;
    const cfg: EmptyStateConfig = search.trim()
      ? noResultsState(search)
      : options.emptyState?.(search) ?? { icon: "music", title: "No hay canciones para mostrar" };
    wrapper.appendChild(createEmptyState(cfg));
  }

  let lastSearch = "";
  // Firma de lo que se dibujó la última vez. Los reescaneos periódicos
  // ("escanear cada N segundos") llaman a refresh() aunque no haya cambiado
  // nada — reconstruir toda la tabla en ese caso hacía que la fila
  // seleccionada "saltara" de nuevo (reanimaba el contorno) cada tanto y
  // reiniciaba el hover/estado visual de la lista para nada.
  let lastRenderSignature = "";

  let renderGeneration = 0;
  async function renderRows(search = "", animate = false, useCache = false) {
    lastSearch = search;
    const myGeneration = ++renderGeneration;
    // Bug real (reporte del usuario: "al buscar el programa se congela y
    // crashea", causa real: un pánico en el backend leyendo un mp3 con
    // ID3 corrupto dejaba la conexión a la base "envenenada" — ver el
    // comentario grande en lyrics/mod.rs, ya arreglado en la raíz) — sin
    // este try/catch, cualquier falla acá (esa u otra futura) tira la
    // promesa entera sin que nada la atrape, y la búsqueda queda en
    // silencio "sin hacer nada" en vez de avisar que algo salió mal.
    let tracks: TrackRow[];
    try {
      // Al ocultar/mostrar columnas por el ancho se reusan las canciones ya cargadas: así el encabezado y
      // las filas cambian en el mismo cuadro (con la consulta de por medio se veían un instante filas viejas
      // con celdas de más a la derecha).
      tracks = useCache && lastTracks.length ? lastTracks : sortTracks(await fetchTracks(search));
      // Si mientras tanto se pidió otra búsqueda/refresco, este resultado ya es
      // viejo y no debe pisar a uno más nuevo que resuelva antes.
      if (myGeneration !== renderGeneration) return;
    } catch (err) {
      if (myGeneration !== renderGeneration) return;
      console.error("No se pudo buscar/cargar canciones:", err);
      const tbody = document.createElement("tbody");
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = order.length + 1;
      td.style.cssText = "padding:20px 12px; text-align:center; color:var(--color-text-secondary); font-size:12.5px;";
      td.textContent = "No se pudo buscar. Prueba de nuevo en un momento.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      table.querySelector("tbody")?.remove();
      table.appendChild(tbody);
      wrapper.querySelectorAll(".empty-state").forEach((n) => n.remove());
      table.classList.remove("is-empty");
      revealFirstRender(tbody);
      return;
    }
    const signature =
      order.join(",") +
      "|" +
      JSON.stringify(columns) +
      "|" +
      [...autoHidden].join(",") +
      "|" +
      (getTitleCoverEnabled() ? "cover" : "nocover") +
      "|" +
      tracks
        .map(
          (t) =>
            `${t.id}:${t.path}:${t.file_mtime}:${t.title}:${t.artist}:${t.album}:${t.year}:${t.genre}:${t.duration_secs}:${getRating(t)}:${isFavorite(t)}`
        )
        .join("\n");
    if (signature === lastRenderSignature && view?.tbody.parentNode === table && view.rows.size > 0) {
      lastTracks = tracks;
      lastTracksById = new Map(tracks.map((t) => [String(t.id), t]));
      return;
    }
    lastRenderSignature = signature;
    lastTracks = tracks;
    lastTracksById = new Map(tracks.map((t) => [String(t.id), t]));
    const tbody = document.createElement("tbody");
    // Punto M-7: antes se leía y parseaba de localStorage una vez POR FILA
    // (siempre el mismo valor) — con miles de canciones eso es miles de
    // parseos redundantes en cada render. Ahora usa directamente `order`
    // (variable local de esta tabla, la misma que lee/actualiza el header).
    const columnOrder = order;
    // Portada pequeña junto al título (opcional): miniatura de 64 px, o de 96 con escalas grandes.
    const titleCover = getTitleCoverEnabled();
    const titleCoverSize = getUiScale() >= 125 ? 96 : 64;

    const buildRow = (index: number) => {
      const t = tracks[index];
      const tr = document.createElement("tr");
      tr.className = "track-row";
      // El rayado va por posición: las filas dibujadas cambian y `:nth-child` iría saltando.
      tr.classList.toggle("is-even", index % 2 === 1);
      tr.classList.toggle("is-selected", picked.size ? picked.has(t.path) : t.id === store.get().selectedTrackId);
      tr.dataset.trackId = String(t.id);

      // Con Ctrl o Mayús el navegador marcaría texto de la página.
      tr.addEventListener("mousedown", (e) => {
        if (e.shiftKey || e.ctrlKey || e.metaKey) e.preventDefault();
      });
      tr.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.shiftKey) {
          selectRange(index, e.ctrlKey || e.metaKey);
        } else if (e.ctrlKey || e.metaKey) {
          if (!picked.delete(t.path)) picked.add(t.path);
          anchorIndex = index;
          paintSelection();
        } else {
          selectRowEl(tr, t, true);
        }
      });

      tr.tabIndex = -1;
      const playRow = () => {
        playFromQueue(tracks, index, playlistContext?.playlistId ?? null);
        // Punto 12 (novena ronda): el arranque real (abrir el dispositivo,
        // congelar la barra mientras tanto, el difuminado de portada/
        // título) vive en player-bar.ts (playTrackObj) — se dispara este
        // evento en vez de llamar a api.playTrack directo acá, para no
        // duplicar esa lógica ni perderse el mismo tratamiento que ya
        // tienen "siguiente"/"anterior".
        // El resaltado de "sonando ahora" se actualiza solo — la tabla ya
        // está suscripta a los cambios del store (ver store.subscribe más
        // abajo), y playTrackObj termina actualizando currentTrack.
        window.dispatchEvent(new CustomEvent("sonora:play-track-request", { detail: t }));
      };
      tr.addEventListener("dblclick", (e) => {
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey) playRow();
      });
      tr.dataset.index = String(index);
      rowActions.set(tr, { play: playRow, track: t });

      tr.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openRowMenu(e.clientX, e.clientY, tr, t, playRow);
      });

      const cell = (content: string, cls = "") => {
        const td = document.createElement("td");
        if (cls) td.className = cls;
        td.innerHTML = content;
        return td;
      };

      const isCurrent = t.path === store.get().currentTrack?.path;
      // Antes esto vivía adentro del cellBuilder de "title", así que si esa
      // columna estaba oculta la fila nunca se resaltaba como "sonando
      // ahora". Se aplica acá, sin depender de qué columnas estén visibles.
      tr.classList.toggle("is-playing", isCurrent);
      tr.classList.toggle("is-favorite", isFavorite(t));

      const cellBuilders: Record<keyof VisibleColumns, () => HTMLElement> = {
        title: () =>
          cell(
            `<span class="track-row__now-playing-dot${isCurrent ? " is-visible" : ""}"></span>${titleCover ? `<span class="track-row__cover">${t.cover_cache_path ? `<img src="${coverThumbSrc(t, titleCoverSize)}" decoding="async" alt="">` : ""}</span>` : ""}<span>${escapeHtml(t.title ?? "(sin título)")}</span><button type="button" class="fav-mark" tabindex="-1" aria-label="${translateText(isFavorite(t) ? "Quitar de favoritas" : "Añadir a favoritas")}"></button>`,
            "track-row__title"
          ),
        artist: () => cell(escapeHtml(t.artist ?? "-"), "track-row__secondary"),
        album: () => cell(escapeHtml(t.album ?? "-"), "track-row__secondary"),
        year: () => cell(t.year ? String(t.year) : "-", "track-row__secondary mono"),
        genre: () => cell(escapeHtml(t.genre ?? "-"), "track-row__secondary"),
        duration: () => cell(formatDuration(t.duration_secs), "track-row__secondary mono"),
        quality: () => cell(formatQuality(t), "track-row__secondary mono"),
        rating: () => {
          // Bug real (reporte del usuario, con captura: "la línea se corta
          // al llegar a rating" — confirmado que las estrellas en sí NO se
          // ven cortadas, es puntualmente el borde inferior de la fila el
          // que desaparece bajo esta columna): el <td> tenía `display:
          // flex` puesto DIRECTAMENTE — cambiarle el display a una celda
          // de tabla es un patrón con soporte inconsistente entre
          // navegadores para el algoritmo de tablas (altura de fila,
          // bordes), a diferencia de las demás celdas de la fila que
          // quedan como `table-cell` normal vía la hoja de estilos. El
          // <td> ahora es una celda de tabla común y silvestre (sin
          // display propio) — el `flex` para acomodar las 5 estrellas se
          // mueve a un <div> ADENTRO, que no tiene ningún rol especial
          // para el layout de la tabla.
          const td = document.createElement("td");
          td.className = "track-row__rating";
          const starsWrap = document.createElement("div");
          starsWrap.className = "track-row__rating-stars";
          td.appendChild(starsWrap);
          const rating = getRating(t);
          // Una sola pieza dibujada con máscara (en vez de 5 botones con SVG por fila):
          // con cientos de filas, las estrellas eran lo más caro de cada distribución.
          const strip = document.createElement("button");
          strip.type = "button";
          strip.tabIndex = -1; // 948 paradas de Tab no sirven: las filas se recorren con las flechas
          strip.className = "star-strip";
          strip.style.setProperty("--r", String(rating));
          // Sin valorar, la tira solo se ve en la fila señalada o elegida (global.css).
          strip.classList.toggle("is-rated", rating > 0);
          strip.title = rating ? translate("rating.tip", { r: rating }) : translateText("Valorar");
          strip.setAttribute("aria-label", translate("rating.label", { r: rating }));
          const rate = (value: number) => {
            setRating(t, value === rating ? 0 : value); // clic en la misma estrella = quitar rating
            renderRows(lastSearch);
          };
          strip.addEventListener("click", (e) => {
            e.stopPropagation();
            const rect = strip.getBoundingClientRect();
            rate(Math.min(5, Math.max(1, Math.ceil(((e.clientX - rect.left) / rect.width) * 5))));
          });
          strip.addEventListener("keydown", (e) => {
            if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
            e.preventDefault();
            e.stopPropagation();
            rate(Math.min(5, Math.max(1, rating + (e.key === "ArrowRight" ? 1 : -1))));
          });
          starsWrap.appendChild(strip);
          return td;
        },
      };

      // Punto 8: mismo bug que el header — antes esto era una secuencia
      // fija de `if (columns.x) ...` sin relación con el orden guardado en
      // Configuración. Ahora recorre getColumnOrder() para que la fila
      // quede alineada con el header, sea cual sea el orden elegido.
      for (const key of columnOrder) {
        if (columns[key] && !autoHidden.has(key)) tr.appendChild(cellBuilders[key]());
      }

      return tr;
    };

    // Las dos filas que ocupan el lugar de las que no se dibujan. La de abajo nace con el alto de toda la lista:
    // así la vista no pierde su posición al reemplazar la tabla anterior.
    const columnCount = Math.max(1, columnOrder.filter((key) => columns[key] && !autoHidden.has(key)).length);
    const spacer = () => {
      const tr = document.createElement("tr");
      tr.className = "track-spacer";
      tr.setAttribute("aria-hidden", "true");
      const td = document.createElement("td");
      td.colSpan = columnCount;
      tr.appendChild(td);
      tbody.appendChild(tr);
      return td;
    };
    const next: RowWindow = {
      tracks,
      tbody,
      top: spacer(),
      bottom: spacer(),
      rows: new Map(),
      start: 0,
      end: 0,
      build: buildRow,
    };
    setSpacers(next);
    keyboardIndex = -1;
    // Lo que ya no está en la lista (otra búsqueda, archivo borrado) sale de la selección.
    const present = new Set(tracks.map((t) => t.path));
    for (const path of picked) if (!present.has(path)) picked.delete(path);
    anchorIndex = -1;
    updateSelectionBar();

    const previous = table.querySelector("tbody");
    view = next;
    if (previous) previous.replaceWith(tbody);
    else table.appendChild(tbody);
    renderWindow(true);
    showEmptyState(tracks.length, search);
    lastHighlightedPath = store.get().currentTrack?.path;
    const wasFirstReveal = firstReveal;
    revealFirstRender(tbody);
    // Al cambiar de grupo ("Ver por") las canciones nuevas entran en cascada.
    if (animate && !wasFirstReveal) {
      const rows = [...tbody.querySelectorAll(".track-row")];
      staggerIn(rows, visibleCount(rows), { y: 8, step: 0.016 });
    }
  }

  // El store avisa ~2 veces por segundo mientras suena algo (posición) —
  // recorrer TODAS las filas (miles) en cada aviso para no cambiar nada era
  // lo más caro de esta tabla. Solo hace falta repintar cuando la canción
  // que suena es otra.
  let lastHighlightedPath: string | undefined | null = null;
  function refreshPlayingHighlight() {
    const currentPath = store.get().currentTrack?.path;
    if (currentPath === lastHighlightedPath) return;
    lastHighlightedPath = currentPath;
    table.querySelectorAll<HTMLTableRowElement>(".track-row").forEach((tr) => {
      const t = tr.dataset.trackId ? lastTracksById.get(tr.dataset.trackId) : undefined;
      const isCurrent = !!t && t.path === currentPath;
      tr.classList.toggle("is-playing", isCurrent);
      tr.querySelector(".track-row__now-playing-dot")?.classList.toggle("is-visible", isCurrent);
    });
  }
  // Corazón de la fila: marca o desmarca sin seleccionar ni reproducir.
  const paintFavorites = () => {
    table.querySelectorAll<HTMLTableRowElement>(".track-row").forEach((tr) => {
      const t = tr.dataset.trackId ? lastTracksById.get(tr.dataset.trackId) : undefined;
      if (!t) return;
      const on = isFavorite(t);
      tr.classList.toggle("is-favorite", on);
      tr.querySelector(".fav-mark")?.setAttribute("aria-label", translateText(on ? "Quitar de favoritas" : "Añadir a favoritas"));
    });
  };
  window.addEventListener("sonora:favorite-changed", paintFavorites);
  for (const type of ["click", "dblclick", "mousedown"] as const) {
    table.addEventListener(
      type,
      (e) => {
        const mark = (e.target as Element).closest(".fav-mark");
        if (!mark) return;
        e.stopPropagation();
        e.preventDefault();
        if (type !== "click") return;
        const id = mark.closest<HTMLTableRowElement>(".track-row")?.dataset.trackId;
        const t = id ? lastTracksById.get(id) : undefined;
        if (t) setFavorite(t.path, !isFavorite(t));
      },
      true
    );
  }
  // Punto 8: clic afuera de la tabla quita la selección.
  const onDocumentClick = (e: MouseEvent) => {
    const target = e.target as Node;
    // Si el clic vino de un elemento que ya no está en el documento (ej. el
    // título de la barra de reproducción, que al navegar reemplaza toda la
    // vista de biblioteca en el mismo clic), no es un "clic afuera" real —
    // sin este chequeo, la navegación por título deseleccionaba la canción
    // que recién se acababa de marcar, apenas un instante después.
    if (!target.isConnected) return;
    if (!wrapper.contains(target) && !(target as Element).closest?.(".ctx-menu")) clearSelection();
  };

  document.addEventListener("click", onDocumentClick);
  const unsubscribeStore = store.subscribe(refreshPlayingHighlight);
  // Los anchos de columna ahora se calculan en px (ver computeColumnWidthsPx
  // más arriba) en vez de %/calc() de CSS — hay que volver a calcularlos a
  // mano cuando cambia el ancho disponible (ventana, panel lateral, etc.),
  // algo que antes el navegador daba gratis con porcentajes.
  // Mientras un panel se abre/cierra con animación el ancho cambia en cada
  // cuadro: no se recalcula nada hasta que termina (si no, la animación se
  // siente a tirones).
  let settleTimer: number | undefined;
  // Arrastrando el borde de un panel no se reparten columnas por cuadro: al soltar se hace una vez.
  let resizeDirty = false;
  // La tabla conserva su ancho mientras se arrastra (redistribuir cientos de filas por cuadro es lo
  // que hacía tosco el arrastre); al soltar se acomoda de una vez.
  const onPanelResizeStart = () => {
    table.style.width = `${table.getBoundingClientRect().width}px`;
  };
  const onPanelResizeEnd = () => {
    table.style.width = "";
    if (resizeDirty) relayout();
    resizeDirty = false;
  };
  window.addEventListener("sonora:panel-resize-start", onPanelResizeStart);
  window.addEventListener("sonora:panel-resize-end", onPanelResizeEnd);
  resizeObserver = new ResizeObserver(() => {
    if (document.body.classList.contains("is-panel-resizing")) {
      resizeDirty = true;
      return;
    }
    // Con un cambio de ancho anunciado (ver `onLayoutWillChange`) las columnas ya
    // están resueltas para el ancho final: no se toca nada mientras dura.
    if (widthOverride !== null) return;
    if (document.querySelector(".app-shell.is-panel-toggling, .grouped-browser.is-toggling")) {
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => relayout(), 160);
      return;
    }
    relayout();
  });
  // Un panel (lista de "Ver por", panel derecho) está por abrirse o cerrarse y
  // anuncia cuánto va a cambiar el ancho de la tabla. Se resuelve de entrada qué
  // columnas entran en el ancho FINAL y se les da su ancho en porcentaje: durante
  // la animación escalan solas con la tabla y al terminar no hay saltos.
  let overrideTimer: number | undefined;
  const onLayoutWillChange = (e: Event) => {
    const delta = (e as CustomEvent<{ delta: number }>).detail?.delta ?? 0;
    const finalWidth = wrapper.getBoundingClientRect().width + delta;
    if (finalWidth <= 0) return;
    widthOverride = finalWidth;
    const next = computeAutoHidden();
    if (!sameSet(next, autoHidden)) {
      autoHidden = next;
      table.querySelector("thead")?.remove();
      table.prepend(renderHeader());
      void renderRows(lastSearch, false, true);
    }
    const ths = [...table.querySelectorAll<HTMLElement>("thead th")];
    const widths = computeColumnWidthsPx(ths.map((th) => [th.dataset.columnKey as keyof VisibleColumns, ""]));
    // Las columnas se resuelven UNA vez (con el ancho final, en porcentaje) y es la tabla entera la
    // que se ensancha/achica con la misma curva que la columna que se abre o cierra: así las
    // columnas escalan juntas, sin saltar de golpe a su lugar final antes de que llegue el espacio.
    const startWidth = table.getBoundingClientRect().width;
    const detail = (e as CustomEvent<{ ms?: number; ease?: string }>).detail;
    const ms = detail?.ms ?? 240;
    const ease = detail?.ease ?? "cubic-bezier(0.2, 0.8, 0.2, 1)";
    // Parten de las proporciones de ahora (sin salto) y viajan a las finales.
    const from = ths.map((th) => th.getBoundingClientRect().width);
    ths.forEach((th, i) => {
      th.style.transition = "none";
      th.style.width = `${(from[i] / startWidth) * 100}%`;
    });
    table.style.transition = "none";
    table.style.width = `${startWidth}px`;
    void table.offsetWidth;
    const motion = `width ${ms}ms ${ease}`;
    table.style.transition = motion;
    table.style.width = `${finalWidth}px`;
    ths.forEach((th) => {
      const px = widths[th.dataset.columnKey as keyof VisibleColumns];
      th.style.transition = motion;
      if (px != null) th.style.width = `${(px / finalWidth) * 100}%`;
    });
    window.clearTimeout(overrideTimer);
    overrideTimer = window.setTimeout(() => {
      widthOverride = null;
      table.style.transition = "";
      table.style.width = "";
      table.querySelectorAll<HTMLElement>("thead th").forEach((th) => (th.style.transition = ""));
      relayout();
    }, 520);
  };
  window.addEventListener("sonora:layout-will-change", onLayoutWillChange);
  const onAppearanceVar = (e: Event) => {
    const d = (e as CustomEvent<string>).detail;
    if (d === "titleCover") void renderRows(lastSearch, false, true);
    else renderWindow(true); // el alto de las filas puede haber cambiado
  };
  window.addEventListener("sonora:appearance-var-changed", onAppearanceVar);
  // "Ir a la canción" (clic en el título de la que suena).
  const onRevealTrack = (e: Event) => {
    const detail = (e as CustomEvent<{ id: number; done: boolean }>).detail;
    const index = view ? view.tracks.findIndex((t) => t.id === detail.id) : -1;
    if (index < 0 || !table.isConnected) return;
    detail.done = true;
    const row = scrollToIndex(index, "center");
    const entry = row ? rowActions.get(row) : undefined;
    if (row && entry) selectRowEl(row, entry.track, false);
  };
  window.addEventListener("sonora:reveal-track", onRevealTrack);
  function relayout() {
    const next = computeAutoHidden();
    if (!sameSet(next, autoHidden)) {
      autoHidden = next;
      table.querySelector("thead")?.remove();
      table.prepend(renderHeader());
      void renderRows(lastSearch, false, true);
    } else {
      reflowColumnWidths();
    }
  }
  resizeObserver.observe(wrapper);
  // Punto (vista de biblioteca en cuadrícula, rediseño visual): este
  // singleton ahora vive en un módulo compartido con createCoverGrid — solo
  // una vista de contenido (tabla o cuadrícula) está montada a la vez, y
  // pasar de una a la otra tiene que apagar los listeners de la que sea que
  // estuviera antes, no solo de "la tabla anterior".
  swapActiveLibraryView(() => {
    document.removeEventListener("click", onDocumentClick);
    document.removeEventListener("keydown", onSelectionKeys, true);
    unsubscribeStore();
    window.removeEventListener("sonora:layout-will-change", onLayoutWillChange);
    window.removeEventListener("sonora:appearance-var-changed", onAppearanceVar);
    window.removeEventListener("sonora:reveal-track", onRevealTrack);
    scroller?.removeEventListener("scroll", onScroll);
    sizeObserver?.disconnect();
    window.removeEventListener("sonora:panel-resize-start", onPanelResizeStart);
    window.removeEventListener("sonora:panel-resize-end", onPanelResizeEnd);
    window.clearTimeout(overrideTimer);
    resizeObserver?.disconnect();
  });

  autoHidden = computeAutoHidden();
  const initialHead = renderHeader();
  // Oculto hasta que lleguen las filas, para que entren juntos.
  if (speedFactor() > 0) initialHead.style.opacity = "0";
  table.appendChild(initialHead);
  renderRows();

  return {
    refresh: renderRows,
    getTracks: () => lastTracks,
    /** Vuelve a calcular qué columnas sobran (al cambiar de grupo en «Ver por») y rehace el encabezado. */
    syncHiddenColumns: () => {
      const next = computeAutoHidden();
      if (sameSet(next, autoHidden)) return;
      autoHidden = next;
      table.querySelector("thead")?.remove();
      table.prepend(renderHeader());
    },
    setColumns: (cols: VisibleColumns) => {
      // Punto (ronda H, bug reportado por el usuario): esto armaba el
      // header NUEVO antes de aplicar los cambios a `columns` — el header
      // salía con los valores VIEJOS (renderHeader() lee `columns` en el
      // momento en que se lo llama, no de forma diferida), y quedaba así
      // hasta el próximo remount real de la vista (o un reinicio de la
      // app). El orden importa: primero actualizar `columns`, recién
      // después construir header y filas con esos valores ya al día.
      Object.assign(columns, cols);
      autoHidden = computeAutoHidden();
      table.querySelector("thead")?.remove();
      table.prepend(renderHeader());
      renderRows(lastSearch);
    },
    setOrder: (newOrder: (keyof VisibleColumns)[]) => {
      order = newOrder;
      autoHidden = computeAutoHidden();
      table.querySelector("thead")?.remove();
      table.prepend(renderHeader());
      renderRows(lastSearch);
    },
  };
}
