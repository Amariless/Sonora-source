import { api } from "./invoke";

// Vigilante de «la lista se quedó invisible» (informado, sin reproducir): al volver a la ventana revisa que la
// lista se vea. Si la página la tiene oculta o sin filas, lo anota en sonora.log y la repara. Siempre fuerza un
// repintado, por si fue el dibujante del sistema el que perdió la imagen; y anota el regreso tras un rato largo,
// para poder distinguir los dos casos si vuelve a pasar. Solo corre al volver: no cuesta nada en reposo.

const AWAY_TO_NOTE_MS = 60_000;
const MAX_NOTES = 12;

let notes = 0;
let leftAt = 0;

function note(message: string) {
  if (notes >= MAX_NOTES) return;
  notes++;
  void api.logFrontend("warn", `[lista] ${message}`).catch(() => {});
}

/** El primer elemento de la cadena que tapa a `start` (transparente u oculto), si hay. */
function hider(start: Element): HTMLElement | null {
  for (let el: Element | null = start; el && el !== document.body; el = el.parentElement) {
    // Las animaciones en curso (entrada de la vista) pasan por opacidad 0 a propósito.
    if (el.getAnimations().some((a) => a.playState === "running")) return null;
    const style = getComputedStyle(el);
    if (Number(style.opacity) < 0.05 || style.visibility === "hidden") return el as HTMLElement;
  }
  return null;
}

function check(awayMs: number) {
  const view = document.querySelector<HTMLElement>(".main-view");
  if (!view) return;
  const table = view.querySelector<HTMLElement>(".track-table:not(.is-empty)");
  const rows = view.querySelectorAll(".track-row");
  const targets = [rows[0], view.querySelector("#track-table-container"), table?.querySelector("thead")].filter(Boolean) as Element[];
  const hidden = targets.map(hider).find(Boolean);
  if (hidden) {
    note(`oculta al volver: ${hidden.tagName}#${hidden.id}.${hidden.className} style="${hidden.getAttribute("style") ?? ""}" (fuera ${Math.round(awayMs / 1000)} s)`);
    hidden.style.removeProperty("opacity");
    hidden.style.removeProperty("visibility");
  } else if (table && rows.length === 0) {
    note(`tabla sin filas al volver (fuera ${Math.round(awayMs / 1000)} s)`);
    view.dispatchEvent(new Event("scroll"));
    view.querySelector(".grouped-browser__scroll")?.dispatchEvent(new Event("scroll"));
  } else if (awayMs >= AWAY_TO_NOTE_MS) {
    note(`al volver tras ${Math.round(awayMs / 1000)} s la página está bien (${rows.length} filas en pantalla)`);
  }
  // Repintado: una capa nueva durante un cuadro obliga a volver a dibujar la vista.
  view.style.willChange = "transform";
  window.setTimeout(() => view.style.removeProperty("will-change"), 120);
}

export function installListWatchdog() {
  const leave = () => {
    if (!leftAt) leftAt = Date.now();
  };
  const back = () => {
    if (!leftAt) return;
    const away = Date.now() - leftAt;
    leftAt = 0;
    window.setTimeout(() => check(away), 900);
  };
  window.addEventListener("blur", leave);
  window.addEventListener("focus", back);
  document.addEventListener("visibilitychange", () => (document.hidden ? leave() : back()));
}
