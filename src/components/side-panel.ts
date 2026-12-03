import { api, type SyncedLyrics } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
import { coverImageSrc } from "../lib/cover-src";
import { store, jumpToQueueIndex, getFullQueueView, getInterpolatedPositionSecs, setKnownPosition, peekNextQueueTrack } from "../lib/store";
import { loadLyricsForTrack, findActiveLyricIndex, buildLyricsDisplayLines, type LyricsMode, type LyricsDisplayLine } from "../lib/lyrics-loader";
import { playTrackNow } from "../lib/playback";
import { icon } from "../lib/icons";
import {
  getSidePanelFieldOrder,
  getSidePanelVisible,
  saveSidePanelVisible,
  getSidePanelWidth,
  getSidePanelCoverSize,
  saveSidePanelCoverSize,
  clampSidePanelWidth,
  SIDE_PANEL_COVER_MIN,
  saveSidePanelWidth,
} from "../lib/side-panel-config";
import { openCoverLightbox } from "./cover-lightbox";
import { cancelGlide, glideScrollTo } from "../lib/smooth-scroll";
import { fadeIn } from "../lib/motion";
import { driveMelodyDots } from "../lib/melody-dots-viz";
import { beginPanelResize, endPanelResize, perFrame } from "../lib/panel-resize";

