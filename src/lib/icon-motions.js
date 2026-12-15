// Animaciones de los iconos. Cada una es una función f(k) con k de 0 a 1 que deja el dibujo en un punto de la vuelta;
// en 0 y en 1 se ve exactamente igual (el icono en reposo), así que se repite sin costuras.
// Lo usan la app (lib/icon-anim.ts) y la página de muestra (docs/propuestas/src/make.py): hay un solo original.
// Colores: currentColor, var(--acc) (énfasis) y var(--ico-bg) (el fondo que hay detrás, para tapar piezas).
// Los índices `e[n]` son las figuras del SVG de lucide, en el orden del archivo.

// ---------- cuentas ----------
const PI = Math.PI;
const cl = (v) => Math.max(0, Math.min(1, v));
const seg = (k, a, b) => cl((k - a) / (b - a));
const lerp = (a, b, t) => a + (b - a) * t;
const io = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const out = (t) => 1 - Math.pow(1 - t, 3);
const back = (t) => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2);
const pulse = (k, a, b) => Math.sin(PI * seg(k, a, b));
/** Pasa por los puntos [momento, valor] con arranque y frenada suaves entre cada par. */
function keys(k, list, ease = io) {
  if (k <= list[0][0]) return list[0][1];
  for (let i = 1; i < list.length; i++) {
    const [t1, v1] = list[i];
    if (k <= t1) {
      const [t0, v0] = list[i - 1];
      return lerp(v0, v1, ease(seg(k, t0, t1)));
    }
  }
  return list[list.length - 1][1];
}
/** 0 en los extremos, 1 en el medio, con entrada y salida suaves. */
const env = (k, ramp = 0.14) => io(seg(k, 0, ramp)) * (1 - io(seg(k, 1 - ramp, 1)));

// ---------- dibujo ----------
const NS = "http://www.w3.org/2000/svg";
const f2 = (v) => Math.round(v * 1000) / 1000;
function tf(el, { x = 0, y = 0, r = 0, s = 1, sx = s, sy = s, cx = 12, cy = 12, kx = 0 } = {}) {
  if (!x && !y && !(r % 360) && sx === 1 && sy === 1 && !kx) return el.removeAttribute("transform");
  el.setAttribute("transform", `translate(${f2(x + cx)} ${f2(y + cy)}) rotate(${f2(r)}) skewX(${f2(kx)}) scale(${f2(sx)} ${f2(sy)}) translate(${-cx} ${-cy})`);
}
const op = (el, v) => (v >= 0.999 ? el.removeAttribute("opacity") : el.setAttribute("opacity", f2(cl(v))));
/** Deja ver solo el tramo [a, b] (de 0 a 1) del trazo. Sin puntos sueltos cuando el tramo es nulo. */
function trim(el, a, b) {
  if (b - a <= 0.035) return el.setAttribute("visibility", "hidden");
  el.removeAttribute("visibility");
  if (a <= 0.001 && b >= 0.999) {
    el.removeAttribute("stroke-dasharray");
    el.removeAttribute("stroke-dashoffset");
    return;
  }
  const L = el._len || (el._len = el.getTotalLength());
  el.setAttribute("stroke-dasharray", `${f2((b - a) * L)} ${f2(L * 3)}`);
  el.setAttribute("stroke-dashoffset", f2(-a * L));
}
/** Se recoge hacia el final y vuelve a escribirse desde el principio. */
function rewrite(el, k, a = 0, b = 0.25, c = 0.4, d = 0.8) {
  if (k < c) trim(el, io(seg(k, a, b)), 1);
  else trim(el, 0, io(seg(k, c, d)));
}
function set(el, attrs) {
  for (const [name, v] of Object.entries(attrs)) el.setAttribute(name, typeof v === "number" ? f2(v) : v);
}
/** Figura extra (nace invisible). `before` la coloca detrás de otra. */
function mk(svg, tag, attrs = {}, before = null) {
  const el = document.createElementNS(NS, tag);
  set(el, attrs);
  svg.insertBefore(el, before);
  return el;
}
const extra = (svg, tag, attrs, before) => {
  const el = mk(svg, tag, attrs, before);
  op(el, 0);
  return el;
};
const copy = (svg, el) => {
  const c = el.cloneNode(true);
  svg.appendChild(c);
  op(c, 0);
  return c;
};
const note = (svg) => extra(svg, "path", { d: "M0 0V-5l3 1.2M0 0a1.4 1.2 0 1 1-2.8 0 1.4 1.2 0 1 1 2.8 0" });

// ---------- piezas que se repiten ----------
/** La forma sale en una dirección mientras entra otra igual por detrás: se puede encadenar sin fin. */
function conveyor(svg, els, dx, dy, dist = 8) {
  const clones = els.map((el) => copy(svg, el));
  return (k) => {
    const p = io(seg(k, 0.08, 0.82));
    const stretch = 1 + 0.16 * Math.sin(PI * p);
    els.forEach((el, i) => {
      tf(el, { x: dx * dist * p, y: dy * dist * p, sx: dx ? stretch : 1, sy: dy ? stretch : 1 });
      op(el, 1 - cl(p * 1.5));
      tf(clones[i], { x: dx * dist * (p - 1), y: dy * dist * (p - 1), sx: dx ? stretch : 1, sy: dy ? stretch : 1 });
      op(clones[i], cl(p * 1.5 - 0.35));
    });
  };
}
const PLAY = [[6, 4], [13, 8.2], [13, 15.8], [6, 20], [13, 8.2], [20, 12], [20, 12], [13, 15.8]];
const PAUSE = [[5, 4], [10, 4], [10, 20], [5, 20], [14, 4], [19, 4], [19, 20], [14, 20]];
const quads = (p) => `M${p[0]}L${p[1]}L${p[2]}L${p[3]}ZM${p[4]}L${p[5]}L${p[6]}L${p[7]}Z`;

/** Repetir como lo hace la app: se prende con una vuelta y el lazo se retraza; se apaga girando hacia atrás. */
function repeatLikeApp(svg, e, one) {
  const g = mk(svg, "g");
  e.forEach((el) => g.appendChild(el));
  const [h1, s1, h2, s2, uno] = e;
  const dot = extra(svg, "circle", { cx: 12, cy: 25.5, r: 1.1, fill: "currentColor", stroke: "none" });
  const centre = (el, x, y, s) => tf(el, { s, cx: x, cy: y });
  return (k) => {
    const on = seg(k, 0.1, 0.55);
    const off = seg(k, 0.74, 0.96);
    const lit = k >= 0.1 && k < 0.85;
    svg.style.color = lit ? "var(--acc)" : "";
    op(dot, pulse(k, 0.1, 0.9) > 0 ? cl(seg(k, 0.12, 0.22) - seg(k, 0.76, 0.86)) : 0);
    const r = k < 0.74 ? keys(on, [[0, 0], [0.18, -30], [0.7, 380], [1, 360]]) : keys(off, [[0, 0], [0.55, -180], [1, -360]]);
    const s = k < 0.74 ? keys(on, [[0, 1], [0.18, 0.8], [0.7, 1.18], [1, 1]]) : keys(off, [[0, 1], [0.55, 0.78], [1, 1]]);
    tf(g, { r, s });
    // Los trazos se borran en un instante y se dibujan de nuevo.
    [s1, s2].forEach((p, i) => trim(p, 0, k < 0.06 ? 1 : k < 0.12 ? 1 - seg(k, 0.06, 0.12) : out(seg(k, 0.12 + i * 0.05, 0.42 + i * 0.05))));
    const head = k < 0.06 ? 1 : k < 0.12 ? 1 - seg(k, 0.06, 0.12) : back(seg(k, 0.32, 0.5));
    centre(h1, 19, 6, head);
    centre(h2, 5, 18, head);
    op(h1, cl(head * 2));
    op(h2, cl(head * 2));
    if (!one) return;
    const v = k < 0.1 ? 1 - seg(k, 0, 0.1) : back(seg(k, 0.4, 0.62));
    tf(uno, { s: v, r: k < 0.1 ? 0 : (1 - seg(k, 0.4, 0.62)) * -90 });
    op(uno, cl(v * 1.6));
  };
}

/** Deslizadores: cada fila o columna es tramo, perilla y tramo; el tramo sigue a la perilla. */
function sliders(k, list, vertical) {
  for (const s of list) {
    const p = keys(k, s.path);
    const near = p - (s.gapBefore ? 4 : 0);
    const far = p + (s.gapBefore ? 0 : 4);
    const at = s.at;
    if (vertical) {
      set(s.a, { d: `M${at} 3V${f2(near)}` });
      set(s.knob, { d: `M${at - 2} ${f2(p)}h4` });
      set(s.b, { d: `M${at} ${f2(far)}V21` });
    } else {
      set(s.a, { d: `M3 ${at}H${f2(near)}` });
      set(s.knob, { d: `M${f2(p)} ${at - 2}v4` });
      set(s.b, { d: `M${f2(far)} ${at}H21` });
    }
  }
}

