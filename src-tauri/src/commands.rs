//! Comandos invocables desde el frontend vía `invoke("...")`. Mantenemos el
//! estado compartido (conexión a la base de datos, handle de reproducción
//! activa, watchers) en `AppState`, gestionado por Tauri.

use crate::audio::decoder::DecodedSource;
use crate::audio::{device_manager, device_profiles, engine, eq, replaygain};
use crate::db;
use crate::{discord, scrobble};
use crate::library::{cut, waveform};
use crate::playlist;
use crate::themes;
use crate::unwrapped;
use chrono::Datelike;
use rusqlite::OptionalExtension;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};

pub struct AppState {
    pub db: Mutex<rusqlite::Connection>,
    pub playback: Mutex<Option<engine::PlaybackHandle>>,
    pub data_dir: PathBuf,
    /// Punto M-2: dos crossfades disparados muy seguido (saltar de canción
    /// dos veces rápido) hacían que sus hilos de fade pelearan por escribir
    /// el volumen de la MISMA pista (la "nueva" del primero es la "vieja"
    /// del segundo) al mismo tiempo. Cada llamada a crossfade_to incrementa
    /// esto y le pasa su propio número al hilo que arranca — si al
    /// despertar ese número ya no es el más nuevo, el hilo sabe que fue
    /// superado y deja de tocar volúmenes ajenos.
    pub crossfade_epoch: Arc<AtomicU64>,
    // Bug real (reporte del usuario: saltar de canción muy rápido congela
    // la app entera) — ver el comentario grande en `play_track`, más abajo.
    // Mismo mecanismo que `crossfade_epoch` de arriba: cada llamada a
    // `play_track` reclama un número nuevo; si para cuando termina de abrir
    // el dispositivo de audio (I/O real, no instantáneo) ya hay una llamada
    // MÁS nueva en camino, esta se descarta en vez de terminar sonando por
    // encima de la canción que el usuario ya eligió después.
    pub play_epoch: Arc<AtomicU64>,
    pub screensaver_block: crate::screensaver_block::ScreensaverBlock,
}

#[derive(Serialize)]
pub struct TrackRow {
    pub id: i64,
    pub path: String,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<i32>,
    pub genre: Option<String>,
    pub duration_secs: f64,
    pub sample_rate: Option<u32>,
    pub bit_depth: Option<u32>,
    pub bitrate_kbps: Option<u32>,
    pub cover_cache_path: Option<String>,
    pub play_count: i64,
    /// Fecha de modificación del archivo (unix timestamp) — una de las dos
    /// opciones configurables para el orden "por defecto" de la biblioteca
    /// (punto 7): cambia si el archivo se re-edita/re-guarda.
    pub file_mtime: i64,
    /// Fecha en la que la canción se agregó a la biblioteca por primera vez
    /// (unix timestamp) — a diferencia de `file_mtime`, esto NO cambia si
    /// el archivo se re-edita después (ver `date_added_at` en schema.sql,
    /// preservado a propósito en el UPSERT del escaneo).
    pub date_added_at: i64,
    /// Punto 4 (ronda C): expuesto para poder ofrecer "Artistas del álbum"
    /// como categoría más en "ver por" (Configuración) — ya se guardaba en
    /// la base desde el escaneo, pero nunca se seleccionaba hacia afuera.
    pub album_artist: Option<String>,
    /// Punto 8 (ronda D): expuesto para poder armar la auto-playlist
    /// "Redescubrimientos" (canciones que sí se escucharon mucho, pero hace
    /// rato que no) — ya se actualizaba en cada reproducción, solo faltaba
    /// seleccionarlo hacia afuera.
    pub last_played_at: Option<i64>,
    /// Punto 5 (ronda H, continuación): rating leído del archivo mismo (ver
    /// library/metadata.rs) — el frontend lo usa como valor de arranque
    /// cuando todavía no hay un rating puesto a mano DENTRO de Sonora
    /// (localStorage sigue siendo la fuente de verdad una vez que el
    /// usuario califica algo desde la app).
    pub embedded_rating: Option<u8>,
}

#[tauri::command]
pub async fn scan_library(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    roots: Vec<String>,
    force_full_reread: Option<bool>,
    min_file_size_kb: Option<u64>,
) -> Result<(), String> {
    let roots: Vec<PathBuf> = roots.into_iter().map(PathBuf::from).collect();
    let cover_cache = state.data_dir.join("cover_cache");
    let min_file_size_bytes = min_file_size_kb.unwrap_or(0) * 1024;
    // Lo que se escanea es lo que se vigila: así agregar o quitar carpetas no necesita nada aparte.
    crate::watcher::watch(&app, &roots);

    // Hallazgo de auditoría (crítico): antes se tomaba `state.db.lock()`
    // ACÁ, una sola vez, para todo el escaneo — cualquier otro comando que
    // necesitara la base (`list_tracks`, el que corre en cada tecleo de
    // búsqueda) quedaba bloqueado hasta que el escaneo entero terminara.
    // Ahora se le pasa el `Mutex` en sí a `scan_library`, que lo toma y
    // suelta por lotes chicos.
    db::scanner::scan_library(&state.db, &roots, &cover_cache, force_full_reread.unwrap_or(false), min_file_size_bytes, |progress| {
        let _ = app.emit(
            "scan-progress",
            serde_json::json!({
                "scanned": progress.scanned,
                "addedOrUpdated": progress.added_or_updated,
                "removed": progress.removed,
                "totalCandidates": progress.total_candidates,
            }),
        );
    })
    .map_err(|e| e.to_string())
}

/// Filtro de la búsqueda (`?1` = lo escrito, pasado por `db::fold`; ver `sonora_match` en db/mod.rs).
pub(crate) const SEARCH_FILTER: &str = "sonora_match(?1, title, artist, album)";

