import { icon } from "./icons";

// Punto (pedido del usuario): "al hacer cambios y darle a la X, pregunte
// si quiere salir sin guardar, guardar y salir o cancelar, lo mismo al
// hacer cambios en editar canción e intentar darle a cancelar o hacer clic
// afuera de la caja" — diálogo de 3 opciones compartido entre el
// sincronizador de letra (lyrics-sync-editor.ts) y "Editar canción"
// (track-context-menu.ts), mismo criterio visual que el resto de los
// diálogos de confirmación de la app (.confirm-overlay/.confirm-dialog).
//
// Punto (pedido del usuario, ronda siguiente): "haz que el botón de salir
// sin guardar sea rojo, y que haya una X en esa ventana que sirva como
// cancelar también" — el rojo usa la MISMA clase que ya usa "Eliminar" en
// el resto de la app (`.confirm-dialog__delete`, color de peligro real);
// la X es un cuarto botón, no reemplaza a "Cancelar" (que se queda igual).
export function showUnsavedChangesConfirm(opts: {
  title?: string;
  body?: string;
  onSaveAndExit: () => void | Promise<void>;
  onDiscardAndExit: () => void;
  zIndex?: number;
  saveLabel?: string;
  discardLabel?: string;
  cancelLabel?: string;
}): void {
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  // Por encima de lo que sea que haya abierto esto (el sincronizador de
  // letra a pantalla completa ya usa 1500; "Editar canción" usa el z-index
  // por defecto de .confirm-overlay) — un valor fijo bien alto en vez de
  // intentar adivinar cuál corresponde en cada caso.
  overlay.style.zIndex = String(opts.zIndex ?? 2000);
  overlay.innerHTML = `
    <div class="confirm-dialog unsaved-changes-dialog">
      <button type="button" class="unsaved-changes-dialog__close" id="uc-close" title="Cancelar" aria-label="Cancelar">${icon("x", 16)}</button>
      <div class="confirm-dialog__title">${opts.title ?? "¿Guardar los cambios?"}</div>
      <div class="confirm-dialog__body">${opts.body ?? "Hiciste cambios que todavía no se guardaron."}</div>
      <div class="confirm-dialog__actions" style="justify-content:space-between;">
        <button class="confirm-dialog__delete" id="uc-discard">${opts.discardLabel ?? "Salir sin guardar"}</button>
        <div style="display:flex; gap:10px;">
          <button class="btn-secondary" id="uc-cancel">${opts.cancelLabel ?? "Cancelar"}</button>
          <button class="btn-secondary" id="uc-save" style="background:var(--color-accent); color:var(--color-bg);">${opts.saveLabel ?? "Guardar y salir"}</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  function close() {
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
  }
  // En captura y cortando la propagación: el diálogo de abajo ("Editar
  // canción", editor de letra) también escucha Escape y volvía a abrir este
  // mismo aviso en el mismo evento.
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopImmediatePropagation();
      close();
    }
  }
  document.addEventListener("keydown", onKey, true);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close(); // clic afuera = "Cancelar", quedarse
  });
  overlay.querySelector("#uc-close")!.addEventListener("click", close);
  overlay.querySelector("#uc-cancel")!.addEventListener("click", close);
  overlay.querySelector("#uc-discard")!.addEventListener("click", () => {
    close();
    opts.onDiscardAndExit();
  });
  overlay.querySelector("#uc-save")!.addEventListener("click", async () => {
    close();
    await opts.onSaveAndExit();
  });
}
