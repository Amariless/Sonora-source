// Mientras el escritorio mueve la ventana conviene no entregar cuadros nuevos: con NVIDIA y sin sincronización
// explícita (ver `lib.rs`) cada uno puede frenar el movimiento, y las skins animadas arrastraban a tirones.

// Guardados al cargar: dentro de una skin .wmz sus guiones pueden pisar estos nombres.
const later = window.setTimeout.bind(window);
const cancel = window.clearTimeout.bind(window);
const clock = window.performance;

/**
 * Llama `hold(true)` al empezar a arrastrar y `hold(false)` con el primer gesto del puntero sobre `win`: mientras
 * el escritorio mueve la ventana no llega ninguno, y al soltar llega enseguida.
 */
export function whileDragging(win: Window, hold: (on: boolean) => void): void {
  const since = clock.now();
  const events = ["pointermove", "pointerdown", "pointerover"];
  const end = () => {
    events.forEach((type) => win.removeEventListener(type, gesture, true));
    cancel(cap);
    hold(false);
  };
  // Los primeros son del mismo clic, antes de que el escritorio tome el puntero.
  const gesture = () => clock.now() - since > 60 && end();
  events.forEach((type) => win.addEventListener(type, gesture, true));
  // Por si el gesto no llega: que no quede congelada.
  const cap = later(end, 30000);
  hold(true);
}

const holders = new WeakMap<Window, (on: boolean) => void>();

/** Retiene los `requestAnimationFrame` que pida `win` y los suelta al terminar. */
export function frameHolder(win: Window & typeof globalThis): (on: boolean) => void {
  // Uno por ventana: dos se guardarían uno al otro como el original y no soltaban nunca.
  const known = holders.get(win);
  if (known) return known;
  let release: (() => void) | null = null;
  const holder = (on: boolean) => {
    if (on === !!release) return;
    if (!on) return release!();
    const real = win.requestAnimationFrame;
    const held: FrameRequestCallback[] = [];
    win.requestAnimationFrame = (frame) => (held.push(frame), 0);
    release = () => {
      release = null;
      win.requestAnimationFrame = real;
      held.forEach((frame) => real.call(win, frame));
    };
  };
  holders.set(win, holder);
  return holder;
}
