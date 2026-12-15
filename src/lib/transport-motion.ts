import { playIcon } from "./icon-anim";
import { icon } from "./icons";
import { speedFactor } from "./motion";

// Animaciones de los botones de transporte (barra, modo cine) y de los botones de reproducir de las
// cabeceras de lista. Todas respetan "reducir movimiento" y la velocidad de transición elegida
// (`speedFactor`: 0 = sin animaciones, solo cambia el estado). Ninguna deja estilos en línea:
// son animaciones WAAPI sin `fill: forwards`.

const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const EASE_IO = "cubic-bezier(0.65, 0, 0.35, 1)";

// ---------- Reproducir ⇄ Pausa: UN dibujo que se transforma ----------
// Dos cuadriláteros (4 puntos cada uno). Reproducir = el primero es el triángulo entero y el
// segundo está plegado en la punta; Pausa = dos barras. Se interpolan punto a punto.
type Pt = [number, number];
const PLAY_PTS: Pt[] = [[6, 4], [20, 12], [20, 12], [6, 20], [20, 12], [20, 12], [20, 12], [20, 12]];
const PAUSE_PTS: Pt[] = [[6, 4], [10, 4], [10, 20], [6, 20], [14, 4], [18, 4], [18, 20], [14, 20]];

function pathD(p: Pt[]): string {
  const f = (n: number) => Math.round(n * 100) / 100;
  const quad = (o: number) => `M${f(p[o][0])} ${f(p[o][1])}L${f(p[o + 1][0])} ${f(p[o + 1][1])}L${f(p[o + 2][0])} ${f(p[o + 2][1])}L${f(p[o + 3][0])} ${f(p[o + 3][1])}Z`;
  return quad(0) + quad(4);
}

interface MorphState {
  pts: Pt[];
  raf: number;
  timer: number;
}
const morphs = new WeakMap<SVGPathElement, MorphState>();

export function playPauseMarkup(size: number, playing: boolean): string {
  return (
    `<svg class="pp-morph" width="${size}" height="${size}" style="display:block;flex-shrink:0;" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ` +
    `fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${pathD(playing ? PAUSE_PTS : PLAY_PTS)}"/></svg>`
  );
}

function morphTo(path: SVGPathElement, target: Pt[], animated: boolean) {
  let st = morphs.get(path);
  if (!st) {
    st = { pts: target.map((p) => [p[0], p[1]] as Pt), raf: 0, timer: 0 };
    morphs.set(path, st);
  }
  cancelAnimationFrame(st.raf);
  clearTimeout(st.timer);
  const from = st.pts.map((p) => [p[0], p[1]] as Pt);
  const k = speedFactor();
  const ms = 300 * k;
  const done = () => {
    st!.pts = target.map((p) => [p[0], p[1]] as Pt);
    path.setAttribute("d", pathD(st!.pts));
  };
  if (!animated || ms <= 0) return done();
  const t0 = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - t0) / ms);
    const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    st!.pts = from.map((p, i) => [p[0] + (target[i][0] - p[0]) * e, p[1] + (target[i][1] - p[1]) * e] as Pt);
    path.setAttribute("d", pathD(st!.pts));
    if (t < 1) st!.raf = requestAnimationFrame(step);
  };
  st.raf = requestAnimationFrame(step);
  // Con la ventana oculta no corren los cuadros: el estado final se pone igual.
  st.timer = window.setTimeout(() => {
    cancelAnimationFrame(st!.raf);
    done();
  }, ms + 80);
}

/** Pone el dibujo de reproducir/pausa en el botón; si ya lo tenía, lo transforma con animación. */
export function setPlayPause(btn: HTMLElement, playing: boolean, size = 18) {
  let svg = btn.querySelector<SVGSVGElement>("svg.pp-morph");
  if (!svg) {
    btn.innerHTML = playPauseMarkup(size, playing);
    return;
  }
  const path = svg.querySelector("path")!;
  morphTo(path, playing ? PAUSE_PTS : PLAY_PTS, true);
}

