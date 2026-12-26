import { speedFactor } from "../lib/motion";
import { textMatcher } from "../lib/text-search";
import { coverThumbSrc } from "../lib/cover-src";
import { escapeHtml } from "../lib/escape-html";
import { api, ALL_TRACKS, type TrackRow } from "../lib/invoke";
import { createTrackTable, loadVisibleColumns, getColumnOrder, type VisibleColumns } from "../components/track-table";
import { createCoverGrid } from "../components/cover-grid";
import { getLibraryViewMode } from "../lib/library-view-config";
import { getRating } from "../lib/ratings";
import { icon } from "../lib/icons";
import { getVisiblePlaylists } from "../lib/playlists-store";
import { getBrowseFieldDef } from "../lib/browse-categories-config";
import { setupViewOptionsMenu } from "../components/view-options-menu";
import {
  getViewColumns,
  getViewColumnOrder,
  getViewFilters,
  matchesViewFilters,
  getViewSort,
  defaultLibrarySort,
  viewSortToBackendString,
  type ViewFilters,
} from "../lib/view-options-store";
import { getSmartPlaylistDef } from "../lib/smart-playlist-store";
import { getScrollPosition, saveScrollPosition } from "../lib/scroll-position-store";
import { getAllTracksCached, invalidateAllTracksCache } from "../lib/track-cache";
import { beginPanelResize, endPanelResize, perFrame } from "../lib/panel-resize";
import { t, tr } from "../lib/i18n";
import logoGray from "../assets/logo-gray.png";
import { createViewHeader, mosaicCovers, type HeadArt, type ViewHeaderOptions } from "../components/view-summary";
import { tableSkeletonHtml } from "../lib/table-skeleton";
import { libraryEmptyState, filteredOutState, type EmptyStateConfig } from "../components/empty-state";
import { favoritesIncludeStars, isFavorite } from "../lib/favorites";

// Cabecera de cada vista: nombre, cantidad, Reproducir / Aleatorio y buscador (components/view-summary.ts).
function mountHeader(container: HTMLElement, opts: ViewHeaderOptions) {
  const header = createViewHeader(opts);
  container.querySelector("#view-head-slot")?.replaceWith(header.el);
  return header;
}
function withHeader(
  fetch: (search: string) => Promise<TrackRow[]>,
  header: ReturnType<typeof createViewHeader>,
  after?: (tracks: TrackRow[]) => void
) {
  return async (search: string) => {
    const tracks = await fetch(search);
    header.update(tracks, search.trim().length > 0);
    after?.(tracks);
    return tracks;
  };
}

// Género no tiene una "portada" real de ningún lado — en vez de salir a
// buscar una imagen a internet (dependencia externa, límites de uso,
// privacidad), le damos a cada género un mosaico de color distinto y
// estable (mismo género, mismo color siempre) a partir de su nombre.
function hashHue(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  return hash % 360;
}

// Mientras una portada llega (o si no hay), el cuadro muestra el logo de Sonora en gris (global.css).
const PLACEHOLDER = `<img class="group-list__placeholder" src="${logoGray}" alt="" />`;

function groupThumbHtml(field: string, value: string, coverSrc: string | null): string {
  if (coverSrc) {
    // Punto 2: con cientos de artistas/álbumes, cargar y decodificar TODAS
    // las portadas de una sola vez es lo que hacía sentir laggeado el
    // primer render — "data-src" deja que se pidan de a poco. `coverSrc`
    // ya es la MINIATURA (esquema sonora-thumb://, ver cover-src.ts), no la
    // portada original de varios cientos de KB.
    return `<span class="group-list__thumb group-list__thumb--cover">${PLACEHOLDER}<img class="group-list__cover" data-src="${coverSrc}" alt="" decoding="async" /></span>`;
  }
  if (field === "genre") {
    const hue = hashHue(value);
    return `<div class="group-list__thumb group-list__thumb--generated" style="background: linear-gradient(135deg, hsl(${hue}, 55%, 42%), hsl(${
      (hue + 40) % 360
    }, 55%, 26%));">${icon("music", 18)}</div>`;
  }
  return `<span class="group-list__thumb group-list__thumb--cover">${PLACEHOLDER}</span>`;
}

/** Filas de relleno que se ven en la lista mientras se lee la biblioteca. */
function groupSkeletonHtml(): string {
  return Array.from(
    { length: 12 },
    (_, i) => `<div class="group-skeleton" style="--i:${i}" aria-hidden="true">
      <span class="group-list__thumb group-list__thumb--cover">${PLACEHOLDER}</span>
      <span class="group-skeleton__text"><i style="width:${[72, 54, 83, 61, 68][i % 5]}%"></i><i style="width:38%"></i></span>
    </div>`
  ).join("");
}

// Punto 4 (ronda C): "ver por" ya no está limitado a artista/álbum/género —
// cualquier field de `BrowseFieldDef` (ver browse-categories-config.ts)
// sirve acá, así que esto ahora es un string cualquiera, no una unión fija.
export interface LibraryPageOptions {
  groupBy?: string | null;
  playlistId?: string;
  /** Punto 1: abrir "ver por" con este valor ya seleccionado (ej. saltar
   * directo al artista de la canción sonando desde la barra de reproducción). */
  selectGroupValue?: string;
  /** Punto 8 (ronda D): auto-playlists calculadas en vivo desde estadísticas
   * de reproducción, no archivos guardados en disco. */
  smartPlaylist?: "top" | "recent" | "forgotten" | "favorites" | "unplayed";
}

/** Valor de un campo cualquiera de TrackRow como texto para agrupar/mostrar.
 * "decade"/"quality"/"folder" no son columnas reales — se calculan acá a
 * partir de year/sample_rate+bit_depth/path (punto 4, ronda D: metadatos
 * de "ver por" sin necesitar más columnas nuevas en la base). */
function fieldValueAsString(t: TrackRow, field: string): string | null {
  if (field === "decade") {
    if (!t.year) return null;
    return `${Math.floor(t.year / 10) * 10}s`;
  }
  if (field === "quality") {
    const parts: string[] = [];
    if (t.bit_depth) parts.push(`${t.bit_depth}bit`);
    if (t.sample_rate) parts.push(`${(t.sample_rate / 1000).toFixed(1)}kHz`);
    return parts.length > 0 ? parts.join(" / ") : null;
  }
  if (field === "folder") {
    const segments = t.path.split(/[\\/]/).filter(Boolean);
    segments.pop(); // el nombre del archivo, no la carpeta
    return segments[segments.length - 1] ?? null;
  }
  const raw = (t as unknown as Record<string, unknown>)[field];
  if (raw === null || raw === undefined || raw === "") return null;
  return String(raw);
}

// Punto 2 (ronda H): cada vista se suscribe a "scan-progress" (evento del
// backend, vive más allá del DOM) — sin devolver con qué desuscribirse,
// cada cambio de vista sumaba un listener más, todos apuntando a una tabla
// que ya no estaba en pantalla. Ahora toda vista devuelve su propia función
// de limpieza y quien la llama (renderView en main.ts) la ejecuta antes de
// montar la siguiente.
export function renderLibraryPage(container: HTMLElement, options: LibraryPageOptions = {}): Promise<() => void> {
  if (options.playlistId) return renderPlaylistView(container, options.playlistId);
  if (options.smartPlaylist) return renderSmartPlaylistView(container, options.smartPlaylist);
  if (options.groupBy) return renderGroupedView(container, options.groupBy, options.selectGroupValue);
  return renderFlatView(container);
}

