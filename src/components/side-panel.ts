import { api, type SyncedLyrics } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
import { coverImageSrc, coverThumbSrc } from "../lib/cover-src";
import {
  store,
  jumpToQueueIndex,
  getFullQueueView,
  getInterpolatedPositionSecs,
  setKnownPosition,
  peekNextQueueTrack,
  removeFromQueue,
  clearUpcomingQueue,
  moveInQueueView,
} from "../lib/store";
import { loadLyricsForTrack, findActiveLyricIndex, buildLyricsDisplayLines, type LyricsMode, type LyricsDisplayLine } from "../lib/lyrics-loader";
import { playTrackNow } from "../lib/playback";
import { icon } from "../lib/icons";
import {
  getSidePanelFieldOrder,
  getSidePanelVisible,
  saveSidePanelVisible,
  getSidePanelWidth,
  sidePanelLimits,
  getSidePanelCoverSize,
  saveSidePanelCoverSize,
  clampSidePanelWidth,
  SIDE_PANEL_COVER_MIN,
  saveSidePanelWidth,
} from "../lib/side-panel-config";
import { openCoverLightbox } from "./cover-lightbox";
import { formatTotal as formatRemaining } from "./view-summary";
import { t } from "../lib/i18n";
import { cancelGlide, glideScrollTo } from "../lib/smooth-scroll";
import { fadeIn, speedFactor } from "../lib/motion";
import { driveMelodyDots } from "../lib/melody-dots-viz";
import { beginPanelResize, endPanelResize, perFrame } from "../lib/panel-resize";

