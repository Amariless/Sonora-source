// Configuración → Apariencia → Mini reproductor: qué skin lleva el mini reproductor. Las vistas previas salen de
// los gráficos de cada skin (las arma Rust). Elegir una no cambia el tema de la app.
import { open } from "@tauri-apps/plugin-dialog";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import { api, type Theme } from "../lib/invoke";
import { icon } from "../lib/icons";
import { escapeHtml } from "../lib/escape-html";
import { tr } from "../lib/i18n";
import { getMiniPlayerConfig } from "../lib/mini-player-config";
import { getMiniSkin, importedThemes, installedSkins, MINI_SKIN_CHANGED, MINI_SKIN_KEY, setMiniSkin } from "../lib/mini-skin";
import { importSkin, THEMES_IMPORTED } from "../lib/skin-import";
import { confirmDestructiveAction } from "./confirm-dialog";

/** Las .wmz, solo en Linux por ahora (ver themes/mod.rs). */
const WMZ = /linux/i.test(navigator.userAgent);
const SKIN_MUSEUM_URL = "https://skins.webamp.org/";

const previews = new Map<string, Promise<string | null>>();

/** La imagen de una skin como dirección `blob:`; `null` si la skin no deja sacar ninguna. */
function previewUrl(theme: Theme): Promise<string | null> {
  const path = theme.assets[0].image_path;
  let url = previews.get(path);
  if (!url && theme.source === "WmpWmz") {
    url = wmzPreview(theme.id, path);
    previews.set(path, url);
  }
  if (!url) {
    url = api.skinPreview(path).then(
      (bytes) => URL.createObjectURL(new Blob([bytes], { type: "image/png" })),
      (err) => {
        console.error("No se pudo dibujar la vista previa de la skin:", err);
        return null;
      }
    );
    previews.set(path, url);
  }
  return url;
}

/** Las .wmz se ven como abren de verdad: las dibuja su motor una vez y la imagen se guarda. */
async function wmzPreview(id: string, path: string): Promise<string | null> {
  const key = `sonora:wmzPreview:${id}`;
  const stored = localStorage.getItem(key);
  if (stored) return stored;
  try {
    const [{ snapshotWmz }, bytes] = await Promise.all([import("./wmz-player"), api.wmzSkinBytes(path)]);
    const url = await snapshotWmz(id, new Blob([bytes]));
    if (url.length < 400_000) localStorage.setItem(key, url);
    return url;
  } catch (err) {
    console.error("No se pudo dibujar la vista previa de la skin:", err);
    return null;
  }
}

const SKIN_KIND = {
  WinampWsz: "Skin clásica de Winamp",
  WinampWal: "Skin moderna de Winamp (experimental)",
  WmpWmz: "Skin de Windows Media Player (experimental)",
} as const;

function card(id: string | null, name: string, kind: string, note: string | null, preview: string): string {
  const chosen = (getMiniSkin()?.id ?? null) === id;
  return `
    <div class="panel theme-card skin-card${chosen ? " is-active" : ""}" role="button" tabindex="0" aria-pressed="${chosen}" data-skin="${escapeHtml(id ?? "")}">
      ${preview}
      ${chosen ? `<div class="theme-card__active-badge" title="En uso">${icon("check", 13)}</div>` : ""}
      <div class="theme-card__meta">
        <div class="theme-card__meta-text">
          <div style="font-weight:600;"${id ? " data-no-i18n" : ""}>${escapeHtml(name)}</div>
          <div class="theme-card__cost">${kind}</div>
        </div>
        ${note ? `<div class="theme-card__cost">${note}</div>` : ""}
        ${
          id
            ? `<div class="theme-card__actions"><button type="button" class="ctx-menu__item" data-delete style="padding:6px 10px; color:var(--color-danger);" title="Eliminar esta skin">${icon("trash2", 15)} Eliminar</button></div>`
            : ""
        }
      </div>
    </div>`;
}

