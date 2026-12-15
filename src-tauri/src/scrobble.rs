//! Anotar lo escuchado en ListenBrainz y Last.fm. Todo apagado hasta que el usuario conecta su propia
//! cuenta en Configuración. Las claves se guardan en `<datos>/accounts.json` (solo legible por el
//! usuario) y nunca vuelven a la interfaz. Lo que no se pudo enviar (sin internet) queda en
//! `<datos>/scrobble_queue.json` y sale con la siguiente canción.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

const LISTENBRAINZ: &str = "https://api.listenbrainz.org";
const LASTFM: &str = "https://ws.audioscrobbler.com/2.0/";
const USER_AGENT: &str = concat!("Sonora/", env!("CARGO_PKG_VERSION"), " (desktop music player)");
const QUEUE_LIMIT: usize = 500;

/// Direcciones de los servicios (otras en las pruebas).
#[derive(Clone)]
pub struct Endpoints {
    pub listenbrainz: String,
    pub lastfm: String,
}

impl Endpoints {
    /// Las direcciones de siempre, salvo que la cuenta use un servidor propio de ListenBrainz.
    pub fn for_accounts(&self, accounts: &Accounts) -> Endpoints {
        match &accounts.listenbrainz_server {
            Some(server) => Endpoints { listenbrainz: server.clone(), lastfm: self.lastfm.clone() },
            None => self.clone(),
        }
    }
}

/// Deja la dirección de un servidor compatible con ListenBrainz en su forma base: con `http(s)://`, sin barra
/// final y sin la parte `/1/submit-listens` si la pegaron entera. Vacío = el servicio oficial.
pub fn normalize_server(input: &str) -> Result<Option<String>, String> {
    let text = input.trim();
    if text.is_empty() {
        return Ok(None);
    }
    let lower = text.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("La dirección del servidor tiene que empezar por http:// o https://".into());
    }
    let mut base = text.trim_end_matches('/').to_string();
    for tail in ["/1/submit-listens", "/1/validate-token", "/1"] {
        if base.to_ascii_lowercase().ends_with(tail) {
            base.truncate(base.len() - tail.len());
            base = base.trim_end_matches('/').to_string();
        }
    }
    if base.len() <= "https://".len() || base.contains(char::is_whitespace) {
        return Err("Esa dirección de servidor no es válida".into());
    }
    Ok(Some(base))
}

impl Default for Endpoints {
    fn default() -> Self {
        Endpoints { listenbrainz: LISTENBRAINZ.into(), lastfm: LASTFM.into() }
    }
}

/// Las claves de la propia app (`src-tauri/sharing-keys.json`, se incluyen al compilar). Con ellas el
/// usuario solo inicia sesión; vacías, cada quien pone las suyas en Configuración.
#[derive(Deserialize, Default, Clone)]
#[serde(default)]
pub struct AppKeys {
    lastfm_api_key: String,
    lastfm_secret: String,
    discord_app_id: String,
}

// `build.rs` copia aquí `sharing-keys.json`, o `{}` si no existe (no está en el repo: así compila GitHub).
const APP_KEYS: &str = include_str!(concat!(env!("OUT_DIR"), "/sharing-keys.json"));
/// Identificador de la aplicación de Discord. No es secreto: viaja dentro de cada copia instalada.
const DISCORD_APP_ID: &str = "1580265297028579450";

fn filled(value: &str) -> Option<String> {
    Some(value.trim()).filter(|v| !v.is_empty()).map(str::to_string)
}

impl AppKeys {
    pub fn load() -> Self {
        let mut keys: Self = serde_json::from_str(APP_KEYS).unwrap_or_default();
        if filled(&keys.discord_app_id).is_none() {
            keys.discord_app_id = DISCORD_APP_ID.into();
        }
        keys
    }

