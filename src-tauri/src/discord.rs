//! Estado "Escuchando…" en Discord. Habla con la aplicación de Discord abierta en este equipo por su
//! canal local (no sale nada por internet desde aquí). Necesita el "Application ID" de una aplicación
//! que el usuario crea en el portal de Discord: ese nombre es el que se ve en su perfil.
//!
//! Un hilo propio lo maneja: si Discord está cerrado o tarda, la app ni se entera.

use serde::Deserialize;
use std::io::{Read, Write};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Presence {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration_secs: f64,
    pub position_secs: f64,
    #[serde(default)]
    pub style: Style,
    /// Dirección pública de la portada (la busca la interfaz solo si `style.show_cover`).
    #[serde(default)]
    pub cover: Option<String>,
}

/// Qué muestra la tarjeta (Configuración → Extras → Discord).
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
pub struct Style {
    /// La línea con el álbum (debajo del artista).
    pub show_album: bool,
    /// La barra de progreso con los tiempos.
    pub show_progress: bool,
    /// Qué se lee junto a tu nombre en la lista de miembros: "name" (Sonora), "state" (el artista) o "details" (la canción).
    pub status: String,
    /// La portada de la canción como imagen grande (si se encontró); si no, el logo de la app.
    pub show_cover: bool,
    /// Un botón «Descargar Sonora» (solo lo ven los demás, no tú).
    pub button: bool,
}
impl Default for Style {
    fn default() -> Self {
        Style { show_album: true, show_progress: true, status: "name".into(), show_cover: false, button: false }
    }
}

const DOWNLOAD_URL: &str = "https://github.com/Amariless/Sonora/releases/latest";

const HANDSHAKE: u32 = 0;
const FRAME: u32 = 1;

trait Channel: Read + Write + Send {}
impl<T: Read + Write + Send> Channel for T {}

#[cfg(unix)]
fn open_channel(base: &std::path::Path) -> Option<Box<dyn Channel>> {
    // Instalación normal, Flatpak y Snap dejan el canal en sitios distintos.
    let folders = ["", "app/com.discordapp.Discord", "snap.discord", "app/dev.vencord.Vesktop"];
    for folder in folders {
        for n in 0..10 {
            let path = base.join(folder).join(format!("discord-ipc-{n}"));
            if let Ok(stream) = std::os::unix::net::UnixStream::connect(path) {
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(3)));
                let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(3)));
                return Some(Box::new(stream));
            }
        }
    }
    None
}

#[cfg(unix)]
fn system_channel() -> Option<Box<dyn Channel>> {
    let base = std::env::var_os("XDG_RUNTIME_DIR").or_else(|| std::env::var_os("TMPDIR")).unwrap_or_else(|| "/tmp".into());
    open_channel(std::path::Path::new(&base))
}

#[cfg(windows)]
fn system_channel() -> Option<Box<dyn Channel>> {
    for n in 0..10 {
        let pipe = std::fs::OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\discord-ipc-{n}"));
        if let Ok(file) = pipe {
            return Some(Box::new(file));
        }
    }
    None
}

fn send(channel: &mut dyn Channel, op: u32, payload: &serde_json::Value) -> std::io::Result<()> {
    let body = payload.to_string().into_bytes();
    let mut frame = Vec::with_capacity(8 + body.len());
    frame.extend_from_slice(&op.to_le_bytes());
    frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
    frame.extend_from_slice(&body);
    channel.write_all(&frame)?;
    channel.flush()
}

/// Cada mensaje recibe respuesta; se lee para que no se acumule.
fn receive(channel: &mut dyn Channel) -> std::io::Result<(u32, Vec<u8>)> {
    let mut header = [0u8; 8];
    channel.read_exact(&mut header)?;
    let op = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let length = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if length > 64 * 1024 {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "respuesta demasiado grande"));
    }
    let mut body = vec![0u8; length];
    channel.read_exact(&mut body)?;
    Ok((op, body))
}

/// Discord pide textos de entre 2 y 128 caracteres.
fn fit(text: &str) -> String {
    let mut out: String = text.chars().take(128).collect();
    while out.chars().count() < 2 {
        out.push('\u{2007}');
    }
    out
}

