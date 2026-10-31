import { animate } from "motion";
import { icon } from "../lib/icons";
import { speedFactor } from "../lib/motion";
import { coverLargeSrc } from "../lib/cover-src";

let openEl: HTMLDivElement | null = null;
let sourceEl: HTMLElement | null = null;
let closing = false;

const EASE = [0.2, 0.8, 0.2, 1] as const;

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") close();
}

/** Desplazamiento y escala que llevan la imagen grande hasta la miniatura. */
function flipTo(img: HTMLElement, source: HTMLElement) {
  const a = img.getBoundingClientRect();
  const b = source.getBoundingClientRect();
  if (a.width === 0 || b.width === 0) return null;
  return { dx: b.left - a.left, dy: b.top - a.top, s: b.width / a.width };
}

function finishClose(el: HTMLDivElement) {
  if (sourceEl) sourceEl.style.removeProperty("visibility");
  sourceEl = null;
  el.remove();
  if (openEl === el) openEl = null;
  closing = false;
}

function close() {
  const el = openEl;
  if (!el || closing) return;
  closing = true;
  document.removeEventListener("keydown", onKeydown);
  const k = speedFactor();
  const img = el.querySelector<HTMLImageElement>(".cover-lightbox__img");
  const backdrop = el.querySelector<HTMLElement>(".cover-lightbox__backdrop");
  const closeBtn = el.querySelector<HTMLElement>(".cover-lightbox__close");
  if (k === 0 || !img) {
    finishClose(el);
    return;
  }
  const src = sourceEl && sourceEl.isConnected ? sourceEl : null;
  const flip = src ? flipTo(img, src) : null;
  if (backdrop) animate(backdrop, { opacity: [1, 0] }, { duration: 0.3 * k, ease: "easeOut" });
  if (closeBtn) animate(closeBtn, { opacity: [1, 0] }, { duration: 0.15 * k });
  const flight = flip
    ? animate(img, { x: [0, flip.dx], y: [0, flip.dy], scale: [1, flip.s] }, { duration: 0.38 * k, ease: EASE })
    : animate(img, { opacity: [1, 0], scale: [1, 0.94] }, { duration: 0.24 * k, ease: "easeOut" });
  void flight.finished.then(() => finishClose(el));
}

/// Abre la portada en grande, centrada sobre el resto de la UI (punto 2).
/// Si se pasa el elemento de la miniatura, la portada "viaja" desde ahí hasta
/// el centro (y vuelve al cerrar). No hace nada si no hay portada (src vacío).
export function openCoverLightbox(coverSrc: string, source?: HTMLElement | null) {
  if (!coverSrc) return;
  if (openEl) finishClose(openEl);

  openEl = document.createElement("div");
  openEl.className = "cover-lightbox";
  openEl.innerHTML = `
    <div class="cover-lightbox__backdrop"></div>
    <button class="cover-lightbox__close" title="Cerrar (Esc)">${icon("x", 18)}</button>
    <img class="cover-lightbox__img" src="${coverSrc}" alt="" />
  `;
  openEl.addEventListener("click", (e) => {
    // Cerrar al hacer clic en cualquier lado que no sea la imagen misma.
    const t = e.target as HTMLElement;
    if (t === openEl || t.classList.contains("cover-lightbox__backdrop") || t.closest(".cover-lightbox__close")) close();
  });
  document.addEventListener("keydown", onKeydown);
  document.body.appendChild(openEl);
  // Hallazgo 10 (auditoría): foco inicial en el botón de cerrar al montar.
  openEl.querySelector<HTMLButtonElement>(".cover-lightbox__close")!.focus();

  const k = speedFactor();
  const img = openEl.querySelector<HTMLImageElement>(".cover-lightbox__img")!;
  sourceEl = source && source.isConnected ? source : null;
  if (k === 0) return;
  animate(openEl.querySelector(".cover-lightbox__backdrop")!, { opacity: [0, 1] }, { duration: 0.3 * k, ease: "easeOut" });
  animate(openEl.querySelector(".cover-lightbox__close")!, { opacity: [0, 1] }, { duration: 0.25 * k, delay: 0.2 * k });
  img.style.transformOrigin = "top left";
  // La imagen que ya se ve en pantalla arranca el vuelo sin esperar; la versión
  // grande se carga aparte y la reemplaza cuando está decodificada.
  const big = new Image();
  big.src = coverLargeSrc(coverSrc);
  void big.decode().then(
    () => {
      if (openEl && img.isConnected && !closing) img.src = big.src;
    },
    () => {}
  );
  const fly = () => {
    if (!openEl || closing) return;
    const flip = sourceEl ? flipTo(img, sourceEl) : null;
    if (flip && sourceEl) {
      sourceEl.style.visibility = "hidden";
      const a = animate(img, { x: [flip.dx, 0], y: [flip.dy, 0], scale: [flip.s, 1] }, { duration: 0.42 * k, ease: EASE });
      void a.finished.then(() => {
        img.style.removeProperty("transform");
      });
    } else {
      animate(img, { opacity: [0, 1], scale: [0.94, 1] }, { duration: 0.3 * k, ease: EASE });
    }
  };
  // La imagen ya suele estar en caché; si no, se espera a que tenga tamaño.
  if (img.complete && img.naturalWidth > 0) fly();
  else img.decode().then(fly, fly);
}
