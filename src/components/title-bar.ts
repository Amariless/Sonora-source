import { appliedZoom } from "../lib/ui-scale-apply";
import { playCloseAnimation } from "../lib/close-animation";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { icon } from "../lib/icons";
import { getMiniPlayerConfig } from "../lib/mini-player-config";
import { activeThemeHasSkin } from "../lib/theme-engine";
import { mountMiniPlayer, type MiniPlayer } from "./mini-player";
import { api } from "../lib/invoke";
import { getTitlebarConfig, type TitlebarExtraId } from "../lib/titlebar-config";
import { scaledNormalSize } from "../lib/ui-scale-config";

// Punto 1 (segunda ronda): el tamaño del mini-reproductor se calcula según
// qué campos están activos — la portada ahora ocupa casi todo el ancho de
// la ventana (cuadrada), así que hace falta bastante más alto que antes
// para que los controles y la barra de progreso no queden recortados
// fuera de la ventana (que es de tamaño fijo, no se puede redimensionar
// en este modo). Son estimaciones de las medidas reales en CSS — por eso
// `.player-bar` en modo compacto también tiene overflow-y:auto de respaldo.
const COMPACT_WIDTH = 300;
const PLAYER_BAR_PADDING = 28; // 14px arriba+abajo (y a los costados, parejo)
const TITLEBAR_H = 34;
const ROW_GAP = 10; // gap entre now-playing-mini y el bloque de transporte
const NOW_PLAYING_GAP = 8; // gap entre portada y texto
const TRANSPORT_H = 76; // botones + fila de tiempo/progreso
const MIN_HEIGHT = 160;
// El mínimo de la ventana normal (el mismo de tauri.conf.json): en modo mini hay que quitarlo, o la
// ventana no puede achicarse.
// El mínimo normal, recortado a la pantalla (en un portátil de 1366x768 el de 1040x700 no deja ver la barra de título entera).
const NORMAL_MIN = {
  width: Math.min(1040, Math.max(640, window.screen.availWidth - 24)),
  height: Math.min(700, Math.max(480, window.screen.availHeight - 24)),
};

function compactSizeForConfig(): { width: number; height: number } {
  const cfg = getMiniPlayerConfig();
  const coverSide = COMPACT_WIDTH - PLAYER_BAR_PADDING;

  let textH = 0;
  if (cfg.showTitle) textH += 22;
  if (cfg.showArtist) textH += 18;
  if (cfg.showExtra) textH += 16;
  if (cfg.showAlbum) textH += 16;

  let nowPlayingH = cfg.showCover ? coverSide : 0;
  if (cfg.showCover && textH > 0) nowPlayingH += NOW_PLAYING_GAP;
  nowPlayingH += textH;

  const height = TITLEBAR_H + PLAYER_BAR_PADDING + nowPlayingH + ROW_GAP + TRANSPORT_H;
  return { width: COMPACT_WIDTH, height: Math.max(height, MIN_HEIGHT) };
}

// Punto 103: HTML de cada botón opcional de la barra de título — separado
// del template principal para poder armar solo los que estén activos en
// getTitlebarConfig().visible.
const TITLEBAR_EXTRA_HTML: Record<TitlebarExtraId, string> = {
  pin: `<button class="titlebar__btn titlebar__btn--pin" id="tb-pin" title="Mantener siempre visible">${icon("pin", 14)}</button>`,
  settings: `<button class="titlebar__btn" id="tb-settings" title="Configuración">${icon("settings", 14)}</button>`,
  cinema: `<button class="titlebar__btn" id="tb-cinema-shortcut" title="Modo cine">${icon("maximize", 14)}</button>`,
};

