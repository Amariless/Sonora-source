// Bug real (reporte del usuario, al migrar a Linux): TODOS los <select>
// nativos de la app dependen del control del sistema operativo para
// dibujar el popup de opciones — en Windows (WebView2) ya se había
// confirmado que ese popup ignora el CSS de la página por completo,
// incluso `color-scheme` (ver cinema.ts, `openAutoSwitchModeMenu`, el
// primer lugar donde se reemplazó un <select> por esto mismo). En Linux
// (WebKitGTK) pasa lo mismo pero peor: el popup lo dibuja GTK con el tema
// nativo del sistema — acá, un tema *claro* incluso con el resto del
// escritorio en oscuro (algo bastante común: muchas distros/temas dejan
// el estilo de los controles de formulario de GTK3 separado del tema
// general) — fondo blanco con nuestro texto forzado a blanco encima,
// completamente ilegible.
//
// No hay forma de arreglar esto con CSS — es un control nativo del SO en
// los dos casos, cada uno con su propio motivo para ignorar la página.
// La solución real (ya probada en cinema.ts) es dejar de usar <select>
// del todo: esto es un reemplazo genérico, mismo look en todos lados
// (reusa `.ctx-menu`, el menú contextual que ya usa el resto de la app),
// para no repetir la misma pareja botón+menú a mano en cada lugar que
// tenía un <select>.
import { icon } from "./icons";

export interface StyledSelectOption {
  value: string;
  label: string;
  /** Estilo inline aplicado al label, tanto en el menú como en el botón
   * (ej. font-family, para que el selector de fuente muestre cada opción
   * con su propia tipografía — el desplegable ES la vista previa). */
  labelStyle?: string;
  /** Opción no seleccionable, se muestra como separador con texto (ej. el
   * "──────────" entre fuentes predefinidas y personalizadas). No
   * dispara onChange ni se puede quedar "seleccionada". */
  disabled?: boolean;
}

export interface StyledSelectHandle {
  /** El elemento a insertar en el DOM en el lugar del <select> viejo. */
  el: HTMLButtonElement;
  getValue(): string;
  setValue(value: string): void;
  /** Reemplaza la lista de opciones (para selects que se repueblan, ej.
   * "categoría a agregar" en Configuración). Si `value` ya no está entre
   * las nuevas opciones, cae a la primera. */
  setOptions(options: StyledSelectOption[], value?: string): void;
  /** Equivalente a <select disabled> — bloquea el botón y no abre el menú. */
  setDisabled(disabled: boolean): void;
  /** Saca el listener global de "clic afuera cierra" — llamar si el botón
   * se destruye mientras el menú podría seguir abierto (poco común, pero
   * evita un listener colgado). */
  destroy(): void;
}

let openMenuCloser: (() => void) | null = null;
/** El botón dueño del menú abierto: tocarlo de nuevo lo cierra; tocar otro abre el suyo. */
let openMenuOwner: HTMLElement | null = null;

/**
 * Reemplazo de un <select> nativo: un botón que muestra la opción actual
 * y abre un menú propio (`.ctx-menu`, mismo estilo que el resto de la
 * app) al hacer clic — así el popup de opciones SIEMPRE sigue el tema de
 * Sonora, sin depender de cómo el sistema operativo dibuje un <select>.
 *
 * `onChange` se llama con el nuevo valor cada vez que se elige una opción
 * distinta a la actual (mismo criterio que el evento "change" de un
 * <select> real: no se dispara si se re-elige la misma).
 */
