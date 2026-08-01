// Punto 112 (ronda H): antes había acciones que borran algo (una playlist
// inteligente, un tema importado) resueltas de un solo clic, sin ningún
// cartel de por medio — a diferencia de "eliminar archivo del disco", que
// sí tenía su confirmación. Un único interruptor general (no una config
// por acción, que sería redundante para tan pocos casos) decide si esas
// acciones piden confirmar antes.

const KEY = "sonora:confirmDestructiveActions";

export function getConfirmDestructiveActions(): boolean {
  return localStorage.getItem(KEY) !== "false"; // default: sí, confirmar
}

export function setConfirmDestructiveActions(enabled: boolean) {
  localStorage.setItem(KEY, String(enabled));
}
