//! Lo que suena, contado a otros programas (Windows y Linux). La interfaz entrega la pista, la letra y los
//! modos; de acá lo toman MPRIS (Linux, ver `mpris.rs`), los controles multimedia de Windows (`smtc.rs`) y el
//! archivo `now-playing.json` (+ `lyrics.lrc`) para widgets y scripts:
//! - Linux: `$XDG_RUNTIME_DIR/sonora/`
//! - Windows: `%APPDATA%\com.sonora.player\now-playing\`

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::commands::AppState;

/// Una línea de letra sincronizada.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedLine {
    pub time_ms: u32,
    pub text: String,
}

/// Lo que la interfaz le cuenta a Rust de lo que suena. La posición y si suena o está en pausa se leen
/// directo del motor de audio.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalInfo {
    pub has_track: bool,
    pub path: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub year: Option<i32>,
    pub duration_secs: f64,
    pub cover_path: Option<String>,
    pub shuffle: bool,
    /// "off" | "all" | "one"
    pub repeat: String,
    pub volume: f64,
    pub lyrics_plain: Option<String>,
    pub lyrics_synced: Vec<SyncedLine>,
}

static INFO: OnceLock<Mutex<(u64, ExternalInfo)>> = OnceLock::new();
/// Carpeta donde se escribe la exportación (para marcar "parado" al salir).
static EXPORT_DIR: OnceLock<PathBuf> = OnceLock::new();

fn info_cell() -> &'static Mutex<(u64, ExternalInfo)> {
    INFO.get_or_init(|| Mutex::new((0, ExternalInfo { repeat: "off".into(), ..Default::default() })))
}

pub fn set_info(info: ExternalInfo) {
    let mut g = info_cell().lock().unwrap_or_else(|e| e.into_inner());
    g.0 += 1;
    g.1 = info;
}

/// (número de cambio, información actual)
pub fn snapshot() -> (u64, ExternalInfo) {
    info_cell().lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Playing,
    Paused,
    Stopped,
}

impl Status {
    fn name(self) -> &'static str {
        match self {
            Status::Playing => "Playing",
            Status::Paused => "Paused",
            Status::Stopped => "Stopped",
        }
    }
}

/// Estado real del motor: (estado, posición en segundos).
pub fn engine_state(app: &AppHandle) -> (Status, f64) {
    let state = app.state::<AppState>();
    let playback = state.playback.lock().unwrap_or_else(|e| e.into_inner());
    match playback.as_ref() {
        None => (Status::Stopped, 0.0),
        Some(h) if h.is_paused.load(Ordering::Relaxed) => (Status::Paused, h.position_secs()),
        Some(h) => (Status::Playing, h.position_secs()),
    }
}

pub fn lrc_stamp(ms: u32) -> String {
    format!("[{:02}:{:02}.{:02}]", ms / 60_000, (ms % 60_000) / 1000, (ms % 1000) / 10)
}

pub fn lrc_text(lines: &[SyncedLine]) -> String {
    lines.iter().map(|l| format!("{}{}\n", lrc_stamp(l.time_ms), l.text)).collect()
}

fn export_dir(app: &AppHandle) -> Option<PathBuf> {
    if cfg!(target_os = "linux") {
        Some(
            std::env::var_os("XDG_RUNTIME_DIR")
                .map(PathBuf::from)
                .filter(|p| p.is_dir())
                .unwrap_or_else(std::env::temp_dir)
                .join("sonora"),
        )
    } else {
        app.path().app_data_dir().ok().map(|d| d.join("now-playing"))
    }
}

fn export_json(info: &ExternalInfo, status: Status) -> serde_json::Value {
    let lrc = lrc_text(&info.lyrics_synced);
    serde_json::json!({
        "status": status.name(),
        "title": info.title, "artist": info.artist, "album": info.album, "albumArtist": info.album_artist,
        "genre": info.genre, "year": info.year, "path": info.path, "coverPath": info.cover_path,
        "durationSecs": info.duration_secs, "shuffle": info.shuffle, "repeat": info.repeat, "volume": info.volume,
        "lyrics": { "plain": info.lyrics_plain, "synced": info.lyrics_synced, "lrc": if lrc.is_empty() { None } else { Some(lrc) } },
    })
}

fn write_export(dir: &Path, info: &ExternalInfo, status: Status) {
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let json = export_json(info, status);
    let _ = crate::fsutil::atomic_write(&dir.join("now-playing.json"), serde_json::to_string_pretty(&json).unwrap_or_default());
    let _ = crate::fsutil::atomic_write(&dir.join("lyrics.lrc"), lrc_text(&info.lyrics_synced));
}

/// Escribe `now-playing.json` y `lyrics.lrc` cuando cambia algo.
pub fn start_export(app: AppHandle) {
    let Some(dir) = export_dir(&app) else { return };
    let _ = EXPORT_DIR.set(dir.clone());
    let _ = std::thread::Builder::new().name("sonora-nowplaying".into()).spawn(move || {
        let mut last = None;
        loop {
            let (status, _) = engine_state(&app);
            let (version, info) = snapshot();
            if last != Some((version, status)) {
                last = Some((version, status));
                write_export(&dir, &info, status);
            }
            std::thread::sleep(std::time::Duration::from_millis(300));
        }
    });
}

/// Al cerrar el programa: que nadie se quede creyendo que sigue sonando algo.
pub fn export_closed() {
    if let Some(dir) = EXPORT_DIR.get() {
        write_export(dir, &ExternalInfo { repeat: "off".into(), ..Default::default() }, Status::Stopped);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn la_exportacion_lleva_la_letra_con_marcas_y_el_estado() {
        let info = ExternalInfo {
            has_track: true,
            title: Some("Canción".into()),
            repeat: "one".into(),
            lyrics_synced: vec![SyncedLine { time_ms: 61_230, text: "Hola".into() }],
            ..Default::default()
        };
        let j = export_json(&info, Status::Paused);
        assert_eq!(j["status"], "Paused");
        assert_eq!(j["lyrics"]["lrc"], "[01:01.23]Hola\n");
        let dir = std::env::temp_dir().join(format!("sonora-export-test-{}", std::process::id()));
        write_export(&dir, &info, Status::Playing);
        write_export(&dir, &info, Status::Stopped);
        assert!(std::fs::read_to_string(dir.join("now-playing.json")).unwrap().contains("Stopped"));
        assert_eq!(std::fs::read_to_string(dir.join("lyrics.lrc")).unwrap(), "[01:01.23]Hola\n");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
