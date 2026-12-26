import { listen } from "@tauri-apps/api/event";
import { appliedZoom } from "../lib/ui-scale-apply";
import { refreshScreenRoom } from "../lib/screen-room";
import { playCloseAnimation } from "../lib/close-animation";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize, PhysicalPosition } from "@tauri-apps/api/dpi";
import { icon } from "../lib/icons";
import { getMiniPlayerConfig } from "../lib/mini-player-config";
import { getMiniSkin, MINI_SKIN_CHANGED, MINI_SKIN_KEY } from "../lib/mini-skin";
import { mountMiniPlayer, type MiniFit, type MiniPlayer } from "./mini-player";
import { api } from "../lib/invoke";
import { getTitlebarConfig, type TitlebarExtraId } from "../lib/titlebar-config";
import { exitAppFullscreen, isAppFullscreen } from "../lib/fullscreen";
import { scaledNormalSize } from "../lib/ui-scale-config";

// Punto 103: HTML de cada botón opcional de la barra de título — separado
// del template principal para poder armar solo los que estén activos en
// getTitlebarConfig().visible.
const TITLEBAR_EXTRA_HTML: Record<TitlebarExtraId, string> = {
  pin: `<button class="titlebar__btn titlebar__btn--pin" id="tb-pin" title="Mantener siempre visible">${icon("pin", 14)}</button>`,
  settings: `<button class="titlebar__btn" id="tb-settings" title="Configuración">${icon("settings", 14)}</button>`,
  cinema: `<button class="titlebar__btn" id="tb-cinema-shortcut" title="Modo cine">${icon("maximize", 14)}</button>`,
  mini: `<button class="titlebar__btn" id="tb-mini" title="Mini reproductor" aria-label="Mini reproductor">${icon("pictureInPicture2", 14)}</button>`,
  console: `<button class="titlebar__btn" id="tb-console" title="Modo consola" aria-label="Modo consola">${icon("tv", 14)}</button>`,
};

