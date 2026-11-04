// El encabezado de la tabla es `position: sticky`. Con el desplazamiento por JS (rueda suave) el compositor puede
// pintarlo unos píxeles más abajo que el borde de la vista durante un instante y las filas se asoman por el hueco.
// Mientras el encabezado está pegado se le pone una extensión opaca hacia arriba (`.is-stuck`, ver global.css) que
// tapa ese hueco; con la tabla sin pegar no se pone, para no tapar la barra de búsqueda de arriba.
export function installStickyHeaderGuard() {
  document.addEventListener(
    "scroll",
    (e) => {
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      const table = el.querySelector<HTMLElement>(".track-table");
      if (!table) return;
      table.classList.toggle("is-stuck", table.getBoundingClientRect().top <= el.getBoundingClientRect().top + 1);
    },
    { capture: true, passive: true }
  );
}
