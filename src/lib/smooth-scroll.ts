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
  /** Posición con decimales: `scrollTop` guarda enteros y releerlo tiraba los avances de menos de un píxel. */
  x: number;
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

/** Alguien más movió la lista (barra de desplazamiento, teclado, la propia app). */
const movedElsewhere = (el: HTMLElement, a: Anim) => Math.abs(el.scrollTop - a.x) > 1.5;

function step(el: HTMLElement, a: Anim, now: number) {
  const dt = Math.min(64, now - a.last);
  a.last = now;
  // Se suelta: si no, la rueda "tiraba" la lista de vuelta a su objetivo (un rebote).
  if (movedElsewhere(el, a)) {
    a.raf = 0;
    return;
  }
  const diff = a.target - a.x;
  if (Math.abs(diff) < 0.6) {
    el.scrollTop = a.target;
    a.raf = 0;
    return;
  }
  // Constante de tiempo ~85 ms: arranca rápido y frena suave.
  a.x += diff * (1 - Math.exp(-dt / 85));
  el.scrollTop = a.x;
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
      if (!a) anims.set(el, (a = { target: el.scrollTop, x: el.scrollTop, last: 0, raf: 0 }));
      if (!a.raf || movedElsewhere(el, a)) a.target = a.x = el.scrollTop;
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
// `scrollTo({behavior:"smooth"})` en WebKitGTK sin desplazamiento suave nativo salta de golpe, y las
// transiciones CSS de `transform` se reinician (con su arranque lento) cada vez que cambia el objetivo a mitad
// de camino. Aquí un resorte críticamente amortiguado: el objetivo puede cambiar en cualquier momento sin que
// el movimiento se detenga ni arranque de cero, y un cuadro largo no hace saltar la letra (el paso se limita:
// se atrasa un poco y sigue, en vez de teletransportarse).
export interface Follower {
  /** Lleva el valor hacia `target` con el resorte (la primera vez salta directo). */
  to(target: number): void;
  /** Pone el valor ya, sin animar. */
  jump(value: number): void;
  stop(): void;
}

const OMEGA = 9.5; // rad/s: se asienta en ~0,5 s sin pasarse
const MAX_STEP_S = 0.032;
// Tope de una animación: pase lo que pase (contenido que se acorta, redondeos del navegador) el bucle termina.
const MAX_GLIDE_MS = 2500;

export function createFollower(apply: (value: number) => void, read?: () => number): Follower {
  let x = 0;
  let v = 0;
  let target = 0;
  let raf = 0;
  let last = 0;
  let started = false;
  let deadline = 0;
  const tick = (now: number) => {
    raf = 0;
    const dt = Math.min(MAX_STEP_S, Math.max(0.001, (now - last) / 1000));
    last = now;
    // Solo se vuelve a leer si alguien movió el valor desde fuera (el usuario movió el scroll). `scrollTop` guarda
    // enteros: releerlo siempre tiraba los avances de menos de un píxel y el bucle no terminaba nunca.
    if (read) {
      const real = read();
      if (Math.abs(real - x) > 1.5) x = real;
    }
    v += (OMEGA * OMEGA * (target - x) - 2 * OMEGA * v) * dt;
    x += v * dt;
    if ((Math.abs(target - x) < 0.15 && Math.abs(v) < 2) || now > deadline) {
      x = target;
      v = 0;
      apply(x);
      return;
    }
    apply(x);
    raf = requestAnimationFrame(tick);
  };
  return {
    to(t) {
      target = t;
      deadline = performance.now() + MAX_GLIDE_MS;
      if (!started) {
        started = true;
        x = t;
        v = 0;
        apply(x);
        return;
      }
      if (!raf) {
        last = performance.now();
        if (read) x = read();
        raf = requestAnimationFrame(tick);
      }
    },
    jump(value) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      started = true;
      x = target = value;
      v = 0;
      apply(x);
    },
    stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      v = 0;
    },
  };
}

const scrollFollowers = new WeakMap<HTMLElement, Follower>();
const translateFollowers = new WeakMap<HTMLElement, Follower>();

export function cancelGlide(el: HTMLElement) {
  scrollFollowers.get(el)?.stop();
}

/** Desplaza `el` hasta `top` con el resorte (ver arriba). `ms <= 0` = de golpe. */
export function glideScrollTo(el: HTMLElement, top: number, ms = 520) {
  const to = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, top));
  let f = scrollFollowers.get(el);
  if (!f) {
    f = createFollower((value) => (el.scrollTop = value), () => el.scrollTop);
    scrollFollowers.set(el, f);
  }
  if (ms <= 0 || Math.abs(to - el.scrollTop) < 1) f.jump(to);
  else f.to(to);
}

/** Mueve un carril de letra (`translateY`) hacia `y` con el resorte; `instant` lo coloca sin animar. */
export function followTranslateY(el: HTMLElement, y: number, instant = false) {
  let f = translateFollowers.get(el);
  if (!f) {
    f = createFollower((value) => (el.style.transform = `translate3d(0, ${value}px, 0)`));
    translateFollowers.set(el, f);
  }
  if (instant) f.jump(y);
  else f.to(y);
}
