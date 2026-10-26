import { defineConfig } from "vite";

// Configuración pensada para Tauri: puerto fijo (coincide con tauri.conf.json),
// no vaciar el output cuando Tauri hace watch, e ignorar el directorio del
// backend Rust para no re-triggerear el bundler con cada `cargo build`.
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: "esnext",
    minify: "esbuild",
    sourcemap: true,
    rollupOptions: {
      // La pantalla de carga (splash.html) es una página aparte, sin código.
      input: { main: "index.html", splash: "splash.html" },
      output: {
        manualChunks: {
          butterchurn: ["butterchurn", "butterchurn-presets"],
        },
      },
    },
    // butterchurn+butterchurn-presets (el visualizador estilo Milkdrop) ya
    // está separado a propósito en su propio chunk de arriba, cargado
    // recién cuando se abre el modo cine — no pesa nada en el arranque
    // normal de la app. El único motivo del warning por defecto (500kB) es
    // que esa librería en sí, con sus presets embebidos, pesa ~1.1MB — no
    // hay nada más para partir ahí, así que el aviso no era accionable.
    // 1200 apaga ESE caso puntual sin dejar de avisar si el bundle
    // PRINCIPAL (hoy ~200kB) creciera de golpe a algo irrazonable.
    chunkSizeWarningLimit: 1200,
  },
});