const SMART_PLAYLIST_META: Record<
  NonNullable<LibraryPageOptions["smartPlaylist"]>,
  { title: string; hint: string; fetch: () => Promise<TrackRow[]>; empty: EmptyStateConfig }
> = {
  top: {
    title: "Más escuchadas",
    hint: "Las canciones que más sonaron, de más a menos.",
    fetch: () => api.getTopTracks(100),
    empty: { icon: "activity", title: "Aún no hay canciones más escuchadas", text: "Escucha música y aquí irá apareciendo lo que más suena." },
  },
  recent: {
    title: "Añadidas recientemente",
    hint: "Lo último que entró a la biblioteca.",
    fetch: () => api.listTracks("", 100, 0, "added_desc"),
    empty: { icon: "clock", title: "Aún no hay nada reciente", text: "Las canciones nuevas de tus carpetas aparecerán aquí." },
  },
  forgotten: {
    title: "Redescubrimientos",
    hint: "Canciones que gustaron de verdad pero hace tiempo que no suenan.",
    fetch: () => api.getForgottenFavorites(100),
    empty: {
      icon: "sparkles",
      title: "Nada que redescubrir por ahora",
      text: "Aquí aparecen canciones que te gustaron mucho y llevan tiempo sin sonar.",
    },
  },
  // Punto 2 (ronda H, continuación): dos auto-playlists nuevas — el rating
  // vive solo en localStorage (ver getRating en track-table.ts), así que
  // "favoritas" se arma del lado del frontend en vez de un comando nuevo
  // en Rust: traer todo y filtrar/ordenar acá alcanza sin duplicar esa
  // lógica en el backend.
  favorites: {
    title: "Favoritas",
    get hint() {
      return favoritesIncludeStars() ? "Tus canciones con corazón o con estrellas." : "Tus canciones con corazón.";
    },
    fetch: async () => {
      const all = await getAllTracksCached();
      const stars = favoritesIncludeStars();
      return all
        .filter((t) => isFavorite(t) || (stars && getRating(t) > 0))
        .sort((a, b) => Number(isFavorite(b)) - Number(isFavorite(a)) || getRating(b) - getRating(a) || b.play_count - a.play_count);
    },
    empty: { icon: "heart", title: "Aún no tienes favoritas", text: "Marca canciones con el corazón y aparecerán aquí." },
  },
  // Hallazgo 6 (auditoría): esto pedía TODAS las canciones directo al
  // backend con su propio `api.listTracks(...)` en vez de reusar la caché
  // compartida (mismo patrón que "favorites" ya usa arriba) — funcionaba,
  // pero duplicaba el trabajo cuando la caché ya tenía los datos frescos.
  unplayed: {
    title: "Nunca escuchadas",
    hint: "Canciones en tu biblioteca que todavía no sonaron ni una vez.",
    fetch: async () => {
      const all = await getAllTracksCached();
      return all.filter((t) => t.play_count === 0).slice(0, 100);
    },
    empty: { icon: "check", title: "Ya escuchaste todo", text: "No queda ninguna canción sin reproducir." },
  },
};

async function renderSmartPlaylistView(
  container: HTMLElement,
  kind: NonNullable<LibraryPageOptions["smartPlaylist"]>
): Promise<() => void> {
  const meta = SMART_PLAYLIST_META[kind];
  container.innerHTML = `
    <div id="view-head-slot"></div>
    <div id="track-table-container">${getLibraryViewMode() === "grid" ? "" : tableSkeletonHtml()}</div>
  `;
  const header = mountHeader(container, { variant: "row", title: meta.title, hint: meta.hint, tools: searchBarHtml() + viewOptionsHtml() });
  const tableContainer = container.querySelector<HTMLDivElement>("#track-table-container")!;
  const searchInput = container.querySelector<HTMLInputElement>("#search-input")!;

  let tracks: TrackRow[] = await meta.fetch();
  const libraryIsEmpty = (await getAllTracksCached()).length === 0;
  const emptyState = () => (libraryIsEmpty ? libraryEmptyState() : tracks.length === 0 ? meta.empty : filteredOutState());

  const viewKey = `smart:${kind}`;
  let filters = getViewFilters(viewKey);
  const fetchTracks = withHeader(async (search: string) => {
    const base = tracks.filter((t) => matchesViewFilters(t, filters));
    if (!search) return base;
    const matches = textMatcher(search);
    return base.filter((t) => matches(t.title, t.artist, t.album));
  }, header);
  // Punto (rediseño visual "Blueprint Sonora"): "Vista de biblioteca"
  // (Configuración → Biblioteca) — Lista sigue siendo la tabla de siempre;
  // Cuadrícula muestra portada por canción. Es agnóstica de tema.
  const isGridView = getLibraryViewMode() === "grid";
  const table = isGridView
    ? createCoverGrid(tableContainer, fetchTracks, undefined, { emptyState })
    : createTrackTable(
        tableContainer,
        getViewColumns(viewKey, loadVisibleColumns()),
        viewKey,
        fetchTracks,
        undefined,
        getViewColumnOrder(viewKey, getColumnOrder()),
        { keepDataOrder: true, emptyState }
      );
  // El menú "⋮" de columnas/orden no aplica a la cuadrícula (no hay
  // columnas) — solo se cablea cuando `table` es de verdad una tabla.
  const unwireViewOptions = isGridView
    ? () => {}
    : wireViewOptions(
        container,
        viewKey,
        loadVisibleColumns(),
        getColumnOrder(),
        table as ReturnType<typeof createTrackTable>,
        searchInput,
        (f) => (filters = f)
      );

  let debounce: number | undefined;
  const onSearchInput = () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => table.refresh(searchInput.value), 200);
  };
  searchInput.addEventListener("input", onSearchInput);

  const unlistenScan = api.onScanProgress(async (p) => {
    if (p.scanned < p.totalCandidates) return;
    invalidateAllTracksCache(); // "favoritas"/"nunca escuchadas" usan el cache compartido
    tracks = await meta.fetch();
    table.refresh(searchInput.value);
  });

  // Hallazgo 7 (auditoría): mismo patrón que ya usa renderGroupedView más
  // abajo — recordar el scroll de la tabla al volver a esta vista.
  container.scrollTop = getScrollPosition(viewKey);
  const onContainerScroll = () => saveScrollPosition(viewKey, container.scrollTop);
  container.addEventListener("scroll", onContainerScroll);

  // Punto (pedido del usuario): "las playlists inteligentes... solo se
  // actualicen cuando el usuario se sale de ellas... como en varias uno
  // elige una canción y... la saca apenas darle clic" — antes,
  // "Redescubrimientos" sacaba la canción de la lista EN VIVO apenas se
  // le hacía clic (ya no es "olvidada" al elegirla) — la lista se movía
  // debajo tuyo mientras la estabas mirando. Ahora se deja el snapshot
  // tal como se calculó al entrar a la vista: `meta.fetch()` ya se vuelve
  // a llamar solo la próxima vez que se entra de nuevo a esta vista (ver
  // el `let tracks = await meta.fetch()` de arriba, que corre en cada
  // montaje), así que "actualizar recién al salir y volver a entrar" sale
  // gratis con solo sacar el splice en vivo de acá.
  return () => {
    searchInput.removeEventListener("input", onSearchInput);
    unwireViewOptions();
    container.removeEventListener("scroll", onContainerScroll);
    void unlistenScan.then((fn) => fn());
  };
}

