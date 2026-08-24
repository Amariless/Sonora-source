pub mod audio;
pub mod auto_sync;
pub mod commands;
pub mod db;
pub mod dev_updater;
pub mod legacy_wmp;
pub mod library;
pub mod lyrics;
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
pub mod themes;

use commands::AppState;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::init();

    tauri::Builder::default()
        // Punto 3: tiene que ser el primer plugin registrado (recomendación
        // oficial del plugin) para que alcance a interceptar una segunda
        // instancia antes de que cualquier otra cosa arranque de verdad. Si
        // ya hay una corriendo, esta simplemente le avisa (enfocando su
        // ventana) y termina — no llega a tocar la base de datos, el audio,
        // ni ninguna otra ventana.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("no se pudo resolver el directorio de datos de la app");
            std::fs::create_dir_all(&data_dir)?;

            let db_path = data_dir.join("library.sqlite3");
            let conn = db::open(&db_path)?;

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

            app.manage(AppState {
                db: Mutex::new(conn),
                playback: Mutex::new(None),
                data_dir,
                crossfade_epoch: std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0)),
                screensaver_block: crate::screensaver_block::ScreensaverBlock::new(),
            });

            // --- Teclas multimedia globales (punto 37) ---
            // Funcionan aunque la app no tenga foco (son atajos globales de
            // verdad, no keydown listeners de la ventana). El frontend
            // escucha el evento "media-key" y actúa igual que si se
            // hubiese clickeado el botón correspondiente en la barra.
            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Shortcut, ShortcutState};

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

            // Punto 12: la ventana de Configuración se declara oculta en
            // tauri.conf.json (no se crea al vuelo) y solo se muestra/oculta
            // — cerrarla con la X de verdad la destruiría, así que se
            // intercepta el cierre para ocultarla nomás y poder reabrirla
            // después con `open_settings_window` sin tener que reconstruirla.
            if let Some(settings_window) = app.get_webview_window("settings") {
                let settings_window_for_close = settings_window.clone();
                settings_window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = settings_window_for_close.hide();
                    }
                });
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
                main_window.on_window_event(move |event| {
                    match event {
                        tauri::WindowEvent::CloseRequested { .. } => {
                            if let Some(settings_window) = app_handle_for_close.get_webview_window("settings") {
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
            commands::get_unwrapped_stats,
            commands::get_unwrapped_years,
            commands::play_track,
            commands::is_bit_perfect_active,
            commands::crossfade_to,
            commands::set_volume,
            commands::set_paused,
            commands::get_position_secs,
            commands::get_visualizer_samples,
            commands::seek_to,
            commands::is_track_ended,
            commands::get_eq_genre_presets,
            commands::get_eq_band_explanations,
            commands::apply_eq_profile,
            commands::set_eq_bypass,
            commands::set_volume_normalization,
            commands::set_volume_normalization_gain,
            commands::set_prevent_screensaver,
            commands::list_output_devices,
            commands::get_headphone_eq_profiles,
            commands::match_eq_profile_for_device,
            commands::load_playlist_file,
            commands::delete_track_file,
            commands::rename_track_file,
            commands::update_track_metadata,
            commands::scan_playlists_folder,
            commands::save_playlist_file,
            commands::get_smart_playlists_dir,
            commands::get_user_playlists_dir,
            commands::save_local_lyrics,
            commands::import_theme_skin,
            commands::register_legacy_wmp_skin,
            commands::enter_legacy_wmp_mode,
            commands::get_builtin_themes,
            commands::fetch_lyrics,
            commands::get_local_lyrics,
            commands::save_permanent_app_icon,
            commands::smtc_update_metadata,
            commands::smtc_set_playing,
            commands::smtc_update_timeline,
            commands::get_track_by_path,
            commands::reopen_output_stream,
            commands::get_waveform_peaks,
            commands::cut_track,
            commands::open_settings_window,
            commands::taskbar_media_set_playing,
            commands::taskbar_media_set_extra_buttons,
            commands::taskbar_media_set_action_states,
            commands::native_fullscreen_toggle,
            commands::native_fullscreen_exit,
            commands::native_fullscreen_is_active,
            commands::dev_update_check,
            commands::dev_update_run,
            commands::open_visualizer_presets_folder,
            commands::list_visualizer_preset_files,
            commands::auto_sync_status,
            commands::auto_sync_lyrics,
        ])
        .run(tauri::generate_context!())
        .expect("error corriendo la aplicación Sonora");
}
