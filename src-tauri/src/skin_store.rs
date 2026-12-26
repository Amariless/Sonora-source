//! Explorador de skins: busca las de Winamp en la colección `winampskins` de archive.org y las de Windows Media
//! Player en el catálogo de Sonora, y descarga de a una. Solo habla con los servidores de `allowed`, por HTTPS y
//! comprobándolo también en cada redirección. Sonora no aloja ni incluye ninguna skin. Nada de aquí se conecta
//! hasta que se abre el explorador.

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};
use tauri::{Emitter, State};

use crate::commands::AppState;

const CATALOG_BASE: &str = "https://raw.githubusercontent.com/Amariless/Sonora/main/skins/";
/// Carpeta local con `catalogo.json` y `preview/`, en vez del catálogo publicado (para pruebas).
const CATALOG_ENV: &str = "SONORA_SKIN_CATALOG";
const PAGE_SIZE: u32 = 48;
const THUMBS_LIMIT: u64 = 40 * 1024 * 1024;
const MB: u64 = 1024 * 1024;
const PATH_SEGMENT: &AsciiSet = &NON_ALPHANUMERIC.remove(b'.').remove(b'-').remove(b'_');

// Los errores llegan a la interfaz como estas claves, que ella traduce.
const OFFLINE: &str = "offline";
const UNAVAILABLE: &str = "unavailable";
const DAMAGED: &str = "damaged";
const TOO_BIG: &str = "too-big";
/// La ficha es un paquete o una captura: no hay un .wsz o .wal que descargar.
const NO_FILE: &str = "no-file";

fn allowed(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.host_str().is_some_and(|h| h == "archive.org" || h.ends_with(".archive.org") || h == "raw.githubusercontent.com")
}

async fn get(url: &str, query: &[(&str, String)]) -> Result<reqwest::Response, String> {
    let url = reqwest::Url::parse(url).map_err(|_| UNAVAILABLE)?;
    if !allowed(&url) {
        return Err(UNAVAILABLE.into());
    }
    let client = reqwest::Client::builder()
        .user_agent(concat!("Sonora/", env!("CARGO_PKG_VERSION")))
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > 5 || !allowed(attempt.url()) {
                attempt.error("redirección fuera de la lista")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|_| UNAVAILABLE)?;
    let response = client.get(url).query(query).send().await.map_err(|e| {
        log::warn!("Explorador de skins: {e}");
        if e.is_redirect() { UNAVAILABLE } else { OFFLINE }
    })?;
    if !response.status().is_success() {
        log::warn!("Explorador de skins: respuesta {}", response.status());
        return Err(UNAVAILABLE.into());
    }
    Ok(response)
}

/// El cuerpo entero, sin pasar de `cap`. `progress` recibe (recibido, total anunciado o 0).
async fn body(mut response: reqwest::Response, cap: u64, mut progress: impl FnMut(u64, u64)) -> Result<Vec<u8>, String> {
    let total = response.content_length().unwrap_or(0);
    if total > cap {
        return Err(TOO_BIG.into());
    }
    let mut out = Vec::with_capacity(total as usize);
    loop {
        // Una descarga cortada acaba aquí: faltan bytes de los anunciados.
        let Some(chunk) = response.chunk().await.map_err(|_| OFFLINE)? else { return Ok(out) };
        if (out.len() + chunk.len()) as u64 > cap {
            return Err(TOO_BIG.into());
        }
        out.extend_from_slice(&chunk);
        progress(out.len() as u64, total);
    }
}

fn store_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("skin-store")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 160 && !id.starts_with('.') && id.chars().all(|c| c.is_ascii_alphanumeric() || "._-()[]".contains(c))
}

// ---- Winamp (archive.org) ----

/// La consulta de archive.org. De lo escrito solo quedan palabras entre comillas: no puede añadir operadores.
fn winamp_query(text: &str) -> String {
    let words: Vec<String> = text
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(8)
        .map(|w| format!("\"{w}\""))
        .collect();
    match words.is_empty() {
        true => "collection:winampskins".into(),
        false => format!("collection:winampskins AND ({})", words.join(" AND ")),
    }
}

/// Palabras de un título, separando también `PlayboyGirl` y `girl_2`.
fn words(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![String::new()];
    let mut lower = false;
    for c in text.chars() {
        if !c.is_alphanumeric() || (lower && c.is_uppercase()) {
            out.push(String::new());
        }
        lower = c.is_lowercase();
        if c.is_alphanumeric() {
            out.last_mut().expect("nunca vacío").extend(c.to_lowercase());
        }
    }
    out.retain(|w| !w.is_empty());
    out
}

