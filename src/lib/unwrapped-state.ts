// Mientras el Unwrapped está abierto, los controles externos (teclas multimedia, audífonos,
// la bandeja, KDE Connect…) mandan sobre él y NO sobre la música del reproductor.

let open = false;

export const isUnwrappedOpen = () => open;
export const setUnwrappedOpen = (v: boolean) => {
  open = v;
};

export type ExternalControl = "play-pause" | "next" | "prev";

/** Si el Unwrapped está abierto, le pasa el control y devuelve true (el reproductor no debe actuar). */
export function routeExternalControl(action: ExternalControl): boolean {
  if (!open) return false;
  window.dispatchEvent(new CustomEvent<ExternalControl>("sonora:external-control", { detail: action }));
  return true;
}
