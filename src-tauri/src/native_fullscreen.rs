//! Pantalla completa "manual" hecha con Win32 puro, en vez de
//! `window.setFullscreen()` de Tauri/tao.
//!
//! Historia resumida (varias rondas, cada una con un reporte real del
//! usuario distinto):
//! 1. `window.setFullscreen()` de tao dejaba una franja negra del alto de
//!    la barra de tareas al venir de maximizada — se abandonó por esto.
//! 2. La versión Win32 a mano de acá, sacando el marco entero
//!    (`WS_CAPTION`+`WS_THICKFRAME`+...) y plantando la ventana en el
//!    rectángulo del monitor, dejaba ver un pedacito de la barra de
//!    título VIEJA en una esquina durante la transición (la "S" de
//!    "Sonora.") — un resto de pintado viejo que WebView2 no había
//!    terminado de actualizar todavía.
//! 3. Sacar TODO el manejo de estilo (asumiendo que como Sonora ya usa
//!    `decorations: false`, no había nada que sacarle) arregló la "S",
//!    pero rompió otras dos cosas: la barra de tareas dejó de esconderse
//!    sola (Windows usaba esos bits de estilo como señal para
//!    reconocer "esto es pantalla completa"), y quedó un borde
//!    angosto alrededor de toda la ventana — resulta que
//!    `decorations: false` en Windows/WRY mantiene `WS_THICKFRAME`
//!    (el marco redimensionable) funcionando de verdad por debajo,
//!    aunque no se vea ("sin bordes" visual, pero el margen para
//!    agarrar y estirar con el mouse seguía activo) — de ahí el borde
//!    que dejaba ver el escritorio de atrás Y se podía arrastrar para
//!    redimensionar a pesar de estar en pantalla completa.
//!
//! La versión de acá combina lo que cada ronda resolvió por separado:
//! - Barra de tareas: se esconde/muestra DE FORMA EXPLÍCITA (ya no se
//!   depende de que Windows la reconozca sola), buscándola por su nombre
//!   de ventana real y usando `ShowWindow` — ver `set_taskbars_visible`.
//! - Borde/resize: se saca ÚNICAMENTE el bit `WS_THICKFRAME` (nada más —
//!   ni `WS_CAPTION` ni el resto), el mínimo cambio de estilo que hace
//!   falta para esto, buscando no repetir el problema de la "S" que trajo
//!   sacar el marco ENTERO.
//! - Posición: `SetWindowPos` al rectángulo COMPLETO del monitor
//!   (`rcMonitor`, no el área de trabajo `rcWork`).
//!
//! Guarda el estilo/posición/¿estaba maximizada? de antes para poder
//! devolver la ventana exactamente a como estaba al salir.

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_DEFAULT, DWMWA_COLOR_NONE,
    DWMWA_EXTENDED_FRAME_BOUNDS, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DEFAULT, DWMWCP_DONOTROUND,
};
use windows::Win32::Graphics::Gdi::{
    ClientToScreen, GetMonitorInfoW, MonitorFromWindow, RedrawWindow, HMONITOR, MONITORINFO,
    MONITOR_DEFAULTTONEAREST, RDW_ALLCHILDREN, RDW_ERASE, RDW_INVALIDATE, RDW_UPDATENOW,
};
use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, FindWindowW, GetWindowLongPtrW, GetWindowPlacement, GetWindowRect, IsZoomed, SetForegroundWindow,
    SetWindowLongPtrW, SetWindowPlacement, SetWindowPos, ShowWindow, GWL_STYLE, HTCLIENT, HWND_TOP, SW_HIDE, SW_SHOW,
    SW_SHOWMAXIMIZED, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOCOPYBITS, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    WINDOWPLACEMENT, WM_NCCALCSIZE, WM_NCHITTEST, WS_THICKFRAME,
};

