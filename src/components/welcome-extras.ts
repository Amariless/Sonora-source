// La pantalla opcional de la bienvenida: lo que más cambia la cara de la app, en un solo sitio. Lo elegido se
// guarda aquí y se aplica al terminar (solo lo que se haya cambiado).
import { barLayoutSketch } from "../lib/bar-layout-sketch";
import { getTitleCoverEnabled, setTitleCoverEnabled } from "../lib/appearance-store";
import { icon } from "../lib/icons";
import { getMiniPlayerConfig, saveMiniPlayerConfig, type MiniLayout, type MiniSize } from "../lib/mini-player-config";
import { DEFAULT_PLAY_BUTTON_STYLE, getPlayButtonStyle, PLAY_BUTTON_STYLE_KEY, PLAY_BUTTON_STYLES, setPlayButtonStyle, type PlayButtonStyle } from "../lib/play-button-style";
import { getPlayerBarLayout, PLAYER_BAR_LAYOUT_KEY, PLAYER_BAR_LAYOUTS, setPlayerBarLayout, type PlayerBarLayout } from "../lib/player-bar-layout";
import { getSeekBarStyle, saveSeekBarStyle, type SeekBarStyle } from "../lib/player-bar-config";
import { getSidePanelVisible } from "../lib/side-panel-config";
import { createStyledSelect } from "../lib/styled-select";
import { getTitlebarConfig, saveTitlebarConfig, type TitlebarExtraId } from "../lib/titlebar-config";
import { choiceRow, toggleRow } from "./cinema-modes";
import { consoleProfileChoices, getConsoleProfileName, setConsoleProfileName } from "./console/console-profiles";