export function createTitleBar(): HTMLElement {
  const appWindow = getCurrentWindow();
  const el = document.createElement("div");
  el.className = "titlebar";
  el.innerHTML = `
    <div class="titlebar__brand" data-tauri-drag-region>Sonora<span>.</span></div>
    <div class="titlebar__spacer" data-tauri-drag-region></div>
    <div class="titlebar__controls">
      <div class="titlebar__extras" style="display:contents"></div>
      <button class="titlebar__btn" id="tb-minimize" title="Minimizar" aria-label="Minimizar">${icon("minus", 16)}</button>
      <button class="titlebar__btn" id="tb-maximize" title="Maximizar" aria-label="Maximizar">${icon("square", 14)}</button>
      <button class="titlebar__btn titlebar__btn--close" id="tb-close" title="Cerrar" aria-label="Cerrar">${icon("x", 16)}</button>
    </div>
  `;

  const maximizeBtn = el.querySelector<HTMLButtonElement>("#tb-maximize")!;

  async function updateMaximizeIcon() {
    const isMax = await appWindow.isMaximized();
    maximizeBtn.innerHTML = icon(isMax ? "copy" : "square", 14);
    // Restaurar usa el dibujo de «copiar», pero con su propio movimiento (las dos ventanas se separan).
    if (isMax) maximizeBtn.querySelector("svg")?.setAttribute("data-anim", "restore");
    maximizeBtn.title = isMax ? "Restaurar" : "Maximizar";
    maximizeBtn.setAttribute("aria-label", maximizeBtn.title);
  }
  updateMaximizeIcon();
  appWindow.onResized(() => updateMaximizeIcon());

  // En pantalla completa la barra sigue a la vista: arrastrarla (o hacer doble clic) sale de la pantalla
  // completa, como se espera de una barra de título.
  let fullscreen = false;
  const syncFullscreen = () =>
    void Promise.all([appWindow.isFullscreen().catch(() => false), isAppFullscreen().catch(() => false)]).then(([a, b]) => (fullscreen = a || b));
  syncFullscreen();
  appWindow.onResized(syncFullscreen);
  el.addEventListener("mousedown", (e) => {
    if (!fullscreen || inCompactMode || e.button !== 0 || !(e.target as HTMLElement).hasAttribute("data-tauri-drag-region")) return;
    // Que no llegue al arrastre de Tauri: en pantalla completa no hace nada.
    e.preventDefault();
    e.stopPropagation();
    if (e.detail === 2) return void exitAppFullscreen();
    const { screenX, screenY } = e;
    const stop = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", stop);
    };
    const move = (m: MouseEvent) => {
      if (Math.hypot(m.screenX - screenX, m.screenY - screenY) < 4) return;
      stop();
      void (async () => {
        await exitAppFullscreen();
        // Maximizada, al arrastrarla el sistema la restaura justo bajo el puntero.
        if (!(await appWindow.isMaximized())) await appWindow.toggleMaximize();
        await appWindow.startDragging();
      })().catch((err) => console.error(err));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop);
  });

  let pinned = false;
  let inCompactMode = false;

  async function togglePin(pinBtn: HTMLButtonElement) {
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
  }

  // Los botones opcionales se vuelven a armar cuando cambian en Configuración.
  const extras = el.querySelector<HTMLDivElement>(".titlebar__extras")!;
  function paintExtras() {
    extras.innerHTML = getTitlebarConfig().visible.map((id) => TITLEBAR_EXTRA_HTML[id] ?? "").join("");
    const pin = extras.querySelector<HTMLButtonElement>("#tb-pin");
    pin?.classList.toggle("is-active", pinned);
    pin?.addEventListener("click", () => void togglePin(pin));
    extras.querySelector("#tb-mini")?.addEventListener("click", () => void enterCompactMode());
    extras.querySelector("#tb-console")?.addEventListener("click", () => window.dispatchEvent(new CustomEvent("sonora:open-console")));
    extras.querySelector("#tb-settings")?.addEventListener("click", () => void api.openSettingsWindow());
    const cinema = extras.querySelector("#tb-cinema-shortcut");
    cinema?.addEventListener("pointerenter", () => window.dispatchEvent(new CustomEvent("sonora:prewarm-cinema")));
    cinema?.addEventListener("click", () => window.dispatchEvent(new CustomEvent("sonora:open-cinema")));
  }
  paintExtras();
  window.addEventListener("sonora:titlebar-config-changed", paintExtras);

  // El mini reproductor: el propio, o la skin de Winamp elegida para él.
  let mini: MiniPlayer | null = null;
  let mountedSkin: string | null = null;
  let entering = false;
  let wasMaximized = false;
  // Tamaño que tenía la ventana grande antes del mini, sin la escala (así vale aunque se cambie mientras tanto).
  let sizeBefore: { width: number; height: number } | null = null;

  function miniSize(): { width: number; height: number } {
    const size = mini!.size();
    return { width: size.width * appliedZoom(), height: size.height * appliedZoom() };
  }

  /** La skin elegida, ya cargada; `null` si es el mini propio o no se puede leer. El código solo se trae aquí. */
  async function loadSkin() {
    const theme = getMiniSkin();
    if (!theme) return null;
    const picture = theme.assets[0]?.image_path;
    if (!picture) return null;
    if (theme.source === "WmpWmz") {
      const [{ mountWmzPlayer }, bytes] = await Promise.all([import("./wmz-player"), api.wmzSkinBytes(picture)]);
      // Como archivo, las ventanas de la skin comparten una sola copia en vez de llevarse cada una la suya.
      const file = new Blob([bytes]);
      return { id: theme.id, mount: () => mountWmzPlayer(theme.id, picture, file, (fit) => void fitCompactWindow(fit)) };
    }
    if (theme.source === "WinampWal") {
      const [{ mountWalPlayer }, bytes] = await Promise.all([import("./wal-player"), api.walSkinBytes(picture)]);
      return { id: theme.id, mount: () => mountWalPlayer(new Uint8Array(bytes), (fit) => void fitCompactWindow(fit)) };
    }
    const [{ mountWebampPlayer }, zip] = await Promise.all([import("./webamp-player"), api.winampSkinZip(picture)]);
    const skin = new Uint8Array(zip);
    return { id: theme.id, mount: () => mountWebampPlayer(skin, (fit) => void fitCompactWindow(fit)) };
  }

  function mountMini(skin: Awaited<ReturnType<typeof loadSkin>>) {
    mountedSkin = skin?.id ?? null;
    try {
      mini = skin ? skin.mount() : mountMiniPlayer((fit) => void fitCompactWindow(fit));
    } catch (err) {
      // Una skin que no se puede abrir no deja la ventana vacía: queda el mini reproductor propio.
      console.error("No se pudo abrir la skin:", err);
      mountedSkin = null;
      mini = mountMiniPlayer((fit) => void fitCompactWindow(fit));
    }
  }

  /** El tamaño que tiene ahora la ventana del mini. */
  let shown: { width: number; height: number } | null = null;

  /** El aumento cambia el dibujo al momento, pero la ventana tarda un poco más: hasta que llega, se sigue viendo al
   * tamaño de ella. Si no, al agrandar salía cortado un instante y al encoger saltaba dos veces. */
  function holdScale() {
    const size = mini && shown && miniSize();
    const k = size ? shown!.width / size.width : 1;
    // Solo un aumento parejo: abrir un panel cambia la forma y ahí no hay nada que sostener.
    const hold = size && Math.abs(k - 1) > 0.001 && Math.abs(k - shown!.height / size.height) < 0.02;
    document.body.style.transformOrigin = hold ? "0 0" : "";
    document.body.style.transform = hold ? `scale(${k})` : "";
  }

  /** Avisa cuando la página ya tiene ese ancho (px lógicos), en el mismo cuadro en que lo recibe. */
  function whenWindowIs(width: number, then: () => void): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        window.removeEventListener("resize", check);
        window.clearTimeout(limit);
        then();
        resolve();
      };
      const check = () => Math.abs(window.innerWidth * appliedZoom() - width) < 2 && done();
      // Si el sistema la recorta o no la cambia, no llega: se sigue igual.
      const limit = window.setTimeout(done, 250);
      window.addEventListener("resize", check);
      check();
    });
  }

  /** De una en una: dos cambios de tamaño seguidos (una skin que abre varias ventanas, la rueda) se pisaban. */
  let fitting = Promise.resolve();
  let queued: MiniFit | null = null;
  function fitCompactWindow(fit: MiniFit = "place"): Promise<void> {
    // Antes de que se pinte el aumento nuevo.
    if (fit === "zoom") holdScale();
    // Con uno ya esperando su turno, basta con ese: medirá lo último. Manda el que recoloca.
    if (queued) {
      if (fit === "place") queued = fit;
      return fitting;
    }
    queued = fit;
    fitting = fitting
      .then(() => {
        const next = queued!;
        queued = null;
        return resizeCompactWindow(next);
      })
      .catch((err) => console.error(err));
    return fitting;
  }

  /** `place`: va a su sitio (esquina elegida, o centrada donde estaba). `grow`: cambió desde dentro de una skin y
   * crece sin moverse. `zoom`: Ctrl + rueda, crece alrededor de su centro. */
  async function resizeCompactWindow(fit: MiniFit) {
    if (!inCompactMode || !mini) return;
    const { width, height } = miniSize();
    const cfg = getMiniPlayerConfig();
    const corner = mountedSkin ? cfg.skinCorner : cfg.corner;
    const keepCenter = fit === "zoom" || (fit === "place" && corner === "here");
    // Se fija el tamaño con mínimo = máximo en vez de "no redimensionable": en Linux, una ventana no
    // redimensionable no baja de 200 px de alto y el diseño "Tira" quedaba con una franja vacía debajo.
    const size = new LogicalSize(width, height);
    await appWindow.setMinSize(null);
    await appWindow.setMaxSize(null);
    // En Wayland quien sujeta la ventana mientras cambia de tamaño es KWin; en el resto se recoloca aquí.
    await api.anchorWindow(fit === "zoom" ? "pointer" : keepCenter ? "center" : fit === "grow" ? "corner" : "off").catch((err) => console.error(err));
    const before = keepCenter ? await windowCenter() : null;
    const arrived = whenWindowIs(width, () => {
      shown = { width, height };
      holdScale();
    });
    await appWindow.setSize(size);
    await appWindow.setMinSize(size);
    await appWindow.setMaxSize(size);
    await arrived;
    if (before) {
      const after = await appWindow.outerSize();
      await appWindow.setPosition(new PhysicalPosition(Math.round(before.x - after.width / 2), Math.round(before.y - after.height / 2)));
    }
    if (fit === "place") await api.arrangeWindow(corner === "free" || corner === "here" ? "keep" : corner, cfg.onTop, width, height).catch((err) => console.error(err));
  }

  async function windowCenter() {
    const [at, size] = [await appWindow.outerPosition(), await appWindow.outerSize()];
    return { x: at.x + size.width / 2, y: at.y + size.height / 2 };
  }

  async function enterCompactMode() {
    if (entering) return;
    entering = true;
    // A la vista para poder saber desde fuera si se quedó a medias (scripts/windows-skins).
    document.body.dataset.miniBusy = "sí";
    try {
      await refreshScreenRoom();
      const skin = await loadSkin().catch((err) => {
        console.error("No se pudo abrir la skin:", err);
        return null;
      });
      inCompactMode = true;
      wasMaximized = await appWindow.isMaximized();
      sizeBefore = null;
      if (wasMaximized) {
        await appWindow.unmaximize();
      } else {
        const size = (await appWindow.innerSize()).toLogical(await appWindow.scaleFactor());
        sizeBefore = { width: size.width / appliedZoom(), height: size.height / appliedZoom() };
      }
      await appWindow.setMinSize(null);
      document.body.classList.add("compact-mode", "mini-on");
      void api.setMiniOpen(true).catch(() => {});
      mountMini(skin);
      window.dispatchEvent(new CustomEvent("sonora:compact-mode-changed"));
      await fitCompactWindow();
    } finally {
      delete document.body.dataset.miniBusy;
      entering = false;
    }
  }

  async function exitCompactMode() {
    inCompactMode = false;
    void api.setMiniOpen(false).catch(() => {});
    await api.anchorWindow("off").catch((err) => console.error(err));
    mini?.destroy();
    mini = null;
    shown = null;
    holdScale();
    document.body.classList.remove("compact-mode", "mini-on");
    window.dispatchEvent(new CustomEvent("sonora:compact-mode-changed"));
    await appWindow.setResizable(true);
    await appWindow.setMaxSize(null);
    // Vuelve al tamaño que tenía; si no se sabe (venía maximizada), al normal de la escala activa.
    const normalSize = sizeBefore
      ? { width: Math.round(sizeBefore.width * appliedZoom()), height: Math.round(sizeBefore.height * appliedZoom()) }
      : scaledNormalSize();
    // El tamaño y el mínimo los recorta Rust a la pantalla en la que está ahora.
    const [width, height] = await api.fitMainWindow(normalSize.width, normalSize.height);
    // Si el mini estaba en una esquina, la ventana grande se saldría de la pantalla: vuelve al centro.
    await api.arrangeWindow("center", pinned, width, height).catch((err) => console.error(err));
    if (wasMaximized) await appWindow.maximize();
  }

  // Cambiar de skin con el mini abierto (clic derecho, o desde Configuración, que es otra ventana).
  const swapSkin = () => {
    if (!inCompactMode) return;
    void loadSkin()
      .catch((err) => {
        console.error("No se pudo abrir la skin:", err);
        return null;
      })
      .then((skin) => {
        // Si entretanto se eligió otra, manda esa (su propio aviso ya viene detrás).
        if (!inCompactMode || (skin?.id ?? null) === mountedSkin || (skin && skin.id !== getMiniSkin()?.id)) return;
        mini?.destroy();
        mountMini(skin);
        void fitCompactWindow();
      });
  };
  window.addEventListener(MINI_SKIN_CHANGED, swapSkin);
  // Los visualizadores que entran en una skin se arman al abrirla: al cambiarlos se vuelve a abrir (con un respiro,
  // que las colecciones se marcan de a una).
  let remount = 0;
  const remountSkin = () => {
    window.clearTimeout(remount);
    remount = window.setTimeout(() => {
      if (getMiniSkin()?.source !== "WmpWmz") return;
      mountedSkin = "";
      swapSkin();
    }, 400);
  };
  window.addEventListener("sonora:wmz-visualizers-changed", remountSkin);
  window.addEventListener("storage", (e) => {
    if (e.key === MINI_SKIN_KEY || e.key === "sonora:importedThemes") swapSkin();
    else if (e.key === "sonora:wmzVisualizers") remountSkin();
  });
  // "Probarlo ahora" (Configuración → Mini reproductor).
  // Quien abre la app en el mini pasa `done` para destapar la interfaz cuando ya está puesto.
  window.addEventListener("sonora:request-compact-mode", (e) => {
    const done = (e as CustomEvent<(() => void) | undefined>).detail;
    void (inCompactMode ? Promise.resolve() : enterCompactMode()).finally(() => done?.());
  });

  // Botón "cerrar" del reproductor de skin y "volver a la ventana grande" del mini propio.
  // Al volver de la bandeja puede haber cambiado la pantalla (un portátil que ya no tiene el monitor grande).
  void listen("main-shown", async () => {
    if (inCompactMode || (await appWindow.isMaximized()) || (await appWindow.isFullscreen())) return;
    const size = (await appWindow.innerSize()).toLogical(await appWindow.scaleFactor());
    await api.fitMainWindow(size.width, size.height).catch((err) => console.error(err));
  });
  window.addEventListener("sonora:request-exit-compact-mode", () => {
    if (inCompactMode) void exitCompactMode();
  });

  // Cerrar el mini desde la barra de tareas o con Alt+F4 no cierra la app: Rust lo frena y avisa.
  void listen("mini-close-requested", () => {
    if (inCompactMode) void exitCompactMode();
    else void api.setMiniOpen(false);
  });

  // Atajo de teclado (o gesto): abre o cierra el mini reproductor.
  window.addEventListener("sonora:request-toggle-compact-mode", () => {
    void (inCompactMode ? exitCompactMode() : enterCompactMode());
  });

  // Escape también vuelve a la ventana normal.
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
    // título normal de Sonora debe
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
