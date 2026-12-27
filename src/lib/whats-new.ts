import { getVersion } from "@tauri-apps/api/app";
import { t } from "./i18n";

// "Novedades": un aviso corto la primera vez que se abre una versión nueva.
//
// - Recuerda la última versión vista (`sonora:lastSeenVersion`).
// - La primera vez que corre (instalación nueva, o la primera build que trae
//   esto) solo anota la versión, sin mostrar nada.
// - Solo muestra algo si la versión instalada tiene novedades escritas en
//   `NOTES`; las claves de texto están en `src/locales/*.json` (`whatsnew.*`).
//
// Para probarlo: `localStorage["sonora:lastSeenVersion"] = "0.0.1"`, `localStorage["sonora:debugVersion"] = "0.1.1"` y reabrir.

const KEY = "sonora:lastSeenVersion";

/** Novedades por versión: claves de texto (una por renglón). Agregar la versión nueva al sacar cada release. */
const NOTES: Record<string, string[]> = {
  "1.5.1": ["whatsnew.v151.drag", "whatsnew.v151.viz"],
  "1.5.0": ["whatsnew.v150.explore", "whatsnew.v150.themes", "whatsnew.v150.console", "whatsnew.v150.mini", "whatsnew.v150.wmz", "whatsnew.v150.fixes"],
  "1.4.1": ["whatsnew.v141.shift"],
  "1.4.0": ["whatsnew.v140.mini", "whatsnew.v140.start", "whatsnew.v140.skins", "whatsnew.v140.viz", "whatsnew.v140.console"],
  "1.3.0": ["whatsnew.v130.windows", "whatsnew.v130.welcome", "whatsnew.v130.duplicate", "whatsnew.v130.console"],
  "1.2.1": ["whatsnew.v121.moves", "whatsnew.v121.again"],
  "1.2.0": ["whatsnew.v120.mini", "whatsnew.v120.wmz", "whatsnew.v120.repeat", "whatsnew.v120.console", "whatsnew.v120.keys", "whatsnew.v120.screen"],
  "1.0.1": ["whatsnew.v101.drop", "whatsnew.v101.console", "whatsnew.v101.safety"],
  "1.0.0": [
    "whatsnew.v100.console",
    "whatsnew.v100.winamp",
    "whatsnew.v100.cristal",
    "whatsnew.v100.selector",
    "whatsnew.v100.install",
    "whatsnew.v100.fixes",
  ],
  "0.3.0": ["whatsnew.v030.system", "whatsnew.v030.scan", "whatsnew.v030.light", "whatsnew.v030.library", "whatsnew.v030.fixes"],
  "0.2.0": [
    "whatsnew.v020.icons",
    "whatsnew.v020.favorites",
    "whatsnew.v020.mini",
    "whatsnew.v020.cinema",
    "whatsnew.v020.viz",
    "whatsnew.v020.bar",
    "whatsnew.v020.playback",
    "whatsnew.v020.lists",
    "whatsnew.v020.settings",
    "whatsnew.v020.sharing",
  ],
  "0.1.4": [
    "whatsnew.v014.update",
    "whatsnew.v014.linux",
    "whatsnew.v014.cinema",
    "whatsnew.v014.colors",
    "whatsnew.v014.bar",
    "whatsnew.v014.fixes",
  ],
  "0.1.3": ["whatsnew.v013.untagged", "whatsnew.v013.resume", "whatsnew.v013.window", "whatsnew.v013.scrollbar"],
  "0.1.2": ["whatsnew.v012.updates", "whatsnew.v012.cinema", "whatsnew.v012.windows", "whatsnew.v012.theme", "whatsnew.v012.empty"],
  "0.1.1": [
    "whatsnew.v011.welcome",
    "whatsnew.v011.unwrapped",
    "whatsnew.v011.lyrics",
    "whatsnew.v011.look",
    "whatsnew.v011.devices",
    "whatsnew.v011.languages",
    "whatsnew.v011.stability",
    "whatsnew.v011.external",
  ],
};

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
function read2(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(v: string) {
  try {
    localStorage.setItem(KEY, v);
  } catch {
    /* sin almacenamiento: el aviso puede repetirse, no pasa nada grave */
  }
}

function show(version: string, keys: string[]): Promise<void> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.style.zIndex = "2100";
    overlay.innerHTML = `
      <div class="confirm-dialog" role="dialog" aria-modal="true">
        <div class="confirm-dialog__title"></div>
        <ul class="confirm-dialog__body whats-new__list"></ul>
        <div class="confirm-dialog__actions"><button class="btn-secondary" id="whats-new-ok" style="background:var(--color-accent); color:var(--color-bg);"></button></div>
      </div>`;
    overlay.querySelector(".confirm-dialog__title")!.textContent = t("whatsnew.title", { version });
    const list = overlay.querySelector(".whats-new__list")!;
    for (const k of keys) {
      const li = document.createElement("li");
      li.textContent = t(k);
      list.appendChild(li);
    }
    const ok = overlay.querySelector<HTMLButtonElement>("#whats-new-ok")!;
    ok.textContent = t("whatsnew.ok");
    const close = () => {
      overlay.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter") {
        e.stopImmediatePropagation();
        close();
      }
    };
    document.addEventListener("keydown", onKey, true);
    overlay.addEventListener("click", (e) => e.target === overlay && close());
    ok.addEventListener("click", close);
    document.body.appendChild(overlay);
    ok.focus();
  });
}

export async function maybeShowWhatsNew(): Promise<void> {
  let version: string;
  try {
    version = read2("sonora:debugVersion") ?? (await getVersion());
  } catch {
    return;
  }
  const seen = read();
  if (seen === version) return;
  // Espera a la ventana grande y libre: sobre el mini o la consola taparía todo.
  if (seen !== null && (document.body.classList.contains("compact-mode") || document.querySelector(".welcome, .cinema, .uw, .console"))) {
    window.setTimeout(() => void maybeShowWhatsNew(), 3000);
    return;
  }
  write(version);
  if (seen === null) return; // primera vez: solo se anota
  const keys = NOTES[version];
  if (!keys?.length) return;
  await show(version, keys);
}
