//! "Cortar canción": recorta el archivo entre dos tiempos y guarda el
//! resultado como un WAV nuevo (PCM sin pérdida), sin tocar el archivo
//! original — el proyecto no tiene un encoder de MP3/FLAC (agregar uno son
//! varias dependencias más, algunas con bindings a C), y WAV es el formato
//! más simple y confiable para escribir desde cero.

use crate::audio::decoder::DecodedSource;
use std::path::{Path, PathBuf};

pub fn cut_track(path: &Path, start_secs: f64, end_secs: f64) -> anyhow::Result<PathBuf> {
    let mut source = DecodedSource::open(path)?;
    let sample_rate = source.spec.rate;
    let channels = source.spec.channels.count().max(1) as u16;

    if start_secs > 0.0 {
        source.seek(start_secs)?;
    }

    let out_path = derive_output_path(path);
    let spec = hound::WavSpec {
        channels,
        sample_rate,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::create(&out_path, spec)?;

    let total_frames_to_keep = ((end_secs - start_secs).max(0.0) * sample_rate as f64) as u64;
    let mut frames_written = 0u64;

    'decode: while let Some(block) = source.next_block()? {
        for frame in block.chunks(channels as usize) {
            if frames_written >= total_frames_to_keep {
                break 'decode;
            }
            for &sample in frame {
                let clamped = sample.clamp(-1.0, 1.0);
                writer.write_sample((clamped * i16::MAX as f32) as i16)?;
            }
            frames_written += 1;
        }
    }

    writer.finalize()?;
    Ok(out_path)
}

/// "cancion.mp3" -> "cancion (cortada).wav", sin pisar un corte anterior.
fn derive_output_path(original: &Path) -> PathBuf {
    let stem = original.file_stem().and_then(|s| s.to_str()).unwrap_or("cancion");
    let parent = original.parent().unwrap_or_else(|| Path::new("."));
    let mut candidate = parent.join(format!("{stem} (cortada).wav"));
    let mut n = 2;
    while candidate.exists() {
        candidate = parent.join(format!("{stem} (cortada {n}).wav"));
        n += 1;
    }
    candidate
}
