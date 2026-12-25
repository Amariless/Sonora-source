//! Instalar un tema vivo desde una carpeta o un `.zip`. Solo se copian la ficha (`theme.json`) y archivos de
//! imagen, cursor y sonido, todos sueltos: un tema no puede traer código ni escribir fuera de su carpeta.

use std::fs;
use std::io::Read;
use std::path::Path;

const ALLOWED: [&str; 10] = ["json", "png", "jpg", "jpeg", "webp", "cur", "ogg", "wav", "mp3", "flac"];
const MAX_MANIFEST: u64 = 64 * 1024;
const MAX_FILE: u64 = 5 * 1024 * 1024;
const MAX_TOTAL: u64 = 20 * 1024 * 1024;
const MAX_FILES: usize = 40;
/// Prefijo del error cuando el tema ya está; detrás va su nombre.
const ALREADY_INSTALLED: &str = "ya-instalado:";
const NOT_A_THEME: &str = "No hay un theme.json: esto no es un tema de Sonora.";
const TOO_BIG: &str = "El tema es demasiado grande (máximo 5 MB por archivo y 20 MB en total).";

#[derive(serde::Serialize)]
pub struct Installed {
    pub dir: String,
    pub manifest: String,
}

type Files = Vec<(String, Vec<u8>)>;

fn wanted(name: &str) -> bool {
    !name.starts_with('.')
        && !name.contains(['/', '\\'])
        && Path::new(name)
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| ALLOWED.contains(&e.to_ascii_lowercase().as_str()))
}

fn take(files: &mut Files, total: &mut u64, name: &str, reader: impl Read) -> Result<(), String> {
    let mut data = Vec::new();
    reader.take(MAX_FILE + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
    *total += data.len() as u64;
    if data.len() as u64 > MAX_FILE || *total > MAX_TOTAL || files.len() >= MAX_FILES {
        return Err(TOO_BIG.into());
    }
    files.push((name.to_string(), data));
    Ok(())
}

fn read_folder(folder: &Path) -> Result<Files, String> {
    if !folder.join("theme.json").is_file() {
        return Err(NOT_A_THEME.into());
    }
    let (mut files, mut total) = (Files::new(), 0);
    for entry in fs::read_dir(folder).map_err(|e| e.to_string())?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        // `file_type` no sigue enlaces: un enlace a un archivo de fuera no entra.
        if !entry.file_type().is_ok_and(|t| t.is_file()) || !wanted(&name) {
            continue;
        }
        let file = fs::File::open(entry.path()).map_err(|e| e.to_string())?;
        take(&mut files, &mut total, &name, file)?;
    }
    Ok(files)
}

fn read_zip(path: &Path) -> Result<Files, String> {
    let bad = |e: zip::result::ZipError| format!("No se pudo leer el zip: {e}");
    let mut archive = zip::ZipArchive::new(fs::File::open(path).map_err(|e| e.to_string())?).map_err(bad)?;
    // La ficha puede estar en la raíz o dentro de una sola carpeta (como queda al comprimir una carpeta).
    let prefix = archive
        .file_names()
        .filter_map(Result::ok)
        .filter_map(|n| n.strip_suffix("theme.json").map(str::to_string))
        .filter(|p| p.is_empty() || (p.ends_with('/') && p.matches('/').count() == 1))
        .min_by_key(String::len)
        .ok_or(NOT_A_THEME)?;
    let (mut files, mut total) = (Files::new(), 0);
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(bad)?;
        let full = entry.name().map_err(bad)?.into_owned();
        let Some(name) = full.strip_prefix(&prefix) else { continue };
        if !entry.is_file() || !wanted(name) {
            continue;
        }
        take(&mut files, &mut total, name, entry)?;
    }
    Ok(files)
}

