import { listen } from "@tauri-apps/api/event";
import { escapeHtml } from "../lib/escape-html";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { api } from "../lib/invoke";
import { resumeCurrentTrack } from "../lib/resume-track";
import {
  store,
  nextQueueTrack,
  prevQueueTrack,
  peekNextQueueTrack,
  setKnownPosition,
  getInterpolatedPositionSecs,
  setShuffleEnabled,
} from "../lib/store";
import { getWaveformPeaksCached } from "../lib/waveform-cache";
import { getReactiveVizSettings, computeBarCount } from "../lib/reactive-viz-config";
import { getWaveformVizSettings } from "../lib/waveform-viz-config";
import { applyLineVizSettings } from "../lib/line-viz-config";
import { playIcon } from "../lib/icon-anim";
import { icon } from "../lib/icons";
import { renderEqualizerPage } from "../pages/equalizer";
import {
  getButtonOrder,
  getButtonVisibility,
  getExtraInfoFields,
  getShowSeekDial,
  getSeekBarStyle,
  type TransportButtonId,
} from "../lib/player-bar-config";
import { getMiniPlayerConfig } from "../lib/mini-player-config";
import { coverThumbSrc } from "../lib/cover-src";
import { getTaskbarExtraButtons } from "../lib/taskbar-buttons-config";
import type { TrackRow } from "../lib/invoke";
import { getCrossfadeOnManualSkip } from "../lib/crossfade-config";
import { getGapless, getReplayGainMode, REPLAY_GAIN_KEY } from "../lib/playback-config";
import { getRepeatButtonMode } from "../lib/repeat-config";
import { getShortcutMap, comboFromEvent, isTypingTarget, type ShortcutActionId } from "../lib/shortcuts-config";
import { effectiveBluetoothGestures, type SmtcButtonId } from "../lib/bluetooth-gestures-config";
import { toggleAppFullscreen } from "../lib/fullscreen";
import { openCoverLightbox } from "./cover-lightbox";
import { isExternalControlCaptured, routeExternalControl } from "../lib/unwrapped-state";
import { showTrackContextMenu } from "./track-context-menu";
import { getRating, setRating } from "../lib/ratings";
import { getCurrentTheme, findAssetImage } from "../lib/theme-engine";
import { getOutputDevice } from "../lib/output-device-config";
import { popIcon } from "../lib/motion";
import { nudgeSkip, setPlayPause, syncRepeat, syncShuffle } from "../lib/transport-motion";
import { reapplyPersistedEq, savePersistedEqProfile, getPersistedEqActive, savePersistedEqActive } from "../lib/eq-store";
import { isFavorite, setFavorite } from "../lib/favorites";
import { tr as translateText } from "../lib/i18n";

