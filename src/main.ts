import { appliedZoom, syncBootZoom, transitionUiScale } from "./lib/ui-scale-apply";
import { FAVORITES_STARS_KEY } from "./lib/favorites";
import { openUnwrapped } from "./components/unwrapped";
import { initI18n, onLanguageChange, tr } from "./lib/i18n";
import { maybeShowUnwrappedInvite } from "./lib/unwrapped-invite";
import { maybeShowWhatsNew } from "./lib/whats-new";
import { startUpdateWatch } from "./lib/update-prompt";
import { installErrorReporter } from "./lib/error-reporter";
import { api, type TrackRow } from "./lib/invoke";
import { getShareLyricsChoice } from "./lib/lyrics-online-config";
import { escapeHtml } from "./lib/escape-html";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { beginPanelResize, endPanelResize, perFrame } from "./lib/panel-resize";
import { installSmoothScroll } from "./lib/smooth-scroll";
import { maybeShowWelcome, needsWelcome, openWelcome } from "./components/welcome";
import { installDropImport } from "./lib/drop-import";
import { installScrobbler } from "./lib/scrobbler";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { applyActiveTheme, installSystemThemeSync } from "./lib/theme-engine";
import { migrateSkinTheme } from "./lib/mini-skin";
import { installLivingTheme } from "./lib/living-theme";
import { THEME_OPTIONS_KEY } from "./lib/living-themes";
import { getUiScale, scaledNormalSize } from "./lib/ui-scale-config";
import { icon } from "./lib/icons";
import { createPlayerBar } from "./components/player-bar";
import { createTitleBar } from "./components/title-bar";
import { renderLibraryPage } from "./pages/library";
import { renderSettingsPage } from "./pages/settings";
import { createSidePanel } from "./components/side-panel";
import { getVisiblePlaylists, deleteNormalPlaylist, createNewNormalPlaylist, type PlaylistRef } from "./lib/playlists-store";
import { showCreatePlaylistDialog } from "./lib/create-playlist-dialog";
import { getSmartPlaylistDef, deleteSmartPlaylistDef } from "./lib/smart-playlist-store";
import { openSmartPlaylistEditorDialog } from "./lib/smart-playlist-editor-dialog";
import { openPlaylistEditDialog } from "./lib/playlist-edit-dialog";
import { confirmDestructiveAction } from "./components/confirm-dialog";
import { setAppearanceVar, loadAllCustomFontFaces } from "./lib/appearance-store";
import { applyPlayButtonStyle, PLAY_BUTTON_STYLE_KEY } from "./lib/play-button-style";
import { applyPlayerBarLayout, PLAYER_BAR_LAYOUT_KEY } from "./lib/player-bar-layout";
import { store, setKnownPosition, recomputeShuffleOrderIfActive, playFromQueue } from "./lib/store";
import { startSessionAutoSave, loadSession, getRememberSession, getAutoResumePlayback } from "./lib/session-store";
import { loadCurrentTrack } from "./lib/resume-track";
import { reapplyPersistedEq } from "./lib/eq-store";
import { getBrowseCategories, getBrowseFieldDef } from "./lib/browse-categories-config";
import { getSmartNavItems, getSmartNavDef, FAVORITES_NAV, isFavoritesNavShown, migrateFavoritesNav } from "./lib/smart-nav-config";
import { refreshAllSmartPlaylists } from "./lib/smart-playlist-store";
import { setupMouseNavTracker } from "./lib/mouse-nav-tracker";
import { initCoverColor, followCoverColor } from "./lib/cover-color";
import { installScrollbarHoverFix } from "./lib/scrollbar-hover-fix";
import { installStickyHeaderGuard } from "./lib/sticky-header-guard";
import { installListWatchdog } from "./lib/list-watchdog";
import { installExternalMedia } from "./lib/external-media";
import { installDeviceBehaviorSync } from "./lib/device-behavior";
import { snapshotView, armViewEnter, playViewEnter, discardSnapshot } from "./lib/view-transition";
import { markAppShown, firstContentReady, appShown } from "./lib/boot";
import { getStartMode } from "./lib/start-mode";
import { readLibraryRoots } from "./lib/library-folders";
import { installSearchBarBehavior } from "./lib/search-bar";
import { installCoverFilter } from "./lib/cover-filter";
import { installRetroThemes } from "./lib/retro-themes";
import { installIconAnimations } from "./lib/icon-anim";
import { installPerformanceMode } from "./lib/perf-mode";
import { installShortcutsSheet } from "./components/shortcuts-sheet";
import { installThemeAnimationGate } from "./lib/theme-animations";
import { speedFactor } from "./lib/motion";
import { playQuitAnimation } from "./lib/close-animation";
import type { CinemaMode } from "./components/cinema";
import { installFavoriteListImport } from "./lib/favorite-lists";

type ViewId = string | { playlistId: string } | { by: string; value: string };

/// Punto 12: Configuración vive en su propia ventana del sistema operativo
/// (ver `open_settings_window` en Rust) para poder tenerla abierta junto a
/// la ventana principal y ver los cambios reflejados ahí en vivo, en vez
/// de navegar de ida y vuelta dentro de la misma ventana. Esta ventana
/// carga el mismo `index.html`, así que el arranque se bifurca acá según
/// el parámetro de la URL con la que Rust la abrió.
// La ventana de Configuración también sigue la escala de la interfaz (la que esté elegida ahora, aunque
// todavía sin aplicar). Su tamaño se escala por la razón entre el zoom nuevo y el que ya tenía.
async function applySettingsScale(animate: boolean) {
  const to = getUiScale() / 100;
  const z = appliedZoom();
  const ratio = to / z;
  await transitionUiScale(to, ratio === 1 ? null : { width: window.innerWidth * z * ratio, height: window.innerHeight * z * ratio }, animate);
}

// El clic derecho nunca muestra el menú del navegador, en ninguna ventana (Sonora tiene sus propios menús).
window.addEventListener("contextmenu", (e) => e.preventDefault());

async function bootstrapSettingsWindow() {
  loadAllCustomFontFaces();
  migrateSkinTheme();
  await applyActiveTheme();
  void applySettingsScale(false);
  window.addEventListener("sonora:ui-scale-staged", () => void applySettingsScale(true));
  // Punto (bloque de personalización, ronda H): un borde sutil para poder
  // distinguir de un vistazo esta ventana de la principal (mismo tema,
  // misma paleta — a veces se confundían al tener varias ventanas
  // superpuestas).
  document.body.classList.add("is-settings-window");
  followCoverColor();
  const app = document.querySelector<HTMLDivElement>("#app")!;
  app.innerHTML = `
    <div class="settings-window__titlebar" data-tauri-drag-region>
      <span class="settings-window__titlebar-label" data-tauri-drag-region>Configuración</span>
      <button class="titlebar__btn settings-window__pin" id="settings-window-pin" title="Mantener encima de las demás ventanas" aria-pressed="false">${icon("pin", 14)}</button>
      <button class="titlebar__btn titlebar__btn--close" id="settings-window-close" title="Cerrar">${icon("x", 14)}</button>
    </div>
    <main class="main-view settings-window-view" id="settings-window-main"></main>
  `;
  renderSettingsPage(app.querySelector<HTMLDivElement>("#settings-window-main")!);
  installDropImport(null);
  // Rust espera este aviso para mostrar la ventana (ver `open_settings_window`).
  void api.settingsWindowReady().catch(() => {});
  // Punto 3 (octava ronda): decorations:false le saca a esta ventana la
  // barra de título nativa (con minimizar/maximizar) — acá se la reemplaza
  // por una mínima, solo con el botón de cerrar. Cerrar de acá dispara el
  // mismo CloseRequested interceptado en Rust (que la esconde en vez de
  // destruirla, ver lib.rs), así que basta con pedir el cierre normal.
  // Entrada y salida rápidas de la ventana: el contenido vive en opacidad 0 mientras la ventana
  // está escondida y se anima al mostrarla (Rust avisa con "settings-shown"; foco y visibilidad
  // son el plan B si el aviso no llega).
  const stage = [app];
  const setStage = (o: number) => stage.forEach((el) => (el.style.opacity = String(o)));
  let entering = false;
  const enter = () => {
    if (entering) return;
    entering = true;
    window.setTimeout(() => (entering = false), 400);
    const k = speedFactor();
    stage.forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
    if (k === 0) return setStage(1);
    setStage(0);
    stage.forEach((el) => {
      const a = el.animate(
        [
          { opacity: 0, transform: "translateY(10px) scale(0.985)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 190 * k, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" }
      );
      void a.finished.then(() => {
        el.style.opacity = "1";
        a.cancel();
      }).catch(() => {});
    });
  };
  const leave = async () => {
    const k = speedFactor();
    if (k === 0) return;
    await Promise.all(
      stage.map((el) => {
        const a = el.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(8px) scale(0.99)" }], {
          duration: 120 * k,
          easing: "ease-in",
          fill: "forwards",
        });
        return a.finished.catch(() => {});
      })
    );
    setStage(0);
    stage.forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
  };
  setStage(0);
  // El pin: apagado, Configuración se comporta como cualquier ventana; encendido, queda siempre encima.
  const pin = app.querySelector<HTMLButtonElement>("#settings-window-pin")!;
  const isPinned = () => localStorage.getItem("sonora:settingsPinned") === "true";
  const paintPin = () => pin.setAttribute("aria-pressed", String(isPinned()));
  paintPin();
  pin.addEventListener("click", () => {
    localStorage.setItem("sonora:settingsPinned", String(!isPinned()));
    paintPin();
    void api.setSettingsPinned(isPinned()).catch(() => {});
  });
  // Al mostrarse: al frente, y con el pin como estaba. Si el escritorio no deja fijar ventanas, sobra el botón.
  const bringToFront = () => void api.settingsWindowShown(isPinned()).then((can) => (pin.hidden = !can), () => {});
  void listen("settings-shown", () => {
    enter();
    bringToFront();
  });
  window.addEventListener("focus", () => {
    if (Number(app.style.opacity) === 0) enter();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Number(app.style.opacity) === 0) enter();
  });
  const closeSettings = () => void leave().then(() => getCurrentWindow().close());
  app.querySelector<HTMLButtonElement>("#settings-window-close")!.addEventListener("click", closeSettings);

  // La ventana principal puede cambiar de tema mientras esta está abierta
  // (y viceversa) — localStorage es compartido entre ventanas de la misma
  // app, y el evento "storage" avisa a las OTRAS ventanas cuando cambia
  // (nunca a la que hizo el cambio, por eso no hace falta filtrar acá).
  window.addEventListener("storage", (e) => {
    if (e.key === "sonora:lastThemeId" || e.key === "sonora:importedThemes" || e.key === "sonora:themeRecolorActive" || e.key === THEME_OPTIONS_KEY) applyActiveTheme();
  });
}

