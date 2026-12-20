// WebKitGTK no avisa a las barras de desplazamiento a medida (::-webkit-scrollbar) de que el mouse salió de la
// ventana: la barra se queda con el efecto de hover hasta que el mouse vuelve a entrar. Al salir se recrea cada
// barra (overflow oculto y devuelto en el mismo cuadro), que reinicia su estado de hover.
const SCROLLERS = ".main-view,.grouped-browser__scroll,.grouped-browser__list,.styled-select__list,.cinema__preset-list,.side-panel__lyrics,.settings-window-view,.edit-track-dialog,.lyrics-sync__lyrics";

export function installScrollbarHoverFix() {
  // Solo Linux: en Windows el navegador interno sí se entera, y recrear las barras sobraría.
  if (!/linux/i.test(navigator.userAgent)) return;
  // Apagado de fábrica (dic-2026): alternar `overflow` en las listas grandes al salir el mouse obliga a re-maquetar la
  // tabla justo cuando la ventana pasa a segundo plano, y coincide con los informes de «la lista queda invisible
  // después de tapar la ventana» y «la ventana parece recargarse al volver el mouse». Es una sospecha, no un hecho
  // comprobado. El costo de apagarlo: la barra puede quedar con el aspecto de «mouse encima» hasta que el mouse vuelve.
  // Para probarlo encendido: localStorage["sonora:scrollbarFix"] = "1".
  if (localStorage.getItem("sonora:scrollbarFix") !== "1") return;
  document.documentElement.addEventListener("mouseleave", (e) => {
    if (e.buttons !== 0) return; // arrastrando una barra: no se toca
    document.querySelectorAll<HTMLElement>(SCROLLERS).forEach((el) => {
      if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) return;
      const prev = el.style.overflow;
      const top = el.scrollTop;
      el.style.overflow = "hidden";
      void el.offsetHeight;
      el.style.overflow = prev;
      el.scrollTop = top;
    });
  });
}