fn activity(presence: Option<&Presence>, now_ms: u64, nonce: u64) -> serde_json::Value {
    let activity = presence.map(|p| {
        let start = now_ms.saturating_sub((p.position_secs.max(0.0) * 1000.0) as u64);
        let mut activity = serde_json::json!({
            "type": 2, // "Escuchando"
            "details": fit(&p.title),
            "state": fit(&p.artist),
        });
        match p.style.status.as_str() {
            "state" => activity["status_display_type"] = serde_json::json!(1),
            "details" => activity["status_display_type"] = serde_json::json!(2),
            _ => {}
        }
        if p.style.button {
            activity["buttons"] = serde_json::json!([{ "label": "Descargar Sonora", "url": DOWNLOAD_URL }]);
        }
        if p.style.show_progress && p.duration_secs > 0.0 {
            activity["timestamps"] = serde_json::json!({ "start": start, "end": start + (p.duration_secs * 1000.0) as u64 });
        }
        let mut assets = serde_json::Map::new();
        if let Some(album) = p.album.as_deref().filter(|a| p.style.show_album && !a.is_empty()) {
            assets.insert("large_text".into(), serde_json::json!(fit(album)));
        }
        if let Some(cover) = p.cover.as_deref().filter(|c| p.style.show_cover && c.starts_with("https://") && c.len() <= 256) {
            assets.insert("large_image".into(), serde_json::json!(cover));
        }
        if !assets.is_empty() {
            activity["assets"] = serde_json::Value::Object(assets);
        }
        activity
    });
    serde_json::json!({
        "cmd": "SET_ACTIVITY",
        "args": { "pid": std::process::id(), "activity": activity },
        "nonce": nonce.to_string(),
    })
}

/// Conexión abierta con Discord para un Application ID.
struct Session {
    channel: Box<dyn Channel>,
    app_id: String,
    nonce: u64,
}

impl Session {
    fn open(mut channel: Box<dyn Channel>, app_id: &str) -> std::io::Result<Self> {
        send(channel.as_mut(), HANDSHAKE, &serde_json::json!({ "v": 1, "client_id": app_id }))?;
        let (op, body) = receive(channel.as_mut())?;
        // Un ID que no existe contesta con cierre (op 2).
        if op != FRAME {
            let reason = String::from_utf8_lossy(&body).into_owned();
            return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, reason));
        }
        Ok(Session { channel, app_id: app_id.to_string(), nonce: 0 })
    }

    fn show(&mut self, presence: Option<&Presence>) -> std::io::Result<()> {
        self.nonce += 1;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        send(self.channel.as_mut(), FRAME, &activity(presence, now, self.nonce))?;
        receive(self.channel.as_mut()).map(|_| ())
    }
}

type Update = (Option<String>, Option<Presence>);

static WORKER: Mutex<Option<mpsc::Sender<Update>>> = Mutex::new(None);

fn worker(updates: mpsc::Receiver<Update>) {
    let mut session: Option<Session> = None;
    while let Ok(mut update) = updates.recv() {
        // Saltando canciones rápido solo importa la última.
        while let Ok(newer) = updates.try_recv() {
            update = newer;
        }
        let (app_id, presence) = update;
        let Some(app_id) = app_id else {
            // Desactivado: se borra lo que se estuviera mostrando.
            if let Some(mut open) = session.take() {
                let _ = open.show(None);
            }
            continue;
        };
        // Dos intentos: Discord pudo haberse reiniciado desde la última vez.
        for _ in 0..2 {
            if session.as_ref().is_some_and(|s| s.app_id != app_id) {
                session = None;
            }
            if session.is_none() {
                // Sin nada que mostrar no hace falta conectarse.
                if presence.is_none() {
                    break;
                }
                session = system_channel().and_then(|channel| match Session::open(channel, &app_id) {
                    Ok(open) => Some(open),
                    Err(e) => {
                        log::info!("Discord no aceptó la conexión: {e}");
                        None
                    }
                });
            }
            let Some(open) = session.as_mut() else { break };
            match open.show(presence.as_ref()) {
                Ok(()) => break,
                Err(_) => session = None,
            }
        }
    }
}

