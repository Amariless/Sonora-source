import { api } from "./invoke";

// Punto 3 (ronda H, continuación): varias rondas tratando de arreglar la
// franja negra del alto de la barra de tareas al entrar a pantalla
// completa con la ventana maximizada (unmaximize() + esperar a que se
// "aquiete" el resize antes de pedir setFullscreen) nunca la sacaron del
// todo — el reporte del usuario seguía siendo el mismo bug. En vez de
// seguir ajustando el timing del lado de JS, esto ahora delega TODO el
// trabajo a native_fullscreen.rs (Win32 puro: SetWindowPos cubriendo el
// rectángulo real del monitor), que ni siquiera pasa por el
// `window.setFullscreen()` de Tauri/tao. Ver ese archivo para el porqué.
export async function exitAppFullscreen() {
  await api.nativeFullscreenExit();
}

export async function toggleAppFullscreen() {
  await api.nativeFullscreenToggle();
}

export async function isAppFullscreen(): Promise<boolean> {
  return api.nativeFullscreenIsActive();
}