export function createTitleBar(): HTMLElement {
  const appWindow = getCurrentWindow();
  const { visible: titlebarExtras } = getTitlebarConfig();
  const extrasHtml = titlebarExtras.map((id) => TITLEBAR_EXTRA_HTML[id]).join("");
  const el = document.createElement("div");
  el.className = "titlebar";
  el.innerHTML = `
    <div class="titlebar__brand" data-tauri-drag-region>Sonora<span>.</span></div>
    <div class="titlebar__spacer" data-tauri-drag-region></div>
    <div class="titlebar__controls">
      ${extrasHtml}
      <button class="titlebar__btn" id="tb-minimize" data-no-anim title="Minimizar" aria-label="Minimizar">${icon("minus", 16)}</button>
      <button class="titlebar__btn" id="tb-maximize" data-no-anim title="Maximizar" aria-label="Maximizar">${icon("square", 14)}</button>
      <button class="titlebar__btn titlebar__btn--close" id="tb-close" data-no-anim title="Cerrar" aria-label="Cerrar">${icon("x", 16)}</button>
    </div>
  `;

  el.querySelector("#tb-settings")?.addEventListener("click", () => {
    void api.openSettingsWindow();
  });
  el.querySelector("#tb-cinema-shortcut")?.addEventListener("pointerenter", () => window.dispatchEvent(new CustomEvent("sonora:prewarm-cinema")));
  el.querySelector("#tb-cinema-shortcut")?.addEventListener("click", () => {
    window.dispatchEvent(new CustomEvent("sonora:open-cinema"));
  });

  const maximizeBtn = el.querySelector<HTMLButtonElement>("#tb-maximize")!;

  async function updateMaximizeIcon() {
    const isMax = await appWindow.isMaximized();
    maximizeBtn.innerHTML = icon(isMax ? "copy" : "square", 14);
    // Restaurar usa el dibujo de «copiar»: su animación no tiene sentido en un botón de ventana.
    maximizeBtn.toggleAttribute("data-no-anim", isMax);
    maximizeBtn.title = isMax ? "Restaurar" : "Maximizar";
    maximizeBtn.setAttribute("aria-label", maximizeBtn.title);
  }
  updateMaximizeIcon();
  appWindow.onResized(() => updateMaximizeIcon());

  const pinBtn = el.querySelector<HTMLButtonElement>("#tb-pin");
  let pinned = false;
  let inCompactMode = false;

  pinBtn?.addEventListener("click", async () => {
    pinned = !pinned;
    pinBtn.classList.toggle("is-active", pinned);
    try {
      // Por Rust: en Wayland `setAlwaysOnTop` de Tauri no hace nada.
      await api.arrangeWindow("keep", pinned, window.innerWidth * appliedZoom(), window.innerHeight * appliedZoom());
    } catch (err) {
      console.error("No se pudo fijar la ventana:", err);
      pinned = !pinned;
      pinBtn.classList.toggle("is-active", pinned);
    }
  });

  // El mini reproductor propio; `null` con un skin de Winamp, que usa la barra de reproducción encogida.
  let mini: MiniPlayer | null = null;
  let wasMaximized = false;

  function miniSize(): { width: number; height: number } {
    const size = mini ? mini.size() : compactSizeForConfig();
    return { width: size.width * appliedZoom(), height: size.height * appliedZoom() };
  }

  async function fitCompactWindow() {
    if (!inCompactMode) return;
    const { width, height } = miniSize();
    const { corner, onTop } = getMiniPlayerConfig();
    // Se fija el tamaño con mínimo = máximo en vez de "no redimensionable": en Linux, una ventana no
    // redimensionable no baja de 200 px de alto y el diseño "Tira" quedaba con una franja vacía debajo.
    const size = new LogicalSize(width, height);
    if (mini) {
      await appWindow.setMinSize(null);
      await appWindow.setMaxSize(null);
    }
    await appWindow.setSize(size);
    if (mini) {
      await appWindow.setMinSize(size);
      await appWindow.setMaxSize(size);
    }
    await api.arrangeWindow(corner === "free" ? "keep" : corner, onTop, width, height).catch((err) => console.error(err));
  }

  async function enterCompactMode() {
    const skinned = await activeThemeHasSkin().catch(() => false);
    inCompactMode = true;
    wasMaximized = await appWindow.isMaximized();
    if (wasMaximized) await appWindow.unmaximize();
    await appWindow.setMinSize(null);
    document.body.classList.add("compact-mode");
    if (!skinned) {
      document.body.classList.add("mini-on");
      mini = mountMiniPlayer(() => void fitCompactWindow());
    }
    window.dispatchEvent(new CustomEvent("sonora:compact-mode-changed"));
    // El mini reproductor de una skin de Winamp conserva el bloqueo de siempre.
    if (!mini) await appWindow.setResizable(false);
    await fitCompactWindow();
  }

  async function exitCompactMode() {
    inCompactMode = false;
    mini?.destroy();
    mini = null;
    document.body.classList.remove("compact-mode", "mini-on");
    window.dispatchEvent(new CustomEvent("sonora:compact-mode-changed"));
    await appWindow.setResizable(true);
    await appWindow.setMaxSize(null);
    // Punto (escala de interfaz): el tamaño "normal" ahora depende de la
    // escala activa (ver ui-scale-config.ts) — volver siempre a 1280x800
    // fijo deshacía la escala elegida cada vez que se salía del modo
    // compacto.
    const normalSize = scaledNormalSize();
    await appWindow.setSize(new LogicalSize(normalSize.width, normalSize.height));
    await appWindow.setMinSize(new LogicalSize(NORMAL_MIN.width, NORMAL_MIN.height));
    // Si el mini estaba en una esquina, la ventana grande se saldría de la pantalla: vuelve al centro.
    await api.arrangeWindow("center", pinned, normalSize.width, normalSize.height).catch((err) => console.error(err));
    if (wasMaximized) await appWindow.maximize();
  }

  // Con un skin, cambiar de tema o de opciones mientras está el mini cambia el tamaño que necesita.
  window.addEventListener("sonora:theme-applied", () => {
    if (inCompactMode && !mini) void fitCompactWindow();
  });
  // "Probarlo ahora" (Configuración → Mini reproductor).
  window.addEventListener("sonora:request-compact-mode", () => {
    if (!inCompactMode) void enterCompactMode();
  });

  // Punto 3: el botón "cerrar" dibujado POR EL SKIN (no el de la barra de
  // título de Sonora, que en modo skin queda oculto) sale del modo
  // compacto — ver player-bar.ts, que dispara esto al hacer clic ahí.
  window.addEventListener("sonora:request-exit-compact-mode", () => {
    if (inCompactMode) void exitCompactMode();
  });

  // Punto 101: atajo de teclado configurable para minimizar a
  // mini-reproductor — mismo criterio que el botón de minimizar (solo si
  // la config está prendida), pero alternando en vez de solo entrar.
  window.addEventListener("sonora:request-toggle-compact-mode", () => {
    if (inCompactMode) {
      void exitCompactMode();
    } else if (localStorage.getItem("sonora:minimizeToMini") === "true") {
      void enterCompactMode();
    }
  });

  // Salida de emergencia: en modo skin, la barra de título de Sonora (con
  // su botón de cerrar/restaurar de siempre) queda oculta a propósito —
  // si el skin en cuestión no tiene un botón de "cerrar" que el parser
  // haya reconocido, Escape es la única forma de volver a la ventana
  // normal sin quedar atrapado en el mini-reproductor.
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && inCompactMode) void exitCompactMode();
  });

  el.querySelector("#tb-minimize")!.addEventListener("click", async () => {
    const miniEnabled = localStorage.getItem("sonora:minimizeToMini") === "true";
    if (miniEnabled && !inCompactMode) {
      await enterCompactMode();
    } else {
      await appWindow.minimize();
    }
  });
  el.querySelector("#tb-maximize")!.addEventListener("click", async () => {
    if (inCompactMode) {
      await exitCompactMode();
    } else {
      await appWindow.toggleMaximize();
    }
    updateMaximizeIcon();
  });
  el.querySelector("#tb-close")!.addEventListener("click", () => {
    // Punto 2 (tercera ronda): cerrar mientras se está en el
    // mini-reproductor volvía a cerrar la app ENTERA — la X de la barra de
    // título normal de Sonora (visible en el modo compacto sin skin) debe
    // volver al reproductor grande, no salir de la aplicación.
    if (inCompactMode) void exitCompactMode();
    else
      void (async () => {
        const restore = await playCloseAnimation();
        await appWindow.close();
        // Si la ventana solo se escondió en la bandeja, la interfaz vuelve a su lugar.
        window.setTimeout(restore, 400);
      })();
  });

  return el;
}
