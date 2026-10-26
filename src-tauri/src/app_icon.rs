//! Ícono personalizado de la app, aplicado al instante y sin recompilar.
//!
//! El ícono incrustado en el ejecutable no se puede cambiar sin volver a
//! compilar, pero casi todo lo que el usuario ve sí: la ventana (y su botón
//! en la barra de tareas mientras está abierta), el ícono de la bandeja y
//! los accesos directos (escritorio y menú de aplicaciones). Eso es lo que
//! cambia esto. Un ícono ya anclado a la barra de tareas de Windows hay que
//! volver a anclarlo para que tome el nuevo.

use std::path::{Path, PathBuf};
use tauri::image::Image;
use tauri::{AppHandle, Manager};

const SIZE: u32 = 256;

fn icon_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("app_icon")
}

fn png_path(data_dir: &Path) -> PathBuf {
    icon_dir(data_dir).join("custom.png")
}

fn ico_path(data_dir: &Path) -> PathBuf {
    icon_dir(data_dir).join("custom.ico")
}

fn load_saved(data_dir: &Path) -> Option<Image<'static>> {
    let img = image::open(png_path(data_dir)).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    Some(Image::new_owned(img.into_raw(), w, h))
}

fn set_window_and_tray(app: &AppHandle, icon: Option<Image<'static>>) {
    let icon = icon.or_else(|| app.default_window_icon().map(|i| i.clone().to_owned()));
    let Some(icon) = icon else { return };
    for (_, window) in app.webview_windows() {
        let _ = window.set_icon(icon.clone());
    }
    crate::tray::set_icon(app, icon);
}

/// Al arrancar: si hay un ícono guardado, lo aplica a ventanas y bandeja.
pub fn apply_saved(app: &AppHandle, data_dir: &Path) {
    if let Some(icon) = load_saved(data_dir) {
        set_window_and_tray(app, Some(icon));
    }
}

/// `source = Some(imagen)` guarda y aplica el ícono; `None` vuelve al original.
/// Devuelve un texto corto para mostrar el resultado.
pub fn apply(app: &AppHandle, data_dir: &Path, source: Option<&Path>) -> Result<String, String> {
    let dir = icon_dir(data_dir);
    match source {
        Some(src) => {
            let img = image::open(src).map_err(|e| format!("No se pudo leer la imagen: {e}"))?;
            let img = img.resize_to_fill(SIZE, SIZE, image::imageops::FilterType::Lanczos3);
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            img.save(png_path(data_dir)).map_err(|e| format!("No se pudo guardar el ícono: {e}"))?;
            img.save(ico_path(data_dir)).map_err(|e| format!("No se pudo guardar el ícono: {e}"))?;
        }
        None => {
            let _ = std::fs::remove_file(png_path(data_dir));
            let _ = std::fs::remove_file(ico_path(data_dir));
        }
    }
    set_window_and_tray(app, load_saved(data_dir));
    let shortcuts = update_shortcuts(data_dir, source.is_some());
    Ok(match (source.is_some(), shortcuts) {
        (true, true) => "Listo: ventana, bandeja y accesos directos actualizados.".to_string(),
        (true, false) => "Listo en la ventana y la bandeja. No se encontraron accesos directos para actualizar.".to_string(),
        (false, _) => "Ícono original restaurado.".to_string(),
    })
}

/// Cambia el ícono de los accesos directos de Sonora. `true` si tocó alguno.
#[cfg(target_os = "linux")]
fn update_shortcuts(data_dir: &Path, custom: bool) -> bool {
    let Some(home) = std::env::var_os("HOME") else { return false };
    let desktop = PathBuf::from(home).join(".local/share/applications/sonora.desktop");
    let Ok(text) = std::fs::read_to_string(&desktop) else { return false };
    let new_icon = if custom {
        png_path(data_dir).to_string_lossy().into_owned()
    } else {
        // El instalador deja `icon.png` junto al ejecutable.
        match std::env::current_exe().ok().and_then(|e| e.parent().map(|p| p.join("icon.png"))) {
            Some(p) if p.exists() => p.to_string_lossy().into_owned(),
            _ => "sonora".to_string(),
        }
    };
    let updated: String = text
        .lines()
        .map(|l| if l.starts_with("Icon=") { format!("Icon={new_icon}") } else { l.to_string() })
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    crate::fsutil::atomic_write(&desktop, updated.as_bytes()).is_ok()
}

/// Reescribe el ícono de los .lnk (escritorio y menú Inicio) que apuntan a
/// este ejecutable. Se hace con PowerShell porque es la forma más corta de
/// editar un acceso directo sin sumar dependencias.
#[cfg(windows)]
fn update_shortcuts(data_dir: &Path, custom: bool) -> bool {
    use std::os::windows::process::CommandExt;
    let Ok(exe) = std::env::current_exe() else { return false };
    let icon = if custom { ico_path(data_dir) } else { exe.clone() };
    let quote = |p: &Path| p.display().to_string().replace('\'', "''");
    let script = format!(
        r#"$exe = '{exe}'; $icon = '{icon},0'; $n = 0
$dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'), [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('CommonPrograms'))
$sh = New-Object -ComObject WScript.Shell
foreach ($d in $dirs) {{ if ($d -and (Test-Path $d)) {{ Get-ChildItem -Path $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object {{
  try {{ $l = $sh.CreateShortcut($_.FullName); if ($l.TargetPath -eq $exe) {{ $l.IconLocation = $icon; $l.Save(); $n++ }} }} catch {{}} }} }} }}
Write-Output $n"#,
        exe = quote(&exe),
        icon = quote(&icon),
    );
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.trim().parse::<u32>().ok())
        .map(|n| n > 0)
        .unwrap_or(false)
}

#[cfg(not(any(windows, target_os = "linux")))]
fn update_shortcuts(_data_dir: &Path, _custom: bool) -> bool {
    false
}
