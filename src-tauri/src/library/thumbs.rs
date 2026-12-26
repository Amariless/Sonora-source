//! Miniaturas de portadas para listas y cuadrículas.
//!
//! Las portadas que se extraen de los archivos de audio llegan en su tamaño
//! original (en esta biblioteca, 360 KB en promedio y hasta 31 MB por
//! imagen): "Ver por álbum/artista" y la vista en cuadrícula cargaban y
//! decodificaban ESAS imágenes enteras para dibujar cuadraditos de 44-170 px,
//! y eso era lo que hacía sentir lenta la carga. Acá se sirven achicadas.
//!
//! Funciona como un esquema de URL propio (`sonora-thumb://`): el navegador
//! pide la imagen solo cuando entra en pantalla (`loading="lazy"`), la
//! miniatura se genera la primera vez (en un par de hilos aparte, nunca en el
//! hilo de la interfaz) y queda guardada en disco; de ahí en más es leer un
//! archivito de unos pocos KB. Si algo falla al achicarla se sirve la imagen
//! original tal cual, así que en el peor caso queda igual que antes.

use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use tauri::http::{header, Request, Response};
use tauri::UriSchemeResponder;

const DEFAULT_SIZE: u32 = 160;
const MIN_SIZE: u32 = 32;
const MAX_SIZE: u32 = 1024;
const WORKERS: usize = 3;

struct Job {
    covers_dir: PathBuf,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
}

static QUEUE: OnceLock<mpsc::Sender<Job>> = OnceLock::new();

fn queue() -> &'static mpsc::Sender<Job> {
    QUEUE.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<Job>();
        let rx = Arc::new(Mutex::new(rx));
        for i in 0..WORKERS {
            let rx = rx.clone();
            let _ = std::thread::Builder::new()
                .name(format!("sonora-thumbs-{i}"))
                .spawn(move || loop {
                    // El lock se suelta apenas se recibe el trabajo, así los
                    // otros hilos pueden seguir tomando pedidos en paralelo.
                    let job = match rx.lock().ok().and_then(|g| g.recv().ok()) {
                        Some(job) => job,
                        None => return,
                    };
                    let response = match build(&job.covers_dir, &job.request) {
                        Some((bytes, mime)) => Response::builder()
                            .status(200)
                            .header(header::CONTENT_TYPE, mime)
                            .header(header::CACHE_CONTROL, "public, max-age=31536000")
                            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .body(bytes),
                        None => Response::builder().status(404).body(Vec::new()),
                    };
                    if let Ok(response) = response {
                        job.responder.respond(response);
                    }
                });
        }
        tx
    })
}

/// Punto de entrada desde el handler del esquema de URL (ver `lib.rs`).
pub fn enqueue(covers_dir: PathBuf, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    // Si el canal ya no existe (cierre de la app) no hay a quién responder.
    let _ = queue().send(Job { covers_dir, request, responder });
}

fn query_param<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == key).then_some(v)
    })
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => "image/jpeg",
    }
}

fn build(covers_dir: &Path, request: &Request<Vec<u8>>) -> Option<(Vec<u8>, &'static str)> {
    let uri = request.uri();
    let encoded = uri.path().trim_start_matches('/');
    let decoded = percent_encoding::percent_decode_str(encoded).decode_utf8().ok()?;
    let source = PathBuf::from(decoded.as_ref());

    // Solo se sirven archivos de la carpeta de portadas de Sonora — este
    // esquema nunca debe poder leer cualquier otro archivo del disco.
    let source = source.canonicalize().ok()?;
    let root = covers_dir.canonicalize().ok()?;
    if !source.starts_with(&root) {
        return None;
    }

    let size = uri
        .query()
        .and_then(|q| query_param(q, "s"))
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(DEFAULT_SIZE)
        .clamp(MIN_SIZE, MAX_SIZE);

    let original_fallback = || std::fs::read(&source).ok().map(|b| (b, mime_for(&source)));

    let (thumbs_dir, thumb_path) = thumb_location(covers_dir, &source, size)?;

    if let Ok(bytes) = std::fs::read(&thumb_path) {
        return Some((bytes, "image/jpeg"));
    }

    let generated = generate(&source, size);

    match generated {
        Some(bytes) => {
            store(&thumbs_dir, &thumb_path, &bytes);
            Some((bytes, "image/jpeg"))
        }
        None => original_fallback(),
    }
}

