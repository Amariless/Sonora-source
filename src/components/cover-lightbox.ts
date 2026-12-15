import { icon } from "../lib/icons";
import { speedFactor } from "../lib/motion";
import { coverLargeSrc, coverOriginalSrc } from "../lib/cover-src";

// Visor de portada. Tres capas:
//   .cover-lightbox__stage  → viaja (transform: lo hace el compositor)
//   .cover-lightbox__frame  → recorte (clip-path con esquinas redondeadas)
//   .cover-lightbox__img    → la imagen
// El zoom con clic NO mueve esas capas: se dibuja aparte, en un lienzo a pantalla completa (ver «Zoom»).
// La imagen se muestra con su forma real (sin barras alrededor). Durante el vuelo el recorte se anima hasta
// quedar IGUAL al de la miniatura (cuadrada con la imagen recortada al centro, o entera si la miniatura es
// "contain"): antes una portada rectangular volvía con su forma original y saltaba a la cuadrada al final.
// El vuelo es una lista de cuadros clave con easing lineal (un resorte al abrir) calculados aquí, así se puede
// partir desde CUALQUIER punto: si se cierra a mitad de la apertura, la vuelta arranca donde esté la imagen.

const STEPS = 56;

/** Progreso 0→1 de un resorte subamortiguado (pasa un poco de 1 y asienta). */
function springAt(t: number, zeta = 0.74, omega = 13.5): number {
  if (t >= 1) return 1;
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  const e = Math.exp(-zeta * omega * t);
  const p = 1 - e * (Math.cos(wd * t) + ((zeta * omega) / wd) * Math.sin(wd * t));
  // Se normaliza para que en t=1 valga exactamente 1 (el resorte aún no terminó de asentar).
  const end = 1 - Math.exp(-zeta * omega) * (Math.cos(wd) + ((zeta * omega) / wd) * Math.sin(wd));
  return p + (1 - end) * t * t;
}
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Estado de la imagen en un instante del vuelo: posición, escala y recorte (en px locales de la imagen). */
interface FlightState {
  dx: number;
  dy: number;
  s: number;
  ix: number; // recorte a izquierda y derecha
  iy: number; // recorte arriba y abajo
  r: number; // radio de las esquinas (px locales)
}
const lerpState = (a: FlightState, b: FlightState, p: number): FlightState => {
  const pc = clamp(p, 0, 1); // el recorte no se pasa del destino aunque el resorte sí
  return {
    dx: a.dx + (b.dx - a.dx) * p,
    dy: a.dy + (b.dy - a.dy) * p,
    s: a.s + (b.s - a.s) * p,
    ix: a.ix + (b.ix - a.ix) * pc,
    iy: a.iy + (b.iy - a.iy) * pc,
    r: Math.max(0, a.r + (b.r - a.r) * pc),
  };
};
const transformOf = (f: FlightState) => `translate3d(${f.dx}px, ${f.dy}px, 0) scale(${f.s})`;
const clipOf = (f: FlightState) => `inset(${f.iy}px ${f.ix}px round ${f.r}px)`;

function fadeEl(el: Element, from: number, to: number, ms: number, delay = 0, easing = "ease-out") {
  return el.animate([{ opacity: from }, { opacity: to }], { duration: ms, delay, easing, fill: "both" });
}

interface Instance {
  el: HTMLDivElement;
  close(): void;
  destroy(): void;
}
let current: Instance | null = null;

