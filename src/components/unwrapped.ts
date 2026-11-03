import "../styles/unwrapped.css";
import { api, type ArtistOrigin, type TrackRow, type UnwrappedReport, type UnwrappedYear } from "../lib/invoke";
import { store } from "../lib/store";
import { icon } from "../lib/icons";
import { buildExport, exportSummary, type ExportKind } from "../lib/unwrapped-export";
import { escapeHtml } from "../lib/escape-html";
import { startBackground } from "./unwrapped/background";
import { applyPalette, getPalette, savedPaletteId, savePaletteId, type PaletteId } from "./unwrapped/palette";
import { derive, hueOf, type Derived } from "./unwrapped/derived";
import { buildSlides, type Slide, type SlideCtx } from "./unwrapped/slides";
import { UwAudio } from "./unwrapped/sound";
import { fx, getLead, isStatic, k, parallax, rise, scope, setLead } from "./unwrapped/anim";
import { S } from "./unwrapped/strings";
import { setUnwrappedOpen, type ExternalControl } from "../lib/unwrapped-state";

// "Sonora Unwrapped": el resumen de escucha como una experiencia a pantalla
// completa, en diapositivas que SOLO avanzan cuando el usuario lo pide (←, →,
// clic, botones o la barra de arriba). Cada diapositiva tiene su color, que sale
// de la portada de lo que cuenta, y su propio sonido. Al abrirse pone la ventana
// en pantalla completa (y la devuelve como estaba al salir) y pausa la música del
// reproductor; al cerrar la retoma.
//
// Las diapositivas están en `unwrapped/slides.ts`, el sonido en `unwrapped/sound.ts`,
// lo que se deduce del informe (personalidad, aura, ciudades) en `unwrapped/derived.ts`
// y los textos en `unwrapped/strings.ts`. Los datos salen de `get_unwrapped_report`
// (Rust, `unwrapped.rs`).

let openInstance: { close: () => void } | null = null;

export interface OpenUnwrappedOptions {
  /** `undefined` = el año en curso (o el último con datos); `null` = todo. */
  year?: number | null;
  /** De dónde se abre (el recorte circular nace ahí). */
  origin?: { x: number; y: number };
}

/** Tiempo mínimo entre dos cambios de diapositiva: lo que dura el barrido de color. */
const NAV_LOCK_MS = 620;

