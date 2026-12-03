/**
 * ¿El navegador está dibujando con el procesador en vez de con la tarjeta gráfica? Pasa en máquinas
 * virtuales, escritorio remoto o equipos sin controlador de video: ahí cada efecto a pantalla completa cuesta
 * muchísimo y conviene la versión liviana.
 */
let cached: boolean | null = null;

export function isSoftwareGpu(): boolean {
  if (cached !== null) return cached;
  // En Linux ya lo decide Rust (`get_render_mode`) y WebKitGTK no da datos fiables aquí.
  if (!navigator.userAgent.includes("Windows")) return (cached = false);
  try {
    const probe = document.createElement("canvas");
    // Con `failIfMajorPerformanceCaveat` no se crea el contexto si solo hay dibujo por programa.
    const gl = probe.getContext("webgl", { failIfMajorPerformanceCaveat: true });
    if (!gl) return (cached = true);
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    cached = /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name);
  } catch {
    cached = false;
  }
  return cached;
}
