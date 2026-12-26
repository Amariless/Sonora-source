// «Explorar skins»: las de Winamp que guarda el Internet Archive y las de Windows Media Player del catálogo de
// Sonora. Se abre encima de la ventana desde Temas, los ajustes del mini reproductor y la bienvenida. «Añadir»
// descarga solo esa y la importa como si fuera un archivo local.
import { convertFileSrc } from "@tauri-apps/api/core";
import { icon } from "../lib/icons";
import { t, tr } from "../lib/i18n";
import { getMiniSkin, installedSkins, MINI_SKIN_CHANGED, removeSkin, setMiniSkin } from "../lib/mini-skin";
import { importSkin, skinKey, skinFolder, THEMES_IMPORTED } from "../lib/skin-import";
import { escapeHtml } from "../lib/escape-html";
import { createStyledSelect } from "../lib/styled-select";
import {
  addedSkin,
  discardDownload,
  downloadSkin,
  onSkinProgress,
  openStore,
  rememberAdded,
  searchWinamp,
  skinThumb,
  wmpCatalog,
  type SkinKind,
  type StoreSkin,
} from "../lib/skin-store";
import { confirmDestructiveAction } from "./confirm-dialog";

/** Las .wmz, solo en Linux por ahora (ver themes/mod.rs). */
const WMZ = /linux/i.test(navigator.userAgent);
const PAGE = 48;
const ADULT_KEY = "sonora:skinStoreShowAdult";

const ERRORS: Record<string, string> = {
  offline: "Sin conexión o se cortó la descarga.",
  unavailable: "El servidor no respondió como se esperaba.",
  damaged: "La descarga no coincide con el archivo publicado.",
  "too-big": "La skin es demasiado grande.",
  "no-file": "Esta ficha no trae un archivo de skin.",
};
const errorText = (err: unknown) => ERRORS[String(err)] ?? "Sonora no pudo abrir esta skin.";

/** Descargas en curso o fallidas; sobreviven a cerrar y volver a abrir el explorador. */
const busy = new Map<string, { pct?: number; error?: string }>();

let open: { close: () => void } | null = null;

