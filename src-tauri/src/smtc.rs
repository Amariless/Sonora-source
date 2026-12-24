//! Integración con las System Media Transport Controls (SMTC) de Windows.
//!
//! Esto es lo mismo que usa Windows para mostrar los controles de
//! reproducción al pasar el mouse sobre el ícono de la app en la barra de
//! tareas (extra 1), y es TAMBIÉN lo que lee KDE Connect en su modo
//! "multimedia" cuando el equipo remoto es Windows (extra 2) — implementar
//! esto resuelve los dos pedidos del usuario de una sola vez, porque ambos
//! consumen la misma API del sistema operativo.
//!
//! Solo tiene sentido en Windows. En otras plataformas todas las funciones
//! de acá son no-ops con la misma firma, así que el resto del código
//! (comandos de Tauri, frontend) las puede llamar siempre sin `#[cfg(...)]`
//! esparcido por todos lados.
//!
//! NOTA PARA EL USER: este es el código Rust más especulativo de todo el
//! proyecto hasta ahora — es una integración WinRT (no Win32 plano), y
//! aunque verifiqué cada firma contra el código fuente real del crate
//! `windows` 0.61.3 (lo descargué y grepeé, no lo adiviné de memoria), hay
//! more superficie de error que en el resto de los cambios. Si falla al
//! compilar, pegame el error completo — es más probable que el resto de
//! las rondas anteriores, pero ya validé lo esencial contra el código
//! fuente real.

#[cfg(windows)]
mod win {
    use std::sync::Mutex;
    use tauri::{AppHandle, Emitter};
    use windows::core::HSTRING;
    use windows::Foundation::TypedEventHandler;
    use windows::Media::{
        AutoRepeatModeChangeRequestedEventArgs, MediaPlaybackAutoRepeatMode, ShuffleEnabledChangeRequestedEventArgs,
        MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
        SystemMediaTransportControls, SystemMediaTransportControlsButton,
        SystemMediaTransportControlsButtonPressedEventArgs, SystemMediaTransportControlsTimelineProperties,
    };
    use windows::Storage::Streams::RandomAccessStreamReference;
    use windows::Storage::StorageFile;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;

    // SystemMediaTransportControls está marcado Send+Sync en los bindings
    // generados (es un objeto WinRT "ágil"), así que guardarlo detrás de un
    // Mutex en un estático es seguro.
    static SMTC: Mutex<Option<SystemMediaTransportControls>> = Mutex::new(None);

    /// Se llama una sola vez al arrancar la app, después de que la ventana
    /// principal ya existe (necesitamos su HWND para bindear los controles
    /// a ESTA ventana en particular — así es como funciona SMTC para apps
    /// de escritorio que no son UWP).
    pub fn init(app_handle: AppHandle, hwnd: HWND) -> anyhow::Result<()> {
        // Patrón estándar para conseguir SMTC desde una app Win32: la
        // "fábrica de activación" de la clase SystemMediaTransportControls,
        // convertida a la interfaz de interop, que sí tiene un método para
        // pedir la instancia bindeada a un HWND puntual.
        let interop: ISystemMediaTransportControlsInterop =
            windows::core::factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
        let smtc: SystemMediaTransportControls = unsafe { interop.GetForWindow(hwnd)? };

        smtc.SetIsEnabled(true)?;
        smtc.SetIsPlayEnabled(true)?;
        smtc.SetIsPauseEnabled(true)?;
        smtc.SetIsNextEnabled(true)?;
        smtc.SetIsPreviousEnabled(true)?;
        // Punto 133: sin esto, Windows no le avisa a Sonora si un auricular
        // Bluetooth manda estos tres botones (algunos earbuds los usan para
        // "mantener presionado" o gestos de 3+ toques) — quedarían mudos.
        smtc.SetIsStopEnabled(true)?;
        smtc.SetIsFastForwardEnabled(true)?;
        smtc.SetIsRewindEnabled(true)?;

        // Punto 133: botones de SMTC — esto es también el canal por el que
        // llegan los gestos de audífonos Bluetooth (Windows traduce cada
        // gesto AVRCP a uno de estos botones ANTES de que llegue acá, ya
        // separados). Antes esto emitía directo al mismo "media-key" fijo
        // que usan las teclas multimedia del teclado (play-pause/next/prev,
        // sin más), lo cual funcionaba pero no dejaba elegir qué hace cada
        // botón. Ahora emite a un evento aparte ("smtc-button", con el id
        // "en bruto" del botón) para que el frontend decida la acción según
        // lo que el usuario configuró en Configuración → Atajos — sin tocar
        // el canal "media-key" original, que las teclas multimedia globales
        // y los botones de la vista previa de la barra de tareas siguen
        // usando tal cual (ver lib.rs y taskbar_media.rs).
        let app_for_buttons = app_handle.clone();
        smtc.ButtonPressed(&TypedEventHandler::new(
            move |_sender, args: windows::core::Ref<'_, SystemMediaTransportControlsButtonPressedEventArgs>| {
                let Some(args) = args.as_ref() else { return Ok(()) };
                let button = match args.Button() {
                    Ok(SystemMediaTransportControlsButton::Play) => Some("playPause"),
                    Ok(SystemMediaTransportControlsButton::Pause) => Some("playPause"),
                    Ok(SystemMediaTransportControlsButton::Next) => Some("next"),
                    Ok(SystemMediaTransportControlsButton::Previous) => Some("prev"),
                    Ok(SystemMediaTransportControlsButton::Stop) => Some("stop"),
                    Ok(SystemMediaTransportControlsButton::FastForward) => Some("fastForward"),
                    Ok(SystemMediaTransportControlsButton::Rewind) => Some("rewind"),
                    _ => None,
                };
                if let Some(button) = button {
                    let _ = app_for_buttons.emit("smtc-button", button);
                }
                Ok(())
            },
        ))?;

