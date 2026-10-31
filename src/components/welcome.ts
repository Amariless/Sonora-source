import { open } from "@tauri-apps/plugin-dialog";
import { api, type Theme } from "../lib/invoke";
import { applyTheme } from "../lib/theme-engine";
import { escapeHtml } from "../lib/escape-html";
import { icon } from "../lib/icons";
import { UI_SCALE_OPTIONS, getUiScale, setUiScale, type UiScale } from "../lib/ui-scale-config";
import { getOutputDevice, setOutputDevice } from "../lib/output-device-config";
import { getLyricsOnline, setLyricsOnline } from "../lib/lyrics-online-config";
import { currentLanguage, listLanguages, setLanguage } from "../lib/i18n";
import { applyPlaylistsMode, importPlaylistsFromFolders, setPlaylistsMode } from "../lib/playlists-store";
import { createStyledSelect } from "../lib/styled-select";

// Asistente de bienvenida: la primera vez que se abre Sonora (sin carpetas de música todavía) pregunta
// lo básico en cinco pasos cortos — carpetas, apariencia, playlists, sonido y letras — y lo deja
// aplicado. Se puede volver a ver desde Configuración → Extras. Nada de esto sale a internet.

const DONE_KEY = "sonora:welcomeDone";
const PREVIEW_KEY = "sonora:welcomePreview";
const PREVIEW_ID = "2026-10-31";
const ROOTS_KEY = "sonora:libraryRoots";
const LOCAL_FOLDER_KEY = "sonora:playlistsFolderLocal";
const EXTERNAL_FOLDER_KEY = "sonora:playlistsFolderExternal";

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
export function maybeShowWelcome() {
  // Prueba única (2026-10-31): se muestra una vez aunque ya haya carpetas, para poder verlo como la primera vez.
  if (localStorage.getItem(PREVIEW_KEY) !== PREVIEW_ID) {
    localStorage.setItem(PREVIEW_KEY, PREVIEW_ID);
    void openWelcome();
    return;
  }
  if (localStorage.getItem(DONE_KEY) === "true" || readRoots().length > 0) return;
  void openWelcome();
}