// Punto M-11: "sonora:pauseOnDisconnect" (booleano) quedó reemplazado por
// "sonora:onDeviceChange" (pause/follow/ignore) hace un tiempo, pero nunca
// se migró de verdad — ambas claves convivían en localStorage para
// siempre, con la vieja leída solo como fallback. Esto lo resuelve una
// única vez, al arrancar cualquiera de las dos ventanas.
function migrateLegacySettings() {
  const legacy = localStorage.getItem("sonora:pauseOnDisconnect");
  if (legacy !== null) {
    if (localStorage.getItem("sonora:onDeviceChange") === null) {
      localStorage.setItem("sonora:onDeviceChange", legacy === "true" ? "pause" : "follow");
    }
    localStorage.removeItem("sonora:pauseOnDisconnect");
  }
}

// Bug real (investigado a fondo, reporte del usuario: "escanea bien pero no
// aparece ninguna canción" en Linux): con el renderer DMA-BUF de WebKitGTK
// desactivado (necesario para que la ventana no se cierre sola en varios
// compositores Wayland — ver run() en lib.rs), el `mask-image`/
// `-webkit-mask-image` que usa `.track-row` para el difuminado de bordes
// (global.css) pinta la fila entera como invisible en vez de solo omitir
// el degradé — confirmado a mano sacando la máscara con el inspector: las
// filas aparecen completas apenas se le saca el mask-image. El resto de la
// fila (texto, colores, layout) está perfecto, es puntualmente ese filtro
// el que rompe el pintado en el renderer de software. Se detecta Linux acá
// (WebKitGTK es el único motor que corre ahí) y se desactiva el efecto
// nomás — ver ".is-linux .track-row" en global.css.
// Windows sin tarjeta gráfica útil (máquina virtual, escritorio remoto, sin controlador): versión liviana
// del modo cine y de los fondos animados.
installPerformanceMode();
void api.setShareLyrics(getShareLyricsChoice());

if (navigator.userAgent.includes("Linux")) {
  document.body.classList.add("is-linux");
  // Si Rust cayó al modo seguro (todo por software, ver run() en lib.rs) el
  // visualizador necesita bajar resolución/cuadros; con GPU de verdad no.
  // Bug real (reporte del usuario): el `user-select: none` de CSS (global.css)
  // no bloquea la selección acá — probamos sumarle `-webkit-user-select:
  // none` (lo que suele hacer falta en WebKitGTK viejo) y empeoró: la
  // selección seguía pasando pero ahora se pintaba como cajas sólidas
  // gigantes — otro síntoma de la misma familia de bugs de pintado del
  // renderer de software (mismo motivo que el mask-image de .track-row, ver
  // comentario de arriba). En vez de pelear con CSS en este motor, se
  // previene la selección desde JS (interceptando el evento ANTES de que
  // llegue a generarse), que no depende de que el renderer pinte nada
  // distinto.
  document.addEventListener("selectstart", (e) => e.preventDefault());
}

// Punto (pedido del usuario: "que el programa se adapte mejor a escalas
// más grandes"). A diferencia del intento anterior (sacado por roto, ver
// resetBrokenUiScale() en appearance-store.ts), acá el zoom SIEMPRE va
// acompañado de un resize real de la ventana Tauri al mismo factor — es
// justamente la falta de esto lo que dejaba una franja en blanco (zoom
// chico) o recortaba contenido (zoom grande), porque el tamaño nativo de
// la ventana es fijo y no se enteraba del cambio de viewport CSS. Solo
// aplica a la ventana normal — el modo compacto ya tiene su propio
// cálculo de tamaño (compactSizeForConfig en title-bar.ts) y no se toca acá.
async function applyUiScale(animate = false) {
  const scale = getUiScale();
  const compact = document.body.classList.contains("compact-mode");
  await transitionUiScale(scale / 100, compact ? null : scaledNormalSize(scale), animate);
  window.dispatchEvent(new Event("sonora:ui-scale-applied"));
}


/** Textos de los menús que dibuja el sistema (ver tray.rs y taskbar_media.rs). */
const NATIVE_LABELS = [
  "Mostrar Sonora", "Reproducir / Pausar", "Reproducir", "Pausar", "Anterior", "Siguiente", "Aleatorio", "Repetir",
  "Modo cine", "Configuración", "Salir de Sonora", "Aleatorio (prendido)", "Aleatorio (apagado)",
  "Repetir (prendido)", "Repetir (apagado)",
];

/** Cambio de diseño de la barra desde Configuración: la altura se desliza y las piezas aparecen en su sitio nuevo. */
function switchPlayerBarLayout() {
  const ms = 280 * speedFactor();
  const shell = document.querySelector<HTMLElement>(".app-shell");
  if (!shell || ms === 0) return applyPlayerBarLayout();
  shell.classList.add("is-bar-switching");
  applyPlayerBarLayout();
  shell
    .querySelectorAll<HTMLElement>(".player-bar .now-playing-mini:not(.now-playing-mini--ghost), .player-bar .transport__buttons, .player-bar .seek-row, .player-bar > .bar-volume")
    .forEach((piece) => piece.animate([{ opacity: 0 }, {}], { duration: ms, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }));
  window.setTimeout(() => shell.classList.remove("is-bar-switching"), ms + 80);
}

