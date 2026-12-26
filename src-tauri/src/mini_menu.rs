//! El menú del clic derecho de los mini reproductores.
//!
//! No se usa el menú de `@tauri-apps/api`: mientras hay uno abierto, Tauri (2.12) deja bloqueada la tabla de recursos de
//! la ventana, y cualquier otra orden que la pida en el hilo de la ventana (un segundo clic derecho, el menú de una skin)
//! la cuelga para siempre.
//!
//! En Linux tampoco se usa el menú de Tauri desde Rust: `popup_menu` se queda en un bucle de GTK dentro del hilo de la
//! ventana hasta que el menú avisa que se cerró. Si el compositor no llega a mostrarlo, o lo quita sin avisar, el bucle
//! no termina: la ventana deja de arrastrarse, de cerrarse y de responder a las teclas multimedia. Aquí se arma el menú
//! de GTK a mano y se abre sin esperar.

use serde::Deserialize;
use tauri::{AppHandle, Emitter, WebviewWindow};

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

/// Lo elegido llega a la ventana principal como `mini-menu-pick`.
fn picked(app: &AppHandle, pick: u32) {
    let _ = app.emit_to("main", "mini-menu-pick", pick);
}

#[cfg(target_os = "linux")]
mod native {
    use super::{picked, Entry};
    use gtk::glib::translate::ToGlibPtr;
    use gtk::prelude::*;
    use std::cell::RefCell;
    use tauri::{AppHandle, Manager, WebviewWindow};

    thread_local! {
        /// El menú que está (o estuvo) abierto: hay que conservarlo mientras se ve.
        static SHOWN: RefCell<Option<gtk::Menu>> = const { RefCell::new(None) };
    }

    fn menu(app: &AppHandle, entries: &[Entry]) -> gtk::Menu {
        let menu = gtk::Menu::new();
        for entry in entries {
            let Some(text) = &entry.text else {
                menu.append(&gtk::SeparatorMenuItem::new());
                continue;
            };
            let item: gtk::MenuItem = match entry.checked {
                Some(checked) => {
                    let item = gtk::CheckMenuItem::with_label(text);
                    // Antes de escuchar la activación: marcarlo la dispara.
                    item.set_active(checked);
                    item.upcast()
                }
                None => gtk::MenuItem::with_label(text),
            };
            item.set_sensitive(!entry.disabled);
            if let Some(children) = &entry.items {
                item.set_submenu(Some(&self::menu(app, children)));
            } else if let Some(pick) = entry.pick {
                let app = app.clone();
                item.connect_activate(move |_| picked(&app, pick));
            }
            menu.append(&item);
        }
        menu
    }

    fn open(window: &WebviewWindow, entries: &[Entry], at: Option<(f64, f64)>) -> Result<(), String> {
        let gdk_window = window.gtk_window().map_err(|e| e.to_string())?.window().ok_or("la ventana aún no existe")?;
        let menu = self::menu(window.app_handle(), entries);
        menu.show_all();
        // Un clic de ratón inventado, con la hora de ahora: sin él GTK cierra el menú al soltar el botón derecho.
        let mut event = gtk::gdk::Event::new(gtk::gdk::EventType::ButtonPress);
        event.set_device(gdk_window.display().default_seat().and_then(|seat| seat.pointer()).as_ref());
        let raw: *mut gtk::gdk::ffi::GdkEvent = event.to_glib_none().0;
        if !raw.is_null() {
            unsafe { (*raw).button.time = (gtk::glib::monotonic_time() / 1000) as u32 };
        }
        if let Some(previous) = SHOWN.with(|shown| shown.borrow_mut().replace(menu.clone())) {
            previous.popdown();
        }
        match at {
            Some((x, y)) => menu.popup_at_rect(
                &gdk_window,
                &gtk::gdk::Rectangle::new(x as i32, y as i32, 1, 1),
                gtk::gdk::Gravity::NorthWest,
                gtk::gdk::Gravity::NorthWest,
                Some(&event),
            ),
            None => menu.popup_at_pointer(Some(&event)),
        }
        Ok(())
    }

    pub fn popup(window: WebviewWindow, items: Vec<Entry>, at: Option<(f64, f64)>) -> Result<(), String> {
        let target = window.clone();
        window
            .run_on_main_thread(move || {
                if let Err(e) = open(&target, &items, at) {
                    log::warn!("No se pudo abrir el menú del mini reproductor: {e}");
                }
            })
            .map_err(|e| e.to_string())
    }
}

#[cfg(not(target_os = "linux"))]
mod native {
    use super::{picked, Entry};
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
    use tauri::{AppHandle, Manager, WebviewWindow, Wry};

    pub const PREFIX: &str = "mini:";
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

    pub fn listen(app: &AppHandle) {
        app.on_menu_event(|app, event| {
            if let Some(Ok(pick)) = event.id().0.strip_prefix(PREFIX).map(str::parse::<u32>) {
                picked(app, pick);
            }
        });
    }

    pub fn popup(window: WebviewWindow, items: Vec<Entry>, at: Option<(f64, f64)>) -> Result<(), String> {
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
}

/// En Linux cada renglón avisa por su cuenta; en los demás, por el aviso de menús de Tauri.
pub fn listen(_app: &AppHandle) {
    #[cfg(not(target_os = "linux"))]
    native::listen(_app);
}

/// Abre el menú en `at` (o en el puntero).
#[tauri::command(async)]
pub fn popup_mini_menu(window: WebviewWindow, items: Vec<Entry>, at: Option<(f64, f64)>) -> Result<(), String> {
    native::popup(window, items, at)
}
