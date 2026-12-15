import { type TrackRow } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
import { store, playFromQueue } from "../lib/store";
import { coverThumbSrc } from "../lib/cover-src";
import { showTrackContextMenu } from "./track-context-menu";
import { swapActiveLibraryView } from "../lib/active-library-view";
import { staggerIn, visibleCount } from "../lib/motion";
import { appShown, markFirstContent } from "../lib/boot";
import { createEmptyState, noResultsState, type EmptyStateConfig } from "./empty-state";

// Sin portada real, el mismo criterio que ya usa "Ver por" (library.ts,
// groupThumbHtml): un mosaico de color estable a partir de un texto de la
// canción, en vez de salir a buscar una imagen a internet.
function hashHue(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  return hash % 360;
}

function coverTileHtml(t: TrackRow): string {
  const src = coverThumbSrc(t, 360);
  if (src) return `<img class="cover-grid__art" src="${src}" alt="" loading="lazy" decoding="async" />`;
  const hue = hashHue(t.artist ?? t.album ?? t.title ?? String(t.id));
  return `<div class="cover-grid__art cover-grid__art--generated" style="background: linear-gradient(135deg, hsl(${hue}, 55%, 42%), hsl(${
    (hue + 40) % 360
  }, 55%, 26%));"></div>`;
}

