// Mientras se arrastra el borde de un panel (lateral, lista de "Ver por", menú) el ancho de la
// vista cambia en cada cuadro. Quien arrastra avisa aquí; la tabla de canciones no repartió
// sus columnas hasta que se suelta (en una tabla de ancho fijo las columnas en px se reparten
// solas en proporción) y así cada cuadro cuesta una sola distribución en vez de dos.

export function beginPanelResize() {
  if (document.body.classList.contains("is-panel-resizing")) return;
  document.body.classList.add("is-panel-resizing");
  window.dispatchEvent(new Event("sonora:panel-resize-start"));
}

export function endPanelResize() {
  if (!document.body.classList.contains("is-panel-resizing")) return;
  document.body.classList.remove("is-panel-resizing");
  window.dispatchEvent(new Event("sonora:panel-resize-end"));
}

export const isPanelResizing = () => document.body.classList.contains("is-panel-resizing");

/** Aplica `fn` a lo sumo una vez por cuadro (con el último valor recibido). */
export function perFrame<T>(fn: (v: T) => void): (v: T) => void {
  let pending = false;
  let last: T;
  return (v: T) => {
    last = v;
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      fn(last);
    });
  };
}
