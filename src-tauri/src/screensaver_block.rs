//! Punto 121: mientras el modo visualizador (cine) está abierto, evita que
//! el sistema dispare el protector de pantalla o apague la pantalla —
//! igual que hacen los reproductores de video en pantalla completa.
//!
//! Parche Linux: la API de verdad (`SetThreadExecutionState`) es
//! exclusiva de Windows. En Linux el equivalente real sería inhibir vía
//! D-Bus (`org.freedesktop.ScreenSaver.Inhibit` / `org.freedesktop.PowerManagement.Inhibit`,
//! lo que usan la mayoría de escritorios GNOME/KDE/XFCE) — no implementado
//! todavía (necesitaría sumar una dependencia D-Bus nueva, tipo `zbus`, sin
//! forma de probarlo desde acá). Por ahora, `set_enabled` en Linux es un
//! no-op inofensivo: el visualizador sigue funcionando igual, solo que no
//! evita que el protector de pantalla se dispare mientras está abierto.

use std::sync::Mutex;

#[cfg(windows)]
mod win {
    use std::sync::mpsc::{channel, Sender};
    use std::time::Duration;
    use windows::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    };

    // `SetThreadExecutionState` queda activo hasta que el mismo hilo lo
    // borre o termine — por eso se corre en un hilo propio y dedicado (no
    // en un hilo del pool de tareas de Tauri, que se recicla) que se queda
    // vivo reafirmando el estado cada 30s hasta recibir la señal de
    // apagarlo.
    pub fn set_enabled(stop_tx: &mut Option<Sender<()>>, enabled: bool) {
        if enabled {
            if stop_tx.is_some() {
                return; // ya corriendo
            }
            let (tx, rx) = channel::<()>();
            std::thread::spawn(move || {
                unsafe {
                    SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
                }
                loop {
                    // Reafirma cada 30s por las dudas (ej. tras una
                    // suspensión del sistema) hasta que llegue la señal de
                    // apagar.
                    match rx.recv_timeout(Duration::from_secs(30)) {
                        Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => unsafe {
                            SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
                        },
                    }
                }
                unsafe {
                    SetThreadExecutionState(ES_CONTINUOUS);
                }
            });
            *stop_tx = Some(tx);
        } else if let Some(tx) = stop_tx.take() {
            let _ = tx.send(());
        }
    }
}

#[cfg(windows)]
type StopSignal = std::sync::mpsc::Sender<()>;
#[cfg(not(windows))]
type StopSignal = ();

pub struct ScreensaverBlock {
    stop_tx: Mutex<Option<StopSignal>>,
}

impl ScreensaverBlock {
    pub fn new() -> Self {
        Self {
            stop_tx: Mutex::new(None),
        }
    }

    #[cfg(windows)]
    pub fn set_enabled(&self, enabled: bool) {
        let mut guard = self.stop_tx.lock().unwrap_or_else(|e| e.into_inner());
        win::set_enabled(&mut guard, enabled);
    }

    #[cfg(not(windows))]
    pub fn set_enabled(&self, _enabled: bool) {
        // Ver comentario grande arriba: no implementado en Linux todavía.
    }
}

impl Default for ScreensaverBlock {
    fn default() -> Self {
        Self::new()
    }
}
