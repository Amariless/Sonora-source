import { currentLanguage } from "../../lib/i18n";
import { animate } from "motion";
import { speedFactor } from "../../lib/motion";
import { escapeHtml } from "../../lib/escape-html";

// Piezas de animación del Unwrapped. Todo se hace con animaciones nativas
// (WAAPI) con `fill: "backwards"`: el elemento queda en su primer cuadro durante
// la espera y, al terminar, vuelve solo a su estilo natural. Así no quedan
// estilos en línea pegados ni parpadeos, y salir de una diapositiva a mitad de
// animación es tan simple como cancelarlas.
//
// Con "reducir movimiento" (o velocidad 0 en Configuración) nada se anima: cada
// cosa aparece directamente en su estado final.

export const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** Llega rápido y frena en seco (exponencial), sin rebote. */
export const SPRING = "cubic-bezier(0.16, 1, 0.3, 1)";
export const SOFT = "cubic-bezier(0.45, 0, 0.2, 1)";

export const k = () => speedFactor();

/**
 * Retraso común (en segundos) que se suma a toda animación que se crea mientras vale. El
 * controlador lo usa para armar la diapositiva de inmediato —antes del primer cuadro— y que cada
 * pieza quede en su primer fotograma esperando su turno, en vez de verse entera un instante y
 * saltar a su estado inicial cuando por fin arranca.
 */
let lead = 0;
export const setLead = (seconds: number) => {
  lead = seconds;
};
export const getLead = () => lead;
export const isStatic = () => speedFactor() === 0;

// --- cosas que hay que frenar al salir de una diapositiva ---------------------
const stops: (() => void)[] = [];
export const scope = {
  add(fn: () => void) {
    stops.push(fn);
  },
  clear() {
    stops.splice(0).forEach((f) => {
      try {
        f();
      } catch {
        /* ya no existía */
      }
    });
  },
};

interface FxOptions {
  delay?: number;
  duration?: number;
  ease?: string;
  iterations?: number;
  direction?: PlaybackDirection;
  fill?: FillMode;
}

/** Anima con tiempos en segundos (escalados por la velocidad elegida). `null` si no hay movimiento. */
export function fx(el: Element, frames: Keyframe[], o: FxOptions = {}): Animation | null {
  const f = k();
  if (f === 0) return null;
  return el.animate(frames, {
    duration: (o.duration ?? 0.7) * 1000 * f,
    delay: ((o.delay ?? 0) + lead) * 1000 * f,
    easing: o.ease ?? EASE,
    fill: o.fill ?? "backwards",
    iterations: o.iterations ?? 1,
    direction: o.direction ?? "normal",
  });
}

const list = (x: Element | Element[] | NodeListOf<Element>) => (x instanceof Element ? [x] : [...x]);

/** Sube desde abajo con desvanecido; varios elementos entran escalonados. */
export function rise(els: Element | Element[] | NodeListOf<Element>, delay = 0, step = 0.08, y = 28, duration = 0.75) {
  list(els).forEach((e, i) => fx(e, [{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: "none" }], { delay: delay + i * step, duration }));
}

/** Aparece creciendo desde chico con un rebote. */
export function pop(els: Element | Element[] | NodeListOf<Element>, delay = 0, step = 0.09, from = 0.55) {
  list(els).forEach((e, i) =>
    fx(e, [{ opacity: 0, transform: `scale(${from})` }, { opacity: 1, transform: "none" }], { delay: delay + i * step, duration: 0.7, ease: SPRING })
  );
}

/** Entra deslizándose desde un costado. */
export function slide(els: Element | Element[] | NodeListOf<Element>, dir: -1 | 1, delay = 0, step = 0.08, dist = 60) {
  list(els).forEach((e, i) =>
    fx(e, [{ opacity: 0, transform: `translateX(${dist * dir}px)` }, { opacity: 1, transform: "none" }], { delay: delay + i * step, duration: 0.8 })
  );
}

/** Se abre como una cortina (recorte) de izquierda a derecha. */
export function wipe(els: Element | Element[] | NodeListOf<Element>, delay = 0, step = 0.1, duration = 0.9) {
  list(els).forEach((e, i) =>
    fx(e, [{ clipPath: "inset(0 100% 0 0)", opacity: 0.4 }, { clipPath: "inset(0 0 0 0)", opacity: 1 }], { delay: delay + i * step, duration, ease: SOFT })
  );
}

