// La pantalla opcional de la bienvenida: lo que más cambia la cara de la app, en un solo sitio. Lo elegido se
// guarda aquí y se aplica al terminar (solo lo que se haya cambiado).
import { open } from "@tauri-apps/plugin-dialog";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import { barLayoutSketch } from "../lib/bar-layout-sketch";
import {
  getSmoothScrollEnabled,
  getThinScrollbarsEnabled,
  getTitleCoverEnabled,
  setSmoothScrollEnabled,
  setThinScrollbarsEnabled,
  setTitleCoverEnabled,
} from "../lib/appearance-store";
import { icon } from "../lib/icons";
import { getMiniPlayerConfig, saveMiniPlayerConfig, type MiniLayout, type MiniSize } from "../lib/mini-player-config";
import { DEFAULT_PLAY_BUTTON_STYLE, getPlayButtonStyle, PLAY_BUTTON_STYLE_KEY, PLAY_BUTTON_STYLES, setPlayButtonStyle, type PlayButtonStyle } from "../lib/play-button-style";
import { getPlayerBarLayout, PLAYER_BAR_LAYOUT_KEY, PLAYER_BAR_LAYOUTS, setPlayerBarLayout, type PlayerBarLayout } from "../lib/player-bar-layout";
import { getSeekBarStyle, saveSeekBarStyle, type SeekBarStyle } from "../lib/player-bar-config";
import { getSidePanelVisible } from "../lib/side-panel-config";
import { createStyledSelect } from "../lib/styled-select";
import { api } from "../lib/invoke";
import { tr } from "../lib/i18n";
import { getMiniSkin, installedSkins, setMiniSkin, SKIN_MUSEUM_URL, WMP_ARCHIVE_URL } from "../lib/mini-skin";
import { getPerformanceSetting, setPerformanceSetting, type PerformanceSetting } from "../lib/perf-mode";
import { getGapless, getReplayGainMode, setGapless, setReplayGainMode, type ReplayGainMode } from "../lib/playback-config";
import { getRememberSession, setRememberSession } from "../lib/session-store";
import { importSkin } from "../lib/skin-import";
import { getStartMode, setStartMode, START_MODE_OPTIONS, type StartMode } from "../lib/start-mode";
import { getTitlebarConfig, saveTitlebarConfig, type TitlebarExtraId } from "../lib/titlebar-config";
import { choiceRow, toggleRow } from "./cinema-modes";
import { consoleProfileChoices, getConsoleProfileName, setConsoleProfileName } from "./console/console-profiles";

/** Las .wmz y el desplazamiento suave propio, solo en Linux. */
const LINUX = /linux/i.test(navigator.userAgent);
const CROSSFADE_KEY = "sonora:crossfadeSecs";
const TRAY_KEY = "sonora:closeToTray";

function turnOffNormalization() {
  if (localStorage.getItem("sonora:volumeNormalization") !== "true") return;
  localStorage.setItem("sonora:volumeNormalization", "false");
  void api.setVolumeNormalization(false).catch(() => {});
}

