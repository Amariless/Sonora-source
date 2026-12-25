import { getConfirmDestructiveActions } from "../lib/confirmations-config";

// Punto 112 (ronda H): helper compartido para las acciones destructivas
// que antes resolvían de un clic sin avisar nada (eliminar playlist
// inteligente, eliminar tema importado) — usa el mismo look que el diálogo
// de "eliminar archivo del disco" (track-context-menu.ts), que ya existía.
// Si el usuario apagó la config general de confirmaciones, resuelve al
// toque en `true` sin mostrar nada.
export function confirmDestructiveAction(title: string, body: string, confirmLabel = "Eliminar"): Promise<boolean> {
  if (!getConfirmDestructiveActions()) return Promise.resolve(true);
  return confirmDialog(title, body, confirmLabel);
}

/** Pregunta siempre, aunque las confirmaciones de borrado estén apagadas. `body` es HTML: escapar lo ajeno. */
export function confirmDialog(title: string, body: string, confirmLabel: string): Promise<boolean> {

  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.innerHTML = `
      <div class="confirm-dialog">
        <div class="confirm-dialog__title">${title}</div>
        <div class="confirm-dialog__body">${body}</div>
        <div class="confirm-dialog__actions">
          <button class="btn-secondary" id="confirm-generic-cancel">Cancelar</button>
          <button class="confirm-dialog__delete" id="confirm-generic-ok">${confirmLabel}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const finish = (result: boolean) => {
      document.removeEventListener("keydown", onKeydown);
      overlay.remove();
      resolve(result);
    };
    // Hallazgo 6 (auditoría): Escape cancela, mismo criterio que el resto
    // de diálogos/menús de la app.
    function onKeydown(e: KeyboardEvent) {
      if (e.key === "Escape") finish(false);
    }
    document.addEventListener("keydown", onKeydown);
    overlay.querySelector("#confirm-generic-cancel")!.addEventListener("click", () => finish(false));
    overlay.querySelector("#confirm-generic-ok")!.addEventListener("click", () => finish(true));
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) finish(false);
    });
    // Hallazgo 10 (auditoría): foco inicial en el botón principal (la
    // acción destructiva en sí) al montar el diálogo, en vez de dejarlo sin
    // foco (que obligaba a un clic con mouse o varios Tab para llegar).
    overlay.querySelector<HTMLButtonElement>("#confirm-generic-ok")!.focus();
  });
}
