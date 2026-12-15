// Menú de clic derecho del modo cine: solo lo que sirve sin salir de él (calificar, listas, visualizador,
// fondo, letra, pantalla). El menú de una canción de la biblioteca no vale aquí: sus diálogos abren la
// ficha de la canción, que no tiene sentido sobre el visualizador.
import { playIcon } from "../lib/icon-anim";
import { icon } from "../lib/icons";
import type { TrackRow } from "../lib/invoke";
import { getRating, setRating } from "../lib/ratings";
import { attachPlaylistSubmenu } from "./track-context-menu";
import { tr } from "../lib/i18n";
import { isFavorite, setFavorite } from "../lib/favorites";

export type CinemaBackground = "normal" | "blurred" | "hidden" | "hiddenNoCover";

export interface CinemaMenuOptions {
  track: TrackRow | null;
  /** Solo con el visualizador de presets a la vista (no con el motor liviano ni con el fondo oculto). */
  preset: { name: () => string; liked: () => boolean; previous: () => void; next: () => void; toggleLike: () => void; hide: () => void } | null;
  autoSwitch: { current: string; options: [string, string][]; choose: (value: string) => void } | null;
  background: { current: CinemaBackground; choose: (value: CinemaBackground) => void };
  /** Ajustes propios del fondo portada o negro. */
  tune: { label: string; open: () => void } | null;
  settings: () => void;
  lyrics: { visible: () => boolean; toggle: () => void; scale: () => number; resize: (delta: number) => void };
  fullscreen: { active: boolean; toggle: () => void };
  exit: () => void;
}

const BACKGROUNDS: [CinemaBackground, string][] = [
  ["normal", "Visualizador"],
  ["blurred", "Visualizador difuminado"],
  ["hidden", "Portada grande"],
  ["hiddenNoCover", "Negro"],
];

let menu: HTMLDivElement | null = null;
let cleanup: (() => void) | null = null;

export function closeCinemaMenu() {
  if (!menu) return;
  cleanup?.();
  cleanup = null;
  const leaving = menu;
  menu = null;
  leaving.classList.add("is-closing");
  window.setTimeout(() => leaving.remove(), 120);
}

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, html = ""): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  if (html) el.innerHTML = html;
  return el;
}

/** Coloca un submenú al lado de su botón, sin salirse de la ventana. */
function placeBeside(button: HTMLElement, sub: HTMLElement) {
  const margin = 8;
  const from = button.getBoundingClientRect();
  const size = sub.getBoundingClientRect();
  let left = from.right + 4;
  if (left + size.width > window.innerWidth - margin) left = from.left - size.width - 4;
  sub.style.left = `${Math.max(margin, left)}px`;
  sub.style.top = `${Math.max(margin, Math.min(from.top - 6, window.innerHeight - margin - size.height))}px`;
}

