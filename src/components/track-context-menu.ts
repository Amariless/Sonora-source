import { api, type TrackRow, type SyncedLyrics } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
import { insertNextInQueue, addToEndOfQueue, store, getInterpolatedPositionSecs, setKnownPosition } from "../lib/store";
import { icon } from "../lib/icons";
import { getVisiblePlaylists, getPlaylistWritePaths, createNewNormalPlaylist } from "../lib/playlists-store";
import { showCreatePlaylistDialog } from "../lib/create-playlist-dialog";
import { openSmartPlaylistEditorDialog } from "../lib/smart-playlist-editor-dialog";
import { invalidateLyricsCache, loadLyricsForTrack } from "../lib/lyrics-loader";
import { getLyricsOnline } from "../lib/lyrics-online-config";
import { openLyricsSyncEditor } from "./lyrics-sync-editor";
import { openCutTrackEditor } from "./cut-track-editor";
import { showUnsavedChangesConfirm } from "../lib/unsaved-changes-dialog";
import { setRating } from "../lib/ratings";
import { t, tr } from "../lib/i18n";
import { coverThumbSrc } from "../lib/cover-src";
import { openCoverLightbox } from "./cover-lightbox";
import logoGray from "../assets/logo-gray.png";
import { announceFavorites, isFavorite, setFavorite } from "../lib/favorites";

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
  // Los renglones que quedaron sin marca (sincronización a medias) van al final, tal cual.
  return [...lyrics.lines.map((l) => `${formatTimestamp(l.start_ms)}  ${l.text}`), ...(lyrics.untimed ?? [])].join("\n");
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

