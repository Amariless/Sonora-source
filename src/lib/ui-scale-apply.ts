import { invoke } from "@tauri-apps/api/core";
import { speedFactor } from "./motion";
import { beginPanelResize, endPanelResize } from "./panel-resize";

// La escala de la interfaz (Apariencia) es el ZOOM DE PÁGINA de la ventana (`set_ui_scale` en Rust), no un
// `zoom` de CSS: con zoom de página el navegador mide todo (mouse, rectángulos, ventana, menús) en px de
// la interfaz, así que paneles, menús y columnas no se desfasan. El cambio se anima cuadro a cuadro: el zoom
// y el tamaño de la ventana crecen juntos y en proporción, de modo que el ancho que ve el diseño
// (ventana ÷ zoom) no cambia durante el viaje: es un puro agrandar/achicar, sin reacomodos.

const KEY = "sonora:appliedZoom";

/** Zoom que ya tiene esta ventana (sobrevive a recargar la página: el zoom es de la ventana, no de la página). */
export function appliedZoom(): number {
  try {
    const z = Number(sessionStorage.getItem(KEY));
    return z > 0 ? z : 1;
  } catch {
    return 1;
  }
}
const remember = (z: number) => {
  try {
    sessionStorage.setItem(KEY, String(z));
  } catch {
    /* no crítico */
  }
};

/**
 * Al arrancar, Rust ya aplicó la escala guardada (`apply_saved_ui_scale`) antes de dibujar nada: se lo
 * anota para no repetir el cambio (y su relayout) en pleno arranque. Solo la primera vez de la sesión.
 */
export async function syncBootZoom(): Promise<void> {
  try {
    if (sessionStorage.getItem(KEY) !== null) return;
    const z = await invoke<number>("get_boot_ui_zoom");
    if (z > 0) remember(z);
  } catch {
    /* sin dato: se aplica como siempre */
  }
}

let run = 0;
const call = (factor: number, size: { width: number; height: number } | null) =>
  invoke("set_ui_scale", { factor, width: size?.width ?? null, height: size?.height ?? null }).catch(() => {});

/**
 * Lleva el zoom a `toZoom` (1 = 100 %). Con `finalSize` también redimensiona la ventana (px lógicos).
 * `animate: false` lo aplica de golpe (arranque).
 *
 * Cada cambio de zoom de página cuesta ~50 ms de relayout, así que no se puede animar paso a paso a 60
 * cuadros/s (probado: ~18). En cambio: la interfaz se desvanece, se hace el cambio real escondido y vuelve
 * creciendo (o achicándose) desde su tamaño anterior hasta el nuevo con una transformación, que sí va
 * fluida (la hace el compositor).
 */
export async function transitionUiScale(toZoom: number, finalSize: { width: number; height: number } | null, animate: boolean): Promise<void> {
  const id = ++run;
  const from = appliedZoom();
  const k = speedFactor();
  if (Math.abs(from - toZoom) < 0.001) {
    // El zoom ya es el pedido (p. ej. lo aplicó Rust al arrancar, o se vio de antemano en el asistente). Si lo
    // que falta es el tamaño de la ventana (cambio pedido por el usuario), se ajusta.
    if (animate && finalSize && (Math.abs(window.outerWidth - finalSize.width) > 2 || Math.abs(window.outerHeight - finalSize.height) > 2)) {
      await call(toZoom, finalSize);
      updateHairline();
    }
    return;
  }
  if (!animate || k === 0) {
    remember(toZoom);
    await call(toZoom, finalSize);
    updateHairline();
    return;
  }
  const r = toZoom / from;
  // Se anima el CONTENIDO (los hijos de <body>), no la raíz: con la raíz en opacidad 0 la ventana (transparente
  // en Linux) quedaba invisible mientras se redimensionaba y se veía el escritorio detrás. Así el fondo sólido
  // de <body> se queda y solo el contenido se desvanece y vuelve.
  const parts = Array.from(document.body.children).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && !["SCRIPT", "STYLE", "LINK"].includes(el.tagName),
  );
  // La tabla de canciones no reparte columnas mientras dura el cambio (ver panel-resize.ts).
  beginPanelResize();
  const outs = parts.map((el) => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 90 * k, easing: "ease-in", fill: "forwards" }));
  await Promise.all(outs.map((o) => o.finished.catch(() => {})));
  if (id !== run) {
    outs.forEach((o) => o.cancel());
    return;
  }
  remember(toZoom);
  await call(toZoom, finalSize);
  updateHairline();
  // Un cuadro para que el relayout se asiente antes de mostrar.
  await new Promise<void>((res) => {
    requestAnimationFrame(() => requestAnimationFrame(() => res()));
    window.setTimeout(res, 120);
  });
  if (id !== run) {
    outs.forEach((o) => o.cancel());
    return;
  }
  const grows = parts.map((el) => {
    el.style.transformOrigin = "0 0";
    return el.animate(
      [
        { opacity: 0, transform: `scale(${1 / r})` },
        { opacity: 1, transform: `scale(${1 / r + (1 - 1 / r) * 0.3})`, offset: 0.25 },
        { opacity: 1, transform: "scale(1)" },
      ],
      { duration: 340 * k, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  });
  outs.forEach((o) => o.cancel());
  await Promise.all(grows.map((g) => g.finished.catch(() => {})));
  parts.forEach((el) => el.style.removeProperty("transform-origin"));
  endPanelResize();
}

/**
 * `--hairline` = 1 píxel REAL de pantalla expresado en px de la interfaz. Con el zoom de página, "1px" CSS
 * mide `zoom` píxeles reales (1,1 con 110 %), y las líneas finas dibujadas como fondo (la divisoria entre
 * canciones) se redondeaban a 1 o a 2 píxeles según la fila. Con esta medida siempre son exactamente 1.
 */
export function updateHairline(): void {
  const dpr = window.devicePixelRatio || 1;
  const value = `${(1 / dpr).toFixed(4)}px`;
  const root = document.documentElement;
  if (root.style.getPropertyValue("--hairline") !== value) root.style.setProperty("--hairline", value);
  // Estrellas de valoración: lado y paso en píxeles reales enteros (13 y 14 a 100 %).
  const star = `${(Math.round(13 * dpr) / dpr).toFixed(4)}px`;
  const pitch = `${(Math.round(14 * dpr) / dpr).toFixed(4)}px`;
  root.style.setProperty("--star-s", star);
  root.style.setProperty("--star-p", pitch);
}
updateHairline();
window.addEventListener("resize", updateHairline);
