//! Extracción de metadata de archivos de audio: tags, portada embebida y
//! letra embebida (campo USLT/LYRICS, si el archivo lo trae).

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::Accessor;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct TrackMetadata {
    pub path: String,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub year: Option<i32>,
    pub genre: Option<String>,
    pub track_number: Option<u32>,
    pub disc_number: Option<u32>,
    pub duration_secs: f64,
    pub bit_depth: Option<u8>,
    pub sample_rate: Option<u32>,
    pub channels: Option<u8>,
    pub bitrate_kbps: Option<u32>,
    /// Letra embebida en el propio archivo (si existe). Si no, el módulo de
    /// `lyrics` intentará buscar un .lrc externo o consultar una fuente en línea.
    pub embedded_lyrics: Option<String>,
    /// La portada NO se guarda en la base de datos como blob (sería lento
    /// con librerías grandes); se extrae bajo demanda y se cachea en disco
    /// como archivo aparte. Ver `extract_cover_to_cache`.
    pub has_embedded_cover: bool,
    /// Punto 5 (ronda H, continuación): rating (0-5 estrellas) que otro
    /// reproductor (Windows Media Player, MediaMonkey, MP3Tag, foobar2000...)
    /// ya haya escrito en el archivo mismo — antes Sonora solo conocía
    /// ratings puestos a mano DENTRO de la app (localStorage), ignorando
    /// cualquiera que ya viniera del archivo. Ver `parse_embedded_rating`.
    pub embedded_rating: Option<u8>,
}

/// Mismo patrón que `catch_id3_panic` en `lyrics/mod.rs` (ver el comentario
/// grande ahí para el bug real que motiva esto). `lofty` puede entrar en
/// pánico igual que `id3` con archivos con tags corruptos — y esto corre
/// durante `scan_library`, con el mutex de la conexión a la base tomado
/// (ver `db::scanner::scan_library`): sin esto, un solo archivo con tags
/// rotos deja ese mutex envenenado para el resto de la sesión (cualquier
/// comando que toque la base, incluida la búsqueda, empieza a fallar).
fn catch_lofty_panic<T>(path: &Path, f: impl FnOnce() -> T + std::panic::UnwindSafe) -> Option<T> {
    match std::panic::catch_unwind(f) {
        Ok(v) => Some(v),
        Err(_) => {
            // `log::warn!` sin logger inicializado no imprime nada — `eprintln!`
            // sí llega siempre a stderr.
            eprintln!(
                "[sonora] El crate lofty entró en pánico procesando las etiquetas de '{}' (datos de metadata corruptos); se lo salta.",
                path.display()
            );
            None
        }
    }
}

pub fn read_metadata(path: &Path) -> anyhow::Result<TrackMetadata> {
    catch_lofty_panic(path, move || read_metadata_inner(path)).unwrap_or_else(|| {
        Err(anyhow::anyhow!(
            "panic de lofty al leer metadata de '{}'",
            path.display()
        ))
    })
}

