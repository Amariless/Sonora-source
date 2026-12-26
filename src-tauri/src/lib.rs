pub mod audio;
pub mod commands;
pub mod db;
pub mod app_icon;
pub mod external_info;
pub mod fsutil;
pub mod library;
pub mod open_files;
#[cfg(all(feature = "perfil", target_os = "linux"))]
mod perfil;
pub mod watcher;
pub mod cover_lookup;
pub mod discord;
pub mod scrobble;
pub mod lyrics;
mod mini_menu;
// Equivalente Linux de smtc.rs (Windows) — ver el comentario grande al
// principio de mpris.rs para el porqué.
pub mod logging;
#[cfg(target_os = "linux")]
pub mod mpris;
// Parche Linux: entero Win32 puro (HWND, WM_NCCALCSIZE, DWM...), sin
// sentido/sin compilar fuera de Windows — en Linux, `native_fullscreen_*`
// (comandos.rs) usa directo la API de pantalla completa de Tauri en vez de
// esto.
#[cfg(windows)]
pub mod native_fullscreen;
pub mod playlist;
pub mod screensaver_block;
pub mod smtc;
pub mod taskbar_media;
pub mod system_colors;
mod themes;
pub mod tray;
pub mod unwrapped;
pub mod window_place;
pub mod updater;
pub mod origins;
mod skin_store;

use commands::AppState;
use std::sync::{Mutex, OnceLock};

