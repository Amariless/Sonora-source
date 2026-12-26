// Modo consola: Sonora como un menú de consola (categorías en fila, lista en columna y apartados desplegables)
// dibujado en un lienzo que se ve a través del CRT de cool-retro-term (lib/crt). Se maneja con las flechas,
// Intro, Retroceso y Esc, o con el ratón.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { playlistTracks } from "../../lib/playlist-tracks";
import { isLightMode } from "../../lib/perf-mode";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { BUILTIN_PROFILES, formatCrtProfile, parseCrtProfile, type CrtProfile } from "../../lib/crt/profiles";
import { MONOCHROME, paletteFor, type ConsolePalette } from "../../lib/crt/palettes";
import { drawAcid, drawCore, drawRibbon } from "./console-backdrops";
import { formatTotal } from "../view-summary";
import { createSidePanel } from "./console-panel";
import { createLyricsView } from "./console-lyrics";
import { createSearchView } from "./console-search";
import type { Box, ConsoleView, Painter } from "./console-view";
import { createCrtRenderer, type CrtRenderer } from "../../lib/crt/renderer";
import { CRT_FONTS, DEFAULT_CRT_FONT, loadCrtFont } from "../../lib/crt/fonts";
import { coverThumbSrc } from "../../lib/cover-src";
import { getTitlebarConfig, saveTitlebarConfig } from "../../lib/titlebar-config";
import { isFavorite, setFavorite } from "../../lib/favorites";
import { icon, type IconName } from "../../lib/icons";
import { t, tr } from "../../lib/i18n";
import { api, type TrackRow } from "../../lib/invoke";
import { playTrackNow } from "../../lib/playback";
import { getVisiblePlaylists } from "../../lib/playlists-store";
import { getAllTracksCached } from "../../lib/track-cache";
import { getFullQueueView, getInterpolatedPositionSecs, jumpToQueueIndex, playFromQueue, setKnownPosition, setShuffleEnabled, store } from "../../lib/store";
import { createConsoleSounds, soundFamily } from "./console-sounds";
import { allProfiles, baseProfile, CONSOLE_CUSTOM_KEY, CONSOLE_PROFILE_KEY, CONSOLE_SOUNDS_KEY, customProfiles, themeLabel, type CustomProfile } from "./console-profiles";
import { createTuningPanel } from "./console-tuning";
import { createSampler } from "./console-samples";
import {
  CONSOLE_OPTION_KEYS, CONSOLE_TABS, FIXED_TAB, PANEL_MODES, RESOLUTIONS, density, hiddenTabs, panelMode, resolution, setPanelMode,
  setResolution, setTabShown, setTabsLoop, tabsLoop,
} from "./console-options";
import { themeFor, type Scene } from "./themes";
import { toggleAppFullscreen, exitAppFullscreen, isAppFullscreen } from "../../lib/fullscreen";
import "../../styles/console.css";

const LAST_KEY = "sonora:consoleCategory";
/** Retoques hechos en «Ajustar la pantalla», por nombre de perfil. */
const TWEAKS_KEY = "sonora:consoleTweaks";
interface Item {
  id: string;
  label: string;
  detail?: string;
  /** Apartado desplegable: sus hijos se ven debajo, sangrados. */
  children?: () => Item[] | Promise<Item[]>;
  run?: () => void;
  track?: TrackRow;
  marked?: boolean;
  /** Un dato que solo se lee (perfil): no se atenúa como lo que no se puede elegir. */
  info?: boolean;
  /** La fila del volumen, con su barra. */
  volume?: boolean;
  /** Atenuada: lo que ya sonó, en la cola. */
  dim?: boolean;
}

interface Row extends Item {
  depth: number;
  open: boolean;
  parent: string | null;
}

