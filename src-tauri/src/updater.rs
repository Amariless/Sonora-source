//! Actualizaciones desde el repo público de instaladores
//! (github.com/Amariless/Sonora). Usa el actualizador oficial de
//! Tauri: baja `latest.json` de la última release, compara la versión
//! publicada con la de esta app, y si hay una más nueva la descarga y
//! VERIFICA su firma contra la clave pública guardada en `tauri.conf.json`
//! antes de tocar nada (un archivo alterado o de otro origen no pasa). Nada
//! de esto mira carpetas locales de desarrollo.
//!
//! Cómo se instala según la copia:
//! - Windows: corre el instalador NSIS firmado y la app se cierra sola.
//! - Linux desde un AppImage: se reemplaza el AppImage.
//! - Linux con el programa suelto en una carpeta del usuario: baja el
//!   programa suelto publicado (`linux-x86_64-bin`), comprueba que arranca en
//!   este equipo y lo cambia por el actual (el anterior queda al lado como
//!   `.anterior`).
//! - Linux instalado en carpetas del sistema (sin permiso para escribir): la
//!   interfaz muestra un comando para copiar y pegar en una terminal.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Entrada de `latest.json` con el programa suelto (ver scripts/publish-release.py).
const BIN_TARGET: &str = "linux-x86_64-bin";
const DOWNLOADS: &str = "https://github.com/Amariless/Sonora/releases/latest/download";

#[derive(Serialize)]
pub struct UpdateInfo {
    pub current_version: String,
    pub available: bool,
    pub new_version: Option<String>,
    pub notes: Option<String>,
    /// `true` si la app puede instalar la versión nueva ella sola.
    pub can_self_install: bool,
    /// Cuando no puede: comando para actualizar desde una terminal (solo Linux).
    pub command: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Method {
    /// El instalador del actualizador de Tauri (Windows, AppImage).
    Native,
    /// Cambiar el programa suelto que se está usando.
    SwapBinary(PathBuf),
    /// No se puede escribir donde está instalada.
    Manual(String),
}

fn method() -> Method {
    if cfg!(windows) || std::env::var_os("APPIMAGE").is_some() {
        return Method::Native;
    }
    let Some(exe) = std::env::current_exe().ok().map(|p| without_deleted_mark(&p)) else {
        return Method::Manual(manual_command(Path::new("/usr/bin/sonora"), package_tool()));
    };
    if cfg!(target_arch = "x86_64") && !exe.starts_with("/usr") && exe.parent().is_some_and(can_write_in) {
        Method::SwapBinary(exe)
    } else {
        Method::Manual(manual_command(&exe, package_tool()))
    }
}

/// Si el archivo se reemplazó con la app abierta, Linux lo nombra "… (deleted)".
fn without_deleted_mark(path: &Path) -> PathBuf {
    match path.to_str().and_then(|s| s.strip_suffix(" (deleted)")) {
        Some(clean) => PathBuf::from(clean),
        None => path.to_path_buf(),
    }
}

fn can_write_in(dir: &Path) -> bool {
    let probe = dir.join(format!(".sonora-prueba-{}", std::process::id()));
    let ok = std::fs::OpenOptions::new().write(true).create_new(true).open(&probe).is_ok();
    if ok {
        let _ = std::fs::remove_file(&probe);
    }
    ok
}

/// El gestor de paquetes del sistema, para las copias instaladas con el `.deb` o el `.rpm`.
fn package_tool() -> Option<&'static str> {
    ["apt", "dnf", "zypper"].into_iter().find(|tool| Path::new("/usr/bin").join(tool).exists())
}

