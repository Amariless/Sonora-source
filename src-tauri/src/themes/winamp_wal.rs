//! Skins «modernas» de Winamp (.wal): un zip con `skin.xml`, dibujos y guiones Maki. Aquí solo se comprueban y
//! se guardan tal cual; quien las lee y las dibuja es webamp-modern, en la interfaz (src/wal).

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;

use uuid::Uuid;
use zip::ZipArchive;

use super::schema::{SkinAsset, Theme, ThemeSource};

const MAX_FILE: u64 = 20 * 1024 * 1024;
const MAX_UNPACKED: u64 = 100 * 1024 * 1024;
const MAX_ENTRIES: usize = 3000;
const FILE_NAME: &str = "skin.wal";

pub fn import(wal: &Path, extract_dir: &Path) -> anyhow::Result<Theme> {
    if std::fs::metadata(wal)?.len() > MAX_FILE {
        anyhow::bail!("La skin es demasiado grande.");
    }
    let mut archive = ZipArchive::new(std::fs::File::open(wal)?)?;
    if archive.len() > MAX_ENTRIES {
        anyhow::bail!("La skin trae demasiados archivos.");
    }
    let mut total = 0u64;
    let mut has_skin = false;
    for i in 0..archive.len() {
        let entry = archive.by_index(i)?;
        total = total.saturating_add(entry.size());
        // En la raíz o dentro de una sola carpeta (así vienen algunas).
        has_skin |= entry.name().is_ok_and(|n| n.split('/').count() <= 2 && n.rsplit('/').next().is_some_and(|f| f.eq_ignore_ascii_case("skin.xml")));
    }
    if total > MAX_UNPACKED {
        anyhow::bail!("La skin es demasiado grande.");
    }
    if !has_skin {
        anyhow::bail!("Ese archivo no es una skin .wal (no trae skin.xml).");
    }
    std::fs::create_dir_all(extract_dir)?;
    let target = extract_dir.join(FILE_NAME);
    std::fs::copy(wal, &target)?;

    let colors = super::builtin_themes().swap_remove(0).colors;
    Ok(Theme {
        id: Uuid::new_v4().to_string(),
        name: wal.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        author: None,
        source: ThemeSource::WinampWal,
        colors,
        font_display: None,
        font_body: None,
        corner_radius_px: 8,
        assets: vec![SkinAsset {
            control: "wal".into(),
            image_path: target.to_string_lossy().into_owned(),
            sprite_rect: None,
        }],
        extra: HashMap::new(),
    })
}

/// El archivo de una skin .wal ya importada. Solo lee dentro de la carpeta de temas.
pub fn read(path: &Path, themes_root: &Path) -> anyhow::Result<Vec<u8>> {
    let file = path.canonicalize()?;
    if !file.starts_with(themes_root.canonicalize()?) || file.file_name().is_none_or(|n| n != FILE_NAME) {
        anyhow::bail!("Ese archivo no es una skin importada.");
    }
    let mut bytes = Vec::new();
    std::fs::File::open(file)?.take(MAX_FILE).read_to_end(&mut bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn sources(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, out);
            } else if path.extension().is_some_and(|e| e == "ts" || e == "js") {
                out.push(path);
            }
        }
    }

    // La página de las skins .wal pinta textos de fuera (etiquetas de canciones, menús de la skin) y desde ella se
    // alcanza el resto de la app: nada de HTML armado con texto, y la CSP no se puede aflojar.
    #[test]
    fn la_pagina_de_skins_wal_no_interpreta_html_de_fuera() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let mut files = Vec::new();
        sources(&root.join("src/vendor/webamp-modern"), &mut files);
        sources(&root.join("src/wal"), &mut files);
        assert!(files.len() > 20);
        for file in files {
            for (n, line) in std::fs::read_to_string(&file).unwrap().lines().enumerate() {
                let code = line.trim_start();
                if code.starts_with("//") || code.starts_with('*') || code.starts_with("/*") {
                    continue;
                }
                for sink in ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "createContextualFragment"] {
                    assert!(!code.contains(sink), "{}:{} usa {sink}", file.display(), n + 1);
                }
            }
        }
        let page = std::fs::read_to_string(root.join("wal.html")).unwrap();
        for rule in ["default-src 'none'", "script-src 'self';", "base-uri 'none'", "form-action 'none'"] {
            assert!(page.contains(rule), "falta en la CSP de wal.html: {rule}");
        }
    }

    fn wal(dir: &Path, name: &str, entry: &str) -> std::path::PathBuf {
        let path = dir.join(name);
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        zip.start_file(entry, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(b"<WinampAbstractionLayer/>").unwrap();
        zip.finish().unwrap();
        path
    }

    #[test]
    fn importa_solo_skins_con_skin_xml_y_lee_solo_dentro_de_los_temas() {
        let tmp = std::env::temp_dir().join(format!("sonora-wal-{}", Uuid::new_v4()));
        let themes = tmp.join("themes");
        std::fs::create_dir_all(&themes).unwrap();
        assert!(import(&wal(&tmp, "mala.wal", "otra.xml"), &themes.join("mala")).is_err());
        let theme = import(&wal(&tmp, "Buena.wal", "Skin.xml"), &themes.join("Buena")).unwrap();
        assert_eq!(theme.name, "Buena");
        let stored = std::path::PathBuf::from(&theme.assets[0].image_path);
        assert!(!read(&stored, &themes).unwrap().is_empty());
        assert!(read(&tmp.join("Buena.wal"), &themes).is_err());
        std::fs::remove_dir_all(tmp).ok();
    }
}
