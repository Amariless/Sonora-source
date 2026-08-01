pub mod schema;
pub mod windows_media_wmz;
pub mod winamp_wsz;

pub use schema::{ColorTokens, Theme, ThemeSource};

use std::path::Path;

pub(crate) fn default_theme_colors() -> ColorTokens {
    winamp_wsz::default_colors()
}

/// Importa un archivo de skin externo (.wsz o .wmz), detectando el formato
/// por extensión, y devuelve el `Theme` ya traducido al esquema universal.
/// `extract_dir` es donde se vuelcan los assets extraídos (recomendado:
/// una subcarpeta con el nombre del tema dentro del directorio de datos de
/// la app, ver `commands.rs`).
pub fn import_skin(path: &Path, extract_dir: &Path) -> anyhow::Result<Theme> {
    match path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) {
        Some(ext) if ext == "wsz" => winamp_wsz::import(path, extract_dir),
        Some(ext) if ext == "wmz" => windows_media_wmz::import(path, extract_dir),
        other => Err(anyhow::anyhow!("Formato de skin no soportado: {other:?} (se esperaba .wsz o .wmz)")),
    }
}

/// Los temas nativos ("hechos por código") de Sonora que vienen de fábrica.
/// El frontend además permite crear/editar temas nativos desde la UI de
/// Configuración; esos se guardan como JSON de `Theme` sueltos en el
/// directorio de temas del usuario.
pub fn builtin_themes() -> Vec<Theme> {
    use std::collections::HashMap;

    vec![
        Theme {
            id: "sonora-dark".to_string(),
            name: "Sonora Oscuro (por defecto)".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                background: "#16171A".to_string(),
                surface: "#1E1F23".to_string(),
                surface_elevated: "#26272C".to_string(),
                text_primary: "#EDEAE3".to_string(),
                text_secondary: "#9A9A9F".to_string(),
                accent: "#E8A33D".to_string(),
                accent_secondary: "#3FA9A0".to_string(),
                border: "#33343A".to_string(),
            },
            font_display: Some("Space Grotesk".to_string()),
            font_body: Some("Inter".to_string()),
            corner_radius_px: 10,
            assets: vec![],
            skin_layout: None,
            extra: HashMap::new(),
        },
        Theme {
            id: "sonora-light".to_string(),
            name: "Sonora Claro".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                background: "#F5F3EF".to_string(),
                surface: "#FFFFFF".to_string(),
                surface_elevated: "#FFFFFF".to_string(),
                text_primary: "#1A1A1A".to_string(),
                text_secondary: "#5C5C5C".to_string(),
                accent: "#C97A2B".to_string(),
                accent_secondary: "#2E8B84".to_string(),
                border: "#E2DFD8".to_string(),
            },
            font_display: Some("Space Grotesk".to_string()),
            font_body: Some("Inter".to_string()),
            corner_radius_px: 10,
            assets: vec![],
            skin_layout: None,
            extra: HashMap::new(),
        },
        Theme {
            id: "frutiger-aero".to_string(),
            name: "Frutiger Aero".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                background: "#DCF1F9".to_string(),
                surface: "#EFFBFF".to_string(),
                surface_elevated: "#FFFFFF".to_string(),
                text_primary: "#0D3B4D".to_string(),
                text_secondary: "#3E7A8C".to_string(),
                accent: "#2BB6E0".to_string(),
                accent_secondary: "#7ED957".to_string(),
                border: "#B6E6F5".to_string(),
            },
            font_display: Some("Segoe UI".to_string()),
            font_body: Some("Segoe UI".to_string()),
            corner_radius_px: 18,
            assets: vec![],
            skin_layout: None,
            extra: {
                let mut m = HashMap::new();
                m.insert("lock_font".to_string(), "true".to_string());
                m.insert(
                    "lock_font_reason".to_string(),
                    "Frutiger Aero depende de Segoe UI para verse fiel a su época; cambiarla rompe la identidad visual del tema.".to_string(),
                );
                // Punto 15 (ronda C): Frutiger Aero es de las estéticas con
                // MÁS lugares para personalizar — el celeste de vidrio, el
                // verde hoja, y hasta el propio fondo cielo/agua son parte
                // central de la identidad, así que tiene sentido dejar
                // tocar los cuatro.
                m.insert(
                    "customizable_tokens".to_string(),
                    "accent,accent_secondary,background,border".to_string(),
                );
                // Punto 14: barra de título/reproducción como "vidrio"
                // translúcido sobre el fondo animado (ver CSS estructural
                // en global.css) — el look "Aero Glass" es justo esto.
                m.insert("titlebar_bg".to_string(), "rgba(255,255,255,0.55)".to_string());
                m.insert("playerbar_bg".to_string(), "rgba(255,255,255,0.5)".to_string());
                m.insert("sidebar_bg".to_string(), "rgba(255,255,255,0.4)".to_string());
                m
            },
        },
        Theme {
            id: "windows-7".to_string(),
            name: "Windows 7".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                background: "#1B4A6B".to_string(),
                surface: "#2C6491".to_string(),
                surface_elevated: "#3E7DAE".to_string(),
                text_primary: "#FFFFFF".to_string(),
                text_secondary: "#CDE6F7".to_string(),
                accent: "#5BC0EB".to_string(),
                accent_secondary: "#8FE3A5".to_string(),
                border: "#4A88AC".to_string(),
            },
            font_display: Some("Segoe UI".to_string()),
            font_body: Some("Segoe UI".to_string()),
            corner_radius_px: 6,
            assets: vec![],
            skin_layout: None,
            extra: {
                let mut m = HashMap::new();
                m.insert("lock_font".to_string(), "true".to_string());
                m.insert(
                    "lock_font_reason".to_string(),
                    "Windows 7 depende de Segoe UI para verse fiel a su época; cambiarla rompe la identidad visual del tema.".to_string(),
                );
                // Aero Glass de Windows 7 sí variaba de color de verdad
                // (Panel de control → Color y apariencia de ventanas), así
                // que el "cristal" (accent) y el tono de fondo son fieles
                // a personalizar; accent_secondary es el detalle verde de
                // "reproduciendo" en la barra de tareas de la época.
                m.insert(
                    "customizable_tokens".to_string(),
                    "accent,accent_secondary,background".to_string(),
                );
                m.insert("titlebar_bg".to_string(), "rgba(44,100,145,0.55)".to_string());
                m.insert("playerbar_bg".to_string(), "rgba(44,100,145,0.5)".to_string());
                m.insert("sidebar_bg".to_string(), "rgba(44,100,145,0.4)".to_string());
                m
            },
        },
        Theme {
            id: "ps2".to_string(),
            name: "PS2".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                // Punto 16 (ronda C): la pantalla de inicio de PS2 sin
                // disco — el degradé azul oscuro característico, con las
                // burbujas plateadas/celestes flotando. `extra` de abajo
                // trae los ganchos que usa el CSS estructural del tema
                // (fondo animado, tipografía redondeada, orden de la
                // barra de título) — ver global.css `[data-theme="ps2"]`.
                background: "#050B2E".to_string(),
                surface: "#0C1B4A".to_string(),
                surface_elevated: "#132968".to_string(),
                text_primary: "#EAF4FF".to_string(),
                text_secondary: "#8FB3E8".to_string(),
                accent: "#7FCFFF".to_string(),
                accent_secondary: "#B9E3FF".to_string(),
                border: "#1E3B7A".to_string(),
            },
            font_display: Some("Segoe UI".to_string()),
            font_body: Some("Segoe UI".to_string()),
            corner_radius_px: 24,
            assets: vec![],
            skin_layout: None,
            extra: {
                let mut m = HashMap::new();
                // A diferencia de Frutiger/Win7, acá casi no hay nada para
                // tocar — el azul de la pantalla de inicio ES el tema; solo
                // el brillo de las burbujas admite variarse un poco (punto
                // 15: "un tema puede no tener nada... como otro puede
                // tener muchos").
                m.insert("customizable_tokens".to_string(), "accent".to_string());
                m.insert("titlebar_bg".to_string(), "rgba(12,27,74,0.5)".to_string());
                m.insert("playerbar_bg".to_string(), "rgba(12,27,74,0.45)".to_string());
                m.insert("sidebar_bg".to_string(), "rgba(12,27,74,0.35)".to_string());
                m
            },
        },
    ]
}
