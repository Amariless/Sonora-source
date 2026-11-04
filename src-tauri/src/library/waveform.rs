//! Extracción de la envolvente de amplitud de una canción completa, para
//! poder dibujar una "onda" en la barra de reproducción en vez de una
//! línea lisa (punto 10).

use crate::audio::decoder::DecodedSource;
use serde::Serialize;
use std::path::Path;

const BUCKET_FRAMES: usize = 512; // ~12ms a 44.1kHz: con mucho zoom en el sincronizador cada barra sigue siendo de ~12-25 ms

/// Punto (pedido del usuario): masterizaciones muy limitadas ("guerra del
/// volumen") dejan el PICO por bucket pegado cerca de 1.0 durante
/// prácticamente toda la canción — la onda se ve como un ladrillo cuadrado
/// de punta a punta, y no hay detalle real que estirar ahí: un limitador
/// digital de verdad recorta los picos a un techo fijo, así que esos
/// valores de pico son correctos, no un bug. Lo que SÍ sigue variando bajo
/// un límite de picos es la energía real de la señal (RMS) — pasajes con
/// más instrumentos/voz suenan más "llenos" aunque toquen el mismo techo
/// de pico. Se calculan y devuelven las dos series; el frontend deja
/// elegir cuál mostrar (ver `lsync-wave-source` en lyrics-sync-editor.ts).
#[derive(Serialize)]
pub struct WaveformData {
    pub peaks: Vec<f32>,
    pub rms: Vec<f32>,
}

/// Decodifica el archivo completo y devuelve `num_peaks` valores 0..1 para
/// cada serie (pico y RMS de amplitud por bucket, cada una normalizada
/// contra su propio máximo). Bloqueante — pensado para llamarse desde un
/// comando de Tauri (que ya corre fuera del hilo de UI).
pub fn extract_peaks(path: &Path, num_peaks: usize) -> anyhow::Result<WaveformData> {
    let mut source = DecodedSource::open(path)?;
    let channels = source.spec.channels.count().max(1);

    // Primera pasada: pico y suma de cuadrados (para RMS) por bucket chico
    // y fijo, sin guardar la canción entera en RAM. Al final se vuelve a
    // downsamplear a exactamente `num_peaks` valores.
    let mut raw_peaks: Vec<f32> = Vec::new();
    let mut raw_rms: Vec<f32> = Vec::new();
    let mut current_peak = 0f32;
    let mut sum_sq = 0f64;
    let mut frames_in_bucket = 0usize;

    while let Some(block) = source.next_block()? {
        for frame in block.chunks(channels) {
            let sample_peak = frame.iter().fold(0f32, |acc, &s| acc.max(s.abs()));
            current_peak = current_peak.max(sample_peak);
            sum_sq += (sample_peak as f64) * (sample_peak as f64);
            frames_in_bucket += 1;
            if frames_in_bucket >= BUCKET_FRAMES {
                raw_peaks.push(current_peak);
                raw_rms.push(((sum_sq / frames_in_bucket as f64).sqrt()) as f32);
                current_peak = 0.0;
                sum_sq = 0.0;
                frames_in_bucket = 0;
            }
        }
    }
    if frames_in_bucket > 0 {
        raw_peaks.push(current_peak);
        raw_rms.push(((sum_sq / frames_in_bucket as f64).sqrt()) as f32);
    }

    if raw_peaks.is_empty() {
        return Ok(WaveformData { peaks: vec![0.0; num_peaks], rms: vec![0.0; num_peaks] });
    }

    let downsample = |raw: &[f32], reducer: fn(f32, f32) -> f32| -> Vec<f32> {
        let mut out = Vec::with_capacity(num_peaks);
        for i in 0..num_peaks {
            let start = i * raw.len() / num_peaks;
            let end = (((i + 1) * raw.len()) / num_peaks).max(start + 1).min(raw.len());
            out.push(raw[start..end].iter().fold(0f32, |a, &b| reducer(a, b)));
        }
        out
    };

    let peaks = finish_series(downsample(&raw_peaks, f32::max));
    let rms = finish_series(downsample(&raw_rms, f32::max));

    Ok(WaveformData { peaks, rms })
}

/// Normalización contra el máximo real (algunas canciones están
/// masterizadas bajo, sin esto la onda se vería aplastada) + el mismo
/// realce automático de detalle que ya existía para picos, ahora
/// compartido por las dos series (punto 8, ronda C).
fn finish_series(mut values: Vec<f32>) -> Vec<f32> {
    let max_val = values.iter().cloned().fold(0f32, f32::max);
    if max_val > 0.0001 {
        for v in &mut values {
            *v /= max_val;
        }
    }

    // Punto 8 (ronda C): masterizaciones modernas ("guerra del volumen")
    // comprimen tanto el rango dinámico que casi todos los valores quedan
    // pegados cerca de 1.0 — la onda se ve como un ladrillo cuadrado, no
    // por un bug sino porque la canción de verdad suena así de pareja. La
    // diferencia real entre un bucket y otro sigue estando ahí, solo que
    // es chica; una curva de potencia (gamma > 1, no toca el 1.0 pero
    // hunde más cuanto más lejos esté de él) estira esas diferencias
    // chicas para que se vean, sin inventar ningún pico que no exista. Se
    // aplica en proporción a qué tan "plana" está la onda (desvío
    // estándar bajo = más plana = más gamma), así una onda con dinámica
    // real de por sí queda intacta.
    let mean: f32 = values.iter().sum::<f32>() / values.len().max(1) as f32;
    let variance: f32 = values.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / values.len().max(1) as f32;
    let spread = variance.sqrt();
    const FLAT_THRESHOLD: f32 = 0.12;
    if spread < FLAT_THRESHOLD {
        let flatness = (FLAT_THRESHOLD - spread) / FLAT_THRESHOLD; // 0..1
        let gamma = 1.0 + flatness * 2.5; // hasta ~3.5 en el caso más plano
        for v in &mut values {
            *v = v.powf(gamma);
        }
    }

    values
}
