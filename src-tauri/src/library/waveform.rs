//! Extracción de la envolvente de amplitud de una canción completa, para
//! poder dibujar una "onda" en la barra de reproducción en vez de una
//! línea lisa (punto 10).

use crate::audio::decoder::DecodedSource;
use std::path::Path;

const BUCKET_FRAMES: usize = 2048; // ~46ms a 44.1kHz, suficientemente fino para downsamplear después

/// Decodifica el archivo completo y devuelve `num_peaks` valores 0..1
/// (pico de amplitud absoluta por bucket, normalizado contra el máximo de
/// toda la canción). Bloqueante — pensado para llamarse desde un comando
/// de Tauri (que ya corre fuera del hilo de UI).
pub fn extract_peaks(path: &Path, num_peaks: usize) -> anyhow::Result<Vec<f32>> {
    let mut source = DecodedSource::open(path)?;
    let channels = source.spec.channels.count().max(1);

    // Primera pasada: picos por bucket chico y fijo, sin guardar la
    // canción entera en RAM. Al final se vuelve a downsamplear a
    // exactamente `num_peaks` valores.
    let mut raw_peaks: Vec<f32> = Vec::new();
    let mut current_peak = 0f32;
    let mut frames_in_bucket = 0usize;

    while let Some(block) = source.next_block()? {
        for frame in block.chunks(channels) {
            let sample_peak = frame.iter().fold(0f32, |acc, &s| acc.max(s.abs()));
            current_peak = current_peak.max(sample_peak);
            frames_in_bucket += 1;
            if frames_in_bucket >= BUCKET_FRAMES {
                raw_peaks.push(current_peak);
                current_peak = 0.0;
                frames_in_bucket = 0;
            }
        }
    }
    if frames_in_bucket > 0 {
        raw_peaks.push(current_peak);
    }

    if raw_peaks.is_empty() {
        return Ok(vec![0.0; num_peaks]);
    }

    let mut peaks = Vec::with_capacity(num_peaks);
    for i in 0..num_peaks {
        let start = i * raw_peaks.len() / num_peaks;
        let end = (((i + 1) * raw_peaks.len()) / num_peaks).max(start + 1).min(raw_peaks.len());
        let peak = raw_peaks[start..end].iter().fold(0f32, |a, &b| a.max(b));
        peaks.push(peak);
    }

    // Normalizar contra el máximo real: algunas canciones están
    // masterizadas bajo, y sin esto la onda se vería aplastada.
    let max_peak = peaks.iter().cloned().fold(0f32, f32::max);
    if max_peak > 0.0001 {
        for p in &mut peaks {
            *p /= max_peak;
        }
    }

    // Punto 8 (ronda C): masterizaciones modernas ("guerra del volumen")
    // comprimen tanto el rango dinámico que casi todos los picos quedan
    // pegados cerca de 1.0 — la onda se ve como un ladrillo cuadrado, no
    // por un bug sino porque la canción de verdad suena así de pareja. La
    // diferencia real entre un bucket y otro sigue estando ahí, solo que
    // es chica; una curva de potencia (gamma > 1, no toca el 1.0 pero
    // hunde más cuanto más lejos esté de él) estira esas diferencias
    // chicas para que se vean, sin inventar ningún pico que no exista. Se
    // aplica en proporción a qué tan "plana" está la onda (desvío
    // estándar bajo = más plana = más gamma), así una canción con
    // dinámica real de por sí queda intacta.
    let mean: f32 = peaks.iter().sum::<f32>() / peaks.len().max(1) as f32;
    let variance: f32 = peaks.iter().map(|p| (p - mean).powi(2)).sum::<f32>() / peaks.len().max(1) as f32;
    let spread = variance.sqrt();
    const FLAT_THRESHOLD: f32 = 0.12;
    if spread < FLAT_THRESHOLD {
        let flatness = (FLAT_THRESHOLD - spread) / FLAT_THRESHOLD; // 0..1
        let gamma = 1.0 + flatness * 2.5; // hasta ~3.5 en el caso más plano
        for p in &mut peaks {
            *p = p.powf(gamma);
        }
    }

    Ok(peaks)
}
