import { icon } from "../lib/icons";
import { openCoverLightbox } from "./cover-lightbox";
import { speedFactor } from "../lib/motion";
import { playFromQueue, setShuffleEnabled } from "../lib/store";
import { playFeedback, shuffleFeedback, shuffleGlyphMarkup } from "../lib/transport-motion";
import { coverThumbSrc } from "../lib/cover-src";
import type { TrackRow } from "../lib/invoke";
import { t, tr } from "../lib/i18n";

// Cabecera de una lista de canciones, con el nombre de lo que se ve, cuántas hay, cuánto duran, y los
// botones Reproducir y Aleatorio junto a él. Dos formas:
//  - "row": una sola fila (biblioteca y listas automáticas), con el buscador a la derecha.
//  - "detail": portada y nombre grande (artista, álbum, género, playlist); el buscador queda recogido
//    en un botón y se abre al usarlo (todo con CSS, ver `.view-head` en global.css).

export function formatTotal(secs: number): string {
  const mins = Math.round(secs / 60);
  if (mins < 1) return t("dur.lessThanMin");
  if (mins < 60) return t("dur.min", { m: mins });
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h < 24) return m ? t("dur.hourMin", { h, m }) : t("dur.hour", { h });
  return t("dur.dayHour", { d: Math.floor(h / 24), h: h % 24 });
}

/** Cómo se dibuja la portada de la cabecera: una imagen, un mosaico de cuatro o un cuadro con icono. */
export type HeadArt = { covers: string[] } | { tile: string; background?: string };

/** Portadas distintas de una lista (para el mosaico): hasta cuatro, en el orden en que aparecen. */
export function mosaicCovers(tracks: TrackRow[], max = 4): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const track of tracks) {
    // Dos canciones del mismo álbum comparten portada: se distingue por álbum, no por archivo.
    const key = track.album ? `${track.album_artist ?? track.artist ?? ""}|${track.album}` : (track.cover_cache_path ?? "");
    if (!track.cover_cache_path || seen.has(key)) continue;
    seen.add(key);
    out.push(coverThumbSrc(track, 320));
    if (out.length === max) break;
  }
  return out;
}

export interface ViewHeaderOptions {
  variant: "row" | "detail";
  /** Barra de búsqueda y botón de columnas, ya armados (las vistas los cablean por su id). */
  tools: string;
  /** Título de la vista (en "detail" de "Ver por" no se usa: el nombre llega con `update`). */
  title?: string;
  hint?: string;
  playlistId?: string | null;
}