function searchBarHtml() {
  return `
    <div class="search-bar">
      ${icon("search", 17)}
      <input id="search-input" placeholder="Buscar título, artista o álbum..." autocomplete="off" />
      <button type="button" class="search-bar__clear" title="Borrar búsqueda (Esc)" aria-label="Borrar búsqueda">${icon("x", 15)}</button>
    </div>
  `;
}

function viewOptionsHtml() {
  return `<button type="button" class="view-head__icon view-options-btn" id="view-options-btn" title="Columnas y filtros de esta vista" aria-label="Columnas y filtros de esta vista">${icon(
    "moreVertical",
    18
  )}</button>`;
}

// Punto 3/4 (ronda H): conecta el botón "⋮" de `viewOptionsHtml()` con el
// menú de columnas/orden/filtros propios de esta vista puntual (`viewKey`).
// `setFilters` reasigna la variable `filters` que cada vista mantiene en su
// propio closure (la misma que ya usa su `fetchTracks` para filtrar) — así
// aplicar un filtro nuevo actúa sobre la próxima llamada a
// `table.refresh()` sin ninguna otra plomería.
//
// Punto 3 (ronda H, continuación): la config global de columnas en
// Configuración → Biblioteca se eliminó por redundante (cada vista ya
// elige acá las suyas) — con eso desaparece también la necesidad de un
// listener cross-ventana para columnas/orden global, ya no hay desde dónde
// dispararlo.
function wireViewOptions(
  container: HTMLElement,
  viewKey: string,
  fallbackColumns: VisibleColumns,
  fallbackOrder: (keyof VisibleColumns)[],
  table: { setColumns: (c: VisibleColumns) => void; setOrder: (o: (keyof VisibleColumns)[]) => void; refresh: (search: string) => void },
  searchInput: HTMLInputElement,
  setFilters: (f: ViewFilters) => void
): () => void {
  const btn = container.querySelector<HTMLButtonElement>("#view-options-btn")!;
  setupViewOptionsMenu({
    anchorBtn: btn,
    viewKey,
    fallbackColumns,
    fallbackOrder,
    onColumnsChanged: (cols) => table.setColumns(cols),
    onOrderChanged: (order) => table.setOrder(order),
    onFiltersChanged: (f) => {
      setFilters(f);
      table.refresh(searchInput.value);
    },
    // Punto 2 (reporte del usuario): cambiar el orden por defecto de esta
    // vista desde el propio menú "⋮" — mismo criterio que un filtro nuevo,
    // se refleja al toque volviendo a pedir/reordenar la página actual.
    onSortChanged: () => table.refresh(searchInput.value),
  });
  return () => {};
}

async function renderFlatView(container: HTMLElement): Promise<() => void> {
  container.innerHTML = `
    <div id="view-head-slot"></div>
    <div id="track-table-container">${getLibraryViewMode() === "grid" ? "" : tableSkeletonHtml()}</div>
  `;
  const header = mountHeader(container, { variant: "row", title: "Biblioteca", tools: searchBarHtml() + viewOptionsHtml() });

  const tableContainer = container.querySelector<HTMLDivElement>("#track-table-container")!;
  const searchInput = container.querySelector<HTMLInputElement>("#search-input")!;
  const viewKey = "library";
  let filters = getViewFilters(viewKey);
  // Cuántas canciones hay en TODA la biblioteca (sin búsqueda): decide si se muestra el cartel de
  // «biblioteca vacía» o el de filtros.
  let libraryCount = -1;
  const emptyState = () => (libraryCount === 0 ? libraryEmptyState() : filteredOutState());
  const fetchTracks = withHeader(async (search: string) => {
    const base = await api.listTracks(search, ALL_TRACKS, 0, viewSortToBackendString(getViewSort(viewKey, defaultLibrarySort())));
    if (!search.trim()) libraryCount = base.length;
    return base.filter((t) => matchesViewFilters(t, filters));
  }, header);
  const isGridView = getLibraryViewMode() === "grid";
  const table = isGridView
    ? createCoverGrid(tableContainer, fetchTracks, undefined, { emptyState })
    : createTrackTable(
        tableContainer,
        getViewColumns(viewKey, loadVisibleColumns()),
        viewKey,
        fetchTracks,
        undefined,
        getViewColumnOrder(viewKey, getColumnOrder()),
        { emptyState }
      );
  const unwireViewOptions = isGridView
    ? () => {}
    : wireViewOptions(
        container,
        viewKey,
        loadVisibleColumns(),
        getColumnOrder(),
        table as ReturnType<typeof createTrackTable>,
        searchInput,
        (f) => (filters = f)
      );

  let debounce: number | undefined;
  const onSearchInput = () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => table.refresh(searchInput.value), 200);
  };
  searchInput.addEventListener("input", onSearchInput);

  // Se vuelve a dibujar al terminar el escaneo y, mientras la biblioteca está vacía, apenas llegan las
  // primeras canciones (así el cartel de «biblioteca vacía» se va en cuanto hay una).
  let firstRefreshAt = 0;
  const unlistenScan = api.onScanProgress((p) => {
    const finished = p.scanned >= p.totalCandidates;
    const firstSongs = libraryCount === 0 && p.addedOrUpdated > 0 && Date.now() - firstRefreshAt > 700;
    if (!finished && !firstSongs) return;
    if (firstSongs) firstRefreshAt = Date.now();
    table.refresh(searchInput.value);
  });

  // Hallazgo 7 (auditoría): mismo patrón que ya usa renderGroupedView más
  // abajo — recordar el scroll de la tabla al volver a esta vista.
  container.scrollTop = getScrollPosition(viewKey);
  const onContainerScroll = () => saveScrollPosition(viewKey, container.scrollTop);
  container.addEventListener("scroll", onContainerScroll);

  return () => {
    searchInput.removeEventListener("input", onSearchInput);
    unwireViewOptions();
    container.removeEventListener("scroll", onContainerScroll);
    void unlistenScan.then((fn) => fn());
  };
}