        // Extra 2 (KDE Connect): "moverse en la barra de progreso" pide
        // scrubbing real, no solo play/pausa/siguiente/anterior. Este
        // evento se dispara cuando el control remoto (KDE Connect, o el
        // widget de medios de Windows) pide saltar a una posición puntual.
        let app_for_seek = app_handle.clone();
        smtc.PlaybackPositionChangeRequested(&TypedEventHandler::new(
            move |_sender, args: windows::core::Ref<'_, PlaybackPositionChangeRequestedEventArgs>| {
                let Some(args) = args.as_ref() else { return Ok(()) };
                if let Ok(requested) = args.RequestedPlaybackPosition() {
                    // TimeSpan.Duration viene en unidades de 100 nanosegundos.
                    let secs = requested.Duration as f64 / 10_000_000.0;
                    let _ = app_for_seek.emit("smtc-seek", secs);
                }
                Ok(())
            },
        ))?;

        // Aleatorio y repetir pedidos desde fuera (KDE Connect, widgets de medios): se avisan igual que en
        // Linux (evento "external-media") y la interfaz los aplica aunque el botón esté oculto.
        let app_for_shuffle = app_handle.clone();
        smtc.ShuffleEnabledChangeRequested(&TypedEventHandler::new(
            move |_sender, args: windows::core::Ref<'_, ShuffleEnabledChangeRequestedEventArgs>| {
                let Some(args) = args.as_ref() else { return Ok(()) };
                let on = args.RequestedShuffleEnabled()?;
                let _ = app_for_shuffle.emit("external-media", serde_json::json!({ "kind": "shuffle", "value": on }));
                Ok(())
            },
        ))?;
        let app_for_repeat = app_handle.clone();
        smtc.AutoRepeatModeChangeRequested(&TypedEventHandler::new(
            move |_sender, args: windows::core::Ref<'_, AutoRepeatModeChangeRequestedEventArgs>| {
                let Some(args) = args.as_ref() else { return Ok(()) };
                let mode = args.RequestedAutoRepeatMode()?;
                let value = if mode == MediaPlaybackAutoRepeatMode::Track {
                    "one"
                } else if mode == MediaPlaybackAutoRepeatMode::List {
                    "all"
                } else {
                    "off"
                };
                let _ = app_for_repeat.emit("external-media", serde_json::json!({ "kind": "repeat", "value": value }));
                Ok(())
            },
        ))?;

        *SMTC.lock().unwrap_or_else(|e| e.into_inner()) = Some(smtc);
        Ok(())
    }

    /// Actualiza título/artista/álbum/portada mostrados en la vista previa
    /// de la barra de tareas y en el widget de medios de Windows/KDE Connect.
    /// Hallazgo de auditoría (medio): antes esto tomaba el lock de `SMTC`
    /// primero y lo mantenía tomado durante toda la función, incluida la
    /// espera bloqueante (SIN timeout) de `GetFileFromPathAsync(...).get()`
    /// para leer la portada — mientras esa espera estuviera colgada (disco
    /// lento, ruta de red, etc.), cualquier otra llamada a `set_playing` o
    /// `update_timeline` quedaba bloqueada esperando el mismo mutex. Ahora
    /// la resolución de la portada (lo único lento acá) ocurre ANTES de
    /// tomar el lock — el lock se toma recién al final, solo para aplicar
    /// el resultado ya calculado.
    pub fn update_metadata(title: &str, artist: &str, album: &str, cover_path: Option<&str>) -> anyhow::Result<()> {
        // GetFileFromPathAsync es async en WinRT; la esperamos de forma
        // bloqueante con .get() — esto ya corre en un hilo de comando de
        // Tauri, no en el hilo de UI, así que bloquear acá no cuelga la
        // app, pero sí bloqueaba (antes) a cualquiera esperando el mutex
        // de SMTC.
        let thumbnail: Option<RandomAccessStreamReference> = match cover_path {
            Some(path) => match StorageFile::GetFileFromPathAsync(&HSTRING::from(path)).and_then(|op| op.join()) {
                Ok(file) => match RandomAccessStreamReference::CreateFromFile(&file) {
                    Ok(stream_ref) => Some(stream_ref),
                    Err(e) => {
                        log::warn!("SMTC CreateFromFile falló para '{path}': {e}");
                        None
                    }
                },
                Err(e) => {
                    // Portada no legible (ruta vieja, archivo movido, etc.)
                    // — no es motivo para fallar toda la actualización de
                    // metadata, solo se deja sin portada.
                    log::warn!("SMTC GetFileFromPathAsync falló para '{path}': {e}");
                    None
                }
            },
            None => None,
        };

        let guard = SMTC.lock().unwrap_or_else(|e| e.into_inner());
        let Some(smtc) = guard.as_ref() else { return Ok(()) };

        let updater = smtc.DisplayUpdater()?;
        updater.SetType(MediaPlaybackType::Music)?;
        let music_props = updater.MusicProperties()?;
        music_props.SetTitle(&HSTRING::from(title))?;
        music_props.SetArtist(&HSTRING::from(artist))?;
        music_props.SetAlbumTitle(&HSTRING::from(album))?;

        match &thumbnail {
            Some(stream_ref) => {
                if let Err(e) = updater.SetThumbnail(stream_ref) {
                    log::warn!("SMTC SetThumbnail falló para '{}': {e}", cover_path.unwrap_or_default());
                }
            }
            None => {
                let _ = updater.SetThumbnail(None::<&RandomAccessStreamReference>);
            }
        }

        updater.Update()?;
        Ok(())
    }

    /// Lo que no viaja con título/artista/portada: artista del álbum, género, aleatorio y repetir.
    pub fn apply_info(info: &crate::external_info::ExternalInfo) -> anyhow::Result<()> {
        let guard = SMTC.lock().unwrap_or_else(|e| e.into_inner());
        let Some(smtc) = guard.as_ref() else { return Ok(()) };
        smtc.SetShuffleEnabled(info.shuffle)?;
        smtc.SetAutoRepeatMode(match info.repeat.as_str() {
            "one" => MediaPlaybackAutoRepeatMode::Track,
            "all" => MediaPlaybackAutoRepeatMode::List,
            _ => MediaPlaybackAutoRepeatMode::None,
        })?;
        if info.has_track {
            let updater = smtc.DisplayUpdater()?;
            let music = updater.MusicProperties()?;
            music.SetAlbumArtist(&HSTRING::from(info.album_artist.as_deref().unwrap_or("")))?;
            let genres = music.Genres()?;
            genres.Clear()?;
            if let Some(genre) = info.genre.as_deref().filter(|g| !g.is_empty()) {
                genres.Append(&HSTRING::from(genre))?;
            }
            updater.Update()?;
        }
        Ok(())
    }

    pub fn set_playing(playing: bool) -> anyhow::Result<()> {
        let guard = SMTC.lock().unwrap_or_else(|e| e.into_inner());
        let Some(smtc) = guard.as_ref() else { return Ok(()) };
        smtc.SetPlaybackStatus(if playing {
            MediaPlaybackStatus::Playing
        } else {
            MediaPlaybackStatus::Paused
        })?;
        Ok(())
    }

    pub fn update_timeline(position_secs: f64, duration_secs: f64) -> anyhow::Result<()> {
        let guard = SMTC.lock().unwrap_or_else(|e| e.into_inner());
        let Some(smtc) = guard.as_ref() else { return Ok(()) };

        let to_timespan = |secs: f64| windows::Foundation::TimeSpan {
            Duration: (secs.max(0.0) * 10_000_000.0) as i64,
        };
        let props = SystemMediaTransportControlsTimelineProperties::new()?;
        props.SetStartTime(to_timespan(0.0))?;
        props.SetMinSeekTime(to_timespan(0.0))?;
        props.SetPosition(to_timespan(position_secs))?;
        props.SetMaxSeekTime(to_timespan(duration_secs))?;
        props.SetEndTime(to_timespan(duration_secs))?;
        smtc.UpdateTimelineProperties(&props)?;
        Ok(())
    }
}

#[cfg(windows)]
pub use win::*;

// --- No-op en plataformas que no son Windows (Linux/macOS) ---
#[cfg(not(windows))]
pub mod noop {
    pub fn apply_info(_info: &crate::external_info::ExternalInfo) -> anyhow::Result<()> {
        Ok(())
    }
    pub fn set_playing(_playing: bool) -> anyhow::Result<()> {
        Ok(())
    }
    pub fn update_metadata(_title: &str, _artist: &str, _album: &str, _cover_path: Option<&str>) -> anyhow::Result<()> {
        Ok(())
    }
    pub fn update_timeline(_position_secs: f64, _duration_secs: f64) -> anyhow::Result<()> {
        Ok(())
    }
}
#[cfg(not(windows))]
pub use noop::*;
