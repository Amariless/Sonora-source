// Texto que viene de afuera (etiquetas de un archivo de audio, letras,
// nombres de playlist) nunca debe interpretarse como HTML: un título como
// `<img onerror=…>` ejecutaría código con acceso a todos los comandos de la
// app. Todo lo que se interpola en `innerHTML` pasa por acá.
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
