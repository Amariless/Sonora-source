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
        Some(ext) if ext == "wmz" && !cfg!(target_os = "linux") => Err(anyhow::anyhow!("Las skins .wmz solo funcionan en Linux por ahora.")),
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
        // Interfaz completa de vidrio (ver src/styles/cristal.css): no es solo un cambio de colores.
        Theme {
            id: "cristal".to_string(),
            name: "Cristal".to_string(),
            author: Some("Sonora · 7.css (MIT)".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                background: "#EAF3FB".to_string(),
                surface: "#DCEBF7".to_string(),
                surface_elevated: "#FFFFFF".to_string(),
                text_primary: "#0F1F2E".to_string(),
                text_secondary: "#45596C".to_string(),
                accent: "#14639F".to_string(),
                accent_secondary: "#12882A".to_string(),
                border: "#A9C3DA".to_string(),
            },
            font_display: Some("Inter".to_string()),
            font_body: Some("Inter".to_string()),
            corner_radius_px: 5,
            assets: vec![],
            extra: HashMap::from([("scheme".to_string(), "light".to_string())]),
        },
        // Punto (rediseño visual, propuesta "Blueprint Sonora"): seis temas
        // nuevos (Surco, Traza, Nativo en sus dos variantes, Neón y Musgo)
        // que llevan la personalización más allá del simple recolor —
        // cada uno trae también su propio radio de esquina (ver
        // `--radius-sm`/`--radius-lg` en theme.css) y un bloque de CSS
        // estructural propio en global.css (dock flotante, botón de play con
        // su propia física, carátula con animación propia). El tema activo
        // por defecto de la app sigue siendo `sonora-dark` — estos son
        // opciones nuevas, no un reemplazo.
        Theme {
            id: "surco".to_string(),
            name: "Surco".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                // Nogal, fieltro y latón — la calidez de un tocadiscos.
                background: "#241A12".to_string(),
                surface: "#2F2318".to_string(),
                surface_elevated: "#3A2C1E".to_string(),
                text_primary: "#F0E4D4".to_string(),
                text_secondary: "#B3A08A".to_string(),
                accent: "#C98A3F".to_string(),
                accent_secondary: "#8A5A3A".to_string(),
                border: "#4A3826".to_string(),
            },
            font_display: Some("Bricolage Grotesque".to_string()),
            font_body: Some("Inter".to_string()),
            corner_radius_px: 22,
            assets: vec![],
            extra: {
                let mut m = HashMap::new();
                m.insert(
                    "customizable_tokens".to_string(),
                    "accent,accent_secondary,border".to_string(),
                );
                // Hallazgo (reporte del usuario: "la barra de reproducción
                // está flojita"): con un tono casi igual al fondo, el dock
                // flotante no se distinguía de la página — este es
                // notablemente más claro (cerca de surface_elevated), casi
                // opaco.
                m.insert("playerbar_bg".to_string(), "rgba(58,44,29,0.94)".to_string());
                m.insert("titlebar_bg".to_string(), "rgba(58,44,29,0.85)".to_string());
                m.insert("sidebar_bg".to_string(), "rgba(47,35,24,0.7)".to_string());
                m
            },
        },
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
            name: "Nativo Oscuro".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                // Grafito, carbón y un coral de acento — el punto de
                // partida sin excusas: ni el calor de Surco ni el frío de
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
            name: "Nativo Claro".to_string(),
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
            id: "neon".to_string(),
            name: "Neón".to_string(),
            author: Some("Sonora".to_string()),
            source: ThemeSource::Native,
            colors: ColorTokens {
                // Cabina de arcade / cartel de neón — negro casi absoluto
                // con DOS acentos vivos (no uno solo como Traza), a
                // propósito: acá el contraste de color es el espectáculo.
                background: "#0A0612".to_string(),
                surface: "#150C24".to_string(),
                surface_elevated: "#1E1230".to_string(),
                text_primary: "#F5EFFF".to_string(),
                text_secondary: "#9C8FC2".to_string(),
                accent: "#FF3EC9".to_string(),
                accent_secondary: "#3EE8FF".to_string(),
                border: "#2E1C45".to_string(),
            },
            font_display: Some("Bricolage Grotesque".to_string()),
            font_body: Some("Inter".to_string()),
            corner_radius_px: 14,
            assets: vec![],
            extra: {
                let mut m = HashMap::new();
                m.insert(
                    "customizable_tokens".to_string(),
                    "accent,accent_secondary,border".to_string(),
                );
                m.insert("playerbar_bg".to_string(), "rgba(30,18,48,0.9)".to_string());
                m.insert("titlebar_bg".to_string(), "rgba(30,18,48,0.85)".to_string());
                m.insert("sidebar_bg".to_string(), "rgba(21,12,36,0.75)".to_string());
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
    ]
}
