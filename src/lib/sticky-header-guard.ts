// El encabezado de la tabla es `position: sticky`. Con el desplazamiento por JS (rueda suave) el compositor puede
// pintarlo unos píxeles más abajo que el borde de la vista durante un instante, y con escalas que caen en medio píxel
// quedan rendijas: por ahí se asomaban las filas. Mientras el encabezado está pegado se le pone un fondo opaco que
// cubre desde 48 px más arriba hasta su propio borde (`.is-stuck`, ver global.css); con la tabla sin pegar no se
// pone, para no tapar la barra de búsqueda de arriba.

/** Marca o desmarca una tabla según si su encabezado está pegado al borde de su vista. */
export function syncStickyHeader(table: HTMLElement) {
  const view = table.closest<HTMLElement>(".grouped-browser__scroll") ?? table.closest<HTMLElement>(".main-view");
  if (!view) return;
  table.classList.toggle("is-stuck", table.getBoundingClientRect().top <= view.getBoundingClientRect().top + 1);
}

export function installStickyHeaderGuard() {
  const syncAll = () => document.querySelectorAll<HTMLElement>(".track-table").forEach(syncStickyHeader);
  document.addEventListener(
    "scroll",
    (e) => {
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      const table = el.querySelector<HTMLElement>(".track-table");
      if (table) syncStickyHeader(table);
    },
    { capture: true, passive: true }
  );
  // Cambiar el tamaño de la ventana o la escala mueve la tabla sin que haya ningún desplazamiento.
  window.addEventListener("resize", syncAll, { passive: true });
}
