// Modo consola: Sonora como un menú de consola (categorías en fila, lista en columna y apartados desplegables)
// dibujado en un lienzo que se ve a través del CRT de cool-retro-term (lib/crt). Se maneja con las flechas,
// Intro, Retroceso y Esc, o con el ratón.
import { isLightMode } from "../../lib/perf-mode";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { BUILTIN_PROFILES, formatCrtProfile, parseCrtProfile, type CrtProfile } from "../../lib/crt/profiles";
import { MONOCHROME, paletteFor, type ConsolePalette } from "../../lib/crt/palettes";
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
import { createConsoleSounds } from "./console-sounds";
import { createTuningPanel } from "./console-tuning";
import "../../styles/console.css";

const PROFILE_KEY = "sonora:consoleProfile";
const CUSTOM_KEY = "sonora:consoleCustomProfiles";
const SOUNDS_KEY = "sonora:consoleSounds";
const LAST_KEY = "sonora:consoleCategory";
/** Retoques hechos en «Ajustar la pantalla», por nombre de perfil. */
const TWEAKS_KEY = "sonora:consoleTweaks";
/** Los temas que no llevan nombre de marca se muestran traducidos; el nombre guardado no cambia. */
const THEME_LABELS: Record<string, string> = {
  "Default Amber": "Ámbar de fábrica",
  "Amber Monitor": "Monitor ámbar",
  "Green Phosphor Monitor": "Monitor de fósforo verde",
  "Colour Television": "Televisor en color",
  "Worn Television": "Televisor gastado",
  "Long Persistence": "Persistencia larga",
  "Clean LCD": "LCD limpio",
  "Acid Orb": "Orbe ácido",
};
const themeLabel = (name: string) => (Object.prototype.hasOwnProperty.call(THEME_LABELS, name) ? tr(THEME_LABELS[name]) : name);

interface Item {
  id: string;
  label: string;
  detail?: string;
  /** Apartado desplegable: sus hijos se ven debajo, sangrados. */
  children?: () => Item[] | Promise<Item[]>;
  run?: () => void;
  track?: TrackRow;
  marked?: boolean;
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
}

interface CustomProfile {
  name: string;
  profile: CrtProfile;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const titleOf = (track: TrackRow) => track.title ?? track.path.split(/[\\/]/).pop() ?? "";

function customProfiles(): CustomProfile[] {
  try {
    const list = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? "[]");
    if (!Array.isArray(list)) return [];
    return list.map((p: CustomProfile) => ({ name: String(p.name), profile: { ...BUILTIN_PROFILES[0].profile, ...p.profile } }));
  } catch {
    return [];
  }
}

const allProfiles = () => [...BUILTIN_PROFILES, ...customProfiles()];

/** El perfil elegido, sin retoques. */
function baseProfile(): CustomProfile {
  const name = localStorage.getItem(PROFILE_KEY);
  return allProfiles().find((p) => p.name === name) ?? BUILTIN_PROFILES[0];
}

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

/** Las pantallas disponibles y la elegida, para escogerla desde fuera de la consola (bienvenida). */
export const consoleProfileChoices = () => allProfiles().map((p) => ({ value: p.name, label: themeLabel(p.name) }));
export const getConsoleProfileName = () => baseProfile().name;
export const setConsoleProfileName = (name: string) => localStorage.setItem(PROFILE_KEY, name);

