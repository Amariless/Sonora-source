// Punto 2 (ronda H, continuación): compartido entre Configuración (botones
// de la barra de reproducción, "ver por", auto-playlists) y el nuevo menú
// "⋮" de columnas por vista — antes vivía solo adentro de settings.ts.
//
// Usa eventos de puntero (no drag & drop nativo de HTML5): moviendo el
// propio nodo arrastrado dentro del DOM en pleno gesto de drag nativo
// cancela esa misma operación en el webview (Chromium/WebView2 lo trata
// como si el origen del drag hubiera desaparecido), así que el reordenado
// físico dejaba de funcionar apenas soltabas. Con pointer events el control
// es enteramente nuestro: la fila sigue al cursor con un transform, y el
// resto de las filas se empujan de verdad (con una animación corta) cuando
// el cursor cruza la mitad de una fila vecina.
export function wireDragReorder<K extends string>(listEl: HTMLElement, order: K[], onReorder: (newOrder: K[]) => void) {
  const allRows = () => Array.from(listEl.querySelectorAll<HTMLElement>("[data-drag-key]"));

  function slideIntoPlace(row: HTMLElement, prevRect: DOMRect) {
    const next = row.getBoundingClientRect();
    const dy = prevRect.top - next.top;
    if (!dy) return;
    row.style.transition = "none";
    row.style.transform = `translateY(${dy}px)`;
    requestAnimationFrame(() => {
      row.style.transition = "transform 0.15s ease";
      row.style.transform = "";
    });
  }

  allRows().forEach((row) => {
    row.addEventListener("pointerdown", (e) => {
      // Un clic en el checkbox o cualquier control propio de la fila no
      // debe arrancar un arrastre.
      if ((e.target as HTMLElement).closest("input, button, select, textarea")) return;
      e.preventDefault();
      row.classList.add("drag-reorder-row--dragging");
      row.style.position = "relative";
      row.style.zIndex = "5";
      row.style.transition = "none";

      let anchorY = e.clientY; // punto de referencia: a qué clientY corresponde offset 0
      let offset = 0;

      // Punto 6 (segunda ronda): los listeners van en `window`, no en la
      // propia fila — `setPointerCapture` sobre la fila se invalida en
      // cuanto la reordenamos dentro del DOM (`insertBefore`/`after`), y sin
      // captura el pointerup podía terminar en otro elemento y no llegar
      // nunca acá, dejando el arrastre "pegado" a mitad de camino.
      const onMove = (ev: PointerEvent) => {
        offset = ev.clientY - anchorY;
        row.style.transform = `translateY(${offset}px)`;

        // En un solo evento de movimiento (arrastre rápido, o el salto que
        // hace un test automatizado) el cursor puede haber cruzado más de
        // una fila vecina — por eso esto es un bucle y no un solo chequeo,
        // para que el reordenado alcance a la posición real del cursor de
        // una, sin ir quedando rezagado.
        let moved = true;
        while (moved) {
          moved = false;
          const siblings = allRows();
          const idx = siblings.indexOf(row);
          const prevSibling = siblings[idx - 1];
          const nextSibling = siblings[idx + 1];
          let swapTarget: HTMLElement | null = null;
          let insertBefore = false;
          if (prevSibling) {
            const r = prevSibling.getBoundingClientRect();
            if (ev.clientY < r.top + r.height / 2) {
              swapTarget = prevSibling;
              insertBefore = true;
            }
          }
          if (!swapTarget && nextSibling) {
            const r = nextSibling.getBoundingClientRect();
            if (ev.clientY > r.top + r.height / 2) {
              swapTarget = nextSibling;
              insertBefore = false;
            }
          }
          if (!swapTarget) continue;

          const otherPrevRect = swapTarget.getBoundingClientRect();
          const visualTopBefore = row.getBoundingClientRect().top; // posición visual actual, con el transform ya puesto
          if (insertBefore) listEl.insertBefore(row, swapTarget);
          else swapTarget.after(row);
          slideIntoPlace(swapTarget, otherPrevRect);

          // La fila arrastrada cambió de posición de layout al reordenarse
          // — recalculamos el offset para que siga apareciendo exactamente
          // donde estaba en pantalla un instante atrás (sin salto), y el
          // arrastre continúe siguiendo al cursor con la misma suavidad.
          row.style.transform = "none";
          const newLayoutTop = row.getBoundingClientRect().top;
          offset = visualTopBefore - newLayoutTop;
          anchorY = ev.clientY - offset;
          row.style.transform = `translateY(${offset}px)`;
          moved = true;
        }
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        row.classList.remove("drag-reorder-row--dragging");
        row.style.position = "";
        row.style.zIndex = "";
        row.style.transition = "";
        row.style.transform = "";
        onReorder(allRows().map((r) => r.dataset.dragKey as K));
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });
  });
}
