// El recorrido de dibujo de cool-retro-term sobre un lienzo 2D cualquiera: resplandor y rastro (burn-in) del
// contenido, pantalla (curvatura, separación de color, brillo, reflejo), y encima ruido, líneas, parpadeo y marco.
//
// Basado en ShaderTerminal.qml, BurnInEffect.qml, TerminalFrame.qml y TimeManager.qml.
// Copyright (c) 2013-2021 Filippo Scognamiglio — https://github.com/Swordfish90/cool-retro-term
// Versión modificada: reescrito en TypeScript/WebGL2 para Sonora, diciembre de 2026.
// Licencia GPL-3.0-or-later; sin ninguna garantía. Texto completo en el archivo LICENSE.

import noiseUrl from "../../assets/crt/noise.png";
import { deriveGeometry, deriveProfile, type CrtProfile } from "./profiles";
import { BLUR_FRAG, BURN_IN_FRAG, DYNAMIC_FRAG, DYNAMIC_VERT, FRAME_FRAG, QUAD_VERT, STATIC_FRAG } from "./shaders";

interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
}

interface Program {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
}

export interface CrtRenderer {
  setProfile(profile: CrtProfile): void;
  /** Tamaño en píxeles de interfaz; el lienzo se crea a la resolución real de la pantalla. */
  resize(width: number, height: number, dpr: number): void;
  /** `source` cambió: se vuelve a subir y se actualizan resplandor y rastro. `density`: cuántos puntos tiene
   *  por cada punto de la maqueta (el resplandor mide lo mismo sea cual sea la resolución). */
  update(source: HTMLCanvasElement, time: number, density?: number): void;
  draw(time: number): void;
  /** De un punto de la ventana (0..1) al punto del contenido que se ve ahí, deshaciendo la curvatura. */
  toContent(u: number, v: number): [number, number];
  dispose(): void;
}

