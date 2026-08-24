import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { listen } from "@tauri-apps/api/event";
import { icon } from "../lib/icons";
import { getMiniPlayerConfig } from "../lib/mini-player-config";
import { applyMiniPlayerTheme, reapplyMainTheme, getCurrentTheme, getMiniPlayerSkinWmzPath } from "../lib/theme-engine";
import { api } from "../lib/invoke";
import { store } from "../lib/store";
import { getTitlebarConfig, type TitlebarExtraId } from "../lib/titlebar-config";

const NORMAL_SIZE = { width: 1280, height: 800 };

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

function compactSizeForConfig(): { width: number; height: number } {
  // Punto 3 (skins de verdad): si el skin activo del mini-reproductor trae
  // su propio layout real, la ventana toma EL TAMAÑO NATIVO del skin, no
  // la fórmula genérica de abajo (que es para cuando no hay skin, o el
  // skin es demasiado avanzado para interpretar su layout).
  const layout = getCurrentTheme()?.skin_layout;
  if (layout) return { width: layout.width, height: layout.height };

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
      <button class="titlebar__btn" id="tb-minimize" title="Minimizar">${icon("minus", 14)}</button>
      <button class="titlebar__btn" id="tb-maximize" title="Maximizar">${icon("square", 13)}</button>
      <button class="titlebar__btn titlebar__btn--close" id="tb-close" title="Cerrar">${icon("x", 14)}</button>
    </div>
  `;

  el.querySelector("#tb-settings")?.addEventListener("click", () => {
    void api.openSettingsWindow();
  });
  el.querySelector("#tb-cinema-shortcut")?.addEventListener("click", () => {
    window.dispatchEvent(new CustomEvent("sonora:open-cinema"));
  });

  const maximizeBtn = el.querySelector<HTMLButtonElement>("#tb-maximize")!;

  async function updateMaximizeIcon() {
    const isMax = await appWindow.isMaximized();
    maximizeBtn.innerHTML = icon(isMax ? "copy" : "square", 13);
    maximizeBtn.title = isMax ? "Restaurar" : "Maximizar";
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
      await appWindow.setAlwaysOnTop(pinned);
    } catch (err) {
      console.error("No se pudo fijar la ventana:", err);
      pinned = !pinned;
      pinBtn.classList.toggle("is-active", pinned);
    }
  });

  // Punto (séptima ronda): skins de WMP de VERDAD — en vez de imitarlas,
  // Sonora le pasa la posta al Windows Media Player legacy real (que el
  // usuario ya tiene instalado y donde estas skins andan de verdad, con
  // animación y sonido incluidos). `skin_wmz_path` lo guarda la
  // importación; solo lo tienen los temas de WMP. Si no hay cola armada
  // (nada para reproducir) o si WMP no está instalado, se sigue con el
  // modo compacto de siempre en vez de no hacer nada.
  //
  // Bug real (séptima ronda): esto ANTES llamaba a `applyMiniPlayerTheme()`
  // primero para poder mirar el tema — pero eso YA pinta los colores del
  // skin sobre la ventana normal de Sonora (por diseño, es lo mismo que
  // hace el modo compacto de toda la vida). Como esconder la ventana tarda
  // un toque (hay que armar la cola, avisarle a Rust), se veía un flash de
  // colores raros (verde para headspace) antes de desaparecer. Ahora se
  // "espía" el tema sin pintarlo (`getMiniPlayerSkinWmzPath`), y si hay que
  // ir al modo WMP real, la ventana se esconde YA MISMO, antes de tocar
  // ningún color.
  async function tryEnterLegacyWmpMode(): Promise<boolean> {
    const wmzPath = await getMiniPlayerSkinWmzPath();
    if (!wmzPath) return false;

    const s = store.get();
    const startIndex = Math.max(0, s.queueIndex);
    const tracks = s.queue.slice(startIndex).map((t) => t.path);
    if (tracks.length === 0) return false;

    await appWindow.hide();
    try {
      await api.enterLegacyWmpMode(tracks);
      return true;
    } catch (err) {
      console.error("Sonora: no se pudo pasarle el mando a Windows Media Player, se usa el modo compacto normal:", err);
      await appWindow.show();
      await appWindow.setFocus();
      return false;
    }
  }

  // Bug real (séptima ronda): al volver del modo WMP real, la ventana de
  // Sonora reaparecía con el tamaño que tuviera guardado de ANTES (podía
  // ser el del modo compacto de una sesión vieja) — nunca se le pedía
  // explícitamente volver al tamaño normal, porque el modo WMP real nunca
  // pasa por `enterCompactMode`/`exitCompactMode`. Rust avisa acá cuando
  // el usuario cierra WMP.
  void listen("legacy-wmp-closed", async () => {
    await appWindow.setResizable(true);
    await appWindow.setSize(new LogicalSize(NORMAL_SIZE.width, NORMAL_SIZE.height));
    await appWindow.show();
    await appWindow.unminimize();
    await appWindow.setFocus();
  });

  async function enterCompactMode() {
    // Punto J/3 (skins): decide primero si el skin es de WMP de verdad,
    // ANTES de tocar cualquier color o tamaño de ventana — si Sonora se va
    // a esconder entera, no tiene sentido primero pintarla con los colores
    // del skin ni agrandarla/fijarla como si fuera a quedar en modo
    // compacto.
    if (await tryEnterLegacyWmpMode()) return;

    // El skin propio del mini-reproductor (si hay uno, y no era de WMP
    // real) se aplica ANTES de medir el tamaño de la ventana — si trae su
    // propio layout real, el tamaño de la ventana depende de eso.
    await applyMiniPlayerTheme();
    inCompactMode = true;
    document.body.classList.add("compact-mode");
    const size = compactSizeForConfig();
    await appWindow.setSize(new LogicalSize(size.width, size.height));
    await appWindow.setAlwaysOnTop(true);
    await appWindow.setResizable(false);
  }

  async function exitCompactMode() {
    inCompactMode = false;
    document.body.classList.remove("compact-mode");
    await appWindow.setResizable(true);
    await appWindow.setSize(new LogicalSize(NORMAL_SIZE.width, NORMAL_SIZE.height));
    if (!pinned) await appWindow.setAlwaysOnTop(false);
    // Deshace el skin propio del mini-reproductor, si se había aplicado.
    await reapplyMainTheme();
  }

  // Punto 3: si el skin del mini-reproductor se cambia MIENTRAS ya se está
  // en modo compacto (desde Configuración, en la otra ventana), el tamaño
  // de la ventana tiene que seguir al nuevo skin — reusa el mismo evento
  // que ya dispara el repintado de botones/fondo en player-bar.ts.
  window.addEventListener("sonora:theme-applied", () => {
    if (!inCompactMode) return;
    const size = compactSizeForConfig();
    void appWindow.setSize(new LogicalSize(size.width, size.height));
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
    else void appWindow.close();
  });

  return el;
}
