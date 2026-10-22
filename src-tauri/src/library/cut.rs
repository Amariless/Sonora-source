//! "Cortar canción": recorta el archivo entre dos tiempos.
//!
//! Si el original es un .mp3, el corte NO se decodifica ni se vuelve a
//! codificar — se copian tal cual los frames MPEG comprimidos que caen
//! dentro del rango pedido (ver `write_mp3_lossless`). Cero pérdida de
//! calidad (ni una segunda pasada de compresión), y sin depender de
//! ningún encoder de mp3 con licencia (LAME es LGPL; esto no usa LAME
//! para nada) — el propio `symphonia` que YA usa toda la app para
//! reproducir (licencia MPL-2.0, mismo trato que cualquier otra
//! dependencia de Cargo.toml) alcanza para partir el archivo en sus
//! frames sin decodificarlos.
//!
//! El precio de no decodificar: el punto de corte se ajusta al frame MPEG
//! más cercano, no es exacto al sample — en la práctica eso es ~26ms
//! (a 44.1kHz), imperceptible para recortar una canción. Es el mismo
//! método que usan herramientas dedicadas a esto (mp3splt, mp3DirectCut,
//! etc.) — la alternativa (decodificar y re-codificar) sería exacta al
//! sample pero con una segunda pasada de pérdida de calidad, que es
//! justo lo que se quiere evitar acá.
//!
//! Para cualquier otro formato que esta app no sepa partir sin decodificar
//! (flac, ogg, aac, etc. — cada uno necesitaría su propio parser de
//! frames, mucha más superficie de la que este pedido puntual justifica),
//! el corte sale como WAV (PCM sin pérdida): la única diferencia
//! inevitable en esos casos es que cambia de extensión.
//!
//! Punto (pedido del usuario: "que sea el MISMO archivo, no que cree una
//! copia"): hay dos modos (`CutSaveMode`), elegidos por el usuario al
//! guardar:
//! - `Overwrite` (el nuevo comportamiento por defecto): reemplaza el
//!   archivo original — mismo nombre en la medida de lo posible (si el
//!   original ya era del mismo formato que el corte, es literalmente el
//!   mismo path).
//! - `Copy`: deja el original intacto y guarda el corte aparte, con el
//!   nombre más parecido posible al original.
//!
//! En ambos casos los metadatos (título, artista, álbum, portada, etc.) se
//! copian del original al corte — ver `copy_tags` — porque ni escribir un
//! WAV desde cero ni concatenar frames MPEG crudos preserva ningún tag
//! por sí solo (los tags de un mp3 viven fuera del stream de frames, en
//! el ID3 al principio/final del archivo — justamente lo que no se
//! copia).

use crate::audio::decoder::DecodedSource;
use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CutSaveMode {
    Overwrite,
    Copy,
}

/// `removed`: tramos de ADENTRO de `[start_secs, end_secs]` que no entran en
/// el archivo resultante (el usuario los marcó con pines en el editor) —
/// pares `(desde, hasta)` en segundos. Vacío = recorte común de los dos
/// extremos. Con mp3 sin pérdida, cada empalme también se ajusta al frame
/// MPEG más cercano (~26ms); en el instante exacto del empalme puede
/// notarse un clic mínimo, como en cualquier editor de mp3 sin
/// re-codificar.
pub fn cut_track(
    path: &Path,
    start_secs: f64,
    end_secs: f64,
    removed: &[(f64, f64)],
    mode: CutSaveMode,
) -> anyhow::Result<PathBuf> {
    if !(end_secs > start_secs) {
        anyhow::bail!("el final del corte tiene que ser posterior al inicio");
    }
    let use_mp3_lossless = has_extension(path, "mp3");
    let out_ext = if use_mp3_lossless { "mp3" } else { "wav" };

    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let temp_path = temp_path_in(parent, out_ext);

    let write_result = if use_mp3_lossless {
        write_mp3_lossless(&temp_path, path, start_secs, end_secs, removed)
    } else {
        write_wav_fallback(&temp_path, path, start_secs, end_secs, removed)
    };
    if let Err(e) = write_result {
        let _ = std::fs::remove_file(&temp_path);
        return Err(e);
    }

    // Copia los metadatos del original al corte recién escrito — best
    // effort: un tag corrupto/raro en el original no debería tirar abajo
    // todo el corte (mismo criterio que el resto del proyecto con
    // `lofty`, ver `catch_lofty_panic` en metadata.rs).
    if let Err(e) = copy_tags(path, &temp_path) {
        eprintln!(
            "[sonora] No se pudieron copiar los metadatos al corte de '{}': {e}",
            path.display()
        );
        // Reemplazar el original con un corte SIN sus metadatos perdería
        // título, artista y portada para siempre: en ese modo se aborta y el
        // original queda intacto (guardar como copia sí sigue siendo posible).
        if mode == CutSaveMode::Overwrite {
            let _ = std::fs::remove_file(&temp_path);
            anyhow::bail!("no se pudieron copiar los metadatos al corte, así que no se reemplazó el original ({e}). Probá \"Guardar como copia\".");
        }
    }

    match mode {
        CutSaveMode::Overwrite => finalize_overwrite(&temp_path, path, out_ext),
        CutSaveMode::Copy => finalize_copy(&temp_path, path, out_ext),
    }
}