function mount(coverSrc: string, source: HTMLElement | null): Instance {
  const el = document.createElement("div");
  el.className = "cover-lightbox";
  el.innerHTML = `
    <div class="cover-lightbox__backdrop"></div>
    <div class="cover-lightbox__stage" style="opacity:0">
      <div class="cover-lightbox__frame">
        <img class="cover-lightbox__img" src="${coverSrc}" alt="" draggable="false" />
      </div>
    </div>
    <canvas class="cover-lightbox__zoom" aria-hidden="true"></canvas>
    <button class="cover-lightbox__close" title="Cerrar (Esc)">${icon("x", 18)}</button>
  `;
  const backdrop = el.querySelector<HTMLElement>(".cover-lightbox__backdrop")!;
  const closeBtn = el.querySelector<HTMLElement>(".cover-lightbox__close")!;
  const stage = el.querySelector<HTMLElement>(".cover-lightbox__stage")!;
  const frame = el.querySelector<HTMLElement>(".cover-lightbox__frame")!;
  const img = el.querySelector<HTMLImageElement>(".cover-lightbox__img")!;
  const view = el.querySelector<HTMLCanvasElement>(".cover-lightbox__zoom")!;
  stage.style.transformOrigin = "0 0";
  img.style.transformOrigin = "0 0";

  let sourceEl: HTMLElement | null = source && source.isConnected ? source : null;
  let closing = false;
  let destroyed = false;
  let shown = false; // la imagen ya se hizo visible (empezó el vuelo o el fundido)
  let settled = false; // terminó de abrir: ya se puede hacer zoom
  let openAnims: Animation[] = [];
  let openMs = 0;
  let openFrom: FlightState | null = null;
  let boxW = 0;
  let boxH = 0;
  let ratio = 1;
  let radius = 8;

  /** Rectángulo de la imagen en reposo (centrada), sin ninguna animación. */
  function natRect() {
    const c = el.getBoundingClientRect();
    return { left: (c.width - boxW) / 2 + c.left, top: (c.height - boxH) / 2 + c.top };
  }

  function sizeBox() {
    ratio = img.naturalWidth / img.naturalHeight || 1;
    const m = Math.min(window.innerWidth * 0.8, window.innerHeight * 0.8, 640);
    boxW = ratio >= 1 ? m : m * ratio;
    boxH = ratio >= 1 ? m / ratio : m;
    stage.style.width = `${boxW}px`;
    stage.style.height = `${boxH}px`;
    radius = parseFloat(getComputedStyle(stage).borderTopLeftRadius) || 8;
    frame.style.clipPath = `inset(0px 0px round ${radius}px)`;
  }

  const identity = (): FlightState => ({ dx: 0, dy: 0, s: 1, ix: 0, iy: 0, r: radius });

  /** Cómo debe verse la imagen para coincidir con la miniatura (recorte incluido). */
  function thumbState(): FlightState | null {
    if (!sourceEl || !sourceEl.isConnected) return null;
    const b = sourceEl.getBoundingClientRect();
    if (b.width === 0 || b.height === 0) return null;
    const cs = getComputedStyle(sourceEl);
    const sa = b.width / b.height;
    const whole = cs.objectFit === "contain" || cs.objectFit === "scale-down";
    let cw = boxW; // parte de la imagen que se ve en la miniatura (px locales)
    let ch = boxH;
    let left = b.left;
    let top = b.top;
    let s: number;
    if (whole) {
      // Se ve entera, con barras: el destino es el rectángulo que ocupa la imagen dentro de la caja.
      const tw = ratio > sa ? b.width : b.height * ratio;
      const th = ratio > sa ? b.width / ratio : b.height;
      left = b.left + (b.width - tw) / 2;
      top = b.top + (b.height - th) / 2;
      s = tw / boxW;
    } else {
      // Recortada al centro (object-fit: cover).
      if (ratio > sa) cw = boxH * sa;
      else ch = boxW / sa;
      s = b.width / cw;
    }
    const ix = (boxW - cw) / 2;
    const iy = (boxH - ch) / 2;
    const nat = natRect();
    const rs = cs.borderTopLeftRadius;
    const r = rs.endsWith("%") ? (parseFloat(rs) / 100) * Math.min(b.width, b.height) : parseFloat(rs) || 0;
    return { dx: left - nat.left - s * ix, dy: top - nat.top - s * iy, s, ix, iy, r: r / s };
  }

  /** Reproduce un vuelo entre dos estados: el movimiento en el escenario, el recorte en el marco. */
  function fly(from: FlightState, to: FlightState, ms: number, prog: (t: number) => number): Animation[] {
    const frames: Keyframe[] = [];
    const clips: Keyframe[] = [];
    for (let i = 0; i <= STEPS; i++) {
      const st = lerpState(from, to, prog(i / STEPS));
      frames.push({ transform: transformOf(st) });
      clips.push({ clipPath: clipOf(st) });
    }
    return [
      stage.animate(frames, { duration: ms, easing: "linear", fill: "both" }),
      frame.animate(clips, { duration: ms, easing: "linear", fill: "both" }),
    ];
  }

  // ---------- Zoom con clic ----------
  // La imagen ampliada se DIBUJA en un lienzo a pantalla completa, cuadro a cuadro y siempre a su tamaño real: así
  // se ve nítida también en movimiento. Antes se ampliaba con transiciones CSS, que estiraban una capa chica
  // (borrosa), abrían el recorte tarde (el zoom empezaba dentro de la caja) y, al reiniciarse con cada movimiento
  // del puntero, iban y venían. Zoom y posición siguen a su objetivo con un resorte sin rebote, que no se reinicia.
  const ZOOM_CLICK = 3;
  const ZOOM_MAX = 6;
  const WIN_MARGIN = 14;
  const STIFFNESS = 22;
  const cur = { z: 1, fx: 0.5, fy: 0.5 };
  const goal = { z: 1, fx: 0.5, fy: 0.5 };
  const vel = { z: 0, fx: 0, fy: 0 };
  let raf = 0;
  let lastTick = 0;
  let zooming = false; // el lienzo es lo que se ve
  let full: HTMLImageElement | null = null; // la original, ya decodificada
  let originalRequested = false;

  function loadOriginal() {
    if (originalRequested) return;
    originalRequested = true;
    const o = new Image();
    o.src = coverOriginalSrc(coverSrc);
    void o.decode().then(
      () => {
        if (destroyed || o.naturalWidth <= img.naturalWidth) return;
        full = o;
        if (zooming && !closing) wake();
      },
      () => {},
    );
  }

  /** Dónde cae la imagen (x, y, w, h) y qué parte se ve (c*), en px de la ventana. */
  interface Shot {
    x: number;
    y: number;
    w: number;
    h: number;
    cx0: number;
    cy0: number;
    cx1: number;
    cy1: number;
    r: number;
  }

  // fx/fy = puntero de 0 a 1 sobre la ventana: ese mismo punto de la imagen queda bajo el puntero a cualquier zoom.
  function zoomShot(): Shot {
    const winW = window.innerWidth - WIN_MARGIN * 2;
    const winH = window.innerHeight - WIN_MARGIN * 2;
    const w = boxW * cur.z;
    const h = boxH * cur.z;
    const x = WIN_MARGIN + (winW - w) * (w <= winW ? 0.5 : cur.fx);
    const y = WIN_MARGIN + (winH - h) * (h <= winH ? 0.5 : cur.fy);
    return {
      x,
      y,
      w,
      h,
      cx0: Math.max(x, WIN_MARGIN),
      cy0: Math.max(y, WIN_MARGIN),
      cx1: Math.min(x + w, WIN_MARGIN + winW),
      cy1: Math.min(y + h, WIN_MARGIN + winH),
      r: radius,
    };
  }

  function paint(shot: Shot) {
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(window.innerWidth * dpr);
    const ch = Math.round(window.innerHeight * dpr);
    if (view.width !== cw || view.height !== ch) {
      view.width = cw;
      view.height = ch;
    }
    const g = view.getContext("2d");
    if (!g) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cw, ch);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.imageSmoothingQuality = "high";
    g.save();
    g.beginPath();
    g.roundRect(shot.cx0, shot.cy0, shot.cx1 - shot.cx0, shot.cy1 - shot.cy0, shot.r);
    g.clip();
    g.drawImage(full ?? img, shot.x, shot.y, shot.w, shot.h);
    g.restore();
  }

  function tick(now: number) {
    raf = 0;
    const dt = lastTick ? Math.min(0.05, (now - lastTick) / 1000) : 1 / 60;
    lastTick = now;
    const k = speedFactor();
    const omega = k > 0 ? STIFFNESS / k : 0;
    const step = (key: "z" | "fx" | "fy") => {
      if (omega === 0) {
        cur[key] = goal[key];
        return;
      }
      const off = cur[key] - goal[key];
      const t = (vel[key] + omega * off) * dt;
      const decay = Math.exp(-omega * dt);
      cur[key] = goal[key] + (off + t) * decay;
      vel[key] = (vel[key] - omega * t) * decay;
    };
    step("z");
    step("fx");
    step("fy");
    // Quieto cuando lo que falta es menos de medio píxel en pantalla.
    const done =
      Math.abs(cur.z - goal.z) * Math.max(boxW, boxH) < 0.5 &&
      Math.abs(cur.fx - goal.fx) * Math.abs(window.innerWidth - boxW * cur.z) < 0.5 &&
      Math.abs(cur.fy - goal.fy) * Math.abs(window.innerHeight - boxH * cur.z) < 0.5;
    if (done) {
      Object.assign(cur, goal);
      vel.z = vel.fx = vel.fy = 0;
    }
    paint(zoomShot());
    if (!done) {
      stage.style.opacity = "0";
      raf = requestAnimationFrame(tick);
      return;
    }
    lastTick = 0;
    if (goal.z > 1) {
      stage.style.opacity = "0";
    } else {
      // De vuelta al tamaño normal: se muestra la imagen de siempre y, un cuadro después, se quita el lienzo.
      zooming = false;
      stage.style.opacity = "1";
      raf = requestAnimationFrame(() => {
        raf = 0;
        view.style.display = "none";
      });
    }
  }

  function wake() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(tick);
  }

  function aim(z: number, clientX: number, clientY: number) {
    goal.z = z;
    if (z > 1) {
      goal.fx = clamp((clientX - WIN_MARGIN) / (window.innerWidth - WIN_MARGIN * 2), 0, 1);
      goal.fy = clamp((clientY - WIN_MARGIN) / (window.innerHeight - WIN_MARGIN * 2), 0, 1);
    }
    if (!zooming) {
      if (z <= 1) return;
      zooming = true;
      cur.z = 1;
      cur.fx = goal.fx; // a tamaño normal la imagen está centrada: la posición no se ve todavía
      cur.fy = goal.fy;
      vel.z = vel.fx = vel.fy = 0;
      view.style.display = "block";
    }
    wake();
  }

  img.addEventListener("click", (e) => {
    if (!settled || closing) return;
    loadOriginal();
    aim(ZOOM_CLICK, e.clientX, e.clientY);
  });
  view.addEventListener("click", (e) => {
    if (closing) return;
    const s = zoomShot();
    // Clic en la imagen: vuelve al tamaño normal (o amplía, si estaba volviendo). Fuera de ella: cierra.
    if (e.clientX < s.cx0 || e.clientX > s.cx1 || e.clientY < s.cy0 || e.clientY > s.cy1) close();
    else aim(goal.z > 1 ? 1 : ZOOM_CLICK, e.clientX, e.clientY);
  });
  view.addEventListener("pointermove", (e) => {
    if (goal.z > 1 && !closing) aim(goal.z, e.clientX, e.clientY);
  });
  stage.addEventListener("pointerenter", () => {
    if (settled) loadOriginal(); // se adelanta la descarga: casi seguro que hará clic
  });
  el.addEventListener(
    "wheel",
    (e) => {
      if (!settled || closing) return;
      e.preventDefault();
      const next = clamp(goal.z * Math.exp(-e.deltaY * 0.0025), 1, ZOOM_MAX);
      const z = next < 1.04 ? 1 : next;
      if (z > 1) loadOriginal();
      aim(z, e.clientX, e.clientY);
    },
    { passive: false },
  );

  /** Cierre con el zoom puesto: un solo viaje, desde lo ampliado hasta la miniatura. */
  function closeFromZoom(ms: number) {
    cancelAnimationFrame(raf);
    stage.style.opacity = "0";
    const from = zoomShot();
    const th = thumbState();
    if (!th) {
      const out = view.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms * 0.65, easing: "ease-out", fill: "both" });
      void out.finished.then(destroy, destroy);
      return;
    }
    const nat = natRect();
    const x = nat.left + th.dx;
    const y = nat.top + th.dy;
    const w = boxW * th.s;
    const h = boxH * th.s;
    const to: Shot = { x, y, w, h, cx0: x + th.ix * th.s, cy0: y + th.iy * th.s, cx1: x + w - th.ix * th.s, cy1: y + h - th.iy * th.s, r: th.r * th.s };
    let t0 = 0;
    const step = (now: number) => {
      t0 ||= now;
      const t = clamp((now - t0) / ms, 0, 1);
      const p = easeInOut(t);
      const mix = { ...from };
      for (const key of Object.keys(mix) as (keyof Shot)[]) mix[key] = from[key] + (to[key] - from[key]) * p;
      paint(mix);
      if (t < 1) raf = requestAnimationFrame(step);
      else destroy();
    };
    raf = requestAnimationFrame(step);
  }

  // ---------- Cierre ----------
  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") close();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelAnimationFrame(raf);
    document.removeEventListener("keydown", onKeydown);
    sourceEl?.style.removeProperty("visibility");
    sourceEl = null;
    el.remove();
    if (current === inst) current = null;
  }

  /** Dónde está la imagen ahora mismo (por si se cierra a mitad de la apertura). */
  function currentState(): FlightState {
    const anim = openAnims[0];
    if (!anim || !openFrom || openMs <= 0) return identity();
    const t = clamp(Number(anim.currentTime ?? openMs) / openMs, 0, 1);
    return lerpState(openFrom, identity(), springAt(t));
  }

  function close() {
    if (closing || destroyed) return;
    closing = true;
    document.removeEventListener("keydown", onKeydown);
    const k = speedFactor();
    if (k === 0) {
      destroy();
      return;
    }
    fadeEl(backdrop, 1, 0, 300 * k);
    fadeEl(closeBtn, 1, 0, 150 * k);
    if (zooming) {
      closeFromZoom(360 * k);
      return;
    }
    if (!shown) {
      // Se cerró antes de que la imagen apareciera: solo se desvanece el fondo.
      window.setTimeout(destroy, 300 * k);
      return;
    }
    const from = settled ? identity() : currentState();
    // Se congela en el punto actual antes de soltar la animación de apertura, y desde ahí vuelve.
    stage.style.transform = transformOf(from);
    frame.style.clipPath = clipOf(from);
    openAnims.forEach((a) => a.cancel());
    openAnims = [];
    stage.style.opacity = "1";
    const to = thumbState();
    if (to) {
      const anims = fly(from, to, 340 * k, easeInOut);
      void anims[0].finished.then(destroy, destroy);
    } else {
      const out = stage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220 * k, easing: "ease-out", fill: "both" });
      void out.finished.then(destroy, destroy);
    }
  }

  // ---------- Apertura ----------
  el.addEventListener("click", (e) => {
    // Cerrar al hacer clic en cualquier lado que no sea la imagen misma.
    const t = e.target as HTMLElement;
    if (t === el || t.classList.contains("cover-lightbox__backdrop") || t.closest(".cover-lightbox__close")) close();
  });
  document.addEventListener("keydown", onKeydown);
  document.body.appendChild(el);
  // Hallazgo 10 (auditoría): foco inicial en el botón de cerrar al montar.
  closeBtn.focus();

  const k = speedFactor();
  if (k !== 0) {
    fadeEl(backdrop, 0, 1, 360 * k);
    fadeEl(closeBtn, 0, 1, 250 * k, 220 * k);
  }

  // La versión grande (hasta 1024 px) se pide antes del vuelo y se espera un instante a que esté decodificada: así la
  // imagen sale ya nítida y no hay que cambiarla a mitad del viaje. Si tarda, vuela con la que ya se ve en pantalla.
  const big = new Image();
  big.src = coverLargeSrc(coverSrc);
  // Si la imagen que ya está en pantalla es grande (panel lateral) no hace falta esperar nada.
  const alreadyBig = ((sourceEl as HTMLImageElement | null)?.naturalWidth ?? 0) >= 700;
  const bigReady =
    k === 0 || alreadyBig
      ? Promise.resolve(false)
      : Promise.race([big.decode().then(() => true, () => false), new Promise<boolean>((r) => window.setTimeout(() => r(false), 220))]);

  const start = async () => {
    if (destroyed || closing) return;
    if (await bigReady) {
      img.src = big.src;
      await img.decode().catch(() => {});
    }
    if (destroyed || closing) return;
    sizeBox();
    shown = true;
    if (k === 0) {
      stage.style.opacity = "1";
      settled = true;
      return;
    }
    const from = thumbState();
    if (from && sourceEl) {
      sourceEl.style.visibility = "hidden";
      stage.style.opacity = "1";
      openMs = 520 * k;
      openFrom = from;
      openAnims = fly(from, identity(), openMs, springAt);
      const mine = openAnims[0];
      void mine.finished.then(
        () => {
          if (destroyed || closing || openAnims[0] !== mine) return;
          openAnims.forEach((a) => a.cancel());
          openAnims = [];
          settled = true;
        },
        () => {},
      );
    } else {
      stage.style.removeProperty("opacity");
      stage.animate([{ opacity: 0, transform: "scale(0.94)" }, { opacity: 1, transform: "none" }], { duration: 300 * k, easing: "cubic-bezier(0.32, 0.08, 0.24, 1)" });
      window.setTimeout(() => {
        if (!destroyed && !closing) settled = true;
      }, 300 * k);
    }
    // La grande llegó tarde: se cambia al terminar el vuelo.
    void bigReady.then((ok) => {
      if (!ok && !alreadyBig) void big.decode().then(() => !destroyed && !closing && img.isConnected && !zooming && (img.src = big.src), () => {});
    });
  };
  // La imagen ya suele estar en caché; si no, se espera a que tenga tamaño.
  if (img.complete && img.naturalWidth > 0) void start();
  else img.decode().then(() => void start(), () => void start());

  const inst: Instance = { el, close, destroy };
  return inst;
}

/// Abre la portada en grande, centrada sobre el resto de la UI (punto 2).
/// Si se pasa el elemento de la miniatura, la portada "viaja" desde ahí hasta
/// el centro (y vuelve al cerrar). No hace nada si no hay portada (src vacío).
/// Con la imagen abierta, un clic la agranda (la rueda ajusta el nivel) y al mover el
/// puntero se recorre; otro clic vuelve al tamaño normal.
export function openCoverLightbox(coverSrc: string, source?: HTMLElement | null) {
  if (!coverSrc) return;
  current?.destroy();
  current = mount(coverSrc, source ?? null);
}
