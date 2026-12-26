// Lo primero que corre en la página aislada, antes de cualquier guion de skin: quita las vías que la política de
// contenido (CSP) no cubre. WebRTC habla con cualquier servidor aunque la CSP lo prohíba todo. Y el puente de
// mensajes del motor web tiene que irse: en Windows el motor mete en TODOS los marcos, también en este, el acceso a
// las órdenes de la app (con su llave), y desde aquí solo puede viajar por `chrome.webview`. Un guion no puede
// recuperarlos: sus marcos hijos son de otro origen, y en ellos la CSP solo deja correr este mismo código.
type Kit = { messageHandlers?: unknown };
// En Linux `window.webkit` no se deja reemplazar, pero su `messageHandlers` sí: en el objeto y en el prototipo, para
// que no se pueda volver a sacar de allí.
const kit = (window as unknown as { webkit?: Kit }).webkit;
if (kit) {
  for (const at of [kit, Object.getPrototypeOf(kit)]) {
    try {
      Object.defineProperty(at, "messageHandlers", { value: undefined, writable: false, configurable: false });
    } catch {
      // Si no se deja, lo dirá `bridgeOpen`.
    }
  }
}

for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport", "webkit", "chrome"]) {
  try {
    Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false });
  } catch {
    try {
      // Las que ya venían sin poder redefinirse del todo (`chrome`) aún admiten cambiarles el valor.
      Object.defineProperty(window, name, { value: undefined, writable: false });
    } catch {
      // No todos los motores dejan redefinirlas todas.
    }
  }
}

const left = window as unknown as { chrome?: { webview?: unknown }; webkit?: Kit };
/** Si aun así quedó un puente hacia el programa: entonces no se corre ninguna skin. */
export const bridgeOpen = !!(left.chrome?.webview || left.webkit?.messageHandlers || (kit && Object.getOwnPropertyDescriptor(Object.getPrototypeOf(kit), "messageHandlers")?.get));
