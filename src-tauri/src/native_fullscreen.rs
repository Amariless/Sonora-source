//! Pantalla completa "manual" hecha con Win32 puro, en vez de
//! `window.setFullscreen()` de Tauri/tao.
//!
//! Contexto (punto 3, ronda H, continuación): con maximizar -> F11/modo
//! cine, el `setFullscreen(true)` de tao seguía dejando una franja negra
//! del alto de la barra de tareas, pase lo que pase con el
//! unmaximize()+espera que ya se había probado del lado de JS (ver
//! fullscreen.ts, que ahora llama a este módulo en vez de intentarlo por
//! su cuenta). La sospecha, después de varias rondas fallidas por el
//! lado async: `win.unmaximize()` de Tauri es una llamada a
//! `ShowWindow(SW_RESTORE)` disparada desde JS que dispara animación y
//! eventos de resize — el "maximizado" nativo de Windows (el bit que
//! ve `IsZoomed`) puede quedar sin terminar de limpiarse del todo antes
//! de que tao pida el fullscreen, y con eso alcanza para que Windows
//! calcule mal cuánto ocupa la ventana.
//!
//! Este módulo evita todo ese camino: en vez de "pedir fullscreen" como
//! concepto separado, arma la ventana a mano —
//! 1. Si estaba maximizada, `ShowWindow(SW_RESTORE)` synced (no hay nada
//!    async que esperar: para cuando la llamada vuelve, el bit ya cambió).
//! 2. Saca los bordes/título (`WS_CAPTION`, `WS_THICKFRAME`, etc. del
//!    estilo de la ventana).
//! 3. `SetWindowPos` al rectángulo COMPLETO del monitor (`rcMonitor`, no el
//!    área de trabajo `rcWork` que excluye la barra de tareas) — así la
//!    ventana cubre la barra de tareas de verdad, en vez de depender de
//!    que tao/Windows decidan bien el tamaño.
//!
//! Guarda el estilo/posición/¿estaba maximizada? de antes para poder
//! devolver la ventana exactamente a como estaba al salir.

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongPtrW, GetWindowPlacement, GetWindowRect, IsZoomed, SetWindowLongPtrW, SetWindowPlacement,
    SetWindowPos, GWL_STYLE, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOZORDER, SW_SHOWMAXIMIZED, SW_SHOWNORMAL,
    WINDOWPLACEMENT, WS_CAPTION, WS_MAXIMIZE, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_SYSMENU, WS_THICKFRAME,
};

struct SavedWindowState {
    style: isize,
    rect: RECT,
    was_maximized: bool,
}

// `SAVED` es thread_local porque `enter`/`exit` SIEMPRE corren en el hilo
// principal (ver los comandos en commands.rs, que pasan por
// `run_on_main_thread`) — no hay problema de que cada hilo tenga su propia
// copia porque solo el principal la toca. `IS_ACTIVE` en cambio es un
// AtomicBool normal (no thread_local): el frontend puede preguntar el
// estado desde cualquier hilo del pool de comandos de Tauri sin tener que
// ir y volver del hilo principal para leerlo.
thread_local! {
    static SAVED: RefCell<Option<SavedWindowState>> = const { RefCell::new(None) };
}
static IS_ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn is_active() -> bool {
    IS_ACTIVE.load(Ordering::Relaxed)
}

