import { listen } from "@tauri-apps/api/event";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import { api } from "./invoke";
import { t } from "./i18n";
import { createCommandBox } from "./command-box";
import { playIcon } from "./icon-anim";
import { icon } from "./icons";

// Aviso de versión nueva en la ventana principal: se busca apenas se abre Sonora (también al volver a
// abrirla desde la bandeja, que es "abrirla" para quien la usa) y cada pocas horas mientras siga
// abierta. Si al abrir todavía no hay red, se reintenta a los pocos segundos. Sin internet no se dice nada.
//
// - "Más tarde": se calla hasta la próxima vez que se abra Sonora (desde la bandeja, pasado un rato).
// - "Omitir esta versión": no vuelve a avisar de esa; sí de la siguiente.
// - Se apaga en Configuración → Extras → Actualizaciones (`sonora:updateNotify`).
//
// Para verlo sin una versión nueva de verdad:
// `localStorage["sonora:debugUpdate"] = '{"available":true,"current_version":"0.1.2","new_version":"9.9.9","can_self_install":true}'`

const NOTIFY_KEY = "sonora:updateNotify";
const SKIP_KEY = "sonora:updateSkipped";
const RELEASES_PAGE_URL = "https://github.com/Amariless/Sonora/releases/latest";
const FIRST_CHECK_MS = 2000;
const EVERY_MS = 6 * 60 * 60 * 1000;
const RETRY_BUSY_MS = 2000;
/** Si la búsqueda falla (la red todavía no está lista al encender el equipo), se reintenta así. */
const RETRY_FAILED_MS = [20_000, 60_000, 5 * 60_000];
/** Al volver desde la bandeja: no repetir una búsqueda recién hecha, ni insistir tras un "Más tarde" reciente. */
const REOPEN_MIN_GAP_MS = 60_000;
const LATER_QUIET_MS = 30 * 60_000;
/** Pantallas que no se interrumpen: se espera a que se cierren. */
const BUSY = ".welcome, .cinema, .console, .uw, .uw-invite, .confirm-overlay, .cut-editor, .lyrics-sync, .cover-lightbox";

type UpdateInfo = Awaited<ReturnType<typeof api.updateCheck>>;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* sin almacenamiento: el aviso puede repetirse */
  }
}

export const getUpdateNotify = () => read(NOTIFY_KEY) !== "0";
export const setUpdateNotify = (on: boolean) => write(NOTIFY_KEY, on ? "1" : "0");

/** Versión que ya se dejó para "más tarde" en esta sesión, y cuándo. */
let postponed: string | null = null;
let postponedAt = 0;
let pending = false;
let lastCheckAt = 0;
let failures = 0;
let retryHandle = 0;

async function lookUp(): Promise<UpdateInfo | null> {
  const debug = read("sonora:debugUpdate");
  try {
    return debug ? (JSON.parse(debug) as UpdateInfo) : await api.updateCheck();
  } catch {
    return null; // sin internet o sin respuesta: no es momento de molestar
  }
}

async function check() {
  if (pending || !getUpdateNotify()) return;
  pending = true;
  lastCheckAt = Date.now();
  window.clearTimeout(retryHandle);
  const info = await lookUp();
  if (info) failures = 0;
  else if (failures < RETRY_FAILED_MS.length) retryHandle = window.setTimeout(() => void check(), RETRY_FAILED_MS[failures++]);
  const version = info?.new_version;
  if (!info?.available || !version || version === postponed || version === read(SKIP_KEY)) {
    pending = false;
    return;
  }
  const showWhenFree = () => {
    if (document.querySelector(BUSY) || document.body.classList.contains("compact-mode")) {
      window.setTimeout(showWhenFree, RETRY_BUSY_MS);
      return;
    }
    show(info, version);
  };
  showWhenFree();
}

