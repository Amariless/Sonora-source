// Arranque de la app: la ventana principal nace oculta (ver tauri.conf.json)
// y se muestra recién cuando la primera pantalla está lista. Las animaciones
// de entrada (filas que cargan de arriba hacia abajo, etc.) tienen que
// empezar en ese momento, no antes (nadie las vería), así que esperan acá.

let markShown: () => void = () => {};

/** Se resuelve cuando la ventana principal se muestra por primera vez. */
export const appShown: Promise<void> = new Promise((resolve) => {
  markShown = resolve;
});

/** La ventana ya se muestra: arranca la entrada de la interfaz. */
export function markAppShown() {
  markShown();
}

let markContent: () => void = () => {};

/** Se resuelve cuando la primera vista ya dibujó su contenido (o falló). */
export const firstContentReady: Promise<void> = new Promise((resolve) => {
  markContent = resolve;
});

/** Una tabla o cuadrícula terminó de dibujarse: la primera vez, destraba el arranque. */
export function markFirstContent() {
  markContent();
}