fn read_metadata_inner(path: &Path) -> anyhow::Result<TrackMetadata> {
    let tagged = Probe::open(path)?.read()?;
    let properties = tagged.properties();

    let mut meta = TrackMetadata {
        path: path.to_string_lossy().to_string(),
        duration_secs: properties.duration().as_secs_f64(),
        sample_rate: properties.sample_rate(),
        channels: properties.channels().map(|c| c as u8),
        bitrate_kbps: properties.audio_bitrate(),
        // lofty no siempre expone bit_depth uniforme entre formatos; se
        // rellena a nivel de decodificador (symphonia) en tiempo de
        // reproducción si aquí viene None.
        bit_depth: None,
        ..Default::default()
    };

    if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
        meta.title = tag.title().map(|s| s.to_string());
        meta.artist = tag.artist().map(|s| s.to_string());
        meta.album = tag.album().map(|s| s.to_string());
        meta.genre = tag.genre().map(|s| s.to_string());
        meta.year = tag.year().map(|y| y as i32);
        meta.track_number = tag.track();
        meta.disc_number = tag.disk();
        meta.has_embedded_cover = !tag.pictures().is_empty();

        // Letra: distintos formatos usan distintas claves custom; lofty
        // expone `get_string` genérico por ItemKey::Lyrics en la mayoría de tags.
        meta.embedded_lyrics = tag
            .get_string(&lofty::tag::ItemKey::Lyrics)
            .map(|s| s.to_string());

        meta.embedded_rating = parse_embedded_rating(tag);
    }

    // Punto 5 (ronda H, repesca): confirmado leyendo el código fuente de
    // lofty 0.21 a mano (no está documentado en ningún lado) — un frame
    // POPM de ID3v2 (MP3) NUNCA llega al `Tag` genérico de arriba. lofty
    // lo descarta por completo al convertir el `Id3v2Tag` interno al `Tag`
    // cross-formato (línea de comentario en su propio código dice
    // "se guarda como ItemValue::Binary", pero eso quedó desactualizado —
    // en esta versión ni siquiera eso). La única forma real de leerlo es
    // releer el archivo como `MpegFile` concreto y sacar el frame
    // `Frame::Popularimeter` directo, sin pasar por la abstracción
    // genérica. Se verificó con un archivo real (Radiohead, tageado por
    // MusicBee: POPM con email "MusicBee" y rating crudo 255 = 5 estrellas).
    if meta.embedded_rating.is_none() {
        meta.embedded_rating = read_mp3_popm_rating(path);
    }

    // Sin etiqueta de título, el nombre del archivo hace de título: una canción sin ninguna etiqueta
    // quedaba sin nombre en la lista (y la búsqueda la descartaba, ni siquiera aparecía).
    if meta.title.as_deref().map_or(true, |t| t.trim().is_empty()) {
        meta.title = title_from_file(path);
    }

    Ok(meta)
}

/// El nombre del archivo sin la extensión.
pub fn title_from_file(path: &Path) -> Option<String> {
    path.file_stem().map(|s| s.to_string_lossy().into_owned())
}

/// Rating (0-5 estrellas) embebido en el archivo, si el reproductor que lo
/// etiquetó escribió alguno, para los formatos donde SÍ llega al `Tag`
/// genérico de lofty (Vorbis comments de FLAC/OGG, MP4) — todos mapeados a
/// `ItemKey::Popularimeter` como texto libre, sin convención única: puede
/// venir como 0-5, como porcentaje 0-100, o como el mismo byte 0-255 que
/// usa POPM. Se infiere por el rango del número. El caso de MP3/ID3v2
/// (frame POPM real) NO pasa por acá — ver `read_mp3_popm_rating`.
fn parse_embedded_rating(tag: &lofty::tag::Tag) -> Option<u8> {
    use lofty::tag::{ItemKey, ItemValue};
    let item = tag.items().find(|i| *i.key() == ItemKey::Popularimeter)?;
    match item.value() {
        ItemValue::Text(s) => normalize_rating_number(s.trim().parse().ok()?),
        ItemValue::Binary(bytes) => {
            let null_pos = bytes.iter().position(|&b| b == 0)?;
            let raw = *bytes.get(null_pos + 1)?;
            Some(popm_byte_to_stars(raw))
        }
        _ => None,
    }
}

/// Lee el frame POPM directo del `Id3v2Tag` CONCRETO de un MP3 — el único
/// camino que de verdad expone `rating: u8` (ver comentario grande arriba).
/// Vuelve a abrir el archivo (además de la lectura genérica de más arriba)
/// porque `Probe::read()` ya "gastó" la conversión genérica y no hay forma
/// de recuperar el `Id3v2Tag` concreto desde ahí — el costo extra de I/O
/// solo se paga en el escaneo (no en cada reproducción), así que no
/// importa demasiado.
fn read_mp3_popm_rating(path: &Path) -> Option<u8> {
    use lofty::config::ParseOptions;
    use lofty::id3::v2::Frame;
    use lofty::mpeg::MpegFile;

    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if ext != "mp3" {
        return None;
    }
    let mut file = std::fs::File::open(path).ok()?;
    let mpeg = MpegFile::read_from(&mut file, ParseOptions::new()).ok()?;
    let id3v2 = mpeg.id3v2()?;
    for frame in id3v2 {
        if let Frame::Popularimeter(popm) = frame {
            return Some(popm_byte_to_stars(popm.rating));
        }
    }
    None
}

