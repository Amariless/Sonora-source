// Punto 108 (bloque de personalización): tamaño mínimo de archivo para
// considerarlo una canción real al escanear — pensado para dejar afuera
// jingles/efectos/notificaciones sueltas que a veces terminan en la misma
// carpeta que la música de verdad. 0 = sin filtro (todo entra, como antes).
const KEY = "sonora:minFileSizeKb";

export function getMinFileSizeKb(): number {
  return Number(localStorage.getItem(KEY) ?? "0");
}

export function setMinFileSizeKb(kb: number): void {
  localStorage.setItem(KEY, String(Math.max(0, kb)));
}
