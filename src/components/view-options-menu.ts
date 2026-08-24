import { icon } from "../lib/icons";
import { COLUMN_LABELS, type VisibleColumns } from "./track-table";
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
import { getAllGenres, isCustomGenre, addCustomGenre, removeCustomGenre } from "../lib/genre-catalog";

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
    const panelRect = openPanel.getBoundingClientRect();
    let left = rect.right - panelRect.width;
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
    closeCurrent = () => {
      document.removeEventListener("click", onDocClick, { capture: true });
      openPanel?.remove();
    };
  });

  function buildPanel(): HTMLElement {
    const columns = getViewColumns(viewKey, fallbackColumns);
    const order = getViewColumnOrder(viewKey, fallbackOrder);
    const filters = getViewFilters(viewKey);

    const panel = document.createElement("div");
    panel.className = "view-options-panel";
    panel.addEventListener("click", (e) => e.stopPropagation());

    const columnsSection = document.createElement("div");
    columnsSection.className = "view-options-panel__section";
    columnsSection.innerHTML = `
      <div class="view-options-panel__title">Columnas visibles (arrastrá para ordenar)</div>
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
    panel.appendChild(columnsSection);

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
      fieldRow.innerHTML = `
        <span>Ordenar por</span>
        <select id="vop-sort-field">
          <option value="mtime">Fecha de modificación</option>
          <option value="added">Fecha agregada a la biblioteca</option>
        </select>
      `;
      const fieldSelect = fieldRow.querySelector<HTMLSelectElement>("#vop-sort-field")!;
      fieldSelect.value = sort.defaultField;
      fieldSelect.addEventListener("change", () => {
        sort.defaultField = fieldSelect.value as ViewSort["defaultField"];
        applySort();
      });
      sortSection.appendChild(fieldRow);
    }

    const dirRow = document.createElement("div");
    dirRow.className = "view-options-panel__filter-row";
    dirRow.innerHTML = `
      <span>Dirección</span>
      <select id="vop-sort-dir">
        ${
          isPlaylistView
            ? `<option value="asc">Orden de agregado</option><option value="desc">Invertido</option>`
            : `<option value="desc">Más reciente primero</option><option value="asc">Más antiguo primero</option>`
        }
      </select>
    `;
    const dirSelect = dirRow.querySelector<HTMLSelectElement>("#vop-sort-dir")!;
    dirSelect.value = sort.defaultDir;
    dirSelect.addEventListener("change", () => {
      sort.defaultDir = dirSelect.value as ViewSort["defaultDir"];
      applySort();
    });
    sortSection.appendChild(dirRow);

    function applySort() {
      saveViewSort(viewKey, sort);
      onSortChanged(sort);
    }

    panel.appendChild(sortSection);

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
        const starBtn = document.createElement("span");
        starBtn.className = "star-btn" + (i <= filters.minRating ? " is-filled" : "");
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

    // Punto 4 (ronda H, continuación): antes esto era un campo de texto
    // libre — ahora una lista predeterminada (con buscador) sacada de la
    // whitelist real de géneros del usuario, más la posibilidad de agregar
    // géneros propios (y borrar solo esos, no los predeterminados).
    const genreSection = document.createElement("div");
    genreSection.className = "view-options-panel__genre-section";
    genreSection.innerHTML = `
      <div>Género</div>
      <input type="text" id="vop-genre-search" placeholder="Buscar género..." autocomplete="off" />
      <div class="view-options-panel__genre-list" id="vop-genre-list"></div>
      <div class="view-options-panel__genre-add">
        <input type="text" id="vop-genre-new" placeholder="Agregar género propio..." autocomplete="off" maxlength="40" />
        <button class="btn-secondary" id="vop-genre-add-btn" title="Agregar">${icon("plus", 13)}</button>
      </div>
    `;
    const genreSearchInput = genreSection.querySelector<HTMLInputElement>("#vop-genre-search")!;
    const genreListEl = genreSection.querySelector<HTMLDivElement>("#vop-genre-list")!;
    const genreNewInput = genreSection.querySelector<HTMLInputElement>("#vop-genre-new")!;

    function renderGenreList() {
      const term = genreSearchInput.value.trim().toLowerCase();
      const all = getAllGenres();
      const visible = term ? all.filter((g) => g.toLowerCase().includes(term)) : all;
      genreListEl.innerHTML =
        visible.length === 0 ? `<div class="view-options-panel__genre-empty">Sin resultados.</div>` : "";
      visible.forEach((name) => {
        const row = document.createElement("div");
        const isActive = filters.genre !== null && filters.genre.toLowerCase() === name.toLowerCase();
        const custom = isCustomGenre(name);
        row.className = "view-options-panel__genre-row" + (isActive ? " is-active" : "");
        row.innerHTML = `
          <span class="view-options-panel__genre-name">${name}</span>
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
          if (filters.genre?.toLowerCase() === name.toLowerCase()) {
            filters.genre = null;
            applyFilters();
          }
          renderGenreList();
        });
        genreListEl.appendChild(row);
      });
    }
    renderGenreList();
    genreSearchInput.addEventListener("input", renderGenreList);
    genreSection.querySelector<HTMLButtonElement>("#vop-genre-add-btn")!.addEventListener("click", () => {
      const name = genreNewInput.value.trim();
      if (!name) return;
      addCustomGenre(name);
      genreNewInput.value = "";
      renderGenreList();
    });
    genreNewInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") genreSection.querySelector<HTMLButtonElement>("#vop-genre-add-btn")!.click();
    });
    filtersSection.appendChild(genreSection);

    const resetBtn = document.createElement("button");
    resetBtn.className = "btn-secondary view-options-panel__reset";
    resetBtn.innerHTML = `${icon("rotateCcw", 13)} Restablecer esta vista`;
    resetBtn.addEventListener("click", () => {
      clearViewColumnsOverride(viewKey);
      clearViewColumnOrderOverride(viewKey);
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

    panel.appendChild(filtersSection);

    function applyFilters() {
      saveViewFilters(viewKey, filters);
      updateBadge(filters);
      onFiltersChanged(filters);
    }

    return panel;
  }
}