// ---------- 1. Reproducción ----------
const PLAYBACK = {
  play: (svg) => {
    svg.innerHTML = "";
    const path = mk(svg, "path", { fill: "currentColor", "stroke-width": 1.6 });
    return (k) => {
      const t = keys(k, [[0, 0], [0.12, 0], [0.4, 1], [0.6, 1], [0.88, 0]]);
      set(path, { d: quads(PLAY.map((p, i) => [f2(lerp(p[0], PAUSE[i][0], t)), f2(lerp(p[1], PAUSE[i][1], t))])) });
    };
  },
  prev: (svg, [arrow, bar]) => {
    const run = conveyor(svg, [arrow], -1, 0, 8);
    return (k) => (run(k), tf(bar, { x: -1.6 * pulse(k, 0.15, 0.6) }));
  },
  next: (svg, [bar, arrow]) => {
    const run = conveyor(svg, [arrow], 1, 0, 8);
    return (k) => (run(k), tf(bar, { x: 1.6 * pulse(k, 0.15, 0.6) }));
  },
  shuffle: (svg, [headDown, headUp, long, stubA, stubB]) => {
    // La mitad de abajo de la segunda flecha se dibuja de izquierda a derecha (mismo trazo), para que todo fluya igual.
    set(stubB, { d: "M12.300 15.750l.359.450a4 4 0 0 0 3.300 1.800H22" });
    const strands = [[long], [stubA, stubB]].map((parts) => ({ old: parts, next: parts.map((el) => copy(svg, el)) }));
    /** Deja visible el tramo [a, b] de un recorrido repartido en varios trazos seguidos. */
    const span = (parts, a, b) => {
      const lens = parts.map((el) => el._len || (el._len = el.getTotalLength()));
      const total = lens.reduce((x, y) => x + y, 0);
      let from = 0;
      parts.forEach((el, i) => {
        const share = lens[i] / total;
        trim(el, cl((a - from) / share), cl((b - from) / share));
        from += share;
      });
    };
    return (k) => {
      // Un corte corre por las dos flechas: lo viejo sale por la punta y detrás llega el trazo nuevo.
      strands.forEach(({ old, next }, i) => {
        const p = 1.34 * io(seg(k, 0.08 + i * 0.1, 0.7 + i * 0.1));
        next.forEach((el) => op(el, 1));
        span(old, cl(p), 1);
        span(next, 0, cl(p - 0.34));
        if (p <= 0 || p >= 1.34) {
          span(old, 0, 1);
          next.forEach((el) => op(el, 0));
        }
      });
      [headUp, headDown].forEach((head, i) => {
        const hit = pulse(k, 0.44 + i * 0.1, 0.76 + i * 0.1);
        tf(head, { x: 2.600 * hit, s: 1 + 0.18 * hit, cx: 20, cy: i ? 18 : 6 });
      });
    };
  },
  repeat: (svg, e) => repeatLikeApp(svg, e, false),
  repeatOne: (svg, e) => repeatLikeApp(svg, e, true),
  volume: (svg, [cone, w1, w2]) => (k) => {
    [w1, w2].forEach((w, i) => {
      const gone = seg(k, 0, 0.18);
      const come = back(seg(k, 0.25 + i * 0.16, 0.5 + i * 0.16));
      const v = k < 0.22 ? 1 - gone : come;
      tf(w, { s: 0.5 + 0.5 * v, cx: 11 });
      op(w, cl(v * 1.4));
    });
    tf(cone, { s: 1 + 0.12 * pulse(k, 0.22, 0.42) + 0.08 * pulse(k, 0.4, 0.6), cx: 7 });
  },
  mute: (svg, [cone, a, b]) => (k) => {
    for (const [el, start] of [[a, 0.3], [b, 0.46]]) trim(el, k < 0.25 ? io(seg(k, 0, 0.18)) : 0, k < 0.25 ? 1 : out(seg(k, start, start + 0.16)));
    tf(cone, { x: -1.8 * pulse(k, 0.28, 0.75) });
  },
  heart: (svg, [heart]) => {
    const ring = extra(svg, "circle", { cx: 12, cy: 12, r: 10, style: "stroke:var(--acc)" });
    set(heart, { fill: "currentColor", "fill-opacity": 0 });
    return (k) => {
      tf(heart, { s: keys(k, [[0, 1], [0.1, 0.75], [0.22, 1.25], [0.32, 0.95], [0.42, 1.1], [0.52, 1], [0.76, 1], [0.86, 0.9], [0.98, 1]]) });
      set(heart, { "fill-opacity": keys(k, [[0.08, 0], [0.2, 1], [0.74, 1], [0.92, 0]]) });
      svg.style.color = k > 0.1 && k < 0.86 ? "var(--acc)" : "";
      set(ring, { r: 6 + 11 * out(seg(k, 0.2, 0.55)) });
      op(ring, 0.9 * pulse(k, 0.18, 0.55));
    };
  },
  star: (svg, [star]) => {
    const sparks = Array.from({ length: 8 }, () => extra(svg, "path", { style: "stroke:var(--acc)" }));
    set(star, { fill: "currentColor", "fill-opacity": 0 });
    return (k) => {
      tf(star, { s: keys(k, [[0, 1], [0.16, 0.6], [0.36, 1.2], [0.5, 1]]), r: keys(k, [[0, 0], [0.16, -72], [0.36, 8], [0.5, 0]]) });
      set(star, { "fill-opacity": keys(k, [[0.14, 0], [0.3, 1], [0.72, 1], [0.92, 0]]) });
      svg.style.color = k > 0.18 && k < 0.84 ? "var(--acc)" : "";
      const p = out(seg(k, 0.3, 0.66));
      sparks.forEach((s, i) => {
        const a = (i / 8) * PI * 2;
        const r0 = 11 + 5 * p;
        const r1 = r0 + 3 * (1 - p);
        set(s, { d: `M${f2(12 + Math.cos(a) * r0)} ${f2(12 + Math.sin(a) * r0)}L${f2(12 + Math.cos(a) * r1)} ${f2(12 + Math.sin(a) * r1)}` });
        op(s, pulse(k, 0.3, 0.68));
      });
    };
  },
  captions: (svg, [box, text]) => (k) => {
    rewrite(text, k, 0, 0.18, 0.28, 0.84);
    tf(box, { s: 1 + 0.06 * pulse(k, 0.82, 0.98) });
  },
  cornersOut: (svg, e) => (k) => {
    const d = keys(k, [[0, 0], [0.18, -1], [0.45, 2.8], [0.66, 2.8], [0.9, 0]]);
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([x, y], i) => tf(e[i], { x: x * d, y: y * d }));
  },
  cornersIn: (svg, e) => (k) => {
    const d = keys(k, [[0, 0], [0.18, -1], [0.45, 2.6], [0.66, 2.6], [0.9, 0]]);
    [[1, 1], [-1, 1], [1, -1], [-1, -1]].forEach(([x, y], i) => tf(e[i], { x: x * d, y: y * d }));
  },
  pip: (svg, [, win]) => (k) => {
    const t = keys(k, [[0, 0], [0.14, 0], [0.42, 1], [0.56, 1], [0.86, 0]], back);
    set(win, { x: lerp(12, 4, t), y: lerp(13, 6, t), width: lerp(10, 16, t), height: lerp(7, 12, t) });
  },
  queueAdd: (svg, e) => (k) => {
    [e[0], e[1], e[2]].forEach((l, i) => tf(l, { x: -2 * pulse(k, 0.08 + i * 0.07, 0.5 + i * 0.07) }));
    const s = keys(k, [[0, 1], [0.2, 0], [0.3, 0], [0.55, 1.35], [0.72, 1]]);
    for (const el of [e[3], e[4]]) {
      tf(el, { s, r: keys(k, [[0, 0], [0.2, 90], [0.3, 90], [0.72, 360]]), cx: 18 });
      op(el, cl(s * 3));
    }
  },
  queue: (svg, e) => (k) => {
    [e[0], e[1], e[2]].forEach((l, i) => rewrite(l, k, i * 0.05, 0.2 + i * 0.05, 0.3 + i * 0.08, 0.55 + i * 0.08));
    const y = keys(k, [[0, 0], [0.4, 0], [0.55, -3.5], [0.7, 0.8], [0.82, 0]]);
    tf(e[3], { y });
    tf(e[4], { y });
  },
};

// ---------- 2. Los de useAnimations que se sustituyen por uno propio ----------
const OWN = {
  settings2: {
    file: "sliders-vertical",
    note: "Las tres perillas suben y bajan y los tramos las siguen.",
    make: (svg, e) => (k) =>
      sliders(k, [
        { a: e[7], knob: e[6], b: e[8], at: 5, gapBefore: true, path: [[0, 14], [0.3, 9], [0.6, 17], [0.9, 14]] },
        { a: e[2], knob: e[0], b: e[1], at: 12, gapBefore: false, path: [[0.05, 8], [0.35, 15], [0.65, 6], [0.95, 8]] },
        { a: e[4], knob: e[3], b: e[5], at: 19, gapBefore: true, path: [[0.1, 16], [0.4, 9], [0.7, 18], [1, 16]] },
      ], true),
  },
  trash2: {
    file: "trash-2",
    note: "Se abre la tapa, cae el papel y se cierra con un golpe.",
    make: (svg, [l1, l2, body, lid, handle]) => {
      const paper = extra(svg, "rect", { x: 10, y: 0, width: 4, height: 4, rx: 0.8 });
      set(body, { style: "fill:var(--ico-bg)" });
      // El papel va detrás de todo: al entrar en el bote deja de verse.
      [paper, body, l1, l2, lid, handle].forEach((el) => svg.appendChild(el));
      return (k) => {
        const r = keys(k, [[0, 0], [0.22, -28], [0.6, -28], [0.72, 4], [0.8, 0]]);
        const y = keys(k, [[0, 0], [0.22, -2], [0.6, -2], [0.72, 0]]);
        for (const el of [lid, handle]) tf(el, { r, y, cx: 4, cy: 6 });
        const p = seg(k, 0.24, 0.62);
        tf(paper, { y: lerp(1.500, 13, p * p), r: p * 180, cx: 12, cy: 2 });
        op(paper, cl(p * 5) * (1 - seg(k, 0.55, 0.66)));
        const q = pulse(k, 0.7, 0.92);
        for (const el of [l1, l2, body]) tf(el, { sx: 1 + 0.06 * q, sy: 1 - 0.07 * q, cy: 22 });
      };
    },
  },
  copy: {
    file: "copy",
    note: "Las dos hojas se juntan y la copia sale de nuevo con impulso.",
    make: (svg, [front, sheet]) => {
      set(front, { style: "fill:var(--ico-bg)" });
      // La hoja de atrás se pinta antes, para que la de delante la tape al juntarse.
      svg.insertBefore(sheet, front);
      return (k) => {
        const d = keys(k, [[0, 0], [0.28, -5.5], [0.42, -5.5], [0.66, 1.4], [0.82, 0]]);
        tf(front, { x: d, y: d });
        tf(sheet, { s: 1 - 0.05 * pulse(k, 0.3, 0.5), cx: 9, cy: 9 });
      };
    },
  },
  info: {
    file: "info",
    note: "El punto salta y al caer aplasta el palito.",
    make: (svg, [ring, stem, dot]) => (k) => {
      tf(dot, { y: keys(k, [[0, 0], [0.14, 1], [0.38, -3.400], [0.56, 0.8], [0.66, 0]]) });
      const h = keys(k, [[0, 4], [0.14, 3.2], [0.36, 4.6], [0.56, 4], [0.64, 2.6], [0.8, 4.4], [0.92, 4]]);
      set(stem, { d: `M12 16v-${f2(h)}` });
      tf(ring, { s: 1 + 0.07 * pulse(k, 0.54, 0.8) });
    },
  },
  thumbUp: {
    file: "thumbs-up",
    note: "Toma impulso, sube el pulgar y saltan destellos.",
    make: (svg, [hand, wrist]) => {
      const sparks = ["M16 2.5l1.6-2", "M18.5 5.5l2.5-1", "M12.5 -0.5v-2.2"].map((d) => extra(svg, "path", { d }));
      return (k) => {
        const r = keys(k, [[0, 0], [0.2, 14], [0.42, -16], [0.6, 4], [0.74, 0]]);
        const y = keys(k, [[0, 0], [0.2, 1], [0.42, -2.5], [0.6, 0]]);
        for (const el of [hand, wrist]) tf(el, { r, y, cx: 5, cy: 20 });
        sparks.forEach((s, i) => {
          trim(s, seg(k, 0.55 + i * 0.03, 0.8 + i * 0.03), out(seg(k, 0.38 + i * 0.03, 0.62 + i * 0.03)));
          op(s, pulse(k, 0.38, 0.85) > 0 ? 1 : 0);
        });
      };
    },
  },
  calendar: {
    file: "calendar",
    note: "Se van marcando los días y luego se borran.",
    make: (svg, e) => {
      const days = [];
      for (const y of [14, 18]) for (const x of [7.5, 12, 16.5]) days.push({ el: extra(svg, "circle", { cx: x, cy: y, r: 1.1, fill: "currentColor", stroke: "none" }), x, y });
      return (k) => {
        days.forEach((d, i) => {
          const v = back(seg(k, 0.1 + i * 0.07, 0.24 + i * 0.07)) * (1 - io(seg(k, 0.72 + i * 0.035, 0.82 + i * 0.035)));
          tf(d.el, { s: v, cx: d.x, cy: d.y });
          op(d.el, cl(v * 2));
        });
        const y = -1.6 * pulse(k, 0.02, 0.2);
        tf(e[0], { y });
        tf(e[1], { y: -1.6 * pulse(k, 0.08, 0.26) });
      };
    },
  },
  notification2: {
    file: "bell",
    note: "La campana repica y el badajo va un paso atrás.",
    make: (svg, [clapper, bell]) => {
      const waves = ["M3 8.5c0-2.3.9-4.4 2.4-6", "M21 8.5c0-2.3-.9-4.4-2.4-6"].map((d) => extra(svg, "path", { d }));
      const swing = [[0, 0], [0.1, 20], [0.23, -17], [0.36, 13], [0.49, -9], [0.62, 5], [0.76, 0]];
      return (k) => {
        tf(bell, { r: keys(k, swing), cy: 2 });
        tf(clapper, { r: keys(k - 0.05, swing) * 1.5, cy: 2 });
        waves.forEach((w, i) => {
          tf(w, { x: (i ? 1 : -1) * 2 * pulse(k, 0.1, 0.7) });
          op(w, pulse(k, 0.06, 0.66));
        });
      };
    },
  },
};