fn normalize_rating_number(n: f64) -> Option<u8> {
    if n <= 0.0 {
        return Some(0);
    }
    let stars = if n <= 5.0 {
        n.round() as u8
    } else if n <= 100.0 {
        (n / 20.0).round() as u8
    } else {
        popm_byte_to_stars(n.round().clamp(0.0, 255.0) as u8)
    };
    Some(stars.min(5))
}

fn popm_byte_to_stars(byte: u8) -> u8 {
    match byte {
        0 => 0,
        1..=31 => 1,
        32..=95 => 2,
        96..=159 => 3,
        160..=223 => 4,
        _ => 5,
    }
}

/// Escribe metadata editable desde la UI (punto 46: "Editar" en el menú
/// contextual). Los campos en `None` no se tocan. Si el archivo no tenía
/// tag todavía, se crea uno del tipo por defecto para ese formato.
///
/// ⚠️ No se pudo compilar/probar en este entorno (sin Rust instalado) — es
/// la parte más sensible a diferencias de versión de `lofty`. Si tira un
/// error de tipos al compilar, pegalo tal cual: es un solo lugar acotado
/// para corregir.
pub fn write_metadata(
    path: &Path,
    title: Option<&str>,
    artist: Option<&str>,
    album: Option<&str>,
    year: Option<i32>,
    genre: Option<&str>,
) -> anyhow::Result<()> {
    use lofty::config::WriteOptions;
    use lofty::tag::{Accessor, Tag};

    let mut tagged_file = Probe::open(path)?.read()?;

    if tagged_file.primary_tag().is_none() {
        let tag_type = tagged_file.primary_tag_type();
        tagged_file.insert_tag(Tag::new(tag_type));
    }
    let tag = tagged_file
        .primary_tag_mut()
        .ok_or_else(|| anyhow::anyhow!("No se pudo crear un tag para este archivo"))?;

    if let Some(t) = title {
        tag.set_title(t.to_string());
    }
    if let Some(a) = artist {
        tag.set_artist(a.to_string());
    }
    if let Some(al) = album {
        tag.set_album(al.to_string());
    }
    if let Some(y) = year {
        tag.set_year(y as u32);
    }
    if let Some(g) = genre {
        tag.set_genre(g.to_string());
    }

    tagged_file.save_to_path(path, WriteOptions::default())?;
    Ok(())
}
/// nombre determinístico (hash del path), devolviendo la ruta al archivo.
/// Se cachea en disco para no tener que releer el archivo de audio completo
/// cada vez que la UI necesita mostrar la carátula (clave para el punto de
/// "librerías grandes y rápidas").
pub fn extract_cover_to_cache(
    path: &Path,
    cache_dir: &Path,
) -> anyhow::Result<Option<std::path::PathBuf>> {
    catch_lofty_panic(path, move || extract_cover_to_cache_inner(path, cache_dir)).unwrap_or_else(|| {
        Err(anyhow::anyhow!(
            "panic de lofty al extraer la portada de '{}'",
            path.display()
        ))
    })
}

fn extract_cover_to_cache_inner(
    path: &Path,
    cache_dir: &Path,
) -> anyhow::Result<Option<std::path::PathBuf>> {
    use sha2::{Digest, Sha256};

    let tagged = Probe::open(path)?.read()?;
    let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) else {
        return Ok(None);
    };
    let Some(picture) = tag.pictures().first() else {
        return Ok(None);
    };

    let mut hasher = Sha256::new();
    hasher.update(path.to_string_lossy().as_bytes());
    let hash = format!("{:x}", hasher.finalize());

    let ext = match picture.mime_type() {
        Some(m) if m.as_str().contains("png") => "png",
        _ => "jpg",
    };
    let out_path = cache_dir.join(format!("{hash}.{ext}"));
    std::fs::create_dir_all(cache_dir)?;
    std::fs::write(&out_path, picture.data())?;
    Ok(Some(out_path))
}