export async function openUnwrapped(options: OpenUnwrappedOptions = {}) {
  if (openInstance) return;
  const root = document.createElement("div");
  root.className = "uw";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", S.title);
  root.innerHTML = `
    <canvas class="uw__bg" aria-hidden="true"></canvas>
    <div class="uw__grain" aria-hidden="true"></div>
    <div class="uw__top">
      <div class="uw__progress" role="tablist"></div>
      <div class="uw__tools">
        <button class="uw__tool" data-sound aria-label="${S.soundOn}"></button>
        <button class="uw__tool" data-close title="${S.close}" aria-label="${S.close}">${icon("x", 18)}</button>
      </div>
    </div>
    <button class="uw__side uw__side--prev" tabindex="-1" aria-label="${S.prev}"></button>
    <button class="uw__side uw__side--next" tabindex="-1" aria-label="${S.next}"></button>
    <div class="uw__veil" aria-hidden="true"></div>
    <div class="uw__stage"></div>
    <div class="uw__nav">
      <button class="uw__navbtn" data-prev aria-label="${S.prev}">${icon("chevronLeft", 20)}</button>
      <span class="uw__count" data-count></span>
      <button class="uw__navbtn" data-nextbtn aria-label="${S.next}">${icon("chevronRight", 20)}</button>
    </div>
    <div class="uw__hint">${S.hint}</div>
    <div class="uw__toast" role="status" hidden></div>
    <div class="uw__loading">${S.loading}</div>`;
  document.body.appendChild(root);

  let palette = getPalette(savedPaletteId());
  applyPalette(root, palette);
  const bg = startBackground(root.querySelector<HTMLCanvasElement>(".uw__bg")!, palette);
  const stage = root.querySelector<HTMLElement>(".uw__stage")!;
  const progress = root.querySelector<HTMLElement>(".uw__progress")!;
  const loading = root.querySelector<HTMLElement>(".uw__loading")!;
  const soundBtn = root.querySelector<HTMLButtonElement>("[data-sound]")!;
  const countEl = root.querySelector<HTMLElement>("[data-count]")!;
  const toastEl = root.querySelector<HTMLElement>(".uw__toast")!;
  const stopParallax = parallax(stage);
  // En pantallas grandes (o ultraanchas) todo se agranda un poco para no quedar chico en el medio.
  const fitScale = () => stage.style.setProperty("--uw-scale", String(Math.min(1.7, Math.max(1, window.innerHeight / 880)).toFixed(3)));
  fitScale();
  window.addEventListener("resize", fitScale);

  // Quieto el mouse (y sin teclas) un rato, los controles se esconden.
  let idleTimer = 0;
  const wake = () => {
    root.classList.remove("is-idle");
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      if (!exportOpen) root.classList.add("is-idle");
      else wake();
    }, 2600);
  };
  root.addEventListener("pointermove", wake);
  root.addEventListener("pointerdown", wake);
  wake();

  const audio = new UwAudio();
  const registry = new Map<number, TrackRow>();

  // --- pantalla completa y música del reproductor ---------------------------------
  let enteredFullscreen = false;
  void (async () => {
    try {
      if (!(await api.nativeFullscreenIsActive())) {
        await api.nativeFullscreenToggle();
        enteredFullscreen = true;
      }
    } catch {
      /* sin pantalla completa igual funciona, solo ocupa la ventana */
    }
  })();
  let pausedPlayer = false;
  if (store.get().isPlaying) {
    pausedPlayer = true;
    void api.setPaused(true).catch(() => {});
    store.set({ isPlaying: false });
  }

  // --- entrada: recorte circular que nace donde se tocó ---------------------------
  const kk = k();
  const o = options.origin ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  // El radio sale de la pantalla entera: la ventana puede estar creciendo (pantalla completa) mientras se abre.
  // `screen` está en píxeles reales y `o` en px de la interfaz (distintos con la escala): se convierte.
  const zf = window.outerWidth / Math.max(1, window.innerWidth);
  const sw = screen.width / zf;
  const sh = screen.height / zf;
  const maxR = Math.hypot(Math.max(o.x, sw - o.x), Math.max(o.y, sh - o.y));
  if (kk > 0) {
    root.animate([{ clipPath: `circle(0px at ${o.x}px ${o.y}px)` }, { clipPath: `circle(${maxR}px at ${o.x}px ${o.y}px)` }], {
      duration: 700 * kk,
      easing: "cubic-bezier(0.2, 0.7, 0.1, 1)",
    });
  }

  let slides: Slide[] = [];
  let hues: number[] = [];
  let rawHues: number[] = [];
  let index = -1;
  let closed = false;
  let years: UnwrappedYear[] = [];
  let report: UnwrappedReport | null = null;
  let derived: Derived | null = null;
  let loadToken = 0;
  /** Ya se avisó que no hay internet y se eligió seguir igual (no se vuelve a preguntar al cambiar de año). */
  let offlineAccepted = false;
  let lockUntil = 0;
  let current: HTMLElement | null = null;
  let runTimer = 0;
  let exportOpen: HTMLElement | null = null;

  /** Cambia de paleta al instante: textos, fondo y el matiz de cada diapositiva. */
  function setPalette(id: PaletteId) {
    palette = getPalette(id);
    savePaletteId(palette.id);
    applyPalette(root, palette);
    bg.setPalette(palette);
    hues = rawHues.map((h) => palette.mapHue(h));
    if (index >= 0) {
      const hue = hues[index] ?? 262;
      bg.setHue(hue);
      root.style.setProperty("--uw-hue", String(hue));
      current?.style.setProperty("--uw-hue", String(hue));
      audio.setMood({ hue });
    }
    bg.flash();
    audio.pop();
  }

  // --- sonido: interruptor ------------------------------------------------------------
  const paintSound = () => {
    soundBtn.innerHTML = icon(audio.muted ? "volumeX" : "volume2", 18);
    soundBtn.title = audio.muted ? S.soundOff : S.soundOn;
    soundBtn.setAttribute("aria-label", soundBtn.title);
    soundBtn.classList.toggle("is-off", audio.muted);
  };
  paintSound();
  const toggleSound = () => {
    audio.start();
    audio.setMuted(!audio.muted);
    paintSound();
  };

  let toastTimer = 0;
  function toast(text: string) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    fx(toastEl, [{ opacity: 0, transform: "translate(-50%, 14px)" }, { opacity: 1, transform: "translate(-50%, 0)" }], { duration: 0.35 });
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toastEl.hidden = true), 3600);
  }

  // --- canciones que se pueden poner a sonar con un toque ----------------------------------
  const syncPlaying = () => {
    const cur = audio.currentPreview();
    root.querySelectorAll<HTMLElement>("[data-track]").forEach((e) => e.classList.toggle("is-playing", !!cur && Number(e.dataset.track) === cur.id));
    root.querySelectorAll<HTMLElement>("[data-now]").forEach((pill) => {
      pill.hidden = !cur;
      if (!cur) return;
      pill.classList.toggle("is-paused", audio.paused);
      const set = (sel: string, text: string) => {
        const el = pill.querySelector<HTMLElement>(sel);
        if (el && el.textContent !== text) el.textContent = text;
      };
      set("[data-now-title]", cur.title ?? cur.path.split(/[\\/]/).pop() ?? "");
      set("[data-now-artist]", cur.artist ?? "");
      const pauseBtn = pill.querySelector<HTMLButtonElement>("[data-now-pause]");
      if (pauseBtn) {
        pauseBtn.innerHTML = icon(audio.paused ? "play" : "pause", 16);
        pauseBtn.title = audio.paused ? S.resume : S.pause;
        pauseBtn.setAttribute("aria-label", pauseBtn.title);
      }
      const vol = pill.querySelector<HTMLInputElement>("[data-now-vol]");
      if (vol && document.activeElement !== vol) vol.value = String(Math.round(audio.songVolume * 100));
    });
  };
  audio.onPreviewChange = (track, failed) => {
    syncPlaying();
    if (failed && track === null) toast(S.playFailed);
  };

  stage.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-track]");
    if (!btn) return;
    const t = registry.get(Number(btn.dataset.track));
    if (!t) return;
    audio.start();
    if (audio.currentPreview()?.id === t.id) audio.stopPreview(0.6);
    else {
      audio.pop();
      audio.playPreview(t, { startFrac: 0.3, fadeIn: 0.9 });
    }
  });

  // Controles de "Sonando": pausa y volumen de la canción.
  stage.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest("[data-now-pause]");
    if (!btn) return;
    e.stopPropagation();
    audio.start();
    audio.togglePause();
  });
  stage.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (!el.matches?.("[data-now-vol]")) return;
    audio.start();
    audio.setSongVolume(Number(el.value) / 100);
    stage.querySelectorAll<HTMLInputElement>("[data-now-vol]").forEach((o) => o !== el && (o.value = el.value));
  });

  // --- navegación -------------------------------------------------------------------------
  function renderProgress() {
    progress.innerHTML = slides.map((s, i) => `<button class="uw__seg" role="tab" data-seg="${i}" aria-label="${i + 1} / ${slides.length}" data-id="${s.id}"><i></i></button>`).join("");
    progress.querySelectorAll<HTMLElement>("[data-seg]").forEach((b) => b.addEventListener("click", () => go(Number(b.dataset.seg))));
  }
  function paintProgress() {
    progress.querySelectorAll<HTMLElement>("[data-seg]").forEach((b) => {
      const i = Number(b.dataset.seg);
      b.classList.toggle("is-done", i < index);
      b.classList.toggle("is-current", i === index);
      b.setAttribute("aria-selected", String(i === index));
    });
    countEl.textContent = `${index + 1} / ${slides.length}`;
    root.querySelector<HTMLButtonElement>("[data-prev]")!.disabled = index <= 0;
    root.querySelector<HTMLButtonElement>("[data-nextbtn]")!.disabled = index >= slides.length - 1;
  }

  /**
   * Cambia de diapositiva. Es síncrono y tiene un cerrojo: mientras corre el barrido de color
   * no se acepta otro cambio (así ni los clics seguidos ni una tecla sostenida apilan diapositivas).
   * Siempre queda UNA sola diapositiva en el escenario.
   */
  function go(i: number, force = false) {
    if (closed || i < 0 || i >= slides.length || i === index) return;
    const now = performance.now();
    if (!force && now < lockUntil) return;
    lockUntil = now + (isStatic() ? 0 : NAV_LOCK_MS * Math.min(1, k()));
    const dir: 1 | -1 = i > index ? 1 : -1;
    const slide = slides[i];
    const hue = hues[i] ?? slide.hue;
    const first = index < 0;
    index = i;

    // Lo de la diapositiva anterior (contadores, confeti, esperas) se frena.
    scope.clear();
    window.clearTimeout(runTimer);
    closeExportMenu();
    audio.start();
    const prev = current;

    // Color, fondo y sonido.
    bg.setHue(hue);
    bg.flash();
    root.style.setProperty("--uw-hue", String(hue));
    const cool = hue > 170 && hue < 300;
    audio.setMood({ hue, minor: slide.mood?.minor ?? cool, bright: slide.mood?.bright ?? 0.5, density: slide.mood?.density ?? 0.5 });
    audio.nature(slide.nature ?? null);
    if (!first) {
      audio.click(dir);
      audio.whoosh(dir);
    }
    if (slide.song) audio.playPreview(slide.song, { startFrac: 0.3, fadeIn: 1.8 });
    else audio.stopPreview(1.1);

    // La nueva entra; la vieja se va. Cualquier resto de antes se quita ya (nunca más de dos a la vez).
    const built = slide.build();
    built.el.style.setProperty("--uw-hue", String(hue));
    [...stage.children].forEach((ch) => {
      if (ch !== prev) ch.remove();
    });
    if (prev) {
      prev.style.pointerEvents = "none";
      prev.setAttribute("inert", "");
      if (isStatic()) prev.remove();
      else {
        const out = prev.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: `translateX(${-4 * dir}%) scale(.97)` }], {
          duration: 300 * k(),
          easing: "ease-in",
          fill: "forwards",
        });
        out.onfinish = () => prev.remove();
        window.setTimeout(() => prev.remove(), 900);
      }
    }
    stage.appendChild(built.el);
    current = built.el;
    syncPlaying();
    paintProgress();

    if (isStatic() || first) {
      // Primera diapositiva (la apertura ya trae su propio recorte circular) o sin movimiento.
      built.run();
    } else {
      fx(built.el, [{ opacity: 0, transform: `translateX(${5 * dir}%) scale(1.02)` }, { opacity: 1, transform: "none" }], { delay: 0.2, duration: 0.55 });
      // Las piezas se arman ya (antes del primer cuadro) con su retraso, en vez de esperar 230 ms:
      // si no, el título se veía entero un instante y luego saltaba a su estado inicial.
      setLead(0.23);
      try {
        built.run();
      } finally {
        setLead(0);
      }
    }
  }

  /** Banda de color que cruza la pantalla al cambiar de diapositiva. */
  function sweep(dir: 1 | -1, hue: number) {
    const s = document.createElement("div");
    s.className = "uw__sweep";
    s.style.setProperty("--sw", String(hue));
    root.appendChild(s);
    const a = s.animate(
      [
        { transform: `translateX(${-190 * dir}%) skewX(${-14 * dir}deg)` },
        { transform: `translateX(${190 * dir}%) skewX(${-14 * dir}deg)` },
      ],
      { duration: 780 * k(), easing: "cubic-bezier(0.65, 0, 0.35, 1)" }
    );
    a.onfinish = () => s.remove();
    window.setTimeout(() => s.remove(), 1400);
  }

  const next = () => go(index + 1);
  const prevSlide = () => go(index - 1);

  // --- exportar ------------------------------------------------------------------------------
  function closeExportMenu() {
    exportOpen?.remove();
    exportOpen = null;
  }
  function openExportMenu(anchor: HTMLElement) {
    if (exportOpen) return closeExportMenu();
    if (!report || !derived) return;
    const r = report;
    const d = derived;
    const items: [ExportKind, string, string][] = [
      ["story", S.exportStory, "image"],
      ["square", S.exportSquare, "image"],
      ["pdf", S.exportPdf, "bookOpen"],
      ["md", S.exportMd, "type"],
      ["csv", S.exportCsv, "listMusic"],
      ["json", S.exportJson, "barChart2"],
      ["copy", S.exportCopy, "copy"],
    ];
    const menu = document.createElement("div");
    menu.className = "uw-menu";
    menu.innerHTML = `<div class="uw-menu__title">${S.exportTitle}</div>${items
      .map(([kind, label, ic]) => `<button class="uw-menu__item" data-kind="${kind}">${icon(ic as Parameters<typeof icon>[0], 16)}<span>${escapeHtml(label)}</span></button>`)
      .join("")}`;
    root.appendChild(menu);
    const rect = anchor.getBoundingClientRect();
    menu.style.left = `${Math.max(12, Math.min(window.innerWidth - menu.offsetWidth - 12, rect.left + rect.width / 2 - menu.offsetWidth / 2))}px`;
    menu.style.top = `${Math.max(12, rect.top - menu.offsetHeight - 12)}px`;
    fx(menu, [{ opacity: 0, transform: "translateY(10px) scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 0.28 });
    exportOpen = menu;
    menu.querySelectorAll<HTMLButtonElement>(".uw-menu__item").forEach((b) =>
      b.addEventListener("click", async () => {
        const kind = b.dataset.kind as ExportKind;
        closeExportMenu();
        audio.pop();
        try {
          const where = await exportSummary(kind, r, d);
          if (where === "clipboard") toast(S.exportCopied);
          else if (where) toast(S.exportSaved(where.split(/[\\/]/).pop() ?? where));
        } catch (e) {
          console.error("Sonora: no se pudo exportar el Unwrapped:", e);
          toast(S.exportFailed);
        }
      })
    );
  }
  root.addEventListener("pointerdown", (e) => {
    if (exportOpen && !(e.target as HTMLElement).closest(".uw-menu, [data-export]")) closeExportMenu();
  });

  // --- carga del informe ------------------------------------------------------------------------
  async function load(year: number | null) {
    const token = ++loadToken;
    loading.style.display = "";
    scope.clear();
    window.clearTimeout(runTimer);
    audio.stopPreview(0.5);
    audio.nature(null);
    stage.innerHTML = "";
    current = null;
    index = -1;
    try {
      const [rep, ys] = await Promise.all([api.getUnwrappedReport(year), api.getUnwrappedYears().catch(() => years)]);
      if (closed || token !== loadToken) return;
      years = ys;
      report = rep;
      registry.clear();
      if (rep.total_plays === 0) {
        derived = null;
        slides = [emptySlide(year)];
        rawHues = [262];
        hues = [palette.mapHue(262)];
      } else {
        // De dónde son los artistas: primero lo ya guardado; si falta, internet (o aviso si no hay).
        let origins: ArtistOrigin[] = [];
        const names = rep.top_artists.map((a) => a.name);
        if (names.length > 0) {
          origins = await api.lookupArtistOrigins(names, 5, false).catch(() => []);
          if (origins.length < 5) {
            if (await api.checkOnline().catch(() => false)) {
              loading.textContent = S.originsLoading;
              loading.style.display = "";
              // Si tarda, se puede seguir sin ese dato (la búsqueda sigue sola y queda guardada para la próxima).
              const skip = document.createElement("button");
              skip.className = "uw-btn uw-loading__skip";
              skip.textContent = S.originsSkip;
              skip.hidden = true;
              loading.appendChild(skip);
              const skipTimer = window.setTimeout(() => (skip.hidden = false), 3500);
              const skipped = new Promise<ArtistOrigin[]>((resolve) => skip.addEventListener("click", () => resolve(origins)));
              origins = await Promise.race([api.lookupArtistOrigins(names, 5, true).catch(() => origins), skipped]);
              window.clearTimeout(skipTimer);
              loading.textContent = S.loading;
            } else if (!offlineAccepted) {
              const go = await askOffline();
              if (closed || token !== loadToken) return;
              if (!go) return close();
              offlineAccepted = true;
            }
          }
        }
        if (closed || token !== loadToken) return;
        derived = await derive(rep, origins);
        if (closed || token !== loadToken) return;
        const ctx: SlideCtx = {
          r: rep,
          d: derived,
          years,
          audio,
          reload: (y) => void load(y),
          next,
          close,
          replay: () => go(0),
          exportMenu: openExportMenu,
          reg: (t) => t && registry.set(t.id, t),
          later: (seconds, fn) => {
            if (isStatic()) return fn();
            const id = window.setTimeout(fn, (seconds + getLead()) * 1000 * k());
            scope.add(() => window.clearTimeout(id));
          },
          rootEl: () => root,
          palette: { id: () => palette.id, set: setPalette },
        };
        slides = buildSlides(ctx);
        rawHues = await Promise.all(slides.map((s) => hueOf(s.cover, s.hue)));
        hues = rawHues.map((h) => palette.mapHue(h));
        if (closed || token !== loadToken) return;
      }
      loading.style.display = "none";
      renderProgress();
      lockUntil = 0;
      go(0, true);
    } catch (e) {
      console.error("Sonora: no se pudo armar el Unwrapped:", e);
      loading.textContent = S.failed;
    }
  }

  /** "Funciona mejor con internet": seguir sin internet (se omite el origen de los artistas) o cancelar. */
  function askOffline(): Promise<boolean> {
    return new Promise((resolve) => {
      const box = document.createElement("div");
      box.className = "uw-ask";
      box.innerHTML = `<div class="uw-ask__card" role="alertdialog" aria-modal="true">
          <h3>${S.offlineTitle}</h3>
          <p>${S.offlineBody}</p>
          <div class="uw-ask__btns">
            <button class="uw-btn" data-no>${S.offlineCancel}</button>
            <button class="uw-btn uw-btn--primary" data-go>${S.offlineGo}</button>
          </div>
        </div>`;
      root.appendChild(box);
      const done = (v: boolean) => {
        box.remove();
        resolve(v);
      };
      box.querySelector("[data-go]")!.addEventListener("click", () => done(true));
      box.querySelector("[data-no]")!.addEventListener("click", () => done(false));
      box.querySelector<HTMLButtonElement>("[data-go]")!.focus();
    });
  }

  function emptySlide(year: number | null): Slide {
    return {
      id: "empty",
      hue: 262,
      build: () => {
        const list = years.filter((y) => y.plays > 0);
        const el0 = document.createElement("div");
        el0.className = "uw-slide uw-slide--center";
        el0.innerHTML = `<h2 class="uw-title uw-title--xl">${escapeHtml(S.emptyTitle(year))}</h2>
          <div class="uw-sub">${S.emptyBody}</div>
          ${list.length ? `<div class="uw-chips">${list.map((y) => `<button class="uw-chip" data-year="${y.year}">${y.year}</button>`).join("")}<button class="uw-chip" data-year="all">${S.allTime}</button></div>` : ""}`;
        el0.querySelectorAll<HTMLButtonElement>(".uw-chip").forEach((b) => b.addEventListener("click", () => void load(b.dataset.year === "all" ? null : Number(b.dataset.year))));
        return { el: el0, run: () => rise([...el0.children], 0, 0.14) };
      },
    };
  }

  // --- salir -----------------------------------------------------------------------------------------
  function close() {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("sonora:external-control", onExternal);
    window.clearTimeout(idleTimer);
    scope.clear();
    window.clearTimeout(runTimer);
    stopParallax();
    window.removeEventListener("resize", fitScale);
    audio.dispose(0.8);
    const finish = () => {
      bg.stop();
      root.remove();
      openInstance = null;
      setUnwrappedOpen(false);
    };
    // La ventana vuelve a como estaba y la música del reproductor sigue donde la dejó.
    if (enteredFullscreen) {
      void api
        .nativeFullscreenIsActive()
        .then((on) => (on ? api.nativeFullscreenToggle() : undefined))
        .catch(() => {});
    }
    if (pausedPlayer && !store.get().isPlaying && store.get().currentTrack) {
      void api.setPaused(false).catch(() => {});
      store.set({ isPlaying: true });
    }
    const f = k();
    if (f === 0) return finish();
    const a = root.animate([{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(1.03)" }], { duration: 320 * f, easing: "ease-in", fill: "forwards" });
    a.onfinish = finish;
    window.setTimeout(finish, 700 * f + 100);
  }

  function onKey(e: KeyboardEvent) {
    wake();
    // F11 y las combinaciones con Ctrl/Alt/Meta siguen funcionando como en el resto de la app.
    if (e.key === "F11" || e.ctrlKey || e.altKey || e.metaKey) return;
    const onButton = !!(e.target as HTMLElement | null)?.closest?.("button");
    const activates = e.key === " " || e.key === "Enter";
    if (activates && onButton) {
      // Un botón enfocado se activa con Espacio/Enter, pero sin que la tecla llegue al resto de la app.
      e.stopImmediatePropagation();
      return;
    }
    e.stopImmediatePropagation();
    switch (e.key) {
      case "Escape":
        e.preventDefault();
        if (exportOpen) closeExportMenu();
        else close();
        return;
      case "ArrowRight":
      case "PageDown":
      case "Enter":
      case " ":
        e.preventDefault();
        if (!e.repeat) next();
        return;
      case "ArrowLeft":
      case "PageUp":
      case "Backspace":
        e.preventDefault();
        if (!e.repeat) prevSlide();
        return;
      case "Home":
        e.preventDefault();
        if (!e.repeat) go(0);
        return;
      case "End":
        e.preventDefault();
        if (!e.repeat) go(slides.length - 1);
        return;
      case "m":
      case "M":
        e.preventDefault();
        if (!e.repeat) toggleSound();
        return;
      default:
        // Cualquier otra tecla no llega al resto de la app (no se pausa la música ni se abre nada por detrás).
        e.preventDefault();
    }
  }
  document.addEventListener("keydown", onKey, true);

  root.querySelector(".uw__side--next")!.addEventListener("click", next);
  root.querySelector(".uw__side--prev")!.addEventListener("click", prevSlide);
  root.querySelector("[data-nextbtn]")!.addEventListener("click", next);
  root.querySelector("[data-prev]")!.addEventListener("click", prevSlide);
  soundBtn.addEventListener("click", toggleSound);
  root.querySelector("[data-close]")!.addEventListener("click", close);
  // La ayuda de teclado se despide sola.
  window.setTimeout(() => {
    const h = root.querySelector<HTMLElement>(".uw__hint");
    if (h) fx(h, [{ opacity: 0.4 }, { opacity: 0 }], { duration: 1, fill: "forwards" });
  }, 7000);

  // Para pruebas desde el inspector: genera un archivo exportado sin pasar por el diálogo de guardar.
  if (localStorage.getItem("sonora:debugUnwrapped")) {
    (window as unknown as Record<string, unknown>).__uwAudio = audio;
    (window as unknown as Record<string, unknown>).__uwExport = async (kind: Exclude<ExportKind, "copy">) => {
      if (!report || !derived) return null;
      const c = await buildExport(kind, report, derived);
      if (typeof c === "string") return c;
      let bin = "";
      c.forEach((b) => (bin += String.fromCharCode(b)));
      return btoa(bin);
    };
  }
  openInstance = { close };
  setUnwrappedOpen(true);
  // Teclas multimedia y demás controles externos: pausan/siguen la canción que suena aquí o pasan
  // las diapositivas (el reproductor de la app no se toca mientras esto está abierto).
  const onExternal = (e: Event) => {
    const a = (e as CustomEvent<ExternalControl>).detail;
    wake();
    if (a === "next") next();
    else if (a === "prev") prevSlide();
    else if (audio.currentPreview()) {
      audio.start();
      audio.togglePause();
    }
  };
  window.addEventListener("sonora:external-control", onExternal);
  let initial: number | null;
  if (options.year !== undefined) initial = options.year;
  else {
    const ys = await api.getUnwrappedYears().catch(() => [] as UnwrappedYear[]);
    years = ys;
    const now = new Date().getFullYear();
    initial = ys.find((y) => y.year === now && y.plays > 0) ? now : (ys.find((y) => y.plays > 0)?.year ?? now);
  }
  await load(initial);
}