function formatTime(secs: number): string {
  if (!isFinite(secs) || secs < 0) secs = 0;
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// Cada botón del transporte se arma a partir de su HTML propio (algunos,
// como el de sleep, necesitan el wrapper del tooltip; el de play tiene su
// propia clase visual) para poder reordenarlos según la config del punto 45
// sin perder ninguna de esas particularidades.
const BUTTON_HTML: Record<TransportButtonId, string> = {
  sleep: `
    <div class="tooltip-wrapper" id="sleep-timer-wrapper">
      <div class="tooltip-bubble sleep-timer__menu" id="sleep-timer-menu">
        <svg viewBox="0 0 80 80" width="72" height="72" class="sleep-dial-svg" id="sleep-dial">
          <circle class="sleep-dial__track" cx="40" cy="40" r="34" />
          <circle class="sleep-dial__progress" id="sleep-dial-arc" cx="40" cy="40" r="34" />
        </svg>
        <div class="sleep-dial__label" id="sleep-dial-label">Desactivado</div>
        <button class="sleep-timer__option" id="sleep-end-option">Al terminar la canción</button>
      </div>
      <button class="transport__secondary" id="btn-sleep" title="Temporizador de apagado" aria-label="Temporizador de apagado">${icon("clock", 17)}</button>
    </div>`,
  shuffle: `<button class="transport__secondary" id="btn-shuffle" title="Aleatorio" aria-label="Aleatorio">${icon("shuffle", 17)}</button>`,
  prev: `<button class="transport__secondary" id="btn-prev" title="Anterior" aria-label="Anterior">${icon("skipBack", 18)}</button>`,
  play: `<button class="transport__play transport__play--optical-nudge" id="btn-play" title="Reproducir/Pausar" aria-label="Reproducir/Pausar">${icon("play", 18)}</button>`,
  next: `<button class="transport__secondary" id="btn-next" title="Siguiente" aria-label="Siguiente">${icon("skipForward", 18)}</button>`,
  repeat: `<button class="transport__secondary" id="btn-repeat" title="Repetir" aria-label="Repetir">${icon("repeat", 17)}</button>`,
  cinema: `<button class="transport__secondary" id="btn-cinema" title="Modo cine / visualizador" aria-label="Modo cine / visualizador">${icon("maximize", 17)}</button>`,
};

// Punto J (skins): si el tema activo es un skin importado (Winamp) y
// trae un gráfico para este control puntual, arma el HTML para mostrarlo
// en vez del ícono de siempre. `null` significa "este skin no tiene nada
// para este control" — el llamador cae al ícono normal.
function skinAssetHtml(control: string): string | null {
  const theme = getCurrentTheme();
  if (!theme || theme.assets.length === 0) return null;
  const asset = findAssetImage(theme, control);
  if (!asset) return null;
  const src = convertFileSrc(asset.path);
  if (asset.rect) {
    // Winamp: recorte de coordenadas fijas dentro de un spritesheet
    // compartido (cbuttons.bmp) — se posiciona el fondo, no toda la imagen.
    const [x, y, w, h] = asset.rect;
    return `<span class="skin-btn-sprite" style="width:${w}px;height:${h}px;background-image:url('${src}');background-position:-${x}px -${y}px;"></span>`;
  }
  // Winamp sin recorte conocido: el archivo entero ES el control.
  return `<img class="skin-btn-sprite skin-btn-sprite--full" src="${src}" alt="" />`;
}

export function createPlayerBar(): HTMLElement {
  const el = document.createElement("div");
  el.className = "player-bar";
  // Ojo: los botones ocultos NO se sacan del HTML (solo se esconden con
  // CSS) — el resto del código de más abajo busca cada botón por id sin
  // chequear null, así que si alguno faltara del todo del DOM, esa parte
  // entera del arranque explotaba y se llevaba puesto todo lo que venía
  // después (biblioteca, sidebar, etc. quedaban sin renderizar).
  const visibility = getButtonVisibility();
  const transportButtonsHtml = getButtonOrder()
    .map(
      (id) =>
        `<div class="transport-btn-slot" data-button-id="${id}"${
          visibility[id] ? "" : ' style="display:none;"'
        }>${BUTTON_HTML[id]}</div>`
    )
    .join("\n");
  const showSeekDial = getShowSeekDial();

  el.innerHTML = `
    <div class="now-playing-mini is-empty">
      <span class="now-playing-mini__cover-wrap"><img class="now-playing-mini__cover" id="np-cover" alt="" /></span>
      <div class="now-playing-mini__text">
        <div class="now-playing-mini__title" id="np-title">Nada reproduciéndose</div>
        <div class="now-playing-mini__artist" id="np-artist"></div>
        <div class="now-playing-mini__extra" id="np-extra"></div>
        <div class="now-playing-mini__rating" id="np-rating"></div>
        <div class="now-playing-mini__album" id="np-mini-album"></div>
      </div>
      <button type="button" class="np-heart" id="np-heart" aria-pressed="false" title="Añadir a favoritas" aria-label="Añadir a favoritas">${icon("heart", 17)}</button>
    </div>

    <div class="transport">
      <div class="transport__buttons">
        ${transportButtonsHtml}
      </div>
      <div class="seek-row" data-no-track-ctx-menu>
        <div class="seek-dial" id="seek-dial"${showSeekDial ? "" : ' style="display:none;"'}>
          <svg viewBox="0 0 40 40" width="30" height="30">
            <circle class="seek-dial__track" cx="20" cy="20" r="16" />
            <circle class="seek-dial__progress" id="seek-dial-arc" cx="20" cy="20" r="16" />
          </svg>
        </div>
        <span class="seek-time mono" id="seek-current">0:00</span>
        <div class="seek-bar" id="seek-bar">
          <div class="seek-bar__track"></div>
          <div class="seek-bar__fill" id="seek-fill"></div>
          <div class="seek-bar__handle" id="seek-handle"></div>
        </div>
        <canvas class="seek-waveform" id="seek-waveform" height="24"></canvas>
        <canvas class="seek-waveform seek-reactive" id="seek-reactive" height="24" style="display:none;"></canvas>
        <span class="seek-time mono" id="seek-total">0:00</span>
      </div>
    </div>

    <div class="bar-volume" data-no-track-ctx-menu>
      <div class="bar-volume__slider" id="vol-slider" role="slider" tabindex="0" aria-label="Volumen" aria-valuemin="0" aria-valuemax="100">
        <span class="bar-volume__rail"><span class="bar-volume__level" id="vol-level"></span></span>
      </div>
      <div class="tooltip-wrapper" id="volume-wrapper">
        <div class="tooltip-bubble volume-popover" id="volume-popover">
          <span class="mono volume-popover__pct" id="vol-pct-label"></span>
          <div class="volume-popover__track" id="vol-track">
            <div class="volume-popover__fill" id="vol-fill"></div>
            <div class="volume-popover__thumb" id="vol-thumb"></div>
          </div>
        </div>
        <button class="transport__secondary" id="vol-icon-btn" title="Volumen (rueda del mouse para ajustar)" aria-label="Volumen">
          ${icon("volume2", 17)}
        </button>
      </div>
      <button class="transport__secondary" id="btn-eq" title="Ecualizador" aria-label="Ecualizador">${icon("slidersHorizontal", 17)}</button>
    </div>
  `;

  const playBtn = el.querySelector<HTMLButtonElement>("#btn-play")!;
  const prevBtn = el.querySelector<HTMLButtonElement>("#btn-prev")!;
  const nextBtn = el.querySelector<HTMLButtonElement>("#btn-next")!;
  const shuffleBtn = el.querySelector<HTMLButtonElement>("#btn-shuffle")!;
  const repeatBtn = el.querySelector<HTMLButtonElement>("#btn-repeat")!;
  const cinemaBtn = el.querySelector<HTMLButtonElement>("#btn-cinema")!;
  const eqBtn = el.querySelector<HTMLButtonElement>("#btn-eq")!;
  const sleepBtn = el.querySelector<HTMLButtonElement>("#btn-sleep")!;
  const sleepWrapper = el.querySelector<HTMLDivElement>("#sleep-timer-wrapper")!;
  const seekBar = el.querySelector<HTMLDivElement>("#seek-bar")!;
  const seekFill = el.querySelector<HTMLDivElement>("#seek-fill")!;
  const seekHandle = el.querySelector<HTMLDivElement>("#seek-handle")!;
  const seekCurrent = el.querySelector<HTMLSpanElement>("#seek-current")!;
  const seekTotal = el.querySelector<HTMLSpanElement>("#seek-total")!;
  const seekWaveform = el.querySelector<HTMLCanvasElement>("#seek-waveform")!;
  const waveformCtx = seekWaveform.getContext("2d")!;
  const seekReactive = el.querySelector<HTMLCanvasElement>("#seek-reactive")!;
  const reactiveCtx = seekReactive.getContext("2d")!;

  // Lecturas que se hacían en CADA cuadro de los visualizadores (localStorage +
  // JSON.parse, tamaños que obligan a recalcular el layout, estilos calculados):
  // se guardan unos instantes y se vuelven a leer si algo las invalida.
  function memo<T>(read: () => T, ttlMs = 500) {
    let at = -Infinity;
    let value!: T;
    return {
      get() {
        const now = performance.now();
        if (now - at > ttlMs) {
          value = read();
          at = now;
        }
        return value;
      },
      reset() {
        at = -Infinity;
      },
    };
  }
  const seekStyleMemo = memo(getSeekBarStyle);
  const reactiveSettingsMemo = memo(getReactiveVizSettings);
  const waveformSettingsMemo = memo(getWaveformVizSettings);
  const vizColorsMemo = memo(() => {
    // Desde <body>: el acento "según la canción" se pone ahí, más abajo que la raíz.
    const styles = getComputedStyle(document.body);
    return {
      accent: styles.getPropertyValue("--color-accent-secondary").trim() || "#5ec8e0",
      track: styles.getPropertyValue("--color-border").trim() || "#33343a",
      // Lo que falta por sonar en la onda: el color de borde casi no se distinguía del fondo.
      wavePending: styles.getPropertyValue("--color-text-secondary").trim() || "#9a9a9f",
    };
  }, 1000);
  const waveformSizeMemo = memo(() => ({ w: seekWaveform.clientWidth, h: seekWaveform.clientHeight || 24 }));
  const reactiveSizeMemo = memo(() => ({ w: seekReactive.clientWidth, h: seekReactive.clientHeight || 24 }));
  const resetVizMemos = () => [seekStyleMemo, reactiveSettingsMemo, waveformSettingsMemo, vizColorsMemo, waveformSizeMemo, reactiveSizeMemo].forEach((m) => m.reset());
  for (const ev of [
    "sonora:seek-bar-style-changed",
    "sonora:reactive-viz-changed",
    "sonora:waveform-viz-changed",
    "sonora:theme-applied",
    "sonora:appearance-var-changed",
  ]) {
    window.addEventListener(ev, resetVizMemos, true);
  }
  window.addEventListener("resize", resetVizMemos, true);
  // En pausa nada repinta los lienzos: hay que pedirlo cuando cambia el acento.
  window.addEventListener("sonora:accent-changed", () => {
    resetVizMemos();
    drawWaveform();
    drawReactive();
  });

  function activeSeekElement(): HTMLElement {
    const style = getSeekBarStyle();
    if (style === "waveform") return seekWaveform;
    if (style === "reactive") return seekReactive;
    return seekBar;
  }
  function applySeekBarStyle() {
    const style = getSeekBarStyle();
    seekBar.style.display = style === "line" ? "" : "none";
    seekWaveform.style.display = style === "waveform" ? "" : "none";
    seekReactive.style.display = style === "reactive" ? "" : "none";
    if (style === "waveform") {
      resizeWaveformCanvas();
      const track = store.get().currentTrack;
      if (track) loadWaveformFor(track);
    }
    syncReactiveViz();
  }
  window.addEventListener("sonora:seek-bar-style-changed", applySeekBarStyle);
  window.addEventListener("sonora:reactive-viz-changed", syncReactiveViz);
  window.addEventListener("sonora:appearance-var-changed", (e) => {
    if ((e as CustomEvent).detail === "seekBarThickness") {
      if (getSeekBarStyle() === "waveform") resizeWaveformCanvas();
      if (getSeekBarStyle() === "reactive") resizeReactiveCanvas();
    }
  });
  window.addEventListener("resize", () => {
    if (getSeekBarStyle() === "waveform") resizeWaveformCanvas();
    if (getSeekBarStyle() === "reactive") resizeReactiveCanvas();
  });
  // Punto 7 (reporte del usuario): "resize" de la ventana no alcanza — el
  // ancho real de esta barra también cambia cuando el panel lateral se
  // colapsa/expande, o el modo compacto entra/sale, sin que la VENTANA en
  // sí cambie de tamaño (es puro layout interno, ningún evento "resize" se
  // dispara). Sin esto, el canvas se quedaba dibujado para un ancho VIEJO y
  // el navegador lo estiraba/achicaba solo para llenar la caja CSS nueva —
  // el resultado visual (dónde "termina" lo ya reproducido) quedaba
  // desalineado del clic real, que sí usa el ancho actual de verdad
  // (getBoundingClientRect en pctFromEvent, más abajo). ResizeObserver
  // avisa de CUALQUIER cambio de tamaño real del elemento, sea cual sea
  // la causa.
  new ResizeObserver(() => {
    waveformSizeMemo.reset();
    if (getSeekBarStyle() === "waveform") resizeWaveformCanvas();
  }).observe(seekWaveform);
  new ResizeObserver(() => {
    reactiveSizeMemo.reset();
    if (getSeekBarStyle() === "reactive") resizeReactiveCanvas();
  }).observe(seekReactive);

  // --- Punto 10: onda de la canción en vez de una línea lisa. Los picos
  // se piden al backend una sola vez por canción (se cachean por path acá
  // mismo) y, al cambiar de canción, se anima una transición suave desde
  // la forma vieja a la nueva en vez de un cambio de golpe. ---
  let waveformPeaksDisplay: number[] = new Array(computeBarCount(seekWaveform.clientWidth, getWaveformVizSettings().barWidthPx)).fill(0);
  let waveformTrackPath: string | null = null;
  let waveformAnimHandle: number | undefined;
  let lastWaveformPct = 0;
  // Punto 7 (reporte del usuario): el backend siempre manda 200 picos fijos
  // (get_waveform_peaks) — la cantidad de barras que se ven es puro
  // remuestreo acá, agrupando de a varios picos por barra (tomando el
  // máximo del grupo, mismo criterio que ya usa el backend para bajar de
  // la resolución cruda a esos 200). Guardar el crudo aparte permite
  // re-remuestrear al toque si el usuario cambia la cantidad de barras
  // desde Configuración sin tener que volver a decodificar el archivo.
  let lastRawWaveformPeaks: number[] = new Array(200).fill(0);
  function resampleWaveformPeaks(raw: number[], targetCount: number): number[] {
    if (raw.length === 0 || targetCount <= 0) return new Array(Math.max(0, targetCount)).fill(0);
    if (targetCount >= raw.length) {
      return Array.from({ length: targetCount }, (_, i) => raw[Math.floor((i / targetCount) * raw.length)] ?? 0);
    }
    const out: number[] = [];
    for (let i = 0; i < targetCount; i++) {
      const start = Math.floor((i * raw.length) / targetCount);
      const end = Math.max(start + 1, Math.min(raw.length, Math.floor(((i + 1) * raw.length) / targetCount)));
      let max = 0;
      for (let j = start; j < end; j++) max = Math.max(max, raw[j]);
      out.push(max);
    }
    return out;
  }

  function resizeWaveformCanvas() {
    const rect = seekWaveform.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    seekWaveform.width = Math.max(1, Math.round(rect.width * dpr));
    seekWaveform.height = Math.max(1, Math.round(rect.height * dpr));
    waveformCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Punto (pedido del usuario): la cantidad de barras se deriva del
    // ancho real disponible (ver computeBarCount) — cualquier cambio de
    // tamaño (ventana, panel lateral, resolución) tiene que volver a
    // remuestrear los picos a la cantidad que le toca AHORA, no solo
    // redimensionar el lienzo, para que el ancho de cada barra se
    // mantenga consistente en vez de romperse.
    const targetCount = computeBarCount(rect.width, getWaveformVizSettings().barWidthPx);
    if (waveformPeaksDisplay.length !== targetCount) {
      waveformPeaksDisplay = resampleWaveformPeaks(lastRawWaveformPeaks, targetCount);
    }
    drawWaveform();
  }

  function drawWaveform(pct: number = lastWaveformPct) {
    // Extra: esto se llama desde paintSeekUI, que corre en el loop de
    // requestAnimationFrame (hasta 60 veces por segundo) — leer
    // clientWidth/clientHeight fuerza un reflow del layout en cada
    // llamada. Si la onda ni siquiera está visible, cortar acá evita ese
    // costo 60 veces por segundo para nada.
    if (seekStyleMemo.get() !== "waveform") return;
    lastWaveformPct = pct;
    const { w, h } = waveformSizeMemo.get();
    waveformCtx.clearRect(0, 0, w, h);
    const peaks = waveformPeaksDisplay;
    const barCount = peaks.length;
    if (barCount === 0 || w === 0) return;
    // Punto 7 (reporte del usuario): antes el espacio entre barras era un
    // gap fijo de 1px y el alto siempre iba directo a `h - 4` sin forma de
    // ajustarlo — ahora ambos salen de la configuración (Configuración →
    // Extras), mismo criterio que ya tiene el mini-visualizador reactivo.
    const { amplitude, gapRatio } = waveformSettingsMemo.get();
    const slot = w / barCount;
    const barWidth = Math.max(1, slot * (1 - gapRatio));
    const { accent: accentColor, wavePending } = vizColorsMemo.get();
    // Dos pasadas (reproducido / pendiente) con un solo color y un solo relleno
    // cada una, en vez de cambiar de color y rellenar barra por barra.
    for (const played of [true, false]) {
      waveformCtx.fillStyle = played ? accentColor : wavePending;
      waveformCtx.globalAlpha = played ? 1 : 0.38;
      waveformCtx.beginPath();
      for (let i = 0; i < barCount; i++) {
        if (i / barCount <= pct !== played) continue;
        const barH = Math.max(2, Math.min(h - 2, peaks[i] * amplitude * (h - 4)));
        waveformCtx.rect(i * slot, (h - barH) / 2, barWidth, barH);
      }
      waveformCtx.fill();
    }
    waveformCtx.globalAlpha = 1;
  }

  function animateWaveformTransition(from: number[], to: number[]) {
    if (waveformAnimHandle) cancelAnimationFrame(waveformAnimHandle);
    const durationMs = 500;
    const startTime = performance.now();
    const n = to.length;
    const fromPadded = Array.from({ length: n }, (_, i) => from[Math.floor((i / n) * from.length)] ?? 0);
    function step(now: number) {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      waveformPeaksDisplay = to.map((target, i) => fromPadded[i] + (target - fromPadded[i]) * eased);
      drawWaveform();
      if (t < 1) waveformAnimHandle = requestAnimationFrame(step);
    }
    waveformAnimHandle = requestAnimationFrame(step);
  }

  // --- Punto 115: mini-visualizador reactivo — tercer estilo de barra de
  // progreso (no un overlay aparte de la línea clásica): las barras
  // reaccionan al audio real (mismo comando `get_visualizer_samples` que ya
  // usa el visualizador del modo cine, acá con picos por balde en vez de
  // análisis de frecuencia de verdad, que no hace falta para un efecto tan
  // chico) Y muestran el progreso con color, igual que la onda.
  let reactiveBars: number[] = [];
  let reactiveRafHandle: number | undefined;
  let lastReactiveFetchMs = 0;
  let lastReactiveFrameMs = 0;
  let lastReactivePct = 0;

  function reactiveVizShouldRun(): boolean {
    return seekStyleMemo.get() === "reactive" && store.get().isPlaying;
  }

  function resizeReactiveCanvas() {
    const rect = seekReactive.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    seekReactive.width = Math.max(1, Math.round(rect.width * dpr));
    seekReactive.height = Math.max(1, Math.round(rect.height * dpr));
    reactiveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Punto (pedido del usuario): mismo criterio que la onda estática —
    // la cantidad de barras se deriva del ancho real disponible en vez de
    // ser un número fijo, así el aspecto se mantiene consistente entre
    // distintos tamaños de ventana/resolución.
    const targetCount = computeBarCount(rect.width, getReactiveVizSettings().barWidthPx);
    if (reactiveBars.length !== targetCount) reactiveBars = new Array(targetCount).fill(0);
    drawReactive();
  }

  function drawReactive(pct: number = lastReactivePct) {
    if (seekStyleMemo.get() !== "reactive") return;
    lastReactivePct = pct;
    const { w, h } = reactiveSizeMemo.get();
    reactiveCtx.clearRect(0, 0, w, h);
    const barCount = reactiveBars.length;
    if (barCount === 0 || w === 0) return;
    const gap = 1.5;
    const barWidth = Math.max(1, w / barCount - gap);
    const { accent: accentColor, track: trackColor } = vizColorsMemo.get();
    for (const played of [true, false]) {
      reactiveCtx.fillStyle = played ? accentColor : trackColor;
      reactiveCtx.beginPath();
      for (let i = 0; i < barCount; i++) {
        if (i / barCount <= pct !== played) continue;
        const barH = Math.max(2, reactiveBars[i] * (h - 4));
        reactiveCtx.rect(i * (w / barCount), (h - barH) / 2, barWidth, barH);
      }
      reactiveCtx.fill();
    }
  }

  function reactiveFrame(now: number) {
    if (!reactiveVizShouldRun()) {
      reactiveRafHandle = undefined;
      return;
    }
    const { barWidthPx, sensitivity, decaySpeed, fps } = reactiveSettingsMemo.get();
    // Con 30 se saltea un cuadro de cada dos (el navegador sigue a su ritmo, pero
    // no se pide audio ni se dibuja). El margen de 2 ms absorbe el desfase del reloj.
    const interval = 1000 / (fps === 30 ? 30 : 60);
    if (now - lastReactiveFrameMs < interval - 2) {
      reactiveRafHandle = requestAnimationFrame(reactiveFrame);
      return;
    }
    lastReactiveFrameMs = now;
    // La caída y el ataque se pensaron para una muestra cada 33 ms: a otro ritmo se
    // reescalan para que las barras se muevan igual de rápido, solo con más o menos pasos.
    const stepScale = interval / (1000 / 30);
    const attack = 1 - Math.pow(1 - 0.6, stepScale);
    const decay = 1 - Math.pow(1 - decaySpeed, stepScale);
    // Recalculado cada cuadro (barato — drawReactive ya lee clientWidth
    // igual, ver más abajo) para que un cambio de tamaño o de la
    // configuración se refleje al toque, sin esperar a que se dispare
    // resizeReactiveCanvas() por separado.
    const barCount = computeBarCount(reactiveSizeMemo.get().w, barWidthPx);
    if (reactiveBars.length !== barCount) reactiveBars = new Array(barCount).fill(0);
    // El audio real se pide más despacio (~30/s) que el dibujado (hasta
    // 60/s) — entre pedidos, las barras siguen animando su decaimiento
    // hacia el último valor conocido en vez de quedarse congeladas.
    if (now - lastReactiveFetchMs >= interval - 2) {
      lastReactiveFetchMs = now;
      api
        .getVisualizerSamples()
        .then((samples) => {
          if (samples.length === 0 || reactiveBars.length !== barCount) return;
          const perBar = Math.max(1, Math.floor(samples.length / barCount));
          for (let i = 0; i < barCount; i++) {
            let peak = 0;
            const start = i * perBar;
            for (let j = start; j < start + perBar && j < samples.length; j++) {
              peak = Math.max(peak, Math.abs(samples[j]));
            }
            const target = Math.min(1, peak * sensitivity);
            // Ataque fijo y rápido, decaimiento configurable — look de
            // VU-metro en vez de un temblor nervioso.
            reactiveBars[i] += (target - reactiveBars[i]) * (target > reactiveBars[i] ? attack : decay);
          }
        })
        .catch(() => {
          /* sin reproducción activa todavía */
        });
    }
    drawReactive();
    reactiveRafHandle = requestAnimationFrame(reactiveFrame);
  }

  function syncReactiveViz() {
    if (reactiveVizShouldRun()) {
      if (reactiveRafHandle === undefined) {
        resizeReactiveCanvas();
        reactiveRafHandle = requestAnimationFrame(reactiveFrame);
      }
    } else {
      if (reactiveRafHandle !== undefined) {
        cancelAnimationFrame(reactiveRafHandle);
        reactiveRafHandle = undefined;
      }
      // Bug real (reporte del usuario): el mini-visualizador reactivo queda
      // invisible al abrir la app (o con la canción en pausa) hasta que
      // arranca una reproducción de verdad — este "else" antes solo hacía
      // algo si YA se había arrancado el loop de animación una vez
      // (`reactiveRafHandle !== undefined`), así que en frío (recién
      // montado, todavía sin sonar nada) no se llamaba a
      // resizeReactiveCanvas() NUNCA: el <canvas> se quedaba con su tamaño
      // nativo de HTML (300x24, sin relación al ancho real en pantalla) y
      // sin dibujar ni una sola vez. Además `reactiveBars` arranca como un
      // array VACÍO (recién se llena adentro de reactiveFrame, que nunca
      // llegaba a correr) — sin longitud no hay nada que dibujar aunque se
      // llame a drawReactive(). Ahora, en reposo, se arma un array del
      // tamaño configurado en cero (mismo aspecto "en descanso" que ya
      // tiene la onda estática) y se fuerza un resize+dibujo real, en vez
      // de dejar el canvas sin tocar hasta el primer play.
      const barCount = computeBarCount(seekReactive.clientWidth, getReactiveVizSettings().barWidthPx);
      if (reactiveBars.length !== barCount) reactiveBars = new Array(barCount).fill(0);
      else reactiveBars.fill(0);
      resizeReactiveCanvas();
    }
  }

  let waveformDebounceHandle: number | undefined;
  function loadWaveformFor(track: NonNullable<ReturnType<typeof store.get>["currentTrack"]>) {
    if (waveformTrackPath === track.path) return;
    waveformTrackPath = track.path;
    // Extra: si el usuario está saltando de canción rápido, esperamos un
    // toque a que se asiente antes de decodificar el archivo entero —
    // decodificar de más nunca es gratis, y menos si compite por CPU con
    // la reproducción real.
    window.clearTimeout(waveformDebounceHandle);
    waveformDebounceHandle = window.setTimeout(async () => {
      const fromPeaks = waveformPeaksDisplay;
      try {
        const rawPeaks = await getWaveformPeaksCached(track.path);
        if (waveformTrackPath !== track.path) return; // cambió de canción de nuevo mientras esperábamos
        lastRawWaveformPeaks = rawPeaks;
        const targetCount = computeBarCount(seekWaveform.clientWidth, getWaveformVizSettings().barWidthPx);
        animateWaveformTransition(fromPeaks, resampleWaveformPeaks(rawPeaks, targetCount));
      } catch {
        if (waveformTrackPath === track.path) {
          lastRawWaveformPeaks = new Array(200).fill(0);
          const targetCount = computeBarCount(seekWaveform.clientWidth, getWaveformVizSettings().barWidthPx);
          animateWaveformTransition(fromPeaks, new Array(targetCount).fill(0));
        }
      }
    }, 250);
  }
  // Punto 7 (reporte del usuario): si el usuario cambia la cantidad de
  // barras (u otro ajuste) desde Configuración mientras ya hay una onda en
  // pantalla, se re-remuestrea al toque a partir de los picos crudos ya
  // decodificados — sin esto, el cambio recién se veía en la SIGUIENTE
  // canción.
  window.addEventListener("sonora:waveform-viz-changed", () => {
    const targetCount = computeBarCount(seekWaveform.clientWidth, getWaveformVizSettings().barWidthPx);
    waveformPeaksDisplay = resampleWaveformPeaks(lastRawWaveformPeaks, targetCount);
    drawWaveform();
  });
  // Punto 7 (reporte del usuario): manija/glow/redondez de la línea
  // clásica — aplicados como variables CSS en esta misma ventana (la única
  // que dibuja la barra de progreso de verdad).
  applyLineVizSettings();
  window.addEventListener("sonora:line-viz-changed", () => applyLineVizSettings());

  const seekDial = el.querySelector<HTMLDivElement>("#seek-dial")!;
  window.addEventListener("sonora:seek-dial-config-changed", () => {
    seekDial.style.display = getShowSeekDial() ? "" : "none";
  });
  window.addEventListener("sonora:button-visibility-changed", () => {
    const v = getButtonVisibility();
    el.querySelectorAll<HTMLDivElement>("[data-button-id]").forEach((slot) => {
      const id = slot.dataset.buttonId as TransportButtonId;
      slot.style.display = v[id] ? "" : "none";
    });
  });
  // Hallazgo 9 (auditoría): reordena los slots ya existentes según el nuevo
  // orden (sin reconstruir HTML ni listeners) — mismo criterio que el
  // listener de visibilidad de arriba.
  window.addEventListener("sonora:player-bar-order-changed", () => {
    const container = el.querySelector<HTMLDivElement>(".transport__buttons");
    if (!container) return;
    const slotsById = new Map<string, HTMLDivElement>();
    container.querySelectorAll<HTMLDivElement>("[data-button-id]").forEach((slot) => {
      slotsById.set(slot.dataset.buttonId!, slot);
    });
    getButtonOrder().forEach((id) => {
      const slot = slotsById.get(id);
      if (slot) container.appendChild(slot);
    });
  });
  const seekDialArc = el.querySelector<SVGCircleElement>("#seek-dial-arc")!;
  // Circunferencia del círculo del dial (r=16): 2πr, para el truco de
  // stroke-dasharray que dibuja el arco de progreso (punto 7).
  const DIAL_CIRCUMFERENCE = 2 * Math.PI * 16;
  function paintDial(pct: number) {
    const clamped = Math.min(1, Math.max(0, pct));
    seekDialArc.style.strokeDasharray = `${clamped * DIAL_CIRCUMFERENCE} ${DIAL_CIRCUMFERENCE}`;
  }
  const volTrack = el.querySelector<HTMLDivElement>("#vol-track")!;
  const volFill = el.querySelector<HTMLDivElement>("#vol-fill")!;
  const volThumb = el.querySelector<HTMLDivElement>("#vol-thumb")!;
  const volIconBtn = el.querySelector<HTMLButtonElement>("#vol-icon-btn")!;
  const volumeWrapper = el.querySelector<HTMLDivElement>("#volume-wrapper")!;
  const volPctLabel = el.querySelector<HTMLSpanElement>("#vol-pct-label")!;
  const volSlider = el.querySelector<HTMLDivElement>("#vol-slider")!;
  const volLevel = el.querySelector<HTMLSpanElement>("#vol-level")!;
  const npCover = el.querySelector<HTMLImageElement>("#np-cover")!;
  npCover.classList.add("now-playing-mini__cover--clickable");
  npCover.addEventListener("click", () => {
    if (npCover.src) openCoverLightbox(npCover.src, npCover);
  });
  const npTitle = el.querySelector<HTMLDivElement>("#np-title")!;
  npTitle.classList.add("now-playing-mini__title--clickable");
  npTitle.addEventListener("click", () => {
    const track = store.get().currentTrack;
    if (track) window.dispatchEvent(new CustomEvent("sonora:navigate-to-track", { detail: track }));
  });
  const npArtist = el.querySelector<HTMLDivElement>("#np-artist")!;
  npArtist.classList.add("now-playing-mini__artist--clickable");
  npArtist.addEventListener("click", () => {
    const artist = store.get().currentTrack?.artist;
    if (artist) window.dispatchEvent(new CustomEvent("sonora:navigate-artist", { detail: artist }));
  });
  const npExtra = el.querySelector<HTMLDivElement>("#np-extra")!;
  const npRating = el.querySelector<HTMLDivElement>("#np-rating")!;
  const npMiniAlbum = el.querySelector<HTMLDivElement>("#np-mini-album")!;

  // Punto (pedido del usuario): estrellas de calificación en la barra
  // inferior, configurable (Configuración → Reproducción, "Info extra" —
  // mismo lugar que álbum/año/género/calidad) — mismo look y comportamiento
  // que la columna de la biblioteca (clic en la misma estrella = quitar).
  const npHeart = el.querySelector<HTMLButtonElement>("#np-heart")!;
  function paintHeart() {
    const track = store.get().currentTrack;
    const on = !!track && isFavorite(track);
    npHeart.hidden = !track;
    npHeart.classList.toggle("is-on", on);
    npHeart.setAttribute("aria-pressed", String(on));
    npHeart.title = translateText(on ? "Quitar de favoritas" : "Añadir a favoritas");
    npHeart.setAttribute("aria-label", npHeart.title);
  }
  npHeart.addEventListener("click", (e) => {
    e.stopPropagation();
    const track = store.get().currentTrack;
    if (!track) return;
    const on = !isFavorite(track);
    setFavorite(track.path, on);
    if (on) playIcon(npHeart, 0, 0.72);
  });
  // Con la barra angosta (ventana mínima o escala grande) la columna de la portada se achica y el corazón, que no
  // se encoge, se montaba sobre el botón de aleatorio: se esconde mientras no quepa (sigue en el menú y el modo cine).
  // Barra angosta (panel lateral abierto en una ventana chica, escala grande): se esconde el volumen para que la
  // portada con el título conserve un mínimo legible en vez de quedar reducida a la portada.
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => el.classList.toggle("is-tight", el.getBoundingClientRect().width < 600)).observe(el);
  }
  const miniEl = el.querySelector<HTMLElement>(".now-playing-mini");
  if (miniEl && typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => npHeart.classList.toggle("is-squeezed", miniEl.getBoundingClientRect().width < 170)).observe(miniEl);
  }
  window.addEventListener("sonora:favorite-changed", paintHeart);
  window.addEventListener("storage", (e) => e.key?.startsWith("sonora:favorite") && paintHeart());
  let heartPath: string | undefined | null = null;
  store.subscribe(() => {
    const path = store.get().currentTrack?.path;
    if (path === heartPath) return;
    heartPath = path;
    paintHeart();
  });
  paintHeart();
  let justRated = 0;
  function renderRatingWidget(track: ReturnType<typeof store.get>["currentTrack"]) {
    npRating.innerHTML = "";
    if (!track || !getExtraInfoFields().rating) {
      npRating.style.display = "none";
      return;
    }
    npRating.style.display = "flex";
    const rating = getRating(track);
    for (let i = 1; i <= 5; i++) {
      const starEl = document.createElement("span");
      starEl.className = "star-btn" + (i <= rating ? " is-filled" : "");
      starEl.innerHTML = icon("star", 13);
      starEl.addEventListener("click", (e) => {
        e.stopPropagation();
        justRated = i === rating ? 0 : i;
        setRating(track, justRated);
      });
      npRating.appendChild(starEl);
      // La estrella recién puesta gira y suelta destellos.
      if (i === justRated) {
        justRated = 0;
        playIcon(starEl, 0.3, 0.68);
      }
    }
  }
  window.addEventListener("sonora:rating-changed", (e) => {
    const path = (e as CustomEvent<string>).detail;
    if (store.get().currentTrack?.path === path) renderRatingWidget(store.get().currentTrack);
  });
  // Bug real (encontrado al agregar esto): Configuración vive en su propia
  // ventana — el checkbox de "info extra" (álbum/año/género/calidad, y
  // ahora calificación) guardaba en localStorage pero nada de acá se
  // enteraba hasta la próxima vez que cambiara algo más. `main.ts` traduce
  // el evento nativo "storage" (que SÍ cruza ventanas) a este.
  window.addEventListener("sonora:extra-info-changed", () => {
    const track = store.get().currentTrack;
    if (track) {
      renderExtraInfo(track);
      renderRatingWidget(track);
    }
  });

  // --- Volumen (rediseñado: barra simple con relleno, más legible que un
  // arco de aguja de VU-metro cuya lectura no quedaba clara — punto 32) ---
  // --- Progreso fluido (punto 58): en vez de solo pintar en cada sondeo
  // de 500ms (lo que se nota "a saltos"), interpolamos en el cliente a
  // framerate real y solo corregimos con el valor real del backend.
  function paintSeekUI(positionSecs: number, durationSecs: number) {
    const pct = durationSecs > 0 ? Math.min(1, Math.max(0, positionSecs / durationSecs)) : 0;
    seekFill.style.width = `${pct * 100}%`;
    seekHandle.style.left = `${pct * 100}%`;
    seekCurrent.textContent = formatTime(positionSecs);
    paintDial(pct);
    drawWaveform(pct);
    drawReactive(pct);
  }

  function renderVolume(volume: number) {
    volFill.style.height = `${volume * 100}%`;
    volThumb.style.bottom = `${volume * 100}%`;
    volIconBtn.innerHTML = volume === 0 ? icon("volumeX", 17) : volume < 0.5 ? icon("volume1", 17) : icon("volume2", 17);
    volPctLabel.textContent = `${Math.round(volume * 100)}%`;
    volLevel.style.width = `${volume * 100}%`;
    volSlider.setAttribute("aria-valuenow", String(Math.round(volume * 100)));
  }

  function setVolume(v: number) {
    const clamped = Math.min(1, Math.max(0, v));
    store.set({ volume: clamped });
    api.setVolume(clamped);
  }

  // Extra: la barra horizontal siempre visible ocupaba demasiado espacio
  // en la barra de reproducción (y le robaba lugar a la de progreso en
  // ventanas angostas) — ahora es solo el ícono, con una rueda del mouse
  // para ajustar directo y un popover con dial vertical para el arrastre
  // fino, igual que el resto de los popovers de esta barra (temporizador).
  let volumeBeforeMute: number | null = null;
  volIconBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const current = store.get().volume;
    if (current > 0) {
      volumeBeforeMute = current;
      setVolume(0);
    } else {
      setVolume(volumeBeforeMute ?? 0.8);
      volumeBeforeMute = null;
    }
  });

  let volumePopoverHideHandle: number | undefined;
  function showVolumePopoverBriefly() {
    volumeWrapper.classList.add("is-visible");
    window.clearTimeout(volumePopoverHideHandle);
    volumePopoverHideHandle = window.setTimeout(() => volumeWrapper.classList.remove("is-visible"), 1200);
  }
  // Control de volumen a la vista (solo lo muestra el diseño "Onda de lado a lado").
  const volFromSlider = (e: PointerEvent) => {
    const rect = volLevel.parentElement!.getBoundingClientRect();
    setVolume((e.clientX - rect.left) / rect.width);
  };
  volSlider.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    volSlider.setPointerCapture(e.pointerId);
    volFromSlider(e);
  });
  volSlider.addEventListener("pointermove", (e) => {
    if (volSlider.hasPointerCapture(e.pointerId)) volFromSlider(e);
  });
  volSlider.addEventListener("wheel", (e) => {
    e.preventDefault();
    setVolume(store.get().volume + (e.deltaY < 0 ? 0.05 : -0.05));
  });
  volSlider.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 0.05 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -0.05 : 0;
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    setVolume(store.get().volume + step);
  });

  // En "Onda de lado a lado" el volumen va en el mismo renglón que los tiempos; en los demás vuelve a su sitio
  // (también en el mini reproductor, que tiene su propia disposición).
  const barVolume = el.querySelector<HTMLDivElement>(".bar-volume")!;
  const seekRow = el.querySelector<HTMLDivElement>(".seek-row")!;
  const placeVolume = () => {
    const withTimes = document.body.dataset.barLayout === "wide" && !document.body.classList.contains("compact-mode");
    const home = withTimes ? seekRow : el;
    if (barVolume.parentElement === home) return;
    home.appendChild(barVolume);
  };
  new MutationObserver(() => {
    placeVolume();
    resetVizMemos();
  }).observe(document.body, { attributes: true, attributeFilter: ["data-bar-layout", "class"] });
  placeVolume();

  volIconBtn.addEventListener("wheel", (e) => {
    e.preventDefault();
    setVolume(store.get().volume + (e.deltaY < 0 ? 0.05 : -0.05));
    showVolumePopoverBriefly();
  });
  volumeWrapper.addEventListener("mouseenter", () => {
    window.clearTimeout(volumePopoverHideHandle);
    volumeWrapper.classList.add("is-visible");
  });
  volumeWrapper.addEventListener("mouseleave", () => volumeWrapper.classList.remove("is-visible"));
  document.addEventListener("click", () => volumeWrapper.classList.remove("is-visible"));

  // Punto J (skins): botones que no dependen del estado de reproducción —
  // se pintan una vez al montar y cada vez que cambia el tema activo (ver
  // el listener de "sonora:theme-applied" más abajo), no en cada render.
  function applySkinToStaticButtons() {
    const prevSkin = skinAssetHtml("prev_button");
    prevBtn.innerHTML = prevSkin ?? icon("skipBack", 18);
    prevBtn.classList.toggle("has-skin-sprite", !!prevSkin);

    const nextSkin = skinAssetHtml("next_button");
    nextBtn.innerHTML = nextSkin ?? icon("skipForward", 18);
    nextBtn.classList.toggle("has-skin-sprite", !!nextSkin);
  }
  applySkinToStaticButtons();
  window.addEventListener("sonora:theme-applied", applySkinToStaticButtons);

  // Punto 4 (segunda vuelta): antes un skin importado solo le cambiaba los
  // COLORES al mini-reproductor — la ventana en sí seguía siendo la forma
  // de siempre, así que no se sentía "transformada" a la skin de verdad.
  // Si el tema activo trae un fondo propio (main.bmp en Winamp), se usa de
  // fondo real del panel mientras se está en modo compacto.
  function applySkinWindowBackground() {
    const theme = getCurrentTheme();
    const asset = theme ? findAssetImage(theme, "window_background") : null;
    document.documentElement.style.setProperty(
      "--skin-window-bg",
      asset ? `url('${convertFileSrc(asset.path)}')` : "none"
    );
  }
  applySkinWindowBackground();
  window.addEventListener("sonora:theme-applied", applySkinWindowBackground);

  // Punto (cuarta ronda): el sondeo periódico de posición (más abajo) podía
  // pisar un "volver al principio" recién hecho con una respuesta que ya
  // estaba en vuelo desde ANTES del seek — sonaba un instante en la
  // posición vieja antes de corregirse solo en el próximo sondeo. Se
  // descarta cualquier respuesta de posición cuyo pedido haya salido antes
  // de este momento.
  let lastManualSeekAtMs = 0;

  // --- Ecualizador como panel flotante (punto 21) ---
  let eqPanel: HTMLElement | null = null;
  let closeEqOnOutside: ((e: MouseEvent) => void) | null = null;
  // Hallazgo 5 (auditoría): renderEqualizerPage devuelve un cleanup que saca
  // sus propios listeners globales ("resize" + el "click" del combo de
  // auriculares) — sin llamarlo acá, cada apertura del panel de EQ los
  // dejaba colgados para siempre (el panel se desmonta/remonta en cada
  // toggle, no es un singleton).
  let eqPanelCleanup: (() => void) | null = null;
  function closeEqPanel() {
    if (!eqPanel) return;
    eqPanel.remove();
    eqPanel = null;
    eqPanelCleanup?.();
    eqPanelCleanup = null;
    if (closeEqOnOutside) document.removeEventListener("click", closeEqOnOutside);
    closeEqOnOutside = null;
  }
  function toggleEqPanel() {
    if (eqPanel) {
      closeEqPanel();
      return;
    }
    eqPanel = document.createElement("div");
    // Punto (cuarta ronda): en modo compacto, el panel normal (pensado
    // para la ventana grande) ocupaba casi toda la ventanita — sin espacio
    // para nada más. Esta clase lo compacta y le da su propio botón de
    // cerrar (ver equalizer.ts/global.css).
    eqPanel.className = document.body.classList.contains("compact-mode") ? "eq-panel eq-panel--compact" : "eq-panel";
    document.body.appendChild(eqPanel);
    eqPanelCleanup = renderEqualizerPage(eqPanel, closeEqPanel);
    closeEqOnOutside = (e: MouseEvent) => {
      if (eqPanel && !eqPanel.contains(e.target as Node) && e.target !== eqBtn) {
        closeEqPanel();
      }
    };
    setTimeout(() => document.addEventListener("click", closeEqOnOutside!), 0);
  }

  // Hallazgo 3 (auditoría): renderTransport corre en cada store.set (varias
  // veces por segundo, por el sondeo de posición) — sin esto, renderExtraInfo
  // y renderRatingWidget reconstruían su HTML entero de nuevo en cada una de
  // esas vueltas aunque la canción no hubiera cambiado. Se llaman solo
  // cuando cambia el path de la canción; los otros dos disparadores propios
  // de esta info ("sonora:rating-changed", "sonora:extra-info-changed") ya
  // las llaman por su cuenta sin pasar por acá.
  // En el mini reproductor la portada ocupa toda la ventana: con la miniatura de la barra se veía borrosa.
  const miniCoverSize = () => (document.body.classList.contains("compact-mode") ? 1024 : 200);
  window.addEventListener("sonora:compact-mode-changed", () => {
    const track = store.get().currentTrack;
    if (track) npCover.src = coverThumbSrc(track, miniCoverSize());
  });
  let lastRenderedTrackPath: string | null = null;
  let lastPlayingForIcon: boolean | null = null;
  let lastPlayMarkup = "";
  function renderTransport(state: ReturnType<typeof store.get>) {
    syncReactiveViz();
    const playSkin = skinAssetHtml(state.isPlaying ? "pause_button" : "play_button");
    // Solo se rehace el icono si cambió: cada aviso del estado (cada medio segundo sonando) lo reemplazaba.
    if (playSkin) {
      if (playSkin !== lastPlayMarkup) playBtn.innerHTML = playSkin;
      lastPlayMarkup = playSkin;
      if (lastPlayingForIcon !== null && lastPlayingForIcon !== state.isPlaying) popIcon(playBtn.firstElementChild);
    } else {
      // Sin skin: un solo dibujo que se transforma entre triángulo y barras (transport-motion.ts).
      if (lastPlayMarkup !== "morph" || !playBtn.querySelector("svg.pp-morph")) {
        playBtn.innerHTML = "";
        setPlayPause(playBtn, state.isPlaying, 18);
      } else if (lastPlayingForIcon !== state.isPlaying) setPlayPause(playBtn, state.isPlaying, 18);
      lastPlayMarkup = "morph";
    }
    lastPlayingForIcon = state.isPlaying;
    playBtn.classList.toggle("has-skin-sprite", !!playSkin);
    // Punto 17: el triángulo de "play" no es simétrico como las barras de
    // "pause" — su masa visual queda concentrada a la izquierda de su propio
    // cuadro (aunque el cuadro en sí esté centrado), así que ópticamente se
    // ve corrido hacia la izquierda dentro del botón circular. Se corrige
    // solo para el triángulo; "pause" ya se ve centrado tal cual.
    playBtn.classList.toggle("transport__play--optical-nudge", !playSkin && !state.isPlaying);
    syncShuffle(shuffleBtn, state.shuffleEnabled);
    syncRepeat(repeatBtn, state.repeatMode, 17);
    // Punto 3/145: la vista previa de la barra de tareas necesita que se le
    // avise cada vez que cualquiera de los dos cambia — a diferencia del
    // resto de este bloque, no tiene forma de leer el estado del store por
    // su cuenta (es un botón nativo de Windows, no HTML).
    api.taskbarMediaSetActionStates(state.shuffleEnabled, state.repeatMode !== "off").catch(() => {});

    const track = state.currentTrack;
    if (track) {
      npTitle.textContent = track.title ?? track.path.split(/[\\/]/).pop() ?? "";
      npArtist.textContent = track.artist ?? "";
      npCover.src = coverThumbSrc(track, miniCoverSize());
      npCover.style.visibility = track.cover_cache_path ? "visible" : "hidden";
      npTitle.closest(".now-playing-mini")?.classList.remove("is-empty");
      // Punto (temas Surco/Traza, rediseño visual): esta clase no hace nada
      // en la mayoría de los temas — Surco la usa para arrancar/pausar el
      // giro de la carátula (ver global.css), igual que ya hace el modo
      // cine con su propia carátula de vinilo.
      npCover.classList.toggle("is-playing", state.isPlaying);
      if (track.path !== lastRenderedTrackPath) {
        lastRenderedTrackPath = track.path;
        renderExtraInfo(track);
        renderRatingWidget(track);
      }
      seekTotal.textContent = formatTime(track.duration_secs);
      paintSeekUI(getInterpolatedPositionSecs(), track.duration_secs);
      // Extra: decodificar el archivo entero para sacar la onda es caro
      // (competía por CPU con la reproducción real y llegaba a colgar la
      // app al cambiar de canción) — solo vale la pena pagarlo si la onda
      // está realmente activada.
      if (getSeekBarStyle() === "waveform") {
        loadWaveformFor(track);
        // Punto 123 (precarga): mientras suena esta, ya se pide (sin
        // esperar el resultado) la onda de la que sigue — mismo patrón que
        // la letra (peekNextQueueTrack) más abajo. Para cuando de verdad se
        // vuelva la actual, ya está en el cache y no hay que esperar los
        // 1-2 segundos de decodificar el archivo entero.
        const next = peekNextQueueTrack();
        if (next) getWaveformPeaksCached(next.path).catch(() => {});
      }
    } else {
      lastRenderedTrackPath = null;
      npTitle.textContent = "Nada reproduciéndose";
      npTitle.closest(".now-playing-mini")?.classList.add("is-empty");
      npArtist.textContent = "";
      npExtra.textContent = "";
      npRating.style.display = "none";
      npCover.style.visibility = "hidden";
      seekFill.style.width = "0%";
      seekHandle.style.left = "0%";
    }
    renderVolume(state.volume);
    applyMiniPlayerConfig(track ?? null);
    syncSmtc(track ?? null, state.isPlaying);
  }

  // Extras 1/2: mantener sincronizados los controles de la vista previa de
  // la barra de tareas (Windows) y el modo "multimedia" de KDE Connect.
  // Guardamos el último track/estado enviado para no spamear IPC en cada
  // cambio de store que no sea relevante para esto (ej. volumen).
  let lastSmtcTrackPath: string | null = null;
  let lastSmtcIsPlaying: boolean | null = null;
  function syncSmtc(track: ReturnType<typeof store.get>["currentTrack"], isPlaying: boolean) {
    if (track && track.path !== lastSmtcTrackPath) {
      lastSmtcTrackPath = track.path;
      api
        .smtcUpdateMetadata(
          track.title ?? track.path.split(/[\\/]/).pop() ?? "",
          track.artist ?? "",
          track.album ?? "",
          track.cover_cache_path ?? null
        )
        .catch(() => {
          /* no-op fuera de Windows, o si SMTC no se pudo inicializar */
        });
    } else if (!track && lastSmtcTrackPath !== null) {
      lastSmtcTrackPath = null;
    }
    if (isPlaying !== lastSmtcIsPlaying) {
      lastSmtcIsPlaying = isPlaying;
      api.smtcSetPlaying(isPlaying).catch(() => {});
      api.taskbarMediaSetPlaying(isPlaying).catch(() => {});
    }
  }

  // Punto 10: el mini-reproductor (modo compacto) ahora es configurable —
  // portada sí/no, y qué campos de texto mostrar. Estas clases solo
  // afectan algo en `body.compact-mode` (ver global.css); en la barra
  // normal el now-playing-mini siempre se ve completo, sin importar esta
  // config.
  function applyMiniPlayerConfig(track: ReturnType<typeof store.get>["currentTrack"]) {
    const cfg = getMiniPlayerConfig();
    npCover.classList.toggle("mini-cfg-hide", !cfg.showCover);
    npTitle.classList.toggle("mini-cfg-hide", !cfg.showTitle);
    npArtist.classList.toggle("mini-cfg-hide", !cfg.showArtist);
    npExtra.classList.toggle("mini-cfg-hide", !cfg.showExtra);
    npMiniAlbum.textContent = track?.album ?? "";
    npMiniAlbum.classList.toggle("mini-cfg-hide", !cfg.showAlbum || !track?.album);
  }
  window.addEventListener("sonora:mini-player-config-changed", () => applyMiniPlayerConfig(store.get().currentTrack));

  function renderExtraInfo(track: NonNullable<ReturnType<typeof store.get>["currentTrack"]>) {
    const fields = getExtraInfoFields();
    const parts: string[] = [];
    if (fields.album && track.album) parts.push(`<span class="np-extra__link" data-nav="album">${escapeHtml(track.album)}</span>`);
    if (fields.year && track.year) parts.push(String(track.year));
    if (fields.genre && track.genre) parts.push(`<span class="np-extra__link" data-nav="genre">${escapeHtml(track.genre)}</span>`);
    if (fields.quality) {
      const q = [
        track.sample_rate ? `${(track.sample_rate / 1000).toFixed(1)}kHz` : null,
        track.bit_depth ? `${track.bit_depth}bit` : null,
        track.bitrate_kbps ? `${track.bitrate_kbps}kbps` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      if (q) parts.push(q);
    }
    npExtra.innerHTML = parts.join(" · ");
    npExtra.style.display = parts.length > 0 ? "block" : "none";
    npExtra.querySelectorAll<HTMLSpanElement>("[data-nav]").forEach((span) => {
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

  store.subscribe(renderTransport);
  renderTransport(store.get());
  // Punto 1: en este punto `el` (y por lo tanto el <canvas> de la onda)
  // TODAVÍA no está agregado al documento — createPlayerBar() arma todo
  // este árbol suelto y recién lo cuelga afuera, en main.ts. Medir el
  // tamaño real del canvas acá (lo que hace applySeekBarStyle más abajo)
  // da 0x0 porque un elemento desconectado no tiene layout — así quedaba
  // "transparente" hasta el primer resize real de la ventana. Un
  // requestAnimationFrame alcanza para esperar a que ya esté colgado y
  // pintado al menos una vez.
  requestAnimationFrame(applySeekBarStyle);

  // Salida de audio perdida ya atendida (ver `recoverLostOutput`).
  let lostOutputHandled = false;

  playBtn.addEventListener("click", async () => {
    const s = store.get();
    if (!s.currentTrack) return;
    const nextPaused = s.isPlaying;
    // Si la salida murió estando en pausa, este "reproducir" la vuelve a abrir (sin pausar de nuevo).
    if (!nextPaused) lostOutputHandled = await api.isOutputLost().catch(() => false);
    const loaded = await api.setPaused(nextPaused);
    // "Reproducir" sin nada cargado en el motor (ver resume-track.ts): se carga ahora desde donde iba.
    if (!nextPaused && !loaded) {
      await resumeCurrentTrack(s.positionSecs);
      return;
    }
    store.set({ isPlaying: !nextPaused });
    // Punto (tema Traza, rediseño visual): en vez de una animación de
    // "carga", el click emite un pulso — un anillo que se expande desde el
    // borde y se desvanece, como un blip de radar. Reusa el mismo
    // ::before que el botón ya tiene en todos los temas (el aro de hover
    // genérico), así que no hace falta agregar ningún elemento al DOM.
    if (getCurrentTheme()?.id === "traza") {
      playBtn.classList.remove("traza-radar-pulse");
      void playBtn.offsetWidth; // fuerza reflow para poder re-disparar en clicks seguidos
      playBtn.classList.add("traza-radar-pulse");
    }
  });
  playBtn.addEventListener("animationend", (e) => {
    if (e.animationName === "traza-radar-pulse") playBtn.classList.remove("traza-radar-pulse");
  });

  async function playTrackObj(
    track: NonNullable<ReturnType<typeof store.get>["currentTrack"]>,
    manual = true
  ) {
    // Bug real (reporte del usuario: saltar de canción muy rápido dejaba
    // rastros raros en la UI): dos llamadas a esto pueden estar "en
    // vuelo" al mismo tiempo (clics rápidos en siguiente/anterior no se
    // esperan entre sí) — sin esto, si la respuesta de una llamada VIEJA
    // llegaba después que la de una NUEVA (nada garantiza el orden de
    // ida y vuelta del IPC), `store.set` terminaba mostrando la canción
    // vieja como "sonando" por encima de la nueva, aunque el motor de
    // audio (ver `play_epoch` en el comando `play_track`, en Rust) ya
    // hubiera descartado ese handle viejo de una sin llegar a sonar.
    const myToken = ++switchToken;
    // Salida nueva (o cruce): lo que estuviera preparado para pegar ya no vale.
    queuedNext = null;
    const s = store.get();
    const crossfadeSecs = Number(localStorage.getItem("sonora:crossfadeSecs") ?? "0");
    // Punto 9 (décima ronda): antes esto SIEMPRE era un corte directo, sin
    // importar la duración de crossfade configurada — "siguiente/anterior"
    // a mano nunca cruzaba audio, solo la transición automática cerca del
    // final de una canción lo hacía. Si hay crossfade configurado y algo
    // está sonando de verdad, el skip a mano usa el mismo camino real
    // (audio superpuesto, ver crossfade_to en Rust) que la transición
    // automática — no una imitación solo visual.
    // Punto 122 (ronda H): eso quedó configurable — quien prefiera un corte
    // seco al saltar a propósito, pero crossfade real en la transición
    // automática entre canciones, puede apagarlo acá sin perder lo otro.
    const applyCrossfade = manual ? getCrossfadeOnManualSkip() : true;
    if (crossfadeSecs > 0 && applyCrossfade && s.currentTrack && s.isPlaying) {
      crossfadeTriggeredForCurrent = true; // evita que el intervalo dispare OTRO crossfade encima de este
      endedHandledForCurrent = true;
      const fromDuration = s.currentTrack.duration_secs;
      const fromPosition = getInterpolatedPositionSecs();
      playInfoFadeVisual(crossfadeSecs);
      runProgressRewind(crossfadeSecs, fromDuration, fromPosition);
      try {
        await api.crossfadeTo(track.path, crossfadeSecs, s.volume);
      } catch (err) {
        // El archivo pudo haberse movido o borrado: sin esto quedaban los
        // flags de crossfade en "true" para siempre y la barra de progreso y
        // el avance automático dejaban de funcionar.
        console.error("Sonora: no se pudo pasar a la canción siguiente:", err);
        if (myToken === switchToken) {
          crossfadeTriggeredForCurrent = false;
          endedHandledForCurrent = false;
          isSwitchingTrack = false;
        }
        return;
      }
      if (myToken !== switchToken) return; // una llamada más nueva ya está en curso — no la pisamos
      store.set({ currentTrack: track, isPlaying: true });
      setKnownPosition(0);
      crossfadeTriggeredForCurrent = false;
      endedHandledForCurrent = false;
    } else {
      // Punto 15 (novena ronda), bug real: `api.playTrack` primero detiene
      // el audio viejo y recién después abre el dispositivo para el nuevo —
      // un viaje de ida y vuelta que tarda unos milisegundos (a veces más,
      // si el dispositivo tarda en abrirse). Mientras tanto `smoothTick`
      // seguía pintando la barra/onda extrapolando la posición del track
      // VIEJO como si siguiera sonando en tiempo real — si el skip pasaba
      // cerca del final de una canción, esa extrapolación llegaba a tocar
      // el 100% (se clampea ahí) ANTES de que `setKnownPosition(0)` la
      // resetee, pintando por uno o dos cuadros la onda entera como "ya
      // reproducida". Este flag (no `isPlaying` del store, para no hacer
      // parpadear el ícono de play/pausa) simplemente congela la pintura
      // de la barra/onda durante ese viaje, sin tocar nada más.
      isSwitchingTrack = true;
      // Punto 12 (novena ronda): sin crossfade configurado (o si no había
      // nada sonando) el audio sigue siendo un corte directo — solo se
      // desvanece la info (portada/título/artista), con una duración corta
      // fija.
      playInfoFadeVisual(0.35);
      try {
        await api.playTrack(track.path, store.get().volume);
      } catch (err) {
        console.error("Sonora: no se pudo reproducir la canción:", err);
        if (myToken === switchToken) isSwitchingTrack = false;
        return;
      }
      // Si ya hay una llamada más nueva en curso, esta se descarta tal
      // cual — sin tocar `isSwitchingTrack` (la llamada nueva ya lo puso
      // en `true` y es la que le corresponde volver a apagarlo).
      if (myToken !== switchToken) return;
      store.set({ currentTrack: track, isPlaying: true });
      setKnownPosition(0);
      isSwitchingTrack = false;
      // Sin esto, tras un salto con la barra congelada el aviso de "terminó" de antes podía quedarse.
      endedHandledForCurrent = false;
    }
    const normalizationEnabled = localStorage.getItem("sonora:volumeNormalization") === "true";
    if (normalizationEnabled) api.setVolumeNormalization(true);
    const normalizationGainDb = Number(localStorage.getItem("sonora:volumeNormalizationGainDb") ?? "0");
    if (normalizationGainDb !== 0) api.setVolumeNormalizationGain(normalizationGainDb);
    // Punto (ronda H): cada canción nueva arranca con un EqEngine en blanco
    // (ver engine.rs) — mismo criterio que la normalización de arriba, para
    // que el perfil elegido no se pierda al cambiar de canción.
    void reapplyPersistedEq();
  }

  // ReplayGain cambiado en Configuración: se aplica a lo que suena, sin esperar a la siguiente.
  window.addEventListener("storage", (e) => {
    const path = store.get().currentTrack?.path;
    if (e.key !== REPLAY_GAIN_KEY || !path) return;
    void dropQueuedNext();
    api.setReplayGain(path, getReplayGainMode()).catch(() => {});
  });

  // Punto 12 (novena ronda): la biblioteca (doble clic en una fila) dispara
  // esto en vez de llamar a api.playTrack por su cuenta — así comparte el
  // mismo tratamiento que "siguiente"/"anterior" (difuminado de portada,
  // barra congelada mientras se abre el dispositivo).
  window.addEventListener("sonora:play-track-request", (e) => {
    const track = (e as CustomEvent<NonNullable<ReturnType<typeof store.get>["currentTrack"]>>).detail;
    if (track) void playTrackObj(track);
  });

  prevBtn.addEventListener("click", async () => {
    nudgeSkip(prevBtn, -1);
    const t = prevQueueTrack();
    if (t) await playTrackObj(t);
  });
  nextBtn.addEventListener("click", async () => {
    nudgeSkip(nextBtn, 1);
    const t = nextQueueTrack();
    if (t) await playTrackObj(t);
  });
  shuffleBtn.addEventListener("click", () => setShuffleEnabled(!store.get().shuffleEnabled));
  // Punto 4: el atajo de teclado configurable sigue usando esta función
  // (cicla los 3 modos) directamente, sin pasar por el botón — así la
  // preferencia de "qué modo es el prendido" de abajo no lo afecta.
  function cycleRepeatMode() {
    const modes = ["off", "all", "one"] as const;
    const next = modes[(modes.indexOf(store.get().repeatMode) + 1) % modes.length];
    store.set({ repeatMode: next });
  }
  repeatBtn.addEventListener("click", () => {
    const isOff = store.get().repeatMode === "off";
    store.set({ repeatMode: isOff ? getRepeatButtonMode() : "off" });
  });

  cinemaBtn.addEventListener("click", () => {
    // Punto 18: sin esto, el foco se queda en este botón — como el modo
    // cine tapa toda la pantalla y nada más roba el foco mientras tanto, al
    // volver queda visible el anillo de :focus-visible (color de énfasis)
    // pegado al botón, aunque el usuario ya ni tenga el mouse encima.
    cinemaBtn.blur();
    window.dispatchEvent(new CustomEvent("sonora:open-cinema"));
  });
  cinemaBtn.addEventListener("pointerenter", () => window.dispatchEvent(new CustomEvent("sonora:prewarm-cinema")));

  // --- Ecualizador como panel flotante (punto 21) ---
  eqBtn.addEventListener("click", () => toggleEqPanel());

  // --- Temporizador de apagado: dial circular para elegir el tiempo (en
  // vez de una lista de opciones fijas), que además cuenta hacia atrás en
  // vivo — el arco se va vaciando de verdad hasta llegar a 0. ---
  const sleepDial = el.querySelector<SVGSVGElement>("#sleep-dial")!;
  const sleepDialArc = el.querySelector<SVGCircleElement>("#sleep-dial-arc")!;
  const sleepDialLabel = el.querySelector<HTMLDivElement>("#sleep-dial-label")!;
  const sleepEndOption = el.querySelector<HTMLButtonElement>("#sleep-end-option")!;
  const SLEEP_DIAL_MAX_MIN = 60;
  const SLEEP_DIAL_CIRCUMFERENCE = 2 * Math.PI * 34;

  function paintSleepDial(pct: number) {
    const clamped = Math.min(1, Math.max(0, pct));
    sleepDialArc.style.strokeDasharray = `${clamped * SLEEP_DIAL_CIRCUMFERENCE} ${SLEEP_DIAL_CIRCUMFERENCE}`;
  }

  let sleepTimeoutHandle: number | undefined;
  let sleepIntervalHandle: number | undefined;
  let sleepTargetAtMs: number | null = null;
  let sleepTotalMs = 0;

  // Listener de "Al terminar" — se guarda para poder cancelarlo (antes quedaba
  // vivo aunque se desactivara el temporizador o se eligiera otro, y la
  // reproducción se pausaba igual al terminar la canción).
  let sleepEndHandler: (() => void) | null = null;
  function clearSleepEndHandler() {
    if (sleepEndHandler) window.removeEventListener("sonora:track-ended-once", sleepEndHandler);
    sleepEndHandler = null;
  }
  function stopSleepTimer() {
    clearSleepEndHandler();
    window.clearTimeout(sleepTimeoutHandle);
    window.clearInterval(sleepIntervalHandle);
    sleepTargetAtMs = null;
    sleepBtn.classList.remove("is-active");
    sleepDialLabel.textContent = "Desactivado";
    paintSleepDial(0);
  }

  function updateSleepCountdownUI() {
    if (sleepTargetAtMs === null) return;
    const remainingMs = Math.max(0, sleepTargetAtMs - Date.now());
    const mins = Math.floor(remainingMs / 60_000);
    const secs = Math.floor((remainingMs % 60_000) / 1000);
    sleepDialLabel.textContent = `${mins}:${secs.toString().padStart(2, "0")}`;
    paintSleepDial(sleepTotalMs > 0 ? remainingMs / sleepTotalMs : 0);
  }

  function startSleepTimer(minutes: number) {
    clearSleepEndHandler();
    window.clearTimeout(sleepTimeoutHandle);
    window.clearInterval(sleepIntervalHandle);
    sleepTotalMs = minutes * 60_000;
    sleepTargetAtMs = Date.now() + sleepTotalMs;
    sleepBtn.classList.add("is-active");
    updateSleepCountdownUI();
    sleepIntervalHandle = window.setInterval(updateSleepCountdownUI, 1000);
    sleepTimeoutHandle = window.setTimeout(async () => {
      await api.setPaused(true);
      store.set({ isPlaying: false });
      stopSleepTimer();
    }, sleepTotalMs);
  }

  let draggingSleepDial = false;
  let pendingSleepMinutes = 0;
  function minutesFromSleepDialEvent(e: PointerEvent): number {
    const rect = sleepDial.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (deg < 0) deg += 360;
    return Math.round(((deg / 360) * SLEEP_DIAL_MAX_MIN) / 5) * 5;
  }
  sleepDial.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
    draggingSleepDial = true;
    sleepDial.setPointerCapture(e.pointerId);
    window.clearInterval(sleepIntervalHandle);
    pendingSleepMinutes = minutesFromSleepDialEvent(e);
    sleepDialLabel.textContent = pendingSleepMinutes === 0 ? "Desactivado" : `${pendingSleepMinutes} min`;
    paintSleepDial(pendingSleepMinutes / SLEEP_DIAL_MAX_MIN);
  });
  sleepDial.addEventListener("pointermove", (e) => {
    if (!draggingSleepDial) return;
    pendingSleepMinutes = minutesFromSleepDialEvent(e);
    sleepDialLabel.textContent = pendingSleepMinutes === 0 ? "Desactivado" : `${pendingSleepMinutes} min`;
    paintSleepDial(pendingSleepMinutes / SLEEP_DIAL_MAX_MIN);
  });
  sleepDial.addEventListener("pointerup", (e) => {
    e.stopPropagation();
    if (!draggingSleepDial) return;
    draggingSleepDial = false;
    if (pendingSleepMinutes === 0) stopSleepTimer();
    else startSleepTimer(pendingSleepMinutes);
  });

  sleepEndOption.addEventListener("click", (e) => {
    e.stopPropagation();
    clearSleepEndHandler();
    window.clearTimeout(sleepTimeoutHandle);
    window.clearInterval(sleepIntervalHandle);
    sleepTargetAtMs = null;
    sleepBtn.classList.add("is-active");
    sleepDialLabel.textContent = "Al terminar";
    paintSleepDial(0);
    void dropQueuedNext();
    sleepEndHandler = async () => {
      sleepEndHandler = null;
      await api.setPaused(true);
      store.set({ isPlaying: false });
      stopSleepTimer();
    };
    window.addEventListener("sonora:track-ended-once", sleepEndHandler, { once: true });
  });

  sleepBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    sleepWrapper.classList.toggle("is-visible");
  });
  document.addEventListener("click", () => sleepWrapper.classList.remove("is-visible"));

  // --- Seek real (arrastre + clic), con posición clampeada 0..1 ---
  //
  // Dos flags separados en vez de uno compartido: un mouse real dispara
  // TANTO "pointermove" como "mousemove" para el mismo movimiento, así que
  // si compartieran flag, arrastrar el dial también prendería el listener
  // "mousemove" de la barra lineal (que está en `window`, sin importar en
  // qué control empezó el arrastre) y le pisaría el cálculo con una
  // posición relativa a la barra lineal en vez del ángulo del dial.
  // `anySeekDragging()` combina ambos para el único lugar que de verdad
  // necesita saber "¿se está arrastrando ALGO ahora mismo?": el sondeo
  // periódico de posición, para no pintar encima de un arrastre en curso.
  let draggingSeekBar = false;
  let draggingDial = false;
  function anySeekDragging(): boolean {
    return draggingSeekBar || draggingDial;
  }
  function pctFromEvent(e: MouseEvent, bar: HTMLElement): number {
    const rect = bar.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
  }
  function beginSeekDrag(e: MouseEvent) {
    if (!store.get().currentTrack) return;
    draggingSeekBar = true;
    const pct = pctFromEvent(e, activeSeekElement());
    seekFill.style.width = `${pct * 100}%`;
    seekHandle.style.left = `${pct * 100}%`;
    paintDial(pct);
    drawWaveform(pct);
    drawReactive(pct);
  }
  seekBar.addEventListener("mousedown", beginSeekDrag);
  seekWaveform.addEventListener("mousedown", beginSeekDrag);
  seekReactive.addEventListener("mousedown", beginSeekDrag);
  window.addEventListener("mousemove", (e) => {
    if (!draggingSeekBar) return;
    const pct = pctFromEvent(e, activeSeekElement());
    seekFill.style.width = `${pct * 100}%`;
    seekHandle.style.left = `${pct * 100}%`;
    paintDial(pct);
    drawWaveform(pct);
    drawReactive(pct);
    const track = store.get().currentTrack;
    if (track) seekCurrent.textContent = formatTime(pct * track.duration_secs);
  });
  window.addEventListener("mouseup", async (e) => {
    if (!draggingSeekBar) return;
    draggingSeekBar = false;
    const track = store.get().currentTrack;
    if (!track) return;
    const pct = pctFromEvent(e, activeSeekElement());
    const newPos = pct * track.duration_secs;
    setKnownPosition(newPos);
    await api.seekTo(newPos);
  });

  // --- Punto 7: "reloj giratorio" — arrastrar en círculo alrededor del
  // dial mueve la canción, como si fuera la manecilla de un reloj (0 = las
  // 12, avanza en sentido horario).
  function pctFromDialEvent(e: PointerEvent): number {
    const rect = seekDial.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    // atan2 da 0° hacia la derecha (las 3 en punto); +90° corre el cero a
    // las 12, y normalizamos a 0..360 en sentido horario.
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
    if (deg < 0) deg += 360;
    return deg / 360;
  }
  seekDial.addEventListener("pointerdown", (e) => {
    if (!store.get().currentTrack) return;
    draggingDial = true;
    seekDial.setPointerCapture(e.pointerId);
    const pct = pctFromDialEvent(e);
    paintDial(pct);
    seekFill.style.width = `${pct * 100}%`;
    seekHandle.style.left = `${pct * 100}%`;
    const track = store.get().currentTrack;
    if (track) seekCurrent.textContent = formatTime(pct * track.duration_secs);
  });
  seekDial.addEventListener("pointermove", (e) => {
    if (!draggingDial) return;
    const pct = pctFromDialEvent(e);
    paintDial(pct);
    seekFill.style.width = `${pct * 100}%`;
    seekHandle.style.left = `${pct * 100}%`;
    const track = store.get().currentTrack;
    if (track) seekCurrent.textContent = formatTime(pct * track.duration_secs);
  });
  seekDial.addEventListener("pointerup", async (e) => {
    if (!draggingDial) return;
    draggingDial = false;
    const track = store.get().currentTrack;
    if (!track) return;
    const pct = pctFromDialEvent(e);
    const newPos = pct * track.duration_secs;
    setKnownPosition(newPos);
    await api.seekTo(newPos);
  });

  // --- Volumen: arrastre (dial vertical dentro del popover) ---
  let draggingVolume = false;
  function volFromEvent(e: MouseEvent): number {
    const rect = volTrack.getBoundingClientRect();
    // Vertical e invertido: arriba = 100%, abajo = 0%.
    return Math.min(1, Math.max(0, (rect.bottom - e.clientY) / rect.height));
  }
  volTrack.addEventListener("mousedown", (e) => {
    // Bug real (hallazgo 2, auditoría): sin esto, el mousedown también le
    // llegaba al listener global de "click" que cierra el popover de
    // volumen (más abajo, `document.addEventListener("click", ...)`) — el
    // popover se cerraba de inmediato, antes de que el arrastre siquiera
    // empezara a moverse.
    e.stopPropagation();
    draggingVolume = true;
    setVolume(volFromEvent(e));
  });
  window.addEventListener("mousemove", (e) => {
    if (!draggingVolume) return;
    setVolume(volFromEvent(e));
  });
  window.addEventListener("mouseup", () => (draggingVolume = false));

  // --- Punto 17: transición visual suave durante el crossfade/skip — antes,
  // portada/título/artista saltaban de golpe. Se congela una copia visual
  // del estado viejo encima del real y se la desvanece, mientras el real
  // (ya actualizado a la canción nueva) se desvanece desde abajo — una
  // disolución de verdad, no un corte. Esto SOLO es la info (portada,
  // título, artista) — ver `runProgressRewind` más abajo para la barra.
  function playInfoFadeVisual(fadeSecs: number) {
    const nowPlayingMini = el.querySelector<HTMLDivElement>(".now-playing-mini")!;

    const ghost = nowPlayingMini.cloneNode(true) as HTMLDivElement;
    ghost.classList.add("now-playing-mini--ghost");
    nowPlayingMini.appendChild(ghost);

    nowPlayingMini.style.transition = "none";
    nowPlayingMini.style.opacity = "0";
    void nowPlayingMini.offsetWidth; // fuerza el reflow para que el navegador registre opacity:0 antes de animar

    requestAnimationFrame(() => {
      ghost.style.transition = `opacity ${fadeSecs}s ease`;
      ghost.style.opacity = "0";
      nowPlayingMini.style.transition = `opacity ${fadeSecs}s ease`;
      nowPlayingMini.style.opacity = "1";
    });

    window.setTimeout(() => {
      ghost.remove();
      nowPlayingMini.style.transition = "";
      nowPlayingMini.style.opacity = "";
    }, fadeSecs * 1000 + 80);
  }

  // Punto 11 (décima ronda), bug real: la versión anterior de esto animaba
  // un `<div>` de ghost superpuesto SOLO sobre `.seek-bar__fill` (la barra
  // lisa clásica) — si el estilo activo era el de onda (`#seek-waveform`,
  // un <canvas>), ese ghost no tocaba el canvas para nada, así que el
  // "regreso al principio" nunca se veía en ese modo. Ahora, en vez de un
  // elemento DOM superpuesto, se anima directamente el valor que se le pasa
  // a `paintSeekUI` — que ya sabe pintar los dos estilos por igual (ver
  // `drawWaveform` adentro) — así funciona sin importar cuál esté activo.
  let progressRewindHandle: number | undefined;
  function runProgressRewind(fadeSecs: number, fromDurationSecs: number, fromPositionSecs: number) {
    if (progressRewindHandle) cancelAnimationFrame(progressRewindHandle);
    isSwitchingTrack = true;
    const startTime = performance.now();
    function step() {
      const t = Math.min(1, (performance.now() - startTime) / (fadeSecs * 1000));
      paintSeekUI(fromPositionSecs * (1 - t), fromDurationSecs);
      if (t < 1) {
        progressRewindHandle = requestAnimationFrame(step);
      } else {
        progressRewindHandle = undefined;
        isSwitchingTrack = false;
      }
    }
    progressRewindHandle = requestAnimationFrame(step);
  }

  // --- Polling de posición + crossfade (punto 36) + detección de fin de
  // canción (auto-avance, punto 29) + disparo de evento para el
  // temporizador "al terminar" ---
  let endedHandledForCurrent = false;
  let crossfadeTriggeredForCurrent = false;
  // Punto 15 (novena ronda): ver el comentario grande en playTrackObj —
  // corta la pintura de smoothTick mientras se abre el dispositivo para la
  // canción nueva, para que no extrapole de más la posición de la vieja.
  let isSwitchingTrack = false;
  // Bug real (reporte del usuario: saltos rápidos entre canciones) — ver
  // el comentario grande al principio de playTrackObj.
  let switchToken = 0;
  // Punto (novena ronda), robustez: sin esto, si una vuelta de este
  // intervalo tarda más de 500ms en resolver (IPC lento puntual), la
  // siguiente vuelta programada podía arrancar ENCIMA de la anterior
  // todavía corriendo — dos llamadas a `nextQueueTrack()` superpuestas
  // avanzan la cola dos veces en vez de una. Con este guard, una vuelta que
  // sigue en curso simplemente se salta la siguiente en vez de solaparse.
  let tickRunning = false;
  async function positionTick() {
    if (tickRunning) return;
    tickRunning = true;
    try {
      await runPositionTick();
    } finally {
      tickRunning = false;
    }
  }
  setInterval(() => void positionTick(), 500);

  // --- Sin silencios entre canciones ---
  // Poco antes del final se deja abierta la siguiente del lado de Rust, que la pega muestra a muestra a la
  // que suena. Aquí solo se vigila cuándo empieza a oírse para mover la cola y la pantalla.
  const GAPLESS_AHEAD_SECS = 12;
  let queuedNext: { track: TrackRow; count: number } | null = null;
  let boundaryTimer = 0;

  /** Segundos de fundido para el paso AUTOMÁTICO: repitiendo una canción o apagando al terminarla, ninguno. */
  function autoCrossfadeSecs(): number {
    if (store.get().repeatMode === "one" || sleepEndHandler) return 0;
    return Number(localStorage.getItem("sonora:crossfadeSecs") ?? "0");
  }

  async function dropQueuedNext() {
    if (!queuedNext) return;
    queuedNext = null;
    await api.clearNext().catch(() => {});
  }
  // Los editores (letra, cortar) usan el sonido de la canción actual: nada de pasar solos a la siguiente.
  window.addEventListener("sonora:gapless-reset", () => void dropQueuedNext());

  async function prepareGapless(remaining: number) {
    const wanted =
      getGapless() && autoCrossfadeSecs() === 0 && !sleepEndHandler && !isExternalControlCaptured() && !document.querySelector(".cut-editor") && remaining <= GAPLESS_AHEAD_SECS
        ? peekNextQueueTrack()
        : null;
    if (!wanted) return dropQueuedNext();
    if (queuedNext?.track.path !== wanted.path) {
      queuedNext = null;
      const count = await api.queueNext(wanted.path).catch(() => null);
      if (count === null) return;
      queuedNext = { track: wanted, count };
    }
    // El repaso normal es cada medio segundo: justo en el cambio se adelanta uno para no llegar tarde.
    if (remaining > 0 && remaining < 1) {
      window.clearTimeout(boundaryTimer);
      boundaryTimer = window.setTimeout(() => void positionTick(), remaining * 1000 + 60);
    }
  }

  /** true si la canción preparada ya empezó a sonar y la pantalla se pasó a ella. */
  async function followGaplessTransition(): Promise<boolean> {
    if (!queuedNext) return false;
    const count = await api.getTrackTransitions().catch(() => 0);
    if (!queuedNext || count <= queuedNext.count) return false;
    const { track: chained } = queuedNext;
    queuedNext = null;
    const next = nextQueueTrack();
    if (!next) return false;
    if (next.path !== chained.path) {
      // La cola cambió en el último instante: manda lo que dice la cola.
      await playTrackObj(next, false);
      return true;
    }
    switchToken++;
    playInfoFadeVisual(0.35);
    const position = await api.getPositionSecs().catch(() => 0);
    store.set({ currentTrack: next, isPlaying: true });
    setKnownPosition(position);
    crossfadeTriggeredForCurrent = false;
    endedHandledForCurrent = false;
    api.recordPlay(next.path).catch(() => {});
    return true;
  }

  async function runPositionTick() {
    const s = store.get();
    // Bug real (reporte del usuario): faltaba este chequeo — con la
    // canción actual cargada pero en pausa (ej. al restaurar la sesión con
    // "retomar reproducción" desactivado), este poll de todos modos seguía
    // corriendo cada 500ms y llegaba hasta la detección de fin de canción /
    // disparo de crossfade más abajo, que si se cumplía arrancaba la
    // reproducción de la próxima canción sin que nadie lo pidiera.
    if (!s.currentTrack || !s.isPlaying) return;
    if (await recoverLostOutput()) {
      queuedNext = null;
      return;
    }
    if (await followGaplessTransition()) return;
    if (!anySeekDragging()) {
      try {
        // Punto #22: medimos el viaje de ida y vuelta del IPC y asumimos
        // que `pos` corresponde aprox. a la mitad de ese viaje (no al
        // instante en que la respuesta llega, que es lo que se usaba
        // antes) — esto es lo que causaba que la letra sincronizada se
        // adelantara/atrasara de forma inconsistente cada ~500ms.
        const requestedAtMs = performance.now();
        const pos = await api.getPositionSecs();
        const respondedAtMs = performance.now();
        if (requestedAtMs >= lastManualSeekAtMs) {
          setKnownPosition(pos, requestedAtMs + (respondedAtMs - requestedAtMs) / 2);
        }
        api.smtcUpdateTimeline(pos, s.currentTrack.duration_secs).catch(() => {});
      } catch {
        /* sin reproducción activa */
      }
    }

    // Con el sincronizador de letras o el cortador abiertos, el motor suena con SU canción (vista previa aislada): lo que
    // "terminó" ahí no es la canción de la barra. Antes, al llegar al final del tema editado, la barra pasaba sola a la
    // siguiente de la cola (cambiaba la metadata y el motor quedaba con otra canción).
    if (isExternalControlCaptured() || document.querySelector(".cut-editor")) return;
    const crossfadeSecs = autoCrossfadeSecs();
    const remaining = s.currentTrack.duration_secs - getInterpolatedPositionSecs();
    await prepareGapless(remaining);

    if (crossfadeSecs > 0 && !crossfadeTriggeredForCurrent && remaining > 0 && remaining <= crossfadeSecs) {
      const next = nextQueueTrack();
      if (next) {
        // Punto 9 (décima ronda): playTrackObj ya sabe hacer el crossfade
        // real por su cuenta (misma lógica que usa "siguiente" a mano) — no
        // hace falta duplicarla acá. `manual: false` porque esta transición
        // la disparó el reproductor solo, no un clic.
        await playTrackObj(next, false);
        return;
      }
    }

    try {
      const ended = await api.isTrackEnded();
      if (ended && !endedHandledForCurrent) {
        endedHandledForCurrent = true;
        // "Apagar al terminar la canción": la siguiente queda cargada, en pausa.
        const stopHere = sleepEndHandler !== null;
        window.dispatchEvent(new CustomEvent("sonora:track-ended-once"));
        const next = nextQueueTrack();
        if (next && stopHere) {
          queuedNext = null;
          await api.playTrack(next.path, store.get().volume, true);
          store.set({ currentTrack: next, isPlaying: false });
          setKnownPosition(0);
          endedHandledForCurrent = false;
        } else if (next) {
          await playTrackObj(next, false);
        } else {
          store.set({ isPlaying: false });
        }
      }
    } catch {
      /* sin reproducción activa */
    }
  }

  // --- Teclas multimedia globales (punto 37) ---
  listen<string>("media-key", (event) => {
    if (isExternalControlCaptured()) {
      if (event.payload === "play-pause" || event.payload === "next" || event.payload === "prev") routeExternalControl(event.payload);
      return;
    }
    if (event.payload === "play-pause") playBtn.click();
    else if (event.payload === "stop") {
      if (store.get().isPlaying) playBtn.click();
    } else if (event.payload === "next") nextBtn.click();
    else if (event.payload === "prev") prevBtn.click();
    // Punto 120: clics en los botones opcionales (aleatorio/repetir) de la
    // vista previa de la barra de tareas llegan por el mismo canal.
    else if (event.payload === "shuffle") shuffleBtn.click();
    else if (event.payload === "repeat") repeatBtn.click();
  });

  // Punto 133: la misma tabla de acciones (ShortcutActionId) que ya usan los
  // atajos de teclado configurables ahora también la usan los gestos de
  // audífonos Bluetooth (ver el listener de "smtc-button" más abajo) — se
  // separó del listener de teclado para no duplicar el switch entero.
  function runShortcutAction(action: ShortcutActionId) {
    switch (action) {
      case "playPause":
        playBtn.click();
        break;
      case "next":
        nextBtn.click();
        break;
      case "prev":
        prevBtn.click();
        break;
      case "shuffle":
        shuffleBtn.click();
        break;
      case "repeat":
        cycleRepeatMode();
        break;
      case "mute":
        volIconBtn.click();
        break;
      case "volumeUp":
        setVolume(store.get().volume + 0.05);
        break;
      case "volumeDown":
        setVolume(store.get().volume - 0.05);
        break;
      case "seekForward":
      case "seekBackward": {
        const track = store.get().currentTrack;
        if (!track) break;
        const delta = action === "seekForward" ? 5 : -5;
        const newPos = Math.min(track.duration_secs, Math.max(0, getInterpolatedPositionSecs() + delta));
        setKnownPosition(newPos);
        void api.seekTo(newPos);
        break;
      }
      case "cinemaMode":
        window.dispatchEvent(new CustomEvent("sonora:open-cinema"));
        break;
      case "fullscreen":
        void toggleAppFullscreen();
        break;
      case "focusSearch":
        document.querySelector<HTMLInputElement>("#search-input")?.focus();
        break;
      case "toggleSidePanel":
        document.getElementById("sp-toggle")?.click();
        break;
      case "toggleMiniPlayer":
        window.dispatchEvent(new CustomEvent("sonora:request-toggle-compact-mode"));
        break;
      case "openSettings":
        void api.openSettingsWindow();
        break;
      case "goToLibrary":
        window.dispatchEvent(new CustomEvent("sonora:go-library"));
        break;
      case "showLyricsTab":
        document.getElementById("sp-tab-lyrics")?.click();
        break;
      case "showQueueTab":
        document.getElementById("sp-tab-queue")?.click();
        break;
      case "toggleEqBypass": {
        const active = !getPersistedEqActive();
        savePersistedEqActive(active);
        void api.setEqBypass(!active);
        break;
      }
      case "rate0":
      case "rate1":
      case "rate2":
      case "rate3":
      case "rate4":
      case "rate5": {
        const track = store.get().currentTrack;
        if (track) setRating(track, Number(action.slice(4)));
        break;
      }
    }
  }

  // Punto 101: atajos de teclado configurables (Configuración → Atajos). Un
  // solo listener global — arma el mapa combo->acción una vez por tecla
  // apretada (getShortcutMap ya resuelve los defaults si el usuario no
  // reasignó nada), y no dispara nada mientras se está escribiendo en un
  // campo de texto.
  window.addEventListener("keydown", (e) => {
    if (isTypingTarget(e.target)) return;
    const combo = comboFromEvent(e);
    if (!combo) return;
    // Bug real (reporte del usuario): el sincronizador de letra a pantalla
    // completa (lyrics-sync-editor.ts) usa Espacio/M/P/flechas para sus
    // propias acciones (marcar renglón, instrumental, pausa, avanzar) —
    // pero este listener se registra ACÁ, al arrancar toda la app, mucho
    // antes de que el sincronizador exista. Como los dos escuchan
    // "keydown" en `window`, este corre SIEMPRE primero (los listeners
    // del mismo target/fase se disparan en el orden en que se agregaron)
    // — Espacio ya pausaba/reanudaba el reproductor DE VERDAD, y M ya lo
    // muteaba, antes de que el handler propio del sincronizador llegara
    // a enterarse. Se cede el control ACÁ (este listener entero, no solo
    // 2-3 combos puntuales como con el modo cine de abajo) mientras el
    // sincronizador esté abierto — él ya maneja sus propias teclas de
    // punta a punta, incluido Escape para cerrar.
    if (document.querySelector(".lyrics-sync")) return;
    // Lo mismo con el editor de corte, los diálogos de confirmación y los
    // menús abiertos: manejan Espacio/Enter/flechas por su cuenta, y sin esto
    // el reproductor de atrás también los ejecutaba (pausaba, subía/bajaba el
    // volumen, calificaba la canción).
    if (document.querySelector(".cut-editor, .confirm-overlay, .ctx-menu, .styled-select__menu, .welcome")) return;
    // Punto 3 (reporte del usuario): esto antes cortaba TODOS los atajos
    // configurables mientras el modo cine estaba abierto — Espacio, M,
    // volumen, F11, calificar con números, nada funcionaba ahí. El modo
    // cine solo maneja por su cuenta Escape/flechas sin modificador (para
    // cerrar/cambiar de preset, ver cinema.ts), así que solo esas 3 combos
    // puntuales se ceden acá para no disparar las dos cosas a la vez; el
    // resto de atajos (incluido el que abre/cierra el propio modo cine)
    // sigue andando igual que en la ventana normal.
    if (document.querySelector(".cinema") && (combo === "Escape" || combo === "ArrowLeft" || combo === "ArrowRight")) return;
    const action = getShortcutMap().get(combo);
    if (!action) return;
    e.preventDefault();
    runShortcutAction(action);
  });

  // Punto 133: gestos de audífonos Bluetooth (y cualquier otro control AVRCP
  // que Windows traduzca a SMTC) — configurables en Configuración → Atajos,
  // reusando la misma tabla de acciones que los atajos de teclado. Ver
  // smtc.rs (evento "smtc-button", separado de "media-key" para no chocar
  // con las teclas multimedia globales / botones de la barra de tareas, que
  // siguen su camino de siempre sin pasar por acá).
  listen<string>("smtc-button", (event) => {
    const button = event.payload as SmtcButtonId;
    const action = effectiveBluetoothGestures()[button];
    if (isExternalControlCaptured()) {
      if (action === "playPause") routeExternalControl("play-pause");
      else if (action === "next" || action === "prev") routeExternalControl(action);
      return;
    }
    if (action) runShortcutAction(action);
  });

  // Punto 120: aplica una sola vez al arrancar la ventana principal cuáles
  // botones opcionales quedan visibles ahí — Configuración llama al mismo
  // comando directo cuando el usuario cambia la preferencia.
  {
    const { shuffle, repeat } = getTaskbarExtraButtons();
    if (shuffle || repeat) api.taskbarMediaSetExtraButtons(shuffle, repeat).catch(() => {});
  }

  // Extra 2: KDE Connect (u otro control remoto que lea SMTC en Windows)
  // pidió saltar a una posición puntual de la barra de progreso.
  listen<number>("smtc-seek", async (event) => {
    if (isExternalControlCaptured()) return;
    const track = store.get().currentTrack;
    if (!track) return;
    const newPos = Math.min(Math.max(0, event.payload), track.duration_secs);
    setKnownPosition(newPos);
    paintSeekUI(newPos, track.duration_secs);
    await api.seekTo(newPos);
  });

  // --- Reacción a cambios de dispositivo de audio (auriculares/Bluetooth
  // conectados o desconectados, punto 55). El motor de audio abre el
  // dispositivo predeterminado UNA vez al arrancar la reproducción — si el
  // predeterminado del sistema cambia mientras suena algo, el audio sigue
  // saliendo por el dispositivo viejo hasta que se reabre el stream. ---
  let pausedByDevice = false;
  store.subscribe(() => {
    if (store.get().isPlaying) pausedByDevice = false;
  });
  listen<{ name: string; kind: "connected" | "disconnected" | "changed" }>("output-device-changed", async (event) => {
    const { name: newDeviceName, kind } = event.payload;
    // Punto M-1: "Auto EQ" (Configuración → Ecualizador) — si el nombre del
    // dispositivo nuevo coincide con un perfil AutoEq guardado, se aplica
    // solo. Es independiente de "onDeviceChange" de abajo (que decide si
    // seguir sonando o no); esto es sobre CÓMO suena, no si suena.
    if (localStorage.getItem("sonora:eqAutoSwitch") === "true" && newDeviceName) {
      api
        .matchEqProfileForDevice(newDeviceName)
        .then((profile) => {
          if (profile) {
            api.applyEqProfile(profile);
            // Punto (ronda H): sin guardarlo acá, el auto-switch solo
            // duraba hasta la próxima canción — reapplyPersistedEq() (que
            // corre después de cada canción/crossfade/reapertura de
            // dispositivo) volvía a poner el perfil VIEJO encima.
            savePersistedEqProfile(profile);
          }
        })
        .catch(() => {
          /* sin perfil para este dispositivo, o no se pudo aplicar — se
             sigue con el EQ que ya estaba puesto */
        });
    }

    // Punto 2 (novena ronda): con un dispositivo de salida fijado a mano
    // (Configuración → Reproducción), no hay "predeterminado del sistema"
    // que seguir — el dispositivo elegido no cambió, así que no tiene
    // sentido reabrir nada acá (el auto-EQ de arriba sí sigue aplicando,
    // es independiente).
    if (getOutputDevice()) return;

    // Punto 118 (ronda H): "conectar un dispositivo nuevo" y "se desconectó
    // el que sonaba" son preferencias separadas — antes vivían como una
    // sola, con "pausar" hardcodeado a no aplicar nunca en un simple
    // connect (ver comentario abajo, que sigue siendo válido para "pause").
    const behavior =
      kind === "disconnected"
        ? localStorage.getItem("sonora:onDeviceDisconnect") ?? "pause"
        : localStorage.getItem("sonora:onDeviceConnect") ?? "follow";
    if (behavior === "ignore") return;
    const s = store.get();
    if (!s.currentTrack) return;
    // Quedó en pausa por haberse ido el dispositivo: al conectar uno (y con "Reproducir ahí") se retoma
    // en el nuevo. Una pausa hecha a mano no se toca.
    const resumeAfterPause = !s.isPlaying && pausedByDevice && kind !== "disconnected" && behavior === "follow";
    if (!s.isPlaying && !resumeAfterPause) return;

    // "Pausar" solo existe como opción para cuando el dispositivo que
    // estaba sonando desapareció de verdad (auriculares que se sacan/
    // apagan) — no tiene opción equivalente en "al conectar" (no tendría
    // sentido pausar justo cuando el usuario más querría que siguiera
    // sonando, ahora en el dispositivo nuevo).
    if (behavior === "pause" && kind === "disconnected") {
      await pauseForDevice();
      return;
    }

    // "follow" (o "pause" ante un simple "connected"/"changed", que nunca
    // pausa): reabrir el stream en el dispositivo (ahora) predeterminado,
    // sin perder la posición. Un corte breve es inevitable (hay que cerrar
    // y volver a abrir el dispositivo de salida), pero sigue sonando en vez
    // de quedar pegado al dispositivo que ya no es el activo.
    const resumeAt = getInterpolatedPositionSecs();
    await reopenOutput(resumeAt, resumeAfterPause);
  });

  // --- Reabrir la salida de audio sin perder la posición ---
  // Un Bluetooth recién conectado puede tardar bastante en estar listo (negocia su perfil A2DP), así que se
  // reintenta durante unos 19 s.
  const RETRY_DELAYS_MS = [500, 800, 1200, 1800, 2500, 3000, 3000, 3000, 3000];
  let reopening = false;

  async function reopenOutput(resumeAt: number, resume = false) {
    const path = store.get().currentTrack?.path;
    if (!path || reopening) return;
    reopening = true;
    try {
      for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
        // Si mientras tanto se cambió de canción, esa ya abrió su propia salida.
        if (store.get().currentTrack?.path !== path) return;
        try {
          queuedNext = null;
          await api.reopenOutputStream(path, store.get().volume);
          if (store.get().currentTrack?.path !== path) return;
          await api.seekTo(resumeAt);
          setKnownPosition(resumeAt);
          // Un stream nuevo arma el ecualizador en blanco del lado de Rust.
          void reapplyPersistedEq();
          if (resume) {
            pausedByDevice = false;
            store.set({ isPlaying: true });
          }
          // Se respeta lo que diga el botón AHORA (se pudo pausar durante los reintentos).
          await api.setPaused(!store.get().isPlaying);
          return;
        } catch (err) {
          if (attempt === 0) console.error("Sonora: no se pudo reabrir la salida de audio:", err);
          if (attempt < RETRY_DELAYS_MS.length) await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
        }
      }
      // No hubo forma: si la salida actual está muerta, queda en pausa (play vuelve a intentarlo).
      if (await api.isOutputLost()) await pauseForDevice();
    } finally {
      reopening = false;
    }
  }

  async function pauseForDevice() {
    // Ya se respetó la preferencia: el próximo "reproducir" tiene que volver a abrir la salida, no pausar otra vez.
    lostOutputHandled = true;
    await api.setPaused(true);
    store.set({ isPlaying: false });
    pausedByDevice = true;
  }

  // La salida puede morir sin que cambie ningún dispositivo (suspender el equipo, reinicio del servidor de
  // sonido, un USB que se saca). La primera vez se respeta "al desconectar"; si después se le da a
  // reproducir, se vuelve a abrir. Devuelve true mientras no haya salida (el resto del sondeo no aplica).
  async function recoverLostOutput(): Promise<boolean> {
    const lost = await api.isOutputLost().catch(() => false);
    if (!lost) {
      lostOutputHandled = false;
      return false;
    }
    if (reopening || isSwitchingTrack) return true;
    const pauseFirst = (localStorage.getItem("sonora:onDeviceDisconnect") ?? "pause") === "pause";
    if (pauseFirst && !lostOutputHandled) {
      lostOutputHandled = true;
      await pauseForDevice();
      return true;
    }
    lostOutputHandled = true;
    // Sin esperar: los reintentos duran varios segundos y el sondeo sigue.
    void reopenOutput(getInterpolatedPositionSecs());
    return true;
  }

  // El bucle de cuadros solo corre mientras suena algo: en pausa no hay nada
  // que pintar y un bucle a 60 Hz mantenía despierto al navegador sin motivo.
  let smoothTickRunning = false;
  function smoothTick() {
    const s = store.get();
    if (!s.isPlaying || !s.currentTrack) {
      smoothTickRunning = false;
      return;
    }
    if (!anySeekDragging() && !isSwitchingTrack) {
      // Se repinta solo cuando algo se nota: la barra avanza menos de un píxel
      // por cuadro (y el texto cambia una vez por segundo), así que pintar a
      // 60 Hz era gastar CPU y GPU en dibujar lo mismo una y otra vez.
      const pos = getInterpolatedPositionSecs();
      const dur = s.currentTrack.duration_secs;
      const key = `${s.currentTrack.path}|${dur > 0 ? Math.round((pos / dur) * seekSteps()) : 0}|${Math.floor(pos)}`;
      if (key !== lastSmoothKey) {
        lastSmoothKey = key;
        paintSeekUI(pos, dur);
      }
    }
    requestAnimationFrame(smoothTick);
  }
  let lastSmoothKey = "";
  // Cuántos escalones distintos puede mostrar la barra: uno por píxel físico.
  let seekStepsCache = 2000;
  const seekStepsRO = new ResizeObserver(() => {
    const w = (seekBar.offsetWidth || seekWaveform.offsetWidth || seekReactive.offsetWidth) * (window.devicePixelRatio || 1);
    seekStepsCache = Math.max(200, Math.round(w));
    lastSmoothKey = "";
  });
  [seekBar, seekWaveform, seekReactive].forEach((n) => seekStepsRO.observe(n));
  const seekSteps = () => seekStepsCache;
  // Un cambio de tema o de estilo de la barra se tiene que ver aunque la posición no se haya movido.
  window.addEventListener("sonora:theme-applied", () => (lastSmoothKey = ""));
  function wakeSmoothTick() {
    if (smoothTickRunning) return;
    const s = store.get();
    if (!s.isPlaying || !s.currentTrack) return;
    smoothTickRunning = true;
    requestAnimationFrame(smoothTick);
  }
  store.subscribe(wakeSmoothTick);
  wakeSmoothTick();

  // Extra #11: clic derecho en la barra de reproducción abre el mismo
  // menú contextual que una canción en la biblioteca, para la canción que
  // está sonando en este momento. Se excluyen los controles de volumen y
  // el seek bar (data-no-track-ctx-menu) porque ahí un clic derecho no
  // tiene mucho sentido y podría interferir con el arrastre.
  el.addEventListener("contextmenu", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-no-track-ctx-menu]")) return;
    const current = store.get().currentTrack;
    if (!current) return;
    e.preventDefault();
    e.stopPropagation();
    showTrackContextMenu(e.clientX, e.clientY, { track: current, settingsSection: "player-bar" });
  });

  return el;
}