/// Entre comillas simples, para pegarlo en cualquier terminal aunque la ruta tenga espacios.
fn quoted(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

fn manual_command(exe: &Path, tool: Option<&str>) -> String {
    match tool.filter(|_| exe.starts_with("/usr")) {
        Some("apt") => format!("curl -fL -o /tmp/sonora.deb {DOWNLOADS}/Sonora-Linux-amd64.deb && sudo apt install /tmp/sonora.deb"),
        Some("dnf") => format!("sudo dnf install {DOWNLOADS}/Sonora-Linux-x86_64.rpm"),
        Some("zypper") => format!("sudo zypper install --allow-unsigned-rpm {DOWNLOADS}/Sonora-Linux-x86_64.rpm"),
        _ => format!(
            "curl -fL -o /tmp/sonora-nueva {DOWNLOADS}/Sonora-Linux-x86_64 && sudo install -m 755 /tmp/sonora-nueva {}",
            quoted(exe)
        ),
    }
}

/// Busca la versión nueva para el programa suelto. `Ok(Ok(None))` = ya está al día;
/// `Ok(Err(()))` = hay versión nueva pero se publicó sin programa suelto.
async fn check_binary(app: &AppHandle) -> Result<Result<Option<Update>, ()>, String> {
    let updater = app.updater_builder().target(BIN_TARGET).build().map_err(|e| e.to_string())?;
    match updater.check().await {
        Ok(update) => Ok(Ok(update)),
        Err(tauri_plugin_updater::Error::TargetNotFound(_)) => Ok(Err(())),
        Err(e) => Err(e.to_string()),
    }
}

async fn check_native(app: &AppHandle) -> Result<Option<Update>, String> {
    app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<UpdateInfo, String> {
    let (update, can_self_install, command) = match method() {
        Method::Native => (check_native(&app).await?, true, None),
        Method::SwapBinary(_) => match check_binary(&app).await? {
            Ok(update) => (update, true, None),
            Err(()) => (check_native(&app).await?, false, None),
        },
        Method::Manual(command) => (check_native(&app).await?, false, Some(command)),
    };
    Ok(UpdateInfo {
        current_version: app.package_info().version.to_string(),
        available: update.is_some(),
        new_version: update.as_ref().map(|u| u.version.clone()),
        notes: update.and_then(|u| u.body).filter(|b| !b.trim().is_empty()),
        can_self_install,
        command,
    })
}

#[derive(Clone, Serialize)]
struct UpdateProgress {
    downloaded: u64,
    total: Option<u64>,
}

fn progress_reporter(app: AppHandle) -> impl FnMut(usize, Option<u64>) {
    let mut downloaded: u64 = 0;
    let mut reported: u64 = 0;
    move |chunk_len, total| {
        downloaded += chunk_len as u64;
        // Con avisos cada 256 KB alcanza: uno por trozo satura la interfaz.
        if downloaded - reported >= 256 * 1024 || total == Some(downloaded) {
            reported = downloaded;
            let _ = app.emit("update-progress", UpdateProgress { downloaded, total });
        }
    }
}

#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    const UP_TO_DATE: &str = "Ya estás en la última versión.";
    match method() {
        Method::Native => {
            let update = check_native(&app).await?.ok_or(UP_TO_DATE)?;
            update
                .download_and_install(progress_reporter(app.clone()), || {})
                .await
                .map_err(|e| e.to_string())?;
        }
        Method::SwapBinary(exe) => {
            let update = check_binary(&app)
                .await?
                .map_err(|()| "Esta versión se publicó sin el programa para Linux.")?
                .ok_or(UP_TO_DATE)?;
            // `download` verifica la firma: sin firma válida no devuelve nada.
            let bytes = update.download(progress_reporter(app.clone()), || {}).await.map_err(|e| e.to_string())?;
            tauri::async_runtime::spawn_blocking(move || swap_binary(&exe, &bytes))
                .await
                .map_err(|e| e.to_string())??;
        }
        Method::Manual(_) => {
            return Err("Esta copia de Sonora está instalada en una carpeta del sistema: actualízala con el comando.".into());
        }
    }
    // Windows ya cerró la app al lanzar el instalador; en Linux hay que abrir la nueva.
    app.restart();
}

/// Deja `bytes` en el lugar de `exe`, solo si arrancan en este equipo. El programa anterior queda al lado.
fn swap_binary(exe: &Path, bytes: &[u8]) -> Result<(), String> {
    let name = exe.file_name().ok_or("No se encontró el programa instalado.")?.to_string_lossy().into_owned();
    let fresh = exe.with_file_name(format!("{name}.nueva"));
    let previous = exe.with_file_name(format!("{name}.anterior"));
    let result = (|| {
        std::fs::write(&fresh, bytes).map_err(|e| format!("No se pudo guardar la versión nueva: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&fresh, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
        check_it_runs(&fresh)?;
        if exe.exists() {
            std::fs::copy(exe, &previous).map_err(|e| format!("No se pudo guardar la versión anterior: {e}"))?;
        }
        // Renombrar es de un solo golpe: nunca queda un programa a medias.
        std::fs::rename(&fresh, exe).map_err(|e| format!("No se pudo reemplazar el programa: {e}"))
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&fresh);
    }
    result
}

/// `--version` solo imprime y sale (ver main.rs): si faltara una biblioteca del sistema, falla aquí.
fn check_it_runs(program: &Path) -> Result<(), String> {
    const FAILED: &str = "La versión nueva no arranca en este equipo; se dejó la actual.";
    let mut child = std::process::Command::new(program)
        .arg("--version")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("{FAILED} ({e})"))?;
    let start = Instant::now();
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        if start.elapsed() > Duration::from_secs(10) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(FAILED.into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() && out.stdout.starts_with(b"Sonora ") {
        Ok(())
    } else {
        let why = String::from_utf8_lossy(&out.stderr);
        Err(format!("{FAILED} {}", why.lines().next().unwrap_or("")).trim().to_string())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sonora-upd-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn el_programa_se_cambia_solo_si_la_version_nueva_arranca() {
        let dir = temp_dir("swap");
        let exe = dir.join("sonora");
        std::fs::write(&exe, "vieja").unwrap();

        assert!(swap_binary(&exe, b"#!/bin/sh\nexit 1\n").is_err());
        assert_eq!(std::fs::read_to_string(&exe).unwrap(), "vieja");
        assert!(!dir.join("sonora.nueva").exists());

        swap_binary(&exe, b"#!/bin/sh\necho 'Sonora 9.9.9'\n").unwrap();
        assert!(std::fs::read_to_string(&exe).unwrap().contains("9.9.9"));
        assert_eq!(std::fs::read_to_string(dir.join("sonora.anterior")).unwrap(), "vieja");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn el_comando_manual_sirve_con_rutas_con_espacios() {
        let apt = manual_command(Path::new("/usr/bin/sonora"), Some("apt"));
        assert!(apt.contains("Sonora-Linux-amd64.deb && sudo apt install"));
        assert!(manual_command(Path::new("/usr/bin/sonora"), Some("dnf")).ends_with("Sonora-Linux-x86_64.rpm"));
        assert!(manual_command(Path::new("/usr/bin/sonora"), Some("zypper")).starts_with("sudo zypper install"));
        let other = manual_command(Path::new("/opt/Mis apps/sonora"), Some("apt"));
        assert!(other.ends_with("sudo install -m 755 /tmp/sonora-nueva '/opt/Mis apps/sonora'"));
        assert_eq!(without_deleted_mark(Path::new("/x/sonora (deleted)")), PathBuf::from("/x/sonora"));
    }
}