/** Crece desde un borde (barras, cintas). */
export function grow(els: Element | Element[] | NodeListOf<Element>, delay = 0, step = 0.06, axis: "x" | "y" = "x", duration = 0.95) {
  list(els).forEach((e, i) => {
    (e as HTMLElement).style.transformOrigin = axis === "x" ? "0 50%" : "50% 100%";
    fx(e, [{ transform: axis === "x" ? "scaleX(0)" : "scaleY(0)" }, { transform: "none" }], { delay: delay + i * step, duration, ease: SPRING });
  });
}

/** Parte el texto en palabras que suben desde detrás de una máscara (titulares). */
export function wordsIn(el: HTMLElement, delay = 0, step = 0.09) {
  const text = el.textContent ?? "";
  el.setAttribute("aria-label", text);
  el.innerHTML = text
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => `<span class="uw-word" aria-hidden="true"><span class="uw-word__in">${escapeHtml(w)}</span></span>`)
    .join(" ");
  el.querySelectorAll<HTMLElement>(".uw-word__in").forEach((w, i) =>
    fx(w, [{ transform: "translateY(115%) rotate(4deg)" }, { transform: "none" }], { delay: delay + i * step, duration: 0.85, ease: EASE })
  );
}

/** Letras que entran una por una, del desenfoque a nítidas. */
export function lettersIn(el: HTMLElement, delay = 0, step = 0.04) {
  const text = el.textContent ?? "";
  el.setAttribute("aria-label", text);
  el.innerHTML = [...text].map((ch) => `<span class="uw-ch" aria-hidden="true">${ch === " " ? "&nbsp;" : escapeHtml(ch)}</span>`).join("");
  el.querySelectorAll<HTMLElement>(".uw-ch").forEach((c, i) =>
    fx(c, [{ opacity: 0, transform: "translateY(0.45em) scale(0.8)", filter: "blur(10px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], {
      delay: delay + i * step,
      duration: 0.9,
      ease: SPRING,
    })
  );
}

/** Número que sube hasta su valor (con un "tic" opcional por cada paso visible). */
export function countUp(
  el: HTMLElement,
  to: number,
  o: { seconds?: number; delay?: number; format?: (n: number) => string; onTick?: (frac: number) => void } = {}
) {
  const format = o.format ?? ((n: number) => Math.round(n).toLocaleString(currentLanguage() === "es" ? "es-AR" : currentLanguage()));
  if (isStatic()) {
    el.textContent = format(to);
    return;
  }
  el.textContent = format(0);
  let lastShown = format(0);
  const ctl = animate(0, to, {
    duration: (o.seconds ?? 1.8) * k(),
    delay: ((o.delay ?? 0) + lead) * k(),
    ease: [0.16, 1, 0.3, 1],
    onUpdate: (v) => {
      const s = format(v);
      if (s !== lastShown) {
        lastShown = s;
        el.textContent = s;
        o.onTick?.(to ? v / to : 1);
      }
    },
  });
  ctl.finished.then(() => (el.textContent = format(to))).catch(() => {});
  scope.add(() => ctl.stop());
}

/** Dibuja trazos de un SVG como si se escribieran (los trazos necesitan `pathLength="1"`). */
export function draw(root: ParentNode, delay = 0, step = 0.12, duration = 1.3) {
  root.querySelectorAll<SVGGeometryElement>("[data-draw]").forEach((p, i) => {
    fx(p, [{ strokeDasharray: "1", strokeDashoffset: "1" }, { strokeDasharray: "1", strokeDashoffset: "0" }], {
      delay: delay + i * step,
      duration,
      ease: SOFT,
    });
  });
}

/** Flota suavemente sin parar (adornos). */
export function float(el: Element, amp = 10, seconds = 5, delay = 0) {
  fx(el, [{ transform: `translateY(${amp}px)` }, { transform: `translateY(${-amp}px)` }], {
    duration: seconds,
    delay: -delay,
    ease: "ease-in-out",
    iterations: Infinity,
    direction: "alternate",
    fill: "none",
  });
}

/** Latido: crece y vuelve, en bucle. */
export function breathe(el: Element, scale = 1.06, seconds = 3.2) {
  fx(el, [{ transform: "scale(1)" }, { transform: `scale(${scale})` }], { duration: seconds, ease: "ease-in-out", iterations: Infinity, direction: "alternate", fill: "none" });
}

/** Gira sin parar. */
export function spin(el: Element, seconds = 18, reverse = false) {
  fx(el, [{ transform: "rotate(0turn)" }, { transform: `rotate(${reverse ? -1 : 1}turn)` }], { duration: seconds, ease: "linear", iterations: Infinity, fill: "none" });
}

/** Lleva los elementos con `data-depth` hacia donde apunta el mouse (profundidad en píxeles). */
export function parallax(stage: HTMLElement): () => void {
  if (isStatic()) return () => {};
  let raf = 0;
  let tx = 0;
  let ty = 0;
  let cx = 0;
  let cy = 0;
  const onMove = (e: PointerEvent) => {
    tx = (e.clientX / window.innerWidth - 0.5) * 2;
    ty = (e.clientY / window.innerHeight - 0.5) * 2;
    if (!raf) raf = requestAnimationFrame(step);
  };
  const step = () => {
    raf = 0;
    cx += (tx - cx) * 0.12;
    cy += (ty - cy) * 0.12;
    stage.querySelectorAll<HTMLElement>("[data-depth]").forEach((el) => {
      const d = Number(el.dataset.depth) || 0;
      el.style.translate = `${(cx * d).toFixed(1)}px ${(cy * d).toFixed(1)}px`;
    });
    if (Math.abs(tx - cx) > 0.003 || Math.abs(ty - cy) > 0.003) raf = requestAnimationFrame(step);
  };
  window.addEventListener("pointermove", onMove);
  return () => {
    window.removeEventListener("pointermove", onMove);
    cancelAnimationFrame(raf);
  };
}

/** Confeti de notas y chispas: un chorro desde `origin` que cae con gravedad. */
export function burst(host: HTMLElement, origin: { x: number; y: number }, hue: number, count = 90) {
  if (isStatic()) return;
  const cv = document.createElement("canvas");
  cv.className = "uw-confetti";
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = host.clientWidth * dpr;
  cv.height = host.clientHeight * dpr;
  host.appendChild(cv);
  const ctx = cv.getContext("2d")!;
  ctx.scale(dpr, dpr);
  const parts = Array.from({ length: count }, () => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
    const v = 6 + Math.random() * 11;
    return {
      x: origin.x,
      y: origin.y,
      vx: Math.cos(a) * v,
      vy: Math.sin(a) * v,
      r: 3 + Math.random() * 5,
      rot: Math.random() * 6.28,
      vr: (Math.random() - 0.5) * 0.4,
      hue: hue + (Math.random() - 0.5) * 120,
      shape: Math.floor(Math.random() * 3),
      life: 1,
    };
  });
  let raf = 0;
  let stopped = false;
  const tick = () => {
    ctx.clearRect(0, 0, cv.width, cv.height);
    let alive = 0;
    for (const p of parts) {
      p.vy += 0.28;
      p.vx *= 0.992;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      p.life -= 0.0075;
      if (p.life <= 0 || p.y > host.clientHeight + 20) continue;
      alive++;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 1.6));
      ctx.fillStyle = `hsl(${p.hue} 90% 66%)`;
      if (p.shape === 0) ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r);
      else if (p.shape === 1) {
        ctx.beginPath();
        ctx.arc(0, 0, p.r * 0.7, 0, 6.28);
        ctx.fill();
      } else {
        // una corchea chiquita
        ctx.beginPath();
        ctx.ellipse(0, 0, p.r * 0.9, p.r * 0.6, -0.4, 0, 6.28);
        ctx.fill();
        ctx.fillRect(p.r * 0.6, -p.r * 2.4, 1.6, p.r * 2.4);
      }
      ctx.restore();
    }
    if (alive > 0 && !stopped) raf = requestAnimationFrame(tick);
    else cv.remove();
  };
  raf = requestAnimationFrame(tick);
  const stop = () => {
    stopped = true;
    cancelAnimationFrame(raf);
    cv.remove();
  };
  scope.add(stop);
  window.setTimeout(stop, 6000);
}

/** Un texto entre `{...}` se resalta con el color de acento de la diapositiva. */
export function accentText(text: string): string {
  return escapeHtml(text).replace(/\{(.+?)\}/g, '<em class="uw-em">$1</em>');
}
