import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { build } from "esbuild";
import { defineConfig, type Plugin } from "vite";

// Configuración pensada para Tauri: puerto fijo (coincide con tauri.conf.json),
// no vaciar el output cuando Tauri hace watch, e ignorar el directorio del
// backend Rust para no re-triggerear el bundler con cada `cargo build`.
// Las tipografías traen woff2 y woff; el motor de la app (WebKitGTK, WebView2) usa woff2, así que el woff sobraba
// dentro del programa (~630 KB).
const soloWoff2 = {
  postcssPlugin: "solo-woff2",
  Once(root: { walkDecls: (prop: string, fn: (decl: { value: string }) => void) => void }) {
    root.walkDecls("src", (decl) => {
      if (decl.value.includes("woff2")) decl.value = decl.value.replace(/,\s*url\([^)]*\.woff\)\s*format\(["']woff["']\)/g, "");
    });
  },
};

// Webamp (MIT) trae dentro la skin original de Winamp, que es de Nullsoft. Sonora siempre le pone la skin que
// importó el usuario, así que al compilar se vacían sus dibujos: cada imagen queda como un punto transparente y
// cada cursor como una dirección vacía (así se ve el cursor normal).
const PUNTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=";
const sinSkinDeNullsoft = {
  name: "sin-skin-de-nullsoft",
  enforce: "pre" as const,
  transform(code: string, id: string) {
    if (!/node_modules\/webamp\/.*\.m?js/.test(id)) return null;
    const out = code
      .replace(/data:image\/x-win-bitmap;base64,[A-Za-z0-9+/=]+/g, "data:,")
      .replace(/data:image\/(?!svg)[a-z-]+;base64,[A-Za-z0-9+/=]+/g, PUNTO);
    return out === code ? null : { code: out, map: null };
  },
};

// La página de las skins .wmz va entera dentro de un iframe aislado y sin red: se compila aparte a un solo texto.
// Allí no existe `localStorage`, así que el motor usa el almacén que le pone `src/wmz/page.ts`.
const paginaWmz: Plugin = {
  name: "pagina-wmz",
  resolveId: (id) => (id === "virtual:wmz-page" ? "\0wmz-page" : null),
  async load(id) {
    if (id !== "\0wmz-page") return null;
    const out = await build({
      entryPoints: ["src/wmz/page.ts"],
      bundle: true,
      write: false,
      metafile: true,
      format: "iife",
      minify: true,
      target: "es2022",
      define: { localStorage: "__wmzStore" },
    });
    for (const file of Object.keys(out.metafile.inputs)) this.addWatchFile(resolve(file));
    // El texto tal cual irá dentro de <script>, y su huella: la CSP de la página solo deja correr ese guion.
    const code = out.outputFiles[0]!.text.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
    const hash = `sha256-${createHash("sha256").update(code).digest("base64")}`;
    return `export default ${JSON.stringify(code)};\nexport const hash = ${JSON.stringify(hash)};`;
  },
};

export default defineConfig({
  plugins: [sinSkinDeNullsoft, paginaWmz],
  // Sin esto el servidor de desarrollo empaqueta Webamp por su cuenta y se salta el filtro de arriba.
  optimizeDeps: { exclude: ["webamp"] },
  // webamp-modern (skins .wal) saca de los nombres de sus clases qué elemento crear: al minificar hay que conservarlos.
  esbuild: { keepNames: true },
  clearScreen: false,
  css: { postcss: { plugins: [soloWoff2] } },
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
    // Sin mapas de código en la app que se publica: Tauri los metía dentro del programa (~1 MB) y nadie los usa.
    sourcemap: false,
    rollupOptions: {
      input: { main: "index.html", wal: "wal.html" },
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
