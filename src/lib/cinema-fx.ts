import { api } from "./invoke";
import { currentSongColors } from "./cover-color";
import type { RGB } from "./welcome-shader";

/**
 * La imagen de la transición del modo cine, generada entera por un shader: no hay imágenes, recortes ni
 * cuadros clave. Dos medidas la gobiernan:
 *  - `cover` (0→1): una marea de sonido sale del botón —borde deformado por ruido, cresta luminosa y ecos—
 *    y va tapando la ventana; dentro queda oscuridad con filamentos de los colores de la canción.
 *  - `open` (0→1): desde el centro, el mismo ruido va abriendo huecos con los bordes encendidos, y por ellos
 *    asoma lo que hay detrás (el visualizador).
 * Cada vez sale distinta (semilla al azar) y se mueve con la música que suena. Al cerrar se recorre al revés.
 *
 * Es barata: un solo triángulo a pantalla completa, dibujado a lo sumo a 960 px de lado.
 */

const VERT = `attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform vec2 uOrigin;
uniform float uT;
uniform float uCover;
uniform float uOpen;
uniform float uLevel;
uniform float uSeed;
uniform vec3 uA;
uniform vec3 uB;

float hash(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p){
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++){ v += a * noise(p); p = p * 2.03 + 11.7; a *= 0.5; }
  return v / 0.875;
}

void main(){
  float side = min(uRes.x, uRes.y);
  vec2 c = (gl_FragCoord.xy - 0.5 * uRes) / side;      // desde el centro
  vec2 o = (gl_FragCoord.xy - uOrigin) / side;         // desde el botón
  float reach = length(max(uOrigin, uRes - uOrigin)) / side;
  float d = length(o) / reach;                         // 0 en el botón, 1 en la esquina más lejana
  float ang = atan(o.y, o.x);
  vec2 sd = vec2(uSeed * 13.1, uSeed * 7.7);

  // Espacio deformado: todo lo que sigue fluye sobre él.
  vec2 w = vec2(fbm(c * 1.7 + sd + vec2(0.0, uT * 0.45)), fbm(c * 1.7 + sd.yx + vec2(5.2, -uT * 0.4)));
  vec2 q = c + (w - 0.5) * 0.95;
  float n = fbm(q * 2.3 + sd - uT * 0.12);
  float n2 = fbm(q * 3.9 - sd + uT * 0.2);
  vec3 tint = mix(uA, uB, smoothstep(0.32, 0.68, w.x));

  // --- la marea que sale del botón ---
  // Junto al botón se apaga: ahí los ángulos se juntan y se verían rayos convergiendo en un punto.
  float ripple = sin(ang * 9.0 + uSeed * 20.0 + uT * 7.0) * sin(ang * 5.0 - uT * 5.0) * smoothstep(0.02, 0.3, d);
  float edge = d + (n - 0.5) * 0.34 + ripple * (0.007 + uLevel * 0.05);
  float radius = uCover * 1.42 - 0.16;
  float behind = radius - edge;                         // > 0: ya tapado
  float inside = smoothstep(-0.006, 0.006, behind);
  float travelling = smoothstep(0.0, 0.04, uCover) * (1.0 - smoothstep(0.86, 1.0, uCover));
  float crest = exp(-abs(behind) * 52.0);
  float echo = pow(0.5 + 0.5 * cos(behind * 64.0 - uT * 4.0), 7.0) * exp(-max(behind, 0.0) * 7.5) * step(0.0, behind);
  float halo = exp(-max(-behind, 0.0) * 24.0) * (1.0 - inside) * 0.55 * travelling;

  // --- lo oscuro, con filamentos ---
  float veins = pow(1.0 - abs(2.0 * n - 1.0), 9.0);
  float threads = pow(1.0 - abs(2.0 * n2 - 1.0), 14.0);
  float core = exp(-dot(c, c) * 4.5);
  vec3 col = tint * (veins * 0.2 + threads * 0.16) * (0.75 + uLevel * 1.5);
  col += mix(uB, uA, w.y) * core * (0.07 + uLevel * 0.16);
  col += tint * (crest * 1.05 + echo * 0.42) * travelling;

  // --- la apertura: huecos que nacen en el centro ---
  float m = length(c) * 0.6 + (fbm(q * 2.1 + sd.yx + 3.0) - 0.5) * 0.95;
  float th = mix(-0.4, 1.2, uOpen);
  float opening = step(0.001, uOpen);
  float hole = smoothstep(-0.014, 0.014, th - m) * opening;
  float near = smoothstep(0.34, 0.0, m - th) * opening; // lo que está por abrirse se enciende
  col += tint * (veins + threads) * near * 0.75;
  float burn = exp(-abs(m - th) * 30.0) * sin(3.14159 * clamp(uOpen, 0.0, 1.0)) * inside;

  float solid = inside * (1.0 - hole);
  float glow = clamp(halo + burn * 0.9, 0.0, 1.0);
  float alpha = clamp(solid + glow * (1.0 - solid), 0.0, 1.0);
  vec3 rgb = col * solid + tint * (halo + burn * 1.15) + vec3(1.0) * pow(burn, 3.0) * 0.35;
  rgb += (hash(gl_FragCoord.xy + fract(uT) * 91.7) - 0.5) / 255.0 * alpha;
  gl_FragColor = vec4(clamp(rgb, 0.0, alpha), alpha);   // alfa ya multiplicado
}`;