async function bootstrap() {
  installScrollbarHoverFix();
  installStickyHeaderGuard();
  installListWatchdog();
  installSearchBarBehavior();
  installIconAnimations();
  installShortcutsSheet();
  installThemeAnimationGate();
  await initI18n();
  installRetroThemes();
  installCoverFilter();
  setupMouseNavTracker();
  migrateLegacySettings();
  if (new URLSearchParams(window.location.search).get("view") === "settings") {
    return bootstrapSettingsWindow();
  }
  // Oculta la interfaz hasta que la ventana se muestre: ahí entra con una
  // animación (ver signalAppReady y body.is-revealing en global.css).
  document.body.classList.add("is-booting");
  // Seguro: si el arranque se trabara, la interfaz no puede quedar invisible.
  window.setTimeout(() => {
    document.body.classList.remove("is-booting");
    document.documentElement.classList.remove("booting");
    document.getElementById("boot-overlay")?.remove();
  }, 9000);
  loadAllCustomFontFaces();
  void syncBootZoom().then(() => applyUiScale());
  initCoverColor();
  // Versiones anteriores guardaban la ruta del ícono acá; ahora lo guarda el
  // backend (ver app_icon.rs). Se pasa una sola vez y se borra la clave.
  const legacyIconPath = localStorage.getItem("sonora:customIconPath");
  if (legacyIconPath) {
    localStorage.removeItem("sonora:customIconPath");
    void api.setCustomIcon(legacyIconPath).catch(() => {
      /* el archivo se movió o se borró: queda el ícono original */
    });
  }

  const app = document.querySelector<HTMLDivElement>("#app")!;
  app.innerHTML = `
    <div class="app-shell">
      <nav class="sidebar">
        <div class="sidebar__resize-handle" id="sidebar-resize" title="Arrastrar para cambiar el ancho"></div>
        <div class="sidebar__scroll">
        <div id="nav-items"></div>
        <div class="sidebar__section-label" id="metadata-nav-label">Ver por</div>
        <div id="metadata-nav-items"></div>
        <div class="sidebar__section-label" id="smart-nav-label">Inteligentes</div>
        <div id="smart-nav-items"></div>
        <div class="sidebar__section-label sidebar__section-label--action">Playlists<button type="button" class="sidebar__add" id="new-playlist-btn" title="Nueva playlist" aria-label="Nueva playlist">${icon("plus", 14)}</button></div>
        <div id="playlist-nav-items"></div>
        </div>
        <div id="settings-nav-item"></div>
      </nav>
      <main class="main-view" id="main-view"></main>
      <div id="side-panel-slot"></div>
    </div>
    <!-- Punto (pedido del usuario): "al pasar el mouse por los lados de la
         app, no se cambia el cursor... solo aparece cuando ya se hizo clic
         en el lugar correcto" — la ventana ya se puede redimensionar
         arrastrando el borde (funciona), pero nada le avisaba al cursor
         que ESO era zona de resize antes de apretar el botón: con
         decorations=false el webview cubre hasta el borde mismo de la
         ventana, así que el cursor nativo de resize (que normalmente pone
         el propio chrome de la ventana) nunca tiene pixel propio donde
         aparecer. Estas franjas son solo CSS (cursor), sin ningún
         listener propio — no le cambian nada al arrastre real, que ya
         funcionaba. -->
    <div class="window-resize-edge window-resize-edge--left"></div>
    <div class="window-resize-edge window-resize-edge--right"></div>
    <div class="window-resize-edge window-resize-edge--bottom"></div>
    <div class="window-resize-edge window-resize-edge--corner-bl"></div>
    <div class="window-resize-edge window-resize-edge--corner-br"></div>
  `;

  app.querySelector(".app-shell")!.prepend(createTitleBar());

  // Con la ventana cubriendo toda el área de trabajo (pantalla completa o
  // maximizada) los bordes no se pueden arrastrar: no se les muestra cursor
  // de redimensionar.
  // Se pregunta a la propia ventana (pantalla completa o maximizada) además de
  // comparar medidas: en monitores ultra anchos / con escala fraccionaria las
  // medidas de `screen` no coinciden al píxel y los bordes quedaban "vivos".
  const syncWindowFilled = () => {
    const bySize = window.outerWidth >= screen.availWidth - 6 && window.outerHeight >= screen.availHeight - 6;
    document.body.classList.toggle("is-window-filled", bySize);
    const win = getCurrentWindow();
    void Promise.all([win.isFullscreen(), win.isMaximized()])
      .then(([fs, max]) => document.body.classList.toggle("is-window-filled", bySize || fs || max))
      .catch(() => {});
  };
  window.addEventListener("resize", syncWindowFilled);
  syncWindowFilled();

  const sidebarResizeHandle = app.querySelector<HTMLDivElement>("#sidebar-resize")!;
  const sidebarEl = app.querySelector<HTMLElement>(".sidebar")!;
  let draggingSidebar = false;
  sidebarResizeHandle.addEventListener("pointerdown", (e) => {
    draggingSidebar = true;
    sidebarResizeHandle.classList.add("is-dragging");
    sidebarResizeHandle.setPointerCapture(e.pointerId);
    beginPanelResize();
  });
  const applySidebarWidth = perFrame((clientX: number) => {
    const width = clientX - sidebarEl.getBoundingClientRect().left;
    document.documentElement.style.setProperty("--sidebar-width", `${Math.min(320, Math.max(160, width))}px`);
  });
  sidebarResizeHandle.addEventListener("pointermove", (e) => {
    if (!draggingSidebar) return;
    applySidebarWidth(e.clientX);
  });
  const endSidebarDrag = (e: PointerEvent) => {
    if (!draggingSidebar) return;
    draggingSidebar = false;
    sidebarResizeHandle.classList.remove("is-dragging");
    document.documentElement.style.setProperty("--sidebar-width", `${Math.min(320, Math.max(160, e.clientX - sidebarEl.getBoundingClientRect().left))}px`);
    endPanelResize();
    const width = e.clientX - sidebarEl.getBoundingClientRect().left;
    setAppearanceVar("sidebarWidth", Math.min(320, Math.max(160, width)));
  };
  sidebarResizeHandle.addEventListener("pointerup", endSidebarDrag);
  sidebarResizeHandle.addEventListener("pointercancel", endSidebarDrag);
  // Un arrastre que pierde el puntero (soltar fuera de la ventana, cambiar de
  // vista a mitad) no puede dejar la barra marcada para siempre.
  sidebarResizeHandle.addEventListener("lostpointercapture", () => {
    draggingSidebar = false;
    sidebarResizeHandle.classList.remove("is-dragging");
  });
  // La marca de "puntero encima" sigue al puntero real: se apaga apenas el
  // puntero se mueve a otro lado, aunque el navegador no avise de la salida.
  sidebarResizeHandle.addEventListener("pointerenter", () => sidebarResizeHandle.classList.add("is-hot"));
  document.addEventListener("pointermove", (e) => {
    if (e.target !== sidebarResizeHandle) sidebarResizeHandle.classList.remove("is-hot");
  });
  window.addEventListener("blur", () => sidebarResizeHandle.classList.remove("is-hot", "is-dragging"));
  app.querySelector<HTMLDivElement>("#side-panel-slot")!.replaceWith(createSidePanel());

  const navContainer = app.querySelector<HTMLDivElement>("#nav-items")!;
  const metadataNavContainer = app.querySelector<HTMLDivElement>("#metadata-nav-items")!;
  const smartNavContainer = app.querySelector<HTMLDivElement>("#smart-nav-items")!;
  const playlistNavContainer = app.querySelector<HTMLDivElement>("#playlist-nav-items")!;
  const settingsNavSlot = app.querySelector<HTMLDivElement>("#settings-nav-item")!;
  const mainView = app.querySelector<HTMLDivElement>("#main-view")!;
  app.querySelector(".app-shell")!.appendChild(createPlayerBar());
  installExternalMedia();
  installDeviceBehaviorSync();

  // Recordar canción, cola y segundo exacto entre cierres — por defecto
  // arranca pausada justo donde se dejó, no reproduciendo sola de golpe
  // (punto 105: ambas cosas — si recordar sesión, y si retomar reproducción
  // sola — son configurables desde Configuración → Biblioteca).
  startSessionAutoSave();
  // Archivos con los que se abrió Sonora ("Abrir con…", reproductor
  // predeterminado): si hay, mandan sobre la sesión recordada.
  const launchFiles = await api.takeLaunchFiles().catch(() => [] as string[]);
  const savedSession = launchFiles.length === 0 && getRememberSession() ? loadSession() : null;
  if (savedSession) {
    const track = savedSession.queue[savedSession.queueIndex];
    const autoResume = getAutoResumePlayback();
    store.set({ queue: savedSession.queue, queueIndex: savedSession.queueIndex, currentTrack: track, isPlaying: autoResume });
    // Bug real (reporte del usuario): esto antes arrancaba SIEMPRE sonando
    // y recién después mandaba un `setPaused` aparte — como el audio ya
    // sale por el dispositivo real apenas play_track termina de abrir el
    // stream (antes de que el frontend se entere), se llegaba a escuchar
    // un instante de audio real incluso con "retomar reproducción"
    // desactivado. Ahora arranca directo en el estado correcto.
    // Si falla (archivo movido, audio que todavía no está listo) queda anotado en el registro, en pausa, y
    // "reproducir" lo vuelve a intentar (ver resume-track.ts).
    setKnownPosition(savedSession.positionSecs);
    void loadCurrentTrack(savedSession.positionSecs, !autoResume).catch(() => {});
  }

  // Pestaña seleccionada: las clases las pone `setActiveNav` y la raya de la
  // izquierda es UNA sola pieza (`.nav-indicator`) que se estira de la pestaña
  // vieja a la nueva. Si el menú se vuelve a armar (playlists, cuentas), la
  // selección y la raya se restauran solas.
  let activeNavId = "library";
  let navIndicator: HTMLDivElement | null = null;
  function applyActiveClasses() {
    document.querySelectorAll(".nav-item").forEach((el) => {
      el.classList.toggle("is-active", el.getAttribute("data-nav-id") === activeNavId);
    });
  }
  function syncNavIndicator(animate: boolean) {
    // La raya vive dentro de la lista que se desplaza: así sube y baja con las pestañas.
    const sidebar = document.querySelector<HTMLElement>(".sidebar__scroll");
    if (!sidebar) return;
    if (!navIndicator) {
      navIndicator = document.createElement("div");
      navIndicator.className = "nav-indicator";
      sidebar.appendChild(navIndicator);
    }
    const item = sidebar.querySelector<HTMLElement>(".nav-item.is-active");
    if (!item) {
      navIndicator.style.opacity = "0";
      return;
    }
    const sr = sidebar.getBoundingClientRect();
    const ir = item.getBoundingClientRect();
    const height = Math.round(ir.height * 0.58);
    const top = Math.round(ir.top - sr.top + sidebar.scrollTop + (ir.height - height) / 2);
    navIndicator.style.left = `${Math.round(ir.left - sr.left + 3)}px`;
    const k = speedFactor();
    const shown = navIndicator.style.opacity === "1";
    if (animate && shown && k > 0) {
      const cur = navIndicator.getBoundingClientRect();
      const fromTop = cur.top - sr.top + sidebar.scrollTop;
      if (Math.abs(fromTop - top) > 1) {
        const topMin = Math.min(fromTop, top);
        const span = Math.max(fromTop + cur.height, top + height) - topMin;
        navIndicator.getAnimations().forEach((a) => a.cancel());
        navIndicator.animate(
          [
            { top: `${fromTop}px`, height: `${cur.height}px` },
            { top: `${topMin}px`, height: `${span}px`, offset: 0.42 },
            { top: `${top}px`, height: `${height}px` },
          ],
          { duration: 460 * k, easing: "cubic-bezier(0.3, 0.7, 0.2, 1)" }
        );
      }
    }
    navIndicator.style.top = `${top}px`;
    navIndicator.style.height = `${height}px`;
    navIndicator.style.opacity = "1";
  }
  // El "mouse encima" del menú lo lleva este código, no `:hover`: con la ventana
  // sin foco el navegador a veces no apaga `:hover` y dejaba una pestaña con el
  // efecto pegado. Cualquier movimiento del puntero en la ventana lo corrige, y
  // al perder el foco o salir de la ventana se apaga.
  {
    let hovered: Element | null = null;
    const setHover = (el: Element | null) => {
      if (el === hovered) return;
      hovered?.classList.remove("is-hover");
      el?.classList.add("is-hover");
      hovered = el;
    };
    document.addEventListener("pointermove", (e) => setHover((e.target as Element | null)?.closest?.(".nav-item") ?? null), {
      passive: true,
    });
    document.documentElement.addEventListener("mouseleave", () => setHover(null));
    window.addEventListener("blur", () => setHover(null));
  }
  function setActiveNav(matchId: string) {
    activeNavId = matchId;
    applyActiveClasses();
    syncNavIndicator(true);
  }
  {
    // Síncrono (el observador corre antes de pintar): con un cuadro de espera la
    // pestaña activa se veía sin marcar por un instante al rearmarse el menú.
    const resync = () => {
      applyActiveClasses();
      syncNavIndicator(false);
    };
    new MutationObserver(resync).observe(document.querySelector(".sidebar")!, { childList: true, subtree: true });
    window.addEventListener("resize", resync);
  }

  // Punto 2 (ronda H): cada vista de biblioteca deja un listener de
  // "scan-progress" vivo (evento del backend, no depende del DOM) — sin
  // desengancharlo antes de montar la próxima vista, se iban acumulando
  // uno por cada visita a una vista distinta, todos actuando sobre tablas
  // que ya no estaban en pantalla (síntoma: cosas como "Redescubrimientos"
  // comportándose distinto según desde dónde se hubiera llegado a ella).
  let currentViewCleanup: (() => void) | null = null;
  // Punto (rediseño visual "Blueprint Sonora" → "Vista de biblioteca"):
  // Configuración vive en su propia ventana — cambiar Lista/Cuadrícula ahí
  // necesita poder pedirle a ESTA ventana que vuelva a renderizar la vista
  // que esté mostrando ahora mismo (ver el puente de "storage" más abajo),
  // así que hace falta acordarse cuál es.
  let currentView: ViewId = "library";
  // Punto 2 (hallazgo de auditoría): renderView es async y las llamadas
  // desde botones de navegación no la esperan — navegar dos veces casi al
  // mismo tiempo podía hacer que la que resuelve última pisara
  // currentViewCleanup con el cleanup de la vista vieja (o que ambas
  // dejaran su cleanup "vivo" a la vez). Un contador de generación simple:
  // cada llamada guarda su propio número al entrar, y si para cuando
  // termina de renderizar ya hay una generación más nueva en curso,
  // descarta su propio cleanup (llamándolo, para no dejarlo huérfano) en
  // vez de instalarlo.
  let renderGeneration = 0;

  const navIdOf = (v: ViewId) => (typeof v === "string" ? v : "by" in v ? `by:${v.by}` : `playlist:${v.playlistId}`);
  // Vistas con la misma interfaz (varias de "Ver por", varias inteligentes):
  // al pasar entre ellas solo cambia lo que de verdad es distinto.
  const viewKind = (v: ViewId) =>
    typeof v === "string"
      ? v === "library"
        ? "flat"
        : v.startsWith("by:")
          ? "grouped"
          : v.startsWith("smart:")
            ? "smart"
            : "flat"
      : "by" in v
        ? "grouped"
        : "playlist";

  let lastViewKind = "";
  async function renderView(view: ViewId) {
    currentView = view;
    const myGeneration = ++renderGeneration;
    currentViewCleanup?.();
    currentViewCleanup = null;
    // La vista vieja se desvanece rápido (sin copiarla: eso pesaba) y recién
    // entonces se arma la nueva.
    // La pestaña se marca al instante, no cuando termina de cargar la vista.
    setActiveNav(navIdOf(view));
    const kind = viewKind(view);
    const previousKind = lastViewKind;
    lastViewKind = kind;
    const snapshot = snapshotView(mainView, previousKind);
    if (snapshot) await Promise.race([snapshot.faded, new Promise((r) => setTimeout(r, 300))]);
    if (myGeneration !== renderGeneration) return;
    let cleanup: (() => void) | undefined;
    armViewEnter(mainView, snapshot, kind);
    // "Ver por" reparte la altura en dos columnas que scrollean por separado.
    mainView.classList.toggle("is-grouped", kind === "grouped");
    try {
    if (typeof view === "string") {
      if (view === "library") cleanup = await renderLibraryPage(mainView, { groupBy: null });
      else if (view.startsWith("by:")) cleanup = await renderLibraryPage(mainView, { groupBy: view.slice(3) });
      else if (view.startsWith("smart:"))
        cleanup = await renderLibraryPage(mainView, {
          smartPlaylist: view.slice(6) as "top" | "recent" | "forgotten" | "favorites" | "unplayed",
        });
      else cleanup = await renderLibraryPage(mainView, { groupBy: null });
    } else if ("by" in view) {
      cleanup = await renderLibraryPage(mainView, { groupBy: view.by, selectGroupValue: view.value });
    } else {
      cleanup = await renderLibraryPage(mainView, { playlistId: view.playlistId });
    }
    } catch (err) {
      // Si falla la carga (la biblioteca no respondió, un dato roto), la vista
      // no puede quedar a medias y en silencio: se avisa y se puede reintentar.
      console.error("No se pudo mostrar la vista:", err);
      if (myGeneration === renderGeneration) {
        discardSnapshot(mainView);
        mainView.innerHTML = `<div class="panel" style="margin:24px;">No se pudo cargar esta vista. Prueba de nuevo en un momento.</div>`;
      }
      return;
    }
    if (myGeneration !== renderGeneration) {
      cleanup?.();
      return;
    }
    currentViewCleanup = cleanup ?? null;
    playViewEnter(mainView, snapshot, kind);
  }

  // Clic en el ítem de navegación de la vista en la que YA se está: no hace
  // nada (antes volvía a armar la vista entera desde cero — se reiniciaba el
  // scroll/filtros y parpadeaba). Los refrescos internos (cambios de
  // Configuración, etc.) siguen llamando a renderView directo.
  function navigateFromNav(view: ViewId) {
    if (JSON.stringify(view) === JSON.stringify(currentView)) return;
    void renderView(view);
  }

  const libraryBtn = document.createElement("button");
  libraryBtn.className = "nav-item";
  libraryBtn.dataset.navId = "library";
  libraryBtn.innerHTML = `${icon("layoutGrid", 18)}<span>Biblioteca</span>`;
  libraryBtn.addEventListener("click", () => navigateFromNav("library"));
  navContainer.appendChild(libraryBtn);

  // Favoritas vive aquí, en el grupo de la Biblioteca, y aparece con la primera favorita.
  migrateFavoritesNav();
  const favoritesBtn = document.createElement("button");
  favoritesBtn.className = "nav-item";
  favoritesBtn.dataset.navId = "smart:favorites";
  favoritesBtn.innerHTML = `${icon(FAVORITES_NAV.icon, 18)}<span>${FAVORITES_NAV.label}</span>`;
  favoritesBtn.addEventListener("click", () => navigateFromNav("smart:favorites"));
  navContainer.appendChild(favoritesBtn);
  const syncFavoritesBtn = () => {
    favoritesBtn.style.display = isFavoritesNavShown() ? "" : "none";
    syncNavIndicator(false);
  };
  syncFavoritesBtn();
  window.addEventListener("sonora:smart-nav-changed", syncFavoritesBtn);

  const settingsBtn = document.createElement("button");
  settingsBtn.className = "nav-item";
  settingsBtn.dataset.navId = "settings";
  settingsBtn.innerHTML = `${icon("settings", 18)}<span>Configuración</span>`;
  settingsBtn.addEventListener("click", () => api.openSettingsWindow());
  settingsNavSlot.appendChild(settingsBtn);

  // Punto (ronda E): igual que "ver por" — sale de lo que el usuario dejó
  // activo en Configuración → Biblioteca, en vez de una lista fija.
  const smartNavLabel = app.querySelector<HTMLDivElement>("#smart-nav-label")!;
  function renderSmartNav() {
    smartNavContainer.innerHTML = "";
    const items = getSmartNavItems();
    // Punto 1 (ronda F): sin ítems activos, ni el título de la sección
    // tiene sentido — antes quedaba "Inteligentes" solo, sin nada abajo.
    smartNavLabel.style.display = items.length === 0 ? "none" : "";
    for (const id of items) {
      const def = getSmartNavDef(id);
      if (!def) continue;
      const btn = document.createElement("button");
      btn.className = "nav-item nav-item--sub";
      btn.dataset.navId = `smart:${id}`;
      btn.innerHTML = `${icon(def.icon, 17)}<span>${def.label}</span>`;
      btn.addEventListener("click", () => navigateFromNav(`smart:${id}`));
      smartNavContainer.appendChild(btn);
    }
  }
  renderSmartNav();
  window.addEventListener("sonora:smart-nav-changed", renderSmartNav);
  // Al cambiar de idioma los rótulos del menú cambian de ancho: la raya de la pestaña activa se recalcula.
  onLanguageChange(() => window.setTimeout(() => syncNavIndicator(false), 90));

  // Punto 4 (ronda C): antes esto era una lista fija de 3 — ahora sale de
  // lo que el usuario configuró en Configuración → Biblioteca ("ver por"),
  // en el orden que haya elegido.
  const metadataNavLabel = app.querySelector<HTMLDivElement>("#metadata-nav-label")!;
  function renderMetadataNav() {
    metadataNavContainer.innerHTML = "";
    const fields = getBrowseCategories();
    // Mismo criterio que en renderSmartNav de arriba.
    metadataNavLabel.style.display = fields.length === 0 ? "none" : "";
    for (const field of fields) {
      const def = getBrowseFieldDef(field);
      if (!def) continue;
      const btn = document.createElement("button");
      btn.className = "nav-item nav-item--sub";
      btn.dataset.navId = `by:${field}`;
      btn.innerHTML = `${icon(def.icon, 17)}<span>${def.label}</span>`;
      btn.addEventListener("click", () => navigateFromNav(`by:${field}`));
      metadataNavContainer.appendChild(btn);
    }
  }
  renderMetadataNav();

  // El escaneo periódico avisa "playlists cambiaron" aunque no haya cambiado
  // nada: rearmar el menú entonces hacía parpadear la pestaña seleccionada.
  let playlistNavSignature = "";
  function renderPlaylistNav() {
    const playlists = getVisiblePlaylists();
    const signature = JSON.stringify(playlists);
    if (signature === playlistNavSignature && playlistNavContainer.children.length > 0) return;
    playlistNavSignature = signature;
    playlistNavContainer.innerHTML = "";
    if (playlists.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sidebar__empty-hint";
      empty.textContent = "Sin playlists todavía";
      playlistNavContainer.appendChild(empty);
      return;
    }
    for (const pl of playlists) {
      const btn = document.createElement("button");
      btn.className = "nav-item nav-item--playlist";
      btn.dataset.navId = `playlist:${pl.id}`;
      btn.innerHTML = `<span class="nav-item__playlist-icon" style="color:${pl.color ?? "var(--color-accent)"}">${
        pl.iconName ? icon(pl.iconName, 17) : `<span class="nav-item__playlist-dot" style="background:${pl.color ?? "var(--color-accent)"}"></span>`
      }</span><span>${escapeHtml(pl.name)}</span>`;
      btn.addEventListener("click", () => navigateFromNav({ playlistId: pl.id }));
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openPlaylistEditMenu(e.clientX, e.clientY, pl);
      });
      playlistNavContainer.appendChild(btn);
    }
  }
  renderPlaylistNav();
  document.querySelector("#new-playlist-btn")!.addEventListener("click", async () => {
    const choice = await showCreatePlaylistDialog();
    if (!choice) return;
    if (choice.type === "smart") {
      openSmartPlaylistEditorDialog(null, () => {}, choice.name);
      return;
    }
    try {
      const created = await createNewNormalPlaylist(choice.name);
      renderPlaylistNav();
      navigateFromNav({ playlistId: created.id });
    } catch (err) {
      alert(tr(`No se pudo crear la playlist: ${err}`));
    }
  });

  // Punto (pedido del usuario): clic derecho sobre una playlist del panel
  // lateral para editarla — nombre/color/ícono/descripción ya se editan
  // en un solo lugar (Configuración → Playlists, "Playlists agregadas"),
  // así que "editar" ahí redirige en vez de duplicar esos controles acá;
  // para una inteligente, en cambio, abre directo su editor de reglas ACÁ
  // MISMO (mismo diálogo que usa Configuración, ver
  // smart-playlist-editor-dialog.ts) — antes abría toda la ventana de
  // Configuración y saltaba a la pestaña de Playlists solo para mostrar
  // ese cuadro; pedido explícito del usuario para que no haga falta pasar
  // por ahí.
  let playlistEditMenu: HTMLDivElement | null = null;
  function closePlaylistEditMenu() {
    playlistEditMenu?.remove();
    playlistEditMenu = null;
  }
  function openPlaylistEditMenu(x: number, y: number, pl: PlaylistRef) {
    closePlaylistEditMenu();
    const isSmart = !!getSmartPlaylistDef(pl.id);
    const menu = document.createElement("div");
    menu.className = "ctx-menu";
    menu.innerHTML = `
      <button class="ctx-menu__item" data-act="edit">${icon("pencil", 14)}<span>Editar</span></button>
      <button class="ctx-menu__item ctx-menu__item--danger" data-act="delete">${icon("trash2", 14)}<span>Eliminar</span></button>
    `;
    document.body.appendChild(menu);
    playlistEditMenu = menu;
    const margin = 8;
    const rect = menu.getBoundingClientRect();
    const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
    const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
    menu.style.position = "fixed";
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    menu.querySelector('[data-act="edit"]')!.addEventListener("click", async () => {
      closePlaylistEditMenu();
      if (isSmart) {
        const def = getSmartPlaylistDef(pl.id);
        if (!def) return;
        openSmartPlaylistEditorDialog(def, () => {
          // renderPlaylistNav ya se dispara solo (setPlaylistName/
          // setPlaylistDescription dentro del diálogo disparan
          // "sonora:playlists-changed") — acá solo hace falta refrescar
          // la vista si es justo la playlist que se está mirando (las
          // reglas pueden haber cambiado qué canciones trae).
          if (document.querySelector(`.nav-item[data-nav-id="playlist:${pl.id}"]`)?.classList.contains("is-active")) {
            renderView({ playlistId: pl.id });
          }
        });
        return;
      }
      // Punto (pedido del usuario): "quiero que sea un menú único y
      // exclusivo para esa playlist seleccionada" — antes esto abría toda
      // la ventana de Configuración solo para tocar nombre/color/ícono/
      // descripción de ESTA playlist (ver playlist-edit-dialog.ts).
      openPlaylistEditDialog(pl);
    });
    menu.querySelector('[data-act="delete"]')!.addEventListener("click", async () => {
      closePlaylistEditMenu();
      const ok = await confirmDestructiveAction(
        "Eliminar playlist",
        `¿Eliminar "${escapeHtml(pl.name)}"? Esto borra el archivo de la playlist del disco.`
      );
      if (!ok) return;
      if (isSmart) await deleteSmartPlaylistDef(pl.id);
      else await deleteNormalPlaylist(pl);
    });
    setTimeout(() => document.addEventListener("click", closePlaylistEditMenu, { capture: true, once: true }), 0);
  }
  window.addEventListener("sonora:playlists-changed", renderPlaylistNav);

  // Punto M-3: "Vista al iniciar" (Configuración → Biblioteca) no estaba
  // conectada a nada — la app siempre abría en "sonora:lastView" (la
  // última vista visitada) sin importar lo elegido ahí. Ahora esa
  // configuración es la que manda.
  const startupView = localStorage.getItem("sonora:startupView") ?? "library";
  renderView(startupView);
  // Punto 1: player-bar.ts y side-panel.ts no tienen acceso directo a
  // renderView (viven fuera de este closure) — navegan disparando este
  // evento en vez de importar main.ts, evitando un import circular.
  window.addEventListener("sonora:navigate-artist", (e) => {
    const artist = (e as CustomEvent<string>).detail;
    if (artist) renderView({ by: "artist", value: artist });
  });
  window.addEventListener("sonora:navigate-album", (e) => {
    const album = (e as CustomEvent<string>).detail;
    if (album) renderView({ by: "album", value: album });
  });
  window.addEventListener("sonora:navigate-genre", (e) => {
    const genre = (e as CustomEvent<string>).detail;
    if (genre) renderView({ by: "genre", value: genre });
  });
  // Punto 6/148 (ronda H, continuación): atajo de teclado configurable
  // para ir directo a la biblioteca completa.
  window.addEventListener("sonora:go-library", () => renderView("library"));

  // Clic en el título de la canción actual (barra de reproducción o panel
  // lateral): si la cola actual salió de una playlist puntual, vuelve a esa
  // playlist; si no (biblioteca general o una vista agrupada), va a la
  // biblioteca completa, donde toda canción siempre está. En ambos casos la
  // deja marcada y centrada en pantalla.
  window.addEventListener("sonora:navigate-to-track", (e) => {
    const track = (e as CustomEvent<{ id: number }>).detail;
    if (!track) return;
    // Se aplaza al siguiente tick: el propio clic que dispara esto sigue
    // burbujeando después de este handler y puede llegar al "clic afuera"
    // de la tabla que estamos por reemplazar, deseleccionando la canción
    // que estamos por marcar en el mismo instante.
    setTimeout(async () => {
      const playlistId = store.get().currentPlaylistId;
      store.set({ selectedTrackId: track.id });
      // Se espera a que la vista nueva esté puesta: si no, contestaba la tabla que se está yendo.
      if (playlistId && getVisiblePlaylists().some((p) => p.id === playlistId)) {
        await renderView({ playlistId });
      } else {
        await renderView("library");
      }
      // La tabla solo dibuja las filas a la vista: se le pide que lleve la canción al centro (contesta `done`
      // cuando ya la tiene cargada).
      let attempts = 0;
      const tryScroll = () => {
        const detail = { id: track.id, done: false };
        window.dispatchEvent(new CustomEvent("sonora:reveal-track", { detail }));
        if (!detail.done && ++attempts < 90) requestAnimationFrame(tryScroll);
      };
      requestAnimationFrame(tryScroll);
    }, 0);
  });

  // --- Abrir archivos desde afuera (open_files.rs) ---
  async function openExternalFiles(paths: string[]) {
    const audioPaths: string[] = [];
    for (const p of paths) {
      if (/\.(m3u8?|pls)$/i.test(p)) {
        try {
          const pl = (await api.loadPlaylistFile(p)) as { entries: { path: string }[] };
          audioPaths.push(...pl.entries.map((e) => e.path));
        } catch (err) {
          console.error("No se pudo leer la playlist:", err);
        }
      } else {
        audioPaths.push(p);
      }
    }
    const tracks: TrackRow[] = [];
    for (const p of audioPaths) {
      const t = await api.getTrackForFile(p).catch(() => null);
      if (t) tracks.push(t);
    }
    if (tracks.length === 0) return;
    playFromQueue(tracks, 0, null);
    window.dispatchEvent(new CustomEvent("sonora:play-track-request", { detail: tracks[0] }));
  }
  if (launchFiles.length > 0) void openExternalFiles(launchFiles);
  // El botón "eject" del reproductor de skin.
  window.addEventListener("sonora:open-files", (e) => void openExternalFiles((e as CustomEvent<string[]>).detail));
  void listen<string[]>("open-files", (ev) => void openExternalFiles(ev.payload));

  // --- Bandeja del sistema (tray.rs) ---
  // Preferencia "seguir en la bandeja al cerrar la ventana" (por defecto sí).
  void api.setCloseToTray(localStorage.getItem("sonora:closeToTray") !== "false").catch(() => {});
  // El menú de la bandeja y los botones de la barra de tareas son del sistema: sus textos se mandan ya traducidos.
  const sendNativeLabels = () => void api.setNativeLabels(Object.fromEntries(NATIVE_LABELS.map((s) => [s, tr(s)]))).catch(() => {});
  sendNativeLabels();
  onLanguageChange(sendNativeLabels);
  // Menú de la bandeja → modo cine (solo abre; si ya estaba abierto no lo cierra).
  // "Salir de Sonora" desde la bandeja: animación de salida propia y después cierra.
  void listen("quit-requested", () => {
    // Con la ventana tapada o minimizada no hay cuadros de animación: esperarla era lo que hacía lenta la salida.
    const anim = document.hidden || document.visibilityState !== "visible" ? Promise.resolve() : playQuitAnimation();
    void Promise.race([anim, new Promise((r) => window.setTimeout(r, 700))]).then(() => api.quitApp());
  });
  // Configuración (otra ventana) pide abrir el Unwrapped en esta.
  void listen("open-welcome", () => void openWelcome());
  // "Probarlo ahora" del mini reproductor (Configuración).
  void listen("open-mini", () => window.dispatchEvent(new CustomEvent("sonora:request-compact-mode")));
  void listen("settings-imported", () => window.setTimeout(() => location.reload(), 100));
  // Atajo para volver a ver la bienvenida (pruebas): Ctrl+Mayús+B.
  window.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === "KeyB") {
      e.preventDefault();
      void openWelcome();
    }
  });
  void appShown.then(() => window.setTimeout(maybeShowWelcome, 600));
  void listen<number | null>("open-unwrapped", (ev) => {
    void openUnwrapped(ev.payload === null || ev.payload === undefined ? {} : { year: ev.payload });
  });
  void listen("tray-open-cinema", () => {
    if (!document.querySelector(".cinema:not(.is-leaving)")) window.dispatchEvent(new CustomEvent("sonora:open-cinema"));
  });
  // El menú y el tooltip reflejan qué suena y si está en pausa.
  let lastTrayKey = "";
  store.subscribe((s) => {
    const t = s.currentTrack;
    const tooltip = t ? `${t.artist ? t.artist + " – " : ""}${t.title ?? ""}`.trim() : "Sonora";
    const key = `${s.isPlaying}|${tooltip}`;
    if (key === lastTrayKey) return;
    lastTrayKey = key;
    void api.trayUpdate(s.isPlaying, tooltip).catch(() => {});
  });

  // El modo consola trae el efecto CRT entero: se carga la primera vez que se pide.
  let consoleScreen: { open: () => Promise<void>; close: () => void; isOpen: () => boolean; tune: () => void } | null = null;
  async function loadConsole() {
    if (!consoleScreen) {
      const { createConsoleScreen } = await import("./components/console/console-screen");
      consoleScreen ??= createConsoleScreen();
    }
    return consoleScreen;
  }
  window.addEventListener("sonora:open-console", async () => {
    const screen = await loadConsole();
    if (screen.isOpen()) screen.close();
    else await screen.open();
  });
  // Desde Configuración (otra ventana): se abre, o se deja abierta, con o sin el panel de ajustes a la vista.
  void listen<boolean>("open-console", async (event) => {
    const screen = await loadConsole();
    await screen.open();
    if (event.payload) screen.tune();
  });

  let cinema: CinemaMode | null = null;
  window.addEventListener("sonora:open-cinema", async () => {
    // Punto 3 (reporte del usuario): el mismo atajo que abre el modo cine
    // ahora también lo cierra si ya está abierto, en vez de ser solo
    // Escape — mismo criterio "toggle" que otros atajos de la app (ej.
    // mini-reproductor).
    if (document.querySelector(".cinema:not(.is-leaving)")) {
      cinema?.close();
      return;
    }
    await loadCinema();
    cinema?.open();
  });
  async function loadCinema() {
    if (cinema) return;
    const { createCinemaMode } = await import("./components/cinema");
    cinema ??= createCinemaMode();
  }
  // Con el mouse ya sobre el botón, se arma el visualizador: al hacer clic no hay nada que esperar.
  window.addEventListener("sonora:prewarm-cinema", () => void loadCinema().then(() => cinema?.prewarm()).catch(() => {}));
  // El módulo del modo cine pesa varios MB (visualizador y presets): se
  // descarga y prepara con la app ya quieta, así al abrirlo no hay espera.
  window.setTimeout(() => void loadCinema().catch(() => {}), 8000);

  applyPlayButtonStyle();
  applyPlayerBarLayout();
  installLivingTheme();
  // Un tema importado roto no debe impedir que arranque el resto de la app.
  try {
    migrateSkinTheme();
    await applyActiveTheme();
  } catch (err) {
    console.error("No se pudo aplicar el tema:", err);
  }

  // Punto 12: Configuración vive en su propia ventana — localStorage es
  // compartido entre ventanas de la app, y "storage" avisa a esta ventana
  // cuando algo cambia DESDE la otra, para que se vea reflejado en el
  // momento sin tener que ir y volver.
  window.addEventListener("storage", (e) => {
    if (!e.key) return;
    if (e.key === PLAY_BUTTON_STYLE_KEY) {
      applyPlayButtonStyle();
    } else if (e.key === PLAYER_BAR_LAYOUT_KEY) {
      switchPlayerBarLayout();
    } else if (e.key.startsWith("sonora:appearance:")) {
      applyActiveTheme();
      window.dispatchEvent(new CustomEvent("sonora:appearance-var-changed", { detail: e.key.replace("sonora:appearance:", "") }));
    } else if (e.key === "sonora:lastThemeId" || e.key === "sonora:importedThemes" || e.key === "sonora:themeRecolorActive" || e.key === THEME_OPTIONS_KEY) {
      // (el recolor solo cambia el acento: con el mismo tema elegido no llegaba ningún otro aviso)
      applyActiveTheme();
    } else if (e.key === "sonora:showSeekDial") {
      window.dispatchEvent(new CustomEvent("sonora:seek-dial-config-changed"));
    } else if (e.key === "sonora:playerBarButtonVisibility") {
      window.dispatchEvent(new CustomEvent("sonora:button-visibility-changed"));
    } else if (e.key === "sonora:playerBarButtonOrder") {
      window.dispatchEvent(new CustomEvent("sonora:player-bar-order-changed"));
    } else if (e.key === "sonora:titlebarConfig") {
      window.dispatchEvent(new CustomEvent("sonora:titlebar-config-changed"));
    } else if (e.key === "sonora:cinemaSettings") {
      window.dispatchEvent(new CustomEvent("sonora:cinema-settings-changed"));
    } else if (e.key === "sonora:seekBarStyle") {
      window.dispatchEvent(new CustomEvent("sonora:seek-bar-style-changed"));
    } else if (e.key === "sonora:reactiveVizSettings") {
      window.dispatchEvent(new CustomEvent("sonora:reactive-viz-changed"));
    } else if (e.key === "sonora:waveformVizSettings") {
      // Bug real (reporte del usuario): los sliders de la onda de la
      // canción no hacían nada — Configuración vive en su PROPIA ventana,
      // así que el CustomEvent que disparaba saveWaveformVizSettings()
      // corría ahí adentro nomás, nunca llegaba a esta ventana (la única
      // que de verdad dibuja la onda). Mismo puente que ya usa
      // reactiveVizSettings acá arriba.
      window.dispatchEvent(new CustomEvent("sonora:waveform-viz-changed"));
    } else if (e.key === "sonora:lineVizSettings") {
      window.dispatchEvent(new CustomEvent("sonora:line-viz-changed"));
    } else if (e.key === "sonora:nowPlayingExtraInfo") {
      window.dispatchEvent(new CustomEvent("sonora:extra-info-changed"));
    } else if (e.key.startsWith("sonora:rating:path:")) {
      window.dispatchEvent(
        new CustomEvent("sonora:rating-changed", { detail: e.key.replace("sonora:rating:path:", "") })
      );
    } else if (e.key === "sonora:smartShuffleSettings") {
      // Punto 127: si el aleatorio "sin repetir" ya está armado en esta
      // ventana, se re-arma al toque con la config nueva que se acaba de
      // guardar desde Configuración (otra ventana).
      recomputeShuffleOrderIfActive();
    } else if (e.key === "sonora:miniPlayerConfig") {
      window.dispatchEvent(new CustomEvent("sonora:mini-player-config-changed"));
    } else if (e.key === "sonora:playlists") {
      window.dispatchEvent(new CustomEvent("sonora:playlists-changed"));
    } else if (e.key === "sonora:browseCategories") {
      renderMetadataNav();
    } else if (e.key === "sonora:smartNavItems") {
      renderSmartNav();
    } else if (e.key === FAVORITES_STARS_KEY) {
      if (currentView === "smart:favorites") renderView(currentView);
    } else if (e.key === "sonora:libraryViewMode") {
      // Cambiar Lista/Cuadrícula desde Configuración se refleja al toque acá,
      // volviendo a renderizar lo que se esté viendo ahora mismo.
      renderView(currentView);
    } else if (e.key === "sonora:uiScale") {
      void applyUiScale(true);
    }
  });


  // --- Prevención de burn-in (punto 47) ---
  // Pensado para cuando la app queda de fondo, estática, en un monitor
  // secundario durante mucho tiempo: después de un rato sin actividad, se
  // activa un desplazamiento de unos pocos píxeles muy lento y sutil
  // (imperceptible en uso normal) para que los píxeles no queden fijos
  // siempre en el mismo lugar.
  const IDLE_MS_BEFORE_SHIFT = 5 * 60 * 1000;
  let idleTimer: number | undefined;
  // Punto 8 (ronda D): Configuración → Extras ahora tiene un switch real
  // para esto — antes estaba siempre activo, sin forma de apagarlo.
  function burnInPreventionEnabled(): boolean {
    return localStorage.getItem("sonora:burnInPrevention") !== "false";
  }
  // El desplazamiento es en pasos de píxeles ENTEROS y sin `transform`: una
  // animación de transformación fraccionaria dejaba el texto borroso y sin
  // brillo (se rasteriza en otra capa) y reiniciaba los desplazamientos.
  const BURN_IN_STEPS: [number, number][] = [[1, 0], [2, 1], [1, 2], [0, 1], [-1, 0], [-2, -1], [-1, -2], [0, -1]];
  let burnInStepTimer: number | undefined;
  let burnInShifted = false;
  function stopBurnInShift() {
    window.clearInterval(burnInStepTimer);
    if (!burnInShifted) return;
    burnInShifted = false;
    document.body.classList.remove("burn-in-shift");
    document.body.style.removeProperty("--burn-x");
    document.body.style.removeProperty("--burn-y");
  }
  function startBurnInShift() {
    burnInShifted = true;
    document.body.classList.add("burn-in-shift");
    let i = 0;
    const step = () => {
      const [x, y] = BURN_IN_STEPS[i++ % BURN_IN_STEPS.length];
      document.body.style.setProperty("--burn-x", `${x}px`);
      document.body.style.setProperty("--burn-y", `${y}px`);
    };
    step();
    burnInStepTimer = window.setInterval(step, 20000);
  }
  function armIdleTimer() {
    stopBurnInShift();
    window.clearTimeout(idleTimer);
    if (!burnInPreventionEnabled()) return;
    idleTimer = window.setTimeout(startBurnInShift, IDLE_MS_BEFORE_SHIFT);
  }
  ["mousemove", "mousedown", "keydown", "wheel"].forEach((evt) =>
    window.addEventListener(evt, armIdleTimer, { passive: true })
  );
  armIdleTimer();
  window.addEventListener("storage", (e) => {
    if (e.key === "sonora:burnInPrevention") armIdleTimer();
  });

  // --- Revisar cambios en la carpeta de música (punto 17) ---
  // Las carpetas se leen en cada vuelta: con la lista tomada una sola vez al abrir, una carpeta agregada
  // después quedaba fuera y el reescaneo automático BORRABA sus canciones de la biblioteca.
  let scanRunning = false;
  let scanAgain = false;
  const rescanLibrary = async () => {
    // Un cambio que llega a mitad de un escaneo se revisa al terminar, nunca dos escaneos a la vez.
    if (scanRunning) {
      scanAgain = true;
      return;
    }
    scanRunning = true;
    try {
      do {
        scanAgain = false;
        const roots = readLibraryRoots();
        if (roots.length > 0) await api.scanLibrary(roots);
      } while (scanAgain);
    } catch (err) {
      console.error("Sonora: no se pudo escanear:", err);
    } finally {
      scanRunning = false;
    }
  };
  void rescanLibrary(); // siempre al iniciar, silencioso
  // watcher.rs: avisa en segundos cuando entra, sale o cambia una canción en las carpetas.
  void listen("library-changed", () => void rescanLibrary());
  installDropImport({ playFiles: openExternalFiles, rescan: rescanLibrary });
  installScrobbler();
  installFavoriteListImport();
  if ((localStorage.getItem("sonora:rescanMode") ?? "startup") === "interval") {
    const intervalSecs = Number(localStorage.getItem("sonora:rescanIntervalSecs") ?? "120");
    setInterval(rescanLibrary, Math.max(10, intervalSecs) * 1000);
  }

  // Punto (ronda E): las playlists inteligentes se recalculan solas cada
  // vez que termina un reescaneo (nuevas canciones, canciones borradas,
  // metadata editada), sin que haga falta abrir Configuración para eso.
  api.onScanProgress((p) => {
    if (p.scanned >= p.totalCandidates) void refreshAllSmartPlaylists();
  });
}