interface Category {
  id: string;
  label: string;
  icon: IconName;
  items: () => Item[] | Promise<Item[]>;
  /** Pantalla propia en vez de la lista (letra, buscador). */
  view?: ConsoleView;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Cuántas pestañas quedan a la izquierda de la elegida cuando dan la vuelta. */
const tabsBefore = (n: number) => Math.min(2, Math.floor((n - 1) / 2));
/** Lugar de una pestaña respecto a la elegida cuando van en anillo. */
const wrapTab = (d: number, n: number) => {
  const half = tabsBefore(n) + 0.5;
  return ((((d + half) % n) + n) % n) - half;
};

const VOLUME_STEP = 0.05;
const VOLUME_CELLS = 14;

const titleOf = (track: TrackRow) => track.title ?? track.path.split(/[\\/]/).pop() ?? "";

function allTweaks(): Record<string, Partial<CrtProfile>> {
  try {
    const value = JSON.parse(localStorage.getItem(TWEAKS_KEY) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function saveTweaks(name: string, tweaks: Partial<CrtProfile> | null) {
  const all = allTweaks();
  if (tweaks) all[name] = tweaks;
  else delete all[name];
  localStorage.setItem(TWEAKS_KEY, JSON.stringify(all));
}

/** El perfil tal como se ve: el elegido más sus retoques. */
function currentProfile(): CustomProfile {
  const { name, profile } = baseProfile();
  return { name, profile: { ...profile, ...allTweaks()[name] } };
}

export function createConsoleScreen() {
  let root: HTMLElement | null = null;
  let crtCanvas: HTMLCanvasElement;
  let renderer: CrtRenderer | null = null;
  const source = document.createElement("canvas");
  const ctx = source.getContext("2d")!;
  const sounds = createConsoleSounds(
    () => localStorage.getItem(CONSOLE_SOUNDS_KEY) !== "0",
    () => soundFamily(baseProfile().name),
  );
  let cleanup: (() => void)[] = [];

  let categories: Category[] = [];
  let category = 0;
  let tabsWrap = false;
  /** El tamaño de la maqueta y cuántos puntos del lienzo se dibujan por cada uno de ella. */
  let viewW = 704;
  let viewH = 440;
  let ratio = 1;
  const sampler = createSampler();
  let rows: Row[] = [];
  let selected = 0;
  const openIds = new Set<string>();
  /** La fila elegida de cada categoría, para volver donde se estaba. */
  const remembered = new Map<string, string>();
  let loading = 0;
  /** ←→ cambian el volumen en vez de la pestaña. */
  let adjusting = false;
  /** Cuándo entró la lista (-1: en cuanto lleguen las filas) y desde qué lado. */
  let enteredAt = -1;
  let enterFrom = 1;
  let opened = { id: "", at: 0 };
  /** La barra de la fila elegida se desliza; `null` la pone en su sitio sin recorrido. */
  let barAt: number | null = null;
  let barTo = 0;
  let pressedAt = 0;

  // Desplazamientos suaves (en píxeles del lienzo de contenido).
  let scroll = 0;
  let scrollTarget = 0;
  let slide = 0;
  let dirty = true;
  let frame = 0;
  let started = 0;
  let lastDraw = -1;
  let profileName = "";
  /** La letra del tema: familia CSS, alto, escala horizontal y alto de fila. */
  let face = { family: "monospace", size: 14, sx: 1, row: 21 };
  let fontTicket = 0;
  let scale = 2;
  let margin = 16;
  /** Zonas donde se puede hacer clic, en píxeles del contenido. */
  let hits: { x: number; y: number; w: number; h: number; run: (at: number) => void; exit?: boolean; play?: boolean; drag?: boolean }[] = [];
  /** La barra que se está arrastrando y, si es la de avance, por dónde va el dedo (se salta al soltar). */
  let dragging: ((typeof hits)[number] & { path?: string }) | null = null;
  let scrub: number | null = null;
  /** El clic que sigue a soltar un arrastre no cuenta. */
  let swallowClick = false;
  /** Hasta dónde llega la cabecera del tema (ahí se puede arrastrar la ventana) y dónde se pulsó en ella. */
  let headerBottom = 0;
  let grab: { x: number; y: number } | null = null;
  /** En pantalla completa no hay ventana que arrastrar. */
  let fullscreen = false;
  const shownPosition = () => scrub ?? getInterpolatedPositionSecs();
  /** El ratón está sobre la X de salir o sobre el botón de pausa. */
  let overExit = false;
  let overPlay = false;

  const iconCache = new Map<string, HTMLImageElement>();
  function iconImage(name: IconName, color: string): HTMLImageElement {
    let image = iconCache.get(name + color);
    if (!image) {
      image = new Image();
      image.onload = () => (dirty = true);
      // `icon()` deja `width` y `height` repetidos: como XML no vale, así que se quitan los del original.
      const svg = icon(name, 48)
        .replace(/currentColor/g, color)
        .replace(/(<svg\s[^>]*?style="[^"]*")([^>]*)>/, (_, head, rest) => `${head}${rest.replace(/\s(width|height)="[^"]*"/g, "")}>`);
      image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
      iconCache.set(name + color, image);
    }
    return image;
  }

  let cover: { path: string; image: HTMLImageElement | null } = { path: "", image: null };
  function coverFor(track: TrackRow): HTMLImageElement | null {
    const src = coverThumbSrc(track, 256);
    if (src !== cover.path) {
      cover = { path: src, image: null };
      if (src) {
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => {
          if (cover.path !== src) return;
          cover.image = image;
          dirty = true;
        };
        image.src = src;
      }
    }
    return cover.image;
  }

  const redraw = () => (dirty = true);
  const lyricsView = createLyricsView(redraw);
  const searchView = createSearchView({ redraw, titleOf, sound: (name) => sounds.play(name) });
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  /** En equipos modestos, o sin animaciones, lo que se mueve solo se queda quieto. */
  const stillBackdrop = () => isLightMode() || reducedMotion.matches;
  const panel = createSidePanel({ titleOf, cover: coverFor, still: stillBackdrop });

  // ---- Contenido del menú ----
  function songs(list: TrackRow[], prefix: string, playlistId: string | null = null): Item[] {
    return list.map((track, i) => ({
      id: `${prefix}/${i}`,
      label: titleOf(track),
      detail: clock(track.duration_secs),
      track,
      run: () => {
        playFromQueue(list, i, playlistId);
        playTrackNow(list[i]);
      },
    }));
  }

  async function grouped(prefix: string, key: (track: TrackRow) => string): Promise<Item[]> {
    const groups = new Map<string, TrackRow[]>();
    for (const track of await getAllTracksCached()) {
      const name = key(track);
      if (!name) continue;
      const list = groups.get(name);
      if (list) list.push(track);
      else groups.set(name, [track]);
    }
    return [...groups]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, list]) => ({
        id: `${prefix}/${name}`,
        label: name,
        detail: String(list.length),
        children: () => songs(list, `${prefix}/${name}`),
      }));
  }

  const press = (id: string) => document.querySelector<HTMLButtonElement>(id)?.click();

  function nowItems(): Item[] {
    const s = store.get();
    const track = s.currentTrack;
    const onOff = (on: boolean) => (on ? tr("Sí") : tr("No"));
    const repeat = { off: tr("No"), all: tr("Todas"), one: tr("Una") }[s.repeatMode];
    return [
      { id: "now/play", label: s.isPlaying ? tr("Pausar") : tr("Reproducir"), run: () => press("#btn-play") },
      {
        id: "now/volume",
        label: tr("Volumen"),
        volume: true,
        run: () => {
          adjusting = !adjusting;
        },
      },
      { id: "now/next", label: tr("Siguiente"), run: () => press("#btn-next") },
      { id: "now/prev", label: tr("Anterior"), run: () => press("#btn-prev") },
      { id: "now/shuffle", label: tr("Aleatorio"), detail: onOff(s.shuffleEnabled), run: () => setShuffleEnabled(!store.get().shuffleEnabled) },
      {
        id: "now/repeat",
        label: tr("Repetir"),
        detail: repeat,
        run: () => {
          const modes = ["off", "all", "one"] as const;
          store.set({ repeatMode: modes[(modes.indexOf(store.get().repeatMode) + 1) % modes.length] });
        },
      },
      ...(track
        ? [{ id: "now/favorite", label: tr("Favorita"), detail: onOff(isFavorite(track)), run: () => setFavorite(track.path, !isFavorite(track)) }]
        : []),
    ];
  }

  function screenItems(): Item[] {
    const active = currentProfile().name;
    const sound = localStorage.getItem(CONSOLE_SOUNDS_KEY) !== "0";
    return [
      {
        id: "screen/profiles",
        label: tr("Tema de pantalla"),
        detail: themeLabel(active),
        children: () =>
          allProfiles().map((p) => ({
            id: `screen/profiles/${p.name}`,
            label: themeLabel(p.name),
            marked: p.name === currentProfile().name,
            run: () => useProfile(p),
          })),
      },
      { id: "screen/tune", label: tr("Ajustar la pantalla…"), run: openTuning },
      {
        id: "screen/resolution",
        label: tr("Resolución"),
        detail: tr(RESOLUTIONS.find((r) => r.value === resolution())!.label),
        run: () => {
          setResolution(RESOLUTIONS[(RESOLUTIONS.findIndex((r) => r.value === resolution()) + 1) % RESOLUTIONS.length].value);
          resize();
        },
      },
      {
        id: "screen/panel",
        label: tr("Portada al lado (pantallas anchas)"),
        detail: tr(PANEL_MODES.find((m) => m.value === panelMode())!.label),
        run: () => setPanelMode(PANEL_MODES[(PANEL_MODES.findIndex((m) => m.value === panelMode()) + 1) % PANEL_MODES.length].value),
      },
      {
        id: "screen/tabs",
        label: tr("Pestañas"),
        children: () => [
          {
            id: "screen/tabs/loop",
            label: tr("Dar la vuelta al llegar al final"),
            detail: tabsLoop() ? tr("Sí") : tr("No"),
            run: () => {
              setTabsLoop(!tabsLoop());
              refreshTabs();
            },
          },
          ...CONSOLE_TABS.filter((tab) => tab.id !== FIXED_TAB).map((tab) => ({
            id: `screen/tabs/${tab.id}`,
            label: tr(tab.label),
            detail: hiddenTabs().has(tab.id) ? tr("No") : tr("Sí"),
            run: () => {
              setTabShown(tab.id, hiddenTabs().has(tab.id));
              refreshTabs();
            },
          })),
        ],
      },
      { id: "screen/import", label: tr("Cargar un perfil CRT…"), run: () => void importProfile() },
      { id: "screen/sounds", label: tr("Sonidos del menú"), detail: sound ? tr("Sí") : tr("No"), run: () => localStorage.setItem(CONSOLE_SOUNDS_KEY, sound ? "0" : "1") },
      {
        id: "screen/titlebar",
        label: tr("Botón en la barra de título"),
        detail: getTitlebarConfig().visible.includes("console") ? tr("Sí") : tr("No"),
        run: () => {
          const visible = getTitlebarConfig().visible;
          saveTitlebarConfig({ visible: visible.includes("console") ? visible.filter((id) => id !== "console") : [...visible, "console"] });
        },
      },
      { id: "screen/exit", label: tr("Salir del modo consola"), run: close },
      { id: "screen/credit", label: tr("Efecto CRT: cool-retro-term, de Filippo Scognamiglio (GPL-3)") },
    ];
  }

  async function profileItems(): Promise<Item[]> {
    const all = await getAllTracksCached();
    const sum = (value: (t: TrackRow) => number) => all.reduce((total, t) => total + value(t), 0);
    const count = (key: (t: TrackRow) => string) => new Set(all.map(key).filter(Boolean)).size;
    const artist = (t: TrackRow) => t.album_artist || t.artist || "";
    const played = all.filter((t) => t.play_count > 0).sort((a, b) => b.play_count - a.play_count);
    const info = (id: string, label: string, detail: string): Item => ({ id: `profile/${id}`, label, detail, info: true });
    return [
      info("songs", tr("Canciones"), String(all.length)),
      info("artists", tr("Artistas"), String(count(artist))),
      info("albums", tr("Álbumes"), String(count((t) => t.album ?? ""))),
      info("total", tr("Música en total"), formatTotal(sum((t) => t.duration_secs))),
      info("listened", tr("Tiempo escuchado"), formatTotal(sum((t) => t.duration_secs * t.play_count))),
      info("plays", tr("Reproducciones"), String(sum((t) => t.play_count))),
      info("favorites", tr("Favoritas"), String(all.filter(isFavorite).length)),
      {
        id: "profile/topSongs",
        label: tr("Canciones más escuchadas"),
        children: () => songs(played.slice(0, 20), "profile/topSongs").map((item) => ({ ...item, detail: String(item.track!.play_count) })),
      },
      {
        id: "profile/topArtists",
        label: tr("Artistas más escuchados"),
        children: () => {
          const groups = new Map<string, TrackRow[]>();
          for (const t of played) if (artist(t)) groups.set(artist(t), [...(groups.get(artist(t)) ?? []), t]);
          const plays = (list: TrackRow[]) => list.reduce((total, t) => total + t.play_count, 0);
          return [...groups]
            .sort(([, a], [, b]) => plays(b) - plays(a))
            .slice(0, 20)
            .map(([name, list]) => ({
              id: `profile/topArtists/${name}`,
              label: name,
              detail: String(plays(list)),
              children: () => songs(list, `profile/topArtists/${name}`),
            }));
        },
      },
    ];
  }

  /** Las pestañas elegidas, en su orden. */
  function visibleCategories(): Category[] {
    const hidden = hiddenTabs();
    return buildCategories().filter((c) => !hidden.has(c.id));
  }

  function buildCategories(): Category[] {
    return [
      { id: "now", label: tr("Ahora suena"), icon: "headphones", items: nowItems },
      { id: "lyrics", label: tr("Letra"), icon: "captions", items: () => [], view: lyricsView },
      { id: "search", label: tr("Buscar"), icon: "search", items: () => [], view: searchView },
      { id: "songs", label: tr("Canciones"), icon: "music", items: async () => songs(await getAllTracksCached(), "songs") },
      {
        id: "playlists",
        label: tr("Playlists"),
        icon: "listMusic",
        items: () =>
          getVisiblePlaylists().map((pl) => ({
            id: `playlists/${pl.id}`,
            label: pl.name,
            children: async () => songs(await playlistTracks(pl.path).catch(() => []), `playlists/${pl.id}`, pl.id),
          })),
      },
      { id: "artists", label: tr("Artistas"), icon: "mic", items: () => grouped("artists", (s) => s.album_artist || s.artist || "") },
      { id: "albums", label: tr("Álbumes"), icon: "disc3", items: () => grouped("albums", (s) => s.album || "") },
      { id: "genres", label: tr("Géneros"), icon: "tag", items: () => grouped("genres", (s) => s.genre || "") },
      { id: "favorites", label: tr("Favoritas"), icon: "heart", items: async () => songs((await getAllTracksCached()).filter(isFavorite), "favorites") },
      {
        id: "queue",
        label: tr("Cola"),
        icon: "listVideo",
        // La cola entera, con lo ya sonado atenuado: elegir otra canción solo mueve la marca, no rehace la lista.
        items: () =>
          getFullQueueView()
            .map((e) => ({
              id: `queue/${e.rawIndex}`,
              label: titleOf(e.track),
              detail: clock(e.track.duration_secs),
              track: e.track,
              marked: e.isCurrent,
              dim: e.isPast,
              run: () => {
                const track = jumpToQueueIndex(e.rawIndex);
                if (track) playTrackNow(track);
              },
            })),
      },
      { id: "profile", label: tr("Perfil"), icon: "user", items: profileItems },
      { id: "screen", label: tr("Pantalla"), icon: "monitor", items: screenItems },
    ];
  }

  async function flatten(items: Item[], depth: number, parent: string | null, out: Row[]) {
    for (const item of items) {
      const isOpen = !!item.children && openIds.has(item.id);
      out.push({ ...item, depth, parent, open: isOpen });
      if (isOpen) await flatten(await item.children!(), depth + 1, item.id, out);
    }
  }

  /** Rehace la lista de la categoría actual conservando la fila elegida. */
  async function reload(keep = rows[selected]?.id) {
    const ticket = ++loading;
    const next: Row[] = [];
    await flatten(await categories[category].items(), 0, null, next);
    if (ticket !== loading) return;
    rows = next;
    let at = rows.findIndex((r) => r.id === keep);
    // Al entrar en la cola, donde va la música.
    if (at < 0 && categories[category].id === "queue") at = rows.findIndex((r) => r.marked);
    selected = clamp(at >= 0 ? at : selected, 0, Math.max(0, rows.length - 1));
    if (enteredAt < 0) enteredAt = performance.now();
    dirty = true;
  }

  /** `delta`: cuántas casillas corre el menú (con signo, según por dónde se llega). */
  function goTo(index: number, delta: number) {
    if (index === category) return;
    const current = rows[selected];
    if (current && categories[category].id !== "queue") remembered.set(categories[category].id, current.id);
    categories[category].view?.leave();
    slide += delta;
    category = index;
    localStorage.setItem(LAST_KEY, categories[index].id);
    categories[index].view?.enter();
    rows = [];
    selected = 0;
    scroll = scrollTarget = 0;
    adjusting = false;
    enterFrom = Math.sign(delta) || 1;
    enteredAt = -1;
    barAt = null;
    dirty = true;
    void reload(remembered.get(categories[index].id));
    sounds.play("category");
  }

  const stepTab = (by: number) => {
    const at = category + by;
    if (tabsWrap) goTo((at + categories.length) % categories.length, by);
    else if (at >= 0 && at < categories.length) goTo(at, by);
  };

  /** Vuelve a leer qué pestañas hay, sin moverse de la que se está viendo. */
  function refreshTabs() {
    const here = categories[category]?.id;
    categories = visibleCategories();
    tabsWrap = tabsLoop();
    const at = categories.findIndex((c) => c.id === here);
    category = at >= 0 ? at : categories.findIndex((c) => c.id === FIXED_TAB);
    slide = 0;
    if (at < 0) void reload();
    dirty = true;
  }

  function move(to: number) {
    const next = clamp(to, 0, Math.max(0, rows.length - 1));
    if (next === selected) return;
    selected = next;
    adjusting = false;
    dirty = true;
    sounds.play("move");
  }

  function setVolume(value: number) {
    const volume = clamp(Math.round(value / VOLUME_STEP) * VOLUME_STEP, 0, 1);
    if (volume === store.get().volume) return;
    store.set({ volume });
    void api.setVolume(volume);
    dirty = true;
    sounds.play("move");
  }

  function setOpen(row: Row, value: boolean) {
    if (value) openIds.add(row.id);
    else openIds.delete(row.id);
    if (value) opened = { id: row.id, at: performance.now() };
    sounds.play(value ? "open" : "back");
    void reload(row.id);
  }

  function activate() {
    const row = rows[selected];
    if (!row) return;
    if (row.children) return setOpen(row, !row.open);
    if (!row.run) return;
    pressedAt = performance.now();
    sounds.play("select");
    row.run();
    void reload();
  }

  /** Cierra el apartado en el que se está; `false` si no había ninguno abierto. */
  function collapse(): boolean {
    const row = rows[selected];
    if (row?.open) {
      setOpen(row, false);
      return true;
    }
    const parent = row && rows.find((r) => r.id === row.parent);
    if (!parent) return false;
    selected = rows.indexOf(parent);
    setOpen(parent, false);
    return true;
  }

  // ---- Perfil ----
  function applyProfile() {
    renderer?.setProfile(currentProfile().profile);
    void applyFont();
    resize();
  }

  /** Las cifras de la página de teletexto que se está tecleando. */
  let pageEntry = "";
  let pageTimer = 0;
  function typePage(digit: string) {
    window.clearTimeout(pageTimer);
    pageEntry = pageEntry.length >= 3 ? digit : pageEntry + digit;
    sounds.play("move");
    dirty = true;
    const complete = pageEntry.length === 3;
    // Completa, el contador corre un momento y salta; a medias o sin página, se olvida.
    pageTimer = window.setTimeout(
      () => {
        const at = categories.findIndex((c) => CONSOLE_TABS.find((tab) => tab.id === c.id)!.page === Number(pageEntry));
        pageEntry = "";
        dirty = true;
        if (at >= 0) goTo(at, Math.sign(at - category));
      },
      complete ? 550 : 2500,
    );
  }

  async function applyFont() {
    const { name, profile } = currentProfile();
    profileName = name;
    const plain = paletteFor(name).face;
    if (plain) {
      ++fontTicket;
      face = { family: plain, size: 16, sx: 1, row: Math.round(16 * (1.6 + profile.lineSpacing)) };
      dirty = true;
      return;
    }
    const font = CRT_FONTS[profile.fontName] ?? CRT_FONTS[DEFAULT_CRT_FONT];
    const ticket = ++fontTicket;
    const family = await loadCrtFont(profile.fontName);
    if (ticket !== fontTicket) return;
    face = {
      family: `"${family}", monospace`,
      size: font.size,
      sx: font.width * profile.fontWidth,
      row: Math.round(Math.max(14, font.size) * (1.4 + profile.lineSpacing)),
    };
    dirty = true;
  }

  function useProfile(p: CustomProfile) {
    localStorage.setItem(CONSOLE_PROFILE_KEY, p.name);
    closeTuning();
    applyProfile();
    void reload();
  }

  /** El siguiente tema de pantalla de la lista (atajo de teclado). */
  function nextTheme() {
    const list = allProfiles();
    const next = list[(list.findIndex((p) => p.name === baseProfile().name) + 1) % list.length];
    useProfile(next);
    notice(themeLabel(next.name));
  }

  let tuning: HTMLElement | null = null;

  function openTuning() {
    if (!root || tuning) return;
    const base = baseProfile();
    tuning = createTuningPanel({
      name: themeLabel(base.name),
      profile: currentProfile().profile,
      base: base.profile,
      onChange: (key, value) => {
        saveTweaks(base.name, { ...allTweaks()[base.name], [key]: value });
        renderer?.setProfile(currentProfile().profile);
        if (key === "fontName" || key === "fontWidth" || key === "lineSpacing") void applyFont();
        // Solo lo que mueve los bordes obliga a repartir de nuevo el contenido.
        if (["screenRadius", "screenCurvature", "frameSize", "margin"].includes(key)) resize();
        dirty = true;
      },
      onResetAll: () => {
        saveTweaks(base.name, null);
        closeTuning();
        applyProfile();
        openTuning();
      },
      onExport: () => void exportProfile(),
      onClose: closeTuning,
    });
    root.append(tuning);
    tuning.querySelector<HTMLElement>("[data-nav]")?.focus({ preventScroll: true });
  }

  function closeTuning() {
    if (!tuning) return;
    tuning.remove();
    tuning = null;
    root?.focus();
  }

  async function exportProfile() {
    const { name, profile } = currentProfile();
    const path = await save({ defaultPath: `${name.replace(/[\\/:*?"<>|]/g, "-")}.json`, filters: [{ name: "JSON", extensions: ["json"] }] });
    if (!path) return;
    try {
      await writeTextFile(path, formatCrtProfile(name, profile));
      notice(tr("Perfil guardado."));
    } catch (err) {
      console.error(err);
      notice(tr("No se pudo guardar el perfil."));
    }
  }

  async function importProfile() {
    const picked = await open({ multiple: false, filters: [{ name: "JSON", extensions: ["json"] }] });
    if (typeof picked !== "string") return;
    const text = await readTextFile(picked).catch(() => "");
    const parsed = parseCrtProfile(text);
    if (!parsed.ok) {
      return notice(
        parsed.reason === "version"
          ? tr("Ese perfil es de una versión más nueva: actualiza Sonora para usarlo.")
          : tr("Ese archivo no es un perfil CRT.")
      );
    }
    const file = picked.split(/[\\/]/).pop()!.replace(/\.json$/i, "");
    let name = parsed.name || file;
    if (BUILTIN_PROFILES.some((p) => p.name === name)) name = `${name} (${file})`;
    const saved = { name, profile: parsed.profile };
    const known = customProfiles().some((p) => p.name === name);
    localStorage.setItem(CONSOLE_CUSTOM_KEY, JSON.stringify([...customProfiles().filter((p) => p.name !== name), saved]));
    saveTweaks(name, null);
    openIds.add("screen/profiles");
    useProfile(saved);
    if (known) notice(tr("Ya tenías ese perfil: se ha reemplazado."));
    if (parsed.clamped.length) {
      console.warn("Perfil CRT con valores fuera de rango, recortados:", parsed.clamped.join(", "));
      notice(tr("El perfil tenía valores fuera de rango; se han ajustado."));
    }
  }

  let message = "";
  let messageTimer = 0;
  function notice(value: string) {
    message = value;
    dirty = true;
    window.clearTimeout(messageTimer);
    messageTimer = window.setTimeout(() => {
      message = "";
      dirty = true;
    }, 4000);
  }

  // ---- Dibujo del contenido ----
  const font = (delta = 0, bold = false) => `${bold ? "700 " : ""}${face.size + delta}px ${face.family}`;
  const measure = (text: string) => ctx.measureText(text).width * face.sx;

  /** `fillText` con el ancho de letra del tema. */
  function put(text: string, x: number, y: number) {
    ctx.save();
    ctx.translate(Math.round(x), y);
    ctx.scale(face.sx, 1);
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }

  function fit(text: string, width: number): string {
    if (measure(text) <= width) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (measure(`${text.slice(0, mid)}…`) <= width) lo = mid;
      else hi = mid - 1;
    }
    return `${text.slice(0, lo)}…`;
  }

  /** Franjas o cabecera propias del tema, bajo la línea de arriba. */
  function decorate(colors: ConsolePalette, left: number, right: number) {
    const y = margin + 17;
    const stripes =
      colors.decor === "bars"
        ? ["#d8d8d8", "#d8d800", "#00d8d8", "#00d800", "#d800d8", "#d80000", "#0000d8"]
        : colors.decor === "stripes"
          ? ["#ff6f5e", "#ff9f45", "#ffd34d"]
          : null;
    if (!stripes) return;
    stripes.forEach((color, i) => {
      ctx.fillStyle = color;
      if (colors.decor === "bars") {
        const from = Math.round(left + ((right - left) * i) / stripes.length);
        ctx.fillRect(from, y, Math.round(left + ((right - left) * (i + 1)) / stripes.length) - from, 3);
      } else ctx.fillRect(left, y + i * 3, right - left, 2);
    });
  }

  /** La X de salir es parte de la pantalla: sin fondo, con el color y el cristal del perfil. */
  function drawExit(cx: number, cy: number, color: string) {
    const r = overExit ? 5 : 4;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - r, cy - r);
    ctx.lineTo(cx + r, cy + r);
    ctx.moveTo(cx + r, cy - r);
    ctx.lineTo(cx - r, cy + r);
    ctx.stroke();
    hits.push({ x: cx - 10, y: cy - 10, w: 20, h: 20, run: close, exit: true });
  }

  /** Lo que un tema con forma propia necesita para dibujarse. */
  function scene(colors: ConsolePalette): Scene {
    const track = store.get().currentTrack;
    const page = (id: string) => CONSOLE_TABS.find((tab) => tab.id === id)!.page;
    return {
      p: painter(colors),
      width: viewW,
      height: viewH,
      margin,
      tabs: categories.map((c) => ({ id: c.id, label: CONSOLE_TABS.find((tab) => tab.id === c.id)!.label, page: page(c.id) })),
      current: category,
      loop: tabsWrap,
      go: (i) => goTo(i, tabsWrap ? wrapTab(i - category, categories.length) : i - category),
      track,
      title: track ? titleOf(track) : "",
      playing: !!track && store.get().isPlaying,
      position: track ? shownPosition() : 0,
      volume: store.get().volume,
      samples: sampler.read,
      still: stillBackdrop(),
      pageEntry,
      playPause: () => press("#btn-play"),
      seek: seekTo,
      exit: (x, y, color) => drawExit(x, y, color),
    };
  }

  function seekTo(secs: number) {
    const track = store.get().currentTrack;
    if (!track) return;
    const position = clamp(secs, 0, track.duration_secs);
    dirty = true;
    // Mientras se arrastra solo se mueve la barra: el motor salta una vez, al soltar.
    if (dragging) return void (scrub = position);
    setKnownPosition(position);
    void api.seekTo(position);
  }

  function draw() {
    const w = viewW;
    const h = viewH;
    blinking = currentProfile().profile.blinkingCursor;
    const colors = paletteFor(currentProfile().name);
    const theme = themeFor(colors);
    hits = [];
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.textBaseline = "middle";
    const left = margin;
    const right = w - margin;

    const moment = stillBackdrop() ? 40 : performance.now() / 1000;
    const look = scene(colors);
    theme.background?.(look, moment);
    if (colors.decor === "ribbon") drawRibbon(ctx, w, h, moment);
    else if (colors.decor === "core") drawCore(ctx, w, h, moment);
    else if (colors.decor === "acid") drawAcid(ctx, w, h, moment);

    const footerH = theme.footer?.height ?? 50;
    const top = theme.header ? theme.header(look) : drawHeader(colors, left, right);
    headerBottom = top;
    const bottomLimit = h - margin - footerH;
    const anchor = Math.round(Math.max(left + 40, w * 0.2));
    const listX = theme.header ? left + 34 : anchor - 24;
    // En pantallas muy anchas puede ir a la derecha el panel de lo que suena.
    const mode = panelMode();
    const shown = w / h >= 1.9 && (mode === "all" || (mode === "now" && categories[category].id === "now"));
    const panelWidth = shown ? Math.min(Math.round(w * 0.42), 440) : 0;
    const contentRight = panelWidth ? right - panelWidth - 28 : right;
    if (panelWidth) panel.draw(painter(colors), { left: right - panelWidth, top, right, bottom: bottomLimit }, theme.art && ((image, x, y, side) => theme.art!(look, image, x, y, side)));

    const view = categories[category].view;
    if (view) {
      const box: Box = { left, top, right: contentRight, bottom: bottomLimit };
      const ease = entrance(0);
      ctx.save();
      ctx.globalAlpha = ease;
      ctx.translate((1 - ease) * 24 * enterFrom, 0);
      view.draw(painter(colors), box);
      ctx.restore();
    } else {
      const art = theme.art && ((image: HTMLImageElement | null, x: number, y: number, side: number) => theme.art!(look, image, x, y, side));
      drawList(colors, { left, top, right: contentRight, bottom: bottomLimit }, listX, !panelWidth, art);
    }

    if (!theme.footer) drawFooter(colors, left, right);
    else if (message) {
      ctx.textAlign = "left";
      ctx.font = font();
      ctx.fillStyle = colors.text;
      put(fit(message, right - left), left, h - margin - 24);
    } else theme.footer.draw(look);
    theme.overlay?.(look);
  }

  /** La cabecera de siempre (nombre, hora, X y las pestañas en iconos). Devuelve dónde empieza el contenido. */
  function drawHeader(colors: ConsolePalette, left: number, right: number): number {
    // Cabecera.
    ctx.font = font(-1);
    if (colors.decor === "dos") {
      ctx.fillStyle = "#00aaaa";
      ctx.fillRect(left - 4, margin - 1, right - left + 8, 16);
    }
    ctx.fillStyle = colors.brand;
    ctx.textAlign = "left";
    put(colors.decor === "c64" ? "**** SONORA 64 ****" : "SONORA", left, margin + 7);
    ctx.textAlign = "right";
    ctx.fillStyle = colors.clock;
    put(new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }), right - 20, margin + 7);
    drawExit(right - 4, margin + 7, overExit ? colors.brand : colors.clock);
    decorate(colors, left, right);

    // Categorías en anillo: la elegida siempre en el mismo sitio; dos quedan a la izquierda (una asoma bajo
    // el nombre, que además luce en el cristal) y el resto a la derecha.
    const anchor = Math.round(Math.max(left + 40, viewW * 0.2));
    const count = categories.length;
    const before = tabsBefore(count);
    const gap = clamp(Math.floor((right - anchor - 17) / Math.max(1, count - 3)), 56, 92);
    const barY = margin + 44;
    categories.forEach((c, i) => {
      const d = tabsWrap ? wrapTab(i - category + slide, count) : i - category + slide;
      const x = Math.round(anchor + d * gap);
      const near = clamp(1 - Math.abs(d), 0, 1);
      const size = Math.round(24 + 10 * near);
      // En anillo, se desvanece en los extremos para que el salto de un lado al otro no se vea; en fila, al salirse.
      const edge = tabsWrap
        ? clamp(d + before + 0.5, 0, 1) * clamp(count - before - 0.5 - d, 0, 1)
        : clamp((x - size / 2 - left + 22) / 22, 0, 1);
      if (!edge || x - size / 2 > right) return;
      const color = colors.categories[i % colors.categories.length];
      ctx.globalAlpha = (0.45 + 0.55 * near) * edge;
      const image = iconImage(c.icon, color);
      if (image.complete && image.naturalWidth) ctx.drawImage(image, x - size / 2, barY - size / 2, size, size);
      if (near > 0.01) {
        ctx.globalAlpha = near * near;
        ctx.textAlign = "center";
        ctx.font = font(-1);
        ctx.fillStyle = color;
        put(c.label, x, barY + 30);
      }
      ctx.globalAlpha = 1;
      // Solo se pulsa lo que se ve entero.
      if (x + size / 2 <= right && x - size / 2 >= left - 10) hits.push({ x: x - gap / 2, y: barY - 22, w: gap, h: 60, run: () => goTo(i, tabsWrap ? wrapTab(i - category, count) : i - category) });
    });
    return barY + 48;
  }

  /** Lo que las pantallas propias usan para pintar. */
  const painter = (colors: ConsolePalette): Painter => ({
    ctx,
    colors,
    row: face.row,
    font,
    measure,
    fit,
    put,
    hit: (x, y, w, h, run, drag) => hits.push({ x, y, w, h, run, drag }),
    ink: inkOf(colors),
  });

  /** El color del texto sobre la barra de lo elegido. */
  const inkOf = (colors: ConsolePalette) => colors.ink ?? (colors !== MONOCHROME ? "#ffffff" : colors.text);

  /** De 0 a 1: cuánto ha entrado la fila `k` desde que se cambió de pestaña o se abrió un apartado. */
  function entrance(k: number, since = enteredAt): number {
    if (stillBackdrop() || since < 0) return 1;
    const t = clamp((performance.now() - since - k * 26) / 190, 0, 1);
    return 1 - (1 - t) ** 3;
  }

  function drawList(
    colors: ConsolePalette,
    box: Box,
    listX: number,
    withArt: boolean,
    themeArt?: (image: HTMLImageElement | null, x: number, y: number, side: number) => void,
  ) {
    const { left, top } = box;
    const rowH = face.row;
    const visible = Math.max(1, Math.floor((box.bottom - top) / rowH));
    // Solo filas enteras.
    const bottom = top + visible * rowH;
    const maxScroll = Math.max(0, rows.length - visible) * rowH;
    // La elegida se mantiene hacia el primer tercio.
    scrollTarget = clamp((selected - Math.floor(visible / 3)) * rowH, 0, maxScroll);

    const track = store.get().currentTrack;
    const hasArt = withArt && categories[category].id === "now" && !!track;
    const art = hasArt ? coverFor(track!) : null;
    const artSide = hasArt && (art || themeArt) ? Math.min(bottom - top, Math.floor(viewW * 0.32)) : 0;
    const listRight = artSide ? box.right - artSide - 20 : box.right;
    if (artSide) {
      ctx.globalAlpha = entrance(0);
      if (themeArt) themeArt(art, box.right - artSide, top, artSide);
      else ctx.drawImage(art!, box.right - artSide, top, artSide, artSide);
      ctx.globalAlpha = 1;
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, listRight - left, bottom - top);
    ctx.clip();

    // La barra de lo elegido, aparte de las filas para que se deslice de una a otra.
    const current = rows[selected];
    barTo = selected * rowH;
    if (barAt === null || stillBackdrop()) barAt = barTo;
    else barAt += (barTo - barAt) * 0.45;
    if (current) {
      const x = listX + current.depth * 18 - 18;
      const y = Math.round(top + barAt - scroll);
      // Barra tenue con un borde encendido y el texto a plena luz: una barra brillante derramaba su resplandor
      // sobre las letras y en los temas de fósforo apenas se leían.
      ctx.globalAlpha = entrance(0);
      ctx.fillStyle = colors.bar;
      ctx.fillRect(x, y + 1, listRight - x, rowH - 2);
      // Destello al elegir.
      const flash = stillBackdrop() ? 0 : clamp(1 - (performance.now() - pressedAt) / 220, 0, 1);
      if (flash) {
        ctx.globalAlpha = flash * 0.45;
        ctx.fillStyle = colors.barEdge;
        ctx.fillRect(x, y + 1, listRight - x, rowH - 2);
      }
      ctx.globalAlpha = entrance(0);
      ctx.fillStyle = colors.barEdge;
      ctx.fillRect(x, y + 1, 4, rowH - 2);
      ctx.globalAlpha = 1;
    }

    const first = Math.max(0, Math.floor(scroll / rowH));
    let child = 0;
    for (let i = first; i < rows.length && i <= first + visible; i++) {
      const row = rows[i];
      const y = Math.round(top + i * rowH - scroll);
      // Al cambiar de pestaña entran una tras otra; al abrir un apartado, solo sus hijos.
      const fromOpen = row.parent === opened.id && performance.now() - opened.at < 700;
      const ease = fromOpen ? entrance(child++, opened.at) : entrance(i - first);
      const x = listX + row.depth * 18 + Math.round((1 - ease) * 22 * (fromOpen ? -1 : enterFrom));
      const chosen = i === selected;
      const alpha = (chosen ? 1 : row.dim ? 0.45 : row.run || row.children || row.info ? 0.85 : 0.5) * ease;
      ctx.font = font(0, chosen);
      ctx.textAlign = "left";
      ctx.globalAlpha = alpha;
      const mark = row.children ? (row.open ? "▾" : "▸") : row.marked ? "●" : "";
      // Sobre una barra opaca, todo lo de la fila va con el color que contrasta con ella.
      const flipped = chosen && colors.inverse;
      ctx.fillStyle = flipped ? inkOf(colors) : colors.mark;
      if (mark) put(mark, x - 14, y + rowH / 2);
      ctx.fillStyle = chosen ? inkOf(colors) : colors.text;
      const detail = row.detail ?? "";
      const detailWidth = detail ? measure(detail) + 16 : 0;
      const label = fit(row.label, listRight - x - detailWidth - 8);
      put(label, x, y + rowH / 2);
      const whole = y >= top - 2 && y + rowH <= bottom + 2;
      if (row.volume) drawVolume(colors, x + measure(label) + 18, y, listRight, chosen, whole);
      // El cursor de terminal de los temas que lo llevan: un bloque que parpadea tras la fila elegida.
      else if (chosen && blinking && blinkPhase(performance.now()) === 0) {
        ctx.fillRect(x + measure(label) + 3, y + 4, 7 * face.sx, rowH - 8);
      }
      if (detail) {
        ctx.textAlign = "right";
        ctx.fillStyle = flipped ? inkOf(colors) : colors.detail;
        put(detail, listRight - 6, y + rowH / 2);
      }
      ctx.globalAlpha = 1;
      if (whole) {
        hits.push({
          x: listX + row.depth * 18 - 18,
          y,
          w: listRight - listX - row.depth * 18 + 18,
          h: rowH,
          run: () => {
            selected = i;
            dirty = true;
            activate();
          },
        });
      }
    }
    ctx.restore();

    ctx.fillStyle = colors.text;
    // Ya llegaron las filas y no hay ninguna.
    if (!rows.length && enteredAt >= 0) {
      ctx.textAlign = "left";
      ctx.font = font();
      ctx.globalAlpha = 0.5 * entrance(0);
      put(tr("Aquí no hay nada todavía."), listX, top + rowH / 2);
      ctx.globalAlpha = 1;
    }
    if (rows.length > visible) {
      ctx.globalAlpha = 0.45;
      ctx.textAlign = "right";
      ctx.font = font(-3);
      put(`${selected + 1}/${rows.length}`, box.right, bottom + 6);
      ctx.globalAlpha = 1;
    }
  }

  /** La barra del volumen, por tramos, con su número. Se puede pulsar en cualquier punto. */
  function drawVolume(colors: ConsolePalette, x: number, y: number, right: number, chosen: boolean, clickable: boolean) {
    const volume = store.get().volume;
    const editing = chosen && adjusting;
    const alpha = ctx.globalAlpha;
    const percent = `${Math.round(volume * 100)} %`;
    const width = Math.min(170, right - x - measure(percent) - 46);
    if (width < 40) return;
    const height = face.row - 10;
    const step = width / VOLUME_CELLS;
    const from = x + (editing ? 14 : 0);
    ctx.fillStyle = chosen && colors.inverse ? inkOf(colors) : colors.progress;
    for (let i = 0; i < VOLUME_CELLS; i++) {
      ctx.globalAlpha = i < Math.round(volume * VOLUME_CELLS) ? alpha : alpha * 0.22;
      ctx.fillRect(Math.round(from + i * step), y + 5, Math.max(1, Math.round(step) - 2), height);
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = chosen ? inkOf(colors) : colors.text;
    const middle = y + face.row / 2;
    ctx.textAlign = "left";
    if (editing) {
      put("◂", x, middle);
      put("▸", from + width + 4, middle);
    }
    put(percent, from + width + (editing ? 20 : 8), middle);
    // Va antes que la fila en la lista de zonas, así que gana el clic sobre la barra.
    if (clickable) hits.push({ x: from - 4, y, w: width + 8, h: face.row, run: (at) => setVolume((at - from) / width), drag: true });
  }

  /** Lo que suena: el botón de pausa, el título, el artista y la barra de avance. */
  function drawFooter(colors: ConsolePalette, left: number, right: number) {
    const h = viewH;
    const track = store.get().currentTrack;
    const footY = h - margin - 30;
    ctx.textAlign = "left";
    ctx.font = font();
    ctx.fillStyle = colors.text;
    if (message) return put(fit(message, right - left), left, footY + 4);
    if (!track) return;
    const position = shownPosition();

    // El botón: dibujado, para que no dependa de que la letra del tema traiga esos signos.
    const gy = footY + 4;
    ctx.fillStyle = overPlay ? colors.barEdge : colors.text;
    if (store.get().isPlaying) {
      ctx.fillRect(left + 1, gy - 6, 4, 12);
      ctx.fillRect(left + 8, gy - 6, 4, 12);
    } else {
      ctx.beginPath();
      ctx.moveTo(left + 1, gy - 7);
      ctx.lineTo(left + 13, gy);
      ctx.lineTo(left + 1, gy + 7);
      ctx.fill();
    }
    hits.push({ x: left - 6, y: gy - 11, w: 28, h: 22, run: () => press("#btn-play"), play: true });

    const textLeft = left + 24;
    ctx.fillStyle = colors.text;
    const artist = track.artist ?? "";
    const room = right - textLeft;
    const title = fit(titleOf(track), artist ? room * 0.66 : room);
    put(title, textLeft, footY + 4);
    if (artist) {
      const after = textLeft + measure(title) + 16;
      ctx.fillStyle = colors.detail;
      ctx.font = font(-2);
      if (right - after > 30) put(fit(artist, right - after), after, footY + 4);
    }

    const time = `${clock(position)} / ${clock(track.duration_secs)}`;
    ctx.font = font(-2);
    const barW = right - left - measure(time) - 14;
    const ratio = track.duration_secs > 0 ? clamp(position / track.duration_secs, 0, 1) : 0;
    ctx.fillStyle = colors.progress;
    ctx.globalAlpha = 0.3;
    ctx.fillRect(left, footY + 20, barW, 5);
    ctx.globalAlpha = 1;
    ctx.fillRect(left, footY + 20, Math.round(barW * ratio), 5);
    ctx.textAlign = "right";
    ctx.fillStyle = colors.text;
    put(time, right, footY + 23);
    hits.push({
      x: left,
      y: footY + 14,
      w: barW,
      h: 18,
      run: (at) => seekTo(((at - left) / barW) * track.duration_secs),
      drag: true,
    });
  }

  // ---- Tamaño y bucle ----
  function resize() {
    if (!root) return;
    const width = root.clientWidth;
    const height = root.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const profile = currentProfile().profile;
    // La maqueta mide unos 440 puntos de alto, como una pantalla de la época; el lienzo puede dibujarla con más.
    scale = Math.max(1.5, height / 440);
    viewW = Math.round(width / scale);
    viewH = Math.round(height / scale);
    ratio = density(scale * dpr);
    source.width = Math.round(viewW * ratio);
    source.height = Math.round(viewH * ratio);
    if (renderer) {
      renderer.resize(width, height, dpr);
      // El marco y la curvatura se comen los bordes: el contenido se mete hacia dentro.
      margin = Math.round(8 + profile.margin * 20 + profile.screenRadius * 12 + profile.screenCurvature * 14 + profile.frameSize * 10);
    } else {
      crtCanvas.width = source.width;
      crtCanvas.height = source.height;
      margin = 16;
    }
    dirty = true;
  }

  // En modo ligero o con «reducir movimiento», el efecto se refresca menos: es lo que más gasta de la consola.
  const effectStep = isLightMode() || window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 / 12 : 1 / 31;

  const movingBackdrop = () => {
    const decor = paletteFor(currentProfile().name).decor;
    return (decor === "ribbon" || decor === "core" || decor === "acid") && !stillBackdrop();
  };

  const blinkPhase = (now: number) => Math.floor(now / 500) % 2;
  let lastTick = "";
  /** Lo dice el perfil; se anota al dibujar para no leerlo de disco en cada cuadro. */
  let blinking = false;
  function contentTick(now: number): string {
    const blink = blinking ? blinkPhase(now) : 0;
    const position = store.get().currentTrack ? Math.floor(getInterpolatedPositionSecs() * 2) : 0;
    const now_ = new Date();
    // El reloj de teletexto lleva segundos.
    return `${blink}|${position}|${now_.getMinutes()}|${profileName === "Teletext" ? now_.getSeconds() : 0}`;
  }

  function loop(now: number) {
    frame = requestAnimationFrame(loop);
    if (document.hidden) return;
    const time = (now - started) / 1000;
    if (Math.abs(scrollTarget - scroll) > 0.5 || Math.abs(slide) > 0.01) {
      scroll += (scrollTarget - scroll) * 0.3;
      slide *= 0.7;
      dirty = true;
    } else {
      scroll = scrollTarget;
      slide = 0;
    }
    if (categories[category]?.view?.moving?.()) dirty = true;
    // Entradas, barra que se desliza y destello, mientras duran.
    const clockNow = performance.now();
    if (clockNow - Math.max(enteredAt, opened.at) < 900 || clockNow - pressedAt < 260 || (barAt !== null && Math.abs(barTo - barAt) > 0.5)) dirty = true;
    if (time - lastDraw >= effectStep) {
      if (categories[category]?.view?.busy()) dirty = true;
      if (viewW / viewH >= 1.9 && panelMode() !== "never" && panel.busy()) dirty = true;
      const colors = paletteFor(profileName);
      if (themeFor(colors).busy?.(scene(colors))) dirty = true;
    }
    // El contenido se vuelve a dibujar solo cuando cambia algo que se ve: el cursor al parpadear y, mientras
    // suena, el segundero y la barra.
    const tick = contentTick(now);
    if (tick !== lastTick) {
      lastTick = tick;
      dirty = true;
    }
    if (time - lastDraw >= effectStep && movingBackdrop()) dirty = true;
    // Como en cool-retro-term, el efecto se refresca a saltos (unos 30 por segundo).
    if (!dirty && time - lastDraw < effectStep) return;
    lastDraw = time;
    if (dirty) {
      dirty = false;
      draw();
      if (renderer) renderer.update(source, time, ratio);
      else crtCanvas.getContext("2d")?.drawImage(source, 0, 0);
    }
    renderer?.draw(time);
  }

  // ---- Entrada ----
  function onKey(e: KeyboardEvent) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (tuning) {
      // Un desplegable abierto y los campos de texto se cierran con su propio Esc.
      if (document.querySelector(".styled-select__menu") || e.target instanceof HTMLInputElement) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeTuning();
        return;
      }
      if (e.target instanceof Node && tuning.contains(e.target)) return;
    }
    const eat = () => {
      // Que las teclas no cambien además el volumen ni adelanten la canción.
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    if (categories[category].view?.key(e)) return eat();
    if (adjusting) {
      const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (by) {
        setVolume(store.get().volume + by * VOLUME_STEP);
        return eat();
      }
      if (e.key === "Enter" || e.key === "Escape" || e.key === "Backspace") {
        adjusting = false;
        dirty = true;
        sounds.play("back");
        return eat();
      }
    }
    const page = 8;
    if (/^[0-9]$/.test(e.key) && paletteFor(profileName).decor === "teletext") {
      eat();
      if (!e.repeat) typePage(e.key);
      return;
    }
    const actions: Record<string, () => void> = {
      ArrowUp: () => move(selected - 1),
      ArrowDown: () => move(selected + 1),
      PageUp: () => move(selected - page),
      PageDown: () => move(selected + page),
      Home: () => move(0),
      End: () => move(rows.length - 1),
      ArrowLeft: () => stepTab(-1),
      ArrowRight: () => stepTab(1),
      Enter: activate,
      Backspace: () => void collapse(),
      Escape: () => {
        if (!collapse()) close();
      },
    };
    const action = actions[e.key];
    if (!action) return;
    eat();
    if (e.key !== "Enter" || !e.repeat) action();
  }

  let wheel = 0;
  function onWheel(e: WheelEvent) {
    if (tuning && e.target instanceof Node && tuning.contains(e.target)) return;
    e.preventDefault();
    // Una muesca, una casilla. Los píxeles por muesca cambian según el sistema y la velocidad elegida (con 120
    // por muesca se saltaban tres filas), así que se cuentan muescas (wheelDelta = 120 cada una). Las ruedas de
    // alta resolución y los touchpads mandan fracciones: se juntan hasta completar una.
    const raw = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
    const notches = raw ? -raw / 120 : e.deltaY / 100;
    if (!notches) return;
    if (Math.sign(notches) !== Math.sign(wheel)) wheel = 0;
    wheel += notches;
    if (Math.abs(wheel) < 1) return;
    wheel = 0;
    const step = Math.sign(notches);
    const view = categories[category].view;
    if (view) view.wheel(step);
    else if (adjusting) setVolume(store.get().volume - step * VOLUME_STEP);
    else move(selected + step);
  }

  /** Punto del ratón en el contenido (deshaciendo la curvatura) y la zona que hay debajo. */
  function hitAt(e: MouseEvent) {
    const rect = crtCanvas.getBoundingClientRect();
    let u = (e.clientX - rect.left) / rect.width;
    let v = (e.clientY - rect.top) / rect.height;
    if (renderer) [u, v] = renderer.toContent(u, v);
    const x = u * viewW;
    const y = v * viewH;
    return { x, y, hit: hits.find((z) => x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h) };
  }

  function onPointerDown(e: PointerEvent) {
    swallowClick = false;
    grab = null;
    if (e.button !== 0) return;
    const { x, y, hit } = hitAt(e);
    if (!fullscreen && y < headerBottom && !hit?.exit && !hit?.drag) grab = { x: e.clientX, y: e.clientY };
    if (!hit?.drag) return;
    crtCanvas.setPointerCapture(e.pointerId);
    dragging = { ...hit, path: store.get().currentTrack?.path };
    hit.run(x);
  }

  function onPointerUp(e: PointerEvent) {
    grab = null;
    if (!dragging) return;
    const { path } = dragging;
    dragging = null;
    swallowClick = true;
    const at = scrub;
    scrub = null;
    // Si la canción cambió a mitad del arrastre, la posición ya no vale.
    if (at !== null && e.type === "pointerup" && path === store.get().currentTrack?.path) seekTo(at);
    dirty = true;
  }

  function onMove(e: MouseEvent) {
    if (dragging) return void dragging.run(hitAt(e).x);
    // Se arrastra la ventana al moverse un poco: un clic o un doble clic en la cabecera siguen valiendo.
    if (grab && e.buttons & 1 && Math.hypot(e.clientX - grab.x, e.clientY - grab.y) > 5) {
      grab = null;
      swallowClick = true;
      void getCurrentWindow()
        .startDragging()
        .catch((err) => console.error(err));
      return;
    }
    const { hit } = hitAt(e);
    crtCanvas.style.cursor = hit ? "pointer" : "";
    crtCanvas.title = hit?.exit ? tr("Salir del modo consola") : "";
    if (!!hit?.exit === overExit && !!hit?.play === overPlay) return;
    overExit = !!hit?.exit;
    overPlay = !!hit?.play;
    dirty = true;
  }

  /** Si los dos últimos clics cayeron en el vacío (un doble clic ahí pone o quita la pantalla completa). */
  let emptyClicks = [false, false];
  /** La pantalla completa la puso el modo consola: al salir, se quita. */
  let ownFullscreen = false;

  function onClick(e: MouseEvent) {
    const { x, hit } = hitAt(e);
    emptyClicks = [emptyClicks[1], !hit && !swallowClick];
    if (!swallowClick) hit?.run(x);
    swallowClick = false;
  }

  async function syncDragRegion() {
    const screen = root;
    if (!screen) return;
    fullscreen = await isAppFullscreen().catch(() => false);
    return fullscreen;
  }

  function onDoubleClick() {
    if (!emptyClicks[0] || !emptyClicks[1]) return;
    void toggleAppFullscreen()
      .then(syncDragRegion)
      .then((full) => (ownFullscreen = !!full))
      .catch((err) => console.error(err));
  }

  /** Encender y apagar como un televisor de tubo: un punto, una raya y la imagen (y al revés). */
  const TV_ON: Keyframe[] = [
    { transform: "scale(0.004, 0.006)", filter: "brightness(7)", offset: 0 },
    { transform: "scale(1, 0.006)", filter: "brightness(6)", offset: 0.34 },
    { transform: "scale(1, 1.02)", filter: "brightness(1.8)", offset: 0.78 },
    { transform: "scale(1, 1)", filter: "brightness(1)", offset: 1 },
  ];
  const TV_OFF: Keyframe[] = [
    { transform: "scale(1, 1)", filter: "brightness(1)", opacity: 1, offset: 0 },
    { transform: "scale(1, 0.008)", filter: "brightness(5)", opacity: 1, offset: 0.45 },
    { transform: "scale(0.006, 0.006)", filter: "brightness(8)", opacity: 1, offset: 0.72 },
    { transform: "scale(0.006, 0.006)", filter: "brightness(2)", opacity: 0, offset: 1 },
  ];
  /** Termina ya un apagado a medias (se vuelve a abrir mientras se cerraba). */
  let finishClosing: (() => void) | null = null;

  async function openScreen() {
    if (root) return;
    finishClosing?.();
    root = document.createElement("div");
    root.className = "console";
    root.setAttribute("role", "application");
    root.setAttribute("aria-label", t("console.title"));
    root.tabIndex = -1;
    crtCanvas = document.createElement("canvas");
    root.append(crtCanvas);
    document.body.appendChild(root);
    root.focus();

    try {
      renderer = createCrtRenderer(crtCanvas, () => (dirty = true));
      renderer?.setProfile(currentProfile().profile);
    } catch (err) {
      console.error(err);
      renderer = null;
      // Un lienzo que ya pidió WebGL no puede dibujar en 2D: se cambia por otro.
      const plain = document.createElement("canvas");
      crtCanvas.replaceWith(plain);
      crtCanvas = plain;
    }

    categories = visibleCategories();
    tabsWrap = tabsLoop();
    profileName = baseProfile().name;
    category = Math.max(0, categories.findIndex((c) => c.id === localStorage.getItem(LAST_KEY)));
    categories[category].view?.enter();
    rows = [];
    selected = 0;
    scroll = scrollTarget = slide = 0;
    adjusting = false;
    enteredAt = -1;
    enterFrom = 1;
    barAt = null;
    started = performance.now();
    lastDraw = -1;

    const shell = document.querySelector<HTMLElement>(".app-shell");
    // La app se esconde cuando el negro ya la tapa: si no, durante el fundido se vería el escritorio.
    const hideShell = () => {
      if (!shell || !root) return;
      shell.style.opacity = "0";
      shell.setAttribute("aria-hidden", "true");
    };
    if (stillBackdrop()) hideShell();
    else {
      const screen = root;
      void Promise.allSettled(screen.getAnimations().map((a) => a.finished)).then(() => {
        if (root === screen) hideShell();
      });
      crtCanvas.animate(TV_ON, { duration: 520, delay: 90, easing: "ease-out", fill: "backwards" });
      sounds.play("on");
    }

    window.addEventListener("keydown", onKey, true);
    window.addEventListener("sonora:console-next-theme", nextTheme);
    window.addEventListener("resize", resize);
    window.addEventListener("resize", syncDragRegion);
    root.addEventListener("wheel", onWheel, { passive: false });
    crtCanvas.addEventListener("click", onClick);
    crtCanvas.addEventListener("dblclick", onDoubleClick);
    ownFullscreen = false;
    emptyClicks = [false, false];
    void syncDragRegion();
    crtCanvas.addEventListener("pointermove", onMove);
    crtCanvas.addEventListener("pointerdown", onPointerDown);
    crtCanvas.addEventListener("pointerup", onPointerUp);
    crtCanvas.addEventListener("pointercancel", onPointerUp);
    dragging = null;
    scrub = null;
    overExit = overPlay = false;
    let last = "";
    const unsubscribe = store.subscribe((s) => {
      const key = `${s.currentTrack?.path}|${s.isPlaying}|${s.shuffleEnabled}|${s.repeatMode}`;
      dirty = true;
      if (key === last) return;
      last = key;
      if (["now", "queue"].includes(categories[category].id)) void reload();
    });
    const onStorage = (e: StorageEvent) => {
      if (e.key && CONSOLE_OPTION_KEYS.includes(e.key)) {
        refreshTabs();
        resize();
        return void reload();
      }
      if (e.key !== CONSOLE_PROFILE_KEY) return;
      closeTuning();
      applyProfile();
      void reload();
    };
    window.addEventListener("storage", onStorage);
    const onFavorites = () => void reload();
    window.addEventListener("sonora:favorite-changed", onFavorites);
    cleanup = [
      () => window.removeEventListener("keydown", onKey, true),
      () => window.removeEventListener("sonora:console-next-theme", nextTheme),
      () => window.removeEventListener("resize", resize),
      () => window.removeEventListener("resize", syncDragRegion),
      () => window.removeEventListener("sonora:favorite-changed", onFavorites),
      () => window.removeEventListener("storage", onStorage),
      unsubscribe,
      () => {
        shell?.style.removeProperty("opacity");
        shell?.removeAttribute("aria-hidden");
      },
    ];

    resize();
    frame = requestAnimationFrame(loop);
    await applyFont();
    enteredAt = -1;
    await reload();
  }

  function close() {
    if (!root) return;
    cancelAnimationFrame(frame);
    categories[category]?.view?.leave();
    const screen = root;
    const picture = crtCanvas;
    const effect = renderer;
    const shown = [...cleanup];
    cleanup = [];
    renderer = null;
    tuning = null;
    // Desde ya cuenta como cerrada: el teclado y el ratón vuelven a la app.
    root = null;
    window.clearTimeout(pageTimer);
    pageEntry = "";
    if (ownFullscreen) void exitAppFullscreen();
    ownFullscreen = false;
    for (const undo of shown) undo();
    let done = false;
    const remove = () => {
      if (done) return;
      done = true;
      finishClosing = null;
      effect?.dispose();
      screen.remove();
    };
    if (stillBackdrop()) {
      sounds.close();
      return remove();
    }
    finishClosing = remove;
    sounds.play("off");
    sounds.closeSoon();
    screen.style.pointerEvents = "none";
    screen.querySelector(".console__tune")?.remove();
    const off = picture.animate(TV_OFF, { duration: 420, easing: "ease-in", fill: "forwards" });
    void off.finished
      .then(() => screen.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" }).finished)
      .then(remove, remove);
    // Con la ventana oculta las animaciones no avanzan: que la pantalla se quite igual.
    window.setTimeout(remove, 900);
  }

  return { open: openScreen, close, isOpen: () => root !== null, tune: openTuning };
}
