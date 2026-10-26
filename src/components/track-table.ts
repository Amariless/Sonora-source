import { appShown, markFirstContent } from "../lib/boot";
import { speedFactor, staggerIn, slideIn } from "../lib/motion";
import { api, type TrackRow } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
import { store, playFromQueue } from "../lib/store";
import { icon } from "../lib/icons";
import { getRating, setRating } from "../lib/ratings";
import { showTrackContextMenu } from "./track-context-menu";
import { swapActiveLibraryView } from "../lib/active-library-view";
import {
  getViewSort,
  saveViewSort,
  defaultLibrarySort,
  defaultPlaylistSort,
  viewSortToBackendString,
  type SortKey,
  type ViewSort,
} from "../lib/view-options-store";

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
};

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


export function createTrackTable(
  container: HTMLElement,
  columns: VisibleColumns,
  // Punto 2 (reporte del usuario): identifica esta vista puntual para el
  // orden (ver más abajo) — mismo `viewKey` que ya usan columnas/filtros
  // (setupViewOptionsMenu). Va ANTES de `fetchTracks` porque su valor por
  // defecto lo necesita.
  viewKey: string,
  fetchTracks: (search: string) => Promise<TrackRow[]> = (search) =>
    api.listTracks(search, 200, 0, viewSortToBackendString(getViewSort(viewKey, defaultLibrarySort()))),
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
  options: { keepDataOrder?: boolean } = {}
) {
  const wrapper = document.createElement("div");
  wrapper.className = "track-table-wrapper";
  const table = document.createElement("table");
  table.className = "track-table";
  wrapper.appendChild(table);
  container.appendChild(wrapper);

  let order: (keyof VisibleColumns)[] = initialOrder ?? getColumnOrder();
  let lastTracks: TrackRow[] = [];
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
  function computeColumnWidthsPx(headers: [keyof VisibleColumns, string][]): Partial<Record<keyof VisibleColumns, number>> {
    const weights = getColumnWeights();
    const hasRating = headers.some(([key]) => key === "rating");
    const ratingWidthPx = getRatingColumnWidthPx();
    const totalWeight = headers.reduce((sum, [key]) => sum + weights[key], 0);
    const nonRatingWeightTotal = headers.filter(([key]) => key !== "rating").reduce((sum, [key]) => sum + weights[key], 0);
    const tableWidthPx = wrapper.getBoundingClientRect().width;
    const remainingPx = hasRating ? Math.max(0, tableWidthPx - ratingWidthPx) : tableWidthPx;
    const result: Partial<Record<keyof VisibleColumns, number>> = {};
    for (const [key] of headers) {
      if (key === "rating") {
        result[key] = ratingWidthPx;
      } else if (hasRating) {
        result[key] = remainingPx * (weights[key] / nonRatingWeightTotal);
      } else {
        result[key] = tableWidthPx * (weights[key] / totalWeight);
      }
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
  function computeAutoHidden(): Set<keyof VisibleColumns> {
    const hidden = new Set<keyof VisibleColumns>();
    const available = wrapper.clientWidth;
    if (available <= 0) return hidden; // contenedor todavía sin medir/oculto
    const shown = new Set(order.filter((key) => columns[key]));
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
    const labels: Record<keyof VisibleColumns, string> = {
      title: "Título",
      artist: "Artista",
      album: "Álbum",
      year: "Año",
      genre: "Género",
      duration: "Duración",
      quality: "Calidad",
      rating: "Rating",
    };
    const headers: [keyof VisibleColumns, string][] = order
      .map((key) => [key, labels[key]] as [keyof VisibleColumns, string])
      .filter(([key]) => columns[key] && !autoHidden.has(key));
    const weights = getColumnWeights();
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
        th.textContent = label;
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
          const startX = e.clientX;
          const startWidthA = th.getBoundingClientRect().width;
          const nextTh = tr.children[i + 1] as HTMLElement;
          const startWidthB = nextTh.getBoundingClientRect().width;
          const pairWeight = weights[key] + weights[nextKey];
          // "rating" no tiene peso relativo (ancho fijo en px) — si es una
          // de las dos columnas del par, arrastrar cambia ese ancho fijo
          // directamente en vez de repartir pesos.
          const draggingRating = key === "rating" || nextKey === "rating";
          // Ancho de tabla + suma de pesos "no rating" al empezar el
          // arrastre — se usan para el lado no-rating del par (siempre en
          // PX literales, ver comentario grande junto a computeColumnWidthsPx
          // más arriba: calc() no anda para esto).
          const dragTableWidthPx = wrapper.getBoundingClientRect().width;
          const dragNonRatingWeightTotal = headers.filter(([k]) => k !== "rating").reduce((sum, [k]) => sum + weights[k], 0);
          handle.setPointerCapture(e.pointerId);
          handle.classList.add("is-dragging");

          const onMove = (ev: PointerEvent) => {
            const delta = ev.clientX - startX;
            const minPx = 40;
            if (key === "rating") {
              const px = Math.max(RATING_COLUMN_MIN_PX, Math.min(RATING_COLUMN_MAX_PX, startWidthA + delta));
              th.style.width = `${px}px`;
              const remaining = Math.max(0, dragTableWidthPx - px);
              nextTh.style.width = `${remaining * (weights[nextKey] / dragNonRatingWeightTotal)}px`;
            } else if (nextKey === "rating") {
              const px = Math.max(RATING_COLUMN_MIN_PX, Math.min(RATING_COLUMN_MAX_PX, startWidthB - delta));
              nextTh.style.width = `${px}px`;
              const remaining = Math.max(0, dragTableWidthPx - px);
              th.style.width = `${remaining * (weights[key] / dragNonRatingWeightTotal)}px`;
            } else {
              const widthA = Math.max(minPx, Math.min(startWidthA + startWidthB - minPx, startWidthA + delta));
              const widthB = startWidthA + startWidthB - widthA;
              const newWeightA = pairWeight * (widthA / (widthA + widthB));
              const newWeightB = pairWeight - newWeightA;
              weights[key] = newWeightA;
              weights[nextKey] = newWeightB;
              th.style.width = `${widthA}px`;
              nextTh.style.width = `${widthB}px`;
            }
          };
          const onUp = () => {
            handle.classList.remove("is-dragging");
            handle.removeEventListener("pointermove", onMove);
            handle.removeEventListener("pointerup", onUp);
            handle.removeEventListener("pointercancel", onUp);
            saveColumnWeights(weights);
            if (draggingRating) {
              const finalPx = parseFloat((key === "rating" ? th : nextTh).style.width);
              saveRatingColumnWidthPx(finalPx);
              // Las demás columnas quedaron con el `calc()` de ANTES del
              // arrastre embebido en su propio string — se re-arma el
              // header entero para que todas vuelvan a sumar 100% de
              // verdad contra el ancho fijo nuevo.
              thead.replaceWith(renderHeader());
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
      const av = a[key as keyof TrackRow];
      const bv = b[key as keyof TrackRow];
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
    if (!firstReveal) return;
    firstReveal = false;
    const head = table.querySelector<HTMLElement>("thead");
    const rows = [...tbody.querySelectorAll(".track-row")];
    void appShown.then(() => {
      if (!head) return;
      if (speedFactor() === 0) head.style.removeProperty("opacity");
      else slideIn(head, 0, -6, 0.3);
      staggerIn(rows, 22, { y: 8, step: 0.016, delay: 0.06 });
    });
  }

  let lastSearch = "";
  // Firma de lo que se dibujó la última vez. Los reescaneos periódicos
  // ("escanear cada N segundos") llaman a refresh() aunque no haya cambiado
  // nada — reconstruir toda la tabla en ese caso hacía que la fila
  // seleccionada "saltara" de nuevo (reanimaba el contorno) cada tanto y
  // reiniciaba el hover/estado visual de la lista para nada.
  let lastRenderSignature = "";

  let renderGeneration = 0;
  async function renderRows(search = "") {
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
      tracks = sortTracks(await fetchTracks(search));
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
      td.textContent = "No se pudo buscar. Probá de nuevo en un momento.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      table.querySelector("tbody")?.remove();
      table.appendChild(tbody);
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
      tracks
        .map(
          (t) =>
            `${t.id}:${t.path}:${t.file_mtime}:${t.title}:${t.artist}:${t.album}:${t.year}:${t.genre}:${t.duration_secs}:${getRating(t)}`
        )
        .join("\n");
    if (signature === lastRenderSignature && table.querySelector("tbody .track-row")) {
      lastTracks = tracks;
      lastTracksById = new Map(tracks.map((t) => [String(t.id), t]));
      return;
    }
    lastRenderSignature = signature;
    lastTracks = tracks;
    lastTracksById = new Map(tracks.map((t) => [String(t.id), t]));
    const tbody = document.createElement("tbody");
    const currentPath = store.get().currentTrack?.path;
    const selectedId = store.get().selectedTrackId;
    // Punto M-7: antes se leía y parseaba de localStorage una vez POR FILA
    // (siempre el mismo valor) — con miles de canciones eso es miles de
    // parseos redundantes en cada render. Ahora usa directamente `order`
    // (variable local de esta tabla, la misma que lee/actualiza el header).
    const columnOrder = order;

    const buildRow = (t: TrackRow, index: number) => {
      const tr = document.createElement("tr");
      tr.className = "track-row";
      tr.classList.toggle("is-selected", t.id === selectedId);
      tr.dataset.trackId = String(t.id);

      tr.addEventListener("click", (e) => {
        e.stopPropagation();
        store.set({ selectedTrackId: t.id });
        container.querySelectorAll(".track-row").forEach((row) => row.classList.remove("is-selected", "just-selected"));
        tr.classList.add("is-selected");
        // El destello del contorno es solo para el momento del clic (no
        // para cada vez que la fila se vuelve a dibujar con la clase fija).
        void tr.offsetWidth;
        tr.classList.add("just-selected");
        tr.addEventListener("animationend", () => tr.classList.remove("just-selected"), { once: true });
      });

      tr.addEventListener("dblclick", () => {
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
      });

      tr.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showTrackContextMenu(e.clientX, e.clientY, {
          track: t,
          playlistContext,
          onChanged: () => renderRows(lastSearch),
        });
      });

      const cell = (content: string, cls = "") => {
        const td = document.createElement("td");
        if (cls) td.className = cls;
        td.innerHTML = content;
        return td;
      };

      const isCurrent = t.path === currentPath;
      // Antes esto vivía adentro del cellBuilder de "title", así que si esa
      // columna estaba oculta la fila nunca se resaltaba como "sonando
      // ahora". Se aplica acá, sin depender de qué columnas estén visibles.
      tr.classList.toggle("is-playing", isCurrent);

      const cellBuilders: Record<keyof VisibleColumns, () => HTMLElement> = {
        title: () =>
          cell(
            `<span class="track-row__now-playing-dot${isCurrent ? " is-visible" : ""}">${icon(
              "disc3",
              13
            )}</span><span>${escapeHtml(t.title ?? "(sin título)")}</span>`,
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
          for (let i = 1; i <= 5; i++) {
            const starEl = document.createElement("button");
            starEl.type = "button";
            starEl.className = "star-btn" + (i <= rating ? " is-filled" : "");
            starEl.title = `${i} estrella${i === 1 ? "" : "s"}`;
            // Bug real (reporte del usuario): este "10" nunca se había
            // aplicado de verdad — el bug de icon() (ver icons.ts) hacía
            // que TODOS los íconos de la app quedaran en su tamaño nativo
            // de archivo (24px) sin importar el número pedido acá. El
            // ancho de la columna "rating" (DEFAULT_COLUMN_WEIGHTS.rating
            // más abajo) se terminó calibrando a ojo contra esas estrellas
            // de 24px reales. Ahora que icon() sí respeta el tamaño
            // pedido, un "10" de golpe se ve DIMINUTO adentro de una
            // columna pensada para algo mucho más grande. 13px iguala el
            // font-size de la fila (.track-row td, 13px) — con eso el
            // ancho de columna existente vuelve a quedar proporcionado sin
            // tener que tocarlo también.
            starEl.innerHTML = icon("star", 13);
            starEl.addEventListener("click", (e) => {
              e.stopPropagation();
              setRating(t, i === rating ? 0 : i); // clic en la misma estrella = quitar rating
              renderRows(lastSearch);
            });
            starsWrap.appendChild(starEl);
          }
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

      tbody.appendChild(tr);
    };

    // Las primeras filas se dibujan de una (lo que se ve sin scrollear) y el
    // resto en tandas chicas, sin trabar la pantalla: con miles de canciones
    // (por ejemplo "Ver por") armar todas juntas congelaba el clic.
    const FIRST_BATCH = 50;
    const BATCH = 80;
    let next = 0;
    for (; next < Math.min(FIRST_BATCH, tracks.length); next++) buildRow(tracks[next], next);

    table.querySelector("tbody")?.remove();
    table.appendChild(tbody);
    lastHighlightedPath = currentPath;
    revealFirstRender(tbody);

    const pump = () => {
      // Si mientras tanto llegó otro dibujado, esta tanda ya no sirve.
      if (myGeneration !== renderGeneration || tbody.parentNode !== table) return;
      const end = Math.min(tracks.length, next + BATCH);
      for (; next < end; next++) buildRow(tracks[next], next);
      if (next < tracks.length) window.setTimeout(pump, 24);
    };
    if (next < tracks.length) window.setTimeout(pump, 24);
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
  // Punto 8: clic afuera de la tabla quita la selección.
  const onDocumentClick = (e: MouseEvent) => {
    const target = e.target as Node;
    // Si el clic vino de un elemento que ya no está en el documento (ej. el
    // título de la barra de reproducción, que al navegar reemplaza toda la
    // vista de biblioteca en el mismo clic), no es un "clic afuera" real —
    // sin este chequeo, la navegación por título deseleccionaba la canción
    // que recién se acababa de marcar, apenas un instante después.
    if (!target.isConnected) return;
    if (!wrapper.contains(target)) {
      store.set({ selectedTrackId: null });
      table.querySelectorAll(".track-row").forEach((row) => row.classList.remove("is-selected"));
    }
  };

  document.addEventListener("click", onDocumentClick);
  const unsubscribeStore = store.subscribe(refreshPlayingHighlight);
  // Los anchos de columna ahora se calculan en px (ver computeColumnWidthsPx
  // más arriba) en vez de %/calc() de CSS — hay que volver a calcularlos a
  // mano cuando cambia el ancho disponible (ventana, panel lateral, etc.),
  // algo que antes el navegador daba gratis con porcentajes.
  resizeObserver = new ResizeObserver(() => {
    const next = computeAutoHidden();
    if (!sameSet(next, autoHidden)) {
      autoHidden = next;
      table.querySelector("thead")?.remove();
      table.prepend(renderHeader());
      void renderRows(lastSearch);
    } else {
      reflowColumnWidths();
    }
  });
  resizeObserver.observe(wrapper);
  // Punto (vista de biblioteca en cuadrícula, rediseño visual): este
  // singleton ahora vive en un módulo compartido con createCoverGrid — solo
  // una vista de contenido (tabla o cuadrícula) está montada a la vez, y
  // pasar de una a la otra tiene que apagar los listeners de la que sea que
  // estuviera antes, no solo de "la tabla anterior".
  swapActiveLibraryView(() => {
    document.removeEventListener("click", onDocumentClick);
    unsubscribeStore();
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
