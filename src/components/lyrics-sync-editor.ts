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

  const initial = parseInitialText(initialText);
  const committed: CommittedLine[] = initial.committed.map((l) => ({ ...l }));
  const pendingChunks: string[][] = initial.pendingChunks.map((c) => [...c]);
  let splitAt: number | null = null; // índice de palabra (inclusive) elegido a mano en el trozo actual
  let selectedIdx: number | null = null; // renglón/instrumental ya marcado, seleccionado con un clic (punto 3)
  let lastActiveIdx: number | null = null; // último índice "activo" calculado — evita re-renderizar la letra en cada tick si no cambió
  let zoom = 1; // punto (pedido del usuario): zoom con la rueda del mouse sobre la onda
  let waveAmpScale = 1; // punto (pedido del usuario): "aumentar/disminuir el tamaño de la onda"

  const overlay = document.createElement("div");
  overlay.className = "lyrics-sync";
  overlay.innerHTML = `
    <div class="lyrics-sync__header">
      <div class="lyrics-sync__title" data-tauri-drag-region>
        <div class="lyrics-sync__title-main">${track.title ?? "Sin título"}</div>
        <div class="lyrics-sync__title-sub">${track.artist ?? ""}</div>
      </div>
      <div class="lyrics-sync__header-spacer" data-tauri-drag-region></div>
      <button type="button" class="lyrics-sync__close" id="lsync-close" title="Cerrar sin perder lo marcado">${icon("x", 18)}</button>
    </div>

    <div class="lyrics-sync__body">
      <div class="lyrics-sync__lyrics" id="lsync-lyrics">
        <div class="lyrics-sync__lyrics-track" id="lsync-lyrics-track"></div>
      </div>
    </div>

    <div class="lyrics-sync__wave-toolbar">
      <span class="lyrics-sync__wave-hint">Rueda del mouse sobre la onda: zoom · botón central: arrastrar</span>
      <div class="lyrics-sync__wave-controls">
        <button type="button" class="lyrics-sync__wave-type-btn" id="lsync-wave-contrast" title="Realzar detalle: reescala solo lo que se ve en pantalla, para diferenciar tramos donde la canción suena toda 'pegada' al tope">${icon("contrast", 14)}</button>
        <button type="button" class="lyrics-sync__wave-type-btn" id="lsync-wave-type" title="Cambiar tipo de onda">${icon("audioWaveform", 14)}</button>
        <label class="lyrics-sync__wave-scale" title="Alto de la onda">
          ${icon("activity", 13)}
          <input type="range" id="lsync-wave-scale" min="0.3" max="3" step="0.1" value="1" />
        </label>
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
  const waveTypeBtn = overlay.querySelector<HTMLButtonElement>("#lsync-wave-type")!;
  const waveContrastBtn = overlay.querySelector<HTMLButtonElement>("#lsync-wave-contrast")!;
  const playheadEl = overlay.querySelector<HTMLDivElement>("#lsync-playhead")!;
  const markersEl = overlay.querySelector<HTMLDivElement>("#lsync-markers")!;
  const timeEl = overlay.querySelector<HTMLSpanElement>("#lsync-time")!;
  const pauseBtn = overlay.querySelector<HTMLButtonElement>('[data-action="pause"]')!;
  const rebindBtn = overlay.querySelector<HTMLButtonElement>("#lsync-rebind")!;
  const rebindPopover = overlay.querySelector<HTMLDivElement>("#lsync-rebind-popover")!;
  const resetBtn = overlay.querySelector<HTMLButtonElement>("#lsync-reset")!;
  const ctx = canvas.getContext("2d")!;

  const duration = track.duration_secs > 0 ? track.duration_secs : 1;
  let peaks: number[] = new Array(300).fill(0.15);
  let currentPosSecs = 0;
  let paused = true;
  // Punto (pedido del usuario): "la onda no es tan descriptiva a veces... ¿puedes
  // añadir un tipo de onda alternativa?" — mismos picos de siempre, pero
  // dibujados como un contorno continuo (relleno tipo "montaña") en vez de
  // barras sueltas — más fácil de leer la forma general de una frase en
  // canciones donde las barras quedan muy parejas entre sí. Al usuario le
  // gustó más que el de barras, así que arranca como predeterminado. No
  // persiste entre canciones a propósito, igual que el alto de la onda
  // (control de sesión, no una preferencia general).
  let waveMode: "bars" | "line" = "line";
  // Punto (pedido del usuario, aclaración): con esto de arriba no alcanzaba
  // para el problema real que había pedido — canciones masterizadas tan
  // "al tope" que la onda entera se ve como un bloque parejo sin poder
  // diferenciar nada adentro, ni con más zoom ni con el alto reescalado
  // (todos los picos siguen estando pegados entre 0.9 y 1.0 más o menos
  // por igual). "Realzar detalle" reescala SOLO lo que entra en pantalla
  // en este momento contra su propio mínimo/máximo local (en vez del
  // máximo de toda la canción, que ya usa el backend) — ver
  // effectivePeaks() más abajo.
  let contrastBoost = false;

  // ── Vista previa aislada (mismo criterio que Cortar canción / el
  // sincronizador chico anterior): reproduce de verdad con el motor de
  // audio, sin tocar el store global, y devuelve todo tal cual al salir. ──
  const previousState = store.get();
  const previousTrack = previousState.currentTrack;
  const previousWasPlaying = previousState.isPlaying;
  const previousPosition = getInterpolatedPositionSecs();
  let previewLoaded = false;

  async function ensurePreviewLoaded() {
    if (previewLoaded) return;
    await api.playTrack(track.path, previousState.volume, true);
    previewLoaded = true;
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
    if (!contrastBoost) return peaks;
    const total = canvas.clientWidth || 1;
    const barCount = peaks.length;
    if (barCount === 0) return peaks;
    const startIdx = Math.max(0, Math.floor((waveOuter.scrollLeft / total) * barCount));
    const endIdx = Math.min(barCount, Math.ceil(((waveOuter.scrollLeft + waveOuter.clientWidth) / total) * barCount) + 1);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = startIdx; i < endIdx; i++) {
      if (peaks[i] < lo) lo = peaks[i];
      if (peaks[i] > hi) hi = peaks[i];
    }
    // Rango vacío (silencio real): no hay nada que estirar ahí.
    if (!isFinite(lo) || !isFinite(hi) || hi - lo < 0.004) return peaks;
    const GAMMA = 0.5; // raíz cuadrada — empuja fuerte hacia arriba lo bajo/medio
    return peaks.map((p) => Math.pow(Math.max(0, Math.min(1, (p - lo) / (hi - lo))), GAMMA));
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
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const playedColor = getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim() || "#e8a33d";
    const unplayedColor = getComputedStyle(document.documentElement).getPropertyValue("--color-text-secondary").trim() || "#888";
    const displayPeaks = effectivePeaks();
    if (waveMode === "line") drawWaveLine(w, h, playedColor, unplayedColor, displayPeaks);
    else drawWaveBars(w, h, playedColor, unplayedColor, displayPeaks);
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

  waveScaleInput.addEventListener("input", () => {
    waveAmpScale = Number(waveScaleInput.value);
    drawWave();
  });

  function renderWaveTypeBtn() {
    waveTypeBtn.innerHTML = icon(waveMode === "line" ? "audioWaveform" : "barChart2", 14);
    waveTypeBtn.title = waveMode === "line" ? "Onda de contorno (clic para ver barras)" : "Onda de barras (clic para ver contorno)";
  }
  renderWaveTypeBtn();
  waveTypeBtn.addEventListener("click", () => {
    waveMode = waveMode === "bars" ? "line" : "bars";
    renderWaveTypeBtn();
    drawWave();
  });

  waveContrastBtn.classList.toggle("is-active", contrastBoost);
  waveContrastBtn.addEventListener("click", () => {
    contrastBoost = !contrastBoost;
    waveContrastBtn.classList.toggle("is-active", contrastBoost);
    drawWave();
  });
  // El contraste local depende de qué esté visible ahora mismo — hace
  // falta recalcularlo al recorrer la onda (scrollbar nativa o arrastre
  // con el botón central), no solo al hacer zoom.
  waveOuter.addEventListener("scroll", () => {
    if (contrastBoost) drawWave();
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
      // cae adentro de esos límites.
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
    updatePlayhead();
    renderMarkers();
  }
  waveOuter.addEventListener(
    "wheel",
    (e) => {
      if (e.shiftKey) return; // paneo horizontal nativo
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      applyZoom(zoom * factor, e.clientX);
    },
    { passive: false }
  );

  function xForMs(ms: number): number {
    return Math.max(0, Math.min(1, ms / 1000 / duration)) * waveContent.clientWidth;
  }

  function updatePlayhead() {
    playheadEl.style.left = `${xForMs(currentPosSecs * 1000)}px`;
    timeEl.textContent = `${formatClock(currentPosSecs)} / ${formatClock(duration)}`;
    drawWave();
    const activeIdx = activeCommittedIndex();
    // Reconstruir la letra entera en cada tick de reproducción (cada
    // 100ms) sería tirar trabajo — solo hace falta cuando la línea activa
    // cambió de verdad (se cruzó un marcador), no en cada avance chico de
    // la posición.
    if (activeIdx !== lastActiveIdx) renderLyrics();
    updateCurrentMarkerHighlight(activeIdx);
  }

  // Punto (pedido del usuario): poder mover la posición de reproducción
  // con el mouse, no solo con "retroceder/avanzar" de a saltos fijos —
  // clic (o clic sostenido y arrastrar) en cualquier punto de la onda
  // salta ahí. `closest(".lyrics-sync__marker")` evita pisarle el gesto al
  // arrastre de un marcador — esos ya cortan la propagación en su propio
  // handler, esto es nomás una red extra por si el pointerdown empieza
  // justo en el borde de uno.
  async function seekFromClientX(clientX: number) {
    const rect = waveContent.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const target = pct * duration;
    selectedIdx = null;
    currentPosSecs = target;
    updatePlayhead();
    await ensurePreviewLoaded();
    await api.seekTo(target);
  }
  // Punto (pedido del usuario): "permite también arrastrarse por la onda
  // cuando está en zoom dejando hundida la rueda del ratón" — botón central
  // (button === 1) arrastra el recorrido horizontal en vez de seekear;
  // clic izquierdo (button === 0) sigue seekeando como siempre.
  waveContent.addEventListener("pointerdown", (e) => {
    if (e.button === 1) {
      e.preventDefault();
      const startX = e.clientX;
      const startScrollLeft = waveOuter.scrollLeft;
      waveContent.setPointerCapture(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        waveOuter.scrollLeft = startScrollLeft - (ev.clientX - startX);
      };
      const onUp = () => {
        waveContent.removeEventListener("pointermove", onMove);
        waveContent.removeEventListener("pointerup", onUp);
      };
      waveContent.addEventListener("pointermove", onMove);
      waveContent.addEventListener("pointerup", onUp);
      return;
    }
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".lyrics-sync__marker")) return;
    void seekFromClientX(e.clientX);
    const onMove = (ev: PointerEvent) => void seekFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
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
  function renderMarkers() {
    markersEl.innerHTML = "";
    committed.forEach((line, i) => {
      const marker = document.createElement("div");
      marker.className = `lyrics-sync__marker${line.text === "" ? " lyrics-sync__marker--melodic" : ""}`;
      marker.dataset.order = String(i + 1);
      marker.style.left = `${xForMs(line.startMs)}px`;
      marker.title = `${i + 1}. ${line.text || "Tramo instrumental"}`;
      // Punto (pedido del usuario): "poder hacer clic en el círculo de
      // determinada marca para que me lleve a ese punto y poder hacer
      // supr/del para borrarla" — mismo pointerdown que ya arrastra el
      // marcador, pero si el mouse casi no se movió entre el down y el up
      // se toma como un clic simple (seleccionar + saltar ahí, ver
      // selectRow) en vez de una corrección de posición.
      marker.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        marker.setPointerCapture(e.pointerId);
        const downX = e.clientX;
        let moved = false;
        const onMove = (ev: PointerEvent) => {
          if (Math.abs(ev.clientX - downX) > 3) moved = true;
          const rect = waveContent.getBoundingClientRect();
          const pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
          const newMs = pct * duration * 1000;
          const floorMs = i > 0 ? committed[i - 1].startMs + 10 : 0;
          const ceilMs = i < committed.length - 1 ? committed[i + 1].startMs - 10 : duration * 1000;
          committed[i].startMs = Math.max(floorMs, Math.min(ceilMs, newMs));
          marker.style.left = `${xForMs(committed[i].startMs)}px`;
          renderLyrics();
        };
        const onUp = () => {
          marker.removeEventListener("pointermove", onMove);
          marker.removeEventListener("pointerup", onUp);
          if (!moved) void selectRow(i);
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
      rows.push(`<div class="lyrics-sync__line lyrics-sync__line--pending lyrics-sync__pending-empty">No queda letra pendiente</div>`);
    } else {
      const cut = splitAt ?? chunk.length - 1;
      const wordsHtml = chunk
        .map(
          (word, i) =>
            `<span class="lyrics-sync__word${i <= cut && splitAt !== null ? " is-selected" : ""}" data-word-idx="${i}">${escapeHtml(word)}</span>`
        )
        .join(" ");
      rows.push(`<div class="lyrics-sync__line lyrics-sync__line--pending">${wordsHtml}</div>`);
    }

    lyricsTrackEl.innerHTML = rows.join("");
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
    // clic selecciona Y salta la posición de reproducción ahí mismo.
    lyricsTrackEl.querySelectorAll<HTMLElement>("[data-committed-idx]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        void selectRow(Number(el.dataset.committedIdx));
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

  function deleteRow(idx: number) {
    const line = committed[idx];
    if (!line) return;
    committed.splice(idx, 1);
    // El texto de un renglón borrado (no de un instrumental, que no tiene
    // texto) vuelve al principio de lo pendiente — así no se pierde, queda
    // ahí para volver a marcarlo cuando corresponda.
    if (line.text !== "") pendingChunks.unshift(line.text.split(/\s+/));
    selectedIdx = null;
    renderLyrics();
    renderMarkers();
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

  function commitLine() {
    const chunk = pendingChunks[0];
    if (!chunk) return;
    const cut = (splitAt ?? chunk.length - 1) + 1;
    const text = chunk.slice(0, cut).join(" ");
    const rest = chunk.slice(cut);
    insertCommitted({ text, startMs: currentPosSecs * 1000 });
    if (rest.length > 0) pendingChunks[0] = rest;
    else pendingChunks.shift();
    splitAt = null;
    renderLyrics();
    renderMarkers();
  }

  function commitMelodic() {
    insertCommitted({ text: "", startMs: currentPosSecs * 1000 });
    renderLyrics();
    renderMarkers();
  }

  const ACTIONS: Record<LyricsSyncActionId, () => void> = {
    back: () => void doSeek(-getLyricsSyncSeekNudgeSecs()),
    forward: () => void doSeek(getLyricsSyncSeekNudgeSecs()),
    line: commitLine,
    melodic: commitMelodic,
    pause: () => void togglePause(),
  };

  overlay.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => ACTIONS[btn.dataset.action as LyricsSyncActionId]());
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
    // Rebind mode le gana a todo — ver openRebindCapture más abajo.
    if (rebindPopover.classList.contains("is-capturing")) return;
    if (e.key === "Escape") {
      void closeEditor(false);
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
      window.removeEventListener("keydown", onKey, true);
      rebindPopover.classList.remove("is-capturing");
      renderRebindPopover();
      renderKeyLabels();
    };
    window.addEventListener("keydown", onKey, true);
    void btn; // conserva referencia — el texto se restaura al re-renderizar el popover
    void original;
  }

  rebindBtn.addEventListener("click", () => {
    rebindPopover.classList.toggle("hidden");
    if (!rebindPopover.classList.contains("hidden")) renderRebindPopover();
  });

  // ── Reloj en vivo mientras suena ──────────────────────────────────
  const poll = window.setInterval(async () => {
    if (!previewLoaded || paused) return;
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
    melodyDots.stop();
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

  async function closeEditor(save: boolean) {
    await restorePreviousPlayback();
    overlay.remove();
    if (save) onDone(resultText());
    else onCancel();
  }

  overlay.querySelector("#lsync-close")!.addEventListener("click", () => void closeEditor(false));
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
}