export async function openWelcome() {
  if (openNow) return;
  openNow = true;
  // Configuración se arma por adelantado: así abrirla después es instantáneo.
  void api.prepareSettingsWindow().catch(() => {});

  const themes: Theme[] = await api.getBuiltinThemes().catch(() => []);
  const devices = await api.listOutputDevices().catch(() => []);

  // Lo elegido hasta ahora (todo se aplica al final, salvo el tema, que se ve al elegirlo).
  const roots = new Set(readRoots());
  let themeId = localStorage.getItem("sonora:lastThemeId") ?? themes[0]?.id ?? "";
  let scale: UiScale = getUiScale();
  let mode: "local" | "external" = localStorage.getItem(EXTERNAL_FOLDER_KEY) ? "external" : "local";
  let localDir = localStorage.getItem(LOCAL_FOLDER_KEY) ?? "";
  let externalDir = localStorage.getItem(EXTERNAL_FOLDER_KEY) ?? "";
  let device = getOutputDevice() ?? "";
  let lyricsOnline = getLyricsOnline();
  const startTheme = themeId;
  let step = 0;
  const STEPS = ["Carpetas", "Apariencia", "Playlists", "Sonido", "Listo"];

  const overlay = document.createElement("div");
  overlay.className = "welcome";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", "Bienvenida a Sonora");
  overlay.innerHTML = `<div class="welcome__card"><div class="welcome__steps"></div><div class="welcome__body"></div><div class="welcome__foot"></div></div>`;
  document.body.appendChild(overlay);
  const stepsEl = overlay.querySelector<HTMLElement>(".welcome__steps")!;
  const bodyEl = overlay.querySelector<HTMLElement>(".welcome__body")!;
  const footEl = overlay.querySelector<HTMLElement>(".welcome__foot")!;

  const pickDir = async () => {
    const d = await open({ directory: true, multiple: false });
    return typeof d === "string" ? d : null;
  };
  const short = (p: string) => (p.length > 46 ? `…${p.slice(-45)}` : p);

  function paint() {
    stepsEl.innerHTML = STEPS.map((s, i) => `<span class="welcome__step${i === step ? " is-on" : ""}${i < step ? " is-done" : ""}"><i>${i + 1}</i>${s}</span>`).join("");
    bodyEl.innerHTML = "";
    const page = document.createElement("div");
    page.className = "welcome__page";
    bodyEl.appendChild(page);
    if (step === 0) pageFolders(page);
    else if (step === 1) pageLook(page);
    else if (step === 2) pagePlaylists(page);
    else if (step === 3) pageSound(page);
    else pageDone(page);
    footEl.innerHTML = `
      <button class="btn-secondary" data-skip>${step === STEPS.length - 1 ? "" : "Ahora no"}</button>
      <div class="welcome__nav">
        ${step > 0 ? `<button class="btn-secondary" data-back>${icon("chevronLeft", 15)} Atrás</button>` : ""}
        <button class="btn-secondary welcome__next" data-next>${step === STEPS.length - 1 ? "Empezar" : "Siguiente"} ${step === STEPS.length - 1 ? "" : icon("chevronRight", 15)}</button>
      </div>`;
    footEl.querySelector("[data-back]")?.addEventListener("click", () => {
      step--;
      paint();
    });
    footEl.querySelector("[data-next]")!.addEventListener("click", async () => {
      if (step === 2 && !validatePlaylists()) return;
      if (step === STEPS.length - 1) return void finish();
      step++;
      paint();
    });
    footEl.querySelector("[data-skip]")?.addEventListener("click", () => close(true));
  }

  function pageFolders(page: HTMLElement) {
    page.innerHTML = `
      <h2>Bienvenido a Sonora</h2>
      <div class="welcome__field"><span>Idioma / Language</span><div id="w-lang"></div></div>
      <p>Tu música, en tu equipo y sin internet. Para empezar, elegí la carpeta (o las carpetas) donde tenés tus canciones.</p>
      <div class="welcome__list"></div>
      <button class="btn-secondary" data-add>${icon("folderOpen", 15)} Agregar carpeta</button>`;
    const langSel = createStyledSelect({ options: [], value: currentLanguage(), onChange: (v) => void setLanguage(v) });
    page.querySelector("#w-lang")!.appendChild(langSel.el);
    void listLanguages().then((ls) => langSel.setOptions(ls.map((l) => ({ value: l.code, label: l.name })), currentLanguage()));
    const list = page.querySelector<HTMLElement>(".welcome__list")!;
    const draw = () => {
      list.innerHTML = roots.size
        ? [...roots].map((r) => `<div class="welcome__row"><span title="${escapeHtml(r)}">${escapeHtml(short(r))}</span><button data-rm="${escapeHtml(r)}" title="Quitar" aria-label="Quitar">${icon("x", 14)}</button></div>`).join("")
        : `<div class="welcome__empty">Todavía no elegiste ninguna carpeta.</div>`;
      list.querySelectorAll<HTMLButtonElement>("[data-rm]").forEach((b) =>
        b.addEventListener("click", () => {
          roots.delete(b.dataset.rm!);
          draw();
        })
      );
    };
    draw();
    page.querySelector("[data-add]")!.addEventListener("click", async () => {
      const d = await pickDir();
      if (d) roots.add(d);
      draw();
    });
  }

  function pageLook(page: HTMLElement) {
    page.innerHTML = `
      <h2>Cómo querés verla</h2>
      <p>Elegí un tema (se ve al instante) y el tamaño de la interfaz.</p>
      <div class="welcome__themes"></div>
      <div class="welcome__field"><span>Tamaño de la interfaz</span><div class="settings-seg" id="w-scale"></div></div>`;
    const grid = page.querySelector<HTMLElement>(".welcome__themes")!;
    grid.innerHTML = themes
      .map(
        (t) => `<button class="welcome__theme${t.id === themeId ? " is-on" : ""}" data-theme="${escapeHtml(t.id)}" style="--bg:${t.colors.background};--sf:${t.colors.surface};--ac:${t.colors.accent};--tx:${t.colors.text_primary}">
          <i><b></b><b></b><b></b></i><span>${escapeHtml(t.name.replace(" (por defecto)", ""))}</span></button>`
      )
      .join("");
    grid.querySelectorAll<HTMLButtonElement>("[data-theme]").forEach((b) =>
      b.addEventListener("click", () => {
        themeId = b.dataset.theme!;
        const t = themes.find((x) => x.id === themeId);
        if (t) applyTheme(t);
        grid.querySelectorAll(".welcome__theme").forEach((o) => o.classList.toggle("is-on", o === b));
      })
    );
    const seg = page.querySelector<HTMLElement>("#w-scale")!;
    seg.innerHTML = UI_SCALE_OPTIONS.map((s) => `<button type="button" data-s="${s}" class="${s === scale ? "is-active" : ""}">${s}%</button>`).join("");
    seg.querySelectorAll<HTMLButtonElement>("[data-s]").forEach((b) =>
      b.addEventListener("click", () => {
        scale = Number(b.dataset.s) as UiScale;
        seg.querySelectorAll("button").forEach((o) => o.classList.toggle("is-active", o === b));
      })
    );
  }

  function pagePlaylists(page: HTMLElement) {
    page.innerHTML = `
      <h2>Tus playlists</h2>
      <p>Sonora siempre guarda tus playlists en una carpeta propia (.mbp). Si querés usarlas también en otras apps, puede dejar una copia en una carpeta externa (.m3u8).</p>
      <div class="settings-seg" id="w-mode">
        <button type="button" data-m="local" class="${mode === "local" ? "is-active" : ""}">Solo en Sonora</button>
        <button type="button" data-m="external" class="${mode === "external" ? "is-active" : ""}">También en una carpeta externa</button>
      </div>
      <div class="welcome__field"><span>Carpeta de las playlists de Sonora</span>
        <div class="welcome__pick"><button class="btn-secondary" data-pick="local">${icon("folderOpen", 15)} Elegir carpeta</button><em data-show="local"></em></div></div>
      <div class="welcome__field" data-ext><span>Carpeta externa</span>
        <div class="welcome__pick"><button class="btn-secondary" data-pick="external">${icon("folderOpen", 15)} Elegir carpeta</button><em data-show="external"></em></div></div>
      <div class="welcome__warn" hidden></div>`;
    const sync = () => {
      page.querySelector<HTMLElement>("[data-ext]")!.style.display = mode === "external" ? "" : "none";
      page.querySelector<HTMLElement>('[data-show="local"]')!.textContent = localDir ? short(localDir) : "(sin elegir)";
      page.querySelector<HTMLElement>('[data-show="external"]')!.textContent = externalDir ? short(externalDir) : "(sin elegir)";
    };
    sync();
    page.querySelectorAll<HTMLButtonElement>("#w-mode [data-m]").forEach((b) =>
      b.addEventListener("click", () => {
        mode = b.dataset.m as "local" | "external";
        page.querySelectorAll("#w-mode button").forEach((o) => o.classList.toggle("is-active", o === b));
        sync();
      })
    );
    page.querySelectorAll<HTMLButtonElement>("[data-pick]").forEach((b) =>
      b.addEventListener("click", async () => {
        const d = await pickDir();
        if (!d) return;
        if (b.dataset.pick === "local") localDir = d;
        else externalDir = d;
        sync();
      })
    );
  }

  function validatePlaylists(): boolean {
    const warn = bodyEl.querySelector<HTMLElement>(".welcome__warn");
    const problem = !localDir
      ? "Elegí la carpeta donde Sonora guarda tus playlists."
      : mode === "external" && !externalDir
        ? "Elegí la carpeta externa, o cambiá a \"Solo en Sonora\"."
        : "";
    if (warn) {
      warn.hidden = !problem;
      warn.textContent = problem;
    }
    return !problem;
  }

  function pageSound(page: HTMLElement) {
    page.innerHTML = `
      <h2>Sonido y letras</h2>
      <p>Podés cambiar todo esto después en Configuración.</p>
      <div class="welcome__field"><span>Dispositivo de salida</span><div id="w-device"></div></div>
      <label class="welcome__check"><input type="checkbox" id="w-lyrics" ${lyricsOnline ? "checked" : ""} />
        <span><b>Sincronizar las letras automáticamente</b><br /><small>Busca la letra de cada canción en LRCLIB (necesita internet) y la reparte a lo largo de la canción. Si lo desactivas, sincronizas tú con el botón "Sincronizar todas" de Configuración o canción por canción.</small></span></label>`;
    const sel = createStyledSelect({
      options: [{ value: "", label: "Predeterminado del sistema" }, ...devices.map((d) => ({ value: d.name, label: d.label }))],
      value: device,
      onChange: (v) => (device = v),
    });
    page.querySelector("#w-device")!.appendChild(sel.el);
    page.querySelector<HTMLInputElement>("#w-lyrics")!.addEventListener("change", (e) => (lyricsOnline = (e.target as HTMLInputElement).checked));
  }

  function pageDone(page: HTMLElement) {
    page.innerHTML = `
      <h2>Todo listo</h2>
      <p>Esto es lo que vas a tener:</p>
      <ul class="welcome__sum">
        <li>${icon("folderOpen", 15)} ${roots.size ? `${roots.size} ${roots.size === 1 ? "carpeta" : "carpetas"} de música` : "Sin carpetas de música (las agregás en Configuración → Biblioteca)"}</li>
        <li>${icon("palette", 15)} Tema ${escapeHtml(themes.find((t) => t.id === themeId)?.name.replace(" (por defecto)", "") ?? "")} · interfaz al ${scale}%</li>
        <li>${icon("listMusic", 15)} Playlists ${mode === "local" ? "solo en Sonora" : "en Sonora y en una carpeta externa"}</li>
        <li>${icon("volume2", 15)} ${device ? escapeHtml(devices.find((d) => d.name === device)?.label ?? device) : "Salida predeterminada del sistema"}</li>
        <li>${icon("type", 15)} Letras ${lyricsOnline ? "sincronizadas automáticamente" : "sincronización manual"}</li>
      </ul>`;
  }

  async function finish() {
    const btn = footEl.querySelector<HTMLButtonElement>("[data-next]")!;
    btn.disabled = true;
    btn.textContent = "Aplicando…";
    try {
      localStorage.setItem(ROOTS_KEY, JSON.stringify([...roots]));
      setUiScale(scale);
      window.dispatchEvent(new StorageEvent("storage", { key: "sonora:uiScale" }));
      setOutputDevice(device || null);
      setLyricsOnline(lyricsOnline);
      localStorage.setItem(LOCAL_FOLDER_KEY, localDir);
      setPlaylistsMode(mode);
      if (mode === "external") localStorage.setItem(EXTERNAL_FOLDER_KEY, externalDir);
      else localStorage.removeItem(EXTERNAL_FOLDER_KEY);
      await applyPlaylistsMode(mode);
      await importPlaylistsFromFolders();
      localStorage.setItem(DONE_KEY, "true");
      close(false);
      if (roots.size) void api.scanLibrary([...roots]).then(() => window.dispatchEvent(new CustomEvent("sonora:playlists-changed")));
    } catch (e) {
      console.error("Sonora: no se pudo terminar la bienvenida:", e);
      btn.disabled = false;
      btn.textContent = "Empezar";
    }
  }

  function close(skipped: boolean) {
    if (skipped) {
      // Sin elegir: el tema vuelve a como estaba y no se vuelve a ofrecer solo.
      if (themeId !== startTheme) {
        const t = themes.find((x) => x.id === startTheme);
        if (t) applyTheme(t);
      }
      localStorage.setItem(DONE_KEY, "true");
    }
    overlay.classList.add("is-leaving");
    window.setTimeout(() => {
      overlay.remove();
      openNow = false;
    }, 260);
  }

  paint();
}
