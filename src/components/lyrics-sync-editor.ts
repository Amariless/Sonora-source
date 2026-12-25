// Punto (pedido del usuario): "arreglar el sistema de las lyrics para que
// pueda estar sincronizado desde cualquier momento" + "que no sea una caja
// sino que tome toda la pantalla, que se vea la onda avanzando, y tenga 7
// botones" — reemplaza a la barra chica de sincronización que vivía
// adentro de "Editar canción" (track-context-menu.ts) por un modo de
// pantalla completa dedicado.
//
// Modelo de datos: el texto de entrada se separa en dos colas al abrir el
// editor (ver parseInitialText más abajo):
// - `committed`: renglones que YA tenían una marca de tiempo (sea LRC real
//   con corchetes, o el formato de pantalla "0:09  texto" que ya usa esta
//   app) — esto es lo que permite reabrir el editor sobre una canción ya
//   sincronizada y ver los marcadores puestos (pedido del usuario, punto
//   6). Un renglón con texto VACÍO + marca de tiempo es un tramo
//   "melódico" (instrumental) — misma convención que ya usa el resto de la
//   app (`buildLyricsDisplayLines` en lyrics-loader.ts) para los puntos
//   animados.
// - `pendingChunks`: uno por cada línea original SIN marca de tiempo (o uno
//   solo gigante si no había ningún salto de línea de entrada, el caso de
//   un bloque pegado sin separar). Cada vez que se marca un salto de línea
//   se consume el trozo pendiente actual entero — salvo que el usuario haya
//   hecho clic en una palabra puntual para indicar dónde cortar.
import { tr } from "../lib/i18n";
import { setExternalControlCapture } from "../lib/unwrapped-state";
import { api, type TrackRow } from "../lib/invoke";
import { store, getInterpolatedPositionSecs, setKnownPosition } from "../lib/store";
import { icon } from "../lib/icons";
import { speedFactor } from "../lib/motion";
import { driveMelodyDots } from "../lib/melody-dots-viz";
import { followTranslateY } from "../lib/smooth-scroll";
import {
  type LyricsSyncActionId,
  LYRICS_SYNC_ACTION_LABELS,
  getLyricsSyncKeys,
  setLyricsSyncKey,
  resetLyricsSyncKeys,
  findSyncAction,
  normalizeSyncKey,
  keyDisplayName,
  getLyricsSyncSeekNudgeSecs,
  setLyricsSyncSeekNudgeSecs,
} from "../lib/lyrics-sync-config";
import { getLyricsSyncViewConfig, setLyricsSyncViewConfig, type WaveDisplayMode } from "../lib/lyrics-sync-view-config";
import { showUnsavedChangesConfirm } from "../lib/unsaved-changes-dialog";
import { invalidateLyricsCache, loadLyricsForTrack } from "../lib/lyrics-loader";

interface CommittedLine {
  text: string; // "" = tramo melódico (puntos)
  startMs: number;
}

const SESSION_SKIP_RESET_CONFIRM_KEY = "sonora:skipLyricsSyncResetConfirmSession";

