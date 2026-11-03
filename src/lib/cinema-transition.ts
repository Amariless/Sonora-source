import { LIGHTS_GLSL, lightsClock } from "./ambient-shader";
import { makeColorReader, type RGB } from "./welcome-shader";

/**
 * Transición de entrada y salida del modo cine, dibujada por completo con un shader (WebGL) sobre un solo
 * lienzo transparente: no se recorta ninguna capa del DOM.
 *
 * - Al ABRIR, una mancha líquida (el borde se deforma con ruido, distinto cada vez) crece desde el botón y se
 *   llena con las mismas luces de color de la portada con las que arranca el modo cine; al cubrirlo todo, el
 *   modo cine (que estaba escondido) se destapa debajo y el lienzo se disuelve. Así el color de la transición
 *   y el del fondo que sigue son EL MISMO: no hay contraste ni salto.
 * - Al CERRAR, el lienzo se funde sobre el modo cine con un campo suave de los colores que tenía el visualizador
 *   (muestreados mientras sonaba) y de ahí se abre un hueco líquido hacia el botón, que deja ver la app.
 *
 * El borde lleva un brillo fino del color de la portada que solo baja (nunca sube antes de irse).
 */

const VERT = `attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uT;
uniform vec2 uO;       // origen (px, arriba-izquierda)
uniform float uR;      // radio medio de la mancha (px)
uniform float uIrr;    // cuánto se deforma el borde (0..1)
uniform float uRim;    // intensidad del brillo del borde (0..1)
uniform float uFade;   // opacidad global del lienzo
uniform float uMode;   // 0 abrir (lleno por dentro) · 1 cerrar (lleno por fuera, hueco dentro)
uniform float uUseQ;   // 1: el campo viene de los colores del visualizador
uniform float uSeed;
uniform vec3 uC;
uniform vec3 uQ0;
uniform vec3 uQ1;
uniform vec3 uQ2;
uniform vec3 uQ3;
${LIGHTS_GLSL}

float noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

// Campo del visualizador: los cuatro colores muestreados, mezclados con suavidad y ondulados.
vec3 vizField(vec2 uv, float t){
  vec2 w = vec2(noise(uv * 2.2 + vec2(t * 0.07, uSeed)), noise(uv * 2.2 + vec2(uSeed, -t * 0.06))) - 0.5;
  vec2 q = clamp(uv + w * 0.22, 0.0, 1.0);
  vec3 top = mix(uQ0, uQ1, q.x);
  vec3 bot = mix(uQ2, uQ3, q.x);
  return mix(top, bot, q.y);
}

void main(){
  vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 uv = frag / uRes;
  vec2 p = frag - uO;
  float ang = atan(p.y, p.x);
  float r = length(p);

  // Borde líquido: lóbulos grandes que derivan + ruido fino. Se calma al crecer (uIrr baja).
  float lob = 0.0;
  lob += 0.50 * sin(2.0 * ang + uSeed * 6.0 + uT * 0.9);
  lob += 0.36 * sin(3.0 * ang + uSeed * 11.0 - uT * 1.3);
  lob += 0.26 * sin(5.0 * ang + uSeed * 17.0 + uT * 1.7);
  lob += 0.16 * sin(8.0 * ang + uSeed * 23.0 - uT * 2.1);
  float fine = noise(vec2(cos(ang), sin(ang)) * 2.4 + vec2(uT * 0.5, uSeed * 9.0)) - 0.5;
  float R = uR * (1.0 + uIrr * (lob * 0.55 + fine * 0.5));
  float d = r - R;
  float aa = 1.2;
  float inside = 1.0 - smoothstep(-aa, aa, d);

  vec3 amb = ambientField(uv, uT, uC);
  vec3 field = mix(amb, vizField(uv, uT), uUseQ) * 0.95;
  // Brillo del borde: del color de la portada (o del visualizador), claro pero no blanco.
  vec3 base = mix(uC, 0.5 * (uQ0 + uQ3), uUseQ);
  vec3 rimCol = mix(base * 1.35 + 0.06, vec3(1.0), 0.28);
  rimCol = mix(rimCol, mix(vec3(1.0, 0.45, 0.8), vec3(0.4, 0.8, 1.0), 0.5 + 0.5 * sin(ang * 2.0 + uT * 0.8)), 0.18);
  float w = 5.0 + 14.0 * uIrr + 6.0;
  float band = exp(-(d * d) / (w * w)) * uRim;

  float filled = mix(inside, 1.0 - inside, uMode);
  float alpha = clamp(filled + band * (1.0 - filled) * 0.9, 0.0, 1.0);
  vec3 col = mix(rimCol, field, filled);
  col = mix(col, field, step(0.999, filled));

  float n = hash(gl_FragCoord.xy + fract(uT) * 91.7) + hash(gl_FragCoord.xy * 1.37 + 17.0 + fract(uT * 1.7) * 53.1) - 1.0;
  col += n / 255.0;
  float a = alpha * uFade;
  gl_FragColor = vec4(col * a, a);
}`;

export interface TransitionOptions {
  direction: "in" | "out";
  /** Punto de origen (el botón de modo cine), en px de la ventana. */
  origin: { x: number; y: number };
  /** Radio que cubre toda la ventana desde el origen. */
  full: number;
  /** ms ya multiplicados por la velocidad elegida: lo que tarda la mancha / el hueco en crecer. */
  revealMs: number;
  /** ms de la fundida (al abrir, el lienzo se disuelve; al cerrar, se funde sobre el modo cine). */
  fadeMs: number;
  /** Colores del visualizador (4 esquinas, 0..1) para el cierre; sin ellos se usan las luces de la portada. */
  vizColors?: RGB[] | null;
  /** El lienzo ya lo tapa todo (el modo cine puede destaparse o esconderse debajo). */
  onCovered: () => void;
  onDone: () => void;
}

