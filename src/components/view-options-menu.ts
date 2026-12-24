import { icon } from "../lib/icons";
import { escapeHtml } from "../lib/escape-html";
import { createStyledSelect } from "../lib/styled-select";
import { COLUMN_LABELS, resetColumnWidths, type VisibleColumns } from "./track-table";
import { wireDragReorder } from "../lib/drag-reorder";
import {
  getViewColumns,
  saveViewColumns,
  clearViewColumnsOverride,
  getViewColumnOrder,
  saveViewColumnOrder,
  clearViewColumnOrderOverride,
  getViewFilters,
  saveViewFilters,
  hasActiveFilters,
  getViewSort,
  saveViewSort,
  clearViewSortOverride,
  defaultLibrarySort,
  defaultPlaylistSort,
  type ViewFilters,
  type ViewSort,
} from "../lib/view-options-store";
import { isCustomGenre, addCustomGenre, removeCustomGenre, normalizeGenreKey, buildAdaptiveGenreList } from "../lib/genre-catalog";
import { getCachedTracksSync, getAllTracksCached } from "../lib/track-cache";

export interface ViewOptionsMenuOptions {
  anchorBtn: HTMLButtonElement;
  viewKey: string;
  fallbackColumns: VisibleColumns;
  fallbackOrder: (keyof VisibleColumns)[];
  onColumnsChanged: (columns: VisibleColumns) => void;
  onOrderChanged: (order: (keyof VisibleColumns)[]) => void;
  onFiltersChanged: (filters: ViewFilters) => void;
  onSortChanged: (sort: ViewSort) => void;
}

let openPanel: HTMLElement | null = null;
let closeCurrent: (() => void) | null = null;

function closeOpenPanel() {
  closeCurrent?.();
  closeCurrent = null;
  openPanel = null;
}

// Hallazgo 5 (auditoría): Escape cierra el panel de columnas/orden/filtros,
// mismo patrón que el resto de menús/diálogos flotantes de la app.
function onPanelKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") closeOpenPanel();
}