/// Filtro de skins para adultos por título y etiquetas. Es incompleto: la colección no las marca.
fn adult(text: &str) -> bool {
    const ANYWHERE: [&str; 8] = ["porn", "hentai", "xxx", "nude", "naked", "boobs", "topless", "erotic"];
    const WORDS: [&str; 16] = ["sex", "sexy", "sexo", "tits", "ecchi", "lingerie", "playboy", "penthouse", "pussy", "fuck", "stripper", "nsfw", "adult", "babes", "thong", "desnuda"];
    let lower = text.to_lowercase();
    ANYWHERE.iter().any(|w| lower.contains(w)) || words(text).iter().any(|w| WORDS.contains(&w.as_str()))
}

fn clean_title(title: &str) -> String {
    let mut t = title.strip_prefix("Winamp Skin: ").unwrap_or(title).trim();
    let lower = t.to_ascii_lowercase();
    if [".wsz", ".wal", ".zip"].iter().any(|ext| lower.ends_with(ext)) {
        t = &t[..t.len() - 4];
    }
    t.replace('_', " ").trim().chars().take(80).collect()
}

/// Un campo de archive.org puede venir como texto o como lista.
fn joined(value: Option<&serde_json::Value>) -> String {
    match value {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Array(list)) => list.iter().filter_map(|v| v.as_str()).collect::<Vec<_>>().join(" "),
        _ => String::new(),
    }
}

#[derive(Serialize)]
pub struct WinampItem {
    id: String,
    name: String,
    downloads: u64,
}

#[derive(Serialize)]
pub struct WinampPage {
    items: Vec<WinampItem>,
    total: u64,
    /// Si quedan páginas por pedir.
    more: bool,
}

fn parse_search(response: &serde_json::Value, page: u32, hide_adult: bool) -> Option<WinampPage> {
    let found = response.get("response")?;
    let total = found.get("numFound")?.as_u64()?;
    let docs = found.get("docs")?.as_array()?;
    let items = docs
        .iter()
        .filter_map(|d| {
            let id = d.get("identifier")?.as_str().filter(|id| valid_id(id))?.to_string();
            let title = joined(d.get("title"));
            if hide_adult && adult(&format!("{title} {id} {}", joined(d.get("subject")))) {
                return None;
            }
            let name = clean_title(&title);
            Some(WinampItem { name: if name.is_empty() { id.clone() } else { name }, id, downloads: d.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0) })
        })
        .collect();
    Some(WinampPage { items, total, more: !docs.is_empty() && u64::from(page) * u64::from(PAGE_SIZE) < total })
}

#[tauri::command]
pub async fn skin_store_search(query: String, sort: String, page: u32, hide_adult: bool) -> Result<WinampPage, String> {
    let page = page.clamp(1, 200);
    let order = if sort == "name" { "titleSorter asc" } else { "downloads desc" };
    let params = [
        ("q", winamp_query(&query)),
        ("fl[]", "identifier".to_string()),
        ("fl[]", "title".to_string()),
        ("fl[]", "subject".to_string()),
        ("fl[]", "downloads".to_string()),
        ("sort[]", order.to_string()),
        ("rows", PAGE_SIZE.to_string()),
        ("page", page.to_string()),
        ("output", "json".to_string()),
    ];
    let bytes = body(get("https://archive.org/advancedsearch.php", &params).await?, 4 * MB, |_, _| {}).await?;
    let json = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
    parse_search(&json, page, hide_adult).ok_or_else(|| UNAVAILABLE.into())
}

/// El archivo de skin de una ficha: (nombre, sha1, bytes).
fn skin_file(metadata: &serde_json::Value) -> Option<(String, String, u64)> {
    let files = metadata.get("files")?.as_array()?;
    ["wsz", "wal"].iter().find_map(|ext| {
        files.iter().find_map(|f| {
            let name = f.get("name")?.as_str()?;
            let matches = !name.contains('/') && name.to_ascii_lowercase().ends_with(&format!(".{ext}"));
            if !matches {
                return None;
            }
            let sha = f.get("sha1")?.as_str()?.to_string();
            let size = f.get("size")?.as_str()?.parse().ok()?;
            Some((name.to_string(), sha, size))
        })
    })
}

// ---- Windows Media Player (catálogo) ----

