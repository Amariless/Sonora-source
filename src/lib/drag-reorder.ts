// Punto 2 (ronda H, continuación): compartido entre Configuración (botones
// de la barra de reproducción, "ver por", auto-playlists) y el menú "⋮" de
// columnas por vista.
//
// Usa eventos de puntero (no drag & drop nativo de HTML5): moviendo el propio
// nodo arrastrado dentro del DOM en pleno gesto de drag nativo se cancela esa
// misma operación en el webview, así que el control es enteramente nuestro.
//
// Cómo se siente:
//  - un clic corto en la fila no la arrastra: hace falta mover unos píxeles;
//  - la fila agarrada se levanta (sombra y un poco más grande) y sigue al
//    puntero; las demás se corren con una animación corta cuando el CENTRO de
//    la fila agarrada pasa la mitad de una vecina;
//  - si la lista tiene scroll, se desplaza sola cuando el puntero se acerca
//    al borde;
//  - al soltar, la fila se asienta en su lugar con una animación (no salta).
const START_THRESHOLD_PX = 4;
const EDGE_PX = 34;
const SLIDE = "transform 0.18s cubic-bezier(0.2, 0.8, 0.2, 1)";

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

export function wireDragReorder<K extends string>(listEl: HTMLElement, order: K[], onReorder: (newOrder: K[]) => void) {
  void order;
  const allRows = () => Array.from(listEl.querySelectorAll<HTMLElement>("[data-drag-key]"));

  function slideIntoPlace(row: HTMLElement, prevTop: number) {
    const dy = prevTop - row.getBoundingClientRect().top;
    if (!dy) return;
    row.style.transition = "none";
    row.style.transform = `translateY(${dy}px)`;
    row.getBoundingClientRect(); // fija el punto de partida
    row.style.transition = SLIDE;
    row.style.transform = "";
  }

  allRows().forEach((row) => {
    row.style.touchAction = "none";
    row.addEventListener("pointerdown", (e) => {
      // Un clic en el checkbox o cualquier control propio de la fila no
      // debe arrancar un arrastre.
      if ((e.target as HTMLElement).closest("input, button, select, textarea")) return;
      if (e.button !== 0) return;
      e.preventDefault();

      const startY = e.clientY;
      const grab = e.clientY - row.getBoundingClientRect().top; // dónde de la fila se agarró
      let pointerY = e.clientY;
      let dragging = false;
      let raf = 0;
      const scroller = scrollParent(row);

      // Mide dónde estaría la fila sin el desplazamiento y la deja siguiendo al puntero.
      const follow = () => {
        row.style.transform = "none";
        const layoutTop = row.getBoundingClientRect().top;
        const offset = pointerY - grab - layoutTop;
        row.style.transform = `translateY(${offset}px)`;
        return { layoutTop, offset };
      };

      const reorderIfCrossed = () => {
        let moved = true;
        while (moved) {
          moved = false;
          const { layoutTop, offset } = follow();
          const h = row.offsetHeight;
          const center = layoutTop + offset + h / 2;
          const siblings = allRows();
          const idx = siblings.indexOf(row);
          const mid = (n: HTMLElement) => layoutTop + (n.offsetTop - row.offsetTop) + n.offsetHeight / 2;
          const prev = siblings[idx - 1];
          const next = siblings[idx + 1];
          if (prev && center < mid(prev)) {
            const before = prev.getBoundingClientRect().top;
            listEl.insertBefore(row, prev);
            slideIntoPlace(prev, before);
            moved = true;
          } else if (next && center > mid(next)) {
            const before = next.getBoundingClientRect().top;
            next.after(row);
            slideIntoPlace(next, before);
            moved = true;
          }
        }
        follow();
      };

      const autoScroll = () => {
        if (!dragging) return;
        if (scroller) {
          const r = scroller.getBoundingClientRect();
          let speed = 0;
          if (pointerY < r.top + EDGE_PX) speed = -Math.ceil((r.top + EDGE_PX - pointerY) / 3);
          else if (pointerY > r.bottom - EDGE_PX) speed = Math.ceil((pointerY - (r.bottom - EDGE_PX)) / 3);
          if (speed) {
            scroller.scrollTop += speed;
            reorderIfCrossed();
          }
        }
        raf = requestAnimationFrame(autoScroll);
      };

      const begin = () => {
        dragging = true;
        row.classList.add("drag-reorder-row--dragging");
        document.body.classList.add("is-reordering");
        row.style.position = "relative";
        row.style.zIndex = "5";
        row.style.transition = "none";
        raf = requestAnimationFrame(autoScroll);
      };

      // Los listeners van en `window`, no en la propia fila: `setPointerCapture`
      // sobre la fila se invalida en cuanto la reordenamos dentro del DOM.
      const onMove = (ev: PointerEvent) => {
        pointerY = ev.clientY;
        if (!dragging) {
          if (Math.abs(pointerY - startY) < START_THRESHOLD_PX) return;
          begin();
        }
        reorderIfCrossed();
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        cancelAnimationFrame(raf);
        if (!dragging) return;
        document.body.classList.remove("is-reordering");
        // Se asienta en su lugar: del punto donde se soltó a su casilla. El
        // aviso del nuevo orden va después, para que quien reconstruya la lista
        // no se lleve puesta esta animación.
        follow();
        row.style.transition = "none";
        row.getBoundingClientRect();
        row.style.transition = SLIDE;
        row.style.transform = "";
        row.classList.remove("drag-reorder-row--dragging");
        window.setTimeout(() => {
          row.style.position = "";
          row.style.zIndex = "";
          row.style.transition = "";
          onReorder(allRows().map((r) => r.dataset.dragKey as K));
        }, 190);
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  });
}