// La ventana principal nace transparente y solo muestra la pantalla de carga; la
// app se destapa recién con la primera pantalla dibujada y las fuentes cargadas.
/** Cuánto se ve, como mínimo, la animación de carga antes de mostrar la app (salvo «Abrir rápido»). */
const MIN_BOOT_MS = 2700;

async function signalAppReady() {
  if (new URLSearchParams(window.location.search).get("view") === "settings") return;
  void api.startupLog("bootstrap terminado").catch(() => {});
  try {
    await Promise.race([
      Promise.all([document.fonts.ready, firstContentReady]),
      new Promise((r) => setTimeout(r, 2500)),
    ]);
  } catch {
    /* sin fuentes no se espera más */
  }
  void api.startupLog("fuentes y primera vista listas").catch(() => {});
  // Ya cargó y armó todo (lo que bloquea el hilo): ahora sí arranca la animación de la pantalla de carga.
  (window as unknown as { __bootGo?: () => void }).__bootGo?.();
  // La barra de la pantalla de carga da una sola vuelta si ya está todo listo (ver index.html).
  (window as unknown as { __bootLoaded?: boolean }).__bootLoaded = true;
  // Una ventana oculta no dibuja cuadros de animación: esperar uno sin tope
  // dejaba la app sin mostrarse hasta que saltaba el plan B de Rust (12 s).
  await Promise.race([
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    new Promise((r) => setTimeout(r, 120)),
  ]);
  let fastOpen = false;
  try {
    fastOpen = localStorage.getItem("sonora:fastOpen") === "true";
  } catch {
    /* sin almacenamiento: animación completa */
  }
  // «Al abrir Sonora»: el mini o la consola. La bienvenida va antes.
  const startMode = needsWelcome() ? "normal" : getStartMode();
  if (startMode !== "normal") fastOpen = true;
  // Ventana opaca (modo ligero o sin compositor) o equipo modesto: sin la espera para ver la animación completa;
  // abrir ya es lo que importa y esa animación cuesta CPU.
  if (document.documentElement.classList.contains("no-comp") || document.body.classList.contains("is-light")) fastOpen = true;
  // Rust muestra la ventana y recién entonces responde: la entrada de la interfaz (filas que cargan de arriba
  // hacia abajo, paneles que se deslizan) empieza a la vista.
  await blankBootCard();
  await api.appReady().catch(() => {});
  // La carga se anima dentro de esta misma página, así que la espera mínima
  // para verla completa la hace la interfaz.
  if (!fastOpen) {
    const t0 = (window as unknown as { __bootT0?: number }).__bootT0 ?? 0;
    const left = MIN_BOOT_MS - (performance.now() - t0);
    if (left > 0) await new Promise((r) => setTimeout(r, left));
  }
  // Primer uso: la bienvenida se arma ANTES de destapar la app, así la biblioteca vacía nunca se ve.
  await showWelcomeBeforeReveal();
  if (startMode === "normal") revealApp();
  else await revealInMode(startMode);
  // Aviso de fin de año ("tu Unwrapped está listo"): un rato después de abrir, sin pisar la entrada.
  window.setTimeout(() => void maybeShowUnwrappedInvite(), 3500);
  // Novedades de la versión (solo la primera vez que se abre una versión nueva).
  window.setTimeout(() => void maybeShowWhatsNew(), 2500);
  // Aviso de versión nueva (y revisión cada pocas horas mientras esté abierta).
  startUpdateWatch();
}

