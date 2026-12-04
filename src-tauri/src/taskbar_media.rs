//! Thumbnail toolbar de Windows (`ITaskbarList3`): los botones de
//! play/pausa/siguiente/anterior que aparecen SUPERPUESTOS a la vista
//! previa de la app al pasar el mouse sobre su ícono en la barra de tareas.
//!
//! Esto es una API completamente distinta a `smtc.rs` (namespace
//! `Windows::Win32::UI::Shell`, COM clásico — no WinRT/`Windows::Media`).
//! SMTC ya cubre el flyout de "reproduciendo ahora", la pantalla de bloqueo
//! y KDE Connect; esto cubre específicamente la vista previa de la barra
//! de tareas, que SMTC nunca tocó.
//!
//! Todas las firmas se verificaron contra el código fuente real del crate
//! `windows` 0.61.3 (descargado y grepeado, no de memoria).
//!
//! Solo tiene sentido en Windows. En otras plataformas todas las funciones
//! de acá son no-ops con la misma firma (ver el módulo `noop` al final).

#[cfg(windows)]
mod win {
    use std::cell::RefCell;
    use tauri::{AppHandle, Emitter};
    use windows::core::{IUnknown, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::UI::Shell::{
        DefSubclassProc, SetWindowSubclass, ITaskbarList3, TaskbarList, THBF_ENABLED, THBF_HIDDEN, THBN_CLICKED,
        THB_FLAGS, THB_ICON, THB_TOOLTIP, THUMBBUTTON,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateIconFromResourceEx, RegisterWindowMessageW, HICON, LR_DEFAULTCOLOR, WM_COMMAND,
    };

    // ITaskbarList3 (interfaz COM clásica) y HICON (envuelve un puntero
    // crudo) no son Send/Sync en los bindings — a diferencia de
    // SystemMediaTransportControls, que SÍ está marcado como objeto WinRT
    // "ágil". Por eso todo esto vive confinado al hilo principal en un
    // thread_local, igual que el patrón ya usado para cpal::Stream en
    // audio/engine.rs. Cualquier llamada desde un comando de Tauri (que
    // corre en un hilo de tokio) debe pasar por `AppHandle::run_on_main_thread`.
    thread_local! {
        static STATE: RefCell<Option<TaskbarState>> = const { RefCell::new(None) };
    }

    struct TaskbarState {
        app_handle: AppHandle,
        taskbar: ITaskbarList3,
        hwnd: HWND,
        icon_prev: HICON,
        icon_next: HICON,
        icon_play: HICON,
        icon_pause: HICON,
        // Punto 3/145 (ronda H, continuación): antes había un solo ícono
        // fijo por botón — sin ninguna forma de notar si aleatorio/repetir
        // estaban prendidos o apagados desde la vista previa. Ahora hay dos
        // variantes de cada uno (apagado = gris tenue, prendido = blanco
        // pleno), elegida en `build_buttons` según el estado real.
        icon_shuffle_off: HICON,
        icon_shuffle_on: HICON,
        icon_repeat_off: HICON,
        icon_repeat_on: HICON,
        taskbar_created_msg: u32,
        is_playing: bool,
        // Punto 120 (ronda H): prev/play-pause/next son fijos, pero
        // shuffle/repeat son opcionales — el usuario los prende/apaga desde
        // Configuración. `ThumbBarAddButtons` solo se puede llamar UNA vez
        // por ventana (documentado por Microsoft), así que los 5 botones se
        // agregan siempre desde el arranque y estos dos quedan con
        // THBF_HIDDEN hasta que `set_extra_buttons` los muestre.
        shuffle_visible: bool,
        repeat_visible: bool,
        shuffle_active: bool,
        repeat_active: bool,
    }

    const BTN_PREV: u32 = 0;
    const BTN_PLAY_PAUSE: u32 = 1;
    const BTN_NEXT: u32 = 2;
    const BTN_SHUFFLE: u32 = 3;
    const BTN_REPEAT: u32 = 4;
    const SUBCLASS_ID: usize = 0x50415942; // "PAYB", arbitrario pero estable

    enum Glyph {
        Play,
        Pause,
        Prev,
        Next,
        Shuffle,
        Repeat,
    }

    /// Se llama una sola vez al arrancar la app, en el hilo principal,
    /// después de que la ventana principal ya existe.
    pub fn init(app_handle: AppHandle, hwnd: HWND) -> anyhow::Result<()> {
        let taskbar: ITaskbarList3 =
            unsafe { CoCreateInstance::<Option<&IUnknown>, ITaskbarList3>(&TaskbarList, None, CLSCTX_INPROC_SERVER)? };
        unsafe { taskbar.HrInit()? };

        let white = image::Rgba([255u8, 255, 255, 255]);
        let dim = image::Rgba([140u8, 140, 140, 255]);
        let icon_prev = make_icon(Glyph::Prev, white)?;
        let icon_next = make_icon(Glyph::Next, white)?;
        let icon_play = make_icon(Glyph::Play, white)?;
        let icon_pause = make_icon(Glyph::Pause, white)?;
        let icon_shuffle_off = make_icon(Glyph::Shuffle, dim)?;
        let icon_shuffle_on = make_icon(Glyph::Shuffle, white)?;
        let icon_repeat_off = make_icon(Glyph::Repeat, dim)?;
        let icon_repeat_on = make_icon(Glyph::Repeat, white)?;

        // Mensaje que explorer.exe difunde cuando la vista previa de la
        // barra de tareas de esta ventana está lista para recibir botones
        // (y de nuevo si explorer.exe se reinicia) — patrón recomendado
        // por Microsoft para ThumbBarAddButtons.
        let msg_name: Vec<u16> = "TaskbarButtonCreated\0".encode_utf16().collect();
        let taskbar_created_msg = unsafe { RegisterWindowMessageW(PCWSTR::from_raw(msg_name.as_ptr())) };

        STATE.with(|s| {
            *s.borrow_mut() = Some(TaskbarState {
                app_handle,
                taskbar,
                hwnd,
                icon_prev,
                icon_next,
                icon_play,
                icon_pause,
                icon_shuffle_off,
                icon_shuffle_on,
                icon_repeat_off,
                icon_repeat_on,
                taskbar_created_msg,
                is_playing: false,
                shuffle_visible: false,
                repeat_visible: false,
                shuffle_active: false,
                repeat_active: false,
            });
        });

        add_buttons()?;

        let subclassed = unsafe { SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, 0) };
        if !subclassed.as_bool() {
            anyhow::bail!("SetWindowSubclass falló para el thumbnail toolbar");
        }

        Ok(())
    }