#[derive(Serialize, Deserialize, Clone)]
pub struct WmpItem {
    name: String,
    url: String,
    sha1: String,
    size: u64,
    /// Sin imagen en el catálogo llega como `null`.
    preview: Option<String>,
    #[serde(default)]
    works: bool,
}

#[derive(Deserialize)]
struct Catalog {
    skins: Vec<WmpItem>,
}

#[derive(Serialize)]
pub struct WmpList {
    items: Vec<WmpItem>,
    /// No se pudo renovar: es la copia guardada de antes.
    stale: bool,
}

fn valid_preview(path: &str) -> bool {
    path.strip_prefix("preview/").is_some_and(valid_id)
}

/// Solo lo que se puede ofrecer: que funcione y venga de archive.org con su huella.
fn parse_catalog(bytes: &[u8]) -> Option<Vec<WmpItem>> {
    let catalog: Catalog = serde_json::from_slice(bytes).ok()?;
    Some(
        catalog
            .skins
            .into_iter()
            .filter(|s| {
                s.works
                    && s.sha1.len() == 40
                    && s.sha1.chars().all(|c| c.is_ascii_hexdigit())
                    && s.size <= 80 * MB
                    && s.preview.as_deref().is_none_or(valid_preview)
                    && reqwest::Url::parse(&s.url).is_ok_and(|u| allowed(&u) && u.host_str() != Some("raw.githubusercontent.com"))
            })
            .collect(),
    )
}

async fn catalog(data_dir: &Path) -> Result<WmpList, String> {
    let list = |items, stale| WmpList { items, stale };
    if let Some(dir) = std::env::var_os(CATALOG_ENV) {
        let bytes = std::fs::read(Path::new(&dir).join("catalogo.json")).map_err(|_| UNAVAILABLE)?;
        return parse_catalog(&bytes).map(|items| list(items, false)).ok_or_else(|| UNAVAILABLE.into());
    }
    let cached = store_dir(data_dir).join("catalogo.json");
    let age = cached.metadata().and_then(|m| m.modified()).ok().and_then(|t| SystemTime::now().duration_since(t).ok());
    let saved = || std::fs::read(&cached).ok().and_then(|b| parse_catalog(&b));
    if age.is_some_and(|a| a < Duration::from_secs(24 * 3600)) {
        if let Some(items) = saved() {
            return Ok(list(items, false));
        }
    }
    let fresh = async {
        let bytes = body(get(&format!("{CATALOG_BASE}catalogo.json"), &[]).await?, 4 * MB, |_, _| {}).await?;
        let items = parse_catalog(&bytes).ok_or(UNAVAILABLE)?;
        let _ = std::fs::create_dir_all(store_dir(data_dir)).and_then(|()| std::fs::write(&cached, &bytes));
        Ok::<_, String>(items)
    }
    .await;
    match fresh {
        Ok(items) => Ok(list(items, false)),
        Err(e) => saved().map(|items| list(items, true)).ok_or(e),
    }
}

#[tauri::command]
pub async fn skin_store_wmp(state: State<'_, AppState>) -> Result<WmpList, String> {
    let data_dir = state.data_dir.clone();
    catalog(&data_dir).await
}

// ---- Miniaturas ----

fn is_image(bytes: &[u8]) -> bool {
    [&b"\xff\xd8\xff"[..], b"\x89PNG", b"GIF8", b"RIFF"].iter().any(|magic| bytes.starts_with(magic))
}

/// Borra las miniaturas más viejas hasta volver a caber en `limit`.
fn prune(dir: &Path, limit: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(SystemTime, u64, PathBuf)> = entries
        .filter_map(|e| {
            let e = e.ok()?;
            let m = e.metadata().ok()?;
            Some((m.modified().ok()?, m.len(), e.path()))
        })
        .collect();
    files.sort();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    for (_, size, path) in files {
        if total <= limit {
            break;
        }
        if std::fs::remove_file(path).is_ok() {
            total -= size;
        }
    }
}

/// Al abrir el explorador: recorta la caché y borra descargas que quedaran a medias.
#[tauri::command(async)]
pub fn skin_store_open(state: State<'_, AppState>) {
    let dir = store_dir(&state.data_dir);
    prune(&dir.join("thumbs"), THUMBS_LIMIT);
    let _ = std::fs::remove_dir_all(dir.join("tmp"));
}

