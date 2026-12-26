// Sonora: la skin agrandada, sin escalones. Es una segunda capa sobre el lienzo de la skin, del tamaño real en
// pantalla. El color se reconstruye con una curva suave pero firme (Catmull-Rom). El contorno de la ventana, que en
// estas skins es todo o nada (color de recorte) y es lo que hace la sierra, se vuelve a trazar como una línea
// continua: se suaviza la máscara (B-spline) y se corta por la mitad con un borde de un píxel real.

const VERTEX = `attribute vec2 p; varying vec2 uv;
void main() { uv = vec2(p.x, -p.y) * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAGMENT = `precision highp float;
uniform sampler2D t; uniform vec2 size; uniform float k; varying vec2 uv;
vec4 catmull(float x) {
  return 0.5 * vec4(x * (-1.0 + x * (2.0 - x)), 2.0 + x * x * (-5.0 + 3.0 * x), x * (1.0 + x * (4.0 - 3.0 * x)), x * x * (x - 1.0));
}
vec4 bspline(float x) {
  float y = 1.0 - x;
  return vec4(y * y * y, 4.0 - 6.0 * x * x + 3.0 * x * x * x, 4.0 - 6.0 * y * y + 3.0 * y * y * y, x * x * x) / 6.0;
}
void main() {
  vec2 p = uv * size - 0.5, c = floor(p), f = p - c;
  vec4 wx = catmull(f.x), wy = catmull(f.y), bx = bspline(f.x), by = bspline(f.y);
  vec4 sum = vec4(0.0);
  float mask = 0.0, partial = 0.0;
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      vec4 px = texture2D(t, (c + vec2(float(i) - 0.5, float(j) - 0.5)) / size);
      sum += px * wx[i] * wy[j];
      mask += px.a * bx[i] * by[j];
      partial = max(partial, min(px.a, 1.0 - px.a));
    }
  }
  // Premultiplicado: el color de lo que se ve, sin el de lo transparente.
  vec3 color = clamp(sum.rgb / max(sum.a, 0.001), 0.0, 1.0);
  // Donde hay transparencias a medias (sombras) se respetan tal cual.
  float edge = 0.7 / k;
  float alpha = partial > 0.02 ? clamp(sum.a, 0.0, 1.0) : smoothstep(0.5 - edge, 0.5 + edge, mask);
  gl_FragColor = vec4(color * alpha, alpha);
}`;

export interface Smoother {
  canvas: HTMLCanvasElement;
  /** Vuelve a dibujar el lienzo de la skin a `width` × `height` píxeles reales. */
  draw(width: number, height: number): void;
}

/** `null` sin WebGL. */
export function createSmoother(source: HTMLCanvasElement): Smoother | null {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { antialias: false });
  if (!gl) return null;
  const program = gl.createProgram()!;
  for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const)
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  // Premultiplicado: mezclar con lo transparente no tiñe los bordes.
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const size = gl.getUniformLocation(program, "size");
  const k = gl.getUniformLocation(program, "k");
  return {
    canvas,
    draw(width, height) {
      if (canvas.width !== width || canvas.height !== height) [canvas.width, canvas.height] = [width, height];
      gl.viewport(0, 0, width, height);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.uniform2f(size, source.width, source.height);
      gl.uniform1f(k, width / source.width);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