/// Punto: qué tamaño debería ocupar el control de WebView2 ahora mismo,
/// para pasárselo a `ICoreWebView2Controller::SetBounds` (ver el
/// comentario grande en commands.rs, `resync_webview_bounds`).
///
/// Bug real (reporte del usuario, ronda 1): la primera versión de esto
/// usaba `GetClientRect` — que en teoría es "el área cliente real" — pero
/// `SetBounds` con ese valor no cambió NADA (mismos 3424x1431 de antes,
/// contra una ventana real de 3440x1440, confirmado con la consola de
/// F12 dos veces seguidas con el mismo resultado). La sospecha: el
/// cálculo de "dónde termina el marco" que usa Tauri/WRY para
/// `GetClientRect` (vía su manejo de WM_NCCALCSIZE, la parte que
/// implementa "sin bordes visibles pero con margen invisible para
/// redimensionar") debe quedar con un valor VIEJO, de cuando la ventana
/// todavía tenía WS_THICKFRAME puesto — sin enterarse de que se lo
/// sacamos en caliente. Se cambió a usar `GetWindowRect` (ya confirmado
/// exacto contra el monitor real en un diagnóstico anterior) como
/// tamaño — eso arregló que la consola mostrara el tamaño correcto.
///
/// Bug real (ronda 2, reporte del usuario): con el tamaño ya correcto,
/// seguía quedando una franja negra a la izquierda y abajo (arriba y
/// derecha bien). En ese momento se probó compensar acá mismo, corriendo
/// el rectángulo a coordenadas negativas relativas al origen del área
/// cliente (`ClientToScreen`) — **empeoró las cosas**: el reporte
/// siguiente fue que ahora se veía el escritorio de atrás (no negro, se
/// veía A TRAVÉS) en izquierda, abajo Y derecha (antes solo negro en
/// izquierda/abajo). Eso descarta la teoría de "el webview no tapa un
/// margen suyo propio" — si fuera eso, agrandar/correr el webview lo
/// hubiera arreglado, no empeorado en más lados. Revertido a la versión
/// simple de acá.
///
/// La causa real (ronda 3): "se ve el escritorio de atrás" es un síntoma
/// de COMPOSICIÓN — pasa cuando la VENTANA MISMA, tal como Windows la
/// pinta en pantalla, no llega a cubrir el monitor completo, sin importar
/// qué tan bien esté puesto el webview adentro. `GetWindowRect` puede
/// reportar un rectángulo más GRANDE del que Windows realmente compone en
/// pantalla — el margen invisible que reserva para el "agarre" de
/// redimensionado en ventanas sin bordes NO se recorta del área
/// visible/compuesta con `DwmGetWindowAttribute(DWMWA_EXTENDED_FRAME_BOUNDS)`
/// (que sí da el rectángulo real-real). La compensación de ESO va en
/// `enter()`, agrandando el rectángulo que se le pide a `SetWindowPos` por
/// ese margen (ver `dwm_invisible_padding` ahí) — confirmado con un
/// diagnóstico en vivo: después de ese fix, lo compuesto por Windows
/// coincide EXACTO con el monitor (arriba/derecha/abajo se arreglaron).
///
/// Bug real (ronda 4, reporte del usuario, con un tercer diagnóstico en
/// vivo): seguía quedando un hueco a la izquierda — a pesar de que la
/// ventana ya compone exacto contra el monitor. Esta vez el diagnóstico
/// (`GetClientRect` + `ClientToScreen(0,0)` + `DWMWA_EXTENDED_FRAME_BOUNDS`,
/// medidos juntos y frescos, no en rondas separadas como las veces
/// anteriores) mostró el dato que faltaba: el origen del área cliente en
/// pantalla NO coincide con la esquina de la ventana visible — está
/// corrido 1px hacia adentro en cada eje (`ClientToScreen(0,0)` dio
/// `(1,1)` mientras que el rectángulo visible empieza en `(0,0)`). Esto
/// confirma que `SetBounds` posiciona el control en coordenadas
/// RELATIVAS AL ORIGEN DEL ÁREA CLIENTE (como dice la documentación de
/// verdad) — no relativas a `GetWindowRect` como asumían las rondas
/// anteriores. La ronda 1 se había topado con esto mismo y sacó la
/// conclusión de que `GetClientRect`/`ClientToScreen` eran poco confiables
/// ("stale") — en retrospectiva, probablemente NO estaban stale: estaban
/// reportando un margen real que en ese momento no tenía sentido corregir
/// solo, porque la ventana en sí (antes de la ronda 3) todavía no cubría
/// el monitor completo. Con la ronda 3 ya resuelta, corregir esto es
/// seguro. Fix: anclar el rectángulo del webview al origen del área
/// cliente (medido fresco acá mismo) en vez de a `GetWindowRect`.
pub fn target_webview_bounds(hwnd: HWND) -> anyhow::Result<RECT> {
    let mut client_origin = POINT::default();
    unsafe {
        let _ = ClientToScreen(hwnd, &mut client_origin);
    }
    // Preferir el rectángulo que Windows realmente compone en pantalla
    // (ya corregido para coincidir con el monitor en `enter()`) — si por
    // algún motivo DWM no puede darlo (poco común), usar GetWindowRect
    // como respaldo, mejor que nada.
    let mut visible = RECT::default();
    let have_visible = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut visible as *mut _ as *mut std::ffi::c_void,
            std::mem::size_of::<RECT>() as u32,
        )
        .is_ok()
    };
    if !have_visible {
        unsafe {
            GetWindowRect(hwnd, &mut visible)?;
        }
    }
    // Ronda 6 (reporte del usuario): con el cálculo exacto de arriba
    // seguía quedando una línea de ~1px, primero en la izquierda, después
    // (mismos números en un diagnóstico repetido — no es que el cálculo
    // esté mal, es un margen de error real de 1px en algún lado de la
    // cadena SetBounds/DPI/redondeo) también en la derecha. Perseguir el
    // pixel exacto ya demostró ser fràgil — en vez de eso, pasarse un
    // poco de más por los cuatro lados: lo que sobra queda recortado por
    // el borde físico del monitor (invisible, inofensivo); lo que falta
    // es la línea que venimos persiguiendo hace varias rondas.
    const OVERSCAN_PX: i32 = 4;
    Ok(RECT {
        left: visible.left - client_origin.x - OVERSCAN_PX,
        top: visible.top - client_origin.y - OVERSCAN_PX,
        right: visible.right - client_origin.x + OVERSCAN_PX,
        bottom: visible.bottom - client_origin.y + OVERSCAN_PX,
    })
}

