//! Lectura y escritura de playlists .m3u8 (Extended M3U, UTF-8).
//!
//! Formato de referencia:
//! #EXTM3U
//! #EXTINF:<duración_segundos>,<artista> - <título>
//! <ruta o URI del archivo>

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistEntry {
    /// Ruta absoluta o relativa tal como aparece en el archivo.
    pub path: String,
    /// Duración en segundos, si venía en el #EXTINF (-1 si se desconoce).
    /// f64 y no i64 a propósito: el frontend maneja duraciones reales con
    /// decimales (ej. 154.968s), y forzarlo a entero rompía el guardado.
    pub duration_secs: f64,
    /// Texto "Artista - Título" tal cual venía en el #EXTINF, si existe.
    pub display_title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Playlist {
    pub name: String,
    pub entries: Vec<PlaylistEntry>,
}

pub fn parse(file_path: &Path) -> anyhow::Result<Playlist> {
    let raw = super::read_text_file_lenient(file_path)?;
    let base_dir = file_path.parent().unwrap_or_else(|| Path::new("."));
    let name = file_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Playlist".to_string());

    let mut entries = Vec::new();
    let mut pending_duration: f64 = -1.0;
    let mut pending_title: Option<String> = None;

    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("#EXTM3U") {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXTINF:") {
            // "<duración>,<artista> - <título>"
            if let Some((dur_str, title)) = rest.split_once(',') {
                pending_duration = dur_str.trim().parse::<f64>().unwrap_or(-1.0);
                pending_title = Some(title.trim().to_string());
            }
            continue;
        }
        if line.starts_with('#') {
            // Otras extensiones (#EXTGRP, #EXT-X-*, etc.) — se ignoran por ahora.
            continue;
        }

        // Línea de ruta / URI real.
        let resolved = resolve_entry_path(line, base_dir);
        entries.push(PlaylistEntry {
            path: resolved,
            duration_secs: pending_duration,
            display_title: pending_title.take(),
        });
        pending_duration = -1.0;
    }

    Ok(Playlist { name, entries })
}

/// Convierte una ruta relativa del m3u8 en una ruta resuelta contra el directorio
/// de la playlist. Las URIs (http://, file://) se dejan intactas.
fn resolve_entry_path(entry: &str, base_dir: &Path) -> String {
    if entry.contains("://") {
        return entry.to_string();
    }
    // Playlists hechas en Windows traen rutas relativas con "\" — en Linux
    // son un nombre de archivo raro; se las convierte a "/".
    let normalized;
    let entry = if !cfg!(windows) && entry.contains('\\') && !entry.contains(':') {
        normalized = entry.replace('\\', "/");
        normalized.as_str()
    } else {
        entry
    };
    let p = Path::new(entry);
    if p.is_absolute() {
        entry.to_string()
    } else {
        base_dir.join(p).to_string_lossy().to_string()
    }
}

/// Escribe la playlist a disco. Las rutas se guardan relativas al archivo
/// destino cuando `relative_paths` es true (más portable si se mueve la
/// carpeta de música junto con la playlist).
pub fn write(playlist: &Playlist, dest: &Path, relative_paths: bool) -> anyhow::Result<()> {
    let base_dir = dest.parent().unwrap_or_else(|| Path::new("."));
    let mut out = String::from("#EXTM3U\n");
    // Las marcas "#SONORA:…" que ya tuviera el archivo se conservan. El resto de comentarios no: en concreto
    // "#ATELIER", que Atelier usa para saber que la lista es suya y puede sobrescribirla. Una lista editada aquí
    // pasa a ser del usuario.
    if let Ok(previous) = super::read_text_file_lenient(dest) {
        for line in previous.lines().map(str::trim).filter(|l| l.starts_with("#SONORA:")) {
            out.push_str(line);
            out.push('\n');
        }
    }

    for entry in &playlist.entries {
        let dur = entry.duration_secs.round() as i64;
        let title = entry
            .display_title
            .clone()
            .unwrap_or_else(|| Path::new(&entry.path)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default());
        // Hallazgo de auditoría (menor): un título (o ruta) con un salto de
        // línea de verdad adentro escribiría una línea extra sin el prefijo
        // "#EXTINF:"/fuera de lugar, rompiendo el parseo del archivo entero
        // al releerlo.
        let title = sanitize_line(&title);
        out.push_str(&format!("#EXTINF:{},{}\n", dur, title));

        let path_out = if relative_paths && !entry.path.contains("://") {
            pathdiff(&PathBuf::from(&entry.path), base_dir)
        } else {
            entry.path.clone()
        };
        out.push_str(&sanitize_line(&path_out));
        out.push('\n');
    }

    crate::fsutil::atomic_write(dest, out)?;
    Ok(())
}

fn sanitize_line(s: &str) -> String {
    s.replace(['\n', '\r'], " ")
}

fn pathdiff(target: &Path, base: &Path) -> String {
    match target.strip_prefix(base) {
        Ok(rel) => rel.to_string_lossy().to_string(),
        Err(_) => target.to_string_lossy().to_string(),
    }
}

/// Marca que pide tratar las canciones de la lista como favoritas (la escribe Atelier en sus «Me gusta»).
const FAVORITES_MARK: &str = "#SONORA:FAVORITES";

/// Quita "." y ".." sin tocar el disco, para que la ruta coincida con la que tiene la biblioteca.
fn tidy_path(path: &str) -> String {
    let mut out = PathBuf::new();
    for part in Path::new(path).components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out.to_string_lossy().to_string()
}

/// Rutas de las canciones de una lista marcada como favoritas; vacío si no lleva la marca.
pub fn favorite_entries(file: &Path) -> Vec<String> {
    let Ok(raw) = super::read_text_file_lenient(file) else { return Vec::new() };
    if !raw.lines().take(20).any(|l| l.trim() == FAVORITES_MARK) {
        return Vec::new();
    }
    let Ok(list) = parse(file) else { return Vec::new() };
    list.entries.iter().filter(|e| !e.path.contains("://")).map(|e| tidy_path(&e.path)).collect()
}

#[cfg(test)]
mod favorites_tests {
    use super::*;

    fn temp(name: &str, body: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sonora-fav-{}-{name}", std::process::id()));
        std::fs::create_dir_all(dir.join("listas")).unwrap();
        let file = dir.join("listas").join("Me gusta.m3u8");
        std::fs::write(&file, body).unwrap();
        file
    }

    #[test]
    fn solo_las_listas_marcadas_dan_favoritas() {
        let marked = temp("marked", "#EXTM3U\n#ATELIER\n#SONORA:FAVORITES\n#EXTINF:10,A - B\n../Musica/A/B.mp3\n");
        let found = favorite_entries(&marked);
        assert_eq!(found.len(), 1);
        assert!(found[0].ends_with("B.mp3") && !found[0].contains(".."), "{found:?}");
        let plain = temp("plain", "#EXTM3U\n#EXTINF:10,A - B\n../Musica/A/B.mp3\n");
        assert!(favorite_entries(&plain).is_empty());
    }

    #[test]
    fn al_reescribir_queda_la_marca_de_sonora_y_no_la_de_atelier() {
        let file = temp("rewrite", "#EXTM3U\n#ATELIER\n#SONORA:FAVORITES\n#EXTINF:10,A - B\nB.mp3\n");
        let list = parse(&file).unwrap();
        write(&list, &file, true).unwrap();
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.contains("#SONORA:FAVORITES"));
        assert!(!text.contains("#ATELIER"));
        assert_eq!(favorite_entries(&file).len(), 1);
    }
}
