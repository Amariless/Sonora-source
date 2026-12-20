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
    // El ícono y el color viven en el propio archivo (ver `PlaylistMeta`): los escritores arman el archivo
    // de cero, así que se lee antes y se vuelve a poner después.
    let meta = read_meta(path);
    match detect_format(path)? {
        PlaylistFormat::M3u8 => m3u8::write(playlist, path, true)?,
        PlaylistFormat::Mbp => mbp::write(playlist, path)?,
        PlaylistFormat::Pls => return pls::write(playlist, path),
    }
    if meta.icon.is_some() || meta.color.is_some() {
        write_meta(path, &meta)?;
    }
    Ok(())
}

/// Ícono y color de una playlist, guardados dentro de su archivo para que viajen con él:
/// en .m3u8 como comentarios `#SONORA:ICON=nombre` y `#SONORA:COLOR=#rrggbb` (los otros reproductores ignoran
/// los comentarios que no conocen) y en .mbp como atributos `SonoraIcon` / `SonoraColor` del nodo raíz XML.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct PlaylistMeta {
    pub icon: Option<String>,
    pub color: Option<String>,
}

fn clean_meta(v: &str) -> Option<String> {
    let v = v.trim();
    let ok = !v.is_empty() && v.len() <= 32 && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '#' || c == '-' || c == '_');
    ok.then(|| v.to_string())
}

pub fn read_meta(path: &Path) -> PlaylistMeta {
    let mut meta = PlaylistMeta::default();
    let Ok(raw) = read_text_file_lenient(path) else { return meta };
    match detect_format(path) {
        Ok(PlaylistFormat::M3u8) => {
            for line in raw.lines().map(str::trim) {
                if let Some(v) = line.strip_prefix("#SONORA:ICON=") {
                    meta.icon = clean_meta(v);
                } else if let Some(v) = line.strip_prefix("#SONORA:COLOR=") {
                    meta.color = clean_meta(v);
                }
            }
        }
        Ok(PlaylistFormat::Mbp) => {
            if let Some(start) = raw.find("<MusicBeePlaylist") {
                if let Some(len) = raw[start..].find('>') {
                    let tag = &raw[start..start + len];
                    meta.icon = xml_attr(tag, "SonoraIcon").and_then(|v| clean_meta(&v));
                    meta.color = xml_attr(tag, "SonoraColor").and_then(|v| clean_meta(&v));
                }
            }
        }
        _ => {}
    }
    meta
}

fn xml_attr(tag: &str, name: &str) -> Option<String> {
    let key = format!("{name}=\"");
    let at = tag.find(&key)? + key.len();
    let end = tag[at..].find('"')?;
    Some(tag[at..at + end].to_string())
}

/// Escribe el ícono y el color en el archivo (los vacíos se quitan), sin tocar nada más.
pub fn write_meta(path: &Path, meta: &PlaylistMeta) -> anyhow::Result<()> {
    let icon = meta.icon.as_deref().and_then(clean_meta);
    let color = meta.color.as_deref().and_then(clean_meta);
    let raw = read_text_file_lenient(path)?;
    let out = match detect_format(path)? {
        PlaylistFormat::M3u8 => {
            let mut lines: Vec<&str> = raw
                .lines()
                .filter(|l| !l.trim().starts_with("#SONORA:ICON=") && !l.trim().starts_with("#SONORA:COLOR="))
                .collect();
            let at = lines.iter().position(|l| l.trim().starts_with("#EXTM3U")).map(|i| i + 1).unwrap_or(0);
            let (i_line, c_line) = (icon.map(|v| format!("#SONORA:ICON={v}")), color.map(|v| format!("#SONORA:COLOR={v}")));
            let mut at = at;
            for l in [i_line.as_deref(), c_line.as_deref()].into_iter().flatten() {
                lines.insert(at, l);
                at += 1;
            }
            let mut text = lines.join("\n");
            text.push('\n');
            text
        }
        PlaylistFormat::Mbp => {
            let Some(start) = raw.find("<MusicBeePlaylist") else { anyhow::bail!("no es un .mbp en XML") };
            let Some(len) = raw[start..].find('>') else { anyhow::bail!("no es un .mbp en XML") };
            let tag_end = start + len;
            let self_close = raw[..tag_end].ends_with('/');
            let tag_end_attrs = if self_close { tag_end - 1 } else { tag_end };
            let mut tag = raw[start..tag_end_attrs].to_string();
            for name in ["SonoraIcon", "SonoraColor"] {
                let key = format!(" {name}=\"");
                if let Some(a) = tag.find(&key) {
                    if let Some(e) = tag[a + key.len()..].find('"') {
                        tag.replace_range(a..a + key.len() + e + 1, "");
                    }
                }
            }
            if let Some(v) = &icon {
                tag.push_str(&format!(" SonoraIcon=\"{v}\""));
            }
            if let Some(v) = &color {
                tag.push_str(&format!(" SonoraColor=\"{v}\""));
            }
            format!("{}{}{}", &raw[..start], tag, &raw[tag_end_attrs..])
        }
        PlaylistFormat::Pls => return Ok(()),
    };
    crate::fsutil::atomic_write(path, out)?;
    Ok(())
}

#[cfg(test)]
mod meta_tests {
    use super::*;

    fn temp(name: &str, body: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("sonora-meta-{}-{name}", std::process::id()));
        std::fs::write(&p, body).unwrap();
        p
    }

    #[test]
    fn m3u8_guarda_icono_y_color_y_sobrevive_a_guardar() {
        let f = temp("a.m3u8", "#EXTM3U\n#EXTINF:10,A - B\nB.mp3\n");
        write_meta(&f, &PlaylistMeta { icon: Some("heart".into()), color: Some("#ff0066".into()) }).unwrap();
        let text = std::fs::read_to_string(&f).unwrap();
        assert!(text.starts_with("#EXTM3U\n#SONORA:ICON=heart\n#SONORA:COLOR=#ff0066\n#EXTINF"));
        let pl = load(&f).unwrap();
        assert_eq!(pl.entries.len(), 1);
        save(&pl, &f).unwrap();
        assert_eq!(read_meta(&f), PlaylistMeta { icon: Some("heart".into()), color: Some("#ff0066".into()) });
        write_meta(&f, &PlaylistMeta::default()).unwrap();
        assert!(!std::fs::read_to_string(&f).unwrap().contains("ICON"));
    }

    #[test]
    fn mbp_guarda_icono_y_color_sin_romper_las_rutas() {
        let f = temp("b.mbp", "<?xml version=\"1.0\"?>\n<MusicBeePlaylist SchemaVersion=\"1\" Name=\"x\">\n<Track>/m/a.mp3</Track>\n</MusicBeePlaylist>\n");
        write_meta(&f, &PlaylistMeta { icon: Some("moon".into()), color: Some("#123456".into()) }).unwrap();
        assert_eq!(read_meta(&f), PlaylistMeta { icon: Some("moon".into()), color: Some("#123456".into()) });
        assert_eq!(load(&f).unwrap().entries.len(), 1);
        let pl = load(&f).unwrap();
        save(&pl, &f).unwrap();
        assert_eq!(read_meta(&f).icon.as_deref(), Some("moon"));
        write_meta(&f, &PlaylistMeta { icon: None, color: Some("#123456".into()) }).unwrap();
        assert_eq!(read_meta(&f).icon, None);
        assert_eq!(read_meta(&f).color.as_deref(), Some("#123456"));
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