/// Ronda 3: mide cuánto más "grande" (en cada borde) es lo que
/// `GetWindowRect` reporta comparado con lo que Windows realmente compone
/// en pantalla (`DWMWA_EXTENDED_FRAME_BOUNDS`) — el margen invisible de
/// redimensionado de una ventana sin bordes. Se mide DESPUÉS de aplicar
/// el cambio de estilo (sacar `WS_THICKFRAME`) para que refleje el estilo
/// real que va a estar activo en pantalla completa. Si `DwmGetWindowAttribute`
/// falla (ventana no compuesta por DWM, poco probable en Windows 10/11),
/// devuelve todo en 0 — sin compensación, como antes de esta ronda.
fn dwm_invisible_padding(hwnd: HWND) -> (i32, i32, i32, i32) {
    let mut raw = RECT::default();
    let mut visible = RECT::default();
    unsafe {
        if GetWindowRect(hwnd, &mut raw).is_err() {
            return (0, 0, 0, 0);
        }
        let ok = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut visible as *mut _ as *mut std::ffi::c_void,
            std::mem::size_of::<RECT>() as u32,
        )
        .is_ok();
        if !ok {
            return (0, 0, 0, 0);
        }
    }
    (
        visible.left - raw.left,
        visible.top - raw.top,
        raw.right - visible.right,
        raw.bottom - visible.bottom,
    )
}

