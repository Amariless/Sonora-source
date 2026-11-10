// Avisa a Rust qué hacer cuando se desconecta el dispositivo que suena: Rust pausa en el acto
// (sin esperar a la interfaz) si está en "Pausar". Se reenvía cada vez que cambia alguna de las
// tres preferencias (la ventana de Configuración las escribe en localStorage al aplicar).
import { api } from "./invoke";
import { getOutputDevice } from "./output-device-config";

export function installDeviceBehaviorSync() {
  const push = () => {
    void api
      .setDeviceBehavior(
        localStorage.getItem("sonora:onDeviceConnect") ?? "follow",
        localStorage.getItem("sonora:onDeviceDisconnect") ?? "pause",
        !!getOutputDevice()
      )
      .catch(() => {});
  };
  push();
  window.addEventListener("storage", (e) => {
    if (!e.key || /^sonora:(onDeviceConnect|onDeviceDisconnect|outputDeviceName)$/.test(e.key)) push();
  });
}
