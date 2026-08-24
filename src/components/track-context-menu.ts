import { api, type TrackRow, type SyncedLyrics } from "../lib/invoke";
import { insertNextInQueue, addToEndOfQueue, store, getInterpolatedPositionSecs, setKnownPosition } from "../lib/store";
import { icon } from "../lib/icons";
import { getVisiblePlaylists, getPlaylistWritePaths } from "../lib/playlists-store";
import { invalidateLyricsCache, loadLyricsForTrack } from "../lib/lyrics-loader";
import { openLyricsSyncEditor } from "./lyrics-sync-editor";
import { onAutoSyncProgress, AUTO_SYNC_STAGE_LABELS, markAutoSyncDone, type AutoSyncProgress } from "../lib/auto-sync";

// Bug real (reporte del usuario): la caja de letra de "Editar canción"
// mostraba el .lrc CRUDO — cada renglón con su marca de tiempo entre
// corchetes pegada al texto, tipo "[00:09.95]Letra de la línea" — que el
// usuario describió como "se ve muy fea, no está integrada a la app en lo
// absoluto". Dos problemas separados que se resuelven juntos acá:
// 1. La caja en sí era un <textarea> sin ningún estilo propio (el CSS de
//    esta app nunca le puso nada) — quedaba con la apariencia por defecto
//    del navegador (blanca, con manija de resize nativa) en vez de calzar
//    con el resto de un diálogo oscuro. Eso se arregla en global.css.
// 2. El formato en sí, aunque estuviera bien pintado, sigue siendo texto
//    LRC crudo — pensado para que lo lea un programa, no una persona.
//    `formatTimestamp`/`lyricsToDisplayText` (reemplaza a la vieja
//    `lyricsToLrcText`) muestra en cambio "0:09  Letra de la línea": sin
//    corchetes, sin ceros de más adelante del minuto, con dos espacios en
//    vez de pegado al texto — sigue siendo una marca de tiempo real (no
//    hace falta tocarla si no se está corrigiendo esa línea puntual), pero
//    se lee como una marca de tiempo de subtítulos, no como código.
function formatTimestamp(ms: number): string {
  const totalMs = Math.max(0, Math.round(ms));
  const mm = Math.floor(totalMs / 60000);
  const ss = Math.floor((totalMs % 60000) / 1000);
  const cs = Math.floor((totalMs % 1000) / 10);
  return `${mm}:${String(ss).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function lyricsToDisplayText(lyrics: SyncedLyrics): string {
  return lyrics.lines.map((l) => `${formatTimestamp(l.start_ms)}  ${l.text}`).join("\n");
}

// Reconoce tanto el formato de pantalla de acá arriba ("0:09  texto") como
// LRC real con corchetes (por si alguien pega letra ya sincronizada de otro
// lado directo en la caja) — cualquiera de los dos cuenta como "esto ya
// tiene sincronía", así que no hace falta inventarle tiempos sintéticos. El
// grupo de texto es OPCIONAL a propósito: un tramo instrumental marcado en
// el sincronizador (lyrics-sync-editor.ts) queda como "1:23.45" solo, sin
// nada después — exigir texto ahí rompía el guardado real (bug real,
// reporte del usuario: "añadí un instrumental... pero no se guarda"): el
// renglón no matcheaba, `displayTextToLrc` lo dejaba tal cual sin
// corchetes, y un .lrc con una línea suelta sin corchetes se ignora al
// volver a leerlo.
const DISPLAY_TIMESTAMP_RE = /^(\d{1,3}):([0-5]\d)(?:\.(\d{1,2}))?(?:\s+(.*))?$/;
const BRACKET_LRC_RE = /\[\d{1,2}:\d{2}(\.\d+)?\]/;

function looksLikeLrc(text: string): boolean {
  return BRACKET_LRC_RE.test(text) || text.split("\n").some((line) => DISPLAY_TIMESTAMP_RE.test(line.trim()));
}

// Convierte lo que haya en la caja (formato de pantalla, LRC real pegado, o
// una mezcla si el usuario editó algunos renglones y dejó otros tal cual)
// al .lrc real que espera `saveLocalLyrics`.
function displayTextToLrc(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (BRACKET_LRC_RE.test(trimmed)) return trimmed; // ya viene en LRC real
      const m = DISPLAY_TIMESTAMP_RE.exec(trimmed);
      if (!m) return trimmed; // renglón sin marca de tiempo reconocible — se deja tal cual
      const mm = m[1].padStart(2, "0");
      const ss = m[2];
      const cs = (m[3] ?? "00").padEnd(2, "0").slice(0, 2);
      return `[${mm}:${ss}.${cs}]${m[4] ?? ""}`;
    })
    .join("\n");
}

// Punto 5: si el usuario escribió/pegó letra SIN marcas de tiempo (texto
// plano), se le reparten tiempos sintéticos a lo largo de la duración real
// de la canción — mismo criterio que ya usa el backend para letras sin
// sincronía que vienen de LRCLIB (build_synthetic_lines en lyrics/mod.rs,
// MISMO margen del 4%/12s tope reservado en cada punta — ver el comentario
// grande ahí sobre por qué, en resumen: reparto parejo de punta a punta
// hacía que la letra empezara a moverse antes de que arrancara a cantarse,
// para cualquier canción con intro instrumental), acá repetido en TS
// porque el guardado es puramente del lado del frontend.
function buildSyntheticLrcText(plainText: string, durationSecs: number): string {
  const lines = plainText
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return "";
  const totalMs = durationSecs > 0 ? durationSecs * 1000 : lines.length * 3000;
  const marginMs = Math.min(totalMs * 0.04, 12000);
  const usableMs = Math.max(0, totalMs - marginMs * 2);
  return lines
    .map((text, i) => {
      const ms = Math.round(marginMs + (i / lines.length) * usableMs);
      const mm = Math.floor(ms / 60000);
      const ss = Math.floor((ms % 60000) / 1000);
      const cs = Math.floor((ms % 1000) / 10);
      return `[${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}.${String(cs).padStart(2, "0")}]${text}`;
    })
    .join("\n");
}

let openMenuEl: HTMLElement | null = null;

function closeMenu() {
  openMenuEl?.remove();
  openMenuEl = null;
  document.removeEventListener("click", closeMenu);
}

export interface TrackContextMenuOptions {
  track: TrackRow;
  /// Si la fila viene de una playlist, permite ofrecer "Quitar de la lista"
  /// (a diferencia de "Eliminar", que borra el archivo del disco).
  playlistContext?: { path: string; siblingPath?: string };
  onChanged?: () => void; // refrescar la tabla después de editar/quitar/eliminar
}

const SESSION_SKIP_DELETE_CONFIRM_KEY = "sonora:skipDeleteConfirmSession";

export function showTrackContextMenu(x: number, y: number, opts: TrackContextMenuOptions) {
  closeMenu();
  const { track, playlistContext, onChanged } = opts;

  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;

  function item(iconName: Parameters<typeof icon>[0], label: string, onClick: () => void, opts2: { danger?: boolean; hasSubmenu?: boolean; separatorBefore?: boolean } = {}) {
    if (opts2.separatorBefore) {
      const sep = document.createElement("div");
      sep.className = "ctx-menu__separator";
      menu.appendChild(sep);
    }
    const btn = document.createElement("button");
    btn.className = "ctx-menu__item" + (opts2.danger ? " ctx-menu__item--danger" : "");
    btn.innerHTML = `${icon(iconName, 15)}<span>${label}</span>${opts2.hasSubmenu ? icon("chevronDown", 12) : ""}`;
    if (!opts2.hasSubmenu) {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
        closeMenu();
      });
    }
    menu.appendChild(btn);
    return btn;
  }

  item("music", "Reproducir a continuación", () => insertNextInQueue(track));
  item("listPlus", "Añadir al final", () => addToEndOfQueue(track));

  // --- Añadir a playlist, con submenú (hover o clic, +1s o inmediato) ---
  const addToPlaylistBtn = item("listMusic", "Añadir a la lista de reproducción", () => {}, { hasSubmenu: true });
  const submenu = document.createElement("div");
  submenu.className = "ctx-menu ctx-menu__submenu";
  const playlists = getVisiblePlaylists();
  if (playlists.length === 0) {
    const empty = document.createElement("div");
    empty.className = "ctx-menu__empty";
    empty.textContent = "No hay playlists creadas";
    submenu.appendChild(empty);
  } else {
    // Punto 6 (décima ronda): antes se podía "añadir" la misma canción a la
    // misma playlist las veces que quisieras (duplicados silenciosos). Se
    // arma el botón de cada playlist de una (para que el menú siga
    // abriendo al toque), y en paralelo se revisa si la canción ya está en
    // cada una — si ya está, el botón queda con un chulito y desactivado
    // (un botón disabled no dispara click solo, así que alcanza con eso,
    // sin agregar ninguna otra verificación en el handler).
    for (const pl of playlists) {
      const plBtn = document.createElement("button");
      plBtn.className = "ctx-menu__item";
      plBtn.innerHTML = `<span class="ctx-menu__item-check"></span><span>${pl.name}</span>`;
      plBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          const parsed = (await api.loadPlaylistFile(pl.path)) as {
            name: string;
            entries: { path: string; duration_secs: number; display_title: string | null }[];
          };
          parsed.entries.push({ path: track.path, duration_secs: track.duration_secs, display_title: track.title });
          // Punto 14: escribir en TODAS las rutas conocidas de esta
          // playlist (la .mbp local y su .m3u8 externa pareada, si la
          // tiene) — si no, el cambio queda "local" y otra app que lea
          // el otro archivo nunca lo ve.
          for (const writePath of getPlaylistWritePaths(pl)) {
            await api.savePlaylistFile(parsed, writePath);
          }
        } catch (err) {
          alert(`No se pudo agregar a la playlist: ${err}`);
        }
        closeMenu();
      });
      submenu.appendChild(plBtn);

      api
        .loadPlaylistFile(pl.path)
        .then((parsed) => {
          const entries = (parsed as { entries: { path: string }[] }).entries;
          if (entries.some((e) => e.path === track.path)) {
            plBtn.disabled = true;
            plBtn.classList.add("ctx-menu__item--already-added");
            plBtn.title = "Ya está en esta playlist";
            plBtn.querySelector(".ctx-menu__item-check")!.innerHTML = icon("check", 13);
          }
        })
        .catch(() => {
          /* si no se puede leer, se deja el botón tal cual (sin chulito) */
        });
    }
  }
  addToPlaylistBtn.appendChild(submenu);
  let submenuTimer: number | undefined;
  addToPlaylistBtn.addEventListener("mouseenter", () => {
    submenuTimer = window.setTimeout(() => submenu.classList.add("is-visible"), 300);
  });
  addToPlaylistBtn.addEventListener("mouseleave", () => window.clearTimeout(submenuTimer));
  addToPlaylistBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    submenu.classList.toggle("is-visible");
  });

  item("pencil", "Editar", () => showEditModal(track, onChanged));

  if (playlistContext) {
    item("x", "Quitar (de la lista)", async () => {
      try {
        const parsed = (await api.loadPlaylistFile(playlistContext.path)) as {
          name: string;
          entries: { path: string }[];
        };
        parsed.entries = parsed.entries.filter((e) => e.path !== track.path);
        for (const writePath of getPlaylistWritePaths(playlistContext)) {
          await api.savePlaylistFile(parsed, writePath);
        }
        onChanged?.();
      } catch (err) {
        alert(`No se pudo quitar de la playlist: ${err}`);
      }
    });
  }

  item(
    "trash2",
    "Eliminar",
    async () => {
      const skip = sessionStorage.getItem(SESSION_SKIP_DELETE_CONFIRM_KEY) === "true";
      if (skip) {
        await api.deleteTrackFile(track.path);
        onChanged?.();
        return;
      }
      showDeleteConfirm(track, onChanged);
    },
    { danger: true, separatorBefore: true }
  );

  document.body.appendChild(menu);
  openMenuEl = menu;

  // Ajustar si se sale de la pantalla.
  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = `${x - rect.width}px`;
  if (rect.bottom > window.innerHeight) menu.style.top = `${y - rect.height}px`;

  setTimeout(() => document.addEventListener("click", closeMenu), 0);
}

// Diálogo de progreso para "Sincronizar automáticamente" — se queda
// arriba de "Editar canción" (mismo z-index alto que ya usa el resto de
// diálogos superpuestos de esta pantalla, ver showResetConfirm en
// lyrics-sync-editor.ts) mientras corre todo el proceso: la primera vez
// puede incluir la descarga de whisper.cpp + el modelo (~1.5GB), después
// preparar el audio, transcribir y alinear. Sin botón de cancelar a
// propósito en esta primera versión — es un proceso de un solo tiro, como
// "Cortar canción" o "Guardar", no algo para interrumpir a mitad de
// camino.
function showAutoSyncProgress(modelAlreadyReady: boolean) {
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.style.zIndex = "1700";
  overlay.innerHTML = `
    <div class="confirm-dialog auto-sync-progress-dialog">
      <div class="confirm-dialog__title">Sincronizando automáticamente</div>
      <div class="confirm-dialog__body" id="as-stage-label">${modelAlreadyReady ? "Preparando..." : "Puede tardar bastante la primera vez (descarga de ~1.5 GB + reconocer la voz)"}</div>
      <div class="auto-sync-progress__bar-track"><div class="auto-sync-progress__bar-fill is-indeterminate" id="as-bar-fill"></div></div>
      <div class="auto-sync-progress__detail" id="as-detail"></div>
    </div>
  `;
  document.body.appendChild(overlay);
  const stageLabel = overlay.querySelector<HTMLDivElement>("#as-stage-label")!;
  const barFill = overlay.querySelector<HTMLDivElement>("#as-bar-fill")!;
  const detail = overlay.querySelector<HTMLDivElement>("#as-detail")!;

  return {
    update(p: AutoSyncProgress) {
      stageLabel.textContent = AUTO_SYNC_STAGE_LABELS[p.stage] ?? p.stage;
      detail.textContent = p.detail;
      if (p.pct >= 0) {
        barFill.classList.remove("is-indeterminate");
        barFill.style.width = `${p.pct}%`;
      } else {
        barFill.classList.add("is-indeterminate");
        barFill.style.width = "";
      }
    },
    close() {
      overlay.remove();
    },
  };
}

function showEditModal(track: TrackRow, onChanged?: () => void) {
  const currentFileName = track.path.split(/[\\/]/).pop() ?? "";
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `
    <div class="confirm-dialog edit-track-dialog">
      <div class="confirm-dialog__title">Editar canción</div>
      <div class="edit-track-dialog__grid">
        <label>Título<input id="edit-title" value="${track.title ?? ""}" autocomplete="off" /></label>
        <label>Artista<input id="edit-artist" value="${track.artist ?? ""}" autocomplete="off" /></label>
        <label>Álbum<input id="edit-album" value="${track.album ?? ""}" autocomplete="off" /></label>
        <label>Año<input id="edit-year" type="number" value="${track.year ?? ""}" autocomplete="off" /></label>
        <label>Género<input id="edit-genre" value="${track.genre ?? ""}" autocomplete="off" /></label>
        <label>Nombre de archivo<input id="edit-filename" value="${currentFileName}" autocomplete="off" /></label>
      </div>
      <label class="edit-track-dialog__lyrics-label">
        Letra
        <span class="edit-track-dialog__lyrics-hint">Cada renglón empieza con su marca de tiempo (minuto:segundo) — no hace falta tocarla si no estás corrigiendo esa línea puntual.</span>
        <div class="edit-track-dialog__sync-row">
          <button type="button" class="btn-secondary" id="edit-sync-start">${icon("activity", 14)} Sincronizar con la canción</button>
          <button type="button" class="btn-secondary" id="edit-auto-sync-start" title="Reconoce la voz de la canción y alinea la letra sola, sin tener que marcar renglón por renglón">${icon("sparkles", 14)} Sincronizar automáticamente</button>
        </div>
        <div class="edit-track-dialog__lyrics-editor">
          <div class="edit-track-dialog__lyrics-gutter" id="edit-lyrics-gutter"></div>
          <textarea id="edit-lyrics" class="edit-track-dialog__lyrics-area" placeholder="Cargando letra existente..." spellcheck="false"></textarea>
        </div>
      </label>
      <div class="confirm-dialog__actions" style="justify-content:space-between;">
        <button class="btn-secondary" id="edit-cut">${icon("scissors", 15)} Cortar canción</button>
        <div style="display:flex; gap:10px;">
          <button class="btn-secondary" id="edit-cancel">Cancelar</button>
          <button class="confirm-dialog__delete" id="edit-save" style="background:var(--color-accent); color:var(--color-bg);">Guardar</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const lyricsTextarea = overlay.querySelector<HTMLTextAreaElement>("#edit-lyrics")!;
  const lyricsGutter = overlay.querySelector<HTMLDivElement>("#edit-lyrics-gutter")!;
  let originalLyricsText = "";
  let usedAutoSyncThisSession = false;

  // Bug real (reporte del usuario): la caja no tenía numeración de
  // renglones — un <textarea> no expone "en qué línea visual está esto" de
  // forma nativa, así que se arma a mano: un número por cada '\n' del
  // texto, con el renglón donde está el cursor resaltado aparte. Mismo
  // patrón que ya se usa en el editor de letra de Alejo Tools.
  function renderLyricsGutter() {
    const lines = lyricsTextarea.value.split("\n");
    const caretLine = lyricsTextarea.value.slice(0, lyricsTextarea.selectionStart).split("\n").length;
    lyricsGutter.innerHTML = lines
      .map((_, i) => `<div class="edit-track-dialog__lyrics-gutter-line${i + 1 === caretLine ? " current" : ""}">${i + 1}</div>`)
      .join("");
    lyricsGutter.scrollTop = lyricsTextarea.scrollTop;
  }
  lyricsTextarea.addEventListener("input", renderLyricsGutter);
  lyricsTextarea.addEventListener("click", renderLyricsGutter);
  lyricsTextarea.addEventListener("keyup", renderLyricsGutter);
  lyricsTextarea.addEventListener("scroll", () => (lyricsGutter.scrollTop = lyricsTextarea.scrollTop));

  // Precarga: local (.lrc) primero; si no hay, lo que ya se haya
  // encontrado remoto (LRCLIB) para esta pista sirve como borrador para
  // corregir en vez de arrancar de cero. Si el usuario ya empezó a
  // escribir antes de que esto termine, no le pisamos lo que tecleó.
  (async () => {
    const local = await api.getLocalLyrics(track.path).catch(() => null);
    const source = local && local.lines.length > 0 ? local : (await loadLyricsForTrack(track).catch(() => null))?.lyrics;
    if (lyricsTextarea.value !== "") return; // el usuario ya escribió algo
    if (source && source.lines.length > 0) {
      originalLyricsText = lyricsToDisplayText(source);
      lyricsTextarea.value = originalLyricsText;
      renderLyricsGutter();
    }
    lyricsTextarea.placeholder = "Sin letra encontrada. Escribí o pegá la letra acá.";
  })();
  renderLyricsGutter();

  // Punto (pedido del usuario): "arreglar el sistema de las lyrics para
  // que pueda estar sincronizado desde cualquier momento" + "que no sea
  // una caja sino que tome toda la pantalla" — el margen sintético (ver
  // buildSyntheticLrcText) es una aproximación; esto es la solución de
  // verdad. Le pasa el control a lyrics-sync-editor.ts (pantalla completa,
  // onda, marcadores arrastrables) con el texto actual de la caja, y
  // cuando el usuario termina, lo que haya sincronizado vuelve a escribirse
  // acá — el diálogo de "Editar canción" sigue siendo el único lugar donde
  // se guarda de verdad (con "Guardar"), esto solo llena la caja.
  overlay.querySelector("#edit-sync-start")!.addEventListener("click", () => {
    openLyricsSyncEditor({
      track,
      initialText: lyricsTextarea.value,
      onDone: (text) => {
        lyricsTextarea.value = text;
        renderLyricsGutter();
      },
      onCancel: () => {},
    });
  });

  // Punto (pedido del usuario): "implementa el sistema que detecta de
  // manera correcta la letra y las sincroniza" — reconoce la voz de la
  // canción (whisper.cpp, local) y alinea eso contra la letra REAL que ya
  // esté en la caja (ver auto_sync/mod.rs en el backend para el porqué:
  // necesita saber cuál es la letra correcta, no la adivina de la nada).
  overlay.querySelector("#edit-auto-sync-start")!.addEventListener("click", () => void runAutoSync());

  async function runAutoSync() {
    if (lyricsTextarea.value.trim() === "") {
      alert("Escribí o pegá la letra primero — hace falta saber cuál es la letra correcta para poder alinearla con el audio.");
      return;
    }
    const alreadyReady = await api.autoSyncStatus().catch(() => false);
    const progressDialog = showAutoSyncProgress(alreadyReady);
    const unlisten = await onAutoSyncProgress((p) => progressDialog.update(p));
    try {
      const result = await api.autoSyncLyrics(track.path, lyricsTextarea.value);
      lyricsTextarea.value = lyricsToDisplayText(result);
      renderLyricsGutter();
      progressDialog.close();
      // Recién se marca "hecho" (para el modo "solo pendientes" del lote
      // en Configuración) cuando de verdad se guarde con "Guardar" más
      // abajo — hasta ahí esto solo llenó la caja, todavía se puede
      // cancelar sin que nada haya cambiado en el disco.
      usedAutoSyncThisSession = true;
    } catch (err) {
      progressDialog.close();
      alert(`No se pudo sincronizar automáticamente: ${err}`);
    } finally {
      unlisten();
    }
  }

  function closeModal() {
    overlay.remove();
  }

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeModal();
  });
  overlay.querySelector("#edit-cancel")!.addEventListener("click", () => closeModal());
  overlay.querySelector("#edit-cut")!.addEventListener("click", () => {
    closeModal();
    showCutTrackModal(track);
  });
  overlay.querySelector("#edit-save")!.addEventListener("click", async () => {
    const val = (id: string) => (overlay.querySelector<HTMLInputElement>(id)!.value || "").trim();

    try {
      await api.updateTrackMetadata(
        track.path,
        val("#edit-title") || null,
        val("#edit-artist") || null,
        val("#edit-album") || null,
        val("#edit-year") ? Number(val("#edit-year")) : null,
        val("#edit-genre") || null
      );

      const newFileName = val("#edit-filename");
      let finalPath = track.path;
      if (newFileName && newFileName !== currentFileName) {
        finalPath = await api.renameTrackFile(track.path, newFileName);
      }

      // Punto 5 (ronda G): si el usuario tocó el cuadro de letra, se
      // guarda como .lrc al lado del archivo de audio. Lo que haya en la
      // caja (formato de pantalla "0:09  texto", LRC real pegado, o texto
      // plano sin ninguna marca) se convierte al .lrc real que espera
      // saveLocalLyrics — texto realmente sin marcas de tiempo se reparte
      // con tiempos sintéticos.
      const lyricsValue = lyricsTextarea.value;
      if (lyricsValue.trim() !== originalLyricsText.trim()) {
        const lrcText = looksLikeLrc(lyricsValue)
          ? displayTextToLrc(lyricsValue)
          : buildSyntheticLrcText(lyricsValue, track.duration_secs);
        await api.saveLocalLyrics(finalPath, lrcText);
        // Recién ACÁ, guardado de verdad — el modo por lote de
        // Configuración usa esto para saltear canciones ya hechas.
        if (usedAutoSyncThisSession) markAutoSyncDone(finalPath);
      }

      // Punto 3 (ronda G): editar acá cambia título/artista (y quizás la
      // ruta, si se renombró el archivo) — sin esto, el resto de la app
      // (now-playing, panel lateral, modo cine) seguía mostrando los
      // datos viejos hasta cambiar de canción, y la letra cacheada con la
      // metadata anterior nunca se volvía a buscar con la corregida.
      invalidateLyricsCache(track.path);
      if (finalPath !== track.path) invalidateLyricsCache(finalPath);
      const fresh = await api.getTrackByPath(finalPath).catch(() => null);
      if (fresh) {
        if (store.get().currentTrack?.path === track.path) {
          store.set({ currentTrack: fresh });
        }
        window.dispatchEvent(new CustomEvent("sonora:track-metadata-updated", { detail: fresh }));
      }

      onChanged?.();
      closeModal();
    } catch (err) {
      alert(`No se pudo guardar: ${err}`);
    }
  });
}

