import { convertFileSrc } from "@tauri-apps/api/core";
import { api, type TrackRow } from "../lib/invoke";
import { createTrackTable, loadVisibleColumns, getColumnOrder, type VisibleColumns } from "../components/track-table";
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

// Género no tiene una "portada" real de ningún lado — en vez de salir a
// buscar una imagen a internet (dependencia externa, límites de uso,
// privacidad), le damos a cada género un mosaico de color distinto y
// estable (mismo género, mismo color siempre) a partir de su nombre.
function hashHue(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  return hash % 360;
}

function groupThumbHtml(field: string, value: string, coverPath: string | null): string {
  if (coverPath) {
    // Punto 2: con cientos de artistas/álbumes, cargar y decodificar TODAS
    // las portadas de una sola vez es lo que hacía sentir laggeado el
    // primer render — "lazy" hace que el navegador solo las traiga a
    // medida que entran en pantalla (scroll), no todas juntas.
    return `<img class="group-list__thumb" src="${convertFileSrc(coverPath)}" alt="" loading="lazy" decoding="async" />`;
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
      const all = await api.listTracks("", 100000, 0);
      return all
        .filter((t) => getRating(t) > 0)
        .sort((a, b) => getRating(b) - getRating(a) || b.play_count - a.play_count)
        .slice(0, 100);
    },
  },
  unplayed: {
    title: "Nunca escuchadas",
    hint: "Canciones en tu biblioteca que todavía no sonaron ni una vez.",
    fetch: async () => {
      const all = await api.listTracks("", 100000, 0, "added_desc");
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
    <div style="color:var(--color-text-secondary); font-size:12.5px; margin-bottom:16px; max-width:640px;">${meta.hint}</div>
    ${searchBarHtml()}
    <div id="track-table-container"></div>
  `;
  const tableContainer = container.querySelector<HTMLDivElement>("#track-table-container")!;
  const searchInput = container.querySelector<HTMLInputElement>("#search-input")!;

  let tracks: TrackRow[] = await meta.fetch();

  const viewKey = `smart:${kind}`;
  let filters = getViewFilters(viewKey);
  const table = createTrackTable(
    tableContainer,
    getViewColumns(viewKey, loadVisibleColumns()),
    viewKey,
    async (search) => {
      const base = tracks.filter((t) => matchesViewFilters(t, filters));
      if (!search) return base;
      const s = search.toLowerCase();
      return base.filter((t) => t.title?.toLowerCase().includes(s) || t.artist?.toLowerCase().includes(s));
    },
    undefined,
    getViewColumnOrder(viewKey, getColumnOrder())
  );
  const unwireViewOptions = wireViewOptions(
    container,
    viewKey,
    loadVisibleColumns(),
    getColumnOrder(),
    table,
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
    tracks = await meta.fetch();
    table.refresh(searchInput.value);
  });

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
  const table = createTrackTable(
    tableContainer,
    getViewColumns(viewKey, loadVisibleColumns()),
    viewKey,
    async (search) => {
      const base = await api.listTracks(search, 200, 0, viewSortToBackendString(getViewSort(viewKey, defaultLibrarySort())));
      return base.filter((t) => matchesViewFilters(t, filters));
    },
    undefined,
    getViewColumnOrder(viewKey, getColumnOrder())
  );
  const unwireViewOptions = wireViewOptions(
    container,
    viewKey,
    loadVisibleColumns(),
    getColumnOrder(),
    table,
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

  return () => {
    searchInput.removeEventListener("input", onSearchInput);
    unwireViewOptions();
    void unlistenScan.then((fn) => fn());
  };
}

async function renderGroupedView(container: HTMLElement, groupBy: string, selectGroupValue?: string): Promise<() => void> {
  const label = getBrowseFieldDef(groupBy)?.label ?? "Biblioteca";
  container.innerHTML = `
    <h1>${label}</h1>
    <div class="grouped-browser" id="grouped-browser">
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
        <div id="track-table-container"></div>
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
  document.documentElement.style.setProperty("--group-list-width", `${savedWidth}px`);

  let listVisible = localStorage.getItem("sonora:groupListVisible") !== "false";
  function applyListVisible(visible: boolean) {
    browserEl.classList.toggle("is-list-hidden", !visible);
    toggleBtn.innerHTML = icon(visible ? "panelLeft" : "panelRight", 16);
    toggleBtn.title = visible ? "Ocultar lista" : "Mostrar lista";
  }
  applyListVisible(listVisible);
  toggleBtn.addEventListener("click", () => {
    listVisible = !listVisible;
    localStorage.setItem("sonora:groupListVisible", String(listVisible));
    applyListVisible(listVisible);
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
  });
  resizeHandle.addEventListener("pointermove", (e) => {
    if (!resizing) return;
    const left = browserEl.getBoundingClientRect().left;
    const width = Math.min(420, Math.max(160, e.clientX - left));
    document.documentElement.style.setProperty("--group-list-width", `${width}px`);
  });
  const endResize = (e: PointerEvent) => {
    if (!resizing) return;
    resizing = false;
    resizeHandle.classList.remove("is-dragging");
    browserEl.classList.remove("is-resizing");
    const left = browserEl.getBoundingClientRect().left;
    const width = Math.min(420, Math.max(160, e.clientX - left));
    localStorage.setItem("sonora:groupListWidth", String(width));
  };
  resizeHandle.addEventListener("pointerup", endResize);
  resizeHandle.addEventListener("pointercancel", endResize);

  // Punto M-1 (segunda ronda): esto vivía como const, calculado una sola
  // vez al montar la vista — un reescaneo automático (o uno manual) nunca
  // se reflejaba acá mientras se estuviera viendo "por artista/álbum/
  // género", ni aunque la metadata sí se hubiera actualizado en la base.
  // Ahora es recalculable, y se recalcula solo al terminar cualquier scan.
  let allTracks: TrackRow[] = await api.listTracks("", 100000, 0);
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
      if (!covers.has(val) && t.cover_cache_path) covers.set(val, t.cover_cache_path);
    }
    sortedGroups = sortGroups([...counts.entries()]);
  }
  let sortedGroups: [string, number][] = [];
  recomputeGroups();

  // Punto 1: si nos pidieron abrir directo en un valor puntual (ej. clic
  // en el nombre del artista desde la barra de reproducción), arrancar
  // con ese ya seleccionado en vez de con la vista general.
  let activeGroup: string | null = selectGroupValue && counts.has(selectGroupValue) ? selectGroupValue : null;

  const viewKey = `by:${groupBy}`;
  let filters = getViewFilters(viewKey);
  const table = createTrackTable(
    tableContainer,
    getViewColumns(viewKey, loadVisibleColumns()),
    viewKey,
    async (search) => {
      let base = activeGroup === null ? allTracks : allTracks.filter((t) => (fieldValueAsString(t, field) ?? "(Desconocido)") === activeGroup);
      base = base.filter((t) => matchesViewFilters(t, filters));
      if (!search) return base;
      const s = search.toLowerCase();
      return base.filter(
        (t) =>
          t.title?.toLowerCase().includes(s) ||
          t.artist?.toLowerCase().includes(s) ||
          t.album?.toLowerCase().includes(s)
      );
    },
    undefined,
    getViewColumnOrder(viewKey, getColumnOrder())
  );
  const unwireViewOptions = wireViewOptions(
    container,
    viewKey,
    loadVisibleColumns(),
    getColumnOrder(),
    table,
    searchInput,
    (f) => (filters = f)
  );

  function renderGroupList() {
    groupList.innerHTML = "";
    for (const [value, count] of sortedGroups) {
      const item = document.createElement("button");
      item.className = "group-list__item" + (activeGroup === value ? " is-active" : "");
      item.innerHTML = `${groupThumbHtml(groupBy, value, covers.get(value) ?? null)}
        <span class="group-list__text">
          <span class="group-list__name">${value}</span>
          <span class="group-list__count">${count} canci${count === 1 ? "ón" : "ones"}</span>
        </span>`;
      item.addEventListener("click", () => {
        activeGroup = activeGroup === value ? null : value;
        renderGroupList();
        table.refresh(searchInput.value);
      });
      groupList.appendChild(item);
    }
  }
  renderGroupList();
  if (activeGroup) {
    groupList.querySelector(".group-list__item.is-active")?.scrollIntoView({ block: "center" });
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
        renderGroupList();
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
    debounce = window.setTimeout(() => table.refresh(searchInput.value), 200);
  });

  const unlistenScan = api.onScanProgress(async (p) => {
    if (p.scanned < p.totalCandidates) return;
    allTracks = await api.listTracks("", 100000, 0);
    recomputeGroups();
    renderGroupList();
    table.refresh(searchInput.value);
  });

  // Punto 6 (ronda H): "ver por" perdía el scroll de la lista de canciones
  // cada vez que se salía a otra pestaña y se volvía, porque el contenedor
  // real que scrollea (.main-view, este `container`) se reconstruye entero
  // con innerHTML en cada render — se guarda por vista (`by:artist`,
  // `by:album`, etc.) y se restaura al volver a montar esa misma vista.
  container.scrollTop = getScrollPosition(viewKey);
  const onContainerScroll = () => saveScrollPosition(viewKey, container.scrollTop);
  container.addEventListener("scroll", onContainerScroll);

  return () => {
    closeGroupSortMenu();
    unwireViewOptions();
    container.removeEventListener("scroll", onContainerScroll);
    void unlistenScan.then((fn) => fn());
  };
}

