// Lo que los temas «1-bit» y «Turbo» no pueden hacer solo con CSS (styles/retro.css): nombres de las ventanas y la
// barra de atajos de Turbo (sus portadas las trata lib/cover-filter.ts). Con cualquier otro tema no corre nada.
import { onLanguageChange, tr } from "./i18n";
import { comboToDisplay, getShortcutKeys, type ShortcutActionId } from "./shortcuts-config";

const STATUS: [ShortcutActionId, string][] = [
  ["playPause", "Reproducir/Pausar"],
  ["next", "Siguiente"],
  ["focusSearch", "Buscar"],
  ["toggleMiniPlayer", "Mini reproductor"],
  ["fullscreen", "Pantalla completa"],
  ["openSettings", "Configuración"],
];

const theme = () => document.documentElement.dataset.theme;

function setTitles() {
  document.querySelector(".sidebar")?.setAttribute("data-window-title", tr("Menú"));
  document.querySelector(".side-panel__clip")?.setAttribute("data-window-title", tr("Ahora suena"));
}

function renderStatus() {
  const shell = document.querySelector(".app-shell");
  let bar = document.querySelector<HTMLElement>(".turbo-status");
  if (theme() !== "turbo" || !shell) return bar?.remove();
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "turbo-status";
    bar.dataset.noI18n = "";
    shell.appendChild(bar);
  }
  const entry = (keys: string, label: string) => {
    const span = document.createElement("span");
    const b = document.createElement("b");
    b.textContent = keys;
    span.append(b, label);
    return span;
  };
  bar.replaceChildren(
    ...STATUS.flatMap(([action, label]) => {
      const [key] = getShortcutKeys(action);
      return key ? [entry(tr(comboToDisplay(key)), tr(label))] : [];
    }),
    entry("?", tr("Atajos de teclado"))
  );
}

function apply() {
  const id = theme();
  if (id === "bit" || id === "turbo") setTitles();
  renderStatus();
}

export function installRetroThemes() {
  window.addEventListener("sonora:theme-applied", apply);
  window.addEventListener("storage", (e) => e.key?.startsWith("sonora:shortcut") && renderStatus());
  onLanguageChange(() => theme() && (theme() === "bit" || theme() === "turbo") && (setTitles(), renderStatus()));
  apply();
}
