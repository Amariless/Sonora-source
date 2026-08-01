//! Importador de skins clásicas de Winamp (.wsz). El formato está bien
//! documentado desde los 2000s (Winamp Skinners Guide): es un .zip con
//! bitmaps de nombre fijo, cada uno con las distintas partes/estados
//! recortados en coordenadas fijas y conocidas dentro del mismo PNG/BMP.
//! Esto es justo lo que hace factible extraer botones y sliders de forma
//! confiable (a diferencia de .wmz, ver windows_media_wmz.rs).
//!
//! Bitmaps relevantes que buscamos (nombres estándar del spec):
//! - main.bmp       -> fondo de la ventana principal
//! - cbuttons.bmp   -> botones de transporte (previous/play/pause/stop/next/eject)
//! - titlebar.bmp   -> barra de título (normal/activa)
//! - volume.bmp     -> spritesheet del slider de volumen (28 fotogramas de fondo + perilla)
//! - posbar.bmp     -> barra de progreso/seek
//! - viscolor.txt   -> paleta de 24 colores pensada para visualizadores estilo osciloscopio

use super::schema::{ColorTokens, SkinAsset, Theme, ThemeSource};
use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use uuid::Uuid;
use zip::ZipArchive;

/// Coordenadas del spec clásico de Winamp 2.x para cbuttons.bmp (en píxeles,
/// tamaño estándar de sprite 23x18 salvo el botón eject que es más angosto).
const CBUTTONS_LAYOUT: &[(&str, [u32; 4])] = &[
    ("prev_button", [0, 0, 23, 18]),
    ("play_button", [23, 0, 23, 18]),
    ("pause_button", [46, 0, 23, 18]),
    ("stop_button", [69, 0, 23, 18]),
    ("next_button", [92, 0, 22, 18]),
    ("eject_button", [114, 0, 22, 16]),
];

pub fn import(wsz_path: &Path, extract_dir: &Path) -> anyhow::Result<Theme> {
    std::fs::create_dir_all(extract_dir)?;
    let file = std::fs::File::open(wsz_path)?;
    let mut archive = ZipArchive::new(file)?;

    let mut extracted_files: HashMap<String, std::path::PathBuf> = HashMap::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let name_lower = entry.name().to_ascii_lowercase();
        // Los .wsz suelen tener carpetas internas ocasionalmente; nos
        // quedamos solo con el nombre de archivo para el match por spec.
        let file_name = Path::new(&name_lower)
            .file_name()
            .map(|f| f.to_string_lossy().to_string())
            .unwrap_or_default();

        if entry.is_dir() {
            continue;
        }
        let mut buf = Vec::new();
        entry.read_to_end(&mut buf)?;
        let out_path = extract_dir.join(&file_name);
        std::fs::write(&out_path, &buf)?;
        extracted_files.insert(file_name, out_path);
    }

    // Punto J (skins): antes `image_path` guardaba solo el nombre del
    // archivo ("cbuttons.bmp"), asumiendo que el frontend sabría en qué
    // carpeta buscarlo — pero el frontend nunca recibía esa carpeta, así
    // que no había forma de armar una URL real para mostrarlo. Ahora se
    // guarda la ruta absoluta ya extraída, lista para `convertFileSrc`.
    let path_of = |name: &str| extracted_files.get(name).map(|p| p.to_string_lossy().to_string());

    let mut assets = Vec::new();

    if let Some(cbuttons_path) = path_of("cbuttons.bmp") {
        for (control, rect) in CBUTTONS_LAYOUT {
            assets.push(SkinAsset {
                control: control.to_string(),
                image_path: cbuttons_path.clone(),
                sprite_rect: Some(*rect),
            });
        }
    }
    if let Some(p) = path_of("main.bmp") {
        assets.push(SkinAsset {
            control: "window_background".to_string(),
            image_path: p,
            sprite_rect: None,
        });
    }
    if let Some(p) = path_of("posbar.bmp") {
        assets.push(SkinAsset {
            control: "seek_bar_track".to_string(),
            image_path: p,
            sprite_rect: None,
        });
    }
    if let Some(p) = path_of("volume.bmp") {
        assets.push(SkinAsset {
            control: "volume_slider".to_string(),
            image_path: p,
            sprite_rect: None,
        });
    }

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
        skin_layout: None, // punto 3: el layout real por ahora solo está implementado para WMP
        extra: HashMap::new(),
    })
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
