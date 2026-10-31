// Aviso simple con un botón "Entendido" (mismo aspecto que los demás diálogos de la app).
export function showNotice(text: string, title = "No se puede aplicar todavía"): Promise<void> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.style.zIndex = "2100";
    overlay.innerHTML = `
      <div class="confirm-dialog">
        <div class="confirm-dialog__title"></div>
        <div class="confirm-dialog__body"></div>
        <div class="confirm-dialog__actions"><button class="btn-secondary" id="notice-ok" style="background:var(--color-accent); color:var(--color-bg);">Entendido</button></div>
      </div>`;
    overlay.querySelector(".confirm-dialog__title")!.textContent = title;
    overlay.querySelector(".confirm-dialog__body")!.textContent = text;
    const close = () => {
      overlay.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter") {
        e.stopImmediatePropagation();
        close();
      }
    };
    document.addEventListener("keydown", onKey, true);
    overlay.addEventListener("click", (e) => e.target === overlay && close());
    overlay.querySelector("#notice-ok")!.addEventListener("click", close);
    document.body.appendChild(overlay);
    overlay.querySelector<HTMLButtonElement>("#notice-ok")!.focus();
  });
}
