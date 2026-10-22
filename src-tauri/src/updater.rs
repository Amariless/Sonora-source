//! Actualizaciones desde el repo público de instaladores
//! (github.com/Amariless/sonora-releases). Usa el actualizador oficial de
//! Tauri: baja `latest.json` de la última release, compara la versión
//! publicada con la de esta app, y si hay una más nueva descarga el
//! instalador y VERIFICA su firma contra la clave pública guardada en
//! `tauri.conf.json` antes de ejecutarlo (un archivo alterado o de otro
//! origen no pasa). Nada de esto mira carpetas locales de desarrollo.
//!
//! Windows: corre el instalador NSIS firmado y la app se cierra sola.
//! Linux: reemplaza el AppImage con el que se está corriendo; si la app no
//! se lanzó desde un AppImage (por ejemplo una copia compilada a mano) no
//! puede reemplazarse a sí misma, y la interfaz manda a la página de
//! descargas en vez de intentarlo.

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

#[derive(Serialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub available: bool,
    pub new_version: Option<String>,
    pub notes: Option<String>,
    /// `false` en Linux cuando no se corre desde un AppImage — ahí hay que
    /// bajar el instalador a mano (ver comentario del módulo).
    pub can_self_install: bool,
}

fn can_self_install() -> bool {
    cfg!(windows) || std::env::var_os("APPIMAGE").is_some()
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<UpdateInfo, String> {
    let current_version = app.package_info().version.to_string();
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| e.to_string())?;
    Ok(match update {
        Some(u) => UpdateInfo {
            current_version,
            available: true,
            new_version: Some(u.version.clone()),
            notes: u.body.clone().filter(|b| !b.trim().is_empty()),
            can_self_install: can_self_install(),
        },
        None => UpdateInfo {
            current_version,
            available: false,
            new_version: None,
            notes: None,
            can_self_install: can_self_install(),
        },
    })
}

#[derive(Clone, Serialize)]
struct UpdateProgress {
    downloaded: u64,
    total: Option<u64>,
}

#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    if !can_self_install() {
        return Err("Esta copia de Sonora no se puede reemplazar sola (no se abrió desde un AppImage). Bajá el instalador desde la página de descargas.".into());
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Ya estás en la última versión.".to_string())?;

    let mut downloaded: u64 = 0;
    let progress_app = app.clone();
    update
        .download_and_install(
            move |chunk_len, total| {
                downloaded += chunk_len as u64;
                let _ = progress_app.emit("update-progress", UpdateProgress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;

    // Windows ya cerró la app al lanzar el instalador; en Linux hay que
    // relanzar el AppImage nuevo.
    app.restart();
}
