import { api } from "./lib/invoke";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { applyActiveTheme, applyMiniPlayerTheme } from "./lib/theme-engine";
import { icon } from "./lib/icons";
import { createPlayerBar } from "./components/player-bar";
import { createTitleBar } from "./components/title-bar";
import { renderLibraryPage } from "./pages/library";
import { renderSettingsPage } from "./pages/settings";
import { createSidePanel } from "./components/side-panel";
import { getVisiblePlaylists } from "./lib/playlists-store";
import { setAppearanceVar, loadAllCustomFontFaces } from "./lib/appearance-store";
import { store, setKnownPosition, recomputeShuffleOrderIfActive } from "./lib/store";
import { startSessionAutoSave, loadSession, getRememberSession, getAutoResumePlayback } from "./lib/session-store";
import { reapplyPersistedEq } from "./lib/eq-store";
import { getBrowseCategories, getBrowseFieldDef } from "./lib/browse-categories-config";
import { getSmartNavItems, getSmartNavDef } from "./lib/smart-nav-config";
import { refreshAllSmartPlaylists } from "./lib/smart-playlist-store";
import { setupMouseNavTracker } from "./lib/mouse-nav-tracker";

type ViewId = string | { playlistId: string } | { by: string; value: string };

/// Punto 12: Configuración vive en su propia ventana del sistema operativo
/// (ver `open_settings_window` en Rust) para poder tenerla abierta junto a
/// la ventana principal y ver los cambios reflejados ahí en vivo, en vez
/// de navegar de ida y vuelta dentro de la misma ventana. Esta ventana
/// carga el mismo `index.html`, así que el arranque se bifurca acá según
/// el parámetro de la URL con la que Rust la abrió.
async function bootstrapSettingsWindow() {
  loadAllCustomFontFaces();
  await applyActiveTheme();
  // Punto (bloque de personalización, ronda H): un borde sutil para poder
  // distinguir de un vistazo esta ventana de la principal (mismo tema,
  // misma paleta — a veces se confundían al tener varias ventanas
  // superpuestas).
  document.body.classList.add("is-settings-window");
  const app = document.querySelector<HTMLDivElement>("#app")!;
  app.innerHTML = `
    <div class="settings-window__titlebar" data-tauri-drag-region>
      <span class="settings-window__titlebar-label" data-tauri-drag-region>Configuración</span>
      <button class="titlebar__btn titlebar__btn--close" id="settings-window-close" title="Cerrar">${icon("x", 14)}</button>
    </div>
    <main class="main-view settings-window-view" id="settings-window-main"></main>
  `;
  renderSettingsPage(app.querySelector<HTMLDivElement>("#settings-window-main")!);
  // Punto 3 (octava ronda): decorations:false le saca a esta ventana la
  // barra de título nativa (con minimizar/maximizar) — acá se la reemplaza
  // por una mínima, solo con el botón de cerrar. Cerrar de acá dispara el
  // mismo CloseRequested interceptado en Rust (que la esconde en vez de
  // destruirla, ver lib.rs), así que basta con pedir el cierre normal.
  app.querySelector<HTMLButtonElement>("#settings-window-close")!.addEventListener("click", () => {
    void getCurrentWindow().close();
  });

  // La ventana principal puede cambiar de tema mientras esta está abierta
  // (y viceversa) — localStorage es compartido entre ventanas de la misma
  // app, y el evento "storage" avisa a las OTRAS ventanas cuando cambia
  // (nunca a la que hizo el cambio, por eso no hace falta filtrar acá).
  window.addEventListener("storage", (e) => {
    if (e.key === "sonora:lastThemeId" || e.key === "sonora:importedThemes") applyActiveTheme();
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

async function bootstrap() {
  setupMouseNavTracker();
  migrateLegacySettings();
  if (new URLSearchParams(window.location.search).get("view") === "settings") {
    return bootstrapSettingsWindow();
  }
  loadAllCustomFontFaces();
  const savedIconPath = localStorage.getItem("sonora:customIconPath");
  if (savedIconPath) {
    getCurrentWindow()
      .setIcon(savedIconPath)
      .catch(() => {
        /* si el archivo se movió o se borró, seguimos con el ícono default */
      });
  }

  const app = document.querySelector<HTMLDivElement>("#app")!;
  app.innerHTML = `
    <div class="app-shell">
      <nav class="sidebar">
        <div class="sidebar__resize-handle" id="sidebar-resize" title="Arrastrar para cambiar el ancho"></div>
        <div id="nav-items"></div>
        <div class="sidebar__section-label" id="metadata-nav-label">Ver por</div>
        <div id="metadata-nav-items"></div>
        <div class="sidebar__section-label" id="smart-nav-label">Inteligentes</div>
        <div id="smart-nav-items"></div>
        <div class="sidebar__section-label">Playlists</div>
        <div id="playlist-nav-items"></div>
        <div class="sidebar__spacer"></div>
        <div id="settings-nav-item"></div>
      </nav>
      <main class="main-view" id="main-view"></main>
      <div id="side-panel-slot"></div>
    </div>
  `;

  app.querySelector(".app-shell")!.prepend(createTitleBar());

  const sidebarResizeHandle = app.querySelector<HTMLDivElement>("#sidebar-resize")!;
  const sidebarEl = app.querySelector<HTMLElement>(".sidebar")!;
  let draggingSidebar = false;
  sidebarResizeHandle.addEventListener("pointerdown", (e) => {
    draggingSidebar = true;
    sidebarResizeHandle.classList.add("is-dragging");
    sidebarResizeHandle.setPointerCapture(e.pointerId);
  });
  sidebarResizeHandle.addEventListener("pointermove", (e) => {
    if (!draggingSidebar) return;
    const width = e.clientX - sidebarEl.getBoundingClientRect().left;
    document.documentElement.style.setProperty("--sidebar-width", `${Math.min(320, Math.max(160, width))}px`);
  });
  const endSidebarDrag = (e: PointerEvent) => {
    if (!draggingSidebar) return;
    draggingSidebar = false;
    sidebarResizeHandle.classList.remove("is-dragging");
    const width = e.clientX - sidebarEl.getBoundingClientRect().left;
    setAppearanceVar("sidebarWidth", Math.min(320, Math.max(160, width)));
  };
  sidebarResizeHandle.addEventListener("pointerup", endSidebarDrag);
  sidebarResizeHandle.addEventListener("pointercancel", endSidebarDrag);
  app.querySelector<HTMLDivElement>("#side-panel-slot")!.replaceWith(createSidePanel());

  const navContainer = app.querySelector<HTMLDivElement>("#nav-items")!;
  const metadataNavContainer = app.querySelector<HTMLDivElement>("#metadata-nav-items")!;
  const smartNavContainer = app.querySelector<HTMLDivElement>("#smart-nav-items")!;
  const playlistNavContainer = app.querySelector<HTMLDivElement>("#playlist-nav-items")!;
  const settingsNavSlot = app.querySelector<HTMLDivElement>("#settings-nav-item")!;
  const mainView = app.querySelector<HTMLDivElement>("#main-view")!;
  app.querySelector(".app-shell")!.appendChild(createPlayerBar());

  // Recordar canción, cola y segundo exacto entre cierres — por defecto
  // arranca pausada justo donde se dejó, no reproduciendo sola de golpe
  // (punto 105: ambas cosas — si recordar sesión, y si retomar reproducción
  // sola — son configurables desde Configuración → Biblioteca).
  startSessionAutoSave();
  const savedSession = getRememberSession() ? loadSession() : null;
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
    api
      .playTrack(track.path, store.get().volume, !autoResume)
      .then(() => api.seekTo(savedSession.positionSecs))
      .then(() => setKnownPosition(savedSession.positionSecs))
      .then(() => reapplyPersistedEq())
      .catch(() => {
        /* el archivo pudo haberse movido o borrado desde la última vez */
      });
  }

  function setActiveNav(matchId: string) {
    document.querySelectorAll(".nav-item").forEach((el) => {
      el.classList.toggle("is-active", el.getAttribute("data-nav-id") === matchId);
    });
  }

  function playViewEnterAnimation() {
    mainView.classList.remove("view-enter");
    void mainView.offsetWidth; // fuerza reflow para poder re-disparar la misma animación seguidas veces
    mainView.classList.add("view-enter");
  }

  // Punto 2 (ronda H): cada vista de biblioteca deja un listener de
  // "scan-progress" vivo (evento del backend, no depende del DOM) — sin
  // desengancharlo antes de montar la próxima vista, se iban acumulando
  // uno por cada visita a una vista distinta, todos actuando sobre tablas
  // que ya no estaban en pantalla (síntoma: cosas como "Redescubrimientos"
  // comportándose distinto según desde dónde se hubiera llegado a ella).
  let currentViewCleanup: (() => void) | null = null;

  async function renderView(view: ViewId) {
    currentViewCleanup?.();
    currentViewCleanup = null;
    playViewEnterAnimation();
    let cleanup: (() => void) | undefined;
    if (typeof view === "string") {
      setActiveNav(view);
      if (view === "library") cleanup = await renderLibraryPage(mainView, { groupBy: null });
      else if (view === "settings") renderSettingsPage(mainView);
      else if (view.startsWith("by:")) cleanup = await renderLibraryPage(mainView, { groupBy: view.slice(3) });
      else if (view.startsWith("smart:"))
        cleanup = await renderLibraryPage(mainView, {
          smartPlaylist: view.slice(6) as "top" | "recent" | "forgotten" | "favorites" | "unplayed",
        });
      else cleanup = await renderLibraryPage(mainView, { groupBy: null });
    } else if ("by" in view) {
      setActiveNav(`by:${view.by}`);
      cleanup = await renderLibraryPage(mainView, { groupBy: view.by, selectGroupValue: view.value });
    } else {
      setActiveNav(`playlist:${view.playlistId}`);
      cleanup = await renderLibraryPage(mainView, { playlistId: view.playlistId });
    }
    currentViewCleanup = cleanup ?? null;
  }

  const libraryBtn = document.createElement("button");
  libraryBtn.className = "nav-item";
  libraryBtn.dataset.navId = "library";
  libraryBtn.innerHTML = `${icon("layoutGrid", 18)}<span>Biblioteca</span>`;
  libraryBtn.addEventListener("click", () => renderView("library"));
  navContainer.appendChild(libraryBtn);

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
      btn.addEventListener("click", () => renderView(`smart:${id}`));
      smartNavContainer.appendChild(btn);
    }
  }
  renderSmartNav();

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
      btn.addEventListener("click", () => renderView(`by:${field}`));
      metadataNavContainer.appendChild(btn);
    }
  }
  renderMetadataNav();

  function renderPlaylistNav() {
    playlistNavContainer.innerHTML = "";
    const playlists = getVisiblePlaylists();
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
      }</span><span>${pl.name}</span>`;
      btn.addEventListener("click", () => renderView({ playlistId: pl.id }));
      playlistNavContainer.appendChild(btn);
    }
  }
  renderPlaylistNav();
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
    setTimeout(() => {
      const playlistId = store.get().currentPlaylistId;
      if (playlistId && getVisiblePlaylists().some((p) => p.id === playlistId)) {
        renderView({ playlistId });
      } else {
        renderView("library");
      }
      store.set({ selectedTrackId: track.id });
      let attempts = 0;
      const tryScroll = () => {
        const row = mainView.querySelector<HTMLElement>(".track-row.is-selected");
        if (row) {
          row.scrollIntoView({ block: "center", behavior: "smooth" });
        } else if (++attempts < 40) {
          requestAnimationFrame(tryScroll);
        }
      };
      requestAnimationFrame(tryScroll);
    }, 0);
  });

  let cinema: { open: () => void; close: () => void } | null = null;
  window.addEventListener("sonora:open-cinema", async () => {
    // Punto 3 (reporte del usuario): el mismo atajo que abre el modo cine
    // ahora también lo cierra si ya está abierto, en vez de ser solo
    // Escape — mismo criterio "toggle" que otros atajos de la app (ej.
    // mini-reproductor).
    if (document.querySelector(".cinema")) {
      cinema?.close();
      return;
    }
    if (!cinema) {
      const { createCinemaMode } = await import("./components/cinema");
      cinema = createCinemaMode();
    }
    cinema.open();
  });

  await applyActiveTheme();

  // Punto 12: Configuración vive en su propia ventana — localStorage es
  // compartido entre ventanas de la app, y "storage" avisa a esta ventana
  // cuando algo cambia DESDE la otra, para que se vea reflejado en el
  // momento sin tener que ir y volver.
  window.addEventListener("storage", (e) => {
    if (!e.key) return;
    if (e.key.startsWith("sonora:appearance:")) {
      applyActiveTheme();
      window.dispatchEvent(new CustomEvent("sonora:appearance-var-changed", { detail: e.key.replace("sonora:appearance:", "") }));
    } else if (e.key === "sonora:lastThemeId" || e.key === "sonora:importedThemes") {
      applyActiveTheme();
    } else if (e.key === "sonora:miniPlayerThemeId") {
      // Punto J (skins): si están cambiando el skin propio del
      // mini-reproductor desde Configuración mientras ya estamos
      // minimizados a ese modo, se ve reflejado al toque.
      if (document.body.classList.contains("compact-mode")) applyMiniPlayerTheme();
    } else if (e.key === "sonora:showSeekDial") {
      window.dispatchEvent(new CustomEvent("sonora:seek-dial-config-changed"));
    } else if (e.key === "sonora:playerBarButtonVisibility") {
      window.dispatchEvent(new CustomEvent("sonora:button-visibility-changed"));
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
    }
  });

  // Puntos 46/48: nada de menú contextual del navegador.
  window.addEventListener("contextmenu", (e) => e.preventDefault());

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
  function armIdleTimer() {
    document.body.classList.remove("burn-in-shift");
    window.clearTimeout(idleTimer);
    if (!burnInPreventionEnabled()) return;
    idleTimer = window.setTimeout(() => {
      document.body.classList.add("burn-in-shift");
    }, IDLE_MS_BEFORE_SHIFT);
  }
  ["mousemove", "mousedown", "keydown", "wheel"].forEach((evt) =>
    window.addEventListener(evt, armIdleTimer, { passive: true })
  );
  armIdleTimer();
  window.addEventListener("storage", (e) => {
    if (e.key === "sonora:burnInPrevention") armIdleTimer();
  });

  // --- Revisar cambios en la carpeta de música (punto 17) ---
  const libraryRoots: string[] = JSON.parse(localStorage.getItem("sonora:libraryRoots") ?? "[]");
  if (libraryRoots.length > 0) {
    api.scanLibrary(libraryRoots); // siempre al iniciar, silencioso
    const mode = localStorage.getItem("sonora:rescanMode") ?? "startup";
    if (mode === "interval") {
      const intervalSecs = Number(localStorage.getItem("sonora:rescanIntervalSecs") ?? "120");
      setInterval(() => api.scanLibrary(libraryRoots), Math.max(10, intervalSecs) * 1000);
    }
  }

  // Punto (ronda E): las playlists inteligentes se recalculan solas cada
  // vez que termina un reescaneo (nuevas canciones, canciones borradas,
  // metadata editada), sin que haga falta abrir Configuración para eso.
  api.onScanProgress((p) => {
    if (p.scanned >= p.totalCandidates) void refreshAllSmartPlaylists();
  });
}

bootstrap();