const easeOut = (t: number, p: number) => 1 - Math.pow(1 - t, p);
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Corre la transición. Devuelve la función que la corta en seco, o null si no hay WebGL (el llamador se las arregla). */
export function playCinemaTransition(opts: TransitionOptions): (() => void) | null {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:fixed;inset:0;width:100%;height:100%;z-index:1002;pointer-events:none;display:block";
  const gl = canvas.getContext("webgl", { antialias: false, alpha: true, premultipliedAlpha: true, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) return null;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = sh(gl.VERTEX_SHADER, VERT);
  const fs = sh(gl.FRAGMENT_SHADER, FRAG);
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
  const U = (n: string) => gl.getUniformLocation(prog, n);
  const u = { res: U("uRes"), t: U("uT"), o: U("uO"), r: U("uR"), irr: U("uIrr"), rim: U("uRim"), fade: U("uFade"), mode: U("uMode"), useQ: U("uUseQ"), seed: U("uSeed"), c: U("uC"), q: [U("uQ0"), U("uQ1"), U("uQ2"), U("uQ3")] };

  // Resolución: la que da la ventana, con tope (el campo es suave; el borde se ve nítido igual).
  const dpr = window.devicePixelRatio || 1;
  let w = Math.max(2, Math.round(window.innerWidth * dpr));
  let h = Math.max(2, Math.round(window.innerHeight * dpr));
  const kk = Math.min(1, 1920 / Math.max(w, h));
  w = Math.round(w * kk);
  h = Math.round(h * kk);
  canvas.width = w;
  canvas.height = h;
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  document.body.appendChild(canvas);

  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;width:0;height:0;visibility:hidden;pointer-events:none";
  document.body.appendChild(probe);
  const readColor = makeColorReader(probe);
  const cover = readColor("--cover-target", [0.56, 0.49, 1]);
  const viz = opts.vizColors && opts.vizColors.length >= 4 ? opts.vizColors : null;
  const useQ = opts.direction === "out" && viz ? 1 : 0;
  const q = viz ?? [cover, cover, cover, cover];
  const seed = Math.random();
  const scale = (w / window.innerWidth) || 1; // px de ventana → px del lienzo
  const ox = opts.origin.x * scale;
  const oy = opts.origin.y * scale;
  const full = opts.full * scale;

  const out = opts.direction === "out";
  const total = opts.revealMs + opts.fadeMs;
  const start = performance.now();
  let raf = 0;
  let stopped = false;
  let covered = false;

  const frame = (now: number) => {
    if (stopped) return;
    const el = now - start;
    // Abrir: [mancha crece][se disuelve]. Cerrar: [se funde sobre el cine][hueco crece].
    const revealT = out ? Math.max(0, Math.min(1, (el - opts.fadeMs) / opts.revealMs)) : Math.max(0, Math.min(1, el / opts.revealMs));
    const fadeT = out ? Math.max(0, Math.min(1, el / opts.fadeMs)) : Math.max(0, Math.min(1, (el - opts.revealMs) / opts.fadeMs));
    let R: number;
    let irr: number;
    let rim: number;
    let fade: number;
    if (!out) {
      R = full * 1.04 * easeOut(revealT, 2.7);
      irr = 0.62 * Math.pow(1 - revealT, 0.9) * smooth(0, 0.08, revealT + 0.02);
      rim = (1 - smooth(0.55, 1, revealT)) * 0.9; // solo baja
      fade = 1 - smooth(0, 1, fadeT);
      if (!covered && revealT >= 1) {
        covered = true;
        opts.onCovered();
      }
    } else {
      R = full * 1.04 * (1 - Math.pow(1 - revealT, 2.3));
      irr = 0.5 * Math.pow(1 - revealT, 0.8) * smooth(0, 0.1, revealT + 0.03);
      rim = smooth(0, 0.2, revealT) * (1 - smooth(0.6, 1, revealT)) * 0.9;
      fade = smooth(0, 1, fadeT);
      if (!covered && fadeT >= 1) {
        covered = true;
        opts.onCovered();
      }
    }
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(u.res, w, h);
    gl.uniform1f(u.t, lightsClock(now));
    gl.uniform2f(u.o, ox, oy);
    gl.uniform1f(u.r, R);
    gl.uniform1f(u.irr, irr);
    gl.uniform1f(u.rim, rim);
    gl.uniform1f(u.fade, fade);
    gl.uniform1f(u.mode, out ? 1 : 0);
    gl.uniform1f(u.useQ, useQ);
    gl.uniform1f(u.seed, seed);
    gl.uniform3f(u.c, cover[0], cover[1], cover[2]);
    q.forEach((c, i) => gl.uniform3f(u.q[i], c[0], c[1], c[2]));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (el >= total) {
      cleanup();
      opts.onDone();
      return;
    }
    raf = requestAnimationFrame(frame);
  };
  const cleanup = () => {
    stopped = true;
    cancelAnimationFrame(raf);
    canvas.remove();
    probe.remove();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
  raf = requestAnimationFrame(frame);
  return () => {
    if (!stopped) cleanup();
  };
}