function formatCutTime(secs: number): string {
  if (!isFinite(secs) || secs < 0) secs = 0;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function showCutTrackModal(track: TrackRow) {
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `
    <div class="confirm-dialog cut-track-dialog">
      <div class="confirm-dialog__title">Cortar canción</div>
      <div class="cut-track-dialog__waveform-wrap" id="cut-wrap">
        <canvas class="cut-track-dialog__waveform" id="cut-canvas"></canvas>
        <div class="cut-track-dialog__shade cut-track-dialog__shade--left" id="cut-shade-left"></div>
        <div class="cut-track-dialog__shade cut-track-dialog__shade--right" id="cut-shade-right"></div>
        <div class="cut-track-dialog__playhead" id="cut-playhead"></div>
        <div class="cut-track-dialog__handle" id="cut-handle-start" title="Inicio del corte"></div>
        <div class="cut-track-dialog__handle" id="cut-handle-end" title="Fin del corte"></div>
      </div>
      <div class="cut-track-dialog__transport">
        <button class="btn-secondary" id="cut-goto-start" title="Ir al inicio">${icon("chevronLeft", 16)}</button>
        <button class="transport__play" id="cut-play" title="Reproducir/Pausar">${icon("play", 16)}</button>
        <button class="btn-secondary" id="cut-goto-end" title="Ir a 5s antes del final del corte">${icon(
          "chevronRight",
          16
        )}</button>
        <span class="mono" id="cut-time" style="margin-left:8px; color:var(--color-text-secondary); font-size:12.5px;">0:00 / ${formatCutTime(
          track.duration_secs
        )}</span>
      </div>
      <div class="confirm-dialog__actions">
        <button class="btn-secondary" id="cut-cancel">Salir sin guardar</button>
        <button class="confirm-dialog__delete" id="cut-save" style="background:var(--color-accent); color:var(--color-bg);">Guardar corte</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const wrap = overlay.querySelector<HTMLDivElement>("#cut-wrap")!;
  const canvas = overlay.querySelector<HTMLCanvasElement>("#cut-canvas")!;
  const ctx = canvas.getContext("2d")!;
  const shadeLeft = overlay.querySelector<HTMLDivElement>("#cut-shade-left")!;
  const shadeRight = overlay.querySelector<HTMLDivElement>("#cut-shade-right")!;
  const playhead = overlay.querySelector<HTMLDivElement>("#cut-playhead")!;
  const handleStart = overlay.querySelector<HTMLDivElement>("#cut-handle-start")!;
  const handleEnd = overlay.querySelector<HTMLDivElement>("#cut-handle-end")!;
  const playBtn = overlay.querySelector<HTMLButtonElement>("#cut-play")!;
  const timeLabel = overlay.querySelector<HTMLSpanElement>("#cut-time")!;
  const gotoStartBtn = overlay.querySelector<HTMLButtonElement>("#cut-goto-start")!;
  const gotoEndBtn = overlay.querySelector<HTMLButtonElement>("#cut-goto-end")!;
  const cancelBtn = overlay.querySelector<HTMLButtonElement>("#cut-cancel")!;
  const saveBtn = overlay.querySelector<HTMLButtonElement>("#cut-save")!;

  const duration = track.duration_secs;
  let startSecs = 0;
  let endSecs = duration;
  let peaks: number[] = new Array(200).fill(0.15);

  function drawWave() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === 0 || h === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const barCount = peaks.length;
    const gap = 1;
    const barWidth = Math.max(1, w / barCount - gap);
    const barColor = getComputedStyle(document.documentElement).getPropertyValue("--color-text-secondary").trim() || "#888";
    ctx.fillStyle = barColor;
    for (let i = 0; i < barCount; i++) {
      const x = i * (w / barCount);
      const barH = Math.max(2, peaks[i] * (h - 4));
      const y = (h - barH) / 2;
      ctx.fillRect(x, y, barWidth, barH);
    }
  }
  api
    .getWaveformPeaks(track.path)
    .then((p) => {
      peaks = p;
      drawWave();
    })
    .catch(() => {});
  drawWave();
  window.addEventListener("resize", drawWave);

  function updateHandlesUI() {
    const startPct = duration > 0 ? (startSecs / duration) * 100 : 0;
    const endPct = duration > 0 ? (endSecs / duration) * 100 : 100;
    handleStart.style.left = `${startPct}%`;
    handleEnd.style.left = `${endPct}%`;
    shadeLeft.style.width = `${startPct}%`;
    shadeRight.style.width = `${100 - endPct}%`;
  }
  updateHandlesUI();

  // --- Arrastre de los handles de inicio/fin sobre la onda ---
  const MIN_GAP_SECS = 1;
  function pctFromEvent(e: PointerEvent): number {
    const rect = wrap.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  }
  function wireHandleDrag(handle: HTMLDivElement, isStart: boolean) {
    handle.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        const secs = pctFromEvent(ev) * duration;
        if (isStart) {
          startSecs = Math.max(0, Math.min(secs, endSecs - MIN_GAP_SECS));
        } else {
          endSecs = Math.min(duration, Math.max(secs, startSecs + MIN_GAP_SECS));
        }
        updateHandlesUI();
      };
      const onUp = () => {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
    });
  }
  wireHandleDrag(handleStart, true);
  wireHandleDrag(handleEnd, false);

  // --- Preview de reproducción: usa el motor de audio real (no hay otro),
  // pero sin tocar el store global para no pisar lo que esté sonando
  // afuera de este modal — se restaura todo tal cual estaba al cerrar. ---
  const previousState = store.get();
  const previousTrack = previousState.currentTrack;
  const previousWasPlaying = previousState.isPlaying;
  const previousPosition = getInterpolatedPositionSecs();
  let previewLoaded = false;
  let previewPlaying = false;

  async function ensurePreviewLoaded() {
    if (previewLoaded) return;
    await api.playTrack(track.path, previousState.volume);
    await api.setPaused(true);
    previewLoaded = true;
  }

  function updatePlayheadFromSecs(secs: number) {
    const pct = duration > 0 ? (secs / duration) * 100 : 0;
    playhead.style.left = `${pct}%`;
    timeLabel.textContent = `${formatCutTime(secs)} / ${formatCutTime(duration)}`;
  }
  updatePlayheadFromSecs(0);

  playBtn.addEventListener("click", async () => {
    await ensurePreviewLoaded();
    if (previewPlaying) {
      await api.setPaused(true);
      previewPlaying = false;
      playBtn.innerHTML = icon("play", 16);
    } else {
      const pos = await api.getPositionSecs().catch(() => startSecs);
      if (pos < startSecs || pos >= endSecs) await api.seekTo(startSecs);
      await api.setPaused(false);
      previewPlaying = true;
      playBtn.innerHTML = icon("pause", 16);
    }
  });
  gotoStartBtn.addEventListener("click", async () => {
    await ensurePreviewLoaded();
    await api.seekTo(startSecs);
    updatePlayheadFromSecs(startSecs);
  });
  gotoEndBtn.addEventListener("click", async () => {
    await ensurePreviewLoaded();
    const target = Math.max(startSecs, endSecs - 5);
    await api.seekTo(target);
    updatePlayheadFromSecs(target);
  });

  const pollHandle = window.setInterval(async () => {
    if (!previewLoaded || !previewPlaying) return;
    try {
      const pos = await api.getPositionSecs();
      updatePlayheadFromSecs(pos);
      // Al llegar al final del corte, pausa sola — la idea es "escuchar
      // hasta donde llega", no seguir de largo con el resto de la canción.
      if (pos >= endSecs) {
        await api.setPaused(true);
        previewPlaying = false;
        playBtn.innerHTML = icon("play", 16);
      }
    } catch {
      /* sin reproducción activa */
    }
  }, 200);

  async function restorePreviousPlayback() {
    window.clearInterval(pollHandle);
    window.removeEventListener("resize", drawWave);
    if (!previewLoaded) return;
    if (previousTrack) {
      await api.playTrack(previousTrack.path, previousState.volume).catch(() => {});
      await api.seekTo(previousPosition).catch(() => {});
      await api.setPaused(!previousWasPlaying).catch(() => {});
      setKnownPosition(previousPosition);
    } else {
      await api.setPaused(true).catch(() => {});
    }
  }

  async function closeModal() {
    await restorePreviousPlayback();
    overlay.remove();
  }
  cancelBtn.addEventListener("click", closeModal);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeModal();
  });
  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    saveBtn.textContent = "Guardando...";
    try {
      await api.cutTrack(track.path, startSecs, endSecs);
      await closeModal();
      // El corte se guarda como archivo nuevo al lado del original — un
      // reescaneo silencioso de las carpetas ya configuradas lo suma a la
      // biblioteca sin que el usuario tenga que ir a buscarlo a mano.
      try {
        const roots: string[] = JSON.parse(localStorage.getItem("sonora:libraryRoots") ?? "[]");
        if (roots.length > 0) await api.scanLibrary(roots);
      } catch {
        /* no es crítico si esto falla, el usuario puede reescanear a mano */
      }
    } catch (err) {
      alert(`No se pudo guardar el corte: ${err}`);
      saveBtn.disabled = false;
      saveBtn.textContent = "Guardar corte";
    }
  });
}

function showDeleteConfirm(track: TrackRow, onChanged?: () => void) {
  closeMenu();
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `
    <div class="confirm-dialog">
      <div class="confirm-dialog__title">¿Eliminar este archivo?</div>
      <div class="confirm-dialog__body">
        Esto borra <strong>${track.title ?? track.path}</strong> del disco de forma permanente, no solo de
        la biblioteca.
      </div>
      <label class="confirm-dialog__checkbox">
        <input type="checkbox" id="skip-confirm" /><span></span>
        No volver a preguntar en esta sesión
      </label>
      <div class="confirm-dialog__actions">
        <button class="btn-secondary" id="confirm-cancel">Cancelar</button>
        <button class="confirm-dialog__delete" id="confirm-delete">Eliminar</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  overlay.querySelector("#confirm-cancel")!.addEventListener("click", () => overlay.remove());
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) overlay.remove();
  });
  overlay.querySelector("#confirm-delete")!.addEventListener("click", async () => {
    const skipCheckbox = overlay.querySelector<HTMLInputElement>("#skip-confirm")!;
    if (skipCheckbox.checked) sessionStorage.setItem(SESSION_SKIP_DELETE_CONFIRM_KEY, "true");
    try {
      await api.deleteTrackFile(track.path);
      onChanged?.();
    } catch (err) {
      alert(`No se pudo eliminar: ${err}`);
    }
    overlay.remove();
  });
}