// ---------- Aleatorio y repetir: el dibujo es SIEMPRE el mismo (como en Spotify o Apple Music) ----------
// Aleatorio = dos flechas que se cruzan; repetir = un lazo cerrado. Así nunca se confunden aunque estén apagados
// (apagado = apagadito, encendido = color de énfasis y un punto debajo). Lo que se anima es el cambio:
//  - aleatorio: un corte corre por las dos flechas y las puntas saltan al recibirlo (icon-motions.js);
//  - repetir: el lazo da una vuelta con rebote, se vuelve a dibujar, y con «una» el 1 salta adentro.
const SVG_ATTRS = 'xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
const REPEAT_PATHS = ["M3 11v-1a4 4 0 0 1 4-4h14", "M21 13v1a4 4 0 0 1-4 4H3"];
const REPEAT_HEADS = ["m17 2 4 4-4 4", "m7 22-4-4 4-4"];
const SPRING = "cubic-bezier(0.3, 1.45, 0.5, 1)";

function shuffleMarkup(size: number): string {
  return icon("shuffle", size).replace("<svg ", '<svg data-glyph="shuffle" ');
}
function repeatMarkup(size: number, mode: "off" | "all" | "one"): string {
  const strands = REPEAT_PATHS.map((d) => `<path class="tm-strand" pathLength="1" d="${d}"/>`).join("");
  const heads = REPEAT_HEADS.map((d) => `<path class="tm-head" d="${d}"/>`).join("");
  return `<svg data-glyph="repeat" width="${size}" height="${size}" style="display:block;flex-shrink:0;" ${SVG_ATTRS}>${strands}${heads}<path class="rp-one" d="M11 10h1v4" style="opacity:${mode === "one" ? 1 : 0}"/></svg>`;
}
function glyphSize(btn: HTMLElement, fallback: number): number {
  return Number(btn.querySelector("svg")?.getAttribute("width")) || fallback;
}

/** Los trazos se vuelven a dibujar de principio a fin, uno tras otro; las puntas saltan al final. */
function redraw(svg: SVGSVGElement, k: number, ms = 420, gap = 70, reverse = false) {
  svg.querySelectorAll<SVGPathElement>(".tm-strand").forEach((p, i) => {
    p.animate(
      [
        { strokeDasharray: "1 1", strokeDashoffset: reverse ? -1 : 1 },
        { strokeDasharray: "1 1", strokeDashoffset: 0 },
      ],
      { duration: ms * k, delay: i * gap * k, easing: EASE, fill: "backwards" }
    );
  });
  const heads = svg.querySelectorAll<SVGPathElement>(".tm-head");
  heads.forEach((h, i) => {
    h.style.transformBox = "fill-box";
    h.style.transformOrigin = "center";
    h.animate(
      [
        { transform: "scale(0)", opacity: 0 },
        { transform: "scale(1.5)", opacity: 1, offset: 0.65 },
        { transform: "scale(1)", opacity: 1 },
      ],
      { duration: (ms - 80) * k, delay: (ms * 0.45 + i * gap) * k, easing: SPRING, fill: "backwards" }
    );
  });
}

/** Actualiza el aleatorio del botón; al cambiar, el trazo corre por las dos flechas. */
export function syncShuffle(btn: HTMLElement, on: boolean, size = 17) {
  const was = btn.dataset.state;
  btn.classList.toggle("is-active", on);
  btn.setAttribute("aria-pressed", String(on));
  btn.dataset.state = on ? "on" : "off";
  const svg = btn.querySelector<SVGSVGElement>('svg[data-glyph="shuffle"]');
  if (!svg) {
    btn.innerHTML = shuffleMarkup(glyphSize(btn, size));
    return;
  }
  if (was !== undefined && was !== btn.dataset.state) playIcon(btn);
}