export function createViewHeader(opts: ViewHeaderOptions) {
  const detail = opts.variant === "detail";
  const el = document.createElement("header");
  el.className = `view-head view-head--${opts.variant}`;
  const play = detail
    ? `<button type="button" class="btn-primary view-head__play">${icon("play", 14)}<span>Reproducir</span></button>`
    : `<button type="button" class="view-head__play view-head__play--round" title="Reproducir" aria-label="Reproducir">${icon("play", 20)}</button>`;
  const shuffle = `<button type="button" class="view-head__icon view-head__shuffle" title="Aleatorio" aria-label="Aleatorio">${shuffleGlyphMarkup(18)}</button>`;
  el.innerHTML = detail
    ? `
      <div class="view-head__art" aria-hidden="true"></div>
      <div class="view-head__body">
        ${opts.title === undefined ? `<h2 class="view-head__name" data-no-i18n></h2>` : `<h1 class="view-head__name" data-no-i18n></h1>`}
        <div class="view-head__stats"></div>
        <div class="view-head__actions">
          ${play}${shuffle}
          <div class="view-head__tools">${opts.tools}</div>
        </div>
      </div>
    `
    : `
      ${play}
      <div class="view-head__titles">
        <h1></h1>
        <div class="view-head__stats"></div>
      </div>
      ${shuffle}
      <div class="view-head__tools">${opts.tools}</div>
      ${opts.hint ? `<div class="view-hint">${opts.hint}</div>` : ""}
    `;

  const heading = el.querySelector<HTMLElement>("h1, .view-head__name")!;
  if (opts.title !== undefined) heading.textContent = opts.title;
  const stats = el.querySelector<HTMLElement>(".view-head__stats")!;
  const art = el.querySelector<HTMLElement>(".view-head__art");
  const playBtn = el.querySelector<HTMLButtonElement>(".view-head__play")!;
  const shuffleBtn = el.querySelector<HTMLButtonElement>(".view-head__shuffle")!;
  playBtn.disabled = shuffleBtn.disabled = true;
  // Mientras llegan las canciones los botones esperan sin atenuarse: pasar de 40 % a 100 % al terminar se veía como un parpadeo.
  el.classList.add("is-loading");

  let tracks: TrackRow[] = [];
  const start = (index: number) => {
    const track = tracks[index];
    if (!track) return;
    playFromQueue(tracks, index, opts.playlistId ?? null);
    window.dispatchEvent(new CustomEvent("sonora:play-track-request", { detail: track }));
  };
  playBtn.addEventListener("click", () => {
    if (tracks.length === 0) return;
    playFeedback(playBtn);
    start(0);
  });
  shuffleBtn.addEventListener("click", () => {
    if (tracks.length === 0) return;
    shuffleFeedback(shuffleBtn);
    // Se prende el aleatorio general y se arranca en una canción cualquiera de esta lista.
    setShuffleEnabled(true);
    start(Math.floor(Math.random() * tracks.length));
  });

  // El buscador recogido se abre al tocar lo que asoma de él (la lupa), no solo el texto.
  el.querySelector<HTMLElement>(".search-bar")?.addEventListener("click", (e) => {
    const bar = e.currentTarget as HTMLElement;
    if (!(e.target as HTMLElement).closest("button")) bar.querySelector("input")?.focus();
  });

  // La portada de la cabecera se puede ampliar (como la del panel y la de la barra).
  art?.addEventListener("click", (e) => {
    const img = (e.target as HTMLElement).closest("img") ?? [...art.querySelectorAll<HTMLImageElement>(".view-head__art-layer:last-child img")][0];
    if (img?.src) openCoverLightbox(img.src, img);
  });

  let artKey = "";
  function setArt(next: HeadArt) {
    if (!art) return;
    const key = JSON.stringify(next);
    if (key === artKey) return;
    const first = artKey === "";
    artKey = key;
    const layer = document.createElement("div");
    layer.className = "view-head__art-layer";
    if ("covers" in next && next.covers.length > 0) {
      const covers = next.covers.length >= 4 ? next.covers.slice(0, 4) : next.covers.slice(0, 1);
      layer.classList.toggle("is-mosaic", covers.length === 4);
      for (const src of covers) {
        const img = document.createElement("img");
        img.alt = "";
        img.decoding = "async";
        img.src = src;
        layer.appendChild(img);
      }
    } else if ("tile" in next) {
      layer.classList.add("is-tile");
      layer.innerHTML = next.tile;
      if (next.background) layer.style.background = next.background;
    }
    const old = [...art.children] as HTMLElement[];
    art.appendChild(layer);
    const k = speedFactor();
    if (first || k === 0 || old.length === 0) {
      old.forEach((o) => o.remove());
      return;
    }
    // La portada nueva se funde sobre la anterior; las imágenes se esperan para que no entre en blanco.
    layer.style.opacity = "0";
    const images = [...layer.querySelectorAll("img")].map((img) => img.decode().catch(() => {}));
    void Promise.race([Promise.all(images), new Promise((r) => window.setTimeout(r, 160))]).then(() => {
      layer.style.removeProperty("opacity");
      const a = layer.animate([{ opacity: 0, transform: "scale(1.04)" }, { opacity: 1, transform: "none" }], {
        duration: 240 * k,
        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      });
      void a.finished.then(
        () => old.forEach((o) => o.remove()),
        () => old.forEach((o) => o.remove()),
      );
    });
  }

  let lastName: string | null = null;

  return {
    el,
    setArt,
    /** El nombre de lo elegido ("detail"); `null` = nada elegido todavía: solo queda la barra de búsqueda. */
    setName(name: string | null) {
      el.classList.toggle("is-unselected", name === null);
      if (name === lastName) return;
      const had = lastName !== null;
      lastName = name;
      // "(Desconocido)" es un dato de la app, no el nombre de nadie: se muestra en el idioma elegido.
      heading.textContent = name === "(Desconocido)" ? tr("(Desconocido)") : (name ?? "");
      const k = speedFactor();
      if (had && name !== null && k > 0) {
        for (const piece of [heading, stats]) {
          piece.animate([{ opacity: 0, translate: "0 6px" }, { opacity: 1, translate: "0 0" }], {
            duration: 220 * k,
            easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
          });
        }
      }
    },
    /** Se llama con lo que la vista está mostrando ahora (ya filtrado / buscado). */
    update(next: TrackRow[], searching = false) {
      tracks = next;
      el.classList.remove("is-loading");
      playBtn.disabled = shuffleBtn.disabled = next.length === 0;
      // Una vista sin canciones (y sin búsqueda) no cuenta nada: ya muestra su propio cartel.
      if (next.length === 0 && !searching) {
        stats.textContent = "";
        return;
      }
      const total = next.reduce((sum, tr) => sum + (tr.duration_secs || 0), 0);
      const count = t(searching ? "summary.found" : "summary.songs", { count: next.length, n: next.length.toLocaleString() });
      stats.textContent = next.length === 0 ? count : `${count} · ${formatTotal(total)}`;
    },
  };
}
