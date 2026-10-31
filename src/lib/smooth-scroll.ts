// Desplazamiento con inercia para la rueda del mouse. En Linux (WebKitGTK) la rueda mueve la
// lista de a saltos de ~50 px y el ajuste nativo de "scroll suave" no cambia nada, así que se
// anima aquí: cada muesca de la rueda mueve un objetivo y el desplazamiento lo alcanza con una
// curva suave. El trackpad (muchos eventos chicos) se deja al sistema. Si la preferencia está
// apagada, o no es Linux (WebView2 ya desplaza suave), no se toca nada.

const KEY = "sonora:appearance:smoothScroll";
const isLinux = /linux/i.test(navigator.userAgent);

export const smoothScrollWanted = () => isLinux && localStorage.getItem(KEY) !== "false";

interface Anim {
  target: number;
  last: number;
  raf: number;
}
const anims = new WeakMap<HTMLElement, Anim>();

function scrollerFor(node: EventTarget | null, dy: number): HTMLElement | null {
  let el = node instanceof HTMLElement ? node : node instanceof Element ? (node as unknown as HTMLElement) : null;
  while (el && el !== document.documentElement) {
    const oy = getComputedStyle(el).overflowY;
    if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 1) {
      const max = el.scrollHeight - el.clientHeight;
      if ((dy < 0 && el.scrollTop > 0) || (dy > 0 && el.scrollTop < max - 1)) return el;
    }
    el = el.parentElement;
  }
  return null;
}

function step(el: HTMLElement, a: Anim, now: number) {
  const dt = Math.min(64, now - a.last);
  a.last = now;
  const diff = a.target - el.scrollTop;
  if (Math.abs(diff) < 0.6) {
    el.scrollTop = a.target;
    a.raf = 0;
    return;
  }
  // Constante de tiempo ~85 ms: arranca rápido y frena suave.
  el.scrollTop += diff * (1 - Math.exp(-dt / 85));
  a.raf = requestAnimationFrame((t) => step(el, a, t));
}

export function installSmoothScroll() {
  document.addEventListener(
    "wheel",
    (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || !smoothScrollWanted()) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const dy = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * window.innerHeight : e.deltaY;
      // Una muesca de rueda llega como un paso grande; el trackpad como muchos chicos.
      if (Math.abs(dy) < 24) return;
      if ((e.target as Element | null)?.closest?.("textarea, select, input[type=number]")) return;
      const el = scrollerFor(e.target, dy);
      if (!el) return;
      e.preventDefault();
      let a = anims.get(el);
      if (!a) anims.set(el, (a = { target: el.scrollTop, last: 0, raf: 0 }));
      if (!a.raf) a.target = el.scrollTop;
      a.target = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, a.target + dy));
      if (!a.raf) {
        a.last = performance.now();
        a.raf = requestAnimationFrame((t) => step(el, a!, t));
      }
    },
    { passive: false }
  );
}

// ── Desplazamiento programado (la letra que sigue a la canción) ──
// `scrollTo({behavior:"smooth"})` en WebKitGTK sin desplazamiento suave nativo salta de golpe, y
// cada línea nueva reiniciaba el anterior. Aquí una curva propia, cancelable.
const glides = new WeakMap<HTMLElement, number>();

export function cancelGlide(el: HTMLElement) {
  const id = glides.get(el);
  if (id) cancelAnimationFrame(id);
  glides.delete(el);
}

export function glideScrollTo(el: HTMLElement, top: number, ms = 520) {
  cancelGlide(el);
  const from = el.scrollTop;
  const to = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, top));
  if (Math.abs(to - from) < 1 || ms <= 0) {
    el.scrollTop = to;
    return;
  }
  const t0 = performance.now();
  const tick = (now: number) => {
    const p = Math.min(1, (now - t0) / ms);
    // easeInOutCubic: arranca y frena suave, sin tirón.
    const e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    el.scrollTop = from + (to - from) * e;
    if (p < 1) glides.set(el, requestAnimationFrame(tick));
    else glides.delete(el);
  };
  glides.set(el, requestAnimationFrame(tick));
}
