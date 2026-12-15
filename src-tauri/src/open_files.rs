//! Abrir archivos desde afuera de la app (doble clic en un .mp3 del
//! administrador de archivos, "Abrir con Sonora", Sonora como reproductor
//! predeterminado): los archivos llegan como argumentos del programa — al
//! arrancar, o a través de la instancia que ya está abierta (ver el plugin
//! de instancia única en `lib.rs`).

use crate::commands::{AppState, TrackRow};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

/// Archivos pedidos en la línea de comandos de ESTE arranque, a la espera de
/// que la interfaz los reclame con `take_launch_files`.
pub struct LaunchFiles(pub Mutex<Vec<String>>);

const PLAYLIST_EXTENSIONS: &[&str] = &["m3u", "m3u8", "pls"];
const EXTRA_AUDIO_EXTENSIONS: &[&str] = &["mpc", "spx", "mka", "wv"];

fn is_openable(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()) else {
        return false;
    };
    crate::db::scanner::AUDIO_EXTENSIONS.contains(&ext.as_str())
        || PLAYLIST_EXTENSIONS.contains(&ext.as_str())
        || EXTRA_AUDIO_EXTENSIONS.contains(&ext.as_str())
}

/// De los argumentos del programa saca los archivos de audio/playlist que
/// existen (acepta rutas normales y `file://` URI, como las que mandan
/// algunos administradores de archivos).
pub fn files_from_args(args: &[String], cwd: Option<&str>) -> Vec<String> {
    let mut out = Vec::new();
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        let raw = match arg.strip_prefix("file://") {
            Some(rest) => percent_encoding::percent_decode_str(rest).decode_utf8_lossy().into_owned(),
            None => arg.clone(),
        };
        let mut path = PathBuf::from(&raw);
        if path.is_relative() {
            if let Some(cwd) = cwd {
                path = Path::new(cwd).join(path);
            }
        }
        if path.is_file() && is_openable(&path) {
            out.push(path.to_string_lossy().into_owned());
        }
    }
    out
}

#[derive(serde::Serialize)]
pub struct Dropped {
    files: Vec<String>,
    folders: Vec<String>,
}

/// Separa lo que se soltó sobre la ventana: archivos que se pueden reproducir y carpetas. Lo demás
/// (una foto, un documento) se ignora.
#[tauri::command(async)]
pub fn classify_dropped(paths: Vec<String>) -> Dropped {
    let mut dropped = Dropped { files: Vec::new(), folders: Vec::new() };
    for path in paths {
        let p = Path::new(&path);
        if p.is_dir() {
            dropped.folders.push(path);
        } else if p.is_file() && is_openable(p) {
            dropped.files.push(path);
        }
    }
    dropped
}

#[tauri::command]
pub fn take_launch_files(state: State<'_, LaunchFiles>) -> Vec<String> {
    state.0.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or_default()
}

/// La canción de un archivo cualquiera: si está en la biblioteca, su fila de
/// siempre; si no (un archivo suelto que se abrió desde afuera), una fila
/// armada al vuelo con sus etiquetas y sin id propio (`id` negativo) — no se
/// agrega a la biblioteca.
#[tauri::command(async)]
pub fn get_track_for_file(state: State<'_, AppState>, path: String) -> Result<Option<TrackRow>, String> {
    if let Some(row) = crate::commands::get_track_by_path(state.clone(), path.clone())? {
        return Ok(Some(row));
    }
    let file = PathBuf::from(&path);
    if !file.is_file() {
        return Ok(None);
    }
    let meta = crate::library::metadata::read_metadata(&file).map_err(|e| e.to_string())?;
    let mtime = std::fs::metadata(&file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let cover = crate::library::metadata::extract_cover_to_cache(&file, &state.data_dir.join("cover_cache"))
        .ok()
        .flatten()
        .map(|p| p.to_string_lossy().into_owned());
    Ok(Some(TrackRow {
        id: -1,
        path,
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        year: meta.year,
        genre: meta.genre,
        duration_secs: meta.duration_secs,
        sample_rate: meta.sample_rate,
        bit_depth: meta.bit_depth.map(|b| b as u32),
        bitrate_kbps: meta.bitrate_kbps,
        cover_cache_path: cover,
        play_count: 0,
        file_mtime: mtime,
        date_added_at: mtime,
        album_artist: meta.album_artist,
        last_played_at: None,
        embedded_rating: meta.embedded_rating,
    }))
}