export function openCinemaMenu(x: number, y: number, opts: CinemaMenuOptions, fromKeyboard = false) {
  closeCinemaMenu();
  const root = make("div", "ctx-menu cinema-menu");
  root.setAttribute("role", "menu");
  menu = root;

  const separator = () => root.appendChild(make("div", "ctx-menu__separator"));
  const openSubmenu = () => root.querySelector<HTMLElement>(".ctx-menu__submenu.is-visible");
  /** Solo un submenú abierto a la vez: cierra los que no cuelguen de `row`. */
  const keepOnly = (row: Element) => {
    root.querySelectorAll(".ctx-menu__submenu.is-visible").forEach((sub) => {
      if (!row.contains(sub)) sub.classList.remove("is-visible");
    });
  };
  const item = (iconName: Parameters<typeof icon>[0], label: string, onClick: () => void, value = "") => {
    const btn = make("button", "ctx-menu__item", `${icon(iconName, 15)}<span class="cinema-menu__label">${label}</span><span class="cinema-menu__value">${value}</span>`);
    btn.type = "button";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    root.appendChild(btn);
    return btn;
  };
  const iconButton = (iconName: Parameters<typeof icon>[0], title: string, onClick: () => void) => {
    const btn = make("button", "cinema-menu__btn", icon(iconName, 15));
    btn.type = "button";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  };
  const choices = (iconName: Parameters<typeof icon>[0], label: string, current: string, options: [string, string][], choose: (v: string) => void) => {
    const currentLabel = options.find(([v]) => v === current)?.[1] ?? "";
    const btn = item(iconName, label, () => {}, `${currentLabel}`);
    btn.insertAdjacentHTML("beforeend", icon("chevronRight", 13));
    btn.setAttribute("aria-haspopup", "menu");
    const sub = make("div", "ctx-menu ctx-menu__submenu");
    for (const [value, text] of options) {
      const choice = make("button", "ctx-menu__item", `<span class="ctx-menu__item-check">${value === current ? icon("check", 13) : ""}</span><span>${text}</span>`);
      choice.type = "button";
      choice.addEventListener("click", (e) => {
        e.stopPropagation();
        closeCinemaMenu();
        choose(value);
      });
      sub.appendChild(choice);
    }
    btn.appendChild(sub);
    const show = () => {
      sub.classList.add("is-visible");
      placeBeside(btn, sub);
    };
    btn.addEventListener("click", show);
    btn.addEventListener("pointerenter", show);
  };

  const { track, preset } = opts;
  if (track) {
    const head = make("div", "cinema-menu__head");
    head.setAttribute("data-no-i18n", "");
    const title = make("div", "cinema-menu__title");
    title.textContent = track.title ?? track.path.split(/[\\/]/).pop() ?? "";
    const artist = make("div", "cinema-menu__artist");
    artist.textContent = track.artist ?? "";
    head.append(title, artist);
    root.appendChild(head);

    const stars = make("div", "cinema-menu__row", `<span class="cinema-menu__label">Valorar</span>`);
    const buttons = [1, 2, 3, 4, 5].map((value) => {
      const btn = iconButton("star", `${value}/5`, () => {
        // Clic en la misma estrella: se quita la calificación (igual que en la tabla).
        const removing = getRating(track) === value;
        setRating(track, removing ? 0 : value);
        paint();
        if (!removing) playIcon(btn, 0.3, 0.68);
      });
      btn.classList.add("cinema-menu__star");
      return btn;
    });
    const paint = () => {
      const rating = getRating(track);
      buttons.forEach((b, i) => b.classList.toggle("is-on", i < rating));
    };
    paint();
    stars.append(...buttons);
    root.appendChild(stars);
    const favoriteLabel = () => (isFavorite(track) ? "Quitar de favoritas" : "Añadir a favoritas");
    const favorite = item("heart", favoriteLabel(), () => {
      const on = !isFavorite(track);
      setFavorite(track.path, on);
      favorite.querySelector(".cinema-menu__label")!.textContent = favoriteLabel();
      favorite.classList.toggle("is-favorite", on);
      if (on) playIcon(favorite, 0, 0.72);
    });
    favorite.classList.toggle("is-favorite", isFavorite(track));
    favorite.setAttribute("data-star", "");
    const add = item("listPlus", "Añadir a la lista de reproducción", () => {});
    add.insertAdjacentHTML("beforeend", icon("chevronRight", 13));
    attachPlaylistSubmenu(add, [track], closeCinemaMenu);
    separator();
  }

  if (preset) {
    const row = make("div", "cinema-menu__row cinema-menu__preset");
    const name = make("span", "cinema-menu__label cinema-menu__preset-name");
    name.setAttribute("data-no-i18n", "");
    const like = iconButton("thumbsUp", "Me gusta este visualizador", () => {
      preset.toggleLike();
      paint();
    });
    const paint = () => {
      name.textContent = preset.name();
      name.title = preset.name();
      like.classList.toggle("is-on", preset.liked());
    };
    row.append(
      name,
      iconButton("chevronLeft", "Visualizador anterior", () => {
        preset.previous();
        paint();
      }),
      iconButton("chevronRight", "Siguiente visualizador", () => {
        preset.next();
        paint();
      }),
      like,
      iconButton("eyeOff", "No volver a mostrar este visualizador", () => {
        preset.hide();
        paint();
      })
    );
    paint();
    root.appendChild(row);
  }
  if (opts.autoSwitch) {
    const { current, options, choose } = opts.autoSwitch;
    choices("repeat", "Cambiar solo", current, options, choose);
  }
  choices("eye", "Fondo", opts.background.current, BACKGROUNDS, (v) => opts.background.choose(v as CinemaBackground));
  if (opts.tune) {
    const { label, open } = opts.tune;
    item("slidersHorizontal", label, () => {
      closeCinemaMenu();
      open();
    });
  }
  separator();

  const lyricsBtn = item("music", "Mostrar la letra", () => {
    opts.lyrics.toggle();
    paintLyrics();
  });
  const paintLyrics = () => {
    lyricsBtn.querySelector(".cinema-menu__value")!.innerHTML = opts.lyrics.visible() ? icon("check", 14) : "";
    lyricsBtn.setAttribute("aria-checked", String(opts.lyrics.visible()));
  };
  lyricsBtn.setAttribute("role", "menuitemcheckbox");
  paintLyrics();

  const size = make("div", "cinema-menu__row", `<span class="cinema-menu__label">Tamaño de la letra</span>`);
  const percent = make("span", "cinema-menu__percent");
  const paintSize = () => (percent.textContent = `${Math.round(opts.lyrics.scale() * 100)}%`);
  const smaller = iconButton("minus", "Letra más pequeña", () => {
    opts.lyrics.resize(-0.1);
    paintSize();
  });
  const bigger = iconButton("plus", "Letra más grande", () => {
    opts.lyrics.resize(0.1);
    paintSize();
  });
  paintSize();
  size.append(smaller, percent, bigger);
  root.appendChild(size);
  separator();

  item(
    opts.fullscreen.active ? "minimize" : "maximize",
    opts.fullscreen.active ? "Salir de pantalla completa" : "Pantalla completa",
    () => {
      closeCinemaMenu();
      opts.fullscreen.toggle();
    },
    "F11"
  );
  item("settings", "Configuración del modo cine", () => {
    closeCinemaMenu();
    opts.settings();
  });
  item(
    "x",
    "Salir del modo cine",
    () => {
      closeCinemaMenu();
      opts.exit();
    },
    "Esc"
  );

  document.body.appendChild(root);
  const rect = root.getBoundingClientRect();
  const left = x + rect.width > window.innerWidth - 8 ? x - rect.width : x;
  const top = y + rect.height > window.innerHeight - 8 ? y - rect.height : y;
  root.style.left = `${Math.max(8, Math.min(left, window.innerWidth - rect.width - 8))}px`;
  root.style.top = `${Math.max(8, Math.min(top, window.innerHeight - rect.height - 8))}px`;

  // Pasar (o pulsar) en otra fila cierra el submenú que hubiera abierto.
  const onRow = (e: Event) => {
    let row = e.target as HTMLElement;
    while (row.parentElement && row.parentElement !== root) row = row.parentElement;
    if (row !== root) keepOnly(row);
  };
  root.addEventListener("pointerover", onRow);
  root.addEventListener("click", onRow, true);

  const buttonsOf = (level: Element) =>
    [...level.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].filter(
      (b) => b.closest(".ctx-menu") === level
    );
  const onKeydown = (e: KeyboardEvent) => {
    if (e.key === "F11" || e.key === "Tab") return;
    // Con el menú abierto, las teclas son del menú: ni el visualizador ni los atajos del reproductor.
    e.stopPropagation();
    const active = document.activeElement as HTMLElement | null;
    const level = active && root.contains(active) ? active.closest(".ctx-menu")! : root;
    const list = buttonsOf(level);
    const at = list.indexOf(active as HTMLButtonElement);
    const move = (next: number) => {
      e.preventDefault();
      list[(next + list.length) % list.length]?.focus();
    };
    if (e.key === "Escape" || (e.key === "ArrowLeft" && level !== root)) {
      e.preventDefault();
      const open = level === root ? openSubmenu() : (level as HTMLElement);
      if (!open) return closeCinemaMenu();
      open.classList.remove("is-visible");
      open.closest<HTMLButtonElement>("button")?.focus();
    } else if (e.key === "ArrowDown") move(at < 0 ? 0 : at + 1);
    else if (e.key === "ArrowUp") move(at < 0 ? list.length - 1 : at - 1);
    else if (e.key === "ArrowRight" || e.key === "Enter") {
      const sub = at >= 0 ? list[at].querySelector<HTMLElement>(":scope > .ctx-menu__submenu") : null;
      if (sub) {
        e.preventDefault();
        sub.classList.add("is-visible");
        placeBeside(list[at], sub);
        buttonsOf(sub)[0]?.focus();
      } else if (e.key === "ArrowRight") move(at < 0 ? 0 : at + 1);
    } else if (e.key === "ArrowLeft") move(at < 0 ? 0 : at - 1);
  };
  const onPointerDown = (e: PointerEvent) => {
    if (!root.contains(e.target as Node)) closeCinemaMenu();
  };
  document.addEventListener("keydown", onKeydown, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  cleanup = () => {
    document.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
  };
  root.tabIndex = -1;
  if (fromKeyboard) buttonsOf(root)[0]?.focus();
  else root.focus({ preventScroll: true });
}