// ---------- 3. El resto de los iconos de la app ----------
const M = {};
M["x"] = (svg, [a, b]) => (k) => {
  // Los trazos se acortan (sin desaparecer), la equis da media vuelta y vuelve a estirarse.
  const t = keys(k, [[0, 0], [0.24, 0.34], [0.54, 0.34], [0.8, 0]]);
  trim(a, t, 1 - t);
  trim(b, t, 1 - t);
  const r = keys(k, [[0.1, 0], [0.24, -24], [0.62, 190], [0.78, 180]]);
  const s = keys(k, [[0.66, 1], [0.82, 1.14], [0.96, 1]]);
  tf(a, { r, s });
  tf(b, { r, s });
};
M["minus"] = (svg, [line]) => {
  const win = extra(svg, "rect", { rx: 1.500 });
  return (k) => {
    const rise = back(seg(k, 0.06, 0.34));
    const fall = io(seg(k, 0.52, 0.76));
    const t = k < 0.44 ? rise : 1 - fall;
    set(win, { x: lerp(7, 5, t), y: lerp(12, 1.500, t), width: lerp(14, 10, t), height: Math.max(0.01, lerp(0, 7.500, t)) });
    op(win, cl(t * 4));
    const w = keys(k, [[0.06, 7], [0.18, 6], [0.34, 7], [0.7, 7], [0.79, 10], [0.89, 6], [0.97, 7]]);
    set(line, { d: `M${f2(12 - w)} 12h${f2(w * 2)}` });
    tf(line, { y: keys(k, [[0.04, 0], [0.16, 1.800], [0.34, 0], [0.7, 0], [0.79, 2.600], [0.89, -0.800], [0.97, 0]]) });
  };
};
M["square"] = (svg, [rect]) => {
  const bar = extra(svg, "path", {});
  return (k) => {
    const t = k < 0.34 ? 1 - io(seg(k, 0.04, 0.26)) : back(seg(k, 0.42, 0.74));
    const x = 3, y = lerp(12, 3, t), w = lerp(10, 18, t), h = lerp(9, 18, t);
    set(rect, { x, y, width: w, height: h });
    set(bar, { d: `M${x} ${f2(y + 4)}h${f2(w)}` });
    op(bar, pulse(k, 0.02, 0.92) > 0 ? cl(seg(k, 0.05, 0.16) - seg(k, 0.78, 0.92)) : 0);
  };
};
M["pin"] = (svg, [stem, head]) => {
  const hits = ["M8 22H5", "M16 22h3"].map((d) => extra(svg, "path", { d }));
  return (k) => {
    const r = keys(k, [[0, 0], [0.22, 38], [0.46, 42], [0.56, -4], [0.66, 0]]);
    const y = keys(k, [[0, 0], [0.22, -3], [0.46, -4.5], [0.56, 2], [0.68, 0]]);
    for (const el of [stem, head]) tf(el, { r, y, cy: 17 });
    const p = out(seg(k, 0.54, 0.8));
    hits.forEach((h, i) => {
      tf(h, { x: (i ? 1 : -1) * 2.5 * p });
      op(h, pulse(k, 0.53, 0.82));
    });
  };
};
M["external-link"] = (svg, e) => (k) => {
  const d = keys(k, [[0, 0], [0.18, -1], [0.45, 2.8], [0.62, 2.8], [0.86, 0]]);
  tf(e[0], { x: d, y: -d });
  tf(e[1], { x: d, y: -d });
};
M["search"] = (svg, [handle, lens]) => {
  const glint = extra(svg, "path", { d: "M7 11a4 4 0 0 1 4-4" });
  return (k) => {
    const g = keys(k, [[0, 0], [0.2, 1], [0.78, 1], [0.95, 0]]);
    const x = keys(k, [[0, 0], [0.25, -2], [0.55, 2], [0.85, 0]]);
    const y = keys(k, [[0, 0], [0.25, 0.8], [0.4, -1.200], [0.55, 0.8], [0.85, 0]]);
    const r = keys(k, [[0, 0], [0.25, 12], [0.55, -12], [0.85, 0]]);
    for (const el of [handle, lens, glint]) tf(el, { x, y, r, s: 1 + 0.12 * g });
    op(glint, g);
    trim(glint, 0, out(seg(k, 0.15, 0.45)));
    if (k > 0.55) trim(glint, seg(k, 0.6, 0.85), 1);
  };
};
let maskId = 0;
const BASE = {
  captions: [["rect", { x: 3, y: 5, width: 18, height: 14, rx: 2 }], ["path", { d: "M7 15h4M15 15h2M7 11h2M13 11h4" }]],
  star: [["path", { d: "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" }]],
  eye: [["path", { d: "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" }], ["circle", { cx: 12, cy: 12, r: 3 }]],
  mic: [["path", { d: "M12 19v3" }], ["path", { d: "M19 10v2a7 7 0 0 1-14 0v-2" }], ["rect", { x: 9, y: 2, width: 6, height: 13, rx: 3 }]],
};
/** Devuelve f(t): t = cuánto de la raya hay (0 = sin raya ni hueco, 1 = tachado del todo). */
function slashed(svg, base) {
  const id = `ico-slash-${++maskId}`;
  const mask = mk(svg, "mask", { id, maskUnits: "userSpaceOnUse", x: -4, y: -4, width: 32, height: 32 });
  mk(mask, "rect", { x: -4, y: -4, width: 32, height: 32, fill: "#fff", stroke: "none" });
  const cut = mk(mask, "path", { d: "m2 2 20 20", fill: "none", stroke: "#000", "stroke-width": 5.500, "stroke-linecap": "round" });
  const g = mk(svg, "g", { mask: `url(#${id})` });
  for (const [tag, attrs] of BASE[base]) mk(g, tag, attrs);
  const line = mk(svg, "path", { d: "m2 2 20 20" });
  return (t) => {
    trim(cut, 0, t);
    trim(line, 0, t);
  };
}
/** El icono «tachado» de lucide: en reposo se ve el original; al animarse, la raya se quita (y el hueco se cierra) y vuelve. */
const offIcon = (base) => (svg, els) => {
  const draw = slashed(svg, base);
  const mine = [...svg.children].filter((el) => !els.includes(el));
  return (k) => {
    const t = keys(k, [[0, 1], [0.22, 0], [0.4, 0], [0.68, 1]]);
    const resting = t >= 0.999;
    els.forEach((el) => (el.style.display = resting ? "" : "none"));
    mine.forEach((el) => (el.style.display = resting ? "none" : ""));
    draw(t);
    const x = Math.sin(seg(k, 0.68, 0.92) * PI * 4) * 1.100 * (1 - seg(k, 0.68, 0.92));
    for (const el of [...els, ...mine]) tf(el, { x });
  };
};
/** Ida y vuelta entre el icono normal y el tachado (para mostrar el cambio de un botón que prende y apaga). */
const offToggle = (base) => (svg, els) => {
  els.forEach((el) => el.remove());
  const draw = slashed(svg, base);
  return (k) => draw(keys(k, [[0.08, 0], [0.38, 1], [0.62, 1], [0.92, 0]]));
};
M["star-off"] = offIcon("star");
M["captions-off"] = offIcon("captions");
M["eye-off"] = offIcon("eye");
const divider = (dx, dy) => (svg, e) => (k) => {
  const t = keys(k, [[0, 0], [0.12, -0.3], [0.4, 1], [0.62, 1], [0.88, 0]]);
  tf(e[1], { x: dx * t, y: dy * t });
};
M["panel-left"] = divider(4, 0);
M["panel-right"] = divider(-4, 0);
M["panel-bottom"] = divider(0, -4);
M["music"] = (svg, [stems, left, right]) => (k) => {
  const a = keys(k, [[0, 0], [0.16, -3], [0.32, 0.6], [0.4, 0], [0.56, -3], [0.72, 0.6], [0.82, 0]]);
  const b = keys(k, [[0.1, 0], [0.26, -3], [0.42, 0.6], [0.5, 0], [0.66, -3], [0.82, 0.6], [0.94, 0]]);
  set(stems, { d: `M9 ${f2(18 + a)}V${f2(5 + a)}L21 ${f2(3 + b)}V${f2(16 + b)}` });
  set(left, { cy: 18 + a });
  set(right, { cy: 16 + b });
};
M["chevron-up"] = (svg, e) => conveyor(svg, e, 0, -1, 9);
M["chevron-down"] = (svg, e) => conveyor(svg, e, 0, 1, 9);
M["chevron-left"] = (svg, e) => conveyor(svg, e, -1, 0, 9);
M["chevron-right"] = (svg, e) => conveyor(svg, e, 1, 0, 9);
M["chevrons-right"] = (svg, [a, b]) => (k) => {
  tf(a, { x: 4 * pulse(k, 0.08, 0.6) });
  tf(b, { x: 4 * pulse(k, 0.24, 0.76) });
};
M["move-horizontal"] = (svg, [headR, line, headL]) => (k) => {
  const l = keys(k, [[0, 0], [0.18, -1.8], [0.38, -3], [0.62, 2.4], [0.8, 1], [0.94, 0]]);
  const r = keys(k, [[0, 0], [0.18, 1.8], [0.38, -2.4], [0.62, 3], [0.8, -1], [0.94, 0]]);
  set(line, { d: `M${f2(2 + l)} 12H${f2(22 + r)}` });
  tf(headL, { x: l });
  tf(headR, { x: r });
};
M["grip-vertical"] = (svg, e) => (k) => {
  e.forEach((c, i) => tf(c, { s: 1 + 0.9 * pulse(k, 0.05 + i * 0.1, 0.45 + i * 0.1), cx: c.cx.baseVal.value, cy: c.cy.baseVal.value }));
};
M["more-vertical"] = (svg, [mid, top, bottom]) => (k) => {
  [top, mid, bottom].forEach((c, i) => tf(c, { y: -2.6 * pulse(k, 0.05 + i * 0.14, 0.45 + i * 0.14) }));
};
M["triangle"] = (svg, [tri]) => {
  const bang = extra(svg, "path", { d: "M12 10v4" });
  const dot = extra(svg, "path", { d: "M12 17.5h.01" });
  return (k) => {
    const y = keys(k, [[0.08, -9], [0.3, 0.8], [0.4, -0.6], [0.5, 0]]);
    const gone = io(seg(k, 0.76, 0.92));
    for (const el of [bang, dot]) {
      tf(el, { y, s: 1 - gone, cy: 13 });
      op(el, seg(k, 0.08, 0.2) * (1 - gone));
    }
    const q = pulse(k, 0.27, 0.48);
    tf(tri, { sx: 1 + 0.1 * q, sy: 1 - 0.1 * q, cy: 20 });
  };
};
M["refresh-cw"] = (svg, [a1, h1, a2, h2]) => (k) => {
  const r = keys(k, [[0, 0], [0.18, -45], [0.78, 374], [0.92, 360]]);
  const tail = 0.42 * pulse(k, 0.14, 0.86);
  trim(a1, tail, 1);
  trim(a2, tail, 1);
  for (const el of [a1, h1, a2, h2]) tf(el, { r });
};
const spinArc = (dir) => (svg, [arc, head]) => (k) => {
  // La cola se recoge hasta la punta, la punta da la vuelta y vuelve a dejar el aro detrás.
  const tail = k < 0.5 ? 0.58 * io(seg(k, 0.04, 0.36)) : 0.58 * (1 - io(seg(k, 0.58, 0.94)));
  trim(arc, tail, 1);
  const r = dir * keys(k, [[0.04, 0], [0.18, -30], [0.7, 372], [0.86, 360]]);
  tf(arc, { r });
  tf(head, { r });
};
M["rotate-cw"] = spinArc(1);
M["rotate-ccw"] = spinArc(-1);
M["disc-3"] = (svg, [rim, a, hub, b]) => (k) => {
  // Como un DJ: dos sacudidas al plato y se suelta.
  const r = keys(k, [[0, 0], [0.14, -75], [0.28, 45], [0.4, -40], [0.5, -10]]) + (k > 0.5 ? 370 * out(seg(k, 0.5, 0.96)) : 0);
  const fix = k >= 0.96 ? 360 : r;
  tf(a, { r: fix });
  tf(b, { r: fix });
  tf(hub, { s: 1 + 0.6 * pulse(k, 0.06, 0.2) + 0.6 * pulse(k, 0.3, 0.44) });
  tf(rim, { s: 1 + 0.05 * pulse(k, 0.46, 0.68) });
};
M["clock"] = (svg, e) => (k) => tf(e[1], { r: 360 * io(seg(k, 0.06, 0.9)) });
M["keyboard"] = (svg, e) => {
  const order = [5, 0, 2, 4, 7, 1, 3, 6];
  return (k) => order.forEach((n, i) => tf(e[n], { y: 1.5 * pulse(k, 0.04 + i * 0.09, 0.24 + i * 0.09) }));
};
M["monitor"] = (svg) => {
  const bars = [6, 9, 12, 15, 18].map((x) => ({ x, el: extra(svg, "path", {}) }));
  return (k) => {
    const e = env(k, 0.18);
    bars.forEach((b, i) => {
      const h = e * (1.5 + 5.5 * Math.abs(Math.sin(2 * PI * (1.5 * k) + i * 1.25)));
      set(b.el, { d: `M${b.x} 13.5v-${f2(Math.max(0.01, h))}` });
      op(b.el, e);
    });
  };
};
M["palette"] = (svg, e) => (k) => {
  [1, 2, 3, 4].forEach((n, i) => tf(e[n], { s: 1 + 2.4 * pulse(k, 0.1 + i * 0.14, 0.38 + i * 0.14), cx: e[n].cx.baseVal.value, cy: e[n].cy.baseVal.value }));
  const r = keys(k, [[0, 0], [0.2, -8], [0.55, 6], [0.85, 0]]);
  e.forEach((el, i) => i === 0 && tf(el, { r }));
};
M["layout-grid"] = (svg, e) => {
  const P = [[3, 3], [14, 3], [14, 14], [3, 14]];
  return (k) =>
    e.forEach((rect, i) => {
      const t = back(seg(k, 0.08 + i * 0.07, 0.62 + i * 0.07));
      const [x0, y0] = P[i];
      const [x1, y1] = P[(i + 1) % 4];
      set(rect, { x: lerp(x0, x1, t), y: lerp(y0, y1, t) });
    });
};
M["user"] = (svg, [body, head]) => (k) => {
  tf(head, { y: keys(k, [[0, 0], [0.2, -2], [0.38, 1.2], [0.54, -1], [0.7, 0.6], [0.86, 0]]) });
  tf(body, { sy: 1 + 0.08 * pulse(k, 0.3, 0.6), cy: 21 });
};
M["tag"] = (svg, e) => (k) => {
  const r = keys(k, [[0, 0], [0.14, 18], [0.3, -14], [0.46, 10], [0.62, -6], [0.76, 3], [0.9, 0]]);
  e.forEach((el) => tf(el, { r, cx: 7.5, cy: 7.5 }));
};
M["headphones"] = (svg, e) => (k) => {
  const y = keys(k, [[0, 0], [0.14, -3], [0.28, 1], [0.42, 0], [0.56, -3], [0.7, 1], [0.84, 0]]);
  const q = pulse(k, 0.22, 0.4) + pulse(k, 0.64, 0.82);
  e.forEach((el) => tf(el, { y, sx: 1 + 0.07 * q, sy: 1 - 0.07 * q, cy: 20 }));
};
M["image"] = (svg, [, sun, hill]) => (k) => {
  rewrite(hill, k, 0.02, 0.24, 0.36, 0.72);
  tf(sun, { y: -2.500 * pulse(k, 0.3, 0.86) });
};
M["type"] = (svg, [stem, top, foot]) => {
  const cursor = extra(svg, "path", { d: "M0 -3v6", "stroke-width": 1.500, style: "stroke:var(--acc)" });
  const tip = (el, f) => {
    const L = el._len || (el._len = el.getTotalLength());
    const p = el.getPointAtLength(cl(f) * L);
    return [p.x, p.y];
  };
  return (k) => {
    // Cada tramo: [desde, hasta, pieza, cuánto queda dibujado al empezar y al terminar].
    const steps = [[0.08, 0.16, foot, 1, 0], [0.2, 0.3, stem, 1, 0], [0.34, 0.46, top, 1, 0], [0.52, 0.66, top, 0, 1], [0.7, 0.8, stem, 0, 1], [0.84, 0.92, foot, 0, 1]];
    for (const el of [top, stem, foot]) {
      let f = 1;
      for (const [a, b, part, from, to] of steps) if (part === el && k >= a) f = lerp(from, to, io(seg(k, a, b)));
      trim(el, 0, f);
    }
    // El cursor sigue la punta del lápiz y entre pieza y pieza se desliza hasta la siguiente.
    let pos = tip(foot, 1);
    for (let i = 0; i < steps.length; i++) {
      const [a, b, part, from, to] = steps[i];
      if (k >= a) pos = tip(part, lerp(from, to, io(seg(k, a, b))));
      const next = steps[i + 1];
      if (next && k > b && k < next[0]) {
        const to2 = tip(next[2], next[3]);
        const t = io(seg(k, b, next[0]));
        pos = [lerp(pos[0], to2[0], t), lerp(pos[1], to2[1], t)];
      }
    }
    cursor.setAttribute("transform", `translate(${f2(pos[0] + 1.800)} ${f2(pos[1])})`);
    op(cursor, cl(seg(k, 0, 0.06) - seg(k, 0.93, 0.99)));
  };
};
M["folder-open"] = (svg, [whole]) => {
  whole.remove();
  const clipId = `ico-clip-${++maskId}`;
  const clip = mk(svg, "clipPath", { id: clipId });
  mk(clip, "rect", { x: -4, y: -14, width: 32, height: 24 });
  const back_ = mk(svg, "path", {});
  const holder = mk(svg, "g", { "clip-path": `url(#${clipId})` });
  const paper = extra(holder, "path", {});
  const flap = mk(svg, "path", {});
  // [abierta, cerrada] para cada número de los dos trazos.
  const open = [6, 14, 7.500, 11.100, 8.100, 10, 9.240, 10, 20, 22.400, 10, 21.940, 12.500, 20.400, 18.500, 20, 20, 18.450, 20];
  const shut = [2, 10, 2, 10, 2, 10, 2, 10, 22, 22, 10, 22, 10, 22, 18, 22, 20, 20, 20];
  return (k) => {
    const c = keys(k, [[0, 0], [0.24, 1], [0.34, 1], [0.54, -0.14], [0.68, 0.05], [0.8, 0]]);
    const v = open.map((o, i) => f2(lerp(o, shut[i], c)));
    const [ax, ay, bx, by, q1x, q1y, cx, cy, h, q2x, q2y, dx, dy, ex, ey, q3x, q3y, fx, fy] = v;
    flap.setAttribute("d", `M${ax} ${ay}L${bx} ${by}Q${q1x} ${q1y} ${cx} ${cy}H${h}Q${q2x} ${q2y} ${dx} ${dy}L${ex} ${ey}Q${q3x} ${q3y} ${fx} ${fy}H4Q2 20 2 18`);
    const right = f2(lerp(18, 20, c));
    back_.setAttribute("d", `M4 20a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.900a2 2 0 0 1 1.690.900l.810 1.200a2 2 0 0 0 1.670.900H${right}a2 2 0 0 1 2 2v${f2(lerp(2, 1.200, c))}`);
    const up = keys(k, [[0.4, 0], [0.62, 1], [0.76, 1], [0.92, 0]]);
    set(paper, { d: `M7 14V${f2(11 - 10 * up)}h8l2 2V14` });
    op(paper, cl(up * 3));
  };
};
M["sliders-horizontal"] = (svg, e) => (k) =>
  sliders(k, [
    { a: e[0], knob: e[2], b: e[6], at: 5, gapBefore: true, path: [[0, 14], [0.3, 8], [0.6, 18], [0.9, 14]] },
    { a: e[8], knob: e[7], b: e[4], at: 12, gapBefore: false, path: [[0.05, 8], [0.35, 16], [0.65, 6], [0.95, 8]] },
    { a: e[1], knob: e[3], b: e[5], at: 19, gapBefore: true, path: [[0.1, 16], [0.4, 8], [0.7, 18], [1, 16]] },
  ], false);