fn has_extension(path: &Path, ext: &str) -> bool {
    path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case(ext)).unwrap_or(false)
}

/// Recorta un .mp3 SIN decodificar: copia tal cual los bytes de cada
/// frame MPEG cuyo inicio cae dentro de `[start_secs, end_secs)` — cero
/// pérdida de calidad, cero re-codificación. `symphonia` ya parsea el
/// stream frame por frame para poder reproducirlo (lo mismo que usa
/// `DecodedSource`, pero acá no hace falta decodificar cada paquete a
/// PCM, solo saber dónde empieza y termina cada uno).
///
/// De yapa: un archivo con encabezado Xing/Info/VBRI (el frame "falso" al
/// principio de casi todo mp3 VBR, sin audio real, solo datos para
/// estimar la duración total) ni siquiera llega a aparecer acá —
/// `symphonia` ya lo consume aparte al abrir el archivo, nunca lo entrega
/// como paquete. No hace falta detectarlo/saltarlo a mano.
fn is_removed(removed: &[(f64, f64)], secs: f64) -> bool {
    removed.iter().any(|&(from, to)| secs >= from && secs < to)
}

fn write_mp3_lossless(
    temp_path: &Path,
    original: &Path,
    start_secs: f64,
    end_secs: f64,
    removed: &[(f64, f64)],
) -> anyhow::Result<()> {
    use symphonia::core::codecs::CODEC_TYPE_NULL;
    use symphonia::core::errors::Error as SymphoniaError;
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;

    let file = File::open(original)?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    hint.with_extension("mp3");
    let probed = symphonia::default::get_probe().format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())?;
    let mut format = probed.format;

    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| anyhow::anyhow!("el archivo no tiene una pista de audio reconocible"))?;
    let track_id = track.id;
    let time_base = track.codec_params.time_base;

    let mut out_buf: Vec<u8> = Vec::new();
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            // Mismo patrón exacto que `DecodedSource::next_block` en
            // decoder.rs: así es como symphonia señaliza fin de stream.
            Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(e.into()),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let pkt_start_secs = time_base
            .map(|tb| {
                let t = tb.calc_time(packet.ts());
                t.seconds as f64 + t.frac
            })
            .unwrap_or(0.0);

        // Los frames vienen en orden — apenas uno empieza en/después del
        // final pedido, no hay nada más que recolectar.
        if pkt_start_secs >= end_secs {
            break;
        }
        if pkt_start_secs >= start_secs && !is_removed(removed, pkt_start_secs) {
            out_buf.extend_from_slice(packet.buf());
        }
    }

    if out_buf.is_empty() {
        anyhow::bail!("el corte no dejaría nada de audio (revisá el inicio, el fin y los tramos quitados)");
    }
    std::fs::write(temp_path, &out_buf)?;
    Ok(())
}

