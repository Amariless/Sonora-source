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
import { getSkinSmoothing, setSkinSmoothing, SKIN_SMOOTHINGS } from "./skin-smoothing";
import { getCinemaSettings, getCinemaState, saveCinemaSettings, saveCinemaState, type CinemaAutoSwitchMode, type CinemaState } from "./cinema-config";
import type { FavFilter } from "./visualizer-pool";
import {
  getBlacklistedPresets,
  getBrokenPresets,
  getLikedPresets,
  getReactivityOverrides,
  presetReactivity,
  REACTIVITY_LABELS,
  setReactivityOverride,
  toggleLikedPreset,
  unhidePreset,
  type PresetReactivity,
} from "./visualizer-prefs";
import { getSkinVizConfig, saveSkinVizConfig, type SkinVizMode } from "./skin-visualizers";
import { ALL_VISUALIZER_PACKS, VISUALIZER_PACK_LABELS, type VisualizerPackId } from "./visualizer-packs-config";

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
          // Cómo se ven los bordes de una skin agrandada.
          ...(skin ? [separator, ...SKIN_SMOOTHINGS.map(([value, text]) => ({ text: tr(text), checked: getSkinSmoothing() === value, action: () => setSkinSmoothing(value) }))] : []),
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

/** Cuáles sumar. «Las colecciones que elijas» despliega las colecciones: antes solo se elegía el modo y entraba
 *  la que viene de fábrica, sin forma de marcar las demás desde aquí. */
function vizModeEntries(): Entry[] {
  const { mode, packs } = getSkinVizConfig();
  const toggle = (pack: VisualizerPackId) => {
    // Desde otro modo no hay ninguna marcada: queda solo la que se pulsa.
    const chosen = mode !== "packs" ? [pack] : ALL_VISUALIZER_PACKS.filter((p) => (p === pack ? !packs.includes(p) : packs.includes(p)));
    saveSkinVizConfig(chosen.length ? { mode: "packs", packs: chosen } : { mode: "off", packs: ["light"] });
  };
  return VIZ_MODES.map(([value, text]): Entry =>
    value === "packs"
      ? { text: tr(text), items: ALL_VISUALIZER_PACKS.map((pack) => ({ text: tr(VISUALIZER_PACK_LABELS[pack]), checked: mode === "packs" && packs.includes(pack), action: () => toggle(pack) })) }
      : { text: tr(text), checked: mode === value, action: () => saveSkinVizConfig({ mode: value, packs }) },
  );
}

/** Lo que se puede hacer con los visualizadores de Sonora que la skin enseña: lo mismo que en el modo cine, y sobre
 *  los mismos datos guardados. */
export interface VizActions {
  /** Todos los que la skin tiene, para nombrar los de la lista negra. */
  names: string[];
  /** El que se está viendo, si es uno de Sonora. */
  current?: { name: string; source: unknown };
  step(dir: 1 | -1): void;
  hide(): void;
  /** Cambió la lista negra o un filtro. */
  changed(): void;
}

const AUTO_MODES: [CinemaAutoSwitchMode, string][] = [["manual", "Manual (no cambia solo)"], ["time", "Por tiempo"], ["track", "Con cada canción"]];
const AUTO_SECS = [10, 15, 30, 60, 120, 300];
const FAV_FILTERS: [FavFilter, string][] = [["off", "Todos"], ["favOnly", "Solo favoritos"], ["neutralOnly", "Solo sin marcar"]];
const REACTIVE_FILTERS: [CinemaState["reactiveFilter"], string][] = [["off", "Todos"], ["reactive", "Solo reactivos al audio"], ["strong", "Solo muy reactivos"]];

function choices<T>(list: [T, string][], current: T, choose: (value: T) => void): Entry[] {
  return list.map(([value, text]) => ({ text: tr(text), checked: value === current, action: () => choose(value) }));
}

