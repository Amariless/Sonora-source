// Comportamiento común de TODAS las barras de búsqueda de las vistas (`.search-bar`): botón para borrar,
// Esc para vaciar, y el evento que usan los carteles de "sin resultados" (`sonora:clear-search`).
// Se instala una sola vez, con eventos delegados: las vistas reconstruyen su HTML cada vez.

function inputOf(bar: Element | null): HTMLInputElement | null {
  return bar?.querySelector<HTMLInputElement>("input") ?? null;
}

function sync(input: HTMLInputElement) {
  input.closest(".search-bar")?.classList.toggle("has-value", input.value.length > 0);
}

function clear(input: HTMLInputElement) {
  if (!input.value) return;
  input.value = "";
  // Las vistas escuchan "input" (con su pausa de 200 ms): igual que si se hubiera borrado a mano.
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
}

export function installSearchBarBehavior() {
  document.addEventListener("input", (e) => {
    const t = e.target;
    if (t instanceof HTMLInputElement && t.closest(".search-bar")) sync(t);
  });
  document.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest(".search-bar__clear");
    if (!btn) return;
    e.stopPropagation();
    const input = inputOf(btn.closest(".search-bar"));
    if (input) clear(input);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const t = e.target;
    if (t instanceof HTMLInputElement && t.closest(".search-bar") && t.value) {
      e.preventDefault();
      e.stopPropagation();
      clear(t);
    } else if (t instanceof HTMLInputElement && t.closest(".view-head--detail:not(.is-unselected) .search-bar")) {
      // Vacío y Esc: el buscador de una portada se vuelve a recoger.
      t.blur();
    }
  });
  window.addEventListener("sonora:clear-search", () => {
    const input = document.querySelector<HTMLInputElement>(".main-view .search-bar input");
    if (input) clear(input);
  });
}