/// Formatos que esta app no sabe partir sin decodificar (todo lo que no
/// sea mp3): se decodifica a PCM y se vuelve a escribir como WAV — sin
/// pérdida (WAV es PCM sin comprimir), pero cambia de extensión si el
/// original no era ya un .wav.
fn write_wav_fallback(
    temp_path: &Path,
    original: &Path,
    start_secs: f64,
    end_secs: f64,
    removed: &[(f64, f64)],
) -> anyhow::Result<()> {
    let mut source = DecodedSource::open(original)?;
    let sample_rate = source.spec.rate;
    let channels = source.spec.channels.count().max(1) as u16;
    if start_secs > 0.0 {
        source.seek(start_secs)?;
    }

    let file = File::create(temp_path)?;
    let spec = hound::WavSpec {
        channels,
        sample_rate,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::new(BufWriter::new(file), spec)?;

    // Posición (en segundos del original) del frame que se está mirando:
    // arranca en el inicio pedido y avanza un frame por vuelta, se escriba
    // o no — así los tramos quitados se saltan por tiempo real.
    let mut frames_read = 0u64;

    'decode: while let Some(block) = source.next_block()? {
        for frame in block.chunks(channels as usize) {
            let pos_secs = start_secs + frames_read as f64 / sample_rate as f64;
            if pos_secs >= end_secs {
                break 'decode;
            }
            frames_read += 1;
            if is_removed(removed, pos_secs) {
                continue;
            }
            for &sample in frame {
                let clamped = sample.clamp(-1.0, 1.0);
                // Hallazgo (auditoría): `as i16` trunca hacia cero en vez de
                // redondear — igual que documenta `write_sample_bytes` en
                // wasapi_exclusive.rs, redondear es lo correcto acá.
                writer.write_sample((clamped * i16::MAX as f32).round() as i16)?;
            }
        }
    }

    if frames_read == 0 {
        drop(writer);
        anyhow::bail!("el corte no dejaría nada de audio (revisá el inicio, el fin y los tramos quitados)");
    }
    writer.finalize()?;
    Ok(())
}

