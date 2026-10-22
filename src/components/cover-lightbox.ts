import { icon } from "../lib/icons";

let openEl: HTMLDivElement | null = null;

function close() {
  openEl?.remove();
  openEl = null;
  document.removeEventListener("keydown", onKeydown);
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") close();
}

/// Abre la portada en grande, centrada sobre el resto de la UI (punto 2).
/// No hace nada si no hay portada (src vacío).
export function openCoverLightbox(coverSrc: string) {
  if (!coverSrc) return;
  close();

  openEl = document.createElement("div");
  openEl.className = "cover-lightbox";
  openEl.innerHTML = `
    <button class="cover-lightbox__close" title="Cerrar (Esc)">${icon("x", 18)}</button>
    <img class="cover-lightbox__img" src="${coverSrc}" alt="" />
  `;
  openEl.addEventListener("click", (e) => {
    // Cerrar al hacer clic en cualquier lado que no sea la imagen misma.
    if (e.target === openEl || (e.target as HTMLElement).closest(".cover-lightbox__close")) close();
  });
  document.addEventListener("keydown", onKeydown);
  document.body.appendChild(openEl);
  // Hallazgo 10 (auditoría): foco inicial en el botón de cerrar al montar.
  openEl.querySelector<HTMLButtonElement>(".cover-lightbox__close")!.focus();
}