export function createWelcomeExtras() {
  const start = {
    bar: getPlayerBarLayout(),
    play: getPlayButtonStyle(),
    seek: getSeekBarStyle(),
    titleCover: getTitleCoverEnabled(),
    sidePanel: getSidePanelVisible(),
    miniLayout: getMiniPlayerConfig().layout,
    miniSize: getMiniPlayerConfig().size,
    console: getConsoleProfileName(),
    buttons: getTitlebarConfig().visible,
  };
  const pick = { ...start, buttons: new Set<TitlebarExtraId>(start.buttons) };

  function card(title: string, wide: boolean, ...children: HTMLElement[]) {
    const box = document.createElement("div");
    box.className = `welcome__card cine-opts${wide ? " welcome__card--wide" : ""}`;
    const h = document.createElement("h3");
    h.textContent = title;
    box.append(h, ...children);
    return box;
  }

  /** Las muestras son el botón de verdad: el atributo en cada una le aplica las mismas reglas que a la barra. */
  function playStyles() {
    const grid = document.createElement("div");
    grid.className = "welcome__play";
    grid.setAttribute("role", "radiogroup");
    grid.innerHTML = PLAY_BUTTON_STYLES.map(
      (st) => `<button type="button" role="radio" aria-checked="${st.id === pick.play}" class="play-style-tile${st.id === pick.play ? " is-selected" : ""}" data-style="${st.id}"${st.id === DEFAULT_PLAY_BUTTON_STYLE ? "" : ` data-play-style="${st.id}"`}>
          <span class="transport__play transport__play--optical-nudge">${icon("play", 18)}</span><span>${st.label}</span></button>`
    ).join("");
    grid.querySelectorAll<HTMLButtonElement>("[data-style]").forEach((b) =>
      b.addEventListener("click", () => {
        pick.play = b.dataset.style as PlayButtonStyle;
        grid.querySelectorAll<HTMLButtonElement>("[data-style]").forEach((o) => {
          o.classList.toggle("is-selected", o === b);
          o.setAttribute("aria-checked", String(o === b));
        });
      })
    );
    return grid;
  }

  const titleButton = (label: string, id: TitlebarExtraId) =>
    toggleRow(label, pick.buttons.has(id), (on) => void (on ? pick.buttons.add(id) : pick.buttons.delete(id)));

  function render(): HTMLElement {
    // El estilo puesto en <body> se colaría en las muestras; la bienvenida lo repone al cerrarse (nada de la barra se ve).
    document.body.removeAttribute("data-play-style");
    const root = document.createElement("div");
    root.className = "welcome__more";

    const consoleSelect = createStyledSelect({
      options: consoleProfileChoices(),
      value: pick.console,
      onChange: (v) => (pick.console = v),
    });
    consoleSelect.el.setAttribute("data-no-i18n", "");
    const consoleHint = document.createElement("small");
    consoleHint.className = "welcome__hint";
    consoleHint.textContent = "La biblioteca como en una tele antigua. Se abre con la tecla G.";

    root.append(
      card(
        "Barra de reproducción",
        true,
        choiceRow<PlayerBarLayout>(
          "Diseño",
          pick.bar,
          PLAYER_BAR_LAYOUTS.map((l) => ({ value: l.id, label: l.label, art: barLayoutSketch(l.id) })),
          (v) => (pick.bar = v)
        ),
        choiceRow<SeekBarStyle>(
          "Barra de progreso",
          pick.seek,
          [
            { value: "waveform", label: "Onda de la canción", art: "" },
            { value: "line", label: "Línea clásica", art: "" },
            { value: "reactive", label: "Mini-visualizador reactivo", art: "" },
          ],
          (v) => (pick.seek = v)
        )
      ),
      card("Botón de reproducir", true, playStyles()),
      card(
        "Lista y paneles",
        false,
        toggleRow("Portada junto al título", pick.titleCover, (v) => (pick.titleCover = v)),
        toggleRow("Panel de letra y cola a la derecha", pick.sidePanel, (v) => (pick.sidePanel = v))
      ),
      card("Modo consola", false, consoleHint, consoleSelect.el, titleButton("Botón en la barra de título", "console")),
      card(
        "Mini reproductor",
        true,
        choiceRow<MiniLayout>(
          "Diseño",
          pick.miniLayout,
          (["card", "cover", "strip"] as const).map((value, i) => ({
            value,
            label: ["Tarjeta", "Portada", "Tira"][i],
            art: `<span class="mini-thumb mini-thumb--${value}"><i></i><b></b></span>`,
          })),
          (v) => (pick.miniLayout = v)
        ),
        choiceRow<MiniSize>(
          "Tamaño",
          pick.miniSize,
          [
            { value: "s", label: "Pequeño", art: "" },
            { value: "m", label: "Mediano", art: "" },
            { value: "l", label: "Grande", art: "" },
          ],
          (v) => (pick.miniSize = v)
        ),
        titleButton("Botón en la barra de título", "mini")
      )
    );
    return root;
  }

  /** Aplica lo que cambió. Se avisa como lo haría la ventana de Configuración, para que se vea al momento. */
  function apply() {
    const changed = (key: string) => window.dispatchEvent(new StorageEvent("storage", { key }));
    if (pick.bar !== start.bar) {
      setPlayerBarLayout(pick.bar);
      changed(PLAYER_BAR_LAYOUT_KEY);
    }
    if (pick.play !== start.play) {
      setPlayButtonStyle(pick.play);
      changed(PLAY_BUTTON_STYLE_KEY);
    }
    if (pick.seek !== start.seek) {
      saveSeekBarStyle(pick.seek);
      changed("sonora:seekBarStyle");
    }
    if (pick.titleCover !== start.titleCover) {
      setTitleCoverEnabled(pick.titleCover);
      changed("sonora:appearance:titleCover");
    }
    // El botón del panel guarda y anima a la vez.
    if (pick.sidePanel !== getSidePanelVisible()) document.querySelector<HTMLButtonElement>("#sp-toggle")?.click();
    if (pick.miniLayout !== start.miniLayout || pick.miniSize !== start.miniSize) {
      saveMiniPlayerConfig({ ...getMiniPlayerConfig(), layout: pick.miniLayout, size: pick.miniSize });
    }
    if (pick.console !== start.console) setConsoleProfileName(pick.console);
    if ([...pick.buttons].sort().join() !== [...start.buttons].sort().join()) saveTitlebarConfig({ visible: [...pick.buttons] });
  }

  return { render, apply };
}