export function createStyledSelect(opts: {
  options: StyledSelectOption[];
  value: string;
  onChange: (value: string) => void;
  /** Clases extra para el botón (ancho, márgenes puntuales, etc. — mismo
   * uso que el `style="width:..."` que tenían los <select> viejos). */
  className?: string;
}): StyledSelectHandle {
  let options = opts.options;
  let value = opts.value;
  const onChange = opts.onChange;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "styled-select" + (opts.className ? ` ${opts.className}` : "");
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");

  function currentOption(): StyledSelectOption | undefined {
    return options.find((o) => o.value === value);
  }

  function renderButton() {
    const opt = currentOption();
    const label = opt?.label ?? value;
    const style = opt?.labelStyle ? ` style="${escapeHtml(opt.labelStyle)}"` : "";
    button.innerHTML = `<span class="styled-select__label"${style}>${escapeHtml(label)}</span>${icon("chevronDown", 14)}`;
  }

  function closeMenu() {
    if (openMenuCloser) {
      const closer = openMenuCloser;
      openMenuCloser = null;
      openMenuOwner = null;
      closer();
    }
  }

  function openMenu() {
    // Un solo menú de este tipo abierto a la vez en toda la app (mismo
    // criterio que cualquier otro menú/popover) — abrir uno nuevo cierra
    // el anterior, si había.
    closeMenu();

    const menu = document.createElement("div");
    menu.className = "ctx-menu styled-select__menu";
    menu.innerHTML = `<div class="styled-select__list">` + options
      .map((o) => {
        if (o.disabled) {
          return `<div class="ctx-menu__separator" data-separator-label="1">${escapeHtml(o.label)}</div>`;
        }
        const style = o.labelStyle ? ` style="${escapeHtml(o.labelStyle)}"` : "";
        return (
          `<button type="button" class="ctx-menu__item" tabindex="-1" data-value="${escapeHtml(o.value)}">` +
          `<span class="ctx-menu__item-check">${o.value === value ? icon("check", 13) : ""}</span>` +
          `<span${style}>${escapeHtml(o.label)}</span></button>`
        );
      })
      .join("") + `</div>`;
    menu.addEventListener("click", (e) => e.stopPropagation());
    menu.querySelectorAll<HTMLButtonElement>("[data-value]").forEach((item) => {
      item.addEventListener("click", () => {
        const newValue = item.dataset.value!;
        closeMenu();
        if (newValue !== value) {
          value = newValue;
          renderButton();
          onChange(value);
        }
      });
    });
    document.body.appendChild(menu);

    // Mismo posicionamiento que los demás menús propios de la app: pegado
    // al botón, sin salirse de la ventana. Si no entra hacia abajo (menú
    // cerca del borde inferior), se abre hacia arriba en cambio.
    const rect = button.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuRect.width - 8));
    const fitsBelow = rect.bottom + menuRect.height + 8 <= window.innerHeight;
    menu.style.left = `${left}px`;
    menu.style.minWidth = `${rect.width}px`;
    menu.style.top = fitsBelow ? `${rect.bottom + 4}px` : `${Math.max(8, rect.top - menuRect.height - 4)}px`;

    button.setAttribute("aria-expanded", "true");

    // Bug real (hallazgo de auditoría): el menú se abría sin mover el foco
    // a ningún lado — con teclado no había forma de navegarlo (solo Escape
    // cerraba). Foco inicial al ítem ya seleccionado, o al primero si
    // ninguno lo está.
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>(".ctx-menu__item"));
    const selectedIndex = Math.max(
      0,
      items.findIndex((it) => it.dataset.value === value)
    );
    items[selectedIndex]?.focus();

    // Un clic sobre el propio botón lo maneja el botón (alterna abrir/cerrar):
    // si el cierre global también lo cerrara, el botón lo volvería a abrir.
    const onDocClick = (e: Event) => {
      if (button.contains(e.target as Node)) return;
      closeMenu();
    };
    const onKeydown = (e: KeyboardEvent) => {
      // Con el menú abierto las teclas son suyas: Esc no debe cerrar además el diálogo o el modo cine.
      if (["Escape", "ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        closeMenu();
        button.focus();
        return;
      }
      if (items.length === 0) return;
      const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        items[(currentIndex + 1 + items.length) % items.length]!.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        items[(currentIndex - 1 + items.length) % items.length]!.focus();
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        (document.activeElement as HTMLButtonElement | null)?.click();
      }
    };
    // capture + un tick después: el propio clic que abrió el menú no debe
    // cerrarlo de una (mismo patrón que el resto de los menús propios).
    const armed = setTimeout(() => document.addEventListener("click", onDocClick, { capture: true }), 0);
    window.addEventListener("keydown", onKeydown, true);
    openMenuOwner = button;
    openMenuCloser = () => {
      // Cerrar antes de ese «un tick» dejaba el listener colgado para siempre.
      clearTimeout(armed);
      menu.remove();
      document.removeEventListener("click", onDocClick, { capture: true });
      window.removeEventListener("keydown", onKeydown, true);
      button.setAttribute("aria-expanded", "false");
    };
  }

  button.addEventListener("click", (e) => {
    e.stopPropagation();
    if (button.disabled) return;
    if (openMenuOwner === button) closeMenu();
    else openMenu();
  });

  renderButton();

  return {
    el: button,
    getValue: () => value,
    setValue: (v: string) => {
      if (v === value) return;
      value = v;
      renderButton();
    },
    setOptions: (newOptions: StyledSelectOption[], newValue?: string) => {
      options = newOptions;
      const target = newValue ?? value;
      value = options.some((o) => o.value === target) ? target : (options[0]?.value ?? "");
      renderButton();
    },
    setDisabled: (disabled: boolean) => {
      button.disabled = disabled;
      if (disabled) closeMenu();
    },
    destroy: () => {
      if (openMenuCloser) closeMenu();
    },
  };
}

/**
 * Cambia cada <select> que aparezca dentro de `root` (ahora o más tarde) por el desplegable propio. El
 * <select> sigue en la página, oculto: quien lee su `value` o escucha su "change" no se entera del cambio.
 */
export function replaceNativeSelects(root: HTMLElement) {
  const enhance = () => {
    for (const select of root.querySelectorAll<HTMLSelectElement>("select:not([data-replaced])")) {
      select.dataset.replaced = "";
      const custom = createStyledSelect({
        options: [...select.options].map((o) => ({ value: o.value, label: o.textContent ?? o.value })),
        value: select.value,
        onChange: (value) => {
          select.value = value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        },
      });
      custom.el.style.maxWidth = select.style.maxWidth;
      custom.setDisabled(select.disabled);
      select.style.display = "none";
      select.after(custom.el);
    }
  };
  enhance();
  new MutationObserver(enhance).observe(root, { childList: true, subtree: true });
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
