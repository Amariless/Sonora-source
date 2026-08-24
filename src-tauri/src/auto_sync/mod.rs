//! Sincronización automática de letra por reconocimiento de voz (pedido
//! explícito del usuario: "implementa el sistema que detecta de manera
//! correcta la letra y las sincroniza" — la alternativa real a corregir
//! canción por canción a mano que el usuario se quejó de tener que hacer
//! ("no puedo estar haciendo esto para cientos y cientos de canciones")).
//!
//! Cómo funciona, en criollo: whisper.cpp (motor de reconocimiento de voz
//! de código abierto, el mismo detrás del Whisper de OpenAI pero corriendo
//! local, sin mandar el audio a ningún lado) transcribe la canción palabra
//! por palabra CON sus tiempos — pero lo que transcribe no es
//! necesariamente igual a la letra real (canta distinto a como habla, así
//! que se equivoca bastante más que con voz hablada normal). En vez de
//! confiar en ESE texto, se usa solo como "esqueleto de tiempos": se alinea
//! la letra de verdad (la que ya está en la cajita de "Editar canción", sea
//! de LRCLIB o escrita/pegada a mano) contra las palabras que reconoció
//! whisper, con un algoritmo tolerante a errores de reconocimiento (ver
//! align.rs) — el resultado final tiene el TEXTO real de la letra, con los
//! TIEMPOS que le prestó whisper.
//!
//! No hay ningún modelo de IA embebido en el .exe: whisper.cpp (el
//! programa) y el modelo (~1.5GB, el "cerebro" que hace el reconocimiento
//! en sí) se descargan una sola vez la primera vez que se usa esto (ver
//! download.rs) — decisión explícita del usuario, para no inflar la build
//! portable de siempre con casi 2GB que la mayoría de las sesiones de
//! desarrollo ni de uso normal necesitan.

pub mod align;
pub mod download;

use crate::audio::decoder::DecodedSource;
use crate::audio::resampler::StreamResampler;
use crate::lyrics::lrc::{LyricLine, SyncedLyrics};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::AppHandle;

pub fn auto_sync_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("auto_sync")
}

// Bajado y descomprimido por download.rs — ver el comentario ahí sobre por
// qué queda exactamente en esta subcarpeta ("Release/", así empaqueta el
// propio whisper.cpp su .zip de Windows).
pub(crate) fn whisper_exe_path(dir: &Path) -> PathBuf {
    dir.join("whisper-bin-x64").join("Release").join("whisper-cli.exe")
}

pub(crate) fn model_path(dir: &Path) -> PathBuf {
    dir.join("ggml-medium.bin")
}

pub fn is_ready(data_dir: &Path) -> bool {
    let dir = auto_sync_dir(data_dir);
    whisper_exe_path(&dir).is_file() && model_path(&dir).is_file()
}

#[derive(Debug, Clone)]
pub struct AsrSegment {
    pub text: String,
    pub start_ms: u32,
    pub end_ms: u32,
}

// ── Preparación del audio: WAV mono 16kHz 16-bit, lo que espera
// whisper.cpp — reutiliza el mismo decoder (DecodedSource) que ya usa el
// resto del motor de audio, y el mismo resampler de calidad (rubato, ver
// audio/resampler.rs) que ya se usa para adaptar el sample rate de salida
// cuando el dispositivo no soporta el nativo del archivo. ──
fn prepare_wav_for_whisper(audio_path: &Path, out_wav_path: &Path) -> anyhow::Result<()> {
    let mut source = DecodedSource::open(audio_path)?;
    let channels = source.spec.channels.count().max(1);
    let in_rate = source.spec.rate;
    let mut resampler = StreamResampler::new(in_rate, 16_000, 1)?;

    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 16_000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::create(out_wav_path, spec)?;

    let mut mono = Vec::new();
    while let Some(block) = source.next_block()? {
        // Downmix a mono promediando canales — whisper.cpp espera un solo
        // canal, y no le importa perder la separación estéreo para
        // reconocer voz.
        mono.clear();
        mono.reserve(block.len() / channels);
        for frame in block.chunks(channels) {
            let sum: f32 = frame.iter().sum();
            mono.push(sum / channels as f32);
        }
        for sample in resampler.push(&mono) {
            writer.write_sample(to_i16(sample))?;
        }
    }
    for sample in resampler.flush() {
        writer.write_sample(to_i16(sample))?;
    }
    writer.finalize()?;
    Ok(())
}