#[tauri::command(async)]
pub fn list_tracks(
    state: State<'_, AppState>,
    search: Option<String>,
    limit: i64,
    offset: i64,
    default_sort: Option<String>,
) -> Result<Vec<TrackRow>, String> {
    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
    let query = crate::db::fold(&search.unwrap_or_default());

    // Punto 7: qué campo/dirección usa la biblioteca cuando no hay ningún
    // filtro de columna activo — el frontend ya reordena la página que le
    // llega según esto mismo, pero el ORDER BY de acá importa igual: es lo
    // que decide CUÁLES filas entran cuando hay más que `limit`/`offset` de
    // por medio (si no coincidiera, una biblioteca grande vería una tanda
    // de canciones distinta a la que el orden elegido debería mostrar).
    let order_by = match default_sort.as_deref() {
        Some("added_asc") => "date_added_at ASC",
        Some("added_desc") => "date_added_at DESC",
        Some("mtime_asc") => "file_mtime ASC",
        _ => "file_mtime DESC",
    };

    let mut stmt = conn
        .prepare(&format!(
            "SELECT id, path, title, artist, album, year, genre, duration_secs,
                    sample_rate, bit_depth, bitrate_kbps, cover_cache_path, play_count, file_mtime, date_added_at,
                    album_artist, last_played_at, embedded_rating
             FROM tracks
             WHERE {SEARCH_FILTER}
             ORDER BY {order_by}
             LIMIT ?2 OFFSET ?3"
        ))
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(rusqlite::params![query, limit, offset], |row| {
            Ok(TrackRow {
                id: row.get(0)?,
                path: row.get(1)?,
                title: row.get(2)?,
                artist: row.get(3)?,
                album: row.get(4)?,
                year: row.get(5)?,
                genre: row.get(6)?,
                duration_secs: row.get(7)?,
                sample_rate: row.get(8)?,
                bit_depth: row.get(9)?,
                bitrate_kbps: row.get(10)?,
                cover_cache_path: row.get(11)?,
                play_count: row.get(12)?,
                file_mtime: row.get(13)?,
                date_added_at: row.get(14)?,
                album_artist: row.get(15)?,
                last_played_at: row.get(16)?,
                embedded_rating: row.get(17)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Trae una sola fila actualizada por ruta — se usa después de reescanear
/// para refrescar la canción actual en pantalla si sus tags cambiaron
/// mientras sonaba, sin tener que releer toda la lista.
#[tauri::command(async)]
pub fn get_track_by_path(state: State<'_, AppState>, path: String) -> Result<Option<TrackRow>, String> {
    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
    let mut stmt = conn
        .prepare(
            "SELECT id, path, title, artist, album, year, genre, duration_secs,
                    sample_rate, bit_depth, bitrate_kbps, cover_cache_path, play_count, file_mtime, date_added_at,
                    album_artist, last_played_at, embedded_rating
             FROM tracks
             WHERE path = ?1",
        )
        .map_err(|e| e.to_string())?;

    stmt.query_row(rusqlite::params![path], |row| {
        Ok(TrackRow {
            id: row.get(0)?,
            path: row.get(1)?,
            title: row.get(2)?,
            artist: row.get(3)?,
            album: row.get(4)?,
            year: row.get(5)?,
            genre: row.get(6)?,
            duration_secs: row.get(7)?,
            sample_rate: row.get(8)?,
            bit_depth: row.get(9)?,
            bitrate_kbps: row.get(10)?,
            cover_cache_path: row.get(11)?,
            play_count: row.get(12)?,
            file_mtime: row.get(13)?,
            date_added_at: row.get(14)?,
            album_artist: row.get(15)?,
            last_played_at: row.get(16)?,
                embedded_rating: row.get(17)?,
        })
    })
    .optional()
    .map_err(|e| e.to_string())
}

/// Top de canciones más escuchadas — base para auto-playlists inteligentes
/// y un futuro "Sonora Unwrapped" (punto 26).
#[tauri::command(async)]
pub fn get_top_tracks(state: State<'_, AppState>, limit: i64) -> Result<Vec<TrackRow>, String> {
    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
    let mut stmt = conn
        .prepare(
            "SELECT id, path, title, artist, album, year, genre, duration_secs,
                    sample_rate, bit_depth, bitrate_kbps, cover_cache_path, play_count, file_mtime, date_added_at,
                    album_artist, last_played_at, embedded_rating
             FROM tracks
             WHERE play_count > 0
             ORDER BY play_count DESC
             LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(rusqlite::params![limit], |row| {
            Ok(TrackRow {
                id: row.get(0)?,
                path: row.get(1)?,
                title: row.get(2)?,
                artist: row.get(3)?,
                album: row.get(4)?,
                year: row.get(5)?,
                genre: row.get(6)?,
                duration_secs: row.get(7)?,
                sample_rate: row.get(8)?,
                bit_depth: row.get(9)?,
                bitrate_kbps: row.get(10)?,
                cover_cache_path: row.get(11)?,
                play_count: row.get(12)?,
                file_mtime: row.get(13)?,
                date_added_at: row.get(14)?,
                album_artist: row.get(15)?,
                last_played_at: row.get(16)?,
                embedded_rating: row.get(17)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Auto-playlist "Redescubrimientos": canciones que de verdad gustaron
/// (play_count alto) pero hace tiempo que no suenan — candidatas a
/// revisitar en vez de quedar enterradas en el resto de la biblioteca.
#[tauri::command(async)]
pub fn get_forgotten_favorites(state: State<'_, AppState>, limit: i64) -> Result<Vec<TrackRow>, String> {
    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
    let mut stmt = conn
        .prepare(
            "SELECT id, path, title, artist, album, year, genre, duration_secs,
                    sample_rate, bit_depth, bitrate_kbps, cover_cache_path, play_count, file_mtime, date_added_at,
                    album_artist, last_played_at, embedded_rating
             FROM tracks
             WHERE play_count >= 2 AND last_played_at IS NOT NULL
             ORDER BY last_played_at ASC
             LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map(rusqlite::params![limit], |row| {
            Ok(TrackRow {
                id: row.get(0)?,
                path: row.get(1)?,
                title: row.get(2)?,
                artist: row.get(3)?,
                album: row.get(4)?,
                year: row.get(5)?,
                genre: row.get(6)?,
                duration_secs: row.get(7)?,
                sample_rate: row.get(8)?,
                bit_depth: row.get(9)?,
                bitrate_kbps: row.get(10)?,
                cover_cache_path: row.get(11)?,
                play_count: row.get(12)?,
                file_mtime: row.get(13)?,
                date_added_at: row.get(14)?,
                album_artist: row.get(15)?,
                last_played_at: row.get(16)?,
                embedded_rating: row.get(17)?,
            })
        })
        .map_err(|e| e.to_string())?;

    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct UnwrappedYear {
    pub year: i32,
    pub plays: i64,
}

/// Años con reproducciones registradas en `play_history`, más el año en curso
/// (aunque todavía no tenga ninguna), del más reciente al más viejo. Los años se
/// cuentan en la hora local del usuario.
#[tauri::command(async)]
pub fn get_unwrapped_years(state: State<'_, AppState>) -> Result<Vec<UnwrappedYear>, String> {
    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
    let mut stmt = conn
        .prepare(
            "SELECT CAST(strftime('%Y', played_at, 'unixepoch', 'localtime') AS INTEGER) AS y, COUNT(*)
             FROM play_history GROUP BY y ORDER BY y DESC",
        )
        .map_err(|e| e.to_string())?;
    let mut years: Vec<UnwrappedYear> = stmt
        .query_map([], |r| Ok(UnwrappedYear { year: r.get(0)?, plays: r.get(1)? }))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let current_year = chrono::Local::now().year();
    if !years.iter().any(|y| y.year == current_year) {
        years.insert(0, UnwrappedYear { year: current_year, plays: 0 });
        years.sort_by(|a, b| b.year.cmp(&a.year));
    }
    Ok(years)
}

/// La canción más escuchada de algo (un artista, un género…), para poder ponerla a sonar desde el resumen.
#[derive(Serialize)]
pub struct UnwrappedArtist {
    pub name: String,
    pub plays: i64,
    pub listening_secs: f64,
    pub cover_cache_path: Option<String>,
    pub top_track: Option<TrackRow>,
}

#[derive(Serialize)]
pub struct UnwrappedAlbum {
    pub album: String,
    pub artist: Option<String>,
    pub plays: i64,
    pub cover_cache_path: Option<String>,
    pub top_track: Option<TrackRow>,
}

#[derive(Serialize)]
pub struct UnwrappedGenre {
    pub name: String,
    pub plays: i64,
    pub top_track: Option<TrackRow>,
}

#[derive(Serialize)]
pub struct UnwrappedPick {
    pub track: TrackRow,
    pub plays: i64,
}

#[derive(Serialize)]
pub struct UnwrappedMoment {
    pub track: TrackRow,
    pub played_at: i64,
}

#[derive(Serialize)]
pub struct UnwrappedBinge {
    pub track: TrackRow,
    pub date: String,
    pub plays: i64,
}

#[derive(Serialize)]
pub struct UnwrappedReport {
    /// `None` = todo lo registrado con fecha.
    pub year: Option<i32>,
    pub total_plays: i64,
    pub total_listening_secs: f64,
    pub distinct_tracks: i64,
    pub distinct_artists: i64,
    pub total_tracks: i64,
    /// En `play_count` va cuántas veces sonó DENTRO del período.
    pub top_tracks: Vec<TrackRow>,
    pub top_artists: Vec<UnwrappedArtist>,
    pub top_albums: Vec<UnwrappedAlbum>,
    pub top_genres: Vec<UnwrappedGenre>,
    /// (década, reproducciones), de la más vieja a la más nueva.
    pub decades: Vec<(i64, i64)>,
    /// Por década (en el mismo orden): su canción más escuchada.
    pub decade_tracks: Vec<Option<UnwrappedPick>>,
    /// Madrugada, mañana, tarde, noche: su canción más escuchada (con `plays` = veces).
    pub daypart_tracks: Vec<Option<UnwrappedPick>>,
    pub daypart_plays: Vec<i64>,
    /// Enero…diciembre: su canción más escuchada.
    pub month_tracks: Vec<Option<UnwrappedPick>>,
    pub session_count: i64,
    pub longest_session: Option<unwrapped::Session>,
    pub avg_session_secs: f64,
    pub plays_by_hour: Vec<i64>,
    pub plays_by_weekday: Vec<i64>,
    pub plays_by_month: Vec<i64>,
    pub active_days: i64,
    pub busiest_day: Option<unwrapped::DayCount>,
    pub longest_streak_days: i64,
    pub streak_start: Option<String>,
    pub streak_end: Option<String>,
    pub binge: Option<UnwrappedBinge>,
    pub first_play: Option<UnwrappedMoment>,
    pub last_play: Option<UnwrappedMoment>,
    /// Artistas que sonaron por primera vez en el período (`None` si no hay
    /// historial anterior con el que comparar, p. ej. el primer año de uso).
    pub new_artists: Option<i64>,
    pub member_since: Option<i64>,
}

const TRACK_ROW_SELECT: &str = "SELECT id, path, title, artist, album, year, genre, duration_secs,
        sample_rate, bit_depth, bitrate_kbps, cover_cache_path, play_count, file_mtime, date_added_at,
        album_artist, last_played_at, embedded_rating
 FROM tracks WHERE id = ?1";

/// Medianoche local del 1 de enero de `year`, como instante unix.
fn local_new_year(year: i32) -> Option<i64> {
    use chrono::TimeZone;
    chrono::Local.with_ymd_and_hms(year, 1, 1, 0, 0, 0).earliest().map(|d| d.timestamp())
}

/// Resumen de escucha para "Sonora Unwrapped" (pantalla completa). Todo sale de
/// `play_history` (una fila por reproducción, con fecha): con `year` puesto se
/// recorta a ese año calendario local; con `None`, todo lo registrado. Un
/// período sin reproducciones devuelve ceros (la interfaz lo muestra vacío).
#[tauri::command(async)]
pub fn get_unwrapped_report(state: State<'_, AppState>, year: Option<i32>) -> Result<UnwrappedReport, String> {
    use chrono::TimeZone;
    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
    let (start, end) = match year {
        Some(y) => (
            local_new_year(y).ok_or("año fuera de rango")?,
            local_new_year(y + 1).ok_or("año fuera de rango")?,
        ),
        None => (0, i64::MAX),
    };

    let mut stmt = conn
        .prepare(
            "SELECT ph.played_at, t.id, t.artist, t.album, t.album_artist, t.genre, t.duration_secs, t.cover_cache_path, t.year
             FROM play_history ph JOIN tracks t ON t.path = ph.track_path
             WHERE ph.played_at >= ?1 AND ph.played_at < ?2",
        )
        .map_err(|e| e.to_string())?;
    let plays = stmt
        .query_map(rusqlite::params![start, end], |r| {
            Ok(unwrapped::PlayRow {
                played_at: r.get(0)?,
                track_id: r.get(1)?,
                artist: r.get(2)?,
                album: r.get(3)?,
                album_artist: r.get(4)?,
                genre: r.get(5)?,
                duration_secs: r.get::<_, Option<f64>>(6)?.unwrap_or(0.0),
                cover: r.get(7)?,
                year: r.get(8)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let local = |ts: i64| {
        chrono::Local
            .timestamp_opt(ts, 0)
            .single()
            .map(|d| d.naive_local())
            .unwrap_or_default()
    };
    let agg = unwrapped::aggregate(&plays, &local);

    let fetch_track = |id: i64, plays: Option<i64>| -> Option<TrackRow> {
        let mut row = conn.query_row(TRACK_ROW_SELECT, [id], track_row_from_full_row).ok()?;
        if let Some(p) = plays {
            row.play_count = p;
        }
        Some(row)
    };
    let top_tracks = agg.top_tracks.iter().filter_map(|(id, n)| fetch_track(*id, Some(*n))).collect();
    let moment = |m: Option<(i64, i64)>| {
        m.and_then(|(id, at)| fetch_track(id, None).map(|track| UnwrappedMoment { track, played_at: at }))
    };
    let binge = agg.binge.as_ref().and_then(|b| {
        fetch_track(b.track_id, Some(b.plays)).map(|track| UnwrappedBinge { track, date: b.date.clone(), plays: b.plays })
    });

    let pick = |p: Option<(i64, i64)>| p.and_then(|(id, n)| fetch_track(id, Some(n)).map(|track| UnwrappedPick { track, plays: n }));
    let top_artists = agg
        .top_artists
        .iter()
        .map(|a| UnwrappedArtist {
            name: a.name.clone(),
            plays: a.plays,
            listening_secs: a.listening_secs,
            cover_cache_path: a.cover_cache_path.clone(),
            top_track: a.top_track_id.and_then(|id| fetch_track(id, None)),
        })
        .collect();
    let top_albums = agg
        .top_albums
        .iter()
        .map(|a| UnwrappedAlbum {
            album: a.album.clone(),
            artist: a.artist.clone(),
            plays: a.plays,
            cover_cache_path: a.cover_cache_path.clone(),
            top_track: a.top_track_id.and_then(|id| fetch_track(id, None)),
        })
        .collect();
    let top_genres = agg
        .top_genres
        .iter()
        .map(|g| UnwrappedGenre { name: g.name.clone(), plays: g.plays, top_track: g.top_track_id.and_then(|id| fetch_track(id, None)) })
        .collect();
    let decade_tracks = agg.decade_tracks.iter().map(|p| pick(*p)).collect();
    let daypart_tracks = agg.daypart_tracks.iter().map(|p| pick(*p)).collect();
    let month_tracks = agg.month_tracks.iter().map(|p| pick(*p)).collect();

    // Artistas nuevos: solo tiene sentido si ya había historial antes del período.
    let new_artists = if year.is_some() {
        let mut prior_stmt = conn
            .prepare(
                "SELECT DISTINCT TRIM(t.artist) FROM play_history ph JOIN tracks t ON t.path = ph.track_path
                 WHERE ph.played_at < ?1 AND t.artist IS NOT NULL AND TRIM(t.artist) != ''",
            )
            .map_err(|e| e.to_string())?;
        let prior: std::collections::HashSet<String> = prior_stmt
            .query_map([start], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .map(|r| r.map(|n| n.to_lowercase()))
            .collect::<Result<_, _>>()
            .map_err(|e| e.to_string())?;
        if prior.is_empty() {
            None
        } else {
            Some(agg.artist_names.iter().filter(|a| !prior.contains(*a)).count() as i64)
        }
    } else {
        None
    };

    let total_tracks: i64 = conn
        .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let member_since: Option<i64> = conn
        .query_row("SELECT MIN(date_added_at) FROM tracks", [], |r| r.get(0))
        .ok();

    Ok(UnwrappedReport {
        year,
        total_plays: agg.total_plays,
        total_listening_secs: agg.total_listening_secs,
        distinct_tracks: agg.distinct_tracks,
        distinct_artists: agg.distinct_artists,
        total_tracks,
        top_tracks,
        top_artists,
        top_albums,
        top_genres,
        decades: agg.decades,
        decade_tracks,
        daypart_tracks,
        daypart_plays: agg.daypart_plays.to_vec(),
        month_tracks,
        session_count: agg.session_count,
        longest_session: agg.longest_session,
        avg_session_secs: agg.avg_session_secs,
        plays_by_hour: agg.plays_by_hour.to_vec(),
        plays_by_weekday: agg.plays_by_weekday.to_vec(),
        plays_by_month: agg.plays_by_month.to_vec(),
        active_days: agg.active_days,
        busiest_day: agg.busiest_day,
        longest_streak_days: agg.longest_streak_days,
        streak_start: agg.streak_start,
        streak_end: agg.streak_end,
        binge,
        first_play: moment(agg.first_play),
        last_play: moment(agg.last_play),
        new_artists,
        member_since,
    })
}

fn track_row_from_full_row(row: &rusqlite::Row) -> rusqlite::Result<TrackRow> {
    Ok(TrackRow {
        id: row.get(0)?,
        path: row.get(1)?,
        title: row.get(2)?,
        artist: row.get(3)?,
        album: row.get(4)?,
        year: row.get(5)?,
        genre: row.get(6)?,
        duration_secs: row.get(7)?,
        sample_rate: row.get(8)?,
        bit_depth: row.get(9)?,
        bitrate_kbps: row.get(10)?,
        cover_cache_path: row.get(11)?,
        play_count: row.get(12)?,
        file_mtime: row.get(13)?,
        date_added_at: row.get(14)?,
        album_artist: row.get(15)?,
        last_played_at: row.get(16)?,
                embedded_rating: row.get(17)?,
    })
}

// Bug real (reporte del usuario: "si salto demasiado rápido entre
// canciones la app se congela completamente"): esto antes mantenía
// `state.playback` bloqueado DURANTE TODA la apertura del dispositivo de
// audio nuevo (`engine::play_file_on_device`) — una operación de I/O real
// (abrir ALSA/PipeWire, no instantáneo; y si el driver todavía está
// liberando el stream anterior, puede tardar de verdad — el timeout
// interno de esa función llega a esperar hasta 10s antes de rendirse).
// Como TODOS los demás comandos de reproducción (pausa, volumen, posición
// — que el frontend sondea todo el tiempo para la barra) necesitan ese
// mismo mutex, cada "siguiente" disparado mientras el anterior seguía
// abriendo su dispositivo quedaba haciendo fila detrás — con la UI ENTERA
// trabada mientras tanto (no solo el botón de saltar), y con saltos
// seguidos esa fila de esperas de hasta 10s cada una se sentía como un
// congelamiento total.
//
// Arreglo, en dos partes:
//  1) El mutex ya NO se mantiene tomado durante la apertura del
//     dispositivo — se toma un instante para sacar/parar el handle viejo,
//     se suelta, se abre el nuevo sin él tomado (mismo patrón que ya usaba
//     `crossfade_to`, más abajo en este archivo), y se vuelve a tomar un
//     instante al final para guardar el nuevo handle (parando lo que haya
//     ahí en ese momento, por si otra llamada terminó de guardar algo
//     mientras tanto — así nunca queda un stream viejo sonando de más sin
//     que nadie lo pare).
//  2) Como ahora dos llamadas a `play_track` SÍ pueden estar abriendo un
//     dispositivo en paralelo de verdad (antes el mutex las serializaba
//     sin querer), hace falta `play_epoch` para que la más vieja no le
//     gane a la más nueva si termina de abrir después: cada llamada
//     reclama un número: si al terminar de abrir ya no es el más nuevo (el
//     usuario siguió saltando mientras tanto), se para de una sin llegar a
//     guardarse ni sonar un instante.
#[tauri::command(async)]
pub fn play_track(
    state: State<'_, AppState>,
    path: String,
    volume: f32,
    output_device: Option<String>,
    bit_perfect: bool,
    start_paused: bool,
    replay_gain: Option<String>,
) -> Result<(), String> {
    let my_epoch = state.play_epoch.fetch_add(1, Ordering::SeqCst) + 1;
    // Corta cualquier fundido a medias: si no, la canción que se estaba yendo seguía sonando encima.
    state.crossfade_epoch.fetch_add(1, Ordering::SeqCst);

    if let Some(old) = state.playback.lock().unwrap_or_else(|e| e.into_inner()).take() {
        old.stop();
    }
    let options = engine::PlayOptions {
        volume,
        output_device,
        bit_perfect,
        start_paused,
        gain: replaygain::gain_for(Path::new(&path), replay_gain.as_deref()),
        ..Default::default()
    };
    let handle = engine::play_file_on_device(PathBuf::from(path.clone()), options).map_err(|e| e.to_string())?;

    if state.play_epoch.load(Ordering::SeqCst) != my_epoch {
        // Una llamada más nueva ya arrancó mientras esto abría el
        // dispositivo — este handle quedaría sonando por encima (o en vez)
        // de la canción que el usuario ya eligió después. Se para de una,
        // sin guardarlo ni contar estadística de reproducción para esto.
        handle.stop();
        return Ok(());
    }

    if let Some(prev) = state.playback.lock().unwrap_or_else(|e| e.into_inner()).replace(handle) {
        prev.stop();
    }

    // Cargada en pausa (sesión restaurada, vuelta de un editor) todavía no se escuchó.
    if !start_paused {
        record_play_stats(&state, &path);
    }
    Ok(())
}

/// Estadísticas para auto-playlists inteligentes / "Unwrapped" (punto 26).
fn record_play_stats(state: &State<'_, AppState>, path: &str) {
    if let Ok(conn) = state.db.lock() {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let _ = conn.execute(
            "UPDATE tracks SET play_count = play_count + 1, last_played_at = ?1 WHERE path = ?2",
            rusqlite::params![now, path],
        );
        // Punto (ronda H): además del contador acumulado de arriba, una fila
        // en play_history con FECHA real — es lo que le permite a "Sonora
        // Unwrapped" armar un resumen POR AÑO (reinicio anual + archivo de
        // períodos pasados) en vez de solo un total de toda la vida.
        let _ = conn.execute(
            "INSERT INTO play_history (track_path, played_at) VALUES (?1, ?2)",
            rusqlite::params![path, now],
        );
    }
}

/// Deja la canción siguiente abierta para pegarla a la que suena, sin silencio entre las dos. Devuelve
/// cuántos cambios encadenados llevaba la salida al dejarla en espera (la interfaz sabe que empezó cuando
/// ese número sube), o `null` si no se puede (otro formato de audio, salida bit-perfecta o ya es tarde):
/// en ese caso se hace el cambio normal al terminar.
#[tauri::command(async)]
pub fn queue_next(state: State<'_, AppState>, path: String, replay_gain: Option<String>) -> Result<Option<u64>, String> {
    let file = PathBuf::from(&path);
    match state.playback.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        Some(handle) if handle.is_queued(&file) => return Ok(Some(handle.transitions())),
        Some(handle) if !handle.bit_perfect_active => {}
        _ => return Ok(None),
    }
    // Abrir y leer etiquetas va sin el candado tomado.
    let source = DecodedSource::open(&file).map_err(|e| e.to_string())?;
    let gain = replaygain::gain_for(&file, replay_gain.as_deref());
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    Ok(playback.as_ref().and_then(|handle| {
        let count = handle.transitions();
        handle.queue_next(file, source, gain).then_some(count)
    }))
}

#[tauri::command]
pub fn clear_next(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(handle) = state.playback.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        handle.clear_next();
    }
    Ok(())
}

/// Cuántas canciones encadenadas ya empezaron a oírse en la salida actual.
#[tauri::command]
pub fn get_track_transitions(state: State<'_, AppState>) -> Result<u64, String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    Ok(playback.as_ref().map(|h| h.transitions()).unwrap_or(0))
}

/// La reproducción encadenada no pasa por `play_track`: la interfaz la anota aquí cuando empieza.
#[tauri::command(async)]
pub fn record_play(state: State<'_, AppState>, path: String) -> Result<(), String> {
    record_play_stats(&state, &path);
    Ok(())
}

/// Aplica ReplayGain a lo que ya está sonando (al cambiar el ajuste).
#[tauri::command(async)]
pub fn set_replay_gain(state: State<'_, AppState>, path: String, mode: String) -> Result<(), String> {
    let gain = replaygain::gain_for(Path::new(&path), Some(&mode));
    if let Some(handle) = state.playback.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        handle.set_gain(gain);
    }
    Ok(())
}

/// Punto 1 (ronda I): estado REAL del modo bit-perfecto para la canción que
/// suena ahora — puede ser `false` aunque el usuario lo tenga prendido en
/// Configuración, si el archivo no calificaba (no es lossless de 16/24 bit)
/// o el dispositivo no soportó el formato exacto (ver
/// `PlaybackHandle::bit_perfect_active` en engine.rs).
#[tauri::command]
pub fn is_bit_perfect_active(state: State<'_, AppState>) -> Result<bool, String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    Ok(playback.as_ref().map(|h| h.bit_perfect_active).unwrap_or(false))
}

/// Punto 55: reabre el stream de salida (que ya quedó atado para siempre
/// al dispositivo que estaba activo cuando arrancó) sin contar esto como
/// una reproducción nueva — se usa cuando el dispositivo de salida por
/// defecto del sistema cambia a mitad de una canción (auriculares
/// conectados/desconectados) y el frontend decide "seguir" reproduciendo
/// en el nuevo default en vez de quedarse pegado al viejo.
#[tauri::command(async)]
pub fn reopen_output_stream(
    state: State<'_, AppState>,
    path: String,
    volume: f32,
    output_device: Option<String>,
    bit_perfect: bool,
    replay_gain: Option<String>,
) -> Result<(), String> {
    // Se abre PRIMERO el nuevo y solo si funciona se suelta el viejo: un Bluetooth recién conectado puede
    // tardar en estar listo, y así mientras tanto no se pierde lo que suena. El candado no se mantiene tomado
    // durante la apertura (puede tardar segundos). Nace en pausa: la interfaz primero lo lleva a la posición
    // y después lo suelta, para que no se oiga un instante del principio de la canción.
    let epoch = state.play_epoch.load(Ordering::SeqCst);
    let options = engine::PlayOptions {
        volume,
        output_device,
        bit_perfect,
        start_paused: true,
        gain: replaygain::gain_for(Path::new(&path), replay_gain.as_deref()),
        ..Default::default()
    };
    let handle = engine::play_file_on_device(PathBuf::from(path), options).map_err(|e| e.to_string())?;
    if state.play_epoch.load(Ordering::SeqCst) != epoch {
        // Mientras tanto se cambió de canción: esta apertura ya no sirve.
        handle.stop();
        return Ok(());
    }
    if let Some(prev) = state.playback.lock().unwrap_or_else(|e| e.into_inner()).replace(handle) {
        prev.stop();
    }
    Ok(())
}

/// Punto 10: onda de la canción para la barra de reproducción (en vez de
/// la línea clásica). Decodifica el archivo completo — es una operación
/// bloqueante de uno o dos segundos en canciones largas, pero corre en el
/// hilo de comandos de Tauri, no en el de UI.
///
/// `num_peaks` es opcional (default 200, el de siempre) — el sincronizador
/// de letra (pedido del usuario: "aumentar el detalle de las cajas de cada
/// sección de la onda") pide una resolución bastante más alta, para que
/// hacer zoom ahí adentro revele detalle real en vez de estirar los mismos
/// 200 valores más grandes.
#[tauri::command(async)]
pub fn get_waveform_peaks(path: String, num_peaks: Option<usize>) -> Result<waveform::WaveformData, String> {
    waveform::extract_peaks(&PathBuf::from(path), num_peaks.unwrap_or(200)).map_err(|e| e.to_string())
}

/// Configuración vive en su propia ventana, y NO se crea al abrir la app: un
/// segundo WebView entero cuesta ~90 MB de memoria y nadie lo usa en la mayoría
/// de las sesiones. Se crea la primera vez que hace falta (`open_settings_window`)
/// o antes, a pedido de la interfaz (`prepare_settings_window`, para cuando se
/// sabe que el usuario la va a abrir pronto, como en el diálogo de bienvenida).
///
/// Dos cuidados:
///  - Crearla desde un comando SÍNCRONO puede colgar la app entera (el hilo
///    principal espera la respuesta del comando mientras el comando espera al hilo
///    principal), por eso los comandos son `async`.
///  - Que existan la ventana y su página son dos cosas distintas: mostrarla antes
///    de que la página termine de cargar dejaría un recuadro en blanco. La página
///    avisa con `settings_window_ready` y `open_settings_window` espera ese aviso
///    (con tope). Si se pide abrirla mientras todavía se está creando, la espera;
///    nunca se crean dos, porque la creación va detrás de un candado.
static SETTINGS_CREATE_LOCK: std::sync::OnceLock<tauri::async_runtime::Mutex<()>> = std::sync::OnceLock::new();
static SETTINGS_PAGE_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

async fn ensure_settings_window(app: &tauri::AppHandle) -> Result<tauri::WebviewWindow, String> {
    let lock = SETTINGS_CREATE_LOCK.get_or_init(|| tauri::async_runtime::Mutex::new(()));
    let _guard = lock.lock().await;
    if let Some(window) = app.get_webview_window("settings") {
        return Ok(window);
    }
    SETTINGS_PAGE_READY.store(false, Ordering::SeqCst);
    let room = app.get_webview_window("main").and_then(|main| available_logical(&main));
    let (width, height) = room.map_or(SETTINGS_SIZE, |r| fit_size(SETTINGS_SIZE, r));
    let (min_width, min_height) = room.map_or(SETTINGS_MIN, |r| fit_size(SETTINGS_MIN, r));
    let window = tauri::WebviewWindowBuilder::new(app, "settings", tauri::WebviewUrl::App("index.html?view=settings".into()))
        .title("Configuración de Sonora")
        .inner_size(width, height)
        .min_inner_size(min_width, min_height)
        .center()
        .visible(false)
        .decorations(false)
        .skip_taskbar(true)
        // Transparente y sin la sombra del sistema, igual que la ventana principal: así las esquinas
        // redondeadas las dibuja la propia página (y en Windows desaparece el marco grueso de los lados).
        .transparent(crate::COMPOSITED.get().copied().unwrap_or(true))
        .shadow(false);
    #[cfg(windows)]
    let window = match webview2_args() {
        Some(args) => window.additional_browser_args(&args),
        None => window,
    };
    #[cfg(windows)]
    let window = match no_webrtc_script() {
        Some(script) => window.initialization_script_for_all_frames(script),
        None => window,
    };
    let window = window
        .build()
        .map_err(|e| e.to_string())?;
    cut_webview_network(&window);
    reload_when_renderer_dies(&window);
    // Cerrarla con la X la oculta nomás (se reabre al instante, sin reconstruirla).
    let window_for_close = window.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = window_for_close.hide();
        }
    });
    Ok(window)
}

/// Crea la ventana de Configuración oculta, sin mostrarla ni esperar a que cargue.
#[tauri::command]
pub async fn prepare_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    ensure_settings_window(&app).await.map(|_| ())
}

/// La página de Configuración ya cargó (la llama ella misma al terminar de armarse).
#[tauri::command]
pub fn settings_window_ready() {
    SETTINGS_PAGE_READY.store(true, Ordering::SeqCst);
}

/// Muestra Configuración (creándola si hace falta) y le da foco.
#[tauri::command]
pub async fn open_settings_window(app: tauri::AppHandle, section: Option<String>) -> Result<(), String> {
    let window = ensure_settings_window(&app).await?;
    // Espera a que la página esté lista (máx. 8 s; si no avisa, se muestra igual).
    for _ in 0..400 {
        if SETTINGS_PAGE_READY.load(Ordering::SeqCst) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    // Si ya estaba abierta pero perdida detrás de la ventana principal (o
    // minimizada), un clic de nuevo en "Configuración" debe traerla al frente —
    // antes solo se pedía el foco, que en Windows no alcanza si está minimizada.
    let _ = window.unminimize();
    // Puede haberse quedado con el tamaño de un monitor más grande.
    refit_window(&window, SETTINGS_MIN);
    window.show().map_err(|e| e.to_string())?;
    let _ = window.emit("settings-shown", ());
    // Abrir directo en una parte de Configuración (p. ej. "player-bar").
    if let Some(section) = section {
        let _ = window.emit("settings-goto", section);
    }
    window.set_focus().map_err(|e| e.to_string())
}

/// Recién mostrada, la página de Configuración pide quedar al frente (encima del modo cine a pantalla completa,
/// por ejemplo) y, si el pin está puesto, quedarse ahí.
#[tauri::command(async)]
pub fn settings_window_shown(app: tauri::AppHandle, pinned: bool) -> Result<bool, String> {
    let window = app.get_webview_window("settings").ok_or("Configuración no está abierta")?;
    Ok(crate::window_place::place_settings(&window, pinned, true))
}

/// Desde Configuración: trae la ventana principal al frente y le pide abrir el
/// Unwrapped a pantalla completa (la experiencia vive en la ventana principal,
/// no en la de Configuración); después esconde Configuración.
#[tauri::command]
pub fn open_unwrapped(app: tauri::AppHandle, year: Option<i32>) -> Result<(), String> {
    crate::tray::show_main_window(&app);
    app.emit_to("main", "open-unwrapped", year).map_err(|e| e.to_string())?;
    if let Some(settings) = app.get_webview_window("settings") {
        let _ = settings.hide();
    }
    Ok(())
}

/// Desde Configuración: el modo consola también vive en la ventana principal.
#[tauri::command]
pub fn open_console(app: tauri::AppHandle, tune: bool) -> Result<(), String> {
    crate::tray::show_main_window(&app);
    app.emit_to("main", "open-console", tune).map_err(|e| e.to_string())?;
    if let Some(settings) = app.get_webview_window("settings") {
        let _ = settings.hide();
    }
    Ok(())
}

/// Para quien no puede esperar (el menú de la bandeja corre en el hilo principal).
pub fn open_settings_window_detached(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(e) = open_settings_window(app, None).await {
            eprintln!("[sonora] No se pudo abrir Configuración: {e}");
        }
    });
}

/// "Cortar canción" (editar canción → cortar): guarda el tramo elegido.
/// `overwrite` (elegido por el usuario en el editor de corte) decide si el
/// resultado reemplaza el archivo original sin dejar copia, o si el
/// original queda intacto y el corte se guarda aparte — ver el comentario
/// grande en `library/cut.rs`. Devuelve la ruta final (puede ser la misma
/// que la original, o cambiar solo de extensión si el original no era ya
/// un .wav: esta app no tiene forma de re-codificar a mp3/flac/etc.).
#[tauri::command(async)]
pub fn cut_track(
    state: State<'_, AppState>,
    path: String,
    start_secs: f64,
    end_secs: f64,
    overwrite: bool,
    removed: Option<Vec<(f64, f64)>>,
) -> Result<String, String> {
    let mode = if overwrite { cut::CutSaveMode::Overwrite } else { cut::CutSaveMode::Copy };
    let removed = removed.unwrap_or_default();
    let new_path =
        cut::cut_track(&PathBuf::from(&path), start_secs, end_secs, &removed, mode).map_err(|e| e.to_string())?;
    let new_path_str = new_path.to_string_lossy().to_string();

    // Actualiza la fila YA EXISTENTE de `tracks` (misma id) en vez de dejar
    // que un re-escaneo posterior la reemplace por una fila nueva cuando la
    // ruta cambia (modo Overwrite sobre un original que no era .wav) — así
    // la canción cortada conserva su lugar en playlists (que referencian
    // por id, no por ruta) y no se resetean sus estadísticas de
    // reproducción. Si la canción no estaba en la biblioteca (archivo
    // suelto nunca escaneado), no hay fila que actualizar — no es un error.
    if overwrite {
        if let Err(e) = refresh_track_row_after_cut(&state, &path, &new_path_str) {
            eprintln!("[sonora] No se pudo actualizar la fila de la biblioteca tras el corte: {e}");
        }
    }

    Ok(new_path_str)
}

fn refresh_track_row_after_cut(state: &State<'_, AppState>, old_path: &str, new_path: &str) -> Result<(), String> {
    let new_path_buf = PathBuf::from(new_path);
    let meta = crate::library::metadata::read_metadata(&new_path_buf).map_err(|e| e.to_string())?;
    let fs_meta = std::fs::metadata(&new_path_buf).map_err(|e| e.to_string())?;
    let mtime = fs_meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let size = fs_meta.len() as i64;
    let cover_cache = state.data_dir.join("cover_cache");
    let cover_path = crate::library::metadata::extract_cover_to_cache(&new_path_buf, &cover_cache)
        .ok()
        .flatten()
        .map(|p| p.to_string_lossy().to_string());

    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
    conn.execute(
        "UPDATE tracks SET
            path = ?1, title = ?2, artist = ?3, album = ?4, album_artist = ?5,
            year = ?6, genre = ?7, track_number = ?8, disc_number = ?9,
            duration_secs = ?10, sample_rate = ?11, bit_depth = ?12, channels = ?13,
            bitrate_kbps = ?14, has_cover = ?15, cover_cache_path = ?16,
            file_mtime = ?17, file_size = ?18, embedded_rating = ?19
         WHERE path = ?20",
        rusqlite::params![
            new_path,
            meta.title,
            meta.artist,
            meta.album,
            meta.album_artist,
            meta.year,
            meta.genre,
            meta.track_number,
            meta.disc_number,
            meta.duration_secs,
            meta.sample_rate,
            meta.bit_depth,
            meta.channels,
            meta.bitrate_kbps,
            meta.has_embedded_cover as i32,
            cover_path,
            mtime,
            size,
            meta.embedded_rating,
            old_path,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Crossfade real (punto 36): arranca la próxima canción en paralelo y hace un
/// fade cruzado gradual con la que está sonando, en vez de solo poder cambiar de
/// canción de un salto. Al terminar el fade, la canción vieja se detiene (su
/// `Stream` de cpal se dropea en su propio hilo, como el resto del motor).
#[tauri::command(async)]
pub fn crossfade_to(
    state: State<'_, AppState>,
    path: String,
    fade_secs: f64,
    target_volume: f32,
    output_device: Option<String>,
    replay_gain: Option<String>,
) -> Result<(), String> {
    // Igual que `play_track`: si mientras se abre la canción nueva se pide otra, esta ya no sirve.
    let my_play = state.play_epoch.fetch_add(1, Ordering::SeqCst) + 1;

    // Punto 1 (ronda I): el crossfade mezcla DOS streams superpuestos — eso es, por
    // definición, lo opuesto a bit-perfecto, así que acá nunca se pide.
    let options = engine::PlayOptions {
        volume: target_volume,
        output_device,
        gain: replaygain::gain_for(Path::new(&path), replay_gain.as_deref()),
        fade: 0.0,
        ..Default::default()
    };
    let new_handle = engine::play_file_on_device(PathBuf::from(&path), options).map_err(|e| e.to_string())?;
    if state.play_epoch.load(Ordering::SeqCst) != my_play {
        new_handle.stop();
        return Ok(());
    }

    // Este crossfade es ahora "el más nuevo": el hilo de uno anterior que siga
    // corriendo lo nota, deja de tocar volúmenes y detiene su canción saliente.
    let my_epoch = state.crossfade_epoch.fetch_add(1, Ordering::SeqCst) + 1;
    let epoch_flag = state.crossfade_epoch.clone();

    let new_fade = new_handle.fade_control();
    let new_paused = new_handle.is_paused.clone();
    let old_handle = state.playback.lock().unwrap_or_else(|e| e.into_inner()).replace(new_handle);
    if let Some(old) = &old_handle {
        old.clear_next();
    }
    record_play_stats(&state, &path);

    let fade_ms = (fade_secs * 1000.0).max(50.0);
    std::thread::spawn(move || {
        const STEP_MS: u64 = 15;
        // Si la saliente venía a medio entrar (dos saltos seguidos), se baja desde donde estaba.
        let start = old_handle.as_ref().map(|h| h.fade()).unwrap_or(0.0);
        let mut elapsed = 0.0;
        while epoch_flag.load(Ordering::SeqCst) == my_epoch {
            // Pausar detiene las dos, y el cruce espera.
            let paused = new_paused.load(Ordering::Relaxed);
            if let Some(old) = &old_handle {
                old.set_paused(paused);
            }
            if !paused {
                let (out, into) = engine::crossfade_gains((elapsed / fade_ms) as f32);
                if let Some(old) = &old_handle {
                    old.set_fade(start * out);
                }
                new_fade.store(into.to_bits(), Ordering::Relaxed);
                if elapsed >= fade_ms {
                    break;
                }
                elapsed += STEP_MS as f64;
            }
            std::thread::sleep(std::time::Duration::from_millis(STEP_MS));
        }
        if let Some(old) = old_handle {
            old.stop();
        }
    });

    Ok(())
}

#[tauri::command]
pub fn set_volume(state: State<'_, AppState>, volume: f32) -> Result<(), String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(handle) = playback.as_ref() {
        handle.set_volume(volume);
    }
    Ok(())
}

#[tauri::command]
pub fn set_balance(balance: f32) {
    engine::set_balance(balance);
}

/// Qué hacer cuando cambia el dispositivo de salida (`pause` / `follow` / `ignore`), copiado de las
/// preferencias de la interfaz. Rust lo necesita para PAUSAR en el acto al desconectarse el dispositivo
/// que sonaba, sin esperar el viaje de ida y vuelta a la interfaz (en ese rato el servidor de sonido ya
/// movió el audio a los parlantes y se alcanzaba a oír).
pub static DEVICE_PREFS: Mutex<(String, String, bool)> = Mutex::new((String::new(), String::new(), false));

#[tauri::command]
pub fn set_device_behavior(on_connect: String, on_disconnect: String, manual_device: bool) {
    if let Ok(mut p) = DEVICE_PREFS.lock() {
        *p = (on_connect, on_disconnect, manual_device);
    }
}

#[tauri::command]
pub fn set_paused(state: State<'_, AppState>, paused: bool) -> Result<bool, String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(handle) = playback.as_ref() {
        handle.set_paused(paused);
    }
    Ok(playback.is_some())
}

/// Corta la reproducción de una — mismo `.take()` + `.stop()` que ya hace
/// `play_track` al reemplazar el handle viejo (línea ~587), pero sin abrir
/// nada en su lugar. Punto (cortar canción, modo "sobrescribir"): en
/// Windows no se puede renombrar/borrar un archivo mientras sigue abierto
/// — el editor de corte llama esto antes de pedir el reemplazo si el
/// motor de audio tiene ese archivo cargado (de previsualización, o
/// porque ya era la canción sonando).
#[tauri::command]
pub fn stop_playback(state: State<'_, AppState>) -> Result<(), String> {
    state.crossfade_epoch.fetch_add(1, Ordering::SeqCst);
    if let Some(handle) = state.playback.lock().unwrap_or_else(|e| e.into_inner()).take() {
        handle.stop();
    }
    Ok(())
}

#[tauri::command]
pub fn get_position_secs(state: State<'_, AppState>) -> Result<f64, String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    Ok(playback.as_ref().map(|h| h.position_secs()).unwrap_or(0.0))
}

/// Ventana de audio real (post-EQ) que suena en este momento, para que el
/// visualizador del frontend reaccione a la música de verdad en vez de a
/// silencio. El frontend la sondea a cada frame (ver cinema.ts).
///
/// Viaja en binario (f32 seguidos): hasta 60 veces por segundo, escribirla y leerla como texto era trabajo
/// de más en el hilo de la ventana, sobre todo en Windows.
#[tauri::command]
pub fn get_visualizer_samples(state: State<'_, AppState>) -> tauri::ipc::Response {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    let bytes = playback
        .as_ref()
        .and_then(|h| h.visualizer_samples.try_lock().ok().map(|s| s.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>()))
        .unwrap_or_default();
    tauri::ipc::Response::new(bytes)
}

#[tauri::command]
pub fn seek_to(state: State<'_, AppState>, position_secs: f64) -> Result<(), String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(handle) = playback.as_ref() {
        handle.seek_to(position_secs);
    }
    Ok(())
}

#[tauri::command]
pub fn is_track_ended(state: State<'_, AppState>) -> Result<bool, String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    Ok(playback
        .as_ref()
        .map(|h| h.ended.load(std::sync::atomic::Ordering::SeqCst))
        .unwrap_or(false))
}

/// La salida de audio de la canción actual dejó de funcionar y hay que volver a abrirla.
#[tauri::command]
pub fn is_output_lost(state: State<'_, AppState>) -> Result<bool, String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    Ok(playback
        .as_ref()
        .map(|h| h.output_lost.load(std::sync::atomic::Ordering::SeqCst))
        .unwrap_or(false))
}

#[tauri::command]
pub fn get_eq_genre_presets() -> Vec<eq::EqProfile> {
    eq::genre_presets()
}

#[tauri::command]
pub fn get_eq_band_explanations() -> Vec<(f32, &'static str)> {
    eq::band_explanations()
}

#[tauri::command]
pub fn apply_eq_profile(state: State<'_, AppState>, profile: eq::EqProfile) -> Result<(), String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(handle) = playback.as_ref() {
        handle.set_eq_profile(&profile);
    }
    Ok(())
}

#[tauri::command]
pub fn set_eq_bypass(state: State<'_, AppState>, bypass: bool) -> Result<(), String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(handle) = playback.as_ref() {
        handle.set_eq_bypass(bypass);
    }
    Ok(())
}

#[tauri::command]
pub fn set_volume_normalization(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(handle) = playback.as_ref() {
        handle.set_normalization_enabled(enabled);
    }
    Ok(())
}

#[tauri::command]
pub fn set_volume_normalization_gain(state: State<'_, AppState>, gain_db: f32) -> Result<(), String> {
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(handle) = playback.as_ref() {
        handle.set_normalization_gain_db(gain_db);
    }
    Ok(())
}

#[tauri::command]
pub fn set_prevent_screensaver(state: State<'_, AppState>, enabled: bool) {
    state.screensaver_block.set_enabled(enabled);
}

/// ¿Hay internet? (solo para avisar antes de buscar el origen de los artistas en el Unwrapped).
#[tauri::command]
pub async fn check_online() -> bool {
    crate::origins::is_online().await
}

/// Origen (ciudad y coordenadas) de los artistas, en el orden dado, hasta juntar `want` hallados.
/// Siempre usa primero lo ya guardado; con `allow_network` busca en internet lo que falte (si no
/// halla uno, sigue con el siguiente de la lista).
#[tauri::command]
pub async fn lookup_artist_origins(
    state: State<'_, AppState>,
    artists: Vec<String>,
    want: usize,
    allow_network: bool,
) -> Result<Vec<crate::origins::ArtistOrigin>, String> {
    use crate::origins;
    // 1) Lo ya guardado (y, de lo que falta, un vistazo rápido a las etiquetas del archivo).
    //    `slots[i]`: Some(Some) hallado · Some(None) no hallado · None todavía por averiguar.
    let mut slots: Vec<Option<Option<origins::ArtistOrigin>>> = Vec::with_capacity(artists.len());
    let mut tag_places: Vec<Option<String>> = vec![None; artists.len()];
    {
        let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
        for (i, artist) in artists.iter().enumerate() {
            let known = origins::cached(&conn, artist);
            if known.is_none() && allow_network {
                let path: Option<String> = conn
                    .query_row("SELECT path FROM tracks WHERE artist = ?1 COLLATE NOCASE LIMIT 1", [artist], |r| r.get(0))
                    .ok();
                tag_places[i] = path.and_then(|p| origins::place_from_tags(std::path::Path::new(&p)));
            }
            slots.push(known);
        }
    }
    let enough = |slots: &[Option<Option<origins::ArtistOrigin>>]| slots.iter().flatten().flatten().count() >= want;
    if allow_network && !enough(&slots) {
        let client = origins::client().map_err(|e| e.to_string())?;
        // 2) Dos etapas en paralelo, cada una a su ritmo (MusicBrainz → OpenStreetMap): mientras
        //    una consulta el lugar del artista siguiente, la otra ya le busca las coordenadas al anterior.
        let (tx, mut rx) = tokio::sync::mpsc::channel::<(usize, Option<(String, Option<String>)>)>(2);
        let todo: Vec<(usize, String, bool)> = slots
            .iter()
            .enumerate()
            .filter(|(_, s)| s.is_none())
            .map(|(i, _)| (i, artists[i].clone(), tag_places[i].is_some()))
            .collect();
        let producer_client = client.clone();
        let producer = tokio::spawn(async move {
            let mut throttle = origins::Throttle::new();
            for (i, artist, has_tag) in todo {
                // Con el dato en el archivo no hace falta preguntarle a MusicBrainz.
                if has_tag {
                    if tx.send((i, None)).await.is_err() {
                        return;
                    }
                    continue;
                }
                throttle.wait().await;
                match origins::musicbrainz_place(&producer_client, &artist).await {
                    Ok(place) => {
                        if tx.send((i, place)).await.is_err() {
                            return;
                        }
                    }
                    // Sin red a mitad de camino: se corta (nada se anota como "no hallado").
                    Err(e) => {
                        log::warn!("No se pudo consultar el origen de {artist}: {e}");
                        return;
                    }
                }
            }
        });
        let mut throttle = origins::Throttle::new();
        while let Some((i, place)) = rx.recv().await {
            let artist = artists[i].clone();
            let lookup = match (&tag_places[i], place) {
                (Some(text), _) => Some((text.clone(), None)),
                (None, p) => p,
            };
            let result = match lookup {
                None => Ok(None),
                Some((place, country)) => {
                    throttle.wait().await;
                    origins::locate(&client, &artist, &place, country.as_deref()).await
                }
            };
            match result {
                Ok(origin) => {
                    {
                        let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
                        origins::store(&conn, &artist, origin.as_ref());
                    }
                    slots[i] = Some(origin);
                    if enough(&slots) {
                        break;
                    }
                }
                Err(e) => {
                    log::warn!("No se pudieron ubicar las coordenadas de {artist}: {e}");
                    break;
                }
            }
        }
        drop(rx);
        producer.abort();
    }
    Ok(slots.into_iter().flatten().flatten().take(want).collect())
}

// --- sonido del Unwrapped (ver audio/uw_mixer.rs) ---------------------------------------------

use crate::audio::uw_mixer::{self, Cmd as UwCmd};

/// Abre la salida de audio propia del Unwrapped; devuelve su frecuencia (la interfaz sintetiza a ella).
#[tauri::command]
pub async fn uw_audio_open(app: tauri::AppHandle, device: Option<String>) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || uw_mixer::open(device.filter(|d| !d.is_empty()), app))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn uw_audio_close() {
    uw_mixer::close();
}

/// Guarda una muestra: el cuerpo son f32 little-endian estéreo intercalados; el id va en la cabecera `id`.
#[tauri::command]
pub fn uw_audio_load(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let id: u32 = request
        .headers()
        .get("id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or("falta el id de la muestra")?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("se esperaba un cuerpo binario".into());
    };
    let data: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    uw_mixer::send(UwCmd::Load { id, data: std::sync::Arc::new(data) })
}

/// Decodifica un tramo de una canción (desde `start_secs`, hasta `seconds` de largo) y lo guarda como la muestra `sample`.
/// Devuelve cuánto dura el tramo en segundos. No toca el motor del reproductor.
#[tauri::command]
pub async fn uw_audio_song(sample: u32, path: String, start_secs: f64, seconds: f64) -> Result<f64, String> {
    let rate = uw_mixer::rate().ok_or("la salida de audio no está abierta")?;
    let data = tauri::async_runtime::spawn_blocking(move || uw_mixer::decode_clip(std::path::Path::new(&path), start_secs, seconds, rate))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let secs = data.len() as f64 / 2.0 / rate as f64;
    uw_mixer::send(UwCmd::Load { id: sample, data: std::sync::Arc::new(data) })?;
    Ok(secs)
}

#[tauri::command]
pub fn uw_audio_free(sample: u32) {
    let _ = uw_mixer::send(UwCmd::Free { id: sample });
}

#[tauri::command]
pub fn uw_audio_play(voice: u32, sample: u32, gain: f32, looping: bool, tail_secs: f32) -> Result<(), String> {
    uw_mixer::send(UwCmd::Play { voice, sample, gain, looping, tail_secs })
}

#[tauri::command]
pub fn uw_audio_fade(voice: u32, target: f32, secs: f32, stop: bool) -> Result<(), String> {
    uw_mixer::send(UwCmd::Fade { voice, target, secs, stop })
}

#[tauri::command]
pub fn uw_audio_pause(voice: u32, paused: bool) -> Result<(), String> {
    uw_mixer::send(UwCmd::Pause { voice, paused })
}

#[tauri::command]
pub fn uw_audio_master(gain: f32) -> Result<(), String> {
    uw_mixer::send(UwCmd::Master(gain))
}

/// Vueltas de apertura de skins por ventana: la última sin cerrar es la que se vigila.
static SKIN_TURNS: std::sync::Mutex<std::collections::BTreeMap<String, u64>> = std::sync::Mutex::new(std::collections::BTreeMap::new());
const SKIN_OPEN_LIMIT: std::time::Duration = std::time::Duration::from_secs(12);

fn skin_turn(label: &str, next: bool) -> u64 {
    let mut turns = SKIN_TURNS.lock().unwrap_or_else(|e| e.into_inner());
    let turn = turns.entry(label.to_string()).or_insert(0);
    *turn += u64::from(next);
    *turn
}

/// Vigila la apertura de una skin ajena. Su guion corre en la misma hebra que la ventana: si no termina, la página
/// no puede ni avisarlo. Si en el plazo no llega `opening: false`, se reinicia ese proceso web. La página
/// deja anotada la skin antes de abrirla y no la vuelve a intentar.
#[tauri::command]
pub fn skin_guard(app: tauri::AppHandle, window: tauri::WebviewWindow, opening: bool) {
    let label = window.label().to_string();
    let turn = skin_turn(&label, true);
    if !opening {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(SKIN_OPEN_LIMIT);
        if skin_turn(&label, false) != turn {
            return;
        }
        log::warn!("Una skin dejó colgada la ventana {label}: se reinicia");
        restart_hung_window(&app, &label);
    });
}

fn restart_hung_window(app: &tauri::AppHandle, label: &str) {
    #[cfg(target_os = "linux")]
    if let Some(window) = app.get_webview_window(label) {
        let main = label == "main";
        let target = window.clone();
        let _ = window.with_webview(move |webview| {
            use webkit2gtk::WebViewExt;
            let view = webview.inner();
            view.terminate_web_process();
            if !main {
                // Configuración se vuelve a crear la próxima vez que se abra.
                let _ = target.destroy();
                return;
            }
            restore_main_window(&target);
            view.reload();
        });
    }
    // En Windows se cierran los procesos de dibujo; el aviso `ProcessFailed` de cada ventana la recarga.
    #[cfg(windows)]
    if let Some(window) = app.get_webview_window(label) {
        if label == "main" {
            restore_main_window(&window);
        }
        let _ = window.with_webview(|webview| {
            if let Err(e) = kill_renderers(&webview.environment()) {
                log::warn!("No se pudo cerrar el proceso de la skin: {e}");
            }
        });
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = (app, label);
}

/// La ventana pudo quedar del tamaño del mini reproductor: vuelve a la grande antes de recargar.
#[cfg(any(target_os = "linux", windows))]
fn restore_main_window(target: &tauri::WebviewWindow) {
    let _ = target.set_always_on_top(false);
    let _ = target.set_resizable(true);
    let _ = target.set_max_size(None::<tauri::LogicalSize<f64>>);
    let (min_w, min_h) = fit_to_screen(target, MAIN_MIN_SIZE.0, MAIN_MIN_SIZE.1);
    let (w, h) = fit_to_screen(target, BASE_WINDOW_SIZE.0, BASE_WINDOW_SIZE.1);
    let _ = target.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
    let _ = target.set_size(tauri::LogicalSize::new(w, h));
}

#[cfg(windows)]
fn kill_renderers(environment: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment8, COREWEBVIEW2_PROCESS_KIND, COREWEBVIEW2_PROCESS_KIND_RENDERER};
    use windows::core::Interface;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    unsafe {
        let processes = environment.cast::<ICoreWebView2Environment8>()?.GetProcessInfos()?;
        let mut count = 0;
        processes.Count(&mut count)?;
        for i in 0..count {
            let info = processes.GetValueAtIndex(i)?;
            let mut kind = COREWEBVIEW2_PROCESS_KIND::default();
            info.Kind(&mut kind)?;
            if kind != COREWEBVIEW2_PROCESS_KIND_RENDERER {
                continue;
            }
            let mut pid = 0;
            info.ProcessId(&mut pid)?;
            let process = OpenProcess(PROCESS_TERMINATE, false, pid as u32)?;
            let killed = TerminateProcess(process, 1);
            let _ = CloseHandle(process);
            killed?;
        }
    }
    Ok(())
}

/// Windows: si el proceso que dibuja una ventana se cierra (porque lo cerró el vigilante, o porque falló), la recarga.
pub fn reload_when_renderer_dies(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        let _ = window.with_webview(|webview| {
            use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED};
            use webview2_com::ProcessFailedEventHandler;
            let result = unsafe {
                webview.controller().CoreWebView2().and_then(|core| {
                    let mut token = 0;
                    core.add_ProcessFailed(
                        &ProcessFailedEventHandler::create(Box::new(|sender, args| {
                            let (Some(sender), Some(args)) = (sender, args) else { return Ok(()) };
                            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                            args.ProcessFailedKind(&mut kind)?;
                            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                                log::warn!("El proceso de dibujo se cerró: se recarga la ventana");
                                sender.Reload()?;
                            }
                            Ok(())
                        })),
                        &mut token,
                    )
                })
            };
            if let Err(e) = result {
                log::warn!("No se pudo vigilar el proceso de dibujo: {e}");
            }
        });
    }
    #[cfg(not(windows))]
    let _ = window;
}

/// Argumentos del motor web en Windows (WebView2), los mismos para todas las ventanas (comparten proceso). Los dos
/// primeros son los que pone Tauri; el resto le corta la red: un proxy que no existe, sin la excepción para
/// `localhost`, y WebRTC solo por ese proxy (con los dos nombres del ajuste: WebView2 hace caso al que no lleva «force-»,
/// y otras variantes de Chromium al que lo lleva). La página de la app no pasa por la red (la entrega el propio programa).
#[cfg(windows)]
pub const WEBVIEW2_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required \
--proxy-server=http://127.0.0.1:9 --proxy-bypass-list=<-loopback> \
--webrtc-ip-handling-policy=disable_non_proxied_udp --force-webrtc-ip-handling-policy=disable_non_proxied_udp \
--dns-prefetch-disable --disable-background-networking --no-pings";

/// Si el motor web de Windows nace con la red cortada. En desarrollo la página viene de un servidor local, y la
/// prueba de `scripts/windows-skins` necesita ver que sin el corte las conexiones sí llegan.
#[cfg(windows)]
pub fn cut_network_wanted() -> bool {
    !tauri::is_dev() && !(cfg!(feature = "prueba-skins") && std::env::var_os("SONORA_WMZ_SIN_CORTE").is_some())
}

/// Los argumentos con que nace el motor web en Windows; `None` = los de fábrica.
#[cfg(windows)]
pub fn webview2_args() -> Option<String> {
    let cut = cut_network_wanted();
    // Solo en la compilación de prueba: WebView2 ignora su variable de entorno cuando el programa ya le pasa
    // argumentos, así que aquí se suman a mano (con ellos va el puerto de depuración).
    #[cfg(feature = "prueba-skins")]
    if let Ok(extra) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
        // Sin el corte hay que repetir lo que la app pone de fábrica.
        let base = if cut { WEBVIEW2_ARGS } else { "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required" };
        return Some(format!("{base} {extra}"));
    }
    cut.then(|| WEBVIEW2_ARGS.to_string())
}

