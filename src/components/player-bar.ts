import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { api, type SkinControl } from "../lib/invoke";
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
import { coverImageSrc } from "../lib/cover-src";
import { getTaskbarExtraButtons } from "../lib/taskbar-buttons-config";
import { getCrossfadeOnManualSkip } from "../lib/crossfade-config";
import { getRepeatButtonMode } from "../lib/repeat-config";
import { getShortcutMap, comboFromEvent, isTypingTarget, type ShortcutActionId } from "../lib/shortcuts-config";
import { getBluetoothGestures, type SmtcButtonId } from "../lib/bluetooth-gestures-config";
import { toggleAppFullscreen } from "../lib/fullscreen";
import { openCoverLightbox } from "./cover-lightbox";
import { showTrackContextMenu } from "./track-context-menu";
import { setRating } from "../lib/ratings";
import { getCurrentTheme, findAssetImage } from "../lib/theme-engine";
import { getOutputDevice } from "../lib/output-device-config";
import { reapplyPersistedEq, savePersistedEqProfile, getPersistedEqActive, savePersistedEqActive } from "../lib/eq-store";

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
      <button class="transport__secondary" id="btn-sleep" title="Temporizador de apagado">${icon("clock", 17)}</button>
    </div>`,
  shuffle: `<button class="transport__secondary" id="btn-shuffle" title="Aleatorio">${icon("shuffle", 17)}</button>`,
  prev: `<button class="transport__secondary" id="btn-prev" title="Anterior">${icon("skipBack", 18)}</button>`,
  play: `<button class="transport__play" id="btn-play" title="Reproducir/Pausar">${icon("play", 18)}</button>`,
  next: `<button class="transport__secondary" id="btn-next" title="Siguiente">${icon("skipForward", 18)}</button>`,
  repeat: `<button class="transport__secondary" id="btn-repeat" title="Repetir">${icon("repeat", 17)}</button>`,
  cinema: `<button class="transport__secondary" id="btn-cinema" title="Modo cine / visualizador">${icon("maximize", 17)}</button>`,
};

// Punto J (skins): si el tema activo es un skin importado (Winamp/WMP) y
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
  // WMP (o Winamp sin recorte conocido): el archivo entero ES el control.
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
    <div class="now-playing-mini">
      <img class="now-playing-mini__cover" id="np-cover" alt="" />
      <div class="now-playing-mini__text">
        <div class="now-playing-mini__title" id="np-title">Nada reproduciéndose</div>
        <div class="now-playing-mini__artist" id="np-artist"></div>
        <div class="now-playing-mini__extra" id="np-extra"></div>
        <div class="now-playing-mini__album" id="np-mini-album"></div>
      </div>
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
      <div class="tooltip-wrapper" id="volume-wrapper">
        <div class="tooltip-bubble volume-popover" id="volume-popover">
          <span class="mono volume-popover__pct" id="vol-pct-label"></span>
          <div class="volume-popover__track" id="vol-track">
            <div class="volume-popover__fill" id="vol-fill"></div>
            <div class="volume-popover__thumb" id="vol-thumb"></div>
          </div>
        </div>
        <button class="transport__secondary" id="vol-icon-btn" title="Volumen (rueda del mouse para ajustar)">
          ${icon("volume2", 17)}
        </button>
      </div>
      <button class="transport__secondary" id="btn-eq" title="Ecualizador">${icon("slidersHorizontal", 17)}</button>
    </div>

    <div class="skin-layout-mini" id="skin-layout-mini" data-no-track-ctx-menu></div>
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
    if (getSeekBarStyle() === "waveform") resizeWaveformCanvas();
  }).observe(seekWaveform);
  new ResizeObserver(() => {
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
    if (getSeekBarStyle() !== "waveform") return;
    lastWaveformPct = pct;
    const w = seekWaveform.clientWidth;
    const h = seekWaveform.clientHeight || 24;
    waveformCtx.clearRect(0, 0, w, h);
    const peaks = waveformPeaksDisplay;
    const barCount = peaks.length;
    if (barCount === 0 || w === 0) return;
    // Punto 7 (reporte del usuario): antes el espacio entre barras era un
    // gap fijo de 1px y el alto siempre iba directo a `h - 4` sin forma de
    // ajustarlo — ahora ambos salen de la configuración (Configuración →
    // Extras), mismo criterio que ya tiene el mini-visualizador reactivo.
    const { amplitude, gapRatio } = getWaveformVizSettings();
    const slot = w / barCount;
    const barWidth = Math.max(1, slot * (1 - gapRatio));
    const styles = getComputedStyle(document.documentElement);
    const accentColor = styles.getPropertyValue("--color-accent-secondary").trim() || "#5ec8e0";
    const trackColor = styles.getPropertyValue("--color-border").trim() || "#33343a";
    for (let i = 0; i < barCount; i++) {
      const x = i * slot;
      const barH = Math.max(2, Math.min(h - 2, peaks[i] * amplitude * (h - 4)));
      const y = (h - barH) / 2;
      waveformCtx.fillStyle = i / barCount <= pct ? accentColor : trackColor;
      waveformCtx.fillRect(x, y, barWidth, barH);
    }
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
  let lastReactivePct = 0;

  function reactiveVizShouldRun(): boolean {
    return getSeekBarStyle() === "reactive" && store.get().isPlaying;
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
    if (getSeekBarStyle() !== "reactive") return;
    lastReactivePct = pct;
    const w = seekReactive.clientWidth;
    const h = seekReactive.clientHeight || 24;
    reactiveCtx.clearRect(0, 0, w, h);
    const barCount = reactiveBars.length;
    if (barCount === 0 || w === 0) return;
    const gap = 1.5;
    const barWidth = Math.max(1, w / barCount - gap);
    const styles = getComputedStyle(document.documentElement);
    const accentColor = styles.getPropertyValue("--color-accent-secondary").trim() || "#5ec8e0";
    const trackColor = styles.getPropertyValue("--color-border").trim() || "#33343a";
    for (let i = 0; i < barCount; i++) {
      const x = i * (w / barCount);
      const barH = Math.max(2, reactiveBars[i] * (h - 4));
      const y = (h - barH) / 2;
      reactiveCtx.fillStyle = i / barCount <= pct ? accentColor : trackColor;
      reactiveCtx.fillRect(x, y, barWidth, barH);
    }
  }

  function reactiveFrame(now: number) {
    if (!reactiveVizShouldRun()) {
      reactiveRafHandle = undefined;
      return;
    }
    const { barWidthPx, sensitivity, decaySpeed } = getReactiveVizSettings();
    // Recalculado cada cuadro (barato — drawReactive ya lee clientWidth
    // igual, ver más abajo) para que un cambio de tamaño o de la
    // configuración se refleje al toque, sin esperar a que se dispare
    // resizeReactiveCanvas() por separado.
    const barCount = computeBarCount(seekReactive.clientWidth, barWidthPx);
    if (reactiveBars.length !== barCount) reactiveBars = new Array(barCount).fill(0);
    // El audio real se pide más despacio (~30/s) que el dibujado (hasta
    // 60/s) — entre pedidos, las barras siguen animando su decaimiento
    // hacia el último valor conocido en vez de quedarse congeladas.
    if (now - lastReactiveFetchMs >= 33) {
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
            reactiveBars[i] += (target - reactiveBars[i]) * (target > reactiveBars[i] ? 0.6 : decaySpeed);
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
  const npCover = el.querySelector<HTMLImageElement>("#np-cover")!;
  npCover.classList.add("now-playing-mini__cover--clickable");
  npCover.addEventListener("click", () => {
    if (npCover.src) openCoverLightbox(npCover.src);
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
  const npMiniAlbum = el.querySelector<HTMLDivElement>("#np-mini-album")!;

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
  // Si el tema activo trae un fondo propio (main.bmp en Winamp, o lo que
  // guess_control_role identificó como "window_background" en un .wmz), se
  // usa de fondo real del panel mientras se está en modo compacto.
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

  // Punto 3 (skins de verdad): cuando el skin activo del mini-reproductor
  // trae su propio layout real (fondo + cada control en su posición real,
  // ver windows_media_wmz.rs), esto arma el mini-reproductor ENTERO con
  // eso — reemplazando el layout normal de Sonora, no solo recoloreándolo.
  const skinLayoutMini = el.querySelector<HTMLDivElement>("#skin-layout-mini")!;

  function skinControlHtml(c: SkinControl): string {
    const posStyle = `left:${c.left}px; top:${c.top}px; width:${c.width}px; height:${c.height}px;`;
    const src = convertFileSrc(c.image_path);
    if (c.sprite_rect) {
      const [x, y] = c.sprite_rect;
      return `<div class="skin-control" data-role="${c.role}" style="${posStyle} background-image:url('${src}'); background-position:-${x}px -${y}px;"></div>`;
    }
    return `<img class="skin-control" data-role="${c.role}" style="${posStyle}" src="${src}" alt="" draggable="false" />`;
  }

  function wireSkinControlStates(elm: HTMLElement, c: SkinControl) {
    const isCropped = !!c.sprite_rect;
    const setImage = (path: string | null | undefined) => {
      if (!path) return;
      const src = convertFileSrc(path);
      if (isCropped) elm.style.backgroundImage = `url('${src}')`;
      else (elm as HTMLImageElement).src = src;
    };
    if (c.hover_image_path) {
      elm.addEventListener("pointerenter", () => setImage(c.hover_image_path));
      elm.addEventListener("pointerleave", () => setImage(c.image_path));
    }
    if (c.down_image_path) {
      elm.addEventListener("pointerdown", () => setImage(c.down_image_path));
      elm.addEventListener("pointerup", () => setImage(c.hover_image_path ?? c.image_path));
    }
  }

  // Punto (cuarta ronda): el sondeo periódico de posición (más abajo) podía
  // pisar un "volver al principio" recién hecho con una respuesta que ya
  // estaba en vuelo desde ANTES del seek — sonaba un instante en la
  // posición vieja antes de corregirse solo en el próximo sondeo. Se
  // descarta cualquier respuesta de posición cuyo pedido haya salido antes
  // de este momento.
  let lastManualSeekAtMs = 0;

  // --- Ecualizador como panel flotante (punto 21) --- sacado de más abajo
  // (ver el listener real de #btn-eq) para que el botón "audio controls"/
  // "grapheq" que traen algunos skins WMP pueda abrir lo mismo — mejor que
  // un toggle invisible (eqBypass) que no se nota en ningún lado del
  // mini-reproductor con skin (punto 1, cuarta ronda).
  let eqPanel: HTMLElement | null = null;
  let closeEqOnOutside: ((e: MouseEvent) => void) | null = null;
  function closeEqPanel() {
    if (!eqPanel) return;
    eqPanel.remove();
    eqPanel = null;
    if (closeEqOnOutside) document.removeEventListener("click", closeEqOnOutside);
    closeEqOnOutside = null;
    updateSkinToggleVisuals();
  }
  function toggleEqPanel() {
    if (eqPanel) {
      closeEqPanel();
      return;
    }
    eqPanel = document.createElement("div");
    // Punto (cuarta ronda): en modo compacto/skin, el panel normal (pensado
    // para la ventana grande) ocupaba casi toda la ventanita — sin espacio
    // para nada más y con la única forma de cerrarlo siendo encontrar el
    // botón original del skin escondido detrás. Esta clase lo compacta y
    // le da su propio botón de cerrar (ver equalizer.ts/global.css).
    eqPanel.className = document.body.classList.contains("compact-mode") ? "eq-panel eq-panel--compact" : "eq-panel";
    document.body.appendChild(eqPanel);
    renderEqualizerPage(eqPanel, closeEqPanel);
    updateSkinToggleVisuals();
    closeEqOnOutside = (e: MouseEvent) => {
      if (eqPanel && !eqPanel.contains(e.target as Node) && e.target !== eqBtn) {
        closeEqPanel();
      }
    };
    setTimeout(() => document.addEventListener("click", closeEqOnOutside!), 0);
  }

  // Punto 1/3 (cuarta ronda): varios botones "extra" de un skin se
  // reasignan a un estado que se alterna (aleatorio, repetir, mute, panel
  // de EQ) pero que en el mini-reproductor con skin no tiene NINGÚN otro
  // indicador visual — sin esto, tocarlos se sentía como que no hacían
  // nada (bug real reportado: "de los botones extra solo funciona el de
  // volver"). Se guarda una referencia por rol para poder prenderles/
  // apagarles un resplandor (.skin-control--active) según el estado real.
  const skinRoleEls: Partial<Record<string, HTMLElement>> = {};
  function updateSkinToggleVisuals() {
    const s = store.get();
    skinRoleEls["playlist"]?.classList.toggle("skin-control--active", s.shuffleEnabled);
    skinRoleEls["vis_toggle"]?.classList.toggle("skin-control--active", s.repeatMode !== "off");
    skinRoleEls["mini_toggle"]?.classList.toggle("skin-control--active", s.volume === 0);
    skinRoleEls["eq_toggle"]?.classList.toggle("skin-control--active", !!eqPanel);
  }

  function wireSkinControlAction(elm: HTMLElement, role: string) {
    switch (role) {
      // Punto 1 (tercera ronda): antes ambos llamaban a playBtn.click()
      // (un toggle) — tocar "pausa" mientras YA estaba pausado volvía a
      // reproducir, en vez de no hacer nada. Cada uno ahora fuerza un solo
      // sentido; cuál de los dos se ve en pantalla lo decide
      // updateSkinPlayPauseVisibility() según el estado real.
      case "play":
        elm.addEventListener("click", async () => {
          if (!store.get().currentTrack) return;
          await api.setPaused(false);
          store.set({ isPlaying: true });
        });
        break;
      case "pause":
        elm.addEventListener("click", async () => {
          await api.setPaused(true);
          store.set({ isPlaying: false });
        });
        break;
      case "prev":
        elm.addEventListener("click", () => prevBtn.click());
        break;
      case "next":
        elm.addEventListener("click", () => nextBtn.click());
        break;
      case "stop":
        // Punto 1 (cuarta ronda): antes hacía EXACTAMENTE lo mismo que
        // pausa — "detener" en WMP de verdad también vuelve al principio
        // de la canción, no solo pausa. Sin esta diferencia, el botón
        // cuadrado se sentía como un duplicado inútil del de pausa.
        elm.addEventListener("click", async () => {
          const track = store.get().currentTrack;
          await api.setPaused(true);
          store.set({ isPlaying: false });
          if (track) {
            lastManualSeekAtMs = performance.now();
            setKnownPosition(0);
            await api.seekTo(0);
          }
        });
        break;
      case "minimize":
        elm.addEventListener("click", () => void getCurrentWindow().minimize());
        break;
      case "close":
      case "return":
        // El botón de "cerrar" (o "volver al reproductor grande", en los
        // skins que lo traen así) DIBUJADO POR EL SKIN sale del modo
        // compacto — cerrar la app entera ahí sería sorprendente, y la
        // ventana normal de Sonora ya tiene su propio botón de cerrar de
        // verdad. title-bar.ts escucha este evento.
        elm.addEventListener("click", () => window.dispatchEvent(new CustomEvent("sonora:request-exit-compact-mode")));
        break;
      // Punto 1/3 (tercera ronda): estos botones existen en el skin
      // original para cosas que Sonora no tiene en el mini-reproductor
      // (playlist embebida, panel de ecualizador, elegir visualizador) —
      // en vez de dejarlos sin hacer nada, se reasignan a la acción de
      // Sonora más cercana en espíritu.
      case "playlist":
        elm.addEventListener("click", () => {
          shuffleBtn.click();
          updateSkinToggleVisuals();
        });
        break;
      case "eq_toggle":
        // Punto 1 (cuarta ronda): antes alternaba eqBypass en silencio —
        // sin ecualizador dibujado en el mini-reproductor con skin, no
        // había forma de notar que había pasado algo. Abrir el panel
        // flotante de EQ (el mismo de la barra normal) es una acción
        // visible de verdad, más cerca en espíritu de lo que el botón
        // original de la skin hacía (abrir SUS controles de audio).
        elm.addEventListener("click", () => toggleEqPanel());
        break;
      case "vis_toggle":
        elm.addEventListener("click", () => {
          repeatBtn.click();
          updateSkinToggleVisuals();
        });
        break;
      case "mini_toggle":
        elm.addEventListener("click", () => {
          volIconBtn.click();
          updateSkinToggleVisuals();
        });
        break;
      case "seek":
        elm.addEventListener("click", async (e) => {
          const track = store.get().currentTrack;
          if (!track) return;
          const rect = elm.getBoundingClientRect();
          const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
          const secs = pct * track.duration_secs;
          setKnownPosition(secs);
          await api.seekTo(secs);
        });
        break;
      case "volume":
        elm.addEventListener("click", (e) => {
          const rect = elm.getBoundingClientRect();
          // Algunos skins tienen el volumen horizontal, otros vertical —
          // se sigue el lado más largo del control.
          const horizontal = rect.width >= rect.height;
          const pct = horizontal
            ? (e.clientX - rect.left) / rect.width
            : 1 - (e.clientY - rect.top) / rect.height;
          setVolume(Math.min(1, Math.max(0, pct)));
        });
        break;
      default:
        break; // "unknown": se dibuja, pero no hace nada al hacer clic
    }
  }

  // Punto 1 (tercera ronda): en varios skins, play y pausa son botones
  // SEPARADOS que existen los dos al mismo tiempo en el layout — WMP
  // muestra solo el que corresponde según si está sonando o no. Se
  // recuerdan acá para poder alternar cuál se ve en updateSkinPlayPause.
  let skinPlayEl: HTMLElement | null = null;
  let skinPauseEl: HTMLElement | null = null;

  function updateSkinPlayPauseVisibility(isPlaying: boolean) {
    if (skinPlayEl) skinPlayEl.style.display = isPlaying ? "none" : "";
    if (skinPauseEl) skinPauseEl.style.display = isPlaying ? "" : "none";
  }

  // Punto 5 (tercera ronda): Ctrl+Scroll agranda/achica el mini-reproductor
  // con skin — muchos son chiquitos (pensados para pantallas de hace 20
  // años). Nunca por debajo de 1x (el tamaño nativo del skin): más chico
  // que eso ya no se puede leer nada.
  const MIN_SKIN_SCALE = 1;
  const MAX_SKIN_SCALE = 3;
  let skinScale = Math.min(MAX_SKIN_SCALE, Math.max(MIN_SKIN_SCALE, Number(localStorage.getItem("sonora:miniSkinScale") ?? "1") || 1));
  let skinResizeDebounce: number | undefined;

  function applySkinScale() {
    const layout = getCurrentTheme()?.skin_layout;
    if (!layout) return;
    skinLayoutMini.style.transform = `scale(${skinScale})`;
    skinLayoutMini.style.transformOrigin = "top left";
    // Punto 6 (cuarta ronda): "pixelated" a más de 1.5x deja íconos
    // chiquitos hechos bloques gigantes — un remuestreo suave se ve mejor
    // a esa escala (ver la clase en global.css).
    skinLayoutMini.classList.toggle("is-scaled-up", skinScale > 1.5);
    window.clearTimeout(skinResizeDebounce);
    skinResizeDebounce = window.setTimeout(() => {
      void getCurrentWindow().setSize(
        new LogicalSize(Math.round(layout.width * skinScale), Math.round(layout.height * skinScale))
      );
    }, 80);
  }
  skinLayoutMini.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey || !getCurrentTheme()?.skin_layout) return;
      e.preventDefault();
      skinScale = Math.min(MAX_SKIN_SCALE, Math.max(MIN_SKIN_SCALE, skinScale + (e.deltaY < 0 ? 0.08 : -0.08)));
      localStorage.setItem("sonora:miniSkinScale", String(skinScale));
      applySkinScale();
    },
    { passive: false }
  );

  // Punto 5 (cuarta ronda): "qué está sonando" encima del skin — ver
  // .skin-nowplaying en global.css (aparece solo al pasar el mouse, igual
  // que el popup que anemone ya traía originalmente para esto mismo).
  const skinNowPlaying = document.createElement("div");
  skinNowPlaying.className = "skin-nowplaying";
  skinNowPlaying.innerHTML = `<div class="skin-nowplaying__title" id="skin-np-title"></div><div class="skin-nowplaying__artist" id="skin-np-artist"></div>`;
  const skinNpTitle = skinNowPlaying.querySelector<HTMLDivElement>("#skin-np-title")!;
  const skinNpArtist = skinNowPlaying.querySelector<HTMLDivElement>("#skin-np-artist")!;

  // Punto (séptima ronda): las skins de WMP de verdad ya no las imita
  // Sonora — se las pasa al Windows Media Player legacy real (ver
  // title-bar.ts, `tryEnterLegacyWmpMode`), que es quien mejor las sabe
  // dibujar (con animación y sonido incluidos, sin reinventar nada de eso
  // acá). Esto de abajo queda como aproximación de color/posiciones fijas
  // nada más — para cuando el skin no es de WMP, o como resguardo si
  // `enter_legacy_wmp_mode` fallara (WMP no instalado, etc).
  function applyFlatSkinLayout() {
    const layout = getCurrentTheme()?.skin_layout ?? null;
    document.body.classList.toggle("has-skin-layout", !!layout);
    skinLayoutMini.innerHTML = "";
    skinLayoutMini.style.transform = "";
    skinPlayEl = null;
    skinPauseEl = null;
    for (const key of Object.keys(skinRoleEls)) delete skinRoleEls[key];
    if (!layout) return;

    skinLayoutMini.style.width = `${layout.width}px`;
    skinLayoutMini.style.height = `${layout.height}px`;

    const bgHtml = layout.background_image_path
      ? `<img class="skin-control skin-control--bg" data-tauri-drag-region style="left:0px; top:0px; width:${layout.width}px; height:${layout.height}px;" src="${convertFileSrc(layout.background_image_path)}" alt="" draggable="false" />`
      : "";
    skinLayoutMini.innerHTML = bgHtml + layout.controls.map(skinControlHtml).join("");
    skinLayoutMini.appendChild(skinNowPlaying);

    // Punto (cuarta ronda, diagnóstico): si la imagen de fondo del skin no
    // carga por lo que sea, hasta ahora quedaba invisible y se veía "un
    // color sólido" sin ninguna pista de qué pasó — no se distinguía de
    // otras causas posibles. Esto lo hace IMPOSIBLE de confundir: si falla
    // la carga, se ve clarísimo (rayado rojo + aviso) en vez de quedar en
    // silencio.
    const bgImg = skinLayoutMini.querySelector<HTMLImageElement>(".skin-control--bg");
    if (bgImg) {
      bgImg.addEventListener("error", () => {
        console.error("Sonora: no se pudo cargar el fondo del skin:", bgImg.src);
        bgImg.classList.add("skin-control--bg-failed");
      });
    }

    const controlEls = skinLayoutMini.querySelectorAll<HTMLElement>("[data-role]");
    controlEls.forEach((elm, i) => {
      const control = layout.controls[i];
      wireSkinControlStates(elm, control);
      wireSkinControlAction(elm, control.role);
      if (control.role === "play") skinPlayEl = elm;
      else if (control.role === "pause") skinPauseEl = elm;
      else if (!skinRoleEls[control.role]) skinRoleEls[control.role] = elm;
    });
    updateSkinPlayPauseVisibility(store.get().isPlaying);
    updateSkinToggleVisuals();
    applySkinScale();
  }
  applyFlatSkinLayout();
  window.addEventListener("sonora:theme-applied", applyFlatSkinLayout);

  function renderTransport(state: ReturnType<typeof store.get>) {
    syncReactiveViz();
    updateSkinPlayPauseVisibility(state.isPlaying);
    updateSkinToggleVisuals();
    const playSkin = skinAssetHtml(state.isPlaying ? "pause_button" : "play_button");
    playBtn.innerHTML = playSkin ?? (state.isPlaying ? icon("pause", 18) : icon("play", 18));
    playBtn.classList.toggle("has-skin-sprite", !!playSkin);
    // Punto 17: el triángulo de "play" no es simétrico como las barras de
    // "pause" — su masa visual queda concentrada a la izquierda de su propio
    // cuadro (aunque el cuadro en sí esté centrado), así que ópticamente se
    // ve corrido hacia la izquierda dentro del botón circular. Se corrige
    // solo para el triángulo; "pause" ya se ve centrado tal cual.
    playBtn.classList.toggle("transport__play--optical-nudge", !playSkin && !state.isPlaying);
    shuffleBtn.classList.toggle("is-active", state.shuffleEnabled);
    repeatBtn.classList.toggle("is-active", state.repeatMode !== "off");
    repeatBtn.innerHTML = icon(state.repeatMode === "one" ? "music" : "repeat", 17);
    // Punto 3/145: la vista previa de la barra de tareas necesita que se le
    // avise cada vez que cualquiera de los dos cambia — a diferencia del
    // resto de este bloque, no tiene forma de leer el estado del store por
    // su cuenta (es un botón nativo de Windows, no HTML).
    api.taskbarMediaSetActionStates(state.shuffleEnabled, state.repeatMode !== "off").catch(() => {});

    const track = state.currentTrack;
    if (track) {
      npTitle.textContent = track.title ?? track.path.split(/[\\/]/).pop() ?? "";
      npArtist.textContent = track.artist ?? "";
      npCover.src = coverImageSrc(track);
      npCover.style.visibility = track.cover_cache_path ? "visible" : "hidden";
      renderExtraInfo(track);
      seekTotal.textContent = formatTime(track.duration_secs);
      paintSeekUI(getInterpolatedPositionSecs(), track.duration_secs);
      skinNpTitle.textContent = track.title ?? track.path.split(/[\\/]/).pop() ?? "";
      skinNpArtist.textContent = track.artist ?? "";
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
      npTitle.textContent = "Nada reproduciéndose";
      npArtist.textContent = "";
      npExtra.textContent = "";
      npCover.style.visibility = "hidden";
      seekFill.style.width = "0%";
      seekHandle.style.left = "0%";
      skinNpTitle.textContent = "Nada reproduciéndose";
      skinNpArtist.textContent = "";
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
    if (fields.album && track.album) parts.push(`<span class="np-extra__link" data-nav="album">${track.album}</span>`);
    if (fields.year && track.year) parts.push(String(track.year));
    if (fields.genre && track.genre) parts.push(`<span class="np-extra__link" data-nav="genre">${track.genre}</span>`);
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

  playBtn.addEventListener("click", async () => {
    const s = store.get();
    if (!s.currentTrack) return;
    const nextPaused = s.isPlaying;
    await api.setPaused(nextPaused);
    store.set({ isPlaying: !nextPaused });
  });

  async function playTrackObj(
    track: NonNullable<ReturnType<typeof store.get>["currentTrack"]>,
    manual = true
  ) {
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
      await api.crossfadeTo(track.path, crossfadeSecs, s.volume);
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
      await api.playTrack(track.path, store.get().volume);
      store.set({ currentTrack: track, isPlaying: true });
      setKnownPosition(0);
      isSwitchingTrack = false;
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

  // Punto 12 (novena ronda): la biblioteca (doble clic en una fila) dispara
  // esto en vez de llamar a api.playTrack por su cuenta — así comparte el
  // mismo tratamiento que "siguiente"/"anterior" (difuminado de portada,
  // barra congelada mientras se abre el dispositivo).
  window.addEventListener("sonora:play-track-request", (e) => {
    const track = (e as CustomEvent<NonNullable<ReturnType<typeof store.get>["currentTrack"]>>).detail;
    if (track) void playTrackObj(track);
  });

  prevBtn.addEventListener("click", async () => {
    const t = prevQueueTrack();
    if (t) await playTrackObj(t);
  });
  nextBtn.addEventListener("click", async () => {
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

  function stopSleepTimer() {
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
    window.clearTimeout(sleepTimeoutHandle);
    window.clearInterval(sleepIntervalHandle);
    sleepTargetAtMs = null;
    sleepBtn.classList.add("is-active");
    sleepDialLabel.textContent = "Al terminar";
    paintSleepDial(0);
    window.addEventListener("sonora:track-ended-once", async function onEnd() {
      await api.setPaused(true);
      store.set({ isPlaying: false });
      stopSleepTimer();
      window.removeEventListener("sonora:track-ended-once", onEnd);
    });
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
  // Punto (novena ronda), robustez: sin esto, si una vuelta de este
  // intervalo tarda más de 500ms en resolver (IPC lento puntual), la
  // siguiente vuelta programada podía arrancar ENCIMA de la anterior
  // todavía corriendo — dos llamadas a `nextQueueTrack()` superpuestas
  // avanzan la cola dos veces en vez de una. Con este guard, una vuelta que
  // sigue en curso simplemente se salta la siguiente en vez de solaparse.
  let tickRunning = false;
  setInterval(async () => {
    if (tickRunning) return;
    tickRunning = true;
    try {
      await runPositionTick();
    } finally {
      tickRunning = false;
    }
  }, 500);

  async function runPositionTick() {
    const s = store.get();
    // Bug real (reporte del usuario): faltaba este chequeo — con la
    // canción actual cargada pero en pausa (ej. al restaurar la sesión con
    // "retomar reproducción" desactivado), este poll de todos modos seguía
    // corriendo cada 500ms y llegaba hasta la detección de fin de canción /
    // disparo de crossfade más abajo, que si se cumplía arrancaba la
    // reproducción de la próxima canción sin que nadie lo pidiera.
    if (!s.currentTrack || !s.isPlaying) return;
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

    const crossfadeSecs = Number(localStorage.getItem("sonora:crossfadeSecs") ?? "0");
    const remaining = s.currentTrack.duration_secs - getInterpolatedPositionSecs();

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
        window.dispatchEvent(new CustomEvent("sonora:track-ended-once"));
        const next = nextQueueTrack();
        if (next) {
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
    if (event.payload === "play-pause") playBtn.click();
    else if (event.payload === "next") nextBtn.click();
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
    const action = getBluetoothGestures()[button];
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
        ? localStorage.getItem("sonora:onDeviceDisconnect") ?? "follow"
        : localStorage.getItem("sonora:onDeviceConnect") ?? "follow";
    if (behavior === "ignore") return;
    const s = store.get();
    if (!s.isPlaying || !s.currentTrack) return;

    // "Pausar" solo existe como opción para cuando el dispositivo que
    // estaba sonando desapareció de verdad (auriculares que se sacan/
    // apagan) — no tiene opción equivalente en "al conectar" (no tendría
    // sentido pausar justo cuando el usuario más querría que siguiera
    // sonando, ahora en el dispositivo nuevo).
    if (behavior === "pause" && kind === "disconnected") {
      await api.setPaused(true);
      store.set({ isPlaying: false });
      return;
    }

    // "follow" (o "pause" ante un simple "connected"/"changed", que nunca
    // pausa): reabrir el stream en el dispositivo (ahora) predeterminado,
    // sin perder la posición. Un corte breve es inevitable (hay que cerrar
    // y volver a abrir el dispositivo de salida), pero sigue sonando en vez
    // de quedar pegado al dispositivo que ya no es el activo.
    const resumeAt = getInterpolatedPositionSecs();
    // Punto 7 (ronda C): un Bluetooth recién conectado puede tardar bastante
    // más de un segundo en terminar de negociar su perfil A2DP — con un
    // único reintento a los 800ms, un auricular lento seguía fallando las
    // dos veces y la canción quedaba pegada al dispositivo viejo hasta que,
    // de pura casualidad, pasaba tiempo suficiente (cambiar de canción,
    // que dispara su propio play_file desde cero) para que ya estuviera
    // listo.
    // Bug real (reporte del usuario): con la ventana de ~6s de antes,
    // algunos auriculares seguían sin estar listos a tiempo — la canción
    // quedaba pegada al dispositivo viejo hasta el próximo cambio de
    // canción (que arranca de cero, sin límite de reintentos). El camino de
    // "reabrir" y el de "canción nueva" abren el dispositivo exactamente
    // igual del lado de Rust (misma resolución de "cuál es el default
    // real"), así que no es una rama de código distinta — es pura
    // negociación A2DP lenta. Ventana bastante más generosa, ~19s en total.
    async function tryReopen(): Promise<boolean> {
      try {
        await api.reopenOutputStream(s.currentTrack!.path, s.volume);
        await api.seekTo(resumeAt);
        setKnownPosition(resumeAt);
        // Punto (ronda H): reabrir el stream también arma un EqEngine en
        // blanco del lado de Rust — sin esto, el perfil quedaba resetado
        // justo después de reconectar un dispositivo.
        void reapplyPersistedEq();
        return true;
      } catch (err) {
        console.error("Sonora: no se pudo reabrir el stream en el nuevo dispositivo de salida:", err);
        return false;
      }
    }
    const RETRY_DELAYS_MS = [500, 800, 1200, 1800, 2500, 3000, 3000, 3000, 3000];
    for (const delayMs of RETRY_DELAYS_MS) {
      if (await tryReopen()) return;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    await tryReopen();
  });

  function smoothTick() {
    const s = store.get();
    if (s.isPlaying && s.currentTrack && !anySeekDragging() && !isSwitchingTrack) {
      paintSeekUI(getInterpolatedPositionSecs(), s.currentTrack.duration_secs);
    }
    requestAnimationFrame(smoothTick);
  }
  requestAnimationFrame(smoothTick);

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
    showTrackContextMenu(e.clientX, e.clientY, { track: current });
  });

  return el;
}