/// Copia el tema a `root/<id>` (si ya estaba, lo reemplaza) y devuelve la carpeta y la ficha.
pub fn install(source: &Path, root: &Path, replace: bool) -> Result<Installed, String> {
    let files = if source.is_dir() { read_folder(source)? } else { read_zip(source)? };
    let manifest = files.iter().find(|(n, _)| n == "theme.json").ok_or(NOT_A_THEME)?;
    if manifest.1.len() as u64 > MAX_MANIFEST {
        return Err("La ficha del tema (theme.json) es demasiado grande.".into());
    }
    let manifest = String::from_utf8(manifest.1.clone()).map_err(|_| "La ficha del tema no es texto válido.")?;
    let value: serde_json::Value = serde_json::from_str(&manifest).map_err(|e| format!("theme.json no es válido: {e}"))?;
    let id = value["id"]
        .as_str()
        .filter(|id| {
            (1..=41).contains(&id.len())
                && !id.starts_with('-')
                && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        })
        .ok_or("La ficha del tema necesita «id» (minúsculas, números y guiones) y «name».")?;
    let dir = root.join(id);
    if dir.exists() && !replace {
        // Sin tocar nada: la interfaz pregunta y vuelve a pedirlo con `replace`.
        return Err(format!("{ALREADY_INSTALLED}{}", value["name"].as_str().unwrap_or(id)));
    }
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    for (name, data) in &files {
        fs::write(dir.join(name), data).map_err(|e| e.to_string())?;
    }
    Ok(Installed { dir: dir.to_string_lossy().to_string(), manifest })
}

/// Borra un tema instalado; solo carpetas que cuelgan directamente de `root`.
pub fn remove(dir: &Path, root: &Path) -> Result<(), String> {
    let dir = dir.canonicalize().map_err(|e| e.to_string())?;
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    if dir.parent() != Some(root.as_path()) {
        return Err("Esa carpeta no es de un tema instalado.".into());
    }
    fs::remove_dir_all(dir).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("sonora-tema-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn zip_with(path: &Path, entries: &[(&str, &[u8])]) {
        let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
        for (name, data) in entries {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn una_carpeta_instala_solo_los_archivos_permitidos() {
        let base = temp("carpeta");
        let source = base.join("origen");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("theme.json"), r#"{"id":"mi-tema","name":"Mío"}"#).unwrap();
        fs::write(source.join("fondo.png"), b"png").unwrap();
        fs::write(source.join("script.js"), b"alert(1)").unwrap();
        let done = install(&source, &base.join("temas"), false).unwrap();
        let dir = Path::new(&done.dir);
        assert!(dir.join("fondo.png").is_file() && !dir.join("script.js").exists());
        assert!(install(&source, &base.join("temas"), false).is_err_and(|e| e == "ya-instalado:Mío"));
        assert!(dir.join("fondo.png").is_file());
        install(&source, &base.join("temas"), true).unwrap();
        remove(dir, &base.join("temas")).unwrap();
        assert!(!dir.exists());
        assert!(remove(&source, &base.join("temas")).is_err());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn un_zip_no_puede_escribir_fuera_de_su_carpeta() {
        let base = temp("zip");
        let file = base.join("t.zip");
        zip_with(&file, &[("tema/theme.json", br#"{"id":"zipeado","name":"Z"}"#), ("tema/../../fuera.png", b"x"), ("tema/ok.wav", b"x")]);
        let done = install(&file, &base.join("temas"), false).unwrap();
        assert!(Path::new(&done.dir).join("ok.wav").is_file());
        assert!(!base.join("fuera.png").exists() && !base.parent().unwrap().join("fuera.png").exists());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn se_rechaza_lo_que_no_es_un_tema() {
        let base = temp("malo");
        let file = base.join("t.zip");
        zip_with(&file, &[("fondo.png", b"x")]);
        assert!(install(&file, &base.join("temas"), false).is_err());
        zip_with(&file, &[("theme.json", br#"{"id":"../x","name":"Z"}"#)]);
        assert!(install(&file, &base.join("temas"), false).is_err());
        fs::remove_dir_all(base).unwrap();
    }
}
