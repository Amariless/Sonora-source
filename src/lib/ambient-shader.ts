import { makeColorReader, type RGB } from "./welcome-shader";

/**
 * Luces de fondo con las que se abre el modo cine (hasta que entra el visualizador): cuatro manchas de
 * color de la portada que derivan despacio, dibujadas con un shader.
 *
 * Antes eran cuatro degradados radiales en una capa del DOM 1,5 veces más grande que la pantalla,
 * girando con `transform: rotate`: el girar una capa gigante y casi sin contraste dejaba bandas y los
 * bordes punteados de los mosaicos de la capa (rectángulos girados) a la vista. Aquí no gira ninguna capa:
 * el movimiento es de las manchas dentro del shader y cada píxel lleva un grano de dither contra las bandas.
 */

const VERT = `attribute vec2 a; void main(){ gl_Position = vec4(a, 0.0, 1.0); }`;

/** Funciones GLSL de las luces (las usa también la transición del modo cine, para que el color sea el mismo). */
export const LIGHTS_GLSL = `
float hash(vec2 p){
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
// Una luz: elipse con caída suave (equivale al degradado radial que había, pero sin el "cono" del tramo lineal).
float light(vec2 uv, vec2 c, vec2 r){
  vec2 d = (uv - c) / r;
  float x = clamp(1.0 - length(d) / 0.72, 0.0, 1.0);
  return x * x * (3.0 - 2.0 * x);
}
// Campo de luces completo (uv con el origen arriba a la izquierda). La capa del DOM luego se muestra al 95 %.
vec3 ambientField(vec2 uv, float t, vec3 uC){
  vec2 off = vec2(sin(t * 0.21), cos(t * 0.17)) * 0.05;
  vec2 u = (uv - 0.5) / 1.5 + 0.5 + off;
  vec3 col = vec3(0.0196, 0.0235, 0.0392);
  vec3 c4 = mix(uC, vec3(1.0), 0.20);
  vec3 c3 = mix(uC, vec3(1.0, 0.353, 0.796), 0.45);
  vec3 c2 = mix(uC, vec3(0.302, 0.486, 1.0), 0.50);
  col = mix(col, c4, light(u, vec2(0.50 + sin(t * 0.19) * 0.04, 0.78 + cos(t * 0.23) * 0.03), vec2(0.50, 0.34)));
  col = mix(col, c3, light(u, vec2(0.58 + cos(t * 0.27) * 0.05, 0.26 + sin(t * 0.20) * 0.04), vec2(0.30, 0.34)));
  col = mix(col, c2, light(u, vec2(0.70 + sin(t * 0.22) * 0.05, 0.62 + cos(t * 0.26) * 0.04), vec2(0.34, 0.38)));
  col = mix(col, uC, 0.85 * light(u, vec2(0.30 + cos(t * 0.24) * 0.05, 0.36 + sin(t * 0.18) * 0.05), vec2(0.36, 0.40)));
  return col;
}
`;

/** Reloj común de las luces y de la transición: así, al fundirse una con otra, las manchas están en el mismo lugar. */
export const lightsClock = (now = performance.now()) => now / 1000;

const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uT;
uniform vec3 uC;
${LIGHTS_GLSL}
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  uv.y = 1.0 - uv.y;
  vec3 col = ambientField(uv, uT, uC);
  float n = hash(gl_FragCoord.xy + fract(uT) * 91.7) + hash(gl_FragCoord.xy * 1.37 + 17.0 + fract(uT * 1.7) * 53.1) - 1.0;
  col += n / 255.0;
  gl_FragColor = vec4(col, 1.0);
}`;

/** Dibuja las luces dentro de `host`. Devuelve la función que lo detiene y lo quita. Sin WebGL no hace nada (queda el fondo oscuro del CSS). */
export function createAmbientLights(host: HTMLElement): () => void {
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) return () => {};
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
  };
  const vs = sh(gl.VERTEX_SHADER, VERT);
  const fs = sh(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return () => {};
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return () => {};
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "a");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uRes = gl.getUniformLocation(prog, "uRes");
  const uT = gl.getUniformLocation(prog, "uT");
  const uC = gl.getUniformLocation(prog, "uC");
  host.appendChild(canvas);
  const readColor = makeColorReader(host);
  let cur: RGB = readColor("--cover-target", [0.56, 0.49, 1]);
  let target = cur;
  let lastRead = 0;
  let last = 0;
  let raf = 0;
  let stopped = false;
  const size = () => {
    const dpr = window.devicePixelRatio || 1;
    let w = Math.max(2, Math.round(host.clientWidth * dpr));
    let h = Math.max(2, Math.round(host.clientHeight * dpr));
    // Luces muy suaves: media resolución basta (el dither sigue a resolución del lienzo).
    const k = Math.min(1, 1600 / Math.max(w, h));
    w = Math.round(w * k);
    h = Math.round(h * k);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  };
  const draw = (now: number) => {
    if (now - lastRead > 160) {
      lastRead = now;
      target = readColor("--cover-target", cur);
    }
    cur = [cur[0] + (target[0] - cur[0]) * 0.12, cur[1] + (target[1] - cur[1]) * 0.12, cur[2] + (target[2] - cur[2]) * 0.12];
    size();
    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform1f(uT, lightsClock(now));
    gl.uniform3f(uC, cur[0], cur[1], cur[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const loop = (now: number) => {
    if (stopped) return;
    raf = requestAnimationFrame(loop);
    if (now - last < 31) return;
    last = now;
    draw(now);
  };
  draw(performance.now());
  raf = requestAnimationFrame(loop);
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    canvas.remove();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
}