/// Ruta local de una miniatura; la descarga la primera vez. `id` es la ficha (Winamp) o `preview` (WMP).
#[tauri::command]
pub async fn skin_store_thumb(state: State<'_, AppState>, kind: String, id: String) -> Result<String, String> {
    let (name, url, local) = match kind.as_str() {
        "winamp" if valid_id(&id) => (format!("w-{id}"), format!("https://archive.org/services/img/{id}"), None),
        "wmp" if valid_preview(&id) => (
            format!("m-{}", &id["preview/".len()..]),
            format!("{CATALOG_BASE}{id}"),
            std::env::var_os(CATALOG_ENV).map(|dir| Path::new(&dir).join(&id)),
        ),
        _ => return Err(UNAVAILABLE.into()),
    };
    let dir = store_dir(&state.data_dir).join("thumbs");
    let path = dir.join(name);
    if !path.is_file() {
        let bytes = match local {
            Some(file) => std::fs::read(file).map_err(|_| UNAVAILABLE)?,
            None => body(get(&url, &[]).await?, 2 * MB, |_, _| {}).await?,
        };
        if !is_image(&bytes) {
            return Err(UNAVAILABLE.into());
        }
        std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&path, bytes)).map_err(|_| UNAVAILABLE)?;
    }
    Ok(path.to_string_lossy().into_owned())
}

// ---- Descarga de una skin ----

/// Nombre de archivo sin rutas ni caracteres que Windows no admite.
fn file_name(text: &str) -> String {
    let clean: String = text.chars().filter(|c| !c.is_control() && !"/\\:*?\"<>|".contains(*c)).take(90).collect();
    let clean = clean.trim().trim_start_matches('.').trim();
    if clean.is_empty() { "skin".into() } else { clean.into() }
}

#[derive(Serialize, Clone)]
struct Progress {
    key: String,
    received: u64,
    total: u64,
}

/// Descarga una skin a un archivo temporal, comprueba su huella y devuelve la ruta, para importarla como
/// cualquier archivo. `id` es la ficha de archive.org (Winamp) o el `sha1` del catálogo (WMP).
#[tauri::command]
pub async fn skin_store_download(app: tauri::AppHandle, state: State<'_, AppState>, kind: String, id: String) -> Result<String, String> {
    let data_dir = state.data_dir.clone();
    let (name, url, sha, cap) = match kind.as_str() {
        "winamp" if valid_id(&id) => {
            let bytes = body(get(&format!("https://archive.org/metadata/{id}"), &[]).await?, 4 * MB, |_, _| {}).await?;
            let metadata = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
            let (file, sha, size) = skin_file(&metadata).ok_or(NO_FILE)?;
            let cap = if file.to_ascii_lowercase().ends_with(".wal") { 40 * MB } else { 20 * MB };
            if size > cap {
                return Err(TOO_BIG.into());
            }
            let url = format!("https://archive.org/download/{id}/{}", utf8_percent_encode(&file, PATH_SEGMENT));
            (file_name(&file), url, sha, cap)
        }
        "wmp" => {
            let item = catalog(&data_dir).await?.items.into_iter().find(|s| s.sha1 == id).ok_or(UNAVAILABLE)?;
            (format!("{}.wmz", file_name(&item.name)), item.url, item.sha1, 80 * MB)
        }
        _ => return Err(UNAVAILABLE.into()),
    };
    let key = format!("{kind}:{id}");
    let mut last = Instant::now();
    let bytes = body(get(&url, &[]).await?, cap, |received, total| {
        if last.elapsed() >= Duration::from_millis(100) {
            last = Instant::now();
            let _ = app.emit("skin-store-progress", Progress { key: key.clone(), received, total });
        }
    })
    .await?;
    save_verified(&store_dir(&data_dir).join("tmp"), &name, &bytes, &sha)
}

