//! Registro a archivo. En Windows la versión instalada no tiene consola: sin esto, los avisos y los
//! errores (y el motivo de un cierre inesperado) se perdían. Todo lo que sale por `log` va a la
//! consola de siempre Y a `<datos>/logs/sonora.log` (se rota a `sonora.old.log` pasado 1 MB, así
//! que nunca ocupa más de ~2 MB). Un `panic` también queda escrito, con su ubicación y la pila.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const MAX_LOG_BYTES: u64 = 1024 * 1024;
static FILE: OnceLock<Mutex<File>> = OnceLock::new();
static DIR: OnceLock<PathBuf> = OnceLock::new();

struct Tee;

impl Write for Tee {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let _ = io::stderr().write_all(buf);
        if let Some(file) = FILE.get() {
            if let Ok(mut f) = file.lock() {
                let _ = f.write_all(buf);
            }
        }
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Arranca el registro (consola) y el aviso de caídas. El archivo se suma luego con `attach_file`,
/// cuando ya se sabe la carpeta de datos.
pub fn init() {
    let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("warn,symphonia_bundle_mp3=error,symphonia_core=error,symphonia_format_isomp4=error"))
        .target(env_logger::Target::Pipe(Box::new(Tee)))
        .try_init();
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("PANIC: {info}\n{}", std::backtrace::Backtrace::force_capture());
        default_hook(info);
    }));
}

/// Empieza a escribir en `<dir>/sonora.log` (carpeta de registros).
pub fn attach_file(dir: &Path) {
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    let path = dir.join("sonora.log");
    if fs::metadata(&path).map(|m| m.len() > MAX_LOG_BYTES).unwrap_or(false) {
        let _ = fs::rename(&path, dir.join("sonora.old.log"));
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "\n--- Sonora {} · {} ---", env!("CARGO_PKG_VERSION"), chrono::Local::now().format("%Y-%m-%d %H:%M:%S"));
        let _ = FILE.set(Mutex::new(f));
        let _ = DIR.set(dir.to_path_buf());
    }
}

pub fn dir() -> Option<&'static PathBuf> {
    DIR.get()
}
