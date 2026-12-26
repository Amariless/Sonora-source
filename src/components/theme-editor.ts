// "Personalizar" de un tema: el filtro de las portadas y una muestra de Sonora que cambia al instante, la lista de colores que ese
// tema deja tocar (cada uno con su código HEX) y un solo selector para el que esté elegido. Los acentos
// pueden ser fijos o seguir a la portada de la canción (entonces sus opciones desaparecen).
// Nada de esto crea un tema nuevo: se guarda como cambio de color atado al id del tema
// (ver theme-recolor-store.ts), y las plantillas quedan separadas por tema.

import { type Theme } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
import { icon } from "../lib/icons";
import { createColorPicker, contrastRatio, parseHex } from "./color-picker";
import { confirmDestructiveAction } from "./confirm-dialog";
import { currentSongColors, isSongAccent, setSongAccent } from "../lib/cover-color";
import {
  clearActiveRecolor,
  deleteTemplate,
  getActiveRecolor,
  getCustomizableTokens,
  getTemplates,
  saveTemplate,
  setActiveRecolor,
} from "../lib/theme-recolor-store";
import { COVER_FILTERS, coverFilterFor, defaultCoverFilter, duotoneColors, setCoverFilter, treatedCover, type CoverFilter } from "../lib/cover-filter";

type Token = keyof Theme["colors"];

const TOKEN_LABELS: Record<Token, string> = {
  accent: "Acento primario",
  accent_secondary: "Acento secundario",
  background: "Fondo",
  surface: "Superficie",
  surface_elevated: "Superficie elevada",
  text_primary: "Texto principal",
  text_secondary: "Texto secundario",
  border: "Bordes",
};

const TOKEN_HINTS: Record<Token, string> = {
  accent: "Botones, selección y lo que está sonando.",
  accent_secondary: "La barra de progreso de la canción.",
  background: "El fondo de la lista de canciones.",
  surface: "El menú lateral, el panel derecho y las ventanas.",
  surface_elevated: "La barra de reproducción, menús y tarjetas.",
  text_primary: "Títulos y nombres de canciones.",
  text_secondary: "Artistas, tiempos y textos de apoyo.",
  border: "Las líneas que separan las zonas.",
};

/** Colores de acento ya probados, para elegir de un toque (también los usa la bienvenida). */
export const ACCENT_SWATCHES = ["#E8A33D", "#EF6F5B", "#E5484D", "#EC4899", "#A76BF5", "#5B8DEF", "#2BB3E0", "#3FA9A0", "#5CBF6E", "#C9B458"];

const isAccentToken = (k: string) => k === "accent" || k === "accent_secondary";

/** Elegir entre acentos fijos o según la canción (aquí y en la bienvenida). */
export function createAccentSource(initial: boolean, onChange: (song: boolean) => void): HTMLElement {
  const el = document.createElement("div");
  el.className = "settings-seg accent-source";
  el.setAttribute("role", "radiogroup");
  el.setAttribute("aria-label", "Color de acento");
  el.innerHTML = `<button type="button" role="radio" data-song="0">Fijos</button><button type="button" role="radio" data-song="1">Según la canción</button>`;
  const mark = (song: boolean) =>
    el.querySelectorAll<HTMLButtonElement>("button").forEach((b) => {
      const on = (b.dataset.song === "1") === song;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-checked", String(on));
    });
  el.querySelectorAll<HTMLButtonElement>("button").forEach((b) =>
    b.addEventListener("click", () => {
      mark(b.dataset.song === "1");
      onChange(b.dataset.song === "1");
    })
  );
  mark(initial);
  return el;
}

/** Colores de muestra para enseñar cómo cambian los acentos de una canción a otra. */
const SONG_SAMPLES: [string, string][] = [
  ["#EF6F5B", "#C9B458"],
  ["#5B8DEF", "#A76BF5"],
  ["#2BB3E0", "#5CBF6E"],
];

/** Variaciones del color de partida (de más oscuro a más claro): para fondos, textos y líneas. */
function shades(hex: string): string[] {
  const mix = (to: number, amount: number) =>
    `#${[1, 3, 5]
      .map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16);
        return Math.round(c + (to - c) * amount)
          .toString(16)
          .padStart(2, "0");
      })
      .join("")}`.toUpperCase();
  return [mix(0, 0.5), mix(0, 0.3), mix(0, 0.14), hex.toUpperCase(), mix(255, 0.08), mix(255, 0.18), mix(255, 0.34)];
}

