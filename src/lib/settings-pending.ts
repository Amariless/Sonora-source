// Configuración aplica los cambios AL INSTANTE (ya no hay "Aplicar / Cancelar"): cada ajuste se escribe en
// `localStorage` en cuanto se toca y la ventana principal reacciona con el evento "storage".
// Lo único que queda aquí es `deferEffect`, para los ajustes que además hay que avisarle a Rust (motor de audio,
// bandeja, barra de tareas…): se ejecutan en el momento, justo después de guardar el valor.

export function deferEffect(_id: string, _keys: string[], run: () => void | Promise<void>) {
  void Promise.resolve()
    .then(run)
    .catch((e) => console.error("Sonora: no se pudo aplicar un ajuste:", e));
}
