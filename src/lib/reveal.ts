// Opciones que dependen de otra: en vez de aparecer y desaparecer de golpe, se despliegan y se recogen.
// Cualquier ajuste secundario (algo que solo tiene sentido con otro encendido) pasa por `reveal`.
import { speedFactor } from "./motion";

const running = new WeakMap<HTMLElement, Animation>();

/**
 * Muestra u oculta `el`. `display` es el valor que necesita al mostrarse si nació oculto
 * (si nació visible se recuerda solo). Sin animación si todavía no está en pantalla.
 */
export function reveal(el: HTMLElement, show: boolean, display = "") {
  if (!el.dataset.revealDisplay && el.style.display && el.style.display !== "none") el.dataset.revealDisplay = el.style.display;
  if (display) el.dataset.revealDisplay = display;
  const shownNow = el.dataset.reveal ? el.dataset.reveal === "in" : !el.hidden && el.style.display !== "none";
  el.dataset.reveal = show ? "in" : "out";

  const appear = () => {
    el.hidden = false;
    el.style.display = el.dataset.revealDisplay ?? "";
  };
  const vanish = () => {
    el.style.display = "none";
  };

  const factor = speedFactor();
  const visibleParent = !!el.parentElement && el.parentElement.offsetParent !== null;
  if (show === shownNow || factor === 0 || !el.isConnected || !visibleParent) {
    running.get(el)?.cancel();
    running.delete(el);
    el.style.removeProperty("overflow");
    if (show) appear();
    else vanish();
    return;
  }

  // Si se cambia de idea a mitad de camino, se parte de donde va.
  const previous = running.get(el);
  const midHeight = previous ? el.getBoundingClientRect().height : null;
  previous?.cancel();

  appear();
  const style = getComputedStyle(el);
  const gap = parseFloat(getComputedStyle(el.parentElement!).rowGap) || 0;
  const open: Keyframe = {
    height: `${el.getBoundingClientRect().height}px`,
    opacity: 1,
    marginTop: style.marginTop,
    marginBottom: style.marginBottom,
    paddingTop: style.paddingTop,
    paddingBottom: style.paddingBottom,
    borderTopWidth: style.borderTopWidth,
    borderBottomWidth: style.borderBottomWidth,
  };
  // El margen negativo absorbe el hueco que dejan los contenedores con `gap`.
  const closed: Keyframe = {
    height: "0px",
    opacity: 0,
    marginTop: `${-gap}px`,
    marginBottom: "0px",
    paddingTop: "0px",
    paddingBottom: "0px",
    borderTopWidth: "0px",
    borderBottomWidth: "0px",
  };
  const from = midHeight === null ? (show ? closed : open) : { ...(show ? closed : open), height: `${midHeight}px` };
  el.style.overflow = "clip";
  const animation = el.animate([from, show ? open : closed], {
    duration: 240 * factor,
    easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  });
  running.set(el, animation);
  animation.onfinish = () => {
    running.delete(el);
    el.style.removeProperty("overflow");
    if (!show) vanish();
  };
}
