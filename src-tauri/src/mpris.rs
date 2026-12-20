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

use mpris_server::{LoopStatus, Metadata, PlaybackStatus, Player, Time, TrackId};
use tauri::{AppHandle, Emitter};

use crate::external_info::{engine_state, lrc_text, snapshot, ExternalInfo, Status};

fn percent_encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len() + 8);
    for b in path.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn file_url(path: &str) -> String {
    format!("file://{}", percent_encode_path(path))
}

// ── Copia de la letra para otros programas ──
//
// Programas como el shell Caelestia no leen `xesam:asText`: buscan un `Artista - Título.lrc` en su propia carpeta de
// letras (por defecto `<Música>/Lyrics`). Las letras de Sonora viven junto a cada canción, así que ahí no se
// encontraban nunca. Se deja una copia en esa carpeta ANTES de publicar la canción por MPRIS (el programa busca a los
// ~50 ms de ver el cambio de pista).

fn music_dir() -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    if let Ok(text) = std::fs::read_to_string(home.join(".config/user-dirs.dirs")) {
        for line in text.lines() {
            if let Some(v) = line.trim().strip_prefix("XDG_MUSIC_DIR=") {
                let v = v.trim().trim_matches('"').replace("$HOME", &home.to_string_lossy());
                if !v.is_empty() {
                    return Some(std::path::PathBuf::from(v));
                }
            }
        }
    }
    Some(home.join("Music"))
}

fn shared_lrc_path(info: &ExternalInfo) -> Option<std::path::PathBuf> {
    let title = info.title.as_deref()?.trim();
    if title.is_empty() {
        return None;
    }
    let artist = info.artist.as_deref().unwrap_or("").trim();
    let clean = |s: &str| s.replace(['/', '\0'], "_");
    Some(music_dir()?.join("Lyrics").join(format!("{} - {}.lrc", clean(artist), clean(title))))
}

/// Copiar las letras a `<Música>/Lyrics` es opcional. 0 = sin elegir (se activa solo si esa carpeta ya existe: así
/// quien ya la usa con otro programa sigue igual y una instalación nueva no crea nada), 1 = sí, 2 = no.
static SHARE_MODE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

pub fn set_share_lyrics(choice: Option<bool>) {
    let v = match choice {
        None => 0,
        Some(true) => 1,
        Some(false) => 2,
    };
    SHARE_MODE.store(v, std::sync::atomic::Ordering::Relaxed);
}

pub fn share_lyrics_enabled() -> bool {
    match SHARE_MODE.load(std::sync::atomic::Ordering::Relaxed) {
        1 => true,
        2 => false,
        _ => music_dir().map(|d| d.join("Lyrics").is_dir()).unwrap_or(false),
    }
}

fn write_shared_lrc(info: &ExternalInfo, lrc: &str) {
    if lrc.trim().is_empty() || !share_lyrics_enabled() {
        return;
    }
    let Some(dest) = shared_lrc_path(info) else { return };
    if std::fs::read_to_string(&dest).map(|old| old == lrc).unwrap_or(false) {
        return;
    }
    if let Some(dir) = dest.parent() {
        if std::fs::create_dir_all(dir).is_err() {
            return;
        }
    }
    let _ = crate::fsutil::atomic_write(&dest, lrc.to_string());
}

/// Al cambiar de pista: si tiene un `.lrc` real junto al archivo, se copia ya (sin esperar a la interfaz).
fn share_local_lrc(info: &ExternalInfo) {
    let Some(path) = info.path.as_deref() else { return };
    let Some(lrc_path) = crate::lyrics::find_local_lrc(std::path::Path::new(path)) else { return };
    if let Ok(raw) = std::fs::read_to_string(lrc_path) {
        write_shared_lrc(info, &raw);
    }
}