/// Segunda barrera para WebRTC en Windows, por si el motor deja de hacer caso a sus argumentos: quita las clases en
/// todos los marcos antes de que corra ningún guion. La app no las usa.
#[cfg(windows)]
pub fn no_webrtc_script() -> Option<&'static str> {
    // La compilación de prueba puede quitarla para comprobar que los argumentos del motor bastan por sí solos.
    let off = cfg!(feature = "prueba-skins") && std::env::var_os("SONORA_WMZ_SIN_BARRERA").is_some();
    (cut_network_wanted() && !off).then_some(
        "for (const n of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport']) try { Object.defineProperty(window, n, { value: undefined, writable: false, configurable: false }) } catch {}",
    )
}

/// La interfaz no usa internet: todo lo que sale a la red lo hace Rust. Por eso al motor web se le corta la red
/// (con un proxy que no existe) y se le quita WebRTC, así una skin ajena no tiene por dónde sacar nada aunque su
/// aislamiento fallara. En Windows el corte va en los argumentos con que nace el motor (`WEBVIEW2_ARGS`).
pub fn cut_webview_network(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    {
        // En desarrollo la página viene de un servidor local.
        let dev = tauri::is_dev();
        let _ = window.with_webview(move |webview| {
            use webkit2gtk::{SettingsExt, WebContextExt, WebViewExt, WebsiteDataManagerExt};
            let view = webview.inner();
            if let Some(settings) = WebViewExt::settings(&view) {
                settings.set_enable_webrtc(false);
                settings.set_enable_media_stream(false);
                settings.set_enable_dns_prefetching(false);
            }
            if dev {
                return;
            }
            if let Some(data) = view.context().and_then(|ctx| ctx.website_data_manager()) {
                let mut nowhere = webkit2gtk::NetworkProxySettings::new(Some("http://127.0.0.1:9"), &[]);
                data.set_network_proxy_settings(webkit2gtk::NetworkProxyMode::Custom, Some(&mut nowhere));
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// Scroll suave (inercia de la rueda) o por saltos. Solo tiene efecto en
/// Linux: WebKitGTK lo trae apagado y se puede cambiar en vivo. En Windows
/// WebView2 ya desplaza suave y no ofrece un interruptor en caliente.
#[tauri::command]
pub fn set_smooth_scrolling(app: tauri::AppHandle, enabled: bool) {
    #[cfg(target_os = "linux")]
    for (_, window) in app.webview_windows() {
        let _ = window.with_webview(move |webview| {
            use webkit2gtk::{SettingsExt, WebViewExt};
            if let Some(settings) = WebViewExt::settings(&webview.inner()) {
                settings.set_enable_smooth_scrolling(enabled);
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (app, enabled);
}

#[tauri::command(async)]
pub fn list_output_devices() -> Vec<device_manager::OutputDevice> {
    device_manager::user_output_devices()
}

#[tauri::command(async)]
pub fn get_headphone_eq_profiles(state: State<'_, AppState>) -> Vec<eq::EqProfile> {
    let dir = state.data_dir.join("eq_profiles").join("headphones");
    device_profiles::load_all_profiles(&dir)
}

/// "Auto EQ": cuando cambia el dispositivo de salida (auriculares
/// conectados/desconectados), el frontend llama esto con el nombre nuevo
/// para ver si coincide con algún perfil AutoEq guardado — si hay match, el
/// frontend se encarga de aplicarlo (`apply_eq_profile`).
#[tauri::command(async)]
pub fn match_eq_profile_for_device(state: State<'_, AppState>, device_name: String) -> Option<eq::EqProfile> {
    let dir = state.data_dir.join("eq_profiles").join("headphones");
    let profiles = device_profiles::load_all_profiles(&dir);
    device_profiles::best_match(&device_name, &profiles).cloned()
}

#[tauri::command(async)]
pub fn update_track_metadata(
    state: State<'_, AppState>,
    path: String,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    year: Option<i32>,
    genre: Option<String>,
) -> Result<(), String> {
    crate::library::metadata::write_metadata(
        &PathBuf::from(&path),
        title.as_deref(),
        artist.as_deref(),
        album.as_deref(),
        year,
        genre.as_deref(),
    )
    .map_err(|e| e.to_string())?;

    // Punto M-1 (segunda ronda): write_metadata reescribe el archivo, así
    // que su fecha de modificación real en disco cambió — si no
    // actualizamos también file_mtime/file_size acá, quedan desactualizados
    // en la base y el próximo escaneo (incremental) los ve como "distintos"
    // y relee la metadata de nuevo sin necesidad (inofensivo, pero
    // redundante e innecesariamente lento con muchos archivos editados).
    let fs_meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    let mtime = fs_meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let size = fs_meta.len() as i64;

    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
    conn.execute(
        "UPDATE tracks SET
            title = COALESCE(?1, title),
            artist = COALESCE(?2, artist),
            album = COALESCE(?3, album),
            year = COALESCE(?4, year),
            genre = COALESCE(?5, genre),
            file_mtime = ?7,
            file_size = ?8
         WHERE path = ?6",
        rusqlite::params![title, artist, album, year, genre, path, mtime, size],
    )
    .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command(async)]
pub fn rename_track_file(
    state: State<'_, AppState>,
    old_path: String,
    new_file_name: String,
) -> Result<String, String> {
    let old = PathBuf::from(&old_path);
    let parent = old.parent().ok_or("Ruta inválida")?;
    // Tiene que ser un nombre de archivo suelto: nada de "../" ni rutas.
    let name_ok = !new_file_name.is_empty()
        && std::path::Path::new(&new_file_name).file_name().map(|n| n == std::ffi::OsStr::new(&new_file_name)) == Some(true);
    if !name_ok {
        return Err("El nombre de archivo no es válido.".into());
    }
    let new_path = parent.join(&new_file_name);
    if new_path == old {
        return Ok(old_path);
    }
    // `rename` pisa en silencio un archivo existente (con una canción
    // distinta adentro) — se rechaza antes.
    if new_path.exists() {
        return Err("Ya existe un archivo con ese nombre en la carpeta.".into());
    }

    let new_path_str = new_path.to_string_lossy().to_string();
    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());

    std::fs::rename(&old, &new_path).map_err(|e| format!("No se pudo renombrar: {e}"))?;
    if let Err(e) = conn.execute(
        "UPDATE tracks SET path = ?1 WHERE path = ?2",
        rusqlite::params![new_path_str, old_path],
    ) {
        // La base no aceptó el cambio: se deshace el renombrado para que
        // archivo y base sigan apuntando a lo mismo.
        let _ = std::fs::rename(&new_path, &old);
        return Err(e.to_string());
    }
    // La letra sincronizada (.lrc) y el historial viajan con la canción.
    let old_lrc = old.with_extension("lrc");
    if old_lrc.exists() {
        let _ = std::fs::rename(&old_lrc, new_path.with_extension("lrc"));
    }
    let _ = conn.execute(
        "UPDATE play_history SET track_path = ?1 WHERE track_path = ?2",
        rusqlite::params![new_path_str, old_path],
    );

    Ok(new_path_str)
}

#[tauri::command]
pub fn delete_track_file(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
    // Defensa en profundidad: solo se borran archivos que son canciones de
    // la biblioteca (nunca una ruta cualquiera que llegue desde la interfaz).
    let is_library_track: bool = conn
        .query_row("SELECT 1 FROM tracks WHERE path = ?1", rusqlite::params![path], |_| Ok(true))
        .unwrap_or(false);
    if !is_library_track {
        return Err("Ese archivo no es una canción de la biblioteca.".into());
    }
    std::fs::remove_file(&path).map_err(|e| format!("No se pudo borrar el archivo: {e}"))?;
    // Punto M-9: sacar también la portada en caché de esta pista, si tenía
    // — si no, queda huérfana en disco (nada más la vuelve a referenciar).
    let cover_cache_path: Option<String> = conn
        .query_row(
            "SELECT cover_cache_path FROM tracks WHERE path = ?1",
            rusqlite::params![path],
            |row| row.get(0),
        )
        .ok()
        .flatten();
    conn.execute("DELETE FROM tracks WHERE path = ?1", rusqlite::params![path])
        .map_err(|e| e.to_string())?;
    if let Some(cover_path) = cover_cache_path {
        db::scanner::remove_cover_if_unused(&conn, &cover_path);
    }
    Ok(())
}

/// Canciones de las listas marcadas "#SONORA:FAVORITES" que haya en `dirs` (con subcarpetas) o entre `files`.
#[tauri::command(async)]
pub fn read_favorite_lists(dirs: Vec<String>, files: Vec<String>) -> Vec<String> {
    let mut lists: Vec<PathBuf> = files.into_iter().map(PathBuf::from).collect();
    for dir in dirs {
        lists.extend(playlist::scan_playlists_dir(&PathBuf::from(dir)));
    }
    lists.sort();
    lists.dedup();
    let mut out: Vec<String> = lists
        .iter()
        .filter(|p| p.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("m3u8") || e.eq_ignore_ascii_case("m3u")))
        .flat_map(|p| playlist::m3u8::favorite_entries(p))
        .collect();
    out.sort();
    out.dedup();
    out
}

#[tauri::command(async)]
pub fn load_playlist_file(path: String) -> Result<playlist::Playlist, String> {
    playlist::load(&PathBuf::from(path)).map_err(|e| e.to_string())
}

// Punto (pedido del usuario): "permite borrar playlists en config" — antes
// no existía, a propósito (ver el comentario grande en playlists-store.ts,
// resetPlaylistCustomization): una playlist normal "vivía" en la carpeta
// escaneada, borrar la entrada de Sonora no evitaba que volviera a
// aparecer en el próximo escaneo. Esto sí borra el archivo real del
// disco, no solo la entrada — mismo criterio que `delete_track_file`, pero
// sin la limpieza de la base (una playlist no tiene fila en `tracks`).
#[tauri::command]
pub fn delete_playlist_file(path: String) -> Result<(), String> {
    // Solo archivos de playlist, nunca cualquier otro tipo de archivo.
    let ext_ok = std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| matches!(e.to_ascii_lowercase().as_str(), "m3u8" | "m3u" | "mbp" | "pls"))
        .unwrap_or(false);
    if !ext_ok {
        return Err("Eso no es un archivo de playlist.".into());
    }
    std::fs::remove_file(&path).map_err(|e| format!("No se pudo borrar el archivo: {e}"))
}

#[derive(Serialize)]
pub struct PlaylistFileInfo {
    pub name: String,
    pub path: String,
    /// Ícono y color que la playlist trae escritos en su archivo (ver `playlist::PlaylistMeta`).
    pub icon: Option<String>,
    pub color: Option<String>,
}

/// Escribe el ícono y el color dentro de los archivos de una playlist (vacío = quitarlo).
#[tauri::command(async)]
pub fn write_playlist_meta(paths: Vec<String>, icon: Option<String>, color: Option<String>) {
    for p in paths {
        let path = PathBuf::from(&p);
        // Solo se completa lo que se pasó: el otro valor se conserva tal como está en el archivo.
        let mut meta = playlist::read_meta(&path);
        if let Some(i) = &icon {
            meta.icon = if i.is_empty() { None } else { Some(i.clone()) };
        }
        if let Some(c) = &color {
            meta.color = if c.is_empty() { None } else { Some(c.clone()) };
        }
        if let Err(e) = playlist::write_meta(&path, &meta) {
            log::warn!("No se pudo guardar el ícono/color en {p}: {e}");
        }
    }
}

/// Escanea una carpeta buscando .m3u8/.m3u/.mbp ya existentes — pensado
/// para que al apuntar a la carpeta de playlists de MusicBee, la app
/// detecte lo que ya estaba ahí en vez de solo crear archivos nuevos.
#[tauri::command(async)]
pub fn scan_playlists_folder(dir: String) -> Vec<PlaylistFileInfo> {
    playlist::scan_playlists_dir(&PathBuf::from(dir))
        .into_iter()
        .filter_map(|p| {
            let name = p.file_stem()?.to_string_lossy().to_string();
            let meta = playlist::read_meta(&p);
            Some(PlaylistFileInfo {
                name,
                path: p.to_string_lossy().to_string(),
                icon: meta.icon,
                color: meta.color,
            })
        })
        .collect()
}

#[tauri::command]
pub fn save_playlist_file(playlist_data: playlist::Playlist, path: String) -> Result<(), String> {
    playlist::save(&playlist_data, &PathBuf::from(path)).map_err(|e| e.to_string())
}

/// Punto (ronda E): dónde viven de verdad los archivos .m3u8 de las
/// playlists inteligentes creadas dentro de Sonora — no depende de que
/// el usuario haya configurado una carpeta "local"/"externa" de playlists
/// (Configuración → Extras), que puede no existir todavía. Se crea sola
/// la primera vez que hace falta.
#[tauri::command]
pub fn get_smart_playlists_dir(state: State<'_, AppState>) -> Result<String, String> {
    let dir = state.data_dir.join("smart_playlists");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// "gpu" o "software" — ver `RENDER_MODE` en lib.rs. La interfaz lo usa para
/// decidir, por ejemplo, a qué resolución dibujar el visualizador.
#[tauri::command]
pub fn get_render_mode() -> String {
    crate::RENDER_MODE.get().copied().unwrap_or("gpu").to_string()
}

/// Memoria total del equipo (MB), para decidir si conviene el modo ligero. `None` si no se puede leer.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineInfo {
    cores: usize,
    ram_mb: Option<u64>,
    /// Sin tarjeta gráfica (solo se detecta en Linux; en Windows lo mira la página).
    software_gpu: bool,
}

/// `false` cuando no hay compositor y las ventanas transparentes no se pueden mostrar bien.
#[tauri::command]
pub fn get_compositing() -> bool {
    crate::COMPOSITED.get().copied().unwrap_or(true)
}

/// Linux sin tarjeta gráfica utilizable (máquina virtual sin 3D, escritorio remoto): todo se dibuja en el procesador.
/// WebKitGTK no lo dice a la página, así que se mira aquí: no hay nodo de dibujo en /dev/dri, o está forzado.
#[cfg(target_os = "linux")]
fn no_gpu() -> bool {
    if std::env::var("LIBGL_ALWAYS_SOFTWARE").is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true")) {
        return true;
    }
    !std::fs::read_dir("/dev/dri").is_ok_and(|d| d.flatten().any(|e| e.file_name().to_string_lossy().starts_with("renderD")))
}

/// Máquina modesta: pocos núcleos o poca memoria (los mismos umbrales que `lib/perf-mode.ts`).
#[cfg(target_os = "linux")]
fn modest_machine() -> bool {
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    cores <= 2 || total_ram_mb().is_some_and(|mb| mb <= 4096)
}

/// Carpeta de datos antes de que exista la app (el dibujo se elige antes de crear el webview). Misma ruta que `app_data_dir`.
#[cfg(target_os = "linux")]
fn early_data_dir() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share")))?;
    Some(base.join("com.sonora.player"))
}

/// ¿Conviene el dibujo ligero (sin DMA-BUF, ventana opaca)? Lo manda el ajuste «Rendimiento» (la interfaz lo copia a
/// `perf_mode.txt`: light/full/auto) y, en «auto», si la máquina es modesta. Se llama ANTES de crear el webview.
#[cfg(target_os = "linux")]
pub fn wants_light_render() -> bool {
    let setting = early_data_dir().and_then(|d| std::fs::read_to_string(d.join("perf_mode.txt")).ok()).unwrap_or_default();
    match setting.trim() {
        "light" => true,
        "full" => false,
        _ => modest_machine() || no_gpu(),
    }
}

/// La interfaz avisa del ajuste «Rendimiento» para que el próximo arranque elija el dibujo antes de crear la ventana.
#[tauri::command]
pub fn set_performance_mode(state: State<'_, AppState>, mode: String) {
    let mode = if mode == "light" || mode == "full" { mode } else { "auto".to_string() };
    let _ = std::fs::write(state.data_dir.join("perf_mode.txt"), mode);
}

fn software_gpu() -> bool {
    #[cfg(target_os = "linux")]
    return no_gpu();
    #[cfg(not(target_os = "linux"))]
    false
}

#[tauri::command]
pub fn get_machine_info() -> MachineInfo {
    MachineInfo { cores: std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4), ram_mb: total_ram_mb(), software_gpu: software_gpu() }
}

#[cfg(target_os = "linux")]
fn total_ram_mb() -> Option<u64> {
    let text = std::fs::read_to_string("/proc/meminfo").ok()?;
    let kb: u64 = text.lines().find(|l| l.starts_with("MemTotal:"))?.split_whitespace().nth(1)?.parse().ok()?;
    let total = kb / 1024;
    // Una máquina virtual, un contenedor o un servicio con límite de memoria: manda el límite.
    Some(cgroup_memory_limit_mb().map_or(total, |limit| limit.min(total)))
}

/// Límite de memoria del grupo de control actual (el más estricto entre él y sus padres), si hay.
#[cfg(target_os = "linux")]
fn cgroup_memory_limit_mb() -> Option<u64> {
    let own = std::fs::read_to_string("/proc/self/cgroup").ok()?;
    let rel = own.lines().find_map(|l| l.strip_prefix("0::"))?.trim().to_string();
    let mut dir = std::path::PathBuf::from("/sys/fs/cgroup").join(rel.trim_start_matches('/'));
    let mut best: Option<u64> = None;
    loop {
        if let Ok(text) = std::fs::read_to_string(dir.join("memory.max")) {
            if let Ok(bytes) = text.trim().parse::<u64>() {
                best = Some(best.map_or(bytes, |b| b.min(bytes)));
            }
        }
        if dir == std::path::Path::new("/sys/fs/cgroup") || !dir.pop() {
            break;
        }
    }
    best.map(|b| b / (1024 * 1024))
}

#[cfg(windows)]
fn total_ram_mb() -> Option<u64> {
    #[repr(C)]
    struct MemoryStatusEx {
        length: u32,
        load: u32,
        total_phys: u64,
        avail_phys: u64,
        total_page: u64,
        avail_page: u64,
        total_virtual: u64,
        avail_virtual: u64,
        avail_extended: u64,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalMemoryStatusEx(buffer: *mut MemoryStatusEx) -> i32;
    }
    let mut status = MemoryStatusEx { length: std::mem::size_of::<MemoryStatusEx>() as u32, load: 0, total_phys: 0, avail_phys: 0, total_page: 0, avail_page: 0, total_virtual: 0, avail_virtual: 0, avail_extended: 0 };
    // SAFETY: `length` está puesto y el búfer es del tamaño que pide la función.
    (unsafe { GlobalMemoryStatusEx(&mut status) } != 0).then(|| status.total_phys / (1024 * 1024))
}

#[cfg(not(any(target_os = "linux", windows)))]
fn total_ram_mb() -> Option<u64> {
    None
}

/// Punto (ronda E): igual que get_smart_playlists_dir, pero para playlists
/// normales creadas desde cero dentro de Sonora ("Crear playlist nueva",
/// Configuración → Playlists) — hasta ahora la única forma de tener una
/// playlist era agregar un archivo .m3u8/.mbp ya existente.
#[tauri::command]
pub fn get_user_playlists_dir(state: State<'_, AppState>) -> Result<String, String> {
    let dir = state.data_dir.join("playlists");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

#[tauri::command(async)]
pub fn import_theme_skin(state: State<'_, AppState>, path: String) -> Result<themes::Theme, String> {
    let src = PathBuf::from(&path);
    let theme_name = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let extract_dir = state.data_dir.join("themes").join(theme_name);
    themes::import_skin(&src, &extract_dir).map_err(|e| e.to_string())
}

/// La skin clásica a la que pertenece `main_path` (su `main.bmp`), empaquetada de nuevo como .wsz.
#[tauri::command(async)]
pub fn winamp_skin_zip(state: State<'_, AppState>, main_path: String) -> Result<tauri::ipc::Response, String> {
    let dir = PathBuf::from(main_path).parent().map(Path::to_path_buf).ok_or("Ruta de skin no válida")?;
    themes::winamp_wsz::repack(&dir, &state.data_dir.join("themes"))
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

/// PNG con cómo se ve una skin importada, armado con sus propios gráficos.
#[tauri::command(async)]
pub fn skin_preview(state: State<'_, AppState>, path: String) -> Result<tauri::ipc::Response, String> {
    themes::skin_preview::render(&PathBuf::from(path), &state.data_dir.join("themes"))
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

/// El archivo de una skin .wal importada, para que la interfaz la abra con webamp-modern.
#[tauri::command(async)]
pub fn wal_skin_bytes(state: State<'_, AppState>, path: String) -> Result<tauri::ipc::Response, String> {
    themes::winamp_wal::read(&PathBuf::from(path), &state.data_dir.join("themes"))
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

/// El zip de una skin .wmz importada (ya comprobado al importarla).
#[tauri::command(async)]
pub fn wmz_skin_bytes(state: State<'_, AppState>, path: String) -> Result<tauri::ipc::Response, String> {
    themes::wmp_wmz::read(&PathBuf::from(path), &state.data_dir.join("themes"))
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn install_theme(state: State<'_, AppState>, path: String, replace: bool) -> Result<themes::living::Installed, String> {
    themes::living::install(&PathBuf::from(path), &state.data_dir.join("living-themes"), replace)
}

#[tauri::command(async)]
pub fn remove_installed_theme(state: State<'_, AppState>, dir: String) -> Result<(), String> {
    themes::living::remove(&PathBuf::from(dir), &state.data_dir.join("living-themes"))
}

#[tauri::command(async)]
pub fn get_builtin_themes() -> Vec<themes::Theme> {
    let mut all = themes::builtin_themes();
    // «Sistema» va junto a claro y oscuro, con los colores que tenga el escritorio en este momento.
    let palette = crate::system_colors::current();
    let mut system = all[0].clone();
    system.id = "system".to_string();
    system.name = "Sistema".to_string();
    system.colors = palette.colors;
    system.extra = std::collections::HashMap::from([("scheme".to_string(), if palette.dark { "dark" } else { "light" }.to_string())]);
    all.insert(2.min(all.len()), system);
    all
}

#[tauri::command]
pub async fn fetch_lyrics(
    artist: String,
    title: String,
    album: Option<String>,
    duration_secs: Option<f64>,
) -> Result<Option<crate::lyrics::lrc::SyncedLyrics>, String> {
    crate::lyrics::fetch_from_lrclib(&artist, &title, album.as_deref(), duration_secs)
        .await
        .map_err(|e| e.to_string())
}

/// Busca la letra en internet por el artista y título (de las etiquetas o del nombre del archivo
/// "Artista - Título"), en LRCLIB y NetEase a la vez.
#[tauri::command]
pub async fn search_lyrics(
    audio_path: String,
    artist: Option<String>,
    title: Option<String>,
    album: Option<String>,
    duration_secs: Option<f64>,
) -> Option<crate::lyrics::lrc::SyncedLyrics> {
    crate::lyrics::search_online(&PathBuf::from(audio_path), artist.as_deref(), title.as_deref(), album.as_deref(), duration_secs).await
}

/// Estado de la letra de cada canción (`none`/`plain`/`auto`/`synced`), para las playlists inteligentes.
#[tauri::command(async)]
pub fn get_lyrics_statuses(paths: Vec<String>) -> std::collections::HashMap<String, String> {
    crate::lyrics::lyrics_statuses(&paths)
}

#[tauri::command(async)]
pub fn get_local_lyrics(audio_path: String) -> Option<crate::lyrics::lrc::SyncedLyrics> {
    crate::lyrics::load_local_lyrics(&PathBuf::from(audio_path))
}

/// Punto 5 (ronda G): guarda una letra escrita/corregida a mano como el
/// mismo .lrc local que ya usa el resto de la app (junto al archivo de
/// audio, mismo nombre) — no hace falta ningún camino nuevo de lectura,
/// `load_local_lyrics`/`find_local_lrc` ya lo levantan solos la próxima
/// vez que se busque la letra de esta pista.
#[tauri::command]
pub fn save_local_lyrics(audio_path: String, lrc_text: String) -> Result<(), String> {
    let audio_path = PathBuf::from(&audio_path);
    let lrc_path = audio_path.with_extension("lrc");
    crate::fsutil::atomic_write(&lrc_path, lrc_text).map_err(|e| format!("No se pudo guardar el .lrc: {e}"))?;
    // Unificación de letras (pedido del usuario): a partir de acá el .lrc
    // es la única fuente real para esta canción — si quedaba un SYLT
    // embebido (de Atelier u otra fuente, quizás desactualizado
    // contra lo que se acaba de guardar a mano), se limpia de una.
    crate::lyrics::strip_embedded_synced_lyrics(&audio_path);
    Ok(())
}

// --- Idiomas del usuario (carpeta `languages` dentro de los datos de la app) ----------------------------

#[derive(Serialize)]
pub struct UserLanguageFile {
    pub file: String,
    pub text: String,
}

fn languages_dir(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    let dir = state.data_dir.join("languages");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Archivos `.json` de la carpeta de idiomas (hasta 64, de máximo 2 MB cada uno).
#[tauri::command]
pub fn read_user_languages(state: State<'_, AppState>) -> Result<Vec<UserLanguageFile>, String> {
    let dir = languages_dir(&state)?;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("json")) != Some(true) {
            continue;
        }
        if entry.metadata().map(|m| m.len() > 2_000_000).unwrap_or(true) {
            continue;
        }
        if let (Some(name), Ok(text)) = (path.file_name().and_then(|n| n.to_str()), std::fs::read_to_string(&path)) {
            out.push(UserLanguageFile { file: name.to_string(), text });
        }
        if out.len() >= 64 {
            break;
        }
    }
    Ok(out)
}

/// Guarda un archivo de idioma (por ejemplo la plantilla) en esa carpeta; devuelve su ruta.
#[tauri::command]
pub fn write_user_language(state: State<'_, AppState>, file: String, text: String) -> Result<String, String> {
    let ok = !file.is_empty()
        && file.len() <= 40
        && file.ends_with(".json")
        && file[..file.len() - 5].chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !ok {
        return Err("Nombre de archivo no válido.".into());
    }
    let path = languages_dir(&state)?.join(&file);
    crate::fsutil::atomic_write(&path, text).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// Abre la carpeta de idiomas en el explorador de archivos del sistema.
#[tauri::command]
pub fn open_languages_folder(state: State<'_, AppState>) -> Result<String, String> {
    let dir = languages_dir(&state)?;
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer").arg(&dir).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&dir).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&dir).spawn();
    result.map_err(|e| format!("No se pudo abrir la carpeta: {e}"))?;
    Ok(dir.to_string_lossy().to_string())
}

/// Abre la carpeta del registro (`sonora.log`): sirve para mandar el detalle si algo falla.
#[tauri::command]
pub fn open_logs_folder(state: State<'_, AppState>) -> Result<String, String> {
    let dir = crate::logging::dir().cloned().unwrap_or_else(|| state.data_dir.join("logs"));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer").arg(&dir).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&dir).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&dir).spawn();
    result.map_err(|e| format!("No se pudo abrir la carpeta: {e}"))?;
    Ok(dir.to_string_lossy().to_string())
}

/// Tipos de audio que Sonora declara abrir (los mismos de `fileAssociations` en tauri.conf.json).
#[cfg(all(unix, not(target_os = "macos")))]
const AUDIO_MIMES: &[&str] = &[
    "audio/mpeg", "audio/x-flac", "audio/flac", "audio/ogg", "audio/mp4", "audio/x-wav", "audio/x-ms-wma",
    "audio/x-mpegurl", "audio/x-scpls",
];

/// «Usar Sonora como reproductor predeterminado». Windows: abre la página de aplicaciones predeterminadas
/// (el sistema no deja que una app se ponga sola). Linux: `xdg-mime default sonora.desktop` para cada tipo de
/// audio; si Sonora no está instalada como aplicación (no hay `sonora.desktop`) lo dice en vez de fingir.
#[tauri::command(async)]
pub fn set_default_player() -> Result<String, String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:defaultapps"])
            .spawn()
            .map_err(|e| format!("No se pudo abrir la configuración de Windows: {e}"))?;
        return Ok("Elige Sonora en la lista de aplicaciones predeterminadas de Windows.".into());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let home = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
        let dirs = [home.join(".local/share/applications"), PathBuf::from("/usr/share/applications"), PathBuf::from("/usr/local/share/applications")];
        let Some(desktop) = ["sonora.desktop", "Sonora.desktop"].into_iter().find(|n| dirs.iter().any(|d| d.join(n).is_file())) else {
            return Err("Sonora no está instalada como aplicación (falta su acceso directo), así que el sistema no la puede ofrecer. Instala el paquete .deb o el AppImage con integración.".into());
        };
        for mime in AUDIO_MIMES {
            let ok = std::process::Command::new("xdg-mime").args(["default", desktop, mime]).status().map(|s| s.success()).unwrap_or(false);
            if !ok {
                return Err("No se pudo cambiar el programa predeterminado (falta el comando xdg-mime).".into());
            }
        }
        return Ok("Listo: Sonora abrirá tus archivos de audio.".into());
    }
    #[allow(unreachable_code)]
    Err("Esta opción no está disponible en este sistema.".into())
}

/// Codifica una ruta como URI `file://` (para pedirle al administrador de archivos que la señale).
#[cfg(all(unix, not(target_os = "macos")))]
fn file_uri(path: &std::path::Path) -> String {
    let mut out = String::from("file://");
    for b in path.to_string_lossy().as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => out.push(*b as char),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

/// "Mostrar en carpeta": abre el administrador de archivos con la canción señalada. En Linux se lo pide
/// por D-Bus (`FileManager1.ShowItems`, que entienden Dolphin, Nautilus, Nemo…); si no responde, abre la
/// carpeta que la contiene.
#[tauri::command(async)]
pub fn reveal_in_folder(path: String) -> Result<(), String> {
    let p = std::path::PathBuf::from(&path);
    if !p.exists() {
        return Err("El archivo ya no está en esa ubicación.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        // `explorer /select,<ruta>` quiere la ruta con barras invertidas y todo en un solo argumento.
        use std::os::windows::process::CommandExt;
        let arg = format!("/select,\"{}\"", path.replace('/', "\\"));
        std::process::Command::new("explorer")
            .raw_arg(arg)
            .spawn()
            .map_err(|e| format!("No se pudo abrir la carpeta: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&p)
            .spawn()
            .map_err(|e| format!("No se pudo abrir la carpeta: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let shown = std::process::Command::new("dbus-send")
            .args([
                "--session",
                "--print-reply",
                "--dest=org.freedesktop.FileManager1",
                "--type=method_call",
                "/org/freedesktop/FileManager1",
                "org.freedesktop.FileManager1.ShowItems",
            ])
            .arg(format!("array:string:{}", file_uri(&p)))
            .arg("string:")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if shown {
            return Ok(());
        }
        let dir = p.parent().map(|d| d.to_path_buf()).unwrap_or(p);
        std::process::Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|e| format!("No se pudo abrir la carpeta: {e}"))?;
        Ok(())
    }
}

// --- "Sincronizar todas" las letras (Configuración → Reproducción) ---------------------------------

static LYRICS_SYNC_CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static LYRICS_SYNC_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Serialize, Clone)]
pub struct LyricsSyncProgress {
    pub done: usize,
    pub total: usize,
    pub written: usize,
}

/// Busca (en internet, si `online`) o arma de forma aproximada (con la letra que ya trae el archivo)
/// la letra de cada canción que todavía no tiene una sincronizada de verdad, y la guarda como `.lrc`
/// junto al archivo. Avisa el avance con el evento `lyrics-sync-progress`; se corta con `cancel_lyrics_sync`.
#[tauri::command]
pub async fn sync_all_lyrics(app: tauri::AppHandle, state: State<'_, AppState>, online: bool) -> Result<LyricsSyncProgress, String> {
    if LYRICS_SYNC_RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Ya se están sincronizando las letras.".into());
    }
    LYRICS_SYNC_CANCEL.store(false, Ordering::SeqCst);
    let rows: Vec<(String, Option<String>, Option<String>, Option<String>, Option<f64>)> = {
        let conn = state.db.lock().unwrap_or_else(|e| e.into_inner());
        let mut stmt = conn
            .prepare("SELECT path, artist, title, album, duration_secs FROM tracks")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .collect();
        rows
    };
    let total = rows.len();
    let rows = Arc::new(rows);
    let next = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let done = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let written = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let mut workers = Vec::new();
    for _ in 0..3 {
        let (rows, next, done, written, app) = (rows.clone(), next.clone(), done.clone(), written.clone(), app.clone());
        workers.push(tauri::async_runtime::spawn(async move {
            loop {
                if LYRICS_SYNC_CANCEL.load(Ordering::SeqCst) {
                    return;
                }
                let i = next.fetch_add(1, Ordering::SeqCst);
                let Some((path, artist, title, album, dur)) = rows.get(i).cloned() else { return };
                let audio = PathBuf::from(&path);
                let local = {
                    let p = audio.clone();
                    tauri::async_runtime::spawn_blocking(move || crate::lyrics::load_local_lyrics(&p)).await.ok().flatten()
                };
                // Ya tiene una letra sincronizada de verdad: no se toca.
                let has_real = local.as_ref().is_some_and(|l| !l.lines.is_empty() && !l.is_synthetic_sync);
                if !has_real {
                    let mut chosen = None;
                    if online {
                        chosen = crate::lyrics::search_online(&audio, artist.as_deref(), title.as_deref(), album.as_deref(), dur)
                            .await
                            .filter(|l| !l.lines.is_empty());
                    }
                    if chosen.is_none() {
                        chosen = local.filter(|l| !l.lines.is_empty());
                    }
                    if let Some(l) = chosen {
                        let text = crate::lyrics::lrc::to_lrc_text(&l);
                        if crate::fsutil::atomic_write(&audio.with_extension("lrc"), text).is_ok() {
                            crate::lyrics::strip_embedded_synced_lyrics(&audio);
                            written.fetch_add(1, Ordering::SeqCst);
                        }
                    }
                }
                let d = done.fetch_add(1, Ordering::SeqCst) + 1;
                if d % 5 == 0 || d == total {
                    let _ = app.emit("lyrics-sync-progress", LyricsSyncProgress { done: d, total, written: written.load(Ordering::SeqCst) });
                }
            }
        }));
    }
    for w in workers {
        let _ = w.await;
    }
    LYRICS_SYNC_RUNNING.store(false, Ordering::SeqCst);
    let result = LyricsSyncProgress { done: done.load(Ordering::SeqCst), total, written: written.load(Ordering::SeqCst) };
    let _ = app.emit("lyrics-sync-progress", result.clone());
    Ok(result)
}

#[tauri::command]
pub fn cancel_lyrics_sync() {
    LYRICS_SYNC_CANCEL.store(true, Ordering::SeqCst);
}

static APP_READY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static PROCESS_START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

/// Anota el momento en que arrancó el proceso (para medir el tiempo de carga).
pub fn mark_process_start() {
    let _ = PROCESS_START.set(std::time::Instant::now());
}

/// Con `SONORA_DEBUG_STARTUP=1` imprime cuánto pasó desde que arrancó el proceso.
pub fn log_startup(stage: &str) {
    if std::env::var_os("SONORA_DEBUG_STARTUP").is_some() {
        if let Some(t) = PROCESS_START.get() {
            eprintln!("[sonora] +{:>5} ms  {stage}", t.elapsed().as_millis());
        }
    }
}

/// Se asegura de que la ventana principal esté a la vista y con el foco. Nace visible y transparente: la
/// pantalla de carga se anima dentro de ella (ver index.html).
pub fn show_main(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    if APP_READY.swap(true, Ordering::SeqCst) {
        return;
    }
    log_startup("la interfaz está lista");
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.set_focus();
    }
}

/// Errores de la interfaz (JavaScript) que nadie atrapó: quedan en `sonora.log` junto a los de Rust,
/// para poder ver qué falló en un equipo que no es éste. Se recorta el texto para no llenar el archivo.
#[tauri::command]
pub fn log_frontend(level: String, message: String) {
    let msg: String = message.chars().take(1500).collect();
    if level == "error" {
        log::error!("[interfaz] {msg}");
    } else {
        log::warn!("[interfaz] {msg}");
    }
}

/// Anota una etapa del arranque de la interfaz (solo con `SONORA_DEBUG_STARTUP=1`).
#[tauri::command]
pub fn startup_log(stage: String) {
    log_startup(&format!("interfaz: {stage}"));
}

/// La interfaz ya dibujó la primera pantalla. La espera mínima para ver completa la animación de carga la
/// hace la propia interfaz, que sabe cuándo empezó.
#[tauri::command]
pub fn app_ready(app: tauri::AppHandle) {
    grow_after_boot(&app);
    show_main(&app);
}

/// Tamaño (lógico) que la ventana tendrá al terminar de cargar, si arrancó achicada (equipos sin compositor).
static BOOT_FINAL_SIZE: Mutex<Option<(f64, f64)>> = Mutex::new(None);

/// Sin compositor la ventana no puede ser transparente: arrancar a pantalla completa sería un cuadrado opaco enorme
/// con la animación de carga en el medio. Se arranca chica (solo la tarjeta de carga) y `grow_after_boot` la agranda.
pub fn shrink_for_boot(app: &tauri::AppHandle, data_dir: &std::path::Path) {
    if get_compositing() {
        return;
    }
    let Some(window) = app.get_webview_window("main") else { return };
    // El tamaño final se calcula (no se lee de la ventana: un cambio de tamaño recién pedido todavía no se refleja).
    let factor = std::fs::read_to_string(data_dir.join("ui_zoom.txt"))
        .ok()
        .and_then(|t| t.trim().parse::<f64>().ok())
        .map(|f| f.clamp(0.5, 3.0))
        .unwrap_or(1.0);
    let (w, h) = fit_to_screen(&window, BASE_WINDOW_SIZE.0 * factor, BASE_WINDOW_SIZE.1 * factor);
    *BOOT_FINAL_SIZE.lock().unwrap_or_else(|e| e.into_inner()) = Some((w, h));
    let _ = window.set_min_size(None::<tauri::LogicalSize<f64>>);
    let _ = window.set_size(tauri::LogicalSize::new(560.0, 340.0));
    place_centered(&window, 560.0, 340.0);
}

fn grow_after_boot(app: &tauri::AppHandle) {
    let Some((w, h)) = BOOT_FINAL_SIZE.lock().unwrap_or_else(|e| e.into_inner()).take() else { return };
    let Some(window) = app.get_webview_window("main") else { return };
    let (min_w, min_h) = fit_to_screen(&window, MAIN_MIN_SIZE.0, MAIN_MIN_SIZE.1);
    let _ = window.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
    let _ = window.set_size(tauri::LogicalSize::new(w, h));
    place_centered(&window, w, h);
}

/// Dónde poner (y de qué tamaño) una ventana para que quede centrada en `center` sin salirse del área
/// de trabajo `area` (x, y, ancho, alto). Todo en píxeles reales.
fn fit_window(center: (i32, i32), size: (u32, u32), area: (i32, i32, u32, u32)) -> ((i32, i32), (u32, u32)) {
    let w = size.0.min(area.2);
    let h = size.1.min(area.3);
    let clamp = |c: i32, len: u32, start: i32, room: u32| (c - len as i32 / 2).clamp(start, start + (room - len) as i32);
    ((clamp(center.0, w, area.0, area.2), clamp(center.1, h, area.1, area.3)), (w, h))
}

/// Cambia el tamaño interior (px reales) de `window` dejándola centrada en `center`, dentro de la pantalla.
fn place_window(window: &tauri::WebviewWindow, center: (i32, i32), size: (u32, u32)) {
    let Ok(Some(monitor)) = window.current_monitor() else {
        let _ = window.set_size(tauri::PhysicalSize::new(size.0, size.1));
        return;
    };
    let area = usable_area(&monitor);
    // El borde invisible de la ventana (sombra) cuenta para la posición, no para el tamaño pedido.
    let extra = match (window.outer_size(), window.inner_size()) {
        (Ok(o), Ok(i)) => (o.width.saturating_sub(i.width), o.height.saturating_sub(i.height)),
        _ => (0, 0),
    };
    let (pos, fitted) = fit_window(center, (size.0 + extra.0, size.1 + extra.1), area);
    let _ = window.set_size(tauri::PhysicalSize::new(fitted.0.saturating_sub(extra.0), fitted.1.saturating_sub(extra.1)));
    let _ = window.set_position(tauri::PhysicalPosition::new(pos.0, pos.1));
}

/// Redimensiona sin que la ventana "salte": el centro se queda donde estaba (antes crecía desde la esquina).
fn resize_around_center(window: &tauri::WebviewWindow, width: f64, height: f64) -> Result<(), String> {
    if window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return window.set_size(tauri::LogicalSize::new(width, height)).map_err(|e| e.to_string());
    }
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let size = ((width * scale).round() as u32, (height * scale).round() as u32);
    match (window.outer_position(), window.outer_size()) {
        (Ok(pos), Ok(old)) => {
            place_window(window, (pos.x + old.width as i32 / 2, pos.y + old.height as i32 / 2), size);
            Ok(())
        }
        _ => window.set_size(tauri::PhysicalSize::new(size.0, size.1)).map_err(|e| e.to_string()),
    }
}

/// Escala de la interfaz: zoom de página de esta ventana (el navegador mide TODO en px de interfaz:
/// mouse, rectángulos, ventana) y, si se pasa, el tamaño de la ventana en el mismo paso. Un solo
/// comando para que cada cuadro de la animación de cambio de escala quede sincronizado.
#[tauri::command]
pub fn set_ui_scale(window: tauri::WebviewWindow, factor: f64, width: Option<f64>, height: Option<f64>) -> Result<(), String> {
    let factor = factor.clamp(0.5, 3.0);
    window.set_zoom(factor).map_err(|e| e.to_string())?;
    if let (Some(w), Some(h)) = (width, height) {
        resize_around_center(&window, w, h)?;
    }
    // La escala de la ventana principal se recuerda en un archivo para aplicarla ANTES de que se
    // dibuje la pantalla de carga (ver `apply_saved_ui_scale`): si se aplicara desde la interfaz, la
    // ventana cambiaría de tamaño en pleno arranque.
    if window.label() == "main" {
        if let Ok(dir) = window.app_handle().path().app_data_dir() {
            let _ = std::fs::write(dir.join("ui_zoom.txt"), factor.to_string());
        }
    }
    Ok(())
}

/// Tamaño base de la ventana normal (el mismo que `BASE_WIDTH/BASE_HEIGHT` de `ui-scale-config.ts`).
const BASE_WINDOW_SIZE: (f64, f64) = (1280.0, 800.0);
static BOOT_UI_ZOOM_BITS: AtomicU64 = AtomicU64::new(0x3FF0_0000_0000_0000); // 1.0

/// Aplica la escala guardada a la ventana principal (zoom + tamaño + centrada) al arrancar, antes de
/// que la pantalla de carga se dibuje. Así no hay saltos de tamaño ni de posición en pleno arranque, y
/// el lienzo de las ondas nace con la densidad de píxeles correcta (no se ve pixelado).
pub fn apply_saved_ui_scale(app: &tauri::AppHandle, data_dir: &std::path::Path) {
    let Some(factor) = std::fs::read_to_string(data_dir.join("ui_zoom.txt"))
        .ok()
        .and_then(|t| t.trim().parse::<f64>().ok())
        .map(|f| f.clamp(0.5, 3.0))
    else {
        return;
    };
    if (factor - 1.0).abs() < 0.001 {
        return;
    }
    let Some(window) = app.get_webview_window("main") else { return };
    if window.set_zoom(factor).is_err() {
        return;
    }
    let (w, h) = fit_to_screen(&window, BASE_WINDOW_SIZE.0 * factor, BASE_WINDOW_SIZE.1 * factor);
    let _ = window.set_size(tauri::LogicalSize::new(w, h));
    place_centered(&window, w, h);
    BOOT_UI_ZOOM_BITS.store(factor.to_bits(), Ordering::SeqCst);
}

/// Alto (lógico) que se deja para la barra de tareas cuando el sistema no dice cuánto ocupa.
const PANEL_RESERVE: f64 = 64.0;

/// Área útil (x, y, ancho, alto) de un monitor, en píxeles reales. En Wayland el «área de trabajo» llega como la
/// pantalla entera, así que se reserva sitio para la barra.
fn usable_area(monitor: &tauri::Monitor) -> (i32, i32, u32, u32) {
    let area = monitor.work_area();
    let mut height = area.size.height;
    if cfg!(target_os = "linux") && height >= monitor.size().height {
        height = height.saturating_sub((PANEL_RESERVE * monitor.scale_factor()).round() as u32);
    }
    (area.position.x, area.position.y, area.size.width, height)
}

/// Espacio libre de la pantalla en píxeles lógicos. `None` si no se puede saber.
fn available_logical(window: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    let monitor = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten())?;
    let (_, _, width, height) = usable_area(&monitor);
    let scale = monitor.scale_factor().max(0.5);
    Some((width as f64 / scale, height as f64 / scale))
}

/// Pone la ventana (de `w`x`h` lógicos) en el centro del espacio útil de su pantalla. `center()` lee el tamaño
/// ANTES de que el cambio de tamaño se aplique y la dejaba fuera de la pantalla.
fn place_centered(window: &tauri::WebviewWindow, w: f64, h: f64) {
    let Some(monitor) = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten()) else {
        let _ = window.center();
        return;
    };
    let (ax, ay, aw, ah) = usable_area(&monitor);
    let scale = monitor.scale_factor().max(0.5);
    let x = ax as f64 / scale + ((aw as f64 / scale) - w) / 2.0;
    let y = ay as f64 / scale + ((ah as f64 / scale) - h) / 2.0;
    let _ = window.set_position(tauri::LogicalPosition::new(x.max(0.0), y.max(0.0)));
}

/// Margen que se deja alrededor de la ventana para que no toque los bordes de la pantalla.
const SCREEN_MARGIN: f64 = 24.0;

/// Tamaños de la ventana principal (mínimo, el mismo de tauri.conf.json) y de la de Configuración.
const MAIN_MIN_SIZE: (f64, f64) = (1040.0, 700.0);
const SETTINGS_SIZE: (f64, f64) = (860.0, 820.0);
const SETTINGS_MIN: (f64, f64) = (560.0, 480.0);

/// Recorta un tamaño pedido para que la ventana entera quepa en el espacio libre `room`.
fn fit_size(want: (f64, f64), room: (f64, f64)) -> (f64, f64) {
    (want.0.min((room.0 - SCREEN_MARGIN).max(320.0)), want.1.min((room.1 - SCREEN_MARGIN).max(240.0)))
}

fn fit_to_screen(window: &tauri::WebviewWindow, w: f64, h: f64) -> (f64, f64) {
    available_logical(window).map_or((w, h), |room| fit_size((w, h), room))
}

/// Ajusta una ventana ya creada a la pantalla en la que está ahora: baja su mínimo y, si no cabe, su tamaño.
pub fn refit_window(window: &tauri::WebviewWindow, min: (f64, f64)) {
    if window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let Some(room) = available_logical(window) else { return };
    let (min_w, min_h) = fit_size(min, room);
    let _ = window.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else { return };
    let size = size.to_logical::<f64>(scale);
    let (w, h) = fit_size((size.width, size.height), room);
    if w < size.width - 1.0 || h < size.height - 1.0 {
        let _ = window.set_size(tauri::LogicalSize::new(w, h));
    }
}

/// Espacio libre para una ventana en la pantalla actual, en píxeles lógicos y con su margen ya descontado.
#[tauri::command]
pub fn get_screen_room(window: tauri::WebviewWindow) -> Option<(f64, f64)> {
    available_logical(&window).map(|(w, h)| (w - SCREEN_MARGIN, h - SCREEN_MARGIN))
}

/// Repone la ventana principal al salir del mini reproductor, recortada a la pantalla. Devuelve el tamaño usado.
#[tauri::command]
pub fn fit_main_window(app: tauri::AppHandle, width: f64, height: f64) -> Result<(f64, f64), String> {
    let window = app.get_webview_window("main").ok_or("no hay ventana principal")?;
    let (w, h) = fit_to_screen(&window, width, height);
    let (min_w, min_h) = fit_to_screen(&window, MAIN_MIN_SIZE.0, MAIN_MIN_SIZE.1);
    window.set_size(tauri::LogicalSize::new(w, h)).map_err(|e| e.to_string())?;
    window.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h))).map_err(|e| e.to_string())?;
    Ok((w, h))
}

/// Al abrir: tamaño y tamaño mínimo de la ventana principal según la pantalla, centrada. El mínimo de la
/// configuración (1040x700) es mayor que algunas pantallas de portátil.
pub fn fit_window_to_screen(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let (w, h) = fit_to_screen(&window, BASE_WINDOW_SIZE.0, BASE_WINDOW_SIZE.1);
    let (min_w, min_h) = fit_to_screen(&window, MAIN_MIN_SIZE.0, MAIN_MIN_SIZE.1);
    let _ = window.set_min_size(Some(tauri::LogicalSize::new(min_w, min_h)));
    if (w, h) != BASE_WINDOW_SIZE {
        let _ = window.set_size(tauri::LogicalSize::new(w, h));
        place_centered(&window, w, h);
    }
}

/// El zoom que ya se aplicó al arrancar (1.0 si no hubo), para que la interfaz no lo repita.
#[tauri::command]
pub fn get_boot_ui_zoom() -> f64 {
    f64::from_bits(BOOT_UI_ZOOM_BITS.load(Ordering::SeqCst))
}

/// Cierra la app de verdad (la interfaz ya terminó su animación de salida).
#[tauri::command]
pub fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

/// Cambia el ícono de la app (ventana, bandeja y accesos directos) sin
/// recompilar. `None` restaura el original. Ver `app_icon.rs`.
#[tauri::command]
pub fn set_custom_icon(app: tauri::AppHandle, state: State<'_, AppState>, source_path: Option<String>) -> Result<String, String> {
    crate::app_icon::apply(&app, &state.data_dir, source_path.as_deref().map(std::path::Path::new))
}

// --- SMTC (extras 1 y 2: controles en la vista previa de la barra de
// tareas + soporte para el modo "multimedia" de KDE Connect) ---
//
// Estos 3 comandos existen en todas las plataformas (el frontend los llama
// siempre, sin `if es Windows`), pero `crate::smtc` solo hace algo de
// verdad en Windows — en el resto son no-ops (ver smtc.rs).

#[tauri::command]
pub fn smtc_update_metadata(title: String, artist: String, album: String, cover_path: Option<String>) {
    media_job(move || {
        if let Err(e) = crate::smtc::update_metadata(&title, &artist, &album, cover_path.as_deref()) {
            log::warn!("No se pudo actualizar la canción en los controles multimedia: {e}");
        }
    });
}

#[tauri::command]
pub fn smtc_set_playing(playing: bool) {
    media_job(move || {
        let _ = crate::smtc::set_playing(playing);
    });
}

#[tauri::command]
pub fn smtc_update_timeline(position_secs: f64, duration_secs: f64) {
    media_job(move || {
        let _ = crate::smtc::update_timeline(position_secs, duration_secs);
    });
}


// Extra 1: ícono de play/pausa del thumbnail toolbar de la barra de
// tareas. A diferencia de los comandos de SMTC de arriba, ITaskbarList3 no
// es Send/Sync (interfaz COM clásica, no un objeto WinRT "ágil"), así que
// la actualización real tiene que marshalearse al hilo principal.
#[tauri::command]
pub fn taskbar_media_set_playing(app: tauri::AppHandle, playing: bool) -> Result<(), String> {
    app.run_on_main_thread(move || {
        if let Err(e) = crate::taskbar_media::set_playing(playing) {
            log::warn!("No se pudo actualizar el thumbnail toolbar: {e}");
        }
    })
    .map_err(|e| e.to_string())
}

// Punto 120: qué botones opcionales (shuffle/repeat), además de los tres
// fijos (anterior/pausa/siguiente), aparecen en la vista previa de la
// barra de tareas — configurable desde Configuración → Reproductor.
#[tauri::command]
pub fn taskbar_media_set_extra_buttons(app: tauri::AppHandle, shuffle: bool, repeat: bool) -> Result<(), String> {
    app.run_on_main_thread(move || {
        if let Err(e) = crate::taskbar_media::set_extra_buttons(shuffle, repeat) {
            log::warn!("No se pudo actualizar los botones extra del thumbnail toolbar: {e}");
        }
    })
    .map_err(|e| e.to_string())
}

// Punto 3/145: si aleatorio/repetir están prendidos o apagados ahora mismo,
// para que sus botones opcionales en la vista previa de la barra de tareas
// se vean distintos (blanco pleno vs. gris tenue) según el estado.
#[tauri::command]
pub fn taskbar_media_set_action_states(app: tauri::AppHandle, shuffle_active: bool, repeat_active: bool) -> Result<(), String> {
    app.run_on_main_thread(move || {
        if let Err(e) = crate::taskbar_media::set_action_states(shuffle_active, repeat_active) {
            log::warn!("No se pudo actualizar el estado de los botones extra del thumbnail toolbar: {e}");
        }
    })
    .map_err(|e| e.to_string())
}

// Punto 3 (ronda H, continuación): pantalla completa hecha a mano con
// Win32 (ver native_fullscreen.rs) en vez del setFullscreen() de Tauri —
// varias rondas intentando arreglar la franja negra del lado de JS no
// alcanzaron, así que se cambia de método entero. Solo tiene sentido en la
// ventana principal (la única con modo cine/F11).
//
// Bug real (reporte del usuario, diagnosticado con números reales): la
// ventana NATIVA queda perfecta — pixel exacto contra el monitor completo
// (confirmado con GetWindowRect/GetMonitorInfo desde afuera) — pero el
// VIEWPORT DEL NAVEGADOR (window.innerWidth/innerHeight, confirmado desde
// la consola de F12) quedaba más chico (16px/9px menos) Y corrido, no
// pegado al borde — el control de WebView2 no se pone al día con el
// tamaño real cuando la ventana se mueve con SetWindowPos por afuera del
// camino normal de Tauri/WRY. Se probó primero "avisarle" a Tauri con
// window.set_size()/set_position() (leyendo su propio outer_size() y
// devolviéndoselo) para que WRY notara el cambio solo — CONTRAPRODUCENTE:
// hizo crecer la ventana NATIVA más allá del monitor (tao debe calcular
// ese tamaño con algo tipo AdjustWindowRectEx asumiendo un marco normal
// que ya no existe) y ni siquiera cambió el hueco. Se probó después fijar
// el tamaño del control a mano con `ICoreWebView2Controller::SetBounds`,
// pero usando `GetClientRect` para saber cuánto pedirle — TAMPOCO cambió
// nada (mismos 3424x1431 de siempre): `GetClientRect`/el cálculo de
// WM_NCCALCSIZE de Tauri/WRY debe seguir descontando margen de un marco
// que ya no existe, sin enterarse de que se lo sacamos en caliente. Ahora
// se usa `GetWindowRect` como fuente del tamaño a pedir (ver
// native_fullscreen::target_webview_bounds) — ya confirmado exacto contra
// el monitor real en un diagnóstico anterior, a diferencia de
// GetClientRect.
#[cfg(windows)]
pub(crate) fn resync_webview_bounds(window: &tauri::WebviewWindow, hwnd: windows::Win32::Foundation::HWND) {
    let Ok(rect) = crate::native_fullscreen::target_webview_bounds(hwnd) else {
        return;
    };
    let _ = window.with_webview(move |webview| {
        #[cfg(windows)]
        unsafe {
            let _ = webview.controller().SetBounds(rect);
        }
    });
}

// Parche Linux: toda la pelea de arriba (franja negra, WebView2 sin
// resincronizar, márgenes invisibles de WM_NCCALCSIZE) es específica del
// manejo de ventana sin bordes de Windows/WRY — en Linux (X11/Wayland) el
// `window.set_fullscreen()` de Tauri de siempre funciona bien sin ninguno
// de esos problemas, así que ahí no hace falta nada del hack de
// `native_fullscreen.rs`: se delega directo a la API cruzada de Tauri.
#[cfg(windows)]
#[tauri::command]
pub fn native_fullscreen_toggle(app: tauri::AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("No se encontró la ventana principal".to_string());
    };
    // HWND envuelve un puntero crudo (`*mut c_void`), que no es `Send` para
    // el compilador aunque un handle de Win32 sea perfectamente seguro de
    // pasar entre hilos como valor (no se derefencia, solo se le pasa a
    // llamadas de la API) — se cruza como isize y se reconstruye adentro.
    let hwnd_raw = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let window_for_thread = window.clone();
    app.run_on_main_thread(move || {
        let hwnd = windows::Win32::Foundation::HWND(hwnd_raw as *mut std::ffi::c_void);
        let result = if crate::native_fullscreen::is_active() {
            crate::native_fullscreen::exit(hwnd)
        } else {
            crate::native_fullscreen::enter(hwnd)
        };
        match result {
            Ok(()) => resync_webview_bounds(&window_for_thread, hwnd),
            Err(e) => log::warn!("Pantalla completa nativa falló: {e}"),
        }
    })
    .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
#[tauri::command]
pub fn native_fullscreen_toggle(app: tauri::AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("No se encontró la ventana principal".to_string());
    };
    let current = window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(!current).map_err(|e| e.to_string())
}