// Hallazgo 3 (auditoría): Escape cierra el menú, mismo patrón de limpieza
// que ya usa el click-afuera (agregado al abrir, removido al cerrar).
function onMenuKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    closeMenu();
    return;
  }
  if (!openMenuEl || (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End")) return;
  e.preventDefault();
  e.stopPropagation();
  const items = [...openMenuEl.querySelectorAll<HTMLButtonElement>(":scope > .ctx-menu__item:not(:disabled)")];
  if (items.length === 0) return;
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  let next = at;
  if (e.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % items.length;
  else if (e.key === "ArrowUp") next = at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length;
  else next = e.key === "Home" ? 0 : items.length - 1;
  items[next].focus();
}

// Un clic fuera del menú lo cierra YA, en captura: antes dependía de que el clic subiera hasta `document`, y la
// fila de otra canción lo consume (selección, doble clic) y el menú se quedaba abierto.
function onOutsidePointer(e: PointerEvent) {
  const t = e.target as Node | null;
  if (openMenuEl && t && !openMenuEl.contains(t) && !(t as HTMLElement).closest?.(".ctx-menu")) closeMenu();
}

function closeMenu() {
  openMenuEl?.remove();
  openMenuEl = null;
  document.removeEventListener("pointerdown", onOutsidePointer, true);
  window.removeEventListener("blur", closeMenu);
  document.removeEventListener("click", closeMenu);
  document.removeEventListener("keydown", onMenuKeydown, true);
}

export interface TrackContextMenuOptions {
  track: TrackRow;
  /** Con varias canciones seleccionadas: el menú actúa sobre todas (y `play` reproduce la selección). */
  tracks?: TrackRow[];
  /// Si la fila viene de una playlist, permite ofrecer "Quitar de la lista"
  /// (a diferencia de "Eliminar", que borra el archivo del disco).
  playlistContext?: { path: string; siblingPath?: string };
  /** Si viene, el menú agrega "Configuración" y abre esa parte de Configuración (la barra de reproducción: `player-bar`). */
  settingsSection?: string;
  onChanged?: () => void; // refrescar la tabla después de editar/quitar/eliminar
  /** Reproduce esta canción dentro de su lista (la tabla/cuadrícula que abrió el menú). Si falta, no se ofrece "Reproducir". */
  play?: () => void;
  /** Se abrió con el teclado: el foco entra al menú y se maneja con las flechas. */
  fromKeyboard?: boolean;
}

const SESSION_SKIP_DELETE_CONFIRM_KEY = "sonora:skipDeleteConfirmSession";

// Escribe la playlist en todas sus rutas (la propia, el par, las copias en
// las carpetas del usuario) aunque alguna falle — por ejemplo un .mbp binario
// de MusicBee que no se puede tocar — y recién al final avisa de los errores.
async function saveToAllPaths(parsed: unknown, paths: string[]) {
  const failures: string[] = [];
  for (const writePath of paths) {
    try {
      await api.savePlaylistFile(parsed, writePath);
    } catch (err) {
      failures.push(`${writePath}: ${err}`);
    }
  }
  if (failures.length === paths.length) throw new Error(failures.join("\n"));
  if (failures.length > 0) alert(tr(`${tr("Se guardó, pero no en todos los archivos:")}\n${failures.join("\n")}`));
}

/**
 * El submenú «Añadir a la lista de reproducción» colgado de `button`: las playlists (con un chulito en las
 * que ya la tienen) y «Nueva playlist...». Lo usan el menú de una canción y el del modo cine.
 */
export function attachPlaylistSubmenu(button: HTMLButtonElement, targets: TrackRow[], close: () => void) {
  const playlistEntry = (t: TrackRow) => ({ path: t.path, duration_secs: t.duration_secs, display_title: t.title });
  const submenu = document.createElement("div");
  submenu.className = "ctx-menu ctx-menu__submenu";
  const playlists = getVisiblePlaylists();
  const plBtnEntries: { pl: (typeof playlists)[number]; plBtn: HTMLButtonElement }[] = [];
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
    // Hallazgo 13 (auditoría): la revisión de "¿ya está en esta playlist?"
    // (un api.loadPlaylistFile POR playlist) se movía antes al construir el
    // menú entero, aunque el usuario nunca llegara a abrir este submenú —
    // en una biblioteca con varias playlists, eso significaba varias
    // lecturas de disco de más en CADA clic derecho. Ahora los botones se
    // arman de una (el submenú tiene que existir para poder mostrarse), pero
    // esas lecturas se disparan recién al abrir el submenú de verdad (ver
    // loadPlaylistCheckmarks más abajo), una sola vez por apertura del menú.
    for (const pl of playlists) {
      const plBtn = document.createElement("button");
      plBtn.className = "ctx-menu__item";
      plBtn.innerHTML = `<span class="ctx-menu__item-check"></span><span>${escapeHtml(pl.name)}</span>`;
      plBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          const parsed = (await api.loadPlaylistFile(pl.path)) as {
            name: string;
            entries: { path: string; duration_secs: number; display_title: string | null }[];
          };
          const already = new Set(parsed.entries.map((entry) => entry.path));
          parsed.entries.push(...targets.filter((target) => !already.has(target.path)).map(playlistEntry));
          // Punto 14: escribir en TODAS las rutas conocidas de esta
          // playlist (la .mbp local y su .m3u8 externa pareada, si la
          // tiene) — si no, el cambio queda "local" y otra app que lea
          // el otro archivo nunca lo ve.
          await saveToAllPaths(parsed, getPlaylistWritePaths(pl));
        } catch (err) {
          alert(tr(`No se pudo agregar a la playlist: ${err}`));
        }
        close();
      });
      submenu.appendChild(plBtn);
      plBtnEntries.push({ pl, plBtn });
    }
    const sep = document.createElement("div");
    sep.className = "ctx-menu__separator";
    submenu.appendChild(sep);
  }

  // Punto (pedido del usuario): último apartado del submenú — crear una
  // playlist nueva sin tener que ir hasta Configuración primero.
  const newPlaylistBtn = document.createElement("button");
  newPlaylistBtn.className = "ctx-menu__item";
  newPlaylistBtn.innerHTML = `<span class="ctx-menu__item-check">${icon("plus", 13)}</span><span>Nueva playlist...</span>`;
  newPlaylistBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    close();
    const choice = await showCreatePlaylistDialog();
    if (!choice) return;
    if (choice.type === "smart") {
      // Las inteligentes se arman con reglas — no tiene sentido "agregar
      // esta canción puntual" a una basada en reglas. Se abre el editor
      // de reglas acá mismo (mismo diálogo que usa el panel lateral y
      // Configuración → Playlists) ya con el nombre elegido.
      openSmartPlaylistEditorDialog(null, () => {}, choice.name);
      return;
    }
    try {
      await createNewNormalPlaylist(choice.name, targets.map(playlistEntry));
    } catch (err) {
      alert(tr(`No se pudo crear la playlist: ${err}`));
    }
  });
  submenu.appendChild(newPlaylistBtn);
  button.appendChild(submenu);
  // Bug real (reporte del usuario: el submenú se salía por debajo o los
  // lados de la ventana) — `position: fixed` en el CSS (ver global.css)
  // más este cálculo: se mide DESPUÉS de mostrarlo (display:none no tiene
  // tamaño real que medir) y se clampea contra el viewport — si no entra
  // a la derecha del botón, se abre a la izquierda en cambio; si no entra
  // hacia abajo, sube lo que haga falta sin pasarse del borde de arriba.
  function positionSubmenu() {
    const margin = 8;
    const btnRect = button.getBoundingClientRect();
    const menuRect = submenu.getBoundingClientRect();
    let left = btnRect.right + 4;
    if (left + menuRect.width > window.innerWidth - margin) {
      left = btnRect.left - menuRect.width - 4;
    }
    left = Math.max(margin, left);
    let top = btnRect.top - 6;
    if (top + menuRect.height > window.innerHeight - margin) {
      top = window.innerHeight - margin - menuRect.height;
    }
    top = Math.max(margin, top);
    submenu.style.left = `${left}px`;
    submenu.style.top = `${top}px`;
  }
  // Hallazgo 13 (auditoría): el chulito de "ya está en esta playlist" se
  // busca recién acá, la primera vez que el submenú se abre de verdad (no al
  // construir el menú completo) — `checkmarksLoaded` evita repetir las
  // lecturas si el usuario entra y sale del submenú varias veces en la misma
  // apertura del menú.
  let checkmarksLoaded = false;
  function loadPlaylistCheckmarks() {
    if (checkmarksLoaded) return;
    checkmarksLoaded = true;
    for (const { pl, plBtn } of plBtnEntries) {
      api
        .loadPlaylistFile(pl.path)
        .then((parsed) => {
          const entries = (parsed as { entries: { path: string }[] }).entries;
          const paths = new Set(entries.map((e) => e.path));
          if (targets.every((target) => paths.has(target.path))) {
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
  let submenuTimer: number | undefined;
  button.addEventListener("mouseenter", () => {
    submenuTimer = window.setTimeout(() => {
      submenu.classList.add("is-visible");
      positionSubmenu();
      loadPlaylistCheckmarks();
    }, 300);
  });
  button.addEventListener("mouseleave", () => window.clearTimeout(submenuTimer));
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    submenu.classList.toggle("is-visible");
    if (submenu.classList.contains("is-visible")) positionSubmenu();
  });
  return submenu;
}

export function showTrackContextMenu(x: number, y: number, opts: TrackContextMenuOptions) {
  closeMenu();
  const { track, playlistContext, onChanged, settingsSection, play, fromKeyboard } = opts;
  const targets = opts.tracks && opts.tracks.length > 1 ? opts.tracks : [track];
  const many = targets.length > 1;
  const playlistEntry = (t: TrackRow) => ({ path: t.path, duration_secs: t.duration_secs, display_title: t.title });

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

  if (many) {
    const header = document.createElement("div");
    header.className = "ctx-menu__header";
    header.textContent = t("selection.count", { count: targets.length, n: targets.length });
    menu.appendChild(header);
  }
  if (play) item("play", "Reproducir", play);
  // Se insertan de la última a la primera: cada una queda justo después de la actual, así van en orden.
  item("music", "Reproducir a continuación", () => [...targets].reverse().forEach(insertNextInQueue));
  item("listPlus", "Añadir al final", () => targets.forEach(addToEndOfQueue));
  const allFavorite = targets.every(isFavorite);
  item(
    "heart",
    allFavorite ? "Quitar de favoritas" : "Añadir a favoritas",
    () => {
      targets.forEach((track_) => setFavorite(track_.path, !allFavorite, false));
      announceFavorites(many ? null : track.path);
    },
    { separatorBefore: true }
  );
  // Ir directo al artista / álbum de esta canción (las vistas "Ver por" ya saben abrirse en uno).
  if (!many && track.artist) {
    item(
      "user",
      "Ir al artista",
      () => window.dispatchEvent(new CustomEvent("sonora:navigate-artist", { detail: track.artist })),
      { separatorBefore: true }
    );
  }
  if (!many && track.album) {
    item(
      "disc3",
      "Ir al álbum",
      () => window.dispatchEvent(new CustomEvent("sonora:navigate-album", { detail: track.album })),
      { separatorBefore: !track.artist }
    );
  }

  // --- Añadir a playlist, con submenú (hover o clic, +1s o inmediato) ---
  const addToPlaylistBtn = item("listMusic", "Añadir a la lista de reproducción", () => {}, { hasSubmenu: true });
  const submenu = attachPlaylistSubmenu(addToPlaylistBtn, targets, closeMenu);

  if (many) {
    const stars = item("star", "Valorar", () => {}, { hasSubmenu: true });
    const starMenu = document.createElement("div");
    starMenu.className = "ctx-menu ctx-menu__submenu";
    for (let value = 5; value >= 0; value--) {
      const btn = document.createElement("button");
      btn.className = "ctx-menu__item";
      btn.innerHTML = `<span>${value === 0 ? "Sin valorar" : "★".repeat(value)}</span>`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        targets.forEach((target) => setRating(target, value));
        onChanged?.();
        closeMenu();
      });
      starMenu.appendChild(btn);
    }
    stars.appendChild(starMenu);
    stars.addEventListener("click", (e) => {
      e.stopPropagation();
      submenu.classList.remove("is-visible");
      starMenu.classList.toggle("is-visible");
      if (!starMenu.classList.contains("is-visible")) return;
      const from = stars.getBoundingClientRect();
      const size = starMenu.getBoundingClientRect();
      const left = from.right + 4 + size.width > window.innerWidth - 8 ? from.left - size.width - 4 : from.right + 4;
      starMenu.style.left = `${Math.max(8, left)}px`;
      starMenu.style.top = `${Math.max(8, Math.min(from.top - 6, window.innerHeight - 8 - size.height))}px`;
    });
  } else {
    item("pencil", "Editar", () => showEditModal(track, onChanged));
    item("folderOpen", "Mostrar en carpeta", () => {
      api.revealInFolder(track.path).catch((err) => alert(tr(`No se pudo abrir la carpeta: ${err}`)));
    });
  }
  if (settingsSection) item("settings", "Configuración", () => void api.openSettingsWindow(settingsSection));

  if (playlistContext) {
    item("x", "Quitar (de la lista)", async () => {
      try {
        const parsed = (await api.loadPlaylistFile(playlistContext.path)) as {
          name: string;
          entries: { path: string }[];
        };
        const removed = new Set(targets.map((target) => target.path));
        parsed.entries = parsed.entries.filter((e) => !removed.has(e.path));
        // Se relee de la lista guardada para incluir las copias en las
        // carpetas del usuario aunque se hayan prendido con esta vista abierta.
        const fresh = getVisiblePlaylists().find((p) => p.path === playlistContext.path) ?? playlistContext;
        await saveToAllPaths(parsed, getPlaylistWritePaths(fresh));
        onChanged?.();
      } catch (err) {
        alert(tr(`No se pudo quitar de la playlist: ${err}`));
      }
    });
  }

  // Borrar archivos del disco queda de a uno, a propósito.
  if (!many) item(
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

  // Ajustar si se sale de la pantalla. Hallazgo 12 (auditoría): sin el
  // Math.max(0, ...) de acá, un menú más alto/ancho que la posición del
  // clic (ej. clic muy cerca del borde superior/izquierdo) se corría a
  // coordenadas negativas y quedaba cortado — mismo clamp mínimo que ya usa
  // positionSubmenu() para el submenú.
  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth) menu.style.left = `${Math.max(0, x - rect.width)}px`;
  if (rect.bottom > window.innerHeight) menu.style.top = `${Math.max(0, y - rect.height)}px`;

  setTimeout(() => document.addEventListener("click", closeMenu), 0);
  document.addEventListener("pointerdown", onOutsidePointer, true);
  window.addEventListener("blur", closeMenu);
  document.addEventListener("keydown", onMenuKeydown, true);
  if (fromKeyboard) menu.querySelector<HTMLButtonElement>(":scope > .ctx-menu__item")?.focus();
}

