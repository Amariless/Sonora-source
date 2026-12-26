import { autoIsLight, getPerformanceSetting, setPerformanceSetting, type PerformanceSetting } from "../lib/perf-mode";
import { open } from "@tauri-apps/plugin-dialog";
import { exists } from "@tauri-apps/plugin-fs";
import { audioDir } from "@tauri-apps/api/path";
import { api, type Theme } from "../lib/invoke";
import { applyTheme } from "../lib/theme-engine";
import { escapeHtml } from "../lib/escape-html";
import { icon, type IconName } from "../lib/icons";
import { transitionUiScale } from "../lib/ui-scale-apply";
import { UI_SCALE_OPTIONS, getUiScale, setUiScale, type UiScale } from "../lib/ui-scale-config";
import { getOutputDevice, setOutputDevice } from "../lib/output-device-config";
import { getLyricsOnline, setLyricsOnline, getLyricsSearch, setLyricsSearch } from "../lib/lyrics-online-config";
import { languageChoice, languageOptions, onLanguageChange, setLanguage, t, tr } from "../lib/i18n";
import { applyPlaylistsMode, importPlaylistsFromFolders, setPlaylistsMode } from "../lib/playlists-store";
import { createStyledSelect } from "../lib/styled-select";
import { speedFactor } from "../lib/motion";
import { createWelcomeBackground } from "../lib/welcome-shader";
import { ACCENT_SWATCHES, createAccentSource } from "./theme-editor";
import { createWelcomeExtras } from "./welcome-extras";
import { applyPlayButtonStyle } from "../lib/play-button-style";
import { getCoverColorMode, isSongAccent, setCoverColorMode, setSongAccent } from "../lib/cover-color";
import { createColorPicker, parseHex } from "./color-picker";
import { clearActiveRecolor, getActiveRecolor, getCustomizableTokens, setActiveRecolor, withActiveRecolor } from "../lib/theme-recolor-store";

// Asistente de bienvenida: la primera vez que se abre Sonora (sin carpetas de música todavía) deja la app
// lista en seis pantallas cortas — idioma, música, apariencia, playlists, sonido/letras y un resumen (y, si se
// pide, una séptima para personalizar; welcome-extras.ts) — y aplica todo al final. Se puede volver a ver desde Configuración → Extras o con Ctrl+Shift+B.
// Nada de esto sale a internet (salvo la búsqueda de letras, si se deja activada).

const DONE_KEY = "sonora:welcomeDone";
const RECOLOR_KEY = "sonora:themeRecolorActive";
const ACCENTS = [
  { token: "accent", label: "Principal" },
  { token: "accent_secondary", label: "Secundario" },
] as const;
type AccentToken = (typeof ACCENTS)[number]["token"];
const ROOTS_KEY = "sonora:libraryRoots";
const LOCAL_FOLDER_KEY = "sonora:playlistsFolderLocal";
const EXTERNAL_FOLDER_KEY = "sonora:playlistsFolderExternal";

const STEPS: { label: string; icon: IconName }[] = [
  { label: "Bienvenida", icon: "sparkles" },
  { label: "Tu música", icon: "folderOpen" },
  { label: "Apariencia", icon: "palette" },
  { label: "Playlists", icon: "listMusic" },
  { label: "Sonido y letras", icon: "audioWaveform" },
  { label: "Listo", icon: "check" },
  { label: "Personalizar", icon: "slidersHorizontal" },
];
/** El resumen; la pantalla de después solo existe si se pide. */
const DONE_STEP = 5;

let openNow = false;

const readRoots = (): string[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(ROOTS_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((r): r is string => typeof r === "string") : [];
  } catch {
    return [];
  }
};

/** La primera vez (sin carpetas ni asistente visto) se muestra solo. */
/** Abre la bienvenida si es el primer uso. Devuelve si la abrió (o ya estaba abierta). */
/** Primer uso: todavía no se completó la bienvenida ni hay carpetas. */
export const needsWelcome = () => localStorage.getItem(DONE_KEY) !== "true" && readRoots().length === 0;

export function maybeShowWelcome(): boolean {
  if (!needsWelcome()) return false;
  void openWelcome();
  return true;
}

