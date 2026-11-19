// Mientras el Unwrapped está abierto, los controles externos (teclas multimedia, audífonos,
// la bandeja, KDE Connect…) mandan sobre él y NO sobre la música del reproductor.

let open = false;

export const isUnwrappedOpen = () => open;
export const setUnwrappedOpen = (v: boolean) => {
  open = v;
};

export type ExternalControl = "play-pause" | "next" | "prev";

// Otras pantallas con su PROPIA reproducción (el sincronizador de letras) también se quedan con los controles
// externos: sin esto, la tecla multimedia de play/pausa del teclado reproducía la canción en el reproductor de fondo.
let capture: ((action: ExternalControl) => void) | null = null;
export const setExternalControlCapture = (handler: ((action: ExternalControl) => void) | null) => {
  capture = handler;
};
/** true si el reproductor de la barra no debe reaccionar a teclas multimedia, audífonos, bandeja… */
export const isExternalControlCaptured = () => open || capture !== null;

/** Si el Unwrapped está abierto, le pasa el control y devuelve true (el reproductor no debe actuar). */
export function routeExternalControl(action: ExternalControl): boolean {
  if (capture) {
    capture(action);
    return true;
  }
  if (!open) return false;
  window.dispatchEvent(new CustomEvent<ExternalControl>("sonora:external-control", { detail: action }));
  return true;
}