M["pipette"] = (svg, e) => {
  const liquid = extra(svg, "path", { d: "M4.500 19.500L13 11", "stroke-width": 3.500, style: "stroke:var(--acc)" }, e[0]);
  const drop = extra(svg, "circle", { r: 1.300, style: "fill:var(--acc);stroke:none" });
  return (k) => {
    const d = keys(k, [[0, 0], [0.22, 2], [0.48, 2], [0.62, -1], [0.78, 0]]);
    for (const el of [...e, liquid]) tf(el, { x: -d, y: d });
    op(liquid, pulse(k, 0.2, 0.86) > 0 ? 1 : 0);
    if (k < 0.66) trim(liquid, 0, io(seg(k, 0.24, 0.48)));
    else trim(liquid, 0, 1 - io(seg(k, 0.66, 0.82)));
    const p = seg(k, 0.68, 0.9);
    set(drop, { cx: 2, cy: 22 + 4 * p * p });
    op(drop, pulse(k, 0.68, 0.9));
  };
};
M["list-video"] = (svg, [a, b, c, tri]) => (k) => {
  [a, b, c].forEach((l, i) => {
    const gone = io(seg(k, i * 0.04, 0.18 + i * 0.04));
    const come = out(seg(k, 0.26 + i * 0.11, 0.5 + i * 0.11));
    const before = k < 0.26 + i * 0.11;
    tf(l, { x: before ? -6 * gone : -6 * (1 - come) });
    op(l, before ? 1 - gone : come);
  });
  tf(tri, { s: keys(k, [[0.55, 1], [0.72, 1.4], [0.9, 1]]), cx: 18, cy: 15 });
};
M["scissors"] = (svg, [h1, b1, b2, h2, tail]) => (k) => {
  const r = keys(k, [[0, 0], [0.14, 16], [0.28, -8], [0.42, 16], [0.56, -8], [0.72, 0]]);
  for (const el of [h1, b1, tail]) tf(el, { r });
  for (const el of [h2, b2]) tf(el, { r: -r });
};
M["bar-chart-2"] = (svg, e) => {
  const bars = [[5, 6, 1.9], [12, 18, 0.2], [19, 12, 3.4]];
  return (k) =>
    e.forEach((path, i) => {
      const [x, h0, ph] = bars[i];
      const h = h0 + Math.sin(PI * k) * 8 * Math.sin(2 * PI * 2 * k + ph);
      set(path, { d: `M${x} 21v-${f2(Math.max(3, Math.min(18, h)))}` });
    });
};
M["audio-waveform"] = (svg, [path]) => (k) => {
  const amp = Math.sin(PI * k);
  const y = (base, i) => f2(Math.max(2, Math.min(22, 12 + (base - 12) * (1 + 0.6 * amp * Math.sin(2 * PI * 2 * k - i * 1.6)))));
  const t1 = Math.min(10.5, y(7, 0)), b1 = Math.max(13.5, y(20, 1)), t2 = Math.min(10.5, y(4, 2)), b2 = Math.max(13.5, y(17, 3));
  set(path, { d: `M2 13a2 2 0 0 0 2-2V${t1}a2 2 0 0 1 4 0V${b1}a2 2 0 0 0 4 0V${t2}a2 2 0 0 1 4 0V${b2}a2 2 0 0 0 4 0V13a2 2 0 0 1 2-2` });
};
M["contrast"] = (svg, e) => (k) => {
  tf(e[1], { r: 360 * io(seg(k, 0.08, 0.86)) });
  tf(e[0], { s: 1 + 0.07 * pulse(k, 0.4, 0.62) });
};