function formatDuration(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// Punto (rediseño visual "Blueprint Sonora" → Configuración → Biblioteca →
// "Vista de biblioteca"): hermano de createTrackTable (track-table.ts) para
// el modo "Cuadrícula" — mismo click=seleccionar/dblclick=reproducir/clic
// derecho=menú que la tabla, pero sin nada de columnas (no aplica a una
// grilla de tarjetas), así que expone un subconjunto más chico de la
// interfaz: solo `refresh`/`getTracks`, nunca `setColumns`/`setOrder`. Quien
// llama (library.ts) usa eso para saber si tiene que cablear o no el menú
// "⋮" de columnas.
export function createCoverGrid(
  container: HTMLElement,
  fetchTracks: (search: string) => Promise<TrackRow[]>,
  playlistContext?: { path: string; siblingPath?: string; playlistId?: string },
  options: { emptyState?: (search: string) => EmptyStateConfig | null } = {}
) {
  const wrapper = document.createElement("div");
  wrapper.className = "cover-grid";
  container.appendChild(wrapper);

  let lastTracks: TrackRow[] = [];
  let lastSearch = "";
  // La entrada animada de las tarjetas ocurre una sola vez por vista: los
  // refrescos (buscar, editar una canción) no deben volver a animar nada.
  let entered = false;

  async function renderTiles(search = "", animate = false) {
    lastSearch = search;
    let tracks: TrackRow[];
    try {
      tracks = await fetchTracks(search);
    } catch (err) {
      console.error("No se pudo buscar/cargar canciones:", err);
      wrapper.innerHTML = `<div class="cover-grid__empty">No se pudo buscar. Prueba de nuevo en un momento.</div>`;
      markFirstContent();
      return;
    }
    lastTracks = tracks;
    const currentPath = store.get().currentTrack?.path;
    const selectedId = store.get().selectedTrackId;

    if (tracks.length === 0) {
      const cfg: EmptyStateConfig = search.trim()
        ? noResultsState(search)
        : options.emptyState?.(search) ?? { icon: "music", title: "No hay canciones para mostrar" };
      wrapper.replaceChildren(createEmptyState(cfg));
      markFirstContent();
      return;
    }

    wrapper.innerHTML = tracks
      .map(
        (t, index) => `
      <button class="cover-grid__item${t.path === currentPath ? " is-playing" : ""}${
          t.id === selectedId ? " is-selected" : ""
        }" data-index="${index}" tabindex="${index === 0 ? 0 : -1}">
        <span class="cover-grid__art-wrap">${coverTileHtml(t)}</span>
        <span class="cover-grid__title">${escapeHtml(t.title ?? t.path.split(/[\\/]/).pop() ?? "(sin título)")}</span>
        <span class="cover-grid__artist">${escapeHtml(t.artist ?? "-")}</span>
        <span class="cover-grid__duration mono">${formatDuration(t.duration_secs)}</span>
      </button>`
      )
      .join("");
    lastHighlightedPath = currentPath;
    if (!entered && tracks.length > 0) {
      entered = true;
      const items = [...wrapper.querySelectorAll(".cover-grid__item")];
      void appShown.then(() => staggerIn(items, visibleCount(items)));
    } else if (animate && tracks.length > 0) {
      {
        const its = [...wrapper.querySelectorAll(".cover-grid__item")];
        staggerIn(its, visibleCount(its));
      }
    }
    markFirstContent();

    wrapper.querySelectorAll<HTMLButtonElement>(".cover-grid__item").forEach((el) => {
      const index = Number(el.dataset.index);
      const t = tracks[index];

      el.addEventListener("click", (e) => {
        e.stopPropagation();
        store.set({ selectedTrackId: t.id });
        wrapper.querySelectorAll(".cover-grid__item").forEach((it) => it.classList.remove("is-selected"));
        el.classList.add("is-selected");
      });

      const playTile = () => {
        // Mismo criterio que track-table.ts: el arranque real vive en
        // player-bar.ts, acá solo se pide vía evento.
        playFromQueue(tracks, index, playlistContext?.playlistId ?? null);
        window.dispatchEvent(new CustomEvent("sonora:play-track-request", { detail: t }));
      };
      el.addEventListener("dblclick", playTile);
      el.addEventListener("keydown", (e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        const viaKeyboard = (() => {
          try {
            return el.matches(":focus-visible");
          } catch {
            return true;
          }
        })();
        if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
          const r = el.getBoundingClientRect();
          showTrackContextMenu(r.left + r.width / 2, r.top + r.height / 2, {
            track: t,
            playlistContext,
            onChanged: () => renderTiles(lastSearch),
            play: playTile,
            fromKeyboard: true,
          });
          return;
        }
        if (!viaKeyboard) return;
        const cols = Math.max(1, getComputedStyle(wrapper).gridTemplateColumns.split(" ").length);
        const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols };
        if (e.key in step) {
          e.preventDefault();
          e.stopPropagation();
          const items = wrapper.querySelectorAll<HTMLButtonElement>(".cover-grid__item");
          const to = items[Math.max(0, Math.min(items.length - 1, index + step[e.key]))];
          if (to && to !== el) {
            items.forEach((it) => (it.tabIndex = -1));
            to.tabIndex = 0;
            to.focus();
            store.set({ selectedTrackId: tracks[Number(to.dataset.index)].id });
            items.forEach((it) => it.classList.toggle("is-selected", it === to));
          }
        } else if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          playTile();
        }
      });

      el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showTrackContextMenu(e.clientX, e.clientY, {
          track: t,
          playlistContext,
          onChanged: () => renderTiles(lastSearch),
          play: playTile,
        });
      });
    });
  }

  // Ver el mismo comentario en track-table.ts: solo repintar si cambió la
  // canción que suena, no en cada aviso de posición del store.
  let lastHighlightedPath: string | undefined | null = null;
  function refreshPlayingHighlight() {
    const currentPath = store.get().currentTrack?.path;
    if (currentPath === lastHighlightedPath) return;
    lastHighlightedPath = currentPath;
    wrapper.querySelectorAll<HTMLButtonElement>(".cover-grid__item").forEach((el) => {
      const t = lastTracks[Number(el.dataset.index)];
      el.classList.toggle("is-playing", !!t && t.path === currentPath);
    });
  }

  const onDocumentClick = (e: MouseEvent) => {
    const target = e.target as Node;
    if (!target.isConnected) return;
    if (!wrapper.contains(target)) {
      store.set({ selectedTrackId: null });
      wrapper.querySelectorAll(".cover-grid__item").forEach((el) => el.classList.remove("is-selected"));
    }
  };
  document.addEventListener("click", onDocumentClick);
  const unsubscribeStore = store.subscribe(refreshPlayingHighlight);
  swapActiveLibraryView(() => {
    document.removeEventListener("click", onDocumentClick);
    unsubscribeStore();
  });

  renderTiles();

  return {
    refresh: renderTiles,
    getTracks: () => lastTracks,
  };
}