export function createSidePanel(): HTMLElement {
  const el = document.createElement("aside");
  el.className = "side-panel";
  el.innerHTML = `
    <div class="side-panel__resize-handle" id="sp-resize" title="Arrastrar para cambiar el ancho"></div>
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
        <button class="side-panel__tab" id="sp-tab-queue">${icon("listVideo", 13)} Cola</button>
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

  // Sitio que se le deja SIEMPRE a la vista central. Si con la ventana y la escala actuales no queda, el panel
  // primero se estrecha y, si ni con su ancho mínimo cabe, se oculta solo (sin tocar lo que el usuario eligió).
  const MIN_VIEW_WIDTH = 470;
  const room = () =>
    window.innerWidth - (document.querySelector<HTMLElement>(".sidebar")?.offsetWidth || 220) - MIN_VIEW_WIDTH;
  const fits = () => room() >= sidePanelLimits().min;
  const shownWidth = () => (fits() ? Math.min(getSidePanelWidth(), Math.floor(room())) : getSidePanelWidth());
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
  const dragWidth = (width: number) => {
    const w = clampSidePanelWidth(width);
    return fits() ? Math.min(w, Math.floor(room())) : w;
  };
  const applyWidth = perFrame((width: number) => {
    setPanelWidth(dragWidth(width));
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
    setPanelWidth(dragWidth(width));
    endPanelResize();
    saveSidePanelWidth(dragWidth(width));
  };
  resizeHandle.addEventListener("pointerup", endDrag);
  resizeHandle.addEventListener("pointercancel", endDrag);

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

  // El botón de mostrar/ocultar vive en la barra de título, junto al de fijar (en el mini reproductor se oculta).
  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.id = "sp-toggle";
  toggleBtn.className = "titlebar__btn";
  toggleBtn.title = "Mostrar/ocultar panel";
  toggleBtn.setAttribute("aria-label", "Mostrar/ocultar panel");
  document.querySelector(".titlebar__controls")?.prepend(toggleBtn);
  // Sin sitio, el botón abre el panel flotando encima de la vista (no la aplasta) hasta que se cierre.
  let peeking = false;
  let shown: boolean | undefined;
  const applyVisible = (visible: boolean) => {
    if (visible === shown) return;
    shown = visible;
    document.body.classList.toggle("side-panel-hidden", !visible);
    toggleBtn.innerHTML = icon(visible ? "panelRight" : "panelLeft", 15);
    toggleBtn.title = visible ? "Ocultar panel" : "Mostrar panel";
    toggleBtn.setAttribute("aria-label", toggleBtn.title);
    toggleBtn.setAttribute("aria-pressed", String(visible));
  };
  const fit = () => {
    if (document.body.classList.contains("compact-mode")) return;
    const ok = fits();
    if (ok) peeking = false;
    setPanelWidth(shownWidth());
    document.body.classList.toggle("side-panel-overlay", !ok && peeking);
    applyVisible(ok ? getSidePanelVisible() : peeking);
  };
  applyVisible(getSidePanelVisible());
  fit();
  // Si la grilla todavía no existía al crear el panel, se completa al engancharse.
  queueMicrotask(fit);
  window.setTimeout(() => {
    fit();
    // El menú izquierdo también cambia de ancho a mano.
    const sidebar = document.querySelector<HTMLElement>(".sidebar");
    if (sidebar) new ResizeObserver(fit).observe(sidebar);
  }, 0);
  window.addEventListener("resize", fit);
  window.addEventListener("sonora:ui-scale-applied", fit);
  toggleBtn.addEventListener("click", () => {
    if (!fits()) {
      peeking = !peeking;
      fit();
      return;
    }
    // La columna se anima solo al abrir/cerrar a mano (no al arrastrar el ancho).
    const shell = document.querySelector<HTMLElement>(".app-shell");
    // Se avisa cuánto va a cambiar el ancho de la vista (ver track-table.ts).
    window.dispatchEvent(
      new CustomEvent("sonora:layout-will-change", { detail: { delta: (getSidePanelVisible() ? 1 : -1) * (shownWidth() + 1), ms: 380, ease: "cubic-bezier(0.45, 0, 0.15, 1)" } })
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

  // "Ya sonadas" queda plegado: lo que importa de la cola es lo que viene.
  let pastOpen = false;
  let queueScrollToCurrent = true;
  let queueGen = 0;
  let queueScrollOff: () => void = () => {};

  function renderQueueTab() {
    const queueView = getFullQueueView();
    if (queueView.length === 0) {
      queueGen++;
      body.innerHTML = `<div class="side-panel__empty">${icon("listVideo", 26)}<div class="side-panel__empty-title">La cola está vacía</div><div>Reproduce una canción o usa «Reproducir a continuación» en el menú de clic derecho.</div></div>`;
      return;
    }
    const upcoming = queueView.filter((e) => !e.isCurrent && !e.isPast);
    const past = queueView.filter((e) => e.isPast);
    const current = queueView.find((e) => e.isCurrent);
    const remainingSecs = upcoming.reduce((sum, e) => sum + (e.track.duration_secs || 0), 0);

    // Clave estable de cada fila (id + nº de repetición) para animar su cambio de sitio entre dibujados.
    const keyOf = new Map<number, string>();
    {
      const seen = new Map<number, number>();
      for (const e of queueView) {
        const n = seen.get(e.track.id) ?? 0;
        seen.set(e.track.id, n + 1);
        keyOf.set(e.rawIndex, `${e.track.id}:${n}`);
      }
    }
    const rowHtml = (e: (typeof queueView)[number], editable: boolean) => {
      const { rawIndex, track, isCurrent, isPast } = e;
      const cover = coverThumbSrc(track, 96);
      const classes = ["side-panel__queue-item"];
      if (isCurrent) classes.push("is-current");
      if (isPast) classes.push("is-past");
      if (editable) classes.push("is-editable");
      const title = escapeHtml(track.title ?? track.path.split(/[\\/]/).pop() ?? "");
      return `
        <div class="${classes.join(" ")}" data-raw-index="${rawIndex}" data-key="${keyOf.get(rawIndex) ?? ""}" role="button" tabindex="0" aria-label="${title}">
          ${editable ? `<span class="queue-item__grip" title="Arrastra para cambiar el orden">${icon("gripVertical", 14)}</span>` : ""}
          <img class="side-panel__queue-item-cover" src="${cover}" decoding="async" loading="lazy" style="visibility:${cover ? "visible" : "hidden"};" alt="" />
          <span class="side-panel__queue-item-text">
            <span class="side-panel__queue-item-title">${title}</span>
            <span class="side-panel__queue-item-artist">${escapeHtml(track.artist ?? "")}</span>
          </span>
          ${editable ? `<button type="button" class="queue-item__remove" title="Quitar de la cola" aria-label="Quitar de la cola">${icon("x", 14)}</button>` : ""}
        </div>`;
    };

    // Lista VIRTUAL: de «A continuación» solo están en el DOM las filas a la vista (más un margen); con 60 000
    // canciones en la cola, armarlas todas dejaba la ventana a ~50 ms por cuadro y 120 000 elementos. Las ya sonadas
    // solo se arman cuando se despliegan (y solo las últimas 300).
    const gen = ++queueGen;
    queueScrollOff();
    const keepScroll = activeTab === "queue" && body.querySelector(".queue-upcoming") ? body.scrollTop : null;
    // Dónde estaba cada fila a la vista: al terminar de dibujar, cada una se desliza desde ahí hasta su sitio.
    const flipFrom = new Map<string, number>();
    if (keepScroll !== null && speedFactor() > 0) {
      body.querySelectorAll<HTMLElement>(".side-panel__queue-item[data-key]").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.bottom > 0 && r.top < window.innerHeight) flipFrom.set(el.dataset.key!, r.top);
      });
    }
    body.innerHTML = `
      <div class="queue-head">
        <div class="queue-head__text">
          <span class="queue-head__count">${upcoming.length === 0 ? "Nada más en la cola" : t("queue.next", { count: upcoming.length })}</span>
          ${upcoming.length > 0 ? `<span class="queue-head__time">${formatRemaining(remainingSecs)}</span>` : ""}
        </div>
        <button type="button" class="queue-head__clear" ${upcoming.length === 0 ? "disabled" : ""} title="Quitar de la cola todo lo que sigue (la canción actual no se toca)">Vaciar</button>
      </div>
      ${
        past.length > 0
          ? `<button type="button" class="queue-past-toggle${pastOpen ? " is-open" : ""}">${icon("chevronRight", 12)}<span>${t("queue.pastCount", { count: past.length })}</span></button>
             <div class="queue-past"${pastOpen ? "" : " hidden"}></div>`
          : ""
      }
      ${current ? `<div class="queue-label">Sonando ahora</div>${rowHtml(current, false)}` : ""}
      ${upcoming.length > 0 ? `<div class="queue-label">A continuación</div><div class="queue-upcoming"></div>` : ""}
    `;

    const play = (rawIndex: number) => {
      const track = jumpToQueueIndex(rawIndex);
      if (track) playTrackNow(track);
    };
    const wireRow = (row: HTMLElement) => {
      const rawIndex = Number(row.dataset.rawIndex);
      row.addEventListener("click", (ev) => {
        if ((ev.target as HTMLElement).closest(".queue-item__remove, .queue-item__grip")) return;
        play(rawIndex);
      });
      row.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          play(rawIndex);
        } else if ((ev.key === "Delete" || ev.key === "Backspace") && row.classList.contains("is-editable")) {
          ev.preventDefault();
          const idx = [...row.parentElement!.children].indexOf(row);
          removeFromQueue([rawIndex]);
          // El foco queda en la misma posición para poder seguir quitando con el teclado.
          const left = body.querySelectorAll<HTMLElement>(".queue-upcoming .side-panel__queue-item");
          left[Math.min(idx, left.length - 1)]?.focus();
        } else if (ev.altKey && (ev.key === "ArrowUp" || ev.key === "ArrowDown") && row.classList.contains("is-editable")) {
          ev.preventDefault();
          const view = getFullQueueView();
          const pos = view.findIndex((e) => e.rawIndex === rawIndex);
          moveInQueueView(pos, pos + (ev.key === "ArrowUp" ? -1 : 1));
          body.querySelector<HTMLElement>(`.side-panel__queue-item[data-raw-index="${rawIndex}"]`)?.focus();
        } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
          ev.preventDefault();
          const all = [...body.querySelectorAll<HTMLElement>(".side-panel__queue-item")].filter((r) => r.offsetParent !== null);
          const i = all.indexOf(row) + (ev.key === "ArrowDown" ? 1 : -1);
          all[Math.max(0, Math.min(all.length - 1, i))]?.focus();
        }
      });
      row.querySelector<HTMLButtonElement>(".queue-item__remove")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        removeFromQueue([rawIndex]);
      });
    };
    body.querySelectorAll<HTMLElement>(".side-panel__queue-item").forEach(wireRow);

    const fillPast = () => {
      const list = body.querySelector<HTMLElement>(".queue-past");
      if (!list || list.childElementCount > 0) return;
      list.innerHTML = past.slice(-300).map((e) => rowHtml(e, false)).join("");
      list.querySelectorAll<HTMLElement>(".side-panel__queue-item").forEach(wireRow);
    };
    if (pastOpen) fillPast();

    // «A continuación», virtual: filas de altura fija, relleno arriba y abajo con el alto de lo que falta.
    const upList = body.querySelector<HTMLElement>(".queue-upcoming");
    if (upList && upcoming.length > 0) {
      const n = upcoming.length;
      const OVER = 14;
      let rowH = 50;
      const mounted = new Map<number, HTMLElement>();
      const listTop = () => upList.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
      const pad = (a: number, b: number) => {
        upList.style.paddingTop = `${a * rowH}px`;
        upList.style.paddingBottom = `${(n - 1 - b) * rowH}px`;
      };
      const sync = () => {
        if (gen !== queueGen || !upList.isConnected) return;
        if (upList.classList.contains("is-sorting")) return; // arrastrando: la ventana no se mueve
        const rel = body.scrollTop - listTop();
        const a = Math.max(0, Math.min(n - 1, Math.floor(rel / rowH) - OVER));
        const b = Math.max(a, Math.min(n - 1, Math.ceil((rel + body.clientHeight) / rowH) + OVER));
        for (const [i, el] of [...mounted]) {
          if (i < a || i > b) {
            el.remove();
            mounted.delete(i);
          }
        }
        const have = [...mounted.keys()];
        const lo = have.length ? Math.min(...have) : b + 1;
        const hi = have.length ? Math.max(...have) : a - 1;
        const make = (from: number, to: number) => {
          const tpl = document.createElement("template");
          tpl.innerHTML = upcoming.slice(from, to + 1).map((e) => rowHtml(e, true)).join("");
          const els = [...tpl.content.children] as HTMLElement[];
          els.forEach((el, k) => {
            wireRow(el);
            mounted.set(from + k, el);
          });
          return tpl.content;
        };
        if (have.length === 0) upList.append(make(a, b));
        else {
          if (a < lo) upList.insertBefore(make(a, Math.min(lo - 1, b)), mounted.get(lo)!);
          if (b > hi) upList.append(make(Math.max(hi + 1, a), b));
        }
        pad(a, b);
        upList.dataset.first = String(Math.min(...mounted.keys()));
      };
      sync();
      const first = mounted.get(Math.min(...mounted.keys()));
      const h = first?.getBoundingClientRect().height ?? 0;
      if (h > 8 && Math.abs(h - rowH) > 0.5) {
        rowH = h;
        for (const el of mounted.values()) el.remove();
        mounted.clear();
        sync();
      }
      if (keepScroll !== null) body.scrollTop = keepScroll;
      let raf = 0;
      const onScroll = () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          sync();
        });
      };
      body.addEventListener("scroll", onScroll, { passive: true });
      queueScrollOff = () => {
        body.removeEventListener("scroll", onScroll);
        cancelAnimationFrame(raf);
        queueScrollOff = () => {};
      };
    }

    const pastToggle = body.querySelector<HTMLButtonElement>(".queue-past-toggle");
    pastToggle?.addEventListener("click", () => {
      pastOpen = !pastOpen;
      pastToggle.classList.toggle("is-open", pastOpen);
      const list = body.querySelector<HTMLElement>(".queue-past");
      if (pastOpen) fillPast();
      if (list) list.hidden = !pastOpen;
    });
    body.querySelector<HTMLButtonElement>(".queue-head__clear")?.addEventListener("click", () => clearUpcomingQueue());
    wireQueueDrag();
    if (queueScrollToCurrent && activeTab === "queue") {
      queueScrollToCurrent = false;
      body.querySelector(".side-panel__queue-item.is-current")?.scrollIntoView({ block: "nearest" });
    }
    if (flipFrom.size > 0) playQueueFlip(flipFrom);
  }

  /** Desliza cada fila desde donde estaba hasta donde quedó (FLIP con `translate`); las nuevas entran con un fundido corto. */
  function playQueueFlip(from: Map<string, number>) {
    const k = speedFactor();
    if (k <= 0) return;
    const fresh: HTMLElement[] = [];
    body.querySelectorAll<HTMLElement>(".side-panel__queue-item[data-key]").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= window.innerHeight) return;
      const old = from.get(el.dataset.key!);
      if (old === undefined) {
        fresh.push(el);
        return;
      }
      const d = old - r.top;
      if (Math.abs(d) < 1) return;
      el.animate([{ translate: `0 ${d}px` }, { translate: "0 0" }], { duration: 300 * k, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    });
    // Si casi todo es nuevo (se armó otra cola entera) no tiene sentido animar fila por fila.
    if (fresh.length > 0 && fresh.length <= 8) {
      fresh.forEach((el) =>
        el.animate([{ opacity: 0, translate: "0 -8px" }, { opacity: 1, translate: "0 0" }], { duration: 260 * k, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "backwards" })
      );
    }
  }

  // Arrastrar para reordenar lo que viene: se mueve la fila con el puntero y una raya marca dónde cae.
  function wireQueueDrag() {
    const list = body.querySelector<HTMLElement>(".queue-upcoming");
    if (!list) return;
    // Delegado: las filas llegan por tandas, las asas de las últimas todavía no existen al armar la lista.
    {
      list.addEventListener("pointerdown", (down) => {
        const grip = (down.target as HTMLElement).closest<HTMLElement>(".queue-item__grip");
        if (!grip || down.button !== 0) return;
        down.preventDefault();
        const row = grip.closest<HTMLElement>(".side-panel__queue-item")!;
        const rows = [...list.querySelectorAll<HTMLElement>(".side-panel__queue-item")];
        const from = rows.indexOf(row);
        const offset = Number(list.dataset.first ?? 0); // las filas son una ventana de la lista completa
        const rects = rows.map((r) => r.getBoundingClientRect());
        const startY = down.clientY;
        const startScroll = body.scrollTop;
        let target = from;
        let lastY = startY;
        let raf = 0;
        try {
          grip.setPointerCapture(down.pointerId);
        } catch {
          /* sin captura el arrastre igual sigue por los eventos del propio asa */
        }
        row.classList.add("is-dragging");
        list.classList.add("is-sorting");
        const place = () => {
          const dy = lastY - startY + (body.scrollTop - startScroll);
          row.style.transform = `translateY(${dy}px)`;
          // Hacia dónde cae: la fila arrastrada pasa a las demás cuando su centro cruza el de ellas.
          const centre = rects[from].top + rects[from].height / 2 + dy;
          let t = from;
          rects.forEach((r, i) => {
            const mid = r.top + r.height / 2;
            if (i < from && centre < mid) t = Math.min(t, i);
            if (i > from && centre > mid) t = Math.max(t, i);
          });
          target = t;
          rows.forEach((r, i) => {
            if (r === row) return;
            let shift = 0;
            if (from < target && i > from && i <= target) shift = -rects[from].height;
            if (from > target && i < from && i >= target) shift = rects[from].height;
            r.style.transform = shift ? `translateY(${shift}px)` : "";
          });
        };
        // Cerca del borde de la lista, ésta se desplaza sola.
        const autoScroll = () => {
          const b = body.getBoundingClientRect();
          const edge = 36;
          let speed = 0;
          if (lastY < b.top + edge) speed = -Math.ceil((b.top + edge - lastY) / 4);
          else if (lastY > b.bottom - edge) speed = Math.ceil((lastY - (b.bottom - edge)) / 4);
          if (speed) {
            body.scrollTop += speed;
            place();
          }
          raf = requestAnimationFrame(autoScroll);
        };
        raf = requestAnimationFrame(autoScroll);
        const onMove = (e: PointerEvent) => {
          lastY = e.clientY;
          place();
        };
        const finish = (apply: boolean) => {
          cancelAnimationFrame(raf);
          grip.removeEventListener("pointermove", onMove);
          grip.removeEventListener("pointerup", onUp);
          grip.removeEventListener("pointercancel", onCancel);
          rows.forEach((r) => (r.style.transform = ""));
          row.classList.remove("is-dragging");
          list.classList.remove("is-sorting");
          if (apply && target !== from) {
            const view = getFullQueueView();
            const firstUpcoming = view.findIndex((e) => !e.isCurrent && !e.isPast);
            moveInQueueView(firstUpcoming + offset + from, firstUpcoming + offset + target);
          }
        };
        const onUp = () => finish(true);
        const onCancel = () => finish(false);
        grip.addEventListener("pointermove", onMove);
        grip.addEventListener("pointerup", onUp);
        grip.addEventListener("pointercancel", onCancel);
      });
    }
  }

  function renderLyricsTab() {
    queueScrollOff();
    if (isLoadingLyrics) {
      cancelGlide(body);
      body.innerHTML = `<div class="side-panel__empty"><div class="loading-spinner"></div></div>`;
      return;
    }
    if (!currentLyrics || currentLyrics.lines.length === 0) {
      cancelGlide(body);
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
            : lyricsMode === "synced" && dl.line.words && dl.line.words.length > 0
              ? `<div class="side-panel__lyric-line${clickableCls}">${dl.line.words
                  .map((w) => `<span class="side-panel__word" data-start="${w.start_ms}">${escapeHtml(w.text)}</span>`)
                  .join(" ")}</div>`
              : `<div class="side-panel__lyric-line${clickableCls}">${escapeHtml(dl.line.text)}</div>`
        )
        .join("") +
      `</div>`;
    lastActiveLyricIdx = -1;
    // La letra nueva arranca arriba: sin esto el resorte seguía yendo hacia donde estaba la de la canción
    // anterior y la letra se hundía hasta el fondo hasta que avanzaba el primer renglón.
    cancelGlide(body);
    body.scrollTop = 0;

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
  /** El siguiente instante en que algo cambia: el renglón que sigue o la próxima palabra del renglón activo. */
  function scheduleNext(activeIdx: number, positionMs: number, nextWordMs: number | null) {
    if (nextLineTimer !== undefined) clearTimeout(nextLineTimer);
    nextLineTimer = undefined;
    if (!store.get().isPlaying) return;
    const next = lyricsDisplayLines[activeIdx + 1];
    const at = Math.min(next ? next.startMs : Infinity, nextWordMs ?? Infinity);
    if (!Number.isFinite(at)) return;
    nextLineTimer = window.setTimeout(updateActiveLyricLine, Math.max(8, at - positionMs));
  }

  /** Letra por palabra (formato LRC mejorado): las palabras ya cantadas del renglón activo toman el color de énfasis. */
  function syncWords(activeIdx: number, positionMs: number, lines: NodeListOf<HTMLDivElement>): number | null {
    const row = lines[activeIdx];
    let nextStart: number | null = null;
    row?.querySelectorAll<HTMLSpanElement>(".side-panel__word").forEach((w) => {
      const start = Number(w.dataset.start);
      const sung = start <= positionMs;
      if (w.classList.contains("is-sung") !== sung) w.classList.toggle("is-sung", sung);
      if (!sung && (nextStart === null || start < nextStart)) nextStart = start;
    });
    return nextStart;
  }

  function updateActiveLyricLine() {
    if (activeTab !== "lyrics" || lyricsMode !== "synced" || !currentLyrics) return;
    const positionMs = getInterpolatedPositionSecs() * 1000;
    const activeIdx = findActiveLyricIndex(lyricsDisplayLines, positionMs);
    const lines = body.querySelectorAll<HTMLDivElement>(".side-panel__lyric-line");
    if (activeIdx !== lastActiveLyricIdx) body.querySelectorAll(".side-panel__word.is-sung").forEach((w) => w.classList.remove("is-sung"));
    scheduleNext(activeIdx, positionMs, syncWords(activeIdx, positionMs, lines));
    if (activeIdx === lastActiveLyricIdx) return;
    lastActiveLyricIdx = activeIdx;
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
  let lastShuffleRef: number[] | null = null;
  let lastShufflePos = -1;
  let lastShuffleOn = false;
  store.subscribe((s) => {
    renderInfo();
    // Punto 2: la ondita del marcador de instrumental solo se anima
    // mientras la canción efectivamente suena en ese tramo.
    body.classList.toggle("is-playing", s.isPlaying);
    const queueChanged =
      s.queue !== lastQueueRef ||
      s.queueIndex !== lastQueueIndex ||
      s.shuffleOrder !== lastShuffleRef ||
      s.shufflePos !== lastShufflePos ||
      s.shuffleEnabled !== lastShuffleOn;
    lastQueueRef = s.queue;
    lastQueueIndex = s.queueIndex;
    lastShuffleRef = s.shuffleOrder;
    lastShufflePos = s.shufflePos;
    lastShuffleOn = s.shuffleEnabled;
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
