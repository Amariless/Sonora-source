// Las funciones del navegador que usa el motor, guardadas antes de abrir ninguna skin. Los guiones de una skin son
// globales y algunas definen las suyas con estos nombres (su JScript no tenía `setTimeout`, lo imitaban): sin esto
// el motor se quedaba sin relojes y sus cajones no se movían.
export const setTimeout = window.setTimeout.bind(window);
export const clearTimeout = window.clearTimeout.bind(window);
export const setInterval = window.setInterval.bind(window);
export const clearInterval = window.clearInterval.bind(window);
const frame = window.requestAnimationFrame.bind(window);
/** Cuadros retenidos mientras se arrastra la ventana (`null`: corren como siempre). */
let held: FrameRequestCallback[] | null = null;
export const requestAnimationFrame = (callback: FrameRequestCallback) => (held ? (held.push(callback), 0) : frame(callback));
export function holdFrames(on: boolean) {
  if (on) held ??= [];
  else {
    const waiting = held;
    held = null;
    waiting?.forEach(frame);
  }
}
export const queueMicrotask = window.queueMicrotask.bind(window);
export const performance = window.performance;