export function vizActionEntries(viz: VizActions): Entry[] {
  const settings = getCinemaSettings();
  const state = getCinemaState();
  const hidden = getBlacklistedPresets();
  const broken = getBrokenPresets();
  const banned = viz.names.filter((name) => hidden.has(name));
  const out: Entry[] = [];
  if (viz.current) {
    const { name, source } = viz.current;
    const level = presetReactivity(name, source);
    const setLevel = (value: PresetReactivity | null) => {
      setReactivityOverride(name, value);
      viz.changed();
    };
    out.push(
      { text: name, enabled: false },
      {
        text: tr("Me gusta este visualizador"),
        checked: getLikedPresets().has(name),
        action: () => {
          toggleLikedPreset(name);
          viz.changed();
        },
      },
      { text: tr("No volver a mostrar este visualizador"), action: () => viz.hide() },
      { text: tr("Siguiente visualizador"), action: () => viz.step(1) },
      { text: tr("Visualizador anterior"), action: () => viz.step(-1) },
      {
        text: tr("Reactividad al audio"),
        items: [
          ...choices(([0, 1, 2] as const).map((v): [PresetReactivity, string] => [v, REACTIVITY_LABELS[v]]), level, setLevel),
          { text: tr("Volver a automática"), enabled: getReactivityOverrides()[name] !== undefined, action: () => setLevel(null) },
        ],
      },
      separator,
    );
  }
  out.push(
    { text: tr("Cambiar solo"), items: choices(AUTO_MODES, settings.autoSwitchMode, (mode) => saveCinemaSettings({ autoSwitchMode: mode })) },
    {
      text: tr("Cada cuánto"),
      enabled: settings.autoSwitchMode === "time",
      items: choices(AUTO_SECS.map((n): [number, string] => [n, n < 60 ? `${n} s` : `${n / 60} min`]), settings.autoSwitchIntervalSecs, (secs) => saveCinemaSettings({ autoSwitchIntervalSecs: secs })),
    },
    { text: tr("Reproducción aleatoria"), checked: settings.autoSwitchRandom, action: () => saveCinemaSettings({ autoSwitchRandom: !settings.autoSwitchRandom }) },
    {
      text: tr("Mostrar"),
      items: choices(FAV_FILTERS, state.favFilter, (favFilter) => {
        saveCinemaState({ favFilter });
        viz.changed();
      }),
    },
    {
      text: tr("Filtrar por reacción al audio"),
      items: choices(REACTIVE_FILTERS, state.reactiveFilter, (reactiveFilter) => {
        saveCinemaState({ reactiveFilter });
        viz.changed();
      }),
    },
    {
      text: `${tr("Lista negra")} (${banned.length})`,
      enabled: banned.length > 0,
      // Elegir uno lo saca de la lista.
      items: banned.map((name) => ({
        text: broken.has(name) ? `${name} (${tr("falló")})` : name,
        action: () => {
          unhidePreset(name);
          viz.changed();
        },
      })),
    },
  );
  return out;
}

/** El menú de visualizaciones de una skin: lo que se puede hacer con el de Sonora que se vea, las suyas, las de
 *  Sonora que se hayan sumado (agrupadas, cada una con su número en la skin) y cuáles sumar. */
export async function openEffectsMenu(builtin: string[], groups: { group: string; items: { name: string; index: number }[] }[], selected: number, at: { clientX: number; clientY: number }, pick: (index: number) => void, viz: VizActions | null) {
  const entry = (text: string, i: number) => ({ text, checked: i === selected, action: () => pick(i) });
  const own = builtin.map(entry);
  const sonora = groups.map((g) => ({ text: tr(g.group), items: g.items.map((v) => entry(v.name, builtin.length + v.index)) }));
  const actionsMenu = viz ? [...vizActionEntries(viz), separator] : [];
  const settings: Entry[] = [
    { text: tr("Visualizadores de Sonora"), items: vizModeEntries() },
    { text: tr("Ajustes de visualizadores…"), action: () => void api.openSettingsWindow("skin-visualizers") },
  ];
  await popup([...actionsMenu, ...own, ...(sonora.length ? [separator, ...sonora] : []), separator, ...settings], { x: at.clientX, y: at.clientY });
}
