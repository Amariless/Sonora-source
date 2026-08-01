//! Punto 121: mientras el modo visualizador (cine) está abierto, evita que
//! Windows dispare el protector de pantalla o apague la pantalla — igual
//! que hacen los reproductores de video en pantalla completa.
//!
//! `SetThreadExecutionState` queda activo hasta que el mismo hilo lo borre
//! o termine — por eso se corre en un hilo propio y dedicado (no en un
//! hilo del pool de tareas de Tauri, que se recicla) que se queda vivo
//! reafirmando el estado cada 30s hasta recibir la señal de apagarlo.

use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::Duration;
use windows::Win32::System::Power::{
    SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
};

pub struct ScreensaverBlock {
    stop_tx: Mutex<Option<Sender<()>>>,
}

impl ScreensaverBlock {
    pub fn new() -> Self {
        Self {
            stop_tx: Mutex::new(None),
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        let mut guard = self.stop_tx.lock().unwrap();
        if enabled {
            if guard.is_some() {
                return; // ya corriendo
            }
            let (tx, rx) = channel::<()>();
            std::thread::spawn(move || {
                unsafe {
                    SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED);
                }
                loop {
                    // Reafirma cada 30s por las dudas (ej. tras una suspensión
                    // del sistema) hasta que llegue la señal de apagar.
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
            *guard = Some(tx);
        } else if let Some(tx) = guard.take() {
            let _ = tx.send(());
        }
    }
}

impl Default for ScreensaverBlock {
    fn default() -> Self {
        Self::new()
    }
}