/// Muestra `presence` (o nada) con la aplicación `app_id`; sin `app_id` queda desconectado.
pub fn update(app_id: Option<String>, presence: Option<Presence>) {
    let mut guard = WORKER.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        if app_id.is_none() {
            return;
        }
        let (tx, rx) = mpsc::channel();
        if std::thread::Builder::new().name("sonora-discord".into()).spawn(move || worker(rx)).is_err() {
            return;
        }
        *guard = Some(tx);
    }
    if let Some(tx) = guard.as_ref() {
        let _ = tx.send((app_id, presence));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;

    #[test]
    fn saluda_y_publica_la_cancion() {
        let dir = std::env::temp_dir().join(format!("sonora-discord-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let listener = UnixListener::bind(dir.join("discord-ipc-0")).unwrap();
        let discord = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut seen = Vec::new();
            for _ in 0..2 {
                let (op, body) = receive(&mut stream).unwrap();
                seen.push((op, serde_json::from_slice::<serde_json::Value>(&body).unwrap()));
                send(&mut stream, FRAME, &serde_json::json!({ "evt": "READY" })).unwrap();
            }
            seen
        });
        let mut session = Session::open(open_channel(&dir).unwrap(), "123").unwrap();
        let presence = Presence { title: "Tema".into(), artist: "A".into(), album: Some("Disco".into()), duration_secs: 100.0, position_secs: 10.0, style: Style::default(), cover: None };
        session.show(Some(&presence)).unwrap();
        let seen = discord.join().unwrap();
        assert_eq!(seen[0].0, HANDSHAKE);
        assert_eq!(seen[0].1["client_id"], "123");
        let activity = &seen[1].1["args"]["activity"];
        assert_eq!(activity["type"], 2);
        assert_eq!(activity["details"], "Tema");
        assert_eq!(activity["assets"]["large_text"], "Disco");
        assert_eq!(activity["timestamps"]["end"].as_u64().unwrap() - activity["timestamps"]["start"].as_u64().unwrap(), 100_000);
        assert!(activity["state"].as_str().unwrap().chars().count() >= 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn las_opciones_de_estilo_cambian_la_tarjeta() {
        let base = Presence { title: "Tema".into(), artist: "A".into(), album: Some("Disco".into()), duration_secs: 100.0, position_secs: 10.0, style: Style::default(), cover: None };
        let normal = activity(Some(&base), 1_000_000, 1);
        let a = &normal["args"]["activity"];
        assert!(a.get("status_display_type").is_none() && a.get("buttons").is_none() && a.get("timestamps").is_some());

        let custom = Presence { style: Style { show_album: false, show_progress: false, status: "details".into(), show_cover: false, button: true }, ..base.clone() };
        let changed = activity(Some(&custom), 1_000_000, 1);
        let a = &changed["args"]["activity"];
        assert!(a.get("assets").is_none(), "sin álbum no hay línea de álbum");
        assert!(a.get("timestamps").is_none(), "sin barra no hay tiempos");
        assert_eq!(a["status_display_type"], 2);
        assert_eq!(a["buttons"][0]["label"], "Descargar Sonora");
        assert!(a["buttons"][0]["url"].as_str().unwrap().starts_with("https://"));

        let artist = Presence { style: Style { status: "state".into(), ..Style::default() }, ..base };
        assert_eq!(activity(Some(&artist), 1, 1)["args"]["activity"]["status_display_type"], 1);
        // Lo que manda la interfaz sin "style" (versiones anteriores) sigue valiendo.
        let old: Presence = serde_json::from_str(r#"{"title":"T","artist":"A","album":null,"durationSecs":10,"positionSecs":0}"#).unwrap();
        assert!(old.style.show_album && old.style.show_progress && !old.style.button);
    }

    #[test]
    fn la_portada_solo_se_muestra_si_se_pidio_y_es_publica() {
        let base = Presence { title: "T".into(), artist: "A".into(), album: None, duration_secs: 10.0, position_secs: 0.0, style: Style::default(), cover: Some("https://x/y.jpg".into()) };
        // Apagado (por defecto): ni siquiera con portada encontrada.
        assert!(activity(Some(&base), 1, 1)["args"]["activity"].get("assets").is_none());
        let on = Presence { style: Style { show_cover: true, ..Style::default() }, ..base.clone() };
        assert_eq!(activity(Some(&on), 1, 1)["args"]["activity"]["assets"]["large_image"], "https://x/y.jpg");
        // Un archivo local o una dirección rara no se manda.
        let local = Presence { cover: Some("file:///home/x.jpg".into()), ..on.clone() };
        assert!(activity(Some(&local), 1, 1)["args"]["activity"].get("assets").is_none());
        // Sin portada encontrada queda el logo de la app.
        let none = Presence { cover: None, ..on };
        assert!(activity(Some(&none), 1, 1)["args"]["activity"].get("assets").is_none());
    }
}
