//! Importador de skins clásicas de Winamp (.wsz): un .zip con mapas de bits de nombre fijo (main.bmp,
//! cbuttons.bmp…) y dos textos con colores. Aquí solo se descomprimen, con los nombres en minúsculas, y se
//! saca la paleta del tema; las ventanas de Winamp las dibuja la interfaz (`winamp-player.ts`).

use super::schema::{ColorTokens, SkinAsset, Theme, ThemeSource};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use uuid::Uuid;
use zip::ZipArchive;

// Hallazgo de auditoría (medio): sin límite de tamaño al extraer el .zip de
// un skin, un .wsz armado a propósito (zip bomb: unos pocos KB comprimidos
// que se expanden a gigabytes) podía llenar el disco o colgar la app entera
// solo por importar un skin. Estos límites son generosos para cualquier
// skin de Winamp real (los .wsz típicos son bitmaps chicos, unos pocos MB
// en total) pero cortan cualquier intento de abusar del import.
const MAX_ENTRY_SIZE: u64 = 50 * 1024 * 1024; // 50MB por archivo dentro del .wsz
const MAX_TOTAL_SIZE: u64 = 200 * 1024 * 1024; // 200MB descomprimidos en total
const MAX_ENTRIES: usize = 2000; // cantidad de archivos dentro del .wsz

pub fn import(wsz_path: &Path, extract_dir: &Path) -> anyhow::Result<Theme> {
    std::fs::create_dir_all(extract_dir)?;
    let file = std::fs::File::open(wsz_path)?;
    let mut archive = ZipArchive::new(file)?;

    if archive.len() > MAX_ENTRIES {
        anyhow::bail!(
            "El skin trae demasiados archivos ({} > {MAX_ENTRIES}); se rechaza por seguridad.",
            archive.len()
        );
    }

    let mut extracted_files: HashMap<String, std::path::PathBuf> = HashMap::new();
    let mut total_bytes: u64 = 0;

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let name = entry.name()?.into_owned();
        let name_lower = name.to_ascii_lowercase();
        // Los .wsz suelen tener carpetas internas ocasionalmente; nos
        // quedamos solo con el nombre de archivo para el match por spec.
        let file_name = Path::new(&name_lower)
            .file_name()
            .map(|f| f.to_string_lossy().to_string())
            .unwrap_or_default();

        if entry.is_dir() {
            continue;
        }
        // Tamaño declarado por la entrada del zip: chequeo rápido antes de
        // leer nada. No es suficiente por sí solo (podría mentir), así que
        // además se limita la lectura real de abajo con `.take(...)`.
        if entry.size() > MAX_ENTRY_SIZE {
            anyhow::bail!(
                "Un archivo del skin ('{}') es demasiado grande ({} bytes > {MAX_ENTRY_SIZE}); se rechaza por seguridad.",
                name,
                entry.size()
            );
        }
        let mut buf = Vec::new();
        (&mut entry).take(MAX_ENTRY_SIZE + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 > MAX_ENTRY_SIZE {
            anyhow::bail!(
                "Un archivo del skin ('{}') supera el límite de tamaño descomprimido; se rechaza por seguridad.",
                name
            );
        }
        total_bytes = total_bytes.saturating_add(buf.len() as u64);
        if total_bytes > MAX_TOTAL_SIZE {
            anyhow::bail!(
                "El skin descomprimido supera el límite de tamaño total ({MAX_TOTAL_SIZE} bytes); se rechaza por seguridad."
            );
        }
        let out_path = extract_dir.join(&file_name);
        std::fs::write(&out_path, &buf)?;
        extracted_files.insert(file_name, out_path);
    }

    // Basta con anotar el fondo principal: de su ruta sale la carpeta de la skin, y sin él no es una skin clásica.
    let main = extracted_files.get("main.bmp").ok_or_else(|| anyhow::anyhow!("Este archivo no es una skin clásica de Winamp: le falta main.bmp."))?;
    let assets = vec![SkinAsset {
        control: "window_background".to_string(),
        image_path: main.to_string_lossy().to_string(),
        sprite_rect: None,
    }];

    // viscolor.txt trae 24 colores pensados para el visualizador estilo
    // osciloscopio clásico de Winamp; los usamos también como semilla de
    // paleta de acento para que la UI general combine con el skin.
    let colors = if let Some(viscolor_path) = extracted_files.get("viscolor.txt") {
        parse_viscolor(viscolor_path).unwrap_or_else(|_| default_colors())
    } else {
        default_colors()
    };

    let name = wsz_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "Winamp skin".to_string());

    Ok(Theme {
        id: Uuid::new_v4().to_string(),
        name,
        author: None, // Winamp classic skins no siempre traen autor en un campo estructurado
        source: ThemeSource::WinampWsz,
        colors,
        font_display: None,
        font_body: None,
        corner_radius_px: 0, // los skins de Winamp son de bordes rectos, fiel al original
        assets,
        extra: HashMap::new(),
    })
}

