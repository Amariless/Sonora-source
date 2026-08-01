pub mod m3u8;
pub mod mbp;
pub mod pls;

pub use m3u8::{Playlist, PlaylistEntry};

use std::path::Path;

/// Punto 2: lectura de texto tolerante a encoding — `fs::read_to_string`
/// exige UTF-8 estricto y tira error con archivos en UTF-16 (común en
/// exports de MusicBee) o con BOM. La usan tanto mbp.rs como m3u8.rs (los
/// .m3u clásicos, a diferencia de .m3u8, tampoco garantizan UTF-8).
pub(crate) fn read_text_file_lenient(file_path: &Path) -> anyhow::Result<String> {
    let bytes = std::fs::read(file_path)?;
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return Ok(String::from_utf8_lossy(rest).into_owned());
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let units: Vec<u16> = rest.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        return Ok(String::from_utf16_lossy(&units));
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = rest.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
        return Ok(String::from_utf16_lossy(&units));
    }
    match String::from_utf8(bytes.clone()) {
        Ok(s) => Ok(s),
        Err(_) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaylistFormat {
    M3u8,
    Mbp,
    /// Punto 109: solo lectura — ver playlist/pls.rs.
    Pls,
}

pub fn detect_format(path: &Path) -> anyhow::Result<PlaylistFormat> {
    match path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) {
        Some(ext) if ext == "m3u8" || ext == "m3u" => Ok(PlaylistFormat::M3u8),
        Some(ext) if ext == "mbp" => Ok(PlaylistFormat::Mbp),
        Some(ext) if ext == "pls" => Ok(PlaylistFormat::Pls),
        other => Err(anyhow::anyhow!("Formato de playlist no soportado: {other:?}")),
    }
}

pub fn load(path: &Path) -> anyhow::Result<Playlist> {
    match detect_format(path)? {
        PlaylistFormat::M3u8 => m3u8::parse(path),
        PlaylistFormat::Mbp => mbp::parse(path),
        PlaylistFormat::Pls => pls::parse(path),
    }
}

pub fn save(playlist: &Playlist, path: &Path) -> anyhow::Result<()> {
    match detect_format(path)? {
        PlaylistFormat::M3u8 => m3u8::write(playlist, path, true),
        PlaylistFormat::Mbp => mbp::write(playlist, path),
        PlaylistFormat::Pls => pls::write(playlist, path),
    }
}

/// Escanea un directorio recursivamente en busca de archivos .m3u8/.m3u/.mbp/.pls.
pub fn scan_playlists_dir(dir: &Path) -> Vec<std::path::PathBuf> {
    walkdir::WalkDir::new(dir)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter(|e| {
            matches!(
                e.path().extension().and_then(|x| x.to_str()).map(|s| s.to_ascii_lowercase()),
                Some(ext) if ext == "m3u8" || ext == "m3u" || ext == "mbp" || ext == "pls"
            )
        })
        .map(|e| e.path().to_path_buf())
        .collect()
}
