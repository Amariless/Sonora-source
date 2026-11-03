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
import { api, type TrackRow } from "../lib/invoke";
import { store, getInterpolatedPositionSecs, setKnownPosition } from "../lib/store";
import { icon } from "../lib/icons";
import { driveMelodyDots } from "../lib/melody-dots-viz";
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

export function openLyricsSyncEditor(opts: { track: TrackRow; initialText: string; onDone: (text: string) => void; onCancel: () => void }) {
  const { track, initialText, onDone, onCancel } = opts;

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
  overlay.innerHTML = `
    <div class="lyrics-sync__header">
      <div class="lyrics-sync__title" data-tauri-drag-region>
        <div class="lyrics-sync__title-main">${escapeHtml(track.title ?? "Sin título")}</div>
        <div class="lyrics-sync__title-sub">${escapeHtml(track.artist ?? "")}</div>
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
      <span class="lyrics-sync__wave-hint">Rueda del mouse sobre la onda: zoom · botón central: arrastrar</span>
      <div class="lyrics-sync__wave-controls">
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
  const playheadEl = overlay.querySelector<HTMLDivElement>("#lsync-playhead")!;
  const markersEl = overlay.querySelector<HTMLDivElement>("#lsync-markers")!;
  const timeEl = overlay.querySelector<HTMLSpanElement>("#lsync-time")!;
  const pauseBtn = overlay.querySelector<HTMLButtonElement>('[data-action="pause"]')!;
  const rebindBtn = overlay.querySelector<HTMLButtonElement>("#lsync-rebind")!;
  const rebindPopover = overlay.querySelector<HTMLDivElement>("#lsync-rebind-popover")!;
  const resetBtn = overlay.querySelector<HTMLButtonElement>("#lsync-reset")!;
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
  const previousTrack = previousState.currentTrack;
  const previousPosition = getInterpolatedPositionSecs();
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

  // Punto (aclaración del usuario): el reescalado con `waveAmpScale` (arriba)
  // multiplica TODO por igual — no ayuda cuando una canción está tan
  // comprimida en volumen que casi todos los picos ya están pegados cerca
  // de 1.0 entre sí (ninguna escala lineal separa valores que ya están
  // todos juntos). Con "Realzar detalle" activo, se vuelve a repartir el
  // rango 0..1 usando SOLO el mínimo/máximo de lo que entra en el visor
  // ahora mismo (según zoom/scroll) — como un contraste automático de foto,
  // así diferencias reales pero chicas dentro de ese tramo se vuelven
  // visibles. Se recalcula en cada dibujo porque cambia con el scroll.
  //
  // Bug real (reporte del usuario): "parece solo aumentar un poquito el
  // tamaño de las ondas más pequeñas, no aumentar el contraste" — un
  // reescalado lineal nomás (estirar el mínimo/máximo local a 0..1) casi
  // no se nota cuando ese rango local YA es ancho de por sí (p. ej. sin
  // hacer zoom, el mínimo/máximo de TODA la canción suele acercarse bastante
  // al 0..1 global) — el estiramiento resulta chico. Encima de estirar, se
  // aplica una curva gamma (< 1, como levantar sombras en una foto) que
  // empuja los valores medios/bajos hacia arriba — ESO es lo que hace que
  // la diferencia entre "algo de señal" y "casi nada" se note de verdad,
  // no solo el estiramiento lineal.
  function effectivePeaks(): number[] {
    const series = activeSeries();
    if (waveDisplayMode !== "contrast") return series;
    const total = canvas.clientWidth || 1;
    const barCount = series.length;
    if (barCount === 0) return series;
    const startIdx = Math.max(0, Math.floor((waveOuter.scrollLeft / total) * barCount));
    const endIdx = Math.min(barCount, Math.ceil(((waveOuter.scrollLeft + waveOuter.clientWidth) / total) * barCount) + 1);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = startIdx; i < endIdx; i++) {
      if (series[i] < lo) lo = series[i];
      if (series[i] > hi) hi = series[i];
    }
    // Rango vacío (silencio real): no hay nada que estirar ahí.
    if (!isFinite(lo) || !isFinite(hi) || hi - lo < 0.004) return series;
    const GAMMA = 0.5; // raíz cuadrada — empuja fuerte hacia arriba lo bajo/medio
    return series.map((p) => Math.pow(Math.max(0, Math.min(1, (p - lo) / (hi - lo))), GAMMA));
  }

  function drawWaveBars(w: number, h: number, playedColor: string, unplayedColor: string, displayPeaks: number[]) {
    const barCount = displayPeaks.length;
    const gap = 1;
    const barWidth = Math.max(1, w / barCount - gap);
    const playedUpTo = (currentPosSecs / duration) * barCount;
    for (let i = 0; i < barCount; i++) {
      const x = i * (w / barCount);
      const barH = ampHeight(displayPeaks[i], h);
      const y = (h - barH) / 2;
      ctx.fillStyle = i < playedUpTo ? playedColor : unplayedColor;
      ctx.fillRect(x, y, barWidth, barH);
    }
  }

  // Punto (pedido del usuario): tipo de onda alternativo — mismos picos,
  // pero como un contorno continuo relleno ("montaña") en vez de barras
  // sueltas, para leer mejor la forma general cuando las barras quedan
  // muy parejas entre sí.
  function drawWaveLine(w: number, h: number, playedColor: string, unplayedColor: string, displayPeaks: number[]) {
    const barCount = displayPeaks.length;
    if (barCount === 0) return;
    type Pt = { x: number; yTop: number; yBottom: number };
    const points: Pt[] = [];
    for (let i = 0; i < barCount; i++) {
      const x = (i + 0.5) * (w / barCount);
      const amp = ampHeight(displayPeaks[i], h);
      points.push({ x, yTop: (h - amp) / 2, yBottom: (h + amp) / 2 });
    }
    points.unshift({ x: 0, yTop: points[0].yTop, yBottom: points[0].yBottom });
    points.push({ x: w, yTop: points[points.length - 1].yTop, yBottom: points[points.length - 1].yBottom });

    function interpolateAt(x: number): Pt {
      for (let i = 0; i < points.length - 1; i++) {
        const a = points[i]!;
        const b = points[i + 1]!;
        if (x >= a.x && x <= b.x) {
          const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x);
          return { x, yTop: a.yTop + (b.yTop - a.yTop) * t, yBottom: a.yBottom + (b.yBottom - a.yBottom) * t };
        }
      }
      return points[points.length - 1]!;
    }

    function fillPolygon(pts: Pt[], color: string) {
      if (pts.length < 2) return;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.yTop);
      for (const p of pts) ctx.lineTo(p.x, p.yTop);
      for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(pts[i]!.x, pts[i]!.yBottom);
      ctx.closePath();
      ctx.fill();
    }

    const boundaryX = Math.max(0, Math.min(w, (currentPosSecs / duration) * w));
    const boundary = interpolateAt(boundaryX);
    fillPolygon([...points.filter((p) => p.x <= boundaryX), boundary], playedColor);
    fillPolygon([boundary, ...points.filter((p) => p.x > boundaryX)], unplayedColor);
  }

  function drawWave() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === 0 || h === 0) return;
    const dpr = window.devicePixelRatio || 1;
    // Con zoom la onda mide hasta 30 veces el visor: un lienzo de ese tamaño real pasaba el límite del
    // navegador (queda en blanco) y reservarlo en cada paso de la rueda trababa la pantalla. El ancho del
    // bitmap tiene tope y se estira (las barras ya son anchas a ese zoom).
    const bw = Math.min(Math.round(w * dpr), 8192);
    const bh = Math.round(h * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(bw / w, 0, 0, bh / h, 0, 0);
    const playedColor = getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim() || "#e8a33d";
    const unplayedColor = getComputedStyle(document.documentElement).getPropertyValue("--color-text-secondary").trim() || "#888";
    const displayPeaks = effectivePeaks();
    if (waveMode === "line") drawWaveLine(w, h, playedColor, unplayedColor, displayPeaks);
    else drawWaveBars(w, h, playedColor, unplayedColor, displayPeaks);
  }
  api
    .getWaveformPeaks(track.path, WAVE_RESOLUTION)
    .then((data) => {
      peaks = data.peaks;
      rms = data.rms;
      drawWave();
    })
    .catch(() => {});
  drawWave();
  window.addEventListener("resize", drawWave);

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

  // El "realzar detalle" (uno de los 3 estados de arriba) depende de qué
  // esté visible ahora mismo — hace falta recalcularlo al recorrer la onda
  // (scrollbar nativa o arrastre con el botón central), no solo al hacer
  // zoom.
  waveOuter.addEventListener("scroll", () => {
    if (waveDisplayMode === "contrast") drawWave();
  });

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
      // El punto bajo el cursor (o el centro, si el zoom no vino de la
      // rueda) se acota al ancho del visor — todo lo de abajo asume que
      // cae adentro de esos límites. Punto (pedido del usuario): mientras
      // la canción está sonando, este anclaje al cursor queda pisado de
      // una por `centerViewOnPlayhead()` (llamado desde `updatePlayhead()`
      // más abajo) — ese es el que de verdad sigue el cabezal, de forma
      // continua, no solo en el instante de este zoom puntual.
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
    return Math.max(0, Math.min(1, ms / 1000 / duration)) * waveContent.clientWidth;
  }

  // Mismo bug que el cabezal (ver el comentario grande en updatePlayhead):
  // un marcador (12px de ancho, centrado con margin-left:-6px) pegado al
  // final del todo desbordaba 6px del borde derecho — suficiente para
  // disparar la scrollbar de más incluso sin zoom.
  function markerXForMs(ms: number): number {
    return Math.min(xForMs(ms), waveContent.clientWidth - 6);
  }

  function updatePlayhead(redraw = true) {
    // Bug real (reporte del usuario): "llegar al final del todo saca una
    // barra de scroll abajo de la onda" — el cabezal tiene 2px de ancho
    // centrados con `transform: translateX(-1px)` (ver global.css); al
    // llegar exactamente al final, `xForMs` da el ancho completo del
    // contenedor, así que ese medio píxel de más quedaba saliéndose 1px
    // del borde derecho — suficiente para que `overflow-x:auto` (en
    // `.lyrics-sync__waveform-outer`) dibuje una scrollbar por ese solo
    // pixel de desborde, incluso sin zoom. Restarle 1px al tope evita que
    // llegue a salirse nunca.
    playheadEl.style.left = `${Math.min(xForMs(currentPosSecs * 1000), waveContent.clientWidth - 1)}px`;
    timeEl.textContent = `${formatClock(currentPosSecs)} / ${formatClock(duration)}`;
    if (redraw) drawWave();
    const activeIdx = activeCommittedIndex();
    // Reconstruir la letra entera en cada tick de reproducción (cada
    // 100ms) sería tirar trabajo — solo hace falta cuando la línea activa
    // cambió de verdad (se cruzó un marcador), no en cada avance chico de
    // la posición.
    if (activeIdx !== lastActiveIdx) renderLyrics();
    updateCurrentMarkerHighlight(activeIdx);
    centerViewOnPlayhead();
  }

  // Punto (pedido del usuario, repescado — "todavía no pasa el scroll
  // automático al tener zoom"): el ajuste anterior solo recentraba en el
  // INSTANTE de hacer zoom — mientras la canción seguía sonando después de
  // eso, el cabezal se iba solo de la vista sin que nada lo siguiera hasta
  // el próximo tic de la rueda. Esto corre en CADA `updatePlayhead()` (o
  // sea, en cada tic del sondeo de reproducción, ~10 veces por segundo
  // mientras suena) — así el scroll sigue al cabezal de forma continua, no
  // solo al momento exacto de zoomear. Sin zoom (zoom<=1) no hay nada que
  // recorrer. Se salta mientras el usuario arrastra la vista a mano con el
  // botón central (`isPanningView`) para no pelearle el gesto.
  function centerViewOnPlayhead() {
    if (zoom <= 1 || paused || isPanningView) return;
    const outerWidth = waveOuter.clientWidth || 1;
    const contentWidth = waveContent.clientWidth || 1;
    const maxScrollLeft = Math.max(0, contentWidth - outerWidth);
    const target = xForMs(currentPosSecs * 1000) - outerWidth / 2;
    waveOuter.scrollLeft = Math.max(0, Math.min(maxScrollLeft, target));
  }

  // Punto (pedido del usuario): poder mover la posición de reproducción
  // con el mouse, no solo con "retroceder/avanzar" de a saltos fijos —
  // clic (o clic sostenido y arrastrar) en cualquier punto de la onda
  // salta ahí. `closest(".lyrics-sync__marker")` evita pisarle el gesto al
  // arrastre de un marcador — esos ya cortan la propagación en su propio
  // handler, esto es nomás una red extra por si el pointerdown empieza
  // justo en el borde de uno.
  // Bug real (hallazgo de auditoría): arrastrar con el mouse dispara un
  // "pointermove" por cada pixel — llamar updatePlayhead() (que redibuja la
  // onda entera) directo ahí adentro es tirar trabajo. Se agrupa con un
  // flag "dirty" + requestAnimationFrame: la posición (`currentPosSecs`) se
  // actualiza de una para que todo lo demás quede consistente, pero el
  // redibujado real se hace como mucho una vez por cuadro.
  let seekRedrawScheduled = false;
  function scheduleSeekRedraw() {
    if (seekRedrawScheduled) return;
    seekRedrawScheduled = true;
    requestAnimationFrame(() => {
      seekRedrawScheduled = false;
      updatePlayhead();
    });
  }
  async function seekFromClientX(clientX: number) {
    const rect = waveContent.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const target = pct * duration;
    selectedIdx = null;
    currentPosSecs = target;
    scheduleSeekRedraw();
    await ensurePreviewLoaded();
    await api.seekTo(target);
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
      // Mientras se arrastra la vista a mano, `centerViewOnPlayhead` no debe
      // pelearle el gesto (ver más arriba) — se recupera el seguimiento
      // automático recién al soltar.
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
    void seekFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => void seekFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      isScrubbing = false;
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
      marker.title = `${i + 1}. ${line.text || "Tramo instrumental"}`;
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
          const floorMs = i > 0 ? committed[i - 1].startMs + 10 : 0;
          const ceilMs = i < committed.length - 1 ? committed[i + 1].startMs - 10 : duration * 1000;
          committed[i].startMs = Math.max(floorMs, Math.min(ceilMs, newMs));
          marker.style.left = `${markerXForMs(committed[i].startMs)}px`;
        };
        const onUp = () => {
          marker.removeEventListener("pointermove", onMove);
          marker.removeEventListener("pointerup", onUp);
          if (!moved) void selectRow(i);
          else renderLyrics();
        };
        marker.addEventListener("pointermove", onMove);
        marker.addEventListener("pointerup", onUp);
      });
      markersEl.appendChild(marker);
    });
    updateCurrentMarkerHighlight(activeCommittedIndex());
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
    const activeIdx = activeCommittedIndex();
    lastActiveIdx = activeIdx;

    const rows = committed.map((l, i) => {
      const selectedCls = i === selectedIdx ? " is-selected-row" : "";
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
        const idx = Number(el.dataset.committedIdx);
        if (idx === activeCommittedIndex()) startEditingLine(idx);
        else void selectRow(idx);
      });
    });

    const centerIdx = activeIdx >= 0 ? activeIdx : committed.length > 0 ? 0 : rows.length - 1;
    const activeRow = lyricsTrackEl.children[centerIdx] as HTMLElement | undefined;
    const centerOffset = activeRow
      ? activeRow.offsetTop + activeRow.offsetHeight / 2 - lyricsViewportEl.clientHeight / 2
      : 0;
    lyricsTrackEl.style.transform = `translateY(${-centerOffset}px)`;
  }

  function escapeHtml(s: string): string {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  async function selectRow(idx: number) {
    selectedIdx = idx;
    const line = committed[idx];
    if (!line) return;
    currentPosSecs = line.startMs / 1000;
    updatePlayhead();
    renderLyrics();
    await ensurePreviewLoaded();
    await api.seekTo(currentPosSecs);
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
  }
  const undoStack: SyncSnapshot[] = [];
  const MAX_UNDO_STEPS = 50;
  function pushUndoSnapshot() {
    undoStack.push({
      committed: committed.map((l) => ({ ...l })),
      pendingChunks: pendingChunks.map((c) => [...c]),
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
    selectedIdx = null;
    splitAt = null;
    editingIdx = null;
    renderLyrics();
    renderMarkers();
  }

  function deleteRow(idx: number) {
    const line = committed[idx];
    if (!line) return;
    pushUndoSnapshot();
    committed.splice(idx, 1);
    // El texto de un renglón borrado (no de un instrumental, que no tiene
    // texto) vuelve al principio de lo pendiente — así no se pierde, queda
    // ahí para volver a marcarlo cuando corresponda.
    if (line.text !== "") pendingChunks.unshift(line.text.split(/\s+/));
    selectedIdx = null;
    renderLyrics();
    renderMarkers();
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

  // Punto (pedido del usuario): "al hacer clic en una línea, permite
  // también editarla para cambiarle el texto" — doble clic (ver el
  // wiring en renderLyrics) reemplaza el renglón por un <input> in-place;
  // Enter parte la línea en dos (ver splitLine más abajo), Supr/Backspace
  // con la caja vacía borra el renglón entero (ver más abajo), perder el
  // foco guarda, Escape cancela sin tocar nada. Punto (pedido del
  // usuario): "no puedo abrir los renglones vacíos (instrumentales) para
  // añadirles texto" — antes esto se negaba a editar un tramo instrumental
  // (texto vacío) a propósito; ahora se puede, así se puede escribir texto
  // y convertirlo en un renglón normal.
  function startEditingLine(idx: number) {
    const line = committed[idx];
    if (!line) return;
    const rowEl = lyricsTrackEl.querySelector<HTMLElement>(`[data-committed-idx="${idx}"]`);
    if (!rowEl) return;
    editingIdx = idx;
    // Bug real (reporte del usuario): "al seleccionar un renglón, este
    // termina con 2 cuadros de selección" — `rowEl` conserva la clase
    // `is-selected-row` (el contorno punteado) del último renderLyrics(),
    // y el <input> de acá abajo trae SU PROPIO borde sólido — quedaban los
    // dos superpuestos. Con edición activa, el borde del input ya alcanza
    // como indicador; el punteado de selección sobra.
    rowEl.classList.remove("is-selected-row");
    rowEl.innerHTML = "";
    const input = document.createElement("input");
    input.type = "text";
    input.className = "lyrics-sync__line-edit";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.value = line.text;
    rowEl.appendChild(input);
    input.focus();
    input.select();

    let finished = false;
    function finish(save: boolean) {
      if (finished) return; // blur dispara DESPUÉS de Enter/Escape si esos ya sacaron el foco — no terminar dos veces
      finished = true;
      if (save) {
        const val = input.value.trim();
        if (val && val !== line!.text) {
          pushUndoSnapshot();
          line!.text = val;
        }
      }
      editingIdx = null;
      renderLyrics();
    }

    // Punto (pedido del usuario): "poder dar enter al final o en algún
    // punto de la línea para crear una nueva línea, ajustando las demás,
    // creando la línea vacía (si fue al final) o con el texto que tenía
    // adelante (si fue en algún punto antes)" — parte el texto en la
    // posición del cursor: lo de antes se queda en ESTE renglón, lo de
    // después pasa a un renglón NUEVO recién insertado justo debajo (el
    // resto del arreglo se corre solo al usar `splice`). El nuevo renglón
    // queda editándose de una, con el cursor al principio — así, escribir y
    // apretar Enter repetidas veces parte varias líneas seguidas, como en
    // un editor de texto común.
    function splitLine() {
      finished = true; // evita que el blur de más abajo (al mover el foco al renglón nuevo) vuelva a "terminar" esto
      pushUndoSnapshot();
      const caret = input.selectionStart ?? input.value.length;
      const before = input.value.slice(0, caret).trim();
      const after = input.value.slice(caret).trim();
      line!.text = before;

      // Sin marcador más adelante (es la última línea ya marcada) no se inventa uno: lo que
      // quedó después del cursor pasa a ser texto pendiente, para marcarlo cuando suene. Con
      // un marcador adelante, el nuevo va justo en la mitad entre ambos.
      if (!committed[idx + 1]) {
        if (after) pendingChunks.unshift(after.split(/\s+/));
        editingIdx = null;
        renderLyrics();
        renderMarkers();
        if (!after && pendingChunks.length === 0) startAddingPending();
        return;
      }
      const nextMs = committed[idx + 1].startMs;
      const gapMs = Math.max(2, nextMs - line!.startMs);
      const newMs = Math.min(nextMs - 1, line!.startMs + Math.round(gapMs / 2));
      committed.splice(idx + 1, 0, { text: after, startMs: Math.max(line!.startMs + 1, newMs) });

      editingIdx = null;
      renderLyrics();
      renderMarkers();
      startEditingLine(idx + 1);
      // El nuevo renglón arranca con el cursor al principio (ahí es donde
      // se cortó) — `startEditingLine` de por sí selecciona todo el texto,
      // que acá no corresponde.
      const newInput = lyricsTrackEl.querySelector<HTMLInputElement>(`[data-committed-idx="${idx + 1}"] input`);
      newInput?.setSelectionRange(0, 0);
    }

    // stopPropagation: mientras se edita, ninguna tecla de acción (Z/X/
    // Espacio/flechas/etc.) debe dispararse — ver también el guard de
    // `editingIdx` al principio de keyHandler, esto es la primera línea
    // de defensa (más directa, no depende de que keyHandler se escriba
    // bien para siempre).
    // Punto (pedido del usuario): "no puedo... eliminarlos (haciendo delete
    // o suprimir cuando no hay ningún texto)" — mismo criterio que la
    // "vista simple" de Editar canción (track-context-menu.ts): Supr o
    // Backspace con la caja vacía borra el renglón ENTERO (marcador
    // incluido), no solo deja de escribir.
    function deleteWhileEditing() {
      finished = true;
      pushUndoSnapshot();
      committed.splice(idx, 1);
      selectedIdx = null;
      editingIdx = null;
      renderLyrics();
      renderMarkers();
    }
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        splitLine();
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      } else if ((e.key === "Delete" || e.key === "Backspace") && input.value === "") {
        e.preventDefault();
        deleteWhileEditing();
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
  async function doSeek(deltaSecs: number) {
    selectedIdx = null;
    await ensurePreviewLoaded();
    const target = Math.max(0, Math.min(duration, currentPosSecs + deltaSecs));
    await api.seekTo(target);
    currentPosSecs = target;
    updatePlayhead();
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
    await ensurePreviewLoaded();
    paused = !paused;
    await api.setPaused(paused);
    pauseBtn.innerHTML = icon(paused ? "play" : "pause", 18) + `<span class="lyrics-sync__btn-key" data-key-for="pause"></span>`;
    renderKeyLabels();
    updatePlayingClass();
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

  async function commitLine() {
    const chunk = pendingChunks[0];
    if (!chunk) return;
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
    selectedIdx = null;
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

  function keyHandler(e: KeyboardEvent) {
    // El popover de "cambiar teclas" le gana a todo mientras esté abierto —
    // no solo en modo "capturando tecla" (is-capturing). Bug real: con el
    // popover simplemente abierto (el usuario editando el campo numérico de
    // segundos, sin estar todavía en modo captura) este guard antes NO
    // aplicaba, así que Escape cerraba el editor ENTERO en vez de nomás el
    // popover/el campo — ver openRebindCapture y rebindBtn más abajo, donde
    // se saca/pone la clase "hidden".
    if (!rebindPopover.classList.contains("hidden")) return;
    // El <input> de edición de texto (ver startEditingLine) maneja su
    // propio Enter/Escape y corta la propagación — este chequeo es la
    // segunda línea de defensa: mientras se edita, NADA de acá abajo debe
    // dispararse (si no, escribir "z"/"x"/espacio marcaría cosas o
    // pausaría, y Escape cerraría el editor entero en vez de cancelar
    // solo el texto).
    if (editingIdx !== null) return;
    // Punto (pedido del usuario): "quiero poder usar ctrl+z para cancelar
    // las últimas acciones... sin que active un nuevo renglón" — bug real:
    // "z" (sin más) es la tecla configurada por defecto para una de las 5
    // acciones (línea/instrumental/etc., ver getLyricsSyncKeys) — sin este
    // chequeo ANTES del `findSyncAction` de más abajo, Ctrl+Z terminaba
    // marcando un renglón nuevo de paso, además de (o en vez de) deshacer.
    // Se resuelve ANTES de llegar a esa lógica, sin importar qué tecla
    // esté configurada para qué acción.
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
      return;
    }
    if (e.key === "Escape") {
      requestClose();
      return;
    }
    // Punto (pedido del usuario): Del/Supr borra un marcador — el que se
    // haya seleccionado con un clic si hay uno, si no el que esté activo
    // según la posición de reproducción ("el marcador en el que estoy").
    // Bug real (reporte del usuario): antes exigía SIEMPRE haber hecho clic
    // primero (sin eso nunca borraba nada) y además el guardia de "no
    // tocar si hay un campo de texto enfocado" bloqueaba de más — el
    // slider de alto de onda es un <input> y quedarse con el foco ahí
    // (después de arrastrarlo) alcanzaba para que Del dejara de funcionar
    // en cualquier lado.
    if (e.key === "Delete" || e.key === "Del") {
      const isTextInput = document.activeElement instanceof HTMLInputElement && document.activeElement.type !== "range";
      if (!isTextInput) {
        const idx = selectedIdx ?? activeCommittedIndex();
        if (idx >= 0) {
          e.preventDefault();
          deleteRow(idx);
        }
      }
      return;
    }
    const action = findSyncAction(e, getLyricsSyncKeys());
    if (!action) return;
    e.preventDefault();
    ACTIONS[action]();
  }
  window.addEventListener("keydown", keyHandler);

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
    btn.textContent = "Apretá una tecla...";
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
  // X) a mitad de "Apretá una tecla...", el listener quedaba colgado en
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
      currentPosSecs = await api.getPositionSecs();
      updatePlayhead();
      if (currentPosSecs >= duration - 0.05) {
        paused = true;
        await api.setPaused(true);
        pauseBtn.innerHTML = icon("play", 18) + `<span class="lyrics-sync__btn-key" data-key-for="pause"></span>`;
        renderKeyLabels();
        updatePlayingClass();
      }
    } catch {
      /* sin reproducción activa todavía */
    }
  }, 100);

  // ── Cierre / guardado ──────────────────────────────────────────────
  async function restorePreviousPlayback() {
    window.clearInterval(poll);
    window.removeEventListener("keydown", keyHandler);
    window.removeEventListener("resize", drawWave);
    cancelRebindCapture(); // por si se cierra el editor a mitad de "Apretá una tecla..."
    melodyDots.stop();
    if (previewLoading) await previewLoading;
    if (!previewLoaded) return;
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

  let closing = false;
  async function closeEditor(save: boolean) {
    // Doble clic en "Guardar y volver" (o Escape + clic) no debe correr el
    // cierre dos veces.
    if (closing) return;
    closing = true;
    await restorePreviousPlayback();
    overlay.remove();
    previouslyFocusedEl?.focus();
    if (save) onDone(resultText());
    else onCancel();
  }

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
