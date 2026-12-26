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
import { getMiniSkin } from "../lib/mini-skin";
import { reveal } from "../lib/reveal";
import { getSkinSmoothing, setSkinSmoothing, SKIN_SMOOTHING_KEY, SKIN_SMOOTHINGS, type SkinSmoothing } from "../lib/skin-smoothing";
import { getSkinVizConfig, saveSkinVizConfig, type SkinVizMode } from "../lib/skin-visualizers";
import { ALL_VISUALIZER_PACKS, VISUALIZER_PACK_LABELS } from "../lib/visualizer-packs-config";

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
  // Las skins recuerdan su sitio aparte del mini de Sonora (de fábrica, donde estaba la ventana grande).
  const skin = getMiniSkin();
  const corner = choiceRow<MiniCorner>(
    "Dónde aparece",
    skin ? cfg.skinCorner : cfg.corner,
    [
      { value: "tl", label: "Arriba izquierda", art: cornerArt("tl") },
      { value: "here", label: "Donde estaba la ventana", art: cornerArt("here") },
      { value: "tr", label: "Arriba derecha", art: cornerArt("tr") },
      { value: "bl", label: "Abajo izquierda", art: cornerArt("bl") },
      { value: "free", label: "Donde lo dejes", art: cornerArt("free") },
      { value: "br", label: "Abajo derecha", art: cornerArt("br") },
    ],
    (value) => save(skin ? { skinCorner: value } : { corner: value })
  );
  const onTop = toggleRow("Siempre por encima de las demás ventanas", cfg.onTop, (value) => save({ onTop: value }));

  if (skin) {
    const note = document.createElement("p");
    note.className = "settings-desc";
    note.style.margin = "0";
    note.textContent = "El aspecto y los botones los trae la skin. Ctrl + rueda sobre ella también la agranda o la encoge.";
    const smoothing = choiceRow<SkinSmoothing>(
      "Bordes al agrandar",
      getSkinSmoothing(),
      SKIN_SMOOTHINGS.map(([value, label]) => ({ value, label, art: "" })),
      setSkinSmoothing
    );
    const edges = note.cloneNode() as HTMLElement;
    edges.textContent = "Solo se nota con la skin agrandada. En las skins clásicas de Winamp solo cambia entre nítido y suave.";
    host.replaceChildren(panel("Ventana de la skin", note, size, corner, onTop, smoothing, edges));
    if (skin.source === "WmpWmz") {
      const visualizers = panel("Tus visualizadores en la skin", ...skinVisualizerOptions());
      visualizers.id = "settings-skin-visualizers";
      host.append(visualizers);
    }
    return;
  }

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
}

/** Cuáles de los visualizadores de Sonora se suman a los de las skins de Windows Media Player. */
function skinVisualizerOptions(): HTMLElement[] {
  const config = getSkinVizConfig();
  const note = document.createElement("p");
  note.className = "settings-desc";
  note.style.margin = "0";
  note.textContent =
    "Se suman a los de la skin: se eligen con su botón de siguiente o con clic derecho sobre el visualizador. Los de MilkDrop gastan bastante más que los ligeros.";
  const packs = document.createElement("div");
  packs.className = "cine-opts cine-opts--settings";
  packs.append(
    ...ALL_VISUALIZER_PACKS.map((pack) =>
      toggleRow(VISUALIZER_PACK_LABELS[pack], config.packs.includes(pack), (on) => {
        const current = getSkinVizConfig();
        saveSkinVizConfig({ ...current, packs: ALL_VISUALIZER_PACKS.filter((p) => (p === pack ? on : current.packs.includes(p))) });
      })
    )
  );
  // Con `hidden` no basta: la clase `.cine-opts` fija `display: flex`.
  if (config.mode !== "packs") reveal(packs, false);
  const mode = choiceRow<SkinVizMode>(
    "Cuáles se añaden",
    config.mode,
    [
      { value: "off", label: "Ninguno", art: "" },
      { value: "favorites", label: "Solo favoritos", art: "" },
      { value: "packs", label: "Las colecciones que elijas", art: "" },
      { value: "all", label: "Todos", art: "" },
    ],
    (value) => {
      saveSkinVizConfig({ ...getSkinVizConfig(), mode: value });
      reveal(packs, value === "packs");
    }
  );
  return [note, mode, packs];
}

export function resetMiniPlayerSettings(host: HTMLElement) {
  saveMiniPlayerConfig({ ...DEFAULT_MINI_PLAYER_CONFIG });
  saveSkinVizConfig({ mode: "off", packs: ["light"] });
  localStorage.removeItem(SKIN_SMOOTHING_KEY);
  renderMiniPlayerSettings(host);
}