/** Aviso corto cuando el color elegido se va a leer mal. */
function readability(token: Token, colors: Theme["colors"]): string {
  const need: Partial<Record<Token, number>> = { text_primary: 4.5, text_secondary: 3, accent: 2.5, accent_secondary: 2 };
  const min = need[token];
  const color = parseHex(colors[token]);
  const bg = parseHex(colors.background);
  if (!min || !color || !bg) return "";
  return contrastRatio(color, bg) < min ? "Se va a ver poco sobre el fondo." : "";
}

const WAVE = [30, 45, 62, 40, 75, 90, 58, 44, 70, 96, 82, 52, 38, 60, 78, 55, 34, 48, 88, 100, 72, 50, 42, 66, 84, 57, 36, 52, 68, 46, 80, 62, 40, 54, 74, 48, 32, 58, 44, 28];

/** Una Sonora en miniatura pintada con variables propias: cambiar un color no rehace nada. */
function createPreview(): { el: HTMLElement; paint: (c: Theme["colors"], radius: number) => void } {
  const el = document.createElement("div");
  el.className = "tp";
  el.setAttribute("aria-hidden", "true");
  el.setAttribute("data-no-i18n", "");
  const row = (on: boolean, title: string, artist: string, time: string) =>
    `<div class="tp__row${on ? " is-on" : ""}"><i></i><b>${title}</b><span>${artist}</span><em>${time}</em></div>`;
  el.innerHTML = `
    <div class="tp__side"><strong>Sonora<u>.</u></strong><i class="is-on"></i><i></i><i></i><i></i></div>
    <div class="tp__main">
      ${row(false, "Marea baja", "Lía Mar", "3:44")}
      ${row(true, "Aurora", "Norte", "4:16")}
      ${row(false, "Nocturno", "Valle", "2:58")}
    </div>
    <div class="tp__bar">
      <i class="tp__cover"></i>
      <div class="tp__song"><b>Aurora</b><span>Norte</span></div>
      <i class="tp__play">${icon("play", 11)}</i>
      <div class="tp__wave">${WAVE.map((h, i) => `<i class="${i < 17 ? "is-played" : ""}" style="height:${h}%"></i>`).join("")}</div>
    </div>`;
  const vars: Record<Token, string> = {
    background: "--p-bg",
    surface: "--p-sf",
    surface_elevated: "--p-se",
    text_primary: "--p-tx",
    text_secondary: "--p-t2",
    accent: "--p-ac",
    accent_secondary: "--p-a2",
    border: "--p-bd",
  };
  return {
    el,
    paint(colors, radius) {
      for (const [token, name] of Object.entries(vars)) el.style.setProperty(name, colors[token as Token]);
      el.style.setProperty("--p-r", `${radius}px`);
    },
  };
}

/** Portada de muestra para cuando la biblioteca no tiene ninguna. */
function sampleCover(): string {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 240;
  const ctx = canvas.getContext("2d")!;
  const sky = ctx.createLinearGradient(0, 0, 0, 240);
  sky.addColorStop(0, "#2a3b6e");
  sky.addColorStop(1, "#e8784e");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 240, 240);
  ctx.fillStyle = "#ffd27a";
  ctx.beginPath();
  ctx.arc(150, 120, 46, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#1d2440";
  ctx.beginPath();
  ctx.moveTo(0, 190);
  ctx.lineTo(80, 130);
  ctx.lineTo(160, 200);
  ctx.lineTo(200, 170);
  ctx.lineTo(240, 205);
  ctx.lineTo(240, 240);
  ctx.lineTo(0, 240);
  ctx.fill();
  return canvas.toDataURL();
}