// Diálogo de progreso para "Sincronizar automáticamente" — se queda
// arriba de "Editar canción" (mismo z-index alto que ya usa el resto de
// diálogos superpuestos de esta pantalla, ver showResetConfirm en
function showEditModal(track: TrackRow, onChanged?: () => void) {
  const currentFileName = track.path.split(/[\\/]/).pop() ?? "";
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `
    <div class="confirm-dialog edit-track-dialog">
      <div class="edit-track-dialog__head">
        <button type="button" class="edit-track-dialog__cover" id="edit-cover" aria-label="Ver portada" title="Ver portada">
          <img src="${coverThumbSrc(track, 192) || logoGray}" alt="" class="${track.cover_cache_path ? "" : "is-placeholder"}" />
        </button>
        <div class="edit-track-dialog__head-text">
          <div class="confirm-dialog__title">Editar canción</div>
          <div class="edit-track-dialog__head-track" data-no-i18n>${escapeHtml([track.title, track.artist].filter(Boolean).join(" — "))}</div>
        </div>
      </div>
      <div class="edit-track-dialog__grid">
        <label>Título<input id="edit-title" value="${escapeHtml(track.title ?? "")}" autocomplete="off" /></label>
        <label>Artista<input id="edit-artist" value="${escapeHtml(track.artist ?? "")}" autocomplete="off" /></label>
        <label>Álbum<input id="edit-album" value="${escapeHtml(track.album ?? "")}" autocomplete="off" /></label>
        <label>Año<input id="edit-year" type="number" value="${track.year ?? ""}" autocomplete="off" /></label>
        <label>Género<input id="edit-genre" value="${escapeHtml(track.genre ?? "")}" autocomplete="off" /></label>
        <label>Nombre de archivo
          <!-- Punto (pedido del usuario): la extensión se muestra aparte, en
               gris y sin poder editarla ni siquiera con el teclado (no es un
               <input>, un <span> no se puede enfocar) — para que no se
               pueda cambiar por accidente el tipo de archivo. Los valores
               reales (nombre.sin.extensión / .ext) se ponen por JS más abajo,
               no interpolados acá, para no romper el HTML si el nombre trae
               comillas. -->
          <div class="edit-track-dialog__filename-field">
            <input id="edit-filename-stem" autocomplete="off" />
            <span class="edit-track-dialog__filename-ext" id="edit-filename-ext"></span>
          </div>
        </label>
      </div>
      <div class="edit-track-dialog__lyrics-label">
        Letra
        <span class="edit-track-dialog__lyrics-hint">Cada renglón empieza con su marca de tiempo (minuto:segundo). Solo tócala si corriges esa línea.</span>
        <div class="edit-track-dialog__sync-row">
          <button type="button" class="btn-secondary" id="edit-sync-start">${icon("activity", 14)} Sincronizar con la canción</button>
          ${getLyricsOnline() ? "" : `<button type="button" class="btn-secondary" id="edit-sync-auto">${icon("refreshCw", 14)} Sincronizar solo esta canción</button>`}
          <!-- Punto (pedido del usuario): 2 modos para la caja de letra —
               "Texto plano" (de siempre) y "Vista simple" (tabla tiempo |
               texto, una fila por renglón — ver wireLyricsTableMode). -->
          <div class="edit-track-dialog__mode-toggle" id="edit-lyrics-mode-toggle">
            <button type="button" class="edit-track-dialog__mode-btn is-active" data-mode="text">Texto plano</button>
            <button type="button" class="edit-track-dialog__mode-btn" data-mode="table">Vista simple</button>
          </div>
        </div>
        <div class="edit-track-dialog__lyrics-editor" id="edit-lyrics-editor">
          <div class="edit-track-dialog__lyrics-gutter" id="edit-lyrics-gutter"></div>
          <textarea id="edit-lyrics" class="edit-track-dialog__lyrics-area" placeholder="Cargando letra existente..." spellcheck="false"></textarea>
          <!-- Punto (pedido del usuario): "el # de los renglones son una
               caja individual por número... es la columna ENTERA la que
               debería estar así, como en el modo de texto plano" — mismo
               criterio que el gutter real (#edit-lyrics-gutter, arriba):
               una columna aparte con un solo fondo compartido, no un
               numerito con su propia cajita suelta al lado de cada fila. -->
          <div class="edit-track-dialog__lyrics-table" id="edit-lyrics-table">
            <div class="edit-track-dialog__lyrics-table-gutter" id="edit-lyrics-table-gutter"></div>
            <div class="edit-track-dialog__lyrics-table-rows" id="edit-lyrics-table-rows"></div>
          </div>
        </div>
      </div>
      <div class="confirm-dialog__actions" style="justify-content:space-between;">
        <button class="btn-secondary" id="edit-cut">${icon("scissors", 15)} Cortar canción</button>
        <div style="display:flex; gap:10px;">
          <button class="btn-secondary" id="edit-cancel">Cancelar</button>
          <button class="confirm-dialog__delete" id="edit-save" style="background:var(--color-accent); color:var(--color-bg);">Guardar</button>
        </div>
      </div>
      <!-- Punto (pedido del usuario): "permite arrastrar por un lado la
           caja entera para ampliarla" — como el diálogo queda centrado
           horizontalmente (el overlay que lo contiene usa
           justify-content:center), agrandar el ancho ya lo expande
           parejo hacia los dos lados solo, sin nada especial que hacer
           para eso. -->
      <div class="edit-track-dialog__resize-handle" id="edit-resize-handle" title="Arrastrar para agrandar/achicar"></div>
    </div>
  `;
  document.body.appendChild(overlay);

  const coverButton = overlay.querySelector<HTMLButtonElement>("#edit-cover")!;
  const coverImg = coverButton.querySelector("img")!;
  if (!track.cover_cache_path) coverButton.disabled = true;
  coverImg.addEventListener("error", () => {
    coverImg.classList.add("is-placeholder");
    coverImg.src = logoGray;
    coverButton.disabled = true;
  });
  coverButton.addEventListener("click", () => openCoverLightbox(coverImg.src, coverImg));

  // Punto (pedido del usuario): "arrastrar por un lado la caja entera...
  // para ampliarla, para poder darle más espacio a las letras (con un
  // límite) y haz la caja más grande de predeterminado". El ancho elegido
  // se recuerda entre aperturas (mismo criterio simple que otras
  // preferencias chicas de esta app en localStorage).
  const DIALOG_WIDTH_KEY = "sonora:editTrackDialogWidth";
  const DIALOG_DEFAULT_WIDTH = 620; // antes 480 — pedido explícito de agrandar el tamaño de por sí
  const DIALOG_MIN_WIDTH = 420;
  const dialogEl = overlay.querySelector<HTMLDivElement>(".edit-track-dialog")!;
  const resizeHandle = overlay.querySelector<HTMLDivElement>("#edit-resize-handle")!;

  function dialogMaxWidth(): number {
    // Tope tanto fijo (900px, no tiene sentido una caja de edición más
    // ancha que eso) como relativo al viewport (no se puede agrandar más
    // allá de lo que la ventana real permite mostrar).
    return Math.min(900, window.innerWidth - 80);
  }
  function clampDialogWidth(w: number): number {
    return Math.max(DIALOG_MIN_WIDTH, Math.min(dialogMaxWidth(), w));
  }
  const storedWidth = Number(localStorage.getItem(DIALOG_WIDTH_KEY));
  dialogEl.style.width = `${clampDialogWidth(storedWidth > 0 ? storedWidth : DIALOG_DEFAULT_WIDTH)}px`;

  resizeHandle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = dialogEl.getBoundingClientRect().width;
    resizeHandle.setPointerCapture(e.pointerId);
    resizeHandle.classList.add("is-dragging");
    const onMove = (ev: PointerEvent) => {
      // El diálogo queda centrado en el overlay — agrandar el ancho lo
      // expande hacia los DOS lados por igual (el borde derecho, que es
      // donde está esta manija, se mueve solo la MITAD de lo que crece el
      // ancho total). Para que el borde siga al mouse 1 a 1 en vez de
      // quedarse atrás, el ancho tiene que crecer al DOBLE del movimiento
      // real del mouse.
      const newWidth = clampDialogWidth(startWidth + (ev.clientX - startX) * 2);
      dialogEl.style.width = `${newWidth}px`;
    };
    const onUp = () => {
      resizeHandle.classList.remove("is-dragging");
      resizeHandle.removeEventListener("pointermove", onMove);
      resizeHandle.removeEventListener("pointerup", onUp);
      localStorage.setItem(DIALOG_WIDTH_KEY, String(Math.round(dialogEl.getBoundingClientRect().width)));
    };
    resizeHandle.addEventListener("pointermove", onMove);
    resizeHandle.addEventListener("pointerup", onUp);
  });

  // Punto (pedido del usuario): la extensión (".mp3", etc.) queda fija, en
  // gris, en un <span> aparte — el <input> real solo cubre el nombre sin
  // extensión. `lastIndexOf` en vez de `split(".")`, para que un nombre con
  // puntos en el medio (p. ej. "Track 01. Nombre.mp3") solo se corte en el
  // ÚLTIMO punto, no en el primero.
  const dotIdx = currentFileName.lastIndexOf(".");
  const fileStem = dotIdx > 0 ? currentFileName.slice(0, dotIdx) : currentFileName;
  const fileExt = dotIdx > 0 ? currentFileName.slice(dotIdx) : "";
  const filenameStemInput = overlay.querySelector<HTMLInputElement>("#edit-filename-stem")!;
  const filenameExtEl = overlay.querySelector<HTMLSpanElement>("#edit-filename-ext")!;
  filenameStemInput.value = fileStem;
  filenameExtEl.textContent = fileExt;
  if (fileExt) filenameExtEl.title = "La extensión no se puede editar, para no cambiar el tipo de archivo por accidente.";

  const lyricsTextarea = overlay.querySelector<HTMLTextAreaElement>("#edit-lyrics")!;
  const lyricsGutter = overlay.querySelector<HTMLDivElement>("#edit-lyrics-gutter")!;
  let originalLyricsText = "";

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

  // ── Punto (pedido del usuario): segundo modo para la caja de letra —
  // "Vista simple", una fila por renglón con dos columnas (tiempo | letra)
  // en vez de texto plano con la marca de tiempo pegada adelante. El
  // <textarea> sigue siendo la fuente de verdad real (lo que lee
  // "Guardar", sin cambios ahí) — cada edición en la tabla se vuelca a
  // `lyricsTextarea.value` de una, así que cambiar de modo (para cualquier
  // lado) nunca pierde nada. ──
  interface LyricsTableRow {
    ms: number;
    text: string;
  }
  const lyricsEditorEl = overlay.querySelector<HTMLDivElement>("#edit-lyrics-editor")!;
  const lyricsTableEl = overlay.querySelector<HTMLDivElement>("#edit-lyrics-table")!;
  const modeToggleEl = overlay.querySelector<HTMLDivElement>("#edit-lyrics-mode-toggle")!;
  let lyricsMode: "text" | "table" = "text";
  let tableRows: LyricsTableRow[] = [];

  function parseDisplayLineForTable(raw: string, floorMs: number): LyricsTableRow {
    const trimmed = raw.trim();
    const m = DISPLAY_TIMESTAMP_RE.exec(trimmed);
    if (m) {
      const mm = Number(m[1]);
      const ss = Number(m[2]);
      const cs = m[3] ? Number(m[3].padEnd(2, "0").slice(0, 2)) : 0;
      return { ms: (mm * 60 + ss) * 1000 + cs * 10, text: (m[4] ?? "").trim() };
    }
    // Renglón sin marca de tiempo reconocible (texto plano sin sincronía
    // todavía, o LRC real con corchetes pegado) — se le asigna una acá
    // mismo (1ms después del anterior) para que la tabla siempre tenga un
    // tiempo real con el que trabajar; se puede corregir a mano después.
    return { ms: floorMs + 1, text: trimmed };
  }

  function rowsFromTextarea(): LyricsTableRow[] {
    const rows: LyricsTableRow[] = [];
    let lastMs = -1;
    for (const raw of lyricsTextarea.value.split("\n")) {
      if (!raw.trim()) continue;
      const row = parseDisplayLineForTable(raw, Math.max(lastMs, 0));
      rows.push(row);
      lastMs = row.ms;
    }
    return rows;
  }

  function syncTableToTextarea() {
    lyricsTextarea.value = tableRows.map((r) => `${formatTimestamp(r.ms)}  ${r.text}`).join("\n");
    renderLyricsGutter();
  }

  function focusTableField(idx: number, field: "time" | "text") {
    lyricsTableRowsEl.querySelector<HTMLInputElement>(`[data-row-idx="${idx}"] [data-field="${field}"]`)?.focus();
  }

  // Punto (pedido del usuario): "al darle enter añade otro [renglón], se
  // crea con el tiempo 1 milésima de segundo después del anterior".
  function insertTableRowAfter(idx: number) {
    const prevMs = tableRows[idx].ms;
    const nextMs = tableRows[idx + 1]?.ms;
    const newMs = nextMs !== undefined ? Math.min(nextMs - 1, prevMs + 1) : prevMs + 1;
    tableRows.splice(idx + 1, 0, { ms: Math.max(prevMs + 1, newMs), text: "" });
    renderLyricsTable();
    syncTableToTextarea();
    focusTableField(idx + 1, "text");
  }

  // Punto (pedido del usuario): "al darle delete o suprimir a un renglón
  // vacío, lo elimina". No deja la tabla en cero filas de un tirón — sin
  // ninguna fila no habría dónde escribir un Enter para reponer una.
  function removeTableRow(idx: number) {
    if (tableRows.length <= 1) return;
    tableRows.splice(idx, 1);
    renderLyricsTable();
    syncTableToTextarea();
    focusTableField(Math.max(0, idx - 1), "text");
  }

  const TABLE_TIME_RE = /^(\d{1,3}):([0-5]?\d)(?:\.(\d{1,2}))?$/;
  function parseTableTimeInput(value: string): number | null {
    const m = TABLE_TIME_RE.exec(value.trim());
    if (!m) return null;
    const mm = Number(m[1]);
    const ss = Number(m[2]);
    const cs = m[3] ? Number(m[3].padEnd(2, "0").slice(0, 2)) : 0;
    return (mm * 60 + ss) * 1000 + cs * 10;
  }

  // Punto (pedido del usuario): "deja como límites 1 milisegundo antes y
  // después de las [líneas] anterior y siguiente" — aunque se escriba a
  // mano un tiempo que se cruce con el vecino, queda acotado en vez de
  // desordenar la tabla.
  function commitTableTimeEdit(idx: number, input: HTMLInputElement) {
    const parsed = parseTableTimeInput(input.value);
    const floor = idx > 0 ? tableRows[idx - 1].ms + 1 : 0;
    const ceil = idx < tableRows.length - 1 ? tableRows[idx + 1].ms - 1 : Number.MAX_SAFE_INTEGER;
    const finalMs = parsed === null ? tableRows[idx].ms : Math.max(floor, Math.min(ceil, parsed));
    tableRows[idx].ms = finalMs;
    input.value = formatTimestamp(finalMs);
    syncTableToTextarea();
  }

  // Punto (pedido del usuario): "el # de los renglones son una caja
  // individual por número... es la columna entera la que debería estar
  // así, además de tener un pequeño resaltado al borde de la línea [activa]"
  // — columna de numeración APARTE (un solo fondo compartido, mismo
  // criterio que `#edit-lyrics-gutter`), en vez de un numerito con su
  // propia cajita al lado de cada fila. El renglón con el foco (tiempo o
  // texto) se resalta con un borde a la izquierda, y su número se pinta
  // igual que la línea "current" del gutter real.
  const lyricsTableGutterEl = overlay.querySelector<HTMLDivElement>("#edit-lyrics-table-gutter")!;
  const lyricsTableRowsEl = overlay.querySelector<HTMLDivElement>("#edit-lyrics-table-rows")!;

  function setCurrentTableRow(idx: number | null) {
    lyricsTableGutterEl.querySelectorAll<HTMLElement>(".edit-track-dialog__lyrics-table-num").forEach((el, i) => {
      el.classList.toggle("current", i === idx);
    });
    lyricsTableRowsEl.querySelectorAll<HTMLElement>(".edit-track-dialog__lyrics-table-row").forEach((el, i) => {
      el.classList.toggle("is-focused", i === idx);
    });
  }

  function renderLyricsTable() {
    lyricsTableGutterEl.innerHTML = tableRows
      .map((_, i) => `<span class="edit-track-dialog__lyrics-table-num">${i + 1}</span>`)
      .join("");
    lyricsTableRowsEl.innerHTML = tableRows
      .map(
        (row, i) => `
        <div class="edit-track-dialog__lyrics-table-row" data-row-idx="${i}">
          <input class="edit-track-dialog__lyrics-table-time mono" data-field="time" value="${formatTimestamp(row.ms)}" autocomplete="off" spellcheck="false" />
          <input class="edit-track-dialog__lyrics-table-text" data-field="text" autocomplete="off" spellcheck="false" />
        </div>`
      )
      .join("");
    // El texto se pone por `.value` (no interpolado en el HTML de arriba)
    // para no romper el atributo si la letra trae comillas.
    lyricsTableRowsEl.querySelectorAll<HTMLInputElement>('[data-field="text"]').forEach((el, i) => {
      el.value = tableRows[i]!.text;
    });
    lyricsTableRowsEl.querySelectorAll<HTMLElement>(".edit-track-dialog__lyrics-table-row").forEach((rowEl) => {
      const idx = Number(rowEl.dataset.rowIdx);
      const timeInput = rowEl.querySelector<HTMLInputElement>('[data-field="time"]')!;
      const textInput = rowEl.querySelector<HTMLInputElement>('[data-field="text"]')!;
      timeInput.addEventListener("focus", () => setCurrentTableRow(idx));
      timeInput.addEventListener("blur", () => commitTableTimeEdit(idx, timeInput));
      timeInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          timeInput.blur();
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          // Punto (pedido del usuario): "en la vista simple, quiero poder
          // cambiar entre renglones con las flechas del teclado".
          e.preventDefault();
          focusTableField(idx + (e.key === "ArrowUp" ? -1 : 1), "time");
        }
      });
      textInput.addEventListener("focus", () => setCurrentTableRow(idx));
      textInput.addEventListener("input", () => {
        tableRows[idx]!.text = textInput.value;
        syncTableToTextarea();
      });
      textInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          insertTableRowAfter(idx);
        } else if ((e.key === "Delete" || e.key === "Backspace") && textInput.value === "") {
          e.preventDefault();
          removeTableRow(idx);
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          focusTableField(idx + (e.key === "ArrowUp" ? -1 : 1), "text");
        }
      });
    });
  }

  modeToggleEl.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.mode as "text" | "table";
      if (mode === lyricsMode) return;
      lyricsMode = mode;
      modeToggleEl.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("is-active", b === btn));
      lyricsEditorEl.classList.toggle("mode-table", mode === "table");
      if (mode === "table") {
        tableRows = rowsFromTextarea();
        if (tableRows.length === 0) tableRows.push({ ms: 0, text: "" });
        renderLyricsTable();
      }
    });
  });

  // Precarga: EXACTAMENTE la misma letra que se está viendo en el modo
  // cine/panel lateral (misma función, misma cache) — antes esto miraba la
  // letra local primero aunque fuera una sintética (tiempos inventados de
  // un tag embebido), mientras que la vista mostraba la de LRCLIB cuando
  // esa sí tenía sincronía real: al abrir el editor aparecían otros
  // marcadores distintos a los que se veían cantando. Al guardar, lo que
  // quede en la caja pasa a ser el .lrc local, que desde entonces manda en
  // las dos partes. Si el usuario ya empezó a escribir antes de que esto
  // termine, no le pisamos lo que tecleó.
  (async () => {
    const source = (await loadLyricsForTrack(track).catch(() => null))?.lyrics;
    if (lyricsTextarea.value !== "") return; // el usuario ya escribió algo
    if (source && source.lines.length > 0) {
      originalLyricsText = lyricsToDisplayText(source);
      lyricsTextarea.value = originalLyricsText;
      renderLyricsGutter();
    }
    lyricsTextarea.placeholder = "Sin letra encontrada. Escribe o pega la letra aquí.";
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
  // Con la sincronía automática apagada: busca y reparte la letra de ESTA canción (como lo haría
  // "Sincronizar todas"); queda en la caja para revisarla y guardarla con "Guardar".
  overlay.querySelector<HTMLButtonElement>("#edit-sync-auto")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    btn.disabled = true;
    const label = btn.innerHTML;
    btn.textContent = "Buscando…";
    try {
      const found = (await loadLyricsForTrack(track, { force: true })).lyrics;
      if (found && found.lines.length > 0) {
        lyricsTextarea.value = lyricsToDisplayText(found);
        renderLyricsGutter();
        lyricsTextarea.dispatchEvent(new Event("input"));
      } else {
        lyricsTextarea.placeholder = "No se encontró una letra para esta canción. Escríbela o pégala aquí.";
      }
    } finally {
      btn.disabled = false;
      btn.innerHTML = label;
    }
  });

  overlay.querySelector("#edit-sync-start")!.addEventListener("click", () => {
    openLyricsSyncEditor({
      track,
      initialText: lyricsTextarea.value,
      onDone: (text) => {
        lyricsTextarea.value = text;
        renderLyricsGutter();
        // Si se estaba en "Vista simple", esa tabla quedó mirando el texto
        // VIEJO (el sincronizador de pantalla completa solo toca el
        // <textarea> de acá, no sabe que existe la tabla) — se refresca
        // también acá si es el modo activo ahora mismo.
        if (lyricsMode === "table") {
          tableRows = rowsFromTextarea();
          if (tableRows.length === 0) tableRows.push({ ms: 0, text: "" });
          renderLyricsTable();
        }
      },
      onCancel: () => {},
      // Flechas de las esquinas del sincronizador (pasar a la canción anterior/siguiente de la cola): esta
      // ventana de "Editar canción" ya no tiene sentido detrás, así que se cierra — pero si hay cambios en
      // los datos (título, artista…) sin guardar, antes se pregunta.
      onNavigate: () => {
        if (!otherFieldsChanged()) {
          closeModal();
          return true;
        }
        return new Promise<boolean>((resolve) => {
          showUnsavedChangesConfirm({
            title: "Hay datos de la canción sin guardar",
            body: "Si pasas a otra canción se perderán los cambios de título, artista, etc. que todavía no guardaste.",
            saveLabel: "Guardar datos y pasar",
            discardLabel: "Pasar sin guardar",
            onSaveAndExit: () => {
              overlay.querySelector<HTMLButtonElement>("#edit-save")!.click();
              resolve(true);
            },
            onDiscardAndExit: () => {
              closeModal();
              resolve(true);
            },
          });
        });
      },
    });
  });

  // Hallazgo 14 (auditoría): Escape cierra "Editar canción", mismo patrón
  // que el menú de clic derecho y el resto de diálogos.
  function onEditKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && !document.querySelector(".cover-lightbox")) requestCloseModal();
  }
  document.addEventListener("keydown", onEditKeydown);

  function closeModal() {
    document.removeEventListener("keydown", onEditKeydown);
    overlay.remove();
  }

  // Punto (pedido del usuario): "al hacer cambios en editar canción e
  // intentar darle a cancelar o hacer clic afuera de la caja, pregunte" —
  // se compara cada campo contra su valor de apertura; "Nombre de
  // archivo" contra el STEM editable nomás (la extensión no se puede
  // tocar, ver filenameStemInput más arriba), y la letra contra
  // `originalLyricsText` (ya la usa el propio "Guardar" para decidir si
  // hace falta re-escribir el .lrc).
  const initialFieldValues = {
    title: track.title ?? "",
    artist: track.artist ?? "",
    album: track.album ?? "",
    year: track.year != null ? String(track.year) : "",
    genre: track.genre ?? "",
  };
  function otherFieldsChanged(): boolean {
    const val = (id: string) => (overlay.querySelector<HTMLInputElement>(id)!.value || "").trim();
    return (
      val("#edit-title") !== initialFieldValues.title.trim() ||
      val("#edit-artist") !== initialFieldValues.artist.trim() ||
      val("#edit-album") !== initialFieldValues.album.trim() ||
      val("#edit-year") !== initialFieldValues.year.trim() ||
      val("#edit-genre") !== initialFieldValues.genre.trim() ||
      filenameStemInput.value.trim() !== fileStem.trim()
    );
  }
  function hasUnsavedChanges(): boolean {
    return otherFieldsChanged() || lyricsTextarea.value.trim() !== originalLyricsText.trim();
  }
  function requestCloseModal() {
    if (!hasUnsavedChanges()) {
      closeModal();
      return;
    }
    showUnsavedChangesConfirm({
      title: "¿Guardar los cambios?",
      body: "Cambiaste datos de la canción que todavía no se guardaron.",
      // Reusa el botón "Guardar" real (mismo camino de siempre: valida,
      // guarda, y recién cierra el diálogo si todo salió bien) en vez de
      // duplicar esa lógica acá.
      onSaveAndExit: () => overlay.querySelector<HTMLButtonElement>("#edit-save")!.click(),
      onDiscardAndExit: () => closeModal(),
    });
  }

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) requestCloseModal();
  });
  overlay.querySelector("#edit-cancel")!.addEventListener("click", () => requestCloseModal());
  overlay.querySelector("#edit-cut")!.addEventListener("click", () => {
    closeModal();
    openCutTrackEditor(track);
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

      const newStem = filenameStemInput.value.trim();
      const newFileName = newStem ? `${newStem}${fileExt}` : currentFileName;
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
      alert(tr(`No se pudo guardar: ${err}`));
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
        Esto borra <strong>${escapeHtml(track.title ?? track.path)}</strong> del disco de forma permanente, no solo de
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

  // Hallazgo 14 (auditoría): mismo Escape que "Editar canción".
  function onDeleteKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") closeDialog();
  }
  document.addEventListener("keydown", onDeleteKeydown);
  function closeDialog() {
    document.removeEventListener("keydown", onDeleteKeydown);
    overlay.remove();
  }

  overlay.querySelector("#confirm-cancel")!.addEventListener("click", () => closeDialog());
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeDialog();
  });
  overlay.querySelector("#confirm-delete")!.addEventListener("click", async () => {
    const skipCheckbox = overlay.querySelector<HTMLInputElement>("#skip-confirm")!;
    if (skipCheckbox.checked) sessionStorage.setItem(SESSION_SKIP_DELETE_CONFIRM_KEY, "true");
    try {
      await api.deleteTrackFile(track.path);
      onChanged?.();
    } catch (err) {
      alert(tr(`No se pudo eliminar: ${err}`));
    }
    closeDialog();
  });
}
