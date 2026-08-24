//! Descarga (una sola vez) del binario de whisper.cpp + el modelo GGML que
//! hace el reconocimiento de voz de verdad — ver el comentario grande en
//! mod.rs para el porqué de "se descarga en vez de venir embebido en el
//! .exe".

use serde::Serialize;
use std::io::{Read, Write};
use std::path::Path;
use tauri::{AppHandle, Emitter};

// Versión fijada a propósito (NO "latest"): así el nombre exacto del asset
// no puede cambiarse solo debajo nuestro en un release futuro de
// whisper.cpp (su empaquetado de Windows cambió de nombre entre versiones
// viejas). Confirmado a mano contra la release real antes de escribir esto:
// v1.9.2, asset "whisper-bin-x64.zip" — build de CPU pura (sin CUDA/BLAS),
// contiene una carpeta "Release/" con whisper-cli.exe + sus .dll
// (ggml/whisper) al lado, tal como las arma su propio script de Compress-
// Archive en CI (ver .github/workflows/release.yml de esa versión).
const WHISPER_ZIP_URL: &str = "https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip";
// Repositorio oficial de modelos GGML de whisper.cpp en Hugging Face — la
// misma URL que usa el script propio del proyecto
// (models/download-ggml-model.sh). "medium": el usuario eligió a propósito
// el modelo mediano (~1.5GB) en vez del chico — reconoce bastante mejor
// canciones CANTADAS con instrumentos de fondo, donde un modelo chico se
// equivoca mucho más que con voz hablada limpia.
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium.bin";

#[derive(Clone, Serialize)]
pub struct AutoSyncProgress {
    pub stage: String,
    /// 0..100, o -1 si esta etapa no tiene un porcentaje real que mostrar
    /// (todo lo que no sea una descarga: preparar el audio, transcribir,
    /// alinear — esas etapas solo avisan que están en curso).
    pub pct: f64,
    pub detail: String,
}

pub(crate) fn emit(app: &AppHandle, stage: &str, pct: f64, detail: &str) {
    let _ = app.emit(
        "auto-sync-progress",
        AutoSyncProgress {
            stage: stage.to_string(),
            pct,
            detail: detail.to_string(),
        },
    );
}

fn download_with_progress(app: &AppHandle, url: &str, dest: &Path, stage: &str) -> anyhow::Result<()> {
    let client = reqwest::blocking::Client::builder().user_agent("Sonora/1.0").build()?;
    let mut resp = client.get(url).send()?.error_for_status()?;
    let total = resp.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(dest)?;
    let mut buf = [0u8; 256 * 1024];
    let mut downloaded: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    loop {
        let n = resp.read(&mut buf)?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])?;
        downloaded += n as u64;
        // Cada 200ms alcanza de sobra para una barra de progreso fluida sin
        // saturar de eventos al frontend en una descarga de ~1.5GB.
        if last_emit.elapsed().as_millis() >= 200 {
            last_emit = std::time::Instant::now();
            let pct = if total > 0 { (downloaded as f64 / total as f64) * 100.0 } else { -1.0 };
            let detail = format!("{:.0} MB / {:.0} MB", downloaded as f64 / 1e6, total as f64 / 1e6);
            emit(app, stage, pct, &detail);
        }
    }
    file.flush()?;
    let pct_final = if total > 0 { 100.0 } else { -1.0 };
    emit(app, stage, pct_final, "Listo");
    Ok(())
}

/// Descarga lo que falte (binario y/o modelo) — se puede llamar de nuevo
/// sin problema si alguno de los dos ya está: cada uno se salta solo si el
/// archivo final ya existe en disco.
pub fn ensure_ready(app: &AppHandle, dir: &Path) -> anyhow::Result<()> {
    std::fs::create_dir_all(dir)?;

    let exe_path = super::whisper_exe_path(dir);
    if !exe_path.is_file() {
        emit(app, "whisper", 0.0, "Descargando whisper.cpp...");
        let zip_path = dir.join("whisper-bin-x64.zip");
        download_with_progress(app, WHISPER_ZIP_URL, &zip_path, "whisper")?;

        emit(app, "extracting", -1.0, "Descomprimiendo...");
        let file = std::fs::File::open(&zip_path)?;
        let mut archive = zip::ZipArchive::new(file)?;
        let extract_dir = dir.join("whisper-bin-x64");
        archive.extract(&extract_dir)?;
        let _ = std::fs::remove_file(&zip_path);

        if !exe_path.is_file() {
            anyhow::bail!("El .zip de whisper.cpp no traía whisper-cli.exe donde se esperaba ({}) — puede que haya cambiado su empaquetado en un release nuevo.", exe_path.display());
        }
    }

    let model = super::model_path(dir);
    if !model.is_file() {
        emit(app, "model", 0.0, "Descargando el modelo de reconocimiento de voz (~1.5 GB, una sola vez)...");
        // A un archivo temporal primero — si la descarga se corta a mitad
        // de camino (se cierra la app, se corta el internet), un .bin
        // parcial NUNCA queda con el nombre final, así que la próxima vez
        // se detecta como "todavía no está" y se reintenta entera en vez
        // de quedar con un modelo corrupto que whisper.cpp no puede leer.
        let tmp = dir.join("ggml-medium.bin.part");
        download_with_progress(app, MODEL_URL, &tmp, "model")?;
        std::fs::rename(&tmp, &model)?;
    }

    Ok(())
}