// La barra de tareas es, en el fondo, una ventana más — clase
// "Shell_TrayWnd" en el monitor principal, "Shell_SecondaryTrayWnd" (una
// por cada monitor extra) en los demás — que se puede ocultar/mostrar con
// ShowWindow como cualquier otra, sin depender de que Windows la esconda
// sola.
fn wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

// Bug real (reporte del usuario): con 2 monitores, poner pantalla
// completa en el monitor SECUNDARIO escondía también la barra de tareas
// del PRINCIPAL — porque esto escondía TODAS las barras de tareas que
// encontraba (una `Shell_TrayWnd` + todas las `Shell_SecondaryTrayWnd`),
// sin fijarse en cuál monitor está cada una. Windows crea una barra de
// tareas por monitor cuando "mostrar barra de tareas en todas las
// pantallas" está activo — cada una es una ventana normal que vive en SU
// monitor, así que se puede preguntar con `MonitorFromWindow` igual que
// con cualquier otra ventana. Ahora solo se esconde/muestra la que está
// en el mismo monitor que la ventana de Sonora.
fn set_taskbars_visible(visible: bool, target_monitor: HMONITOR) {
    let cmd = if visible { SW_SHOW } else { SW_HIDE };
    unsafe {
        let class = wide_null("Shell_TrayWnd");
        if let Ok(hwnd) = FindWindowW(PCWSTR(class.as_ptr()), PCWSTR::null()) {
            if MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) == target_monitor {
                let _ = ShowWindow(hwnd, cmd);
            }
        }
        let sec_class = wide_null("Shell_SecondaryTrayWnd");
        let mut prev: Option<HWND> = None;
        loop {
            match FindWindowExW(None, prev, PCWSTR(sec_class.as_ptr()), PCWSTR::null()) {
                Ok(hwnd) => {
                    if MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) == target_monitor {
                        let _ = ShowWindow(hwnd, cmd);
                    }
                    prev = Some(hwnd);
                }
                Err(_) => break,
            }
        }
    }
}

// `SetWindowLongPtrW` cambia el estilo, pero ESE cambio no se aplica de
// verdad hasta el próximo `SetWindowPos` con `SWP_FRAMECHANGED` — sin eso
// en el medio, Windows sigue calculando el tamaño/comportamiento contra
// el marco VIEJO. Se usa tanto al entrar (después de sacar
// WS_THICKFRAME) como al salir (después de devolverlo).
unsafe fn apply_style_change(hwnd: HWND) {
    let _ = SetWindowPos(
        hwnd,
        None,
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
    );
}

// Bug real (reporte del usuario, con captura): en pantalla completa nativa
// quedaba visible un pedacito de la barra de título VIEJA de Sonora
// (".titlebar__brand", el texto "Sonora.") en la esquina superior
// izquierda — justo donde vivía antes de entrar a pantalla completa.
// `SWP_NOCOPYBITS` (abajo, en el SetWindowPos de `enter`) le pide a
// Windows que NO intente reusar/copiar los píxeles viejos de la ventana al
// moverla/agrandarla. `DWMWA_WINDOW_CORNER_PREFERENCE` (Windows 11) es un
// factor aparte: DWM redondea las esquinas de CUALQUIER ventana de nivel
// superior por default, incluso sin bordes — eso solo, sumado a lo
// anterior, podía dejar ver un triángulo/rectángulo chico de lo que sea
// que esté detrás justo en la esquina.
fn set_corner_rounding(hwnd: HWND, donotround: bool) {
    let pref = if donotround { DWMWCP_DONOTROUND } else { DWMWCP_DEFAULT };
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &pref as *const _ as *const std::ffi::c_void,
            std::mem::size_of_val(&pref) as u32,
        );
    }
}