#[cfg(windows)]
#[tauri::command]
pub fn native_fullscreen_exit(app: tauri::AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("No se encontró la ventana principal".to_string());
    };
    let hwnd_raw = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
    let window_for_thread = window.clone();
    app.run_on_main_thread(move || {
        let hwnd = windows::Win32::Foundation::HWND(hwnd_raw as *mut std::ffi::c_void);
        match crate::native_fullscreen::exit(hwnd) {
            Ok(()) => resync_webview_bounds(&window_for_thread, hwnd),
            Err(e) => log::warn!("Pantalla completa nativa (salir) falló: {e}"),
        }
    })
    .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
#[tauri::command]
pub fn native_fullscreen_exit(app: tauri::AppHandle) -> Result<(), String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("No se encontró la ventana principal".to_string());
    };
    window.set_fullscreen(false).map_err(|e| e.to_string())
}

#[cfg(windows)]
#[tauri::command]
pub fn native_fullscreen_is_active() -> bool {
    crate::native_fullscreen::is_active()
}

#[cfg(not(windows))]
#[tauri::command]
pub fn native_fullscreen_is_active(app: tauri::AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or(false)
}

#[derive(Serialize)]
pub struct VisualizerPresetFile {
    pub name: String,
    pub json: String,
}

// Punto 126 (reporte del usuario): botón "abrir carpeta de visualizadores"
// en la config general del modo cine — le pasa el mando al explorador de
// archivos del sistema, igual que si el usuario la abriera a mano, para
// que pueda soltar ahí presets ya convertidos al formato de Butterchurn.
#[tauri::command]
pub fn open_visualizer_presets_folder(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    use tauri_plugin_shell::ShellExt;
    let dir = state.data_dir.join("visualizer_presets");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.shell().open(dir.to_string_lossy().to_string(), None).map_err(|e| e.to_string())
}

