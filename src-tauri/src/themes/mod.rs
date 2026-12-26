pub mod living;
pub mod schema;
pub mod skin_preview;
pub mod winamp_wal;
pub mod wmp_wmz;
pub mod winamp_wsz;

pub use schema::{ColorTokens, Theme, ThemeSource};

use std::path::Path;

/// Importa un archivo de skin externo (.wsz de Winamp), detectando el
/// formato por extensión, y devuelve el `Theme` ya traducido al esquema
/// universal. `extract_dir` es donde se vuelcan los assets extraídos
/// (recomendado: una subcarpeta con el nombre del tema dentro del
/// directorio de datos de la app, ver `commands.rs`).
///
/// Se importan skins de Winamp (.wsz, .wal) y de Windows Media Player (.wmz).
pub fn import_skin(path: &Path, extract_dir: &Path) -> anyhow::Result<Theme> {
    match path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) {
        Some(ext) if ext == "wsz" => winamp_wsz::import(path, extract_dir),
        Some(ext) if ext == "wal" => winamp_wal::import(path, extract_dir),
        // Traen guiones ajenos, y el corte de red y el vigilante de cuelgues (commands.rs) solo existen en Linux.
        Some(ext) if ext == "wmz" && !cfg!(any(target_os = "linux", all(windows, feature = "wmz-windows"))) => Err(anyhow::anyhow!("Las skins .wmz solo funcionan en Linux por ahora.")),
        Some(ext) if ext == "wmz" => wmp_wmz::import(path, extract_dir),
        other => Err(anyhow::anyhow!("Formato de skin no soportado: {other:?} (se esperaba .wsz, .wal o .wmz)")),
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
            extra: HashMap::new(),
        },
        // Punto (rediseño visual, propuesta "Blueprint Sonora"): seis temas
        // nuevos (Traza, Coral en sus dos variantes y Musgo)
        // que llevan la personalización más allá del simple recolor —
        // cada uno trae también su propio radio de esquina (ver
        // `--radius-sm`/`--radius-lg` en theme.css) y un bloque de CSS
        // estructural propio en global.css (dock flotante, botón de play con
        // su propia física, carátula con animación propia). El tema activo
        // por defecto de la app sigue siendo `sonora-dark` — estos son
        // opciones nuevas, no un reemplazo.
        Theme {
            id: "traza".to_string(),
            name: "Traza".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                // Monocromo casi negro con un único trazo cian — el
                // instrumento de laboratorio, no la vidriera.
                background: "#050708".to_string(),
                surface: "#0C0F11".to_string(),
                surface_elevated: "#12161A".to_string(),
                text_primary: "#E8F6F8".to_string(),
                text_secondary: "#6B7D82".to_string(),
                accent: "#1FD7D7".to_string(),
                accent_secondary: "#0F6E6E".to_string(),
                border: "#1C2226".to_string(),
            },
            font_display: Some("JetBrains Mono".to_string()),
            font_body: Some("JetBrains Mono".to_string()),
            corner_radius_px: 0,
            assets: vec![],
            extra: {
                let mut m = HashMap::new();
                m.insert("lock_font".to_string(), "true".to_string());
                m.insert(
                    "lock_font_reason".to_string(),
                    "Traza usa una monoespaciada como parte central de su identidad; cambiarla rompe el look técnico del tema.".to_string(),
                );
                m.insert("customizable_tokens".to_string(), "accent".to_string());
                // Hallazgo (reporte del usuario: temas "flojos"): sin esto
                // el dock caía al mismo --color-surface casi negro que el
                // resto de la página — cerca de surface_elevated, bien
                // opaco, para que el borde superior cian (ver global.css)
                // tenga un fondo real contra el que resaltar.
                m.insert("playerbar_bg".to_string(), "rgba(18,22,26,0.95)".to_string());
                // Sin vidrio (a propósito, ver global.css) — pero igual con
                // un poco más de contraste que el negro absoluto de fondo,
                // como paneles opacos de un instrumento real.
                m.insert("titlebar_bg".to_string(), "rgba(18,22,26,0.95)".to_string());
                m.insert("sidebar_bg".to_string(), "rgba(18,22,26,0.85)".to_string());
                m
            },
        },
        Theme {
            id: "nativo-dark".to_string(),
            name: "Coral Oscuro".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                // Grafito, carbón y un coral de acento — el punto de
                // partida sin excusas: sin el frío de
                // Traza, geometría en el punto medio.
                background: "#1E2023".to_string(),
                surface: "#262930".to_string(),
                surface_elevated: "#2F333B".to_string(),
                text_primary: "#EDEEF0".to_string(),
                text_secondary: "#9BA3AC".to_string(),
                accent: "#EF6F5B".to_string(),
                accent_secondary: "#8A97A8".to_string(),
                border: "#383C42".to_string(),
            },
            font_display: Some("Fraunces".to_string()),
            font_body: Some("Inter".to_string()),
            corner_radius_px: 14,
            assets: vec![],
            extra: {
                let mut m = HashMap::new();
                m.insert(
                    "customizable_tokens".to_string(),
                    "accent,accent_secondary,border".to_string(),
                );
                m.insert("playerbar_bg".to_string(), "rgba(47,51,59,0.9)".to_string());
                m.insert("titlebar_bg".to_string(), "rgba(47,51,59,0.85)".to_string());
                m.insert("sidebar_bg".to_string(), "rgba(38,41,48,0.65)".to_string());
                m
            },
        },
        Theme {
            id: "nativo-light".to_string(),
            name: "Coral Claro".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                background: "#F3F1EC".to_string(),
                surface: "#FFFFFF".to_string(),
                surface_elevated: "#FFFFFF".to_string(),
                text_primary: "#2B2B28".to_string(),
                text_secondary: "#6F6B63".to_string(),
                accent: "#EF6F5B".to_string(),
                accent_secondary: "#8A97A8".to_string(),
                border: "#E3DED3".to_string(),
            },
            font_display: Some("Fraunces".to_string()),
            font_body: Some("Inter".to_string()),
            corner_radius_px: 14,
            assets: vec![],
            extra: {
                let mut m = HashMap::new();
                m.insert(
                    "customizable_tokens".to_string(),
                    "accent,accent_secondary,border".to_string(),
                );
                m.insert("playerbar_bg".to_string(), "rgba(255,255,255,0.86)".to_string());
                m.insert("titlebar_bg".to_string(), "rgba(255,255,255,0.8)".to_string());
                m.insert("sidebar_bg".to_string(), "rgba(255,255,255,0.55)".to_string());
                m
            },
        },
        Theme {
            id: "musgo".to_string(),
            name: "Musgo".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                // El único eje que ninguno de los otros cuatro cubre:
                // orgánico, no de hardware — verde bosque profundo con un
                // acento terracota cálido, geometría redondeada como
                // piedras pulidas en vez de perillas o vidrio.
                background: "#1B2419".to_string(),
                surface: "#223026".to_string(),
                surface_elevated: "#2A3B2F".to_string(),
                text_primary: "#EAF2E6".to_string(),
                text_secondary: "#9BAE93".to_string(),
                accent: "#D98E4A".to_string(),
                accent_secondary: "#6B9070".to_string(),
                border: "#3A4A3C".to_string(),
            },
            font_display: Some("Fraunces".to_string()),
            font_body: Some("Inter".to_string()),
            corner_radius_px: 20,
            assets: vec![],
            extra: {
                let mut m = HashMap::new();
                m.insert(
                    "customizable_tokens".to_string(),
                    "accent,accent_secondary,border".to_string(),
                );
                m.insert("playerbar_bg".to_string(), "rgba(42,59,47,0.92)".to_string());
                m.insert("titlebar_bg".to_string(), "rgba(42,59,47,0.82)".to_string());
                m.insert("sidebar_bg".to_string(), "rgba(34,48,38,0.7)".to_string());
                m
            },
        },
        Theme {
            id: "bit".to_string(),
            name: "1-bit Claro".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                background: "#FFFFFF".to_string(),
                surface: "#FFFFFF".to_string(),
                surface_elevated: "#FFFFFF".to_string(),
                text_primary: "#000000".to_string(),
                text_secondary: "#000000".to_string(),
                accent: "#000000".to_string(),
                accent_secondary: "#000000".to_string(),
                border: "#000000".to_string(),
            },
            font_display: Some("ChicagoFLF".to_string()),
            font_body: Some("ChicagoFLF".to_string()),
            corner_radius_px: 0,
            assets: vec![],
            extra: {
                let mut m = HashMap::new();
                m.insert("lock_font".to_string(), "true".to_string());
                m.insert(
                    "lock_font_reason".to_string(),
                    "1-bit usa una letra de píxeles como parte de su identidad; cambiarla rompe el aspecto del tema.".to_string(),
                );
                m.insert("scheme".to_string(), "light".to_string());
                m.insert("customizable_tokens".to_string(), "accent".to_string());
                m.insert("titlebar_bg".to_string(), "#FFFFFF".to_string());
                m.insert("playerbar_bg".to_string(), "#FFFFFF".to_string());
                m.insert("sidebar_bg".to_string(), "#FFFFFF".to_string());
                m
            },
        },
        Theme {
            id: "bit-dark".to_string(),
            name: "1-bit Oscuro".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                background: "#000000".to_string(),
                surface: "#000000".to_string(),
                surface_elevated: "#000000".to_string(),
                text_primary: "#FFFFFF".to_string(),
                text_secondary: "#FFFFFF".to_string(),
                accent: "#FFFFFF".to_string(),
                accent_secondary: "#FFFFFF".to_string(),
                border: "#FFFFFF".to_string(),
            },
            font_display: Some("ChicagoFLF".to_string()),
            font_body: Some("ChicagoFLF".to_string()),
            corner_radius_px: 0,
            assets: vec![],
            extra: {
                let mut m = HashMap::new();
                m.insert("lock_font".to_string(), "true".to_string());
                m.insert(
                    "lock_font_reason".to_string(),
                    "1-bit usa una letra de píxeles como parte de su identidad; cambiarla rompe el aspecto del tema.".to_string(),
                );
                m.insert("scheme".to_string(), "dark".to_string());
                m.insert("customizable_tokens".to_string(), "accent".to_string());
                m.insert("titlebar_bg".to_string(), "#000000".to_string());
                m.insert("playerbar_bg".to_string(), "#000000".to_string());
                m.insert("sidebar_bg".to_string(), "#000000".to_string());
                m
            },
        },
        Theme {
            id: "turbo".to_string(),
            name: "Turbo".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                background: "#0000AA".to_string(),
                surface: "#0000AA".to_string(),
                surface_elevated: "#000084".to_string(),
                text_primary: "#FFFFFF".to_string(),
                text_secondary: "#C6C6D6".to_string(),
                accent: "#FFFF55".to_string(),
                accent_secondary: "#FFFF55".to_string(),
                border: "#AAAAAA".to_string(),
            },
            font_display: Some("IBM VGA".to_string()),
            font_body: Some("IBM VGA".to_string()),
            corner_radius_px: 0,
            assets: vec![],
            extra: {
                let mut m = HashMap::new();
                m.insert("lock_font".to_string(), "true".to_string());
                m.insert(
                    "lock_font_reason".to_string(),
                    "Turbo usa una letra de píxeles como parte de su identidad; cambiarla rompe el aspecto del tema.".to_string(),
                );
                m.insert("scheme".to_string(), "dark".to_string());
                m.insert("customizable_tokens".to_string(), "accent".to_string());
                m.insert("titlebar_bg".to_string(), "#AAAAAA".to_string());
                m.insert("playerbar_bg".to_string(), "#AAAAAA".to_string());
                m.insert("sidebar_bg".to_string(), "#AAAAAA".to_string());
                m
            },
        },
    ]
}
