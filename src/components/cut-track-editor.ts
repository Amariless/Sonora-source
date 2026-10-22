// Punto (pedido del usuario): "mejora el sistema para cortar, hazlo mas
// avanzado como con el de la letra sincronizada (poder hacer zoom,
// arrastrar el punto actual o hacer clic, una caja mas grande, etc)" —
// reemplaza al diálogo chico de "Cortar canción" (que vivía adentro de
// track-context-menu.ts, onda fija sin zoom, picos fijos en 200) por un
// modo de pantalla completa dedicado, con el mismo motor de onda
// (zoom con la rueda, arrastre con el botón central, más resolución de
// picos) que ya construimos para lyrics-sync-editor.ts — pero con DOS
// manijas (inicio/fin del corte) en vez de N marcadores, y clic/arrastre
// en cualquier punto de la onda mueve el cabezal de reproducción, no
// agrega nada.
import { api, type TrackRow } from "../lib/invoke";
import { store, getInterpolatedPositionSecs, setKnownPosition } from "../lib/store";
import { icon } from "../lib/icons";
import { getCutSaveAsCopy, setCutSaveAsCopy } from "../lib/cut-save-mode";

function formatClock(secs: number): string {
  if (!isFinite(secs) || secs < 0) secs = 0;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  const cs = Math.floor((secs - Math.floor(secs)) * 10);
  return `${m}:${String(s).padStart(2, "0")}.${cs}`;
}
function formatClockShort(secs: number): string {
  if (!isFinite(secs) || secs < 0) secs = 0;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// Punto (hallazgo de auditoría): título/artista se insertaban sin escapar
// en el encabezado — mismo problema y misma solución que en
// lyrics-sync-editor.ts (duplicada acá, este archivo no importa de ese).
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Punto (pedido del usuario, hallazgo de auditoría): avance/retroceso fino
// como en lyrics-sync-editor.ts — acá, a diferencia de ese editor, no hay
// teclas configurables ni escalado por zoom, un paso fijo simple alcanza
// (el editor de corte no necesita tanta precisión palabra por palabra).
const SEEK_NUDGE_SECS = 3;

export function openCutTrackEditor(track: TrackRow, onCut?: () => void) {
  // Punto (hallazgo de auditoría): ninguno de los dos editores devolvía el
  // foco a lo que lo tenía antes de abrir — ver el mismo patrón en
  // lyrics-sync-editor.ts.
  const previouslyFocusedEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  // Bug real (hallazgo de auditoría): una canción con duration_secs <= 0
  // (o NaN — metadata rota/pista sin escanear bien) se trataba en silencio
  // como si durara 1 segundo, así que el rango de corte por defecto
  // quedaba 0-1s sin avisar nada. Ahora se avisa y se deshabilita
  // "Guardar corte" en vez de dejar guardar un corte que no tiene sentido.
  const durationUnknown = !isFinite(track.duration_secs) || track.duration_secs <= 0;

  const overlay = document.createElement("div");
  overlay.className = "cut-editor";
  overlay.innerHTML = `
    <div class="cut-editor__header">
      <div class="cut-editor__title" data-tauri-drag-region>
        <div class="cut-editor__title-main">${escapeHtml(track.title ?? "Sin título")}</div>
        <div class="cut-editor__title-sub">${escapeHtml(track.artist ?? "")}</div>
      </div>
      <div class="cut-editor__header-spacer" data-tauri-drag-region></div>
      <button type="button" class="cut-editor__close" id="ce-close" title="Salir sin guardar">${icon("x", 18)}</button>
    </div>

    <div class="cut-editor__body">
      ${durationUnknown ? `<div class="cut-editor__duration-warning">${icon("triangle", 15)} Duración desconocida — no se puede cortar esta pista con precisión. "Guardar corte" está deshabilitado.</div>` : ""}
      <div class="cut-editor__range-readout mono" id="ce-range-readout">0:00 — 0:00 · 0:00</div>
    </div>

    <div class="cut-editor__wave-toolbar">
      <span class="cut-editor__wave-hint">Rueda del mouse sobre la onda: zoom · botón central: arrastrar · clic: mover la posición</span>
      <div class="cut-editor__wave-controls">
        <button type="button" class="cut-editor__wave-type-btn" id="ce-wave-source" title="Pico (por defecto) vs. energía (RMS): útil cuando la onda se ve toda 'cuadrada'">${icon("zap", 14)}</button>
        <button type="button" class="cut-editor__wave-type-btn" id="ce-wave-contrast" title="Realzar detalle: reescala solo lo que se ve en pantalla">${icon("contrast", 14)}</button>
        <button type="button" class="cut-editor__wave-type-btn" id="ce-wave-type" title="Cambiar tipo de onda">${icon("audioWaveform", 14)}</button>
        <label class="cut-editor__wave-scale" title="Alto de la onda">
          ${icon("activity", 13)}
          <input type="range" id="ce-wave-scale" min="0.3" max="3" step="0.1" value="1" />
        </label>
      </div>
    </div>
    <div class="cut-editor__waveform-outer" id="ce-wave-outer">
      <div class="cut-editor__waveform-wrap" id="ce-wave-wrap">
        <div class="cut-editor__shade cut-editor__shade--left" id="ce-shade-left"></div>
        <div class="cut-editor__shade cut-editor__shade--right" id="ce-shade-right"></div>
        <div class="cut-editor__waveform-surface">
          <canvas class="cut-editor__waveform" id="ce-canvas"></canvas>
        </div>
        <div class="cut-editor__playhead" id="ce-playhead"></div>
        <div class="cut-editor__handle cut-editor__handle--start" id="ce-handle-start" title="Inicio del corte"></div>
        <div class="cut-editor__handle cut-editor__handle--end" id="ce-handle-end" title="Fin del corte"></div>
      </div>
    </div>

    <div class="cut-editor__transport">
      <span class="mono cut-editor__time" id="ce-time">0:00 / ${formatClockShort(track.duration_secs)}</span>
      <div class="cut-editor__buttons">
        <button type="button" class="cut-editor__btn" id="ce-goto-start" title="Ir al inicio del corte">${icon("chevronLeft", 15)} Inicio</button>
        <button type="button" class="cut-editor__btn" id="ce-back" title="Retroceder ${SEEK_NUDGE_SECS}s">${icon("skipBack", 16)}</button>
        <button type="button" class="cut-editor__btn" id="ce-play" title="Reproducir/Pausar (Espacio)">${icon("play", 16)}</button>
        <button type="button" class="cut-editor__btn" id="ce-forward" title="Avanzar ${SEEK_NUDGE_SECS}s">${icon("skipForward", 16)}</button>
        <button type="button" class="cut-editor__btn" id="ce-goto-end" title="Ir a 5s antes del fin del corte">Fin ${icon("chevronRight", 15)}</button>
        <button type="button" class="cut-editor__btn" id="ce-mark-start" title="Poner el inicio del corte en la posición actual">${icon("pin", 14)} Marcar inicio acá</button>
        <button type="button" class="cut-editor__btn" id="ce-mark-end" title="Poner el fin del corte en la posición actual">${icon("pin", 14)} Marcar fin acá</button>
      </div>
      <label class="cut-editor__save-mode" id="ce-save-mode-label" title="Por defecto el corte reemplaza al archivo original (mismos metadatos, mismo nombre). Marcá esto para dejar el original intacto y guardar el corte aparte.">
        <input type="checkbox" id="ce-save-as-copy" />
        Guardar como copia (no reemplazar el original)
      </label>
      <div class="cut-editor__buttons">
        <button type="button" class="btn-secondary" id="ce-cancel">Salir sin guardar</button>
        <button type="button" class="cut-editor__btn cut-editor__btn--accent" id="ce-save">${icon("scissors", 15)} Guardar corte</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const waveOuter = overlay.querySelector<HTMLDivElement>("#ce-wave-outer")!;
  const waveWrap = overlay.querySelector<HTMLDivElement>("#ce-wave-wrap")!;
  const canvas = overlay.querySelector<HTMLCanvasElement>("#ce-canvas")!;
  const ctx = canvas.getContext("2d")!;
  const shadeLeft = overlay.querySelector<HTMLDivElement>("#ce-shade-left")!;
  const shadeRight = overlay.querySelector<HTMLDivElement>("#ce-shade-right")!;
  const playheadEl = overlay.querySelector<HTMLDivElement>("#ce-playhead")!;
  const handleStart = overlay.querySelector<HTMLDivElement>("#ce-handle-start")!;
  const handleEnd = overlay.querySelector<HTMLDivElement>("#ce-handle-end")!;
  const waveScaleInput = overlay.querySelector<HTMLInputElement>("#ce-wave-scale")!;
  const waveTypeBtn = overlay.querySelector<HTMLButtonElement>("#ce-wave-type")!;
  const waveContrastBtn = overlay.querySelector<HTMLButtonElement>("#ce-wave-contrast")!;
  const waveSourceBtn = overlay.querySelector<HTMLButtonElement>("#ce-wave-source")!;
  const rangeReadout = overlay.querySelector<HTMLDivElement>("#ce-range-readout")!;
  const timeEl = overlay.querySelector<HTMLSpanElement>("#ce-time")!;
  const playBtn = overlay.querySelector<HTMLButtonElement>("#ce-play")!;
  const cancelBtn = overlay.querySelector<HTMLButtonElement>("#ce-cancel")!;
  const saveBtn = overlay.querySelector<HTMLButtonElement>("#ce-save")!;
  const saveAsCopyCheckbox = overlay.querySelector<HTMLInputElement>("#ce-save-as-copy")!;
  saveAsCopyCheckbox.checked = getCutSaveAsCopy();
  saveAsCopyCheckbox.addEventListener("change", () => setCutSaveAsCopy(saveAsCopyCheckbox.checked));

  if (durationUnknown) {
    saveBtn.disabled = true;
    saveBtn.title = "Duración desconocida — no se puede guardar el corte";
  }

  const duration = track.duration_secs > 0 ? track.duration_secs : 1;
  const WAVE_RESOLUTION = 2000; // ver el mismo comentario en lyrics-sync-editor.ts
  let peaks: number[] = new Array(WAVE_RESOLUTION).fill(0.15);
  let rms: number[] = new Array(WAVE_RESOLUTION).fill(0.15);
  let waveSource: "peak" | "rms" = "peak";
  function activeSeries(): number[] {
    return waveSource === "rms" ? rms : peaks;
  }

  let startSecs = 0;
  let endSecs = duration;
  const MIN_GAP_SECS = 0.2;
  let currentPosSecs = 0;
  let paused = true;
  // Bug real (hallazgo de auditoría): mismo problema y misma solución que
  // en lyrics-sync-editor.ts — el sondeo de posición cada 100ms pisaba
  // `currentPosSecs` mientras el usuario tenía el mouse agarrado
  // arrastrando por la onda, así que el cabezal "tironeaba" hacia atrás.
  let isScrubbing = false;
  let zoom = 1;
  let waveAmpScale = 1;
  let waveMode: "bars" | "line" = "line";
  let contrastBoost = false;

  // ── Vista previa aislada — mismo criterio que lyrics-sync-editor.ts:
  // reproduce de verdad, sin tocar el store global, y devuelve todo tal
  // cual al salir. ──
  const previousState = store.get();
  const previousTrack = previousState.currentTrack;
  const previousPosition = getInterpolatedPositionSecs();
  let previewLoaded = false;
  // Punto (guardar corte en modo "sobrescribir"): si la canción que se está
  // cortando YA era la que sonaba en la ventana principal antes de abrir
  // este editor (no solo la vista previa de acá adentro), el motor de
  // audio puede tener ese archivo abierto sin que el editor haya llamado
  // `ensurePreviewLoaded` ni una vez — ver el guard de `releasedForSave` más
  // abajo.
  const wasCurrentTrack = previousTrack?.path === track.path;
  // A qué ruta volver al cerrar el editor — normalmente la de siempre,
  // salvo que el corte haya reemplazado ese mismo archivo (cambiando de
  // extensión), en cuyo caso se actualiza más abajo tras guardar.
  let restorePath = previousTrack?.path;
  let releasedForSave = false;

  async function ensurePreviewLoaded() {
    if (previewLoaded) return;
    await api.playTrack(track.path, previousState.volume, true);
    previewLoaded = true;
  }

  function ampHeight(peak: number, h: number): number {
    return Math.max(2, Math.min(h - 4, peak * waveAmpScale * (h - 4)));
  }

  function effectivePeaks(): number[] {
    const series = activeSeries();
    if (!contrastBoost) return series;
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
    if (!isFinite(lo) || !isFinite(hi) || hi - lo < 0.004) return series;
    const GAMMA = 0.5;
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
    .getWaveformPeaks(track.path, WAVE_RESOLUTION)
    .then((data) => {
      peaks = data.peaks;
      rms = data.rms;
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
  waveContrastBtn.addEventListener("click", () => {
    contrastBoost = !contrastBoost;
    waveContrastBtn.classList.toggle("is-active", contrastBoost);
    drawWave();
  });
  waveOuter.addEventListener("scroll", () => {
    if (contrastBoost) drawWave();
  });
  waveSourceBtn.addEventListener("click", () => {
    waveSource = waveSource === "peak" ? "rms" : "peak";
    waveSourceBtn.classList.toggle("is-active", waveSource === "rms");
    drawWave();
  });

  // ── Zoom (rueda del mouse, igual que lyrics-sync-editor.ts) ──
  function applyZoom(newZoom: number, anchorClientX?: number) {
    const clamped = Math.max(1, Math.min(30, newZoom));
    zoom = clamped;
    if (zoom <= 1) {
      waveWrap.style.width = "100%";
      waveOuter.scrollLeft = 0;
    } else {
      const outerRect = waveOuter.getBoundingClientRect();
      const outerWidth = outerRect.width || 1;
      const cursorInOuter = Math.max(0, Math.min(outerWidth, (anchorClientX ?? outerRect.left + outerWidth / 2) - outerRect.left));
      const contentWidthBefore = waveWrap.clientWidth || 1;
      const pct = Math.max(0, Math.min(1, (waveOuter.scrollLeft + cursorInOuter) / contentWidthBefore));
      waveWrap.style.width = `${zoom * 100}%`;
      const contentWidthAfter = waveWrap.clientWidth || 1;
      const maxScrollLeft = Math.max(0, contentWidthAfter - outerWidth);
      waveOuter.scrollLeft = Math.max(0, Math.min(maxScrollLeft, pct * contentWidthAfter - cursorInOuter));
    }
    drawWave();
    updatePlayheadUI();
    updateRangeUI();
  }
  // Bug real (hallazgo de auditoría): un trackpad puede disparar varios
  // eventos "wheel" por cuadro — cada uno llamaba applyZoom() (redibuja la
  // onda entera) de una, sin agrupar nada. Mismo arreglo que
  // lyrics-sync-editor.ts: se acumula el factor pendiente y se aplica una
  // sola vez por cuadro con requestAnimationFrame.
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
      if (e.shiftKey) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      pendingZoomTarget = (pendingZoomTarget ?? zoom) * factor;
      pendingZoomAnchorX = e.clientX;
      scheduleZoomFrame();
    },
    { passive: false }
  );

  function xForSecs(secs: number): number {
    return Math.max(0, Math.min(1, secs / duration)) * waveWrap.clientWidth;
  }

  function updatePlayheadUI() {
    playheadEl.style.left = `${xForSecs(currentPosSecs)}px`;
    timeEl.textContent = `${formatClockShort(currentPosSecs)} / ${formatClockShort(duration)}`;
    drawWave();
  }
  function updateRangeUI() {
    handleStart.style.left = `${xForSecs(startSecs)}px`;
    handleEnd.style.left = `${xForSecs(endSecs)}px`;
    const contentWidth = waveWrap.clientWidth;
    shadeLeft.style.width = `${xForSecs(startSecs)}px`;
    shadeRight.style.left = `${xForSecs(endSecs)}px`;
    shadeRight.style.width = `${Math.max(0, contentWidth - xForSecs(endSecs))}px`;
    rangeReadout.textContent = `${formatClock(startSecs)} — ${formatClock(endSecs)} · ${formatClockShort(endSecs - startSecs)}`;
  }
  updateRangeUI();
  updatePlayheadUI();
  // Foco inicial (hallazgo de auditoría): dentro de un control real del
  // editor, no queda en <body>.
  playBtn.focus();

  // ── Mover la posición actual: clic (o clic sostenido y arrastrar) en
  // cualquier punto de la onda que no sea una manija — mismo criterio que
  // seekFromClientX en lyrics-sync-editor.ts. ──
  // Bug real (hallazgo de auditoría): arrastrar con el mouse dispara un
  // "pointermove" por pixel — llamar updatePlayheadUI() (redibuja la onda)
  // directo ahí adentro es tirar trabajo. Mismo arreglo que
  // lyrics-sync-editor.ts: la posición se actualiza de una, el redibujado
  // se agrupa con requestAnimationFrame.
  let seekRedrawScheduled = false;
  function scheduleSeekRedraw() {
    if (seekRedrawScheduled) return;
    seekRedrawScheduled = true;
    requestAnimationFrame(() => {
      seekRedrawScheduled = false;
      updatePlayheadUI();
    });
  }
  async function seekFromClientX(clientX: number) {
    const rect = waveWrap.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const target = pct * duration;
    currentPosSecs = target;
    scheduleSeekRedraw();
    await ensurePreviewLoaded();
    await api.seekTo(target);
  }
  waveWrap.addEventListener("pointerdown", (e) => {
    if (e.button === 1) {
      e.preventDefault();
      const startX = e.clientX;
      const startScrollLeft = waveOuter.scrollLeft;
      waveWrap.setPointerCapture(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        waveOuter.scrollLeft = startScrollLeft - (ev.clientX - startX);
      };
      const onUp = () => {
        waveWrap.removeEventListener("pointermove", onMove);
        waveWrap.removeEventListener("pointerup", onUp);
      };
      waveWrap.addEventListener("pointermove", onMove);
      waveWrap.addEventListener("pointerup", onUp);
      return;
    }
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".cut-editor__handle")) return;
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

  // ── Manijas de inicio/fin — arrastrables, acotadas por la otra manija. ──
  function wireHandleDrag(handle: HTMLDivElement, isStart: boolean) {
    handle.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        const rect = waveWrap.getBoundingClientRect();
        const pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        const secs = pct * duration;
        if (isStart) startSecs = Math.max(0, Math.min(secs, endSecs - MIN_GAP_SECS));
        else endSecs = Math.min(duration, Math.max(secs, startSecs + MIN_GAP_SECS));
        updateRangeUI();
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

  // ── Transporte ──
  async function togglePause() {
    await ensurePreviewLoaded();
    paused = !paused;
    if (!paused) {
      const pos = await api.getPositionSecs().catch(() => currentPosSecs);
      if (pos < startSecs || pos >= endSecs) await api.seekTo(startSecs);
    }
    await api.setPaused(paused);
    playBtn.innerHTML = icon(paused ? "play" : "pause", 16);
  }
  playBtn.addEventListener("click", () => void togglePause());

  async function doSeek(deltaSecs: number) {
    await ensurePreviewLoaded();
    const target = Math.max(0, Math.min(duration, currentPosSecs + deltaSecs));
    currentPosSecs = target;
    updatePlayheadUI();
    await api.seekTo(target);
  }
  overlay.querySelector("#ce-back")!.addEventListener("click", () => void doSeek(-SEEK_NUDGE_SECS));
  overlay.querySelector("#ce-forward")!.addEventListener("click", () => void doSeek(SEEK_NUDGE_SECS));

  overlay.querySelector("#ce-goto-start")!.addEventListener("click", async () => {
    await ensurePreviewLoaded();
    currentPosSecs = startSecs;
    updatePlayheadUI();
    await api.seekTo(startSecs);
  });
  overlay.querySelector("#ce-goto-end")!.addEventListener("click", async () => {
    await ensurePreviewLoaded();
    const target = Math.max(startSecs, endSecs - 5);
    currentPosSecs = target;
    updatePlayheadUI();
    await api.seekTo(target);
  });
  // Punto (pedido del usuario, en la misma línea que "arrastrar el punto
  // actual"): además de arrastrar las manijas a mano, poder reproducir
  // hasta el instante exacto y apretar un botón ahí mismo — más preciso
  // que calcular a ojo sobre la onda para un corte fino.
  overlay.querySelector("#ce-mark-start")!.addEventListener("click", () => {
    startSecs = Math.max(0, Math.min(currentPosSecs, endSecs - MIN_GAP_SECS));
    updateRangeUI();
  });
  overlay.querySelector("#ce-mark-end")!.addEventListener("click", () => {
    endSecs = Math.min(duration, Math.max(currentPosSecs, startSecs + MIN_GAP_SECS));
    updateRangeUI();
  });

  const pollHandle = window.setInterval(async () => {
    if (!previewLoaded || paused || isScrubbing) return;
    try {
      currentPosSecs = await api.getPositionSecs();
      updatePlayheadUI();
      if (currentPosSecs >= endSecs) {
        paused = true;
        await api.setPaused(true);
        playBtn.innerHTML = icon("play", 16);
      }
    } catch {
      /* sin reproducción activa todavía */
    }
  }, 100);

  function keyHandler(e: KeyboardEvent) {
    const isTextInput = document.activeElement instanceof HTMLInputElement && document.activeElement.type !== "range";
    if (isTextInput) return;
    if (e.key === "Escape") {
      void closeEditor();
      return;
    }
    if (e.key === " ") {
      e.preventDefault();
      void togglePause();
    }
  }
  window.addEventListener("keydown", keyHandler);

  async function restorePreviousPlayback() {
    window.clearInterval(pollHandle);
    window.removeEventListener("resize", drawWave);
    window.removeEventListener("keydown", keyHandler);
    // Además del caso de siempre (la vista previa de acá adentro tocó el
    // motor de audio), hay que restaurar también si guardar el corte forzó
    // a soltar la reproducción principal (`releasedForSave`) aunque el
    // editor nunca haya llamado a `ensurePreviewLoaded`.
    if (!previewLoaded && !releasedForSave) return;
    if (previousTrack && restorePath) {
      await api.playTrack(restorePath, previousState.volume, true).catch(() => {});
      await api.seekTo(previousPosition).catch(() => {});
      setKnownPosition(previousPosition);
      if (restorePath !== previousTrack.path) {
        // El corte reemplazó el archivo que sonaba (cambió de extensión) —
        // el store global todavía apunta a la ruta vieja, que ya no existe.
        store.set({ currentTrack: { ...previousTrack, path: restorePath } });
      }
    } else {
      await api.setPaused(true).catch(() => {});
    }
  }
  async function closeEditor() {
    await restorePreviousPlayback();
    overlay.remove();
    previouslyFocusedEl?.focus();
  }
  overlay.querySelector("#ce-close")!.addEventListener("click", () => void closeEditor());
  cancelBtn.addEventListener("click", () => void closeEditor());
  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    saveBtn.textContent = "Guardando...";
    try {
      const saveAsCopy = saveAsCopyCheckbox.checked;
      // En modo "copia" el original nunca se toca (el corte solo LEE ese
      // archivo para escribir uno nuevo aparte) — no hace falta soltar
      // nada. En modo "sobrescribir" sí: Windows no deja renombrar/borrar
      // un archivo mientras el motor de audio lo tiene abierto.
      if (!saveAsCopy && (previewLoaded || wasCurrentTrack)) {
        await api.stopPlayback().catch(() => {});
        releasedForSave = true;
      }
      const newPath = await api.cutTrack(track.path, startSecs, endSecs, !saveAsCopy);
      if (wasCurrentTrack && !saveAsCopy) restorePath = newPath;
      await closeEditor();
      // Punto (pedido del usuario): el corte ahora reemplaza al original por
      // defecto (mismo archivo, mismos metadatos) en vez de crear siempre
      // una copia aparte — el comando ya deja la fila de esta canción en la
      // base actualizada (ver `refresh_track_row_after_cut` en Rust), así
      // que este reescaneo solo hace falta para sumar el archivo nuevo
      // cuando se elige "Guardar como copia".
      if (saveAsCopy) {
        try {
          const roots: string[] = JSON.parse(localStorage.getItem("sonora:libraryRoots") ?? "[]");
          if (roots.length > 0) await api.scanLibrary(roots);
        } catch {
          /* no es crítico si esto falla, el usuario puede reescanear a mano */
        }
      }
      onCut?.();
    } catch (err) {
      alert(`No se pudo guardar el corte: ${err}`);
      saveBtn.disabled = false;
      saveBtn.innerHTML = `${icon("scissors", 15)} Guardar corte`;
    }
  });
}