// Lee los .json que el usuario haya sumado a mano a esa carpeta — tienen
// que venir ya en el formato que espera Butterchurn (los .milk crudos de
// MilkDrop necesitarían un conversor aparte, que no es lo que hay acá). Se
// devuelve el texto sin parsear: un JSON suelto inválido no tiene que
// tirar abajo el comando entero, alcanza con que el frontend lo descarte.
#[tauri::command(async)]
pub fn list_visualizer_preset_files(state: State<'_, AppState>) -> Result<Vec<VisualizerPresetFile>, String> {
    let dir = state.data_dir.join("visualizer_presets");
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Ok(out);
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Ok(json) = std::fs::read_to_string(&path) {
            out.push(VisualizerPresetFile { name: stem.to_string(), json });
        }
    }
    Ok(out)
}

/// Un solo hilo para lo que va a los controles multimedia de Windows: leer la portada puede tardar (disco,
/// antivirus) y en el hilo de la ventana la dejaba trabada en cada cambio de canción. Al ser uno solo, los
/// avisos llegan en el mismo orden en que salieron.
fn media_job(job: impl FnOnce() + Send + 'static) {
    type Job = Box<dyn FnOnce() + Send>;
    static QUEUE: std::sync::OnceLock<Mutex<std::sync::mpsc::Sender<Job>>> = std::sync::OnceLock::new();
    let queue = QUEUE.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<Job>();
        std::thread::spawn(move || rx.into_iter().for_each(|job| job()));
        Mutex::new(tx)
    });
    let _ = queue.lock().unwrap_or_else(|e| e.into_inner()).send(Box::new(job));
}