fn to_i16(sample: f32) -> i16 {
    (sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16
}

// ── Invocación de whisper.cpp y parseo de su salida JSON ──
// Bug real (reporte del usuario): la primera versión de esto usaba
// "-ml 1" (max-len 1 CARÁCTER) para forzar un timestamp por PALABRA — el
// resultado eran renglones que "no detectan bien cuando una línea acaba"
// y letra que se metía en medio de un tramo instrumental o en el renglón
// siguiente. Causa real: los timestamps de whisper.cpp a nivel de token
// individual son bastante menos confiables que sus límites de SEGMENTO
// natural (los cortes que arma solo siguiendo pausas reales de la voz al
// cantar) — y encima, forzar 1 carácter a veces cortaba una palabra real
// en pedazos de token, haciendo fallar la comparación de esa "palabra"
// entera contra la letra real. Ahora se usa la segmentación natural de
// whisper (sin "-ml") y se alinean RENGLONES enteros contra esos
// segmentos (ver align.rs) — mucho más tolerante a que alguna palabra
// suelta se reconozca mal, porque alcanza con que la mayoría del renglón
// se parezca, no cada palabra exacta.
#[derive(Deserialize)]
struct WhisperJsonRoot {
    transcription: Vec<WhisperSegment>,
}
#[derive(Deserialize)]
struct WhisperSegment {
    offsets: WhisperOffsets,
    text: String,
}
#[derive(Deserialize)]
struct WhisperOffsets {
    from: u32,
    to: u32,
}

fn run_whisper(dir: &Path, wav_path: &Path) -> anyhow::Result<Vec<AsrSegment>> {
    let exe = whisper_exe_path(dir);
    let model = model_path(dir);
    // Sin extensión — whisper.cpp le agrega ".json" solo (-of = "output
    // file, SIN extensión").
    let out_base = wav_path.with_extension("");
    let exe_dir = exe.parent().unwrap_or(dir);

    let mut cmd = Command::new(&exe);
    cmd.current_dir(exe_dir);
    // Bug real (reporte del usuario): "abre un CMD para eso en vez de
    // hacerlo todo dentro de la app" — whisper-cli.exe es un programa de
    // consola; lanzado desde una app de ventanas (sin consola propia),
    // Windows le abre una consola nueva y VISIBLE por default.
    // CREATE_NO_WINDOW se la saca — sigue corriendo igual, solo que sin
    // ventana. Es una bandera exclusiva de Windows (`CommandExt` de
    // `std::os::windows`, que ni siquiera EXISTE al compilar para otro
    // sistema) — en Linux no hace falta nada de esto: lanzar un proceso
    // desde una app de ventanas ahí no abre ninguna terminal visible.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let status = cmd
        .arg("-m")
        .arg(&model)
        .arg("-f")
        .arg(wav_path)
        .arg("-oj")
        .arg("-of")
        .arg(&out_base)
        .arg("-l")
        .arg("auto")
        .status()?;
    if !status.success() {
        anyhow::bail!("whisper-cli terminó con error (código {:?})", status.code());
    }

    let json_path = out_base.with_extension("json");
    let json_text = std::fs::read_to_string(&json_path)?;
    let _ = std::fs::remove_file(&json_path);
    let root: WhisperJsonRoot = serde_json::from_str(&json_text)?;

    let mut segments = Vec::new();
    for seg in root.transcription {
        let text = seg.text.trim();
        if text.is_empty() {
            continue;
        }
        segments.push(AsrSegment {
            text: text.to_string(),
            start_ms: seg.offsets.from,
            end_ms: seg.offsets.to,
        });
    }
    Ok(segments)
}

// Saca cualquier marca de tiempo que el renglón YA tuviera (LRC real entre
// corchetes, o el formato de pantalla "0:09.45  texto" que ya usa el resto
// de la app) — sin esto, un renglón que ya tenía sincronía (aunque sea la
// sintética/aproximada de siempre) le metía un token falso tipo "0:09.45"
// a la cola de palabras a alinear, como si fuera parte de la letra
// cantada. Devuelve "" para un renglón que era SOLO la marca de tiempo
// (un tramo instrumental) — se descarta más abajo, no hay letra ahí para
// alinear de todas formas.
fn strip_existing_timestamp(line: &str) -> String {
    let trimmed = line.trim();

    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some(close_idx) = rest.find(']') {
            let tag = &rest[..close_idx];
            if is_plausible_timestamp_tag(tag) {
                return rest[close_idx + 1..].trim().to_string();
            }
        }
    }

    let bytes = trimmed.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i >= bytes.len() || bytes[i] != b':' {
        return trimmed.to_string(); // no arranca con "N:" — no es este formato
    }
    i += 1;
    let after_colon = i;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == after_colon {
        return trimmed.to_string(); // "N:" sin dígitos después — no es esto
    }
    if i < bytes.len() && bytes[i] == b'.' {
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
    }
    if i == bytes.len() {
        return String::new(); // "0:09.45" solo = tramo instrumental
    }
    if bytes[i].is_ascii_whitespace() {
        return trimmed[i..].trim().to_string();
    }
    trimmed.to_string() // algo pegado ahí que no es un separador — no es una marca de tiempo real
}

