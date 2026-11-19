import { api } from "./invoke";

// Errores de la interfaz que nadie atrapó (una promesa rechazada sin catch, una excepción en un
// evento): se mandan al registro de Rust (`<datos>/logs/sonora.log`, botón en Configuración → Extras).
// Sin esto, un fallo en la PC de otra persona no dejaba ningún rastro. Está acotado: los repetidos se
// cuentan una vez y a las 40 líneas por sesión se calla, para no llenar el archivo ni frenar nada.

const MAX_REPORTS = 40;
let sent = 0;
const seen = new Set<string>();

function report(level: "error" | "warn", text: string) {
  try {
    if (sent >= MAX_REPORTS) return;
    const key = text.slice(0, 200);
    if (seen.has(key)) return;
    seen.add(key);
    sent++;
    void api.logFrontend(level, text).catch(() => {});
  } catch {
    /* el registro nunca puede romper la app */
  }
}

const describe = (v: unknown): string => {
  if (v instanceof Error) return `${v.name}: ${v.message}\n${(v.stack ?? "").split("\n").slice(0, 6).join("\n")}`;
  try {
    return typeof v === "string" ? v : JSON.stringify(v);
  } catch {
    return String(v);
  }
};

export function installErrorReporter() {
  window.addEventListener("error", (e) => {
    // Errores de carga de imágenes/recursos (portadas que faltan) llegan acá sin `error`: no son fallos del programa.
    if (!e.error && !e.message) return;
    report("error", `${e.message} (${e.filename ?? "?"}:${e.lineno ?? 0}:${e.colno ?? 0})\n${e.error instanceof Error ? (e.error.stack ?? "").split("\n").slice(0, 6).join("\n") : ""}`);
  });
  window.addEventListener("unhandledrejection", (e) => {
    report("warn", `promesa sin atrapar: ${describe(e.reason)}`);
  });
}