// Bug real (ronda 5, reporte del usuario, con un diagnóstico en vivo que ya
// había confirmado que la ventana compone EXACTO contra el monitor y que
// el webview ya cubre ese rectángulo completo, origen incluido): seguía
// quedando una línea de ~1px en la izquierda. Si el contenido ya cubre
// pixel por pixel el rectángulo visible, esa línea no puede ser un hueco
// de contenido — tiene que ser algo que Windows dibuja ENCIMA del
// contenido. Windows 11 pinta un borde de acento de 1px alrededor de
// TODA ventana de nivel superior compuesta por DWM (el mismo borde que
// se ve en ventanas normales, sutil pero ahí) — a diferencia del redondeo
// de esquinas (arriba) o la sombra, esto no depende de bordes/estilo de
// la ventana en absoluto, así que ningún cambio de `WS_THICKFRAME` ni de
// `SetBounds` del webview iba a sacarlo. `DWMWA_BORDER_COLOR` con
// `DWMWA_COLOR_NONE` apaga ese borde por completo (Windows 11 22H2+; en
// versiones más viejas de Windows 11 o en Windows 10 la llamada
// simplemente falla sin hacer nada, no hay borde de acento que sacar ahí
// de todos modos).
fn set_border_accent_visible(hwnd: HWND, visible: bool) {
    let color: u32 = if visible { DWMWA_COLOR_DEFAULT } else { DWMWA_COLOR_NONE };
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &color as *const _ as *const std::ffi::c_void,
            std::mem::size_of_val(&color) as u32,
        );
    }
}

