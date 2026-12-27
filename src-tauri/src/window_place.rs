//! Colocar la ventana principal en una esquina y dejarla encima de las demás (mini reproductor).
//!
//! En Wayland una aplicación no puede moverse ni fijarse sola: en KDE se le pide a KWin con un guion corto por
//! D-Bus, que actúa solo sobre la ventana de este proceso. En Windows y X11 basta con Tauri.

use tauri::{LogicalPosition, Manager};

const MARGIN: f64 = 16.0;

/// `corner`: "tl", "tr", "bl", "br", "center" o "keep" (no mover). Devuelve `false` si el escritorio no deja
/// colocar ventanas (por ejemplo GNOME con Wayland).
#[tauri::command(async)]
pub fn arrange_window(app: tauri::AppHandle, corner: String, keep_above: bool, width: f64, height: f64) -> Result<bool, String> {
    let window = app.get_webview_window("main").ok_or("no hay ventana principal")?;
    let _ = window.set_always_on_top(keep_above);
    #[cfg(target_os = "linux")]
    if is_wayland() {
        return Ok(kwin_arrange(&corner, keep_above, width, height));
    }
    if corner == "keep" {
        return Ok(true);
    }
    if corner == "center" {
        window.center().map_err(|e| e.to_string())?;
        return Ok(true);
    }
    let Some(monitor) = window.current_monitor().map_err(|e| e.to_string())? else {
        return Ok(false);
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (ax, ay) = (area.position.x as f64 / scale, area.position.y as f64 / scale);
    let (aw, ah) = (area.size.width as f64 / scale, area.size.height as f64 / scale);
    let x = if corner.ends_with('l') { ax + MARGIN } else { ax + aw - width - MARGIN };
    let y = if corner.starts_with('t') { ay + MARGIN } else { ay + ah - height - MARGIN };
    window.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(target_os = "linux")]
fn is_wayland() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some() && std::env::var("GDK_BACKEND").map_or(true, |v| !v.starts_with("x11"))
}

/// Arrastra la ventana desde el mini reproductor.
#[tauri::command]
pub fn drag_mini(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if let Ok(gtk_window) = window.gtk_window() {
        drag_pace::start(&gtk_window);
    }
    window.start_dragging().map_err(|e| e.to_string())
}

/// Mientras el escritorio mueve la ventana, GTK la pinta a ritmo reducido: el mini sigue vivo, pero no manda un cuadro
/// en cada refresco (con NVIDIA cada uno puede frenar el movimiento). Antes no se pintaba nada y se veía congelado.
/// Lo lleva GTK y no la página: tras un clic muy rápido la página no se enteraba de que se había soltado.
#[cfg(target_os = "linux")]
mod drag_pace {
    use super::pace::{Action, Pace};
    use gtk::glib::{ControlFlow, Propagation};
    use gtk::prelude::*;
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    /// Cada cuánto se deja pasar un cuadro durante el arrastre (20 por segundo).
    const EVERY: Duration = Duration::from_millis(50);

    // Todo ocurre en el hilo de la ventana.
    thread_local! {
        static PACE: Cell<Pace> = const { Cell::new(Pace::IDLE) };
        static SINCE: Cell<Option<Instant>> = const { Cell::new(None) };
        static DRAG: Cell<u32> = const { Cell::new(0) };
        static WIRED: Cell<bool> = const { Cell::new(false) };
    }

    fn apply(window: &gtk::ApplicationWindow, step: fn(&mut Pace) -> Action) {
        let mut pace = PACE.get();
        let action = step(&mut pace);
        PACE.set(pace);
        let Some(surface) = window.window() else { return };
        match action {
            Action::Hold => surface.freeze_updates(),
            Action::Release => {
                surface.thaw_updates();
                window.queue_draw();
            }
            Action::Nothing => {}
        }
    }

    pub fn start(window: &gtk::ApplicationWindow) {
        let Some(surface) = window.window() else { return };
        if !WIRED.replace(true) {
            wire(window.upcast_ref(), window);
            if let Some(clock) = surface.frame_clock() {
                let w = window.clone();
                clock.connect_after_paint(move |_| apply(&w, Pace::painted));
            }
        }
        SINCE.set(Some(Instant::now()));
        let drag = DRAG.get().wrapping_add(1);
        DRAG.set(drag);
        apply(window, Pace::start);
        let window = window.clone();
        gtk::glib::timeout_add_local(EVERY, move || {
            if DRAG.get() != drag || !PACE.get().dragging {
                return ControlFlow::Break;
            }
            // Por si nada avisa de que se soltó.
            if SINCE.get().is_some_and(|since| since.elapsed() > Duration::from_secs(30)) {
                apply(&window, Pace::end);
                return ControlFlow::Break;
            }
            apply(&window, Pace::tick);
            ControlFlow::Continue
        });
    }

