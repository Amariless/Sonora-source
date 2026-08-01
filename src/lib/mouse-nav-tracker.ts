// Punto 1 (ronda H, continuación): Chromium/WebView2 muestra el anillo de
// foco de `:focus-visible` no solo con Tab, sino también en un clic de
// mouse si se mantiene apretado Shift/Ctrl/Alt al hacer clic — su
// heurística interna trata esas combinaciones como "posible navegación de
// teclado". Eso hacía que cualquier botón de la app se marcara con el
// recuadro de acento con solo Shift+clic, sin que el usuario haya tocado
// el teclado para navegar. En vez de confiar en esa heurística, se lleva
// la cuenta a mano: cualquier mousedown (con o sin modificador) apaga el
// anillo; solo Tab lo vuelve a prender. Mismo patrón que usan los
// polyfills de :focus-visible.
export function setupMouseNavTracker() {
  document.body.classList.add("using-mouse");
  window.addEventListener(
    "mousedown",
    () => document.body.classList.add("using-mouse"),
    { capture: true }
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Tab") document.body.classList.remove("using-mouse");
    },
    { capture: true }
  );
}
