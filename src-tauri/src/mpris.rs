//! MPRIS (Linux) — teclas multimedia del teclado/reproductor del sistema.
//!
//! Bug real (reporte del usuario, con un teclado Redragon K619): el camino
//! de siempre para esto (`tauri-plugin-global-shortcut`, ver run() en
//! lib.rs) registra atajos globales vía X11 (XGrabKey) — en Wayland eso
//! pasa por la capa de compatibilidad XWayland, y varios compositores
//! (confirmado acá, KDE Plasma Wayland) nunca le reenvían la tecla física
//! hasta ahí, así que el registro puede "salir bien" sin que la tecla
//! dispare nunca nada.
//!
//! MPRIS es el mecanismo real que usan los reproductores de Linux para
//! esto: un servicio D-Bus (`org.mpris.MediaPlayer2.*`) que el propio
//! entorno de escritorio (KDE, GNOME...) consulta — la tecla física la
//! captura el entorno mismo (no un grab nuestro) y llama por D-Bus al
//! reproductor "activo". Sin esto, Sonora es invisible para ese mecanismo
//! por completo, sin importar qué tecla se registre del otro lado.
//!
//! Esto es un agregado, no un reemplazo — el camino de global-shortcut
//! sigue andando igual (y sí sirve en sesiones X11 puras), MPRIS suma
//! cobertura para Wayland.

use mpris_server::{PlaybackStatus, Player};
use tauri::{AppHandle, Emitter, Manager};

use crate::commands::AppState;

pub fn start(app_handle: AppHandle) {
    // `Player` (mpris-server) es adentro un `Rc`/`RefCell` — pensado para
    // un executor de un solo hilo (glib, típicamente), no para el runtime
    // multi-hilo de Tauri (`tauri::async_runtime::spawn` exige `Send`, y
    // esto no lo es). Se corre en su propio hilo dedicado con un runtime
    // tokio de un solo hilo + `LocalSet` — aislado del resto de la app,
    // comunicándose para afuera solo por `AppHandle::emit` (que sí es
    // Send) y por la lectura del estado de reproducción compartido.
    let _ = std::thread::Builder::new().name("sonora-mpris".into()).spawn(move || {
        let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
            Ok(rt) => rt,
            Err(e) => {
                log::warn!("No se pudo iniciar el runtime de MPRIS: {e}");
                return;
            }
        };
        tokio::task::LocalSet::new().block_on(&rt, run(app_handle));
    });
}

async fn run(app_handle: AppHandle) {
    let player = match Player::builder("sonora")
        .identity("Sonora")
        .can_play(true)
        .can_pause(true)
        .can_go_next(true)
        .can_go_previous(true)
        .can_control(true)
        .can_seek(false)
        .can_raise(false)
        .can_quit(false)
        .build()
        .await
    {
        Ok(p) => p,
        Err(e) => {
            // No es fatal — sin MPRIS quedan los atajos globales de
            // siempre (que en sesiones X11 puras sí andan solos).
            log::warn!("No se pudo iniciar el servicio MPRIS: {e}");
            return;
        }
    };

    let emit = |app: &AppHandle, action: &'static str| {
        let _ = app.emit("media-key", action);
    };

    {
        let app = app_handle.clone();
        player.connect_play_pause(move |_| emit(&app, "play-pause"));
    }
    {
        let app = app_handle.clone();
        // MPRIS distingue Play/Pause/PlayPause — el frontend solo tiene un
        // botón que alterna (ver "media-key" en player-bar.ts), así que
        // las tres mandan la misma acción de alternar. Mejor que no
        // responder nada a un cliente MPRIS que llame Play o Pause directo
        // en vez de PlayPause (algunos widgets de escritorio lo hacen así).
        player.connect_play(move |_| emit(&app, "play-pause"));
    }
    {
        let app = app_handle.clone();
        player.connect_pause(move |_| emit(&app, "play-pause"));
    }
    {
        let app = app_handle.clone();
        player.connect_next(move |_| emit(&app, "next"));
    }
    {
        let app = app_handle.clone();
        player.connect_previous(move |_| emit(&app, "prev"));
    }

    // Loop status / shuffle: no implementados de verdad todavía del lado
    // de Sonora — se aceptan sin hacer nada en vez de dejar el método sin
    // conectar (que en algunos clientes MPRIS cuenta como "no soportado" y
    // oculta el control entero).
    player.connect_set_loop_status(|_, _| {});
    player.connect_set_shuffle(|_, _| {});

    // Bug real (encontrado investigando por qué ningún método de acá
    // respondía — hasta probando a mano con busctl, cualquier llamada se
    // quedaba colgada para siempre): construir el Player no alcanza.
    // `Player::run()` devuelve una tarea que la propia documentación de la
    // librería avisa que "debe esperarse tan pronto como sea posible" —
    // sin tenerla corriendo en paralelo, los mensajes D-Bus entrantes
    // (Next, PlayPause...) quedan en una cola interna sin que nadie los
    // procese nunca (Introspect y demás método "de fábrica" de zbus sí
    // respondían bien, porque esos no pasan por esa cola).
    let status_loop = status_loop(&player, &app_handle);
    tokio::join!(player.run(), status_loop);
}

// Punto: mientras no haya ninguna pista sonando, se reporta "Stopped" —
// algunos entornos (KDE incluido) solo consideran "activo" para el ruteo
// de teclas físicas al reproductor que tenga PlaybackStatus=Playing, así
// que mantener esto al día importa de verdad, no es solo cosmético.
async fn status_loop(player: &Player, app_handle: &AppHandle) {
    let mut last_status: Option<PlaybackStatus> = None;
    loop {
        let status = {
            let state = app_handle.state::<AppState>();
            let playback = state.playback.lock().unwrap();
            match playback.as_ref() {
                None => PlaybackStatus::Stopped,
                Some(h) if h.is_paused.load(std::sync::atomic::Ordering::Relaxed) => PlaybackStatus::Paused,
                Some(_) => PlaybackStatus::Playing,
            }
        };
        if last_status != Some(status) {
            let _ = player.set_playback_status(status).await;
            last_status = Some(status);
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
}