    /// Actualiza el ícono de play/pausa del thumbnail toolbar. Debe
    /// llamarse desde el hilo principal (ver `run_on_main_thread` en el
    /// comando de Tauri correspondiente).
    pub fn set_playing(playing: bool) -> anyhow::Result<()> {
        STATE.with(|s| -> anyhow::Result<()> {
            let mut state_ref = s.borrow_mut();
            let Some(state) = state_ref.as_mut() else { return Ok(()) };
            if state.is_playing == playing {
                return Ok(());
            }
            state.is_playing = playing;
            let buttons = build_buttons(state);
            unsafe { state.taskbar.ThumbBarUpdateButtons(state.hwnd, &buttons)? };
            Ok(())
        })
    }

    /// Vuelve a mandar los botones (cambió el idioma de sus textos).
    pub fn refresh() -> anyhow::Result<()> {
        STATE.with(|s| -> anyhow::Result<()> {
            let state_ref = s.borrow();
            let Some(state) = state_ref.as_ref() else { return Ok(()) };
            let buttons = build_buttons(state);
            unsafe { state.taskbar.ThumbBarUpdateButtons(state.hwnd, &buttons)? };
            Ok(())
        })
    }

    fn add_buttons() -> anyhow::Result<()> {
        STATE.with(|s| -> anyhow::Result<()> {
            // `try_borrow`: este camino también se llega desde el procedimiento de ventana, que puede
            // correr en medio de otra actualización; un pánico ahí cerraría la app.
            let Ok(state_ref) = s.try_borrow() else { return Ok(()) };
            let Some(state) = state_ref.as_ref() else { return Ok(()) };
            let buttons = build_buttons(state);
            unsafe { state.taskbar.ThumbBarAddButtons(state.hwnd, &buttons)? };
            Ok(())
        })
    }