    /// (API key, shared secret) de Last.fm, solo si están las dos.
    pub fn lastfm(&self) -> Option<(String, String)> {
        Some((filled(&self.lastfm_api_key)?, filled(&self.lastfm_secret)?))
    }

    pub fn discord(&self) -> Option<String> {
        filled(&self.discord_app_id)
    }
}

#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
pub struct Accounts {
    pub listenbrainz_token: Option<String>,
    pub listenbrainz_user: Option<String>,
    /// Servidor propio compatible con ListenBrainz (Maloja, Koito…). `None` = listenbrainz.org.
    pub listenbrainz_server: Option<String>,
    pub lastfm_key: Option<String>,
    pub lastfm_secret: Option<String>,
    /// Entre "Conectar" y "Ya autoricé".
    pub lastfm_token: Option<String>,
    pub lastfm_session: Option<String>,
    pub lastfm_user: Option<String>,
    pub discord_enabled: bool,
    /// Solo si la app no trae el suyo.
    pub discord_app_id: Option<String>,
}

impl Accounts {
    /// Con qué Application ID mostrar el estado en Discord; `None` = apagado.
    pub fn discord_id(&self, keys: &AppKeys) -> Option<String> {
        if !self.discord_enabled {
            return None;
        }
        keys.discord().or_else(|| self.discord_app_id.clone())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Listen {
    pub artist: String,
    pub title: String,
    pub album: Option<String>,
    pub duration_secs: u64,
    /// Cuándo empezó a sonar (segundos desde 1970).
    #[serde(default)]
    pub listened_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub enum Service {
    ListenBrainz,
    LastFm,
}

#[derive(Serialize, Deserialize, Clone)]
struct Pending {
    service: Service,
    listen: Listen,
}

/// Por qué falló un envío: sin conexión o servicio caído (se reintenta) o rechazado (se descarta).
#[derive(Debug)]
pub enum Failure {
    Retry(String),
    Rejected(String),
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Failure::Retry(m) | Failure::Rejected(m) => f.write_str(m),
        }
    }
}

// Dos canciones muy seguidas no deben leer y escribir la cola a la vez.
static FILES: Mutex<()> = Mutex::new(());
static FLUSHING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn accounts_path(dir: &Path) -> PathBuf {
    dir.join("accounts.json")
}

fn queue_path(dir: &Path) -> PathBuf {
    dir.join("scrobble_queue.json")
}

pub fn load_accounts(dir: &Path) -> Accounts {
    std::fs::read(accounts_path(dir)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save_accounts(dir: &Path, accounts: &Accounts) -> Result<(), String> {
    let _guard = FILES.lock().unwrap_or_else(|e| e.into_inner());
    let path = accounts_path(dir);
    let bytes = serde_json::to_vec_pretty(accounts).map_err(|e| e.to_string())?;
    crate::fsutil::atomic_write(&path, bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn load_queue(dir: &Path) -> Vec<Pending> {
    std::fs::read(queue_path(dir)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn edit_queue(dir: &Path, edit: impl FnOnce(&mut Vec<Pending>)) {
    let _guard = FILES.lock().unwrap_or_else(|e| e.into_inner());
    let mut queue = load_queue(dir);
    edit(&mut queue);
    let excess = queue.len().saturating_sub(QUEUE_LIMIT);
    queue.drain(..excess);
    if let Ok(bytes) = serde_json::to_vec(&queue) {
        let _ = crate::fsutil::atomic_write(&queue_path(dir), bytes);
    }
}

fn client() -> Result<reqwest::Client, Failure> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| Failure::Retry(e.to_string()))
}

// ── ListenBrainz ──

fn listenbrainz_body(listen: &Listen, playing_now: bool) -> serde_json::Value {
    let mut metadata = serde_json::json!({
        "artist_name": listen.artist,
        "track_name": listen.title,
        "additional_info": {
            "media_player": "Sonora",
            "submission_client": "Sonora",
            "duration_ms": listen.duration_secs * 1000,
        },
    });
    if let Some(album) = &listen.album {
        metadata["release_name"] = album.clone().into();
    }
    let mut payload = serde_json::json!({ "track_metadata": metadata });
    if !playing_now {
        payload["listened_at"] = listen.listened_at.into();
    }
    serde_json::json!({ "listen_type": if playing_now { "playing_now" } else { "single" }, "payload": [payload] })
}

async fn listenbrainz_send(endpoints: &Endpoints, token: &str, listen: &Listen, playing_now: bool) -> Result<(), Failure> {
    let response = client()?
        .post(format!("{}/1/submit-listens", endpoints.listenbrainz))
        .header("Authorization", format!("Token {token}"))
        .json(&listenbrainz_body(listen, playing_now))
        .send()
        .await
        .map_err(|e| Failure::Retry(e.to_string()))?;
    let status = response.status();
    if status.is_success() {
        Ok(())
    } else if status.is_server_error() || status.as_u16() == 429 {
        Err(Failure::Retry(format!("ListenBrainz respondió {status}")))
    } else {
        Err(Failure::Rejected(format!("ListenBrainz respondió {status}")))
    }
}

/// Comprueba el token del usuario y devuelve su nombre.
pub async fn listenbrainz_user(endpoints: &Endpoints, token: &str) -> Result<String, String> {
    let body: serde_json::Value = client()
        .map_err(|e| e.to_string())?
        .get(format!("{}/1/validate-token", endpoints.listenbrainz))
        .header("Authorization", format!("Token {token}"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    match (body["valid"].as_bool(), body["user_name"].as_str()) {
        (Some(true), Some(user)) => Ok(user.to_string()),
        _ => Err("ListenBrainz no reconoce ese token".into()),
    }
}

// ── Last.fm ──

/// Firma que pide Last.fm: los parámetros ordenados, pegados, más el secreto, en MD5.
fn lastfm_signature(params: &[(&str, String)], secret: &str) -> String {
    let mut sorted: Vec<&(&str, String)> = params.iter().collect();
    sorted.sort_by(|a, b| a.0.cmp(b.0));
    let mut text = String::new();
    for (key, value) in sorted {
        text.push_str(key);
        text.push_str(value);
    }
    text.push_str(secret);
    format!("{:x}", md5::compute(text.as_bytes()))
}

async fn lastfm_call(endpoints: &Endpoints, mut params: Vec<(&str, String)>, secret: &str) -> Result<serde_json::Value, Failure> {
    let signature = lastfm_signature(&params, secret);
    params.push(("api_sig", signature));
    params.push(("format", "json".into()));
    let response = client()?
        .post(&endpoints.lastfm)
        .form(&params)
        .send()
        .await
        .map_err(|e| Failure::Retry(e.to_string()))?;
    let status = response.status();
    let body: serde_json::Value = response.json().await.map_err(|e| Failure::Retry(e.to_string()))?;
    if let Some(code) = body["error"].as_u64() {
        let message = format!("Last.fm: {}", body["message"].as_str().unwrap_or("error"));
        // 11 y 16: servicio no disponible; 29: demasiadas peticiones.
        return Err(if matches!(code, 11 | 16 | 29) { Failure::Retry(message) } else { Failure::Rejected(message) });
    }
    if !status.is_success() {
        return Err(Failure::Retry(format!("Last.fm respondió {status}")));
    }
    Ok(body)
}

/// Primer paso para conectar: un permiso provisional y la página donde el usuario lo aprueba.
pub async fn lastfm_request(endpoints: &Endpoints, key: &str, secret: &str) -> Result<(String, String), String> {
    let params = vec![("method", "auth.getToken".to_string()), ("api_key", key.to_string())];
    let body = lastfm_call(endpoints, params, secret).await.map_err(|e| e.to_string())?;
    let token = body["token"].as_str().ok_or("Last.fm no devolvió el permiso")?.to_string();
    let page = format!(
        "https://www.last.fm/api/auth/?api_key={}&token={}",
        percent_encoding::utf8_percent_encode(key, percent_encoding::NON_ALPHANUMERIC),
        percent_encoding::utf8_percent_encode(&token, percent_encoding::NON_ALPHANUMERIC),
    );
    Ok((token, page))
}

/// Segundo paso, cuando ya se aprobó en la página: devuelve (usuario, sesión).
pub async fn lastfm_session(endpoints: &Endpoints, key: &str, secret: &str, token: &str) -> Result<(String, String), String> {
    let params = vec![
        ("method", "auth.getSession".to_string()),
        ("api_key", key.to_string()),
        ("token", token.to_string()),
    ];
    let body = lastfm_call(endpoints, params, secret).await.map_err(|e| e.to_string())?;
    match (body["session"]["name"].as_str(), body["session"]["key"].as_str()) {
        (Some(name), Some(session)) => Ok((name.to_string(), session.to_string())),
        _ => Err("Last.fm no devolvió la sesión".into()),
    }
}

async fn lastfm_send(endpoints: &Endpoints, accounts: &Accounts, listen: &Listen, playing_now: bool) -> Result<(), Failure> {
    let (Some(key), Some(secret), Some(session)) =
        (&accounts.lastfm_key, &accounts.lastfm_secret, &accounts.lastfm_session)
    else {
        return Err(Failure::Rejected("Last.fm sin conectar".into()));
    };
    let method = if playing_now { "track.updateNowPlaying" } else { "track.scrobble" };
    let mut params = vec![
        ("method", method.to_string()),
        ("api_key", key.clone()),
        ("sk", session.clone()),
        ("artist", listen.artist.clone()),
        ("track", listen.title.clone()),
        ("duration", listen.duration_secs.to_string()),
    ];
    if let Some(album) = &listen.album {
        params.push(("album", album.clone()));
    }
    if !playing_now {
        params.push(("timestamp", listen.listened_at.to_string()));
    }
    lastfm_call(endpoints, params, secret).await.map(|_| ())
}

// ── Envío ──

/// Avisa qué está sonando (no se guarda: si no sale, no importa).
pub async fn now_playing(endpoints: &Endpoints, dir: &Path, listen: &Listen) {
    let accounts = load_accounts(dir);
    let endpoints = &endpoints.for_accounts(&accounts);
    if let Some(token) = &accounts.listenbrainz_token {
        if let Err(e) = listenbrainz_send(endpoints, token, listen, true).await {
            log::info!("No se pudo avisar a ListenBrainz: {e}");
        }
    }
    if accounts.lastfm_session.is_some() {
        if let Err(e) = lastfm_send(endpoints, &accounts, listen, true).await {
            log::info!("No se pudo avisar a Last.fm: {e}");
        }
    }
}

/// Anota una canción escuchada en los servicios conectados, junto con lo que hubiera pendiente.
pub async fn scrobble(endpoints: &Endpoints, dir: &Path, listen: Listen) {
    let accounts = load_accounts(dir);
    let mut services = Vec::new();
    if accounts.listenbrainz_token.is_some() {
        services.push(Service::ListenBrainz);
    }
    if accounts.lastfm_session.is_some() {
        services.push(Service::LastFm);
    }
    if services.is_empty() {
        return;
    }
    edit_queue(dir, |queue| {
        queue.extend(services.iter().map(|service| Pending { service: *service, listen: listen.clone() }))
    });
    flush(endpoints, dir).await;
}

async fn flush(endpoints: &Endpoints, dir: &Path) {
    let _one_at_a_time = FLUSHING.lock().await;
    let accounts = load_accounts(dir);
    let endpoints = &endpoints.for_accounts(&accounts);
    // Servicios que ya fallaron en esta vuelta: no se insiste.
    let mut down: Vec<Service> = Vec::new();
    for item in load_queue(dir) {
        if down.contains(&item.service) {
            continue;
        }
        let result = match item.service {
            Service::ListenBrainz => match &accounts.listenbrainz_token {
                Some(token) => listenbrainz_send(endpoints, token, &item.listen, false).await,
                None => Err(Failure::Rejected("ListenBrainz sin conectar".into())),
            },
            Service::LastFm => lastfm_send(endpoints, &accounts, &item.listen, false).await,
        };
        match result {
            Err(Failure::Retry(e)) => {
                log::info!("Queda pendiente de anotar ({:?}): {e}", item.service);
                down.push(item.service);
                continue;
            }
            Err(Failure::Rejected(e)) => log::warn!("No se anotó '{}': {e}", item.listen.title),
            Ok(()) => {}
        }
        edit_queue(dir, |queue| {
            if let Some(at) = queue.iter().position(|p| p.service == item.service && p.listen == item.listen) {
                queue.remove(at);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn la_direccion_del_servidor_propio_se_deja_en_su_forma_base() {
        assert_eq!(normalize_server("  ").unwrap(), None);
        assert_eq!(normalize_server("https://lb.ejemplo.org/").unwrap().as_deref(), Some("https://lb.ejemplo.org"));
        assert_eq!(
            normalize_server("http://localhost:42010/apis/listenbrainz/1/submit-listens").unwrap().as_deref(),
            Some("http://localhost:42010/apis/listenbrainz")
        );
        assert_eq!(normalize_server("HTTPS://x.org/api/1/").unwrap().as_deref(), Some("HTTPS://x.org/api"));
        assert!(normalize_server("ftp://x.org").is_err());
        assert!(normalize_server("lb.ejemplo.org").is_err());
        assert!(normalize_server("https://").is_err());
        assert!(normalize_server("https://a b.org").is_err());
    }

    #[test]
    fn una_cuenta_con_servidor_propio_manda_ahi_las_escuchas() {
        let accounts = Accounts { listenbrainz_server: Some("http://propio.local".into()), ..Default::default() };
        let base = Endpoints { listenbrainz: "http://oficial".into(), lastfm: "http://fm".into() };
        let used = base.for_accounts(&accounts);
        assert_eq!(used.listenbrainz, "http://propio.local");
        assert_eq!(used.lastfm, "http://fm");
        assert_eq!(base.for_accounts(&Accounts::default()).listenbrainz, "http://oficial");
    }

    /// Servidor falso: contesta `replies` en orden y guarda lo que le llegó.
    fn fake_server(replies: Vec<(u16, &'static str)>) -> (String, std::sync::mpsc::Receiver<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for (status, body) in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                let mut buffer = [0u8; 4096];
                loop {
                    let n = stream.read(&mut buffer).unwrap();
                    request.extend_from_slice(&buffer[..n]);
                    let text = String::from_utf8_lossy(&request);
                    let Some(end) = text.find("\r\n\r\n") else { continue };
                    let length = text[..end]
                        .lines()
                        .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap()))
                        .unwrap_or(0);
                    if n == 0 || request.len() >= end + 4 + length {
                        break;
                    }
                }
                tx.send(String::from_utf8_lossy(&request).into_owned()).unwrap();
                write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        (address, rx)
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sonora-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn song() -> Listen {
        Listen { artist: "Artista".into(), title: "Canción".into(), album: None, duration_secs: 200, listened_at: 1_700_000_000 }
    }

    #[test]
    fn el_archivo_de_claves_de_la_app_esta_bien_escrito() {
        // Una coma de más al pegar las claves las apagaría en silencio.
        serde_json::from_str::<AppKeys>(APP_KEYS).expect("sharing-keys.json no es JSON válido");
    }

    #[test]
    fn la_clave_de_la_app_manda_y_vacia_no_cuenta() {
        let mine = AppKeys { discord_app_id: " 111 ".into(), lastfm_api_key: "k".into(), ..Default::default() };
        assert_eq!(mine.lastfm(), None); // falta el secreto
        let mut accounts = Accounts { discord_app_id: Some("222".into()), ..Default::default() };
        assert_eq!(accounts.discord_id(&mine), None);
        accounts.discord_enabled = true;
        assert_eq!(accounts.discord_id(&mine).as_deref(), Some("111"));
        assert_eq!(accounts.discord_id(&AppKeys::default()).as_deref(), Some("222"));
    }

    #[test]
    fn firma_como_la_pide_lastfm() {
        let params = vec![("method", "auth.getSession".to_string()), ("api_key", "K".to_string()), ("token", "T".to_string())];
        // md5("api_keyKmethodauth.getSessiontokenTS")
        assert_eq!(lastfm_signature(&params, "S"), format!("{:x}", md5::compute(b"api_keyKmethodauth.getSessiontokenTS")));
    }

    #[test]
    fn sin_cuentas_no_se_guarda_ni_se_envia_nada() {
        let dir = temp_dir("sin-cuentas");
        tauri::async_runtime::block_on(scrobble(&Endpoints::default(), &dir, song()));
        assert!(!queue_path(&dir).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn lo_que_no_sale_queda_pendiente_y_sale_despues() {
        let dir = temp_dir("pendientes");
        save_accounts(&dir, &Accounts { listenbrainz_token: Some("abc".into()), ..Default::default() }).unwrap();

        let (down, _) = fake_server(vec![(503, "{}")]);
        let endpoints = Endpoints { listenbrainz: down, lastfm: String::new() };
        tauri::async_runtime::block_on(scrobble(&endpoints, &dir, song()));
        assert_eq!(load_queue(&dir).len(), 1);

        let (up, requests) = fake_server(vec![(200, r#"{"status":"ok"}"#), (200, r#"{"status":"ok"}"#)]);
        let endpoints = Endpoints { listenbrainz: up, lastfm: String::new() };
        let second = Listen { title: "Otra".into(), ..song() };
        tauri::async_runtime::block_on(scrobble(&endpoints, &dir, second));
        assert!(load_queue(&dir).is_empty());
        let first = requests.recv().unwrap();
        assert!(first.starts_with("POST /1/submit-listens"));
        assert!(first.to_ascii_lowercase().contains("authorization: token abc"));
        assert!(first.contains("\"listen_type\":\"single\"") && first.contains("Canción"));
        assert!(requests.recv().unwrap().contains("Otra"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn conecta_con_lastfm_en_dos_pasos_y_anota() {
        let dir = temp_dir("lastfm");
        let (address, requests) = fake_server(vec![
            (200, r#"{"token":"tok en"}"#),
            (200, r#"{"session":{"name":"oyente","key":"sesion"}}"#),
            (200, r#"{"scrobbles":{}}"#),
        ]);
        let endpoints = Endpoints { listenbrainz: String::new(), lastfm: address };
        tauri::async_runtime::block_on(async {
            let (token, page) = lastfm_request(&endpoints, "K", "S").await.unwrap();
            assert_eq!(page, "https://www.last.fm/api/auth/?api_key=K&token=tok%20en");
            let (user, session) = lastfm_session(&endpoints, "K", "S", &token).await.unwrap();
            assert_eq!(user, "oyente");
            let accounts = Accounts {
                lastfm_key: Some("K".into()),
                lastfm_secret: Some("S".into()),
                lastfm_session: Some(session),
                ..Default::default()
            };
            save_accounts(&dir, &accounts).unwrap();
            scrobble(&endpoints, &dir, song()).await;
        });
        let sent: Vec<String> = requests.try_iter().collect();
        assert_eq!(sent.len(), 3);
        assert!(sent[2].contains("method=track.scrobble") && sent[2].contains("sk=sesion") && sent[2].contains("api_sig="));
        assert!(load_queue(&dir).is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }
}