export function createSidePanel(): HTMLElement {
  const el = document.createElement("aside");
  el.className = "side-panel";
  el.innerHTML = `
    <div class="side-panel__resize-handle" id="sp-resize" title="Arrastrar para cambiar el ancho"></div>
    <button class="side-panel__toggle" id="sp-toggle" title="Mostrar/ocultar panel">
      ${icon("panelRight", 14)}
    </button>
    <div class="side-panel__clip">
      <div class="side-panel__info is-empty">
        <img class="side-panel__cover" id="sp-cover" alt="" />
        <div class="side-panel__title" id="sp-title">Nada reproduciéndose</div>
        <div class="side-panel__artist" id="sp-artist"></div>
        <div class="side-panel__extra" id="sp-extra"></div>
        <div class="side-panel__splitter" id="sp-splitter" title="Arrastra para cambiar el tamaño de la portada (doble clic: restablecer)" role="separator" aria-orientation="horizontal"></div>
      </div>
      <div class="side-panel__tabs">
        <button class="side-panel__tab is-active" id="sp-tab-lyrics">${icon("music", 13)} Letra</button>
        <button class="side-panel__tab" id="sp-tab-queue">${icon("listVideo", 13)} A continuación</button>
      </div>
      <div class="side-panel__body" id="sp-body"></div>
    </div>
  `;

  // Punto 10: ancho arrastrable, como una ventana o un panel de Photoshop.
  // La variable no se hereda (ver @property en global.css): se pone en el panel y en la grilla.
  const setPanelWidth = (px: number) => {
    const v = `${px}px`;
    el.style.setProperty("--side-panel-width", v);
    // Lo que va dentro del panel (portada, letra) necesita el ancho como variable heredada: solo se pone aquí.
    el.style.setProperty("--side-panel-inner", v);
    document.querySelector<HTMLElement>(".app-shell")?.style.setProperty("--side-panel-width", v);
  };
  setPanelWidth(getSidePanelWidth());
  // Si la grilla todavía no existía al crear el panel, se completa al engancharse.
  queueMicrotask(() => setPanelWidth(getSidePanelWidth()));
  window.setTimeout(() => setPanelWidth(getSidePanelWidth()), 0);
  const resizeHandle = el.querySelector<HTMLDivElement>("#sp-resize")!;
  let dragging = false;
  resizeHandle.addEventListener("pointerdown", (e) => {
    dragging = true;
    resizeHandle.classList.add("is-dragging");
    resizeHandle.setPointerCapture(e.pointerId);
    beginPanelResize();
  });
  // El panel está pegado al borde derecho de la ventana, así que su
  // ancho es simplemente la distancia entre el mouse y ese borde.
  const applyWidth = perFrame((width: number) => {
    setPanelWidth(clampSidePanelWidth(width));
  });
  resizeHandle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    applyWidth(window.innerWidth - e.clientX);
  });
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    resizeHandle.classList.remove("is-dragging");
    const width = window.innerWidth - e.clientX;
    setPanelWidth(clampSidePanelWidth(width));
    endPanelResize();
    saveSidePanelWidth(width);
  };
  resizeHandle.addEventListener("pointerup", endDrag);
  resizeHandle.addEventListener("pointercancel", endDrag);

  // Al cambiar la escala de la interfaz, los límites del ancho cambian: se vuelve a ajustar.
  window.addEventListener("sonora:ui-scale-applied", () => setPanelWidth(getSidePanelWidth()));

  // Separador entre la portada y la letra: arrastrarlo achica/agranda la portada (la letra gana o pierde
  // el espacio). Límites: de una miniatura al ancho completo del panel.
  {
    const info = el.querySelector<HTMLElement>(".side-panel__info")!;
    const coverEl = el.querySelector<HTMLImageElement>("#sp-cover")!;
    const splitter = el.querySelector<HTMLDivElement>("#sp-splitter")!;
    const applyCover = (px: number) => {
      if (px > 0) el.style.setProperty("--sp-cover-size", `${px}px`);
      else el.style.removeProperty("--sp-cover-size");
    };
    applyCover(getSidePanelCoverSize());
    const maxCover = () => Math.max(SIDE_PANEL_COVER_MIN, info.clientWidth - 36);
    let startY = 0;
    let startSize = 0;
    let size = 0;
    let drag = false;
    const paint = perFrame((px: number) => applyCover(px));
    splitter.addEventListener("pointerdown", (e) => {
      drag = true;
      startY = e.clientY;
      startSize = coverEl.offsetWidth;
      size = startSize;
      splitter.classList.add("is-dragging");
      splitter.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    splitter.addEventListener("pointermove", (e) => {
      if (!drag) return;
      size = Math.min(maxCover(), Math.max(SIDE_PANEL_COVER_MIN, startSize + (e.clientY - startY)));
      paint(size);
    });
    const end = () => {
      if (!drag) return;
      drag = false;
      splitter.classList.remove("is-dragging");
      applyCover(size);
      saveSidePanelCoverSize(size >= maxCover() - 1 ? 0 : size);
    };
    splitter.addEventListener("pointerup", end);
    splitter.addEventListener("pointercancel", end);
    splitter.addEventListener("dblclick", () => {
      applyCover(0);
      saveSidePanelCoverSize(0);
    });
  }

  // Punto 3: el toggle vive en el panel mismo (no en la barra de título,
  // que también se usa en modo compacto donde este botón no pinta nada).
  // Cuando está cerrado, el panel queda como una franja angosta pegada al
  // borde derecho con este mismo botón para volver a abrirlo.
  const toggleBtn = el.querySelector<HTMLButtonElement>("#sp-toggle")!;
  const applyVisible = (visible: boolean) => {
    document.body.classList.toggle("side-panel-hidden", !visible);
    toggleBtn.innerHTML = icon(visible ? "panelRight" : "panelLeft", 14);
    toggleBtn.title = visible ? "Ocultar panel" : "Mostrar panel";
  };
  applyVisible(getSidePanelVisible());
  toggleBtn.addEventListener("click", () => {
    // La columna se anima solo al abrir/cerrar a mano (no al arrastrar el ancho).
    const shell = document.querySelector<HTMLElement>(".app-shell");
    // Se avisa cuánto va a cambiar el ancho de la vista (ver track-table.ts).
    window.dispatchEvent(
      new CustomEvent("sonora:layout-will-change", { detail: { delta: (getSidePanelVisible() ? 1 : -1) * (getSidePanelWidth() + 1), ms: 380, ease: "cubic-bezier(0.45, 0, 0.15, 1)" } })
    );
    shell?.classList.add("is-panel-toggling");
    window.setTimeout(() => shell?.classList.remove("is-panel-toggling"), 460);
    const next = !getSidePanelVisible();
    saveSidePanelVisible(next);
    applyVisible(next);
  });

  const cover = el.querySelector<HTMLImageElement>("#sp-cover")!;
  cover.classList.add("side-panel__cover--clickable");
  cover.addEventListener("click", () => {
    if (cover.src) openCoverLightbox(cover.src, cover);
  });
  const title = el.querySelector<HTMLDivElement>("#sp-title")!;
  title.classList.add("side-panel__title--clickable");
  title.addEventListener("click", () => {
    const track = store.get().currentTrack;
    if (track) window.dispatchEvent(new CustomEvent("sonora:navigate-to-track", { detail: track }));
  });
  const artist = el.querySelector<HTMLDivElement>("#sp-artist")!;
  artist.classList.add("side-panel__artist--clickable");
  artist.addEventListener("click", () => {
    const artistName = store.get().currentTrack?.artist;
    if (artistName) window.dispatchEvent(new CustomEvent("sonora:navigate-artist", { detail: artistName }));
  });
  const extra = el.querySelector<HTMLDivElement>("#sp-extra")!;
  const tabLyrics = el.querySelector<HTMLButtonElement>("#sp-tab-lyrics")!;
  const tabQueue = el.querySelector<HTMLButtonElement>("#sp-tab-queue")!;
  const body = el.querySelector<HTMLDivElement>("#sp-body")!;
  // Punto 3: "wheel" (no "scroll") porque nuestro propio scrollIntoView
  // también dispara un evento "scroll" nativo — solo la rueda del mouse (o
  // el trackpad) es una señal inequívoca de que es el usuario, no nosotros.
  body.addEventListener("wheel", () => {
    lastManualScrollAtMs = performance.now();
    cancelGlide(body);
  });

  let activeTab: "lyrics" | "queue" = "lyrics";
  let currentLyrics: SyncedLyrics | null = null;
  let lyricsMode: LyricsMode = "none";
  let lastActiveLyricIdx = -1;
  let lyricsDisplayLines: LyricsDisplayLine[] = [];
  let lastTrackPath: string | null = null;
  let isLoadingLyrics = false;
  // Punto 3: mientras el usuario está scrolleando la letra a mano, el
  // auto-scroll hacia la línea activa se pausa — si no, cada vez que
  // avanza la canción (cada ~500ms) el scrollIntoView de abajo le pisaba
  // el lugar donde estaba mirando, y se sentía como si no se pudiera
  // scrollear en absoluto.
  let lastManualScrollAtMs = 0;
  const MANUAL_SCROLL_PAUSE_MS = 4000;

  // renderInfo corre con CADA aviso del store (~2 veces por segundo mientras
  // suena algo): reconstruir el HTML y reasignar la portada sin que nada haya
  // cambiado era trabajo tirado. Solo se vuelve a armar si cambió la canción
  // (el objeto es nuevo cuando se edita su metadata) o el orden de campos.
  let lastInfoTrack: object | null | undefined;
  let lastInfoFieldKey = "";
  function renderInfo() {
    const track = store.get().currentTrack;
    const fieldKey = getSidePanelFieldOrder().join(",");
    if (track === lastInfoTrack && fieldKey === lastInfoFieldKey) return;
    lastInfoTrack = track;
    lastInfoFieldKey = fieldKey;
    el.querySelector(".side-panel__info")?.classList.toggle("is-empty", !track);
    if (!track) {
      title.textContent = "Nada reproduciéndose";
      artist.textContent = "";
      extra.textContent = "";
      extra.style.display = "none";
      cover.style.visibility = "hidden";
      return;
    }
    title.textContent = track.title ?? track.path.split(/[\\/]/).pop() ?? "";
    artist.textContent = track.artist ?? "";
    const nextCoverSrc = coverImageSrc(track);
    if (cover.getAttribute("src") !== nextCoverSrc) {
      cover.src = nextCoverSrc;
      if (nextCoverSrc) fadeIn(cover);
    }
    cover.style.visibility = track.cover_cache_path ? "visible" : "hidden";

    const fieldOrder = getSidePanelFieldOrder();
    const parts: string[] = [];
    for (const field of fieldOrder) {
      if (field === "album" && track.album) parts.push(`<span class="np-extra__link" data-nav="album">${escapeHtml(track.album)}</span>`);
      else if (field === "year" && track.year) parts.push(String(track.year));
      else if (field === "genre" && track.genre)
        parts.push(`<span class="np-extra__link" data-nav="genre">${escapeHtml(track.genre)}</span>`);
      else if (field === "quality") {
        const q = [
          track.sample_rate ? `${(track.sample_rate / 1000).toFixed(1)}kHz` : null,
          track.bit_depth ? `${track.bit_depth}bit` : null,
          track.bitrate_kbps ? `${track.bitrate_kbps}kbps` : null,
        ]
          .filter(Boolean)
          .join(" · ");
        if (q) parts.push(q);
      }
    }
    extra.innerHTML = parts.join(" · ");
    extra.style.display = parts.length > 0 ? "block" : "none";
    extra.querySelectorAll<HTMLSpanElement>("[data-nav]").forEach((span) => {
      span.addEventListener("click", (e) => {
        e.stopPropagation();
        const current = store.get().currentTrack;
        if (!current) return;
        if (span.dataset.nav === "album" && current.album) {
          window.dispatchEvent(new CustomEvent("sonora:navigate-album", { detail: current.album }));
        } else if (span.dataset.nav === "genre" && current.genre) {
          window.dispatchEvent(new CustomEvent("sonora:navigate-genre", { detail: current.genre }));
        }
      });
    });
  }

  function renderQueueTab() {
    const queueView = getFullQueueView();
    if (queueView.length === 0) {
      body.innerHTML = `<div class="side-panel__empty">No hay nada en cola.</div>`;
      return;
    }
    body.innerHTML = queueView
      .map(({ rawIndex, track, isCurrent, isPast }) => {
        const cover = coverImageSrc(track);
        const classes = ["side-panel__queue-item"];
        if (isCurrent) classes.push("is-current");
        if (isPast) classes.push("is-past");
        return `
        <button class="${classes.join(" ")}" data-raw-index="${rawIndex}">
          <img class="side-panel__queue-item-cover" src="${cover}" style="visibility:${cover ? "visible" : "hidden"};" alt="" />
          <span class="side-panel__queue-item-text">
            <span class="side-panel__queue-item-title">${escapeHtml(track.title ?? track.path.split(/[\\/]/).pop() ?? "")}</span>
            <span class="side-panel__queue-item-artist">${escapeHtml(track.artist ?? "")}</span>
          </span>
        </button>`;
      })
      .join("");
    body.querySelectorAll<HTMLButtonElement>(".side-panel__queue-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rawIndex = Number(btn.dataset.rawIndex);
        const track = jumpToQueueIndex(rawIndex);
        if (track) playTrackNow(track);
      });
    });
  }

  function renderLyricsTab() {
    if (isLoadingLyrics) {
      body.innerHTML = `<div class="side-panel__empty"><div class="loading-spinner"></div></div>`;
      return;
    }
    if (!currentLyrics || currentLyrics.lines.length === 0) {
      body.innerHTML = `<div class="side-panel__empty">Sin letra disponible.</div>`;
      return;
    }
    lyricsDisplayLines =
      lyricsMode === "synced"
        ? buildLyricsDisplayLines(currentLyrics.lines, store.get().currentTrack?.duration_secs)
        : currentLyrics.lines.map((line): LyricsDisplayLine => ({ kind: "line", line, startMs: line.start_ms }));
    // Punto (pedido del usuario): "permíteme elegir esa línea con el clic
    // para ir allá" — un tramo de instrumental ahora es clickeable igual
    // que una línea de letra real (misma clase --clickable, mismo salto).
    const clickableCls = lyricsMode === "synced" ? " side-panel__lyric-line--clickable" : "";
    body.innerHTML =
      `<div class="side-panel__lyrics">` +
      lyricsDisplayLines
        .map((dl) =>
          dl.kind === "gap"
            ? `<div class="side-panel__lyric-line side-panel__lyric-line--gap${clickableCls}"><span class="side-panel__gap-wave"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></span></div>`
            : `<div class="side-panel__lyric-line${clickableCls}">${escapeHtml(dl.line.text)}</div>`
        )
        .join("") +
      `</div>`;
    lastActiveLyricIdx = -1;

    // Punto 3: clic en una línea (sincronizada, letra o tramo de
    // instrumental) salta ahí en la canción — no tiene sentido en modo
    // "percent" (sin timestamps reales por línea). Como AMBOS tipos de fila
    // llevan la clase --clickable ahora, `lineEls` queda alineado 1 a 1 con
    // `lyricsDisplayLines` sin tener que filtrar por tipo.
    if (lyricsMode === "synced") {
      const lineEls = body.querySelectorAll<HTMLDivElement>(".side-panel__lyric-line--clickable");
      lyricsDisplayLines.forEach((dl, i) => {
        const lineEl = lineEls[i];
        lineEl?.addEventListener("click", async () => {
          const secs = dl.startMs / 1000;
          setKnownPosition(secs);
          await api.seekTo(secs);
        });
      });
    }
  }

  function renderBody() {
    if (activeTab === "lyrics") renderLyricsTab();
    else renderQueueTab();
  }

  function setActiveTab(tab: "lyrics" | "queue") {
    activeTab = tab;
    tabLyrics.classList.toggle("is-active", tab === "lyrics");
    tabQueue.classList.toggle("is-active", tab === "queue");
    renderBody();
    if (tab === "queue") {
      body.querySelector(".side-panel__queue-item.is-current")?.scrollIntoView({ block: "center" });
    }
  }
  tabLyrics.addEventListener("click", () => setActiveTab("lyrics"));
  tabQueue.addEventListener("click", () => setActiveTab("queue"));

  async function loadLyrics() {
    const track = store.get().currentTrack;
    lastTrackPath = track?.path ?? null;
    currentLyrics = null;
    lyricsMode = "none";
    isLoadingLyrics = !!track;
    if (activeTab === "lyrics") renderLyricsTab();
    if (!track) return;
    // Punto 1: loadLyricsForTrack cachea por ruta y dedupea pedidos en
    // vuelo — si el modo cine ya está buscando esta misma canción, acá se
    // reusa esa búsqueda en vez de disparar otra en paralelo a LRCLIB.
    const result = await loadLyricsForTrack(track);
    // La canción pudo haber cambiado de nuevo mientras esperábamos la
    // respuesta — si ya no es la actual, descartamos este resultado
    // (mismo problema que ya se resolvió en el modo cine, punto 39).
    if (store.get().currentTrack?.path !== lastTrackPath) return;
    isLoadingLyrics = false;
    currentLyrics = result.lyrics;
    lyricsMode = result.mode;
    if (activeTab === "lyrics") renderLyricsTab();

    // Punto 5: mientras suena esta canción, ya vamos buscando la letra de
    // la que sigue en la cola (si se sabe cuál es) — loadLyricsForTrack
    // cachea por ruta, así que cuando de verdad se llegue a esa canción ya
    // está resuelta, en vez de recién arrancar la búsqueda en ese momento.
    void loadLyricsForTrack(peekNextQueueTrack());
  }

  // Resalta la línea activa y hace scroll suave hacia ella. No necesita la
  // precisión por cuadro del modo cine (esto es un panel de referencia, no
  // el foco de la pantalla), así que alcanza con actualizarlo cada vez que
  // el store avisa una posición nueva (~500ms, ver player-bar.ts).
  // El store solo avisa la posición cada ~500 ms, y esperar ese aviso retrasaba cada cambio de renglón hasta
  // medio segundo. Mientras suena, se programa un temporizador justo para el inicio del renglón siguiente.
  let nextLineTimer: number | undefined;
  function scheduleNextLine(activeIdx: number, positionMs: number) {
    if (nextLineTimer !== undefined) clearTimeout(nextLineTimer);
    nextLineTimer = undefined;
    const next = lyricsDisplayLines[activeIdx + 1];
    if (!next || !store.get().isPlaying) return;
    nextLineTimer = window.setTimeout(updateActiveLyricLine, Math.max(8, next.startMs - positionMs));
  }

  function updateActiveLyricLine() {
    if (activeTab !== "lyrics" || lyricsMode !== "synced" || !currentLyrics) return;
    const positionMs = getInterpolatedPositionSecs() * 1000;
    const activeIdx = findActiveLyricIndex(lyricsDisplayLines, positionMs);
    scheduleNextLine(activeIdx, positionMs);
    if (activeIdx === lastActiveLyricIdx) return;
    lastActiveLyricIdx = activeIdx;
    const lines = body.querySelectorAll<HTMLDivElement>(".side-panel__lyric-line");
    lines.forEach((lineEl, i) => lineEl.classList.toggle("is-active", i === activeIdx));
    // Si el usuario scrolleó a mano hace poco, no le pisamos el lugar
    // donde está mirando.
    if (performance.now() - lastManualScrollAtMs < MANUAL_SCROLL_PAUSE_MS) return;
    // Se desplaza SOLO este panel (no `scrollIntoView`, que además puede
    // arrastrar a los contenedores de arriba) y reusa la lista de filas ya
    // consultada.
    const activeEl = lines[activeIdx];
    if (activeEl) {
      const bodyRect = body.getBoundingClientRect();
      const lineRect = activeEl.getBoundingClientRect();
      const target = body.scrollTop + (lineRect.top - bodyRect.top) - body.clientHeight / 2 + lineRect.height / 2;
      glideScrollTo(body, target);
    }
  }

  // Hallazgo 2 (auditoría): store.subscribe se dispara con cada notificación
  // (incluido el sondeo de posición cada ~500ms) — antes esto reconstruía
  // toda la pestaña "A continuación" en cada una de esas notificaciones,
  // aunque la cola no hubiera cambiado. `state.queue` siempre se reemplaza
  // por un array NUEVO cuando cambia de verdad (ver store.ts: insertNextInQueue,
  // addToEndOfQueue, etc. — nunca lo mutan in-place), así que comparar por
  // referencia alcanza para saber si hace falta re-renderizar.
  let lastQueueRef: unknown[] | null = null;
  let lastQueueIndex = -2;
  store.subscribe((s) => {
    renderInfo();
    // Punto 2: la ondita del marcador de instrumental solo se anima
    // mientras la canción efectivamente suena en ese tramo.
    body.classList.toggle("is-playing", s.isPlaying);
    const queueChanged = s.queue !== lastQueueRef || s.queueIndex !== lastQueueIndex;
    lastQueueRef = s.queue;
    lastQueueIndex = s.queueIndex;
    if (s.currentTrack?.path !== lastTrackPath) {
      void loadLyrics();
      if (activeTab === "queue" && queueChanged) renderQueueTab();
    } else {
      updateActiveLyricLine();
      if (activeTab === "queue" && queueChanged) renderQueueTab();
    }
  });

  // Punto 3 (ronda G): si se edita la metadata (o la letra a mano) de la
  // canción que está sonando AHORA, hay que volver a buscar la letra —
  // sin esto quedaba pegada a lo que se había cacheado con los datos
  // viejos (ver invalidateLyricsCache en lyrics-loader.ts).
  window.addEventListener("sonora:track-metadata-updated", (e) => {
    const updated = (e as CustomEvent<{ path: string }>).detail;
    if (updated?.path === store.get().currentTrack?.path) void loadLyrics();
  });

  renderInfo();
  void loadLyrics();

  // Punto (pedido del usuario): los puntos de instrumental funcionan como
  // un mini visualizador real — ver driveMelodyDots. El panel lateral vive
  // toda la sesión de la app (no tiene su propio open/close), así que
  // arranca acá una sola vez y no hace falta pararlo nunca.
  driveMelodyDots(() => {
    const isPlaying = body.classList.contains("is-playing");
    return Array.from(body.querySelectorAll<HTMLElement>(".side-panel__lyric-line--gap")).map((line) => ({
      dots: line.querySelectorAll<HTMLElement>(".side-panel__gap-wave span"),
      active: isPlaying && line.classList.contains("is-active"),
    }));
  });

  return el;
}