// ---------- Playlists ----------
M["footprints"] = (svg, [left, right, rightToe, leftToe]) => {
  // Un pie avanza mientras el otro se queda: sale por abajo y llega otro por arriba.
  const feet = [[left, leftToe], [right, rightToe]].map((list) => ({ list, next: list.map((el) => copy(svg, el)) }));
  return (k) =>
    feet.forEach(({ list, next }, i) => {
      const p = io(seg(k, 0.04 + i * 0.4, 0.56 + i * 0.4));
      list.forEach((el, j) => {
        tf(el, { y: 9 * p });
        op(el, 1 - cl(p * 1.6));
        tf(next[j], { y: -9 * (1 - p) });
        op(next[j], cl(p * 1.6 - 0.45));
      });
    });
};
M["dumbbell"] = (svg, e) => {
  const sweat = ["M3 6L1 4", "M21 6l2-2", "M12 3V0.500"].map((d) => extra(svg, "path", { d }));
  const g = mk(svg, "g");
  e.forEach((el) => g.appendChild(el));
  return (k) => {
    const r = keys(k, [[0, 0], [0.18, 45], [0.8, 45], [0.96, 0]]);
    let y = keys(k, [[0.16, 0], [0.3, 4], [0.48, -4.500], [0.68, -4.500], [0.8, 2], [0.92, 0]]);
    const strain = k > 0.48 && k < 0.68 ? Math.sin(k * 160) * 0.500 : 0;
    tf(g, { r, y: y + strain });
    sweat.forEach((s) => op(s, pulse(k, 0.46, 0.72)));
  };
};
M["activity"] = (svg, [line]) => {
  const beat = copy(svg, line);
  set(beat, { style: "stroke:var(--acc)" });
  const dot = extra(svg, "circle", { r: 1.700, style: "fill:var(--acc);stroke:none" });
  return (k) => {
    const e = env(k, 0.12);
    op(line, 1 - 0.75 * e);
    const p = -0.05 + 1.5 * seg(k, 0.06, 0.94);
    trim(beat, cl(p - 0.35), cl(p));
    op(beat, e);
    const L = line._len || (line._len = line.getTotalLength());
    // El trazo empieza por la derecha.
    const pt = line.getPointAtLength(cl(p) * L);
    set(dot, { cx: pt.x, cy: pt.y });
    op(dot, p > 0 && p < 1 ? e : 0);
  };
};
M["zap"] = (svg, [bolt]) => {
  const rays = Array.from({ length: 6 }, () => extra(svg, "path", { style: "stroke:var(--acc)" }));
  set(bolt, { fill: "currentColor", "fill-opacity": 0 });
  return (k) => {
    const away = io(seg(k, 0.04, 0.22));
    const hit = seg(k, 0.26, 0.36);
    tf(bolt, { y: k < 0.26 ? -5 * away : -5 * (1 - hit * hit), sy: 1 - 0.2 * pulse(k, 0.35, 0.48), cy: 22 });
    set(bolt, { "fill-opacity": pulse(k, 0.33, 0.5) + pulse(k, 0.52, 0.74) * 0.9 });
    svg.style.color = (k > 0.34 && k < 0.48) || (k > 0.53 && k < 0.7) ? "var(--acc)" : "";
    const p = out(seg(k, 0.34, 0.62));
    rays.forEach((ray, i) => {
      const a = (i / 6) * PI * 2 + 0.500;
      const r0 = 10 + 5 * p, r1 = r0 + 3 * (1 - p);
      set(ray, { d: `M${f2(12 + Math.cos(a) * r0)} ${f2(12 + Math.sin(a) * r0)}L${f2(12 + Math.cos(a) * r1)} ${f2(12 + Math.sin(a) * r1)}` });
      op(ray, pulse(k, 0.34, 0.64));
    });
  };
};
/** Radios que giran dentro de una rueda, y rayas de velocidad. */
function wheels(svg, list) {
  return list.map(([cx, cy, r]) => ({ cx, cy, el: extra(svg, "path", { d: `M${cx - r} ${cy}h${r * 2}M${cx} ${cy - r}v${r * 2}`, "stroke-width": 1 }) }));
}
function speed(svg, ys) {
  return ys.map((y) => extra(svg, "path", { d: `M0 ${y}h-4` }));
}
function runLines(lines, k, e) {
  lines.forEach((l, i) => {
    const p = (k * 4 + i * 0.37) % 1;
    tf(l, { x: 3 - 7 * p });
    op(l, e * Math.sin(PI * p));
  });
}
M["bike"] = (svg, [w1, w2, head, frame]) => {
  const sp = wheels(svg, [[18.5, 17.5, 3], [5.5, 17.5, 3]]);
  const lines = speed(svg, [7, 11]);
  return (k) => {
    const e = env(k);
    sp.forEach((s) => {
      tf(s.el, { r: 1080 * io(k), cx: s.cx, cy: s.cy });
      op(s.el, e);
    });
    const bob = -1.200 * e * Math.abs(Math.sin(k * PI * 6));
    tf(frame, { y: bob, kx: -6 * e, cy: 17 });
    tf(head, { x: 1.500 * e, y: bob * 1.300 });
    runLines(lines, k, e);
  };
};
M["moon"] = (svg, [moon]) => {
  const star = (x, y, s) => ({ x, y, el: extra(svg, "path", { d: `M${x} ${y - s}v${s * 2}M${x - s} ${y}h${s * 2}` }) });
  const stars = [star(18, 4, 2.4), star(22, 9, 1.6), star(12, 0, 1.4)];
  return (k) => {
    tf(moon, { r: keys(k, [[0, 0], [0.3, -26], [0.65, 10], [0.9, 0]]), y: -1.500 * pulse(k, 0.05, 0.9) });
    stars.forEach((s, i) => {
      const v = pulse(k, 0.14 + i * 0.16, 0.52 + i * 0.16);
      tf(s.el, { s: v, r: 90 * v, cx: s.x, cy: s.y });
      op(s.el, v);
    });
  };
};
M["waves"] = (svg, e) => {
  const rows = [[12, 1], [19, 2], [5, 1]];
  return (k) => {
    const amp = 1 + 0.9 * env(k, 0.2);
    e.forEach((path, i) => {
      const [y0, turns] = rows[i];
      let d = "";
      for (let j = 0; j <= 40; j++) {
        const x = 2 + j / 2;
        const y = y0 + amp * Math.sin((PI * (x - 2)) / 5 - 2 * PI * turns * k);
        d += `${j ? "L" : "M"}${f2(x)} ${f2(y)}`;
      }
      set(path, { d });
    });
  };
};
M["coffee"] = (svg, [s1, s2, cup, s0]) => (k) => {
  const e = env(k, 0.16);
  [[s0, 6, 0], [s1, 10, 0.35], [s2, 14, 0.7]].forEach(([el, x, ph]) => {
    const p = (k * 2 + ph) % 1;
    const wave = 1.600 * e * Math.sin(2 * PI * (k * 3 + ph));
    set(el, { d: `M${x} ${f2(2 + e * (2.500 - 5.500 * p))}q${f2(wave)} 1 0 ${f2(2 + e)}t${f2(-wave * 0.2)} ${f2(e * 1.200)}` });
    op(el, 1 - e * (1 - Math.sin(PI * p)));
  });
  tf(cup, { s: 1 + 0.03 * e * Math.sin(k * PI * 6), cy: 21 });
};
M["leaf"] = (svg, e) => (k) => {
  const x = 3 * Math.sin(2 * PI * k);
  const y = -2 * Math.sin(4 * PI * k);
  const r = 22 * Math.sin(2 * PI * k);
  e.forEach((el) => tf(el, { x, y, r }));
};
M["cloud-rain"] = (svg, [cloud, d1, d2, d3]) => (k) => {
  const e = env(k, 0.16);
  [[d2, 0], [d3, 0.4], [d1, 0.75]].forEach(([el, ph]) => {
    const p = (k * 3 + ph) % 1;
    tf(el, { y: e * (7 * p - 3), x: e * (-1.500 * p + 0.7) });
    op(el, 1 - e * (1 - Math.sin(PI * p)));
  });
  tf(cloud, { x: 1.400 * e * Math.sin(2 * PI * k * 2) });
};
M["party-popper"] = (svg, e) => {
  const cone = [e[0], e[8]];
  const bits = [e[1], e[2], e[3], e[4], e[5], e[6], e[7]];
  return (k) => {
    const load = keys(k, [[0.14, 0], [0.34, 1], [0.42, -0.7], [0.56, 0]]);
    cone.forEach((el) => tf(el, { x: -1.800 * load, y: 1.800 * load, s: 1 - 0.1 * load, cx: 2, cy: 22 }));
    bits.forEach((el, i) => {
      const fall = io(seg(k, 0.02 + i * 0.012, 0.26 + i * 0.012));
      const fly = back(seg(k, 0.4 + i * 0.022, 0.72 + i * 0.022));
      if (k < 0.38) {
        tf(el, { y: 3 * fall, r: 25 * fall * (i % 2 ? 1 : -1) });
        op(el, 1 - fall);
      } else {
        tf(el, { s: lerp(0.1, 1, fly), r: (1 - fly) * (i % 2 ? 120 : -120), cx: 9, cy: 15 });
        op(el, seg(k, 0.4 + i * 0.022, 0.46 + i * 0.022));
      }
    });
  };
};
M["sparkles"] = (svg, [star, v, h, dot]) => (k) => {
  tf(star, { r: 90 * io(seg(k, 0.06, 0.6)), s: keys(k, [[0, 1], [0.18, 0.7], [0.42, 1.18], [0.62, 1]]) });
  const s = keys(k, [[0.3, 1], [0.45, 0], [0.64, 1.6], [0.8, 1]]);
  for (const el of [v, h]) tf(el, { s, r: 90 * io(seg(k, 0.45, 0.82)), cx: 20, cy: 4 });
  tf(dot, { s: keys(k, [[0.5, 1], [0.66, 0.2], [0.82, 1.7], [0.95, 1]]), cx: 4, cy: 20 });
};
M["mic"] = (svg, [stand, cup, capsule]) => {
  const waves = [["M5 5.500a7 7 0 0 0 0 6", 0.08, -1], ["M19 5.500a7 7 0 0 1 0 6", 0.08, 1], ["M2 3.500a11 11 0 0 0 0 10", 0.26, -1], ["M22 3.500a11 11 0 0 1 0 10", 0.26, 1]].map(([d, at, dir]) => ({ at, dir, el: extra(svg, "path", { d }) }));
  return (k) => {
    const talk = keys(k, [[0, 0], [0.12, 1], [0.24, 0.2], [0.38, 0.9], [0.52, 0.1], [0.66, 0.7], [0.82, 0]]);
    set(capsule, { y: 2 - talk, height: 13 + talk });
    tf(cup, { y: 0.8 * talk });
    waves.forEach((w) => {
      const p = seg(k, w.at, w.at + 0.55);
      tf(w.el, { x: w.dir * 2 * p });
      op(w.el, Math.sin(PI * p));
    });
  };
};
M["guitar"] = (svg, e) => {
  const g = mk(svg, "g");
  e.forEach((el) => g.appendChild(el));
  const notes = [note(svg), note(svg)];
  return (k) => {
    tf(g, { r: keys(k, [[0, 0], [0.12, 10], [0.26, -13], [0.4, 8], [0.54, -9], [0.68, 5], [0.84, 0]]), cx: 8, cy: 16 });
    notes.forEach((n, i) => {
      const p = seg(k, 0.2 + i * 0.22, 0.72 + i * 0.22);
      tf(n, { x: (i ? 21 : 3) + Math.sin(p * PI * 2) * 1.500, y: 10 - 9 * p, cx: 0, cy: 0 });
      op(n, Math.sin(PI * p));
    });
  };
};
M["book-open"] = (svg, [spine, book]) => {
  const pages = [0.08, 0.34, 0.6].map((at) => ({ at, el: extra(svg, "path", { style: "fill:var(--ico-bg)" }) }));
  return (k) => {
    pages.forEach(({ at, el }) => {
      const p = seg(k, at, at + 0.32);
      const c = Math.cos(PI * io(p));
      const lift = Math.sin(PI * p);
      set(el, { d: `M12 7Q${f2(12 + 4 * c)} ${f2(4.500 - 3 * lift)} ${f2(12 + 9 * c)} ${f2(5 - 2.500 * lift)}V${f2(16 - 2.500 * lift)}Q${f2(12 + 4 * c)} ${f2(17 - 3 * lift)} 12 20` });
      op(el, p > 0 && p < 1 ? Math.min(1, lift * 4) : 0);
    });
    tf(book, { sy: 1 + 0.04 * pulse(k, 0.9, 1), cy: 20 });
    tf(spine, { sy: 1 });
  };
};
M["graduation-cap"] = (svg, [board, tassel, band]) => {
  const g = mk(svg, "g");
  [board, band, tassel].forEach((el) => g.appendChild(el));
  return (k) => {
    const y = keys(k, [[0, 0], [0.16, 2], [0.46, -7], [0.72, 1.200], [0.84, 0]]);
    const q = pulse(k, 0.68, 0.86);
    tf(g, { y, r: 360 * io(seg(k, 0.2, 0.7)), sx: 1 + 0.08 * q, sy: 1 - 0.1 * q, cy: 11 });
    tf(tassel, { r: keys(k, [[0.2, 0], [0.45, 30], [0.72, -22], [0.84, 12], [0.95, 0]]), cx: 22, cy: 10 });
  };
};
M["briefcase"] = (svg, [handle, box]) => {
  const paper = extra(svg, "path", { style: "fill:var(--ico-bg)" }, box);
  set(box, { style: "fill:var(--ico-bg)" });
  return (k) => {
    const y = keys(k, [[0, 0], [0.12, 1], [0.3, -3.500], [0.46, 0.8], [0.54, 0]]);
    const q = pulse(k, 0.42, 0.6);
    for (const el of [handle, box]) tf(el, { y, sx: 1 + 0.07 * q, sy: 1 - 0.08 * q, cy: 20 });
    const up = keys(k, [[0.5, 0], [0.66, 1], [0.8, 1], [0.94, 0]], back);
    set(paper, { d: `M5 12V${f2(8 - 9 * up)}l4-1v6M15 12V${f2(8 - 7 * up)}h4v5` });
    op(paper, cl(up * 4));
  };
};
M["plane"] = (svg, [plane]) => {
  const trail = [1, 2, 3, 4].map(() => extra(svg, "circle", { r: 0.8, fill: "currentColor", stroke: "none" }));
  const R = 6.500, cx = -R * 0.707, cy = -R * 0.707;
  const at = (t) => [cx + Math.cos(PI / 4 - t) * R, cy + Math.sin(PI / 4 - t) * R];
  return (k) => {
    const t = 2 * PI * io(seg(k, 0.1, 0.9));
    const [x, y] = at(t);
    const s = 1 - 0.3 * Math.sin(t / 2);
    tf(plane, { x, y, r: (-t * 180) / PI, s });
    trail.forEach((dot, i) => {
      const past = t - (i + 1) * 0.42;
      const [px, py] = at(Math.max(0, past));
      set(dot, { cx: 12 + px, cy: 12 + py });
      op(dot, past > 0 && t < 2 * PI - 0.05 ? (1 - (i + 1) * 0.2) * Math.sin(t / 2) : 0);
    });
  };
};
M["car"] = (svg, [body, w1, axle, w2]) => {
  const sp = wheels(svg, [[7, 17, 1.800], [17, 17, 1.800]]);
  const g = mk(svg, "g");
  [body, w1, axle, w2, ...sp.map((s) => s.el)].forEach((el) => g.appendChild(el));
  const next = mk(svg, "g");
  const lines = speed(svg, [9, 13]);
  const road = extra(svg, "path", { d: "M-2 22.500h28", "stroke-dasharray": "4 4" });
  return (k) => {
    sp.forEach((s) => {
      tf(s.el, { r: 720 * io(k), cx: s.cx, cy: s.cy });
      op(s.el, env(k));
    });
    tf(body, { r: keys(k, [[0.08, 0], [0.24, 2.500], [0.45, -5], [0.7, -2], [0.84, 3], [0.94, 0]]), cx: 12, cy: 17 });
    // Sale por la derecha mientras llega otro igual por la izquierda.
    const p = keys(k, [[0.08, 0], [0.24, -0.08], [0.9, 1]]);
    next.innerHTML = g.innerHTML;
    tf(g, { x: 26 * p });
    tf(next, { x: 26 * (p - 1) });
    const fade = (x) => 1 - cl((Math.abs(x) - 9) / 12);
    op(g, fade(26 * p));
    op(next, fade(26 * (p - 1)));
    runLines(lines, k, env(k, 0.2));
    set(road, { "stroke-dashoffset": 64 * io(k) });
    op(road, env(k, 0.18) * 0.7);
  };
};
M["tent"] = (svg, [p1, p2, door, ground]) => {
  const light = extra(svg, "path", { style: "fill:var(--acc);stroke:none" }, door);
  const smoke = [0, 1, 2].map(() => extra(svg, "circle", { r: 1 }));
  return (k) => {
    const w = keys(k, [[0, 3.500], [0.3, 5.500], [0.72, 5.500], [0.94, 3.500]], back);
    const d = `M${f2(12 + w)} 21L12 15l-${f2(w)} 6`;
    set(door, { d });
    set(light, { d: `${d}Z` });
    const glow = env(k, 0.2);
    op(light, glow * (0.75 + 0.25 * Math.sin(k * 40)));
    smoke.forEach((c, i) => {
      const p = seg(k, 0.16 + i * 0.16, 0.64 + i * 0.16);
      set(c, { cx: 18 + Math.sin(p * 6) * 1.500, cy: 9 - 9 * p, r: 0.6 + 1.200 * p });
      op(c, Math.sin(PI * p));
    });
  };
};
M["mountain"] = (svg, [hill]) => {
  const pole = extra(svg, "path", { d: "M8 3v-6" });
  const flag = extra(svg, "path", { style: "fill:var(--acc);stroke:var(--acc)" });
  const sun = extra(svg, "circle", { r: 2.500 }, hill);
  return (k) => {
    const up = keys(k, [[0.08, 0], [0.34, 1], [0.76, 1], [0.94, 0]]);
    set(sun, { cx: 19, cy: 13 - 9 * up });
    op(sun, cl(up * 2));
    trim(pole, 1 - out(seg(k, 0.2, 0.34)) * 0 - 1, out(seg(k, 0.2, 0.36)) * (1 - io(seg(k, 0.8, 0.94))));
    op(pole, pulse(k, 0.2, 0.94) > 0 ? 1 : 0);
    const size = back(seg(k, 0.34, 0.48)) * (1 - io(seg(k, 0.74, 0.84)));
    const w = Math.sin(k * 34) * 0.8;
    set(flag, { d: `M8 -3Q${f2(8 + 2.500 * size)} ${f2(-3 + w)} ${f2(8 + 5 * size)} ${f2(-1.500)}Q${f2(8 + 2.500 * size)} ${f2(-w)} 8 0Z` });
    op(flag, cl(size * 3));
  };
};
M["palmtree"] = (svg, [left, right, low, trunk]) => (k) => {
  const wind = Math.sin(PI * k) * Math.sin(2 * PI * 2 * k);
  const bend = 9 * wind;
  const top = { cx: 13, cy: 8 };
  tf(trunk, { kx: -bend * 0.5, cy: 22 });
  const x = bend * 0.12;
  tf(left, { x, r: 14 * wind + 6 * Math.sin(PI * k) * Math.sin(2 * PI * 4 * k), ...top });
  tf(right, { x, r: 11 * wind - 6 * Math.sin(PI * k) * Math.sin(2 * PI * 4 * k + 1), ...top });
  tf(low, { x, r: 9 * wind, ...top });
};
M["gamepad"] = (svg, [h, v, b1, b2, body]) => {
  const press = [[15, 13], [18, 11]].map(([x, y]) => ({ x, y, el: extra(svg, "circle", { cx: x, cy: y, r: 2, style: "fill:var(--acc);stroke:none" }) }));
  const g = mk(svg, "g");
  [h, v, b1, b2, body, ...press.map((p) => p.el)].forEach((el) => g.appendChild(el));
  const buzz = ["M0 9v6", "M24 9v6"].map((d) => extra(svg, "path", { d }));
  return (k) => {
    const dx = keys(k, [[0.08, 0], [0.14, -1.300], [0.22, 0], [0.28, 1.300], [0.36, 0]]);
    const dy = keys(k, [[0.36, 0], [0.42, -1.300], [0.5, 0]]);
    tf(h, { x: dx, y: dy });
    tf(v, { x: dx, y: dy });
    press.forEach((p, i) => {
      const v = pulse(k, 0.5 + i * 0.12, 0.66 + i * 0.12);
      tf(p.el, { s: v, cx: p.x, cy: p.y });
      op(p.el, v);
    });
    const shake = seg(k, 0.74, 0.94);
    tf(g, { r: Math.sin(shake * PI * 8) * 8 * Math.sin(PI * shake) + keys(k, [[0.08, 0], [0.14, -5], [0.28, 5], [0.42, 0]]) });
    buzz.forEach((b, i) => {
      tf(b, { x: (i ? 1 : -1) * 2 * Math.sin(PI * shake) });
      op(b, Math.sin(PI * shake));
    });
  };
};
M["film"] = (svg, e) => {
  const [, , l1, mid, l2, , r1, r2] = e;
  const top = [mk(svg, "path", { d: "M3 3h4" }), mk(svg, "path", { d: "M3 3h18" }), mk(svg, "path", { d: "M17 3h4" })];
  return (k) => {
    const o = (27 * io(seg(k, 0.05, 0.95))) % 4.500;
    for (const el of [l1, mid, l2, r1, r2, ...top]) tf(el, { y: o });
    for (const el of top) op(el, o < 0.01 ? 0 : 1);
  };
};
M["flame"] = (svg, [flame]) => {
  const core = extra(svg, "path", { style: "fill:var(--acc);stroke:none" });
  return (k) => {
    const e = Math.sin(PI * k);
    const dx = 2.200 * e * Math.sin(2 * PI * 4 * k);
    const dy = e * (1.300 + 1.700 * Math.sin(2 * PI * 3 * k + 1));
    set(flame, { d: `M${f2(12 + dx)} ${f2(3 - dy)}q${f2(1 - dx * 0.6)} ${f2(4 + dy * 0.5)} ${f2(4 - dx)} ${f2(6.500 + dy)}t3 5.500a1 1 0 0 1-14 0 5 5 0 0 1 1-3 1 1 0 0 0 5 0c0-2-1.500-3-1.500-5q0-2 ${f2(2.500 + dx)} ${f2(-4 - dy)}` });
    const h = env(k, 0.2) * (4.500 + 1.500 * Math.sin(2 * PI * 6 * k));
    set(core, { d: `M12 21c-2.500 0-3.500-1.700-3-3.500C10 ${f2(17 - h * 0.4)} ${f2(12 - dx * 0.5)} ${f2(18 - h)} ${f2(12 - dx * 0.5)} ${f2(18 - h)}s2 ${f2(h * 0.6)} 3 ${f2(h - 0.500)}c.5 1.800-.5 3.500-3 3.500z` });
    op(core, env(k, 0.2));
  };
};
M["sunrise"] = (svg, [stem, r1, h1, h2, r2, horizon, arrow, sun]) => (k) => {
  const down = keys(k, [[0.06, 0], [0.3, 1], [0.44, 1], [0.76, 0]]);
  tf(sun, { sy: 1 - down, cy: 18 });
  op(sun, cl((1 - down) * 4));
  set(stem, { d: `M12 ${f2(2 + 7 * down)}V${f2(Math.max(2 + 7 * down + 0.01, 10 + 2 * down))}` });
  op(stem, 1 - down);
  tf(arrow, { y: 7 * down });
  op(arrow, 1 - down);
  for (const ray of [r1, r2]) trim(ray, 0, 1 - cl(down * 1.500));
  const spread = 1 + 0.25 * pulse(k, 0.6, 0.92);
  for (const el of [h1, h2]) tf(el, { sx: spread });
  tf(horizon, { sx: 1 });
};