async function renderGroupedView(container: HTMLElement, groupBy: string, selectGroupValue?: string): Promise<() => void> {
  const label = getBrowseFieldDef(groupBy)?.label ?? "Biblioteca";
  // La lista nace ya abierta o cerrada (clase puesta desde el HTML): si se
  // cerrara después de armarse, la columna se vería encogerse un instante.
  // Sin nada elegido la lista siempre nace abierta: el estado guardado (abierta/cerrada) solo
  // cuenta cuando ya hay un elemento seleccionado.
  const hadSelection = (() => {
    try {
      return !!selectGroupValue || localStorage.getItem(`sonora:lastGroup:${groupBy}`) !== null;
    } catch {
      return !!selectGroupValue;
    }
  })();
  let listVisible = !hadSelection || localStorage.getItem("sonora:groupListVisible") !== "false";
  container.innerHTML = `
    <div class="grouped-title">
      <h1>${label}</h1>
      <button type="button" class="view-head__icon grouped-browser__toggle" id="group-list-toggle" title="Mostrar/ocultar lista"></button>
      <button type="button" class="view-head__icon grouped-browser__list-sort-btn" id="group-list-sort-btn" title="Ordenar esta lista">${icon("moreVertical", 16)}</button>
    </div>
    <div class="grouped-browser${listVisible ? "" : " is-list-hidden"}" id="grouped-browser">
      <div class="grouped-browser__list-wrap" id="group-list-wrap">
        <div class="grouped-browser__list" id="group-list">${groupSkeletonHtml()}</div>
        <div class="grouped-browser__resize-handle" id="group-list-resize" title="Arrastrar para cambiar el ancho"></div>
      </div>
      <div class="grouped-browser__content">
        <div id="view-head-slot"></div>
        <div class="grouped-browser__scroll">
          <div class="grouped-browser__hint" id="group-hint" hidden>
            ${icon("listMusic", 26)}
            <div>Elige un elemento de la lista para ver sus canciones.</div>
            <button class="grouped-browser__hint-btn" id="group-hint-show">Mostrar la lista</button>
          </div>
          <div id="track-table-container">${hadSelection && getLibraryViewMode() !== "grid" ? tableSkeletonHtml() : ""}</div>
        </div>
      </div>
    </div>
  `;

  const header = mountHeader(container, { variant: "detail", tools: searchBarHtml() + viewOptionsHtml() });
  const browserEl = container.querySelector<HTMLDivElement>("#grouped-browser")!;
  const groupList = container.querySelector<HTMLDivElement>("#group-list")!;
  const tableContainer = container.querySelector<HTMLDivElement>("#track-table-container")!;
  const searchInput = container.querySelector<HTMLInputElement>("#search-input")!;
  const field = groupBy;

  // Punto 3: ancho arrastrable + mostrar/ocultar para la lista de
  // artistas/álbumes/géneros — antes era un ancho fijo sin forma de
  // achicarla ni sacarla de en medio.
  const resizeHandle = container.querySelector<HTMLDivElement>("#group-list-resize")!;
  const toggleBtn = container.querySelector<HTMLButtonElement>("#group-list-toggle")!;
  const savedListWidth = () => Number(localStorage.getItem("sonora:groupListWidth") ?? 280);
  // En una vista angosta la lista no se come más de cierta parte, para que las canciones sigan teniendo sitio.
  // El ancho elegido se conserva y vuelve al agrandar la ventana.
  const fitListWidth = (wanted: number) => {
    const room = browserEl.clientWidth;
    return room > 0 ? Math.min(wanted, Math.max(150, Math.round(room * 0.42))) : wanted;
  };
  let listWidth = 0;
  const showListWidth = (wanted: number) => {
    const next = fitListWidth(wanted);
    if (next === listWidth) return;
    listWidth = next;
    browserEl.style.setProperty("--group-list-width", `${next}px`);
  };
  showListWidth(savedListWidth());
  new ResizeObserver(() => showListWidth(savedListWidth())).observe(browserEl);

  function applyListVisible(visible: boolean) {
    browserEl.classList.toggle("is-list-hidden", !visible);
    toggleBtn.innerHTML = icon(visible ? "panelLeft" : "panelRight", 16);
    toggleBtn.title = visible ? "Ocultar lista" : "Mostrar lista";
  }
  applyListVisible(listVisible);
  toggleBtn.addEventListener("click", () => {
    // La columna cambia de ancho DE UNA VEZ (un solo maquetado) y lo que se ve se anima con el compositor (FLIP): animar
    // `grid-template-columns` volvía a maquetar cabecera, buscador y tabla en cada cuadro (cuadros de 25-50 ms).
    const listW = Number(getComputedStyle(browserEl).getPropertyValue("--group-list-width").replace("px", "")) || 280;
    const delta = listW + 24;
    const content = browserEl.querySelector<HTMLElement>(".grouped-browser__content");
    const wrap = browserEl.querySelector<HTMLElement>(".grouped-browser__list-wrap");
    listVisible = !listVisible;
    if (activeGroup !== null) localStorage.setItem("sonora:groupListVisible", String(listVisible));
    applyListVisible(listVisible);
    updateHint();
    const k = speedFactor();
    if (k > 0) {
      const opts = { duration: 340 * k, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" };
      // Lo de la derecha parte de donde estaba y se desliza a su sitio nuevo.
      content?.animate([{ translate: `${listVisible ? -delta : delta}px 0` }, { translate: "0 0" }], opts);
      // La lista entra/sale deslizándose y fundiéndose (cerrada queda `visibility:hidden`: se fuerza visible mientras se va).
      const away = `${-delta * 0.5}px 0`;
      wrap?.animate(
        listVisible
          ? [{ translate: away, opacity: 0, visibility: "visible" }, { translate: "0 0", opacity: 1, visibility: "visible" }]
          : [{ translate: "0 0", opacity: 1, visibility: "visible" }, { translate: away, opacity: 0, visibility: "visible" }],
        opts
      );
    }
    // Al abrirla, las miniaturas que quedan a la vista pasan al frente.
    if (listVisible) observeThumbs();
  });

  let resizing = false;
  resizeHandle.addEventListener("pointerdown", (e) => {
    resizing = true;
    resizeHandle.classList.add("is-dragging");
    // Punto 10 (ronda C): `.grouped-browser` tiene una transición en
    // grid-template-columns pensada para el colapso/expansión de la lista
    // (punto 8) — mientras se arrastra el handle a mano, esa misma
    // transición se disparaba en cada pointermove y perseguía un ancho que
    // ya cambió de nuevo, así que el arrastre se sentía con medio segundo
    // de retraso. Se apaga mientras se está arrastrando.
    browserEl.classList.add("is-resizing");
    resizeHandle.setPointerCapture(e.pointerId);
    beginPanelResize();
  });
  const applyListWidth = perFrame((clientX: number) => {
    const left = browserEl.getBoundingClientRect().left;
    const width = Math.min(420, Math.max(160, clientX - left));
    showListWidth(width);
  });
  resizeHandle.addEventListener("pointermove", (e) => {
    if (!resizing) return;
    applyListWidth(e.clientX);
  });
  const endResize = (e: PointerEvent) => {
    if (!resizing) return;
    resizing = false;
    resizeHandle.classList.remove("is-dragging");
    browserEl.classList.remove("is-resizing");
    const left = browserEl.getBoundingClientRect().left;
    const width = Math.min(420, Math.max(160, e.clientX - left));
    localStorage.setItem("sonora:groupListWidth", String(fitListWidth(width)));
    showListWidth(savedListWidth());
    endPanelResize();
  };
  resizeHandle.addEventListener("pointerup", endResize);
  resizeHandle.addEventListener("pointercancel", endResize);

  // Punto M-1 (segunda ronda): esto vivía como const, calculado una sola
  // vez al montar la vista — un reescaneo automático (o uno manual) nunca
  // se reflejaba acá mientras se estuviera viendo "por artista/álbum/
  // género", ni aunque la metadata sí se hubiera actualizado en la base.
  // Ahora es recalculable, y se recalcula solo al terminar cualquier scan.
  let allTracks: TrackRow[] = await getAllTracksCached();
  let counts = new Map<string, number>();
  let covers = new Map<string, string>();
  // Punto 8 (reporte del usuario): orden de esta lista puntual (nombre o
  // cantidad de canciones), guardado por campo ("ver por artista" y "ver
  // por álbum" pueden tener cada uno el suyo).
  type GroupSort = "name-asc" | "name-desc" | "count-desc" | "count-asc";
  const groupSortKey = `sonora:groupSort:${groupBy}`;
  let groupSort = (localStorage.getItem(groupSortKey) as GroupSort | null) ?? "name-asc";
  // «Cajones» (sin dato, singles sueltos): van siempre al final, no encabezando la lista.
  const isBucket = (name: string) => name === "(Desconocido)" || (field === "album" && /^(single|singles|sencillos?)$/i.test(name));
  function sortGroups(entries: [string, number][]): [string, number][] {
    const sorted = sortGroupsRaw(entries);
    return [...sorted.filter(([n]) => !isBucket(n)), ...sorted.filter(([n]) => isBucket(n))];
  }
  function sortGroupsRaw(entries: [string, number][]): [string, number][] {
    const sorted = [...entries];
    switch (groupSort) {
      case "name-desc":
        return sorted.sort((a, b) => b[0].localeCompare(a[0], undefined, { sensitivity: "base" }));
      case "count-desc":
        return sorted.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], undefined, { sensitivity: "base" }));
      case "count-asc":
        return sorted.sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], undefined, { sensitivity: "base" }));
      case "name-asc":
      default:
        return sorted.sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: "base" }));
    }
  }
  function recomputeGroups() {
    counts = new Map();
    covers = new Map();
    for (const t of allTracks) {
      const val = fieldValueAsString(t, field) ?? "(Desconocido)";
      counts.set(val, (counts.get(val) ?? 0) + 1);
      if (!covers.has(val) && t.cover_cache_path) covers.set(val, coverThumbSrc(t, 96));
    }
    sortedGroups = sortGroups([...counts.entries()]);
  }
  let sortedGroups: [string, number][] = [];
  recomputeGroups();
  const groupListSignature = () =>
    sortedGroups.map(([value, count]) => `${value}\u0001${count}\u0001${covers.get(value) ?? ""}`).join("\u0002");
  let lastGroupSignature = groupListSignature();

  // Punto 1: si nos pidieron abrir directo en un valor puntual (ej. clic
  // en el nombre del artista desde la barra de reproducción), arrancar
  // con ese ya seleccionado en vez de con la vista general.
  // Sin pedido puntual, vuelve a elegirse el último elemento que se había
  // elegido en este "Ver por" (se recuerda aunque se cambie de pestaña).
  const lastGroupKey = `sonora:lastGroup:${groupBy}`;
  const rememberGroup = (value: string | null) => {
    try {
      if (value === null) localStorage.removeItem(lastGroupKey);
      else localStorage.setItem(lastGroupKey, value);
    } catch {
      /* sin almacenamiento: solo no se recuerda */
    }
  };
  const remembered = (() => {
    try {
      return localStorage.getItem(lastGroupKey);
    } catch {
      return null;
    }
  })();
  let activeGroup: string | null =
    selectGroupValue && counts.has(selectGroupValue) ? selectGroupValue : remembered && counts.has(remembered) ? remembered : null;
  rememberGroup(activeGroup);
  if (activeGroup === null && !listVisible) {
    listVisible = true;
    applyListVisible(true);
  }

  const viewKey = `by:${groupBy}`;
  let filters = getViewFilters(viewKey);
  // Mismo criterio para la tabla y para la lista de la izquierda: título,
  // artista o álbum de la canción, o el valor del propio "ver por" (así,
  // escribir un género en "Géneros" o un artista en "Artistas" también lo
  // encuentra aunque el texto no esté en el título).
  const searchPredicate = (s: string) => {
    const matches = textMatcher(s);
    return (t: TrackRow) => matches(t.title, t.artist, t.album, fieldValueAsString(t, field) ?? "(Desconocido)");
  };
  // Portada de la cabecera: la del artista o álbum elegido; para lo demás (género, año…), un mosaico.
  const headArt = (value: string): HeadArt => {
    const mine = allTracks.filter((t) => (fieldValueAsString(t, field) ?? "(Desconocido)") === value);
    const covered = mosaicCovers(mine, field === "artist" || field === "album" || field === "album_artist" ? 1 : 4);
    if (covered.length > 0) return { covers: covered };
    const hue = hashHue(value);
    return {
      tile: icon(getBrowseFieldDef(field)?.icon ?? "music", 40),
      background: field === "genre" ? `linear-gradient(135deg, hsl(${hue}, 55%, 42%), hsl(${(hue + 40) % 360}, 55%, 26%))` : undefined,
    };
  };
  function syncHead() {
    header.setName(activeGroup);
    if (activeGroup !== null) header.setArt(headArt(activeGroup));
  }
  syncHead();
  const emptyState = (): EmptyStateConfig =>
    allTracks.length === 0 ? libraryEmptyState() : filteredOutState();
  const fetchTracks = withHeader(
    async (search: string) => {
      // Sin grupo elegido ni búsqueda no se lista nada (antes eran TODAS las
      // canciones de la biblioteca, miles de filas y lo mismo que "Biblioteca").
      if (activeGroup === null && !search) return [];
      let base = activeGroup === null ? allTracks : allTracks.filter((t) => (fieldValueAsString(t, field) ?? "(Desconocido)") === activeGroup);
      base = base.filter((t) => matchesViewFilters(t, filters));
      if (!search) return base;
      return base.filter(searchPredicate(search));
    },
    header
  );
  const isGridView = getLibraryViewMode() === "grid";
  const table = isGridView
    ? createCoverGrid(tableContainer, fetchTracks, undefined, { emptyState })
    : createTrackTable(
        tableContainer,
        getViewColumns(viewKey, loadVisibleColumns()),
        viewKey,
        fetchTracks,
        undefined,
        getViewColumnOrder(viewKey, getColumnOrder()),
        {
          emptyState,
          // Con un grupo elegido, la columna del propio «Ver por» repetiría lo mismo en todas las filas.
          hiddenColumns: () => {
            if (activeGroup === null) return [];
            const same: Record<string, keyof VisibleColumns> = { artist: "artist", album: "album", genre: "genre", year: "year" };
            return same[field] ? [same[field]] : [];
          },
        }
      );
  const unwireViewOptions = isGridView
    ? () => {}
    : wireViewOptions(
        container,
        viewKey,
        loadVisibleColumns(),
        getColumnOrder(),
        table as ReturnType<typeof createTrackTable>,
        searchInput,
        (f) => (filters = f)
      );

  // Sin grupo elegido (y sin búsqueda) se muestra una indicación en vez de
  // todas las canciones.
  const hintEl = container.querySelector<HTMLDivElement>("#group-hint")!;
  const hintShowBtn = container.querySelector<HTMLButtonElement>("#group-hint-show")!;
  hintShowBtn.addEventListener("click", () => toggleBtn.click());
  function updateHint() {
    // Con la biblioteca vacía no hay nada que elegir: el cartel de «biblioteca vacía» ocupa ese lugar.
    const show = activeGroup === null && !searchInput.value.trim() && allTracks.length > 0;
    hintEl.hidden = !show;
    tableContainer.style.display = show ? "none" : "";
    hintShowBtn.hidden = listVisible;
  }
  updateHint();

  // Cada elemento de la lista se arma UNA vez por búsqueda/orden/reescaneo y
  // se guarda acá — elegir un grupo solo le cambia la clase a dos botones
  // (antes reconstruía las cientos de filas con sus portadas en cada clic).
  const groupItemEls = new Map<string, HTMLButtonElement>();
  let groupListSearch = "";

  // Miniaturas: no se pide ninguna al armar la lista. Las que están a la
  // vista se cargan al instante (cuando la lista está abierta) y el resto se
  // va cargando de a poco en segundo plano, para que abrir la lista ya las
  // encuentre listas sin haber trabado nada antes.
  const loadThumb = (img: HTMLImageElement) => {
    const src = img.dataset.src;
    if (!src) return;
    // Late mientras llega (solo las pedidas: nada animándose fuera de eso); si falla, queda el logo.
    const box = img.parentElement!;
    box.classList.add("is-fetching");
    img.addEventListener(
      "load",
      () => {
        box.classList.remove("is-fetching");
        img.classList.add("is-loaded");
        // Ya con la portada encima, el logo de abajo sobra (asomaría por una portada con transparencia).
        window.setTimeout(() => box.querySelector(".group-list__placeholder")?.remove(), 260);
      },
      { once: true }
    );
    img.addEventListener(
      "error",
      () => {
        box.classList.remove("is-fetching");
        img.remove();
      },
      { once: true }
    );
    img.src = src;
    delete img.dataset.src;
    thumbObserver.unobserve(img);
  };
  const thumbObserver = new IntersectionObserver(
    (entries) => {
      if (!listVisible) return; // lista cerrada: nada está "a la vista"
      for (const e of entries) if (e.isIntersecting) loadThumb(e.target as HTMLImageElement);
    },
    { root: groupList, rootMargin: "900px 0px" }
  );
  /** La lista se abrió (o se rearmó): las que están a la vista pasan al frente. */
  function observeThumbs() {
    thumbObserver.disconnect();
    groupList.querySelectorAll<HTMLImageElement>("img[data-src]").forEach((img) => thumbObserver.observe(img));
  }

  let listBuildToken = 0;
  let firstBuild = true;
  let stopVirtual: () => void = () => {};
  function renderGroupList(search = groupListSearch, keepScroll = false) {
    groupListSearch = search;
    stopVirtual();
    stopVirtual = () => {};
    const keepTop = keepScroll ? groupList.scrollTop : 0;
    groupItemEls.clear();
    groupList.innerHTML = "";
    thumbObserver.disconnect();
    const token = ++listBuildToken;
    // Con texto en el buscador, la lista solo deja los grupos que tienen al
    // menos una canción que coincide (y muestra cuántas) — igual que la
    // tabla de la derecha.
    const q = search.trim();
    let matchCounts: Map<string, number> | null = null;
    if (q) {
      matchCounts = new Map();
      const predicate = searchPredicate(q);
      for (const t of allTracks) {
        if (!matchesViewFilters(t, filters) || !predicate(t)) continue;
        const val = fieldValueAsString(t, field) ?? "(Desconocido)";
        matchCounts.set(val, (matchCounts.get(val) ?? 0) + 1);
      }
    }
    const visibleGroups = sortedGroups.filter(([value]) => !matchCounts || (matchCounts.get(value) ?? 0) > 0);
    if (visibleGroups.length === 0) {
      const empty = document.createElement("div");
      empty.className = "group-list__empty";
      empty.textContent = "Nada coincide con la búsqueda";
      groupList.appendChild(empty);
      return;
    }
    const buildItem = ([value, totalCount]: [string, number]) => {
      const count = matchCounts ? matchCounts.get(value) ?? 0 : totalCount;
      const item = document.createElement("button");
      item.className = "group-list__item" + (activeGroup === value ? " is-active" : "");
      item.innerHTML = `${groupThumbHtml(groupBy, value, covers.get(value) ?? null)}
        <span class="group-list__text">
          <span class="group-list__name">${escapeHtml(value === "(Desconocido)" ? tr(value) : value)}</span>
          <span class="group-list__count">${t("lib.songCount", { count })}</span>
        </span>`;
      item.addEventListener("click", () => {
        const previous = activeGroup;
        activeGroup = activeGroup === value ? null : value;
        rememberGroup(activeGroup);
        if (previous !== null) groupItemEls.get(previous)?.classList.remove("is-active");
        if (activeGroup !== null) groupItemEls.get(activeGroup)?.classList.add("is-active");
        updateHint();
        syncHead();
        (table as { syncHiddenColumns?: () => void }).syncHiddenColumns?.();
        table.refresh(searchInput.value, true);
      });
      groupItemEls.set(value, item);
      const img = item.querySelector<HTMLImageElement>("img[data-src]");
      if (img) thumbObserver.observe(img);
      return item;
    };

    // Lista VIRTUAL: en el DOM solo están los elementos a la vista (más un margen). Con miles de artistas, armarlos
    // todos por tandas trababa el desplazamiento los primeros segundos (cada tanda volvía a maquetar la lista entera).
    // Dos espaciadores con el alto exacto de lo que falta arriba y abajo mantienen el tamaño de la barra de desplazamiento.
    const total = visibleGroups.length;
    const OVER = 20; // elementos de margen a cada lado (≈ 1200 px: las portadas ya están pedidas cuando se llega)
    let stride = 64; // alto de un elemento + el hueco de 4 px; se mide con el primero
    const rendered = new Map<number, HTMLButtonElement>();
    const topSp = document.createElement("div");
    const botSp = document.createElement("div");
    for (const sp of [topSp, botSp]) {
      sp.className = "group-list__spacer";
      sp.hidden = true;
    }
    groupList.append(topSp, botSp);
    const placeSpacers = (a: number, b: number) => {
      topSp.style.setProperty("--stride", `${stride}px`);
      botSp.style.setProperty("--stride", `${stride}px`);
      topSp.hidden = a <= 0;
      botSp.hidden = b >= total - 1;
      if (a > 0) topSp.style.height = `${a * stride - 4}px`;
      if (b < total - 1) botSp.style.height = `${(total - 1 - b) * stride - 4}px`;
    };
    const unmount = (i: number) => {
      const el = rendered.get(i);
      if (!el) return;
      const img = el.querySelector<HTMLImageElement>("img[data-src]");
      if (img) thumbObserver.unobserve(img);
      if (groupItemEls.get(visibleGroups[i][0]) === el) groupItemEls.delete(visibleGroups[i][0]);
      el.remove();
      rendered.delete(i);
    };
    const syncWindow = () => {
      if (token !== listBuildToken) return;
      const viewH = groupList.clientHeight || 600;
      const top = groupList.scrollTop;
      const a = Math.max(0, Math.floor(top / stride) - OVER);
      const b = Math.min(total - 1, Math.ceil((top + viewH) / stride) + OVER);
      for (const i of [...rendered.keys()]) if (i < a || i > b) unmount(i);
      const have = [...rendered.keys()];
      const lo = have.length ? Math.min(...have) : b + 1;
      const hi = have.length ? Math.max(...have) : a - 1;
      const before = document.createDocumentFragment();
      for (let i = a; i < Math.min(lo, b + 1); i++) {
        const el = buildItem(visibleGroups[i]);
        rendered.set(i, el);
        before.appendChild(el);
      }
      const after = document.createDocumentFragment();
      for (let i = Math.max(hi + 1, a); i <= b; i++) {
        if (rendered.has(i)) continue;
        const el = buildItem(visibleGroups[i]);
        rendered.set(i, el);
        after.appendChild(el);
      }
      if (before.childNodes.length) groupList.insertBefore(before, have.length ? rendered.get(lo)! : botSp);
      if (after.childNodes.length) groupList.insertBefore(after, botSp);
      placeSpacers(a, b);
    };
    // Con todo desmontado la lista mide lo mismo que tendrá completa: así `scrollTop` puede ir a cualquier punto.
    const presize = () => {
      topSp.hidden = true;
      botSp.hidden = false;
      botSp.style.setProperty("--stride", `${stride}px`);
      botSp.style.height = `${total * stride - 4}px`;
    };
    // Primera ventana: alrededor de la elegida (si hay) para que ya esté a la vista.
    const activeIdx = activeGroup ? visibleGroups.findIndex(([v]) => v === activeGroup) : -1;
    const startTop = () => {
      if (keepScroll) return keepTop;
      if (activeIdx >= 0 && firstBuild) return activeIdx * stride - (groupList.clientHeight || 600) / 2 + stride / 2;
      return 0;
    };
    presize();
    groupList.scrollTop = Math.max(0, startTop());
    syncWindow();
    // Con el primer elemento montado se mide el alto real y se corrige la ventana.
    const remeasure = () => {
      const f = rendered.get(Math.min(...rendered.keys()));
      const h = (f?.getBoundingClientRect().height ?? 0) + 4;
      if (!f || h <= 8 || Math.abs(h - stride) <= 0.5) return false;
      const topIdx = Math.floor(groupList.scrollTop / stride);
      stride = h;
      for (const i of [...rendered.keys()]) unmount(i);
      presize();
      groupList.scrollTop = Math.max(0, firstMeasure ? startTop() : topIdx * stride);
      firstMeasure = false;
      syncWindow();
      return true;
    };
    let firstMeasure = true;
    remeasure();
    firstMeasure = false;
    firstBuild = false;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        syncWindow();
      });
    };
    groupList.addEventListener("scroll", onScroll, { passive: true });
    // Cambia el tamaño de la interfaz o el ancho/alto de la lista: se vuelve a medir y a calcular la ventana.
    const ro = new ResizeObserver(() => {
      if (token !== listBuildToken) return;
      if (!remeasure()) syncWindow();
    });
    ro.observe(groupList);
    stopVirtual = () => {
      groupList.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }
  renderGroupList();

  const groupSortBtn = container.querySelector<HTMLButtonElement>("#group-list-sort-btn")!;
  const GROUP_SORT_OPTIONS: [GroupSort, string][] = [
    ["name-asc", "Nombre (A-Z)"],
    ["name-desc", "Nombre (Z-A)"],
    ["count-desc", "Más canciones primero"],
    ["count-asc", "Menos canciones primero"],
  ];
  let groupSortMenu: HTMLDivElement | null = null;
  function closeGroupSortMenu() {
    groupSortMenu?.remove();
    groupSortMenu = null;
    document.removeEventListener("click", closeGroupSortMenu);
  }
  groupSortBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (groupSortMenu) {
      closeGroupSortMenu();
      return;
    }
    const menu = document.createElement("div");
    menu.className = "grouped-browser__sort-menu";
    menu.innerHTML = GROUP_SORT_OPTIONS.map(
      ([value, label]) =>
        `<button class="grouped-browser__sort-option${value === groupSort ? " is-active" : ""}" data-value="${value}">${label}</button>`
    ).join("");
    menu.addEventListener("click", (ev) => ev.stopPropagation());
    menu.querySelectorAll<HTMLButtonElement>("[data-value]").forEach((btn) => {
      btn.addEventListener("click", () => {
        groupSort = btn.dataset.value as GroupSort;
        localStorage.setItem(groupSortKey, groupSort);
        recomputeGroups();
        renderGroupList(searchInput.value);
        closeGroupSortMenu();
      });
    });
    document.body.appendChild(menu);
    const rect = groupSortBtn.getBoundingClientRect();
    menu.style.left = `${rect.left}px`;
    menu.style.top = `${rect.bottom + 4}px`;
    groupSortMenu = menu;
    setTimeout(() => document.addEventListener("click", closeGroupSortMenu), 0);
  });

  let debounce: number | undefined;
  searchInput.addEventListener("input", () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => {
      updateHint();
      renderGroupList(searchInput.value);
      table.refresh(searchInput.value);
    }, 200);
  });

  let firstSongsAt = 0;
  const unlistenScan = api.onScanProgress(async (p) => {
    const finished = p.scanned >= p.totalCandidates;
    // Con la biblioteca vacía, apenas llegan las primeras canciones se dibuja todo (el cartel de «biblioteca
    // vacía» se va en cuanto hay una).
    const firstSongs = allTracks.length === 0 && p.addedOrUpdated > 0 && Date.now() - firstSongsAt > 700;
    if (!finished && !firstSongs) return;
    if (firstSongs) firstSongsAt = Date.now();
    // Se invalida a mano en vez de confiar en el orden de listeners entre
    // esto y el de track-cache.ts (no está garantizado cuál corre
    // primero) — así esta llamada siempre pide datos frescos de verdad.
    invalidateAllTracksCache();
    allTracks = await getAllTracksCached();
    recomputeGroups();
    // Un reescaneo sin cambios (el periódico, o el del vigilante) no debe rearmar la lista: rehacer cientos de
    // portadas la hacía parpadear entera cada vez. Solo se rearma si cambió algo de lo que muestra.
    const signature = groupListSignature();
    if (signature !== lastGroupSignature) {
      lastGroupSignature = signature;
      renderGroupList(searchInput.value, true);
    }
    updateHint();
    syncHead();
    table.refresh(searchInput.value);
  });

  // Punto 6 (ronda H): "ver por" perdía el scroll de la lista de canciones
  // cada vez que se salía a otra pestaña y se volvía, porque el contenedor
  // real que scrollea (.main-view, este `container`) se reconstruye entero
  // con innerHTML en cada render — se guarda por vista (`by:artist`,
  // `by:album`, etc.) y se restaura al volver a montar esa misma vista.
  // Acá el scroll es el de la columna de canciones (la lista de la izquierda y el
  // título no se mueven con él).
  const songsScroller = container.querySelector<HTMLElement>(".grouped-browser__scroll") ?? container;
  container.scrollTop = 0;
  songsScroller.scrollTop = getScrollPosition(viewKey);
  const onContainerScroll = () => saveScrollPosition(viewKey, songsScroller.scrollTop);
  songsScroller.addEventListener("scroll", onContainerScroll);

  return () => {
    closeGroupSortMenu();
    listBuildToken++;
    stopVirtual();
    thumbObserver.disconnect();
    unwireViewOptions();
    songsScroller.removeEventListener("scroll", onContainerScroll);
    void unlistenScan.then((fn) => fn());
  };
}