fn is_plausible_timestamp_tag(tag: &str) -> bool {
    let mut parts = tag.split(':');
    let Some(mm) = parts.next() else { return false };
    let Some(rest) = parts.next() else { return false };
    if parts.next().is_some() {
        return false;
    }
    if mm.is_empty() || !mm.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let ss = rest.split('.').next().unwrap_or("");
    !ss.is_empty() && ss.chars().all(|c| c.is_ascii_digit())
}

fn build_synced_lyrics(reference_lines: &[String], line_times: &[u32]) -> SyncedLyrics {
    let mut lines = Vec::with_capacity(reference_lines.len());
    let mut last_t = 0u32;
    for (i, text) in reference_lines.iter().enumerate() {
        // .max(last_t): el resto de la app asume tiempos crecientes — una
        // interpolación rarísima no debería poder mandar una línea antes
        // que la anterior.
        let t = line_times.get(i).copied().unwrap_or(last_t).max(last_t);
        last_t = t;
        lines.push(LyricLine {
            start_ms: t,
            text: text.clone(),
            words: None,
        });
    }
    SyncedLyrics {
        lines,
        has_word_level_sync: false,
        // Esto viene de alinear la letra contra timestamps de verdad
        // detectados por whisper.cpp (no un reparto parejo inventado) —
        // no es "sincronía sintética" en el sentido de `is_synthetic_sync`,
        // aunque tampoco sea perfecta.
        is_synthetic_sync: false,
    }
}

/// Punto de entrada único: se encarga de todo (descargar lo que falte,
/// preparar el audio, transcribir, alinear) y devuelve la letra ya
/// sincronizada, lista para mostrarse/guardarse con el mismo formato que
/// usa el resto de la app. Bloqueante a propósito — quien llama (el
/// comando de Tauri) lo corre en un hilo aparte (`spawn_blocking`), no en
/// el loop async principal.
pub fn run(app: &AppHandle, data_dir: &Path, audio_path: &Path, reference_text: &str) -> anyhow::Result<SyncedLyrics> {
    let dir = auto_sync_dir(data_dir);
    download::ensure_ready(app, &dir)?;

    download::emit(app, "preparing_audio", -1.0, "Preparando el audio...");
    let tmp_wav = std::env::temp_dir().join(format!("sonora-autosync-{}.wav", uuid::Uuid::new_v4()));
    let prep_result = prepare_wav_for_whisper(audio_path, &tmp_wav);
    if let Err(e) = prep_result {
        let _ = std::fs::remove_file(&tmp_wav);
        return Err(e);
    }

    download::emit(app, "transcribing", -1.0, "Reconociendo la voz — puede tardar unos minutos...");
    let segments_result = run_whisper(&dir, &tmp_wav);
    let _ = std::fs::remove_file(&tmp_wav);
    let segments = segments_result?;

    download::emit(app, "aligning", -1.0, "Alineando con la letra...");
    let reference_lines: Vec<String> = reference_text
        .lines()
        .map(strip_existing_timestamp)
        .filter(|l| !l.is_empty())
        .collect();
    if reference_lines.is_empty() {
        anyhow::bail!("No hay letra escrita para alinear — pegá o escribí la letra primero.");
    }
    let ref_line_words: Vec<Vec<String>> = reference_lines.iter().map(|l| l.split_whitespace().map(String::from).collect()).collect();
    let line_times = align::align_line_times(&ref_line_words, &segments);
    let synced = build_synced_lyrics(&reference_lines, &line_times);

    download::emit(app, "done", 100.0, "Listo");
    Ok(synced)
}
