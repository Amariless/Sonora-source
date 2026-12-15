//! Vigila las carpetas de la biblioteca y avisa a la interfaz cuando cambian, para que una canción
//! nueva, borrada o editada aparezca en segundos sin tener que revisar todo cada cierto tiempo.
//!
//! El sistema avisa de cada cambio (inotify en Linux, ReadDirectoryChangesW en Windows); aquí se
//! espera a que pasen unos instantes de calma (copiar un disco entero son cientos de avisos) y se
//! manda uno solo (`library-changed`). La interfaz responde con el escaneo incremental de siempre.
//! En carpetas de red el sistema no avisa de lo que cambian otros equipos: para eso sigue la opción
//! de revisar cada cierto tiempo.

use crate::db::scanner::AUDIO_EXTENSIONS;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::Emitter;

/// Calma que tiene que haber antes de avisar.
const QUIET: Duration = Duration::from_millis(1500);
/// Con cambios que no paran (una descarga larga) se avisa igual cada tanto.
const MAX_WAIT: Duration = Duration::from_secs(30);

static WATCHING: Mutex<Option<(Vec<PathBuf>, RecommendedWatcher)>> = Mutex::new(None);

/// ¿Este cambio puede alterar la biblioteca? Cuentan los archivos de audio y las carpetas (mover o
/// borrar una carpeta entera llega como un solo aviso). Las letras `.lrc` y las portadas no.
fn matters(kind: &EventKind, path: &Path) -> bool {
    if matches!(kind, EventKind::Access(_)) {
        return false;
    }
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) if AUDIO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()) => true,
        // Una carpeta con punto en el nombre ("Vol. 2") tiene "extensión": se mira el disco.
        Some(_) => path.is_dir(),
        // Sin extensión: una carpeta (puede que ya no exista, si se borró o se movió).
        None => !path.is_file(),
    }
}

/// Espera avisos y llama a `notify_change` una vez por tanda.
fn debounce(changes: mpsc::Receiver<()>, quiet: Duration, max_wait: Duration, mut notify_change: impl FnMut()) {
    while changes.recv().is_ok() {
        let first = Instant::now();
        while first.elapsed() < max_wait {
            match changes.recv_timeout(quiet) {
                Ok(()) => {}
                Err(mpsc::RecvTimeoutError::Timeout) => break,
                // Se dejó de vigilar: no queda nada que avisar.
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
            }
        }
        notify_change();
    }
}

fn start(roots: &[PathBuf], mut on_change: impl FnMut() + Send + 'static) -> notify::Result<RecommendedWatcher> {
    let (tx, rx) = mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if let Ok(event) = event {
            if event.need_rescan() || event.paths.iter().any(|p| matters(&event.kind, p)) {
                let _ = tx.send(());
            }
        }
    })?;
    for root in roots.iter().filter(|r| r.is_dir()) {
        // Si una carpeta no se puede vigilar (límite del sistema, permisos) las demás siguen.
        if let Err(e) = watcher.watch(root, RecursiveMode::Recursive) {
            log::warn!("No se puede vigilar '{}': {e}", root.display());
        }
    }
    std::thread::Builder::new()
        .name("sonora-watch".into())
        .spawn(move || debounce(rx, QUIET, MAX_WAIT, &mut on_change))?;
    Ok(watcher)
}

/// Vigila exactamente `roots`. Llamarlo otra vez con las mismas carpetas no hace nada.
pub fn watch(app: &tauri::AppHandle, roots: &[PathBuf]) {
    let mut watching = WATCHING.lock().unwrap_or_else(|e| e.into_inner());
    // Una carpeta que no estaba (un disco sin montar) se vuelve a intentar cuando aparezca.
    let present: Vec<PathBuf> = roots.iter().filter(|r| r.is_dir()).cloned().collect();
    if watching.as_ref().is_some_and(|(current, _)| *current == present) {
        return;
    }
    let app = app.clone();
    match start(&present, move || {
        let _ = app.emit("library-changed", ());
    }) {
        Ok(watcher) => *watching = Some((present, watcher)),
        Err(e) => log::warn!("No se pudieron vigilar las carpetas de música: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, CreateKind};

    #[test]
    fn solo_cuentan_el_audio_y_las_carpetas() {
        let create = EventKind::Create(CreateKind::Any);
        assert!(matters(&create, Path::new("/m/tema.MP3")));
        assert!(matters(&create, Path::new("/m/Álbum que ya no está")));
        assert!(!matters(&create, Path::new("/m/tema.lrc")));
        assert!(!matters(&create, Path::new("/m/portada.jpg")));
        assert!(!matters(&EventKind::Access(AccessKind::Any), Path::new("/m/tema.mp3")));
    }

    #[test]
    fn una_tanda_de_cambios_da_un_solo_aviso() {
        let (tx, rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let thread = std::thread::spawn(move || {
            debounce(rx, Duration::from_millis(40), Duration::from_secs(5), || done_tx.send(()).unwrap())
        });
        for _ in 0..20 {
            tx.send(()).unwrap();
        }
        assert!(done_rx.recv_timeout(Duration::from_secs(2)).is_ok());
        assert!(done_rx.recv_timeout(Duration::from_millis(150)).is_err());
        drop(tx);
        thread.join().unwrap();
    }

    #[test]
    fn avisa_al_copiar_una_cancion_en_una_subcarpeta() {
        let root = std::env::temp_dir().join(format!("sonora-watch-{}", std::process::id()));
        std::fs::create_dir_all(root.join("disco")).unwrap();
        let (tx, rx) = mpsc::channel();
        let watcher = start(std::slice::from_ref(&root), move || {
            let _ = tx.send(());
        })
        .unwrap();
        std::fs::write(root.join("disco/letra.lrc"), b"x").unwrap();
        assert!(rx.recv_timeout(Duration::from_millis(2200)).is_err());
        std::fs::write(root.join("disco/nueva.mp3"), b"x").unwrap();
        assert!(rx.recv_timeout(Duration::from_secs(5)).is_ok());
        drop(watcher);
        let _ = std::fs::remove_dir_all(root);
    }
}
