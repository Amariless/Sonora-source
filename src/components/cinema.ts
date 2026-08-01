import { api, type SyncedLyrics } from "../lib/invoke";
import { store, getInterpolatedPositionSecs, setKnownPosition, setShuffleEnabled } from "../lib/store";
import { icon } from "../lib/icons";
import {
  getCinemaSettings,
  saveCinemaSettings,
  getLastPresetName,
  saveLastPresetName,
  type CinemaTransportExtraId,
} from "../lib/cinema-config";
import { loadLyricsForTrack, buildLyricsDisplayLines, type LyricsDisplayLine } from "../lib/lyrics-loader";
import { toggleAppFullscreen, exitAppFullscreen } from "../lib/fullscreen";
import { coverImageSrc } from "../lib/cover-src";

// butterchurn: puerto en WebGL de MilkDrop, con miles de presets libres de
// la comunidad de Winamp/MilkDrop — la alternativa abierta que reemplaza a
// "tomar" los visualizadores cerrados de Poweramp (ver conversación).
import butterchurn from "butterchurn";
import butterchurnPresets from "butterchurn-presets";

export function createCinemaMode(): { open: () => void; close: () => void } {
  let el: HTMLElement | null = null;
  let audioCtx: AudioContext | null = null;
  let visualizer: ReturnType<typeof butterchurn.createVisualizer> | null = null;
  let rafId = 0;
  let currentLyrics: SyncedLyrics | null = null;
  let lyricsMode: "synced" | "percent" | "none" = "none";
  let lastActiveLyricIdx = -1;
  let lyricsDisplayLines: LyricsDisplayLine[] = [];
  let controlsHidden = false;
  let cinemaUnsubscribe: (() => void) | null = null;
  let latestPcm: Float32Array = new Float32Array();
  let visualizerPollHandle: number | undefined;

  function hideControls() {
    controlsHidden = true;
    el?.classList.add("controls-hidden");
  }
  function showControls() {
    controlsHidden = false;
    el?.classList.remove("controls-hidden");
  }

  let autoHideTimer: number | undefined;
  let autoSwitchTimer: number | undefined;

  function setupAutoSwitch() {
    window.clearInterval(autoSwitchTimer);
    const { autoSwitchMode, autoSwitchIntervalSecs } = getCinemaSettings();
    if (autoSwitchMode === "time" && autoSwitchIntervalSecs > 0) {
      autoSwitchTimer = window.setInterval(() => cyclePreset(1), autoSwitchIntervalSecs * 1000);
    }
  }

  function armAutoHideTimer() {
    showControls();
    window.clearTimeout(autoHideTimer);
    const { autoHideSecs } = getCinemaSettings();
    if (autoHideSecs <= 0) return; // 0 = nunca ocultar
    autoHideTimer = window.setTimeout(hideControls, autoHideSecs * 1000);
  }

  function setupAutoHide() {
    armAutoHideTimer();
    el?.addEventListener("mousemove", () => {
      const { wakeMode } = getCinemaSettings();
      if (wakeMode === "move" || controlsHidden) armAutoHideTimer();
    });
    el?.addEventListener("click", () => {
      const { wakeMode } = getCinemaSettings();
      if (wakeMode === "click" || controlsHidden) armAutoHideTimer();
    });
  }

  // Punto 40: los botones de transporte/controles pueden, además de
  // ocultarse con el auto-hide, quedar siempre semi-transparentes o
  // siempre opacos — se aplica como clase modificadora en el contenedor.
  function applyOpacityMode() {
    if (!el) return;
    const { opacityMode } = getCinemaSettings();
    el.classList.remove("cinema--opacity-semi", "cinema--opacity-opaque");
    if (opacityMode === "semiAlways") el.classList.add("cinema--opacity-semi");
    else if (opacityMode === "opaqueAlways") el.classList.add("cinema--opacity-opaque");
  }

  function applyLyricsFontScale(scale: number) {
    el?.style.setProperty("--cinema-lyrics-scale", String(scale));
  }

  // Punto 15: antes no se podía saber de quién era la canción con el modo
  // cine abierto — se oculta junto con el resto de controles (mismo grupo
  // CSS que .cinema__controls/.cinema__transport).
  function updateNowPlayingLabel() {
    const track = store.get().currentTrack;
    const titleEl = el?.querySelector<HTMLDivElement>("#cinema-np-title");
    const artistEl = el?.querySelector<HTMLDivElement>("#cinema-np-artist");
    if (titleEl) titleEl.textContent = track?.title ?? track?.path.split(/[\\/]/).pop() ?? "";
    if (artistEl) artistEl.textContent = track?.artist ?? "";
    updateCoverStage();
  }

  // Punto 135: "Modo Ahora Suena" — reutiliza el mismo botón de "difuminar/
  // quitar fondo" (viz-visibility) que ya existía: en vez de dejar la
  // pantalla en negro cuando el visualizador se oculta del todo, muestra la
  // portada de la canción actual, grande y centrada, sobre una versión
  // difuminada de sí misma de fondo — como el "ahora suena" de cualquier
  // reproductor moderno.
  function updateCoverStage() {
    const track = store.get().currentTrack;
    const bg = el?.querySelector<HTMLDivElement>("#cinema-cover-bg");
    const art = el?.querySelector<HTMLImageElement>("#cinema-cover-art");
    if (!bg || !art) return;
    art.classList.toggle("is-vinyl", getCinemaSettings().vinylCoverEnabled);
    if (!track?.cover_cache_path) {
      bg.style.backgroundImage = "";
      art.src = "";
      return;
    }
    const src = coverImageSrc(track);
    bg.style.backgroundImage = `url('${src}')`;
    art.src = src;
  }

  function transportExtraButtonHtml(extraId: CinemaTransportExtraId): string {
    if (extraId === "shuffle") {
      return `<button class="cinema__transport-btn" id="cinema-shuffle" title="Aleatorio">${icon("shuffle", 16)}</button>`;
    }
    return `<button class="cinema__transport-btn" id="cinema-repeat" title="Repetir">${icon("repeat", 16)}</button>`;
  }

  function buildDom() {
    const { transportExtras, transportSide } = getCinemaSettings();
    const extrasHtml = transportExtras.map(transportExtraButtonHtml).join("");

    el = document.createElement("div");
    el.className = "cinema";
    el.innerHTML = `
      <div class="cinema__drag-region" data-tauri-drag-region></div>
      <div class="cinema__visualizer">
        <canvas id="cinema-canvas"></canvas>
        <div class="cinema__cover-stage" id="cinema-cover-stage">
          <div class="cinema__cover-stage-bg" id="cinema-cover-bg"></div>
          <img class="cinema__cover-stage-art" id="cinema-cover-art" alt="" />
        </div>
        <div class="cinema__lyrics" id="cinema-lyrics"></div>
      </div>
      <div class="cinema__transport cinema__transport--${transportSide}">
        <div class="cinema__transport-buttons">
          <button class="cinema__transport-btn" id="cinema-prev" title="Anterior">${icon("skipBack", 18)}</button>
          <button class="cinema__transport-btn" id="cinema-play" title="Reproducir/Pausar">${icon("play", 18)}</button>
          <button class="cinema__transport-btn" id="cinema-next" title="Siguiente">${icon("skipForward", 18)}</button>
          ${extrasHtml}
        </div>
        <div class="cinema__transport-seek" id="cinema-seek-bar">
          <div class="cinema__transport-seek-track"></div>
          <div class="cinema__transport-seek-fill" id="cinema-seek-fill"></div>
        </div>
      </div>
      <div class="cinema__now-playing" id="cinema-now-playing">
        <div class="cinema__now-playing-title" id="cinema-np-title"></div>
        <div class="cinema__now-playing-artist" id="cinema-np-artist"></div>
      </div>
      <div class="cinema__controls">
        <button class="cinema__chip" id="preset-list-btn" title="Ver todos los visualizadores">${icon("listVideo", 15)}</button>
        <button class="cinema__chip" id="preset-prev" title="Preset anterior">${icon("chevronLeft", 15)}</button>
        <button class="cinema__chip" id="preset-next" title="Siguiente preset">${icon("chevronRight", 15)}</button>
        <button class="cinema__chip" id="preset-like" title="Me gusta este visualizador">${icon("thumbsUp", 15)}</button>
        <button class="cinema__chip" id="preset-favonly" title="Ciclar solo entre favoritos">${icon("star", 15)}</button>
        <button class="cinema__chip" id="viz-visibility" title="Difuminar / quitar fondo">${icon("eyeOff", 15)}</button>
        <button class="cinema__chip is-active" id="lyrics-toggle" title="Letra">${icon("music", 14)}</button>
        <button class="cinema__chip" id="close-cinema" title="Salir (Esc)">${icon("x", 15)}</button>
      </div>
      <div class="cinema__preset-list" id="preset-list"></div>
    `;
    document.body.appendChild(el);

    const canvas = el.querySelector<HTMLCanvasElement>("#cinema-canvas")!;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    el.querySelector("#cinema-play")!.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelector<HTMLButtonElement>("#btn-play")?.click();
    });
    el.querySelector("#cinema-prev")!.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelector<HTMLButtonElement>("#btn-prev")?.click();
    });
    el.querySelector("#cinema-next")!.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelector<HTMLButtonElement>("#btn-next")?.click();
    });
    el.querySelector<HTMLDivElement>("#cinema-seek-bar")!.addEventListener("click", async (e) => {
      e.stopPropagation();
      const track = store.get().currentTrack;
      if (!track) return;
      const bar = e.currentTarget as HTMLDivElement;
      const rect = bar.getBoundingClientRect();
      const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const newPos = pct * track.duration_secs;
      setKnownPosition(newPos);
      await api.seekTo(newPos);
    });
    el.querySelector("#cinema-shuffle")?.addEventListener("click", (e) => {
      e.stopPropagation();
      setShuffleEnabled(!store.get().shuffleEnabled);
    });
    el.querySelector("#cinema-repeat")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const modes: Array<"off" | "all" | "one"> = ["off", "all", "one"];
      const next = modes[(modes.indexOf(store.get().repeatMode) + 1) % modes.length];
      store.set({ repeatMode: next });
    });

    let lastTrackPathForLyrics = store.get().currentTrack?.path ?? null;
    cinemaUnsubscribe = store.subscribe((s) => {
      const playBtn = el?.querySelector<HTMLButtonElement>("#cinema-play");
      if (playBtn) playBtn.innerHTML = icon(s.isPlaying ? "pause" : "play", 18);
      el?.querySelector<HTMLImageElement>("#cinema-cover-art")?.classList.toggle("is-playing", s.isPlaying);

      const shuffleBtn = el?.querySelector<HTMLButtonElement>("#cinema-shuffle");
      shuffleBtn?.classList.toggle("is-active", s.shuffleEnabled);
      const repeatBtn = el?.querySelector<HTMLButtonElement>("#cinema-repeat");
      if (repeatBtn) {
        repeatBtn.classList.toggle("is-active", s.repeatMode !== "off");
        repeatBtn.innerHTML = icon(s.repeatMode === "one" ? "music" : "repeat", 16);
      }

      const newPath = s.currentTrack?.path ?? null;
      if (newPath !== lastTrackPathForLyrics) {
        lastTrackPathForLyrics = newPath;
        loadLyricsForCurrentTrack();
        updateNowPlayingLabel();
        if (getCinemaSettings().autoSwitchMode === "track") cyclePreset(1);
      }
    });
    const initialPlayBtn = el.querySelector<HTMLButtonElement>("#cinema-play")!;
    initialPlayBtn.innerHTML = icon(store.get().isPlaying ? "pause" : "play", 18);
    updateNowPlayingLabel();
    el.querySelector<HTMLImageElement>("#cinema-cover-art")?.classList.toggle("is-playing", store.get().isPlaying);
    el.querySelector("#cinema-shuffle")?.classList.toggle("is-active", store.get().shuffleEnabled);
    const initialRepeatBtn = el.querySelector<HTMLButtonElement>("#cinema-repeat");
    if (initialRepeatBtn) {
      initialRepeatBtn.classList.toggle("is-active", store.get().repeatMode !== "off");
      initialRepeatBtn.innerHTML = icon(store.get().repeatMode === "one" ? "music" : "repeat", 16);
    }

    el.querySelector("#close-cinema")!.addEventListener("click", close);
    el.querySelector("#preset-next")!.addEventListener("click", () => cyclePreset(1));
    el.querySelector("#preset-prev")!.addEventListener("click", () => cyclePreset(-1));
    el.querySelector("#preset-like")!.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleLikeCurrentPreset();
    });
    el.querySelector("#preset-favonly")!.addEventListener("click", (e) => {
      e.stopPropagation();
      favoritesOnly = !favoritesOnly;
      el?.querySelector("#preset-favonly")?.classList.toggle("is-active", favoritesOnly);
    });
    el.querySelector("#viz-visibility")!.addEventListener("click", (e) => {
      e.stopPropagation();
      cycleVisualizerVisibility();
    });
    el.querySelector("#preset-list-btn")!.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePresetList();
    });
    el.querySelector("#lyrics-toggle")!.addEventListener("click", toggleLyricsVisibility);

    applyOpacityMode();
    applyLyricsFontScale(getCinemaSettings().lyricsFontScale);

    // Punto 31: sin botón de "ocultar controles" — se ocultan solos tras
    // un tiempo configurable, y vuelven con clic o con mover el mouse
    // (también configurable cuál de las dos).
    setupAutoHide();
    // Punto 35: auto-cambio de visualizador (manual / por tiempo / por
    // cambio de canción — este último se dispara en el store.subscribe de
    // arriba, cuando cambia el path de la canción actual).
    setupAutoSwitch();
    el.addEventListener(
      "wheel",
      (e) => {
        // Punto 5 (décima ronda), bug real: esto capturaba CUALQUIER
        // scroll dentro del modo cine para mover el volumen — incluido el
        // que pasa arriba del propio menú de presets de visualizador
        // (`.cinema__preset-list`, que tiene su scroll nativo de toda la
        // vida). Con el preventDefault de acá pisando todo, ese scroll
        // nunca le llegaba a la lista. Si el mouse está sobre la lista, se
        // la deja scrollear normal en vez de tocar el volumen.
        if ((e.target as HTMLElement).closest(".cinema__preset-list")) return;
        e.preventDefault();
        if (e.ctrlKey) {
          // Punto 16: Ctrl+Scroll cambia el tamaño de la letra en vez del
          // volumen.
          const { lyricsFontScale } = getCinemaSettings();
          const next = Math.min(1.8, Math.max(0.6, lyricsFontScale + (e.deltaY < 0 ? 0.05 : -0.05)));
          saveCinemaSettings({ lyricsFontScale: next });
          applyLyricsFontScale(next);
          return;
        }
        // Punto 34: scroll en cualquier parte del visualizador controla el volumen.
        const current = store.get().volume;
        const nextVol = Math.min(1, Math.max(0, current + (e.deltaY < 0 ? 0.05 : -0.05)));
        store.set({ volume: nextVol });
        api.setVolume(nextVol);
      },
      { passive: false }
    );

    // Punto 3: doble clic en un espacio vacío del visualizador (no en un
    // botón/control) entra a pantalla completa.
    el.addEventListener("dblclick", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("button, .cinema__preset-list")) return;
      void toggleAppFullscreen();
    });

    window.addEventListener("keydown", onKeydown);
    window.addEventListener("resize", onResize);
    window.addEventListener("sonora:track-metadata-updated", onMetadataUpdated);

    setupVisualizer(canvas);
    loadLyricsForCurrentTrack();
    tick();
  }

  let presetKeys: string[] = [];
  let presetIndex = 0;
  let favoritesOnly = false;
  let visualizerVisibility: "normal" | "blurred" | "hidden" = "normal";

  const LIKED_PRESETS_KEY = "sonora:likedPresets";
  function getLikedPresets(): Set<string> {
    try {
      return new Set(JSON.parse(localStorage.getItem(LIKED_PRESETS_KEY) ?? "[]"));
    } catch {
      return new Set();
    }
  }
  function saveLikedPresets(set: Set<string>) {
    localStorage.setItem(LIKED_PRESETS_KEY, JSON.stringify([...set]));
  }

  function updatePresetNameUI() {
    const listBtn = el?.querySelector<HTMLButtonElement>("#preset-list-btn");
    const likeBtn = el?.querySelector<HTMLButtonElement>("#preset-like");
    if (!listBtn || presetKeys.length === 0) return;
    const name = presetKeys[presetIndex];
    listBtn.title = `Visualizador actual: ${name} (ver todos)`;
    const liked = getLikedPresets().has(name);
    likeBtn?.classList.toggle("is-active", liked);
  }

  function toggleLikeCurrentPreset() {
    if (presetKeys.length === 0) return;
    const name = presetKeys[presetIndex];
    const liked = getLikedPresets();
    if (liked.has(name)) liked.delete(name);
    else liked.add(name);
    saveLikedPresets(liked);
    updatePresetNameUI();
  }

  // Difuminar o quitar por completo el fondo del visualizador, para cuando
  // se quiere que solo quede la letra (o nada) en pantalla.
  function cycleVisualizerVisibility() {
    const canvas = el?.querySelector<HTMLCanvasElement>("#cinema-canvas");
    const btn = el?.querySelector<HTMLButtonElement>("#viz-visibility");
    const coverStage = el?.querySelector<HTMLDivElement>("#cinema-cover-stage");
    if (!canvas) return;
    const order: typeof visualizerVisibility[] = ["normal", "blurred", "hidden"];
    visualizerVisibility = order[(order.indexOf(visualizerVisibility) + 1) % order.length];
    canvas.classList.toggle("is-blurred", visualizerVisibility === "blurred");
    canvas.classList.toggle("is-hidden-viz", visualizerVisibility === "hidden");
    // Punto 135: "Modo Ahora Suena" — con el fondo del todo oculto, mostrar
    // la portada de la canción en vez de dejar la pantalla en negro.
    coverStage?.classList.toggle("is-visible", visualizerVisibility === "hidden");
    if (visualizerVisibility === "hidden") updateCoverStage();
    // Punto 52: el ícono refleja el estado actual en vez de quedarse
    // siempre igual, para que se note de un vistazo qué modo está activo.
    if (btn) {
      const iconByState = { normal: "eye", blurred: "eyeDashed", hidden: "eyeClosed" } as const;
      const titleByState = {
        normal: "Fondo visible (clic para difuminar)",
        blurred: "Fondo difuminado (clic para ocultar)",
        hidden: "Fondo oculto (clic para mostrar)",
      } as const;
      btn.innerHTML = icon(iconByState[visualizerVisibility], 15);
      btn.title = titleByState[visualizerVisibility];
    }
  }

  // Punto 6 (ronda H): el clic afuera de la lista nunca la cerraba (nada
  // escuchaba clics fuera de ella) — se agrega acá, en fase de captura para
  // no depender de que ningún otro handler haga/no haga stopPropagation.
  function onDocClickClosePresetList(e: MouseEvent) {
    const list = el?.querySelector<HTMLDivElement>("#preset-list");
    const btn = el?.querySelector<HTMLButtonElement>("#preset-list-btn");
    if (!list) return;
    if (list.contains(e.target as Node) || btn === e.target) return;
    closePresetList();
  }

  function closePresetList() {
    el?.querySelector<HTMLDivElement>("#preset-list")?.classList.remove("is-visible");
    document.removeEventListener("click", onDocClickClosePresetList, { capture: true });
  }

  function renderPresetListResults(searchTerm: string) {
    const list = el?.querySelector<HTMLDivElement>("#preset-list");
    const results = list?.querySelector<HTMLDivElement>("#preset-list-results");
    if (!list || !results) return;
    const liked = getLikedPresets();
    // Punto 53: el filtro "ciclar solo entre favoritos" solo afectaba a
    // las flechas siguiente/anterior — la lista completa seguía mostrando
    // TODOS los presets, favoritos y no favoritos mezclados. Ahora, con el
    // filtro activo, la lista también se limita a los favoritos.
    let visibleNames = favoritesOnly && liked.size > 0 ? presetKeys.filter((name) => liked.has(name)) : presetKeys;
    // Punto 6 (ronda H): con miles de presets disponibles, encontrar uno
    // puntual a pura vista/scroll era poco práctico — buscador simple por
    // nombre.
    const term = searchTerm.trim().toLowerCase();
    if (term) visibleNames = visibleNames.filter((name) => name.toLowerCase().includes(term));

    results.innerHTML =
      visibleNames.length === 0
        ? `<div class="cinema__preset-list-empty">Sin resultados.</div>`
        : visibleNames
            .map((name) => {
              const i = presetKeys.indexOf(name);
              return `
              <button class="cinema__preset-list-item${i === presetIndex ? " is-active" : ""}" data-index="${i}">
                <span>${liked.has(name) ? icon("thumbsUp", 12) : ""}</span>
                <span>${name}</span>
              </button>`;
            })
            .join("");
    results.querySelectorAll<HTMLButtonElement>(".cinema__preset-list-item").forEach((itemBtn) => {
      itemBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        presetIndex = Number(itemBtn.dataset.index);
        const presets = butterchurnPresets;
        visualizer?.loadPreset(presets[presetKeys[presetIndex]], 1.0);
        saveLastPresetName(presetKeys[presetIndex]);
        updatePresetNameUI();
        closePresetList();
      });
    });
  }

  // Clic en el ícono de lista abre todos los visualizadores disponibles
  // (marcando los que tienen 👍), para saltar directo a cualquiera.
  function togglePresetList() {
    const list = el?.querySelector<HTMLDivElement>("#preset-list");
    const btn = el?.querySelector<HTMLButtonElement>("#preset-list-btn");
    if (!list || !btn) return;
    if (list.classList.contains("is-visible")) {
      closePresetList();
      return;
    }
    list.classList.add("is-visible");

    // Punto 49: el panel se anclaba al borde derecho de todo el contenedor
    // de controles, muy lejos del botón real (que es el primero, más a la
    // izquierda, de esa fila) — ahora se posiciona en base a la posición
    // real del botón en pantalla, abriendo hacia la izquierda de este.
    const rect = btn.getBoundingClientRect();
    list.style.top = `${rect.bottom + 8}px`;
    list.style.right = `${window.innerWidth - rect.right}px`;
    list.style.left = "auto";

    list.innerHTML = `
      <div class="cinema__preset-list-search">
        ${icon("search", 14)}
        <input id="preset-list-search-input" placeholder="Buscar visualizador..." autocomplete="off" />
      </div>
      <div class="cinema__preset-list-results" id="preset-list-results"></div>
    `;
    renderPresetListResults("");
    const searchInput = list.querySelector<HTMLInputElement>("#preset-list-search-input")!;
    searchInput.addEventListener("click", (e) => e.stopPropagation());
    searchInput.addEventListener("input", () => renderPresetListResults(searchInput.value));
    searchInput.focus();

    document.addEventListener("click", onDocClickClosePresetList, { capture: true });
  }

  function setupVisualizer(canvas: HTMLCanvasElement) {
    audioCtx = new AudioContext();
    visualizer = butterchurn.createVisualizer(audioCtx, canvas, {
      width: canvas.width,
      height: canvas.height,
    });

    // Alimentamos el visualizador con el audio REAL que suena (viene del
    // motor de Rust/cpal, no del contexto de audio del navegador). Como el
    // ida y vuelta de IPC es demasiado lento para llamarlo desde el
    // callback de audio en tiempo real, se hace en dos partes:
    //  1) Se sondea `get_visualizer_samples` a cada frame (rAF, ~60/s) y se
    //     guarda en `latestPcm` (buffer local, sin bloquear nada).
    //  2) Un ScriptProcessorNode (simple y suficiente para esto; la API
    //     moderna sería un AudioWorklet, pero requeriría un módulo aparte)
    //     escribe ese buffer en su salida en cada `onaudioprocess` — con
    //     ganancia 0 antes de destino, para no duplicar el sonido (el
    //     audio real ya suena vía cpal), solo para que Butterchurn tenga
    //     una señal de verdad de la cual sacar su análisis de frecuencia.
    const bufferSize = 2048;
    const processor = audioCtx.createScriptProcessor(bufferSize, 1, 1);
    let readPos = 0;
    processor.onaudioprocess = (e) => {
      const out = e.outputBuffer.getChannelData(0);
      const src = latestPcm;
      if (src.length === 0) {
        out.fill(0);
        return;
      }
      for (let i = 0; i < out.length; i++) {
        out[i] = src[readPos % src.length];
        readPos++;
      }
    };
    const silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    processor.connect(silentGain).connect(audioCtx.destination);
    visualizer.connectAudio(processor);

    visualizerPollHandle = window.setInterval(async () => {
      try {
        const samples = await api.getVisualizerSamples();
        if (samples.length > 0) latestPcm = new Float32Array(samples);
      } catch {
        /* sin reproducción activa todavía */
      }
    }, 16);

    const presets = butterchurnPresets;
    presetKeys = Object.keys(presets);
    // Punto 42/7: recordar el último visualizador usado en vez de siempre
    // caer en uno al azar — quedó fijo (siempre activo), sin toggle.
    const lastName = getLastPresetName();
    const lastIdx = lastName ? presetKeys.indexOf(lastName) : -1;
    presetIndex = lastIdx >= 0 ? lastIdx : Math.floor(Math.random() * presetKeys.length);
    // Guardar acá también (no solo en cyclePreset/preset-list): si nunca
    // se guarda la elección inicial, la primera apertura de cada sesión
    // sigue cayendo en random para siempre, porque nunca hay nada guardado
    // todavía.
    saveLastPresetName(presetKeys[presetIndex]);
    visualizer.loadPreset(presets[presetKeys[presetIndex]], 0.0);
    updatePresetNameUI();
  }

  function cyclePreset(dir: number) {
    if (!visualizer || presetKeys.length === 0) return;
    const liked = getLikedPresets();
    const pool = favoritesOnly && liked.size > 0 ? presetKeys.filter((k) => liked.has(k)) : presetKeys;
    if (pool.length === 0) return;

    const currentName = presetKeys[presetIndex];
    let poolIdx = pool.indexOf(currentName);
    poolIdx = (poolIdx + dir + pool.length) % pool.length;
    const nextName = pool[poolIdx];
    presetIndex = presetKeys.indexOf(nextName);
    saveLastPresetName(nextName);

    const presets = butterchurnPresets;
    visualizer.loadPreset(presets[presetKeys[presetIndex]], 1.5);
    updatePresetNameUI();
  }

  function tick() {
    if (!visualizer) return;
    visualizer.render();
    updateLyrics();
    updateCinemaSeekBar();
    rafId = requestAnimationFrame(tick);
  }

  function updateCinemaSeekBar() {
    const fill = el?.querySelector<HTMLDivElement>("#cinema-seek-fill");
    const track = store.get().currentTrack;
    if (!fill || !track || track.duration_secs <= 0) return;
    const pct = Math.min(1, Math.max(0, getInterpolatedPositionSecs() / track.duration_secs));
    fill.style.width = `${pct * 100}%`;
  }

  async function loadLyricsForCurrentTrack() {
    const track = store.get().currentTrack;
    const trackPathAtStart = track?.path ?? null;
    currentLyrics = null;
    lyricsMode = "none";
    lastActiveLyricIdx = -1;
    // Limpiar de inmediato: si no hacemos esto acá y la búsqueda de abajo
    // tarda o falla (sobre todo la de LRCLIB, que depende de internet), la
    // letra de la canción anterior se quedaba pegada en pantalla hasta que
    // la nueva búsqueda tuviera éxito — o para siempre, si fallaba en
    // silencio (punto 39).
    renderLyricsPlaceholder(track ? "Buscando letra…" : "Sin letra disponible");
    if (!track) return;

    // Punto 1: loadLyricsForTrack cachea por ruta y dedupea pedidos en
    // vuelo — si el panel lateral (siempre montado) ya está buscando esta
    // misma canción, acá se reusa esa misma búsqueda en vez de disparar
    // una segunda a LRCLIB en paralelo.
    const result = await loadLyricsForTrack(track);
    // La canción pudo cambiar de nuevo mientras esperábamos la respuesta.
    if (store.get().currentTrack?.path !== trackPathAtStart) return;
    currentLyrics = result.lyrics;
    lyricsMode = result.mode;
    if (currentLyrics && lyricsMode === "synced") {
      setupLyricsDom();
    } else if (currentLyrics && lyricsMode === "percent") {
      // El fallback por % se dibuja solo en updateLyrics; acá solo hace
      // falta que deje de mostrar el estado de "buscando".
      const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
      if (container) container.innerHTML = "";
    } else {
      renderLyricsPlaceholder("Sin letra disponible");
    }
  }

  function renderLyricsPlaceholder(message: string) {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    if (container) container.innerHTML = `<div class="cinema__lyric-line">${message}</div>`;
  }

  // Punto 48: para el modo "synced" armamos TODAS las líneas una sola vez
  // como filas de un carril vertical (en vez de reconstruir 3 líneas de
  // HTML en cada cuadro, que es lo que causaba el salto brusco). A partir
  // de acá, cambiar de línea activa es solo trasladar el carril con
  // `transform` — con una transición CSS de duración fija. Lo que sí varía
  // es CUÁNDO se dispara ese traslado, porque sigue el timestamp real de
  // cada línea: un silencio largo deja la línea activa quieta más tiempo,
  // y dos líneas seguidas cambian rápido — la "velocidad" percibida ya
  // varía sola porque sigue el ritmo real de la canción, no un intervalo
  // constante.
  function setupLyricsDom() {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    if (!container || lyricsMode !== "synced" || !currentLyrics) return;
    const durationSecs = store.get().currentTrack?.duration_secs;
    lyricsDisplayLines = buildLyricsDisplayLines(currentLyrics.lines, durationSecs);
    const track = document.createElement("div");
    track.className = "cinema__lyrics-track";
    track.id = "cinema-lyrics-track";
    lyricsDisplayLines.forEach((dl) => {
      const row = document.createElement("div");
      if (dl.kind === "gap") {
        row.className = "cinema__lyric-line cinema__lyric-line--gap";
        row.innerHTML = `<span class="cinema__gap-wave"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></span>`;
      } else if (dl.line.words && dl.line.words.length > 0) {
        row.className = "cinema__lyric-line";
        row.innerHTML = dl.line.words
          .map((w) => `<span class="cinema__word" data-start="${w.start_ms}">${w.text}</span>`)
          .join(" ");
      } else {
        row.className = "cinema__lyric-line";
        row.textContent = dl.line.text;
      }
      track.appendChild(row);
    });
    container.innerHTML = "";
    container.appendChild(track);
    lastActiveLyricIdx = -1;

    // Punto 20: centrar de una acá mismo — si no, quedaba "subida" hasta
    // que el primer cambio real de línea disparara el centrado dentro de
    // updateLyrics (que corre en el loop de render, no apenas se arma el
    // carril).
    const positionMs = getInterpolatedPositionSecs() * 1000;
    const initialIdx = lyricsDisplayLines.reduce((acc, dl, i) => (dl.startMs <= positionMs ? i : acc), 0);
    lastActiveLyricIdx = initialIdx;
    applyActiveLyricLine(track, container, initialIdx);
  }

  // Punto 20: se llama tanto desde setupLyricsDom (una vez, apenas se arma
  // el carril) como desde updateLyrics (cada vez que cambia la línea
  // activa) — antes solo se centraba en updateLyrics, así que quedaba
  // "subida" hasta el primer cambio real de línea al abrir el modo cine.
  function applyActiveLyricLine(trackEl: HTMLDivElement, container: HTMLDivElement, activeIdx: number) {
    const { lyricsFadeLines, lyricsBlurEnabled, lyricsBlurMaxPx } = getCinemaSettings();
    Array.from(trackEl.children).forEach((rowEl, i) => {
      const dist = Math.abs(i - activeIdx);
      const el = rowEl as HTMLElement;
      el.classList.toggle("is-active", i === activeIdx);
      el.classList.toggle("is-near", dist === 1);
      // A partir de cuántas líneas de distancia la letra ya no se muestra
      // (0 = nunca desaparece).
      const hidden = lyricsFadeLines > 0 && dist > lyricsFadeLines;
      el.style.opacity = hidden ? "0" : "";
      // Punto 6: además de ir desapareciendo, cuanto más lejos de la línea
      // activa más difuminada se ve — la progresión va de 0 (la activa)
      // hasta el límite de arriba (o un techo razonable si no hay límite).
      if (!hidden && lyricsBlurEnabled && dist > 0) {
        const maxDist = lyricsFadeLines > 0 ? lyricsFadeLines : 6;
        const t = Math.min(1, dist / maxDist);
        el.style.filter = `blur(${(t * lyricsBlurMaxPx).toFixed(2)}px)`;
      } else {
        el.style.filter = "";
      }
    });
    const activeRow = trackEl.children[activeIdx] as HTMLElement | undefined;
    const centerOffset = activeRow
      ? activeRow.offsetTop + activeRow.offsetHeight / 2 - container.clientHeight / 2
      : 0;
    trackEl.style.transform = `translateY(${-centerOffset}px)`;
  }

  function updateLyrics() {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    if (!container) return;
    if (container.style.display === "none") return;
    // Punto 2: la ondita del marcador de instrumental solo debe animarse
    // mientras la canción efectivamente está sonando en ese tramo — sin
    // esto seguía animando aunque estuviera en pausa o el tema todavía no
    // hubiera llegado ahí.
    container.classList.toggle("is-playing", store.get().isPlaying);
    if (!currentLyrics || currentLyrics.lines.length === 0 || !store.get().lyricsAutoScrollEnabled) return;

    const track = store.get().currentTrack;
    const positionMs = getInterpolatedPositionSecs() * 1000;

    if (lyricsMode === "synced") {
      const trackEl = container.querySelector<HTMLDivElement>("#cinema-lyrics-track");
      if (!trackEl) return;
      const activeIdx = lyricsDisplayLines.reduce((acc, dl, i) => (dl.startMs <= positionMs ? i : acc), 0);

      if (activeIdx !== lastActiveLyricIdx) {
        lastActiveLyricIdx = activeIdx;
        applyActiveLyricLine(trackEl, container, activeIdx);
      }

      // Karaoke por palabra dentro de la línea activa: se actualiza cada
      // cuadro (barato, son pocos <span>) para que el resaltado siga el
      // audio con precisión, sin reconstruir el resto del carril. Las filas
      // de instrumental no tienen <span> de palabra, así que esto no hace
      // nada en ellas.
      const activeRow = trackEl.children[activeIdx] as HTMLElement | undefined;
      activeRow?.querySelectorAll<HTMLSpanElement>(".cinema__word").forEach((w) => {
        const start = Number(w.dataset.start);
        w.classList.toggle("is-sung", start <= positionMs);
      });
    } else if (lyricsMode === "percent" && track && track.duration_secs > 0) {
      // Sin sincronía real no hay timestamps de los que interpolar, así
      // que el fallback (punto 7) se queda con el swap discreto de
      // siempre, repartiendo las líneas uniformemente en la duración.
      const pct = positionMs / 1000 / track.duration_secs;
      const idx = Math.min(
        currentLyrics.lines.length - 1,
        Math.floor(pct * currentLyrics.lines.length)
      );
      if (idx !== lastActiveLyricIdx) {
        lastActiveLyricIdx = idx;
        container.innerHTML = `<div class="cinema__lyric-line is-active">${currentLyrics.lines[idx]?.text ?? ""}</div>`;
      }
    }
  }

  function toggleLyricsVisibility() {
    const container = el?.querySelector<HTMLDivElement>("#cinema-lyrics");
    const btn = el?.querySelector<HTMLButtonElement>("#lyrics-toggle");
    if (!container || !btn) return;
    const nowHidden = container.style.display !== "none";
    container.style.display = nowHidden ? "none" : "block";
    btn.innerHTML = icon("music", 14);
    btn.classList.toggle("is-active", !nowHidden);
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") close();
    if (e.key === "ArrowRight") cyclePreset(1);
    if (e.key === "ArrowLeft") cyclePreset(-1);
    // F11 ya no se maneja acá: es un atajo global (lib/fullscreen.ts) que
    // funciona igual dentro y fuera del modo cine (punto 32). Manejarlo acá
    // también causaría un doble-toggle si ambos listeners de "keydown" en
    // `window` dispararan a la vez.
  }

  // Punto 3 (ronda G): igual que en side-panel.ts — si se edita la
  // metadata/letra de la canción que está sonando ahora, hay que volver a
  // buscarla (la cache vieja de lyrics-loader.ts ya se invalidó desde
  // track-context-menu.ts).
  function onMetadataUpdated(e: Event) {
    const updated = (e as CustomEvent<{ path: string }>).detail;
    if (updated?.path === store.get().currentTrack?.path) loadLyricsForCurrentTrack();
  }

  function onResize() {
    if (!el || !visualizer) return;
    const canvas = el.querySelector<HTMLCanvasElement>("#cinema-canvas")!;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    visualizer.setRendererSize(canvas.width, canvas.height);
  }

  function open() {
    if (el) return;
    buildDom();
    // Punto 121: mientras el visualizador está abierto, que Windows no
    // apague la pantalla ni dispare el protector de pantalla solo — igual
    // que hace cualquier reproductor de video en pantalla completa.
    if (getCinemaSettings().preventScreensaver) void api.setPreventScreensaver(true);
  }

  function close() {
    cancelAnimationFrame(rafId);
    window.clearInterval(visualizerPollHandle);
    window.clearInterval(autoSwitchTimer);
    window.clearTimeout(autoHideTimer);
    window.removeEventListener("keydown", onKeydown);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("sonora:track-metadata-updated", onMetadataUpdated);
    document.removeEventListener("click", onDocClickClosePresetList, { capture: true });
    cinemaUnsubscribe?.();
    cinemaUnsubscribe = null;
    audioCtx?.close();
    audioCtx = null;
    visualizer = null;
    el?.remove();
    el = null;
    void api.setPreventScreensaver(false);
    void exitAppFullscreen();
  }

  return { open, close };
}
