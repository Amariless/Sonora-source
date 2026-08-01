import { api, type TrackRow } from "../lib/invoke";
import { store, playFromQueue } from "../lib/store";
import { icon } from "../lib/icons";
import { showTrackContextMenu } from "./track-context-menu";
import { getLibrarySortField, getLibrarySortDir, getBackendDefaultSort, getPlaylistSortDir } from "../lib/library-sort-config";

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

type SortKey = "title" | "artist" | "album" | "year" | "genre" | "duration_secs";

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

const DEFAULT_COLUMNS: VisibleColumns = {
  title: true,
  artist: true,
  album: true,
  year: true,
  genre: false,
  duration: true,
  quality: true,
  rating: false,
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
  rating: 1.2,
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

// Punto M-6: antes esto se guardaba por `t.id` — el id autoincremental de
// la base de datos, que cambia si la canción se borra y se vuelve a
// escanear (ej. "eliminar archivo" + rescan). Eso perdía el rating sin
// aviso. Ahora se guarda por ruta de archivo, que es estable. `getRating`
// migra sola la primera vez que lee una calificación vieja.
function ratingKey(t: TrackRow): string {
  return `sonora:rating:path:${t.path}`;
}
export function getRating(t: TrackRow): number {
  const byPath = localStorage.getItem(ratingKey(t));
  if (byPath !== null) return Number(byPath);
  const legacyKey = `sonora:rating:${t.id}`;
  const legacy = localStorage.getItem(legacyKey);
  if (legacy !== null) {
    localStorage.setItem(ratingKey(t), legacy);
    localStorage.removeItem(legacyKey);
    return Number(legacy);
  }
  // Punto 5 (ronda H, continuación): sin ningún rating puesto a mano
  // TODAVÍA dentro de Sonora, cae al que ya traía el archivo (otro
  // reproductor, ver embedded_rating en el escaneo) en vez de mostrar
  // vacío. En cuanto el usuario califica algo desde acá, esa calificación
  // manual pasa a mandar (arriba) y esta rama deja de consultarse para esa
  // canción.
  return t.embedded_rating ?? 0;
}
export function setRating(t: TrackRow, stars: number) {
  localStorage.setItem(ratingKey(t), String(stars));
}

// Solo una tabla de canciones está visible a la vez (la de la página
// actual). Sin esto, cada navegación a Biblioteca/playlist/"ver por"
// dejaba vivo para siempre un listener de document + una suscripción al
// store de la instancia anterior — se iban acumulando con cada clic en
// toda la app, y eran la causa real de que la UI se sintiera cada vez más
// lenta con el uso (punto 6).
let activeTableCleanup: (() => void) | null = null;

export function createTrackTable(
  container: HTMLElement,
  columns: VisibleColumns,
  fetchTracks: (search: string) => Promise<TrackRow[]> = (search) => api.listTracks(search, 200, 0, getBackendDefaultSort()),
  playlistContext?: { path: string; siblingPath?: string; playlistId?: string },
  // Punto 2 (ronda H, continuación): antes el orden de columnas era un
  // único ajuste global (`getColumnOrder()`, leído directo acá) — ahora
  // quien monta la tabla puede pasar el orden de ESA vista puntual. Se
  // guarda en una variable local mutable (no una constante) para que
  // `setOrder()` pueda cambiarlo en caliente, igual que ya hacía
  // `setColumns` con `columns`.
  initialOrder?: (keyof VisibleColumns)[]
) {
  const wrapper = document.createElement("div");
  wrapper.className = "track-table-wrapper";
  const table = document.createElement("table");
  table.className = "track-table";
  wrapper.appendChild(table);
  container.appendChild(wrapper);

  let order: (keyof VisibleColumns)[] = initialOrder ?? getColumnOrder();
  let lastTracks: TrackRow[] = [];
  // sortKey === null significa "sin filtro" -> orden por defecto
  // (cronológico, canción modificada más recientemente arriba).
  const storedSortKey = localStorage.getItem("sonora:sortKey");
  let sortKey: SortKey | null = storedSortKey && storedSortKey !== "null" ? (storedSortKey as SortKey) : null;
  let sortDir: "asc" | "desc" = (localStorage.getItem("sonora:sortDir") as "asc" | "desc") ?? "asc";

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
      .filter(([key]) => columns[key]);
    const weights = getColumnWeights();
    const totalWeight = headers.reduce((sum, [key]) => sum + weights[key], 0);

    const thead = document.createElement("thead");
    const tr = document.createElement("tr");
    headers.forEach(([key, label], i) => {
      const th = document.createElement("th");
      th.dataset.columnKey = key;
      th.style.width = `${(weights[key] / totalWeight) * 100}%`;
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
          localStorage.setItem("sonora:sortKey", sortKey ?? "null");
          localStorage.setItem("sonora:sortDir", sortDir);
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
          handle.setPointerCapture(e.pointerId);
          handle.classList.add("is-dragging");

          const onMove = (ev: PointerEvent) => {
            const delta = ev.clientX - startX;
            const minPx = 40;
            const widthA = Math.max(minPx, Math.min(startWidthA + startWidthB - minPx, startWidthA + delta));
            const widthB = startWidthA + startWidthB - widthA;
            const newWeightA = pairWeight * (widthA / (widthA + widthB));
            const newWeightB = pairWeight - newWeightA;
            weights[key] = newWeightA;
            weights[nextKey] = newWeightB;
            th.style.width = `${(newWeightA / totalWeight) * 100}%`;
            nextTh.style.width = `${(newWeightB / totalWeight) * 100}%`;
          };
          const onUp = () => {
            handle.classList.remove("is-dragging");
            handle.removeEventListener("pointermove", onMove);
            handle.removeEventListener("pointerup", onUp);
            handle.removeEventListener("pointercancel", onUp);
            saveColumnWeights(weights);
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
      if (playlistContext) {
        // Punto 13/7: en una playlist, "sin filtro" es el orden de adición
        // a ESA playlist — tal cual el orden en que ya vienen (ver
        // renderPlaylistView en library.ts). Solo la dirección es
        // configurable (punto 7): "desc" la muestra al revés.
        return getPlaylistSortDir() === "desc" ? [...tracks].reverse() : tracks;
      }
      // Punto 7: por defecto es cronológico (canción modificada más
      // recientemente arriba), pero el campo (modificación de archivo vs.
      // fecha de adición a la biblioteca) y la dirección son configurables
      // desde Configuración → Biblioteca.
      const field = getLibrarySortField() === "added" ? "date_added_at" : "file_mtime";
      const dir = getLibrarySortDir();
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

  let lastSearch = "";

  async function renderRows(search = "") {
    lastSearch = search;
    const tracks = sortTracks(await fetchTracks(search));
    lastTracks = tracks;
    const tbody = document.createElement("tbody");
    const currentPath = store.get().currentTrack?.path;
    const selectedId = store.get().selectedTrackId;
    // Punto M-7: antes se leía y parseaba de localStorage una vez POR FILA
    // (siempre el mismo valor) — con miles de canciones eso es miles de
    // parseos redundantes en cada render. Ahora usa directamente `order`
    // (variable local de esta tabla, la misma que lee/actualiza el header).
    const columnOrder = order;

    tracks.forEach((t, index) => {
      const tr = document.createElement("tr");
      tr.className = "track-row";
      tr.classList.toggle("is-selected", t.id === selectedId);
      tr.dataset.trackId = String(t.id);

      tr.addEventListener("click", (e) => {
        e.stopPropagation();
        store.set({ selectedTrackId: t.id });
        container.querySelectorAll(".track-row").forEach((row) => row.classList.remove("is-selected"));
        tr.classList.add("is-selected");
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
            )}</span><span>${t.title ?? "(sin título)"}</span>`,
            "track-row__title"
          ),
        artist: () => cell(t.artist ?? "—", "track-row__secondary"),
        album: () => cell(t.album ?? "—", "track-row__secondary"),
        year: () => cell(t.year ? String(t.year) : "—", "track-row__secondary mono"),
        genre: () => cell(t.genre ?? "—", "track-row__secondary"),
        duration: () => cell(formatDuration(t.duration_secs), "track-row__secondary mono"),
        quality: () => cell(formatQuality(t), "track-row__secondary mono"),
        rating: () => {
          const td = document.createElement("td");
          td.className = "track-row__rating";
          const rating = getRating(t);
          for (let i = 1; i <= 5; i++) {
            const starEl = document.createElement("span");
            starEl.className = "star-btn" + (i <= rating ? " is-filled" : "");
            starEl.innerHTML = icon("star", 10);
            starEl.addEventListener("click", (e) => {
              e.stopPropagation();
              setRating(t, i === rating ? 0 : i); // clic en la misma estrella = quitar rating
              renderRows(lastSearch);
            });
            td.appendChild(starEl);
          }
          return td;
        },
      };

      // Punto 8: mismo bug que el header — antes esto era una secuencia
      // fija de `if (columns.x) ...` sin relación con el orden guardado en
      // Configuración. Ahora recorre getColumnOrder() para que la fila
      // quede alineada con el header, sea cual sea el orden elegido.
      for (const key of columnOrder) {
        if (columns[key]) tr.appendChild(cellBuilders[key]());
      }

      tbody.appendChild(tr);
    });

    table.querySelector("tbody")?.remove();
    table.appendChild(tbody);
  }

  function refreshPlayingHighlight() {
    const currentPath = store.get().currentTrack?.path;
    table.querySelectorAll<HTMLTableRowElement>(".track-row").forEach((tr) => {
      const t = lastTracks.find((lt) => String(lt.id) === tr.dataset.trackId);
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

  activeTableCleanup?.(); // saca los del árbol anterior antes de agregar los nuevos
  document.addEventListener("click", onDocumentClick);
  const unsubscribeStore = store.subscribe(refreshPlayingHighlight);
  activeTableCleanup = () => {
    document.removeEventListener("click", onDocumentClick);
    unsubscribeStore();
  };

  table.appendChild(renderHeader());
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
      table.querySelector("thead")?.remove();
      table.prepend(renderHeader());
      renderRows(lastSearch);
    },
    setOrder: (newOrder: (keyof VisibleColumns)[]) => {
      order = newOrder;
      table.querySelector("thead")?.remove();
      table.prepend(renderHeader());
      renderRows(lastSearch);
    },
  };
}