export function renderMiniSkinPicker(host: HTMLElement, onChange: () => void) {
  host.innerHTML = `
    <div class="panel" style="margin-bottom:16px;">
      <h2 style="margin-bottom:4px;">Skin del mini reproductor</h2>
      <div class="settings-desc">
        Elegir una skin no cambia el tema de la app. Con skins instaladas, el clic derecho sobre el mini reproductor pasa a la siguiente.
      </div>
      <div class="grid-cards skin-grid"></div>
      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:14px;">
        <button type="button" class="btn-secondary" data-act="import">${icon("upload", 15)} ${WMZ ? "Importar skin (.wsz, .wal o .wmz)" : "Importar skin (.wsz o .wal)"}</button>
        <button type="button" class="btn-secondary" data-act="museum">Buscar skins en Winamp Skin Museum</button>
      </div>
      <div class="settings-desc" style="margin-top:14px;">
        Las skins de Windows Media Player (.wmz) son experimentales: muchas funcionan solo a medias. Todavía no tienen vídeo, vistas secundarias (ventanas de ecualizador o de lista aparte), listas desplegables, preajustes del ecualizador, Milkdrop, aleatorio ni repetir, y sus zonas transparentes no dejan pasar los clics.
      </div>
    </div>`;
  const grid = host.querySelector<HTMLDivElement>(".skin-grid")!;

  function paint() {
    const skins = installedSkins();
    const layout = getMiniPlayerConfig().layout;
    grid.innerHTML = [
      card(
        null,
        "Sonora",
        "Usa el tema de la app",
        null,
        `<div class="skin-card__preview"><span class="mini-thumb mini-thumb--${layout}"><i></i><b></b></span></div>`
      ),
      ...skins.map((skin) =>
        card(
          skin.id,
          skin.name,
          SKIN_KIND[skin.source as keyof typeof SKIN_KIND],
          // Medido el 24-dic-2026 frente al mini propio (12 % de un núcleo): clásica 19-20 %, no se avisa; moderna
          // 34 % y unos 260 MB más.
          skin.source === "WinampWal"
            ? "Consume bastante más: unas 3 veces más procesador al sonar que el mini de Sonora y unos 250 MB más de memoria."
            : null,
          `<div class="skin-card__preview"></div>`
        )
      ),
    ].join("");
    grid.querySelectorAll<HTMLElement>(".skin-card").forEach((el) => {
      const skin = skins.find((s) => s.id === el.dataset.skin);
      if (!skin) return;
      void previewUrl(skin).then((url) => {
        const box = el.querySelector(".skin-card__preview")!;
        if (!url) {
          box.innerHTML = icon("pictureInPicture2", 28);
          return;
        }
        const img = document.createElement("img");
        img.src = url;
        img.alt = "";
        img.draggable = false;
        if (skin.source === "WinampWsz") img.className = "is-pixel";
        box.replaceChildren(img);
      });
    });
  }

  function choose(el: HTMLElement) {
    setMiniSkin(el.dataset.skin || null);
  }

  async function remove(id: string) {
    const skin = installedSkins().find((s) => s.id === id);
    if (!skin) return;
    const ok = await confirmDestructiveAction(
      "¿Eliminar esta skin?",
      `Se borra <strong>${escapeHtml(skin.name)}</strong> de la lista de skins importadas.`
    );
    if (!ok) return;
    localStorage.setItem("sonora:importedThemes", JSON.stringify(importedThemes().filter((t) => t.id !== id)));
    if (localStorage.getItem(MINI_SKIN_KEY) === id) setMiniSkin(null);
    else repaint();
  }

  grid.addEventListener("click", (e) => {
    const el = (e.target as Element).closest<HTMLElement>(".skin-card");
    if (!el) return;
    if ((e.target as Element).closest("[data-delete]")) void remove(el.dataset.skin!);
    else choose(el);
  });
  grid.addEventListener("keydown", (e) => {
    const el = e.target as HTMLElement;
    if (!el.classList.contains("skin-card") || (e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    choose(el);
    grid.querySelector<HTMLElement>(`[data-skin="${CSS.escape(el.dataset.skin ?? "")}"]`)?.focus();
  });

  host.querySelector('[data-act="import"]')!.addEventListener("click", async () => {
    try {
      const selected = await open({ multiple: false, filters: [{ name: "Skins", extensions: ["wsz", "wal", ...(WMZ ? ["wmz"] : [])] }] });
      if (!selected) return;
      // Importada desde aquí, queda puesta en el mini reproductor (el tema de la app no se toca).
      const skin = await importSkin(selected as string);
      if (skin) setMiniSkin(skin.id);
    } catch (err) {
      console.error("Error importando el skin:", err);
      alert(tr(`No se pudo importar el skin: ${err}`));
    }
  });
  host.querySelector('[data-act="museum"]')!.addEventListener("click", () => void openExternal(SKIN_MUSEUM_URL));

  function repaint() {
    paint();
    onChange();
  }

  // Una skin puede llegar soltándola en cualquier ventana, o cambiarse con el clic derecho del mini.
  const listener = (e: Event) => {
    if (!host.isConnected) {
      [THEMES_IMPORTED, MINI_SKIN_CHANGED, "storage"].forEach((type) => window.removeEventListener(type, listener));
      return;
    }
    if (e instanceof StorageEvent && e.key !== MINI_SKIN_KEY && e.key !== "sonora:importedThemes") return;
    // Importar otra vez la misma skin cambia sus dibujos.
    if (e.type === THEMES_IMPORTED) previews.clear();
    repaint();
  };
  [THEMES_IMPORTED, MINI_SKIN_CHANGED, "storage"].forEach((type) => window.addEventListener(type, listener));

  paint();
}