/** Actualiza repetir: el lazo da una vuelta con rebote y se vuelve a trazar; con «una», el 1 salta adentro. */
export function syncRepeat(btn: HTMLElement, mode: "off" | "all" | "one", size = 17) {
  const was = btn.dataset.state as "off" | "all" | "one" | undefined;
  btn.classList.toggle("is-active", mode !== "off");
  btn.setAttribute("aria-pressed", String(mode !== "off"));
  btn.dataset.state = mode;
  const svg = btn.querySelector<SVGSVGElement>('svg[data-glyph="repeat"]');
  if (!svg) {
    btn.innerHTML = repeatMarkup(glyphSize(btn, size), mode);
    return;
  }
  const one = svg.querySelector<SVGPathElement>(".rp-one")!;
  one.style.opacity = mode === "one" ? "1" : "0";
  const k = speedFactor();
  if (was === undefined || was === mode || k === 0) return;
  if (was === "off") {
    // Se prende: una vuelta completa con rebote.
    svg.animate(
      [
        { transform: "rotate(0) scale(1)" },
        { transform: "rotate(-30deg) scale(0.8)", offset: 0.18 },
        { transform: "rotate(380deg) scale(1.18)", offset: 0.7 },
        { transform: "rotate(360deg) scale(1)" },
      ],
      { duration: 700 * k, easing: EASE_IO }
    );
    redraw(svg, k, 460, 90);
  } else if (mode === "off") {
    // Se apaga: media vuelta hacia atrás y se encoge un instante.
    svg.animate(
      [
        { transform: "rotate(0) scale(1)" },
        { transform: "rotate(-180deg) scale(0.78)", offset: 0.55 },
        { transform: "rotate(-360deg) scale(1)" },
      ],
      { duration: 480 * k, easing: EASE_IO }
    );
  } else {
    // De «todas» a «una» (o al revés): un rebote corto.
    svg.animate(
      [{ transform: "scale(1)" }, { transform: "scale(0.82)", offset: 0.3 }, { transform: "scale(1.12)", offset: 0.65 }, { transform: "scale(1)" }],
      { duration: 380 * k, easing: EASE }
    );
  }
  if (mode === "one") {
    one.style.transformBox = "fill-box";
    one.style.transformOrigin = "center";
    one.animate(
      [
        { transform: "scale(0) rotate(-90deg)", opacity: 0 },
        { transform: "scale(1.6) rotate(8deg)", opacity: 1, offset: 0.6 },
        { transform: "scale(1) rotate(0)", opacity: 1 },
      ],
      { duration: 460 * k, delay: (was === "off" ? 260 : 60) * k, easing: SPRING, fill: "backwards" }
    );
  } else if (was === "one") {
    one.animate([{ transform: "scale(1)", opacity: 1 }, { transform: "scale(0)", opacity: 0 }], { duration: 220 * k, easing: EASE });
  }
}

/** Cabecera de lista: el botón de aleatorio muestra el icono de flechas cruzadas; al pulsarlo se vuelve a trazar. */
export function shuffleGlyphMarkup(size: number): string {
  return shuffleMarkup(size);
}
export function playShuffleMix(btn: HTMLElement) {
  playIcon(btn);
}

// ---------- Anterior / siguiente: la flecha sale y vuelve a entrar ----------
export function nudgeSkip(btn: HTMLElement, dir: 1 | -1) {
  const k = speedFactor();
  const svg = btn.querySelector("svg");
  if (!svg || k === 0) return;
  svg.animate(
    [
      { transform: "translateX(0)", opacity: 1 },
      { transform: `translateX(${dir * 9}px)`, opacity: 0, offset: 0.45 },
      { transform: `translateX(${-dir * 9}px)`, opacity: 0, offset: 0.46 },
      { transform: "translateX(0)", opacity: 1 },
    ],
    { duration: 340 * k, easing: EASE }
  );
}

// ---------- Botones de reproducir de las cabeceras: respuesta al pulsar ----------
/** Un aro que se abre desde el botón y se desvanece. */
export function pulseRing(btn: HTMLElement) {
  const k = speedFactor();
  if (k === 0) return;
  const ring = document.createElement("span");
  ring.className = "fx-ring";
  ring.setAttribute("aria-hidden", "true");
  btn.appendChild(ring);
  const a = ring.animate([{ transform: "scale(1)", opacity: 0.7 }, { transform: "scale(1.7)", opacity: 0 }], { duration: 520 * k, easing: "cubic-bezier(0.1, 0.7, 0.3, 1)" });
  const remove = () => ring.remove();
  a.onfinish = remove;
  window.setTimeout(remove, 520 * k + 200);
}

/** «Reproducir»: el botón se hunde y rebota, el triángulo sale disparado y vuelve, y se abre un aro. */
export function playFeedback(btn: HTMLElement) {
  const k = speedFactor();
  if (k === 0) return;
  btn.animate([{ scale: 1 }, { scale: 0.9, offset: 0.25 }, { scale: 1.07, offset: 0.65 }, { scale: 1 }], { duration: 420 * k, easing: EASE });
  nudgeSkip(btn, 1);
  pulseRing(btn);
}

/** «Aleatorio» de la cabecera: las líneas se mezclan y se abre un aro. */
export function shuffleFeedback(btn: HTMLElement) {
  const k = speedFactor();
  if (k === 0) return;
  btn.animate([{ scale: 1 }, { scale: 0.9, offset: 0.25 }, { scale: 1.07, offset: 0.65 }, { scale: 1 }], { duration: 420 * k, easing: EASE });
  playShuffleMix(btn);
  pulseRing(btn);
}
