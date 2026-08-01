//! Lectura y escritura de playlists .mbp (MusicBee).
//!
//! ⚠️ IMPORTANTE — léeme antes de confiar en este módulo:
//! MusicBee no publica una especificación oficial del formato .mbp, y ha
//! variado ligeramente entre versiones. Es un XML donde el contenido
//! relevante (rutas de archivo) vive dentro de elementos hijos de un nodo
//! raíz tipo `<MusicBeePlaylist>`. Esta implementación es **tolerante**:
//! en vez de asumir nombres de etiqueta exactos, recorre todo el árbol XML
//! y extrae cualquier texto de nodo que "parezca" una ruta de archivo de
//! audio (por extensión conocida). Esto la hace robusta a pequeñas
//! diferencias de esquema entre versiones de MusicBee, pero significa que
//! deberías probarla contra un .mbp real exportado por tu instalación y
//! ajustar `AUDIO_EXTENSIONS` o `looks_like_audio_path` si hace falta.
//!
//! Al escribir, generamos un XML mínimo mantenible por MusicBee (nodo raíz
//! + un elemento `<Track>` por canción). Si tu versión de MusicBee espera
//! nodos adicionales (orden de reproducción manual, colores, etc.), este
//! es el lugar para añadirlos una vez confirmes el esquema real.

use quick_xml::events::{BytesText, Event};
use quick_xml::reader::Reader;
use quick_xml::writer::Writer;
use std::fs;
use std::io::Cursor;
use std::path::Path;

use super::m3u8::{Playlist, PlaylistEntry};
use super::read_text_file_lenient;

const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "wav", "aac", "m4a", "ogg", "opus", "wma", "alac", "aiff", "ape",
];

fn looks_like_audio_path(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    AUDIO_EXTENSIONS
        .iter()
        .any(|ext| lower.ends_with(&format!(".{ext}")))
}

pub fn parse(file_path: &Path) -> anyhow::Result<Playlist> {
    let raw = read_text_file_lenient(file_path)?;
    let name = file_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Playlist".to_string());

    let mut entries = Vec::new();
    let mut xml_failed = false;

    {
        let mut reader = Reader::from_str(&raw);
        reader.config_mut().trim_text(true);
        let mut buf = Vec::new();

        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Text(t)) => {
                    if let Ok(text) = t.unescape() {
                        let text = text.to_string();
                        if looks_like_audio_path(&text) {
                            entries.push(PlaylistEntry {
                                path: text,
                                duration_secs: -1.0,
                                display_title: None,
                            });
                        }
                    }
                }
                // Algunas versiones guardan la ruta como atributo, ej. <Track Path="..."/>
                Ok(Event::Empty(e)) | Ok(Event::Start(e)) => {
                    for attr in e.attributes().flatten() {
                        let val = attr.unescape_value().unwrap_or_default().to_string();
                        if looks_like_audio_path(&val) {
                            entries.push(PlaylistEntry {
                                path: val,
                                duration_secs: -1.0,
                                display_title: None,
                            });
                        }
                    }
                }
                Ok(Event::Eof) => break,
                Err(_) => {
                    // Extra #7: antes esto propagaba el error entero y la
                    // playlist quedaba "No se pudo leer" — pero .mbp de
                    // MusicBee no tiene spec oficial (ver comentario de
                    // arriba) y algunos archivos reales no son XML 100%
                    // estricto (ej. un '&' sin escapar en una ruta). En vez
                    // de abortar, nos quedamos con lo que se pudo leer
                    // hasta acá y completamos abajo con un escaneo de texto
                    // plano que no depende de que el XML esté bien formado.
                    xml_failed = true;
                    break;
                }
                _ => {}
            }
            buf.clear();
        }
    }

    // Fallback/complemento: si el parseo XML falló a mitad de camino, o no
    // encontró ninguna entrada (esquema no contemplado), escaneamos el
    // texto crudo buscando cualquier token que parezca una ruta de audio.
    // Es más tosco que el parseo XML (no entiende estructura), pero es a
    // prueba de tags rotos, '&' sin escapar, o variantes de esquema.
    if xml_failed || entries.is_empty() {
        for token in raw.split(|c: char| "<>\"'\r\n\t".contains(c)) {
            let candidate = token.trim();
            if candidate.is_empty() {
                continue;
            }
            if looks_like_audio_path(candidate) && !entries.iter().any(|e| e.path == candidate) {
                entries.push(PlaylistEntry {
                    path: candidate.to_string(),
                    duration_secs: -1.0,
                    display_title: None,
                });
            }
        }
    }

    if entries.is_empty() {
        anyhow::bail!("No se encontraron canciones en el .mbp (formato no reconocido)");
    }

    Ok(Playlist { name, entries })
}

pub fn write(playlist: &Playlist, dest: &Path) -> anyhow::Result<()> {
    let mut xml_buf = Vec::new();
    {
        let mut writer = Writer::new_with_indent(Cursor::new(&mut xml_buf), b' ', 2);

        writer.write_event(Event::Decl(quick_xml::events::BytesDecl::new(
            "1.0",
            Some("utf-8"),
            None,
        )))?;

        writer
            .create_element("MusicBeePlaylist")
            .with_attribute(("SchemaVersion", "1"))
            .with_attribute(("Name", playlist.name.as_str()))
            .write_inner_content(|w| {
                for entry in &playlist.entries {
                    w.create_element("Track")
                        .write_text_content(BytesText::new(&entry.path))?;
                }
                Ok::<(), quick_xml::Error>(())
            })?;
    }

    fs::write(dest, xml_buf)?;
    Ok(())
}