    /// Al soltar, el escritorio devuelve el puntero a la ventana (`enter`); un movimiento o un clic nuevos también valen.
    fn wire(widget: &gtk::Widget, window: &gtk::ApplicationWindow) {
        let w = window.clone();
        widget.connect_enter_notify_event(move |_, _| {
            apply(&w, Pace::end);
            Propagation::Proceed
        });
        let w = window.clone();
        widget.connect_motion_notify_event(move |_, _| {
            // Los primeros movimientos pueden ser de antes de que el escritorio tome el puntero.
            if SINCE.get().is_some_and(|since| since.elapsed() > Duration::from_millis(150)) {
                apply(&w, Pace::end);
            }
            Propagation::Proceed
        });
        let w = window.clone();
        widget.connect_button_press_event(move |_, _| {
            apply(&w, Pace::end);
            Propagation::Proceed
        });
        if let Some(container) = widget.downcast_ref::<gtk::Container>() {
            for child in container.children() {
                wire(&child, window);
            }
        }
    }
}

/// Cuándo se retiene el dibujo y cuándo se suelta durante un arrastre. Aparte para poder probarlo sin ventana.
#[cfg(any(target_os = "linux", test))]
mod pace {
    #[derive(Clone, Copy, Debug, PartialEq)]
    pub enum Action {
        Hold,
        Release,
        Nothing,
    }

    #[derive(Clone, Copy)]
    pub struct Pace {
        pub dragging: bool,
        held: bool,
    }

    impl Pace {
        pub const IDLE: Pace = Pace { dragging: false, held: false };

        fn hold(&mut self) -> Action {
            if std::mem::replace(&mut self.held, true) {
                Action::Nothing
            } else {
                Action::Hold
            }
        }

        fn release(&mut self) -> Action {
            if std::mem::replace(&mut self.held, false) {
                Action::Release
            } else {
                Action::Nothing
            }
        }

        pub fn start(&mut self) -> Action {
            self.dragging = true;
            self.hold()
        }

        /// Toca dejar pasar un cuadro.
        pub fn tick(&mut self) -> Action {
            if self.dragging {
                self.release()
            } else {
                Action::Nothing
            }
        }

        /// Ya se pintó: hasta el siguiente turno, nada.
        pub fn painted(&mut self) -> Action {
            if self.dragging {
                self.hold()
            } else {
                Action::Nothing
            }
        }

        pub fn end(&mut self) -> Action {
            self.dragging = false;
            self.release()
        }
    }

    #[cfg(test)]
    mod tests {
        use super::{Action, Pace};

        /// Arrastrando, el mini se quedaba congelado: no se pintaba ni un cuadro hasta soltarlo.
        #[test]
        fn durante_el_arrastre_se_sigue_pintando_y_al_soltar_queda_libre() {
            let mut p = Pace::IDLE;
            assert_eq!(p.start(), Action::Hold);
            for _ in 0..3 {
                assert_eq!(p.tick(), Action::Release);
                assert_eq!(p.painted(), Action::Hold);
            }
            // Cada retención tiene su suelta, aunque se repita el aviso de haber soltado.
            assert_eq!(p.end(), Action::Release);
            assert_eq!(p.end(), Action::Nothing);
            assert_eq!(p.tick(), Action::Nothing);
            assert_eq!(p.painted(), Action::Nothing);
        }

        #[test]
        fn volver_a_arrastrar_sin_haber_soltado_no_retiene_dos_veces() {
            let mut p = Pace::IDLE;
            assert_eq!(p.start(), Action::Hold);
            assert_eq!(p.start(), Action::Nothing);
            assert_eq!(p.end(), Action::Release);
        }
    }
}