// ---------- Los que venían de useAnimations, sobre los dibujos de la app ----------
M["settings"] = (svg, e) => (k) => {
  const r = 360 * io(seg(k, 0.06, 0.9));
  const s = 1 - 0.14 * pulse(k, 0.06, 0.9);
  tf(e[0], { r, s });
  tf(e[1], { s: 1 + 0.25 * pulse(k, 0.3, 0.7) });
};
M["check"] = (svg, [path]) => (k) => {
  rewrite(path, k, 0.02, 0.18, 0.2, 0.52);
  tf(path, { s: 1 + 0.16 * pulse(k, 0.6, 0.86) });
};
M["download"] = (svg, [stem, tray, head]) => {
  const id = `ico-clip-${++maskId}`;
  const clip = mk(svg, "clipPath", { id });
  mk(clip, "rect", { x: 3, y: 3, width: 18, height: 18, rx: 2 });
  const holder = mk(svg, "g", { "clip-path": `url(#${id})` });
  const water = extra(holder, "path", { fill: "currentColor", stroke: "none" });
  const box = extra(svg, "rect", { x: 3, y: 3, width: 18, height: 18, rx: 2 });
  const done = extra(svg, "path", { d: "m8 12 3 3 5-6", style: "stroke:var(--ico-bg)" });
  return (k) => {
    // La flecha cae en la bandeja, la caja se llena, marca «hecho» y vuelve.
    const fall = io(seg(k, 0.06, 0.22));
    const home = back(seg(k, 0.82, 0.98));
    const y = k < 0.5 ? 7 * fall : -9 * (1 - home);
    const seen = k < 0.5 ? 1 - seg(k, 0.14, 0.22) : seg(k, 0.82, 0.88);
    for (const el of [stem, head]) {
      tf(el, { y });
      op(el, seen);
    }
    const full = cl(seg(k, 0.22, 0.52) - seg(k, 0.74, 0.86));
    const boxed = cl(seg(k, 0.18, 0.28) - seg(k, 0.76, 0.86));
    op(box, boxed);
    op(tray, 1 - boxed);
    const level = 21 - 19 * io(full);
    const wave = 2.200 * Math.sin(k * 34) * (full < 0.98 ? 1 : 0);
    set(water, { d: `M2 ${f2(level)}Q7.500 ${f2(level - wave)} 12 ${f2(level)}T22 ${f2(level)}V23H2Z` });
    op(water, full > 0 ? 1 : 0);
    trim(done, 0, out(seg(k, 0.54, 0.68)));
    op(done, boxed);
  };
};
M["upload"] = (svg, [stem, head, tray]) => (k) => {
  const y = keys(k, [[0, 0], [0.14, 2], [0.32, -3], [0.46, 0.6], [0.58, -2], [0.72, 0]]);
  for (const el of [stem, head]) tf(el, { y });
  tf(tray, { sy: 1 - 0.18 * pulse(k, 0.06, 0.24), cy: 21 });
};
M["folder-plus"] = (svg, [v, h, folder]) => (k) => {
  const r = 180 * io(seg(k, 0.16, 0.74));
  const s = keys(k, [[0.08, 1], [0.2, 0.6], [0.6, 1.35], [0.8, 1]]);
  for (const el of [v, h]) tf(el, { r, s, cy: 13 });
  tf(folder, { s: 1 + 0.05 * pulse(k, 0.5, 0.8) });
};
M["pencil"] = (svg, e) => {
  const ink = extra(svg, "path", { d: "M9 22h12" });
  return (k) => {
    const x = keys(k, [[0.04, 0], [0.18, 4], [0.34, 8], [0.46, 5], [0.62, 10], [0.86, 0]]);
    const r = keys(k, [[0.04, 0], [0.2, 10], [0.34, -6], [0.48, 9], [0.62, -5], [0.86, 0]]);
    const y = keys(k, [[0.04, 0], [0.16, -1], [0.3, 0.5], [0.46, -1], [0.62, 0.5], [0.86, 0]]);
    e.forEach((el) => tf(el, { x, y, r, cx: 3, cy: 21 }));
    trim(ink, seg(k, 0.66, 0.9), io(seg(k, 0.08, 0.62)));
  };
};
M["share-2"] = (svg, [a, b, c, l1, l2]) => (k) => {
  rewrite(l1, k, 0.04, 0.2, 0.3, 0.6);
  rewrite(l2, k, 0.04, 0.2, 0.3, 0.6);
  tf(b, { s: 1 + 0.3 * pulse(k, 0.2, 0.42), cx: 6, cy: 12 });
  tf(a, { s: 1 + 0.35 * pulse(k, 0.56, 0.84), cx: 18, cy: 5 });
  tf(c, { s: 1 + 0.35 * pulse(k, 0.56, 0.84), cx: 18, cy: 19 });
};
M["plus"] = (svg, e) => (k) => {
  const r = keys(k, [[0.04, 0], [0.34, 45], [0.6, 45], [0.92, 0]], back);
  e.forEach((el) => tf(el, { r }));
};
M["eye"] = (svg, [lid, pupil]) => (k) => {
  const blink = pulse(k, 0.08, 0.3) + pulse(k, 0.34, 0.56);
  tf(lid, { sy: 1 - 0.85 * blink });
  op(pupil, 1 - cl(blink * 2));
  tf(pupil, { x: keys(k, [[0.58, 0], [0.68, -2], [0.8, 2], [0.92, 0]]) });
};
M["lock"] = (svg, [body, shackle]) => (k) => {
  const open = keys(k, [[0.06, 0], [0.28, 1], [0.62, 1], [0.78, -0.12], [0.88, 0]]);
  tf(shackle, { y: -3 * Math.max(0, open), r: -28 * Math.max(0, open), cx: 7, cy: 11 });
  const q = pulse(k, 0.72, 0.92);
  tf(body, { sx: 1 + 0.08 * q, sy: 1 - 0.09 * q, cy: 22 });
};
M["circle-alert"] = (svg, [ring, stem, dot]) => (k) => {
  rewrite(ring, k, 0.02, 0.22, 0.3, 0.62);
  const x = Math.sin(seg(k, 0.6, 0.9) * PI * 5) * 1.500 * (1 - seg(k, 0.6, 0.9));
  tf(stem, { x, sy: 1 + 0.3 * pulse(k, 0.56, 0.76) });
  tf(dot, { x, s: 1 + 0.7 * pulse(k, 0.66, 0.86), cy: 16 });
};
M["loader-circle"] = (svg, [arc]) => (k) => {
  // Gira despacio mientras el arco se alarga y se encoge.
  trim(arc, 0.34 * (1 - Math.cos(2 * PI * k)), 1);
  tf(arc, { r: 360 * k });
};
M["square-check"] = (svg, [box, tick]) => (k) => {
  rewrite(tick, k, 0.04, 0.2, 0.34, 0.6);
  tf(box, { s: keys(k, [[0.04, 1], [0.2, 0.86], [0.46, 1.06], [0.62, 1]]) });
};
M["circle-dot"] = (svg, [ring, dot]) => (k) => {
  tf(dot, { s: keys(k, [[0.06, 1], [0.24, 0], [0.4, 0], [0.62, 4.600], [0.8, 0.8], [0.92, 1]]) });
  tf(ring, { s: 1 + 0.07 * pulse(k, 0.5, 0.74) });
};
M["toggle-left"] = (svg, [knob, track]) => (k) => {
  const x = keys(k, [[0.06, 0], [0.34, 6], [0.58, 6], [0.86, 0]]);
  set(knob, { cx: 9 + x });
  svg.style.color = x > 3 ? "var(--acc)" : "";
};
/** Las flechas se voltean: de ampliar a reducir y de vuelta, sin desaparecer. */
M["maximize-2"] = (svg, [h1, l1, l2, h2]) => (k) => {
  const t = keys(k, [[0.08, 0], [0.38, 1], [0.6, 1], [0.9, 0]], back);
  const P = (a, b) => `${f2(lerp(a[0], b[0], t))} ${f2(lerp(a[1], b[1], t))}`;
  h1.setAttribute("d", `M${P([15, 3], [20, 10])}L${P([21, 3], [14, 10])}L${P([21, 9], [14, 4])}`);
  h2.setAttribute("d", `M${P([9, 21], [4, 14])}L${P([3, 21], [10, 14])}L${P([3, 15], [10, 20])}`);
};
/** Lupa que se convierte en equis (buscar → borrar la búsqueda). */
M["search>x"] = (svg, [handle, lens]) => {
  const second = extra(svg, "path", { d: "M18 6 6 18" });
  return (k) => {
    const t = keys(k, [[0.08, 0], [0.4, 1], [0.6, 1], [0.92, 0]]);
    set(handle, { d: `M${f2(lerp(21, 18, t))} ${f2(lerp(21, 18, t))}L${f2(lerp(16.660, 6, t))} ${f2(lerp(16.660, 6, t))}` });
    set(lens, { r: Math.max(0.01, 8 * (1 - t)), cx: 11 + t, cy: 11 + t });
    op(lens, 1 - cl((t - 0.7) * 3.300));
    trim(second, 0, cl((t - 0.4) / 0.6));
    op(second, cl((t - 0.4) * 5));
  };
};
M["mic>off"] = offToggle("mic");
M["eye>off"] = offToggle("eye");
M["volume-1"] = (svg, [cone, wave]) => (k) => {
  const v = k < 0.22 ? 1 - seg(k, 0, 0.18) : back(seg(k, 0.3, 0.58));
  tf(wave, { s: 0.5 + 0.5 * v, cx: 11 });
  op(wave, cl(v * 1.400));
  tf(cone, { s: 1 + 0.12 * pulse(k, 0.26, 0.5), cx: 7 });
};

