import { t } from "./i18n";

// Un comando para pegar en la terminal, con su botón de copiar (actualizar en Linux cuando la app está
// instalada donde no puede escribir).

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Sin acceso al portapapeles moderno: el método de siempre.
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed; opacity:0; pointer-events:none;";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

export function createCommandBox(command: string): { el: HTMLElement; copy: () => Promise<void> } {
  const el = document.createElement("div");
  el.className = "cmd-box";
  el.innerHTML = `<code data-no-i18n tabindex="0"></code><button type="button" class="btn-secondary cmd-box__copy"></button>`;
  const code = el.querySelector("code")!;
  const button = el.querySelector("button")!;
  code.textContent = command;
  button.textContent = t("update.copy");
  let back = 0;
  const copy = async () => {
    const ok = await copyText(command);
    // Si no se pudo copiar, queda seleccionado para hacerlo a mano.
    if (!ok) window.getSelection()?.selectAllChildren(code);
    button.textContent = t(ok ? "update.copied" : "update.copyByHand");
    window.clearTimeout(back);
    back = window.setTimeout(() => (button.textContent = t("update.copy")), 2500);
  };
  button.addEventListener("click", () => void copy());
  return { el, copy };
}