/// "gpu" (WebKitGTK con aceleración de verdad) o "software" (modo seguro de
/// Linux, todo dibujado por CPU). En Windows siempre "gpu". Ver `run()`.
pub static RENDER_MODE: OnceLock<&'static str> = OnceLock::new();
/// ¿Hay compositor (transparencia real)? Sin él las ventanas transparentes se ven como una caja negra.
/// Linux lo mira al arrancar (en el hilo principal); en Windows siempre hay.
pub static COMPOSITED: OnceLock<bool> = OnceLock::new();
/// Linux en modo ligero: sin DMA-BUF (el proceso web ocupa la mitad de memoria). Con ese modo WebKitGTK 2.54 solo
/// repinta lo que cambia si la ventana es transparente, así que se crea OPACA (y la interfaz se ve igual que sin compositor).
pub static LITE_RENDER: OnceLock<bool> = OnceLock::new();
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    commands::mark_process_start();
    #[cfg(all(feature = "perfil", target_os = "linux"))]
    perfil::install();
    // Linux: elegir cómo dibuja WebKitGTK (el motor web de la ventana). Se
    // decide ANTES de que Tauri arranque el webview, y queda anotado en
    // `RENDER_MODE` para que la interfaz sepa si hay aceleración de GPU de
    // verdad (el visualizador, sobre todo, cambia según eso).
    //
    // Historia (para no repetir el camino): en una GPU NVIDIA con el driver
    // propietario bajo Wayland (probado: KDE Plasma, RTX 5070, driver 615,
    // WebKitGTK 2.52), el renderer por defecto de WebKitGTK moría al toque
    // con "Error 71 (Error de protocolo) dispatching to Wayland display".
    // El parche que se había puesto era apagar ese renderer
    // (WEBKIT_DISABLE_DMABUF_RENDERER=1) y forzar WebGL por software
    // (LIBGL_ALWAYS_SOFTWARE=1, con un re-exec del propio binario) — andaba,
    // pero toda la ventana pasaba a dibujarse con la CPU: arranque más lento,
    // letra sincronizada y listas con tirones, y un visualizador que había
    // que bajar a ~960x400 y 22fps (de ahí los "cuadrados": una imagen chica
    // estirada).
    //
    // Medido a mano con un banco de pruebas aparte (butterchurn real, monitor
    // 3440x1440): el mismo "Error 71" es de la SINCRONIZACIÓN EXPLÍCITA de
    // NVIDIA (egl-wayland), no del renderer DMA-BUF. Apagar solo eso
    // (__NV_DISABLE_EXPLICIT_SYNC=1) deja el renderer con GPU funcionando:
    // visualizador a resolución completa en pantalla completa a 60fps contra
    // ~43fps (y pico de CPU) con el parche viejo.
    //
    // Si algo en otra máquina no anda con esto, SONORA_SAFE_RENDER=1 vuelve al
    // modo viejo (todo por software, más lento pero el más compatible).
    #[cfg(target_os = "linux")]
    {
        let safe = std::env::var("SONORA_SAFE_RENDER").as_deref() == Ok("1")
            || std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER").as_deref() == Ok("1");
        // Modo ligero (ajuste «Rendimiento» o equipo modesto): dibujo sin DMA-BUF pero con el OpenGL del sistema.
        // SONORA_SAFE_RENDER=0 lo impide.
        let lite = !safe && std::env::var("SONORA_SAFE_RENDER").as_deref() != Ok("0") && commands::wants_light_render();
        let _ = LITE_RENDER.set(lite);
        if lite {
            let _ = RENDER_MODE.set("software");
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        } else if safe {
            let _ = RENDER_MODE.set("software");
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            // Mesa lee LIBGL_ALWAYS_SOFTWARE MUY temprano: set_var solo no
            // alcanza, hay que re-ejecutar el binario con la variable ya
            // puesta (execve reemplaza el proceso, mismo PID).
            if std::env::var("LIBGL_ALWAYS_SOFTWARE").as_deref() != Ok("1") {
                std::env::set_var("LIBGL_ALWAYS_SOFTWARE", "1");
                if let Ok(exe) = std::env::current_exe() {
                    use std::os::unix::process::CommandExt;
                    let err = std::process::Command::new(exe)
                        .args(std::env::args_os().skip(1))
                        .exec();
                    eprintln!("No se pudo re-ejecutar para fijar LIBGL_ALWAYS_SOFTWARE: {err}");
                }
            }
        } else {
            let _ = RENDER_MODE.set("gpu");
            // Driver propietario de NVIDIA presente -> sincronización
            // explícita apagada (ver arriba). En Mesa (AMD/Intel) no hace
            // falta tocar nada.
            if std::path::Path::new("/proc/driver/nvidia/version").exists()
                && std::env::var_os("__NV_DISABLE_EXPLICIT_SYNC").is_none()
            {
                std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1");
            }
        }
    }

    logging::init();

    tauri::Builder::default()
        // Punto 3: tiene que ser el primer plugin registrado (recomendación
        // oficial del plugin) para que alcance a interceptar una segunda
        // instancia antes de que cualquier otra cosa arranque de verdad. Si
        // ya hay una corriendo, esta simplemente le avisa (enfocando su
        // ventana) y termina — no llega a tocar la base de datos, el audio,
        // ni ninguna otra ventana.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            tray::show_main_window(app);
            // Un segundo arranque con archivos ("Abrir con Sonora" estando ya
            // abierta): se los pasa a la interfaz de esta instancia.
            let files = open_files::files_from_args(&argv, Some(&cwd));
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
        }))
        // Miniaturas de portadas (ver library/thumbs.rs): listas y cuadrículas
        // piden `sonora-thumb://…` en vez de la portada original, que puede
        // pesar varios MB.
        .register_asynchronous_uri_scheme_protocol("sonora-thumb", |ctx, request, responder| {
            if let Ok(data_dir) = ctx.app_handle().path().app_data_dir() {
                library::thumbs::enqueue(data_dir.join("cover_cache"), request, responder);
            }
        })
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            mini_menu::listen(app.handle());
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("no se pudo resolver el directorio de datos de la app");
            std::fs::create_dir_all(&data_dir)?;
            #[cfg(target_os = "linux")]
            system_colors::watch(app.handle());
            // «Opaca» = sin transparencia real: no hay compositor o el modo ligero (ver LITE_RENDER).
            #[cfg(target_os = "linux")]
            let opaque = {
                let composited = gtk::gdk::Screen::default().map(|screen| screen.is_composited()).unwrap_or(true);
                let opaque = !composited || LITE_RENDER.get().copied().unwrap_or(false);
                let _ = COMPOSITED.set(!opaque);
                opaque
            };
            #[cfg(not(target_os = "linux"))]
            let opaque = false;
            // La ventana principal se crea aquí (no desde la configuración) para poder elegir la transparencia.
            let conf = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .cloned()
                .ok_or("falta la ventana main en tauri.conf.json")?;
            let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &conf)?.transparent(!opaque);
            // Ventana opaca: nace con el fondo oscuro de la app (si no, la ventana y la página se pintan de blanco hasta que carga el HTML).
            if opaque {
                builder = builder.background_color(tauri::window::Color(10, 10, 16, 255));
            }
            #[cfg(windows)]
            if let Some(args) = commands::webview2_args() {
                builder = builder.additional_browser_args(&args);
            }
            #[cfg(windows)]
            if let Some(script) = commands::no_webrtc_script() {
                builder = builder.initialization_script_for_all_frames(script);
            }
            let main_window = builder.build()?;
            commands::cut_webview_network(&main_window);
            commands::reload_when_renderer_dies(&main_window);
            // Una app, no un navegador: sin caché de páginas para «atrás» ni cachés grandes de recursos en memoria.
            #[cfg(target_os = "linux")]
            let _ = main_window.with_webview(|wv| {
                use webkit2gtk::{WebContextExt, WebViewExt};
                if let Some(ctx) = wv.inner().context() {
                    ctx.set_cache_model(webkit2gtk::CacheModel::DocumentViewer);
                }
            });
            #[cfg(not(target_os = "linux"))]
            let _ = &main_window;
            commands::fit_window_to_screen(app.handle());
            commands::apply_saved_ui_scale(app.handle(), &data_dir);
            commands::shrink_for_boot(app.handle(), &data_dir);

            let db_path = data_dir.join("library.sqlite3");
            let conn = db::open(&db_path)?;

            // Punto (pedido del usuario): "sincronizar automáticamente"
            // (transcripción con whisper.cpp) se eliminó del todo — esto
            // borra, una sola vez, cualquier binario/modelo que hubiera
            // quedado descargado de esa función en instalaciones previas
            // (el módulo entero, `auto_sync/`, ya no existe en el código).
            // No falla el arranque si la carpeta no existe o no se puede
            // borrar (permisos, en uso); es una limpieza de cortesía, no
            // algo de lo que dependa el resto de la app.
            let _ = std::fs::remove_dir_all(data_dir.join("auto_sync"));

            // Punto 22 (novena ronda): los perfiles de fábrica ya NO se
            // copian desde resource_dir() — con el flujo real de
            // distribución de esta app (.exe copiado a mano, sin
            // instalador) esa carpeta de recursos nunca existía de
            // verdad, y la lista de perfiles quedaba vacía. Ahora vienen
            // embebidos en el binario (ver device_profiles.rs). Esta
            // carpeta se sigue creando igual, vacía, para que alguien
            // pueda sumar sus propios perfiles a mano si quiere.
            let user_profiles_dir = data_dir.join("eq_profiles").join("headphones");
            if !user_profiles_dir.exists() {
                std::fs::create_dir_all(&user_profiles_dir)?;
            }

            // Punto 126 (reporte del usuario): carpeta para sumar
            // visualizadores propios (ya convertidos al formato JSON que
            // usa Butterchurn) sin tener que tocar código — mismo criterio
            // que `eq_profiles/headphones` de arriba.
            let visualizer_presets_dir = data_dir.join("visualizer_presets");
            if !visualizer_presets_dir.exists() {
                std::fs::create_dir_all(&visualizer_presets_dir)?;
            }

            app.manage(open_files::LaunchFiles(Mutex::new(open_files::files_from_args(
                &std::env::args().skip(1).collect::<Vec<_>>(),
                None,
            ))));
            app.manage(AppState {
                db: Mutex::new(conn),
                playback: Mutex::new(None),
                data_dir,
                crossfade_epoch: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
                play_epoch: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
                screensaver_block: crate::screensaver_block::ScreensaverBlock::new(),
            });


            #[cfg(target_os = "linux")]
            mpris::start(app.handle().clone());
            // "Lo que suena" en un archivo, para widgets y scripts (Windows y Linux).
            external_info::start_export(app.handle().clone());

            // --- Teclas multimedia globales (punto 37) ---
            // Funcionan aunque la app no tenga foco (son atajos globales de
            // verdad, no keydown listeners de la ventana). El frontend
            // escucha el evento "media-key" y actúa igual que si se
            // hubiese clickeado el botón correspondiente en la barra.
            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

                // Bug real (reporte del usuario: la tecla dedicada de
                // play/pausa del teclado —probado con un Redragon K619— no
                // hacía nada en Linux): el backend de Linux (X11, vía la
                // librería `global-hotkey` que usa este plugin) no tiene
                // NINGUNA entrada para `Code::MediaPlayPause` en su tabla de
                // teclas — `register()` fallaba de una con "Unknown
                // scancode for key: MediaPlayPause", ni siquiera llegaba a
                // intentar la captura real. `Code::MediaPlay` sí está
                // mapeado ahí (a la tecla X11 real `XF86AudioPlay`), que es
                // la que mandan la gran mayoría de teclados con un solo
                // botón de play/pausa — Windows sigue con MediaPlayPause
                // (ahí sí está bien soportada).
                #[cfg(target_os = "linux")]
                let play_pause_shortcut = Shortcut::new(None, Code::MediaPlay);
                #[cfg(not(target_os = "linux"))]
                let play_pause_shortcut = Shortcut::new(None, Code::MediaPlayPause);
                let next_shortcut = Shortcut::new(None, Code::MediaTrackNext);
                let prev_shortcut = Shortcut::new(None, Code::MediaTrackPrevious);

                let play_pause_for_handler = play_pause_shortcut.clone();
                let next_for_handler = next_shortcut.clone();
                let prev_for_handler = prev_shortcut.clone();

                app.handle().plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |app_handle, shortcut, event| {
                            if event.state() != ShortcutState::Pressed {
                                return;
                            }
                            let action = if shortcut == &play_pause_for_handler {
                                Some("play-pause")
                            } else if shortcut == &next_for_handler {
                                Some("next")
                            } else if shortcut == &prev_for_handler {
                                Some("prev")
                            } else {
                                None
                            };
                            if let Some(action) = action {
                                let _ = app_handle.emit("media-key", action);
                            }
                        })
                        .build(),
                )?;

                // Si otra app ya tiene tomada la tecla, el registro falla en
                // silencio (comportamiento normal de shortcuts globales) —
                // no rompemos el arranque de la app por esto.
                let _ = app.global_shortcut().register(play_pause_shortcut);
                let _ = app.global_shortcut().register(next_shortcut);
                let _ = app.global_shortcut().register(prev_shortcut);
            }

            // --- Pausar al desconectar dispositivo de audio (punto 55) ---
            // Heurística simple y robusta: cuando el dispositivo de salida
            // por defecto del sistema cambia mientras algo suena, es
            // normalmente porque se desconectó (o conectó) un auricular.
            // Emitimos el evento y el frontend decide si pausar según el
            // toggle de configuración correspondiente.
            {
                let app_handle_for_devices = app.handle().clone();
                // Punto 1 (novena ronda): bajado de 1000ms a 400ms — con el
                // intervalo viejo, sumado al tiempo que tarda un Bluetooth en
                // terminar de negociar su perfil A2DP después de conectarse,
                // la ventana entre "Windows ya cambió el default" y "la app
                // se entera" se sentía larga en la práctica.
                audio::device_manager::spawn_watcher(std::time::Duration::from_millis(400), move |event| {
                    // Desconexión con "Pausar" elegido: se pausa YA, aquí mismo (ver `DEVICE_PREFS`).
                    if matches!(event.kind, audio::device_manager::DeviceChangeKind::Disconnected) {
                        let pause = commands::DEVICE_PREFS
                            .lock()
                            .map(|p| p.1 == "pause" && !p.2)
                            .unwrap_or(false);
                        if pause {
                            let state = app_handle_for_devices.state::<commands::AppState>();
                            let guard = state.playback.lock();
                            if let Ok(pb) = guard {
                                if let Some(h) = pb.as_ref() {
                                    h.set_paused(true);
                                }
                            }
                        }
                    }
                    let _ = app_handle_for_devices.emit("output-device-changed", event);
                });
            }

            // --- SMTC: controles en la vista previa de la barra de tareas
            // (extra 1) + soporte para el modo "multimedia" de KDE Connect
            // (extra 2) — ambos leen la misma API de Windows. Solo hace
            // falta el HWND de la ventana principal, que a esta altura de
            // `.setup()` ya existe.
            #[cfg(windows)]
            {
                if let Some(main_window) = app.get_webview_window("main") {
                    match main_window.hwnd() {
                        Ok(hwnd) => {
                            if let Err(e) = smtc::init(app.handle().clone(), hwnd) {
                                log::warn!("No se pudo inicializar SMTC (controles de barra de tareas/KDE Connect): {e}");
                            }
                            // Extra 1: botones de play/pausa/siguiente/anterior
                            // SUPERPUESTOS a la vista previa de la barra de
                            // tareas (ITaskbarList3) — API distinta a SMTC.
                            if let Err(e) = taskbar_media::init(app.handle().clone(), hwnd) {
                                log::warn!("No se pudo inicializar el thumbnail toolbar de la barra de tareas: {e}");
                            }
                            // Apaga arrastre/redimensionado con el mouse mientras
                            // la pantalla completa nativa esté activa (ver el
                            // comentario grande en native_fullscreen.rs,
                            // `hittest_guard_proc`) — se instala una sola vez acá,
                            // no hace nada mientras no haya pantalla completa.
                            if let Err(e) = native_fullscreen::install_hittest_guard(hwnd) {
                                log::warn!("No se pudo instalar el guard de pantalla completa: {e}");
                            }
                        }
                        Err(e) => log::warn!("No se pudo obtener el HWND de la ventana principal para SMTC: {e}"),
                    }
                }
            }

            // Ícono de bandeja (ver tray.rs). Si el escritorio no lo soporta la
            // app sigue andando igual; cerrar la ventana la cierra como antes.
            if let Err(e) = tray::init(app.handle()) {
                eprintln!("[sonora] No se pudo crear el ícono de la bandeja: {e}");
            }
            if let Ok(data_dir) = app.path().app_data_dir() {
                logging::attach_file(&data_dir.join("logs"));
            }
            commands::log_startup("setup de Tauri terminado");
            // Si la interfaz no llega a avisar que está lista (error al
            // cargar), la ventana se muestra igual pasado un rato.
            {
                let app_handle_for_ready = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(8));
                    commands::show_main(&app_handle_for_ready);
                });
            }
            // Miniaturas de portadas: se van generando en segundo plano.
            if let Ok(data_dir) = app.path().app_data_dir() {
                library::thumbs::prewarm(data_dir.join("cover_cache"), &[96, 64]);
            }
            // Ícono personalizado elegido por el usuario (ver app_icon.rs).
            if let Ok(data_dir) = app.path().app_data_dir() {
                app_icon::apply_saved(app.handle(), &data_dir);
            }

            // Punto 4: la ventana de Configuración solo se OCULTA al cerrarla
            // (ver arriba), nunca se destruye — así que si se cierra la
            // ventana principal mientras Configuración sigue abierta (aunque
            // sea oculta), esa ventana sigue viva y mantiene vivo el proceso
            // entero en segundo plano (sin ícono, sin ventana visible, pero
            // corriendo — y hasta reproduciendo música si estaba sonando).
            // Al cerrar la ventana principal, forzamos el cierre real de
            // Configuración de una (con destroy(), que a diferencia de
            // close() no dispara el CloseRequested de arriba y por lo tanto
            // no se vuelve a esconder en vez de cerrarse). Con las dos
            // ventanas destruidas, la app termina sola como corresponde.
            if let Some(main_window) = app.get_webview_window("main") {
                let app_handle_for_close = app.handle().clone();
                #[cfg(windows)]
                let window_for_resize = main_window.clone();
                let main_window_for_close = main_window.clone();
                main_window.on_window_event(move |event| {
                    match event {
                        tauri::WindowEvent::CloseRequested { api, .. } => {
                            if tray::mini_open() {
                                api.prevent_close();
                                let _ = app_handle_for_close.emit_to("main", "mini-close-requested", ());
                            } else if tray::should_close_to_tray() {
                                // Cerrar la ventana la esconde nomás: Sonora sigue
                                // sonando desde la bandeja del sistema ("Salir de
                                // Sonora" en su menú la cierra de verdad).
                                api.prevent_close();
                                let _ = main_window_for_close.hide();
                                if let Some(settings_window) = app_handle_for_close.get_webview_window("settings") {
                                    let _ = settings_window.hide();
                                }
                            } else if let Some(settings_window) = app_handle_for_close.get_webview_window("settings") {
                                let _ = settings_window.destroy();
                            }
                        }
                        // Bug real (reporte del usuario): con la pantalla
                        // completa nativa (native_fullscreen.rs) ya pixel-exacta
                        // contra el monitor, seguía quedando una línea visible
                        // incluso agrandando a propósito el rectángulo que se le
                        // pide al control de WebView2 — la sospecha es que WRY
                        // vuelve a calcular y aplicar SUS PROPIOS bounds del
                        // control en algún WM_SIZE posterior (activación de la
                        // ventana, el esconder/mostrar la barra de tareas, etc.),
                        // pisando la corrección de `resync_webview_bounds` después
                        // de que ya se había aplicado una vez justo al entrar/salir.
                        // Reaplicarla en CADA evento `Resized` (no solo una vez)
                        // asegura que la nuestra sea siempre la última palabra,
                        // sin importar qué dispare el resize de WRY.
                        // Parche Linux: todo esto es un hack específico del
                        // manejo de ventana sin bordes de Windows/WRY — en
                        // Linux, `window.set_fullscreen()` de Tauri ya
                        // resincroniza el contenido solo, no hace falta nada.
                        #[cfg(windows)]
                        tauri::WindowEvent::Resized(_) => {
                            if crate::native_fullscreen::is_active() {
                                if let Ok(hwnd) = window_for_resize.hwnd() {
                                    commands::resync_webview_bounds(&window_for_resize, hwnd);
                                }
                            }
                        }
                        _ => {}
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::scan_library,
            commands::list_tracks,
            commands::get_top_tracks,
            commands::get_forgotten_favorites,
            commands::get_unwrapped_report,
            commands::open_unwrapped,
            commands::open_console,
            commands::get_unwrapped_years,
            commands::scrobble_status,
            commands::listenbrainz_connect,
            commands::listenbrainz_disconnect,
            commands::lastfm_start,
            commands::lastfm_finish,
            commands::lastfm_disconnect,
            commands::discord_set,
            commands::discord_presence,
            commands::discord_cover,
            commands::scrobble_now_playing,
            commands::scrobble_listen,
            commands::play_track,
            commands::queue_next,
            commands::clear_next,
            commands::get_track_transitions,
            commands::record_play,
            commands::set_replay_gain,
            commands::is_bit_perfect_active,
            commands::crossfade_to,
            commands::set_volume,
            commands::set_balance,
            commands::winamp_skin_zip,
            commands::wal_skin_bytes,
            commands::wmz_skin_bytes,
            commands::skin_guard,
            mini_menu::popup_mini_menu,
            commands::skin_preview,
            commands::set_paused,
            commands::stop_playback,
            commands::get_position_secs,
            commands::get_visualizer_samples,
            commands::seek_to,
            commands::is_track_ended,
            commands::is_output_lost,
            commands::get_eq_genre_presets,
            commands::get_eq_band_explanations,
            commands::apply_eq_profile,
            commands::set_eq_bypass,
            commands::set_volume_normalization,
            commands::set_volume_normalization_gain,
            commands::set_prevent_screensaver,
            commands::list_output_devices,
            commands::set_smooth_scrolling,
            commands::sync_all_lyrics,
            commands::read_user_languages,
            commands::write_user_language,
            commands::open_languages_folder,
            commands::open_logs_folder,
            commands::set_default_player,
            commands::reveal_in_folder,
            commands::set_ui_scale,
            commands::cancel_lyrics_sync,
            commands::check_online,
            commands::lookup_artist_origins,
            commands::uw_audio_open,
            commands::uw_audio_close,
            commands::uw_audio_load,
            commands::uw_audio_song,
            commands::uw_audio_free,
            commands::uw_audio_play,
            commands::uw_audio_fade,
            commands::uw_audio_pause,
            commands::uw_audio_master,
            commands::get_headphone_eq_profiles,
            commands::match_eq_profile_for_device,
            commands::load_playlist_file,
            commands::read_favorite_lists,
            commands::delete_playlist_file,
            commands::delete_track_file,
            commands::rename_track_file,
            commands::update_track_metadata,
            commands::scan_playlists_folder,
            commands::save_playlist_file,
            commands::get_smart_playlists_dir,
            commands::get_user_playlists_dir,
            commands::get_render_mode,
            commands::get_machine_info,
            commands::set_performance_mode,
            commands::get_compositing,
            open_files::take_launch_files,
            open_files::get_track_for_file,
            open_files::classify_dropped,
            tray::tray_update,
            tray::set_close_to_tray,
            tray::set_mini_open,
            tray::set_native_labels,
            commands::quit_app,
            updater::update_check,
            updater::update_install,
            commands::save_local_lyrics,
            commands::set_external_media_info,
            commands::set_share_lyrics,
            commands::write_playlist_meta,
            commands::set_device_behavior,
            commands::import_theme_skin,
            skin_store::skin_store_open,
            skin_store::skin_store_search,
            skin_store::skin_store_wmp,
            skin_store::skin_store_thumb,
            skin_store::skin_store_download,
            skin_store::skin_store_discard,
            commands::get_builtin_themes,
            commands::install_theme,
            commands::remove_installed_theme,
            commands::fetch_lyrics,
            commands::search_lyrics,
            commands::get_boot_ui_zoom,
            commands::get_local_lyrics,
            commands::get_lyrics_statuses,
            commands::set_custom_icon,
            commands::app_ready,
            commands::startup_log,
            commands::log_frontend,
            commands::smtc_update_metadata,
            commands::smtc_set_playing,
            commands::smtc_update_timeline,
            commands::get_track_by_path,
            commands::reopen_output_stream,
            commands::get_waveform_peaks,
            commands::cut_track,
            commands::open_settings_window,
            window_place::arrange_window,
            window_place::anchor_window,
            window_place::drag_mini,
            window_place::set_settings_pinned,
            commands::prepare_settings_window,
            commands::settings_window_ready,
            commands::fit_main_window,
            commands::get_screen_room,
            commands::settings_window_shown,
            commands::taskbar_media_set_playing,
            commands::taskbar_media_set_extra_buttons,
            commands::taskbar_media_set_action_states,
            commands::native_fullscreen_toggle,
            commands::native_fullscreen_exit,
            commands::native_fullscreen_is_active,
            commands::open_visualizer_presets_folder,
            commands::list_visualizer_preset_files,
        ])
        .build(tauri::generate_context!())
        .expect("error corriendo la aplicación Sonora")
        .run(|_app, event| {
            if let tauri::RunEvent::Exit = event {
                external_info::export_closed();
            }
        });
}
