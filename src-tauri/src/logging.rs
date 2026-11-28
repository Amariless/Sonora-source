//! Registro a archivo. En Windows la versión instalada no tiene consola: sin esto, los avisos y los
//! errores (y el motivo de un cierre inesperado) se perdían. Todo lo que sale por `log` va a la
//! consola de siempre Y a `<datos>/logs/sonora.log`. Un `panic` también queda escrito, con su
//! ubicación y la pila.
//!
//! El registro NUNCA puede crecer sin límite: un fallo de la salida de audio que se repetía miles de
//! veces por segundo llegó a escribir 18 GB en seis minutos (la rotación solo miraba el tamaño al
//! arrancar). Ahora:
//! - un mensaje igual al anterior no se vuelve a escribir (solo se anota cuántas veces se repitió);
//! - hay un tope de renglones por segundo, para ráfagas de mensajes distintos entre sí;
//! - la rotación (a `sonora.old.log`) ocurre en cualquier momento al pasar 1 MB, así que entre los dos
//!   archivos nunca ocupan más de ~2 MB;
//! - al arrancar se borra cualquier registro gigante que haya dejado una versión anterior.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

const MAX_LOG_BYTES: u64 = 1024 * 1024;
/// Un registro más grande que esto solo puede venir del fallo de repetición: no tiene nada que conservar.
const RUNAWAY_LOG_BYTES: u64 = 8 * MAX_LOG_BYTES;
const MAX_LINES_PER_SEC: u32 = 50;
/// Un solo mensaje (una pila de un `panic`, por ejemplo) no pasa de esto.
const MAX_RECORD_BYTES: usize = 32 * 1024;

static FILE: OnceLock<Mutex<Sink>> = OnceLock::new();
static DIR: OnceLock<PathBuf> = OnceLock::new();
static LIMITER: OnceLock<Mutex<Limiter>> = OnceLock::new();

struct Sink {
    dir: PathBuf,
    file: File,
    size: u64,
}

impl Sink {
    fn open(dir: &Path) -> Option<Self> {
        let path = dir.join("sonora.log");
        let file = OpenOptions::new().create(true).append(true).open(&path).ok()?;
        let size = file.metadata().map(|m| m.len()).unwrap_or(0);
        Some(Sink { dir: dir.to_path_buf(), file, size })
    }

    fn write(&mut self, data: &[u8]) {
        if self.size > MAX_LOG_BYTES {
            self.rotate();
        }
        if self.file.write_all(data).is_ok() {
            self.size += data.len() as u64;
        }
    }

    fn rotate(&mut self) {
        let path = self.dir.join("sonora.log");
        let old = self.dir.join("sonora.old.log");
        // En Windows no se puede renombrar sobre un archivo que existe.
        let _ = fs::remove_file(&old);
        let renamed = fs::rename(&path, &old).is_ok();
        let mut options = OpenOptions::new();
        options.create(true);
        if renamed {
            options.append(true);
        } else {
            // Si no se pudo apartar (otro programa lo tiene abierto), se empieza de cero.
            options.write(true).truncate(true);
        }
        if let Ok(f) = options.open(&path) {
            self.file = f;
            self.size = 0;
        }
    }
}

/// Decide qué se escribe: descarta repeticiones y ráfagas, y avisa cuántas fueron.
struct Limiter {
    last: Vec<u8>,
    repeats: u64,
    window: Instant,
    in_window: u32,
    dropped: u64,
}

impl Limiter {
    fn new(now: Instant) -> Self {
        Limiter { last: Vec::new(), repeats: 0, window: now, in_window: 0, dropped: 0 }
    }

    /// Devuelve lo que hay que escribir por este registro (vacío = nada).
    fn filter(&mut self, record: &[u8], now: Instant) -> Vec<u8> {
        let mut out = Vec::new();
        let key = without_timestamp(record);
        if key == self.last.as_slice() {
            self.repeats += 1;
            // De vez en cuando se deja constancia de que sigue pasando (100, 10 000, 1 000 000…).
            if matches!(self.repeats, 100 | 10_000 | 1_000_000 | 100_000_000) {
                out.extend_from_slice(format!("  (el mensaje anterior lleva {} repeticiones)\n", self.repeats).as_bytes());
            }
            return out;
        }
        if now.duration_since(self.window).as_secs() >= 1 {
            self.window = now;
            self.in_window = 0;
        }
        if self.in_window >= MAX_LINES_PER_SEC {
            self.dropped += 1;
            return out;
        }
        self.in_window += 1;
        if self.repeats > 0 {
            out.extend_from_slice(format!("  (el mensaje anterior se repitió {} veces)\n", self.repeats).as_bytes());
            self.repeats = 0;
        }
        if self.dropped > 0 {
            out.extend_from_slice(format!("  (se omitieron {} mensajes por llegar demasiados a la vez)\n", self.dropped).as_bytes());
            self.dropped = 0;
        }
        self.last = key.to_vec();
        if record.len() > MAX_RECORD_BYTES {
            out.extend_from_slice(&record[..MAX_RECORD_BYTES]);
            out.extend_from_slice("\n  (recortado)\n".as_bytes());
        } else {
            out.extend_from_slice(record);
        }
        out
    }
}

