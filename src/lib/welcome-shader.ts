import { speedFactor } from "./motion";
import { isSoftwareGpu } from "./gpu";
import { isLightMode } from "./perf-mode";

/**
 * Fondo animado de la bienvenida: manchas de color del tema que derivan despacio, dibujadas con un
 * shader (WebGL) en un solo lienzo.
 *
 * Antes eran tres capas enormes del DOM (con `filter: blur` y después con degradados radiales): el
 * degradado tan suave y tan tenue tiene muy pocos tonos por tramo, así que al moverse se veían
 * anillos/rayas que "caminaban" por dentro de las manchas grandes. Aquí cada píxel lleva un grano de
 * dither (±1 nivel de 8 bits) y los tonos se mezclan antes de redondear, lo que borra las bandas.
 * Si WebGL no está disponible, el contenedor recibe `.no-gl` y el CSS deja un fondo fijo.
 */

const VERT = `attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }`;

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uT;
uniform vec3 uBg;
uniform vec3 uA;
uniform vec3 uB;
uniform float uK;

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
  return v;
}
float blob(vec2 p, vec2 c, float r){
  return 1.0 - smoothstep(r * 0.25, r * 1.25, length(p - c));
}

void main(){
  float asp = uRes.x / uRes.y;
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 p = (uv - 0.5) * vec2(asp, 1.0) * 2.0;
  float t = uT;

  // Deformación suave del espacio: las manchas se estiran y ondulan en vez de ser círculos rígidos.
  vec2 w = vec2(fbm(p * 0.8 + vec2(t * 0.045, 3.1)), fbm(p * 0.8 + vec2(7.7, t * 0.04)));
  vec2 q = p + (w - 0.5) * 0.7;

  float g1 = blob(q, vec2(-asp * 0.78 + sin(t * 0.13) * 0.38, 0.82 + cos(t * 0.11) * 0.28), 1.25);
  float g2 = blob(q, vec2( asp * 0.82 + cos(t * 0.10) * 0.38, -0.88 + sin(t * 0.12) * 0.28), 1.30);
  float g3 = blob(q, vec2(sin(t * 0.17) * 0.28, cos(t * 0.15) * 0.22), 0.62);

  vec3 col = uBg;
  col = mix(col, uA, min(1.0, g1 * 0.24 * uK));
  col = mix(col, uB, min(1.0, g2 * 0.21 * uK));
  col = mix(col, uA, min(1.0, g3 * 0.10 * uK));

  // Vetas finas que cruzan el fondo, muy tenues, con los dos colores del tema.
  float r = fbm(q * 1.3 + vec2(t * 0.03, -t * 0.02));
  float vein = pow(1.0 - abs(2.0 * r - 1.0), 3.5);
  col += mix(uA, uB, uv.x) * vein * 0.028 * uK;

  // Dither triangular: sin bandas al moverse.
  float n = hash(gl_FragCoord.xy + fract(t) * 91.7) + hash(gl_FragCoord.xy * 1.37 + 17.0 + fract(t * 1.7) * 53.1) - 1.0;
  col += n / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

export type RGB = [number, number, number];

/** Lee el color real (ya resuelto) de una variable CSS, venga como hex, rgb() o color-mix(). */
export function makeColorReader(host: HTMLElement) {
  const probe = document.createElement("i");
  probe.style.cssText = "position:absolute;width:0;height:0;visibility:hidden;pointer-events:none";
  host.appendChild(probe);
  const parse = (s: string): RGB | null => {
    const m = s.match(/(?:rgba?|color)\(\s*(?:srgb\s+)?([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/);
    if (!m) return null;
    const v = [Number(m[1]), Number(m[2]), Number(m[3])];
    const unit = s.startsWith("color(") ? 1 : 255;
    return [v[0] / unit, v[1] / unit, v[2] / unit];
  };
  return (cssVar: string, fallback: RGB): RGB => {
    probe.style.color = `var(${cssVar})`;
    return parse(getComputedStyle(probe).color) ?? fallback;
  };
}

export interface BlobBackgroundOptions {
  /** Cuánto se notan los colores (1 = el fondo tenue de la bienvenida). */
  intensity?: number;
  /** Si responde `false`, el dibujo queda quieto donde está. */
  isMoving?: () => boolean;
}

/** También lo usa el modo cine (fondos de color de los modos portada y negro). */
export function createWelcomeBackground(host: HTMLElement, options: BlobBackgroundOptions = {}): () => void {
  // Modo ligero: fondo fijo de CSS (sin WebGL; con dibujo por software costaba el 90 % del equipo).
  if (isLightMode()) {
    host.classList.add("no-gl");
    return () => {};
  }
  const canvas = document.createElement("canvas");
  canvas.className = "welcome__canvas";
  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) {
    host.classList.add("no-gl");
    return () => {};
  }
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  const prog = gl.createProgram()!;
  if (!vs || !fs) {
    host.classList.add("no-gl");
    return () => {};
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    host.classList.add("no-gl");
    return () => {};
  }
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "a");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uRes = gl.getUniformLocation(prog, "uRes");
  const uT = gl.getUniformLocation(prog, "uT");
  const uBg = gl.getUniformLocation(prog, "uBg");
  const uA = gl.getUniformLocation(prog, "uA");
  const uB = gl.getUniformLocation(prog, "uB");
  gl.uniform1f(gl.getUniformLocation(prog, "uK"), options.intensity ?? 1);

  host.appendChild(canvas);
  const readColor = makeColorReader(host);
  const cur: { bg: RGB; a: RGB; b: RGB } = {
    bg: readColor("--color-bg", [0.06, 0.06, 0.08]),
    a: readColor("--color-accent", [0.5, 0.4, 0.9]),
    b: readColor("--color-accent-secondary", [0.3, 0.6, 0.9]),
  };
  let target = { ...cur };
  let lastRead = 0;

  // Sin tarjeta gráfica (máquina virtual…): menos puntos y solo se vuelve a pintar si cambia el color.
  const soft = isSoftwareGpu();
  const resize = () => {
    const dpr = window.devicePixelRatio || 1;
    let w = Math.max(2, Math.round(host.clientWidth * dpr));
    let h = Math.max(2, Math.round(host.clientHeight * dpr));
    const k = Math.min(1, (soft ? 640 : 2200) / Math.max(w, h));
    w = Math.round(w * k);
    h = Math.round(h * k);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  const mixTo = (c: RGB, t: RGB, k: number): RGB => [c[0] + (t[0] - c[0]) * k, c[1] + (t[1] - c[1]) * k, c[2] + (t[2] - c[2]) * k];

  let raf = 0;
  let stopped = false;
  let last = 0;
  // El reloj solo avanza mientras hay movimiento: al seguir, continúa donde quedó en vez de saltar.
  let clock = 30;
  let clockAt = performance.now();
  const frozen = () => soft || speedFactor() === 0 || options.isMoving?.() === false;
  let drawn = "";
  const draw = (now: number) => {
    if (now - lastRead > 160) {
      lastRead = now;
      target = {
        bg: readColor("--color-bg", cur.bg),
        a: readColor("--color-accent", cur.a),
        b: readColor("--color-accent-secondary", cur.b),
      };
    }
    // El tema cambia con una transición corta de color en vez de un salto.
    cur.bg = mixTo(cur.bg, target.bg, 0.12);
    cur.a = mixTo(cur.a, target.a, 0.12);
    cur.b = mixTo(cur.b, target.b, 0.12);
    const still = frozen();
    if (!still) clock += Math.min(0.1, (now - clockAt) / 1000);
    clockAt = now;
    if (still) {
      // Quieto: solo se vuelve a pintar si cambió el color o el tamaño.
      const gap = (["bg", "a", "b"] as const).reduce((m, n) => Math.max(m, ...cur[n].map((v, i) => Math.abs(v - target[n][i]))), 0);
      const size = `${canvas.width}x${canvas.height}`;
      if (gap < 0.004 && size === drawn) return;
      drawn = size;
    } else drawn = "";
    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform1f(uT, clock);
    gl.uniform3f(uBg, cur.bg[0], cur.bg[1], cur.bg[2]);
    gl.uniform3f(uA, cur.a[0], cur.a[1], cur.a[2]);
    gl.uniform3f(uB, cur.b[0], cur.b[1], cur.b[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const loop = (now: number) => {
    if (stopped) return;
    raf = requestAnimationFrame(loop);
    if (document.hidden) return; // ventana oculta o minimizada: nada que dibujar
    // 30 cuadros por segundo: el movimiento es muy lento y así casi no gasta GPU.
    if (now - last < (frozen() ? 120 : 31)) return;
    last = now;
    draw(now);
  };
  draw(performance.now());
  raf = requestAnimationFrame(loop);

  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    ro.disconnect();
    canvas.remove();
    probe_cleanup();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
  function probe_cleanup() {
    host.querySelectorAll("i").forEach((i) => i.remove());
  }
}