/** Ventana opaca: `appReady` la agranda, y durante un cuadro lo ya pintado (la tarjeta centrada en la ventanita)
 * queda arriba a la izquierda. Se deja solo el fondo liso antes de agrandar. */
async function blankBootCard() {
  if (!document.documentElement.classList.contains("no-comp")) return;
  const panel = document.querySelector<HTMLElement>("#boot-overlay .boot-panel");
  if (!panel) return;
  panel.style.background = "#0a0a10";
  for (const child of panel.children) (child as HTMLElement).style.visibility = "hidden";
  await Promise.race([
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    new Promise((r) => setTimeout(r, 100)),
  ]);
}

/** Abre directamente en el mini o en la consola: se cambia con la capa de arranque todavía encima, así la
 * ventana grande no llega a verse. */
async function revealInMode(mode: "mini" | "console") {
  await Promise.race([
    mode === "mini"
      ? new Promise<void>((done) => window.dispatchEvent(new CustomEvent("sonora:request-compact-mode", { detail: done })))
      : Promise.resolve(window.dispatchEvent(new CustomEvent("sonora:open-console"))),
    new Promise((r) => setTimeout(r, 2500)),
  ]);
  // La consola se carga la primera vez: se espera a que esté puesta.
  for (let i = 0; mode === "console" && i < 100 && !document.querySelector(".console"); i++) await new Promise((r) => setTimeout(r, 20));
  markAppShown();
  document.body.classList.remove("is-booting");
  document.documentElement.classList.remove("booting");
  document.getElementById("boot-overlay")?.remove();
  (window as unknown as { __stopBootWaves?: () => void }).__stopBootWaves?.();
}

