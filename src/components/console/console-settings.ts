// Configuración → Modo consola: lo que se quiere dejar elegido sin entrar. Curvatura, color y lo demás de la
// pantalla se ajustan dentro, con la pantalla a la vista (console-tuning.ts).
import { toggleRow } from "../cinema-modes";
import { createStyledSelect } from "../../lib/styled-select";
import { icon } from "../../lib/icons";
import { api } from "../../lib/invoke";
import { getTitlebarConfig, saveTitlebarConfig } from "../../lib/titlebar-config";
import { consoleProfileChoices, CONSOLE_PROFILE_KEY, CONSOLE_SOUNDS_KEY, getConsoleProfileName, setConsoleProfileName } from "./console-profiles";

export function renderConsoleSettings(host: HTMLElement) {
  host.innerHTML = `
    <h2 style="margin-bottom:4px;">Modo consola</h2>
    <div class="settings-desc" style="margin-bottom:12px;">
      Un menú a pantalla completa, con las teclas, para escuchar como en una consola. Se abre con la tecla G o con el botón del televisor de la barra de título.
    </div>
    <div class="cine-opts cine-opts--settings">
      <div class="cine-opt cine-opt--toggle"><span class="cine-opt__label">Tema de pantalla</span><div data-slot="profile" style="min-width:220px;"></div></div>
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:14px;">
      <button type="button" class="btn-secondary" data-act="open">${icon("tv", 15)} Abrir modo consola</button>
      <button type="button" class="btn-secondary" data-act="tune">${icon("slidersHorizontal", 15)} Ajustar la pantalla…</button>
    </div>
    <div class="settings-desc" style="margin-top:14px;">
      Consume bastante más: unas 3 veces más procesador al sonar, sigue gastando en pausa y necesita tarjeta gráfica.
    </div>`;
  const opts = host.querySelector<HTMLDivElement>(".cine-opts")!;
  const select = createStyledSelect({
    options: consoleProfileChoices(),
    value: getConsoleProfileName(),
    onChange: setConsoleProfileName,
  });
  host.querySelector('[data-slot="profile"]')!.appendChild(select.el);
  opts.append(
    toggleRow("Sonidos del menú", localStorage.getItem(CONSOLE_SOUNDS_KEY) !== "0", (on) => localStorage.setItem(CONSOLE_SOUNDS_KEY, on ? "1" : "0")),
    toggleRow("Botón en la barra de título", getTitlebarConfig().visible.includes("console"), (on) => {
      const others = getTitlebarConfig().visible.filter((id) => id !== "console");
      saveTitlebarConfig({ visible: on ? [...others, "console"] : others });
    })
  );
  host.querySelector('[data-act="open"]')!.addEventListener("click", () => void api.openConsole(false));
  host.querySelector('[data-act="tune"]')!.addEventListener("click", () => void api.openConsole(true));

  // El tema también se cambia desde dentro del modo consola.
  const onStorage = (e: StorageEvent) => {
    if (!select.el.isConnected) return window.removeEventListener("storage", onStorage);
    if (e.key === CONSOLE_PROFILE_KEY) renderConsoleSettings(host);
  };
  window.addEventListener("storage", onStorage);
}

export function resetConsoleSettings(host: HTMLElement) {
  localStorage.removeItem(CONSOLE_PROFILE_KEY);
  localStorage.removeItem(CONSOLE_SOUNDS_KEY);
  renderConsoleSettings(host);
}