    /// Punto 120: prende/apaga los botones opcionales (shuffle/repeat) sin
    /// volver a llamar `ThumbBarAddButtons` (solo se puede una vez) — se
    /// reenvían los 5 botones de siempre con el flag THBF_HIDDEN puesto o
    /// sacado en los dos opcionales.
    pub fn set_extra_buttons(shuffle: bool, repeat: bool) -> anyhow::Result<()> {
        STATE.with(|s| -> anyhow::Result<()> {
            let mut state_ref = s.borrow_mut();
            let Some(state) = state_ref.as_mut() else { return Ok(()) };
            state.shuffle_visible = shuffle;
            state.repeat_visible = repeat;
            let buttons = build_buttons(state);
            unsafe { state.taskbar.ThumbBarUpdateButtons(state.hwnd, &buttons)? };
            Ok(())
        })
    }

    /// Punto 3/145: refleja si aleatorio/repetir están prendidos ahora
    /// mismo (blanco pleno) o apagados (gris tenue) — el frontend llama
    /// esto cada vez que cualquiera de los dos cambia, sea por acá, por el
    /// botón de la barra de reproducción, o por un atajo de teclado.
    pub fn set_action_states(shuffle_active: bool, repeat_active: bool) -> anyhow::Result<()> {
        STATE.with(|s| -> anyhow::Result<()> {
            let mut state_ref = s.borrow_mut();
            let Some(state) = state_ref.as_mut() else { return Ok(()) };
            if state.shuffle_active == shuffle_active && state.repeat_active == repeat_active {
                return Ok(());
            }
            state.shuffle_active = shuffle_active;
            state.repeat_active = repeat_active;
            let buttons = build_buttons(state);
            unsafe { state.taskbar.ThumbBarUpdateButtons(state.hwnd, &buttons)? };
            Ok(())
        })
    }

    fn build_buttons(state: &TaskbarState) -> [THUMBBUTTON; 5] {
        let play_pause_icon = if state.is_playing { state.icon_pause } else { state.icon_play };
        let play_pause_tip = crate::tray::label(if state.is_playing { "Pausar" } else { "Reproducir" });
        let shuffle_icon = if state.shuffle_active { state.icon_shuffle_on } else { state.icon_shuffle_off };
        let repeat_icon = if state.repeat_active { state.icon_repeat_on } else { state.icon_repeat_off };
        [
            make_button(BTN_PREV, state.icon_prev, &crate::tray::label("Anterior"), true),
            make_button(BTN_PLAY_PAUSE, play_pause_icon, &play_pause_tip, true),
            make_button(BTN_NEXT, state.icon_next, &crate::tray::label("Siguiente"), true),
            make_button(
                BTN_SHUFFLE,
                shuffle_icon,
                &crate::tray::label(if state.shuffle_active { "Aleatorio (prendido)" } else { "Aleatorio (apagado)" }),
                state.shuffle_visible,
            ),
            make_button(
                BTN_REPEAT,
                repeat_icon,
                &crate::tray::label(if state.repeat_active { "Repetir (prendido)" } else { "Repetir (apagado)" }),
                state.repeat_visible,
            ),
        ]
    }