/// `[2026-11-14T20:54:47Z ERROR modulo] texto` → `ERROR modulo] texto` (la hora cambia, el mensaje no).
fn without_timestamp(record: &[u8]) -> &[u8] {
    if record.first() == Some(&b'[') {
        if let Some(space) = record.iter().take(40).position(|&b| b == b' ') {
            return &record[space + 1..];
        }
    }
    record
}

struct Tee;

impl Write for Tee {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let limiter = LIMITER.get_or_init(|| Mutex::new(Limiter::new(Instant::now())));
        let data = limiter.lock().unwrap_or_else(|e| e.into_inner()).filter(buf, Instant::now());
        if !data.is_empty() {
            let _ = io::stderr().write_all(&data);
            if let Some(sink) = FILE.get() {
                sink.lock().unwrap_or_else(|e| e.into_inner()).write(&data);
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

/// Borra los registros gigantes que dejó el fallo de repetición y aparta el actual si ya está lleno.
fn tidy(dir: &Path) {
    for name in ["sonora.log", "sonora.old.log"] {
        let path = dir.join(name);
        if fs::metadata(&path).map(|m| m.len() > RUNAWAY_LOG_BYTES).unwrap_or(false) {
            let _ = fs::remove_file(&path);
        }
    }
    let path = dir.join("sonora.log");
    if fs::metadata(&path).map(|m| m.len() > MAX_LOG_BYTES).unwrap_or(false) {
        let old = dir.join("sonora.old.log");
        let _ = fs::remove_file(&old);
        let _ = fs::rename(&path, old);
    }
}

/// Empieza a escribir en `<dir>/sonora.log` (carpeta de registros).
pub fn attach_file(dir: &Path) {
    if fs::create_dir_all(dir).is_err() {
        return;
    }
    tidy(dir);
    if let Some(mut sink) = Sink::open(dir) {
        sink.write(format!("\n--- Sonora {} · {} ---\n", env!("CARGO_PKG_VERSION"), chrono::Local::now().format("%Y-%m-%d %H:%M:%S")).as_bytes());
        let _ = FILE.set(Mutex::new(sink));
        let _ = DIR.set(dir.to_path_buf());
    }
}

pub fn dir() -> Option<&'static PathBuf> {
    DIR.get()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn un_error_que_se_repite_se_escribe_una_vez() {
        let t = Instant::now();
        let mut l = Limiter::new(t);
        let mut total = 0;
        for i in 0..200_000u32 {
            let line = format!("[2026-11-14T20:{:02}:00Z ERROR audio] alsa::poll() returned POLLERR\n", i % 60);
            total += l.filter(line.as_bytes(), t).len();
        }
        assert!(total < 500, "escribió {total} bytes");
        let next = String::from_utf8(l.filter(b"[2026-11-14T20:59:00Z WARN x] otra cosa\n", t)).unwrap();
        assert!(next.contains("se repitió 199999 veces"));
        assert!(next.contains("otra cosa"));
    }

    #[test]
    fn las_rafagas_de_mensajes_distintos_tienen_tope() {
        let t = Instant::now();
        let mut l = Limiter::new(t);
        let written = (0..1000).filter(|i| !l.filter(format!("mensaje {i}\n").as_bytes(), t).is_empty()).count();
        assert_eq!(written, MAX_LINES_PER_SEC as usize);
        let later = String::from_utf8(l.filter(b"despues\n", t + Duration::from_secs(2))).unwrap();
        assert!(later.contains("se omitieron 950 mensajes"));
    }

    #[test]
    fn el_archivo_rota_en_caliente_y_los_gigantes_se_borran() {
        let dir = std::env::temp_dir().join(format!("sonora-log-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let huge = File::create(dir.join("sonora.old.log")).unwrap();
        huge.set_len(RUNAWAY_LOG_BYTES + 1).unwrap();
        tidy(&dir);
        assert!(!dir.join("sonora.old.log").exists());
        let mut sink = Sink::open(&dir).unwrap();
        let chunk = vec![b'x'; 64 * 1024];
        for _ in 0..200 {
            sink.write(&chunk);
        }
        let total: u64 = ["sonora.log", "sonora.old.log"].iter().filter_map(|n| fs::metadata(dir.join(n)).ok()).map(|m| m.len()).sum();
        assert!(total <= 2 * (MAX_LOG_BYTES + chunk.len() as u64), "ocupan {total}");
        let _ = fs::remove_dir_all(&dir);
    }
}
