import { speedFactor } from "./motion";

// Esqueleto de la tabla de canciones: filas de relleno que laten mientras llegan los datos. Vive dentro de
// `#track-table-container` desde que se arma la vista (así nunca queda un hueco vacío) y la tabla lo funde
// al dibujar sus primeras filas.

const COLS = [38, 22, 22, 7];

export function tableSkeletonHtml(rows = 14): string {
  const row = (i: number) =>
    `<div class="table-skeleton__row" style="--i:${i}">${COLS.map(
      (w, c) => `<i style="width:${Math.max(18, w - ((i * 7 + c * 5) % 14))}%"></i>`,
    ).join("")}</div>`;
  return `<div class="table-skeleton" aria-hidden="true">${Array.from({ length: rows }, (_, i) => row(i)).join("")}</div>`;
}

/** La tabla ya tiene filas: el esqueleto se desvanece por encima (sin empujar nada) y sale. */
export function dropTableSkeleton(container: HTMLElement) {
  const sk = container.querySelector<HTMLElement>(":scope > .table-skeleton");
  if (!sk) return;
  const k = speedFactor();
  if (k === 0) {
    sk.remove();
    return;
  }
  sk.classList.add("is-leaving");
  const a = sk.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180 * k, easing: "ease-out" });
  a.onfinish = a.oncancel = () => sk.remove();
}
