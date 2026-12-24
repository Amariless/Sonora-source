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

/// Portada embebida: los bytes tal cual y la extensión que les toca.
pub struct Cover {
    data: Vec<u8>,
    ext: &'static str,
}

/// La imagen de portada suelta en la carpeta del disco (`cover`, `folder` o `front`, en jpg o png), si hay.
pub fn folder_image(dir: &Path) -> Option<std::path::PathBuf> {
    const NAMES: [&str; 3] = ["cover", "folder", "front"];
    const MAX_BYTES: u64 = 20 * 1024 * 1024;
    let mut found: Option<(usize, std::path::PathBuf)> = None;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        let lower = |s: Option<&std::ffi::OsStr>| s.and_then(|s| s.to_str()).map(str::to_ascii_lowercase);
        let (Some(stem), Some(ext)) = (lower(path.file_stem()), lower(path.extension())) else { continue };
        if !matches!(ext.as_str(), "jpg" | "jpeg" | "png") {
            continue;
        }
        let Some(rank) = NAMES.iter().position(|n| *n == stem) else { continue };
        if found.as_ref().is_some_and(|(best, _)| *best <= rank) {
            continue;
        }
        if std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= MAX_BYTES) {
            found = Some((rank, path));
        }
    }
    found.map(|(_, path)| path)
}

/// La portada para una canción que no trae ninguna dentro: la imagen de su carpeta.
pub fn folder_cover(audio: &Path) -> Option<Cover> {
    let image = folder_image(audio.parent()?)?;
    let ext = if image.extension().is_some_and(|e| e.eq_ignore_ascii_case("png")) { "png" } else { "jpg" };
    Some(Cover { data: std::fs::read(image).ok()?, ext })
}

pub fn read_metadata(path: &Path) -> anyhow::Result<TrackMetadata> {
    read_for_scan(path).map(|(meta, _)| meta)
}

/// Etiquetas y portada con una sola lectura del archivo (es lo que hace el escaneo).
pub fn read_for_scan(path: &Path) -> anyhow::Result<(TrackMetadata, Option<Cover>)> {
    catch_lofty_panic(path, move || read_inner(path)).unwrap_or_else(|| {
        Err(anyhow::anyhow!(
            "panic de lofty al leer metadata de '{}'",
            path.display()
        ))
    })
}

/// Abre el archivo y, si es un MP3, saca de paso la valoración del frame POPM: lofty no lo pasa a sus etiquetas
/// genéricas, así que hay que mirarlo en el `MpegFile` concreto antes de convertirlo.
fn open_tagged(path: &Path) -> anyhow::Result<(lofty::file::TaggedFile, Option<u8>)> {
    let is_mp3 = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("mp3"));
    if is_mp3 {
        use lofty::config::ParseOptions;
        use lofty::id3::v2::Frame;
        let mut file = std::io::BufReader::new(std::fs::File::open(path)?);
        if let Ok(mpeg) = lofty::mpeg::MpegFile::read_from(&mut file, ParseOptions::new()) {
            let rating = mpeg.id3v2().and_then(|tag| {
                tag.into_iter().find_map(|frame| match frame {
                    Frame::Popularimeter(popm) => Some(popm_byte_to_stars(popm.rating)),
                    _ => None,
                })
            });
            return Ok((mpeg.into(), rating));
        }
    }
    Ok((Probe::open(path)?.read()?, None))
}

fn read_inner(path: &Path) -> anyhow::Result<(TrackMetadata, Option<Cover>)> {
    let (tagged, popm) = open_tagged(path)?;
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
    let mut cover = None;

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

        cover = tag.pictures().first().map(|picture| Cover {
            ext: match picture.mime_type() {
                Some(m) if m.as_str().contains("png") => "png",
                _ => "jpg",
            },
            data: picture.data().to_vec(),
        });
    }

    meta.embedded_rating = meta.embedded_rating.or(popm);

    // Sin etiqueta de título, el nombre del archivo hace de título: una canción sin ninguna etiqueta
    // quedaba sin nombre en la lista (y la búsqueda la descartaba, ni siquiera aparecía).
    if meta.title.as_deref().map_or(true, |t| t.trim().is_empty()) {
        meta.title = title_from_file(path);
    }

    Ok((meta, cover))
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

/// Guarda la portada en la caché con el nombre de su contenido: las 12 canciones de un disco comparten un solo
/// archivo (antes cada una guardaba su copia y con 10 000 canciones la caché pasaba de 1 GB).
pub fn save_cover(cover: &Cover, cache_dir: &Path) -> anyhow::Result<std::path::PathBuf> {
    use sha2::{Digest, Sha256};
    let hash = format!("{:x}", Sha256::digest(&cover.data));
    let out_path = cache_dir.join(format!("c-{}.{}", &hash[..32], cover.ext));
    if std::fs::metadata(&out_path).is_ok_and(|m| m.len() == cover.data.len() as u64) {
        return Ok(out_path);
    }
    std::fs::create_dir_all(cache_dir)?;
    // A un temporal y renombrar: otro hilo puede estar escribiendo la misma portada.
    let tmp = out_path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, &cover.data)?;
    std::fs::rename(&tmp, &out_path)?;
    Ok(out_path)
}

/// Extrae la portada de un archivo y la deja en la caché; devuelve su ruta.
pub fn extract_cover_to_cache(
    path: &Path,
    cache_dir: &Path,
) -> anyhow::Result<Option<std::path::PathBuf>> {
    let (_, cover) = read_for_scan(path)?;
    cover.or_else(|| folder_cover(path)).map(|c| save_cover(&c, cache_dir)).transpose()
}