async function renderPlaylistView(container: HTMLElement, playlistId: string): Promise<() => void> {
  const playlist = getVisiblePlaylists().find((p) => p.id === playlistId);
  // Punto 4 (ronda H, continuación): si esta playlist es una inteligente
  // con descripción propia (ver settings.ts → openSmartPlaylistEditor),
  // mostrarla igual que el "hint" de las 3 auto-playlists fijas.
  const smartDescription = getSmartPlaylistDef(playlistId)?.description;
  container.innerHTML = `
    <h1>${playlist?.name ?? "Playlist"}</h1>
    ${
      smartDescription
        ? `<div style="color:var(--color-text-secondary); font-size:12.5px; margin-bottom:16px; max-width:640px;">${smartDescription}</div>`
        : ""
    }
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
      const allTracks = await api.listTracks("", 100000, 0);
      const byPath = new Map(allTracks.map((t) => [t.path, t]));
      // Punto 13: antes esto filtraba `allTracks` (que ya venía en SU propio
      // orden, por fecha de modificación) manteniendo ESE orden — perdiendo
      // por completo el orden real de adición a la playlist. Ahora se
      // recorre `parsed.entries` (que sí está en orden de adición, tal cual
      // está escrito en el archivo .m3u8/.mbp) y se busca cada pista por
      // ruta.
      playlistTracks = parsed.entries
        .map((e) => byPath.get(e.path))
        .filter((t): t is TrackRow => t !== undefined);
      return true;
    } catch (err) {
      tableContainer.innerHTML = `<div class="panel">No se pudo leer la playlist: ${err}</div>`;
      return false;
    }
  }
  if (!(await loadPlaylistTracks())) return () => {};

  const viewKey = `playlist:${playlistId}`;
  let filters = getViewFilters(viewKey);
  const table = createTrackTable(
    tableContainer,
    getViewColumns(viewKey, loadVisibleColumns()),
    viewKey,
    async (search) => {
      const base = playlistTracks.filter((t) => matchesViewFilters(t, filters));
      if (!search) return base;
      const s = search.toLowerCase();
      return base.filter((t) => t.title?.toLowerCase().includes(s) || t.artist?.toLowerCase().includes(s));
    },
    { path: playlist.path, siblingPath: playlist.siblingPath, playlistId },
    getViewColumnOrder(viewKey, getColumnOrder())
  );
  const unwireViewOptions = wireViewOptions(
    container,
    viewKey,
    loadVisibleColumns(),
    getColumnOrder(),
    table,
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
    if (await loadPlaylistTracks()) table.refresh(searchInput.value);
  });

  return () => {
    unwireViewOptions();
    void unlistenScan.then((fn) => fn());
  };
}