// Bug real (reporte del usuario): en pantalla completa todavía se podía
// "cambiar la resolución de la ventana a mano" arrastrando cerca del
// borde de arriba — a pesar de haber sacado `WS_THICKFRAME`. Windows
// decide si un punto del mouse es un borde de redimensionado (o la
// barra de título, para poder arrastrar/mover) respondiendo al mensaje
// `WM_NCHITTEST` — y Tauri/WRY, al usar `decorations:false`, calcula esa
// respuesta con SU PROPIA lógica (para el área de arrastre
// `data-tauri-drag-region` y el margen de redimensionado de una ventana
// sin bordes), que NO depende de `WS_THICKFRAME` en absoluto — por eso
// sacar ese bit nunca iba a alcanzar para esto en todos los bordes. Acá
// se instala un "subclass" (mismo mecanismo que ya usa
// `taskbar_media.rs` para el thumbnail toolbar, `SetWindowSubclass` de
// comctl32 — no pisa el manejo normal de la ventana, solo se antepone) que
// intercepta `WM_NCHITTEST` y, ÚNICAMENTE mientras `is_active()` sea
// cierto, fuerza la respuesta a `HTCLIENT` ("esto es área de contenido
// normal") sin importar dónde haya caído el click — eso apaga tanto el
// arrastre como el redimensionado por cualquier borde, de forma pareja,
// sin tener que adivinar cuál mecanismo de WRY es responsable. Se instala
// UNA vez al arrancar la app (ver `lib.rs`), no en cada `enter`/`exit` —
// el subclass en sí no hace nada mientras no haya pantalla completa
// activa.
unsafe extern "system" fn hittest_guard_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _uidsubclass: usize,
    _dwrefdata: usize,
) -> LRESULT {
    if msg == WM_NCHITTEST && is_active() {
        return LRESULT(HTCLIENT as isize);
    }
    // Ronda 8 (reporte del usuario): la línea de ~1px en la izquierda
    // sobrevivió SIN CAMBIAR ni un poco a tres rondas de ajustar el
    // rectángulo que le mandamos a `SetBounds` (matemática exacta,
    // después +4px de margen de sobra a propósito, después reaplicado en
    // cada resize) — si ni exagerar el número de más lo movió, es muy
    // probable que `SetBounds` no sea la última palabra: WebView2 tiene
    // su PROPIO ajuste automático al área cliente real de su ventana
    // padre en cada `WM_SIZE`, que puede estar pisando lo que le pedimos
    // por `SetBounds` en cuanto Windows procesa el resize. Y esa área
    // cliente "real" es la que calcula WM_NCCALCSIZE — la misma que ya
    // vimos (ronda 4) que queda 1px angosta en cada borde por el margen
    // invisible que WRY reserva, con o sin `WS_THICKFRAME`. En vez de
    // seguir compensando el síntoma después, se ataca la causa: mientras
    // esté activa la pantalla completa, se responde ACÁ MISMO a
    // `WM_NCCALCSIZE` (antes de que la lógica propia de WRY la vea) sin
    // tocar el rectángulo que Windows ya propone — eso hace que el área
    // "cliente" sea la ventana ENTERA, sin ningún margen no-cliente que
    // reservar.
    if msg == WM_NCCALCSIZE && is_active() && wparam.0 != 0 {
        return LRESULT(0);
    }
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

const HITTEST_GUARD_SUBCLASS_ID: usize = 0x46554C4C; // "FULL", arbitrario pero estable

/// Instala el guard de arriba. Llamar una sola vez, al arrancar la app
/// (después de tener el HWND de la ventana principal).
pub fn install_hittest_guard(hwnd: HWND) -> anyhow::Result<()> {
    let ok = unsafe { SetWindowSubclass(hwnd, Some(hittest_guard_proc), HITTEST_GUARD_SUBCLASS_ID, 0) };
    if !ok.as_bool() {
        anyhow::bail!("SetWindowSubclass falló para el guard de arrastre/redimensionado de pantalla completa");
    }
    Ok(())
}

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
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);

        // `GetWindowPlacement().rcNormalPosition` da el tamaño "normal"
        // real SIEMPRE, esté la ventana maximizada ahora mismo o no — a
        // diferencia de `GetWindowRect`, que si está maximizada devuelve
        // el área de trabajo completa (el tamaño de "maximizada", no el
        // chico al que hay que volver al salir).
        let mut wp = WINDOWPLACEMENT {
            length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        GetWindowPlacement(hwnd, &mut wp)?;
        let rect = wp.rcNormalPosition;

        SAVED.with(|s| *s.borrow_mut() = Some(SavedWindowState { style, rect, was_maximized }));

        // Ronda 8: `IS_ACTIVE` se marca ACÁ (antes de tocar estilo/posición),
        // no al final como antes — el guard de `WM_NCCALCSIZE`
        // (`hittest_guard_proc`) mira `is_active()` para decidir si debe
        // intervenir, y las llamadas de más abajo (`apply_style_change`, el
        // `SetWindowPos` grande) YA disparan ese mensaje — si `IS_ACTIVE`
        // se marca recién al final, esas primeras veces pasan sin el
        // override y el margen no-cliente de WRY queda calculado con el
        // valor viejo para toda la sesión de pantalla completa.
        IS_ACTIVE.store(true, Ordering::Relaxed);

        // Bug real (reporte del usuario): sin bordes visuales (Sonora ya
        // usa decorations:false) pero CON `WS_THICKFRAME` todavía
        // funcionando por debajo — quedaba un margen angosto alrededor de
        // toda la pantalla completa que dejaba ver el escritorio de atrás
        // Y se podía seguir arrastrando con el mouse para redimensionar,
        // a pesar de estar "en pantalla completa". Se saca ÚNICAMENTE ese
        // bit (nada más) — el mínimo cambio de estilo que hace falta,
        // para no repetir el problema de la "S" que trajo sacar el marco
        // entero en una ronda anterior.
        let stripped = style & !(WS_THICKFRAME.0 as isize);
        SetWindowLongPtrW(hwnd, GWL_STYLE, stripped);
        // Aplicar el cambio de estilo YA (en vez de esperar al
        // SetWindowPos de más abajo) para poder medir el margen invisible
        // de DWM (ver `dwm_invisible_padding`) contra el estilo que
        // realmente va a estar activo en pantalla completa.
        apply_style_change(hwnd);

        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let _ = GetMonitorInfoW(monitor, &mut mi);
        let m = mi.rcMonitor;

        // Ronda 3 (reporte del usuario: se ve el escritorio de atrás en
        // izquierda/abajo/derecha): `GetWindowRect` puede reportar un
        // rectángulo más grande de lo que Windows realmente COMPONE en
        // pantalla — el margen invisible de redimensionado de una ventana
        // sin bordes no se recorta de ahí. Si le pedimos a `SetWindowPos`
        // exactamente el rectángulo del monitor, lo que se ve termina más
        // chico que el monitor por ese margen. Se agranda el rectángulo
        // pedido por el margen medido, así lo que Windows compone de
        // verdad (no lo que `GetWindowRect` diga) coincide con el monitor.
        let (pad_left, pad_top, pad_right, pad_bottom) = dwm_invisible_padding(hwnd);
        let target = RECT {
            left: m.left - pad_left,
            top: m.top - pad_top,
            right: m.right + pad_right,
            bottom: m.bottom + pad_bottom,
        };

        // `HWND_TOP` fuerza el frente del stacking order; `SWP_FRAMECHANGED`
        // aplica el cambio de estilo de arriba Y reposiciona en un solo
        // salto atómico; `RedrawWindow` de más abajo fuerza un repintado
        // sincrónico de toda la ventana (y sus hijos, incluido el control
        // de WebView2).
        set_corner_rounding(hwnd, true);
        set_border_accent_visible(hwnd, false);
        set_taskbars_visible(false, monitor);
        SetWindowPos(
            hwnd,
            Some(HWND_TOP),
            target.left,
            target.top,
            target.right - target.left,
            target.bottom - target.top,
            SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOCOPYBITS,
        )?;
        let _ = SetForegroundWindow(hwnd);
        let _ = RedrawWindow(Some(hwnd), None, None, RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_ERASE);
    }
    Ok(())
}