/// Vuelve a empaquetar una skin ya extraída, que es lo que espera quien la dibuja. Solo carpetas que estén dentro
/// de `themes_root`: la ruta llega desde la interfaz.
pub fn repack(skin_dir: &Path, themes_root: &Path) -> anyhow::Result<Vec<u8>> {
    let dir = skin_dir.canonicalize()?;
    if !dir.starts_with(themes_root.canonicalize()?) || !dir.is_dir() {
        anyhow::bail!("Esa carpeta no es una skin importada.");
    }
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut total: u64 = 0;
    for entry in std::fs::read_dir(&dir)?.take(MAX_ENTRIES) {
        let entry = entry?;
        // Sin seguir enlaces: solo los archivos que la importación dejó ahí.
        if !entry.file_type()?.is_file() {
            continue;
        }
        total = total.saturating_add(entry.metadata()?.len());
        if total > MAX_TOTAL_SIZE {
            anyhow::bail!("La skin es demasiado grande.");
        }
        let mut bytes = std::fs::read(entry.path())?;
        if entry.path().extension().is_some_and(|e| e.eq_ignore_ascii_case("bmp")) {
            opaque(&mut bytes);
        }
        zip.start_file(entry.file_name().to_string_lossy(), options)?;
        zip.write_all(&bytes)?;
    }
    Ok(zip.finish()?.into_inner())
}

/// En un mapa de bits de 32 bits sin compresión el cuarto byte es relleno, y Winamp no lo mira. Algunas skins lo
/// traen con restos y el navegador los toma por transparencia: la ventana entera sale invisible.
pub(super) fn opaque(bmp: &mut [u8]) {
    let word = |at: usize| bmp.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    let half = |at: usize| bmp.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
    if bmp.get(..2) != Some(b"BM") || half(28) != Some(32) || word(30) != Some(0) {
        return;
    }
    let Some(start) = word(10) else { return };
    for pixel in bmp.iter_mut().skip(start as usize).skip(3).step_by(4) {
        *pixel = 0xFF;
    }
}

fn parse_viscolor(path: &Path) -> anyhow::Result<ColorTokens> {
    let raw = std::fs::read_to_string(path)?;
    let mut rgb_lines = Vec::new();
    for line in raw.lines() {
        let line = line.split(';').next().unwrap_or("").trim(); // quitar comentarios
        let parts: Vec<i32> = line
            .split(',')
            .filter_map(|p| p.trim().parse::<i32>().ok())
            .collect();
        if parts.len() >= 3 {
            rgb_lines.push((parts[0], parts[1], parts[2]));
        }
    }
    // Convención del formato: la línea 0 es el color de fondo del
    // visualizador, la línea 23 (última) suele ser el color de pico/pico-hold.
    let bg = rgb_lines.first().copied().unwrap_or((0, 0, 0));
    let accent = rgb_lines.get(18).copied().unwrap_or((0, 255, 0));
    let accent2 = rgb_lines.last().copied().unwrap_or((255, 0, 0));

    Ok(ColorTokens {
        background: to_hex(bg),
        surface: to_hex(bg),
        surface_elevated: to_hex(bg),
        text_primary: "#EDEAE3".to_string(),
        text_secondary: "#A8A8A8".to_string(),
        accent: to_hex(accent),
        accent_secondary: to_hex(accent2),
        border: "#333333".to_string(),
    })
}

fn to_hex((r, g, b): (i32, i32, i32)) -> String {
    format!("#{:02X}{:02X}{:02X}", r.clamp(0, 255), g.clamp(0, 255), b.clamp(0, 255))
}

pub(crate) fn default_colors() -> ColorTokens {
    ColorTokens {
        background: "#16171A".to_string(),
        surface: "#1E1F23".to_string(),
        surface_elevated: "#26272C".to_string(),
        text_primary: "#EDEAE3".to_string(),
        text_secondary: "#9A9A9F".to_string(),
        accent: "#E8A33D".to_string(),
        accent_secondary: "#3FA9A0".to_string(),
        border: "#33343A".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_bmp_de_32_bits_queda_opaco() {
        // Cabecera mínima (54 bytes) y dos píxeles con restos en el cuarto byte.
        let mut bmp = vec![0u8; 62];
        bmp[..2].copy_from_slice(b"BM");
        bmp[10] = 54;
        bmp[28] = 32;
        bmp[54..].copy_from_slice(&[1, 2, 3, 0, 4, 5, 6, 165]);
        opaque(&mut bmp);
        assert_eq!(&bmp[54..], &[1, 2, 3, 255, 4, 5, 6, 255]);

        // Con 24 bits no hay cuarto byte: no se toca nada.
        bmp[28] = 24;
        bmp[57] = 7;
        opaque(&mut bmp);
        assert_eq!(bmp[57], 7);
        opaque(&mut [0u8; 3]);
    }

    #[test]
    fn repack_solo_empaqueta_skins_importadas() {
        let base = std::env::temp_dir().join(format!("sonora-skin-{}", Uuid::new_v4()));
        let themes = base.join("themes");
        let skin = themes.join("Una skin");
        std::fs::create_dir_all(&skin).unwrap();
        std::fs::write(skin.join("main.bmp"), b"imagen").unwrap();
        std::fs::write(base.join("secreto.txt"), b"no").unwrap();

        let bytes = repack(&skin, &themes).unwrap();
        let mut archive = ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        assert_eq!(archive.len(), 1);
        let mut content = String::new();
        archive.by_name("main.bmp").unwrap().read_to_string(&mut content).unwrap();
        assert_eq!(content, "imagen");

        assert!(repack(&base, &themes).is_err());
        assert!(repack(&themes.join(".."), &themes).is_err());
        std::fs::remove_dir_all(&base).unwrap();
    }
}