/// Cómo se sujeta la ventana mientras cambia de tamaño: `"corner"`, desde su esquina de arriba a la izquierda (las
/// skins que abren paneles); `"center"`, alrededor de su centro (al abrir una skin); `"pointer"`, dejando quieto el punto
/// que está bajo el puntero (Ctrl + rueda: alrededor del centro, al encoger la ventana se le escapaba); `"off"`, nada.
/// En Wayland KWin repartiría el cambio a su manera; en X11 y Windows ya se hace desde la interfaz.
#[tauri::command(async)]
pub fn anchor_window(mode: String) {
    #[cfg(target_os = "linux")]
    if is_wayland() {
        for kind in ["corner", "center", "pointer"] {
            let name = format!("sonora-{kind}-{}", std::process::id());
            // Cargado una vez sigue escuchando: no se vuelve a cargar en cada cambio.
            let loaded = std::process::Command::new("dbus-send")
                .args(["--session", "--print-reply", "--dest=org.kde.KWin", "/Scripting", "org.kde.kwin.Scripting.isScriptLoaded", &format!("string:{name}")])
                .output()
                .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains("boolean true"));
            if mode == kind && !loaded {
                load_kwin_script(kind, &anchor_script(std::process::id(), kind));
            } else if mode != kind && loaded {
                kwin_call("org.kde.kwin.Scripting.unloadScript", &[format!("string:{name}")]);
            }
        }
    }
    let _ = mode;
}

/// Sigue a la ventana: al moverla apunta dónde está; al cambiar de tamaño la deja con la misma esquina, el mismo
/// centro o el mismo punto bajo el puntero (sin salirse de la pantalla).
#[cfg(target_os = "linux")]
fn anchor_script(pid: u32, kind: &str) -> String {
    let (center, pointer) = (kind != "corner", kind == "pointer");
    format!(
        r#"for (const w of workspace.windowList()) {{
  if (w.pid !== {pid} || w.caption !== "Sonora" || !w.normalWindow) continue;
  let last = {{ x: w.frameGeometry.x, y: w.frameGeometry.y, width: w.frameGeometry.width, height: w.frameGeometry.height }};
  w.frameGeometryChanged.connect(function () {{
    const g = w.frameGeometry;
    let x = g.x, y = g.y;
    // Mientras se arrastra manda el puntero: recolocarla aquí la devolvería hacia atrás.
    if (!w.move && (g.width !== last.width || g.height !== last.height)) {{
      const area = workspace.clientArea(KWin.PlacementArea, w);
      let wantX = {center} ? Math.round(last.x + (last.width - g.width) / 2) : last.x;
      let wantY = {center} ? Math.round(last.y + (last.height - g.height) / 2) : last.y;
      const c = workspace.cursorPos;
      if ({pointer} && c.x >= last.x && c.x <= last.x + last.width && c.y >= last.y && c.y <= last.y + last.height) {{
        wantX = Math.round(c.x - (c.x - last.x) * g.width / last.width);
        wantY = Math.round(c.y - (c.y - last.y) * g.height / last.height);
      }}
      x = Math.max(area.x, Math.min(wantX, area.x + area.width - g.width));
      y = Math.max(area.y, Math.min(wantY, area.y + area.height - g.height));
    }}
    const moved = x !== g.x || y !== g.y;
    last = {{ x: x, y: y, width: g.width, height: g.height }};
    if (moved) w.frameGeometry = last;
  }});
}}
"#
    )
}

/// Texto del guion de KWin. Los únicos datos que se insertan son números, un booleano y una esquina de la
/// lista cerrada de arriba.
#[cfg(target_os = "linux")]
fn kwin_script(pid: u32, corner: &str, keep_above: bool, width: f64, height: f64) -> String {
    let corner = match corner {
        "tl" | "tr" | "bl" | "br" | "center" => corner,
        _ => "keep",
    };
    format!(
        r#"for (const w of workspace.windowList()) {{
  if (w.pid !== {pid} || w.caption !== "Sonora" || !w.normalWindow) continue;
  w.keepAbove = {keep_above};
  const corner = "{corner}";
  // Con la ventana en la mano no se recoloca: se la quitaría al puntero.
  if (corner === "keep" || w.move) continue;
  const area = workspace.clientArea(KWin.PlacementArea, w);
  const width = Math.min(area.width, Math.round({width})), height = Math.min(area.height, Math.round({height})), margin = {MARGIN};
  let x = area.x + (area.width - width) / 2, y = area.y + (area.height - height) / 2;
  if (corner !== "center") {{
    x = corner.endsWith("l") ? area.x + margin : area.x + area.width - width - margin;
    y = corner.startsWith("t") ? area.y + margin : area.y + area.height - height - margin;
  }}
  w.frameGeometry = {{ x: Math.round(x), y: Math.round(y), width: width, height: height }};
}}
"#
    )
}