fn build_metadata(info: &ExternalInfo) -> Metadata {
    if !info.has_track {
        return Metadata::new();
    }
    let path = info.path.clone().unwrap_or_default();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    std::hash::Hash::hash(&path, &mut hasher);
    let trackid = TrackId::try_from(format!("/org/sonora/track/{:016x}", std::hash::Hasher::finish(&hasher)))
        .unwrap_or(TrackId::NO_TRACK);
    let mut m = Metadata::builder()
        .trackid(trackid)
        .length(Time::from_micros((info.duration_secs.max(0.0) * 1_000_000.0) as i64))
        .build();
    if !path.is_empty() {
        m.set_url(Some(file_url(&path)));
    }
    m.set_title(Some(info.title.clone().unwrap_or_else(|| {
        std::path::Path::new(&path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
    })));
    if let Some(a) = info.artist.as_ref().filter(|a| !a.is_empty()) {
        m.set_artist(Some([a.clone()]));
    }
    if let Some(a) = info.album.as_ref().filter(|a| !a.is_empty()) {
        m.set_album(Some(a.clone()));
    }
    if let Some(a) = info.album_artist.as_ref().filter(|a| !a.is_empty()) {
        m.set_album_artist(Some([a.clone()]));
    }
    if let Some(g) = info.genre.as_ref().filter(|g| !g.is_empty()) {
        m.set_genre(Some([g.clone()]));
    }
    if let Some(c) = info.cover_path.as_ref().filter(|c| !c.is_empty()) {
        m.set_art_url(Some(file_url(c)));
    }
    if let Some(l) = info.lyrics_plain.as_ref().filter(|l| !l.trim().is_empty()) {
        m.set_lyrics(Some(l.clone()));
    }
    m
}

fn loop_status_of(repeat: &str) -> LoopStatus {
    match repeat {
        "one" => LoopStatus::Track,
        "all" => LoopStatus::Playlist,
        _ => LoopStatus::None,
    }
}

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
        .can_seek(true)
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

    {
        let app = app_handle.clone();
        player.connect_stop(move |_| emit(&app, "stop"));
    }
    // Modo repetir / aleatorio / volumen / posición pedidos desde afuera: la interfaz los aplica aunque el
    // botón correspondiente esté oculto en la barra de reproducción.
    {
        let app = app_handle.clone();
        player.connect_set_loop_status(move |_, status| {
            let v = match status {
                LoopStatus::Track => "one",
                LoopStatus::Playlist => "all",
                LoopStatus::None => "off",
            };
            let _ = app.emit("external-media", serde_json::json!({ "kind": "repeat", "value": v }));
        });
    }
    {
        let app = app_handle.clone();
        player.connect_set_shuffle(move |_, on| {
            let _ = app.emit("external-media", serde_json::json!({ "kind": "shuffle", "value": on }));
        });
    }
    {
        let app = app_handle.clone();
        player.connect_set_volume(move |_, v| {
            let _ = app.emit("external-media", serde_json::json!({ "kind": "volume", "value": v }));
        });
    }
    {
        let app = app_handle.clone();
        player.connect_seek(move |_, offset| {
            let secs = offset.as_micros() as f64 / 1_000_000.0;
            let _ = app.emit("external-media", serde_json::json!({ "kind": "seek", "value": secs }));
        });
    }
    {
        let app = app_handle.clone();
        player.connect_set_position(move |_, _, pos| {
            let secs = pos.as_micros() as f64 / 1_000_000.0;
            let _ = app.emit("external-media", serde_json::json!({ "kind": "position", "value": secs }));
        });
    }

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

// Mantiene al día lo que ven los demás programas: estado (suena/pausa/parado), posición, metadatos con la
// letra, modos y volumen. Punto original: mientras no haya ninguna pista sonando se reporta "Stopped" —
// algunos entornos (KDE incluido) solo consideran "activo" para el ruteo de teclas físicas al reproductor
// que tenga PlaybackStatus=Playing, así que mantener esto al día importa de verdad, no es solo cosmético.
async fn status_loop(player: &Player, app_handle: &AppHandle) {
    let mut last_status: Option<PlaybackStatus> = None;
    let mut last_version = u64::MAX;
    let mut last_shared_path: Option<String> = None;
    let mut last_pos = 0.0_f64;
    let mut last_tick = std::time::Instant::now();
    loop {
        let (state, pos) = engine_state(app_handle);
        let status = match state {
            Status::Playing => PlaybackStatus::Playing,
            Status::Paused => PlaybackStatus::Paused,
            Status::Stopped => PlaybackStatus::Stopped,
        };
        if last_status != Some(status) {
            let _ = player.set_playback_status(status).await;
            last_status = Some(status);
        }
        let (version, info) = snapshot();
        if version != last_version {
            last_version = version;
            if info.has_track {
                if last_shared_path.as_deref() != info.path.as_deref() {
                    last_shared_path = info.path.clone();
                    share_local_lrc(&info);
                }
                if !info.lyrics_synced.is_empty() {
                    write_shared_lrc(&info, &lrc_text(&info.lyrics_synced));
                }
            }
            let _ = player.set_metadata(build_metadata(&info)).await;
            let _ = player.set_shuffle(info.shuffle).await;
            let _ = player.set_loop_status(loop_status_of(&info.repeat)).await;
            let _ = player.set_volume(info.volume.clamp(0.0, 1.0)).await;
        }
        // Un salto de posición (seek) se avisa con la señal `Seeked`; el avance normal no.
        let expected = last_pos + if status == PlaybackStatus::Playing { last_tick.elapsed().as_secs_f64() } else { 0.0 };
        if (pos - expected).abs() > 1.5 {
            let _ = player.seeked(Time::from_micros((pos * 1_000_000.0) as i64)).await;
        }
        last_pos = pos;
        last_tick = std::time::Instant::now();
        player.set_position(Time::from_micros((pos * 1_000_000.0) as i64));
        // En pausa nada avanza solo: se revisa más despacio (menos despertares en reposo).
        let idle = status != PlaybackStatus::Playing;
        tokio::time::sleep(std::time::Duration::from_millis(if idle { 800 } else { 250 })).await;
    }
}