// ---------- Registro: nombre del archivo de lucide → [animación, milisegundos por vuelta] ----------
export const ANIMS = {
  play: [PLAYBACK.play, 1800],
  "skip-back": [PLAYBACK.prev, 1100],
  "skip-forward": [PLAYBACK.next, 1100],
  shuffle: [PLAYBACK.shuffle, 1700],
  repeat: [PLAYBACK.repeat, 2400],
  "repeat-1": [PLAYBACK.repeatOne, 2400],
  "volume-2": [PLAYBACK.volume, 1600],
  "volume-x": [PLAYBACK.mute, 1500],
  heart: [PLAYBACK.heart, 2000],
  star: [PLAYBACK.star, 2000],
  captions: [PLAYBACK.captions, 1800],
  maximize: [PLAYBACK.cornersOut, 1300],
  minimize: [PLAYBACK.cornersIn, 1300],
  "picture-in-picture-2": [PLAYBACK.pip, 1800],
  "list-plus": [PLAYBACK.queueAdd, 1500],
  "list-music": [PLAYBACK.queue, 1700],
  "sliders-vertical": [OWN.settings2.make, 2400],
  "trash-2": [OWN.trash2.make, 1900],
  copy: [OWN.copy.make, 2100],
  info: [OWN.info.make, 1900],
  "thumbs-up": [OWN.thumbUp.make, 1600],
  calendar: [OWN.calendar.make, 2400],
  bell: [OWN.notification2.make, 1900],
};
const MS = {
  x: 1500, minus: 2200, square: 1700, pin: 1700, "external-link": 1300, search: 2000, "star-off": 2000, "captions-off": 2000, "eye-off": 2000,
  "panel-left": 1400, "panel-right": 1400, "panel-bottom": 1400, music: 1600, "chevron-up": 900, "chevron-down": 900, "chevron-left": 900,
  "chevron-right": 900, "chevrons-right": 1000, "move-horizontal": 1800, "grip-vertical": 1400, "more-vertical": 1300, triangle: 1900,
  "refresh-cw": 1400, "rotate-cw": 1600, "rotate-ccw": 1600, "disc-3": 2200, clock: 1300, keyboard: 1600, monitor: 2200, palette: 1600,
  "layout-grid": 2000, user: 1500, tag: 1700, headphones: 1500, image: 2000, type: 3000, "folder-open": 2200, "sliders-horizontal": 2400,
  pipette: 2200, "list-video": 1700, scissors: 1500, "bar-chart-2": 2000, "audio-waveform": 2000, contrast: 1500, footprints: 1800,
  dumbbell: 2200, activity: 1900, zap: 1700, bike: 2200, moon: 2600, waves: 2400, coffee: 2600, leaf: 2600, "cloud-rain": 2400,
  "party-popper": 2200, sparkles: 2000, mic: 2000, guitar: 2200, "book-open": 2400, "graduation-cap": 1900, briefcase: 2200, plane: 2000,
  car: 2300, tent: 2600, mountain: 2600, palmtree: 2400, gamepad: 2200, film: 2200, flame: 2400, sunrise: 2600, settings: 2200, check: 1600,
  download: 3000, upload: 1500, "folder-plus": 1600, pencil: 2000, "share-2": 1800, plus: 1500, eye: 2000, lock: 2000, "circle-alert": 2000,
  "loader-circle": 2600, "square-check": 1700, "circle-dot": 1800, "toggle-left": 2000, "maximize-2": 1800, "search>x": 2200, "mic>off": 2200,
  "eye>off": 2200, "volume-1": 1500,
};
for (const [name, ms] of Object.entries(MS)) ANIMS[name] = [M[name], ms];