export function createConsoleScreen() {
  let root: HTMLElement | null = null;
  let crtCanvas: HTMLCanvasElement;
  let renderer: CrtRenderer | null = null;
  const source = document.createElement("canvas");
  const ctx = source.getContext("2d")!;
  const sounds = createConsoleSounds(() => localStorage.getItem(SOUNDS_KEY) !== "0");
  let cleanup: (() => void)[] = [];

  let categories: Category[] = [];
  let category = 0;
  let rows: Row[] = [];
  let selected = 0;
  const openIds = new Set<string>();
  /** La fila elegida de cada categoría, para volver donde se estaba. */
  const remembered = new Map<string, string>();
  let loading = 0;

  // Desplazamientos suaves (en píxeles del lienzo de contenido).
  let scroll = 0;
  let scrollTarget = 0;
  let slide = 0;
  let dirty = true;
  let frame = 0;
  let started = 0;
  let lastDraw = -1;
  /** La letra del tema: familia CSS, alto, escala horizontal y alto de fila. */
  let face = { family: "monospace", size: 14, sx: 1, row: 21 };
  let fontTicket = 0;
  let scale = 2;
  let margin = 16;
  /** Zonas donde se puede hacer clic, en píxeles del contenido. */
  let hits: { x: number; y: number; w: number; h: number; run: (at: number) => void; exit?: boolean }[] = [];
  /** El ratón está sobre la X de salir. */
  let overExit = false;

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

  async function playlistSongs(path: string): Promise<TrackRow[]> {
    const parsed = (await api.loadPlaylistFile(path)) as { entries: { path: string }[] };
    const all = await getAllTracksCached();
    const byPath = new Map(all.map((track) => [track.path, track]));
    const byName = new Map(all.map((track) => [track.path.split(/[\\/]/).pop()!.toLowerCase(), track]));
    return parsed.entries
      .map((e) => byPath.get(e.path) ?? byName.get(e.path.split(/[\\/]/).pop()!.toLowerCase()))
      .filter((track): track is TrackRow => track !== undefined);
  }

  const press = (id: string) => document.querySelector<HTMLButtonElement>(id)?.click();

  function nowItems(): Item[] {
    const s = store.get();
    const track = s.currentTrack;
    const onOff = (on: boolean) => (on ? tr("Sí") : tr("No"));
    const repeat = { off: tr("No"), all: tr("Todas"), one: tr("Una") }[s.repeatMode];
    return [
      { id: "now/play", label: s.isPlaying ? tr("Pausar") : tr("Reproducir"), run: () => press("#btn-play") },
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
    const sound = localStorage.getItem(SOUNDS_KEY) !== "0";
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
      { id: "screen/import", label: tr("Cargar un perfil CRT…"), run: () => void importProfile() },
      { id: "screen/sounds", label: tr("Sonidos del menú"), detail: sound ? tr("Sí") : tr("No"), run: () => localStorage.setItem(SOUNDS_KEY, sound ? "0" : "1") },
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

  function buildCategories(): Category[] {
    return [
      { id: "now", label: tr("Ahora suena"), icon: "headphones", items: nowItems },
      { id: "songs", label: tr("Canciones"), icon: "music", items: async () => songs(await getAllTracksCached(), "songs") },
      {
        id: "playlists",
        label: tr("Playlists"),
        icon: "listMusic",
        items: () =>
          getVisiblePlaylists().map((pl) => ({
            id: `playlists/${pl.id}`,
            label: pl.name,
            children: async () => songs(await playlistSongs(pl.path).catch(() => []), `playlists/${pl.id}`, pl.id),
          })),
      },
      { id: "artists", label: tr("Artistas"), icon: "mic", items: () => grouped("artists", (s) => s.album_artist || s.artist || "") },
      { id: "albums", label: tr("Álbumes"), icon: "disc3", items: () => grouped("albums", (s) => s.album || "") },
      { id: "favorites", label: tr("Favoritas"), icon: "heart", items: async () => songs((await getAllTracksCached()).filter(isFavorite), "favorites") },
      {
        id: "queue",
        label: tr("Cola"),
        icon: "listVideo",
        items: () =>
          getFullQueueView()
            .filter((e) => !e.isPast)
            .map((e, i) => ({
              id: `queue/${i}`,
              label: titleOf(e.track),
              detail: clock(e.track.duration_secs),
              track: e.track,
              marked: e.isCurrent,
              run: () => {
                const track = jumpToQueueIndex(e.rawIndex);
                if (track) playTrackNow(track);
              },
            })),
      },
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
    const at = rows.findIndex((r) => r.id === keep);
    selected = clamp(at >= 0 ? at : selected, 0, Math.max(0, rows.length - 1));
    dirty = true;
  }

  function goTo(index: number) {
    if (index < 0 || index >= categories.length || index === category) return;
    const current = rows[selected];
    if (current) remembered.set(categories[category].id, current.id);
    slide = index - category + slide;
    category = index;
    localStorage.setItem(LAST_KEY, categories[index].id);
    rows = [];
    selected = 0;
    scroll = scrollTarget = 0;
    dirty = true;
    void reload(remembered.get(categories[index].id));
    sounds.play("category");
  }

  function move(to: number) {
    const next = clamp(to, 0, Math.max(0, rows.length - 1));
    if (next === selected) return;
    selected = next;
    dirty = true;
    sounds.play("move");
  }

  function setOpen(row: Row, value: boolean) {
    if (value) openIds.add(row.id);
    else openIds.delete(row.id);
    sounds.play(value ? "open" : "back");
    void reload(row.id);
  }

  function activate() {
    const row = rows[selected];
    if (!row) return;
    if (row.children) return setOpen(row, !row.open);
    if (!row.run) return;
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

  async function applyFont() {
    const profile = currentProfile().profile;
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
    localStorage.setItem(PROFILE_KEY, p.name);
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
    tuning.querySelector<HTMLButtonElement>(".console__tune-close")?.focus();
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
    localStorage.setItem(CUSTOM_KEY, JSON.stringify([...customProfiles().filter((p) => p.name !== name), saved]));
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

  /** El orbe del tema «Orbe ácido»: una esfera de luz con anillos, quieta, detrás de la lista. */
  function drawOrb(cx: number, cy: number, r: number) {
    ctx.save(); // hereda la opacidad de quien lo pide
    const halo = ctx.createRadialGradient(cx, cy, r * 0.6, cx, cy, r * 1.8);
    halo.addColorStop(0, "rgba(150, 255, 20, 0.22)");
    halo.addColorStop(1, "rgba(150, 255, 20, 0)");
    ctx.fillStyle = halo;
    ctx.fillRect(cx - r * 1.8, cy - r * 1.8, r * 3.6, r * 3.6);
    const ball = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.05, cx, cy, r);
    ball.addColorStop(0, "#d9ff8a");
    ball.addColorStop(0.3, "#63b400");
    ball.addColorStop(0.75, "#1b4a00");
    ball.addColorStop(1, "#0a1f00");
    ctx.fillStyle = ball;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(200, 255, 90, 0.5)";
    for (const [tilt, flat] of [[-0.5, 0.32], [0.6, 0.55], [1.5, 0.22]]) {
      ctx.beginPath();
      ctx.ellipse(cx, cy, r * 1.22, r * flat, tilt, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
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

  function draw() {
    const { width: w, height: h } = source;
    blinking = currentProfile().profile.blinkingCursor;
    const colors = paletteFor(currentProfile().name);
    hits = [];
    ctx.clearRect(0, 0, w, h);
    ctx.textBaseline = "middle";
    const left = margin;
    const right = w - margin;

    if (colors.decor === "orb") {
      // Abajo a la derecha y atenuado: que no le quite contraste a la lista.
      ctx.globalAlpha = 0.55;
      drawOrb(w * 0.78, h * 0.66, h * 0.22);
      ctx.globalAlpha = 1;
    }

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

    // Categorías: la elegida siempre en el mismo sitio; las demás corren a los lados.
    const anchor = Math.round(Math.max(left + 40, w * 0.2));
    // Que quepan todas entre los bordes: el cristal curvo se comía la última.
    const gap = clamp(Math.floor((right - anchor - 17) / Math.max(1, categories.length - 1)), 56, 92);
    const barY = margin + 44;
    categories.forEach((c, i) => {
      const x = Math.round(anchor + (i - category + slide) * gap);
      const active = i === category;
      const size = active ? 34 : 24;
      // Las que no caben enteras no se dibujan a medias.
      if (x - size / 2 < left - 8 || x + size / 2 > right) return;
      const color = colors.categories[i % colors.categories.length];
      ctx.globalAlpha = active ? 1 : 0.45;
      const image = iconImage(c.icon, color);
      if (image.complete && image.naturalWidth) ctx.drawImage(image, x - size / 2, barY - size / 2, size, size);
      if (active) {
        ctx.textAlign = "center";
        ctx.font = font(-1);
        ctx.fillStyle = color;
        put(c.label, x, barY + 30);
      }
      ctx.globalAlpha = 1;
      hits.push({ x: x - gap / 2, y: barY - 22, w: gap, h: 60, run: () => goTo(i) });
    });

    // Lista.
    const footer = 50;
    const top = barY + 48;
    const rowH = face.row;
    const visible = Math.max(1, Math.floor((h - margin - footer - top) / rowH));
    // Solo filas enteras.
    const bottom = top + visible * rowH;
    const maxScroll = Math.max(0, rows.length - visible) * rowH;
    // La elegida se mantiene hacia el primer tercio.
    scrollTarget = clamp((selected - Math.floor(visible / 3)) * rowH, 0, maxScroll);

    const track = store.get().currentTrack;
    const art = category === 0 && track ? coverFor(track) : null;
    const artSide = art ? Math.min(bottom - top, Math.floor(w * 0.32)) : 0;
    const listX = anchor - 24;
    const listRight = art ? right - artSide - 20 : right;
    if (art) ctx.drawImage(art, right - artSide, top, artSide, artSide);

    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, listRight - left, bottom - top);
    ctx.clip();
    ctx.font = font();
    const first = Math.max(0, Math.floor(scroll / rowH));
    for (let i = first; i < rows.length && i <= first + visible; i++) {
      const row = rows[i];
      const y = Math.round(top + i * rowH - scroll);
      const x = listX + row.depth * 18;
      const chosen = i === selected;
      if (chosen) {
        // Barra tenue con un borde encendido y el texto a plena luz: una barra brillante derramaba su resplandor
        // sobre las letras y en los temas de fósforo apenas se leían.
        ctx.fillStyle = colors.bar;
        ctx.fillRect(x - 18, y + 1, listRight - x + 18, rowH - 2);
        ctx.fillStyle = colors.barEdge;
        ctx.fillRect(x - 18, y + 1, 4, rowH - 2);
      }
      ctx.font = font(0, chosen);
      ctx.textAlign = "left";
      ctx.globalAlpha = chosen ? 1 : row.run || row.children ? 0.85 : 0.5;
      const mark = row.children ? (row.open ? "▾" : "▸") : row.marked ? "●" : "";
      ctx.fillStyle = colors.mark;
      if (mark) put(mark, x - 14, y + rowH / 2);
      ctx.fillStyle = chosen && colors !== MONOCHROME ? "#ffffff" : colors.text;
      const detail = row.detail ?? "";
      const detailWidth = detail ? measure(detail) + 16 : 0;
      const label = fit(row.label, listRight - x - detailWidth - 8);
      put(label, x, y + rowH / 2);
      // El cursor de terminal de los temas que lo llevan: un bloque que parpadea tras la fila elegida.
      if (chosen && blinking && blinkPhase(performance.now()) === 0) {
        ctx.fillRect(x + measure(label) + 3, y + 4, 7 * face.sx, rowH - 8);
      }
      if (detail) {
        ctx.textAlign = "right";
        ctx.fillStyle = colors.detail;
        put(detail, listRight - 6, y + rowH / 2);
      }
      ctx.globalAlpha = 1;
      if (y >= top - 2 && y + rowH <= bottom + 2) {
        hits.push({
          x: x - 18,
          y,
          w: listRight - x + 18,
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
    if (!rows.length && !loading) return;
    if (!rows.length) {
      ctx.textAlign = "left";
      ctx.font = font();
      ctx.globalAlpha = 0.5;
      put(tr("Aquí no hay nada todavía."), listX, top + rowH / 2);
      ctx.globalAlpha = 1;
    }
    if (rows.length > visible) {
      ctx.globalAlpha = 0.45;
      ctx.textAlign = "right";
      ctx.font = font(-3);
      put(`${selected + 1}/${rows.length}`, right, bottom + 6);
      ctx.globalAlpha = 1;
    }

    // Lo que suena.
    const footY = h - margin - 30;
    ctx.textAlign = "left";
    ctx.font = font();
    if (message) {
      put(fit(message, right - left), left, footY + 4);
    } else if (track) {
      const position = getInterpolatedPositionSecs();
      const line = `${store.get().isPlaying ? "▶" : "❚❚"}  ${titleOf(track)}${track.artist ? ` — ${track.artist}` : ""}`;
      put(fit(line, right - left), left, footY + 4);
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
        run: (at) => {
          const position = clamp((at - left) / barW, 0, 1) * track.duration_secs;
          setKnownPosition(position);
          void api.seekTo(position);
          dirty = true;
        },
      });
    }
  }

  // ---- Tamaño y bucle ----
  function resize() {
    if (!root) return;
    const width = root.clientWidth;
    const height = root.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const profile = currentProfile().profile;
    // El contenido se dibuja a unos 440 puntos de alto, como una pantalla de la época.
    scale = Math.max(1.5, height / 440);
    source.width = Math.round(width / scale);
    source.height = Math.round(height / scale);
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

  const blinkPhase = (now: number) => Math.floor(now / 500) % 2;
  let lastTick = "";
  /** Lo dice el perfil; se anota al dibujar para no leerlo de disco en cada cuadro. */
  let blinking = false;
  function contentTick(now: number): string {
    const blink = blinking ? blinkPhase(now) : 0;
    const position = store.get().currentTrack ? Math.floor(getInterpolatedPositionSecs() * 2) : 0;
    return `${blink}|${position}|${new Date().getMinutes()}`;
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
    // El contenido se vuelve a dibujar solo cuando cambia algo que se ve: el cursor al parpadear y, mientras
    // suena, el segundero y la barra.
    const tick = contentTick(now);
    if (tick !== lastTick) {
      lastTick = tick;
      dirty = true;
    }
    // Como en cool-retro-term, el efecto se refresca a saltos (unos 30 por segundo).
    if (!dirty && time - lastDraw < effectStep) return;
    lastDraw = time;
    if (dirty) {
      dirty = false;
      draw();
      if (renderer) renderer.update(source, time);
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
    const page = 8;
    const actions: Record<string, () => void> = {
      ArrowUp: () => move(selected - 1),
      ArrowDown: () => move(selected + 1),
      PageUp: () => move(selected - page),
      PageDown: () => move(selected + page),
      Home: () => move(0),
      End: () => move(rows.length - 1),
      ArrowLeft: () => goTo(category - 1),
      ArrowRight: () => goTo(category + 1),
      Enter: activate,
      Backspace: () => void collapse(),
      Escape: () => {
        if (!collapse()) close();
      },
    };
    const action = actions[e.key];
    if (!action) return;
    // Que las flechas no cambien además el volumen ni adelanten la canción.
    e.preventDefault();
    e.stopImmediatePropagation();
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
    move(selected + Math.sign(notches));
  }

  /** Punto del ratón en el contenido (deshaciendo la curvatura) y la zona que hay debajo. */
  function hitAt(e: MouseEvent) {
    const rect = crtCanvas.getBoundingClientRect();
    let u = (e.clientX - rect.left) / rect.width;
    let v = (e.clientY - rect.top) / rect.height;
    if (renderer) [u, v] = renderer.toContent(u, v);
    const x = u * source.width;
    const y = v * source.height;
    return { x, hit: hits.find((z) => x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h) };
  }

  function onMove(e: MouseEvent) {
    const { hit } = hitAt(e);
    crtCanvas.style.cursor = hit ? "pointer" : "";
    crtCanvas.title = hit?.exit ? tr("Salir del modo consola") : "";
    if (!!hit?.exit === overExit) return;
    overExit = !overExit;
    dirty = true;
  }

  function onClick(e: MouseEvent) {
    const { x, hit } = hitAt(e);
    if (hit) hit.run(x);
    // Un clic en cualquier otro punto de la pantalla pausa o reanuda.
    else if (!tuning && store.get().currentTrack) press("#btn-play");
  }

  async function openScreen() {
    if (root) return;
    root = document.createElement("div");
    root.className = "console";
    root.setAttribute("role", "application");
    root.setAttribute("aria-label", t("console.title"));
    root.tabIndex = -1;
    crtCanvas = document.createElement("canvas");
    const drag = document.createElement("div");
    drag.className = "console__drag";
    drag.setAttribute("data-tauri-drag-region", "");
    root.append(crtCanvas, drag);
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

    categories = buildCategories();
    category = Math.max(0, categories.findIndex((c) => c.id === localStorage.getItem(LAST_KEY)));
    rows = [];
    selected = 0;
    scroll = scrollTarget = slide = 0;
    started = performance.now();
    lastDraw = -1;

    const shell = document.querySelector<HTMLElement>(".app-shell");
    if (shell) {
      shell.style.opacity = "0";
      shell.setAttribute("aria-hidden", "true");
    }

    window.addEventListener("keydown", onKey, true);
    window.addEventListener("sonora:console-next-theme", nextTheme);
    window.addEventListener("resize", resize);
    root.addEventListener("wheel", onWheel, { passive: false });
    crtCanvas.addEventListener("click", onClick);
    crtCanvas.addEventListener("mousemove", onMove);
    overExit = false;
    let last = "";
    const unsubscribe = store.subscribe((s) => {
      const key = `${s.currentTrack?.path}|${s.isPlaying}|${s.shuffleEnabled}|${s.repeatMode}`;
      dirty = true;
      if (key === last) return;
      last = key;
      if (["now", "queue"].includes(categories[category].id)) void reload();
    });
    const onFavorites = () => void reload();
    window.addEventListener("sonora:favorite-changed", onFavorites);
    cleanup = [
      () => window.removeEventListener("keydown", onKey, true),
      () => window.removeEventListener("sonora:console-next-theme", nextTheme),
      () => window.removeEventListener("resize", resize),
      () => window.removeEventListener("sonora:favorite-changed", onFavorites),
      unsubscribe,
      () => {
        shell?.style.removeProperty("opacity");
        shell?.removeAttribute("aria-hidden");
      },
    ];

    resize();
    frame = requestAnimationFrame(loop);
    await applyFont();
    await reload();
  }

  function close() {
    if (!root) return;
    cancelAnimationFrame(frame);
    for (const undo of cleanup) undo();
    cleanup = [];
    renderer?.dispose();
    renderer = null;
    tuning = null;
    sounds.close();
    root.remove();
    root = null;
  }

  return { open: openScreen, close, isOpen: () => root !== null };
}
