//! Lectura y escritura de playlists .pls (formato "Shoutcast/Winamp", INI
//! simple).
//!
//! Formato de referencia:
//! [playlist]
//! NumberOfEntries=2
//! File1=C:\musica\cancion.mp3
//! Title1=Artista - Título
//! Length1=180
//! File2=...
//! Version=2
//!
//! Punto 1 (ronda H, continuación): el par local/externo PROPIO de Sonora
//! sigue siendo .mbp/.m3u8 (ver mod.rs) — pero una playlist que el usuario
//! importó ya en OTRO formato (.pls acá) ahora se puede seguir editando
//! (agregar/quitar canciones) sin que Sonora la convierta a otra cosa ni
//! tire error al guardar.

use super::m3u8::{Playlist, PlaylistEntry};
use std::collections::HashMap;
use std::path::Path;

pub fn parse(file_path: &Path) -> anyhow::Result<Playlist> {
    let raw = super::read_text_file_lenient(file_path)?;
    let base_dir = file_path.parent().unwrap_or_else(|| Path::new("."));
    let name = file_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Playlist".to_string());

    // key en minúsculas (FileN/TitleN/LengthN) -> valor tal cual, para no
    // depender de que las entradas vengan en orden ni sin huecos.
    let mut kv: HashMap<String, String> = HashMap::new();
    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('[') || line.starts_with(';') {
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            kv.insert(key.trim().to_ascii_lowercase(), value.trim().to_string());
        }
    }

    let declared: usize = kv
        .get("numberofentries")
        .and_then(|s| s.parse().ok())
        .unwrap_or(0)
        // Un valor inflado (archivo dañado o malicioso) no puede pasar de la
        // cantidad de claves que el archivo realmente trae.
        .min(kv.len());
    // Si el .pls no declaraba (o mentía sobre) NumberOfEntries, se sigue
    // buscando FileN correlativo hasta un hueco — más tolerante que
    // confiar ciegamente en ese campo.
    let scan_limit = declared.max(1) + 5;

    let mut entries = Vec::new();
    let mut misses = 0;
    for i in 1..=scan_limit {
        let Some(file) = kv.get(&format!("file{i}")) else {
            misses += 1;
            if i > declared && misses > 3 {
                break;
            }
            continue;
        };
        misses = 0;
        let duration_secs = kv
            .get(&format!("length{i}"))
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|&d| d > 0.0)
            .unwrap_or(-1.0);
        let display_title = kv.get(&format!("title{i}")).cloned();
        entries.push(PlaylistEntry {
            path: resolve_entry_path(file, base_dir),
            duration_secs,
            display_title,
        });
    }

    Ok(Playlist { name, entries })
}

/// Escribe la playlist de vuelta como .pls — rutas absolutas (a diferencia
/// de m3u8::write, .pls no tiene una convención establecida de rutas
/// relativas entre reproductores, así que no vale la pena arriesgarse ahí).
pub fn write(playlist: &Playlist, dest: &Path) -> anyhow::Result<()> {
    let mut out = String::from("[playlist]\n");
    for (i, entry) in playlist.entries.iter().enumerate() {
        let n = i + 1;
        // Hallazgo de auditoría (menor): un título (o ruta) con un salto de
        // línea de verdad adentro escribiría una línea "Key=valor" extra
        // suelta, rompiendo el formato INI del .pls al releerlo.
        out.push_str(&format!("File{n}={}\n", sanitize_line(&entry.path)));
        let title = entry
            .display_title
            .clone()
            .unwrap_or_else(|| Path::new(&entry.path).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default());
        out.push_str(&format!("Title{n}={}\n", sanitize_line(&title)));
        out.push_str(&format!("Length{n}={}\n", entry.duration_secs.round() as i64));
    }
    out.push_str(&format!("NumberOfEntries={}\n", playlist.entries.len()));
    out.push_str("Version=2\n");
    crate::fsutil::atomic_write(dest, out)?;
    Ok(())
}

fn sanitize_line(s: &str) -> String {
    s.replace(['\n', '\r'], " ")
}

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
