// @ts-nocheck
// Del motor de nts-desktop-wmp (MIT, Ata Tuna), commit 12b3e9ca8af8. Cambios de Sonora anotados en NOTICE.md.
// The skin engine: draws a skin's first view, runs its scripts against the
// WMP object model (runtime.ts), and drives the player through its controls.
//
// Everything is painted back to front on one canvas the size of the view, so
// the window shape is the opaque pixels of the skin's images, and a subview's
// clippingColor is a compositing step. Element semantics follow Microsoft's
// skin reference (learn.microsoft.com/windows/win32/wmp/skin-programming-reference).
const CHANNELS: { title: string }[] = []; // Sonora: la lista llega con el estado
import { constants, type Node } from "./wms.ts";
import { clearInterval, clearTimeout, performance, queueMicrotask, requestAnimationFrame, setInterval, setTimeout } from "../natives";
import { average, css, firstAt, keyed, mappedElement, mix, overlay, parseColor, plainBox, playingColors, rgbAt, runs, samePixels, sliderAt, sliderSize, stripes, textOn, thumb, tiles, type Pixels } from "./pixels.ts";
import { ALBUM_ART, drawEffect, EFFECTS, effectIndex, type Frame, type Memory } from "./effects.ts";
import type { Library } from "./library.ts";
import { baseName, filePath } from "./wmz.ts";
import { calls, clock, comCalls, CONSTANTS, OS_MEDIA_CHANGING, OS_MEDIA_OPEN, objects, playState, resImage, resScript, resString, wmpObject, type Host } from "./runtime.ts";