/** Devuelve `null` si no hay WebGL2: quien llama muestra entonces el contenido sin efecto. */
export function createCrtRenderer(canvas: HTMLCanvasElement, onReady: () => void): CrtRenderer | null {
  const context = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false });
  if (!context) return null;
  const gl: WebGL2RenderingContext = context;

  let profile: CrtProfile;
  let derived: ReturnType<typeof deriveProfile>;
  let geometry = { screenCurvature: 0, frameSize: 0 };
  let cssW = 1;
  let cssH = 1;
  let programs: Record<"dynamic" | "static" | "burn" | "frame" | "blur", Program> | null = null;
  let source: Target | null = null;
  let bloom: [Target, Target] | null = null;
  let burn: [Target, Target] | null = null;
  let screen: Target | null = null;
  let frame: Target | null = null;
  let noise: WebGLTexture | null = null;
  let lastUpdate = 0;
  let prevLastUpdate = 0;
  let disposed = false;
  let built = "";
  let frameDirty = true;
  let screenDirty = true;

  function compile(type: number, code: string): WebGLShader {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(`Sombreador CRT: ${gl.getShaderInfoLog(shader)}`);
    }
    return shader;
  }

  function link(vert: string, frag: string): Program {
    const program = gl.createProgram()!;
    const shaders = [compile(gl.VERTEX_SHADER, vert), compile(gl.FRAGMENT_SHADER, frag)];
    for (const shader of shaders) gl.attachShader(program, shader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`Sombreador CRT: ${gl.getProgramInfoLog(program)}`);
    }
    for (const shader of shaders) gl.deleteShader(shader);
    return { program, uniforms: new Map() };
  }

  function buildPrograms() {
    for (const p of Object.values(programs ?? {})) gl.deleteProgram(p.program);
    const flag = (on: boolean) => (on ? 1 : 0);
    const head = (defines: Record<string, number>) =>
      `#version 300 es\n${Object.entries(defines).map(([k, v]) => `#define ${k} ${v}\n`).join("")}`;
    const dynamic = head({
      CRT_RASTER_MODE: profile.rasterization,
      CRT_BURN_IN: flag(profile.burnIn > 0),
      CRT_DISPLAY_FRAME: flag(derived.frameEnabled),
      CRT_CHROMA: flag(profile.chromaColor > 0),
    });
    const screenHead = head({
      CRT_RGB_SHIFT: flag(profile.rgbShift > 0),
      CRT_BLOOM: flag(profile.bloom > 0),
      CRT_FRAME_SHININESS: flag(derived.frameShininess > 0),
      CRT_CURVATURE: flag(profile.screenCurvature > 0 || profile.frameSize > 0),
    });
    programs = {
      dynamic: link(DYNAMIC_VERT, dynamic + DYNAMIC_FRAG),
      static: link(QUAD_VERT, screenHead + STATIC_FRAG),
      burn: link(QUAD_VERT, `#version 300 es\n${BURN_IN_FRAG}`),
      frame: link(QUAD_VERT, `#version 300 es\n${FRAME_FRAG}`),
      blur: link(QUAD_VERT, `#version 300 es\n${BLUR_FRAG}`),
    };
  }

  function texture(wrap: number): WebGLTexture {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return tex;
  }

  function target(w: number, h: number, wrap: number = gl.CLAMP_TO_EDGE): Target {
    const tex = texture(wrap);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { tex, fbo, w, h };
  }

  function free(...targets: (Target | null | undefined)[]) {
    for (const t of targets) {
      if (!t) continue;
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
  }

  /** Activa un programa, sus texturas y sus valores, y dibuja sobre `out` (o la pantalla). */
  function pass(
    p: Program,
    out: Target | null,
    textures: Record<string, WebGLTexture | null>,
    values: Record<string, number | number[]>
  ) {
    gl.useProgram(p.program);
    const location = (name: string) => {
      let loc = p.uniforms.get(name);
      if (loc === undefined) p.uniforms.set(name, (loc = gl.getUniformLocation(p.program, name)));
      return loc;
    };
    Object.entries(textures).forEach(([name, tex], unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(location(name), unit);
    });
    for (const [name, value] of Object.entries(values)) {
      const loc = location(name);
      if (typeof value === "number") gl.uniform1f(loc, value);
      else if (value.length === 2) gl.uniform2fv(loc, value);
      else gl.uniform3fv(loc, value);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, out?.fbo ?? null);
    gl.viewport(0, 0, out?.w ?? canvas.width, out?.h ?? canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function loadNoise() {
    const image = new Image();
    image.onload = () => {
      // El canal alfa es ruido, no transparencia: hay que leerlo sin premultiplicar.
      void createImageBitmap(image, { premultiplyAlpha: "none", colorSpaceConversion: "none" }).then((bitmap) => {
        if (disposed) return;
        noise = texture(gl.REPEAT);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
        onReady();
      });
    };
    image.src = noiseUrl;
  }
  loadNoise();

  function drawFrame() {
    if (!programs || !frame) return;
    pass(programs.frame, frame, {}, {
      screenCurvature: geometry.screenCurvature,
      frameSize: geometry.frameSize,
      frameColor: derived.frameColor,
      screenRadius: derived.screenRadius,
      viewportSize: [cssW, cssH],
      ambientLight: profile.ambientLight,
      frameShininess: derived.frameShininess,
    });
    frameDirty = false;
  }

  /** La pantalla sin lo que se mueve: solo cambia cuando cambia el contenido. */
  function drawScreen() {
    if (!programs || !source || !bloom || !screen) return;
    pass(programs.static, screen, { source: source.tex, bloomSource: bloom[0].tex }, {
      screenCurvature: geometry.screenCurvature,
      frameSize: geometry.frameSize,
      rgbShift: profile.rgbShift * (4 / cssW) * 0.75,
      frameShininess: derived.frameShininess,
      screen_brightness: derived.brightness,
      bloom: derived.bloom,
    });
    screenDirty = false;
  }

  return {
    setProfile(next) {
      profile = next;
      derived = deriveProfile(next);
      geometry = deriveGeometry(next, cssW, cssH);
      frameDirty = screenDirty = true;
      // Los sombreadores solo se rehacen si cambia qué partes llevan; mover un deslizador no compila nada.
      const parts = [
        next.rasterization,
        next.burnIn > 0,
        next.chromaColor > 0,
        next.rgbShift > 0,
        next.bloom > 0,
        derived.frameEnabled,
        derived.frameShininess > 0,
        next.screenCurvature > 0 || next.frameSize > 0,
      ].join();
      if (parts === built) return;
      built = parts;
      buildPrograms();
      lastUpdate = prevLastUpdate = 0;
      if (burn) {
        for (const t of burn) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
          gl.clear(gl.COLOR_BUFFER_BIT);
        }
      }
    },
    resize(width, height, dpr) {
      cssW = width;
      cssH = height;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      geometry = deriveGeometry(profile, cssW, cssH);
      free(screen, frame);
      screen = target(canvas.width, canvas.height);
      frame = target(canvas.width, canvas.height);
      frameDirty = screenDirty = true;
    },
    update(content, time, density = 1) {
      if (!programs) return;
      const { width: w, height: h } = content;
      const bw = Math.max(1, Math.round(w / density / 4));
      const bh = Math.max(1, Math.round(h / density / 4));
      if (!source || source.w !== w || source.h !== h || bloom?.[0].w !== bw) {
        free(source, ...(bloom ?? []), ...(burn ?? []));
        source = target(w, h, gl.REPEAT);
        // Con niveles reducidos, el resplandor promedia bien aunque la fuente tenga mucha más resolución que él.
        gl.bindTexture(gl.TEXTURE_2D, source.tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        bloom = [target(bw, bh, gl.REPEAT), target(bw, bh, gl.REPEAT)];
        burn = [target(w, h), target(w, h)];
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, source.tex);
      // Como las texturas de Qt: color premultiplicado por la transparencia.
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, content);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.generateMipmap(gl.TEXTURE_2D);

      if (profile.bloom > 0 || derived.frameShininess > 0) {
        const [a, b] = bloom!;
        pass(programs.blur, a, { source: source.tex }, { texelStep: [0, 0] });
        for (let i = 0; i < 2; i++) {
          pass(programs.blur, b, { source: a.tex }, { texelStep: [1 / a.w, 0] });
          pass(programs.blur, a, { source: b.tex }, { texelStep: [0, 1 / a.h] });
        }
      }
      if (profile.burnIn > 0) {
        if (time > lastUpdate) {
          prevLastUpdate = lastUpdate;
          lastUpdate = time;
        }
        const [previous, next] = burn!;
        pass(programs.burn, next, { txt_source: source.tex, burnInSource: previous.tex }, {
          burnInLastUpdate: lastUpdate,
          prevLastUpdate,
          burnInTime: derived.burnInTime,
          fadeCurve: profile.fadeCurve,
        });
        burn = [next, previous];
      }
      screenDirty = true;
    },
    draw(time) {
      if (!programs || !noise || !source || !burn) return;
      if (frameDirty) drawFrame();
      // Las líneas y la franja van en una rejilla de puntos gordos, como la letra de píxel de una terminal: cada
      // uno ocupa 3 o 4 píxeles de pantalla (un número entero, para que no hagan aguas). Más fina no se ve.
      const dot = canvas.height >= 600 ? 4 : 3;
      if (screenDirty) drawScreen();
      pass(
        programs.dynamic,
        null,
        { noiseSource: noise, screenBuffer: screen!.tex, burnInSource: burn[0].tex, frameSource: frame!.tex },
        {
          time,
          fontColor: derived.fontColor,
          backgroundColor: derived.backgroundColor,
          virtualResolution: [canvas.width / dot, canvas.height / dot],
          // Solo se apagan si una línea baja de 2 píxeles (se verían interferencias).
          rasterizationIntensity: smoothstep(1, 2, dot * profile.scanlineSpacing),
          burnInLastUpdate: lastUpdate,
          burnInTime: derived.burnInTime,
          staticNoise: profile.staticNoise,
          screenCurvature: geometry.screenCurvature,
          glowingLine: derived.glowingLine,
          chromaColor: profile.chromaColor,
          jitterDisplacement: [0.007 * profile.jitter, 0.002 * profile.jitter],
          jitter: profile.jitter,
          horizontalSync: profile.horizontalSync,
          horizontalSyncStrength: derived.horizontalSyncStrength,
          flickering: profile.flickering,
          scaleNoiseSize: [cssW / 512, cssH / 512],
          frameSize: geometry.frameSize,
          bloom: derived.bloom,
          scanlineIntensity: profile.scanlineIntensity,
          scanlineSpacing: profile.scanlineSpacing,
          sweepThickness: profile.sweepThickness,
          sweepSpeed: profile.sweepSpeed,
          sweepDirection: profile.sweepUp ? -1 : 1,
          // Un rastro de menos de 0,4 s no se ve como rastro, sino como un fogonazo de lo anterior: se atenúa.
          fadeIntensity: profile.fadeIntensity * smoothstep(0, 0.4, 1 / derived.burnInTime),
          fadeCurve: profile.fadeCurve,
        }
      );
    },
    toContent(u, v) {
      const size = 1 + geometry.frameSize * 2;
      const x = u * size - geometry.frameSize;
      const y = v * size - geometry.frameSize;
      const cx = x - 0.5;
      const cy = y - 0.5;
      const d = (cx * cx + cy * cy) * geometry.screenCurvature;
      return [x + cx * (1 + d) * d, y + cy * (1 + d) * d];
    },
    dispose() {
      disposed = true;
      free(source, screen, frame, ...(bloom ?? []), ...(burn ?? []));
      for (const p of Object.values(programs ?? {})) gl.deleteProgram(p.program);
      if (noise) gl.deleteTexture(noise);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

function smoothstep(min: number, max: number, value: number): number {
  const x = Math.max(0, Math.min(1, (value - min) / (max - min)));
  return x * x * (3 - 2 * x);
}
