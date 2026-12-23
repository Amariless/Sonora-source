-- Esquema de la librería. Diseñado para escanear/consultar rápido incluso
-- con decenas de miles de pistas: índices sobre las columnas por las que se
-- filtra/ordena en la UI (artista, álbum, carpeta) y una tabla separada de
-- "huella" de archivo (mtime + tamaño) para poder hacer re-escaneos
-- incrementales sin releer tags de archivos que no cambiaron.

PRAGMA journal_mode = WAL;      -- mejor concurrencia lectura/escritura
PRAGMA synchronous = NORMAL;    -- balance seguridad/velocidad razonable para este uso
PRAGMA foreign_keys = ON;

-- Hallazgo de auditoría (menor): antes todo este bloque se aplicaba con
-- `execute_batch` sin transacción explícita — si el proceso se interrumpía
-- a mitad de camino (crash, corte de luz) en un primer arranque, podía
-- quedar la base con solo algunas tablas creadas. Las PRAGMA de arriba
-- quedan afuera a propósito (cambiar journal_mode a mitad de una
-- transacción no tiene efecto en SQLite).
BEGIN;

CREATE TABLE IF NOT EXISTS tracks (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    path            TEXT NOT NULL UNIQUE,
    title           TEXT,
    artist          TEXT,
    album           TEXT,
    album_artist    TEXT,
    year            INTEGER,
    genre           TEXT,
    track_number    INTEGER,
    disc_number     INTEGER,
    duration_secs   REAL,
    sample_rate     INTEGER,
    bit_depth       INTEGER,
    channels        INTEGER,
    bitrate_kbps    INTEGER,
    has_cover       INTEGER NOT NULL DEFAULT 0,
    cover_cache_path TEXT,
    -- Punto 5 (ronda H, continuación): rating (0-5) ya escrito en el archivo
    -- por otro reproductor (POPM de ID3v2, campo RATING de Vorbis/MP4...) —
    -- ver library/metadata.rs. NULL = el archivo no traía ninguno.
    embedded_rating INTEGER,
    -- huella para re-escaneo incremental
    file_mtime      INTEGER NOT NULL,
    file_size       INTEGER NOT NULL,
    -- estadísticas de reproducción (para QOL: "más escuchadas", auto-playlists)
    play_count      INTEGER NOT NULL DEFAULT 0,
    last_played_at  INTEGER,
    date_added_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
-- Para saber al vuelo si una portada de la caché la usa alguna otra canción.
CREATE INDEX IF NOT EXISTS idx_tracks_cover ON tracks(cover_cache_path);
CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album);
CREATE INDEX IF NOT EXISTS idx_tracks_genre ON tracks(genre);
CREATE INDEX IF NOT EXISTS idx_tracks_title ON tracks(title);
-- El orden por defecto de la biblioteca (sin filtro) es por fecha de
-- modificación, sin este índice cada apertura de la biblioteca completa
-- ordenaba con un table scan.
CREATE INDEX IF NOT EXISTS idx_tracks_file_mtime ON tracks(file_mtime);
-- Punto 7: orden por defecto alternativo — por fecha de adición a la
-- biblioteca (estable, no cambia si el archivo se re-edita), en vez de por
-- modificación de archivo.
CREATE INDEX IF NOT EXISTS idx_tracks_date_added ON tracks(date_added_at);

CREATE TABLE IF NOT EXISTS playlists (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    source_path TEXT UNIQUE,     -- NULL si es una playlist creada dentro de la app
    format      TEXT NOT NULL CHECK (format IN ('m3u8', 'mbp', 'internal'))
);

CREATE TABLE IF NOT EXISTS playlist_entries (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id    INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
    -- se guarda también la ruta cruda por si el track aún no fue indexado
    raw_path    TEXT NOT NULL,
    position    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_playlist_entries_playlist ON playlist_entries(playlist_id, position);

-- Perfiles de ecualizador guardados por el usuario (además de los presets
-- de fábrica, que viven en un JSON embebido en el binario, ver eq_profiles/).
CREATE TABLE IF NOT EXISTS eq_profiles (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    bands_json  TEXT NOT NULL,       -- [{ "hz": 60, "gain_db": 2.5 }, ...]
    preamp_db   REAL NOT NULL DEFAULT 0,
    is_builtin  INTEGER NOT NULL DEFAULT 0
);

-- Vínculo dispositivo de audio -> perfil de EQ, para el cambio automático
-- del punto 12 (bafle vs auriculares vs modelo específico).
CREATE TABLE IF NOT EXISTS device_eq_bindings (
    device_id       TEXT PRIMARY KEY,   -- id estable que expone el SO para el dispositivo
    device_name     TEXT NOT NULL,
    eq_profile_id   INTEGER NOT NULL REFERENCES eq_profiles(id)
);

CREATE TABLE IF NOT EXISTS settings (
    key     TEXT PRIMARY KEY,
    value   TEXT NOT NULL
);

-- Punto (ronda H): historial real de reproducciones, una fila por cada vez
-- que suena un tema — separado del contador acumulado en tracks.play_count
-- (que nunca dice CUÁNDO sonó cada vez). Sin esto, "Sonora Unwrapped" solo
-- podía mostrar un total de toda la vida; con esto se puede filtrar por
-- período (año) para el reinicio anual + archivo de períodos pasados.
CREATE TABLE IF NOT EXISTS play_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    track_path  TEXT NOT NULL,
    played_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_play_history_played_at ON play_history(played_at);
CREATE INDEX IF NOT EXISTS idx_play_history_track_path ON play_history(track_path);

-- De dónde es cada artista (ver origins.rs). `city` NULL = se buscó y no se halló.
CREATE TABLE IF NOT EXISTS artist_origins (
    artist      TEXT PRIMARY KEY,
    city        TEXT,
    country     TEXT,
    lat         REAL,
    lon         REAL,
    checked_at  INTEGER NOT NULL
);

COMMIT;