async function renderPlaylistView(container: HTMLElement, playlistId: string): Promise<() => void> {
  const playlist = getVisiblePlaylists().find((p) => p.id === playlistId);
  // Las playlists del usuario no llevan descripción (solo las automáticas de
  // Sonora muestran un texto explicativo).
  container.innerHTML = `
    <div id="view-head-slot"></div>
    <div id="track-table-container">${getLibraryViewMode() === "grid" ? "" : tableSkeletonHtml()}</div>
  `;
  const header = mountHeader(container, {
    variant: "detail",
    title: playlist?.name ?? "Playlist",
    tools: searchBarHtml() + viewOptionsHtml(),
    playlistId,
  });
  header.setName(playlist?.name ?? "Playlist");

  const tableContainer = container.querySelector<HTMLDivElement>("#track-table-container")!;
  const searchInput = container.querySelector<HTMLInputElement>("#search-input")!;

  if (!playlist) {
    tableContainer.innerHTML = `<div class="panel">No se encontró esta playlist.</div>`;
    return () => {};
  }

  let playlistTracks: TrackRow[] = [];
  // Punto M-1 (segunda ronda): se separa en una función para poder
  // recalcularla cuando termina un reescaneo (ver onScanProgress más
  // abajo) — antes esto solo corría una vez al montar la vista.
  async function loadPlaylistTracks(): Promise<boolean> {
    try {
      const parsed = (await api.loadPlaylistFile(playlist!.path)) as { entries: { path: string }[] };
      const allTracks = await getAllTracksCached();
      const byPath = new Map(allTracks.map((t) => [t.path, t]));
      // Bug real (reporte del usuario: playlists vacías tras migrar de
      // Windows a Linux) — los .mbp/.m3u8 de playlists que ya existían
      // desde Windows guardan rutas tipo "C:\Users\User\Music\X.mp3", que
      // nunca van a matchear un path ESCANEADO en Linux ("/home/.../X.mp3")
      // por más que sea el mismo archivo. Si la ruta exacta no aparece,
      // se cae a buscar por nombre de archivo solo (sin carpeta), que sí
      // sobrevive el cambio de sistema operativo — normalizado a
      // minúsculas y separador `/` o `\` indistinto.
      const byFileName = new Map(allTracks.map((t) => [t.path.split(/[\\/]/).pop()!.toLowerCase(), t]));
      // Punto 13: antes esto filtraba `allTracks` (que ya venía en SU propio
      // orden, por fecha de modificación) manteniendo ESE orden — perdiendo
      // por completo el orden real de adición a la playlist. Ahora se
      // recorre `parsed.entries` (que sí está en orden de adición, tal cual
      // está escrito en el archivo .m3u8/.mbp) y se busca cada pista por
      // ruta.
      playlistTracks = parsed.entries
        .map((e) => byPath.get(e.path) ?? byFileName.get(e.path.split(/[\\/]/).pop()!.toLowerCase()))
        .filter((t): t is TrackRow => t !== undefined);
      return true;
    } catch (err) {
      tableContainer.innerHTML = `<div class="panel">${tr("No se pudo leer la playlist:")} ${escapeHtml(err)}</div>`;
      return false;
    }
  }
  if (!(await loadPlaylistTracks())) return () => {};

  const viewKey = `playlist:${playlistId}`;
  let filters = getViewFilters(viewKey);
  const playlistContext = { path: playlist.path, siblingPath: playlist.siblingPath, playlistId };
  const color = playlist.color ?? "var(--color-accent)";
  const syncArt = () => {
    const covers = mosaicCovers(playlistTracks);
    header.setArt(
      covers.length > 0
        ? { covers }
        : { tile: icon(playlist!.iconName ?? "listMusic", 40), background: `color-mix(in srgb, ${color} 45%, var(--color-surface))` }
    );
  };
  syncArt();
  const emptyState = (): EmptyStateConfig =>
    playlistTracks.length === 0
      ? {
          icon: "listMusic",
          title: "Esta playlist está vacía",
          text: "Añade canciones con clic derecho sobre cualquiera → «Añadir a la lista de reproducción».",
        }
      : filteredOutState();
  const fetchTracks = withHeader(
    async (search: string) => {
      const base = playlistTracks.filter((t) => matchesViewFilters(t, filters));
      if (!search) return base;
      const matches = textMatcher(search);
      return base.filter((t) => matches(t.title, t.artist, t.album));
    },
    header,
    () => syncArt()
  );
  const isGridView = getLibraryViewMode() === "grid";
  const table = isGridView
    ? createCoverGrid(tableContainer, fetchTracks, playlistContext, { emptyState })
    : createTrackTable(
        tableContainer,
        getViewColumns(viewKey, loadVisibleColumns()),
        viewKey,
        fetchTracks,
        playlistContext,
        getViewColumnOrder(viewKey, getColumnOrder()),
        { emptyState }
      );
  const unwireViewOptions = isGridView
    ? () => {}
    : wireViewOptions(
        container,
        viewKey,
        loadVisibleColumns(),
        getColumnOrder(),
        table as ReturnType<typeof createTrackTable>,
        searchInput,
        (f) => (filters = f)
      );

  let debounce: number | undefined;
  searchInput.addEventListener("input", () => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => table.refresh(searchInput.value), 200);
  });

  const unlistenScan = api.onScanProgress(async (p) => {
    if (p.scanned < p.totalCandidates) return;
    invalidateAllTracksCache(); // ver el comentario igual en renderGroupedView
    if (await loadPlaylistTracks()) table.refresh(searchInput.value);
  });

  // Hallazgo 7 (auditoría): mismo patrón que ya usa renderGroupedView más
  // arriba — recordar el scroll de la tabla al volver a esta vista.
  container.scrollTop = getScrollPosition(viewKey);
  const onContainerScroll = () => saveScrollPosition(viewKey, container.scrollTop);
  container.addEventListener("scroll", onContainerScroll);

  return () => {
    unwireViewOptions();
    container.removeEventListener("scroll", onContainerScroll);
    void unlistenScan.then((fn) => fn());
  };
}
