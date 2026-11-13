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
import { t } from "../lib/i18n";

// Género no tiene una "portada" real de ningún lado — en vez de salir a
// buscar una imagen a internet (dependencia externa, límites de uso,
// privacidad), le damos a cada género un mosaico de color distinto y
// estable (mismo género, mismo color siempre) a partir de su nombre.
function hashHue(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  return hash % 360;
}

function groupThumbHtml(field: string, value: string, coverSrc: string | null): string {
  if (coverSrc) {
    // Punto 2: con cientos de artistas/álbumes, cargar y decodificar TODAS
    // las portadas de una sola vez es lo que hacía sentir laggeado el
    // primer render — "lazy" hace que el navegador solo las traiga a
    // medida que entran en pantalla (scroll), no todas juntas. `coverSrc`
    // ya es la MINIATURA (esquema sonora-thumb://, ver cover-src.ts), no la
    // portada original de varios cientos de KB.
    return `<img class="group-list__thumb" data-src="${coverSrc}" alt="" decoding="async" />`;
  }
  if (field === "genre") {
    const hue = hashHue(value);
    return `<div class="group-list__thumb group-list__thumb--generated" style="background: linear-gradient(135deg, hsl(${hue}, 55%, 42%), hsl(${
      (hue + 40) % 360
    }, 55%, 26%));">${icon("music", 18)}</div>`;
  }
  return `<div class="group-list__thumb group-list__thumb--generated">${icon(getBrowseFieldDef(field)?.icon ?? "music", 18)}</div>`;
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
  { title: string; hint: string; fetch: () => Promise<TrackRow[]> }
> = {
  top: {
    title: "Más escuchadas",
    hint: "Las canciones que más sonaron, de más a menos.",
    fetch: () => api.getTopTracks(100),
  },
  recent: {
    title: "Añadidas recientemente",
    hint: "Lo último que entró a la biblioteca.",
    fetch: () => api.listTracks("", 100, 0, "added_desc"),
  },
  forgotten: {
    title: "Redescubrimientos",
    hint: "Canciones que gustaron de verdad pero hace tiempo que no suenan.",
    fetch: () => api.getForgottenFavorites(100),
  },
  // Punto 2 (ronda H, continuación): dos auto-playlists nuevas — el rating
  // vive solo en localStorage (ver getRating en track-table.ts), así que
  // "favoritas" se arma del lado del frontend en vez de un comando nuevo
  // en Rust: traer todo y filtrar/ordenar acá alcanza sin duplicar esa
  // lógica en el backend.
  favorites: {
    title: "Favoritas",
    hint: "Tus canciones mejor calificadas.",
    fetch: async () => {
      const all = await getAllTracksCached();
      return all
        .filter((t) => getRating(t) > 0)
        .sort((a, b) => getRating(b) - getRating(a) || b.play_count - a.play_count)
        .slice(0, 100);
    },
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
  },
};

async function renderSmartPlaylistView(
  container: HTMLElement,
  kind: NonNullable<LibraryPageOptions["smartPlaylist"]>
): Promise<() => void> {
  const meta = SMART_PLAYLIST_META[kind];
  container.innerHTML = `
    <h1>${meta.title}</h1>
    <div class="view-hint" style="color:var(--color-text-secondary); font-size:12.5px; margin-bottom:16px; max-width:640px;">${meta.hint}</div>
    ${searchBarHtml()}
    <div id="track-table-container"></div>
  `;
  const tableContainer = container.querySelector<HTMLDivElement>("#track-table-container")!;
  const searchInput = container.querySelector<HTMLInputElement>("#search-input")!;

  let tracks: TrackRow[] = await meta.fetch();

  const viewKey = `smart:${kind}`;
  let filters = getViewFilters(viewKey);
  const fetchTracks = async (search: string) => {
    const base = tracks.filter((t) => matchesViewFilters(t, filters));
    if (!search) return base;
    const s = search.toLowerCase();
    return base.filter((t) => t.title?.toLowerCase().includes(s) || t.artist?.toLowerCase().includes(s));
  };
  // Punto (rediseño visual "Blueprint Sonora"): "Vista de biblioteca"
  // (Configuración → Biblioteca) — Lista sigue siendo la tabla de siempre;
  // Cuadrícula muestra portada por canción. Es agnóstica de tema.
  const isGridView = getLibraryViewMode() === "grid";
  const table = isGridView
    ? createCoverGrid(tableContainer, fetchTracks)
    : createTrackTable(
        tableContainer,
        getViewColumns(viewKey, loadVisibleColumns()),
        viewKey,
        fetchTracks,
        undefined,
        getViewColumnOrder(viewKey, getColumnOrder()),
        { keepDataOrder: true }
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
      <button class="search-bar__view-options-btn" id="view-options-btn" title="Columnas y filtros de esta vista">${icon(
        "moreVertical",
        18
      )}</button>
    </div>
  `;
}

// Punto 3/4 (ronda H): conecta el botón "⋮" de `searchBarHtml()` con el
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
    <div class="library-header">
      <h1>Biblioteca</h1>
      ${searchBarHtml()}
    </div>
    <div id="track-table-container"></div>
  `;

  const tableContainer = container.querySelector<HTMLDivElement>("#track-table-container")!;
  const searchInput = container.querySelector<HTMLInputElement>("#search-input")!;
  const viewKey = "library";
  let filters = getViewFilters(viewKey);
  const fetchTracks = async (search: string) => {
    const base = await api.listTracks(search, ALL_TRACKS, 0, viewSortToBackendString(getViewSort(viewKey, defaultLibrarySort())));
    return base.filter((t) => matchesViewFilters(t, filters));
  };
  const isGridView = getLibraryViewMode() === "grid";
  const table = isGridView
    ? createCoverGrid(tableContainer, fetchTracks)
    : createTrackTable(
        tableContainer,
        getViewColumns(viewKey, loadVisibleColumns()),
        viewKey,
        fetchTracks,
        undefined,
        getViewColumnOrder(viewKey, getColumnOrder())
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

  const unlistenScan = api.onScanProgress((p) => {
    if (p.scanned >= p.totalCandidates) table.refresh(searchInput.value);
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
    <h1>${label}</h1>
    <div class="grouped-browser${listVisible ? "" : " is-list-hidden"}" id="grouped-browser">
      <div class="grouped-browser__list-wrap" id="group-list-wrap">
        <div class="grouped-browser__list-header">
          <button class="grouped-browser__list-sort-btn" id="group-list-sort-btn" title="Ordenar esta lista">${icon("moreVertical", 16)}</button>
        </div>
        <div class="grouped-browser__list" id="group-list"></div>
        <div class="grouped-browser__resize-handle" id="group-list-resize" title="Arrastrar para cambiar el ancho"></div>
      </div>
      <div class="grouped-browser__content">
        <div class="grouped-browser__content-header">
          <button class="grouped-browser__toggle" id="group-list-toggle" title="Mostrar/ocultar lista"></button>
          ${searchBarHtml()}
        </div>
        <div class="grouped-browser__scroll">
          <div class="grouped-browser__hint" id="group-hint" hidden>
            ${icon("listMusic", 26)}
            <div>Elegí un elemento de la lista para ver sus canciones.</div>
            <button class="grouped-browser__hint-btn" id="group-hint-show">Mostrar la lista</button>
          </div>
          <div id="track-table-container"></div>
        </div>
      </div>
    </div>
  `;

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
  const savedWidth = Number(localStorage.getItem("sonora:groupListWidth") ?? 280);
  browserEl.style.setProperty("--group-list-width", `${savedWidth}px`);

  let toggleTimer: number | undefined;
  function applyListVisible(visible: boolean) {
    browserEl.classList.toggle("is-list-hidden", !visible);
    toggleBtn.innerHTML = icon(visible ? "panelLeft" : "panelRight", 16);
    toggleBtn.title = visible ? "Ocultar lista" : "Mostrar lista";
  }
  applyListVisible(listVisible);
  toggleBtn.addEventListener("click", () => {
    // Las transiciones de la columna solo corren al abrir/cerrar a mano.
    // Se avisa cuánto va a cambiar el ancho de la tabla (ver track-table.ts).
    const listW = Number(getComputedStyle(browserEl).getPropertyValue("--group-list-width").replace("px", "")) || 280;
    window.dispatchEvent(new CustomEvent("sonora:layout-will-change", { detail: { delta: (listVisible ? 1 : -1) * (listW + 24), ms: 240, ease: "cubic-bezier(0.2, 0.8, 0.2, 1)" } }));
    browserEl.classList.add("is-toggling");
    window.clearTimeout(toggleTimer);
    toggleTimer = window.setTimeout(() => browserEl.classList.remove("is-toggling"), 500);
    listVisible = !listVisible;
    if (activeGroup !== null) localStorage.setItem("sonora:groupListVisible", String(listVisible));
    applyListVisible(listVisible);
    updateHint();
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
    browserEl.style.setProperty("--group-list-width", `${width}px`);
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
    localStorage.setItem("sonora:groupListWidth", String(width));
    browserEl.style.setProperty("--group-list-width", `${width}px`);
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
  function sortGroups(entries: [string, number][]): [string, number][] {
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
  const searchPredicate = (s: string) => (t: TrackRow) =>
    !!(
      t.title?.toLowerCase().includes(s) ||
      t.artist?.toLowerCase().includes(s) ||
      t.album?.toLowerCase().includes(s) ||
      (fieldValueAsString(t, field) ?? "(Desconocido)").toLowerCase().includes(s)
    );
  const fetchTracks = async (search: string) => {
    // Sin grupo elegido ni búsqueda no se lista nada (antes eran TODAS las
    // canciones de la biblioteca, miles de filas y lo mismo que "Biblioteca").
    if (activeGroup === null && !search) return [];
    let base = activeGroup === null ? allTracks : allTracks.filter((t) => (fieldValueAsString(t, field) ?? "(Desconocido)") === activeGroup);
    base = base.filter((t) => matchesViewFilters(t, filters));
    if (!search) return base;
    return base.filter(searchPredicate(search.toLowerCase()));
  };
  const isGridView = getLibraryViewMode() === "grid";
  const table = isGridView
    ? createCoverGrid(tableContainer, fetchTracks)
    : createTrackTable(
        tableContainer,
        getViewColumns(viewKey, loadVisibleColumns()),
        viewKey,
        fetchTracks,
        undefined,
        getViewColumnOrder(viewKey, getColumnOrder())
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
    const show = activeGroup === null && !searchInput.value.trim();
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
  const pendingThumbs: HTMLImageElement[] = [];
  let pendingIndex = 0;
  let trickleTimer: number | undefined;
  const loadThumb = (img: HTMLImageElement) => {
    const src = img.dataset.src;
    if (!src) return;
    img.src = src;
    delete img.dataset.src;
    thumbObserver.unobserve(img);
  };
  const thumbObserver = new IntersectionObserver(
    (entries) => {
      if (!listVisible) return; // lista cerrada: nada está "a la vista"
      for (const e of entries) if (e.isIntersecting) loadThumb(e.target as HTMLImageElement);
    },
    { root: groupList, rootMargin: "160px" }
  );
  function trickle() {
    window.clearTimeout(trickleTimer);
    trickleTimer = window.setTimeout(() => {
      while (pendingIndex < pendingThumbs.length && !pendingThumbs[pendingIndex].dataset.src) pendingIndex++;
      if (pendingIndex >= pendingThumbs.length) return;
      loadThumb(pendingThumbs[pendingIndex++]);
      trickle();
    }, 140);
  }
  /** La lista se abrió (o se rearmó): las que están a la vista pasan al frente. */
  function observeThumbs() {
    thumbObserver.disconnect();
    for (const img of pendingThumbs) if (img.dataset.src) thumbObserver.observe(img);
  }

  let listBuildToken = 0;
  function renderGroupList(search = groupListSearch) {
    groupListSearch = search;
    groupItemEls.clear();
    groupList.innerHTML = "";
    thumbObserver.disconnect();
    pendingThumbs.length = 0;
    pendingIndex = 0;
    const token = ++listBuildToken;
    // Con texto en el buscador, la lista solo deja los grupos que tienen al
    // menos una canción que coincide (y muestra cuántas) — igual que la
    // tabla de la derecha.
    const q = search.trim().toLowerCase();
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
          <span class="group-list__name">${escapeHtml(value)}</span>
          <span class="group-list__count">${t("lib.songCount", { count })}</span>
        </span>`;
      item.addEventListener("click", () => {
        const previous = activeGroup;
        activeGroup = activeGroup === value ? null : value;
        rememberGroup(activeGroup);
        if (previous !== null) groupItemEls.get(previous)?.classList.remove("is-active");
        if (activeGroup !== null) groupItemEls.get(activeGroup)?.classList.add("is-active");
        updateHint();
        table.refresh(searchInput.value, true);
      });
      groupItemEls.set(value, item);
      const img = item.querySelector<HTMLImageElement>("img[data-src]");
      if (img) {
        pendingThumbs.push(img);
        thumbObserver.observe(img);
      }
      return item;
    };
    // Las primeras (y la elegida, si hay) de una; el resto en tandas, para
    // que armar cientos de filas no congele el clic.
    const activeIdx = activeGroup ? visibleGroups.findIndex(([v]) => v === activeGroup) : -1;
    let next = 0;
    const firstEnd = Math.min(visibleGroups.length, Math.max(40, activeIdx + 12));
    const first = document.createDocumentFragment();
    for (; next < firstEnd; next++) first.appendChild(buildItem(visibleGroups[next]));
    groupList.appendChild(first);
    // Lo que falta por armar se reserva con un espaciador del alto exacto, así
    // la barra de desplazamiento tiene su tamaño final desde el primer
    // momento y no salta mientras llegan las tandas.
    let spacer: HTMLDivElement | null = null;
    let stride = 0;
    const syncSpacer = () => {
      if (!spacer) return;
      if (next >= visibleGroups.length) {
        spacer.remove();
        spacer = null;
      } else {
        spacer.style.height = `${Math.max(0, (visibleGroups.length - next) * stride - 4)}px`;
      }
    };
    if (next < visibleGroups.length) {
      const first0 = groupList.firstElementChild as HTMLElement | null;
      stride = (first0?.getBoundingClientRect().height || 60) + 4;
      spacer = document.createElement("div");
      spacer.className = "group-list__spacer";
      groupList.appendChild(spacer);
      syncSpacer();
    }
    const pump = () => {
      if (token !== listBuildToken) return;
      const end = Math.min(visibleGroups.length, next + 60);
      const frag = document.createDocumentFragment();
      for (; next < end; next++) frag.appendChild(buildItem(visibleGroups[next]));
      if (spacer) groupList.insertBefore(frag, spacer);
      else groupList.appendChild(frag);
      syncSpacer();
      if (next < visibleGroups.length) window.setTimeout(pump, 24);
    };
    if (next < visibleGroups.length) window.setTimeout(pump, 24);
    trickle();
  }
  renderGroupList();
  if (activeGroup) {
    // A mano (no scrollIntoView, que también movería la vista entera): solo la lista.
    const activeEl = groupList.querySelector<HTMLElement>(".group-list__item.is-active");
    if (activeEl) groupList.scrollTop = activeEl.offsetTop - groupList.clientHeight / 2 + activeEl.offsetHeight / 2;
  }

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

  const unlistenScan = api.onScanProgress(async (p) => {
    if (p.scanned < p.totalCandidates) return;
    // Se invalida a mano en vez de confiar en el orden de listeners entre
    // esto y el de track-cache.ts (no está garantizado cuál corre
    // primero) — así esta llamada siempre pide datos frescos de verdad.
    invalidateAllTracksCache();
    allTracks = await getAllTracksCached();
    recomputeGroups();
    renderGroupList(searchInput.value);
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
    window.clearTimeout(trickleTimer);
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
    <h1 data-no-i18n>${escapeHtml(playlist?.name ?? "Playlist")}</h1>
    ${searchBarHtml()}
    <div id="track-table-container"></div>
  `;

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
      tableContainer.innerHTML = `<div class="panel">No se pudo leer la playlist: ${escapeHtml(err)}</div>`;
      return false;
    }
  }
  if (!(await loadPlaylistTracks())) return () => {};

  const viewKey = `playlist:${playlistId}`;
  let filters = getViewFilters(viewKey);
  const playlistContext = { path: playlist.path, siblingPath: playlist.siblingPath, playlistId };
  const fetchTracks = async (search: string) => {
    const base = playlistTracks.filter((t) => matchesViewFilters(t, filters));
    if (!search) return base;
    const s = search.toLowerCase();
    return base.filter((t) => t.title?.toLowerCase().includes(s) || t.artist?.toLowerCase().includes(s));
  };
  const isGridView = getLibraryViewMode() === "grid";
  const table = isGridView
    ? createCoverGrid(tableContainer, fetchTracks, playlistContext)
    : createTrackTable(
        tableContainer,
        getViewColumns(viewKey, loadVisibleColumns()),
        viewKey,
        fetchTracks,
        playlistContext,
        getViewColumnOrder(viewKey, getColumnOrder())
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
