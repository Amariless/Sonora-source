import type { TrackRow } from "./invoke";

// Movido acá desde track-table.ts (antes vivía ahí) para que store.ts
// también pueda usarlo (aleatorio inteligente, punto 127) sin crear un
// import circular — track-table.ts ya importa de lib/store.ts.

// Punto M-6: antes esto se guardaba por `t.id` — el id autoincremental de
// la base de datos, que cambia si la canción se borra y se vuelve a
// escanear (ej. "eliminar archivo" + rescan). Eso perdía el rating sin
// aviso. Ahora se guarda por ruta de archivo, que es estable. `getRating`
// migra sola la primera vez que lee una calificación vieja.
function ratingKey(t: TrackRow): string {
  return `sonora:rating:path:${t.path}`;
}

export function getRating(t: TrackRow): number {
  const byPath = localStorage.getItem(ratingKey(t));
  if (byPath !== null) return Number(byPath);
  const legacyKey = `sonora:rating:${t.id}`;
  const legacy = localStorage.getItem(legacyKey);
  if (legacy !== null) {
    localStorage.setItem(ratingKey(t), legacy);
    localStorage.removeItem(legacyKey);
    return Number(legacy);
  }
  // Punto 5 (ronda H, continuación): sin ningún rating puesto a mano
  // TODAVÍA dentro de Sonora, cae al que ya traía el archivo (otro
  // reproductor, ver embedded_rating en el escaneo) en vez de mostrar
  // vacío. En cuanto el usuario califica algo desde acá, esa calificación
  // manual pasa a mandar (arriba) y esta rama deja de consultarse para esa
  // canción.
  return t.embedded_rating ?? 0;
}

export function setRating(t: TrackRow, stars: number) {
  localStorage.setItem(ratingKey(t), String(stars));
  // Punto (pedido del usuario): estrellas de calificación en la barra de
  // reproducción inferior, además de la biblioteca — si se califica desde
  // un lado (tabla, atajo de teclado configurable "rate0".."rate5"), el
  // otro se entera y se repinta solo en vez de quedar desactualizado.
  window.dispatchEvent(new CustomEvent("sonora:rating-changed", { detail: t.path }));
}
