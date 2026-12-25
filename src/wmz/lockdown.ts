// Lo primero que corre en la página aislada, antes de cualquier guion de skin: quita las vías que la política de
// contenido (CSP) no cubre. WebRTC habla con cualquier servidor aunque la CSP lo prohíba todo, y el puente de
// mensajes del motor web no le hace falta. Un guion no puede recuperarlos: sus marcos hijos son de otro origen, y
// en ellos la CSP solo deja correr este mismo código.
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport", "webkit"]) {
  try {
    Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
  } catch {
    // No todos los motores dejan redefinirlas todas.
  }
}
export {};
