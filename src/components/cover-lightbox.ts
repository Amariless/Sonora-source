import { icon } from "../lib/icons";
import { speedFactor } from "../lib/motion";
import { coverLargeSrc } from "../lib/cover-src";

let openEl: HTMLDivElement | null = null;
let sourceEl: HTMLElement | null = null;
let closing = false;

// Animaciones WAAPI (las hace el compositor, sin tocar el hilo de JS cuadro a cuadro). El desplazamiento y la
// escala usan curvas distintas: el vuelo sale rápido y se asienta con suavidad, y la escala lo alcanza con un
// leve rebote, así la trayectoria no es una línea recta a velocidad pareja.
const EASE_MOVE = "cubic-bezier(0.16, 1, 0.3, 1)";
const EASE_SCALE = "cubic-bezier(0.22, 1.18, 0.36, 1)";
const EASE_OUT = "cubic-bezier(0.4, 0, 0.2, 1)";

function fadeEl(el: Element, from: number, to: number, ms: number, delay = 0, easing = "ease-out") {
  return el.animate([{ opacity: from }, { opacity: to }], { duration: ms, delay, easing, fill: "both" });
}
function flight(img: HTMLElement, dx: number, dy: number, s: number, opening: boolean, k: number) {
  const ms = (opening ? 560 : 360) * k;
  const t0 = `${dx}px ${dy}px`;
  const keys = (a: string, b: string) => [{ translate: opening ? a : b }, { translate: opening ? b : a }];
  const move = img.animate(keys(t0, "0px 0px"), { duration: ms, easing: opening ? EASE_MOVE : EASE_OUT, fill: "both" });
  img.animate(
    [{ scale: opening ? String(s) : "1" }, { scale: opening ? "1" : String(s) }],
    { duration: ms, easing: opening ? EASE_SCALE : EASE_OUT, fill: "both" }
  );
  return move;
}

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
  if (backdrop) fadeEl(backdrop, 1, 0, 300 * k);
  if (closeBtn) fadeEl(closeBtn, 1, 0, 150 * k);
  img.style.transformOrigin = "top left";
  const done = flip
    ? flight(img, flip.dx, flip.dy, flip.s, false, k)
    : img.animate([{ opacity: 1, scale: "1" }, { opacity: 0, scale: "0.94" }], { duration: 240 * k, easing: "ease-out", fill: "both" });
  void done.finished.then(() => finishClose(el), () => finishClose(el));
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
  fadeEl(openEl.querySelector(".cover-lightbox__backdrop")!, 0, 1, 360 * k);
  fadeEl(openEl.querySelector(".cover-lightbox__close")!, 0, 1, 250 * k, 220 * k);
  img.style.transformOrigin = "top left";
  // La imagen que ya se ve en pantalla arranca el vuelo sin esperar; la versión grande se carga aparte y
  // la reemplaza cuando termina el vuelo (cambiarla a mitad del viaje repintaba la capa en pleno movimiento).
  const big = new Image();
  big.src = coverLargeSrc(coverSrc);
  let bigReady = false;
  let flying = true;
  const swapBig = () => {
    if (openEl && img.isConnected && !closing && bigReady && !flying) img.src = big.src;
  };
  void big.decode().then(
    () => {
      bigReady = true;
      swapBig();
    },
    () => {}
  );
  const landed = () => {
    flying = false;
    swapBig();
  };
  const fly = () => {
    if (!openEl || closing) return;
    const flip = sourceEl ? flipTo(img, sourceEl) : null;
    if (flip && sourceEl) {
      sourceEl.style.visibility = "hidden";
      void flight(img, flip.dx, flip.dy, flip.s, true, k).finished.then(() => {
        // `fill: both` mantiene el estado final; se limpia para no dejar estilos colgados.
        img.getAnimations().forEach((a) => a.cancel());
        landed();
      }, landed);
    } else {
      img.animate([{ opacity: 0, scale: "0.94" }, { opacity: 1, scale: "1" }], { duration: 320 * k, easing: EASE_MOVE, fill: "none" });
      window.setTimeout(landed, 320 * k);
    }
  };
  // La imagen ya suele estar en caché; si no, se espera a que tenga tamaño.
  if (img.complete && img.naturalWidth > 0) fly();
  else img.decode().then(fly, fly);
}