/// Copia de las letras en `<Música>/Lyrics` para otros programas (solo Linux). `choice`: `None` = sin elegir.
/// Devuelve si queda activa (sin elegir, depende de que esa carpeta ya exista).
#[tauri::command]
pub fn set_share_lyrics(choice: Option<bool>) -> bool {
    #[cfg(target_os = "linux")]
    {
        crate::mpris::set_share_lyrics(choice);
        crate::mpris::share_lyrics_enabled()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = choice;
        false
    }
}

/// La interfaz cuenta qué suena (pista, letra, modos, volumen) para que otros programas lo vean: MPRIS en
/// Linux, los controles multimedia en Windows y el archivo `now-playing.json` en los dos.
#[tauri::command]
pub fn set_external_media_info(info: serde_json::Value) {
    let Ok(info) = serde_json::from_value::<crate::external_info::ExternalInfo>(info) else { return };
    let for_controls = info.clone();
    media_job(move || {
        if let Err(e) = crate::smtc::apply_info(&for_controls) {
            log::warn!("No se pudieron actualizar los controles multimedia: {e}");
        }
    });
    crate::external_info::set_info(info);
}

// ── Compartir lo que se escucha (scrobble.rs, discord.rs) ──

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrobbleStatus {
    listenbrainz_user: Option<String>,
    /// Servidor propio compatible con ListenBrainz (`None` = el oficial).
    listenbrainz_server: Option<String>,
    lastfm_user: Option<String>,
    /// Se pidió permiso a Last.fm y falta confirmar que ya se aprobó.
    lastfm_waiting: bool,
    discord_on: bool,
    /// La app trae sus propias claves: no hace falta pedirle ninguna al usuario.
    lastfm_built_in: bool,
    discord_built_in: bool,
}