#[cfg(target_os = "linux")]
fn kwin_call(method: &str, args: &[String]) -> bool {
    std::process::Command::new("dbus-send")
        .args(["--session", "--print-reply", "--dest=org.kde.KWin", "/Scripting", method])
        .args(args)
        .output()
        .is_ok_and(|o| o.status.success())
}

/// Deja (o no) la ventana de Configuración encima de las demás; con `activate`, además la trae al frente.
/// Devuelve `false` si el escritorio no deja hacerlo.
pub fn place_settings(window: &tauri::WebviewWindow, keep_above: bool, activate: bool) -> bool {
    let _ = window.set_always_on_top(keep_above);
    #[cfg(target_os = "linux")]
    if is_wayland() {
        let script = kwin_settings_script(std::process::id(), keep_above, activate);
        return run_kwin_script("settings", &script);
    }
    let _ = activate;
    true
}

/// El botón del pin de Configuración.
#[tauri::command(async)]
pub fn set_settings_pinned(app: tauri::AppHandle, pinned: bool) -> Result<bool, String> {
    let window = app.get_webview_window("settings").ok_or("Configuración no está abierta")?;
    Ok(place_settings(&window, pinned, false))
}

#[cfg(target_os = "linux")]
fn kwin_settings_script(pid: u32, keep_above: bool, activate: bool) -> String {
    format!(
        r#"for (const w of workspace.windowList()) {{
  if (w.pid !== {pid} || w.caption !== "Configuración de Sonora" || !w.normalWindow) continue;
  w.keepAbove = {keep_above};
  if ({activate}) workspace.activeWindow = w;
}}
"#
    )
}

#[cfg(target_os = "linux")]
fn kwin_arrange(corner: &str, keep_above: bool, width: f64, height: f64) -> bool {
    run_kwin_script("mini", &kwin_script(std::process::id(), corner, keep_above, width, height))
}

#[cfg(target_os = "linux")]
fn run_kwin_script(kind: &str, script: &str) -> bool {
    let ran = load_kwin_script(kind, script);
    kwin_call("org.kde.kwin.Scripting.unloadScript", &[format!("string:sonora-{kind}-{}", std::process::id())]);
    ran
}

/// Carga y arranca un guion, que sigue en KWin hasta que se descarga (para los que escuchan cambios).
#[cfg(target_os = "linux")]
fn load_kwin_script(kind: &str, script: &str) -> bool {
    let pid = std::process::id();
    let dir = std::env::var_os("XDG_RUNTIME_DIR").map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir);
    let path = dir.join(format!("sonora-kwin-{kind}-{pid}.js"));
    if std::fs::write(&path, script).is_err() {
        return false;
    }
    let name = format!("string:sonora-{kind}-{pid}");
    let _ = kwin_call("org.kde.kwin.Scripting.unloadScript", std::slice::from_ref(&name));
    let loaded = kwin_call("org.kde.kwin.Scripting.loadScript", &[format!("string:{}", path.display()), name]);
    let ran = loaded && kwin_call("org.kde.kwin.Scripting.start", &[]);
    if ran {
        // KWin ejecuta el guion en su propio ciclo: un momento antes de seguir.
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    let _ = std::fs::remove_file(&path);
    ran
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::{anchor_script, kwin_script};

    /// Arrastrando un mini que cambiaba de tamaño, el guion lo devolvía hacia atrás y se sentía a saltos.
    #[test]
    fn ningun_guion_recoloca_la_ventana_que_se_esta_arrastrando() {
        for kind in ["corner", "center", "pointer"] {
            assert!(anchor_script(1, kind).contains("if (!w.move &&"));
        }
        assert!(kwin_script(1, "br", true, 300.0, 420.0).contains("|| w.move) continue;"));
    }

    #[test]
    fn el_guion_solo_toca_la_ventana_propia_y_rechaza_esquinas_raras() {
        let s = kwin_script(4321, "br", true, 300.0, 420.0);
        assert!(s.contains("w.pid !== 4321"));
        assert!(s.contains("w.keepAbove = true"));
        assert!(s.contains(r#"const corner = "br""#));
        let raro = kwin_script(1, "\"; workspace.activeWindow.closeWindow(); \"", false, 1.0, 1.0);
        assert!(raro.contains(r#"const corner = "keep""#));
        assert!(!raro.contains("closeWindow"));
    }
}
