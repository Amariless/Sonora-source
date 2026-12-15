import { icon, type IconName } from "../lib/icons";
import { t } from "../lib/i18n";
import { api } from "../lib/invoke";
import { addLibraryFolderAndScan, readLibraryRoots, scanState } from "../lib/library-folders";

// Cartel para cuando una lista no tiene nada que mostrar: dice POR QUÉ (biblioteca vacía, búsqueda sin
// resultados, playlist vacía…) y ofrece lo que se puede hacer ahí mismo.

export interface EmptyAction {
  label: string;
  run: () => void;
  primary?: boolean;
}

export interface EmptyStateConfig {
  icon: IconName;
  title: string;
  text?: string;
  actions?: EmptyAction[];
  /** Para carteles que cambian solos (por ejemplo, mientras se escanea). Recibe el cartel ya armado. */
  live?: (el: HTMLElement) => void;
}

export function createEmptyState(cfg: EmptyStateConfig): HTMLElement {
  const el = document.createElement("div");
  el.className = "empty-state";
  el.setAttribute("role", "status");
  const fill = (c: EmptyStateConfig) => {
    el.replaceChildren();
    const art = document.createElement("div");
    art.className = "empty-state__art";
    art.innerHTML = icon(c.icon, 30);
    const title = document.createElement("div");
    title.className = "empty-state__title";
    title.textContent = c.title;
    el.append(art, title);
    if (c.text) {
      const text = document.createElement("div");
      text.className = "empty-state__text";
      text.textContent = c.text;
      el.appendChild(text);
    }
    if (c.actions?.length) {
      const row = document.createElement("div");
      row.className = "empty-state__actions";
      for (const a of c.actions) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = a.primary ? "btn-primary" : "btn-secondary";
        b.textContent = a.label;
        b.addEventListener("click", a.run);
        row.appendChild(b);
      }
      el.appendChild(row);
    }
  };
  fill(cfg);
  cfg.live?.(el);
  return el;
}

export function noResultsState(search: string): EmptyStateConfig {
  return {
    icon: "search",
    title: t("empty.noResults", { q: search.trim() }),
    text: "Revisa que esté bien escrito o prueba con otra palabra.",
    actions: [{ label: "Borrar búsqueda", run: () => window.dispatchEvent(new CustomEvent("sonora:clear-search")), primary: true }],
  };
}

/** Los filtros de la vista (menú «⋮») dejan todo fuera. */
export function filteredOutState(): EmptyStateConfig {
  return {
    icon: "slidersHorizontal",
    title: "Ninguna canción cumple los filtros",
    text: "Cambia o quita los filtros desde el botón «⋮» de la barra de búsqueda.",
  };
}

/**
 * Biblioteca sin ninguna canción: lo primero que se ve al instalar Sonora. Cuenta qué hacer (añadir una
 * carpeta de música), o que ya está buscando, o que no se encontró nada en las carpetas que hay. Se
 * reemplaza solo cuando llegan canciones (la vista que lo muestra se vuelve a dibujar al terminar el
 * escaneo y, si ya hay canciones, este cartel desaparece con el resto del estado vacío).
 */
export function libraryEmptyState(): EmptyStateConfig {
  const hasFolders = readLibraryRoots().length > 0;
  const base: EmptyStateConfig = {
    icon: "music",
    title: "Tu biblioteca está vacía",
    text: "Añade la carpeta donde guardas tu música y Sonora encontrará las canciones sola.",
    actions: [
      {
        label: "Añadir carpeta de música",
        primary: true,
        run: () => void addLibraryFolderAndScan(),
      },
    ],
  };
  if (!hasFolders) return base;
  const scan = scanState();
  if (scan.active) {
    return {
      icon: "refreshCw",
      title: "Buscando tus canciones…",
      text: scan.total > 0 ? t("empty.scanProgress", { checked: scan.checked, total: scan.total }) : "Esto puede tardar un momento la primera vez.",
      live: (el) => {
        // Mientras dura el escaneo el cartel se va actualizando; si ya no está en pantalla, deja de escuchar.
        const off = api.onScanProgress(() => {
          if (!el.isConnected) {
            void off.then((fn) => fn());
            return;
          }
          const now = libraryEmptyState();
          el.replaceWith(createEmptyState(now));
        });
      },
    };
  }
  return {
    icon: "folderOpen",
    title: "No encontramos canciones en tus carpetas",
    text: "Comprueba que las carpetas existan y tengan música, o añade otra.",
    actions: [
      { label: "Añadir otra carpeta", primary: true, run: () => void addLibraryFolderAndScan() },
      { label: "Revisar en Configuración", run: () => void api.openSettingsWindow() },
    ],
  };
}
