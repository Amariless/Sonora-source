// Configuración → Apariencia → Mini reproductor: qué skin lleva el mini reproductor. Las vistas previas salen de
// los gráficos de cada skin (las arma Rust). Elegir una no cambia el tema de la app.
import { open } from "@tauri-apps/plugin-dialog";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import { api, type Theme, type TrackRow } from "../lib/invoke";
import { icon } from "../lib/icons";
import { escapeHtml } from "../lib/escape-html";
import { tr } from "../lib/i18n";
import { getMiniPlayerConfig } from "../lib/mini-player-config";
import { miniMarkup, miniWidth } from "./mini-player";
import { coverThumbSrc } from "../lib/cover-src";
import { getMiniSkin, installedSkins, MINI_SKIN_CHANGED, MINI_SKIN_KEY, removeSkin, setMiniSkin, SKIN_MUSEUM_URL, WMP_ARCHIVE_URL } from "../lib/mini-skin";
import { importSkin, THEMES_IMPORTED } from "../lib/skin-import";
import { confirmDestructiveAction } from "./confirm-dialog";
import { openSkinExplorer } from "./skin-explorer";

/** Las .wmz, solo en Linux por ahora (ver themes/mod.rs). */
const WMZ = /linux/i.test(navigator.userAgent);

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
  // El 3 descarta las anteriores, que guardaban los márgenes vacíos y salían descentradas.
  const key = `sonora:wmzPreview3:${id}`;
  localStorage.removeItem(`sonora:wmzPreview:${id}`);
  localStorage.removeItem(`sonora:wmzPreview2:${id}`);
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
  WmpWmz: "Skin de Windows Media Player",
} as const;

/** La muestra del mini de Sonora: el de verdad, encogido hasta caber, con una canción de la biblioteca. */
function drawSonoraPreview(box: HTMLElement, track: TrackRow | null) {
  const cfg = getMiniPlayerConfig();
  const mini = document.createElement("div");
  mini.className = `mini mini--preview mini--${cfg.layout} mini--${cfg.align}`;
  mini.inert = true;
  mini.style.width = `${miniWidth(cfg)}px`;
  mini.innerHTML = miniMarkup(cfg);
  const set = (sel: string, text: string) => {
    const node = mini.querySelector(sel);
    if (node) node.textContent = text;
  };
  set(".mini__title", track?.title ?? tr("Nada sonando"));
  set(".mini__artist", track?.artist ?? "");
  set(".mini__album", track?.album ?? "");
  set(".mini__lyric", "♪");
  set(".mini__time--now", "1:12");
  const total = Math.round(track?.duration_secs ?? 180);
  set(".mini__time--total", `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`);
  mini.querySelector<HTMLElement>(".mini__seek-fill")?.style.setProperty("width", "40%");
  const img = mini.querySelector<HTMLImageElement>(".mini__art img");
  if (img && track?.cover_cache_path) {
    img.src = coverThumbSrc(track, 320);
    img.parentElement!.classList.add("has-cover");
  }
  box.replaceChildren(mini);
  // La pestaña puede estar escondida: se ajusta cuando la caja tiene tamaño.
  const fit = new ResizeObserver(() => {
    if (!mini.isConnected) return fit.disconnect();
    if (!box.clientWidth || !mini.offsetHeight) return;
    const k = Math.min(1, (box.clientWidth - 12) / mini.offsetWidth, (box.clientHeight - 12) / mini.offsetHeight);
    mini.style.transform = `translate(-50%, -50%) scale(${k})`;
  });
  fit.observe(box);
  fit.observe(mini);
}

