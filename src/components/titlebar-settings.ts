// Configuración → Barra de título: qué botones opcionales se ven arriba, con una muestra de cómo queda.
import { toggleRow } from "./cinema-modes";
import { icon, type IconName } from "../lib/icons";
import { getTitlebarConfig, saveTitlebarConfig, TITLEBAR_EXTRA_LABELS, type TitlebarExtraId } from "../lib/titlebar-config";

const ICONS: Record<TitlebarExtraId, IconName> = {
  pin: "pin",
  settings: "settings",
  cinema: "maximize",
  console: "tv",
  mini: "pictureInPicture2",
};

const IDS = Object.keys(TITLEBAR_EXTRA_LABELS) as TitlebarExtraId[];

export function renderTitlebarSettings(panel: HTMLElement) {
  const preview = panel.querySelector<HTMLDivElement>("#titlebar-preview")!;
  const list = panel.querySelector<HTMLDivElement>("#titlebar-extras-list")!;

  function paint() {
    const visible = getTitlebarConfig().visible;
    preview.innerHTML = `<b>Sonora<span>.</span></b><i></i>${visible.map((id) => (ICONS[id] ? `<em>${icon(ICONS[id], 14)}</em>` : "")).join("")}${icon("minus", 16)}${icon("square", 14)}${icon("x", 16)}`;
    list.replaceChildren(
      ...IDS.map((id) => {
        const row = toggleRow(TITLEBAR_EXTRA_LABELS[id], visible.includes(id), (on) => {
          const current = getTitlebarConfig().visible;
          saveTitlebarConfig({ visible: IDS.filter((k) => (k === id ? on : current.includes(k))) });
        });
        row.querySelector(".cine-opt__label")!.insertAdjacentHTML("afterbegin", icon(ICONS[id], 15));
        return row;
      })
    );
  }

  // Cambia también desde el modo consola o la bienvenida.
  window.addEventListener("sonora:titlebar-config-changed", paint);
  window.addEventListener("storage", (e) => e.key === "sonora:titlebarConfig" && paint());
  paint();
}