function formatTimestamp(ms: number): string {
  const totalMs = Math.max(0, Math.round(ms));
  const mm = Math.floor(totalMs / 60000);
  const ss = Math.floor((totalMs % 60000) / 1000);
  const cs = Math.floor((totalMs % 1000) / 10);
  return `${mm}:${String(ss).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function formatClock(secs: number): string {
  if (!isFinite(secs) || secs < 0) secs = 0;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// Reconoce una marca de tiempo ya puesta en el renglón, tanto LRC real
// entre corchetes como el formato de pantalla de esta app — el grupo de
// texto es OPCIONAL a propósito: un tramo melódico guardado queda como
// "1:23.45" solo (el texto vacío + los espacios finales se pierden al
// hacer `trim()`), así que exigir texto después rompía el redondeo de
// "guardar y volver a abrir" para instrumentales (bug real, pedido del
// usuario punto 6).
const BRACKET_TS_RE = /^\[(\d{1,2}):(\d{2})(?:\.(\d{1,2}))?\](.*)$/;
const DISPLAY_TS_RE = /^(\d{1,3}):([0-5]\d)(?:\.(\d{1,2}))?(?:\s+(.*))?$/;

function parseTimestampedLine(rawLine: string): { text: string; startMs: number } | null {
  const trimmed = rawLine.trim();
  let m = BRACKET_TS_RE.exec(trimmed);
  if (!m) m = DISPLAY_TS_RE.exec(trimmed);
  if (!m) return null;
  const mm = Number(m[1]);
  const ss = Number(m[2]);
  const cs = m[3] ? Number(m[3].padEnd(2, "0").slice(0, 2)) : 0;
  const startMs = (mm * 60 + ss) * 1000 + cs * 10;
  return { text: (m[4] ?? "").trim(), startMs };
}

// Separa el texto de entrada en lo ya sincronizado (`committed`, ordenado
// por tiempo) y lo que falta por marcar (`pendingChunks`, una entrada por
// línea sin marca de tiempo, cada una partida en palabras). También junta
// `allTextLines`: el texto de CADA renglón con letra (tenga o no marca de
// tiempo ya puesta), en el orden original del archivo — lo que usa
// "Reiniciar" para volver a una pizarra en blanco de verdad (ver doReset
// más abajo), no solo deshacer lo de esta sesión.
function parseInitialText(initialText: string): { committed: CommittedLine[]; pendingChunks: string[][]; allTextLines: string[] } {
  const committed: CommittedLine[] = [];
  const pendingChunks: string[][] = [];
  const allTextLines: string[] = [];
  for (const raw of initialText.split("\n")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const parsed = parseTimestampedLine(trimmed);
    if (parsed) {
      committed.push({ text: parsed.text, startMs: parsed.startMs });
      if (parsed.text) allTextLines.push(parsed.text); // texto vacío = tramo instrumental, no tiene letra que reponer
    } else {
      pendingChunks.push(trimmed.split(/\s+/));
      allTextLines.push(trimmed);
    }
  }
  committed.sort((a, b) => a.startMs - b.startMs);
  return { committed, pendingChunks, allTextLines };
}

// Posición del texto (índice) bajo un punto de la pantalla dentro de un <textarea>: se copia el texto a una caja
// idéntica y transparente y se mide cada letra (los <textarea> no dan esto por sí solos).
function caretIndexFromPoint(input: HTMLTextAreaElement, x: number, y: number): number {
  const r = input.getBoundingClientRect();
  const cs = getComputedStyle(input);
  const mirror = document.createElement("div");
  const copy = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "textTransform", "wordSpacing", "textIndent", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "boxSizing", "textAlign"] as const;
  for (const k of copy) mirror.style[k] = cs[k];
  Object.assign(mirror.style, {
    position: "fixed",
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    visibility: "hidden",
    pointerEvents: "none",
  });
  const text = input.value;
  mirror.textContent = text;
  document.body.appendChild(mirror);
  let best = text.length;
  const node = mirror.firstChild;
  if (node && text.length > 0) {
    const range = document.createRange();
    let bestDist = Infinity;
    for (let i = 0; i < text.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const rect = range.getClientRects()[0];
      if (!rect) continue;
      // La línea de abajo gana si el punto cae por debajo de la primera; entre letras, la mitad decide.
      const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
      const before = Math.abs(x - rect.left);
      const after = Math.abs(x - rect.right);
      const d = dy * 1000 + Math.min(before, after);
      if (d < bestDist) {
        bestDist = d;
        best = before <= after ? i : i + 1;
      }
    }
  }
  mirror.remove();
  return best;
}

export interface LyricsSyncEditorOptions {
  track: TrackRow;
  initialText: string;
  onDone: (text: string) => void;
  onCancel: () => void;
  /** Antes de pasar a otra canción con las flechas de las esquinas (solo la primera vez): quien abrió el
   * editor decide si se puede (p. ej. "Editar canción" cierra su diálogo). `false` cancela el cambio. */
  onNavigate?: () => boolean | Promise<boolean>;
  /** Qué estaba sonando antes de la primera apertura, para devolverlo al salir (se hereda al cambiar de canción). */
  inherit?: { track: TrackRow | null; position: number };
  /** Guarda la letra directo en el .lrc al "Guardar y volver" (canciones a las que se llegó con las flechas). */
  saveToDisk?: boolean;
}

export function openLyricsSyncEditor(opts: LyricsSyncEditorOptions) {
  const { track, initialText, onDone, onCancel } = opts;
  window.dispatchEvent(new CustomEvent("sonora:gapless-reset"));

  // Punto (hallazgo de auditoría): ninguno de los dos editores de pantalla
  // completa devolvía el foco a lo que lo tenía antes de abrir — si se
  // entró con teclado, cerrar dejaba el foco perdido en <body>. Se guarda
  // acá, antes de que se dispare cualquier .focus() propio del editor.
  const previouslyFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const initial = parseInitialText(initialText);
  const committed: CommittedLine[] = initial.committed.map((l) => ({ ...l }));
  const pendingChunks: string[][] = initial.pendingChunks.map((c) => [...c]);
  // Punto (pedido del usuario, "pregunte si quiere salir sin guardar"):
  // esto se compara más abajo contra `resultText()` para decidir si hay
  // cambios sin guardar — comparar directo contra `initialText` (la
  // entrada cruda) daría falsos positivos por diferencias de formato que
  // no son cambios reales (LRC con corchetes vs. el formato de pantalla,
  // espacios de más, etc.): acá se toma el texto YA renormalizado por el
  // mismo parseo+re-armado que usaría "Guardar", antes de que el usuario
  // toque nada, como línea de base real.
  const initialResultText = resultText();
  let splitAt: number | null = null; // índice de palabra (inclusive) elegido a mano en el trozo actual
  let selectedIdx: number | null = null; // renglón/instrumental ya marcado, seleccionado con un clic (punto 3)
  // Selección múltiple (Ctrl+A, Mayús+flechas, Mayús/Ctrl+clic): `selectedIdx` es el renglón "en foco" y
  // `selectedSet` todos los seleccionados; `selAnchor` es desde donde se extiende con Mayús.
  const selectedSet = new Set<number>();
  let selAnchor: number | null = null;
  function clearSelection() {
    selectedIdx = null;
    selectedSet.clear();
    selAnchor = null;
  }
  let lastActiveIdx: number | null = null; // último índice "activo" calculado — evita re-renderizar la letra en cada tick si no cambió
  // Punto (pedido del usuario): "al hacer clic en una línea, permite
  // también editarla para cambiarle el texto" — índice del renglón que se
  // está corrigiendo a mano ahora mismo, o null si no hay ninguno.
  // Mientras haya uno, renderLyrics() no reconstruye nada (ver el guard
  // ahí mismo) — si no, cada avance de la posición de reproducción
  // pisaría el <input> a mitad de escribir.
  let editingIdx: number | null = null;
  let zoom = 1; // punto (pedido del usuario): zoom con la rueda del mouse sobre la onda
  // Punto (pedido del usuario): "guarda los valores de las configs que
  // active entre sesiones" — antes waveAmpScale/waveDisplayMode/waveMode
  // eran controles de SESIÓN a propósito; ahora arrancan desde lo último
  // guardado (ver lyrics-sync-view-config.ts) en vez de siempre en su
  // default.
  const savedViewConfig = getLyricsSyncViewConfig();
  let waveAmpScale = savedViewConfig.waveAmpScale; // punto (pedido del usuario): "aumentar/disminuir el tamaño de la onda"
  // Listener de `window` para capturar la próxima tecla al reasignar un
  // atajo (ver openRebindCapture/cancelRebindCapture) — referenciado acá
  // para poder sacarlo desde closeEditor si el editor se cierra a mitad de
  // captura, no solo desde adentro del listener mismo.
  let activeRebindKeyListener: ((e: KeyboardEvent) => void) | null = null;

  const overlay = document.createElement("div");
  overlay.className = "lyrics-sync";
  overlay.tabIndex = -1;
  overlay.innerHTML = `
    <div class="lyrics-sync__header" data-tauri-drag-region>
      <div class="lyrics-sync__title" data-tauri-drag-region>
        <div class="lyrics-sync__title-main" data-tauri-drag-region>${escapeHtml(track.title ?? "Sin título")}</div>
        <div class="lyrics-sync__title-sub" data-tauri-drag-region>${escapeHtml(track.artist ?? "")}</div>
      </div>
      <div class="lyrics-sync__header-spacer" data-tauri-drag-region></div>
      <button type="button" class="lyrics-sync__close" id="lsync-close" title="Cerrar sin guardar">${icon("x", 18)}</button>
    </div>

    <div class="lyrics-sync__body">
      <div class="lyrics-sync__lyrics" id="lsync-lyrics">
        <div class="lyrics-sync__lyrics-track" id="lsync-lyrics-track"></div>
      </div>
    </div>

    <div class="lyrics-sync__wave-toolbar">
      <span class="lyrics-sync__wave-hint">Rueda sobre la onda: zoom · Mayús+rueda o botón central: mover · Alt+arrastrar un marcador: mueve todos</span>
      <div class="lyrics-sync__wave-controls">
        <div class="lyrics-sync__shift" title="Mueve TODOS los marcadores (o los seleccionados): clic = 50 ms, Mayús+clic = 10 ms. Mantén pulsado para seguir moviendo, o escribe el número. También Alt + ← / →">
          <button type="button" class="lyrics-sync__wave-type-btn" id="lsync-shift-left" aria-label="Adelantar los marcadores">${icon("chevronLeft", 14)}</button>
          <input type="text" class="lyrics-sync__shift-label mono" id="lsync-shift-label" value="0 ms" inputmode="decimal" autocomplete="off" spellcheck="false" aria-label="Corrimiento de los marcadores en milisegundos" />
          <button type="button" class="lyrics-sync__wave-type-btn" id="lsync-shift-right" aria-label="Retrasar los marcadores">${icon("chevronRight", 14)}</button>
        </div>
        <!-- Punto (pedido del usuario): "los botones de pico y realzar
             detalle parecen opuestos" — un solo botón que cicla entre 3
             estados (ver renderWaveDisplayModeBtn) en vez de 2 booleanos
             independientes que se podían combinar de formas confusas. -->
        <button type="button" class="lyrics-sync__wave-type-btn" id="lsync-wave-display-mode"></button>
        <button type="button" class="lyrics-sync__wave-type-btn" id="lsync-wave-type" title="Cambiar tipo de onda">${icon("audioWaveform", 14)}</button>
        <label class="lyrics-sync__wave-scale" title="Alto de la onda">
          ${icon("activity", 13)}
          <input type="range" id="lsync-wave-scale" min="0.3" max="3" step="0.1" value="1" />
        </label>
        <!-- Punto (pedido del usuario): "poner un slider para el volumen
             también y permitir modificarlo con scroll", vertical. Este
             editor reproduce con su propio motor de vista previa aislado
             (ver ensurePreviewLoaded), que hasta ahora no tenía forma de
             cambiarle el volumen desde acá adentro.
             Bug real (reporte del usuario): un <input type=range> con
             writing-mode:vertical-lr (el truco estándar para orientarlo en
             vertical) se rompió del todo acá — la manija quedaba mitad
             afuera de la barra y no se podía arrastrar, dejando el volumen
             trabado en 0. En vez de pelear con el control nativo, se
             reusa el MISMO dial vertical armado a mano (track/fill/thumb,
             arrastre con pointer events) que ya usa y prueba la barra de
             reproducción principal (ver volTrack/volFill/volThumb en
             player-bar.ts) — mismas clases CSS, .volume-popover__*. -->
        <div class="lyrics-sync__volume" id="lsync-volume-wrapper" title="Volumen (rueda del mouse para ajustar)">
          <div class="volume-popover__track" id="lsync-vol-track">
            <div class="volume-popover__fill" id="lsync-vol-fill"></div>
            <div class="volume-popover__thumb" id="lsync-vol-thumb"></div>
          </div>
          <!-- Punto (pedido del usuario): "permite también hacer clic en
               el ícono para mutear/desmutear y al desmutear recupera el
               volumen que tenía antes" — mismo criterio que volIconBtn en
               player-bar.ts. -->
          <button type="button" class="lyrics-sync__wave-type-btn" id="lsync-vol-icon-btn" title="Silenciar/activar sonido"></button>
        </div>
      </div>
    </div>
    <div class="lyrics-sync__waveform-outer" id="lsync-wave-outer">
      <div class="lyrics-sync__waveform-wrap" id="lsync-wave-wrap">
        <div class="lyrics-sync__waveform-surface">
          <canvas class="lyrics-sync__waveform" id="lsync-canvas"></canvas>
          <div class="lyrics-sync__playhead" id="lsync-playhead"></div>
          <div class="lyrics-sync__markers" id="lsync-markers"></div>
        </div>
      </div>
    </div>

    <div class="lyrics-sync__transport">
      <span class="mono lyrics-sync__time" id="lsync-time">0:00 / ${formatClock(track.duration_secs)}</span>
      <div class="lyrics-sync__buttons" id="lsync-buttons">
        <button type="button" class="lyrics-sync__btn" data-action="back" title="${LYRICS_SYNC_ACTION_LABELS.back}">${icon("skipBack", 18)}<span class="lyrics-sync__btn-key" data-key-for="back"></span></button>
        <button type="button" class="lyrics-sync__btn" data-action="pause" title="${LYRICS_SYNC_ACTION_LABELS.pause}">${icon("pause", 18)}<span class="lyrics-sync__btn-key" data-key-for="pause"></span></button>
        <button type="button" class="lyrics-sync__btn" data-action="forward" title="${LYRICS_SYNC_ACTION_LABELS.forward}">${icon("skipForward", 18)}<span class="lyrics-sync__btn-key" data-key-for="forward"></span></button>
        <button type="button" class="lyrics-sync__btn" data-action="line" title="${LYRICS_SYNC_ACTION_LABELS.line}">${icon("listPlus", 18)} Renglón<span class="lyrics-sync__btn-key" data-key-for="line"></span></button>
        <button type="button" class="lyrics-sync__btn" data-action="melodic" title="${LYRICS_SYNC_ACTION_LABELS.melodic}">${icon("waves", 18)} Instrumental<span class="lyrics-sync__btn-key" data-key-for="melodic"></span></button>
        <button type="button" class="lyrics-sync__btn" id="lsync-rebind" title="Cambiar las teclas de estos botones">${icon("settings", 16)}</button>
        <button type="button" class="lyrics-sync__btn lyrics-sync__btn--danger" id="lsync-reset" title="Borrar todos los marcadores y empezar de cero">${icon("rotateCcw", 16)} Reiniciar</button>
        <button type="button" class="btn-secondary lyrics-sync__done" id="lsync-done">Guardar y volver</button>
      </div>
    </div>

    <button type="button" class="lyrics-sync__nav lyrics-sync__nav--prev" id="lsync-nav-prev" aria-label="Canción anterior de la cola">${icon("chevronLeft", 18)}</button>
    <button type="button" class="lyrics-sync__nav lyrics-sync__nav--next" id="lsync-nav-next" aria-label="Canción siguiente de la cola">${icon("chevronRight", 18)}</button>

    <div class="lyrics-sync__rebind-popover hidden" id="lsync-rebind-popover"></div>
  `;
  document.body.appendChild(overlay);

  const lyricsViewportEl = overlay.querySelector<HTMLDivElement>("#lsync-lyrics")!;
  const lyricsTrackEl = overlay.querySelector<HTMLDivElement>("#lsync-lyrics-track")!;
  const canvas = overlay.querySelector<HTMLCanvasElement>("#lsync-canvas")!;
  const waveOuter = overlay.querySelector<HTMLDivElement>("#lsync-wave-outer")!;
  const waveContent = overlay.querySelector<HTMLDivElement>("#lsync-wave-wrap")!;
  const waveScaleInput = overlay.querySelector<HTMLInputElement>("#lsync-wave-scale")!;
  const volumeWrapper = overlay.querySelector<HTMLDivElement>("#lsync-volume-wrapper")!;
  const volTrack = overlay.querySelector<HTMLDivElement>("#lsync-vol-track")!;
  const volFill = overlay.querySelector<HTMLDivElement>("#lsync-vol-fill")!;
  const volThumb = overlay.querySelector<HTMLDivElement>("#lsync-vol-thumb")!;
  const volIconBtn = overlay.querySelector<HTMLButtonElement>("#lsync-vol-icon-btn")!;
  const waveTypeBtn = overlay.querySelector<HTMLButtonElement>("#lsync-wave-type")!;
  const waveDisplayModeBtn = overlay.querySelector<HTMLButtonElement>("#lsync-wave-display-mode")!;
  const shiftLabel = overlay.querySelector<HTMLInputElement>("#lsync-shift-label")!;
  const playheadEl = overlay.querySelector<HTMLDivElement>("#lsync-playhead")!;
  const markersEl = overlay.querySelector<HTMLDivElement>("#lsync-markers")!;
  const timeEl = overlay.querySelector<HTMLSpanElement>("#lsync-time")!;
  const pauseBtn = overlay.querySelector<HTMLButtonElement>('[data-action="pause"]')!;
  const rebindBtn = overlay.querySelector<HTMLButtonElement>("#lsync-rebind")!;
  const rebindPopover = overlay.querySelector<HTMLDivElement>("#lsync-rebind-popover")!;
  const resetBtn = overlay.querySelector<HTMLButtonElement>("#lsync-reset")!;
  const lineBtn = overlay.querySelector<HTMLButtonElement>('[data-action="line"]')!;
  const ctx = canvas.getContext("2d")!;

  const duration = track.duration_secs > 0 ? track.duration_secs : 1;
  // Punto (pedido del usuario): "aumentar el detalle de las cajas de cada
  // sección de la onda" — antes esto pedía 200 puntos fijos, sin importar
  // cuánto zoom se hiciera después (a mucho zoom, la MISMA onda gruesa
  // quedaba estirada más grande, no más detallada). Con muchos más
  // puntos de base, hacer zoom revela detalle real.
  const WAVE_RESOLUTION = 2000;
  let peaks: number[] = new Array(WAVE_RESOLUTION).fill(0.15);
  // Punto (pedido del usuario): "piensa en algún tipo de visualización
  // diferente para cuando la onda se vea cuadrada durante básicamente
  // toda la canción" — un limitador digital de verdad recorta el PICO a
  // un techo fijo; en una masterización muy comprimida, el pico por
  // bucket queda pegado ahí de punta a punta y no hay detalle real que
  // estirar (ver el comentario grande en waveform.rs). La energía (RMS)
  // sigue variando con lo lleno que suena cada pasaje aunque el pico no
  // se mueva — se pide junto con el pico y se deja elegir cuál mostrar.
  let rms: number[] = new Array(WAVE_RESOLUTION).fill(0.15);
  // Punto (pedido del usuario): "los botones de pico y realzar detalle
  // parecen opuestos" — un solo estado de 3 valores en vez de 2 booleanos
  // independientes (`waveSource`/`contrastBoost`, que años atrás sí eran
  // dos variables separadas acá) que se podían combinar entre sí de
  // formas confusas. "rms" reemplaza al viejo waveSource==="rms";
  // "contrast" reemplaza al viejo contrastBoost===true.
  let waveDisplayMode: WaveDisplayMode = savedViewConfig.waveDisplayMode;
  function activeSeries(): number[] {
    return waveDisplayMode === "rms" ? rms : peaks;
  }
  let currentPosSecs = 0;
  let paused = true;
  // Bug real (hallazgo de auditoría): el sondeo de posición cada 100ms
  // (ver `poll` más abajo) pisaba `currentPosSecs` con lo último conocido
  // por el motor de audio, incluso mientras el usuario tenía el mouse
  // agarrado arrastrando por la onda (el seek real es async — puede llegar
  // un tick del sondeo con la posición VIEJA justo entre el pointerdown y
  // que el backend termine de procesar el seekTo). El cabezal "tironeaba"
  // hacia atrás durante el arrastre. Mientras `isScrubbing` es true, el
  // sondeo no toca `currentPosSecs`.
  let isScrubbing = false;
  // Punto (pedido del usuario): mientras se arrastra la vista a mano con el
  // botón central (ver el pointerdown de `waveContent` más abajo),
  // `centerViewOnPlayhead` no debe pisar ese gesto con su propio scroll.
  let isPanningView = false;
  // Punto (pedido del usuario): "la onda no es tan descriptiva a veces... ¿puedes
  // añadir un tipo de onda alternativa?" — mismos picos de siempre, pero
  // dibujados como un contorno continuo (relleno tipo "montaña") en vez de
  // barras sueltas — más fácil de leer la forma general de una frase en
  // canciones donde las barras quedan muy parejas entre sí. Al usuario le
  // gustó más que el de barras, así que arranca como predeterminado —
  // y ahora (pedido del usuario) se recuerda entre sesiones.
  let waveMode: "bars" | "line" = savedViewConfig.waveShape;

  // ── Vista previa aislada (mismo criterio que Cortar canción / el
  // sincronizador chico anterior): reproduce de verdad con el motor de
  // audio, sin tocar el store global, y devuelve todo tal cual al salir. ──
  const previousState = store.get();
  const previousTrack = opts.inherit ? opts.inherit.track : previousState.currentTrack;
  const previousPosition = opts.inherit ? opts.inherit.position : getInterpolatedPositionSecs();
  let previewLoaded = false;

  // La promesa de carga queda guardada: si se cierra el editor mientras
  // todavía está cargando, el cierre la espera antes de restaurar (si no,
  // `playTrack` terminaba DESPUÉS y dejaba cargada la pista del editor en el
  // motor mientras la interfaz mostraba la anterior).
  let previewLoading: Promise<void> | null = null;
  async function ensurePreviewLoaded() {
    if (previewLoaded) return;
    if (!previewLoading) {
      previewLoading = api
        .playTrack(track.path, previousState.volume, true)
        .then(() => {
          previewLoaded = true;
        })
        .catch((err) => {
          previewLoading = null;
          console.error("No se pudo cargar la pista en el editor:", err);
        });
    }
    await previewLoading;
  }

  // Alto de un pico dado, ya recortado al contenedor — compartido por los
  // dos modos de dibujo. Ver comentario de `waveAmpScale` sobre por qué se
  // reescala (canciones "calientes" de volumen que se ven todas cuadradas).
  function ampHeight(peak: number, h: number): number {
    return Math.max(2, Math.min(h - 4, peak * waveAmpScale * (h - 4)));
  }

  // Medidas en caché (leerlas del DOM en cada cuadro forzaría un recálculo de maquetado): ancho del visor
  // y ancho total de la onda (= visor × zoom). Se actualizan al cambiar el zoom o el tamaño de la ventana.
  let viewW = 1;
  let contentW = 1;
  function measure() {
    viewW = waveOuter.clientWidth || 1;
    contentW = waveContent.clientWidth || 1;
  }

  // Punto (pedido del usuario): "el contraste del color en la onda"/"realzar detalle" — se reparte de nuevo
  // el rango 0..1 con el mínimo/máximo de lo que se ve AHORA (según zoom/scroll) y una curva gamma que
  // sube lo bajo/medio; como cambia con el scroll se recalcula en cada dibujo, pero solo sobre lo visible.
  const CONTRAST_GAMMA = 0.5;
  function contrastRange(series: number[], from: number, to: number): { lo: number; hi: number } | null {
    if (waveDisplayMode !== "contrast") return null;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = Math.max(0, from); i < Math.min(series.length, to); i++) {
      if (series[i]! < lo) lo = series[i]!;
      if (series[i]! > hi) hi = series[i]!;
    }
    if (!isFinite(lo) || !isFinite(hi) || hi - lo < 0.004) return null; // silencio real: nada que estirar
    return { lo, hi };
  }
  function shapePeak(p: number, r: { lo: number; hi: number } | null): number {
    return r ? Math.pow(Math.max(0, Math.min(1, (p - r.lo) / (r.hi - r.lo))), CONTRAST_GAMMA) : p;
  }

  // Colores leídos del tema (se refrescan cada tanto: getComputedStyle en cada cuadro es caro).
  let colorMemo = { at: -1e9, played: "#e8a33d", unplayed: "#888" };
  function waveColors() {
    const now = performance.now();
    if (now - colorMemo.at > 400) {
      const cs = getComputedStyle(document.body);
      colorMemo = {
        at: now,
        played: cs.getPropertyValue("--color-accent").trim() || "#e8a33d",
        unplayed: cs.getPropertyValue("--color-text-secondary").trim() || "#888",
      };
    }
    return colorMemo;
  }

  // La onda se dibuja SOLO en lo que se ve (un lienzo del ancho del visor, pegado a la izquierda con
  // `position: sticky`), a resolución real de pantalla y con las barras alineadas a píxeles enteros.
  // Antes era un lienzo del ancho de toda la onda (hasta 30 visores) limitado a 8192 px y estirado por CSS:
  // con mucho zoom se veía borroso, y el color de "ya sonado" saltaba por barras enteras en vez de seguir
  // exactamente al cabezal. Ahora el corte de color cae en el píxel exacto de la posición actual.
  let lastDrawKey = "";
  let lastDrawSeries: number[] | null = null;
  function drawWave() {
    const hCss = canvas.parentElement?.clientHeight || 0;
    if (viewW <= 1 || hCss === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.round(viewW * dpr);
    const bh = Math.round(hCss * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
      canvas.style.width = `${viewW}px`;
    }
    const series = activeSeries();
    const n = series.length;
    const { played, unplayed } = waveColors();
    const x0 = waveOuter.scrollLeft;
    const posX = (currentPosSecs / duration) * contentW - x0;
    const boundary = Math.round(posX * dpr); // px de dispositivo, relativo al lienzo
    // Si nada de lo que se ve cambió desde el último dibujo (el scroll y el avance suelen pedir el mismo
    // cuadro dos veces), no se repite.
    const key = `${x0}|${boundary}|${bw}|${bh}|${contentW}|${waveMode}|${waveDisplayMode}|${waveAmpScale}|${played}|${unplayed}`;
    if (key === lastDrawKey && series === lastDrawSeries) return;
    lastDrawKey = key;
    lastDrawSeries = series;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, bw, bh);
    if (n === 0) return;
    const dataPitch = contentW / n; // px CSS que ocupa cada dato
    const midY = bh / 2;

    if (waveMode === "line") {
      // Contorno continuo: un punto cada ~2 px CSS (agrupando datos si hay de sobra).
      const g = Math.max(1, Math.ceil(2 / dataPitch));
      const pitch = dataPitch * g;
      const k0 = Math.max(0, Math.floor(x0 / pitch) - 1);
      const k1 = Math.min(Math.ceil(n / g), Math.ceil((x0 + viewW) / pitch) + 1);
      const range = contrastRange(series, k0 * g, k1 * g);
      const xs: number[] = [];
      const hs: number[] = [];
      for (let k = k0; k < k1; k++) {
        let m = 0;
        for (let i = k * g; i < Math.min(n, (k + 1) * g); i++) if (series[i]! > m) m = series[i]!;
        xs.push(((k + 0.5) * pitch - x0) * dpr);
        hs.push((ampHeight(shapePeak(m, range), hCss) * dpr) / 2);
      }
      if (xs.length < 2) return;
      const fill = (color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(xs[0]!, midY - hs[0]!);
        for (let i = 1; i < xs.length; i++) ctx.lineTo(xs[i]!, midY - hs[i]!);
        for (let i = xs.length - 1; i >= 0; i--) ctx.lineTo(xs[i]!, midY + hs[i]!);
        ctx.closePath();
        ctx.fill();
      };
      ctx.save();
      ctx.beginPath();
      ctx.rect(boundary, 0, bw - boundary, bh);
      ctx.clip();
      fill(unplayed);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, Math.max(0, boundary), bh);
      ctx.clip();
      fill(played);
      ctx.restore();
      return;
    }

    // Barras: una cada ≥ 3 px CSS; con poco zoom cada barra agrupa varios datos (se toma el máximo).
    const g = Math.max(1, Math.ceil(3 / dataPitch));
    const pitch = dataPitch * g;
    const k0 = Math.max(0, Math.floor(x0 / pitch) - 1);
    const k1 = Math.min(Math.ceil(n / g), Math.ceil((x0 + viewW) / pitch) + 1);
    const range = contrastRange(series, k0 * g, k1 * g);
    const gap = pitch * dpr >= 4 ? Math.max(1, Math.round(dpr)) : 0;
    for (let k = k0; k < k1; k++) {
      let m = 0;
      for (let i = k * g; i < Math.min(n, (k + 1) * g); i++) if (series[i]! > m) m = series[i]!;
      const xa = Math.round((k * pitch - x0) * dpr);
      let xb = Math.round(((k + 1) * pitch - x0) * dpr) - gap;
      if (xb <= xa) xb = xa + 1;
      const barH = Math.max(2, Math.round(ampHeight(shapePeak(m, range), hCss) * dpr));
      const y = Math.round(midY - barH / 2);
      if (xb <= boundary) {
        ctx.fillStyle = played;
        ctx.fillRect(xa, y, xb - xa, barH);
      } else if (xa >= boundary) {
        ctx.fillStyle = unplayed;
        ctx.fillRect(xa, y, xb - xa, barH);
      } else {
        ctx.fillStyle = played;
        ctx.fillRect(xa, y, boundary - xa, barH);
        ctx.fillStyle = unplayed;
        ctx.fillRect(boundary, y, xb - boundary, barH);
      }
    }
  }
  // Varios motivos de redibujo en el mismo cuadro (scroll, zoom, avance) se juntan en uno.
  let drawQueued = false;
  function requestDraw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      drawWave();
    });
  }
  // Más datos por segundo que antes: con mucho zoom cada barra sigue siendo de ~12-25 ms. Hasta que lleguen
  // se dibuja una forma plana.
  api
    .getWaveformPeaks(track.path, Math.max(2000, Math.min(40000, Math.round(duration * 90))))
    .then((data) => {
      peaks = data.peaks;
      rms = data.rms;
      drawWave();
    })
    .catch(() => {});
  measure();
  drawWave();
  // Las letras quedan centradas en la ventana, no en el hueco entre la cabecera y la onda (que por la pila de
  // controles de abajo queda más arriba del centro de la pantalla): se bajan lo que haga falta sin salirse
  // de su zona. Con ventanas bajas casi no hay margen y se queda como antes.
  function layoutLyricsShift() {
    const header = overlay.querySelector<HTMLElement>(".lyrics-sync__header");
    const body = overlay.querySelector<HTMLElement>(".lyrics-sync__body");
    if (!header || !body) return;
    const bodyH = body.clientHeight;
    const stackH = overlay.clientHeight - header.offsetHeight - bodyH;
    const ideal = (stackH - header.offsetHeight) / 2;
    const room = (bodyH - lyricsViewportEl.clientHeight) / 2 - 8;
    lyricsViewportEl.style.transform = `translateY(${Math.round(Math.max(0, Math.min(ideal, room)))}px)`;
  }
  const onWindowResize = () => {
    measure();
    layoutLyricsShift();
    repositionMarkers();
    drawWave();
  };
  window.addEventListener("resize", onWindowResize);
  const ro = new ResizeObserver(() => onWindowResize());
  ro.observe(waveOuter);

  // Punto (pedido del usuario): "los botones de pico y realzar detalle
  // parecen opuestos, haz que sean un botón que vaya cambiando entre los 3
  // estados" — cicla por defecto → energía (RMS) → realzar detalle → por
  // defecto. La caja se pinta de amarillo (`.is-active`, ver global.css)
  // en los 2 estados no-default, no en el default.
  const WAVE_DISPLAY_MODE_ORDER: WaveDisplayMode[] = ["default", "rms", "contrast"];
  function renderWaveDisplayModeBtn() {
    const iconName = waveDisplayMode === "rms" ? "zap" : waveDisplayMode === "contrast" ? "contrast" : "waves";
    waveDisplayModeBtn.innerHTML = icon(iconName, 14);
    waveDisplayModeBtn.classList.toggle("is-active", waveDisplayMode !== "default");
    waveDisplayModeBtn.title =
      waveDisplayMode === "rms"
        ? "Energía (RMS). Clic para pasar a 'realzar detalle'. Útil en canciones muy masterizadas, donde el pico queda pegado al tope."
        : waveDisplayMode === "contrast"
          ? "Realzar detalle. Clic para volver al pico. Reescala lo que se ve para diferenciar tramos pegados al tope."
          : "Pico (por defecto). Clic para ver la energía (RMS), y otra vez para 'realzar detalle'.";
  }
  renderWaveDisplayModeBtn();
  waveDisplayModeBtn.addEventListener("click", () => {
    const nextIdx = (WAVE_DISPLAY_MODE_ORDER.indexOf(waveDisplayMode) + 1) % WAVE_DISPLAY_MODE_ORDER.length;
    waveDisplayMode = WAVE_DISPLAY_MODE_ORDER[nextIdx]!;
    setLyricsSyncViewConfig({ waveDisplayMode });
    renderWaveDisplayModeBtn();
    drawWave();
  });

  // El valor inicial del slider viene de lo guardado (ver savedViewConfig)
  // — el HTML de arriba trae "1" fijo nomás como respaldo.
  waveScaleInput.value = String(waveAmpScale);
  const paintScaleFill = () => {
    const lo = Number(waveScaleInput.min);
    const hi = Number(waveScaleInput.max);
    waveScaleInput.style.setProperty("--fill", `${((Number(waveScaleInput.value) - lo) / (hi - lo)) * 100}%`);
  };
  paintScaleFill();
  waveScaleInput.addEventListener("input", paintScaleFill);
  waveScaleInput.addEventListener("input", () => {
    waveAmpScale = Number(waveScaleInput.value);
    setLyricsSyncViewConfig({ waveAmpScale });
    drawWave();
  });

  // Punto (pedido del usuario): "poner un slider para el volumen también y
  // permitir modificarlo con scroll" — a diferencia del resto de este
  // editor (que reproduce con una vista previa aislada, sin tocar el store
  // global), el volumen SÍ se cambia de verdad — mismo criterio que el
  // control de la barra de reproducción principal (`setVolume` en
  // player-bar.ts), para que quede así después de cerrar el editor en vez
  // de volver saltando al valor de antes (ver el `store.get().volume` en
  // restorePreviousPlayback, más abajo).
  function renderVolumeUI(v: number) {
    volFill.style.height = `${v * 100}%`;
    volThumb.style.bottom = `${v * 100}%`;
    volIconBtn.innerHTML = icon(v === 0 ? "volumeX" : v < 0.5 ? "volume1" : "volume2", 13);
  }
  function setEditorVolume(v: number) {
    const clamped = Math.max(0, Math.min(1, v));
    store.set({ volume: clamped });
    api.setVolume(clamped);
    renderVolumeUI(clamped);
  }
  renderVolumeUI(previousState.volume);

  // Mismo patrón que volTrack en player-bar.ts: arriba del track = 100%,
  // abajo = 0%.
  function volFromEvent(e: PointerEvent): number {
    const rect = volTrack.getBoundingClientRect();
    return Math.max(0, Math.min(1, (rect.bottom - e.clientY) / rect.height));
  }
  let draggingVolume = false;
  volTrack.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    draggingVolume = true;
    volTrack.setPointerCapture(e.pointerId);
    setEditorVolume(volFromEvent(e));
  });
  volTrack.addEventListener("pointermove", (e) => {
    if (draggingVolume) setEditorVolume(volFromEvent(e));
  });
  volTrack.addEventListener("pointerup", () => {
    draggingVolume = false;
  });

  // Punto (pedido del usuario): "permite también hacer clic en el ícono
  // para mutear/desmutear y al desmutear recupera el volumen que tenía
  // antes" — mismo criterio que volIconBtn en player-bar.ts.
  let volumeBeforeMute: number | null = null;
  volIconBtn.addEventListener("click", () => {
    const current = store.get().volume;
    if (current > 0) {
      volumeBeforeMute = current;
      setEditorVolume(0);
    } else {
      setEditorVolume(volumeBeforeMute ?? 0.8);
      volumeBeforeMute = null;
    }
  });
  volumeWrapper.addEventListener("wheel", (e) => {
    e.preventDefault();
    setEditorVolume(store.get().volume + (e.deltaY < 0 ? 0.05 : -0.05));
  });

  function renderWaveTypeBtn() {
    waveTypeBtn.innerHTML = icon(waveMode === "line" ? "audioWaveform" : "barChart2", 14);
    waveTypeBtn.title = waveMode === "line" ? "Onda de contorno (clic para ver barras)" : "Onda de barras (clic para ver contorno)";
  }
  renderWaveTypeBtn();
  waveTypeBtn.addEventListener("click", () => {
    waveMode = waveMode === "bars" ? "line" : "bars";
    setLyricsSyncViewConfig({ waveShape: waveMode });
    renderWaveTypeBtn();
    drawWave();
  });

  // La onda se dibuja sobre un lienzo pegado al visor (`sticky`): cualquier cambio de scroll, venga de la
  // rueda, de la barra o del seguimiento automático, hay que reflejarlo en el dibujo en ese mismo cuadro.
  waveOuter.addEventListener("scroll", () => drawWave());

  // Punto (pedido del usuario): "hacer zoom en la barra con el scroll para
  // poder hacer cambios más finos" — la rueda sola hace zoom anclado al
  // punto bajo el cursor (para no perderlo de vista al acercar); con Shift
  // se deja pasar el evento tal cual para que el navegador haga el scroll
  // horizontal nativo de siempre (paneo dentro de la onda ya con zoom).
  function applyZoom(newZoom: number, anchorClientX?: number) {
    const clamped = Math.max(1, Math.min(30, newZoom));
    zoom = clamped;
    if (zoom <= 1) {
      // Vuelta a 1x: ancho fijo al visor, sin nada que recorrer — se
      // fuerza scrollLeft a 0 en vez de arrastrar cualquier resto de
      // paneo/zoom anterior (bug real, reporte del usuario: el scroll
      // horizontal quedaba "muy a la derecha, se sale de la pantalla").
      waveContent.style.width = "100%";
      waveOuter.scrollLeft = 0;
    } else {
      const outerRect = waveOuter.getBoundingClientRect();
      const outerWidth = outerRect.width || 1;
      const cursorInOuter = Math.max(0, Math.min(outerWidth, (anchorClientX ?? outerRect.left + outerWidth / 2) - outerRect.left));
      const contentWidthBefore = waveContent.clientWidth || 1;
      const pct = Math.max(0, Math.min(1, (waveOuter.scrollLeft + cursorInOuter) / contentWidthBefore));
      waveContent.style.width = `${zoom * 100}%`;
      const contentWidthAfter = waveContent.clientWidth || 1;
      const maxScrollLeft = Math.max(0, contentWidthAfter - outerWidth);
      // Acotado a [0, maxScrollLeft] explícitamente — sin esto, cualquier
      // desajuste en el cálculo de arriba podía mandar el scroll bien
      // lejos del rango visible en vez de quedar contenido siempre adentro
      // de la onda.
      waveOuter.scrollLeft = Math.max(0, Math.min(maxScrollLeft, pct * contentWidthAfter - cursorInOuter));
    }
    measure();
    // Mientras suena, el seguimiento vuelve a centrar el cabezal; que lo haga con suavidad desde donde
    // quedó el zoom, no de un salto.
    armFollowEase();
    drawWave();
    updatePlayhead(false);
    repositionMarkers();
  }
  // Bug real (hallazgo de auditoría): un trackpad puede disparar varios
  // eventos "wheel" por cuadro — cada uno llamaba applyZoom() (que redibuja
  // la onda + el cabezal + los marcadores) de una, sin agrupar nada. Se
  // acumulan los factores pendientes en `pendingZoomTarget` y se aplican
  // una sola vez por cuadro con requestAnimationFrame.
  let pendingZoomTarget: number | null = null;
  let pendingZoomAnchorX: number | undefined;
  let zoomFrameScheduled = false;
  function scheduleZoomFrame() {
    if (zoomFrameScheduled) return;
    zoomFrameScheduled = true;
    requestAnimationFrame(() => {
      zoomFrameScheduled = false;
      if (pendingZoomTarget !== null) {
        applyZoom(pendingZoomTarget, pendingZoomAnchorX);
        pendingZoomTarget = null;
      }
    });
  }
  waveOuter.addEventListener(
    "wheel",
    (e) => {
      if (e.shiftKey) return; // paneo horizontal nativo
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      pendingZoomTarget = (pendingZoomTarget ?? zoom) * factor;
      pendingZoomAnchorX = e.clientX;
      scheduleZoomFrame();
    },
    { passive: false }
  );

  function xForMs(ms: number): number {
    return Math.max(0, Math.min(1, ms / 1000 / duration)) * contentW;
  }

  // Mismo bug que el cabezal (ver el comentario grande en updatePlayhead):
  // un marcador (12px de ancho, centrado con margin-left:-6px) pegado al
  // final del todo desbordaba 6px del borde derecho — suficiente para
  // disparar la scrollbar de más incluso sin zoom.
  function markerXForMs(ms: number): number {
    return Math.min(xForMs(ms), contentW - 6);
  }

  // ── Posición de reproducción ──────────────────────────────────────────
  // El motor se consulta cada 100 ms, pero la onda y el cabezal se mueven cada cuadro: entre consulta y
  // consulta la posición se calcula con el reloj (`base`), y cada respuesta del motor la reajusta. Con
  // mucho zoom (cientos de píxeles por segundo) avanzar a saltos de 100 ms se veía muy entrecortado.
  let base = { pos: 0, t: performance.now() };
  function setPos(secs: number) {
    currentPosSecs = Math.max(0, Math.min(duration, secs));
    base = { pos: currentPosSecs, t: performance.now() };
  }
  let loopId = 0;
  let lastFrameAt = 0;
  function tick(now: number) {
    loopId = requestAnimationFrame(tick);
    const dt = Math.min(0.1, Math.max(0, (now - lastFrameAt) / 1000));
    lastFrameAt = now;
    if (paused || !previewLoaded) return;
    if (!isScrubbing) {
      // Nunca hacia atrás por una corrección del motor: se espera a que el reloj lo alcance (antes el cabezal
      // "titilaba" adelante y atrás al avanzar, sobre todo con zoom).
      const predicted = Math.min(duration, base.pos + (performance.now() - base.t) / 1000);
      if (predicted >= currentPosSecs - 0.0005 || predicted < currentPosSecs - 0.35) currentPosSecs = predicted;
    }
    updatePlayhead(true, dt);
  }
  function startLoop() {
    if (loopId) return;
    lastFrameAt = performance.now();
    loopId = requestAnimationFrame(tick);
  }
  function stopLoop() {
    cancelAnimationFrame(loopId);
    loopId = 0;
  }

  let lastTimeLabel = "";
  function updatePlayhead(redraw = true, dt = 0) {
    // Bug real (reporte del usuario): "llegar al final del todo saca una
    // barra de scroll abajo de la onda" — el cabezal tiene 2px de ancho
    // centrados con `transform: translateX(-1px)` (ver global.css); al
    // llegar exactamente al final, `xForMs` da el ancho completo del
    // contenedor, así que ese medio píxel de más quedaba saliéndose 1px
    // del borde derecho — suficiente para que `overflow-x:auto` (en
    // `.lyrics-sync__waveform-outer`) dibuje una scrollbar por ese solo
    // pixel de desborde, incluso sin zoom. Restarle 1px al tope evita que
    // llegue a salirse nunca.
    const label = `${formatClock(currentPosSecs)} / ${formatClock(duration)}`;
    if (label !== lastTimeLabel) {
      lastTimeLabel = label;
      timeEl.textContent = label;
    }
    // Primero el seguimiento (mueve el scroll) y después el dibujo y el cabezal, ya con el scroll final.
    const pinned = centerViewOnPlayhead(dt);
    // Siguiendo la reproducción, el scroll avanza en píxeles enteros y el cabezal fraccionario oscilaba medio píxel
    // contra él: se fija al centro de la vista (mismo entero que el scroll) y no se mueve respecto a la pantalla.
    const headX = pinned !== null ? pinned + viewW / 2 : Math.min(xForMs(currentPosSecs * 1000), contentW - 1);
    playheadEl.style.transform = `translateX(${headX - 1}px)`;
    if (redraw) drawWave();
    const activeIdx = activeCommittedIndex();
    // Reconstruir la letra entera en cada tick de reproducción sería tirar
    // trabajo — solo hace falta cuando la línea activa cambió de verdad (se
    // cruzó un marcador), no en cada avance chico de la posición.
    if (activeIdx !== lastActiveIdx) updateActiveRow(activeIdx);
    if (activeIdx !== lastHighlightIdx) {
      lastHighlightIdx = activeIdx;
      updateCurrentMarkerHighlight(activeIdx);
    }
  }
  let lastHighlightIdx = -2;

  // Punto (pedido del usuario, repescado — "todavía no pasa el scroll automático al tener zoom"): mientras
  // suena, la vista sigue al cabezal y lo mantiene en el centro. `followOffset` es la distancia (en px)
  // entre donde está la vista y donde debería estar: se va apagando sola, así que tras un clic, un
  // arrastre o un cambio de zoom la vista se acomoda con suavidad en vez de dar un tirón (antes cada
  // clic en la onda la jalaba de golpe al nuevo centro, y arrastrando se iba "corriendo" detrás del mouse).
  // Se salta mientras se arrastra la vista a mano, un marcador o la posición (`holdView`).
  let followOffset = 0;
  let draggingMarker = false;
  function holdView(): boolean {
    return isPanningView || isScrubbing || draggingMarker;
  }
  function viewTarget(): number {
    return xForMs(currentPosSecs * 1000) - viewW / 2;
  }
  function armFollowEase() {
    if (zoom <= 1 || paused) {
      followOffset = 0;
      return;
    }
    followOffset = waveOuter.scrollLeft - viewTarget();
  }
  /** Devuelve el scroll entero aplicado si el cabezal quedó fijo en el centro (sin tope ni suavizado en curso), si no null. */
  function centerViewOnPlayhead(dt: number): number | null {
    if (zoom <= 1 || paused || holdView()) return null;
    const maxScrollLeft = Math.max(0, contentW - viewW);
    if (followOffset !== 0) {
      followOffset *= Math.exp(-dt / 0.3);
      if (Math.abs(followOffset) < 0.5) followOffset = 0;
    }
    const want = viewTarget() + followOffset;
    const sl = Math.round(Math.max(0, Math.min(maxScrollLeft, want)));
    waveOuter.scrollLeft = sl;
    return followOffset === 0 && want >= 0 && want <= maxScrollLeft ? sl : null;
  }

  // Punto (pedido del usuario): poder mover la posición de reproducción
  // con el mouse, no solo con "retroceder/avanzar" de a saltos fijos —
  // clic (o clic sostenido y arrastrar) en cualquier punto de la onda
  // salta ahí. `closest(".lyrics-sync__marker")` evita pisarle el gesto al
  // arrastre de un marcador — esos ya cortan la propagación en su propio
  // handler, esto es nomás una red extra por si el pointerdown empieza
  // justo en el borde de uno.
  // Mientras se arrastra, los saltos al motor se agrupan: se manda uno a la vez y, al terminar, el más
  // reciente (un seek por cada píxel del mouse saturaba al decodificador y el audio llegaba tarde).
  let seekInFlight = false;
  let seekQueued: number | null = null;
  async function sendSeek(target: number) {
    if (seekInFlight) {
      seekQueued = target;
      return;
    }
    seekInFlight = true;
    try {
      await ensurePreviewLoaded();
      await api.seekTo(target);
    } finally {
      seekInFlight = false;
    }
    if (seekQueued !== null) {
      const next = seekQueued;
      seekQueued = null;
      void sendSeek(next);
    }
  }
  function seekFromClientX(clientX: number) {
    const rect = waveContent.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const target = pct * duration;
    dropSelection();
    setPos(target);
    updatePlayhead(true);
    void sendSeek(target);
  }
  // Punto (pedido del usuario): "permite también arrastrarse por la onda
  // cuando está en zoom dejando hundida la rueda del ratón" — botón central
  // (button === 1) arrastra el recorrido horizontal en vez de seekear;
  // clic izquierdo (button === 0) sigue seekeando como siempre.
  waveContent.addEventListener("pointerdown", (e) => {
    if (e.button === 1) {
      // Punto (pedido del usuario): "bloquea el mover la onda manualmente
      // cuando se está reproduciendo" — mientras suena, el seguimiento
      // automático (`centerViewOnPlayhead`) ya es el que manda.
      if (!paused) return;
      e.preventDefault();
      const startX = e.clientX;
      const startScrollLeft = waveOuter.scrollLeft;
      waveContent.setPointerCapture(e.pointerId);
      isPanningView = true;
      const onMove = (ev: PointerEvent) => {
        waveOuter.scrollLeft = startScrollLeft - (ev.clientX - startX);
      };
      const onUp = () => {
        isPanningView = false;
        waveContent.removeEventListener("pointermove", onMove);
        waveContent.removeEventListener("pointerup", onUp);
      };
      waveContent.addEventListener("pointermove", onMove);
      waveContent.addEventListener("pointerup", onUp);
      return;
    }
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".lyrics-sync__marker")) return;
    isScrubbing = true;
    let lastClientX = e.clientX;
    seekFromClientX(e.clientX);
    // Cerca de los bordes del visor la vista se desplaza sola (con zoom), para poder llegar más lejos
    // sin soltar el mouse.
    let edgeRaf = 0;
    const edgeScroll = () => {
      const rect = waveOuter.getBoundingClientRect();
      const margin = 48;
      let speed = 0;
      if (lastClientX < rect.left + margin) speed = -(rect.left + margin - lastClientX) / 3;
      else if (lastClientX > rect.right - margin) speed = (lastClientX - (rect.right - margin)) / 3;
      if (speed !== 0 && zoom > 1) {
        waveOuter.scrollLeft += speed;
        seekFromClientX(lastClientX);
      }
      edgeRaf = requestAnimationFrame(edgeScroll);
    };
    edgeRaf = requestAnimationFrame(edgeScroll);
    const onMove = (ev: PointerEvent) => {
      lastClientX = ev.clientX;
      seekFromClientX(ev.clientX);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      cancelAnimationFrame(edgeRaf);
      isScrubbing = false;
      setPos(currentPosSecs);
      armFollowEase();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });

  // ── Marcadores arrastrables sobre la onda — uno por línea/instrumental
  // ya marcado. Arrastrar ajusta el timestamp de ESE renglón nada más,
  // con un piso/techo dado por sus vecinos para no cruzarlos y desordenar
  // la letra. `data-order` numera cada uno según su orden — el CSS lo
  // muestra como un circulito arriba de la rayita, con un color distinto
  // según sea salto de letra o instrumental, y resaltado si es el marcador
  // "actual" según la posición de reproducción (ver
  // updateCurrentMarkerHighlight, punto 5 pedido por el usuario). ──
  // Al hacer zoom solo cambia la posición de cada marcador: se mueven los que ya existen en vez de
  // rehacerlos (rehacerlos en cada paso de la rueda descartaba el que se estaba arrastrando).
  function repositionMarkers() {
    if (markersEl.children.length !== committed.length) {
      renderMarkers();
      return;
    }
    committed.forEach((line, i) => {
      (markersEl.children[i] as HTMLElement).style.left = `${markerXForMs(line.startMs)}px`;
    });
  }
  function renderMarkers() {
    markersEl.innerHTML = "";
    committed.forEach((line, i) => {
      const marker = document.createElement("div");
      marker.className = `lyrics-sync__marker${line.text === "" ? " lyrics-sync__marker--melodic" : ""}`;
      marker.dataset.order = String(i + 1);
      marker.style.left = `${markerXForMs(line.startMs)}px`;
      marker.title = `${i + 1}. ${line.text || tr("Tramo instrumental")}`;
      // Punto (pedido del usuario): "poder hacer clic en el círculo de
      // determinada marca para que me lleve a ese punto y poder hacer
      // supr/del para borrarla" — mismo pointerdown que ya arrastra el
      // marcador, pero si el mouse casi no se movió entre el down y el up
      // se toma como un clic simple (seleccionar + saltar ahí, ver
      // selectRow) en vez de una corrección de posición.
      marker.addEventListener("pointerdown", (e) => {
        // Solo el botón izquierdo mueve/selecciona marcadores. El botón del
        // medio (rueda hundida) es únicamente para recorrer la onda con
        // zoom — se deja subir sin tocarlo hasta `waveContent`, que se
        // encarga del arrastre de la vista, y el derecho no hace nada acá.
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        marker.setPointerCapture(e.pointerId);
        const downX = e.clientX;
        let moved = false;
        let snapshotPushed = false;
        // Con Alt (o arrastrando uno de varios renglones seleccionados) el gesto mueve a TODOS los
        // marcadores juntos (o a los seleccionados): sirve cuando la sincronía está bien pero corrida.
        const moveGroup = e.altKey || (selectedSet.size > 1 && selectedSet.has(i));
        const groupIdx = moveGroup ? (selectedSet.size > 1 && selectedSet.has(i) && !e.altKey ? [...selectedSet] : committed.map((_, k) => k)) : [i];
        const startMsAll = groupIdx.map((k) => committed[k]!.startMs);
        const grabMs = committed[i]!.startMs;
        draggingMarker = true;
        // Bug real (hallazgo de auditoría): renderLyrics() reconstruye TODA
        // la lista de renglones (innerHTML + re-wiring de listeners) — con
        // esto adentro de onMove se disparaba una vez por cada pixel de
        // arrastre. Durante el arrastre solo se mueve el marcador mismo
        // (`style.left`, barato); la letra se reconstruye una sola vez al
        // soltar, cuando el orden/posición ya quedó firme.
        const onMove = (ev: PointerEvent) => {
          // Punto (pedido del usuario, "ctrl+z"): solo se guarda una foto la
          // PRIMERA vez que este arrastre realmente mueve el marcador — un
          // clic simple sin arrastre real no debe ensuciar la pila de
          // deshacer con nada.
          if (!snapshotPushed) {
            snapshotPushed = true;
            pushUndoSnapshot();
          }
          if (Math.abs(ev.clientX - downX) > 3) moved = true;
          const rect = waveContent.getBoundingClientRect();
          const pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
          const newMs = pct * duration * 1000;
          if (groupIdx.length > 1) {
            // Todo el grupo se mueve rígido; el desplazamiento se acota para que ninguno se salga de la canción.
            const minStart = Math.min(...startMsAll);
            const maxStart = Math.max(...startMsAll);
            const delta = Math.max(-minStart, Math.min(duration * 1000 - maxStart, newMs - grabMs));
            groupIdx.forEach((k, n) => {
              committed[k]!.startMs = startMsAll[n]! + delta;
            });
            repositionMarkers();
            return;
          }
          const floorMs = i > 0 ? committed[i - 1].startMs + 10 : 0;
          const ceilMs = i < committed.length - 1 ? committed[i + 1].startMs - 10 : duration * 1000;
          committed[i].startMs = Math.max(floorMs, Math.min(ceilMs, newMs));
          marker.style.left = `${markerXForMs(committed[i].startMs)}px`;
        };
        const onUp = () => {
          marker.removeEventListener("pointermove", onMove);
          marker.removeEventListener("pointerup", onUp);
          draggingMarker = false;
          armFollowEase();
          if (!moved) void selectRow(i);
          else renderLyrics();
        };
        marker.addEventListener("pointermove", onMove);
        marker.addEventListener("pointerup", onUp);
      });
      markersEl.appendChild(marker);
    });
    lastHighlightIdx = activeCommittedIndex();
    updateCurrentMarkerHighlight(lastHighlightIdx);
  }

  // Último renglón ya marcado cuya marca de tiempo quedó en o antes de la
  // posición actual — a diferencia de "el último que se agregó", esto
  // sigue siendo correcto al retroceder manualmente sobre marcadores ya
  // puestos (punto 5 pedido por el usuario). Asume `committed` ordenado
  // por tiempo, cierto siempre acá: se arranca ordenado (parseInitialText)
  // y el arrastre de marcadores está limitado por sus vecinos.
  function activeCommittedIndex(): number {
    let idx = -1;
    for (let i = 0; i < committed.length; i++) {
      if (committed[i].startMs <= currentPosSecs * 1000) idx = i;
      else break;
    }
    return idx;
  }

  function updateCurrentMarkerHighlight(activeIdx: number) {
    Array.from(markersEl.children).forEach((el, i) => {
      (el as HTMLElement).classList.toggle("is-current", i === activeIdx);
    });
  }

  // Punto (pedido del usuario): "ver las letras que vienen desde abajo y
  // las que se van hacia arriba, igual que en el visualizador" — mismo
  // patrón que el modo cine (ver cinema.ts, applyActiveLyricLine): TODAS
  // las filas (lo ya marcado + una fila más al final con el texto
  // pendiente) viven en un solo carril vertical, y centrar la línea activa
  // es nomás trasladar el carril entero con `transform` — con una
  // transición CSS, así las líneas viejas suben y desaparecen arriba y las
  // nuevas entran desde abajo, en vez de un salto seco. La fila de
  // pendiente NUNCA se marca "activa" — pero SÍ cuenta para centrar
  // mientras todavía no se marcó nada, para que no arranque pegada arriba
  // del todo.
  function renderLyrics() {
    // Mientras se está editando el texto de un renglón a mano (ver
    // startEditingLine), no reconstruir nada — un avance de la posición
    // de reproducción (o cualquier otro cambio) pisaría el <input> con lo
    // que se esté escribiendo todavía sin guardar.
    if (editingIdx !== null) return;
    syncLineAvailability();
    const activeIdx = activeCommittedIndex();
    lastActiveIdx = activeIdx;

    const rows = committed.map((l, i) => {
      const selectedCls = selectedSet.has(i) ? " is-selected-row" : "";
      const activeCls = i === activeIdx ? " is-active" : "";
      // Punto (pedido del usuario): "son solo unos puntos rebotando
      // sincronizados, hazla mucho más interesante" — mismo criterio
      // visual que ya usa el modo cine (7 puntos con retraso escalonado,
      // trazan una onda viajando en vez de parpadear todos juntos).
      return l.text === ""
        ? `<div class="lyrics-sync__line lyrics-sync__line--gap${activeCls}${selectedCls}" data-committed-idx="${i}"><span class="lyrics-sync__gap-wave">${'<span class="lyrics-sync__gap-dot"></span>'.repeat(7)}</span></div>`
        : `<div class="lyrics-sync__line${activeCls}${selectedCls}" data-committed-idx="${i}">${escapeHtml(l.text)}</div>`;
    });

    const chunk = pendingChunks[0];
    if (!chunk) {
      rows.push(
        `<div class="lyrics-sync__line lyrics-sync__line--pending lyrics-sync__pending-empty">No queda letra pendiente` +
          `<button type="button" class="lyrics-sync__add-line" title="Añadir un renglón al final" aria-label="Añadir un renglón al final">+</button></div>`
      );
    } else {
      // Punto (pedido del usuario): "al hacer clic en una palabra del
      // renglón siguiente... se selecciona esa palabra y todas las que
      // están antes de ella... quita eso" — antes se resaltaban TODAS las
      // palabras desde el principio hasta la clickeada (`i <= cut`); ahora
      // solo la palabra clickeada misma marca el punto de corte.
      const wordsHtml = chunk
        .map(
          (word, i) =>
            `<span class="lyrics-sync__word${i === splitAt ? " is-selected" : ""}" data-word-idx="${i}">${escapeHtml(word)}</span>`
        )
        .join(" ");
      rows.push(`<div class="lyrics-sync__line lyrics-sync__line--pending">${wordsHtml}</div>`);
    }

    lyricsTrackEl.innerHTML = rows.join("");
    lyricsTrackEl.querySelector<HTMLButtonElement>(".lyrics-sync__add-line")?.addEventListener("click", (e) => {
      e.stopPropagation();
      startAddingPending();
    });
    lyricsTrackEl.querySelectorAll<HTMLSpanElement>(".lyrics-sync__word").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        splitAt = Number(el.dataset.wordIdx);
        renderLyrics();
      });
    });
    // Punto (pedido del usuario): "hacer clic en una línea de renglón/
    // instrumental para seleccionarla, esto envía el cursor a esa
    // dirección y me permite hacer clic en del o supr para eliminarla" —
    // clic en una línea a la que NO se está todavía selecciona y salta ahí.
    // Punto (pedido del usuario, corrección posterior): "la línea activa
    // todavía pide 2 clics para editarla, quiero que sea solo 1" — un
    // primer intento de esto exigía un doble clic de verdad (2 clics
    // rápidos y en el mismo lugar) incluso para la línea ya activa, lo cual
    // el usuario terminó pidiendo que se sacara: un clic SUELTO alcanza
    // para editar, siempre que ya estuvieras en esa línea (si no, ese clic
    // primero te lleva ahí — recién el clic de DESPUÉS, sobre la que ya
    // quedó activa, entra a editar).
    lyricsTrackEl.querySelectorAll<HTMLElement>("[data-committed-idx]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        // Con el renglón ya en edición, los clics son del cuadro de texto (poner el cursor): antes volvían a armar el
        // editor y dejaban todo seleccionado otra vez.
        if (el.classList.contains("is-editing") || editingIdx !== null) return;
        const idx = Number(el.dataset.committedIdx);
        // Mayús+clic: selecciona el tramo desde el último renglón tocado; Ctrl+clic: suma o quita uno.
        if (e.shiftKey && selAnchor !== null) {
          selectRange(selAnchor, idx);
          return;
        }
        if (e.ctrlKey || e.metaKey) {
          toggleSelected(idx);
          return;
        }
        if (idx === activeCommittedIndex() && selectedSet.size <= 1) startEditingLine(idx);
        else void selectRow(idx);
      });
    });

    centerLyrics(rows.length);
  }

  // Centra el carril de letras en el renglón activo (o en el que se está seleccionando con Mayús+flechas).
  // Cambio de renglón activo durante la reproducción: solo se mueve la marca "activo" entre las filas que ya
  // están (así el color y el tamaño se animan) y se desliza el carril; reconstruir todas las filas cada vez
  // las hacía aparecer de golpe y costaba cuadros en letras largas.
  function updateActiveRow(activeIdx: number) {
    if (editingIdx !== null) return;
    const rows = lyricsTrackEl.children;
    if (rows.length < committed.length) {
      renderLyrics();
      return;
    }
    lastActiveIdx = activeIdx;
    for (let i = 0; i < committed.length; i++) (rows[i] as HTMLElement).classList.toggle("is-active", i === activeIdx);
    centerLyrics();
  }

  let centeredOnce = false;
  function centerLyrics(rowCount = lyricsTrackEl.children.length) {
    const activeIdx = activeCommittedIndex();
    const focusIdx = selectedSet.size > 1 && selectedIdx !== null ? selectedIdx : activeIdx;
    const centerIdx = focusIdx >= 0 ? focusIdx : committed.length > 0 ? 0 : rowCount - 1;
    const activeRow = lyricsTrackEl.children[centerIdx] as HTMLElement | undefined;
    const centerOffset = activeRow ? activeRow.offsetTop + activeRow.offsetHeight / 2 - lyricsViewportEl.clientHeight / 2 : 0;
    followTranslateY(lyricsTrackEl, -centerOffset, !centeredOnce);
    centeredOnce = true;
  }

  function selectRange(a: number, b: number) {
    selectedSet.clear();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selectedSet.add(i);
    selectedIdx = b;
    renderLyrics();
  }
  function toggleSelected(idx: number) {
    if (selectedSet.has(idx)) selectedSet.delete(idx);
    else selectedSet.add(idx);
    selectedIdx = selectedSet.has(idx) ? idx : ([...selectedSet].pop() ?? null);
    selAnchor = idx;
    renderLyrics();
  }
  function selectAllRows() {
    if (committed.length === 0) return;
    selectedSet.clear();
    committed.forEach((_, i) => selectedSet.add(i));
    selectedIdx = committed.length - 1;
    selAnchor = 0;
    renderLyrics();
  }
  // Mayús+↑/↓: extiende la selección un renglón; si no había ninguna, parte del renglón activo.
  function extendSelection(delta: number) {
    const n = committed.length;
    if (n === 0) return;
    if (selectedIdx === null) {
      const start = Math.max(0, activeCommittedIndex());
      selectedIdx = start;
      selAnchor = start;
      selectedSet.add(start);
    }
    const next = Math.max(0, Math.min(n - 1, selectedIdx + delta));
    selectRange(selAnchor ?? next, next);
  }
  // ↑/↓ sin Mayús: pasa al renglón de arriba/abajo y salta a su marcador.
  function moveSelection(delta: number) {
    const n = committed.length;
    if (n === 0) return;
    const from = selectedIdx ?? activeCommittedIndex();
    const next = Math.max(0, Math.min(n - 1, (from < 0 ? (delta > 0 ? -1 : n) : from) + delta));
    void selectRow(next);
  }

  // Tras editar, el foco vuelve al editor (no a la caja que se cerró ni a un botón): así las teclas de
  // sincronizar siguen andando y la barra espaciadora no "aprieta" un botón.
  function focusStage() {
    overlay.focus({ preventScroll: true });
  }

  function escapeHtml(s: string): string {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  async function selectRow(idx: number) {
    selectedIdx = idx;
    selectedSet.clear();
    selectedSet.add(idx);
    selAnchor = idx;
    const line = committed[idx];
    if (!line) return;
    setPos(line.startMs / 1000);
    armFollowEase();
    updatePlayhead();
    renderLyrics();
    void sendSeek(currentPosSecs);
  }

  // ── Deshacer (pedido del usuario: "ctrl+z para cancelar las últimas
  // acciones") — una pila simple de fotos de `committed`/`pendingChunks`.
  // `pushUndoSnapshot()` se llama ANTES de cada mutación real (marcar,
  // borrar, partir, editar texto, arrastrar un marcador, reiniciar);
  // `undo()` repone la última foto. Tope de 50 para no acumular memoria
  // sin límite en una sesión de edición larga. ──
  interface SyncSnapshot {
    committed: CommittedLine[];
    pendingChunks: string[][];
    /** El corrimiento que se mostraba: si no volviera con los marcadores, escribir 0 los movería de más. */
    shiftTotalMs: number;
  }
  const undoStack: SyncSnapshot[] = [];
  const MAX_UNDO_STEPS = 50;
  function pushUndoSnapshot() {
    undoStack.push({
      committed: committed.map((l) => ({ ...l })),
      pendingChunks: pendingChunks.map((c) => [...c]),
      shiftTotalMs,
    });
    if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
  }
  function undo() {
    const snap = undoStack.pop();
    if (!snap) return;
    committed.length = 0;
    committed.push(...snap.committed);
    pendingChunks.length = 0;
    pendingChunks.push(...snap.pendingChunks);
    shiftTotalMs = snap.shiftTotalMs;
    renderShiftLabel();
    clearSelection();
    splitAt = null;
    editingIdx = null;
    renderLyrics();
    renderMarkers();
  }

  function deleteRows(indices: number[]) {
    const valid = [...new Set(indices)].filter((i) => committed[i]).sort((a, b) => a - b);
    if (valid.length === 0) return;
    pushUndoSnapshot();
    // El texto de un renglón borrado (no de un instrumental, que no tiene
    // texto) vuelve al principio de lo pendiente — así no se pierde, queda
    // ahí para volver a marcarlo cuando corresponda.
    const texts = valid.map((i) => committed[i]!.text).filter((t) => t !== "");
    for (const i of [...valid].reverse()) committed.splice(i, 1);
    pendingChunks.unshift(...texts.map((t) => t.split(/\s+/)));
    clearSelection();
    renderLyrics();
    renderMarkers();
  }

  // Marca de tiempo de un renglón nuevo: a la mitad entre el renglón dado y el siguiente (o, si es el último,
  // unos segundos después, sin pasarse de la canción); o entre el anterior y él, para uno agregado arriba.
  function newStartMsAfter(idx: number): number {
    const cur = committed[idx]!.startMs;
    const next = committed[idx + 1]?.startMs;
    const gap = (next ?? duration * 1000) - cur;
    const half = next !== undefined ? gap / 2 : Math.min(gap / 2, 3000);
    return Math.round(cur + Math.max(1, half));
  }
  function newStartMsBefore(idx: number): number {
    const prev = committed[idx - 1]?.startMs ?? 0;
    return Math.round(prev + Math.max(1, (committed[idx]!.startMs - prev) / 2));
  }
  // Ctrl+Enter fuera de la edición: agrega un renglón en blanco debajo del dado y lo deja listo para escribir.
  function addLineAfter(idx: number) {
    if (committed.length === 0) return;
    const at = Math.max(0, Math.min(idx, committed.length - 1));
    pushUndoSnapshot();
    const depth = undoStack.length;
    committed.splice(at + 1, 0, { text: "", startMs: newStartMsAfter(at) });
    clearSelection();
    renderLyrics();
    renderMarkers();
    startEditingLine(at + 1, { fresh: true, undoDepth: depth });
  }

  // ── Corrimiento de los marcadores ("todo está bien pero un poquito desfasado") ──
  // Mueve todos los marcadores (o solo los seleccionados, si hay más de uno) a la vez, sin cruzarse con
  // los vecinos ni salirse de la canción. Alt+←/→ (Mayús: más fino), los botones ◀ ▶ de la barra de la
  // onda, o Alt+arrastrar un marcador.
  const SHIFT_STEP_MS = 50;
  const SHIFT_FINE_MS = 10;
  let shiftTotalMs = 0;
  let lastShiftAt = 0;
  function renderShiftLabel() {
    if (document.activeElement !== shiftLabel) shiftLabel.value = `${shiftTotalMs > 0 ? "+" : ""}${shiftTotalMs} ms`;
    shiftLabel.classList.toggle("is-offset", shiftTotalMs !== 0);
  }
  // Un marcador que llega a una pared (el borde de la canción o un vecino que no se mueve) se queda quieto, pero
  // el resto sigue avanzando. Para que al volver atrás no se muevan "antes de tiempo", se recuerda de dónde
  // partió cada uno y cuánto se pidió desplazar en total (`offset`): la posición real de cada marcador es
  // `partida + offset` recortada por sus paredes. Mientras nada más toque los marcadores, la sesión sigue.
  let shiftSession: { idxs: number[]; base: number[]; offset: number; last: number[] } | null = null;
  const SHIFT_GAP_MS = 1;
  function shiftMarkers(deltaMs: number) {
    if (committed.length === 0) return;
    const idxs = selectedSet.size > 1 ? [...selectedSet].filter((i) => committed[i]).sort((a, b) => a - b) : committed.map((_, i) => i);
    const ses = shiftSession;
    const sameSession =
      ses !== null &&
      ses.idxs.length === idxs.length &&
      ses.idxs.every((v, n) => v === idxs[n]) &&
      ses.idxs.every((v, n) => committed[v]?.startMs === ses.last[n]);
    if (!sameSession) shiftSession = { idxs, base: idxs.map((i) => committed[i]!.startMs), offset: 0, last: idxs.map((i) => committed[i]!.startMs) };
    const sess = shiftSession!;
    const nextOffset = sess.offset + deltaMs;
    const inSet = new Set(idxs);
    const endMs = duration * 1000;
    const target = new Array<number>(idxs.length);
    // Tramos de renglones consecutivos: cada uno tiene como paredes el vecino de afuera (o el borde de la canción).
    let n = 0;
    while (n < idxs.length) {
      let m = n;
      while (m + 1 < idxs.length && idxs[m + 1] === idxs[m]! + 1) m++;
      const first = idxs[n]!;
      const last = idxs[m]!;
      const prev = !inSet.has(first - 1) ? committed[first - 1]?.startMs : undefined;
      const next = !inSet.has(last + 1) ? committed[last + 1]?.startMs : undefined;
      const lo = prev === undefined ? 0 : prev + SHIFT_GAP_MS;
      const hi = next === undefined ? endMs : next - SHIFT_GAP_MS;
      for (let j = n; j <= m; j++) {
        const minAt = lo + (j - n) * SHIFT_GAP_MS;
        const maxAt = hi - (m - j) * SHIFT_GAP_MS;
        target[j] = Math.round(Math.max(minAt, Math.min(maxAt, sess.base[j]! + nextOffset)));
      }
      n = m + 1;
    }
    sess.offset = nextOffset;
    const changed = idxs.some((i, k) => committed[i]!.startMs !== target[k]);
    const total = idxs.length === committed.length ? shiftTotalMs + deltaMs : shiftTotalMs;
    if (!changed) {
      shiftTotalMs = total;
      renderShiftLabel();
      return;
    }
    const now = performance.now();
    if (now - lastShiftAt > 900) pushUndoSnapshot(); // una pulsación tras otra cuentan como un solo paso de "deshacer"
    lastShiftAt = now;
    shiftTotalMs = total; // después de la foto para deshacer, que guarda el de antes
    idxs.forEach((i, k) => (committed[i]!.startMs = target[k]!));
    sess.last = [...target];
    renderShiftLabel();
    repositionMarkers();
    updatePlayhead();
    renderLyrics();
  }

  // Añade un renglón al final de toda la letra: se escribe en la fila de abajo y queda como
  // texto pendiente (sin marcador); se marca después con el flujo normal.
  function startAddingPending() {
    const row = lyricsTrackEl.querySelector<HTMLElement>(".lyrics-sync__pending-empty");
    if (!row || editingIdx !== null) return;
    editingIdx = -1; // mientras se escribe, la letra no se reconstruye
    row.innerHTML = "";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "lyrics-sync__line-edit";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = "Nuevo renglón";
    row.appendChild(input);
    input.focus();
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      editingIdx = null;
      const val = input.value.trim();
      if (save && val) {
        pushUndoSnapshot();
        pendingChunks.push(val.split(/\s+/));
      }
      renderLyrics();
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
  }

  // Edición de un renglón (clic en el renglón ya activo, o Enter con uno seleccionado): el texto se edita
  // ahí mismo, con la MISMA tipografía y ancho que el renglón (un <textarea> que se ajusta a su contenido
  // y parte las líneas como lo hace la vista normal), así que el renglón no cambia de tamaño ni obliga a
  // desplazarse. Teclas:
  //   Enter            → termina la edición (y se puede seguir sincronizando)
  //   Ctrl+Enter       → agrega un renglón nuevo (con lo que queda a la derecha del cursor)
  //   Esc              → cancela
  //   Supr/Retroceso con la caja vacía → borra el renglón
  //   ↑ al principio / ↓ al final → pasa a editar el renglón de arriba/abajo
  // Un instrumental (texto vacío) también se puede abrir para escribirle texto.
  function startEditingLine(idx: number, opts: { fresh?: boolean; caret?: "start" | "end" | "all"; undoDepth?: number } = {}) {
    const line = committed[idx];
    if (!line) return;
    const rowEl = lyricsTrackEl.querySelector<HTMLElement>(`[data-committed-idx="${idx}"]`);
    if (!rowEl) return;
    editingIdx = idx;
    // `rowEl` conserva la clase `is-selected-row` (el contorno punteado) del último renderLyrics(); con la
    // edición activa el propio recuadro de edición alcanza como indicador.
    rowEl.classList.remove("is-selected-row");
    rowEl.classList.add("is-editing");
    rowEl.innerHTML = "";
    const input = document.createElement("textarea");
    input.className = "lyrics-sync__line-edit";
    input.rows = 1;
    input.spellcheck = false;
    input.value = line.text;
    rowEl.appendChild(input);
    const fit = () => {
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight}px`;
      centerLyrics();
    };
    fit();
    input.focus();
    if (opts.caret === "start") input.setSelectionRange(0, 0);
    else if (opts.caret === "end") input.setSelectionRange(input.value.length, input.value.length);
    else input.select();

    // Arrastrar el texto seleccionado soltándolo en la misma caja copiaba el renglón sobre sí mismo, y hacía
    // difícil quitar la selección con el mouse (un clic dentro de lo seleccionado empieza un arrastre).
    input.addEventListener("dragstart", (e) => e.preventDefault());
    input.addEventListener("drop", (e) => e.preventDefault());
    // Un clic dentro de lo seleccionado (o los clics seguidos justo al entrar, que el navegador cuenta como doble/triple
    // y selecciona palabra/renglón) tiene que poner el cursor ahí y nada más.
    const openedAt = performance.now();
    input.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      const hasSel = input.selectionStart !== input.selectionEnd;
      if (!(hasSel || (e.detail >= 2 && performance.now() - openedAt < 900))) return;
      e.preventDefault();
      input.focus();
      const at = caretIndexFromPoint(input, e.clientX, e.clientY);
      input.setSelectionRange(at, at);
    });
    input.addEventListener("input", () => {
      if (input.value.includes("\n")) input.value = input.value.replace(/\s*\n+\s*/g, " ");
      fit();
    });

    let finished = false;
    function finish(save: boolean) {
      if (finished) return; // blur dispara DESPUÉS de Enter/Escape si esos ya sacaron el foco — no terminar dos veces
      finished = true;
      const val = input.value.replace(/\s+/g, " ").trim();
      if (opts.fresh && val === "") {
        // Un renglón recién agregado que se deja vacío no se queda como "instrumental": se descarta.
        const at = committed.indexOf(line!);
        if (at !== -1) committed.splice(at, 1);
        if (opts.undoDepth !== undefined && undoStack.length === opts.undoDepth) undoStack.pop();
      } else if (save && val !== line!.text && (val !== "" || line!.text === "")) {
        pushUndoSnapshot();
        line!.text = val;
      }
      editingIdx = null;
      clearSelection();
      renderLyrics();
      renderMarkers();
      focusStage();
    }

    // Marca de tiempo de un renglón nuevo: a la mitad entre este y el siguiente (o, al final, unos
    // segundos después, sin pasarse de la canción).
    const startMsAfter = () => newStartMsAfter(idx);
    const startMsBefore = () => newStartMsBefore(idx);

    // Ctrl+Enter: agrega un renglón, estés donde estés — al final, a mitad del texto (lo que queda a la
    // derecha del cursor pasa al renglón nuevo) o al principio (queda un renglón en blanco arriba).
    function splitLine() {
      finished = true; // evita que el blur (al mover el foco al renglón nuevo) vuelva a "terminar" esto
      pushUndoSnapshot();
      const depth = undoStack.length;
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      const before = input.value.slice(0, start).replace(/\s+/g, " ").trim();
      const after = input.value.slice(end).replace(/\s+/g, " ").trim();
      editingIdx = null;
      clearSelection();
      if (before === "" && after !== "") {
        line!.text = after;
        committed.splice(idx, 0, { text: "", startMs: startMsBefore() });
        renderLyrics();
        renderMarkers();
        startEditingLine(idx, { fresh: true, caret: "start", undoDepth: depth });
        return;
      }
      if (before !== "" || line!.text !== "") line!.text = before;
      committed.splice(idx + 1, 0, { text: after, startMs: startMsAfter() });
      renderLyrics();
      renderMarkers();
      startEditingLine(idx + 1, { fresh: after === "", caret: "start", undoDepth: depth });
    }

    function deleteWhileEditing() {
      finished = true;
      if (opts.fresh && opts.undoDepth !== undefined && undoStack.length === opts.undoDepth) undoStack.pop();
      else pushUndoSnapshot();
      const at = committed.indexOf(line!);
      if (at !== -1) committed.splice(at, 1);
      clearSelection();
      editingIdx = null;
      renderLyrics();
      renderMarkers();
      focusStage();
    }

    function moveEdit(delta: number) {
      const target = idx + delta;
      if (!committed[target]) return;
      const targetLine = committed[target]!;
      finish(true);
      // `finish` descarta un renglón nuevo vacío, así que el índice de destino puede haberse corrido.
      const at = committed.indexOf(targetLine);
      if (at !== -1) startEditingLine(at, { caret: delta > 0 ? "start" : "end" });
    }

    // stopPropagation: mientras se edita, ninguna tecla de acción (Z/X/Espacio/flechas/etc.) debe
    // dispararse — ver también el guard de `editingIdx` al principio de keyHandler.
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        splitLine();
      } else if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      } else if ((e.key === "Delete" || e.key === "Backspace") && input.value === "") {
        e.preventDefault();
        deleteWhileEditing();
      } else if (e.key === "ArrowUp" && input.selectionStart === 0 && input.selectionEnd === 0 && idx > 0) {
        e.preventDefault();
        moveEdit(-1);
      } else if (
        e.key === "ArrowDown" &&
        input.selectionStart === input.value.length &&
        input.selectionEnd === input.value.length &&
        idx < committed.length - 1
      ) {
        e.preventDefault();
        moveEdit(1);
      }
    });
    input.addEventListener("blur", () => finish(true));
  }

  // Bug real (pedido del usuario): retroceder/avanzar usaba SIEMPRE el
  // mismo salto fijo (config general, 3s por defecto) sin importar el
  // zoom — con mucho zoom (ajustando el instante exacto de una palabra)
  // eso se pasaba de largo de un salto; sin zoom (mirando la canción
  // entera) el mismo salto se sentía perezoso. Ahora el salto real se
  // achica en proporción al zoom (más zoom = pasos más finos), con un
  // piso para no volverse imperceptible a zoom máximo.
  function seekNudgeSecs(): number {
    return Math.max(0.05, getLyricsSyncSeekNudgeSecs() / zoom);
  }

  // ── Las 5 acciones con tecla ──────────────────────────────────────
  // Al saltar de lugar se suelta la selección de renglones (y se repinta solo si había alguna).
  function dropSelection() {
    if (selectedSet.size === 0 && selectedIdx === null) return;
    const had = selectedSet.size > 0;
    clearSelection();
    if (had) renderLyrics();
  }
  function doSeek(deltaSecs: number) {
    dropSelection();
    const target = Math.max(0, Math.min(duration, currentPosSecs + deltaSecs));
    setPos(target);
    armFollowEase();
    updatePlayhead();
    void sendSeek(target);
  }

  // Punto (pedido del usuario): la animación de los puntos de instrumental
  // (más abajo, .lyrics-sync__gap-dot) solo debe moverse mientras la
  // canción está sonando de verdad — mismo criterio que ya usa el modo
  // cine (`#cinema-lyrics.is-playing`).
  function updatePlayingClass() {
    lyricsViewportEl.classList.toggle("is-playing", !paused);
    // Punto (pedido del usuario): "bloquea el mover la onda manualmente
    // cuando se está reproduciendo, pues con el centrado automático
    // simplemente se pone a saltar" — mientras suena, `centerViewOnPlayhead`
    // (ver más arriba) ya controla el scroll de forma continua; dejar
    // ADEMÁS que el usuario la arrastre a mano (scrollbar nativa) es
    // pelearse el control cada ~100ms. Bloqueado, el scroll programático
    // (`waveOuter.scrollLeft = ...`) sigue funcionando igual — solo se
    // saca la posibilidad de tocarlo a mano mientras tanto.
    waveOuter.classList.toggle("is-playback-locked", !paused);
  }

  async function togglePause() {
    if (!previewLoaded) await ensurePreviewLoaded();
    paused = !paused;
    // La interfaz responde de una; el motor se avisa enseguida (no hay nada más que esperar antes).
    pauseBtn.innerHTML = icon(paused ? "play" : "pause", 18) + `<span class="lyrics-sync__btn-key" data-key-for="pause"></span>`;
    renderKeyLabels();
    updatePlayingClass();
    if (paused) {
      stopLoop();
      followOffset = 0;
    } else {
      setPos(currentPosSecs);
      armFollowEase();
      startLoop();
    }
    await api.setPaused(paused);
    if (paused) {
      // Al pausar, la posición que se muestra es la real del motor.
      try {
        setPos(await api.getPositionSecs());
      } catch {
        /* se queda con la última calculada */
      }
      updatePlayhead();
    }
  }

  // Bug real (reporte del usuario): "no me deja ponerlos atrás de otros, si
  // lo pongo al principio se crea como el #45 y al intentar moverlo
  // snapea hasta la última línea añadida" — commitLine/commitMelodic
  // agregaban SIEMPRE al final del arreglo (`.push`), sin importar en qué
  // momento de la canción se estuviera. Todo lo demás (numeración de
  // marcadores, límites de arrastre contra el vecino anterior/siguiente,
  // "el marcador en el que estoy" por posición) asume que `committed`
  // queda ordenado por tiempo — agregar uno en el medio de la canción pero
  // al final del arreglo rompía esa asunción por completo. Se inserta en
  // el lugar que le toca por tiempo en vez de simplemente apilarlo.
  function insertCommitted(line: CommittedLine) {
    let idx = committed.length;
    for (let i = 0; i < committed.length; i++) {
      if (committed[i]!.startMs > line.startMs) {
        idx = i;
        break;
      }
    }
    committed.splice(idx, 0, line);
  }

  // Bug real (investigado en el marco de unificar el sistema de letras):
  // esto usaba `currentPosSecs`, que solo se actualiza cada 100ms por el
  // sondeo de más abajo (`poll`) — un marcador puesto justo entre dos
  // ticks quedaba hasta 100ms atrasado contra el momento real en que se
  // apretó la tecla/botón. Se pide la posición real DE UNA en el momento
  // del commit en vez de reusar el último valor sondeado — más preciso,
  // a costa de un viaje de ida y vuelta (IPC) más antes de fijar el
  // marcador (imperceptible).
  async function freshPosSecs(): Promise<number> {
    if (!previewLoaded || paused) return currentPosSecs;
    try {
      currentPosSecs = await api.getPositionSecs();
    } catch {
      /* seguimos con el último valor sondeado si esto falla */
    }
    return currentPosSecs;
  }

  // Bug real (reporte del usuario): "no permitas crear 2 elementos (renglón
  // o instrumental) en el mismo milisegundo... si es del mismo tipo, no
  // hace nada, si es de un tipo distinto, lo intercambia al otro" — clic
  // repetido en "Renglón"/"Instrumental" sin que la posición avanzara ni un
  // milisegundo (canción en pausa, o dos clics muy rápidos) podía dejar
  // dos marcadores en el EXACTO mismo instante, cosa que el resto del
  // código (orden de `committed`, "el marcador en el que estoy" por
  // posición) no espera. Se redondea al milisegundo entero para comparar
  // (mismo criterio que usan startMs en todos lados).
  function findCommittedAtSameMs(startMs: number): number {
    const rounded = Math.round(startMs);
    return committed.findIndex((l) => Math.round(l.startMs) === rounded);
  }

  function syncLineAvailability() {
    const none = pendingChunks.length === 0;
    lineBtn.classList.toggle("is-exhausted", none);
    lineBtn.setAttribute("aria-disabled", String(none));
  }
  function shakeLineBtn() {
    const k = speedFactor();
    if (k === 0) return;
    lineBtn.animate(
      [{ translate: "0" }, { translate: "-5px" }, { translate: "5px" }, { translate: "-4px" }, { translate: "3px" }, { translate: "0" }],
      { duration: 340 * k, easing: "ease-out" }
    );
  }
  async function commitLine() {
    const chunk = pendingChunks[0];
    if (!chunk) {
      shakeLineBtn();
      return;
    }
    const cut = (splitAt ?? chunk.length - 1) + 1;
    const text = chunk.slice(0, cut).join(" ");
    const rest = chunk.slice(cut);
    const startMs = (await freshPosSecs()) * 1000;

    const existingIdx = findCommittedAtSameMs(startMs);
    if (existingIdx !== -1) {
      const existing = committed[existingIdx]!;
      if (existing.text !== "") return; // ya había un renglón de texto acá — no hace nada
      pushUndoSnapshot();
      existing.text = text; // había un instrumental acá — lo convierte en renglón de texto
    } else {
      pushUndoSnapshot();
      insertCommitted({ text, startMs });
    }
    if (rest.length > 0) pendingChunks[0] = rest;
    else pendingChunks.shift();
    splitAt = null;
    renderLyrics();
    renderMarkers();
  }

  async function commitMelodic() {
    const startMs = (await freshPosSecs()) * 1000;

    const existingIdx = findCommittedAtSameMs(startMs);
    if (existingIdx !== -1) {
      const existing = committed[existingIdx]!;
      if (existing.text === "") return; // ya había un instrumental acá — no hace nada
      pushUndoSnapshot();
      // Había un renglón de texto acá — lo convierte en instrumental; el
      // texto vuelve a lo pendiente (mismo criterio que deleteRow) en vez
      // de perderse.
      pendingChunks.unshift(existing.text.split(/\s+/));
      existing.text = "";
    } else {
      pushUndoSnapshot();
      insertCommitted({ text: "", startMs });
    }
    renderLyrics();
    renderMarkers();
  }

  const ACTIONS: Record<LyricsSyncActionId, () => void> = {
    back: () => void doSeek(-seekNudgeSecs()),
    forward: () => void doSeek(seekNudgeSecs()),
    line: commitLine,
    melodic: commitMelodic,
    pause: () => void togglePause(),
  };

  // Bug real (reporte del usuario): "al añadir un renglón extra con enter,
  // pasan cosas extrañas... se mandaron varios marcadores mucho más
  // adelante en la canción" — `renderLyrics()` se niega a reconstruir el
  // carril MIENTRAS se está editando un renglón a mano (`editingIdx !==
  // null`, ver el guard al principio de esa función — necesario para no
  // pisar el <input> a mitad de escribir). Pero estos botones ("Renglón"/
  // "Instrumental"/etc.) no chequeaban eso — clickearlos mientras un
  // renglón recién partido (ver splitLine) seguía en edición insertaba un
  // marcador nuevo en `committed` de verdad, pero el DOM se quedaba con
  // los `data-committed-idx` VIEJOS (renderLyrics no los actualizó) — el
  // resultado era que cualquier fila ya renderizada apuntaba, a partir de
  // ahí, a un índice del arreglo que ya no le correspondía (todo lo que
  // venía después del insertado se corrió uno). Mismo criterio que ya usa
  // `keyHandler` (más abajo) para las teclas: bloqueado por completo
  // mientras se edita.
  overlay.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (editingIdx !== null) return;
      ACTIONS[btn.dataset.action as LyricsSyncActionId]();
    });
  });

  // ── Reiniciar todo (punto pedido por el usuario) — pizarra en blanco de
  // verdad: borra TODOS los marcadores, incluidos los que ya venían
  // puestos al abrir (los de un .lrc real ya guardado). Bug real (reporte
  // del usuario): la primera versión de esto solo deshacía los cambios de
  // ESTA sesión y volvía a como estaba al abrir — para una canción que ya
  // tenía sincronía previa, esos marcadores "por defecto" nunca se
  // borraban, contra lo que el botón decía. Nada se pierde para siempre:
  // el archivo real recién se toca si después se aprieta "Guardar y
  // volver". Pide confirmación, con el mismo patrón de "no volver a
  // preguntar en esta sesión" que ya usa "Eliminar" archivo (ver
  // SESSION_SKIP_DELETE_CONFIRM_KEY en track-context-menu.ts). ──
  function doReset() {
    pushUndoSnapshot();
    committed.length = 0;
    pendingChunks.length = 0;
    pendingChunks.push(...initial.allTextLines.map((line) => line.split(/\s+/)));
    shiftTotalMs = 0;
    renderShiftLabel();
    clearSelection();
    splitAt = null;
    renderLyrics();
    renderMarkers();
  }

  function showResetConfirm() {
    const confirmOverlay = document.createElement("div");
    confirmOverlay.className = "confirm-overlay";
    confirmOverlay.style.zIndex = "1700";
    confirmOverlay.innerHTML = `
      <div class="confirm-dialog">
        <div class="confirm-dialog__title">¿Reiniciar todo lo marcado?</div>
        <div class="confirm-dialog__body">
          Se borran TODOS los marcadores, incluidos los que ya venían puestos al abrir, y la letra vuelve a quedar sin ninguna marca de tiempo. Nada se guarda en el archivo hasta que aprietes "Guardar y volver".
        </div>
        <label class="confirm-dialog__checkbox">
          <input type="checkbox" id="lsync-reset-skip" /><span></span>
          No volver a preguntar en esta sesión
        </label>
        <div class="confirm-dialog__actions">
          <button class="btn-secondary" id="lsync-reset-cancel">Cancelar</button>
          <button class="confirm-dialog__delete" id="lsync-reset-confirm">Reiniciar</button>
        </div>
      </div>
    `;
    document.body.appendChild(confirmOverlay);
    confirmOverlay.querySelector("#lsync-reset-cancel")!.addEventListener("click", () => confirmOverlay.remove());
    confirmOverlay.addEventListener("click", (e) => {
      if (e.target === confirmOverlay) confirmOverlay.remove();
    });
    confirmOverlay.querySelector("#lsync-reset-confirm")!.addEventListener("click", () => {
      const skipCheckbox = confirmOverlay.querySelector<HTMLInputElement>("#lsync-reset-skip")!;
      if (skipCheckbox.checked) sessionStorage.setItem(SESSION_SKIP_RESET_CONFIRM_KEY, "true");
      confirmOverlay.remove();
      doReset();
    });
  }

  resetBtn.addEventListener("click", () => {
    if (editingIdx !== null) return; // mismo motivo que el guard de arriba en [data-action]
    if (sessionStorage.getItem(SESSION_SKIP_RESET_CONFIRM_KEY) === "true") doReset();
    else showResetConfirm();
  });

  // Mantener pulsado ◀ ▶ sigue moviendo, a pasos cada vez más grandes; con Mayús siempre en pasos finos.
  let shiftHoldTimer = 0;
  function stopShiftHold() {
    window.clearTimeout(shiftHoldTimer);
    shiftHoldTimer = 0;
  }
  function wireShiftButton(btn: HTMLButtonElement, dir: 1 | -1) {
    btn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      stopShiftHold();
      btn.setPointerCapture(e.pointerId);
      const fine = e.shiftKey;
      const since = performance.now();
      const step = () => {
        const held = performance.now() - since;
        shiftMarkers(dir * (fine ? SHIFT_FINE_MS : held < 1500 ? SHIFT_STEP_MS : held < 3500 ? 200 : 500));
      };
      const repeat = () => {
        step();
        shiftHoldTimer = window.setTimeout(repeat, 70);
      };
      step();
      shiftHoldTimer = window.setTimeout(repeat, 350);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) btn.addEventListener(type, stopShiftHold);
    // Con el teclado (Intro o espacio sobre el botón) no hay `pointerdown`: un clic, un paso.
    btn.addEventListener("click", (e) => {
      if (e.detail === 0) shiftMarkers(dir * (e.shiftKey ? SHIFT_FINE_MS : SHIFT_STEP_MS));
    });
  }
  wireShiftButton(overlay.querySelector<HTMLButtonElement>("#lsync-shift-left")!, -1);
  wireShiftButton(overlay.querySelector<HTMLButtonElement>("#lsync-shift-right")!, 1);
  window.addEventListener("blur", stopShiftHold);

  // El número se puede escribir. Con todos los marcadores es el corrimiento total (0 los devuelve a donde
  // estaban); con varios seleccionados, cuánto moverlos. Sin unidad son milisegundos; "2 s" son segundos.
  let shiftTyped = false;
  function applyTypedShift() {
    const match = /^\s*([+−-]?)\s*(\d+(?:[.,]\d+)?)\s*(ms|s)?\s*$/i.exec(shiftLabel.value);
    if (!match) return;
    const sign = match[1] === "-" || match[1] === "−" ? -1 : 1;
    const unit = match[3]?.toLowerCase() === "s" ? 1000 : 1;
    const limit = duration * 1000;
    const typed = Math.max(-limit, Math.min(limit, Math.round(sign * Number(match[2]!.replace(",", ".")) * unit)));
    const delta = selectedSet.size > 1 ? typed : typed - shiftTotalMs;
    if (delta !== 0) shiftMarkers(delta);
  }
  shiftLabel.addEventListener("mousedown", (e) => {
    if (document.activeElement === shiftLabel) return;
    e.preventDefault(); // si no, WebKit deshace la selección del texto al soltar
    shiftLabel.focus();
  });
  shiftLabel.addEventListener("focus", () => {
    shiftTyped = false;
    shiftLabel.value = String(selectedSet.size > 1 ? 0 : shiftTotalMs);
    shiftLabel.select();
  });
  shiftLabel.addEventListener("input", () => (shiftTyped = true));
  shiftLabel.addEventListener("blur", () => {
    if (shiftTyped) applyTypedShift();
    shiftTyped = false;
    renderShiftLabel();
  });
  shiftLabel.addEventListener("keydown", (e) => {
    e.stopPropagation(); // mientras se escribe, las teclas del editor (espacio, Mayús, Supr…) no actúan
    if (e.key === "Enter") shiftLabel.blur();
    else if (e.key === "Escape") {
      shiftTyped = false;
      shiftLabel.blur();
    }
  });
  // La onda y los renglones no quitan el foco solos: un clic fuera del campo lo cierra.
  overlay.addEventListener(
    "pointerdown",
    (e) => {
      if (e.target !== shiftLabel && document.activeElement === shiftLabel) shiftLabel.blur();
    },
    true,
  );

  // ── Teclas configurables ──────────────────────────────────────────
  function renderKeyLabels() {
    const keys = getLyricsSyncKeys();
    overlay.querySelectorAll<HTMLElement>("[data-key-for]").forEach((el) => {
      const action = el.dataset.keyFor as LyricsSyncActionId;
      el.textContent = keys[action].map(keyDisplayName).join(" / ");
    });
  }
  renderKeyLabels();
  // El HTML de arriba pone el ícono de "pausa" a mano (no hay forma de leer
  // `paused` desde el template literal) — como todavía no arrancó nada al
  // abrir el editor, el botón debería mostrar "reproducir", no "pausar".
  pauseBtn.innerHTML = icon("play", 18) + `<span class="lyrics-sync__btn-key" data-key-for="pause"></span>`;
  renderKeyLabels();

  // ── Ajuste fino con Mayús sostenida ──────────────────────────────────
  // Al hundir Mayús (sola) el cabezal salta al marcador actual y, con ella sostenida, ← / → lo mueven de forma continua
  // y suave. La velocidad se mide en PÍXELES de pantalla (no en segundos): con mucho zoom avanza igual de "rápido" a la
  // vista pero en pasos mínimos de tiempo, y sin zoom se puede ir más lejos. Mantener una flecha acelera un poco.
  let nudgeArmTimer = 0;
  let nudgeIdx: number | null = null;
  let nudgeDir: -1 | 0 | 1 = 0;
  let nudgeRaf = 0;
  let nudgeLastT = 0;
  let nudgeHeldSince = 0;
  let nudgeMoved = false;
  function cancelNudgeArm() {
    window.clearTimeout(nudgeArmTimer);
    nudgeArmTimer = 0;
  }
  function armNudge() {
    cancelNudgeArm();
    nudgeArmTimer = window.setTimeout(() => {
      nudgeArmTimer = 0;
      void beginNudge();
    }, 140);
  }
  async function beginNudge() {
    if (nudgeIdx !== null || editingIdx !== null || draggingMarker || committed.length === 0 || closing) return;
    const at = Math.max(0, activeCommittedIndex());
    nudgeIdx = at;
    nudgeMoved = false;
    dropSelection();
    if (!paused) await togglePause();
    if (nudgeIdx === null) return; // se soltó Mayús mientras se pausaba
    const ms = committed[at]!.startMs;
    setPos(ms / 1000);
    armFollowEase();
    followOffset = waveOuter.scrollLeft - viewTarget();
    updatePlayhead();
    void sendSeek(ms / 1000);
    overlay.classList.add("is-nudging");
    markersEl.children[at]?.classList.add("is-nudged");
  }
  function nudgeFrame(now: number) {
    nudgeRaf = 0;
    if (nudgeIdx === null || nudgeDir === 0) return;
    const dt = Math.min(0.05, Math.max(0, (now - nudgeLastT) / 1000));
    nudgeLastT = now;
    const held = (now - nudgeHeldSince) / 1000;
    const pxPerSec = 30 + 90 * Math.min(1, held / 1.1);
    // Relativa al zoom (px de pantalla por segundo), pero sin pasar de ~1,5 s de canción por segundo: sin zoom
    // un píxel es mucho tiempo y el marcador se iba de un salto.
    const secPerPx = Math.min(duration / Math.max(1, contentW), 1.5 / pxPerSec);
    const line = committed[nudgeIdx]!;
    const floorMs = nudgeIdx > 0 ? committed[nudgeIdx - 1]!.startMs + 1 : 0;
    const ceilMs = nudgeIdx < committed.length - 1 ? committed[nudgeIdx + 1]!.startMs - 1 : duration * 1000;
    const next = Math.max(floorMs, Math.min(ceilMs, line.startMs + nudgeDir * pxPerSec * secPerPx * dt * 1000));
    if (next !== line.startMs) {
      if (!nudgeMoved) {
        nudgeMoved = true;
        pushUndoSnapshot();
      }
      line.startMs = next;
      (markersEl.children[nudgeIdx] as HTMLElement | undefined)?.style.setProperty("left", `${markerXForMs(next)}px`);
      setPos(next / 1000);
      // El cabezal y la vista acompañan al marcador (pausado no hay seguimiento automático).
      if (zoom > 1) waveOuter.scrollLeft = Math.round(Math.max(0, Math.min(Math.max(0, contentW - viewW), viewTarget())));
      updatePlayhead();
    }
    nudgeRaf = requestAnimationFrame(nudgeFrame);
  }
  function setNudgeDir(dir: -1 | 0 | 1) {
    if (dir === nudgeDir) return;
    nudgeDir = dir;
    if (dir === 0) return;
    nudgeHeldSince = performance.now();
    nudgeLastT = nudgeHeldSince;
    if (!nudgeRaf) nudgeRaf = requestAnimationFrame(nudgeFrame);
  }
  function endNudge() {
    cancelNudgeArm();
    const had = nudgeIdx;
    nudgeDir = 0;
    cancelAnimationFrame(nudgeRaf);
    nudgeRaf = 0;
    nudgeIdx = null;
    overlay.classList.remove("is-nudging");
    markersEl.querySelectorAll(".is-nudged").forEach((m) => m.classList.remove("is-nudged"));
    if (had !== null) {
      void sendSeek(currentPosSecs);
      if (nudgeMoved) {
        renderLyrics();
        renderMarkers();
      }
    }
    nudgeMoved = false;
  }
  function keyUpHandler(e: KeyboardEvent) {
    if (e.key === "Shift") endNudge();
    else if (e.key === "ArrowLeft" && nudgeDir === -1) setNudgeDir(0);
    else if (e.key === "ArrowRight" && nudgeDir === 1) setNudgeDir(0);
  }
  window.addEventListener("keyup", keyUpHandler);
  window.addEventListener("blur", endNudge);
  // Un clic con Mayús (selección de varios) no debe teletransportar nada.
  overlay.addEventListener("pointerdown", cancelNudgeArm, true);

  function keyHandler(e: KeyboardEvent) {
    // El popover de "cambiar teclas" le gana a todo mientras esté abierto —
    // no solo en modo "capturando tecla" (is-capturing). Bug real: con el
    // popover simplemente abierto (el usuario editando el campo numérico de
    // segundos, sin estar todavía en modo captura) este guard antes NO
    // aplicaba, así que Escape cerraba el editor ENTERO en vez de nomás el
    // popover/el campo — ver openRebindCapture y rebindBtn más abajo, donde
    // se saca/pone la clase "hidden".
    if (!rebindPopover.classList.contains("hidden")) return;
    // El cuadro de edición de texto (ver startEditingLine) maneja su propio
    // Enter/Escape y corta la propagación — este chequeo es la segunda línea
    // de defensa: mientras se edita, NADA de acá abajo debe dispararse (si
    // no, escribir "z"/"x"/espacio marcaría cosas o pausaría, y Escape
    // cerraría el editor entero en vez de cancelar solo el texto).
    if (editingIdx !== null) return;
    if (e.key === "Shift") {
      if (!e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) armNudge();
      return;
    }
    if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      if (nudgeIdx === null && nudgeArmTimer) {
        cancelNudgeArm();
        void beginNudge().then(() => setNudgeDir(e.key === "ArrowLeft" ? -1 : 1));
      } else if (nudgeIdx !== null) setNudgeDir(e.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (nudgeArmTimer && e.key !== "Shift") cancelNudgeArm();
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    // Punto (pedido del usuario): "quiero poder usar ctrl+z para cancelar las últimas acciones... sin que
    // active un nuevo renglón" — "z" (sin más) es la tecla por defecto de una de las acciones, así que
    // Ctrl+Z se resuelve ANTES de buscar la acción, sin importar qué tecla esté configurada para qué.
    if (mod && key === "z") {
      e.preventDefault();
      undo();
      return;
    }
    const isTextField = document.activeElement instanceof HTMLInputElement && document.activeElement.type !== "range";
    // Ctrl+A: selecciona todos los renglones ya marcados.
    if (mod && key === "a" && !isTextField) {
      e.preventDefault();
      selectAllRows();
      return;
    }
    if (e.key === "Escape") {
      // Con renglones seleccionados, Esc primero suelta la selección; recién sin selección cierra el editor.
      if (selectedSet.size > 0) {
        clearSelection();
        renderLyrics();
        return;
      }
      requestClose();
      return;
    }
    // Punto (pedido del usuario): Del/Supr borra un marcador — el que se haya seleccionado con un clic (o
    // todos los seleccionados), si no el que esté activo según la posición de reproducción.
    // Bug real (reporte del usuario): el guardia de "no tocar si hay un campo de texto enfocado"
    // bloqueaba de más — el slider de alto de onda es un <input> y quedarse con el foco ahí alcanzaba
    // para que Del dejara de funcionar en cualquier lado.
    if (e.key === "Delete" || e.key === "Del") {
      if (!isTextField) {
        const targets = selectedSet.size > 0 ? [...selectedSet] : [activeCommittedIndex()].filter((i) => i >= 0);
        if (targets.length > 0) {
          e.preventDefault();
          deleteRows(targets);
        }
      }
      return;
    }
    // Alt+←/→: mueve todos los marcadores (o los seleccionados) un poco; con Mayús, más fino.
    if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      shiftMarkers((e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? SHIFT_FINE_MS : SHIFT_STEP_MS));
      return;
    }
    if (!isTextField && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const delta = e.key === "ArrowDown" ? 1 : -1;
      if (e.shiftKey) extendSelection(delta);
      else moveSelection(delta);
      return;
    }
    // Enter: edita el renglón seleccionado (o el activo). Ctrl+Enter: agrega un renglón debajo y lo edita.
    if (e.key === "Enter" && !isTextField && !(e.target instanceof HTMLButtonElement)) {
      const from = selectedIdx ?? activeCommittedIndex();
      if (mod) {
        e.preventDefault();
        addLineAfter(from);
      } else if (from >= 0) {
        e.preventDefault();
        startEditingLine(from, { caret: "end" });
      }
      return;
    }
    const action = findSyncAction(e, getLyricsSyncKeys());
    if (!action) return;
    e.preventDefault();
    ACTIONS[action]();
  }
  window.addEventListener("keydown", keyHandler);
  // Teclas multimedia del teclado, audífonos y bandeja: mandan sobre ESTE reproductor, no sobre el de fondo.
  setExternalControlCapture((action) => {
    if (editingIdx !== null) return;
    if (action === "play-pause") ACTIONS.pause();
    else if (action === "next") ACTIONS.forward();
    else ACTIONS.back();
  });

  // ── "Cambiar estos botones" — popover simple, un renglón por acción,
  // clic en la tecla actual y apretar la nueva la reasigna. ──
  function renderRebindPopover() {
    const keys = getLyricsSyncKeys();
    rebindPopover.innerHTML = `
      <div class="lyrics-sync__rebind-title">Teclas de los botones</div>
      ${(Object.keys(LYRICS_SYNC_ACTION_LABELS) as LyricsSyncActionId[])
        .map(
          (action) => `
        <div class="lyrics-sync__rebind-row">
          <span>${LYRICS_SYNC_ACTION_LABELS[action]}</span>
          <button type="button" class="lyrics-sync__rebind-key" data-rebind="${action}">${keys[action].map(keyDisplayName).join(" / ")}</button>
        </div>`
        )
        .join("")}
      <div class="lyrics-sync__rebind-row">
        <span>Salto de retroceder/avanzar</span>
        <label class="edit-track-dialog__seek-config">
          ±<input type="number" id="lsync-seek-input" min="0.5" max="15" step="0.5" value="${getLyricsSyncSeekNudgeSecs()}" autocomplete="off" />s
        </label>
      </div>
      <div class="lyrics-sync__rebind-actions">
        <button type="button" class="btn-secondary" id="lsync-rebind-reset">${icon("rotateCcw", 13)} Restablecer</button>
        <button type="button" class="btn-secondary" id="lsync-rebind-close">Listo</button>
      </div>
    `;
    rebindPopover.querySelectorAll<HTMLButtonElement>("[data-rebind]").forEach((btn) => {
      btn.addEventListener("click", () => openRebindCapture(btn.dataset.rebind as LyricsSyncActionId, btn));
    });
    rebindPopover.querySelector<HTMLInputElement>("#lsync-seek-input")!.addEventListener("change", (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      if (val > 0) setLyricsSyncSeekNudgeSecs(val);
      (e.target as HTMLInputElement).value = String(getLyricsSyncSeekNudgeSecs());
    });
    rebindPopover.querySelector("#lsync-rebind-reset")!.addEventListener("click", () => {
      resetLyricsSyncKeys();
      renderRebindPopover();
      renderKeyLabels();
    });
    rebindPopover.querySelector("#lsync-rebind-close")!.addEventListener("click", () => rebindPopover.classList.add("hidden"));
  }

  function openRebindCapture(action: LyricsSyncActionId, btn: HTMLButtonElement) {
    const original = btn.textContent;
    btn.textContent = "Pulsa una tecla...";
    rebindPopover.classList.add("is-capturing");
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key !== "Escape") {
        setLyricsSyncKey(action, [normalizeSyncKey(e)]);
      }
      cancelRebindCapture();
      renderRebindPopover();
      renderKeyLabels();
    };
    activeRebindKeyListener = onKey;
    window.addEventListener("keydown", onKey, true);
    void btn; // conserva referencia — el texto se restaura al re-renderizar el popover
    void original;
  }

  // Bug real: el listener de arriba (captura de tecla para rebind) solo se
  // sacaba a sí mismo, DESDE ADENTRO de onKey — si el editor se cerraba (la
  // X) a mitad de "Pulsa una tecla...", el listener quedaba colgado en
  // `window` para siempre, y la PRÓXIMA tecla en cualquier parte de la app
  // (incluso ya cerrado este editor) quedaba interceptada. `closeEditor`
  // llama esto explícitamente al salir — `removeEventListener` no hace daño
  // si ya se había sacado antes (dentro de onKey), así que no hace falta
  // chequear si sigue activo.
  function cancelRebindCapture() {
    if (activeRebindKeyListener) window.removeEventListener("keydown", activeRebindKeyListener, true);
    activeRebindKeyListener = null;
    rebindPopover.classList.remove("is-capturing");
  }

  rebindBtn.addEventListener("click", () => {
    rebindPopover.classList.toggle("hidden");
    if (!rebindPopover.classList.contains("hidden")) renderRebindPopover();
  });

  // ── Reloj en vivo mientras suena ──────────────────────────────────
  const poll = window.setInterval(async () => {
    if (!previewLoaded || paused || isScrubbing) return;
    try {
      const t0 = performance.now();
      const p = await api.getPositionSecs();
      const mid = (t0 + performance.now()) / 2;
      if (paused || isScrubbing) return;
      // El motor cuenta la posición por bloques de audio: cada respuesta se mezcla de a poco con el reloj
      // (si la diferencia es grande, por un salto de verdad, se toma de una).
      const predicted = base.pos + (mid - base.t) / 1000;
      const err = p - predicted;
      base = Math.abs(err) > 0.25 ? { pos: p, t: mid } : { pos: base.pos + err * 0.08, t: base.t };
      if (p >= duration - 0.05) {
        paused = true;
        stopLoop();
        await api.setPaused(true);
        setPos(p);
        updatePlayhead();
        pauseBtn.innerHTML = icon("play", 18) + `<span class="lyrics-sync__btn-key" data-key-for="pause"></span>`;
        renderKeyLabels();
        updatePlayingClass();
      }
    } catch {
      /* sin reproducción activa todavía */
    }
  }, 100);

  // ── Cierre / guardado ──────────────────────────────────────────────
  async function restorePreviousPlayback(restore = true) {
    window.clearInterval(poll);
    window.removeEventListener("keydown", keyHandler);
    window.removeEventListener("keyup", keyUpHandler);
    window.removeEventListener("blur", endNudge);
    window.removeEventListener("blur", stopShiftHold);
    stopShiftHold();
    endNudge();
    setExternalControlCapture(null);
    window.removeEventListener("resize", onWindowResize);
    ro.disconnect();
    stopLoop();
    cancelRebindCapture(); // por si se cierra el editor a mitad de "Pulsa una tecla..."
    melodyDots.stop();
    if (previewLoading) await previewLoading;
    if (!previewLoaded || !restore) return;
    // Punto (pedido del usuario): "que se quede en pausa al salir" — antes
    // volvía a como estaba ANTES de entrar (sonando, si sonaba). Ahora
    // vuelve a la canción/posición de antes, pero siempre en pausa —
    // entrar y salir del sincronizador nunca deja algo sonando solo.
    if (previousTrack) {
      // `store.get().volume` (el volumen VIVO, actual) en vez de
      // `previousState.volume` (una foto de antes de abrir el editor) —
      // ahora que el slider de volumen de acá adentro cambia el volumen de
      // verdad (ver más arriba), usar el valor viejo haría que volviera a
      // saltar al de antes de tocar nada al cerrar.
      await api.playTrack(previousTrack.path, store.get().volume, true).catch(() => {});
      await api.seekTo(previousPosition).catch(() => {});
      setKnownPosition(previousPosition);
    } else {
      await api.setPaused(true).catch(() => {});
    }
  }

  function resultText(): string {
    const lines = committed
      .slice()
      .sort((a, b) => a.startMs - b.startMs)
      .map((l) => `${formatTimestamp(l.startMs)}  ${l.text}`);
    // Lo que haya quedado sin marcar se agrega al final SIN marca de
    // tiempo, para no perderlo — queda visualmente claro (sin número
    // adelante) que todavía le falta sincronía si se vuelve a abrir.
    const leftover = pendingChunks.map((chunk) => chunk.join(" ")).filter((t) => t.trim().length > 0);
    return [...lines, ...leftover].join("\n");
  }

  // Marca de tiempo de un .lrc real: [mm:ss.xx]
  function lrcStamp(ms: number): string {
    const t = Math.max(0, Math.round(ms));
    const mm = String(Math.floor(t / 60000)).padStart(2, "0");
    const ss = String(Math.floor((t % 60000) / 1000)).padStart(2, "0");
    const cs = String(Math.floor((t % 1000) / 10)).padStart(2, "0");
    return `[${mm}:${ss}.${cs}]`;
  }
  async function saveLyricsToDisk() {
    if (committed.length === 0) return;
    const lrc = committed
      .slice()
      .sort((a, b) => a.startMs - b.startMs)
      .map((l) => `${lrcStamp(l.startMs)}${l.text}`);
    // Lo que falta por sincronizar se guarda igual, sin marca de tiempo, al final: no se pierde al reabrir.
    const leftover = pendingChunks.map((chunk) => chunk.join(" ")).filter((t) => t.trim().length > 0);
    await api.saveLocalLyrics(track.path, [...lrc, ...leftover].join("\n"));
    invalidateLyricsCache(track.path);
  }

  let closing = false;
  async function closeEditor(save: boolean) {
    // Doble clic en "Guardar y volver" (o Escape + clic) no debe correr el
    // cierre dos veces.
    if (closing) return;
    closing = true;
    if (save && opts.saveToDisk) await saveLyricsToDisk().catch((err) => alert(tr(`No se pudo guardar la letra: ${err}`)));
    await restorePreviousPlayback();
    overlay.remove();
    previouslyFocusedEl?.focus();
    if (save) onDone(resultText());
    else onCancel();
  }

  // ── Flechas de las esquinas: pasar a la canción anterior/siguiente de la cola ──
  // Para ir terminando canciones una tras otra sin salir: guarda esta (si hay cambios, pregunta) y abre el
  // sincronizador de la vecina, que se guarda directo en su .lrc.
  const navPrev = overlay.querySelector<HTMLButtonElement>("#lsync-nav-prev")!;
  const navNext = overlay.querySelector<HTMLButtonElement>("#lsync-nav-next")!;
  function queueNeighbor(dir: -1 | 1): TrackRow | null {
    const { queue, queueIndex } = store.get();
    const at = queue[queueIndex]?.path === track.path ? queueIndex : queue.findIndex((t) => t.path === track.path);
    return at < 0 ? null : (queue[at + dir] ?? null);
  }
  function renderNav() {
    for (const [btn, dir] of [[navPrev, -1], [navNext, 1]] as const) {
      const other = queueNeighbor(dir);
      btn.disabled = !other;
      btn.title = other ? `${tr(dir < 0 ? "Anterior en la cola" : "Siguiente en la cola")}: ${other.title ?? other.path}` : dir < 0 ? "No hay canción anterior en la cola" : "No hay canción siguiente en la cola";
    }
  }
  renderNav();
  let navigated = false;
  async function navigate(dir: -1 | 1) {
    const target = queueNeighbor(dir);
    if (!target || closing || editingIdx !== null) return;
    const go = async (save: boolean) => {
      if (!navigated && opts.onNavigate) {
        const ok = await opts.onNavigate();
        if (!ok) return;
      }
      closing = true;
      if (save) await saveLyricsToDisk().catch((err) => alert(tr(`No se pudo guardar la letra: ${err}`)));
      // La letra de la otra canción, tal como la vería "Editar canción".
      const found = (await loadLyricsForTrack(target).catch(() => null))?.lyrics;
      const text = found && found.lines.length > 0 ? [...found.lines.map((l) => `${formatTimestamp(l.start_ms)}  ${l.text}`), ...(found.untimed ?? [])].join("\n") : "";
      // Se suelta todo esto SIN devolver la reproducción de antes: la ventana siguiente la hereda y la
      // devuelve al salir del todo.
      await restorePreviousPlayback(false);
      overlay.remove();
      openLyricsSyncEditor({
        track: target,
        initialText: text,
        onDone: () => {},
        onCancel: () => {},
        inherit: { track: previousTrack, position: previousPosition },
        saveToDisk: true,
      });
    };
    if (hasUnsavedChanges()) {
      showUnsavedChangesConfirm({
        title: "¿Guardar antes de pasar a otra canción?",
        body: "Marcaste o corregiste líneas de esta canción que todavía no se guardaron.",
        saveLabel: "Guardar y pasar",
        discardLabel: "Pasar sin guardar",
        onSaveAndExit: () => go(true),
        onDiscardAndExit: () => void go(false),
      });
    } else {
      await go(false);
    }
  }
  navPrev.addEventListener("click", () => void navigate(-1));
  navNext.addEventListener("click", () => void navigate(1));

  // Punto (pedido del usuario): "al hacer cambios y darle a la X, pregunte
  // si quiere salir sin guardar, guardar y salir o cancelar" — se compara
  // contra el texto CON el que se abrió el editor (no contra `initial`, el
  // resultado ya parseado — comparar el TEXTO evita falsos positivos por
  // reordenar/reparsear sin cambios reales).
  function hasUnsavedChanges(): boolean {
    return resultText().trim() !== initialResultText.trim();
  }
  function requestClose() {
    if (!hasUnsavedChanges()) {
      void closeEditor(false);
      return;
    }
    showUnsavedChangesConfirm({
      title: "¿Guardar la sincronización?",
      body: "Marcaste o corregiste líneas que todavía no se guardaron.",
      onSaveAndExit: () => closeEditor(true),
      onDiscardAndExit: () => closeEditor(false),
    });
  }

  overlay.querySelector("#lsync-close")!.addEventListener("click", requestClose);
  overlay.querySelector("#lsync-done")!.addEventListener("click", () => void closeEditor(true));

  // Punto (pedido del usuario): los puntos de instrumental funcionan como
  // un mini visualizador real. Se le pasan TODOS los tramos existentes
  // (no solo el activo) para que el que deja de estarlo pierda potencia
  // despacio — ojo que acá `renderLyrics()` reconstruye la letra entera
  // cada vez que cambia la línea activa (no solo un toggle de clase como
  // en cinema/panel lateral), así que ese apagado gradual no le va a
  // llegar a los puntos del tramo que ACABA de dejar de ser activo (esos
  // elementos ya no existen para cuando le toca el próximo cuadro) — pero
  // sí se nota en la entrada (arranca de 0 de verdad) y en cualquier otro
  // tramo que ya estuviera en pantalla sin ser el activo.
  const melodyDots = driveMelodyDots(() => {
    const isPlaying = overlay.querySelector(".lyrics-sync__lyrics.is-playing") !== null;
    return Array.from(overlay.querySelectorAll<HTMLElement>(".lyrics-sync__line--gap")).map((line) => ({
      dots: line.querySelectorAll<HTMLElement>(".lyrics-sync__gap-dot"),
      active: isPlaying && line.classList.contains("is-active"),
    }));
  });

  updatePlayhead();
  renderLyrics();
  renderMarkers();
  // Foco inicial (hallazgo de auditoría): dentro de un control real del
  // editor, no queda en <body> — pausa/reproducir es la acción principal.
  pauseBtn.focus();

  // Punto (pedido del usuario): "que la canción se ponga en pausa apenas
  // entro en ese modo" — antes esto era perezoso de verdad (recién cargaba
  // la vista previa, en pausa, con el primer seek/clic/tecla real), así
  // que la canción de fondo seguía sonando hasta que el usuario tocara
  // algo. Ahora se dispara de una al abrir — `ensurePreviewLoaded` ya
  // arranca la vista previa EN PAUSA (`playTrack(..., true)`).
  void ensurePreviewLoaded();
}