export function openSkinExplorer(options: { onClose?: () => void } = {}) {
  if (open) return;
  const returnFocus = document.activeElement as HTMLElement | null;
  const root = document.createElement("div");
  root.className = "skin-explorer";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", tr("Explorar skins"));
  root.innerHTML = `
    <header class="skin-explorer__head" data-tauri-drag-region>
      <h2 data-tauri-drag-region>Explorar skins</h2>
      ${
        WMZ
          ? `<div class="skin-explorer__tabs" role="group">
              <button type="button" data-kind="winamp">Winamp</button>
              <button type="button" data-kind="wmp">Windows Media Player</button>
            </div>`
          : ""
      }
      <div class="search-bar">
        ${icon("search", 16)}
        <input type="text" placeholder="Buscar skins" aria-label="Buscar skins" spellcheck="false" />
        <button type="button" class="search-bar__clear" title="Borrar búsqueda (Esc)" aria-label="Borrar búsqueda">${icon("x", 14)}</button>
      </div>
      <div class="skin-explorer__sort"></div>
      <button type="button" class="skin-explorer__close" title="Cerrar" aria-label="Cerrar">${icon("x", 18)}</button>
    </header>
    <div class="skin-explorer__body">
      <div class="skin-explorer__note">
        <span data-note></span>
        <label data-adult><input type="checkbox" /> <span>Ocultar las de adultos (el filtro es incompleto)</span></label>
      </div>
      <div class="skin-explorer__grid"></div>
      <div class="skin-explorer__status" aria-live="polite"></div>
      <div class="skin-explorer__end"></div>
    </div>`;
  document.body.appendChild(root);

  const body = root.querySelector<HTMLElement>(".skin-explorer__body")!;
  const grid = root.querySelector<HTMLElement>(".skin-explorer__grid")!;
  const status = root.querySelector<HTMLElement>(".skin-explorer__status")!;
  const end = root.querySelector<HTMLElement>(".skin-explorer__end")!;
  const note = root.querySelector<HTMLElement>("[data-note]")!;
  const input = root.querySelector<HTMLInputElement>(".search-bar input")!;
  const adult = root.querySelector<HTMLInputElement>("[data-adult] input")!;
  adult.checked = localStorage.getItem(ADULT_KEY) !== "1";

  let kind: SkinKind = "winamp";
  let sort: "popular" | "name" = "popular";
  /** Cambia con cada búsqueda: lo que llegue de una anterior se descarta. */
  let search = 0;
  let page = 0;
  let more = true;
  let loading = false;
  let wmp: StoreSkin[] | null = null;
  const shown = new Map<string, StoreSkin>();

  const sortSelect = createStyledSelect({
    options: [
      { value: "popular", label: tr("Más descargadas") },
      { value: "name", label: tr("Por nombre") },
    ],
    value: sort,
    onChange: (v) => {
      sort = v as typeof sort;
      restart();
    },
  });
  root.querySelector(".skin-explorer__sort")!.append(sortSelect.el);

  // ---- Miniaturas: se piden al acercarse y de cuatro en cuatro ----
  const queue: HTMLElement[] = [];
  let fetching = 0;
  function pumpThumbs() {
    while (fetching < 4 && queue.length) {
      const tile = queue.shift()!;
      const skin = shown.get(tile.dataset.id!);
      if (!skin || !tile.isConnected) continue;
      fetching++;
      const box = tile.querySelector<HTMLElement>(".skin-tile__shot")!;
      skinThumb(kind, skin.thumb)
        .then((path) => {
          const img = document.createElement("img");
          img.alt = "";
          img.draggable = false;
          img.src = convertFileSrc(path);
          box.replaceChildren(img);
        })
        .catch(() => (box.innerHTML = icon("pictureInPicture2", 28)))
        .finally(() => {
          fetching--;
          pumpThumbs();
        });
    }
  }
  const seen = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        seen.unobserve(target);
        queue.push(target as HTMLElement);
      }
      pumpThumbs();
    },
    { root: body, rootMargin: "300px" }
  );

  // ---- Tarjetas ----
  /** La skin importada que corresponde a esta: la añadida desde aquí o una con el mismo nombre de archivo. */
  function installed(skin: StoreSkin): string | null {
    const known = addedSkin(kind, skin.id);
    if (known) return known;
    const key = skinKey(skin.name);
    const wms = kind === "wmp";
    return installedSkins().find((s) => (s.source === "WmpWmz") === wms && skinKey(skinFolder(s) ?? "") === key)?.id ?? null;
  }

  function actions(tile: HTMLElement) {
    const skin = shown.get(tile.dataset.id!);
    if (!skin) return;
    const box = tile.querySelector<HTMLElement>(".skin-tile__actions")!;
    const state = busy.get(`${kind}:${skin.id}`);
    const themeId = installed(skin);
    const inUse = !!themeId && getMiniSkin()?.id === themeId;
    tile.classList.toggle("is-added", !!themeId);
    if (themeId) {
      box.innerHTML = `
        <button type="button" class="btn-secondary" data-act="use"${inUse ? " disabled" : ""}>${inUse ? `${icon("check", 14)} En uso` : "Usar"}</button>
        <button type="button" class="btn-link" data-act="remove">Quitar</button>`;
    } else if (state && !state.error) {
      const pct = state.pct;
      box.innerHTML = `
        <div class="skin-tile__progress" style="--pct:${pct ?? 0}%"></div>
        <span>${escapeHtml(pct === undefined ? tr("Descargando…") : t("store.downloading", { pct }))}</span>`;
    } else if (state?.error) {
      box.innerHTML = `
        <span class="skin-tile__error">${state.error}</span>
        <button type="button" class="btn-secondary" data-act="add">Reintentar</button>`;
    } else {
      box.innerHTML = `<button type="button" class="btn-secondary" data-act="add">${icon("plus", 14)} Añadir</button>`;
    }
  }
  const repaintActions = () => grid.querySelectorAll<HTMLElement>(".skin-tile").forEach(actions);
  const tileOf = (key: string) => (key.startsWith(`${kind}:`) ? grid.querySelector<HTMLElement>(`[data-id="${CSS.escape(key.slice(kind.length + 1))}"]`) : null);

  function append(skins: StoreSkin[]) {
    for (const skin of skins) {
      if (shown.has(skin.id)) continue;
      shown.set(skin.id, skin);
      const tile = document.createElement("article");
      tile.className = "skin-tile";
      tile.dataset.id = skin.id;
      const sub = [skin.author, skin.downloads === undefined ? "" : t("store.downloads", { n: skin.downloads.toLocaleString() })].filter(Boolean).join(" · ");
      tile.innerHTML = `
        <div class="skin-tile__shot"></div>
        <div class="skin-tile__name" data-no-i18n title="${escapeHtml(skin.name)}">${escapeHtml(skin.name)}</div>
        <div class="skin-tile__sub" data-no-i18n>${escapeHtml(sub)}</div>
        <div class="skin-tile__actions"></div>`;
      grid.append(tile);
      actions(tile);
      seen.observe(tile);
    }
  }

  // ---- Cargar ----
  function say(text: string, retry = false) {
    status.innerHTML = `<span></span>${retry ? `<button type="button" class="btn-secondary" data-act="retry">Reintentar</button>` : ""}`;
    status.querySelector("span")!.textContent = text ? tr(text) : "";
  }

  async function wmpPage(next: number): Promise<{ items: StoreSkin[]; more: boolean }> {
    if (!wmp) {
      const list = await wmpCatalog();
      wmp = list.items.sort((a, b) => a.name.localeCompare(b.name));
      if (list.stale && kind === "wmp") note.textContent = tr("Sin conexión: esta es la lista guardada.");
    }
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = wmp.filter((s) => words.every((w) => s.name.toLowerCase().includes(w)));
    return { items: found.slice((next - 1) * PAGE, next * PAGE), more: next * PAGE < found.length };
  }

  async function load() {
    if (loading || !more) return;
    loading = true;
    const current = search;
    say("Buscando…");
    try {
      const found = kind === "wmp" ? await wmpPage(page + 1) : await searchWinamp(input.value, sort, page + 1, adult.checked);
      if (current !== search) return;
      page++;
      more = found.more;
      append(found.items);
      say(!more && !shown.size ? "No hay skins con ese nombre." : "");
    } catch (err) {
      if (current !== search) return;
      console.error("Explorador de skins:", err);
      say(ERRORS[String(err)] ?? "No se pudo cargar la lista.", true);
      return;
    } finally {
      if (current === search) loading = false;
    }
    // Si la página entera cupo (o quedó filtrada), se pide la siguiente.
    if (more && end.getBoundingClientRect().top < body.getBoundingClientRect().bottom + 400) void load();
  }

  function restart() {
    search++;
    page = 0;
    more = true;
    loading = false;
    shown.clear();
    queue.length = 0;
    seen.disconnect();
    grid.replaceChildren();
    body.scrollTop = 0;
    void load();
  }

  function setKind(next: SkinKind) {
    kind = next;
    root.dataset.kind = next;
    root.querySelectorAll<HTMLButtonElement>("[data-kind]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.kind === next)));
    root.querySelector<HTMLElement>(".skin-explorer__sort")!.hidden = next === "wmp";
    root.querySelector<HTMLElement>("[data-adult]")!.hidden = next === "wmp";
    note.textContent = tr(
      next === "wmp"
        ? "Cada skin se descarga del Internet Archive. Son de sus autores; Sonora no las aloja. Se ven en el mini reproductor."
        : "Skins guardadas en el Internet Archive. Son de sus autores; Sonora no las aloja. Se ven en el mini reproductor."
    );
    restart();
  }

  // ---- Añadir, usar y quitar ----
  async function add(skin: StoreSkin) {
    const from = kind;
    const key = `${from}:${skin.id}`;
    if (busy.has(key) && !busy.get(key)!.error) return;
    const update = () => {
      const tile = tileOf(key);
      if (tile) actions(tile);
    };
    busy.set(key, {});
    update();
    try {
      const path = await downloadSkin(from, skin.id);
      try {
        const theme = await importSkin(path);
        if (theme) rememberAdded(from, skin.id, theme.id);
      } finally {
        void discardDownload(path);
      }
      busy.delete(key);
    } catch (err) {
      console.error("No se pudo añadir la skin:", err);
      busy.set(key, { error: errorText(err) });
    }
    update();
  }

  async function remove(themeId: string) {
    const skin = installedSkins().find((s) => s.id === themeId);
    if (!skin) return;
    const ok = await confirmDestructiveAction("¿Eliminar esta skin?", `Se borra <strong>${escapeHtml(skin.name)}</strong> de la lista de skins importadas.`);
    if (!ok) return;
    removeSkin(themeId);
    repaintActions();
  }

  // ---- Eventos ----
  root.addEventListener("click", (e) => {
    const target = e.target as Element;
    if (target.closest(".skin-explorer__close")) return close();
    const tab = target.closest<HTMLElement>("[data-kind]");
    if (tab && tab !== root) return setKind(tab.dataset.kind as SkinKind);
    const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "retry") return void load();
    const tile = target.closest<HTMLElement>(".skin-tile");
    const skin = tile && shown.get(tile.dataset.id!);
    if (!act || !skin) return;
    if (act === "add") void add(skin);
    const themeId = installed(skin);
    if (act === "use" && themeId) setMiniSkin(themeId);
    if (act === "remove" && themeId) void remove(themeId);
  });

  let typing: number | undefined;
  input.addEventListener("input", () => {
    input.closest(".search-bar")!.classList.toggle("has-value", !!input.value);
    clearTimeout(typing);
    typing = window.setTimeout(restart, 450);
  });
  adult.addEventListener("change", () => {
    localStorage.setItem(ADULT_KEY, adult.checked ? "0" : "1");
    restart();
  });
  // Las teclas no salen de aquí: los atajos de la app no deben actuar sobre lo que queda debajo.
  root.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key !== "Escape") return;
    e.preventDefault();
    if (e.target === input && input.value) {
      input.value = "";
      input.dispatchEvent(new Event("input"));
    } else close();
  });
  // Esc sin nada enfocado aquí dentro (después de un diálogo, por ejemplo).
  const escape = (e: KeyboardEvent) => {
    if (e.key === "Escape" && e.target === document.body && !document.querySelector(".confirm-overlay")) close();
  };
  document.addEventListener("keydown", escape);

  const nearEnd = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && shown.size && void load(), { root: body, rootMargin: "400px" });
  nearEnd.observe(end);

  const changed = () => repaintActions();
  [THEMES_IMPORTED, MINI_SKIN_CHANGED, "storage"].forEach((type) => window.addEventListener(type, changed));
  const unlisten = onSkinProgress((key, received, total) => {
    const state = busy.get(key);
    if (!state || state.error || !total) return;
    state.pct = Math.min(99, Math.round((received / total) * 100));
    const tile = tileOf(key);
    if (tile) actions(tile);
  });

  function close() {
    search++;
    clearTimeout(typing);
    seen.disconnect();
    nearEnd.disconnect();
    sortSelect.destroy();
    document.removeEventListener("keydown", escape);
    [THEMES_IMPORTED, MINI_SKIN_CHANGED, "storage"].forEach((type) => window.removeEventListener(type, changed));
    void unlisten.then((stop) => stop());
    root.remove();
    open = null;
    returnFocus?.focus?.();
    options.onClose?.();
  }
  open = { close };

  void openStore().finally(() => setKind("winamp"));
  input.focus();
}
