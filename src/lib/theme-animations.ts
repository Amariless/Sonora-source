import { store } from "./store";

// Las animaciones sin fin de los temas (ver global.css, «Animaciones sin fin») solo corren con la clase
// `anim-live` en <body>: música sonando y la ventana a la vista y en uso.
export function installThemeAnimationGate() {
  let live: boolean | null = null;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  const sync = () => {
    const next = !calm.matches && !document.body.classList.contains("is-light") && store.get().isPlaying && document.hasFocus() && document.visibilityState === "visible";
    if (next === live) return; // el store avisa varias veces por segundo: solo se toca al cambiar
    live = next;
    document.body.classList.toggle("anim-live", next);
  };
  store.subscribe(sync);
  window.addEventListener("focus", sync);
  window.addEventListener("blur", sync);
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("sonora:performance-changed", sync);
  calm.addEventListener("change", sync);
  sync();
}