/// Nombre temporal único (PID + timestamp, no hace falta más que eso: un
/// solo usuario, un solo corte a la vez) en la misma carpeta que el
/// original, para que el rename final sea barato y no cruce filesystems.
fn temp_path_in(parent: &Path, ext: &str) -> PathBuf {
    let unique = format!(
        ".sonora-cut-{}-{}.{ext}.tmp",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    parent.join(unique)
}

/// Copia título/artista/álbum/género/comentario/año/pista/disco/artista del
/// álbum y la(s) portada(s) embebida(s) del original al archivo del corte.
/// El archivo del corte se escribió desde cero (WAV o mp3), así que nace
/// sin ningún tag — sin esto el corte perdería toda la metadata.
fn copy_tags(original: &Path, cut_path: &Path) -> anyhow::Result<()> {
    use lofty::config::WriteOptions;
    use lofty::file::{AudioFile, TaggedFileExt};
    use lofty::probe::Probe;
    use lofty::tag::{Accessor, ItemKey, Tag};

    let source_tagged = Probe::open(original)?.guess_file_type()?.read()?;
    let Some(source_tag) = source_tagged.primary_tag() else {
        return Ok(()); // el original no tenía tags — no hay nada que copiar
    };

    // Hallazgo (bug real, verificado corriendo el corte de punta a punta):
    // `Probe::open` sin más SOLO adivina el tipo de archivo por la
    // EXTENSIÓN — como el archivo temporal del corte no termina en
    // ".mp3"/".wav" (termina en ".tmp", ver `temp_path_in`), `.read()`
    // fallaba de una con "No format could be determined" y esta función
    // se salía calladita (best-effort) sin copiar NINGÚN metadato.
    // `.guess_file_type()` fuerza el sniffing por CONTENIDO (encabezado
    // real del archivo) en vez de confiar solo en el nombre.
    let mut cut_tagged = Probe::open(cut_path)?.guess_file_type()?.read()?;
    if cut_tagged.primary_tag().is_none() {
        let tag_type = cut_tagged.primary_tag_type();
        cut_tagged.insert_tag(Tag::new(tag_type));
    }
    let cut_tag = cut_tagged
        .primary_tag_mut()
        .ok_or_else(|| anyhow::anyhow!("no se pudo crear un tag en el archivo del corte"))?;

    if let Some(v) = source_tag.title() {
        cut_tag.set_title(v.to_string());
    }
    if let Some(v) = source_tag.artist() {
        cut_tag.set_artist(v.to_string());
    }
    if let Some(v) = source_tag.album() {
        cut_tag.set_album(v.to_string());
    }
    if let Some(v) = source_tag.genre() {
        cut_tag.set_genre(v.to_string());
    }
    if let Some(v) = source_tag.comment() {
        cut_tag.set_comment(v.to_string());
    }
    if let Some(v) = source_tag.year() {
        cut_tag.set_year(v);
    }
    if let Some(v) = source_tag.track() {
        cut_tag.set_track(v);
    }
    if let Some(v) = source_tag.disk() {
        cut_tag.set_disk(v);
    }
    if let Some(v) = source_tag.get_string(&ItemKey::AlbumArtist) {
        let v = v.to_string();
        cut_tag.insert_text(ItemKey::AlbumArtist, v);
    }
    for picture in source_tag.pictures() {
        cut_tag.push_picture(picture.clone());
    }

    cut_tagged.save_to_path(cut_path, WriteOptions::default())?;
    Ok(())
}

/// "cancion.mp3" -> "cancion.<ext>" (mismo nombre; `ext` es "mp3" si se
/// pudo re-codificar en el mismo formato, si no "wav"). Si ese nombre ya
/// existe y no es el propio original (el original nunca se pisa acá — ver
/// los dos call sites), reintenta numerado: "cancion (2).<ext>", etc.
///
/// Hallazgo (auditoría, TOCTOU) heredado de la versión anterior de este
/// archivo: el candidato se reserva de forma ATÓMICA con `create_new`
/// (falla si ya existe, sin ventana de por medio) en vez de mirar
/// `.exists()` y crear el archivo en un paso aparte.
fn claim_unique_name(original: &Path, ext: &str) -> anyhow::Result<PathBuf> {
    let stem = original.file_stem().and_then(|s| s.to_str()).unwrap_or("cancion");
    let parent = original.parent().unwrap_or_else(|| Path::new("."));
    let mut candidate = parent.join(format!("{stem}.{ext}"));
    let mut n = 2;
    loop {
        match File::options().write(true).create_new(true).open(&candidate) {
            Ok(_) => return Ok(candidate),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                candidate = parent.join(format!("{stem} ({n}).{ext}"));
                n += 1;
            }
            Err(e) => return Err(e.into()),
        }
    }
}

/// Modo "Sobrescribir": si el original ya tenía la misma extensión que el
/// corte (el caso común ahora: un .mp3 se recorta a otro .mp3), el corte
/// reemplaza exactamente ese mismo archivo, mismo path. Si no (el original
/// no era mp3 y el corte salió en .wav), el corte pasa a llamarse igual
/// pero con la extensión nueva, y el archivo original se borra — no queda
/// ninguna copia.
fn finalize_overwrite(temp_path: &Path, original: &Path, out_ext: &str) -> anyhow::Result<PathBuf> {
    if has_extension(original, out_ext) {
        std::fs::rename(temp_path, original)?;
        return Ok(original.to_path_buf());
    }

    let target = claim_unique_name(original, out_ext)?;
    std::fs::rename(temp_path, &target)?;
    if let Err(e) = std::fs::remove_file(original) {
        eprintln!(
            "[sonora] El corte se guardó en '{}', pero no se pudo borrar el original ('{}'): {e}",
            target.display(),
            original.display()
        );
    }
    Ok(target)
}

/// Modo "Guardar como copia": el original queda intacto; el corte se
/// guarda aparte, con el nombre más parecido posible al original.
fn finalize_copy(temp_path: &Path, original: &Path, out_ext: &str) -> anyhow::Result<PathBuf> {
    let target = claim_unique_name(original, out_ext)?;
    std::fs::rename(temp_path, &target)?;
    Ok(target)
}
