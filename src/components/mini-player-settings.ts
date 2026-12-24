// Configuración → Mini reproductor: diseño, tamaño, esquina, botones y lo que se ve. Cada cambio se guarda al momento.
import {
  DEFAULT_MINI_PLAYER_CONFIG,
  getMiniPlayerConfig,
  saveMiniPlayerConfig,
  type MiniButtonId,
  type MiniCorner,
  type MiniLayout,
  type MiniPlayerConfig,
  type MiniSize,
} from "../lib/mini-player-config";
import { choiceRow, toggleRow } from "./cinema-modes";
import { wireDragReorder } from "../lib/drag-reorder";
import { icon } from "../lib/icons";
import { activeSkinTheme } from "../lib/theme-engine";

const BUTTON_LABELS: Record<MiniButtonId, string> = {
  shuffle: "Aleatorio",
  prev: "Anterior",
  play: "Reproducir/Pausar",
  next: "Siguiente",
  repeat: "Repetir",
  volume: "Volumen",
};

const layoutArt = (layout: MiniLayout) => `<span class="mini-thumb mini-thumb--${layout}"><i></i><b></b></span>`;
const cornerArt = (corner: MiniCorner) => `<span class="mini-thumb mini-thumb--screen mini-thumb--${corner}"><i></i></span>`;

/** Arma las opciones dentro de `host`. `repaint` las vuelve a armar (p. ej. al restablecer). */
export function renderMiniPlayerSettings(host: HTMLElement) {
  const cfg = getMiniPlayerConfig();
  const save = (patch: Partial<MiniPlayerConfig>) => saveMiniPlayerConfig(Object.assign(cfg, patch));
  const panel = (title: string, ...children: HTMLElement[]) => {
    const box = document.createElement("div");
    box.className = "panel";
    box.style.marginBottom = "16px";
    const h = document.createElement("h2");
    h.textContent = title;
    const opts = document.createElement("div");
    opts.className = "cine-opts cine-opts--settings";
    opts.append(...children);
    box.append(h, opts);
    return box;
  };

  const layout = choiceRow<MiniLayout>(
    "Diseño",
    cfg.layout,
    [
      { value: "card", label: "Tarjeta", art: layoutArt("card") },
      { value: "cover", label: "Portada", art: layoutArt("cover") },
      { value: "strip", label: "Tira", art: layoutArt("strip") },
    ],
    (value) => save({ layout: value })
  );
  const size = choiceRow<MiniSize>(
    "Tamaño",
    cfg.size,
    [
      { value: "s", label: "Pequeño", art: "" },
      { value: "m", label: "Mediano", art: "" },
      { value: "l", label: "Grande", art: "" },
    ],
    (value) => save({ size: value })
  );
  const corner = choiceRow<MiniCorner>(
    "Dónde aparece",
    cfg.corner,
    [
      { value: "tl", label: "Arriba izquierda", art: cornerArt("tl") },
      { value: "tr", label: "Arriba derecha", art: cornerArt("tr") },
      { value: "free", label: "Donde lo dejes", art: cornerArt("free") },
      { value: "bl", label: "Abajo izquierda", art: cornerArt("bl") },
      { value: "br", label: "Abajo derecha", art: cornerArt("br") },
    ],
    (value) => save({ corner: value })
  );
  const onTop = toggleRow("Siempre por encima de las demás ventanas", cfg.onTop, (value) => save({ onTop: value }));

  const list = document.createElement("div");
  list.style.cssText = "display:flex; flex-direction:column; gap:6px; max-width:420px;";
  const renderButtons = () => {
    list.replaceChildren(
      ...cfg.buttonOrder.map((id) => {
        const row = document.createElement("div");
        row.className = "drag-reorder-row mini-button-row";
        row.dataset.dragKey = id;
        row.innerHTML = `${icon("gripVertical", 14)}<label><input type="checkbox" ${cfg.hiddenButtons.includes(id) ? "" : "checked"} /><span>${BUTTON_LABELS[id]}</span></label>`;
        row.querySelector("input")!.addEventListener("change", (e) => {
          const shown = (e.target as HTMLInputElement).checked;
          save({ hiddenButtons: shown ? cfg.hiddenButtons.filter((b) => b !== id) : [...cfg.hiddenButtons, id] });
        });
        return row;
      })
    );
    wireDragReorder(list, cfg.buttonOrder, (order) => {
      save({ buttonOrder: order });
      renderButtons();
    });
  };
  renderButtons();

  const show = (label: string, key: "showCover" | "showTitle" | "showArtist" | "showAlbum" | "showRating" | "showProgress" | "showTimes" | "showLyric") =>
    toggleRow(label, cfg[key], (value) => save({ [key]: value }));
  const align = choiceRow<"center" | "left">(
    "Texto",
    cfg.align,
    [
      { value: "center", label: "Centrado", art: "" },
      { value: "left", label: "A la izquierda", art: "" },
    ],
    (value) => save({ align: value })
  );

  host.replaceChildren(
    panel("Aspecto", layout, size, align),
    panel("Posición", corner, onTop),
    panel("Botones (marca y arrastra para ordenar)", list),
    panel(
      "Qué se ve",
      show("Portada", "showCover"),
      show("Título", "showTitle"),
      show("Artista", "showArtist"),
      show("Álbum", "showAlbum"),
      show("Estrellas de valoración", "showRating"),
      show("Renglón de la letra que suena", "showLyric"),
      show("Barra de progreso", "showProgress"),
      show("Tiempos", "showTimes")
    )
  );

  // Con un skin de Winamp el mini reproductor es otro: se quitan los ajustes que no le hacen nada.
  void activeSkinTheme().then((skin) => {
    if (!skin) return;
    const note = document.createElement("p");
    note.className = "settings-desc";
    note.style.margin = "14px 2px 16px";
    note.textContent =
      "Con un skin de Winamp elegido, el mini reproductor es el Winamp clásico: aquí solo cuentan el tamaño, la esquina y «siempre encima».";
    host.querySelectorAll(":scope > .panel").forEach((box, i) => {
      if (i > 1) box.remove();
    });
    layout.remove();
    align.remove();
    host.prepend(note);
  });
}

export function resetMiniPlayerSettings(host: HTMLElement) {
  saveMiniPlayerConfig({ ...DEFAULT_MINI_PLAYER_CONFIG });
  renderMiniPlayerSettings(host);
}