#[tauri::command(async)]
pub fn scrobble_status(state: State<'_, AppState>) -> ScrobbleStatus {
    let accounts = scrobble::load_accounts(&state.data_dir);
    let keys = scrobble::AppKeys::load();
    ScrobbleStatus {
        discord_on: accounts.discord_id(&keys).is_some(),
        lastfm_built_in: keys.lastfm().is_some(),
        discord_built_in: keys.discord().is_some(),
        listenbrainz_user: accounts.listenbrainz_user,
        listenbrainz_server: accounts.listenbrainz_server,
        lastfm_waiting: accounts.lastfm_token.is_some(),
        lastfm_user: accounts.lastfm_user,
    }
}

#[tauri::command]
pub async fn listenbrainz_connect(state: State<'_, AppState>, token: String, server: Option<String>) -> Result<String, String> {
    let token = token.trim().to_string();
    let server = scrobble::normalize_server(&server.unwrap_or_default())?;
    let mut endpoints = scrobble::Endpoints::default();
    if let Some(server) = &server {
        endpoints.listenbrainz = server.clone();
    }
    let user = scrobble::listenbrainz_user(&endpoints, &token).await?;
    let mut accounts = scrobble::load_accounts(&state.data_dir);
    accounts.listenbrainz_token = Some(token);
    accounts.listenbrainz_user = Some(user.clone());
    accounts.listenbrainz_server = server;
    scrobble::save_accounts(&state.data_dir, &accounts)?;
    Ok(user)
}

