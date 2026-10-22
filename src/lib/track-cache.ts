import { api, type TrackRow } from "./invoke";

// Bug real (reporte del usuario: "la app se sigue lageando cuando abro un
// 'ver por' o salto entre canciones muy rápido"): cada vista de
// library.ts que necesita la biblioteca ENTERA (las 4 vistas agrupadas
// "ver por", cada playlist normal, y las auto-playlists "favoritas"/"nunca
// escuchadas") pedía `list_tracks("", 100000, 0)` de cero cada vez que se
// montaba — un viaje de IPC completo (consulta SQL + serializar/
// deserializar CADA fila de la biblioteca entera) por cada apertura. Nada
// cambia entre, por ejemplo, pasar de "Artistas" a "Álbumes" dos clics
// seguidos — pero antes cada clic repetía el pedido completo igual.
//
// Esto cachea ese resultado en memoria (vive mientras la app esté
// abierta, no en localStorage) y lo reusa hasta que algo REAL cambia: fin
// de un escaneo (`scan-progress` con `done`) o una edición de metadata
// (`sonora:track-metadata-updated`) — los dos casos ya cubiertos por los
// listeners que cada vista de library.ts ya tenía para refrescarse sola.
let cachedTracks: TrackRow[] | null = null;
let inFlight: Promise<TrackRow[]> | null = null;

export async function getAllTracksCached(): Promise<TrackRow[]> {
  if (cachedTracks) return cachedTracks;
  // Dos vistas pueden pedir esto casi al mismo tiempo (ej. al cambiar
  // rápido entre "ver por" categorías) — sin este candado, cada una
  // dispararía su propio `list_tracks` completo en paralelo en vez de
  // compartir el mismo pedido en vuelo.
  if (inFlight) return inFlight;
  const request: Promise<TrackRow[]> = api
    .listTracks("", 100000, 0)
    .then((tracks) => {
      // Si mientras tanto se invalidó la cache (terminó un escaneo, se editó
      // una canción), esta respuesta ya es vieja: se devuelve pero no se
      // guarda como si fuera la actual.
      if (inFlight === request) {
        cachedTracks = tracks;
        inFlight = null;
      }
      return tracks;
    })
    .catch((err) => {
      // Bug real: sin este catch, un solo error de IPC (ej. el backend
      // tarda en levantar, o la consulta falla una vez) dejaba la promesa
      // RECHAZADA guardada en `inFlight` para siempre — como nunca se
      // limpiaba fuera del `.then()` de éxito, toda llamada futura a
      // getAllTracksCached() devolvía ese mismo error viejo sin volver a
      // intentar nada.
      if (inFlight === request) inFlight = null;
      throw err;
    });
  inFlight = request;
  return request;
}

// Punto (pedido del usuario): filtro de género adaptativo — el menú de
// filtros necesita "¿qué géneros existen de verdad en la biblioteca?"
// para armar su lista, pero abrir un menú no debería esperar a un viaje
// de IPC si la biblioteca ya está cacheada (caso común: el usuario ya
// está mirando una vista de biblioteca cuando abre el filtro). Devuelve
// `null` si todavía no hay nada cacheado — quien llame decide si le
// alcanza con eso o prefiere esperar a `getAllTracksCached()`.
export function getCachedTracksSync(): TrackRow[] | null {
  return cachedTracks;
}

export function invalidateAllTracksCache() {
  cachedTracks = null;
  inFlight = null;
}

// Se invalida sola, sin que cada vista de library.ts tenga que acordarse
// de hacerlo — cubre los dos casos reales en los que la biblioteca cambia
// de verdad: termina un escaneo (archivos nuevos/movidos/borrados), o se
// edita la metadata de una canción a mano (Editar canción).
void api.onScanProgress((p) => {
  if (p.scanned >= p.totalCandidates) invalidateAllTracksCache();
});
window.addEventListener("sonora:track-metadata-updated", () => invalidateAllTracksCache());