export function createWelcomeExtras() {
  const start = {
    skin: getMiniSkin()?.id ?? "",
    startMode: getStartMode(),
    tray: localStorage.getItem(TRAY_KEY) !== "false",
    remember: getRememberSession(),
    gapless: getGapless(),
    crossfade: localStorage.getItem(CROSSFADE_KEY) ?? "0",
    replayGain: getReplayGainMode(),
    performance: getPerformanceSetting(),
    smooth: getSmoothScrollEnabled(),
    thin: getThinScrollbarsEnabled(),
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

  function button(label: string, iconName: Parameters<typeof icon>[0] | null, onClick: () => void) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn-secondary";
    b.innerHTML = `${iconName ? icon(iconName, 15) : ""}<span></span>`;
    b.querySelector("span")!.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  /** Cuál lleva el mini, importar otra y dónde buscarlas. Importar la añade ya; ponerla queda para el final. */
  function skins() {
    const box = document.createElement("div");
    box.className = "welcome__skins";
    const slot = document.createElement("div");
    function paint() {
      const select = createStyledSelect({
        options: [{ value: "", label: tr("Sonora (usa el tema de la app)") }, ...installedSkins().map((s) => ({ value: s.id, label: s.name }))],
        value: pick.skin,
        onChange: (v) => (pick.skin = v),
      });
      select.el.setAttribute("data-no-i18n", "");
      slot.replaceChildren(select.el);
    }
    paint();
    const importOne = async () => {
      try {
        const selected = await open({ multiple: false, filters: [{ name: "Skins", extensions: ["wsz", "wal", ...(LINUX ? ["wmz"] : [])] }] });
        if (!selected) return;
        const skin = await importSkin(selected as string);
        if (!skin) return;
        pick.skin = skin.id;
        paint();
      } catch (err) {
        console.error("Error importando el skin:", err);
        alert(tr(`No se pudo importar el skin: ${err}`));
      }
    };
    const actions = document.createElement("div");
    actions.className = "welcome__actions";
    actions.append(
      button("Importar skin", "upload", () => void importOne()),
      button("Skins de Winamp", null, () => void openExternal(SKIN_MUSEUM_URL)),
      ...(LINUX ? [button("Skins de Windows Media Player", null, () => void openExternal(WMP_ARCHIVE_URL))] : [])
    );
    const hint = document.createElement("small");
    hint.className = "welcome__hint";
    hint.textContent = "Descárgalas de esas páginas e impórtalas aquí. Las skins son para el mini reproductor: el tema de la app no cambia.";
    box.append(hint, slot, actions);
    return box;
  }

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
      ),
      card("Skins de Winamp y Windows Media Player", true, skins()),
      card(
        "Reproducción",
        false,
        toggleRow("Sin silencios entre canciones", pick.gapless, (v) => (pick.gapless = v)),
        choiceRow<string>(
          "Fundido entre canciones",
          pick.crossfade,
          [
            { value: "0", label: "Sin fundido", art: "" },
            { value: "4", label: "4 s", art: "" },
            { value: "8", label: "8 s", art: "" },
          ],
          (v) => (pick.crossfade = v)
        ),
        choiceRow<ReplayGainMode>(
          "Volumen parejo (ReplayGain)",
          pick.replayGain,
          [
            { value: "off", label: "Desactivado", art: "" },
            { value: "track", label: "Por canción", art: "" },
            { value: "album", label: "Por álbum", art: "" },
          ],
          (v) => (pick.replayGain = v)
        )
      ),
      card(
        "Al abrir y cerrar",
        false,
        choiceRow<StartMode>(
          "Abrir en",
          pick.startMode,
          START_MODE_OPTIONS.map((o) => ({ ...o, art: "" })),
          (v) => (pick.startMode = v)
        ),
        toggleRow("Recordar canción y cola entre sesiones", pick.remember, (v) => (pick.remember = v)),
        toggleRow("Seguir en la bandeja al cerrar", pick.tray, (v) => (pick.tray = v))
      ),
      card(
        "Rendimiento y desplazamiento",
        true,
        choiceRow<PerformanceSetting>(
          "Efectos visuales",
          pick.performance,
          [
            { value: "auto", label: "Automático", art: "" },
            { value: "full", label: "Todos", art: "" },
            { value: "light", label: "Modo ligero", art: "" },
          ],
          (v) => (pick.performance = v)
        ),
        ...(LINUX ? [toggleRow("Desplazamiento suave", pick.smooth, (v) => (pick.smooth = v))] : []),
        toggleRow("Barras de desplazamiento finas", pick.thin, (v) => (pick.thin = v))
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
    if (pick.skin !== start.skin) setMiniSkin(pick.skin || null);
    if (pick.startMode !== start.startMode) setStartMode(pick.startMode);
    if (pick.remember !== start.remember) setRememberSession(pick.remember);
    if (pick.tray !== start.tray) {
      localStorage.setItem(TRAY_KEY, String(pick.tray));
      void api.setCloseToTray(pick.tray).catch(() => {});
    }
    if (pick.gapless !== start.gapless) setGapless(pick.gapless);
    if (pick.crossfade !== start.crossfade) localStorage.setItem(CROSSFADE_KEY, pick.crossfade);
    if (pick.replayGain !== start.replayGain) {
      setReplayGainMode(pick.replayGain);
      // Hacen lo mismo de dos formas: con ReplayGain, la normalización automática se apaga.
      if (pick.replayGain !== "off") turnOffNormalization();
    }
    if (pick.performance !== start.performance) setPerformanceSetting(pick.performance);
    if (pick.smooth !== start.smooth) setSmoothScrollEnabled(pick.smooth);
    if (pick.thin !== start.thin) setThinScrollbarsEnabled(pick.thin);
    if ([...pick.buttons].sort().join() !== [...start.buttons].sort().join()) saveTitlebarConfig({ visible: [...pick.buttons] });
  }

  return { render, apply };
}