/** Lado mayor del lienzo: la imagen es suave y a esta medida no se nota el estirado. */
const MAX_SIDE = 960;

type Key = "cover" | "open";
type Ease = (t: number) => number;

interface Tween {
  from: number;
  to: number;
  ms: number;
  at: number;
  ease: Ease;
  done: () => void;
  watchdog: number;
}

export interface CinemaFx {
  /** Pone el lienzo encima de todo, en el estado indicado, y empieza a moverse. */
  show(origin: { x: number; y: number }, cover: number, open: number): void;
  /** Lleva una medida hasta `value`. Si otra orden la reemplaza, la promesa anterior no se cumple. */
  to(key: Key, value: number, ms: number, ease: Ease): Promise<void>;
  state(): { cover: number; open: number };
  hide(): void;
}

/** Convierte cualquier color CSS en componentes 0-1, avivado si es muy apagado (es luz sobre negro). */
function glowColor(css: string, fallback: RGB): RGB {
  const probe = document.createElement("i");
  probe.style.color = css;
  probe.style.display = "none";
  document.body.appendChild(probe);
  const m = getComputedStyle(probe).color.match(/[\d.]+/g);
  probe.remove();
  const rgb: RGB = m && m.length >= 3 ? [Number(m[0]) / 255, Number(m[1]) / 255, Number(m[2]) / 255] : fallback;
  const top = Math.max(...rgb);
  const lift = top > 0.05 && top < 0.72 ? 0.72 / top : 1;
  return [rgb[0] * lift, rgb[1] * lift, rgb[2] * lift];
}

function songColors(): [RGB, RGB] {
  const song = currentSongColors();
  const themed = (name: string) => getComputedStyle(document.body).getPropertyValue(name).trim();
  return [
    glowColor(song?.[0] ?? themed("--color-accent"), [0.91, 0.64, 0.24]),
    glowColor(song?.[1] ?? themed("--color-accent-secondary"), [0.25, 0.66, 0.63]),
  ];
}

