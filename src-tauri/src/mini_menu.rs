//! El menú del clic derecho de los mini reproductores.
//!
//! No se usa el menú de `@tauri-apps/api`: mientras hay uno abierto, Tauri (2.12) deja bloqueada la tabla de recursos de
//! la ventana, y cualquier otra orden que la pida en el hilo de la ventana (un segundo clic derecho, el menú de una skin)
//! la cuelga para siempre.

use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Wry};

const PREFIX: &str = "mini:";

/// Un renglón: sin `text` es un separador; con `items`, un submenú.
#[derive(Deserialize)]
pub struct Entry {
    text: Option<String>,
    /// Lo que vuelve a la interfaz al elegirlo.
    pick: Option<u32>,
    checked: Option<bool>,
    #[serde(default)]
    disabled: bool,
    items: Option<Vec<Entry>>,
}

static OPEN: AtomicBool = AtomicBool::new(false);

fn item(app: &AppHandle, entry: &Entry) -> tauri::Result<Box<dyn IsMenuItem<Wry>>> {
    let Some(text) = &entry.text else {
        return Ok(Box::new(PredefinedMenuItem::separator(app)?));
    };
    let enabled = !entry.disabled;
    if let Some(items) = &entry.items {
        let submenu = Submenu::new(app, text, enabled)?;
        for child in items {
            submenu.append(&*item(app, child)?)?;
        }
        return Ok(Box::new(submenu));
    }
    let id = entry.pick.map(|n| format!("{PREFIX}{n}")).unwrap_or_default();
    Ok(match entry.checked {
        Some(checked) => Box::new(CheckMenuItem::with_id(app, id, text, enabled, checked, None::<&str>)?),
        None => Box::new(MenuItem::with_id(app, id, text, enabled, None::<&str>)?),
    })
}

/// Lo elegido llega a la ventana principal como `mini-menu-pick`.
pub fn listen(app: &AppHandle) {
    app.on_menu_event(|app, event| {
        if let Some(Ok(pick)) = event.id().0.strip_prefix(PREFIX).map(str::parse::<u32>) {
            let _ = app.emit_to("main", "mini-menu-pick", pick);
        }
    });
}

/// Abre el menú en `at` (o en el puntero). No hace nada si ya hay uno abierto.
#[tauri::command(async)]
pub fn popup_mini_menu(window: WebviewWindow, items: Vec<Entry>, at: Option<(f64, f64)>) -> Result<(), String> {
    if OPEN.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let shown = (|| {
        let app = window.app_handle();
        let menu = Menu::new(app)?;
        for entry in &items {
            menu.append(&*item(app, entry)?)?;
        }
        match at {
            Some((x, y)) => window.popup_menu_at(&menu, tauri::LogicalPosition::new(x, y)),
            None => window.popup_menu(&menu),
        }
    })();
    OPEN.store(false, Ordering::SeqCst);
    shown.map_err(|e: tauri::Error| e.to_string())
}