/** Primer uso: abre la bienvenida y espera (poco) a que esté en pantalla, para destapar la app ya con ella encima. */
async function showWelcomeBeforeReveal() {
  if (!maybeShowWelcome()) return;
  for (let i = 0; i < 40 && !document.querySelector(".welcome"); i++) await new Promise((r) => setTimeout(r, 20));
}

/**
 * La ventana ya se ve con la capa de arranque (el panel de carga, igual que la
 * ventanita). De ahí la interfaz se expande hasta ocupar toda la ventana: el
 * panel se disuelve mientras la app crece desde su mismo rectángulo.
 */
function revealApp() {
  const html = document.documentElement;
  const overlay = document.getElementById("boot-overlay");
  const shell = document.querySelector<HTMLElement>(".app-shell");
  const finish = () => {
    document.body.classList.remove("is-booting");
    html.classList.remove("booting");
    shell?.style.removeProperty("clip-path");
    overlay?.remove();
    (window as unknown as { __stopBootWaves?: () => void }).__stopBootWaves?.();
  };
  const k = speedFactor();
  markAppShown();
  // Ventana opaca (ver LITE_RENDER) o modo ligero: sin animación de apertura (ya está todo listo, sin 820 ms de recorte).
  const plain = html.classList.contains("no-comp") || document.body.classList.contains("is-light");
  if (!shell || !overlay || k === 0 || plain) {
    finish();
    return;
  }
  const w = window.innerWidth;
  const h = window.innerHeight;
  const panel = overlay.querySelector<HTMLElement>(".boot-panel");
  const stage = overlay.querySelector<HTMLElement>(".boot-stage");
  const shadow = overlay.querySelector<HTMLElement>(".boot-shadow");
  const px = Math.max(0, (w - 520) / 2);
  const py = Math.max(0, (h - 300) / 2);
  const from = `inset(${py}px ${px}px ${py}px ${px}px round 14px)`;
  const filled = document.body.classList.contains("is-window-filled");
  const to = `inset(0px 0px 0px 0px round ${filled ? 0 : 10}px)`;
  const easing = "cubic-bezier(0.2, 0.7, 0.1, 1)";
  const duration = 820 * k;
  // Un solo objeto que crece: la interfaz y el panel de carga se recortan al
  // mismo rectángulo, que va de la ventanita a la ventana entera. El panel se
  // disuelve por dentro (primero la palabra, después el fondo), sin escalarse
  // ni cambiar de forma aparte.
  shell.style.clipPath = from;
  document.body.classList.remove("is-booting");
  const grow = shell.animate([{ clipPath: from }, { clipPath: to }], { duration, easing, fill: "forwards" });
  panel?.animate([{ clipPath: from }, { clipPath: to }], { duration, easing, fill: "forwards" });
  panel?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 560 * k, delay: 140 * k, easing: "ease-in", fill: "forwards" });
  stage?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240 * k, easing: "ease-out", fill: "forwards" });
  shadow?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260 * k, easing: "ease-out", fill: "forwards" });
  grow.onfinish = finish;
  grow.oncancel = finish;
  // Seguro: la capa no puede quedar encima de la app.
  window.setTimeout(finish, 1800 * k + 400);
}

installErrorReporter();
installSystemThemeSync();
installSmoothScroll();
bootstrap()
  .catch((err) => console.error("Error al iniciar:", err))
  .finally(() => void signalAppReady());
