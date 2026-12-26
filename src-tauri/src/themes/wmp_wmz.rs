//! Skins de Windows Media Player (.wmz): un zip con un `.wms` (XML), dibujos y guiones. Aquí solo se comprueban y
//! se vuelven a empaquetar; las dibuja el motor de `src/wmz` dentro de un iframe aislado.
//!
//! El archivo viene de fuera, así que cada entrada se descomprime aquí con tope (la cabecera del zip puede mentir)
//! y ninguna imagen puede declararse enorme. Lo que llega a la interfaz es el zip rehecho con lo ya medido; los
//! sonidos se dejan aparte, en `sounds/`, para que los toque el mezclador de la app.

use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read, Write};
use std::path::Path;

use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

use super::schema::{SkinAsset, Theme, ThemeSource};

// Las skins comerciales traen animaciones enteras en cuadros sueltos (la de Alienware: 60 MB y 89 millones de
// píxeles); la página solo decodifica esos cuadros cuando los usa.
const MAX_FILE: u64 = 100 * 1024 * 1024;
const MAX_ENTRY: u64 = 16 * 1024 * 1024;
const MAX_UNPACKED: u64 = 150 * 1024 * 1024;
const MAX_ENTRIES: usize = 2000;
const MAX_SIDE: u32 = 4096;
const MAX_PIXELS: u64 = 150_000_000;
const FILE_NAME: &str = "skin.wmz";

/// Ancho y alto que declara una imagen, leídos de su cabecera. `None` si no es un formato que use una skin.
fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.starts_with(b"GIF8") {
        let side = |at: usize| Some(u16::from_le_bytes(bytes.get(at..at + 2)?.try_into().ok()?) as u32);
        return Some((side(6)?, side(8)?));
    }
    image::ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?.into_dimensions().ok()
}

/// Los guiones de una skin. Algunas les ponen extensión propia (`.wms_js` en RevertSuperior).
const SCRIPTS: [&str; 7] = ["js", "pod", "wms_js", "wmx", "pl", "tm", "video"];

/// La ruta de una entrada del zip, sin `..` ni partes vacías: nunca sale de la skin.
fn clean_path(name: &str) -> String {
    name.split(['/', '\\']).filter(|part| !matches!(*part, "" | "." | "..")).collect::<Vec<_>>().join("/")
}

/// Si un nombre (en minúsculas) sirve de archivo dentro de una carpeta también en Windows: `c:x.wav` se escribiría
/// en otra unidad, `a:b` en un flujo oculto, y `com1.wav` en un puerto.
fn plain_file(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().trim_end();
    let port = stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.ends_with(|c: char| c.is_ascii_digit());
    !name.contains(':') && !port && !["con", "prn", "aux", "nul"].contains(&stem)
}

/// Lee la skin con todos los topes y devuelve un zip limpio. Las carpetas se conservan (hay skins que repiten
/// nombres en carpetas distintas), contadas desde la del `.wms`.
fn repack(wmz: &Path, sounds: &Path) -> anyhow::Result<Vec<u8>> {
    if std::fs::metadata(wmz)?.len() > MAX_FILE {
        anyhow::bail!("La skin es demasiado grande.");
    }
    let mut archive = ZipArchive::new(std::fs::File::open(wmz)?)?;
    if archive.len() > MAX_ENTRIES {
        anyhow::bail!("La skin trae demasiados archivos.");
    }
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    let (mut total, mut pixels) = (0u64, 0u64);
    let mut seen = HashSet::new();
    let mut has_wms = false;
    // La carpeta principal primero: si una skin cita un nombre suelto, vale el de más arriba.
    let mut order: Vec<(usize, usize, String)> = (0..archive.len())
        .map(|i| {
            let name = archive.name_for_index(i).and_then(Result::ok).map_or_else(String::new, |n| n.replace('\\', "/"));
            (name.matches('/').count(), i, name)
        })
        .collect();
    order.sort_unstable();
    // Lo que cuelga de la carpeta del `.wms` se guarda sin ella.
    let root = order
        .iter()
        .find(|(_, _, name)| name.to_lowercase().ends_with(".wms"))
        .and_then(|(_, _, name)| name.rfind('/').map(|at| name[..=at].to_string()))
        .unwrap_or_default();
    for (_, i, _) in order {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name()?.replace('\\', "/");
        let name = clean_path(name.strip_prefix(&root).unwrap_or(&name));
        let lower = name.to_lowercase();
        let extension = lower.rsplit('.').next().unwrap_or_default();
        let script = SCRIPTS.contains(&extension);
        if !(script || ["wms", "bmp", "gif", "png", "jpg", "jpeg", "wav"].contains(&extension)) || !seen.insert(lower.clone()) {
            continue;
        }
        let mut bytes = Vec::new();
        entry.by_ref().take(MAX_ENTRY + 1).read_to_end(&mut bytes)?;
        total += bytes.len() as u64;
        if bytes.len() as u64 > MAX_ENTRY || total > MAX_UNPACKED {
            anyhow::bail!("La skin es demasiado grande.");
        }
        if extension == "wav" {
            std::fs::create_dir_all(sounds)?;
            // Solo el nombre suelto, así que no puede salirse de la carpeta. El de más arriba manda.
            let leaf = lower.rsplit('/').next().unwrap_or_default();
            let file = sounds.join(leaf);
            if plain_file(leaf) && !file.exists() {
                std::fs::write(file, &bytes)?;
            }
            continue;
        }
        if !(script || extension == "wms") {
            // Una imagen que no se puede medir se deja fuera: la skin avisa que le falta.
            let Some((w, h)) = dimensions(&bytes) else { continue };
            pixels += w as u64 * h as u64;
            if w > MAX_SIDE || h > MAX_SIDE || pixels > MAX_PIXELS {
                anyhow::bail!("La skin trae imágenes demasiado grandes.");
            }
        }
        has_wms |= extension == "wms";
        // Lo ya comprimido se guarda tal cual: volver a comprimir 60 MB de PNG tarda y no gana nada.
        let method = if ["png", "gif", "jpg", "jpeg"].contains(&extension) { zip::CompressionMethod::Stored } else { zip::CompressionMethod::Deflated };
        out.start_file(name, SimpleFileOptions::default().compression_method(method))?;
        out.write_all(&bytes)?;
    }
    if !has_wms {
        anyhow::bail!("Ese archivo no es una skin .wmz (no trae un .wms).");
    }
    Ok(out.finish()?.into_inner())
}