/// Dónde vive (o viviría) la miniatura de `source` en un tamaño dado. La
/// clave incluye la fecha de modificación de la portada: si el archivo se
/// reemplaza (editar la canción), la miniatura vieja deja de usarse.
fn thumb_location(covers_dir: &Path, source: &Path, size: u32) -> Option<(PathBuf, PathBuf)> {
    let mtime_nanos = std::fs::metadata(source)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let thumbs_dir = covers_dir.parent()?.join("cover_thumbs");
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(source.to_string_lossy().as_bytes());
    hasher.update(mtime_nanos.to_le_bytes());
    let hash = format!("{:x}", hasher.finalize());
    let thumb_path = thumbs_dir.join(format!("{}_{size}.jpg", &hash[..32]));
    Some((thumbs_dir, thumb_path))
}

/// Achica la imagen a `size` y la devuelve como JPEG.
fn generate(source: &Path, size: u32) -> Option<Vec<u8>> {
    shrink(&decode(source)?, size)
}

fn decode(source: &Path) -> Option<image::DynamicImage> {
    image::ImageReader::open(source).ok()?.with_guessed_format().ok()?.decode().ok()
}

fn shrink(img: &image::DynamicImage, size: u32) -> Option<Vec<u8>> {
    let small = img.thumbnail(size, size).to_rgb8();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82).encode_image(&small).ok()?;
    Some(out)
}

/// Guarda la miniatura. Se escribe a un temporal y se renombra: un pedido
/// paralelo nunca llega a leer una miniatura a medio escribir.
fn store(thumbs_dir: &Path, thumb_path: &Path, bytes: &[u8]) {
    let _ = std::fs::create_dir_all(thumbs_dir);
    let tmp = thumb_path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    if std::fs::write(&tmp, bytes).is_ok() {
        let _ = std::fs::rename(&tmp, thumb_path);
    }
}

/// Una sola vez: las cachés de versiones anteriores tienen una copia de la portada por canción. Las que son
/// idénticas pasan a ser el mismo archivo (enlace duro), así se recupera el disco sin cambiar ninguna ruta.
fn share_identical_covers(dir: &Path) {
    use sha2::{Digest, Sha256};
    let marker = dir.join(".compartidas");
    if marker.exists() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut first: std::collections::HashMap<[u8; 32], PathBuf> = std::collections::HashMap::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(data) = std::fs::read(&path) else { continue };
        let hash: [u8; 32] = Sha256::digest(&data).into();
        match first.get(&hash) {
            Some(original) => {
                // Primero el enlace con otro nombre y después se renombra: si algo falla, la portada sigue ahí.
                let tmp = path.with_extension("tmp");
                if std::fs::hard_link(original, &tmp).is_ok() && std::fs::rename(&tmp, &path).is_err() {
                    let _ = std::fs::remove_file(&tmp);
                }
            }
            None => {
                first.insert(hash, path);
            }
        }
    }
    let _ = std::fs::write(marker, "");
}

/// Genera en segundo plano, con calma, las miniaturas que todavía no existen
/// (de a una, con pausas): así abrir "Ver por" o la cuadrícula por primera
/// vez no obliga a achicar cientos de portadas enormes de golpe.
pub fn prewarm(covers_dir: PathBuf, sizes: &'static [u32]) {
    let _ = std::thread::Builder::new().name("sonora-thumbs-prewarm".into()).spawn(move || {
        // La app primero arranca tranquila; esto es trabajo de fondo.
        std::thread::sleep(std::time::Duration::from_secs(15));
        let Ok(root) = covers_dir.canonicalize() else { return };
        share_identical_covers(&root);
        let Ok(entries) = std::fs::read_dir(&root) else { return };
        for entry in entries.flatten() {
            let Ok(source) = entry.path().canonicalize() else { continue };
            // La portada se decodifica una sola vez para todos los tamaños (decodificar es lo caro).
            let mut img = None;
            for &size in sizes {
                let Some((thumbs_dir, thumb_path)) = thumb_location(&covers_dir, &source, size) else { continue };
                if thumb_path.exists() {
                    continue;
                }
                if img.is_none() {
                    img = decode(&source);
                }
                if let Some(bytes) = img.as_ref().and_then(|img| shrink(img, size)) {
                    store(&thumbs_dir, &thumb_path, &bytes);
                }
                std::thread::sleep(std::time::Duration::from_millis(40));
            }
        }
    });
}