    fn make_button(id: u32, icon: HICON, tooltip: &str, visible: bool) -> THUMBBUTTON {
        let mut sz_tip = [0u16; 260];
        let tip_utf16: Vec<u16> = tooltip.encode_utf16().collect();
        let len = tip_utf16.len().min(sz_tip.len() - 1);
        sz_tip[..len].copy_from_slice(&tip_utf16[..len]);
        let flags = if visible { THBF_ENABLED } else { THBF_ENABLED | THBF_HIDDEN };
        THUMBBUTTON {
            dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
            iId: id,
            iBitmap: 0,
            hIcon: icon,
            szTip: sz_tip,
            dwFlags: flags,
        }
    }

    unsafe extern "system" fn subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uidsubclass: usize,
        _dwrefdata: usize,
    ) -> LRESULT {
        let mut needs_readd = false;
        let mut fire_action: Option<&'static str> = None;

        STATE.with(|s| {
            let Ok(guard) = s.try_borrow() else { return };
            if let Some(state) = guard.as_ref() {
                if msg == state.taskbar_created_msg {
                    needs_readd = true;
                } else if msg == WM_COMMAND {
                    let btn_id = (wparam.0 & 0xFFFF) as u32;
                    let notif = ((wparam.0 >> 16) & 0xFFFF) as u32;
                    if notif == THBN_CLICKED {
                        fire_action = match btn_id {
                            BTN_PREV => Some("prev"),
                            BTN_PLAY_PAUSE => Some("play-pause"),
                            BTN_NEXT => Some("next"),
                            BTN_SHUFFLE => Some("shuffle"),
                            BTN_REPEAT => Some("repeat"),
                            _ => None,
                        };
                    }
                }
            }
        });

        // explorer.exe puede reiniciarse y perder los botones agregados;
        // hay que volver a agregarlos cuando vuelve a anunciar la ventana.
        if needs_readd {
            let _ = add_buttons();
        }
        if let Some(action) = fire_action {
            STATE.with(|s| {
                let Ok(guard) = s.try_borrow() else { return };
                if let Some(state) = guard.as_ref() {
                    let _ = state.app_handle.emit("media-key", action);
                }
            });
        }

        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    // --- Generación de íconos: no hay assets para el tamaño que pide el
    // thumbnail toolbar, así que se dibujan glifos simples a mano sobre un
    // lienzo 32x32 y se codifican como PNG en memoria — Windows acepta PNG
    // crudo en CreateIconFromResourceEx desde Vista (dwVer 0x00030000).
    fn make_icon(glyph: Glyph, color: image::Rgba<u8>) -> anyhow::Result<HICON> {
        let img = draw_glyph(glyph, color);
        let mut png_bytes = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut std::io::Cursor::new(&mut png_bytes), image::ImageFormat::Png)?;
        let hicon = unsafe { CreateIconFromResourceEx(&png_bytes, true, 0x00030000, 32, 32, LR_DEFAULTCOLOR)? };
        Ok(hicon)
    }

    fn draw_glyph(glyph: Glyph, color: image::Rgba<u8>) -> image::RgbaImage {
        let mut img = image::RgbaImage::new(32, 32);
        match glyph {
            Glyph::Play => fill_triangle(&mut img, (10.0, 8.0), (10.0, 24.0), (24.0, 16.0), color),
            Glyph::Pause => {
                fill_rect(&mut img, 10, 8, 14, 24, color);
                fill_rect(&mut img, 18, 8, 22, 24, color);
            }
            Glyph::Next => {
                fill_triangle(&mut img, (8.0, 8.0), (8.0, 24.0), (20.0, 16.0), color);
                fill_rect(&mut img, 21, 8, 24, 24, color);
            }
            Glyph::Prev => {
                fill_rect(&mut img, 8, 8, 11, 24, color);
                fill_triangle(&mut img, (24.0, 8.0), (24.0, 24.0), (12.0, 16.0), color);
            }
            // Punto 3/145: dos flechas cruzadas (no solo dos líneas en X)
            // apuntando cada una hacia una esquina derecha distinta —
            // acerca bastante más al ícono real de "shuffle" (dos caminos
            // que se cruzan) que una X lisa.
            Glyph::Shuffle => {
                draw_diagonal_line(&mut img, (5, 9), (22, 22), color);
                fill_triangle(&mut img, (18.0, 18.0), (18.0, 26.0), (27.0, 22.0), color);
                draw_diagonal_line(&mut img, (5, 22), (22, 9), color);
                fill_triangle(&mut img, (18.0, 5.0), (18.0, 13.0), (27.0, 9.0), color);
            }
            // Punto 3/145: dos "C" enfrentadas, cada una con su propia
            // punta de flecha — un anillo cuadrado liso se leía como
            // cualquier cosa menos "repetir"; con las flechas se nota el
            // sentido rotacional (loop) de verdad.
            Glyph::Repeat => {
                fill_rect(&mut img, 8, 8, 22, 11, color);
                fill_rect(&mut img, 19, 8, 22, 18, color);
                fill_triangle(&mut img, (16.0, 15.0), (26.0, 15.0), (21.0, 24.0), color);

                fill_rect(&mut img, 10, 21, 24, 24, color);
                fill_rect(&mut img, 10, 14, 13, 24, color);
                fill_triangle(&mut img, (6.0, 17.0), (16.0, 17.0), (11.0, 8.0), color);
            }
        }
        img
    }

    fn draw_diagonal_line(img: &mut image::RgbaImage, from: (i32, i32), to: (i32, i32), color: image::Rgba<u8>) {
        let steps = 32;
        for i in 0..=steps {
            let t = i as f32 / steps as f32;
            let x = (from.0 as f32 + (to.0 - from.0) as f32 * t).round() as i32;
            let y = (from.1 as f32 + (to.1 - from.1) as f32 * t).round() as i32;
            for dx in -1..=1i32 {
                for dy in -1..=1i32 {
                    let (px, py) = (x + dx, y + dy);
                    if (0..32).contains(&px) && (0..32).contains(&py) {
                        img.put_pixel(px as u32, py as u32, color);
                    }
                }
            }
        }
    }

    fn fill_rect(img: &mut image::RgbaImage, x0: u32, y0: u32, x1: u32, y1: u32, color: image::Rgba<u8>) {
        for y in y0..y1 {
            for x in x0..x1 {
                img.put_pixel(x, y, color);
            }
        }
    }

    fn fill_triangle(
        img: &mut image::RgbaImage,
        p0: (f32, f32),
        p1: (f32, f32),
        p2: (f32, f32),
        color: image::Rgba<u8>,
    ) {
        let sign = |a: (f32, f32), b: (f32, f32), c: (f32, f32)| (a.0 - c.0) * (b.1 - c.1) - (b.0 - c.0) * (a.1 - c.1);
        for y in 0..32u32 {
            for x in 0..32u32 {
                let p = (x as f32 + 0.5, y as f32 + 0.5);
                let d1 = sign(p, p0, p1);
                let d2 = sign(p, p1, p2);
                let d3 = sign(p, p2, p0);
                let has_neg = d1 < 0.0 || d2 < 0.0 || d3 < 0.0;
                let has_pos = d1 > 0.0 || d2 > 0.0 || d3 > 0.0;
                if !(has_neg && has_pos) {
                    img.put_pixel(x, y, color);
                }
            }
        }
    }
}

#[cfg(windows)]
pub use win::*;

// --- No-op en plataformas que no son Windows (Linux/macOS) ---
#[cfg(not(windows))]
pub mod noop {
    pub fn refresh() -> anyhow::Result<()> {
        Ok(())
    }
    pub fn set_playing(_playing: bool) -> anyhow::Result<()> {
        Ok(())
    }
    pub fn set_extra_buttons(_shuffle: bool, _repeat: bool) -> anyhow::Result<()> {
        Ok(())
    }
    pub fn set_action_states(_shuffle_active: bool, _repeat_active: bool) -> anyhow::Result<()> {
        Ok(())
    }
}
#[cfg(not(windows))]
pub use noop::*;