function create(): CinemaFx | null {
  const canvas = document.createElement("canvas");
  canvas.className = "cinema-fx";
  canvas.setAttribute("aria-hidden", "true");
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
  if (!gl) return null;
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return null;
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "a");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (name: string) => gl.getUniformLocation(prog, name);
  const U = { res: u("uRes"), origin: u("uOrigin"), t: u("uT"), cover: u("uCover"), open: u("uOpen"), level: u("uLevel"), seed: u("uSeed"), a: u("uA"), b: u("uB") };
  canvas.addEventListener("webglcontextlost", () => (instance = undefined));

  // Un primer dibujo diminuto: muchos controladores recién terminan de compilar ahí.
  canvas.width = canvas.height = 2;
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  const value: Record<Key, number> = { cover: 0, open: 0 };
  const tweens: Partial<Record<Key, Tween>> = {};
  let frame = 0;
  let last = 0;
  let time = 0;
  let level = 0;
  let heard = 0;
  let listening = 0;

  const draw = () => {
    gl.uniform1f(U.t, time);
    gl.uniform1f(U.cover, value.cover);
    gl.uniform1f(U.open, value.open);
    gl.uniform1f(U.level, level);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const finish = (key: Key) => {
    const tw = tweens[key];
    if (!tw) return;
    delete tweens[key];
    window.clearTimeout(tw.watchdog);
    value[key] = tw.to;
    tw.done();
  };

  const step = (now: number) => {
    // Si un cuadro tarda (se está armando algo pesado), la animación se atrasa en vez de dar un salto.
    const dt = Math.min(34, Math.max(0, now - last));
    last = now;
    time += dt / 1000;
    level += (heard - level) * Math.min(1, dt / (heard > level ? 40 : 190));
    for (const key of ["cover", "open"] as const) {
      const tw = tweens[key];
      if (!tw) continue;
      tw.at += dt;
      const p = Math.min(1, tw.at / tw.ms);
      value[key] = tw.from + (tw.to - tw.from) * tw.ease(p);
      if (p >= 1) finish(key);
    }
    if (!canvas.isConnected) return;
    draw();
    frame = requestAnimationFrame(step);
  };

  const listen = () => {
    listening = window.setTimeout(listen, 45);
    void api
      .getVisualizerSamples()
      .then((pcm) => {
        let sum = 0;
        for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
        heard = pcm.length ? Math.min(1, Math.sqrt(sum / pcm.length) * 3.2) : 0;
      })
      .catch(() => (heard = 0));
  };

  const stop = () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(listening);
    for (const key of ["cover", "open"] as const) {
      window.clearTimeout(tweens[key]?.watchdog);
      delete tweens[key];
    }
  };

  return {
    show(origin, cover, open) {
      stop();
      const fit = Math.min(1, MAX_SIDE / Math.max(window.innerWidth, window.innerHeight));
      canvas.width = Math.max(2, Math.round(window.innerWidth * fit));
      canvas.height = Math.max(2, Math.round(window.innerHeight * fit));
      gl.viewport(0, 0, canvas.width, canvas.height);
      const [a, b] = songColors();
      gl.uniform2f(U.res, canvas.width, canvas.height);
      gl.uniform2f(U.origin, origin.x * fit, canvas.height - origin.y * fit);
      gl.uniform1f(U.seed, Math.random());
      gl.uniform3f(U.a, a[0], a[1], a[2]);
      gl.uniform3f(U.b, b[0], b[1], b[2]);
      value.cover = cover;
      value.open = open;
      level = heard = 0;
      draw();
      document.body.appendChild(canvas);
      last = performance.now();
      frame = requestAnimationFrame(step);
      listen();
    },
    to(key, target, ms, ease) {
      window.clearTimeout(tweens[key]?.watchdog);
      return new Promise((done) => {
        // Con la ventana oculta no hay cuadros: pasado de largo el tiempo, se da por hecho.
        const watchdog = window.setTimeout(() => finish(key), ms + 1500);
        tweens[key] = { from: value[key], to: target, ms: Math.max(1, ms), at: 0, ease, done, watchdog };
      });
    },
    state: () => ({ ...value }),
    hide() {
      stop();
      canvas.remove();
    },
  };
}

let instance: CinemaFx | null | undefined;

/** La transición, creada una sola vez (compilar el shader cuesta unos milisegundos). `null` sin WebGL. */
export function getCinemaFx(): CinemaFx | null {
  if (instance === undefined) {
    try {
      instance = create();
    } catch {
      instance = null;
    }
  }
  return instance;
}
