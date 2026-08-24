// Punto 1 (ronda I): salida bit-perfecta real (WASAPI modo exclusivo) — ver
// el comentario grande en src-tauri/src/audio/wasapi_exclusive.rs para el
// porqué y las limitaciones (nada de EQ/volumen/crossfade mientras está
// activo, solo aplica a archivos sin pérdida de 16/24 bit, y el dispositivo
// tiene que soportar el formato exacto o Sonora cae de vuelta al modo
// compartido de siempre para esa canción puntual).

const KEY = "sonora:bitPerfectEnabled";

export function getBitPerfectEnabled(): boolean {
  return localStorage.getItem(KEY) === "true";
}

export function setBitPerfectEnabled(enabled: boolean) {
  localStorage.setItem(KEY, String(enabled));
}