pub fn exit(hwnd: HWND) -> anyhow::Result<()> {
    let Some(saved) = SAVED.with(|s| s.borrow_mut().take()) else {
        return Ok(());
    };
    IS_ACTIVE.store(false, Ordering::Relaxed);
    unsafe {
        // Todavía está en su posición de pantalla completa acá (el
        // reposicionamiento de vuelta pasa más abajo) — el monitor que
        // reporte ahora es el mismo que se usó al entrar.
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        set_corner_rounding(hwnd, false);
        set_border_accent_visible(hwnd, true);
        set_taskbars_visible(true, monitor);
        SetWindowLongPtrW(hwnd, GWL_STYLE, saved.style);
        // Aplica el estilo restaurado ANTES de pedirle a Windows que
        // vuelva a maximizar/reposicionar — mismo motivo que en `enter`
        // (bug real, reporte del usuario: sin esto la ventana quedaba con
        // el tamaño de pantalla completa aunque ya no lo estuviera).
        apply_style_change(hwnd);

        if saved.was_maximized {
            // Un solo SetWindowPlacement con el rectángulo "normal" de
            // antes Y el estado maximizado a la vez — evita la animación
            // de "maximizar" que dispararía un ShowWindow(SW_MAXIMIZE)
            // aparte.
            let wp = WINDOWPLACEMENT {
                length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
                showCmd: SW_SHOWMAXIMIZED.0 as u32,
                ptMinPosition: POINT { x: -1, y: -1 },
                ptMaxPosition: POINT { x: -1, y: -1 },
                rcNormalPosition: saved.rect,
                ..Default::default()
            };
            let _ = SetWindowPlacement(hwnd, &wp);
        } else {
            let _ = SetWindowPos(
                hwnd,
                None,
                saved.rect.left,
                saved.rect.top,
                saved.rect.right - saved.rect.left,
                saved.rect.bottom - saved.rect.top,
                SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
        let _ = RedrawWindow(Some(hwnd), None, None, RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_ERASE);
    }
    Ok(())
}
