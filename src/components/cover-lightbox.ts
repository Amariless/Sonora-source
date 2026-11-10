import { icon } from "../lib/icons";
import { speedFactor } from "../lib/motion";
import { coverLargeSrc } from "../lib/cover-src";

let openEl: HTMLDivElement | null = null;
let sourceEl: HTMLElement | null = null;
let closing = false;

// Animación WAAPI de UNA sola propiedad (`transform`): la hace el compositor con la capa ya dibujada a su tamaño
// final (no se vuelve a pintar en el camino). Antes eran dos animaciones (translate + scale con un rebote) sobre una
// imagen con una sombra enorme: la sombra tan difusa dejaba bandas/rayas negras al agrandarse y el rebote se sentía a tirones.
// Curva repartida: la anterior (0.22, 0.9, 0.28, 1) hacía el 17 % del recorrido en el PRIMER cuadro y el 90 % en 150 ms
// (un salto) y dejaba el resto arrastrándose 250 ms. Esta mueve como máximo ~9 % por cuadro.
const EASE_OPEN = "cubic-bezier(0.32, 0.08, 0.24, 1)";
const EASE_CLOSE = "cubic-bezier(0.4, 0, 0.2, 1)";

function fadeEl(el: Element, from: number, to: number, ms: number, delay = 0, easing = "ease-out") {
  return el.animate([{ opacity: from }, { opacity: to }], { duration: ms, delay, easing, fill: "both" });
}
function flight(img: HTMLElement, dx: number, dy: number, s: number, opening: boolean, k: number) {
  const ms = (opening ? 480 : 340) * k;
  const away = `translate(${dx}px, ${dy}px) scale(${s})`;
  return img.animate(opening ? [{ transform: away }, { transform: "none" }] : [{ transform: "none" }, { transform: away }], {
    duration: ms,
    easing: opening ? EASE_OPEN : EASE_CLOSE,
    fill: "both",
  });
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
  img.style.transformOrigin = "0 0";
  const done = flip
    ? flight(img, flip.dx, flip.dy, flip.s, false, k)
    : img.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.94)" }], { duration: 220 * k, easing: "ease-out", fill: "both" });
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
  img.style.transformOrigin = "0 0";
  // La versión grande (hasta 1024 px) se pide antes del vuelo y se espera un instante a que esté decodificada: así la
  // imagen sale ya nítida y no hay que cambiarla a mitad del viaje. Si tarda, vuela con la que ya se ve en pantalla.
  const big = new Image();
  big.src = coverLargeSrc(coverSrc);
  // Si la imagen que ya está en pantalla es grande (panel lateral) no hace falta esperar nada.
  const alreadyBig = ((sourceEl as HTMLImageElement | null)?.naturalWidth ?? 0) >= 700;
  const bigReady = alreadyBig
    ? Promise.resolve(false)
    : Promise.race([big.decode().then(() => true, () => false), new Promise<boolean>((r) => window.setTimeout(() => r(false), 90))]);
  const fly = async () => {
    if (!openEl || closing) return;
    if (await bigReady) img.src = big.src;
    if (!openEl || closing) return;
    const flip = sourceEl ? flipTo(img, sourceEl) : null;
    if (flip && sourceEl) {
      sourceEl.style.visibility = "hidden";
      void flight(img, flip.dx, flip.dy, flip.s, true, k).finished.then(() => img.getAnimations().forEach((a) => a.cancel()), () => {});
    } else {
      img.animate([{ opacity: 0, transform: "scale(0.94)" }, { opacity: 1, transform: "none" }], { duration: 300 * k, easing: EASE_OPEN });
    }
    // La grande llegó tarde: se cambia al terminar el vuelo.
    void bigReady.then((ok) => {
      if (!ok && !alreadyBig) void big.decode().then(() => openEl && !closing && img.isConnected && (img.src = big.src), () => {});
    });
  };
  // La imagen ya suele estar en caché; si no, se espera a que tenga tamaño.
  if (img.complete && img.naturalWidth > 0) void fly();
  else img.decode().then(() => void fly(), () => void fly());
}