/** Una canción de la biblioteca con portada, para la muestra. */
async function sampleTrack(): Promise<TrackRow | null> {
  const tracks = await api.listTracks("", 300).catch(() => [] as TrackRow[]);
  return tracks.find((t) => t.cover_cache_path && t.title && t.artist) ?? tracks[0] ?? null;
}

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
        Elegir una skin no cambia el tema de la app. El clic derecho sobre el mini reproductor abre un menú, donde también puedes cambiar de skin.
      </div>
      <div class="theme-grid-section skin-section is-collapsed">
        <div class="theme-grid-section__clip">
          <div class="grid-cards skin-grid"></div>
          <div class="theme-grid-section__fade"></div>
        </div>
        <button type="button" class="btn-secondary theme-grid-section__toggle" hidden>Mostrar todas las skins</button>
      </div>
      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:14px;">
        <button type="button" class="btn-primary" data-act="explore">${icon("search", 15)} Explorar skins</button>
        <button type="button" class="btn-secondary" data-act="import">${icon("upload", 15)} ${WMZ ? "Importar skin (.wsz, .wal o .wmz)" : "Importar skin (.wsz o .wal)"}</button>
        <button type="button" class="btn-secondary" data-act="museum">Buscar skins en Winamp Skin Museum</button>
        ${WMZ ? `<button type="button" class="btn-secondary" data-act="wmp">Buscar skins de Windows Media Player</button>` : ""}
      </div>
      <div class="settings-desc" style="margin-top:14px;">
        Las skins de Windows Media Player (.wmz) no reproducen vídeo (en su lugar va la portada), no graban ni leen discos, no abren páginas web y sus zonas transparentes no dejan pasar los clics.
      </div>
    </div>`;
  const grid = host.querySelector<HTMLDivElement>(".skin-grid")!;

  // Contraída como la de temas: poco más de una fila. El botón solo aparece si hay algo que quede fuera.
  const section = host.querySelector<HTMLElement>(".skin-section")!;
  const toggle = section.querySelector<HTMLButtonElement>(".theme-grid-section__toggle")!;
  toggle.addEventListener("click", () => {
    const collapsed = section.classList.toggle("is-collapsed");
    toggle.textContent = collapsed ? "Mostrar todas las skins" : "Mostrar menos";
  });
  const overflow = new ResizeObserver(() => {
    if (!grid.isConnected) return overflow.disconnect();
    if (!grid.offsetHeight) return;
    const fits = grid.offsetTop + grid.offsetHeight <= 380; // el alto contraído (global.css)
    toggle.hidden = fits;
    section.classList.toggle("is-short", fits);
  });
  overflow.observe(grid);

  let sample: TrackRow | null = null;
  const paintSonora = () => {
    const box = grid.querySelector<HTMLElement>('[data-skin=""] .skin-card__preview');
    if (box) drawSonoraPreview(box, sample);
  };
  void sampleTrack().then((track) => {
    sample = track;
    paintSonora();
  });

  function paint() {
    const skins = installedSkins();
    grid.innerHTML = [
      card(
        null,
        "Sonora",
        "Usa el tema de la app",
        null,
        `<div class="skin-card__preview"></div>`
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
    paintSonora();
    // La vista previa de cada skin se dibuja cuando su tarjeta queda a la vista, no antes.
    const seen = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        seen.unobserve(target);
        show(target as HTMLElement);
      }
    });
    function show(el: HTMLElement) {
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
    }
    grid.querySelectorAll(".skin-card").forEach((el) => seen.observe(el));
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
    removeSkin(id);
    repaint();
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
  host.querySelector('[data-act="explore"]')!.addEventListener("click", () => openSkinExplorer());
  host.querySelector('[data-act="museum"]')!.addEventListener("click", () => void openExternal(SKIN_MUSEUM_URL));
  host.querySelector('[data-act="wmp"]')?.addEventListener("click", () => void openExternal(WMP_ARCHIVE_URL));

  // Cambiar el diseño o lo que se ve solo toca su muestra: repintar los ajustes perdería el foco.
  const onMiniConfig = () => {
    if (!host.isConnected) return window.removeEventListener("sonora:mini-player-config-changed", onMiniConfig);
    paintSonora();
  };
  window.addEventListener("sonora:mini-player-config-changed", onMiniConfig);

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
