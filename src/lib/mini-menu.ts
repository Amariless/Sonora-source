// El menú del clic derecho de cualquier mini reproductor. Es el menú del sistema: la ventana puede ser muy chica
// (una skin de 300 × 80) y uno dibujado dentro saldría cortado. Lo arma Rust (ver `mini_menu.rs`): con el de
// `@tauri-apps/api` abierto, pedir otro colgaba la app.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { appliedZoom } from "./ui-scale-apply";
import { api } from "./invoke";
import { tr } from "./i18n";
import { getMiniPlayerConfig, saveMiniPlayerConfig, type MiniCorner, type MiniLayout } from "./mini-player-config";
import { getMiniSkin, installedSkins, setMiniSkin } from "./mini-skin";
import { getMiniZoom, MINI_ZOOMS, setMiniZoom } from "./mini-zoom";
import { getSkinVizConfig, saveSkinVizConfig, type SkinVizMode } from "./skin-visualizers";

const LAYOUTS: [MiniLayout, string][] = [["card", "Tarjeta"], ["cover", "Portada"], ["strip", "Tira"]];
export const MINI_PLACES: [MiniCorner, string][] = [
  ["here", "Donde estaba la ventana"],
  ["free", "Donde lo dejes"],
  ["tl", "Arriba izquierda"],
  ["tr", "Arriba derecha"],
  ["bl", "Abajo izquierda"],
  ["br", "Abajo derecha"],
];

const separator = { item: "Separator" as const };

type At = { x: number; y: number };
type Entry = { text?: string; item?: "Separator"; checked?: boolean; enabled?: boolean; action?: () => void; items?: Entry[] };

/** Lo que hace cada renglón del menú abierto (o del último, hasta que se abra otro). */
let actions: (() => void)[] = [];
let open = false;
void listen<number>("mini-menu-pick", (e) => actions[e.payload]?.());

async function popup(entries: Entry[], at?: At) {
  if (open) return;
  open = true;
  const picks: (() => void)[] = [];
  const convert = (list: Entry[]): object[] =>
    list.map((e) => (e.item ? {} : { text: e.text, checked: e.checked, disabled: e.enabled === false, pick: e.action && picks.push(e.action) - 1, items: e.items && convert(e.items) }));
  const items = convert(entries);
  actions = picks;
  // Sin posición, en Wayland sale lejos del puntero.
  const ui = appliedZoom();
  try {
    await invoke("popup_mini_menu", { items, at: at && [at.x * ui, at.y * ui] });
  } finally {
    open = false;
  }
}

export async function showMiniMenu(at?: At) {
  const cfg = getMiniPlayerConfig();
  const skin = getMiniSkin();
  const zoom = getMiniZoom();
  const place = skin ? cfg.skinCorner : cfg.corner;
  await popup(
    [
      { text: tr("Volver a la ventana grande"), action: () => void window.dispatchEvent(new CustomEvent("sonora:request-exit-compact-mode")) },
      separator,
      {
        text: tr("Mini reproductor"),
        items: [{ id: null, name: "Sonora" }, ...installedSkins()].map((s) => ({
          text: s.name,
          checked: (skin?.id ?? null) === s.id,
          action: () => setMiniSkin(s.id),
        })),
      },
      ...(skin
        ? []
        : [{ text: tr("Diseño"), items: LAYOUTS.map(([layout, text]) => ({ text: tr(text), checked: cfg.layout === layout, action: () => saveMiniPlayerConfig({ ...getMiniPlayerConfig(), layout }) })) }]),
      {
        text: tr("Tamaño"),
        items: [
          ...MINI_ZOOMS.map((z) => ({ text: z === 1 ? `100 % (${tr("original")})` : `${Math.round(z * 100)} %`, checked: zoom === z, action: () => setMiniZoom(z) })),
          separator,
          { text: tr("Ctrl + rueda también lo cambia"), enabled: false },
        ],
      },
      {
        text: tr("Posición"),
        items: MINI_PLACES.map(([corner, text]) => ({
          text: tr(text),
          checked: place === corner,
          action: () => saveMiniPlayerConfig({ ...getMiniPlayerConfig(), [skin ? "skinCorner" : "corner"]: corner }),
        })),
      },
      { text: tr("Siempre encima"), checked: cfg.onTop, action: () => saveMiniPlayerConfig({ ...getMiniPlayerConfig(), onTop: !cfg.onTop }) },
      separator,
      { text: tr("Ajustes del mini reproductor…"), action: () => void api.openSettingsWindow("mini") },
    ],
    at,
  );
}

/** `at`: dónde fue el clic, en la ventana (sirve tal cual el propio evento del ratón). */
export function openMiniMenu(at?: { clientX: number; clientY: number }) {
  void showMiniMenu(at && { x: at.clientX, y: at.clientY }).catch((err) => console.error("No se pudo abrir el menú:", err));
}

/** Un menú de opciones que pide una skin (preajustes del ecualizador, listas). */
export async function openChoiceMenu(items: string[], selected: number, at: { clientX: number; clientY: number }, pick: (index: number) => void) {
  await popup(items.map((text, index) => ({ text, checked: index === selected, action: () => pick(index) })), { x: at.clientX, y: at.clientY });
}

const VIZ_MODES: [SkinVizMode, string][] = [["off", "Ninguno"], ["favorites", "Solo favoritos"], ["packs", "Las colecciones que elijas"], ["all", "Todos"]];

/** El menú de visualizaciones de una skin: las suyas, las de Sonora que se hayan sumado (agrupadas) y cuáles sumar. */
export async function openEffectsMenu(builtin: string[], groups: { group: string; names: string[] }[], selected: number, at: { clientX: number; clientY: number }, pick: (index: number) => void) {
  let index = 0;
  const entry = (text: string) => {
    const i = index++;
    return { text, checked: i === selected, action: () => pick(i) };
  };
  const own = builtin.map(entry);
  const sonora = groups.map((g) => ({ text: tr(g.group), items: g.names.map((name) => entry(name)) }));
  const mode = getSkinVizConfig().mode;
  const settings: Entry[] = [
    { text: tr("Visualizadores de Sonora"), items: VIZ_MODES.map(([value, text]) => ({ text: tr(text), checked: mode === value, action: () => saveSkinVizConfig({ ...getSkinVizConfig(), mode: value }) })) },
    { text: tr("Ajustes de visualizadores…"), action: () => void api.openSettingsWindow("skin-visualizers") },
  ];
  await popup([...own, ...(sonora.length ? [separator, ...sonora] : []), separator, ...settings], { x: at.clientX, y: at.clientY });
}
