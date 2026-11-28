// WebKitGTK no avisa a las barras de desplazamiento a medida (::-webkit-scrollbar) de que el mouse salió de la
// ventana: la barra se queda con el efecto de hover hasta que el mouse vuelve a entrar. Al salir se recrea cada
// barra (overflow oculto y devuelto en el mismo cuadro), que reinicia su estado de hover.
const SCROLLERS = ".main-view,.grouped-browser__scroll,.grouped-browser__list,.styled-select__list,.cinema__preset-list,.side-panel__lyrics,.settings-window-view,.edit-track-dialog,.lyrics-sync__lyrics";

export function installScrollbarHoverFix() {
  // Solo Linux: en Windows el navegador interno sí se entera, y recrear las barras sobraría.
  if (!/linux/i.test(navigator.userAgent)) return;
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