// Punto 3/4 (ronda H): botón "⋮" junto al buscador de cada vista de
// biblioteca/playlist — columnas visibles (con su orden, arrastrando) Y
// filtros (rating mínimo, año, género) propios de ESA vista, en vez del
// único ajuste global que había antes en Configuración. Todo se aplica al
// toque (nada de "Aplicar"), consistente con el punto 4: los cambios se
// ven de inmediato.
export function setupViewOptionsMenu(opts: ViewOptionsMenuOptions) {
  const { anchorBtn, viewKey, fallbackColumns, fallbackOrder, onColumnsChanged, onOrderChanged, onFiltersChanged, onSortChanged } =
    opts;
  // Mismo criterio de naming que track-table.ts usa para elegir entre
  // defaultLibrarySort/defaultPlaylistSort (viewKey "playlist:<id>" vs.
  // "library"/"smart:*"/"by:*") — acá no llega el playlistContext real,
  // pero el prefijo del viewKey alcanza para saber cuál fallback/UI mostrar.
  const isPlaylistView = viewKey.startsWith("playlist:");
  const fallbackSort = isPlaylistView ? defaultPlaylistSort() : defaultLibrarySort();

  function updateBadge(filters: ViewFilters) {
    anchorBtn.classList.toggle("has-active-filters", hasActiveFilters(filters));
  }
  updateBadge(getViewFilters(viewKey));

  anchorBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (openPanel) {
      closeOpenPanel();
      return;
    }
    openPanel = buildPanel();
    document.body.appendChild(openPanel);
    const rect = anchorBtn.getBoundingClientRect();
    // offsetWidth: el panel arranca con un leve zoom y getBoundingClientRect lo mediría achicado.
    let left = rect.right - openPanel.offsetWidth;
    if (left < 8) left = 8;
    openPanel.style.left = `${left}px`;
    openPanel.style.top = `${rect.bottom + 6}px`;

    const onDocClick = (ev: MouseEvent) => {
      // Bug real (reporte del usuario): el botón "⋮" tiene un ícono SVG
      // adentro — un clic ahí tiene `ev.target` apuntando al SVG/path, no al
      // <button> en sí. Comparar con `!== anchorBtn` dejaba pasar ESE clic
      // como "de afuera": este listener (en fase de captura, así que corre
      // ANTES que el propio click del botón) cerraba el panel, y el handler
      // del botón, al ver `openPanel` ya en null, lo volvía a abrir en el
      // mismo click — el panel quedaba "trabado" abierto, sin forma de
      // cerrarlo tocando el botón de nuevo. `contains()` excluye cualquier
      // hijo del botón, no solo el elemento exacto.
      if (openPanel && !openPanel.contains(ev.target as Node) && !anchorBtn.contains(ev.target as Node)) {
        closeOpenPanel();
      }
    };
    // Punto 5 (ronda H): el menú de visualizadores (otro dropdown de la
    // app) tenía este mismo problema — no se cerraba al clickear afuera
    // porque nunca escuchaba nada fuera de sí mismo. Acá se resuelve desde
    // el principio con un listener en document, en fase de captura para no
    // pelear con `stopPropagation()` de otros elementos.
    document.addEventListener("click", onDocClick, { capture: true });
    document.addEventListener("keydown", onPanelKeydown);
    closeCurrent = () => {
      document.removeEventListener("click", onDocClick, { capture: true });
      document.removeEventListener("keydown", onPanelKeydown);
      // Se va con un fundido corto en vez de desaparecer de golpe.
      const closing = openPanel;
      closing?.classList.add("is-closing");
      window.setTimeout(() => closing?.remove(), 120);
    };
  });

  function buildPanel(): HTMLElement {
    const columns = getViewColumns(viewKey, fallbackColumns);
    const order = getViewColumnOrder(viewKey, fallbackOrder);
    const filters = getViewFilters(viewKey);

    const panel = document.createElement("div");
    panel.className = "view-options-panel";
    panel.addEventListener("click", (e) => e.stopPropagation());
    const scroller = document.createElement("div");
    scroller.className = "view-options-panel__scroll";
    panel.appendChild(scroller);

    const columnsSection = document.createElement("div");
    columnsSection.className = "view-options-panel__section";
    columnsSection.innerHTML = `
      <div class="view-options-panel__title">Columnas visibles (arrastra para ordenar)</div>
      <div class="view-options-panel__columns-list" id="vop-columns-list"></div>
    `;
    const columnsList = columnsSection.querySelector<HTMLDivElement>("#vop-columns-list")!;

    function renderColumnsList() {
      columnsList.innerHTML = "";
      order.forEach((key) => {
        const label = COLUMN_LABELS.find(([k]) => k === key)![1];
        const row = document.createElement("div");
        row.className = "drag-reorder-row view-options-panel__column-row";
        row.dataset.dragKey = key;
        row.innerHTML = `
          <span class="drag-reorder-row__handle">${icon("gripVertical", 14)}</span>
          <label class="checkbox"><input type="checkbox" ${columns[key] ? "checked" : ""} /><span></span></label>
          <span style="flex:1;">${label}</span>
        `;
        row.querySelector("input")!.addEventListener("change", (e) => {
          columns[key] = (e.target as HTMLInputElement).checked;
          saveViewColumns(viewKey, columns);
          onColumnsChanged(columns);
        });
        columnsList.appendChild(row);
      });
      // Punto 2 (ronda H, continuación): mismo patrón de arrastre ya
      // probado en Configuración (columnas, botones de la barra, etc.),
      // ahora reutilizado acá — mover una fila reordena `order` completo,
      // se guarda por vista y la tabla real se repinta al toque.
      wireDragReorder(columnsList, order, (newOrder) => {
        order.splice(0, order.length, ...newOrder);
        saveViewColumnOrder(viewKey, order);
        onOrderChanged(order);
        renderColumnsList();
      });
    }
    renderColumnsList();
    scroller.appendChild(columnsSection);

    // Punto 2 (reporte del usuario): orden por defecto de esta vista puntual
    // — solo entra en juego cuando no hay una columna de tabla clickeada
    // (columnKey null); un clic en un encabezado de columna sigue mandando
    // por encima de esto, igual que siempre.
    const sort = getViewSort(viewKey, fallbackSort);
    const sortSection = document.createElement("div");
    sortSection.className = "view-options-panel__section";
    sortSection.innerHTML = `
      <div class="view-options-panel__title">Orden por defecto</div>
      <div class="view-options-panel__hint">Se usa cuando no hay una columna elegida como orden (clic en un encabezado).</div>
    `;

    if (!isPlaylistView) {
      const fieldRow = document.createElement("div");
      fieldRow.className = "view-options-panel__filter-row";
      fieldRow.innerHTML = `<span>Ordenar por</span>`;
      const fieldSelect = createStyledSelect({
        options: [
          { value: "mtime", label: "Fecha de modificación" },
          { value: "added", label: "Fecha agregada a la biblioteca" },
        ],
        value: sort.defaultField,
        onChange: (value) => {
          sort.defaultField = value as ViewSort["defaultField"];
          applySort();
        },
      });
      fieldRow.appendChild(fieldSelect.el);
      sortSection.appendChild(fieldRow);
    }

    const dirRow = document.createElement("div");
    dirRow.className = "view-options-panel__filter-row";
    dirRow.innerHTML = `<span>Dirección</span>`;
    const dirSelect = createStyledSelect({
      options: isPlaylistView
        ? [
            { value: "asc", label: "Orden de agregado" },
            { value: "desc", label: "Invertido" },
          ]
        : [
            { value: "desc", label: "Más reciente primero" },
            { value: "asc", label: "Más antiguo primero" },
          ],
      value: sort.defaultDir,
      onChange: (value) => {
        sort.defaultDir = value as ViewSort["defaultDir"];
        applySort();
      },
    });
    dirRow.appendChild(dirSelect.el);
    sortSection.appendChild(dirRow);

    function applySort() {
      saveViewSort(viewKey, sort);
      onSortChanged(sort);
    }

    scroller.appendChild(sortSection);

    const filtersSection = document.createElement("div");
    filtersSection.className = "view-options-panel__section";
    filtersSection.innerHTML = `<div class="view-options-panel__title">Filtros de esta vista</div>`;

    const ratingRow = document.createElement("div");
    ratingRow.className = "view-options-panel__filter-row";
    ratingRow.innerHTML = `<span>Calificación mínima</span><span class="view-options-panel__stars"></span>`;
    const starsEl = ratingRow.querySelector<HTMLSpanElement>(".view-options-panel__stars")!;
    function paintStars() {
      starsEl.innerHTML = "";
      for (let i = 1; i <= 5; i++) {
        const starBtn = document.createElement("button");
        starBtn.type = "button";
        starBtn.className = "star-btn" + (i <= filters.minRating ? " is-filled" : "");
        starBtn.title = `${i} estrella${i === 1 ? "" : "s"}`;
        starBtn.innerHTML = icon("star", 12);
        starBtn.addEventListener("click", () => {
          filters.minRating = i === filters.minRating ? 0 : i;
          paintStars();
          applyFilters();
        });
        starsEl.appendChild(starBtn);
      }
    }
    paintStars();
    filtersSection.appendChild(ratingRow);

    const yearRow = document.createElement("div");
    yearRow.className = "view-options-panel__filter-row";
    yearRow.innerHTML = `
      <span>Año</span>
      <span class="view-options-panel__year-inputs">
        <input type="number" placeholder="Desde" id="vop-year-from" />
        <input type="number" placeholder="Hasta" id="vop-year-to" />
      </span>
    `;
    const yearFromInput = yearRow.querySelector<HTMLInputElement>("#vop-year-from")!;
    const yearToInput = yearRow.querySelector<HTMLInputElement>("#vop-year-to")!;
    yearFromInput.value = filters.yearFrom ? String(filters.yearFrom) : "";
    yearToInput.value = filters.yearTo ? String(filters.yearTo) : "";
    yearFromInput.addEventListener("change", () => {
      filters.yearFrom = yearFromInput.value ? Number(yearFromInput.value) : null;
      applyFilters();
    });
    yearToInput.addEventListener("change", () => {
      filters.yearTo = yearToInput.value ? Number(yearToInput.value) : null;
      applyFilters();
    });
    filtersSection.appendChild(yearRow);

    // Punto (pedido del usuario): "hazlo adaptativo a los generos de las
    // canciones detectadas, no con esa lista de generos, estos se pueden
    // dejar, pero bajo un dropdown al final que diga algo como 'sin
    // canciones'" — la lista principal ahora sale de los géneros que de
    // verdad tienen canciones en la biblioteca (buildAdaptiveGenreList),
    // no de la whitelist fija entera. Esa whitelist (+ los géneros propios
    // agregados a mano) sigue existiendo como referencia, colapsada al
    // final, para los que todavía no tienen ninguna canción.
    const genreSection = document.createElement("div");
    genreSection.className = "view-options-panel__genre-section";
    genreSection.innerHTML = `
      <div>Género</div>
      <input type="text" id="vop-genre-search" placeholder="Buscar género..." autocomplete="off" />
      <div class="view-options-panel__genre-list" id="vop-genre-list"></div>
      <button type="button" class="view-options-panel__genre-unused-toggle" id="vop-genre-unused-toggle" hidden>
        <span id="vop-genre-unused-label"></span>
        ${icon("chevronDown", 12)}
      </button>
      <div class="view-options-panel__genre-list view-options-panel__genre-unused-list" id="vop-genre-unused-list" hidden></div>
      <div class="view-options-panel__genre-add">
        <input type="text" id="vop-genre-new" placeholder="Agregar género propio..." autocomplete="off" maxlength="40" />
        <button class="btn-secondary" id="vop-genre-add-btn" title="Agregar">${icon("plus", 13)}</button>
      </div>
    `;
    const genreSearchInput = genreSection.querySelector<HTMLInputElement>("#vop-genre-search")!;
    const genreListEl = genreSection.querySelector<HTMLDivElement>("#vop-genre-list")!;
    const genreNewInput = genreSection.querySelector<HTMLInputElement>("#vop-genre-new")!;
    const genreUnusedToggle = genreSection.querySelector<HTMLButtonElement>("#vop-genre-unused-toggle")!;
    const genreUnusedLabel = genreSection.querySelector<HTMLSpanElement>("#vop-genre-unused-label")!;
    const genreUnusedList = genreSection.querySelector<HTMLDivElement>("#vop-genre-unused-list")!;

    let detectedGenres: string[] = [];
    let unusedGenres: string[] = [];
    let unusedExpanded = false;

    function recomputeGenreLists() {
      // Sincrónico si la biblioteca ya está cacheada (caso normal: casi
      // siempre ya se está mirando una vista de biblioteca cuando se abre
      // este menú) — evita que la lista arranque vacía un instante.
      const cached = getCachedTracksSync();
      const result = buildAdaptiveGenreList((cached ?? []).map((t) => t.genre));
      detectedGenres = result.detected;
      unusedGenres = result.unused;
    }

    function renderGenreRow(name: string, container: HTMLElement) {
      const row = document.createElement("div");
      const isActive = filters.genre !== null && normalizeGenreKey(filters.genre) === normalizeGenreKey(name);
      const custom = isCustomGenre(name);
      row.className = "view-options-panel__genre-row" + (isActive ? " is-active" : "");
      row.innerHTML = `
        <span class="view-options-panel__genre-name">${escapeHtml(name)}</span>
        ${custom ? `<button class="view-options-panel__genre-delete" title="Eliminar género agregado">${icon("x", 12)}</button>` : ""}
      `;
      row.querySelector(".view-options-panel__genre-name")!.addEventListener("click", () => {
        filters.genre = isActive ? null : name;
        applyFilters();
        renderGenreList();
      });
      row.querySelector(".view-options-panel__genre-delete")?.addEventListener("click", (e) => {
        e.stopPropagation();
        removeCustomGenre(name);
        if (filters.genre !== null && normalizeGenreKey(filters.genre) === normalizeGenreKey(name)) {
          filters.genre = null;
          applyFilters();
        }
        recomputeGenreLists();
        renderGenreList();
      });
      container.appendChild(row);
    }

    function renderGenreList() {
      const termKey = normalizeGenreKey(genreSearchInput.value.trim());

      const visibleDetected = termKey ? detectedGenres.filter((g) => normalizeGenreKey(g).includes(termKey)) : detectedGenres;
      genreListEl.innerHTML = "";
      if (visibleDetected.length === 0) {
        genreListEl.innerHTML = `<div class="view-options-panel__genre-empty">${
          detectedGenres.length === 0 ? "Todavía no se detectó ningún género en tu biblioteca." : "Sin resultados."
        }</div>`;
      } else {
        visibleDetected.forEach((name) => renderGenreRow(name, genreListEl));
      }

      const visibleUnused = termKey ? unusedGenres.filter((g) => normalizeGenreKey(g).includes(termKey)) : unusedGenres;
      if (visibleUnused.length === 0) {
        genreUnusedToggle.hidden = true;
        genreUnusedList.hidden = true;
        return;
      }
      genreUnusedToggle.hidden = false;
      genreUnusedLabel.textContent = `Sin canciones (${visibleUnused.length})`;
      // Buscar algo siempre lo muestra (para que un término encuentre un
      // género "sin canciones" aunque el desplegable esté cerrado); sin
      // buscar, respeta lo que el usuario haya elegido con el toggle.
      const shouldShow = termKey ? true : unusedExpanded;
      genreUnusedToggle.classList.toggle("is-expanded", shouldShow);
      genreUnusedToggle.setAttribute("aria-expanded", String(shouldShow));
      genreUnusedList.hidden = !shouldShow;
      if (shouldShow) {
        genreUnusedList.innerHTML = "";
        visibleUnused.forEach((name) => renderGenreRow(name, genreUnusedList));
      }
    }
    recomputeGenreLists();
    renderGenreList();
    // Si la biblioteca todavía no estaba cacheada, esto llega un instante
    // después y refresca la lista con los géneros reales.
    if (!getCachedTracksSync()) {
      void getAllTracksCached().then(() => {
        recomputeGenreLists();
        renderGenreList();
      });
    }
    genreSearchInput.addEventListener("input", renderGenreList);
    genreUnusedToggle.addEventListener("click", () => {
      unusedExpanded = !unusedExpanded;
      renderGenreList();
    });
    genreSection.querySelector<HTMLButtonElement>("#vop-genre-add-btn")!.addEventListener("click", () => {
      const name = genreNewInput.value.trim();
      if (!name) return;
      addCustomGenre(name);
      genreNewInput.value = "";
      recomputeGenreLists();
      renderGenreList();
    });
    genreNewInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") genreSection.querySelector<HTMLButtonElement>("#vop-genre-add-btn")!.click();
    });
    filtersSection.appendChild(genreSection);

    const resetBtn = document.createElement("button");
    resetBtn.className = "btn-secondary view-options-panel__reset";
    resetBtn.innerHTML = `${icon("rotateCcw", 13)} Restablecer`;
    resetBtn.title = "Restablece las columnas (visibles, orden y anchos) en todas las vistas, y el orden y los filtros de esta vista";
    resetBtn.addEventListener("click", () => {
      // Las columnas son las mismas en todas las vistas: se restablecen todas.
      clearViewColumnsOverride(viewKey);
      clearViewColumnOrderOverride(viewKey);
      resetColumnWidths();
      clearViewSortOverride(viewKey);
      const resetCols = getViewColumns(viewKey, fallbackColumns);
      Object.assign(columns, resetCols);
      onColumnsChanged(columns);
      onOrderChanged(getViewColumnOrder(viewKey, fallbackOrder));
      Object.assign(sort, fallbackSort);
      onSortChanged(sort);
      filters.minRating = 0;
      filters.genre = null;
      filters.yearFrom = null;
      filters.yearTo = null;
      saveViewFilters(viewKey, filters);
      onFiltersChanged(filters);
      closeOpenPanel();
    });
    filtersSection.appendChild(resetBtn);

    scroller.appendChild(filtersSection);

    function applyFilters() {
      saveViewFilters(viewKey, filters);
      updateBadge(filters);
      onFiltersChanged(filters);
    }

    return panel;
  }
}