/** `onApply` recibe el tema ya con los colores elegidos, listo para pintar. `cover` es la portada de las muestras. */
export function openThemeEditor(baseTheme: Theme, onApply: (theme: Theme) => void, cover?: string) {
  const tokens = getCustomizableTokens(baseTheme) as Token[];
  const upper = (hex: string) => parseHex(hex) ?? hex;
  const original = Object.fromEntries(tokens.map((k) => [k, upper(baseTheme.colors[k])])) as Record<Token, string>;
  const picked: Record<Token, string> = { ...original };
  for (const [k, v] of Object.entries(getActiveRecolor(baseTheme.id))) if (k in picked && v) picked[k as Token] = upper(v);
  let songAccent = isSongAccent();
  let filter: CoverFilter = coverFilterFor(baseTheme.id);
  const art = new Image();
  art.crossOrigin = "anonymous";
  const shown = () => (songAccent ? tokens.filter((k) => !isAccentToken(k)) : tokens);
  let current: Token = shown()[0] ?? tokens[0];
  let demoTimer = 0;
  let demoStep = 0;
  const previousFocus = document.activeElement as HTMLElement | null;

  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `
    <div class="confirm-dialog theme-editor" role="dialog" aria-modal="true" aria-labelledby="te-title">
      <header class="theme-editor__head">
        <div><div class="confirm-dialog__title" id="te-title">Personalizar tema</div><div class="theme-editor__name">${escapeHtml(baseTheme.name.replace(/\s*\([^)]*\)\s*$/, ""))}</div></div>
        <button type="button" class="theme-editor__close" data-act="cancel" title="Cerrar" aria-label="Cerrar">${icon("x", 15)}</button>
      </header>
      <div class="theme-editor__preview"></div>
      <div class="settings-seg theme-editor__tabs" role="tablist">
        <button type="button" role="tab" data-tab="colors" class="is-active" aria-selected="true">Colores</button>
        <button type="button" role="tab" data-tab="covers" aria-selected="false">Portadas</button>
      </div>
      <div class="theme-editor__source"><span>Color de acento</span></div>
      <p class="theme-editor__songnote">Los dos acentos salen de la portada de lo que está sonando y cambian con cada canción, en toda la app.</p>
      <div class="theme-editor__body">
        <div class="theme-editor__tokens" role="radiogroup" aria-label="Color a cambiar">
          ${tokens
            .map(
              (k) => `<button type="button" role="radio" class="te-token" data-token="${k}"><i class="te-token__chip"></i><span class="te-token__label">${TOKEN_LABELS[k]}</span><span class="te-token__hex" data-no-i18n></span></button>`
            )
            .join("")}
        </div>
        <div class="theme-editor__edit">
          <p class="theme-editor__hint"></p>
          <div class="theme-editor__picker"></div>
          <div class="theme-editor__swatches" role="group" aria-label="Colores sugeridos"></div>
          <div class="theme-editor__under">
            <span class="theme-editor__warn" role="status"></span>
            <button type="button" class="theme-editor__undo" data-act="undo">${icon("rotateCcw", 13)} Usar el original</button>
          </div>
        </div>
      </div>
      <div class="theme-editor__covers">
        <p>Se aplica a las portadas grandes mientras uses este tema.</p>
        <div class="te-filters" role="radiogroup" aria-label="Filtro de las portadas">
          ${COVER_FILTERS.map(([id, label]) => `<button type="button" role="radio" class="te-filter" data-filter="${id}"><i class="te-filter__art"></i><span>${label}</span></button>`).join("")}
        </div>
      </div>
      <div class="theme-editor__templates">
        <div class="theme-editor__chips"></div>
        <form class="theme-editor__save">
          <input name="n" placeholder="Nombre para guardar estos colores" autocomplete="off" maxlength="40" />
          <button type="submit" class="btn-secondary">${icon("plus", 14)} Guardar plantilla</button>
        </form>
      </div>
      <footer class="theme-editor__foot">
        <button type="button" class="theme-editor__reset" data-act="reset">Volver a como venía el tema</button>
        <button type="button" class="btn-secondary" data-act="cancel">Cancelar</button>
        <button type="button" class="btn-primary" data-act="apply">Aplicar</button>
      </footer>
    </div>`;
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => overlay.querySelector<T>(sel)!;
  const preview = createPreview();
  $(".theme-editor__preview").appendChild(preview.el);
  const picker = createColorPicker(picked[current], (hex) => {
    picked[current] = hex;
    paint();
  });
  $(".theme-editor__picker").appendChild(picker.el);
  const colors = (): Theme["colors"] => ({ ...baseTheme.colors, ...picked });
  /** Los colores de la muestra: con el acento según la canción, van pasando como al cambiar de tema musical. */
  function previewColors(): Theme["colors"] {
    if (!songAccent) return colors();
    const now = currentSongColors();
    const list = now ? [now, ...SONG_SAMPLES] : SONG_SAMPLES;
    const [accent, accent_secondary] = list[demoStep % list.length];
    return { ...colors(), accent, accent_secondary };
  }
  /** Muestra u oculta lo que depende de si los acentos son fijos. */
  function applySource() {
    const list = shown();
    const root = $(".theme-editor");
    root.classList.toggle("is-song", songAccent);
    root.classList.toggle("is-song-only", songAccent && list.length === 0);
    overlay.querySelectorAll<HTMLButtonElement>(".te-token").forEach((b) => (b.hidden = !list.includes(b.dataset.token as Token)));
    window.clearInterval(demoTimer);
    if (songAccent) {
      demoTimer = window.setInterval(() => {
        demoStep++;
        preview.paint(previewColors(), Math.min(12, baseTheme.corner_radius_px));
      }, 2200);
    }
    if (list.length) select(list.includes(current) ? current : list[0]);
    else paint();
  }

  /** La miniatura de un filtro con los colores que se están eligiendo. */
  const thumb = (id: CoverFilter) => {
    const c = previewColors();
    return id === "none" ? art.src : treatedCover(art, id, 144, duotoneColors(c.background, c.accent));
  };
  let painted = "";
  /** Las miniaturas solo cambian con la portada; el duotono y la de la muestra, además, con los colores. */
  function paintCovers(all = false) {
    if (!art.complete || !art.naturalWidth) return;
    overlay.querySelectorAll<HTMLButtonElement>(".te-filter").forEach((b) => {
      const id = b.dataset.filter as CoverFilter;
      b.setAttribute("aria-checked", String(id === filter));
      b.tabIndex = id === filter ? 0 : -1;
      if (all || id === "duotone") b.querySelector<HTMLElement>(".te-filter__art")!.style.backgroundImage = `url("${thumb(id)}")`;
    });
    const c = previewColors();
    const key = `${filter}|${filter === "duotone" ? c.background + c.accent : ""}`;
    if (!all && key === painted) return;
    painted = key;
    preview.el.querySelector<HTMLElement>(".tp__cover")!.style.backgroundImage = `url("${thumb(filter)}")`;
  }

  function paint() {
    const c = colors();
    preview.paint(previewColors(), Math.min(12, baseTheme.corner_radius_px));
    overlay.querySelectorAll<HTMLButtonElement>(".te-token").forEach((b) => {
      const k = b.dataset.token as Token;
      b.setAttribute("aria-checked", String(k === current));
      b.tabIndex = k === current ? 0 : -1;
      b.classList.toggle("is-changed", picked[k] !== original[k]);
      b.querySelector<HTMLElement>(".te-token__chip")!.style.background = picked[k];
      b.querySelector(".te-token__hex")!.textContent = picked[k];
    });
    $(".theme-editor__warn").textContent = readability(current, c);
    $<HTMLButtonElement>('[data-act="undo"]').hidden = picked[current] === original[current];
    $<HTMLButtonElement>('[data-act="reset"]').disabled = filter === defaultCoverFilter(baseTheme.id) && shown().every((k) => picked[k] === original[k]);
    paintCovers();
    overlay.querySelectorAll<HTMLButtonElement>(".te-swatch").forEach((b) => b.classList.toggle("is-on", b.dataset.hex === picked[current]));
  }

  function paintSwatches() {
    const accent = isAccentToken(current);
    const list = accent ? [original[current], ...ACCENT_SWATCHES.filter((h) => h !== original[current])] : shades(original[current]);
    $(".theme-editor__swatches").innerHTML = [...new Set(list)]
      .map((h) => `<button type="button" class="te-swatch" data-hex="${h}" style="background:${h}" title="${h}" aria-label="${h}" data-no-i18n></button>`)
      .join("");
  }

  function select(token: Token) {
    current = token;
    picker.setHex(picked[current]);
    $(".theme-editor__hint").textContent = TOKEN_HINTS[current];
    paintSwatches();
    paint();
  }

  function set(token: Token, hex: string) {
    picked[token] = upper(hex);
    if (token === current) picker.setHex(picked[token]);
    paint();
  }

  function renderTemplates() {
    const wrap = $(".theme-editor__chips");
    const list = getTemplates(baseTheme.id);
    wrap.hidden = list.length === 0;
    wrap.innerHTML = list
      .map((tpl) => {
        const dots = tokens
          .map((k) => tpl.colors[k])
          .filter(Boolean)
          .map((h) => `<i style="background:${parseHex(h!) ?? "transparent"}"></i>`)
          .join("");
        return `<span class="te-chip" data-id="${escapeHtml(tpl.id)}"><button type="button" class="te-chip__use" data-no-i18n><span>${dots}</span>${escapeHtml(tpl.name)}</button><button type="button" class="te-chip__del" title="Eliminar plantilla" aria-label="Eliminar plantilla">${icon("x", 12)}</button></span>`;
      })
      .join("");
    wrap.querySelectorAll<HTMLElement>(".te-chip").forEach((chip) => {
      const tpl = list.find((x) => x.id === chip.dataset.id)!;
      chip.querySelector(".te-chip__use")!.addEventListener("click", () => {
        for (const k of tokens) if (tpl.colors[k]) picked[k] = upper(tpl.colors[k]!);
        select(current);
      });
      chip.querySelector(".te-chip__del")!.addEventListener("click", async () => {
        const ok = await confirmDestructiveAction("¿Eliminar esta plantilla?", `Se borra <strong>${escapeHtml(tpl.name)}</strong>.`);
        if (!ok) return;
        deleteTemplate(baseTheme.id, tpl.id);
        renderTemplates();
      });
    });
  }

  // Escape cierra (salvo que haya encima el aviso de borrar una plantilla).
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape" && overlay === [...document.querySelectorAll(".confirm-overlay")].pop()) close();
  }
  function close() {
    window.clearInterval(demoTimer);
    document.removeEventListener("keydown", onKey);
    overlay.remove();
    previousFocus?.focus?.();
  }
  document.addEventListener("keydown", onKey);
  overlay.addEventListener("pointerdown", (e) => e.target === overlay && close());

  overlay.querySelectorAll<HTMLButtonElement>(".te-token").forEach((b) => b.addEventListener("click", () => select(b.dataset.token as Token)));
  $(".theme-editor__tokens").addEventListener("keydown", (e) => {
    const dir = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const list = shown();
    select(list[(list.indexOf(current) + dir + list.length) % list.length]);
    $<HTMLButtonElement>(`.te-token[data-token="${current}"]`).focus();
  });
  $(".theme-editor__swatches").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".te-swatch");
    if (b) set(current, b.dataset.hex!);
  });
  $('[data-act="undo"]').addEventListener("click", () => set(current, original[current]));
  $('[data-act="reset"]').addEventListener("click", () => {
    for (const k of shown()) picked[k] = original[k];
    filter = defaultCoverFilter(baseTheme.id);
    if (shown().length) select(current);
    else paint();
  });
  const pickFilter = (id: CoverFilter) => {
    filter = id;
    paint();
  };
  overlay.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((tab) =>
    tab.addEventListener("click", () => {
      $(".theme-editor").classList.toggle("is-covers", tab.dataset.tab === "covers");
      overlay.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => {
        b.classList.toggle("is-active", b === tab);
        b.setAttribute("aria-selected", String(b === tab));
      });
    })
  );
  $(".te-filters").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".te-filter");
    if (b) pickFilter(b.dataset.filter as CoverFilter);
  });
  $(".te-filters").addEventListener("keydown", (e) => {
    const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const at = COVER_FILTERS.findIndex(([id]) => id === filter);
    pickFilter(COVER_FILTERS[(at + dir + COVER_FILTERS.length) % COVER_FILTERS.length][0]);
    $<HTMLButtonElement>(`.te-filter[data-filter="${filter}"]`).focus();
  });
  overlay.querySelectorAll('[data-act="cancel"]').forEach((b) => b.addEventListener("click", close));
  $<HTMLFormElement>(".theme-editor__save").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('.theme-editor__save input[name="n"]');
    const name = input.value.trim();
    if (!name) return input.focus();
    saveTemplate(baseTheme.id, name, { ...picked });
    input.value = "";
    renderTemplates();
  });
  $('[data-act="apply"]').addEventListener("click", () => {
    setSongAccent(songAccent);
    setCoverFilter(baseTheme.id, filter);
    const changed = Object.fromEntries(tokens.filter((k) => picked[k] !== original[k]).map((k) => [k, picked[k]]));
    if (Object.keys(changed).length) setActiveRecolor(baseTheme.id, changed);
    else clearActiveRecolor(baseTheme.id);
    onApply({ ...baseTheme, colors: { ...baseTheme.colors, ...changed } });
    close();
  });

  $(".theme-editor__source").appendChild(
    createAccentSource(songAccent, (song) => {
      songAccent = song;
      demoStep = 0;
      applySource();
    })
  );
  document.body.appendChild(overlay);
  renderTemplates();
  applySource();
  art.onload = () => paintCovers(true);
  art.onerror = () => {
    art.onerror = null;
    art.src = sampleCover();
  };
  art.src = cover || sampleCover();
  const first = shown().length ? $<HTMLButtonElement>(`.te-token[data-token="${current}"]`) : $<HTMLButtonElement>(".accent-source .is-active");
  first.focus();
}