/** A text showing the current item's name, title or author. */
const TITLE = /currentmedia\.(name\b|getiteminfo\(\s*["'](title|author)["'])/i;
export type Img = Pixels & { bitmap: CanvasImageSource };
/** The host's state message (docs/decisions.md, ATA-109). */
export type State = {
  playState: "playing" | "buffering" | "reconnecting" | "paused" | "stopped";
  channel: number;
  title: string;
  /** The current item's stream or page (player.URL). */
  url: string;
  /** player.currentMedia's item info: the show and where it comes from. */
  author: string;
  location: string;
  /** The page a double click on the title opens: a pick's episode page on nts.live, or "". */
  link: string;
  /** The playlist's titles; `channel` is the current one's index. */
  items: string[];
  /** The playlist's header rows, which never play (ATA-208). */
  headers?: number[];
  time: number;
  duration: number;
  volume: number;
  mute: boolean;
  balance: number;
  eq: number[];
  /** Sonora: aleatorio, repetir y el ajuste de ecualizador elegido (-1 = ninguno). */
  shuffle?: boolean;
  loop?: boolean;
  preset?: number;
  /** Sonora: las estrellas de la canción (0–5). */
  rating?: number;
  level: number;
  /** Whether other windows hide the player: scrolling text stops then (ATA-191). */
  covered?: boolean;
};
export type Send = (msg: { type: string; [k: string]: unknown }) => void;

/** The playlist's scroll bar width, in px: WMP's list draws Windows' own, about this wide at 96 dpi. */
const BAR = 16;

type Kind = "container" | "button" | "group" | "element" | "slider" | "custom" | "progress" | "text" | "effects" | "playlist" | "listbox" | "editbox" | "video" | "none";

// Drawn later or never: the other playlists need menus. Sonora: `<video>` shows the cover art.
const NOT_YET = new Set(["dropdownplaylist"]);
// Elements with nothing to draw.
// Sonora: `popup` no se dibuja, pero sus guiones lo llenan y lo abren.
const SILENT = new Set(["player", "network", "mediacenter", "equalizersettings", "videosettings", "theme", "popup"]);

function kindOf(tag: string): Kind {
  if (tag === "view" || tag === "subview") return "container";
  if (tag === "buttongroup") return "group";
  if (tag === "customslider") return "custom";
  if (tag === "progressbar") return "progress";
  // Sonora: algunas skins llaman `visualization` al área de efectos.
  if (tag === "effects" || tag === "wmpeffects" || tag === "visualization") return "effects";
  if (tag === "video" || tag === "wmpvideo") return "video";
  // `itemsplaylist` es la lista de las skins más viejas.
  if (tag === "playlist" || tag === "itemsplaylist") return "playlist";
  // Sonora: la lista de playlists y la caja del buscador de algunas skins (Alienware).
  if (tag === "listbox" || tag === "editbox") return tag;
  if (tag.endsWith("button")) return "button"; // button, imagebutton, playbutton, …
  if (tag.endsWith("element")) return "element"; // buttonelement, playelement, …
  if (tag.endsWith("slider")) return "slider"; // slider, seekslider, volumeslider, …
  if (tag.endsWith("text")) return "text"; // text, statustext, currentpositiontext, …
  return "none";
}

const HANDLER = /^on|_onchange$|^(playstatechange|openstatechange|statuschange|mediachange|modechange|disconnect)$/;
const BINDING = /^\s*(jscript|wmpprop|wmpenabled|wmpdisabled):\s*([\s\S]*?)[\s;]*$/i;
/** The bindings that follow their target. A `jscript:` value is worked out once, at load (ATA-219). */
const FOLLOWS = /^\s*(wmpprop|wmpenabled|wmpdisabled):/i;

class El {
  readonly kind: Kind;
  readonly kids: El[] = [];
  /** For the named variants: "play" for playbutton or playelement, and so on. */
  readonly role: string;
  /** Negative values draw behind the parent's background, showing through
   * its transparencyColor. */
  readonly z: number;
  hover = false;
  /** Held down by the pointer. */
  down = false;
  /** A slider's value while the user drags it. */
  dragValue: number | null = null;
  /** Lo que daba un enlace `wmpprop:` cuando un guion escribió encima (ver `value`). */
  over = new Map<string, unknown>();
  /** Properties set by script, lower-case. They win over the markup. */
  readonly props = new Map<string, unknown>();
  /** Geometry as it was at load, before any script ran: alignment moves
   * and stretches elements by how far their parent has grown since. */
  readonly design = new Map<string, number>();
  /** `jscript:` values, by attribute, as worked out at load. */
  readonly once = new Map<string, { ok: boolean; v?: unknown }>();
  private memo = new Map<string, number>();
  private memoGen = -1;
  // Reused offscreen canvases, one per purpose.
  private canvases = new Map<string, HTMLCanvasElement>();
  api: object | null = null;
  /** An effects element's peaks and trails. */
  readonly memory: Memory = { peaks: [], trail: null, milk: null };
  move: ReturnType<typeof setTimeout> | null = null;
  fade: ReturnType<typeof setTimeout> | null = null;
  /** A playlist's average colour under it, when it names no background (Skin.draw). */
  under: number | null = null;
  /** Sonora: las opciones de un `<popup>`. */
  items?: string[];

  readonly node: Node;
  readonly parent: El | null;
  readonly skin: Skin;

  constructor(node: Node, parent: El | null, skin: Skin) {
    this.node = node;
    this.parent = parent;
    this.skin = skin;
    this.kind = kindOf(node.tag);
    this.z = skin.num(this, "zindex") ?? 0;
    // A plain slider bound to the volume is a volume slider, and so on.
    const bound = /^wmpprop:player\.(?:settings\.(volume|balance)|controls\.(currentposition))$/i.exec(node.attrs.value ?? "");
    this.role = bound ? (bound[1] ?? "seek").toLowerCase() : node.tag.replace(/(button|element|slider|text)$/, "");
    // A button whose down state is the player's mute is a mute button (9SeriesDefault's bMute).
    if (/^wmpprop:player\.settings\.mute$/i.test(node.attrs.down ?? "")) this.role = "mute";
    if (NOT_YET.has(node.tag)) skin.log(`<${node.tag}> is not drawn yet`);
    if (this.kind === "none" || this.kind === "element" && parent?.kind !== "group") return;
    const adopt = (child: Node) => {
      // An unknown wrapper is skipped, but what it wraps is still drawn.
      if (kindOf(child.tag) === "none" && !SILENT.has(child.tag) && !NOT_YET.has(child.tag)) {
        skin.log(`unknown element <${child.tag}>, skipped`);
        child.children.forEach(adopt);
      } else this.kids.push(new El(child, this, skin));
    };
    node.children.forEach(adopt);
    this.kids.sort((a, b) => a.z - b.z); // stable: equal zIndex keeps document order
  }

  attr(name: string): string | undefined {
    return this.node.attrs[name];
  }

  /** Whether a property is set, by the markup or by script. */
  has(name: string): boolean {
    return this.props.has(name) || this.attr(name) !== undefined;
  }

  /** A colour attribute, evaluated like any other (`jscript:NormalTextColor`).
   * `auto` reads the image it keys: the clippingImage for clippingColor,
   * else the image or the backgroundImage. */
  color(name: string): number | null {
    // Sonora: un clippingColor declarado en <theme> vale para las ventanas que no traen el suyo (TitlebarXP).
    const value = this.skin.str(this, name) || (name === "clippingcolor" && this === this.skin.view ? this.skin.themeAttr(name) : undefined);
    if (value?.trim().toLowerCase() !== "auto") return parseColor(value);
    const image = (name === "clippingcolor" && this.img("clippingimage")) || this.img("image") || this.img("backgroundimage");
    return parseColor(value, image);
  }

  img(name: string): Img | undefined {
    return this.skin.image(this.skin.str(this, name));
  }

  canvas(purpose: string, w: number, h: number): CanvasRenderingContext2D {
    let c = this.canvases.get(purpose);
    if (!c) this.canvases.set(purpose, (c = document.createElement("canvas")));
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, w, h);
    return g;
  }

  // Geometry. A number set by script wins; a `wmpprop:` binding follows its
  // target; a plain number, or a `jscript:` value worked out at load, moves
  // with its alignment as the parent grows, as in WMP (ATA-219).
  geo(name: "left" | "top" | "width" | "height"): number {
    const set = Number(this.props.get(name) ?? NaN);
    if (Number.isFinite(set)) return Math.round(set);
    // Text with no width fits what it shows now, which changes (the clock).
    if (name === "width" && this.kind === "text" && this.attr("width") === undefined) return this.natural(name);
    if (this.memoGen !== this.skin.gen) {
      this.memo.clear();
      this.memoGen = this.skin.gen;
    }
    let v = this.memo.get(name);
    if (v === undefined) {
      this.memo.set(name, 0); // an expression that loops back to itself reads 0
      const raw = this.attr(name);
      v = Math.round(this.skin.num(this, name) ?? this.natural(name));
      if (!this.design.has(name)) this.design.set(name, v);
      else if (raw !== undefined ? !FOLLOWS.test(raw) : this.alignedBare(name)) v += this.shift(name);
      // Un relleno repetido colgado de otra pieza (`top="wmpprop:…"`) y sin alto propio llega hasta abajo, donde lo
      // tapa la esquina (los laterales de la lista de Alienware).
      if (raw === undefined && name === "height" && this.parent && !this.alignment(name) && this.skin.bool(this, "backgroundtiled", false) && FOLLOWS.test(this.attr("top") ?? ""))
        v = Math.max(v, this.parent.geo(name) - this.geo("top"));
      this.memo.set(name, v);
    }
    return v;
  }
  get x() { return this.geo("left"); }
  get y() { return this.geo("top"); }
  get w() { return this.geo("width"); }
  get h() { return this.geo("height"); }

  /** Sin el dato en el marcado también se estira (si el tamaño es el de su imagen) o sigue al borde derecho o de
   * abajo: así están hechos los marcos que crecen (la lista de la skin de Alienware). Lo centrado ya sale solo. */
  private alignedBare(name: "left" | "top" | "width" | "height"): boolean {
    if (name === "width" || name === "height") return this.kind === "container" && this.img("backgroundimage") !== undefined;
    return ["right", "bottom"].includes(this.alignment(name));
  }

  private alignment(name: string): string {
    const horizontal = name === "left" || name === "width";
    return this.skin.str(this, horizontal ? "horizontalalignment" : "verticalalignment").trim().toLowerCase();
  }

  /** How far `horizontalAlignment` or `verticalAlignment` moves or
   * stretches this element, given how much its parent has grown since load. */
  private shift(name: "left" | "top" | "width" | "height"): number {
    const p = this.parent;
    if (!p) return 0;
    const size = name === "left" || name === "width" ? "width" : "height";
    const grown = p.geo(size) - (p.design.get(size) ?? p.geo(size));
    const align = this.alignment(name);
    if (name === size) return align === "stretch" ? grown : 0;
    return align === "right" || align === "bottom" ? grown : align === "center" ? Math.round(grown / 2) : 0;
  }

  /** The size an element takes when its attributes do not give one. */
  private natural(name: string): number {
    if (name === "left" || name === "top") {
      // Centred, with no position given: in the middle of the parent (Classic's logo).
      const size = name === "left" ? "width" : "height";
      return this.parent && this.alignment(name) === "center" ? Math.round((this.parent.geo(size) - this.geo(size)) / 2) : 0;
    }
    const pick = (img: { width: number; height: number } | undefined) => img && (name === "width" ? img.width : img.height);
    let size: number | undefined;
    // A slider with only a thumb keeps the thumb's size; how WMP draws one is not known.
    if (this.kind === "slider") size = pick(sliderSize((n) => this.img(n)) ?? this.img("thumbimage"));
    else if (this.kind === "container" || this.kind === "progress") size = pick(this.img("backgroundimage"));
    else if (this.kind === "button") size = pick(this.img("image"));
    else if (this.kind === "group") size = pick(this.img("mappingimage")) ?? pick(this.img("image"));
    else if (this.kind === "custom") size = pick(this.img("positionimage"));
    else if (this.kind === "text") size = name === "width" ? this.textWidth() + 2 : Math.ceil(this.fontPx() * 1.25);
    // Sonora: una lista plegada mide un renglón; una subvista de color liso sin ese lado, lo que ocupen sus piezas
    // (las listas desplegables de «compact» tapaban toda la skin de negro).
    if (size === undefined && this.dropdown && name === "height") return this.rowHeight();
    if (size === undefined && this.kind === "container" && this.parent && this.color("backgroundcolor") !== null)
      return this.kids.reduce((most, kid) => Math.max(most, name === "width" ? kid.x + kid.w : kid.y + kid.h), 0);
    // Anything else, and a subview with no image, fills its parent.
    return size ?? (this.parent ? this.parent.geo(name as "width" | "height") : 0);
  }

  /** Sonora: una `<playlist>` sin sus renglones a la vista es el desplegable para elegir lista. */
  get dropdown(): boolean {
    return this.kind === "playlist" && !this.skin.bool(this, "playlistitemsvisible", true);
  }
  /** La lista elegida en él. */
  listName = "";

  /** Sonora: el alto del renglón de arriba para cambiar de lista (`dropDownVisible`), o 0 si no lo lleva o casi no cabe. */
  get header(): number {
    if (this.kind !== "playlist" || this.dropdown || !this.skin.bool(this, "dropdownvisible", false)) return 0;
    const row = this.rowHeight();
    return this.h >= row * 3 ? row : 0;
  }

  textWidth(): number {
    const g = this.skin.measure;
    g.font = this.font();
    return Math.ceil(g.measureText(this.text()).width);
  }

  get visible(): boolean {
    // Sonora: la ventana entera siempre se ve, aunque la skin la declare `visible="false"` (la del gnomo).
    return !this.parent || this.skin.bool(this, "visible", true);
  }

  get enabled(): boolean {
    // The named transport controls follow the player, whatever the skin says.
    const auto = this.skin.controlEnabled(this.role);
    if (auto !== null && this.interactive()) return auto;
    return this.skin.bool(this, "enabled", true) && (this.parent?.kind !== "group" || this.parent.enabled);
  }

  // Text.
  fontPx(): number {
    // Points to pixels at 96 dpi, rounded as GDI does.
    return Math.round(((this.skin.num(this, "fontsize") ?? 8) * 96) / 72);
  }

  font(): string {
    const style = this.skin.str(this, this.hover && this.has("hoverfontstyle") ? "hoverfontstyle" : "fontstyle").toLowerCase();
    const face = this.skin.str(this, "fontface") || this.skin.str(this, "fonttype") || "Tahoma";
    return `${style.includes("italic") ? "italic " : ""}${style.includes("bold") ? "bold " : ""}${this.fontPx()}px "${face}", Tahoma, sans-serif`;
  }

  text(): string {
    if (this.role === "currentposition") return this.skin.elapsed();
    if (this.role === "status") return this.skin.status();
    if (this.role === "duration") return this.skin.state.duration > 0 ? clock(this.skin.state.duration) : "";
    return this.skin.str(this, "value");
  }

  // Sliders.
  range(): [number, number, number] {
    const role = this.role;
    const min = this.skin.num(this, "min") ?? (role === "balance" ? -100 : 0);
    const { volume, balance, time, duration } = this.skin.state;
    // A seek slider runs from 0 to the pick's length, in seconds, as WMP's does.
    const max = this.skin.num(this, "max") ?? (role === "seek" && duration > 0 ? duration : 100);
    let value = this.dragValue ?? this.skin.num(this, "value");
    if (value === null)
      value =
        role === "volume" ? min + volume * (max - min)
        : role === "balance" ? min + ((balance + 1) / 2) * (max - min)
        : role === "seek" && duration > 0 ? min + (time / duration) * (max - min)
        : min;
    return [min, max, Math.min(max, Math.max(min, value))];
  }

  fraction(): number {
    const [min, max, v] = this.range();
    return max > min ? (v - min) / (max - min) : 0;
  }

  vertical(): boolean {
    return this.skin.str(this, "direction").toLowerCase() === "vertical";
  }

  /** The slider track: the element inset by borderSize at each end. */
  track(): { from: number; span: number } {
    const border = this.skin.num(this, "bordersize") ?? 0;
    return { from: border, span: Math.max(0, (this.vertical() ? this.h : this.w) - 2 * border) };
  }

  /** Pressed, or held down: by the pointer, by its `down` property (a sticky
   * click, a script, a binding), or by the player's mute. */
  shownDown(): boolean {
    if (this.role === "mute" && !this.has("down")) return this.down || this.skin.state.mute;
    // Sonora: un botón de aleatorio o repetir sigue al reproductor, salvo que un guion le haya puesto `down`.
    const mode = this.mode();
    if (mode && !this.props.has("down")) return this.down || !!this.skin.state[mode];
    return this.down || this.skin.bool(this, "down", false);
  }

  /** "shuffle" o "loop" si el elemento es un botón de aleatorio o repetir. */
  mode(): "shuffle" | "loop" | null {
    if (this.role === "shuffle") return "shuffle";
    if (this.role === "repeat") return "loop";
    const m = /player\.settings\.getmode\s*\(\s*['"](shuffle|loop)['"]/i.exec(this.node.attrs.down ?? "");
    return m ? (m[1]!.toLowerCase() as "shuffle" | "loop") : null;
  }

  tooltip(): string {
    const pick = (name: string) => this.skin.str(this, name);
    // Los botones predefinidos (cerrar, siguiente…) traían su texto puesto por Windows Media Player.
    return (this.shownDown() && pick("downtooltip")) || pick("uptooltip") || pick("tooltip") || (["button", "element", "slider", "custom"].includes(this.kind) && this.skin.labels[this.role]) || "";
  }

  interactive(): boolean {
    // Text and visualisations take clicks only if the skin handles them.
    return ["button", "element", "slider", "custom"].includes(this.kind) || ((this.kind === "text" || this.kind === "effects") && this.has("onclick"));
  }

  /** The image to show for the element's state; falls back to `image`. */
  stateImage(owner: El): Img | undefined {
    const pick = (...names: string[]) => names.map((n) => owner.img(n)).find(Boolean);
    if (!this.enabled) return pick("disabledimage", "image");
    if (this.shownDown() && this.hover) return pick("hoverdownimage", "downimage", "image");
    if (this.shownDown()) return pick("downimage", "image");
    if (this.hover) return pick("hoverimage", "image");
    return pick("image");
  }

  // Painting. `g` has its origin at the parent's top-left.
  paint(g: CanvasRenderingContext2D) {
    if (!this.visible || this.kind === "none" || this.kind === "element") return;
    // Visualisations and text are drawn inside the window's shape, not part of it.
    if (this.skin.shaping && (this.kind === "effects" || this.kind === "text" || this.kind === "video")) {
      // Sonora: con `windowed`, la visualización era una ventana aparte y se veía aunque debajo no hubiera skin.
      if (this.kind === "effects" && this.skin.bool(this, "windowed", false)) g.fillRect(this.x, this.y, this.w, this.h);
      return;
    }
    const alpha = this.skin.num(this, "alphablend");
    g.save();
    if (alpha !== null) g.globalAlpha = Math.min(1, Math.max(0, alpha / 255));
    if (this.kind === "container") this.paintContainer(g);
    else if (this.kind === "button") this.paintButton(g);
    else if (this.kind === "group") this.paintGroup(g);
    else if (this.kind === "slider") this.paintSlider(g);
    else if (this.kind === "custom") this.paintCustom(g);
    else if (this.kind === "progress") this.paintProgress(g);
    else if (this.kind === "text") this.paintText(g);
    else if (this.kind === "playlist" || (this.kind === "listbox" && !this.skin.bool(this, "popup", false))) {
      if (this.skin.lists) this.skin.lists.push(this);
      else this.paintPlaylist(g);
    }
    // La caja de texto es un <input> de verdad puesto encima (ver `placeInputs`); aquí solo se anota.
    else if (this.kind === "editbox") this.skin.edits.push(this);
    else if (this.kind === "effects") this.paintEffects(g);
    else if (this.kind === "video") this.paintVideo(g);
    g.restore();
  }

  /** Draws `img` with its transparencyColor (the element's, or `owner`'s) cut out. */
  drawImage(g: CanvasRenderingContext2D, img: Img | undefined, x: number, y: number, owner: El = this) {
    if (img) g.drawImage(this.skin.keyedImage(img, owner.keyColor()), x, y);
  }

  // Sonora: un botón también se recorta con su clippingImage o su clippingColor (los GIF magenta de las
  // skins militares).
  private paintButton(g: CanvasRenderingContext2D) {
    const img = this.stateImage(this);
    const clipColor = this.color("clippingcolor");
    if (!img || clipColor === null) return this.drawImage(g, img, this.x, this.y);
    const clipImg = this.img("clippingimage");
    if (!clipImg) return void g.drawImage(this.skin.keyedImage(img, this.keyColor(), clipColor), this.x, this.y);
    const part = this.canvas("button", img.width, img.height);
    part.drawImage(this.skin.keyedImage(img, this.keyColor()), 0, 0);
    part.globalCompositeOperation = "destination-out";
    part.drawImage(this.skin.maskImage(clipImg, [clipColor]), 0, 0);
    part.globalCompositeOperation = "source-over";
    g.drawImage(part.canvas, this.x, this.y);
  }

  /** En botones, grupos y deslizadores dibujados, el magenta puro es hueco aunque la skin no lo diga: es el color que
   * Windows Media Player usaba para eso, y varias lo dejan sin declarar (Alienware, la galleta, World of Warcraft). */
  private keyColor(): number | null {
    return this.color("transparencycolor") ?? (["group", "button", "custom"].includes(this.kind) ? 0xff00ff : null);
  }

  private paintContainer(g: CanvasRenderingContext2D) {
    const { w, h } = this;
    if (w <= 0 || h <= 0) return;
    // Back to front: the backgroundColor, which shows through the
    // background's transparencyColor (bluegrid's black screen; with a
    // clippingColor and no backgroundColor it is black, as circle's digit
    // slots show); children with a negative zIndex, on the parent's surface
    // and not clipped to this one (Asimov_Radio's head hangs below the radio
    // that holds it); the background with its holes; the other children.
    const bg = this.img("backgroundimage");
    const clipColor = this.color("clippingcolor");
    const clipImg = this.img("clippingimage") ?? bg;
    const clip = clipColor !== null && clipImg ? this.skin.maskImage(clipImg, [clipColor]) : null;
    const tiled = this.skin.bool(this, "backgroundtiled", false);
    const resized = this.skin.bool(this, "resizebackgroundimage", false);
    const cut = (c: CanvasRenderingContext2D) => {
      if (!clip) return;
      c.save();
      c.globalCompositeOperation = "destination-out";
      // Sonora: el recorte sigue al fondo. En mosaico se repite (Gorillaz salía sobre su verde) y, en la vista, lo
      // que queda fuera de la imagen tampoco es skin (Tomb Raider salía con una escuadra negra).
      if (tiled && clipImg === bg) {
        c.fillStyle = c.createPattern(clip, "repeat")!;
        c.fillRect(0, 0, w, h);
      } else {
        c.drawImage(clip, 0, 0);
        // Lo mismo en un panel sin color propio: el negro es para sus huecos, no para lo que la imagen no llega a
        // cubrir (el cajón de «compact» asomaba como una franja negra).
        if ((!this.parent || !this.has("backgroundcolor")) && !tiled && !resized && clipImg === bg) {
          c.clearRect(clipImg.width, 0, w, h);
          c.clearRect(0, clipImg.height, w, h);
        }
      }
      c.restore();
    };
    const color = !this.has("backgroundcolor") && clip ? 0 : this.color("backgroundcolor");
    if (color !== null) {
      // Inside this subview's own region only: the house skin's dial sits
      // on the body's ring, which shows round the dial's clipped corners.
      const fill = this.canvas("fill", w, h);
      fill.fillStyle = css(color);
      fill.fillRect(0, 0, w, h);
      cut(fill);
      // Sonora: el negro que nadie declaró va por debajo de lo ya pintado; encima tapaba los ojos de Melvin.
      if (!this.has("backgroundcolor")) g.globalCompositeOperation = "destination-over";
      g.drawImage(fill.canvas, this.x, this.y);
      g.globalCompositeOperation = "source-over";
    }
    g.save();
    g.translate(this.x, this.y);
    for (const kid of this.kids) {
      if (!this.behind(kid)) continue;
      if (kid.kind === "effects" && bg) this.paintBehind(g, kid, bg);
      else kid.paint(g);
    }
    g.restore();
    // clippingColor cuts the background and the plain children (circle's
    // arrow buttons carry the colour), but not a child subview, which has a
    // region of its own (circle's digits sit in a clipped slot). Children
    // are painted in order, the plain ones in runs that are cut before the
    // next subview goes on.
    const layer = this.canvas("layer", w, h);
    const run = this.canvas("run", w, h);
    // Sonora: un fondo que es solo silueta (negro sobre blanco transparente) es la plantilla del panel: lo que
    // cae en el blanco no es skin (HueShifter salía sobre un rectángulo lila). Plus! SlimLine, TDK y Elvis igual.
    const stencil = bg && this.color("transparencycolor") === 0xffffff && this.skin.isSilhouette(bg) ? this.skin.maskImage(bg, [0xffffff]) : null;
    const flush = () => {
      cut(run);
      if (stencil) {
        run.globalCompositeOperation = "destination-out";
        if (tiled) {
          run.fillStyle = run.createPattern(stencil, "repeat")!;
          run.fillRect(0, 0, w, h);
        } else if (resized) run.drawImage(stencil, 0, 0, w, h);
        else run.drawImage(stencil, 0, 0);
        run.globalCompositeOperation = "source-over";
      }
      layer.drawImage(run.canvas, 0, 0);
      run.clearRect(0, 0, w, h);
    };
    if (bg) {
      const fill = (src: CanvasImageSource) => {
        if (tiled) {
          run.fillStyle = run.createPattern(src, "repeat")!;
          run.fillRect(0, 0, w, h);
        } else if (resized) run.drawImage(src, 0, 0, w, h);
        else run.drawImage(src, 0, 0);
      };
      fill(bg.bitmap);
      // transparencyColor shows what is behind the background, children
      // with a negative zIndex included.
      const clear = this.color("transparencycolor");
      if (clear !== null) {
        run.globalCompositeOperation = "destination-out";
        fill(this.skin.maskImage(bg, [clear]));
        run.globalCompositeOperation = "source-over";
      }
    }
    for (const kid of this.kids) {
      if (this.behind(kid)) continue;
      if (kid.kind === "container") {
        flush();
        kid.paint(layer);
      } else kid.paint(run);
    }
    flush();
    g.drawImage(layer.canvas, this.x, this.y);
  }

  /** Sonora: lo que va detrás del fondo. El zIndex negativo y, como en Windows Media Player, un subview con un zIndex
   * menor que el de su subview padre con fondo (los recuadros negros de Sentinel, Xbox y Gorillaz). */
  private behind(kid: El): boolean {
    return kid.z < 0 || (kid.kind === "container" && this !== this.skin.view && kid.z < this.z && this.has("zindex") && kid.has("zindex") && !!this.img("backgroundimage"));
  }

  /** Sonora: la visualización que va detrás del fondo asoma por sus huecos (transparencyColor). Al calcular la
   * silueta, esos huecos son ventana: WMP los pintaba de negro y aquí quedaban agujeros (rad, Goo). Y si el fondo
   * además trae transparencia propia (PNG), el color transparente es «fuera»: no asoma nada (Bionic Dot). */
  private paintBehind(g: CanvasRenderingContext2D, kid: El, bg: Img) {
    const clear = this.color("transparencycolor");
    const shaping = this.skin.shaping;
    if (clear === null || !kid.visible || (shaping ? this.skin.hasAlpha(bg) : !this.skin.hasAlpha(bg))) return kid.paint(g);
    const part = this.canvas("behind", this.w, this.h);
    if (shaping) {
      part.fillRect(kid.x, kid.y, kid.w, kid.h);
      part.globalCompositeOperation = "destination-in";
    } else {
      kid.paint(part);
      part.globalCompositeOperation = "destination-out";
    }
    part.drawImage(this.skin.maskImage(bg, [clear]), 0, 0);
    part.globalCompositeOperation = "source-over";
    g.drawImage(part.canvas, 0, 0);
  }

  // Sonora: el grupo entero se recorta con su clippingColor, como un botón suelto. Sin esto las skins que lo
  // usan con una máscara (Hard Boiled, y sus paneles) salían sobre un rectángulo de fondo.
  private paintGroup(g: CanvasRenderingContext2D) {
    const color = this.color("clippingcolor");
    const clip = color === null ? undefined : (this.img("clippingimage") ?? this.img("image"));
    if (!clip) return this.paintGroupArt(g);
    const part = this.canvas("clipgroup", Math.max(clip.width, this.w), Math.max(clip.height, this.h));
    part.save();
    part.translate(-this.x, -this.y);
    this.paintGroupArt(part);
    part.restore();
    part.globalCompositeOperation = "destination-out";
    part.drawImage(this.skin.maskImage(clip, [color!]), 0, 0);
    part.globalCompositeOperation = "source-over";
    g.drawImage(part.canvas, this.x, this.y);
  }

  /** A button group draws `image` whole, then each element in a state other
   * than up from that state's image, inside the element's mapped area. */
  private paintGroupArt(g: CanvasRenderingContext2D) {
    const map = this.img("mappingimage");
    // Como Windows Media Player: sin `showBackground`, de la imagen del grupo solo se ven las zonas con botón (la
    // de Vario traía un cuadro blanco alrededor del mando).
    if (!this.skin.bool(this, "showbackground", false)) {
      const base = this.img("image");
      const colors = this.kids.map((el) => el.color("mappingcolor")).filter((c): c is number => c !== null);
      if (base && map && colors.length) {
        const only = this.canvas("base", map.width, map.height);
        only.drawImage(this.skin.keyedImage(base, this.keyColor()), 0, 0);
        only.globalCompositeOperation = "destination-in";
        only.drawImage(this.skin.maskImage(map, colors), 0, 0);
        only.globalCompositeOperation = "source-over";
        g.drawImage(only.canvas, this.x, this.y);
      }
    } else {
      const base = this.img("image");
      const cut = base && map && this.keyColor() === 0xff00ff && this.color("clippingcolor") === null ? this.withoutBlank(base, map) : null;
      const open = base && map ? this.clearOfSliders(cut ?? this.skin.keyedImage(base, this.keyColor()), map) : null;
      if (open) g.drawImage(open, this.x, this.y);
      else if (cut) g.drawImage(cut, this.x, this.y);
      else this.drawImage(g, base, this.x, this.y);
    }
    if (!map) return;
    for (const el of this.kids) {
      if (el.kind !== "element" || !el.visible) continue;
      const img = el.stateImage(this);
      if (!img || img === this.img("image")) continue;
      const color = el.color("mappingcolor");
      if (color === null) continue;
      const part = el.canvas("part", map.width, map.height);
      part.drawImage(this.skin.keyedImage(img, this.keyColor()), 0, 0);
      part.globalCompositeOperation = "destination-in";
      part.drawImage(this.skin.maskImage(map, [color]), 0, 0);
      part.globalCompositeOperation = "source-over";
      g.drawImage(part.canvas, this.x, this.y);
    }
  }

  private sliderCut: [string, CanvasImageSource, HTMLCanvasElement] | null = null;

  /** Sonora: el dibujo de un grupo suele ser un recorte del fondo y, donde no tiene botón, tapaba el recorrido de
   * un deslizador pintado antes (el arco del volumen de Alienware quedaba cortado abajo). Ahí no se pinta.
   * `null` si ningún deslizador queda debajo. */
  private clearOfSliders(art: CanvasImageSource, map: Img): HTMLCanvasElement | null {
    const siblings = this.parent?.kids ?? [];
    const under: [Img, number, number][] = [];
    for (const kid of siblings.slice(0, Math.max(0, siblings.indexOf(this)))) {
      if (kid.kind !== "custom" || !kid.visible) continue;
      const pos = kid.img("positionimage");
      if (!pos) continue;
      const x = kid.x - this.x;
      const y = kid.y - this.y;
      if (x < map.width && y < map.height && x + pos.width > 0 && y + pos.height > 0) under.push([pos, x, y]);
    }
    if (!under.length) return null;
    const key = under.map(([, x, y]) => `${x},${y}`).join(";");
    if (this.sliderCut?.[0] === key && this.sliderCut[1] === art) return this.sliderCut[2];
    const out = document.createElement("canvas");
    out.width = map.width;
    out.height = map.height;
    const ctx = out.getContext("2d")!;
    ctx.drawImage(art, 0, 0);
    const pixels = ctx.getImageData(0, 0, out.width, out.height);
    const used = new Set(this.kids.map((el) => el.color("mappingcolor")));
    for (const [pos, x, y] of under)
      for (let py = Math.max(0, y); py < Math.min(map.height, y + pos.height); py++)
        for (let px = Math.max(0, x); px < Math.min(map.width, x + pos.width); px++) {
          const i = (py * map.width + px) * 4;
          if (used.has((map.data[i]! << 16) | (map.data[i + 1]! << 8) | map.data[i + 2]!)) continue;
          // El recorrido del deslizador son los grises de su mapa de posiciones.
          const at = ((py - y) * pos.width + px - x) * 4;
          if (pos.data[at] === pos.data[at + 1] && pos.data[at] === pos.data[at + 2] && pos.data[at + 3]) pixels.data[i + 3] = 0;
        }
    ctx.putImageData(pixels, 0, 0);
    this.sliderCut = [key, art, out];
    return out;
  }

  private blankCut: [Img, HTMLCanvasElement | null] | null = null;

  /** Sonora: hay grupos cuya imagen trae el fondo en blanco puro (Mandalay), y WMP no lo mostraba. Si las cuatro
   * esquinas son blancas, se quita el blanco que no cae sobre ningún botón. */
  private withoutBlank(img: Img, map: Img): HTMLCanvasElement | null {
    if (this.blankCut?.[0] === img) return this.blankCut[1];
    const { width, height, data } = img;
    const white = (d: Uint8ClampedArray, i: number) => d[i] === 255 && d[i + 1] === 255 && d[i + 2] === 255;
    let out: HTMLCanvasElement | null = null;
    if (map.width === width && map.height === height && [0, width - 1, (height - 1) * width, height * width - 1].every((p) => white(data, p * 4))) {
      const used = new Set(this.kids.map((el) => el.color("mappingcolor")));
      const pixels = new Uint8ClampedArray(data);
      for (let i = 0; i < pixels.length; i += 4) {
        if (!white(pixels, i)) continue;
        if (!used.has((map.data[i]! << 16) | (map.data[i + 1]! << 8) | map.data[i + 2]!)) pixels[i + 3] = 0;
      }
      out = document.createElement("canvas");
      out.width = width;
      out.height = height;
      out.getContext("2d")!.putImageData(new ImageData(pixels, width, height), 0, 0);
    }
    this.blankCut = [img, out];
    return out;
  }

  private paintSlider(g: CanvasRenderingContext2D) {
    const { x, y, w, h } = this;
    const bg = this.img("backgroundimage");
    const fg = this.img("foregroundimage");
    // WMP 7.1 repeats a slider image's middle; whether tiled="false" stretches it is not known.
    const tiled = this.skin.bool(this, "tiled", true);
    const vertical = this.vertical();
    const border = this.skin.num(this, "bordersize") ?? 0;
    const drawTrack = (img: Img, clip?: [number, number, number, number]) => {
      g.save();
      g.beginPath();
      g.rect(...(clip ?? [x, y, w, h]));
      g.clip();
      // clippingColor cuts slider images too (springflower's and Melvin's volume).
      const src = this.skin.keyedImage(img, this.color("transparencycolor"), this.color("clippingcolor"));
      if (tiled) {
        // borderSize px at each end are caps; the middle repeats along the slider
        // only (Headspace's EQ). Across it, one copy at the image's own size.
        const [iw, ih] = [img.width, img.height];
        for (const [from, to, px] of tiles(vertical ? h : w, vertical ? ih : iw, border))
          if (vertical) g.drawImage(src, 0, from, iw, px, x, y + to, iw, px);
          else g.drawImage(src, from, 0, px, ih, x + to, y, px, ih);
      } else g.drawImage(src, x, y, w, h);
      g.restore();
    };
    if (bg) drawTrack(bg);
    const thumb = this.img("thumbimage");
    const t = this.fraction();
    const { edge, thumb: at } = sliderAt(vertical ? h : w, border, thumb ? (vertical ? thumb.height : thumb.width) : 0, vertical ? 1 - t : t);
    if (fg && t > 0) {
      // The foreground runs from the start to the edge, and takes in the far cap only when full.
      if (vertical) drawTrack(fg, t < 1 ? [x, y + edge, w, h - edge] : undefined);
      else drawTrack(fg, t < 1 ? [x, y, edge, h] : undefined);
    }
    if (!thumb) return;
    // The thumb lines up with the slider's top (or left), as WMP's does.
    const img = this.stateImageThumb() ?? thumb;
    if (vertical) this.drawImage(g, img, x, y + at);
    else this.drawImage(g, img, x + at, y);
  }

  private stateImageThumb(): Img | undefined {
    if (!this.enabled) return this.img("thumbdisabledimage");
    if (this.down) return this.img("thumbdownimage") ?? this.img("thumbhoverimage");
    if (this.hover) return this.img("thumbhoverimage");
    return undefined;
  }

  /** A custom slider shows one frame of a horizontal film strip: as many
   * frames as the strip is wider than the position image. */
  private paintCustom(g: CanvasRenderingContext2D) {
    const pos = this.img("positionimage");
    const strip = (this.hover || this.down ? this.img("hoverimage") : undefined) ?? this.img("image");
    if (!pos || !strip) return;
    const frames = Math.max(1, Math.floor(strip.width / pos.width));
    const frame = Math.round(this.fraction() * (frames - 1));
    const clipColor = this.color("clippingcolor");
    const clipImg = this.img("clippingimage");
    const src = this.skin.keyedImage(strip, this.keyColor(), clipImg ? null : clipColor);
    if (clipColor === null || !clipImg) return void g.drawImage(src, frame * pos.width, 0, pos.width, pos.height, this.x, this.y, pos.width, pos.height);
    // Sonora: con `clippingImage`, lo que esa máscara marca no se dibuja (el volumen de Creed salía en magenta).
    const part = this.canvas("custom", pos.width, pos.height);
    part.drawImage(src, frame * pos.width, 0, pos.width, pos.height, 0, 0, pos.width, pos.height);
    part.globalCompositeOperation = "destination-out";
    part.drawImage(this.skin.maskImage(clipImg, [clipColor]), 0, 0);
    part.globalCompositeOperation = "source-over";
    g.drawImage(part.canvas, this.x, this.y);
  }

  private paintProgress(g: CanvasRenderingContext2D) {
    const bg = this.img("backgroundimage");
    const fg = this.img("foregroundimage");
    this.drawImage(g, bg, this.x, this.y);
    if (!fg) return;
    g.save();
    g.beginPath();
    g.rect(this.x, this.y, this.w * this.fraction(), this.h);
    g.clip();
    this.drawImage(g, fg, this.x, this.y);
    g.restore();
  }

  /** The width of the text last painted, for `textwidth_onchange`. */
  private shownWidth = -1;

  private paintText(g: CanvasRenderingContext2D) {
    // Sonora: un texto sin sitio ni letra (solo id, valor o ayuda) es una frase que la skin guarda para su guion; Windows
    // Media Player no lo enseña y aquí salían amontonados en una esquina (Disney).
    const stored = Object.keys(this.node.attrs).every((k) => k === "id" || k === "value" || k === "tooltip");
    if (stored && !["left", "top", "width"].some((k) => this.props.has(k))) return;
    const { x, y, w, h } = this;
    const bg = this.color("backgroundcolor");
    if (bg !== null) {
      g.fillStyle = css(bg);
      g.fillRect(x, y, w, h);
    }
    const text = this.text();
    if (!text) return;
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.font = this.font();
    g.textBaseline = "top";
    const fgName = !this.enabled && this.has("disabledforegroundcolor") ? "disabledforegroundcolor" : this.hover && this.has("hoverforegroundcolor") ? "hoverforegroundcolor" : "foregroundcolor";
    g.fillStyle = css(this.color(fgName) ?? 0);
    const width = g.measureText(text).width;
    // Skins scroll only text too long for its box from here (TheUnit, the
    // house skin). After the paint: what it changes must not reach a paint
    // half done.
    if (Math.ceil(width) !== this.shownWidth) {
      this.shownWidth = Math.ceil(width);
      queueMicrotask(() => this.skin.fire(this, "textwidth_onchange"));
    }
    const justify = (this.skin.str(this, "justification") || "left").toLowerCase();
    const left = justify === "center" ? x + (w - width) / 2 : justify === "right" ? x + w - width : x;
    const underline = this.skin.str(this, "fontstyle").toLowerCase().includes("underline");
    // WMP scrolls the text even when it fits (ATA-216).
    if (this.skin.bool(this, "scrolling", false)) this.marquee(g, text, x, y + 1, w, width, left, underline);
    else {
      g.fillText(text, left, y + 1);
      if (underline) g.fillRect(left, y + this.fontPx() + 1, width, 1);
    }
  }

  /** Draws `text` (`width` px) scrolling through a box `w` px wide at x,
   * from `start`, by scrollingAmount px every scrollingDelay ms towards
   * scrollingDirection, repeating after a 25 px gap, and asks for the next
   * step. WMP's defaults are 6 px, 85 ms and left; it keeps them for an
   * amount under 1, a delay under 30 or another direction (ATA-216).
   * Underlines each copy if asked. Starts at `since` on the paint clock. */
  private marquee(g: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, width: number, start: number, underline: boolean, since = 0) {
    const amount = this.skin.num(this, "scrollingamount");
    const step = amount !== null && amount >= 1 ? amount : 6;
    const ms = this.skin.num(this, "scrollingdelay");
    const delay = ms !== null && ms >= 30 ? ms : 85;
    const right = this.skin.str(this, "scrollingdirection").toLowerCase() === "right";
    const loop = width + 25;
    const t = this.skin.clock - since;
    const moved = (Math.floor(t / delay) * step) % loop;
    const at = right ? start + moved : start - moved;
    // Copies a loop apart, enough to fill the box, from the first in sight.
    for (let p = x + ((((at - x) % loop) + loop) % loop) - loop; p < x + w; p += loop) {
      if (p + width <= x) continue;
      g.fillText(text, p, y);
      if (underline) g.fillRect(p, y + this.fontPx(), width, 1);
    }
    this.skin.later(delay - (t % delay), this.skin.overFx(this));
  }

  /** Sonora: donde la skin pondría el vídeo va la portada, entera. Si comparte sitio con una visualización a la
   * vista, manda la visualización. */
  private paintVideo(g: CanvasRenderingContext2D) {
    const art = this.skin.art;
    if (!art || this.w <= 0 || this.h <= 0) return;
    const [x, y] = this.skin.origin(this);
    for (const other of this.skin.view.all()) {
      if (other.kind !== "effects" || !other.shownInView()) continue;
      const [ox, oy] = this.skin.origin(other);
      if (ox < x + this.w && x < ox + other.w && oy < y + this.h && y < oy + other.h) return;
    }
    const background = this.color("backgroundcolor");
    if (background !== null) {
      g.fillStyle = css(background);
      g.fillRect(this.x, this.y, this.w, this.h);
    }
    const s = Math.min(this.w / art.width, this.h / art.height);
    g.drawImage(art, this.x + (this.w - art.width * s) / 2, this.y + (this.h - art.height * s) / 2, art.width * s, art.height * s);
  }

  /** A la vista de verdad: ella y todo lo que la contiene. */
  shownInView(): boolean {
    for (let e: El | null = this; e; e = e.parent) if (!e.visible) return false;
    return this.w > 0 && this.h > 0;
  }

  /** A solid box where the visualisation goes: Skin.paint works out from
   * it what covers the visualisation, and drawFx draws it on top. */
  private paintEffects(g: CanvasRenderingContext2D) {
    const skin = this.skin;
    if (skin.finding) skin.fxFound.push(this);
    // Album Art is static: it wants no analyser frames (ATA-200).
    const index = skin.effect(this);
    if (index !== ALBUM_ART) skin.effectsShown = true;
    // Sonora: un visualizador de la app necesita que le digan cuál y a qué tamaño.
    if (EFFECTS[index]!.type === "Sonora" && this.w > 0 && this.h > 0) {
      skin.sonora = { preset: EFFECTS[index]!.preset, width: this.w, height: this.h };
      skin.sonoraEl = this;
    }
    g.fillStyle = skin.fxSolid;
    // Se recorta con su clippingImage y clippingColor, como en WMP: si no, el de deepbluesomething salía como un
    // cuadro negro fuera de la skin.
    const color = this.color("clippingcolor");
    const clip = this.img("clippingimage");
    if (color === null || !clip || this.w <= 0 || this.h <= 0) return void g.fillRect(this.x, this.y, this.w, this.h);
    const part = this.canvas("fxclip", this.w, this.h);
    part.fillStyle = skin.fxSolid;
    // Fuera de la imagen de recorte tampoco se ve.
    part.fillRect(0, 0, Math.min(this.w, clip.width), Math.min(this.h, clip.height));
    part.globalCompositeOperation = "destination-out";
    part.drawImage(skin.maskImage(clip, [color]), 0, 0);
    part.globalCompositeOperation = "source-over";
    g.drawImage(part.canvas, this.x, this.y);
  }

  /** The visualisation, from the latest frame while the player plays, at
   * (x, y) on the canvas. */
  drawFx(g: CanvasRenderingContext2D, x: number, y: number) {
    const skin = this.skin;
    const fg = this.color("foregroundcolor");
    const frame = skin.state.playState === "playing" ? skin.frame : null;
    drawEffect(g, skin.effect(this), frame, skin.art, [x, y, this.w, this.h], css(this.color("backgroundcolor") ?? 0), fg === null ? null : css(fg), this.memory);
  }

  /** The playlist's row height, in px. */
  private rowHeight(): number {
    // Un fondo a franjas marca él las filas.
    const lines = this.lines();
    if (lines) return lines.row;
    // Las `<listbox>` de Windows van apretadas; sus guiones calculan el alto con unos 14 px por fila.
    return this.kind === "listbox" ? this.fontPx() + 3 : Math.round(this.fontPx() * 2);
  }

  private striped: { of: Img; lines: ReturnType<typeof stripes> } | null = null;
  private lines() {
    if (this.kind !== "playlist") return null;
    const img = this.img("backgroundimage");
    if (!img) return null;
    if (this.striped?.of !== img) this.striped = { of: img, lines: stripes(img) };
    return this.striped.lines;
  }

  /** The playlist's first row in sight, and the item it last scrolled to. */
  private scroll = 0;
  private scrolledTo = -1;
  /** The playing row and name its scrolling started for, and when: a new
   * one starts from its first word (ATA-191). */
  private rolling = "";
  private rollingSince = 0;

  /** Lo que enseña la lista: una `<listbox>` sus opciones; una `<playlist>`, la cola de la app o la lista propia que
   * el guion le haya puesto (el resultado de su buscador, una playlist). */
  listRows(): { count: number; title: (i: number) => string; current: number } {
    if (this.kind === "listbox") {
      const items = this.items ?? [];
      return { count: items.length, title: (i) => items[i] ?? "", current: this.skin.num(this, "selecteditem") ?? -1 };
    }
    const { items, channel, title, author } = this.skin.state;
    const own = this.skin.ownList(this);
    if (!own) return { count: items.length, title: (i) => items[i] ?? "", current: channel };
    const tracks = this.skin.library.tracks;
    const current = own.ids.findIndex((id) => tracks[id]?.[0] === title && tracks[id]?.[1] === author);
    return { count: own.ids.length, title: (i) => tracks[own.ids[i]!]?.[0] ?? "", current };
  }

  /** How many whole rows the playlist shows. */
  private rows(): number {
    return Math.max(1, Math.floor((this.h - this.header) / this.rowHeight()));
  }

  /** Scrolls the playlist by `by` rows. */
  scrollBy(by: number) {
    this.scroll = Math.max(0, Math.min(this.listRows().count - this.rows(), this.scroll + by));
  }

  /** The scroll bar's thumb, or null when every item fits. */
  private thumb() {
    return thumb(this.listRows().count, this.rows(), this.scroll, this.h - this.header);
  }

  /** A press at (px, py), in the parent's coordinates: null when it is not
   * on the scroll bar; -1 when it paged up or down on the track; else how
   * far down the thumb it grabbed it. */
  pressBar(px: number, py: number): number | null {
    const t = this.thumb();
    const ly = py - this.y - this.header;
    if (!t || ly < 0 || px < this.x + this.w - BAR) return null;
    if (ly >= t.at && ly < t.at + t.size) return ly - t.at;
    this.scrollBy(ly < t.at ? -this.rows() : this.rows());
    return -1;
  }

  /** Moves the thumb's top to `at` px down the track. */
  dragThumb(at: number) {
    const t = this.thumb();
    if (t) this.scroll = firstAt(at - this.header, this.listRows().count, this.rows(), this.h - this.header, t.size);
  }

  /** The playlist row under a point in the parent's coordinates, or -1. */
  rowAt(py: number): number {
    const i = Math.floor((py - this.y - this.header) / this.rowHeight()) + this.scroll;
    return i >= this.scroll && i < this.listRows().count ? i : -1;
  }

  /** The playlist: the channels, mixtapes and picks, one row each, the
   * current one in the playing colours, scrolled into sight when it changes,
   * and its name scrolling when it does not fit. A scroll bar, in the list's
   * own colours, when they do not all fit. */
  private paintPlaylist(g: CanvasRenderingContext2D) {
    const { x, y, w, h } = this;
    const bg = this.color("backgroundcolor");
    // With none, the skin's images show through, and black where there are none.
    g.fillStyle = css(bg ?? 0);
    if (bg === null) g.globalCompositeOperation = "destination-over";
    g.fillRect(x, y, w, h);
    g.globalCompositeOperation = "source-over";
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    // Con fondo propio manda la imagen (la de Alienware es clara, para letra negra).
    const backdrop = this.img("backgroundimage");
    const lines = this.lines();
    if (backdrop && !lines) g.drawImage(backdrop.bitmap, x, y, w, h);
    g.font = this.font();
    g.textBaseline = "middle";
    const row = this.rowHeight();
    if (this.dropdown) {
      g.fillStyle = css(this.color("foregroundcolor") ?? textOn(bg ?? this.under));
      g.fillText(`${this.listName || "Now Playing"}  \u25be`, x + 4, y + h / 2, w - 8);
      return;
    }
    const list = this.listRows();
    const channel = list.current;
    const rows = this.rows();
    // With no text colour named, black or white, whichever reads: WMP's
    // default is Windows' text colour, black, which is lost on dark skins.
    const fg = this.color("foregroundcolor") ?? textOn(bg ?? this.under);
    // En una `<listbox>` la fila marcada es la elegida, con el azul de selección de Windows.
    const [playingFg, playingBg] =
      this.kind === "listbox" ? [0xffffff, 0x0a246a] : playingColors(this.color("itemplayingcolor"), this.color("itemplayingbackgroundcolor"));
    if (`${channel}\n${list.title(channel)}` !== this.rolling) {
      this.rolling = `${channel}\n${list.title(channel)}`;
      this.rollingSince = this.skin.clock;
    }
    if (channel !== this.scrolledTo) {
      this.scrolledTo = channel;
      if (channel >= 0 && (channel < this.scroll || channel >= this.scroll + rows)) {
        this.scroll = 0;
        this.scrollBy(channel);
      }
    }
    const t = this.thumb();
    const inner = w - (t ? BAR : 0);
    const head = this.header;
    const first = y + head;
    if (head) {
      g.fillStyle = css(fg);
      g.fillText(`${this.listName || "Now Playing"}  \u25be`, x + 6, y + head / 2, w - 12);
      g.fillStyle = css(mix(bg ?? this.under ?? 0, fg, 0.35));
      g.fillRect(x, first - 1, w, 1);
    }
    // La lista pudo encogerse (otra búsqueda): sin filas vacías arriba.
    this.scroll = Math.max(0, Math.min(this.scroll, list.count - rows));
    // Las franjas, una por fila, moviéndose con ellas.
    if (lines) {
      for (let n = this.scroll; (n - this.scroll) * row < h - head; n++) {
        g.fillStyle = css(lines.colors[n % 2]!);
        g.fillRect(x, first + (n - this.scroll) * row, w, row);
      }
    }
    // Solo las filas a la vista: «All Music» puede tener decenas de miles.
    for (let n = this.scroll; n < Math.min(list.count, this.scroll + rows + 1); n++) {
      const i = n - this.scroll;
      const title = list.title(n);
      const top = first + i * row;
      const playing = n === channel;
      if (playing) {
        g.fillStyle = css(playingBg);
        g.fillRect(x, top, inner, row);
      }
      g.fillStyle = css(playing ? playingFg : fg);
      g.save();
      g.beginPath();
      g.rect(x + 6, top, inner - 12, row);
      g.clip();
      const width = g.measureText(title).width;
      if (playing && width > inner - 12) this.marquee(g, title, x + 6, top + row / 2, inner - 12, width, x + 6, false, this.rollingSince);
      else g.fillText(title, x + 6, top + row / 2);
      g.restore();
    }
    if (!t) return;
    // No images of WMP's: a track and a thumb in the list's own colours.
    const back = bg ?? this.under ?? 0;
    g.fillStyle = css(mix(back, fg, 0.15));
    g.fillRect(x + inner, first, BAR, h - head);
    g.fillStyle = css(mix(back, fg, 0.55));
    g.fillRect(x + inner + 2, first + t.at + 1, BAR - 4, t.size - 2);
  }

  // Hit testing, in the parent's coordinates. Returns the topmost interactive
  // element under the point, `this` for a drawn but inert part, or null.
  hit(px: number, py: number): El | null {
    if (!this.visible || this.kind === "none" || this.kind === "video") return null;
    const lx = px - this.x;
    const ly = py - this.y;
    if (this.kind === "container") {
      if (lx < 0 || ly < 0 || lx >= this.w || ly >= this.h) return null;
      // passThrough: su dibujo deja pasar el clic; sus hijos lo siguen recibiendo. La persiana de Mecha tapaba así los
      // botones de cerrar y minimizar.
      const body = () => !this.skin.bool(this, "passthrough", false) && this.drawnAt(lx, ly);
      let onBody: boolean | undefined;
      for (let i = this.kids.length - 1; i >= 0; i--) {
        // The background's own pixels hide the children behind it: a click
        // there is on the body, not on anemone's visualisation underneath.
        if (this.behind(this.kids[i]) && (onBody ??= body())) continue;
        const found = this.kids[i].hit(lx, ly);
        if (found) return found;
      }
      return body() ? this : null;
    }
    if (this.skin.bool(this, "passthrough", false)) return null;
    if (lx < 0 || ly < 0 || lx >= this.w || ly >= this.h) return null;
    if (this.kind === "group") {
      const map = this.img("mappingimage");
      const els = this.kids.filter((e) => e.kind === "element" && e.visible);
      const i = map ? mappedElement(map, lx, ly, els.map((e) => e.color("mappingcolor"))) : -1;
      if (i >= 0) return els[i];
      // A group with no image of its own draws nothing outside its elements:
      // Cablemusic's close buttons span the drawer tabs under them.
      const img = this.img("image");
      const clip = this.img("clippingimage") ?? img;
      const cut = clip && rgbAt(clip, lx, ly) === this.color("clippingcolor");
      return img && !cut && this.solid(img, lx, ly) ? this : null;
    }
    if (this.kind === "button") {
      // An image that is all transparencyColor makes the button an invisible
      // hotspot over its box: holiday_skin's controls, Grinch's playlist button.
      const img = this.img("image");
      return this.solid(img, lx, ly) || (img !== undefined && this.skin.blank(img, this.color("transparencycolor"))) ? this : null;
    }
    if (this.kind === "custom") {
      const pos = this.img("positionimage");
      return pos && this.gray(pos, lx, ly) !== null ? this : null;
    }
    if (this.kind === "slider") {
      const clip = this.img("clippingimage");
      return clip && rgbAt(clip, lx, ly) === this.color("clippingcolor") ? null : this;
    }
    return this;
  }

  /** Whether a container's background image is drawn at (x, y): not its
   * transparencyColor, nor its clippingColor. */
  private drawnAt(x: number, y: number): boolean {
    const bg = this.img("backgroundimage");
    const rgb = bg ? rgbAt(bg, x, y) : -1;
    return rgb >= 0 && rgb !== this.color("transparencycolor") && rgb !== this.color("clippingcolor");
  }

  /** Whether (x, y) is a drawn pixel of `img`, given the transparencyColor. */
  private solid(img: Img | undefined, x: number, y: number): boolean {
    if (!img) return true;
    const rgb = rgbAt(img, x, y);
    return rgb >= 0 && rgb !== this.color("transparencycolor");
  }

  /** A position image's grey level at (x, y), 0..1, or null if not grey. */
  gray(pos: Img, x: number, y: number): number | null {
    const rgb = rgbAt(pos, x, y);
    const [r, g, b] = [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
    return rgb >= 0 && r === g && g === b ? r / 255 : null;
  }

  /** The slider value for a point in the parent's coordinates. */
  valueAt(px: number, py: number): number | null {
    const [min, max] = this.range();
    const lx = px - this.x;
    const ly = py - this.y;
    let t: number | null;
    if (this.kind === "custom") {
      const pos = this.img("positionimage");
      t = pos ? this.gray(pos, lx, ly) : null;
    } else {
      const { from, span } = this.track();
      const vertical = this.vertical();
      const along = (vertical ? ly : lx) - from;
      t = span > 0 ? Math.min(1, Math.max(0, along / span)) : 0;
      if (vertical) t = 1 - t;
    }
    return t === null ? null : min + t * (max - min);
  }

  /** Where this element's origin is in view coordinates. */
  origin(): [number, number] {
    let x = 0;
    let y = 0;
    for (let p = this.parent; p; p = p.parent) {
      if (p.parent) {
        x += p.x;
        y += p.y;
      }
    }
    return [x, y];
  }

  /** Every element in the tree, this one first. */
  *all(): Generator<El> {
    yield this;
    for (const kid of this.kids) yield* kid.all();
  }
}

// Members every element has, beyond its attributes.
const COMMON = new Set(["left", "top", "width", "height", "visible", "enabled", "value", "down", "id", "textwidth", "moveto", "movesizeto", "alphablendto", "setfocus"]);
// Every member of WMP's skin elements, from the type library in wmp.dll
// (ATA-218). WMP drops an attribute that is none of these, so scripts cannot
// read it. ponytail: one list for all elements, where WMP has one per element.
const KNOWN = new Set(
  `
  abortcopy accdescription acckeyboardshortcut accname addselectedtoplaylist allowall
  allowcolumnsorting allowitemediting alphablend alphablendto appenditem appendseparator
  backgroundcolor backgroundendcolor backgroundhoverimage backgroundimage backgroundimagehueshift
  backgroundimagesaturation backgroundsplitcolor backgroundtiled bands border bordersize bottom
  brightness buttoncount bypass category checkboxesvisible checkitem checkradioitem click
  clippingcolor clippingimage close columncount columnorder columns columnsvisible contrast copy
  copying createbutton crossfade crossfadewindow currenteffect currenteffectpresetcount
  currenteffecttitle currenteffecttype currentpreset currentpresettitle currentspeakername cursor
  deleteall deleteallitems deleteitem deleteselected deleteselectedfromlibrary direction
  disabledbackgroundcolor disabledcolor disabledfontstyle disabledforegroundcolor disabledimage
  disableditemcolor disableglassblurbackground dismiss down downimage downtooltip
  dropdownbackgroundimage dropdownimage dropdownlist dropdowntooltip dropdownvisible
  editbuttonvisible effectcangofullscreen effectcount effecthaspropertypage effecttitle effecttype
  elementtype enabled enableitem enablesplinetension enhancedaudio finditem firstvisibleitem
  focusitem focusobjectid fontface fontsize fontsmoothing fontstyle foregroundcolor
  foregroundendcolor foregroundhoverimage foregroundimage foregroundprogress fullscreen gainlevel1
  gainlevel10 gainlevel2 gainlevel3 gainlevel4 gainlevel5 gainlevel6 gainlevel7 gainlevel8
  gainlevel9 gainlevels getbutton getitem getnextcheckeditem getnextcheckeditem2
  getnextselecteditem getnextselecteditem2 height horizontalalignment hoverbackgroundcolor
  hoverdownimage hoverfontstyle hoverforegroundcolor hoverhoverimage hoverimage hue hueshift id
  image index insertitem itemcount itemerrorcolor itemmedia itemplayingbackgroundcolor
  itemplayingcolor itemplaylist itemselectedbackgroundcolor itemselectedbackgroundfocuslostcolor
  itemselectedcolor itemselectedfocuslostcolor justification left leftstatus maintainaspectratio
  mappingcolor mappingimage max maxheight maximize maximized maxwidth min minheight minimize
  minimized minwidth moveselecteddown moveselectedup movesizeto moveto multiselect next nexteffect
  nextpreset ninegridmargins normalization normalizationaverage normalizationpeak onglass
  passthrough playlist playlistitemsvisible popup positionimage presetcount presettitle previous
  previouseffect previouspreset radio readonly replaceitem reset resizable resizebackgroundimage
  resizeimages resizeoptimize restore returntomediacenter right rightstatus rotation saturation
  scrolling scrollingamount scrollingdelay scrollingdirection selecteditem setcheckedstate
  setcheckedstate2 setcolumnresizemode setcolumnwidth setselectedstate setselectedstate2 settings
  show showbackground showex showflags shrinktofit size slide slideto sortcolumn sorted
  speakersize splinetension statuscolor statustextcolor sticky stretchtofit tabstop textwidth
  thumbdisabledimage thumbdownimage thumbhoverimage thumbimage tiled timerinterval title titlebar
  toolbarvisible tooltip top transparencycolor trubasslevel updatewindow uptooltip
  useforegroundprogress value verticalalignment visible width windowed windowless wordwrap
  wowlevel zindex zoom
`.split(/\s+/),
);
// An effects element's own members.
const EFFECT_MEMBERS = ["next", "previous", "prev", "nextpreset", "previouspreset", "nexteffect", "previouseffect", "currenteffecttype", "currentpreset", "currenteffecttitle", "currentpresettitle"];
// Methods by tag, for what the engine does not draw yet.
const IDLE_METHODS: Record<string, string[]> = {
  // TwinBlade sets column widths before it opens its playlist drawer.
  playlist: ["setcolumnresizemode", "getcolumnresizemode", "setcolumnwidth", "itemcount", "deleteselected"],
  itemsplaylist: ["setcolumnresizemode", "getcolumnresizemode", "setcolumnwidth", "itemcount", "deleteselected"],
  popup: ["appenditem", "deleteitem", "deleteall", "show", "dismiss", "getitem", "itemcount"],
  listbox: ["appenditem", "deleteitem", "deleteall", "show", "dismiss", "getitem", "itemcount", "replaceitem", "sort", "finditem"],
};

// Sonora: `event.screenWidth`, que los cajones de algunas skins miran para saber hacia dónde abrirse.
for (const side of ["screenWidth", "screenHeight"] as const)
  if (typeof Event !== "undefined" && !(side in Event.prototype))
    Object.defineProperty(Event.prototype, side, { configurable: true, get: () => screen[side === "screenWidth" ? "width" : "height"] });

// Sonora: Windows Media Player daba formato a sus textos con `"".sprintf(plantilla, valores…)`.
if (!("sprintf" in String.prototype))
  Object.defineProperty(String.prototype, "sprintf", {
    configurable: true,
    writable: true,
    value: (format: unknown, ...values: unknown[]) => {
      let next = 0;
      return String(format).replace(/%(\d+)(?:![^!]*!)?|%[sdiu]|%%/g, (m, n) => (m === "%%" ? "%" : String(values[n ? n - 1 : next++] ?? "")));
    },
  });

/** Sonora: el color con el que se pinta cada visualización para ver qué la tapa, y la suma de sus canales. */
const WITNESS = "#fefdfc";
const WITNESS_SUM = 254 + 253 + 252;

export class Skin {
  readonly canvas = document.createElement("canvas");
  readonly measure = document.createElement("canvas").getContext("2d")!;
  readonly view: El;
  /** The latest analyser frame from the host, and whether a visualisation
   * was on screen at the last paint (the host sends frames only then). */
  frame: Frame | null = null;
  effectsShown = false;
  /** Sonora: el visualizador de la app a la vista, si hay alguno. */
  sonora: { preset: number; width: number; height: number } | null = null;
  private sonoraSent = "null";
  // Null until the first paint, so each skin tells the host whether it
  // wants frames: a skin chosen in the picker replaces one that did.
  private effectsOn: boolean | null = null;
  /** The show's picture from the trusted page's last `art` message (ATA-200). */
  art: HTMLImageElement | null = null;
  private artGen = 0;
  /** The effects element the visualisation menu was opened on (ATA-190). */
  private menuFor: El | null = null;
  /** Sonora: dónde se pintó el último visualizador de la app, y cuáles se saltan. */
  sonoraEl: El | null = null;
  sonoraHidden = new Set<number>();
  /** How the visualisations were found at the last full paint: each one's
   * place on the canvas, the part of the canvas it touches, how much of it
   * shows there and what lies over it (pixels.ts `overlay`). A frame redraws
   * only those parts, not the whole skin (ATA-116). */
  private fx: { el: El; x: number; y: number; part: [number, number, number, number]; mask: HTMLCanvasElement; cover: HTMLCanvasElement; seen: Uint8ClampedArray }[] = [];
  /** The colour effects elements paint while a full paint looks for them,
   * whether it is looking, and those it found. */
  fxSolid = "#fff";
  finding = false;
  /** The time a paint draws scrolling text at, the same for both its passes. */
  clock = 0;
  fxFound: El[] = [];
  /** When the next scrolling-text step is due, its timer, and whether a
   * text that steps then overlaps a visualisation. */
  private stepAt = Infinity;
  private stepTimer: ReturnType<typeof setTimeout> | undefined;
  private stepOverFx = false;
  /** The biggest repaint asked for since the last display frame. */
  private pending: "fx" | "scroll" | "all" = "fx";
  /** Where full paints are drawn and read back (see paint). */
  private readonly probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  state: State = { playState: "stopped", channel: 0, title: "", url: "", author: "", location: "", link: "", items: CHANNELS.map((c) => c.title), time: 0, duration: 0, volume: 1, mute: false, balance: 0, eq: [], level: 0 };
  /** Bumped by every change scripts or the player make; geometry is cached per generation. */
  gen = 0;
  private byId = new Map<string, El>();
  private byLower = new Map<string, El>();
  private scope: object;
  private globals: Record<string, unknown>;
  private extras: Record<string, Record<string, any>>;
  /** True once the scripts have run: `jscript:` values are kept from then on. */
  private loaded = false;
  /** player.openState: open once the host names a channel. */
  openState = 0;
  private started = false;
  /** True while a click's handlers run (`player.launchURL` needs it). */
  private userAction = false;
  private players: El[] = [];
  private compiled = new Map<string, (...args: unknown[]) => unknown>();
  private keyCache = new WeakMap<Img, Map<string, HTMLCanvasElement>>();
  private blanks = new WeakMap<Img, Map<number, boolean>>();
  private resImages = new Map<string, Img | undefined>();
  private logged = new Set<string>();
  private pressed: El | null = null;
  /** The playlist whose scroll bar thumb is held, and where it was grabbed. */
  private held: { list: El; grab: number } | null = null;
  /** The playlist row a double click may open: the current pick's, when the first press landed on it. */
  private linkRow = -1;
  /** Whether the pressed button showed down before the press (sticky buttons). */
  private wasDown = false;
  private hovered: El | null = null;
  private animating = false;
  private painting = false;
  /** Sonora: pintar sin esperar al cuadro (vista previa fuera de pantalla). */
  eager = false;
  /** Las imágenes pedidas desde el último pintado entero: las que están a la vista. */
  private used = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** True while painting the window shape. */
  shaping = false;
  /** The playlists a paint reached, to draw over the rest; null outside a paint. */
  lists: El[] | null = null;
  /** The playlists drawn at the last paint, for the pointer. */
  private shown: El[] = [];
  private shapeMask: HTMLCanvasElement | null = null;
  private lastShape = "";

  private images: Map<string, Img>;
  private theme: Node;

  themeAttr(name: string): string | undefined {
    return this.theme.attrs[name];
  }
  private send: Send;
  /** Seeks the skin's scripts have sent, so a drag's end seeks only once. */
  private seeks = 0;
  /** The skin's .js files, by lower-cased name. */
  private scripts: Map<string, string>;

  /** Sonora: la biblioteca y las playlists, cuando la skin tiene buscador o lista de playlists. */
  library: Library = { tracks: [], lists: [] };
  loadLibrary?: () => Promise<Library | null>;
  /** Las cajas de texto a la vista en el último pintado, y sus <input>. */
  edits: El[] = [];
  private inputs = new Map<El, HTMLInputElement>();
  /** Lo último que daba cada propiedad enlazada que tiene `_onchange`. */
  private followed = new Map<El, Map<string, unknown>>();
  /** Mientras corren esos `_onchange` nada vuelve al reproductor: sería mandarle lo que él mismo acaba de decir. */
  private echoing = false;

  /** Textos por defecto de los botones predefinidos, en el idioma de la app. */
  labels: Record<string, string> = {};

  /** Sonora: los ajustes del ecualizador de la app, por los que la skin puede pasar. */
  presets: { title: string; gains: number[] }[] = [];

  /** `prefix` is where the skin's preferences live in localStorage. */
  constructor(theme: Node, images: Map<string, Img>, send: Send, scripts: Map<string, string> = new Map(), prefix = "", viewId = "") {
    this.images = images;
    this.theme = theme;
    this.send = send;
    this.scripts = scripts;
    this.companion = prefix.replace(/:$/, "").replace(/^.*[\\/]/, "").replace(/\.wms$/i, ".js").toLowerCase();
    const viewNode = theme.children.find((n) => n.tag === "view" && (!viewId || n.attrs.id?.toLowerCase() === viewId.toLowerCase()));
    if (!viewNode) throw new Error("the skin has no view");
    const skin = () => this;
    const host: Host = {
      get state() { return skin().state; },
      get openState() { return skin().openState; },
      status: () => this.status(),
      elapsed: () => this.elapsed(),
      controlEnabled: (name) => this.controlEnabled(name),
      send: (msg) => {
        if (this.echoing && ["seek", "volume", "balance", "mute", "eq", "preset", "mode"].includes(msg.type)) return;
        if (msg.type === "seek") this.seeks++;
        this.send(msg);
      },
      userAction: () => this.userAction,
      set: (patch) => {
        if (this.echoing) return;
        const before = this.state;
        this.state = { ...this.state, ...patch };
        this.changed();
        if (this.started) this.modeEvents(before);
      },
      log: (msg) => this.log(msg),
      presets: () => this.presets,
      library: () => this.library,
      viewId: () => this.view.attr("id") ?? "",
      prefix,
    };
    this.extras = objects(host);
    const log = (msg: string) => this.log(msg);
    this.globals = Object.assign(Object.create(null), {
      ...CONSTANTS,
      player: wmpObject("player", this.extras.player, log),
      theme: wmpObject("theme", this.extras.theme, log),
      mediacenter: wmpObject("mediacenter", this.extras.mediacenter, log),
    });
    // Scripts, handlers and expressions all run inside `with (scope)`: element
    // ids first, then the WMP objects. Anything else falls through to the
    // global object, where the skin's own functions and variables live.
    // Sonora: Windows Media Player no distinguía mayúsculas en los nombres de las piezas (`Volume` es `volume`). Solo
    // si no hay ya una variable o función global con ese nombre exacto.
    // Sonora: el id de una pieza no tapa a estos objetos de WMP: con `<view id="player">` (Porsche Carrera GT, Snecx
    // Compact Player) `player.controls` «no existía» y no había ni volumen ni reproducir. `view`, `eq` y `vs` sí son
    // piezas: ahí las skins las nombran a propósito.
    const element = (k: string) =>
      /^(player|theme|mediacenter)$/i.test(k) ? undefined : (this.byId.get(k) ?? (k in globalThis ? undefined : this.byLower.get(k.toLowerCase())));
    this.scope = new Proxy(Object.create(null), {
      has: (_, k) => typeof k === "string" && (!!element(k) || k in this.globals),
      get: (_, k) => {
        if (typeof k !== "string") return undefined;
        const e = element(k);
        if (!e) return this.globals[k];
        const api = this.api(e);
        // Un botón `go` y una función `go()`: que se pueda llamar y seguir siendo la pieza.
        const own = (globalThis as Record<string, unknown>)[k];
        if (typeof own !== "function" || Function.prototype.toString.call(own).includes("[native code]")) return api;
        return new Proxy(own, {
          get: (f, p) => (p in api ? (api as Record<PropertyKey, unknown>)[p] : Reflect.get(f, p)),
          set: (_, p, v) => Reflect.set(api, p, v),
        });
      },
      set: (_, k, v) => {
        // `view = …` and the like: WMP's objects are read-only names.
        if (typeof k === "string" && !this.byId.has(k) && !(k in this.globals)) (globalThis as Record<string, unknown>)[k] = v;
        else this.log(`cannot assign to ${String(k)}`);
        return true;
      },
    });
    this.view = new El(viewNode, null, this);
    const index = (e: El) => {
      const id = e.attr("id");
      if (id && !this.byId.has(id)) this.byId.set(id, e);
      if (id && !this.byLower.has(id.toLowerCase())) this.byLower.set(id.toLowerCase(), e);
      e.kids.forEach(index);
    };
    index(this.view);
    this.byId.set("view", this.view);
    this.byLower.set("view", this.view);
    this.canvas.style.imageRendering = "pixelated";
    this.listen();
  }

  /** El nombre de la ventana de la skin que se dibuja, y su tamaño (0 = no se ve). */
  get viewId(): string {
    return this.view.attr("id")?.toLowerCase() ?? "";
  }

  /** Si la imagen se usó al dibujar lo que se ve. */
  shows(file: string): boolean {
    return this.used.has(file);
  }

  get size(): { width: number; height: number } {
    const { w, h } = this.view;
    return w > 0 && h > 0 ? { width: this.canvas.width, height: this.canvas.height } : { width: 0, height: 0 };
  }

  /** El guion que se llama como la skin: Windows Media Player lo cargaba aunque nadie lo nombrara. */
  private companion = "";

  /** Antes de cerrar la ventana: su `onClose`. */
  closing() {
    this.runOnClose();
  }

  // Sonora: PDA, Resizable y Tutorial llaman view.close() desde su propio onClose; sin esta guarda no terminaban
  // nunca (pila desbordada).
  private inClose = false;

  private runOnClose(): boolean {
    if (this.inClose) return false;
    this.inClose = true;
    try {
      this.fire(this.view, "onclose");
    } finally {
      this.inClose = false;
    }
    return true;
  }

  /** Runs the view's scripts and its onLoad, starts its timer, and paints. */
  start() {
    // Sonora: una ventana sin `scriptFile` usa los guiones que declaran las demás (vídeo y ajustes de muchas skins).
    const own = this.view.attr("scriptfile") ?? this.theme.children.filter((n) => n.tag === "view").map((n) => n.attrs.scriptfile ?? "").join(";");
    const files = [...new Set(own.split(";").map((f) => f.trim()).filter(Boolean))];
    if (this.scripts.has(this.companion) && !files.some((f) => f.replace(/^.*[\\/]/, "").toLowerCase() === this.companion)) files.push(this.companion);
    // What skin code sees; also what DevTools can read (AGENTS.md).
    (globalThis as Record<string, unknown>).__wmpScope = this.scope;
    for (const file of files) {
      const code = resScript(file) ?? this.scripts.get(filePath(file)) ?? this.scripts.get(baseName(file));
      if (code === undefined) {
        this.log(`missing script ${file}`);
        continue;
      }
      try {
        // Global code, so the skin's functions and variables are shared by
        // its files, its handlers and its attributes, as in WMP.
        // Inside the block, a top-level function becomes global only when
        // its declaration is reached; JScript hoists them all. Copy them out
        // first, so a statement that throws loses nothing declared below it
        // (`typeof`: the scan also finds functions in comments, and nested ones,
        // which are not in scope here).
        const hoist = [...code.matchAll(/^[ \t]*function\s+([A-Za-z_$][\w$]*)/gm)].map(([, name]) => `if (typeof ${name} == "function") globalThis.${name} = ${name};`).join(" ");
        // oxlint-disable-next-line no-eval -- skin code runs in this webview by design (ATA-107)
        (0, eval)(`with (__wmpScope) { ${hoist}\n${comCalls(code)}\n}`);
      } catch (e) {
        // Keep what layout needs: the file's literal constants.
        this.log(`script ${file} failed: ${String(e)}`);
        for (const [name, v] of constants([code])) (globalThis as Record<string, unknown>)[name] ??= v;
      }
    }
    this.aliasCalls(files);
    // Geometry as it is at load, for alignment, and every `jscript:` value,
    // worked out once here, in document order, as WMP does (ATA-219).
    this.loaded = true;
    for (const e of this.view.all()) {
      if (e.kind !== "none") for (const name of ["left", "top", "width", "height"] as const) e.geo(name);
      for (const [name, raw] of Object.entries(e.node.attrs)) if (!HANDLER.test(name) && /^\s*jscript:/i.test(raw)) this.value(e, name);
    }
    this.players = [...this.view.all()].filter((e) => e.node.tag === "player");
    this.started = true;
    this.openState = this.state.title ? OS_MEDIA_OPEN : 0;
    this.fire(this.view, "onload");
    this.follow(false);
    this.restartTimer();
    this.paint();
  }

  /** The element's object for scripts and expressions: its properties and
   * methods, case-insensitive, with WMP's own members on the elements that
   * stand for player objects (`<player>`, `<equalizerSettings>`, …). */
  private api(e: El): object {
    if (e.api) return e.api;
    const extra = this.extra(e);
    const methods = IDLE_METHODS[e.node.tag] ?? [];
    const member = (k: string) => {
      const lk = k.toLowerCase();
      if (extra && lk in extra) return "extra";
      if (methods.includes(lk) || COMMON.has(lk) || e.props.has(lk) || (e.kind === "effects" && EFFECT_MEMBERS.includes(lk))) return lk;
      // Handlers are not properties: `onLoad="OnLoad();"` must find the
      // skin's function, not the attribute.
      if (e.attr(lk) !== undefined && !HANDLER.test(lk) && KNOWN.has(lk)) return lk;
      if (e === this.view && ["close", "minimize", "returntomediacenter", "size", "title", "timerinterval", "minwidth", "minheight", "resizable"].includes(lk)) return lk;
      return null;
    };
    const api = new Proxy(Object.create(null), {
      has: (_, k) => typeof k === "string" && member(k) !== null,
      get: (_, k) => {
        if (typeof k !== "string") return undefined;
        if (k === "__wmpCall") return calls(api, true);
        const m = member(k);
        if (m === "extra") return extra![k.toLowerCase()];
        if (m === null) {
          this.log(`${e.attr("id") ?? e.node.tag}.${k} is not supported`);
          return undefined;
        }
        return this.getMember(e, m, methods);
      },
      set: (_, k, v) => {
        const lk = String(k).toLowerCase();
        if (extra && lk in extra) extra[lk] = v;
        else this.setProp(e, lk, v);
        return true;
      },
    });
    e.api = api;
    return api;
  }

  private extra(e: El): Record<string, any> | null {
    const tag = e.node.tag;
    const name = tag === "equalizersettings" ? "eq" : tag === "videosettings" ? "vs" : tag;
    const members = (this.extras as Record<string, Record<string, any>>)[name];
    return members && SILENT.has(tag) ? wmpObject(tag, members, (msg) => this.log(msg)) : null;
  }

  private getMember(e: El, name: string, methods: string[]): unknown {
    switch (name) {
      case "left": return e.x;
      case "top": return e.y;
      case "width": return e.w;
      case "height": return e.h;
      case "visible": return e.visible;
      case "enabled": return e.enabled;
      case "down": return e.shownDown();
      case "id": return e.attr("id");
      case "textwidth": return e.kind === "text" ? e.textWidth() : 0;
      case "value": return e.kind === "text" ? e.text() : ["slider", "custom", "progress"].includes(e.kind) ? e.range()[2] : this.typed(this.str(e, "value"));
      case "moveto": return (x: unknown, y: unknown, ms: unknown) => this.moveTo(e, Number(x), Number(y), Number(ms));
      case "movesizeto": return (x: unknown, y: unknown, w: unknown, h: unknown, ms: unknown) => this.moveSizeTo(e, [Number(x), Number(y), Number(w), Number(h)], Number(ms));
      case "alphablendto": return (alpha: unknown, ms: unknown) => this.fadeTo(e, Number(alpha), Number(ms));
      case "setfocus": return () => {};
      case "close": return () => this.close();
      case "minimize": return () => this.send({ type: "minimize" });
      // Sonora: la «ventana grande» es la de la app.
      case "returntomediacenter": return () => this.send({ type: "return" });
      case "size": return () => this.log("view.size: resizing by hand is not supported");
      case "minwidth": case "minheight": return this.num(e, name) ?? 0;
      // With no resizable, a view with a title bar is resizable (ATA-218).
      case "resizable": return this.bool(e, name, this.bool(e, "titlebar", true));
    }
    if (e.kind === "effects") {
      const i = this.effect(e);
      switch (name) {
        case "next": case "nextpreset": case "nexteffect": return () => this.stepEffect(e, 1);
        case "previous": case "prev": case "previouspreset": case "previouseffect": return () => this.stepEffect(e, -1);
        case "currenteffecttype": return EFFECTS[i].type;
        case "currentpreset": return EFFECTS[i].preset;
        case "currenteffecttitle": return EFFECTS[i].title;
        case "currentpresettitle": return EFFECTS[i].title;
      }
    }
    // Sonora: la lista de una `<playlist>` es la cola de la app mientras el guion no le ponga otra.
    if (e.kind === "playlist" && name === "playlist") return e.props.get("playlist") ?? this.extras.player.currentplaylist;
    if (e.kind === "playlist" && name === "itemcount") return e.listRows().count;
    if (e.kind === "listbox" && name === "selecteditem") return this.num(e, "selecteditem") ?? -1;
    // El texto escrito, tal cual: «1999» es un texto, no un número.
    if (e.kind === "editbox" && name === "value") return this.str(e, "value");
    // Sonora: `<popup>` abre un menú del sistema.
    if (e.node.tag === "popup" || e.node.tag === "listbox") {
      if (name === "appenditem") return (text: unknown) => void (e.items ??= []).push(String(text));
      if (name === "deleteitem" || name === "deleteall") return () => void (e.items = []);
      if (name === "getitem") return (i: unknown) => e.items?.[Number(i)] ?? "";
      if (name === "itemcount") return e.items?.length ?? 0;
      if (name === "show") return () => this.showPopup(e);
    }
    if (methods.includes(name)) return () => this.log(`${e.node.tag}.${name} does nothing yet`);
    return this.typed(this.value(e, name).v);
  }

  /** El `<popup>` que se abrió y espera respuesta. */
  private popupFor: El | null = null;

  private showPopup(e: El) {
    if (!this.userAction || !e.items?.length) return;
    this.popupFor = e;
    const [x, y] = this.origin(e);
    this.send({ type: "popup", items: e.items.slice(0, 60), selected: Number(this.str(e, "selecteditem") || -1), x, y });
  }

  /** El desplegable de una lista plegada: la cola y las playlists de la biblioteca. */
  private showLists(e: El, ev: MouseEvent) {
    const [x, y] = this.point(ev);
    const show = () => {
      this.popupFor = e;
      this.send({ type: "popup", items: ["Now Playing", ...this.library.lists.map((l) => l.name)].slice(0, 60), selected: -1, x, y });
    };
    // Sonora: la biblioteca se pide al abrir el desplegable, no al abrir la skin.
    if (this.library.lists.length || !this.loadLibrary) return show();
    void this.loadLibrary().then((library) => {
      if (library) this.library = library;
      show();
    });
  }

  /** La opción elegida en ese menú; el guion de la skin se entera por `selectedItem_onchange`. */
  popupPick(index: unknown) {
    const e = this.popupFor;
    if (!e || !Number.isInteger(index)) return;
    this.byUser(() => {
      if (e.kind !== "playlist") return this.setProp(e, "selecteditem", index);
      const i = Number(index) - 1;
      e.listName = this.library.lists[i]?.name ?? "";
      const player = this.extras.player as unknown as { playlistcollection: { getall(): { item(i: number): unknown } } };
      if (i < 0) e.props.delete("playlist");
      else e.props.set("playlist", player.playlistcollection.getall().item(i));
      this.paint();
    });
  }

  /** Numbers in the markup read as numbers, as WMP's typed properties do. */
  private typed(v: unknown): unknown {
    return typeof v === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : v;
  }

  /** A script sets an element's property: it wins over the markup, the skin
   * repaints, and the element's `<name>_onchange` runs. */
  private setProp(e: El, name: string, v: unknown) {
    const old = e.props.has(name) ? e.props.get(name) : undefined;
    if (FOLLOWS.test(e.attr(name) ?? "")) e.over.set(name, this.binding(e, name).v);
    e.props.set(name, v);
    if (e === this.view && name === "timerinterval") this.restartTimer();
    // Sonora: reescribir lo mismo no cambia nada a la vista (cxt1 lo hacía sin parar y se repintaba entera cada vez).
    if (old === v && typeof v !== "object" && !FOLLOWS.test(e.attr(name) ?? "")) return;
    this.changed();
    if (old !== v) this.fire(e, `${name}_onchange`);
  }

  /** The effect an effects element shows: its currentEffectType and
   * currentPreset, set by script or bound to `mediacenter`; with none set,
   * `mediacenter`'s, which is the listener's last choice. */
  effect(e: El): number {
    const type = this.str(e, "currenteffecttype");
    const mc = this.extras.mediacenter;
    return type ? effectIndex(type, this.num(e, "currentpreset") ?? 0) : effectIndex(mc.effecttype, mc.effectpreset);
  }

  /** effects.next() and previous(): the next effect, round the list. Each
   * property's _onchange runs, so the skin can save it to `mediacenter`. */
  private stepEffect(e: El, by: number) {
    let index = this.effect(e);
    // Sonora: los visualizadores ocultos (lista negra o filtro) se saltan.
    for (let tries = 0; tries < EFFECTS.length; tries++) {
      index = (index + by + EFFECTS.length) % EFFECTS.length;
      const { type, preset } = EFFECTS[index]!;
      if (type !== "Sonora" || !this.sonoraHidden.has(preset)) break;
    }
    this.setEffect(e, index);
  }

  /** Sonora: pone ese visualizador de la app donde se está viendo uno. */
  showSonora(preset: number) {
    const index = EFFECTS.findIndex((e) => e.type === "Sonora" && e.preset === preset);
    if (index >= 0 && this.sonoraEl) this.setEffect(this.sonoraEl, index);
  }

  /** Sonora: el menú de visualizaciones pedido con el teclado; `false` si no hay ninguna a la vista. */
  keyboardMenu(): boolean {
    const found = [this.sonoraEl, this.menuFor].find((e) => e?.shownInView());
    if (!found) return false;
    this.menuFor = found;
    this.send({ type: "effectsMenu", effect: this.effect(found) });
    return true;
  }

  private setEffect(e: El, index: number) {
    const { type, preset } = EFFECTS[index];
    // Saved for the next launch, whether or not the skin binds it.
    Object.assign(this.extras.mediacenter, { effecttype: type, effectpreset: preset });
    this.setProp(e, "currenteffecttype", type);
    this.setProp(e, "currentpreset", preset);
  }

  /** Calls `apply` with 0…1 over `ms`, then `done`; the timer lives in `e[slot]`. */
  private tween(e: El, slot: "move" | "fade", ms: number, apply: (t: number) => void, done: () => void) {
    if (e[slot]) clearTimeout(e[slot]);
    const t0 = performance.now();
    const step = () => {
      const t = ms > 0 ? Math.min(1, (performance.now() - t0) / ms) : 1;
      apply(t);
      this.changed();
      if (t < 1) e[slot] = setTimeout(step, 16);
      else {
        e[slot] = null;
        done();
      }
    };
    step();
  }

  /** WMP's alphaBlendTo: fades over `ms`, then runs onEndAlphaBlend. */
  private fadeTo(e: El, alpha: number, ms: number) {
    const from = this.num(e, "alphablend") ?? 255;
    this.tween(e, "fade", ms, (t) => e.props.set("alphablend", Math.round(from + (alpha - from) * t)), () => this.fire(e, "onendalphablend"));
  }

  /** WMP's moveSizeTo: like moveTo, and the size changes with it. */
  private moveSizeTo(e: El, to: number[], ms: number) {
    const from = [e.x, e.y, e.w, e.h];
    const names = ["left", "top", "width", "height"];
    this.tween(e, "move", ms, (t) => names.forEach((n, i) => e.props.set(n, Math.round(from[i] + (to[i] - from[i]) * t))), () => this.fire(e, "onendmove"));
  }

  /** Slides an element to (x, y) over `ms`, then runs its onEndMove. */
  private moveTo(e: El, x: number, y: number, ms: number) {
    if (e.move) clearTimeout(e.move);
    const [x0, y0, t0] = [e.x, e.y, performance.now()];
    const step = () => {
      const t = ms > 0 ? Math.min(1, (performance.now() - t0) / ms) : 1;
      e.props.set("left", Math.round(x0 + (x - x0) * t));
      e.props.set("top", Math.round(y0 + (y - y0) * t));
      this.changed();
      if (t < 1) e.move = setTimeout(step, 16);
      else {
        e.move = null;
        this.fire(e, "onendmove");
      }
    };
    step();
  }

  private restartTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const ms = this.num(this.view, "timerinterval") ?? 0;
    if (ms > 0 && this.view.has("ontimer")) this.timer = setInterval(() => this.fire(this.view, "ontimer"), ms);
  }

  private close() {
    if (this.runOnClose()) this.send({ type: "close" });
  }

  /** Runs an element's handler attribute, if it has one. */
  fire(e: El, attr: string, args: Record<string, unknown> = {}) {
    const code = e.attr(attr);
    if (code) this.run(e, code, args);
  }

  /** Sonora: varias skins llaman a sus propias funciones con otra capitalización (`UpdateMetaData` por
   * `UpdateMetadata`); en vez de fallar, se les da ese nombre también. */
  private aliasCalls(files: string[]) {
    const code = files.map((f) => this.scripts.get(filePath(f)) ?? this.scripts.get(baseName(f)) ?? "");
    const own = new Map<string, string>();
    for (const [, name] of code.join("\n").matchAll(/^[ \t]*function\s+([A-Za-z_$][\w$]*)/gm)) own.set(name!.toLowerCase(), name!);
    const global = globalThis as Record<string, unknown>;
    const attrs = [...this.view.all()].flatMap((e) => Object.values(e.node.attrs));
    for (const text of [...code, ...attrs])
      for (const [, name] of text.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
        const real = own.get(name!.toLowerCase());
        if (real && real !== name && !(name! in global) && typeof global[real] === "function") global[name!] = global[real];
      }
  }

  /** Runs skin code with the element's own members in scope (`value`,
   * `down`), then element ids and the WMP objects, then the skin's globals. */
  private run(e: El, code: string, args: Record<string, unknown> = {}): unknown {
    const names = Object.keys(args);
    const key = `${names.join(",")}\n${code}`;
    try {
      let f = this.compiled.get(key);
      if (!f) this.compiled.set(key, (f = new Function("scope", "self", ...names, `with (scope) with (self) {\n${comCalls(code)}\n}`) as (...a: unknown[]) => unknown));
      return f(this.scope, this.api(e), ...names.map((n) => args[n]));
    } catch (err) {
      this.log(`${e.attr("id") ?? `<${e.node.tag}>`}: ${code.trim().slice(0, 60)} failed: ${String(err)}`);
    }
  }

  log(msg: string) {
    if (this.logged.has(msg)) return;
    this.logged.add(msg);
    console.warn(`skin: ${msg}`);
  }

  image(name: string | undefined): Img | undefined {
    if (!name) return undefined;
    if (/^res:/i.test(name)) return this.resImage(name);
    // La portada de lo que suena, como la llama Windows Media Player.
    if (/^wmpimage_albumart/i.test(name)) return this.artImage();
    // Con su carpeta; si no existe así, `images` lo busca por el nombre suelto.
    const file = filePath(name);
    this.used.add(file);
    const img = this.images.get(file);
    // «has» es cierto también para las que aún se están decodificando.
    if (!img && !this.images.has(file)) this.log(`missing image ${name}`);
    return img;
  }

  private artPixels: { of: HTMLImageElement; img: Img } | null = null;

  private artImage(): Img | undefined {
    const art = this.art;
    if (!art) return undefined;
    if (this.artPixels?.of !== art) {
      const c = document.createElement("canvas");
      c.width = art.naturalWidth;
      c.height = art.naturalHeight;
      const g = c.getContext("2d", { willReadFrequently: true })!;
      g.drawImage(art, 0, 0);
      this.artPixels = { of: art, img: { width: c.width, height: c.height, data: g.getImageData(0, 0, c.width, c.height).data, bitmap: c } };
    }
    return this.artPixels.img;
  }

  /** Our own stand-in for a wmploc.dll image, or nothing. */
  private resImage(ref: string): Img | undefined {
    if (!this.resImages.has(ref)) {
      const px = resImage(ref);
      let img: Img | undefined;
      if (px) {
        const c = document.createElement("canvas");
        c.width = px.width;
        c.height = px.height;
        c.getContext("2d")!.putImageData(new ImageData(px.data, px.width, px.height), 0, 0);
        img = { ...px, bitmap: c };
      } else this.log(`no stand-in for ${ref}`);
      this.resImages.set(ref, img);
    }
    return this.resImages.get(ref);
  }

  /** Whether a stream is on, or being brought back. */
  get playing(): boolean {
    return ["playing", "buffering", "reconnecting"].includes(this.state.playState);
  }

  status(): string {
    const p = this.state.playState;
    return p === "stopped" ? "Ready" : p[0].toUpperCase() + p.slice(1);
  }

  /** The elapsed time: blank while stopped, as in WMP, and while a stream
   * is paused, because pausing drops it (player.ts) and its clock reads 0.
   * A paused pick keeps its place, so shows it. */
  elapsed(): string {
    const p = this.state.playState;
    return this.playing || (p === "paused" && this.state.duration > 0) ? clock(this.state.time) : "";
  }

  /** Whether a named transport control is enabled, or null for other names.
   * Previous and next switch channels; only a pick, which has a length, can seek. */
  controlEnabled(role: string): boolean | null {
    if (role === "play") return !this.playing;
    if (role === "pause" || role === "stop") return this.playing;
    // Tag names (prevbutton, ffwdelement, seekslider) and the
    // player.controls names that wmpenabled: uses.
    if (["prev", "previous", "next"].includes(role)) return true;
    if (role === "seek" || role === "currentposition") return this.state.duration > 0;
    if (["ffwd", "fastforward", "rew", "fastreverse"].includes(role)) return false;
    return null;
  }

  /** An attribute's value: set by script, plain, a binding, or an expression. */
  private value(e: El, name: string): { ok: boolean; v?: unknown } {
    if (e.props.has(name)) {
      // Como en WMP, lo escrito por un guion sobre un `wmpprop:` dura hasta que
      // cambia lo enlazado: Alienware hace `volume.value = player.settings.volume`
      // al cargar y el volumen se quedaba dibujado en ese valor para siempre.
      if (!e.over.has(name) || Object.is(this.binding(e, name).v, e.over.get(name))) {
        const v = e.props.get(name);
        return { ok: true, v: typeof v === "string" ? (resString(v, (msg) => this.log(msg)) ?? v) : v };
      }
      e.props.delete(name);
      e.over.delete(name);
    }
    return this.binding(e, name);
  }

  /** Lo que dice el marcado, sin contar lo que haya escrito un guion. */
  private binding(e: El, name: string): { ok: boolean; v?: unknown } {
    const raw = e.attr(name);
    if (raw === undefined) return { ok: false };
    const m = BINDING.exec(raw);
    if (!m) return { ok: true, v: resString(raw, (msg) => this.log(msg)) ?? raw };
    const [, kind, expr] = m;
    const k = kind.toLowerCase();
    if (k === "wmpenabled" || k === "wmpdisabled") {
      const control = /^player\.controls\.(\w+)$/i.exec(expr);
      const v = control ? this.controlEnabled(control[1].toLowerCase()) : null;
      return v === null ? this.fail(name, raw) : { ok: true, v: k === "wmpenabled" ? v : !v };
    }
    // wmpprop: reads the object model (`player.currentMedia.name`) or another
    // element (`bgTransports.left`), and is worked out again on every paint,
    // so it follows the player's state and whatever the scripts change.
    // jscript: may call the skin's functions; WMP works it out once, after
    // the scripts run, and never again (ATA-219).
    const once = k === "jscript" && this.loaded;
    if (once && e.once.has(name)) return e.once.get(name)!;
    const result = this.evaluate(e, name, raw, expr);
    if (once) e.once.set(name, result);
    return result;
  }

  private evaluate(e: El, name: string, raw: string, expr: string): { ok: boolean; v?: unknown } {
    try {
      // An element's own properties come first: `width="jscript:parent.width-left;"`.
      let f = this.compiled.get(expr);
      if (!f) this.compiled.set(expr, (f = new Function("scope", "self", `with (scope) with (self) { return (${comCalls(expr)}); }`) as (...a: unknown[]) => unknown));
      return { ok: true, v: f(this.scope, this.api(e)) };
    } catch (error) {
      if (error instanceof SyntaxError && /^\s*if\s*\(/.test(expr)) this.run(e, expr);
      return this.fail(name, raw);
    }
  }

  private fail(name: string, raw: string) {
    this.log(`${name}="${raw}" could not be worked out, ignored`);
    return { ok: false };
  }

  num(e: El, name: string): number | null {
    const { ok, v } = this.value(e, name);
    if (!ok) return null;
    const n = typeof v === "number" ? v : parseFloat(String(v));
    return Number.isFinite(n) ? n : null;
  }

  bool(e: El, name: string, fallback: boolean): boolean {
    const { ok, v } = this.value(e, name);
    if (!ok) return fallback;
    if (typeof v !== "string") return Boolean(v);
    // As WMP's OLE conversion: true or false, or a number, non-zero being
    // true. Anything else keeps the default (ATA-218).
    const t = v.trim().toLowerCase();
    if (t === "true" || t === "false") return t === "true";
    return t && Number.isFinite(Number(t)) ? Number(t) !== 0 : fallback;
  }

  str(e: El, name: string): string {
    const { ok, v } = this.value(e, name);
    return ok && v !== undefined && v !== null ? String(v) : "";
  }

  /** Whether every pixel of `img` is `rgb`, cached. */
  blank(img: Img, rgb: number | null): boolean {
    if (rgb === null) return false;
    let byColor = this.blanks.get(img);
    if (!byColor) this.blanks.set(img, (byColor = new Map()));
    let all = byColor.get(rgb);
    if (all === undefined) {
      all = true;
      for (let y = 0; y < img.height && all; y++) for (let x = 0; x < img.width && all; x++) all = rgbAt(img, x, y) === rgb;
      byColor.set(rgb, all);
    }
    return all;
  }

  /** `img` with the given colour made transparent, cached. */
  keyedImage(img: Img, ...rgbs: (number | null)[]): CanvasImageSource {
    const colors = rgbs.filter((c) => c !== null);
    return colors.length ? this.cached(img, `key${colors.join(",")}`, () => keyed(img, this.withNear(img, colors))) : img.bitmap;
  }

  private withNear(img: Img, colors: number[]): number[] {
    return colors.flatMap((c) => [c, ...this.nearKey(img, c)]);
  }

  /** Sonora: una imagen de paleta guardada en color de 16 bits trae el hueco corrido un par de tonos (los altavoces
   * de YIL: #639cff en vez de #6699ff; el marco de TinyPlayer: #f800f8 en vez de magenta). Solo si el color declarado no está en ninguna parte. */
  private nearKey(img: Img, key: number): number[] {
    const count = new Map<number, number>();
    for (let i = 0; i < img.data.length; i += 4) {
      const rgb = (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2];
      if (rgb === key) return [];
      if ([16, 8, 0].every((shift) => Math.abs(((rgb >> shift) & 255) - ((key >> shift) & 255)) <= 8)) count.set(rgb, (count.get(rgb) ?? 0) + 1);
    }
    return [...count].filter(([, n]) => n > (img.width * img.height) / 20).map(([rgb]) => rgb);
  }

  /** A mask for compositing: the pixels of `img` in `colors`, opaque. */
  maskImage(img: Img, colors: number[]): CanvasImageSource {
    return this.cached(img, `mask${colors.join(",")}`, () => keyed(img, this.withNear(img, colors), true));
  }

  private silhouettes = new WeakMap<Img, boolean>();

  /** Sonora: imagen de dos colores, negro y blanco puros. */
  isSilhouette(img: Img): boolean {
    let found = this.silhouettes.get(img);
    if (found === undefined) {
      let black = 0;
      let white = 0;
      found = true;
      for (let i = 0; i < img.data.length && found; i += 4) {
        const rgb = (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2];
        if (rgb === 0 && img.data[i + 3] === 255) black++;
        else if (rgb === 0xffffff) white++;
        else found = false;
      }
      this.silhouettes.set(img, (found = found && black > 0 && white > 0));
    }
    return found;
  }

  private alphaCache = new WeakMap<Img, boolean>();

  /** Sonora: si la imagen ya trae zonas transparentes propias (PNG, GIF), no solo un color que hace de hueco. */
  hasAlpha(img: Img): boolean {
    let found = this.alphaCache.get(img);
    if (found === undefined) {
      let clear = 0;
      for (let i = 3; i < img.data.length; i += 4) if (img.data[i] < 8) clear++;
      this.alphaCache.set(img, (found = clear > (img.width * img.height) / 200));
    }
    return found;
  }

  private cached(img: Img, tag: string, make: () => Uint8ClampedArray<ArrayBuffer>): HTMLCanvasElement {
    let byTag = this.keyCache.get(img);
    if (!byTag) this.keyCache.set(img, (byTag = new Map()));
    let c = byTag.get(tag);
    if (!c) {
      c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      c.getContext("2d")!.putImageData(new ImageData(make(), img.width, img.height), 0, 0);
      byTag.set(tag, c);
    }
    return c;
  }

  /** Something scripts or the player changed: work geometry out again,
   * and repaint (and reshape the window, unless only the clock moved) once
   * the current handler is done. */
  changed(reshape = true) {
    this.gen++;
    if (reshape) this.shapeMask = null;
    // Sonora: una pintada por cuadro, no una por manejador (BlackBerry_Storm hacía 280 por segundo). La primera y la
    // vista previa, ya: una página oculta puede no recibir cuadros. Con la ventana tapada no se pinta nada.
    if (this.started && this.canvas.width && !this.eager) return this.animate("all");
    if (this.painting) return;
    this.painting = true;
    queueMicrotask(() => {
      this.painting = false;
      this.paint();
    });
  }

  /** Paints the view onto the canvas, inside the window shape, and sends
   * the window its new shape when that changed. */
  paint(refind = true) {
    const { w, h } = this.view;
    if (w <= 0 || h <= 0) return;
    if (!this.shapeMask) {
      this.shaping = true;
      this.shapeMask = document.createElement("canvas");
      this.draw(this.shapeMask, w, h);
      this.shaping = false;
      const shape = this.shape();
      const key = JSON.stringify(shape);
      if (this.started && key !== this.lastShape) {
        this.lastShape = key;
        this.send({ type: "shape", ...shape });
      }
    }
    this.effectsShown = false;
    this.sonora = null;
    if (refind) this.used.clear();
    this.clock = performance.now();
    if (!refind && this.fx.length) {
      // Only a scrolling text moved, clear of the visualisations: what
      // covers them is as it was.
      this.fxSolid = "#000";
      this.drawShaped(this.canvas);
      this.paintFx();
      return this.effectsChanged();
    }
    this.fxFound = [];
    // Sonora: un casi blanco de testigo. Lo que tapa en blanco puro y lo destapado se distinguen, y así basta esta
    // pasada para saber si cambió algo encima de las visualizaciones.
    this.fxSolid = WITNESS;
    this.finding = true;
    // On a canvas of its own: reading pixels back from the window's canvas
    // would move it off the GPU.
    const g = this.drawShaped(this.probe.canvas);
    this.finding = false;
    // The view again, with each visualisation black instead of white: the
    // difference is how much of it shows through what is drawn over it.
    const found = this.fxFound.map((el) => {
      const [x, y] = this.origin(el);
      const part: [number, number, number, number] = [Math.max(0, x), Math.max(0, y), 0, 0];
      part[2] = Math.min(w, x + el.w) - part[0];
      part[3] = Math.min(h, y + el.h) - part[1];
      return { el, x, y, part, white: part[2] > 0 && part[3] > 0 ? g.getImageData(...part).data : null };
    });
    const seen = found.filter((f) => f.white);
    const unchanged =
      seen.length === this.fx.length &&
      seen.every((f, i) => {
        const old = this.fx[i];
        return old.el === f.el && old.x === f.x && old.y === f.y && old.part.every((n, j) => n === f.part[j]) && samePixels(old.seen, f.white!);
      });
    // Sonora: sin cambios encima, la máscara y la cubierta de antes sirven (se ahorra otra pintada entera y la resta).
    if (!unchanged) {
      this.fx = [];
      this.fxSolid = "#000";
      this.drawShaped(this.probe.canvas);
      // ponytail: overlapping visualisations would read each other as cover; no skin seen has two.
      for (const { el, x, y, part, white } of seen) {
        const { mask, cover } = overlay(white!, g.getImageData(...part).data, WITNESS_SUM);
        const image = (name: string, data: Uint8ClampedArray<ArrayBuffer>) => {
          const c = el.canvas(name, part[2], part[3]);
          c.putImageData(new ImageData(data, part[2], part[3]), 0, 0);
          return c.canvas;
        };
        this.fx.push({ el, x, y, part, mask: image("mask", mask), cover: image("cover", cover), seen: white! });
      }
    }
    if (this.canvas.width !== w || this.canvas.height !== h) [this.canvas.width, this.canvas.height] = [w, h];
    const out = this.canvas.getContext("2d")!;
    out.clearRect(0, 0, w, h);
    out.drawImage(this.probe.canvas, 0, 0);
    this.paintFx();
    this.effectsChanged();
  }

  /** Sonora: avisa de cada pintada (la capa de bordes suavizados copia el lienzo). */
  onPaint?: () => void;

  /** Frames only while a visualisation is on screen: none while it is hidden. */
  private effectsChanged() {
    this.onPaint?.();
    this.placeInputs();
    const sonora = JSON.stringify(this.sonora);
    if (this.started && (this.effectsShown !== this.effectsOn || sonora !== this.sonoraSent)) {
      this.effectsOn = this.effectsShown;
      this.sonoraSent = sonora;
      this.send({ type: "effects", on: this.effectsOn, sonora: this.sonora });
    }
  }

  /** An analyser frame from the host: repaint the visualisations on the
   * next display frame, if one shows it. */
  setFrame(f: Frame) {
    this.frame = f;
    if (this.effectsOn) this.animate("fx");
  }

  /** The show's picture from the host, decoded, then drawn. One that does
   * not decode leaves the background colour. */
  setArt(image: unknown) {
    const gen = ++this.artGen;
    const show = (img: HTMLImageElement | null) => {
      if (gen !== this.artGen) return;
      this.art = img;
      // La portada puede ir también en el hueco del vídeo, que se pinta con la skin entera.
      this.animate("all");
    };
    if (typeof image !== "string") return show(null);
    const img = new Image();
    img.src = image;
    img.decode().then(
      () => show(img),
      () => {
        console.warn("skin: the show picture does not decode");
        show(null);
      },
    );
  }

  /** A right click: on a visualisation, the host's menu of effects for it
   * (ATA-190), and true; elsewhere false. */
  menu(ev: MouseEvent): boolean {
    const found = this.at(ev);
    if (found?.kind !== "effects") return false;
    this.menuFor = found;
    this.send({ type: "effectsMenu", effect: this.effect(found) });
    return true;
  }

  /** The effect picked in that menu, saved as next() saves it. */
  pickEffect(index: unknown) {
    if (this.menuFor && Number.isInteger(index) && EFFECTS[index as number]) this.setEffect(this.menuFor, index as number);
  }

  /** Redraws each visualisation in its part of the canvas, under what covers it. */
  private paintFx() {
    const g = this.canvas.getContext("2d")!;
    for (const { el, x, y, part, mask, cover } of this.fx) {
      const fx = el.canvas("fx", part[2], part[3]);
      el.drawFx(fx, x - part[0], y - part[1]);
      fx.globalCompositeOperation = "destination-in";
      fx.drawImage(mask, 0, 0);
      fx.globalCompositeOperation = "lighter";
      fx.drawImage(cover, 0, 0);
      fx.globalCompositeOperation = "source-over";
      g.clearRect(...part);
      g.drawImage(fx.canvas, part[0], part[1]);
    }
  }

  /** Where an element's top-left is on the canvas. */
  origin(el: El): [number, number] {
    let [x, y] = [0, 0];
    for (let e: El | null = el; e && e !== this.view; e = e.parent) [x, y] = [x + e.x, y + e.y];
    return [x, y];
  }

  /** Whether an element overlaps a visualisation's part of the canvas. */
  overFx(el: El): boolean {
    const [x, y] = this.origin(el);
    return this.fx.some(({ part: [px, py, pw, ph] }) => x < px + pw && px < x + el.w && y < py + ph && py < y + el.h);
  }

  /** Paints the view onto `c`, inside the window shape. */
  private drawShaped(c: HTMLCanvasElement): CanvasRenderingContext2D {
    const g = this.draw(c, this.view.w, this.view.h);
    g.globalCompositeOperation = "destination-in";
    g.drawImage(this.shapeMask!, 0, 0);
    g.globalCompositeOperation = "source-over";
    return g;
  }

  private draw(c: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, w, h);
    // The view's own position is the window's, not a place on the canvas.
    g.save();
    g.translate(-this.view.x, -this.view.y);
    this.lists = [];
    this.edits = [];
    this.view.paint(g);
    g.restore();
    // WMP's playlist is a window of its own, so it lies over every image in
    // the view, whatever its zIndex or place in the markup: 9SeriesDefault's
    // panel bitmaps come after its list, HOB's list has zIndex -2, and Hard
    // Boiled's drawer frame covers its list. Skins hide the list while a
    // drawer slides for this reason (9SeriesDefault's onEndMove).
    const lists = this.lists;
    this.lists = null;
    // What lies under a list with no background, for its text colour, read
    // where reading is cheap: the full paint's probe canvas.
    if (c === this.probe.canvas)
      for (const list of lists) {
        const [x, y] = this.origin(list);
        const [x0, y0, x1, y1] = [Math.max(0, x), Math.max(0, y), Math.min(w, x + list.w), Math.min(h, y + list.h)];
        if (list.color("backgroundcolor") === null && x1 > x0 && y1 > y0) list.under = average(g.getImageData(x0, y0, x1 - x0, y1 - y0).data);
      }
    // A window is part of the shape, even over a subview's clippingColor:
    // TEDDY's list sits in a hole in its drawer.
    for (const list of lists) {
      const [x, y] = this.origin(list);
      g.save();
      if (this.shaping) g.fillRect(x, y, list.w, list.h);
      else {
        g.translate(x - list.x, y - list.y);
        list.paint(g);
      }
      g.restore();
    }
    this.shown = lists;
    return g;
  }

  /** The view's size and its opaque pixels, for the window region: the
   * skin's images, without visualisations or text. */
  shape() {
    const { width, height } = this.shapeMask!;
    const data = this.shapeMask!.getContext("2d")!.getImageData(0, 0, width, height);
    return { width, height, rects: runs(data) };
  }

  setState(s: State) {
    const old = this.state;
    const before = { ps: playState(old.playState), status: this.status(), title: old.title, channel: old.channel };
    this.state = s;
    // Repaint for what skins show, not for the level or a sub-second clock.
    const shown = (t: State) => JSON.stringify([t.playState, t.channel, t.title, t.author, t.location, t.items, t.volume, t.mute, t.balance, t.eq, t.covered, t.shuffle, t.loop, t.preset, t.rating]);
    if (shown(old) !== shown(s)) this.changed();
    else if (Math.floor(old.time) !== Math.floor(s.time)) this.changed(false);
    if (this.started) {
      this.events(before);
      this.modeEvents(old);
      this.follow();
    }
  }

  /** WMP avisa (`value_onchange`…) cuando cambia algo enlazado con `wmpprop:`, no solo cuando lo toca el usuario:
   * los contadores de tiempo dibujados con imágenes (Alienware) se mueven así. */
  private follow(notify = true) {
    this.echoing = true;
    try {
      for (const e of this.view.all()) {
        for (const attr of Object.keys(e.node.attrs)) {
          if (!attr.endsWith("_onchange")) continue;
          const name = attr.slice(0, -"_onchange".length);
          if (e.dragValue !== null || !FOLLOWS.test(e.attr(name) ?? "")) continue;
          const { v } = this.binding(e, name);
          // Al segundo: la posición cambia varias veces por segundo y repintar de más cuesta.
          const now = typeof v === "number" ? Math.floor(v) : v;
          let seen = this.followed.get(e);
          if (!seen) this.followed.set(e, (seen = new Map()));
          if (seen.has(name) && Object.is(seen.get(name), now)) continue;
          seen.set(name, now);
          if (notify) this.fire(e, attr);
        }
      }
    } finally {
      this.echoing = false;
    }
  }

  /** `modeChange` de `<player>`: cambió aleatorio o repetir, desde la skin o desde la app. */
  private modeEvents(before: State) {
    for (const mode of ["shuffle", "loop"] as const) {
      if (!!this.state[mode] === !!before[mode]) continue;
      for (const p of this.players) this.fire(p, "modechange", { ModeName: mode, NewValue: !!this.state[mode] });
    }
  }

  /** The `<player>` events that follow from a new state, in WMP's order:
   * the open state, then the play state. A channel switch passes through
   * osMediaChanging, as a new item does in WMP. */
  private events(before: { ps: number; status: string; title: string; channel: number }) {
    const players = this.players;
    const fire = (name: string, value?: unknown) => {
      for (const p of players) {
        this.fire(p, `${name}_onchange`);
        if (name === "openstate" || name === "playstate") this.fire(p, `${name}change`, { NewState: value });
      }
    };
    const s = this.state;
    const open = s.title ? OS_MEDIA_OPEN : 0;
    if (s.title !== before.title || s.channel !== before.channel) {
      if (before.title && open) {
        this.openState = OS_MEDIA_CHANGING;
        fire("openstate", OS_MEDIA_CHANGING);
      }
      this.openState = open;
      fire("openstate", open);
      for (const p of players) this.fire(p, "mediachange", { Item: this.extras.player.currentmedia });
      fire("currentmedia");
      fire("url");
    }
    if (playState(s.playState) !== before.ps) fire("playstate", playState(s.playState));
    if (this.status() !== before.status) {
      fire("status");
      for (const p of players) this.fire(p, "statuschange");
    }
  }

  /** Repaint everything in `ms`, or sooner if already due: a scrolling
   * text's next step, rather than every display frame (ATA-116). None while
   * the player is covered; minimised, Rust hides the webview, which stops it. */
  later(ms: number, overFx: boolean) {
    if (this.state.covered) return;
    this.stepOverFx ||= overFx;
    const at = performance.now() + ms;
    if (at >= this.stepAt) return;
    clearTimeout(this.stepTimer);
    this.stepAt = at;
    this.stepTimer = setTimeout(() => {
      this.stepAt = Infinity;
      this.animate(this.stepOverFx ? "all" : "scroll");
      this.stepOverFx = false;
    }, ms);
  }

  /** Something on screen moves: repaint on the next frame. "fx": only the
   * visualisations; "scroll": everything, but what covers the visualisations
   * is as it was; "all": everything. */
  animate(what: "fx" | "scroll" | "all" = "all") {
    const order = ["fx", "scroll", "all"];
    if (order.indexOf(what) > order.indexOf(this.pending)) this.pending = what;
    if (this.animating) return;
    this.animating = true;
    requestAnimationFrame(() => {
      this.animating = false;
      const what = this.pending;
      this.pending = "fx";
      if (what === "all") this.paint();
      else if (what === "scroll") this.paint(false);
      else {
        this.paintFx();
        this.onPaint?.();
      }
    });
  }

  /** The pointer in view coordinates. */
  private point(ev: MouseEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [((ev.clientX - r.left) * this.canvas.width) / r.width, ((ev.clientY - r.top) * this.canvas.height) / r.height];
  }

  private at(ev: MouseEvent): El | null {
    const [x, y] = this.point(ev);
    // The playlists first, since they lie over everything (draw).
    for (const list of [...this.shown].reverse()) {
      const [lx, ly] = this.origin(list);
      if (x >= lx && y >= ly && x < lx + list.w && y < ly + list.h) return list;
    }
    return this.view.hit(x + this.view.x, y + this.view.y);
  }

  private listen() {
    const c = this.canvas;
    c.addEventListener("mousemove", (ev) => {
      if (this.held) {
        const { list, grab } = this.held;
        list.dragThumb(this.point(ev)[1] - list.origin()[1] - list.y - grab);
        this.paint();
        return;
      }
      if (this.pressed && (this.pressed.kind === "slider" || this.pressed.kind === "custom")) {
        this.slide(this.pressed, ev, false);
        return;
      }
      const found = this.at(ev);
      this.hover(found?.interactive() && found.enabled ? found : null);
      // Sonora: un botón desactivado (Stop o Pausa sin nada sonando) también dice qué es.
      this.canvas.title = found?.interactive() ? found.tooltip() : "";
    });
    c.addEventListener("mouseleave", () => this.hover(null));
    c.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      const found = this.at(ev);
      // Un botón desactivado no hace nada, pero tampoco impide mover la ventana: deepbluesomething tiene uno del
      // tamaño de toda la skin.
      // Las listas primero: con un onDblClick contarían como botón.
      const isList = found?.kind === "playlist" || found?.kind === "listbox";
      if (!isList && found?.interactive() && !found.enabled) {
        if (this.opaque(ev)) this.send({ type: "drag" });
        return;
      }
      if (!isList && found?.interactive()) {
        this.pressed = found;
        this.wasDown = found.shownDown();
        if (found.kind === "slider" || found.kind === "custom") this.slide(found, ev, false);
        found.down = true;
        this.fire(found, "onmousedown");
        this.paint();
      } else if (isList && (found.dropdown || this.point(ev)[1] - found.origin()[1] - found.y < found.header)) {
        this.showLists(found, ev);
      } else if (isList) {
        const [px, py] = this.point(ev);
        const [ox, oy] = found.origin();
        const grab = found.pressBar(px - ox, py - oy);
        if (grab === null) this.pick(found, ev);
        else {
          if (grab >= 0) this.held = { list: found, grab };
          // A double click on the bar scrolls; it never opens a pick's page.
          this.linkRow = -1;
          this.paint();
        }
      } else if (found?.kind === "effects") {
        // Un clic en el visualizador pasa al siguiente, aunque la skin no lo diga (Headspace).
        this.byUser(() => this.stepEffect(found, 1));
      } else if (found || this.opaque(ev)) {
        // The body of the skin: move the window.
        this.send({ type: "drag" });
      }
    });
    c.addEventListener("wheel", (ev) => {
      const found = this.at(ev);
      if (found?.kind !== "playlist" && found?.kind !== "listbox") return;
      found.scrollBy(Math.sign(ev.deltaY));
      this.paint();
    });
    c.addEventListener("dblclick", (ev) => {
      const found = this.at(ev);
      if ((found?.interactive() || found?.kind === "listbox") && found.enabled) this.byUser(() => this.fire(found, "ondblclick"));
      // A pick links to its episode page on nts.live: a double click on
      // the title, or on the pick's playlist row. A press still drags the window.
      else if (this.state.link && (found?.kind === "playlist" ? found.rowAt(this.point(ev)[1] - found.origin()[1]) === this.linkRow : found?.kind === "text" && TITLE.test(found.attr("value") ?? "")))
        this.send({ type: "launchUrl", url: this.state.link });
    });
    window.addEventListener("mouseup", (ev) => {
      this.held = null;
      const e = this.pressed;
      if (!e) return;
      this.pressed = null;
      e.down = false;
      if (e.kind === "slider" || e.kind === "custom") this.slide(e, ev, true);
      else {
        const inside = this.at(ev) === e;
        // A sticky button toggles its down property on a click, before its
        // onClick reads it. One whose down follows the player (a `wmpprop:`
        // binding, or a mute button's own) goes back to it after the
        // handler, which has set what it shows. So does a loop or shuffle
        // button whose `jscript:` down reads getMode, unlike WMP: a radio
        // has neither (ATA-219).
        const down = e.attr("down") ?? "";
        const bound = FOLLOWS.test(down) || e.mode() !== null || /^\s*jscript:.*getmode\s*\(/i.test(down) || (e.role === "mute" && !e.has("down"));
        if (inside && this.bool(e, "sticky", false)) this.setProp(e, "down", !this.wasDown);
        if (inside) this.click(e);
        if (bound) e.props.delete("down");
      }
      this.changed();
    });
  }

  private hover(target: El | null) {
    if (target === this.hovered) return;
    const was = this.hovered;
    if (was) was.hover = false;
    if (target) target.hover = true;
    this.hovered = target;
    this.canvas.title = target?.tooltip() ?? "";
    this.canvas.style.cursor = target && this.str(target, "cursor").toLowerCase() === "hand" ? "pointer" : "default";
    if (was) this.fire(was, "onmouseout");
    if (target) this.fire(target, "onmouseover");
    this.paint();
  }

  /** Whether the pixel under the pointer is part of the skin. */
  private opaque(ev: MouseEvent): boolean {
    const [x, y] = this.point(ev);
    return this.canvas.getContext("2d")!.getImageData(Math.floor(x), Math.floor(y), 1, 1).data[3] > 0;
  }

  private slide(e: El, ev: MouseEvent, done: boolean) {
    const [x, y] = this.point(ev);
    const [ox, oy] = e.origin();
    const v = e.valueAt(x - ox, y - oy);
    if (v !== null && v !== e.dragValue) {
      e.dragValue = v;
      // Whatever the slider's own range, the protocol wants 0..1 and -1..1.
      const t = e.fraction();
      // Set locally too, so the slider holds still until the host's next state.
      if (e.role === "volume") {
        this.state.volume = t;
        this.send({ type: "volume", value: t });
      } else if (e.role === "balance") {
        this.state.balance = t * 2 - 1;
        this.send({ type: "balance", value: t * 2 - 1 });
      }
      this.fire(e, "value_onchange");
    }
    if (done) {
      const seeks = this.seeks;
      this.fire(e, "ondragend");
      this.fire(e, "onmouseup");
      // A seek goes out once, when the drag ends, unless the skin's onDragEnd
      // (Classic) or onMouseUp (QuantumRedshift) sent it. Television's misspells
      // currentPosition and sends none.
      if (e.role === "seek" && this.state.duration > 0 && this.seeks === seeks) {
        const seconds = e.fraction() * this.state.duration;
        // Set locally too, so the thumb stays where it was dropped.
        this.state.time = seconds;
        this.send({ type: "seek", seconds });
      }
      // A slider that follows nothing keeps the dropped value, as in WMP
      // (TwinBlade's seek bar); value_onchange already ran during the drag.
      if (e.dragValue !== null && !BINDING.test(e.attr("value") ?? "") && !["volume", "balance", "seek"].includes(e.role)) e.props.set("value", e.dragValue);
      // Back to the player's value.
      e.dragValue = null;
    }
    this.paint();
  }

  /** Runs `f` as the user's own action: only then may a skin open a link. */
  private byUser(f: () => void) {
    this.userAction = true;
    try {
      f();
    } finally {
      this.userAction = false;
    }
  }

  /** La lista propia que un guion puso en una `<playlist>`, o null si enseña la cola de la app. */
  ownList(e: El): { ids: number[] } | null {
    return this.extras.lists.owned(e.props.get("playlist"));
  }

  /** Pone cada <input> sobre su caja. También lo llama la página al cambiar el tamaño. */
  placeInputs() {
    const shown = new Set(this.edits.filter((e) => e.shownInView()));
    for (const [e, input] of this.inputs) if (!shown.has(e)) input.style.display = "none";
    if (!shown.size) return;
    const scale = (parseFloat(this.canvas.style.width) || this.canvas.width) / this.canvas.width;
    for (const e of shown) {
      let input = this.inputs.get(e);
      const [x, y] = this.origin(e);
      if (!input) {
        this.inputs.set(e, (input = this.textBox(e)));
        // Si la skin ya dibuja la caja debajo, el campo va transparente: si no, se veía otra caja encima, más blanca.
        // Se mira una vez, al aparecer (leer el lienzo en cada pintada cuesta).
        const drawn = this.canvas.getContext("2d")!.getImageData(x + e.x - this.view.x, y + e.y - this.view.y, Math.max(1, e.w), Math.max(1, e.h));
        if (plainBox(drawn.data, e.color("foregroundcolor") ?? 0)) input.dataset.bare = "1";
      }
      const value = this.str(e, "value");
      if (input.value !== value) input.value = value;
      Object.assign(input.style, {
        display: "block",
        left: `${(x + e.x - this.view.x) * scale}px`,
        // Un píxel arriba: WebKit asienta el texto algo bajo en cajas tan chicas.
        top: `${(y + e.y - this.view.y - 1) * scale}px`,
        width: `${e.w * scale}px`,
        height: `${e.h * scale}px`,
        font: e.font().replace(/(\d+)px/, (_, px) => `${Number(px) * scale}px`),
        lineHeight: `${e.h * scale}px`,
        color: css(e.color("foregroundcolor") ?? 0),
        background: input.dataset.bare ? "transparent" : css(e.color("backgroundcolor") ?? 0xffffff),
      });
    }
  }

  private textBox(e: El): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.spellcheck = false;
    input.autocomplete = "off";
    const limit = this.num(e, "textlimit");
    if (limit && limit > 0) input.maxLength = limit;
    input.style.cssText = "position:fixed; margin:0; padding:0 1px; overflow:hidden; border:0; border-radius:0; outline:none; box-sizing:border-box; user-select:text;";
    // Los guiones leen `event.keyCode`: se llaman dentro del propio evento para que exista.
    input.addEventListener("input", () => this.setProp(e, "value", input.value));
    input.addEventListener("keyup", () => this.byUser(() => this.fire(e, "onkeyup")));
    input.addEventListener("keydown", () => this.byUser(() => this.fire(e, "onkeydown")));
    input.addEventListener("focus", () => this.byUser(() => this.fire(e, "onfocus")));
    input.addEventListener("blur", () => this.byUser(() => this.fire(e, "onblur")));
    document.body.append(input);
    return input;
  }

  /** A click on a playlist row selects that item, playing it if the player was playing. */
  private pick(list: El, ev: MouseEvent) {
    const i = list.rowAt(this.point(ev)[1] - list.origin()[1]);
    if (i < 0) return;
    if (list.kind === "listbox") return void this.byUser(() => this.setProp(list, "selecteditem", i));
    const own = this.ownList(list);
    if (own) return void this.send({ type: "playTracks", ids: [...own.ids], index: i });
    if (this.state.headers?.includes(i)) return;
    this.send({ type: "select", index: i });
    // A double click opens a pick only if its row was already the current pick
    // at the first press: one that starts it should not open its page as well.
    if (!(ev.detail > 1)) this.linkRow = i === this.state.channel && this.state.link ? i : -1;
    // Set locally too, so the row shows as current before the host's next state.
    this.state.channel = i;
    this.paint();
  }

  private click(e: El) {
    this.byUser(() => this.clicked(e));
  }

  private clicked(e: El) {
    const role = e.role;
    if (["play", "pause", "stop", "next"].includes(role)) this.send({ type: role });
    else if (role === "prev" || role === "previous") this.send({ type: "previous" });
    else if (role === "close") this.close();
    else if (role === "minimize") this.send({ type: "minimize" });
    else if (role === "return" && !e.has("onclick")) this.send({ type: "return" });
    else if ((role === "shuffle" || role === "repeat") && !e.has("onclick")) {
      const mode = e.mode()!;
      this.extras.player.settings.setmode(mode, !this.state[mode]);
    }
    // A mute button with an onClick mutes through it (`player.settings.mute=down`).
    else if (role === "mute" && !e.has("onclick")) this.send({ type: "mute", value: !this.state.mute });
    this.fire(e, "onclick");
  }
}