pub fn import(wmz: &Path, extract_dir: &Path) -> anyhow::Result<Theme> {
    let clean = repack(wmz, &extract_dir.join("sounds"))?;
    std::fs::create_dir_all(extract_dir)?;
    let target = extract_dir.join(FILE_NAME);
    std::fs::write(&target, clean)?;

    let colors = super::builtin_themes().swap_remove(0).colors;
    Ok(Theme {
        id: Uuid::new_v4().to_string(),
        name: wmz.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        author: None,
        source: ThemeSource::WmpWmz,
        colors,
        font_display: None,
        font_body: None,
        corner_radius_px: 8,
        assets: vec![SkinAsset {
            control: "wmz".into(),
            image_path: target.to_string_lossy().into_owned(),
            sprite_rect: None,
        }],
        extra: HashMap::new(),
    })
}

/// El zip de una skin .wmz ya importada. Solo lee dentro de la carpeta de temas.
pub fn read(path: &Path, themes_root: &Path) -> anyhow::Result<Vec<u8>> {
    let file = path.canonicalize()?;
    if !file.starts_with(themes_root.canonicalize()?) || file.file_name().is_none_or(|n| n != FILE_NAME) {
        anyhow::bail!("Ese archivo no es una skin importada.");
    }
    let mut bytes = Vec::new();
    std::fs::File::open(file)?.take(MAX_UNPACKED).read_to_end(&mut bytes)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wmz(dir: &Path, name: &str, files: &[(&str, &[u8])]) -> std::path::PathBuf {
        let path = dir.join(name);
        let mut zip = ZipWriter::new(std::fs::File::create(&path).unwrap());
        for (entry, bytes) in files {
            zip.start_file(*entry, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    fn gif(w: u16, h: u16) -> Vec<u8> {
        [b"GIF89a".as_slice(), &w.to_le_bytes(), &h.to_le_bytes(), &[0, 0, 0, b';']].concat()
    }

    #[test]
    fn los_sonidos_no_pueden_salirse_de_su_carpeta() {
        for bad in ["c:x.wav", "a.wav:oculto.wav", "com1.wav", "nul.wav"] {
            assert!(!plain_file(bad), "{bad}");
        }
        for good in ["click.wav", "común 1.wav", "console.wav", "lpt.wav"] {
            assert!(plain_file(good), "{good}");
        }
    }

    #[test]
    fn importa_con_topes_y_rehace_el_zip() {
        let tmp = std::env::temp_dir().join(format!("sonora-wmz-{}", Uuid::new_v4()));
        let themes = tmp.join("themes");
        std::fs::create_dir_all(&themes).unwrap();
        let theme_xml: &[u8] = b"<theme><view/></theme>";

        assert!(import(&wmz(&tmp, "sin.wmz", &[("a.bmp", &gif(2, 2))]), &themes.join("sin")).is_err());
        let huge = gif(60000, 60000);
        assert!(import(&wmz(&tmp, "bomba.wmz", &[("a.wms", theme_xml), ("a.gif", &huge)]), &themes.join("bomba")).is_err());
        let zeros = vec![0u8; MAX_ENTRY as usize + 1];
        assert!(import(&wmz(&tmp, "gorda.wmz", &[("a.wms", theme_xml), ("b.js", &zeros)]), &themes.join("gorda")).is_err());

        let good = wmz(&tmp, "Buena.wmz", &[("sub/../../Skin.WMS", theme_xml), ("x.exe", b"MZ"), ("a.gif", &gif(2, 2)), ("../Click.WAV", b"RIFF")]);
        let theme = import(&good, &themes.join("Buena")).unwrap();
        let stored = std::path::PathBuf::from(&theme.assets[0].image_path);
        let zip = ZipArchive::new(Cursor::new(read(&stored, &themes).unwrap())).unwrap();
        let mut names: Vec<_> = zip.file_names().map(|n| n.unwrap().to_string()).collect();
        names.sort();
        assert_eq!(names, ["Skin.WMS", "a.gif"]);

        // Skin envuelta en una carpeta, con un nombre repetido dentro y un guion con extensión propia.
        let nested = wmz(&tmp, "Capas.wmz", &[("Mi/skin.wms", theme_xml), ("Mi/back.gif", &gif(2, 2)), ("Mi/vista/back.gif", &gif(3, 3)), ("Mi/vista/uno.wms_js", b"var a;")]);
        let theme = import(&nested, &themes.join("Capas")).unwrap();
        let zip = ZipArchive::new(Cursor::new(read(Path::new(&theme.assets[0].image_path), &themes).unwrap())).unwrap();
        let mut names: Vec<_> = zip.file_names().map(|n| n.unwrap().to_string()).collect();
        names.sort();
        assert_eq!(names, ["back.gif", "skin.wms", "vista/back.gif", "vista/uno.wms_js"]);
        assert!(read(&good, &themes).is_err());
        assert!(themes.join("Buena").join("sounds").join("click.wav").is_file());
        std::fs::remove_dir_all(tmp).ok();
    }
}