export async function openWelcome() {
  if (openNow) return;
  openNow = true;
  // Configuración se arma por adelantado: así abrirla después es instantáneo.
  void api.prepareSettingsWindow().catch(() => {});

  const themes: Theme[] = await api.getBuiltinThemes().catch(() => []);
  // Los dispositivos de salida pueden tardar (consulta al sistema de sonido): no se espera, se usan al llegar a esa pantalla.
  let devices: Awaited<ReturnType<typeof api.listOutputDevices>> = [];
  void api.listOutputDevices().then((d) => (devices = d)).catch(() => {});

  // Lo elegido hasta ahora. Todo se aplica al final, salvo el tema, sus acentos y el tamaño, que se ven al elegirlos.
  const roots = new Set(readRoots());
  let themeId = localStorage.getItem("sonora:lastThemeId") ?? themes[0]?.id ?? "";
  let scale: UiScale = getUiScale();
  let mode: "local" | "external" = localStorage.getItem(EXTERNAL_FOLDER_KEY) ? "external" : "local";
  let localDir = localStorage.getItem(LOCAL_FOLDER_KEY) ?? "";
  let externalDir = localStorage.getItem(EXTERNAL_FOLDER_KEY) ?? "";
  let device = getOutputDevice() ?? "";
  let lyricsOnline = getLyricsOnline();
  let lyricsSearch = getLyricsSearch();
  const startTheme = themeId;
  const startRecolor = localStorage.getItem(RECOLOR_KEY);
  const startCoverMode = getCoverColorMode();
  const startScale = scale;
  const startPerformance = getPerformanceSetting();
  let step = 0;
  let busy = false;
  /** «Personalizar un poco más»: se marca en el resumen y añade una pantalla. */
  let more = false;
  const total = () => (more ? STEPS.length : DONE_STEP + 1);
  const extras = createWelcomeExtras();

  const overlay = document.createElement("div");
  overlay.className = "welcome";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-label", "Bienvenida a Sonora");
  overlay.innerHTML = `
    <div class="welcome__bg" aria-hidden="true" data-tauri-drag-region></div>
    <header class="welcome__top" data-tauri-drag-region>
      <span></span>
      <div class="welcome__progress">
        <div class="welcome__segs">${STEPS.map((st, i) => `<button class="welcome__seg" data-go="${i}" title="${escapeHtml(st.label)}" aria-label="${escapeHtml(st.label)}"></button>`).join("")}</div>
        <div class="welcome__crumb"><span></span> · <b></b></div>
      </div>
      <button class="welcome__skip" data-skip>Saltar</button>
    </header>
    <main class="welcome__stage" data-tauri-drag-region></main>
    <footer class="welcome__foot" data-tauri-drag-region></footer>`;
  overlay.setAttribute("data-tauri-drag-region", "");
  document.body.appendChild(overlay);
  const stopBg = createWelcomeBackground(overlay.querySelector<HTMLElement>(".welcome__bg")!);
  const progressEl = overlay.querySelector<HTMLElement>(".welcome__progress")!;
  const stageEl = overlay.querySelector<HTMLElement>(".welcome__stage")!;
  const footEl = overlay.querySelector<HTMLElement>(".welcome__foot")!;
  const skipEl = overlay.querySelector<HTMLButtonElement>("[data-skip]")!;

  const pickDir = async () => {
    const d = await open({ directory: true, multiple: false });
    return typeof d === "string" ? d : null;
  };
  const short = (p: string) => (p.length > 58 ? `…${p.slice(-57)}` : p);
  const themeName = (id: string) => tr(themes.find((x) => x.id === id)?.name.replace(" (por defecto)", "") ?? "");
  /** Pinta el tema elegido con sus acentos cambiados, si los tiene. */
  const paintTheme = (id: string) => {
    const th = themes.find((x) => x.id === id);
    if (th) applyTheme(withActiveRecolor(th));
  };

  // --- marco: progreso, pie, transición entre pantallas -----------------------------------------
  // Las rayitas de arriba se arman una sola vez: así, al cambiar de paso, crecen y cambian de color con
  // transición en vez de rehacerse.
  progressEl.querySelectorAll<HTMLButtonElement>("[data-go]").forEach((b) => b.addEventListener("click", () => void go(Number(b.dataset.go))));
  function paintChrome() {
    progressEl.querySelectorAll<HTMLButtonElement>("[data-go]").forEach((b, i) => {
      b.classList.toggle("is-on", i === step);
      b.classList.toggle("is-done", i < step);
      b.disabled = i > step;
      b.hidden = i >= total();
    });
    progressEl.querySelector(".welcome__crumb span")!.textContent = t("welcome.stepOf", { n: step + 1, total: total() });
    progressEl.querySelector(".welcome__crumb b")!.textContent = STEPS[step].label;
    skipEl.hidden = step >= DONE_STEP;
    const last = step === total() - 1;
    footEl.innerHTML = `
      <button class="welcome__back" data-back ${step === 0 ? "hidden" : ""}>${icon("chevronLeft", 16)} Atrás</button>
      <button class="welcome__primary" data-next>${step === 0 ? "Comenzar" : last ? "Empezar a escuchar" : step === DONE_STEP ? "Continuar" : "Siguiente"} ${last ? "" : icon("chevronRight", 16)}</button>`;
    footEl.querySelector("[data-back]")!.addEventListener("click", () => void go(step - 1));
    footEl.querySelector("[data-next]")!.addEventListener("click", () => void next());
  }

  async function next() {
    if (step === 3 && !validatePlaylists()) return;
    if (step === total() - 1) return void finish();
    await go(step + 1);
  }

  /** Cambia de pantalla: la que sale se corre un poco y se desvanece, la nueva entra por piezas. */
  async function go(to: number) {
    if (busy || to === step || to < 0 || to >= total()) return;
    busy = true;
    const dir = to > step ? 1 : -1;
    const k = speedFactor();
    const old = stageEl.firstElementChild as HTMLElement | null;
    if (old && k > 0) {
      await old
        .animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: `translateX(${-26 * dir}px)` }], { duration: 150 * k, easing: "ease-in", fill: "forwards" })
        .finished.catch(() => {});
    }
    step = to;
    paintChrome();
    renderPage(dir);
    busy = false;
  }

  function renderPage(dir: number) {
    stageEl.innerHTML = "";
    stageEl.scrollTop = 0;
    const page = document.createElement("section");
    page.className = "welcome__page";
    stageEl.appendChild(page);
    [pageHello, pageFolders, pageLook, pagePlaylists, pageSound, pageDone, pageMore][step](page);
    const k = speedFactor();
    if (k === 0) return;
    // Cada pieza de la pantalla entra un poco después que la anterior.
    [...page.children].forEach((el, i) => {
      el.animate([{ opacity: 0, transform: `translate(${22 * dir}px, 10px)` }, { opacity: 1, transform: "none" }], {
        duration: 420 * k,
        delay: (40 + i * 55) * k,
        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        fill: "backwards",
      });
    });
  }

  const head = (ic: IconName, title: string, lead: string) => `
    <div class="welcome__icon">${icon(ic, 26)}</div>
    <h2>${title}</h2>
    <p class="welcome__lead">${lead}</p>`;

  // --- 1. bienvenida e idioma -----------------------------------------------------------------------
  function pageHello(page: HTMLElement) {
    page.classList.add("welcome__page--hello");
    page.innerHTML = `
      <div class="welcome__eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
      <h1 class="welcome__brand" data-no-i18n>Sonora</h1>
      <p class="welcome__lead welcome__lead--big">Tu música, en tu equipo y sin cuentas. En un minuto la dejamos lista.</p>
      <div class="welcome__langs" role="radiogroup" aria-label="Idioma / Language" data-no-i18n></div>
      <div class="welcome__field welcome__field--perf"><span>Efectos visuales</span><div class="settings-seg" id="w-perf">
        <button type="button" data-p="auto">Automático</button><button type="button" data-p="full">Todos</button><button type="button" data-p="light">Modo ligero</button>
      </div></div>
      <p class="welcome__note"><span>Automático usa el modo ligero con 2 núcleos o menos, 4 GB de memoria o menos, o sin tarjeta gráfica.</span> <b data-auto></b></p>`;
    // En la primera pantalla: en un equipo modesto conviene elegirlo antes que nada, y sin tener que pedirlo.
    const perf = page.querySelectorAll<HTMLButtonElement>("#w-perf [data-p]");
    const markPerf = () => perf.forEach((b) => b.classList.toggle("is-active", b.dataset.p === getPerformanceSetting()));
    markPerf();
    perf.forEach((b) =>
      b.addEventListener("click", () => {
        setPerformanceSetting(b.dataset.p as PerformanceSetting);
        markPerf();
      })
    );
    void autoIsLight().then((light) => {
      page.querySelector("[data-auto]")!.textContent = light ? "En este equipo: modo ligero." : "En este equipo: todos los efectos.";
    });
    const wrap = page.querySelector<HTMLElement>(".welcome__langs")!;
    // Se vuelve a armar al cambiar: «Automático» se escribe en el idioma que quede puesto.
    const paint = () =>
      languageOptions().then((ls) => {
        const chosen = languageChoice();
        wrap.innerHTML = ls
          .map((l) => `<button role="radio" aria-checked="${l.code === chosen}" class="welcome__lang${l.code === chosen ? " is-on" : ""}" data-code="${escapeHtml(l.code)}">${escapeHtml(l.name)}</button>`)
          .join("");
        wrap.querySelectorAll<HTMLButtonElement>("[data-code]").forEach((btn) =>
          btn.addEventListener("click", () => void setLanguage(btn.dataset.code!).then(paint))
        );
      });
    void paint();
  }

  // --- 2. carpetas de música ------------------------------------------------------------------------
  function pageFolders(page: HTMLElement) {
    page.innerHTML = `
      ${head("folderOpen", "¿Dónde está tu música?", "Elige las carpetas con tus canciones. Sonora las lee donde están: no copia ni mueve nada.")}
      <button class="welcome__drop" data-add>
        <span class="welcome__drop-ic">${icon("folderPlus", 22)}</span>
        <span><b>Agregar carpeta</b><small>Puedes agregar todas las que quieras</small></span>
      </button>
      <div class="welcome__suggest" hidden></div>
      <div class="welcome__list"></div>`;
    const list = page.querySelector<HTMLElement>(".welcome__list")!;
    const suggest = page.querySelector<HTMLElement>(".welcome__suggest")!;
    let sysMusic = "";
    const draw = () => {
      list.innerHTML = roots.size
        ? [...roots]
            .map((r) => `<div class="welcome__row" data-no-i18n>${icon("folderOpen", 16)}<span title="${escapeHtml(r)}">${escapeHtml(short(r))}</span><button data-rm="${escapeHtml(r)}" title="Quitar" aria-label="Quitar">${icon("x", 14)}</button></div>`)
            .join("")
        : "";
      list.querySelectorAll<HTMLButtonElement>("[data-rm]").forEach((b) =>
        b.addEventListener("click", () => {
          roots.delete(b.dataset.rm!);
          draw();
        })
      );
      suggest.hidden = !sysMusic || roots.has(sysMusic);
    };
    suggest.innerHTML = `<button class="welcome__chip" data-sys>${icon("music", 14)} Usar mi carpeta de Música</button>`;
    suggest.querySelector("[data-sys]")!.addEventListener("click", () => {
      if (sysMusic) roots.add(sysMusic);
      draw();
    });
    draw();
    // La carpeta de Música del sistema, solo si existe de verdad.
    void (async () => {
      try {
        const dir = (await audioDir()).replace(/[\\/]+$/, "");
        if (dir && (await exists(dir))) {
          sysMusic = dir;
          draw();
        }
      } catch {
        /* sin carpeta de Música: no se ofrece */
      }
    })();
    page.querySelector("[data-add]")!.addEventListener("click", async () => {
      const d = await pickDir();
      if (d) roots.add(d);
      draw();
    });
  }

  // --- 3. apariencia ----------------------------------------------------------------------------------
  function pageLook(page: HTMLElement) {
    page.classList.add("welcome__page--look");
    page.innerHTML = `
      ${head("palette", "Cómo quieres verla", "Elige un tema y sus colores, y los ves al instante. Puedes cambiarlos cuando quieras.")}
      <div class="welcome__themes" role="radiogroup" aria-label="Tema"></div>
      <div class="welcome__field welcome__field--accent"><div class="welcome__field-head"><span>Colores de acento</span></div><div class="welcome__accents"></div></div>
      <div class="welcome__field"><span>Tamaño de la interfaz</span><div class="settings-seg" id="w-scale"></div></div>`;
    const grid = page.querySelector<HTMLElement>(".welcome__themes")!;
    grid.innerHTML = themes
      .map((base) => {
        const th = withActiveRecolor(base);
        return `<button role="radio" aria-checked="${th.id === themeId}" class="welcome__theme${th.id === themeId ? " is-on" : ""}" data-theme="${escapeHtml(th.id)}" style="--bg:${th.colors.background};--sf:${th.colors.surface};--se:${th.colors.surface_elevated};--ac:${th.colors.accent};--tx:${th.colors.text_primary};--t2:${th.colors.text_secondary};--bd:${th.colors.border}">
          <span class="welcome__mock"><i class="wm-side"><b></b><b></b><b></b></i><i class="wm-main"><b class="wm-h"></b><b></b><b></b><b></b></i><i class="wm-bar"><b></b></i></span>
          <span class="welcome__theme-name">${escapeHtml(th.name.replace(" (por defecto)", ""))}</span></button>`;
      })
      .join("");

    // Acentos del tema elegido: unas muestras listas, el original y un selector para cualquier otro (con HEX).
    const accents = page.querySelector<HTMLElement>(".welcome__accents")!;
    let openToken: AccentToken | null = null;
    function setAccent(token: AccentToken, hex: string) {
      const base = themes.find((x) => x.id === themeId);
      if (!base) return;
      const colors = { ...getActiveRecolor(themeId) };
      if (hex.toUpperCase() === base.colors[token].toUpperCase()) delete colors[token];
      else colors[token] = hex;
      if (Object.keys(colors).length) setActiveRecolor(themeId, colors);
      else clearActiveRecolor(themeId);
      paintTheme(themeId);
      grid.querySelector<HTMLElement>(`[data-theme="${themeId}"]`)?.style.setProperty("--ac", withActiveRecolor(base).colors.accent);
      markAccents();
    }
    function markAccents() {
      const base = themes.find((x) => x.id === themeId);
      if (!base) return;
      const now = withActiveRecolor(base).colors;
      accents.querySelectorAll<HTMLElement>("[data-row]").forEach((row) => {
        const token = row.dataset.row as AccentToken;
        const value = now[token].toUpperCase();
        let found = false;
        row.querySelectorAll<HTMLButtonElement>("[data-hex]").forEach((b) => {
          const on = !found && b.dataset.hex === value;
          found ||= on;
          b.classList.toggle("is-on", on);
          b.setAttribute("aria-pressed", String(on));
        });
        const custom = row.querySelector<HTMLButtonElement>("[data-custom]")!;
        custom.classList.toggle("is-on", !found);
        custom.setAttribute("aria-expanded", String(openToken === token));
        custom.style.setProperty("--wa", value);
      });
    }
    page.querySelector(".welcome__field-head")!.appendChild(
      createAccentSource(isSongAccent(), (song) => {
        // Se ve al elegirlo, igual que el tema ("Saltar" lo devuelve a como estaba).
        setSongAccent(song);
        drawAccents();
      })
    );
    function drawAccents() {
      const base = themes.find((x) => x.id === themeId);
      accents.innerHTML = "";
      openToken = null;
      if (!base) return;
      if (isSongAccent()) {
        accents.innerHTML = `<div class="welcome__song"><i aria-hidden="true"></i><p>Los acentos salen de la portada de lo que está sonando y cambian con cada canción. Se verá en cuanto pongas música.</p></div>`;
        return;
      }
      const allowed = getCustomizableTokens(base);
      for (const { token, label } of ACCENTS) {
        if (!allowed.includes(token)) continue;
        const original = parseHex(base.colors[token]) ?? base.colors[token];
        const row = document.createElement("div");
        row.className = "welcome__accent";
        row.dataset.row = token;
        row.innerHTML = `<em>${label}</em>
          <button type="button" class="welcome__dot welcome__dot--theme" data-hex="${original}" style="--wa:${original}" title="El del tema" aria-label="El del tema"></button>
          ${ACCENT_SWATCHES.filter((h) => h !== original)
            .slice(0, 8)
            .map((h) => `<button type="button" class="welcome__dot" data-hex="${h}" style="--wa:${h}" title="${h}" aria-label="${h}" data-no-i18n></button>`)
            .join("")}
          <button type="button" class="welcome__custom" data-custom aria-expanded="false"><i></i>Otro color</button>`;
        accents.appendChild(row);
        row.querySelectorAll<HTMLButtonElement>("[data-hex]").forEach((b) =>
          b.addEventListener("click", () => {
            setAccent(token, b.dataset.hex!);
            if (openToken === token) togglePicker(token, row);
          })
        );
        row.querySelector("[data-custom]")!.addEventListener("click", () => togglePicker(token, row));
      }
      markAccents();
    }
    function togglePicker(token: AccentToken, row: HTMLElement) {
      accents.querySelector(".welcome__picker")?.remove();
      openToken = openToken === token ? null : token;
      if (openToken) {
        const box = document.createElement("div");
        box.className = "welcome__picker";
        const base = themes.find((x) => x.id === themeId)!;
        box.appendChild(createColorPicker(withActiveRecolor(base).colors[token], (hex) => setAccent(token, hex)).el);
        row.after(box);
        box.scrollIntoView({ block: "nearest" });
      }
      markAccents();
    }
    drawAccents();

    grid.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((b) =>
      b.addEventListener("click", () => {
        themeId = b.dataset.theme!;
        paintTheme(themeId);
        grid.querySelectorAll<HTMLButtonElement>(".welcome__theme").forEach((o) => {
          o.classList.toggle("is-on", o === b);
          o.setAttribute("aria-checked", String(o === b));
        });
        drawAccents();
      })
    );
    const seg = page.querySelector<HTMLElement>("#w-scale")!;
    seg.innerHTML = UI_SCALE_OPTIONS.map((s) => `<button type="button" data-s="${s}" class="${s === scale ? "is-active" : ""}">${s}%</button>`).join("");
    seg.querySelectorAll<HTMLButtonElement>("[data-s]").forEach((b) =>
      b.addEventListener("click", () => {
        scale = Number(b.dataset.s) as UiScale;
        seg.querySelectorAll("button").forEach((o) => o.classList.toggle("is-active", o === b));
        // Se ve al elegirlo (si se sale con "Saltar" vuelve al tamaño de antes). Es solo el zoom: la ventana
        // se redimensiona al terminar (cambiar su tamaño con el asistente a pantalla completa dejaba rayas).
        void transitionUiScale(scale / 100, null, true);
      })
    );
  }

  // --- 4. playlists -----------------------------------------------------------------------------------
  const optionCard = (id: string, ic: IconName, title: string, text: string, on: boolean) =>
    `<button role="radio" aria-checked="${on}" class="welcome__opt${on ? " is-on" : ""}" data-opt="${id}">
      <span class="welcome__opt-ic">${icon(ic, 20)}</span><span><b>${title}</b><small>${text}</small></span><i class="welcome__opt-dot"></i></button>`;

  function pagePlaylists(page: HTMLElement) {
    page.innerHTML = `
      ${head("listMusic", "Tus playlists", "Elige dónde se guardan tus playlists. Si quieres usarlas también en otras apps, Sonora puede dejar una copia en otra carpeta.")}
      <div class="welcome__field"><span>Carpeta de las playlists de Sonora</span>
        <div class="welcome__pick"><button class="welcome__ghost" data-pick="local">${icon("folderOpen", 15)} Elegir carpeta</button><em data-show="local"></em></div>
        <small class="welcome__hint">Aquí vive cada playlist como archivo .mbp. Es obligatoria.</small></div>
      <div class="welcome__opts" role="radiogroup" id="w-mode">
        ${optionCard("local", "disc3", "Solo en Sonora", "Lo más simple: tus playlists viven solo en esa carpeta.", mode === "local")}
        ${optionCard("external", "folderOpen", "También en una carpeta externa", "Cada playlist se copia como .m3u8 en otra carpeta, para usarla en otras apps.", mode === "external")}
      </div>
      <div class="welcome__field" data-ext><span>Carpeta externa</span>
        <div class="welcome__pick"><button class="welcome__ghost" data-pick="external">${icon("folderOpen", 15)} Elegir carpeta</button><em data-show="external"></em></div></div>
      <div class="welcome__warn" hidden></div>`;
    const hideWarn = () => {
      const warn = page.querySelector<HTMLElement>(".welcome__warn");
      if (warn) warn.hidden = true;
    };
    const sync = () => {
      page.querySelector<HTMLElement>("[data-ext]")!.style.display = mode === "external" ? "" : "none";
      page.querySelector<HTMLElement>('[data-show="local"]')!.textContent = localDir ? short(localDir) : "";
      page.querySelector<HTMLElement>('[data-show="external"]')!.textContent = externalDir ? short(externalDir) : "";
    };
    sync();
    page.querySelectorAll<HTMLButtonElement>("#w-mode [data-opt]").forEach((b) =>
      b.addEventListener("click", () => {
        mode = b.dataset.opt as "local" | "external";
        page.querySelectorAll<HTMLButtonElement>("#w-mode [data-opt]").forEach((o) => {
          o.classList.toggle("is-on", o === b);
          o.setAttribute("aria-checked", String(o === b));
        });
        hideWarn();
        sync();
      })
    );
    page.querySelectorAll<HTMLButtonElement>("[data-pick]").forEach((b) =>
      b.addEventListener("click", async () => {
        const d = await pickDir();
        if (!d) return;
        if (b.dataset.pick === "local") localDir = d;
        else externalDir = d;
        hideWarn();
        sync();
      })
    );
  }

  function validatePlaylists(): boolean {
    const warn = stageEl.querySelector<HTMLElement>(".welcome__warn");
    const problem = !localDir
      ? "Elige la carpeta de las playlists de Sonora para continuar."
      : mode === "external" && !externalDir
        ? 'Elige la carpeta externa, o cambia a "Solo en Sonora".'
        : "";
    if (warn) {
      warn.hidden = !problem;
      warn.textContent = problem;
    }
    return !problem;
  }

  // --- 5. sonido y letras -----------------------------------------------------------------------------
  function pageSound(page: HTMLElement) {
    page.innerHTML = `
      ${head("audioWaveform", "Sonido y letras", "Puedes cambiar todo esto después en Configuración.")}
      <div class="welcome__field"><span>Dispositivo de salida</span><div id="w-device"></div></div>
      <div class="welcome__field"><span>Buscar las letras</span></div>
      <div class="welcome__opts" role="radiogroup" id="w-search">
        ${optionCard("yes", "search", "Buscarlas por mí", "Si una canción no tiene letra, Sonora la busca en internet con el formato \"artista - canción\" (de las etiquetas o del nombre del archivo).", lyricsSearch)}
        ${optionCard("no", "pencil", "Solo las que ya tengo", "No se usa internet para buscar letras: solo se muestran las que ya están en tus canciones o en archivos .lrc.", !lyricsSearch)}
      </div>
      <div class="welcome__field"><span>Sincronizar las letras</span></div>
      <div class="welcome__opts" role="radiogroup" id="w-lyrics">
        ${optionCard("auto", "zap", "Sincronizarlas automáticamente", "Si una letra no trae tiempos, la reparte a lo largo de la canción. Necesita que la letra ya exista (la tuya o una encontrada).", lyricsOnline)}
        ${optionCard("manual", "pencil", "Sincronizarlas yo", "Solo se muestran las letras ya sincronizadas. Las haces tú, canción por canción o con \"Sincronizar todas\" en Configuración.", !lyricsOnline)}
      </div>`;
    const sel = createStyledSelect({
      options: [{ value: "", label: "Predeterminado del sistema" }, ...devices.map((d) => ({ value: d.name, label: d.label }))],
      value: device,
      onChange: (v) => (device = v),
    });
    page.querySelector("#w-device")!.appendChild(sel.el);
    page.querySelectorAll<HTMLButtonElement>("#w-search [data-opt]").forEach((b) =>
      b.addEventListener("click", () => {
        lyricsSearch = b.dataset.opt === "yes";
        page.querySelectorAll<HTMLButtonElement>("#w-search [data-opt]").forEach((o) => {
          o.classList.toggle("is-on", o === b);
          o.setAttribute("aria-checked", String(o === b));
        });
      })
    );
    page.querySelectorAll<HTMLButtonElement>("#w-lyrics [data-opt]").forEach((b) =>
      b.addEventListener("click", () => {
        lyricsOnline = b.dataset.opt === "auto";
        page.querySelectorAll<HTMLButtonElement>("#w-lyrics [data-opt]").forEach((o) => {
          o.classList.toggle("is-on", o === b);
          o.setAttribute("aria-checked", String(o === b));
        });
      })
    );
  }

  // --- 6. resumen -------------------------------------------------------------------------------------
  function pageDone(page: HTMLElement) {
    const deviceLabel = device ? escapeHtml(devices.find((d) => d.name === device)?.label ?? device) : "Salida predeterminada del sistema";
    page.innerHTML = `
      ${head("check", "Todo listo", "Esto es lo que vas a tener. Si te equivocas en algo, lo cambias cuando quieras en Configuración.")}
      <ul class="welcome__sum">
        <li>${icon("folderOpen", 17)} <span>${roots.size ? escapeHtml(t("welcome.sumFolders", { count: roots.size })) : "Sin carpetas todavía (las agregas en Configuración → Biblioteca)"}</span></li>
        <li>${icon("palette", 17)} <span>${escapeHtml(t("welcome.sumTheme", { theme: themeName(themeId), scale }))}</span></li>
        <li>${icon("listMusic", 17)} <span>${mode === "local" ? "Playlists solo en Sonora" : "Playlists en Sonora y en una carpeta externa"}</span></li>
        <li>${icon("volume2", 17)} <span>${deviceLabel}</span></li>
        <li>${icon("search", 17)} <span>${lyricsSearch ? "Sonora busca las letras por ti" : "Sin búsqueda de letras en internet"}</span></li>
        <li>${icon("type", 17)} <span>${lyricsOnline ? "Letras sincronizadas automáticamente" : "Letras con sincronización manual"}</span></li>
      </ul>
      <button type="button" role="switch" aria-checked="${more}" class="welcome__opt welcome__more-toggle${more ? " is-on" : ""}" data-more>
        <span class="welcome__opt-ic">${icon("slidersHorizontal", 20)}</span><span><b>Personalizar un poco más</b><small>La barra, el mini reproductor y sus skins, el modo consola, cómo suena y cómo se abre.</small></span><i class="welcome__opt-dot"></i></button>`;
    const toggle = page.querySelector<HTMLButtonElement>("[data-more]")!;
    toggle.addEventListener("click", () => {
      more = !more;
      toggle.classList.toggle("is-on", more);
      toggle.setAttribute("aria-checked", String(more));
      paintChrome();
    });
  }

  // --- 7. personalizar (opcional) ---------------------------------------------------------------------
  function pageMore(page: HTMLElement) {
    page.classList.add("welcome__page--more");
    page.innerHTML = head("slidersHorizontal", "Personaliza un poco más", "Lo que más se nota. Todo esto, y mucho más, está en Configuración.");
    page.appendChild(extras.render());
  }

  async function finish() {
    const btn = footEl.querySelector<HTMLButtonElement>("[data-next]")!;
    btn.disabled = true;
    btn.textContent = "Aplicando…";
    try {
      localStorage.setItem(ROOTS_KEY, JSON.stringify([...roots]));
      window.dispatchEvent(new CustomEvent("sonora:library-roots-changed"));
      setUiScale(scale);
      window.dispatchEvent(new StorageEvent("storage", { key: "sonora:uiScale" }));
      setOutputDevice(device || null);
      setLyricsOnline(lyricsOnline);
      setLyricsSearch(lyricsSearch);
      localStorage.setItem(LOCAL_FOLDER_KEY, localDir);
      setPlaylistsMode(mode);
      if (mode === "external") localStorage.setItem(EXTERNAL_FOLDER_KEY, externalDir);
      else localStorage.removeItem(EXTERNAL_FOLDER_KEY);
      await applyPlaylistsMode(mode);
      await importPlaylistsFromFolders();
      if (more) extras.apply();
      localStorage.setItem(DONE_KEY, "true");
      close(false);
      if (roots.size) void api.scanLibrary([...roots]).then(() => window.dispatchEvent(new CustomEvent("sonora:playlists-changed")));
    } catch (e) {
      console.error("Sonora: no se pudo terminar la bienvenida:", e);
      btn.disabled = false;
      btn.textContent = "Empezar a escuchar";
    }
  }

  function close(skipped: boolean) {
    if (skipped) {
      // Sin elegir: el tema, sus colores y el tamaño vuelven a como estaban y no se vuelve a ofrecer solo.
      const recolored = localStorage.getItem(RECOLOR_KEY) !== startRecolor;
      if (recolored) {
        if (startRecolor === null) localStorage.removeItem(RECOLOR_KEY);
        else localStorage.setItem(RECOLOR_KEY, startRecolor);
      }
      if (recolored || themeId !== startTheme) paintTheme(startTheme);
      if (getCoverColorMode() !== startCoverMode) setCoverColorMode(startCoverMode);
      if (getPerformanceSetting() !== startPerformance) setPerformanceSetting(startPerformance);
      if (scale !== startScale) {
        setUiScale(startScale);
        window.dispatchEvent(new StorageEvent("storage", { key: "sonora:uiScale" }));
      }
      localStorage.setItem(DONE_KEY, "true");
    }
    document.removeEventListener("keydown", onKey, true);
    offLang();
    applyPlayButtonStyle();
    overlay.classList.add("is-leaving");
    window.setTimeout(() => {
      stopBg();
      overlay.remove();
      openNow = false;
    }, 320);
  }

  // Enter avanza; Esc sale; ← → recorren las pantallas (salvo escribiendo o con un desplegable abierto).
  function onKey(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (e.key === "Escape") {
      if (document.querySelector(".styled-select__menu")) return;
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Enter" && tag !== "BUTTON" && tag !== "SUMMARY" && tag !== "INPUT") {
      e.preventDefault();
      void next();
    } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && tag !== "INPUT" && tag !== "SELECT" && !(e.target as HTMLElement | null)?.closest?.(".cpick")) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "ArrowRight") void next();
      else void go(step - 1);
    }
  }
  document.addEventListener("keydown", onKey, true);
  skipEl.addEventListener("click", () => close(true));
  const offLang = onLanguageChange(() => {
    paintChrome();
    if (step >= DONE_STEP) {
      const page = stageEl.firstElementChild as HTMLElement | null;
      if (page) [pageDone, pageMore][step - DONE_STEP](page);
    }
  });

  paintChrome();
  renderPage(1);
  // Entrada: el fondo se enciende y el contenido sube.
  const k = speedFactor();
  // Durante el arranque (primer uso) la app de abajo todavía está vacía: sin fundido, para que no se transparente.
  const booting = document.documentElement.classList.contains("booting") || document.body.classList.contains("is-booting");
  if (k > 0 && !booting) overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 * k, easing: "ease-out" });
}