#[tauri::command(async)]
pub fn listenbrainz_disconnect(state: State<'_, AppState>) -> Result<(), String> {
    let mut accounts = scrobble::load_accounts(&state.data_dir);
    accounts.listenbrainz_token = None;
    accounts.listenbrainz_user = None;
    accounts.listenbrainz_server = None;
    scrobble::save_accounts(&state.data_dir, &accounts)
}

/// Pide permiso a Last.fm y abre en el navegador la página donde el usuario lo aprueba.
#[tauri::command]
pub async fn lastfm_start(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    api_key: Option<String>,
    secret: Option<String>,
) -> Result<(), String> {
    use tauri_plugin_shell::ShellExt;
    let typed = (api_key.unwrap_or_default().trim().to_string(), secret.unwrap_or_default().trim().to_string());
    let (api_key, secret) = scrobble::AppKeys::load().lastfm().unwrap_or(typed);
    let (token, page) = scrobble::lastfm_request(&scrobble::Endpoints::default(), &api_key, &secret).await?;
    let mut accounts = scrobble::load_accounts(&state.data_dir);
    accounts.lastfm_key = Some(api_key);
    accounts.lastfm_secret = Some(secret);
    accounts.lastfm_token = Some(token);
    scrobble::save_accounts(&state.data_dir, &accounts)?;
    #[allow(deprecated)]
    app.shell().open(page, None).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn lastfm_finish(state: State<'_, AppState>) -> Result<String, String> {
    let mut accounts = scrobble::load_accounts(&state.data_dir);
    let (Some(key), Some(secret), Some(token)) =
        (accounts.lastfm_key.clone(), accounts.lastfm_secret.clone(), accounts.lastfm_token.clone())
    else {
        return Err("Primero pulsa Conectar".into());
    };
    let (user, session) = scrobble::lastfm_session(&scrobble::Endpoints::default(), &key, &secret, &token).await?;
    accounts.lastfm_token = None;
    accounts.lastfm_session = Some(session);
    accounts.lastfm_user = Some(user.clone());
    scrobble::save_accounts(&state.data_dir, &accounts)?;
    Ok(user)
}

#[tauri::command(async)]
pub fn lastfm_disconnect(state: State<'_, AppState>) -> Result<(), String> {
    let mut accounts = scrobble::load_accounts(&state.data_dir);
    accounts.lastfm_key = None;
    accounts.lastfm_secret = None;
    accounts.lastfm_token = None;
    accounts.lastfm_session = None;
    accounts.lastfm_user = None;
    scrobble::save_accounts(&state.data_dir, &accounts)
}

#[tauri::command(async)]
pub fn discord_set(state: State<'_, AppState>, enabled: bool, app_id: Option<String>) -> Result<(), String> {
    let keys = scrobble::AppKeys::load();
    let app_id = app_id.map(|id| id.trim().to_string()).filter(|id| !id.is_empty());
    if app_id.as_ref().is_some_and(|id| !(15..=25).contains(&id.len()) || !id.chars().all(|c| c.is_ascii_digit())) {
        return Err("El Application ID son solo números (unas 18 cifras)".into());
    }
    let mut accounts = scrobble::load_accounts(&state.data_dir);
    accounts.discord_enabled = enabled;
    accounts.discord_app_id = app_id;
    scrobble::save_accounts(&state.data_dir, &accounts)?;
    if accounts.discord_id(&keys).is_none() {
        discord::update(None, None);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn discord_presence(state: State<'_, AppState>, presence: Option<discord::Presence>) {
    let app_id = scrobble::load_accounts(&state.data_dir).discord_id(&scrobble::AppKeys::load());
    discord::update(app_id, presence);
}

/// Portada pública de la canción para la tarjeta de Discord (solo si el usuario lo activó; ver `cover_lookup`).
#[tauri::command]
pub async fn discord_cover(artist: String, title: String, album: Option<String>) -> Option<String> {
    crate::cover_lookup::find(&artist, &title, album.as_deref()).await
}

#[tauri::command]
pub async fn scrobble_now_playing(state: State<'_, AppState>, listen: scrobble::Listen) -> Result<(), String> {
    scrobble::now_playing(&scrobble::Endpoints::default(), &state.data_dir, &listen).await;
    Ok(())
}

#[tauri::command]
pub async fn scrobble_listen(state: State<'_, AppState>, listen: scrobble::Listen) -> Result<(), String> {
    scrobble::scrobble(&scrobble::Endpoints::default(), &state.data_dir, listen).await;
    Ok(())
}

#[cfg(test)]
mod window_tests {
    use super::fit_window;

    #[test]
    fn la_ventana_queda_centrada_y_dentro_de_la_pantalla() {
        let area = (0, 0, 1920, 1040);
        // Cabe: centrada donde se pide.
        assert_eq!(fit_window((960, 520), (1280, 800), area), ((320, 120), (1280, 800)));
        // Pegada a un borde: no se sale.
        assert_eq!(fit_window((100, 1000), (1280, 800), area), ((0, 240), (1280, 800)));
        // Más grande que la pantalla (escala 150 % en un equipo chico): se ajusta.
        assert_eq!(fit_window((640, 360), (1920, 1200), (0, 0, 1280, 752)), ((0, 0), (1280, 752)));
        // Segundo monitor a la izquierda (coordenadas negativas).
        assert_eq!(fit_window((-960, 520), (1280, 800), (-1920, 0, 1920, 1040)), ((-1600, 120), (1280, 800)));
    }
}

#[cfg(test)]
mod window_fit_tests {
    use super::*;

    #[test]
    fn el_tamano_inicial_y_el_minimo_caben_en_la_pantalla() {
        for (screen_w, screen_h) in [(1366.0, 768.0), (1280.0, 720.0), (1024.0, 768.0), (1920.0, 1080.0)] {
            for scale in [1.0, 1.25, 1.5] {
                let room = (screen_w / scale, screen_h / scale - PANEL_RESERVE);
                for want in [BASE_WINDOW_SIZE, MAIN_MIN_SIZE, SETTINGS_SIZE, SETTINGS_MIN] {
                    let (w, h) = fit_size(want, room);
                    assert!(w <= room.0 && h <= room.1 && w > 0.0 && h > 0.0, "{want:?} en {room:?} dio {w}x{h}");
                }
            }
        }
        assert_eq!(fit_size(BASE_WINDOW_SIZE, (1920.0, 1016.0)), BASE_WINDOW_SIZE);
    }
}