function show(info: UpdateInfo, version: string) {
  const previousFocus = document.activeElement as HTMLElement | null;
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.style.zIndex = "2100";
  overlay.innerHTML = `
    <div class="confirm-dialog update-dialog" role="dialog" aria-modal="true" aria-labelledby="update-title">
      <div class="confirm-dialog__title" id="update-title"></div>
      <div class="confirm-dialog__body">
        <p class="update-dialog__text"></p>
        <p class="update-dialog__notes" hidden></p>
        <button type="button" class="update-dialog__link" data-act="page"></button>
      </div>
      <div class="update-dialog__progress" hidden><div class="update-dialog__bar"><span></span></div></div>
      <p class="update-dialog__status" role="status" hidden></p>
      <div class="confirm-dialog__actions">
        <button type="button" class="update-dialog__skip" data-act="skip"></button>
        <button type="button" class="btn-secondary" data-act="later"></button>
        <button type="button" class="btn-primary" data-act="go"></button>
      </div>
    </div>`;
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => overlay.querySelector<T>(sel)!;
  const go = $<HTMLButtonElement>('[data-act="go"]');
  const later = $<HTMLButtonElement>('[data-act="later"]');
  const skip = $<HTMLButtonElement>('[data-act="skip"]');
  const page = $<HTMLButtonElement>('[data-act="page"]');
  const status = $(".update-dialog__status");
  const progress = $(".update-dialog__progress");
  const bar = $(".update-dialog__bar span");

  const title = $(".confirm-dialog__title");
  title.textContent = t("update.title", { version });
  const bell = document.createElement("span");
  bell.className = "update-dialog__bell";
  bell.setAttribute("aria-hidden", "true");
  bell.innerHTML = icon("bell", 20);
  title.prepend(bell);
  // Repica dos veces al aparecer.
  window.setTimeout(() => playIcon(bell), 250);
  window.setTimeout(() => playIcon(bell), 2400);
  const command = !info.can_self_install && info.command ? createCommandBox(info.command) : null;
  const bodyKey = info.can_self_install ? "update.body" : command ? "update.bodyCommand" : "update.bodyManual";
  $(".update-dialog__text").textContent = t(bodyKey, { current: info.current_version });
  if (command) $(".update-dialog__text").after(command.el);
  if (info.notes) {
    const notes = $(".update-dialog__notes");
    notes.textContent = info.notes;
    notes.hidden = false;
  }
  page.textContent = t("update.page");
  skip.textContent = t("update.skip");
  later.textContent = t("update.later");
  go.textContent = t(info.can_self_install ? "update.now" : "update.download");
  go.hidden = !!command; // el botón de copiar va junto al comando

  let installing = false;
  const close = () => {
    overlay.remove();
    pending = false;
    previousFocus?.focus?.();
  };
  const postpone = () => {
    if (installing) return;
    postponed = version;
    postponedAt = Date.now();
    close();
  };
  const say = (text: string, isError = false) => {
    status.textContent = text;
    status.classList.toggle("is-error", isError);
    status.hidden = false;
  };

  const install = async () => {
    installing = true;
    go.disabled = true;
    later.hidden = true;
    skip.hidden = true;
    progress.hidden = false;
    bar.style.transform = "scaleX(0)";
    say(t("update.downloading", { percent: 0 }));
    const unlisten = await listen<{ downloaded: number; total: number | null }>("update-progress", ({ payload }) => {
      if (!payload.total) return;
      const done = Math.min(1, payload.downloaded / payload.total);
      bar.style.transform = `scaleX(${done})`;
      say(done < 1 ? t("update.downloading", { percent: Math.floor(done * 100) }) : t("update.installing"));
    });
    try {
      await api.updateInstall(); // si sale bien, la app se cierra y vuelve a abrir
      say(t("update.installing"));
    } catch (e) {
      installing = false;
      progress.hidden = true;
      go.disabled = false;
      go.textContent = t("update.retry");
      later.hidden = false;
      say(t("update.failed", { error: String(e) }), true);
    } finally {
      unlisten();
    }
  };

  go.addEventListener("click", () => {
    if (info.can_self_install) return void install();
    void openExternal(RELEASES_PAGE_URL);
    postpone();
  });
  later.addEventListener("click", postpone);
  skip.addEventListener("click", () => {
    write(SKIP_KEY, version);
    close();
  });
  page.addEventListener("click", () => void openExternal(RELEASES_PAGE_URL));
  overlay.addEventListener("click", (e) => e.target === overlay && postpone());
  overlay.addEventListener("keydown", (e) => {
    // Lo que se teclea aquí no debe llegar a los atajos del reproductor.
    e.stopPropagation();
    if (e.key === "Escape") return postpone();
    if (e.key !== "Tab") return;
    const items = [...overlay.querySelectorAll<HTMLButtonElement>("button")].filter((b) => !b.hidden && !b.disabled);
    if (!items.length) return;
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    e.preventDefault();
    items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
  });
  document.body.appendChild(overlay);
  (command ? command.el.querySelector("button")! : go).focus();
}

/** La ventana volvió a abrirse (bandeja o segundo arranque): vale como abrir la app. */
function onReopen() {
  const now = Date.now();
  if (now - lastCheckAt < REOPEN_MIN_GAP_MS) return;
  if (now - postponedAt >= LATER_QUIET_MS) postponed = null;
  failures = 0;
  window.setTimeout(() => void check(), 800);
}

export function startUpdateWatch() {
  window.setTimeout(() => void check(), FIRST_CHECK_MS);
  window.setInterval(() => void check(), EVERY_MS);
  void listen("main-shown", onReopen);
}
