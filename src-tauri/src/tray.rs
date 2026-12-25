//! Ícono en la bandeja del sistema (junto al reloj): permite dejar Sonora
//! sonando en segundo plano al cerrar la ventana y tener a mano lo típico de
//! un reproductor — reproducir/pausar, anterior/siguiente, modo cine,
//! configuración y salir de verdad.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

/// Preferencia del usuario ("Al cerrar la ventana, seguir en la bandeja").
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);
/// Si el ícono no se pudo crear (por ejemplo un escritorio Linux sin soporte
/// de bandeja) cerrar la ventana tiene que cerrar la app: esconderla sin
/// ícono la dejaría inalcanzable.
static TRAY_READY: AtomicBool = AtomicBool::new(false);

pub fn should_close_to_tray() -> bool {
    TRAY_READY.load(Ordering::SeqCst) && CLOSE_TO_TRAY.load(Ordering::SeqCst)
}

/// Textos de los menús del sistema (bandeja y botones de la barra de tareas) en el idioma de la
/// interfaz, indexados por su texto en español. Sin ellos se ve el español.
static LABELS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

pub fn label(source: &str) -> String {
    let labels = LABELS.lock().unwrap_or_else(|e| e.into_inner());
    labels.as_ref().and_then(|m| m.get(source).cloned()).unwrap_or_else(|| source.to_string())
}

pub struct TrayState {
    tray: TrayIcon,
    play_item: MenuItem<Wry>,
    /// Cada opción fija del menú con su texto en español.
    items: Vec<(MenuItem<Wry>, &'static str)>,
    /// `None` hasta que la interfaz dice si está sonando.
    playing: Mutex<Option<bool>>,
}

impl TrayState {
    fn paint_play_item(&self) {
        let source = match *self.playing.lock().unwrap_or_else(|e| e.into_inner()) {
            Some(true) => "Pausar",
            Some(false) => "Reproducir",
            None => "Reproducir / Pausar",
        };
        let _ = self.play_item.set_text(label(source));
    }
}

/// Con el mini reproductor puesto, cerrar la ventana (barra de tareas, Alt+F4) vuelve a la ventana grande.
static MINI_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub fn set_mini_open(open: bool) {
    MINI_OPEN.store(open, std::sync::atomic::Ordering::Relaxed);
}

pub fn mini_open() -> bool {
    MINI_OPEN.load(std::sync::atomic::Ordering::Relaxed)
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let hidden = !window.is_visible().unwrap_or(true);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        // La interfaz lo toma como "abrieron la app" (ver update-prompt.ts).
        if hidden {
            let _ = app.emit("main-shown", ());
        }
    }
}

fn toggle_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let visible = window.is_visible().unwrap_or(true);
    let minimized = window.is_minimized().unwrap_or(false);
    if visible && !minimized {
        let _ = window.hide();
    } else {
        show_main_window(app);
    }
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "tray-show", "Mostrar Sonora", true, None::<&str>)?;
    let play = MenuItem::with_id(app, "tray-play", "Reproducir / Pausar", true, None::<&str>)?;
    let prev = MenuItem::with_id(app, "tray-prev", "Anterior", true, None::<&str>)?;
    let next = MenuItem::with_id(app, "tray-next", "Siguiente", true, None::<&str>)?;
    let shuffle = MenuItem::with_id(app, "tray-shuffle", "Aleatorio", true, None::<&str>)?;
    let repeat = MenuItem::with_id(app, "tray-repeat", "Repetir", true, None::<&str>)?;
    let cinema = MenuItem::with_id(app, "tray-cinema", "Modo cine", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "tray-settings", "Configuración", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "Salir de Sonora", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[&show, &sep1, &play, &prev, &next, &shuffle, &repeat, &sep2, &cinema, &settings, &sep3, &quit],
    )?;

    let mut builder = TrayIconBuilder::with_id("sonora-tray")
        .tooltip("Sonora")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-show" => show_main_window(app),
            "tray-play" => {
                let _ = app.emit("media-key", "play-pause");
            }
            "tray-prev" => {
                let _ = app.emit("media-key", "prev");
            }
            "tray-next" => {
                let _ = app.emit("media-key", "next");
            }
            "tray-shuffle" => {
                let _ = app.emit("media-key", "shuffle");
            }
            "tray-repeat" => {
                let _ = app.emit("media-key", "repeat");
            }
            "tray-cinema" => {
                show_main_window(app);
                let _ = app.emit("tray-open-cinema", ());
            }
            "tray-settings" => {
                crate::commands::open_settings_window_detached(app.clone());
            }
            "tray-quit" => {
                // Con la ventana a la vista, la interfaz hace su animación de
                // salida y después pide cerrar (`quit_app`); si no responde, se
                // cierra igual a los pocos instantes. Escondida, se cierra ya.
                let visible = app
                    .get_webview_window("main")
                    .map(|w| w.is_visible().unwrap_or(false))
                    .unwrap_or(false);
                if visible && app.emit("quit-requested", ()).is_ok() {
                    let handle = app.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(2000));
                        handle.exit(0);
                    });
                } else {
                    app.exit(0);
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            // Clic izquierdo: mostrar/esconder la ventana (en Windows; en
            // Linux muchos escritorios solo muestran el menú).
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let tray = builder.build(app)?;
    let items = vec![
        (show, "Mostrar Sonora"),
        (prev, "Anterior"),
        (next, "Siguiente"),
        (shuffle, "Aleatorio"),
        (repeat, "Repetir"),
        (cinema, "Modo cine"),
        (settings, "Configuración"),
        (quit, "Salir de Sonora"),
    ];
    app.manage(TrayState { tray, play_item: play, items, playing: Mutex::new(None) });
    TRAY_READY.store(true, Ordering::SeqCst);
    Ok(())
}

/// Actualiza el texto de reproducir/pausar y el tooltip con la canción actual.
#[tauri::command]
pub fn tray_update(app: AppHandle, playing: bool, tooltip: String) {
    // Sin bandeja (no se pudo crear) no hay nada que actualizar.
    let Some(state) = app.try_state::<TrayState>() else { return };
    *state.playing.lock().unwrap_or_else(|e| e.into_inner()) = Some(playing);
    state.paint_play_item();
    // `set_tooltip` no existe en todas las plataformas (Linux): se ignora el error.
    let _ = state.tray.set_tooltip(Some(if tooltip.is_empty() { "Sonora".to_string() } else { tooltip }));
}

/// Cambia el ícono de la bandeja (ver `app_icon.rs`).
pub fn set_icon(app: &AppHandle, icon: tauri::image::Image<'static>) {
    if let Some(state) = app.try_state::<TrayState>() {
        let _ = state.tray.set_icon(Some(icon));
    }
}

/// La interfaz manda los textos al abrir y al cambiar de idioma.
#[tauri::command]
pub fn set_native_labels(app: AppHandle, labels: HashMap<String, String>) {
    *LABELS.lock().unwrap_or_else(|e| e.into_inner()) = Some(labels);
    if let Some(state) = app.try_state::<TrayState>() {
        for (item, source) in &state.items {
            let _ = item.set_text(label(source));
        }
        state.paint_play_item();
    }
    let _ = app.run_on_main_thread(|| {
        if let Err(e) = crate::taskbar_media::refresh() {
            log::warn!("No se pudieron actualizar los botones de la barra de tareas: {e}");
        }
    });
}

#[tauri::command]
pub fn set_close_to_tray(enabled: bool) {
    CLOSE_TO_TRAY.store(enabled, Ordering::SeqCst);
}
