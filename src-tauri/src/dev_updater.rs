//! Actualizador desde el build de desarrollo. Herramienta de uso personal
//! para esta máquina en particular (rutas fijas, no pensado para
//! redistribuir): compila la versión de desarrollo en `DEV_DIR` y
//! reemplaza el .exe instalado en `INSTALL_DIR`, sin pasar por el
//! instalador NSIS completo — el "build instalado" hoy es solo el .exe
//! copiado a mano junto a un uninstall.exe, sin carpetas de recursos.
//!
//! El cierre de la instancia corriendo, la compilación y el relanzamiento
//! corren en un .bat generado al vuelo y lanzado en su propia consola
//! (con `start`), para que sobreviva aunque esta app se cierre a mitad de
//! camino (el propio .bat es quien la cierra con `taskkill`).
//!
//! Solo tiene sentido en Windows. En otras plataformas es un no-op con la
//! misma firma (ver `noop` al final).

#[cfg(windows)]
mod win {
    use std::path::{Path, PathBuf};
    use std::process::Command;

    const DEV_DIR: &str = r"C:\Users\User\sonora";
    const INSTALL_DIR: &str = r"C:\Programas\Misc\Sonora";
    const EXE_NAME: &str = "sonora.exe";
    const HASH_FILE_NAME: &str = ".sonora-build-hash";

    #[derive(serde::Serialize)]
    pub struct DevUpdateStatus {
        pub dev_dir_found: bool,
        pub install_dir_found: bool,
        pub has_changes: bool,
    }

    /// Hash del código fuente relevante (frontend + backend + manifiestos),
    /// para poder distinguir "hay cambios sin compilar" de "ya está
    /// actualizado" sin depender de git (el repo no usa git todavía) ni de
    /// bump manual de versión.
    fn hash_dev_source() -> anyhow::Result<String> {
        use sha2::{Digest, Sha256};

        let dev_dir = Path::new(DEV_DIR);
        let mut files: Vec<PathBuf> = Vec::new();

        let mut collect_dir = |root: PathBuf| {
            if !root.exists() {
                return;
            }
            for entry in walkdir::WalkDir::new(&root).into_iter().filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                name != "node_modules" && name != "target" && name != "dist" && name != ".git"
            }) {
                if let Ok(entry) = entry {
                    if entry.file_type().is_file() {
                        files.push(entry.into_path());
                    }
                }
            }
        };
        collect_dir(dev_dir.join("src"));
        collect_dir(dev_dir.join("src-tauri").join("src"));

        for extra in ["package.json", "src-tauri/Cargo.toml", "src-tauri/tauri.conf.json"] {
            let p = dev_dir.join(extra);
            if p.exists() {
                files.push(p);
            }
        }
        files.sort();

        let mut hasher = Sha256::new();
        for path in files {
            if let Ok(bytes) = std::fs::read(&path) {
                hasher.update(path.to_string_lossy().as_bytes());
                hasher.update(&bytes);
            }
        }
        Ok(format!("{:x}", hasher.finalize()))
    }

    pub fn check() -> anyhow::Result<DevUpdateStatus> {
        let dev_dir_found = Path::new(DEV_DIR).join("src-tauri").join("Cargo.toml").exists();
        let install_dir_found = Path::new(INSTALL_DIR).join(EXE_NAME).exists();

        let has_changes = if dev_dir_found {
            let current_hash = hash_dev_source()?;
            let stored_hash_path = Path::new(INSTALL_DIR).join(HASH_FILE_NAME);
            let stored_hash = std::fs::read_to_string(&stored_hash_path).unwrap_or_default();
            current_hash.trim() != stored_hash.trim()
        } else {
            false
        };

        Ok(DevUpdateStatus { dev_dir_found, install_dir_found, has_changes })
    }

    /// Dispara el .bat que cierra Sonora, compila la versión de desarrollo
    /// en modo release (sin bundlear instalador) y reemplaza el .exe
    /// instalado. Esta función vuelve casi inmediatamente — no espera a
    /// que termine la compilación, esa corre en la consola aparte.
    pub fn run_update() -> anyhow::Result<()> {
        let current_hash = hash_dev_source()?;
        let script_path = std::env::temp_dir().join("sonora-update.bat");

        let script = format!(
            r#"@echo off
title Sonora - Actualizando
echo Cerrando Sonora...
taskkill /IM {exe} /F >nul 2>&1
:waitloop
tasklist /FI "IMAGENAME eq {exe}" 2>NUL | find /I "{exe}" >NUL
if not errorlevel 1 (
    timeout /T 1 /NOBREAK >nul
    goto waitloop
)
echo Compilando build de desarrollo, esto puede tardar unos minutos...
cd /D "{dev_dir}"
call npm run tauri build -- --no-bundle
if errorlevel 1 (
    echo.
    echo La compilacion fallo. Revisa los errores de arriba.
    pause
    exit /b 1
)
echo Instalando build nuevo...
copy /Y "{dev_dir}\src-tauri\target\release\{exe}" "{install_dir}\{exe}" >nul
if errorlevel 1 (
    echo.
    echo No se pudo copiar el ejecutable nuevo.
    pause
    exit /b 1
)
echo {hash}> "{install_dir}\{hash_file}"
echo Reabriendo Sonora...
start "" "{install_dir}\{exe}"
exit
"#,
            exe = EXE_NAME,
            dev_dir = DEV_DIR,
            install_dir = INSTALL_DIR,
            hash = current_hash,
            hash_file = HASH_FILE_NAME,
        );

        std::fs::write(&script_path, script)?;

        // "start" abre una consola NUEVA e independiente para el .bat —
        // sigue viva aunque Sonora se cierre a mitad de camino (el propio
        // .bat es quien la cierra, con taskkill, al principio).
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        Command::new("cmd")
            .args(["/C", "start", "Sonora - Actualizando", &script_path.to_string_lossy()])
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()?;

        Ok(())
    }
}

#[cfg(windows)]
pub use win::*;

// --- No-op en plataformas que no son Windows ---
#[cfg(not(windows))]
pub mod noop {
    #[derive(serde::Serialize)]
    pub struct DevUpdateStatus {
        pub dev_dir_found: bool,
        pub install_dir_found: bool,
        pub has_changes: bool,
    }

    pub fn check() -> anyhow::Result<DevUpdateStatus> {
        Ok(DevUpdateStatus { dev_dir_found: false, install_dir_found: false, has_changes: false })
    }
    pub fn run_update() -> anyhow::Result<()> {
        anyhow::bail!("El auto-actualizador solo tiene sentido en la máquina de desarrollo (Windows)")
    }
}
#[cfg(not(windows))]
pub use noop::*;
