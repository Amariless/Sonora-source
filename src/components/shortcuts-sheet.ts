import { SHORTCUT_ACTIONS, getShortcutKeys, comboToDisplay, isTypingTarget } from "../lib/shortcuts-config";
import { escapeHtml } from "../lib/escape-html";
import { api } from "../lib/invoke";

// Hoja de atajos: se abre con «?» desde cualquier pantalla de la ventana principal y muestra las
// teclas que están en uso AHORA (las que el usuario reasignó, no solo las de fábrica).

// Movimientos propios de las listas (no se reasignan): se muestran aparte.
const LIST_KEYS: [string, string][] = [
  ["↑ ↓", "Moverse por las canciones (con Tab entras a la lista)"],
  ["Re Pág · Av Pág", "Saltar 10 canciones"],
  ["Inicio · Fin", "Ir a la primera o a la última"],
  ["Intro", "Reproducir la canción elegida"],
  ["Menú · Mayús+F10", "Abrir el menú de clic derecho"],
  ["Esc", "Borrar la búsqueda"],
];
const CINEMA_KEYS: [string, string][] = [
  ["← →", "Cambiar de visualizador"],
  ["Esc", "Salir del modo cine"],
];
const CONSOLE_KEYS: [string, string][] = [
  ["← → · ↑ ↓", "Moverse por el menú"],
  ["Intro", "Elegir o desplegar"],
  ["Retroceso · Esc", "Volver o salir"],
];
const QUEUE_KEYS: [string, string][] = [
  ["Alt+↑ · Alt+↓", "Mover una canción de la cola"],
  ["Supr", "Quitarla de la cola"],
];

function keyCaps(keys: string[]): string {
  return keys.map((k) => `<kbd>${escapeHtml(k)}</kbd>`).join(" ");
}

export function openShortcutsSheet() {
  if (document.querySelector(".shortcuts-sheet")) return;
  const groups = new Map<string, string[]>();
  for (const def of SHORTCUT_ACTIONS) {
    const keys = getShortcutKeys(def.id);
    if (keys.length === 0) continue;
    const rows = groups.get(def.group) ?? [];
    rows.push(`<div class="shortcuts-sheet__row"><span>${escapeHtml(def.label)}</span><span>${keyCaps(keys.map(comboToDisplay))}</span></div>`);
    groups.set(def.group, rows);
  }
  const fixed = (title: string, list: [string, string][]) =>
    `<section><h3>${title}</h3>${list
      .map(([k, label]) => `<div class="shortcuts-sheet__row"><span>${escapeHtml(label)}</span><span><kbd>${escapeHtml(k)}</kbd></span></div>`)
      .join("")}</section>`;
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay shortcuts-sheet";
  overlay.innerHTML = `
    <div class="confirm-dialog shortcuts-sheet__dialog" role="dialog" aria-label="Atajos de teclado">
      <div class="confirm-dialog__title">Atajos de teclado</div>
      <div class="shortcuts-sheet__grid">
        ${[...groups.entries()].map(([g, rows]) => `<section><h3>${escapeHtml(g)}</h3>${rows.join("")}</section>`).join("")}
        ${fixed("En las listas", LIST_KEYS)}
        ${fixed("En la cola", QUEUE_KEYS)}
        ${fixed("En el modo cine", CINEMA_KEYS)}
        ${fixed("En el modo consola", CONSOLE_KEYS)}
      </div>
      <div class="confirm-dialog__actions">
        <button type="button" class="btn-secondary" id="shortcuts-sheet-settings">Cambiar atajos</button>
        <button type="button" class="btn-primary" id="shortcuts-sheet-close">Cerrar</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "?") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener("keydown", onKey, true);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelector("#shortcuts-sheet-close")!.addEventListener("click", close);
  overlay.querySelector("#shortcuts-sheet-settings")!.addEventListener("click", () => {
    close();
    void api.openSettingsWindow("shortcuts");
  });
  overlay.querySelector<HTMLButtonElement>("#shortcuts-sheet-close")!.focus();
}

/** «?» abre la hoja (salvo escribiendo en un campo o con otro diálogo abierto). */
export function installShortcutsSheet() {
  window.addEventListener("keydown", (e) => {
    if (e.key !== "?" || e.ctrlKey || e.altKey || e.metaKey) return;
    if (isTypingTarget(e.target)) return;
    if (document.querySelector(".confirm-overlay, .ctx-menu, .welcome, .lyrics-sync, .cut-editor, .cinema, .unwrapped")) return;
    e.preventDefault();
    openShortcutsSheet();
  });
}
