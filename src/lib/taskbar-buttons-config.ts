// Punto 120 (ronda H): qué botones opcionales (además de anterior/pausa/
// siguiente, que son fijos) aparecen en la vista previa de la app sobre su
// ícono en la barra de tareas de Windows.

const SHUFFLE_KEY = "sonora:taskbarBtnShuffle";
const REPEAT_KEY = "sonora:taskbarBtnRepeat";

export function getTaskbarExtraButtons(): { shuffle: boolean; repeat: boolean } {
  return {
    shuffle: localStorage.getItem(SHUFFLE_KEY) === "true",
    repeat: localStorage.getItem(REPEAT_KEY) === "true",
  };
}

export function setTaskbarExtraButtons(shuffle: boolean, repeat: boolean) {
  localStorage.setItem(SHUFFLE_KEY, String(shuffle));
  localStorage.setItem(REPEAT_KEY, String(repeat));
}