pub fn enter(hwnd: HWND) -> anyhow::Result<()> {
    if is_active() {
        return Ok(());
    }
    unsafe {
        let was_maximized = IsZoomed(hwnd).as_bool();
        let mut rect = RECT::default();
        GetWindowRect(hwnd, &mut rect)?;
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);

        SAVED.with(|s| *s.borrow_mut() = Some(SavedWindowState { style, rect, was_maximized }));

        // Punto (reporte del usuario): la primera versión de esto usaba
        // `ShowWindow(hwnd, SW_RESTORE)` acá — la llamada VUELVE de
        // inmediato (por eso "sincrónico"), pero Windows igual dispara una
        // animación de restaurar por su cuenta en el compositor DWM, en
        // otro hilo — nuestro SetWindowPos de más abajo alcanzaba a pintar
        // un cuadro correcto, y un instante después la animación de
        // restaurar (que sigue corriendo aparte) volvía a pisarlo con un
        // tamaño viejo, dejando la franja negra. `SetWindowPlacement` en
        // cambio cambia el estado de la ventana de una sola vez, sin
        // ninguna animación de por medio — es la forma que usa Windows
        // mismo para mover ventanas sin manotazos visuales (restaurar
        // sesión, Alt+Tab, etc.).
        if was_maximized {
            let mut wp = WINDOWPLACEMENT {
                length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
                ..Default::default()
            };
            if GetWindowPlacement(hwnd, &mut wp).is_ok() {
                wp.showCmd = SW_SHOWNORMAL.0 as u32;
                let _ = SetWindowPlacement(hwnd, &wp);
            }
        }

        // Bug encontrado (reporte del usuario: "mini animación... y luego
        // salta a donde siempre"): acá abajo se usaba `style`, el valor
        // capturado ANTES del SetWindowPlacement de arriba — que si la
        // ventana estaba maximizada, todavía tiene el bit WS_MAXIMIZE
        // prendido. Al calcular `stripped` a partir de ese `style` viejo (sin
        // sacar WS_MAXIMIZE de la máscara) y aplicarlo con
        // SetWindowLongPtrW, se REINTRODUCE el bit "maximizada" justo cuando
        // se sacan los bordes — Windows sigue pensando que la ventana está
        // maximizada aunque ahora ocupe todo el monitor. En algún momento
        // después (ya con el control devuelto), Windows "corrige" la
        // ventana maximizada al área de trabajo (que excluye la barra de
        // tareas) en vez de al monitor completo — de ahí el cuadro correcto
        // por un instante seguido del salto a la franja negra. Se relee el
        // estilo REAL de la ventana (ya restaurada por el SetWindowPlacement
        // de arriba, que le sacó WS_MAXIMIZE de verdad) en vez de reusar la
        // captura vieja, y además se saca WS_MAXIMIZE de la máscara por las
        // dudas.
        let current_style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        let stripped = current_style
            & !(WS_CAPTION.0 as isize
                | WS_THICKFRAME.0 as isize
                | WS_MINIMIZEBOX.0 as isize
                | WS_MAXIMIZEBOX.0 as isize
                | WS_SYSMENU.0 as isize
                | WS_MAXIMIZE.0 as isize);
        SetWindowLongPtrW(hwnd, GWL_STYLE, stripped);

        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let _ = GetMonitorInfoW(monitor, &mut mi);
        let m = mi.rcMonitor;

        SetWindowPos(
            hwnd,
            None,
            m.left,
            m.top,
            m.right - m.left,
            m.bottom - m.top,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        )?;
    }
    IS_ACTIVE.store(true, Ordering::Relaxed);
    Ok(())
}

pub fn exit(hwnd: HWND) -> anyhow::Result<()> {
    let Some(saved) = SAVED.with(|s| s.borrow_mut().take()) else {
        return Ok(());
    };
    IS_ACTIVE.store(false, Ordering::Relaxed);
    unsafe {
        SetWindowLongPtrW(hwnd, GWL_STYLE, saved.style);

        if saved.was_maximized {
            // Un solo SetWindowPlacement con el rectángulo "normal" de
            // antes Y el estado maximizado a la vez — evita la animación
            // de "maximizar" que dispararía un ShowWindow(SW_MAXIMIZE)
            // aparte (mismo motivo que en `enter`).
            let mut wp = WINDOWPLACEMENT {
                length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
                showCmd: SW_SHOWMAXIMIZED.0 as u32,
                ptMinPosition: POINT { x: -1, y: -1 },
                ptMaxPosition: POINT { x: -1, y: -1 },
                rcNormalPosition: saved.rect,
                ..Default::default()
            };
            if SetWindowPlacement(hwnd, &wp).is_err() {
                // Alguna razón rara por la que falló — al menos dejarla
                // con el tamaño/posición de antes, sin maximizar.
                wp.showCmd = SW_SHOWNORMAL.0 as u32;
                let _ = SetWindowPlacement(hwnd, &wp);
            }
        } else {
            SetWindowPos(
                hwnd,
                None,
                saved.rect.left,
                saved.rect.top,
                saved.rect.right - saved.rect.left,
                saved.rect.bottom - saved.rect.top,
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            )?;
        }
    }
    Ok(())
}