fn save_verified(dir: &Path, name: &str, bytes: &[u8], sha: &str) -> Result<String, String> {
    let found: String = Sha1::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    if !found.eq_ignore_ascii_case(sha) {
        return Err(DAMAGED.into());
    }
    let path = dir.join(name);
    std::fs::create_dir_all(dir).and_then(|()| std::fs::write(&path, bytes)).map_err(|_| UNAVAILABLE)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Borra la descarga temporal una vez importada.
#[tauri::command(async)]
pub fn skin_store_discard(state: State<'_, AppState>, path: String) {
    let path = PathBuf::from(path);
    if path.parent() == Some(store_dir(&state.data_dir).join("tmp").as_path()) {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn solo_https_y_los_servidores_de_la_lista() {
        let ok = |u: &str| allowed(&reqwest::Url::parse(u).unwrap());
        assert!(ok("https://archive.org/x") && ok("https://ia800.us.archive.org/x") && ok("https://raw.githubusercontent.com/x"));
        for bad in ["http://archive.org/x", "https://archive.org.evil.com/x", "https://evilarchive.org/x", "https://archive.org@evil.com/x", "https://archive.org:8443/x", "https://github.com/x", "https://127.0.0.1/x"] {
            assert!(!ok(bad), "{bad}");
        }
    }

    #[test]
    fn lo_escrito_en_el_buscador_no_añade_operadores() {
        assert_eq!(winamp_query(""), "collection:winampskins");
        assert_eq!(winamp_query("Garfield) OR collection:(x"), "collection:winampskins AND (\"garfield\" AND \"or\" AND \"collection\" AND \"x\")");
    }

    #[test]
    fn filtro_de_adultos_por_palabras() {
        for title in ["Sexy_Amp", "PlayboyGirl", "nudegirl", "Hentai 2", "SEX amp"] {
            assert!(adult(title), "{title}");
        }
        for title in ["Essex Amp", "Sussex", "Garfield", "Adulthood", "Titanic"] {
            assert!(!adult(title), "{title}");
        }
    }

    #[test]
    fn resultados_de_archive_org() {
        let json = json!({"response": {"numFound": 100, "docs": [
            {"identifier": "winampskin_Pika_Amp", "title": "Winamp Skin: Pika_Amp.wsz", "downloads": 7},
            {"identifier": "winampskin_x", "title": "Winamp Skin: X", "subject": ["cosas", "porn"]},
            {"identifier": "../etc", "title": "mala"}
        ]}});
        let page = parse_search(&json, 1, true).unwrap();
        assert_eq!(page.items.len(), 1);
        assert_eq!((page.items[0].name.as_str(), page.items[0].downloads, page.more), ("Pika Amp", 7, true));
        assert_eq!(parse_search(&json, 3, false).unwrap().items.len(), 2);
        assert!(!parse_search(&json, 3, false).unwrap().more);
    }

    #[test]
    fn elige_el_archivo_de_la_skin() {
        let meta = json!({"files": [
            {"name": "shot.png", "sha1": "a", "size": "1"},
            {"name": "__ia_thumb.jpg", "sha1": "b", "size": "2"},
            {"name": "Pika_Amp.WSZ", "sha1": "c", "size": "160229"}
        ]});
        assert_eq!(skin_file(&meta), Some(("Pika_Amp.WSZ".into(), "c".into(), 160229)));
        assert_eq!(skin_file(&json!({"files": []})), None);
    }

    #[test]
    fn el_catalogo_solo_ofrece_lo_que_funciona_y_viene_de_archive_org() {
        let item = |name: &str, url: &str, preview: &str, works: bool| json!({"name": name, "url": url, "sha1": "0123456789012345678901234567890123456789", "size": 1, "preview": preview, "works": works});
        let bytes = json!({"version": 1, "skins": [
            item("bien", "https://archive.org/download/a/b.wmz", "preview/a.webp", true),
            json!({"name": "sin imagen", "url": "https://archive.org/download/a/d.wmz", "sha1": "0123456789012345678901234567890123456789", "size": 1, "preview": null, "works": false}),
            item("no funciona", "https://archive.org/download/a/c.wmz", "preview/a.webp", false),
            item("otro servidor", "https://example.com/c.wmz", "preview/a.webp", true),
            item("ruta rara", "https://archive.org/download/a/c.wmz", "preview/../../x", true),
        ]})
        .to_string();
        let items = parse_catalog(bytes.as_bytes()).unwrap();
        assert_eq!(items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), ["bien"]);
    }

    #[test]
    fn una_descarga_que_no_coincide_no_se_guarda() {
        let dir = std::env::temp_dir().join(format!("sonora-skins-{}", std::process::id()));
        assert_eq!(save_verified(&dir, "a.wsz", b"abc", &"0".repeat(40)), Err(DAMAGED.to_string()));
        assert!(!dir.join("a.wsz").exists());
        assert!(save_verified(&dir, "a.wsz", b"abc", "A9993E364706816ABA3E25717850C26C9CD0D89D").is_ok());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nombres_de_archivo_sin_rutas() {
        assert_eq!(file_name("../../a/b:c.wsz"), "abc.wsz");
        assert_eq!(file_name("..."), "skin");
    }
}
