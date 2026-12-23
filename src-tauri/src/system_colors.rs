//! Los colores del escritorio, para el tema «Sistema».
//!
//! - KDE (y lo que escriba `kdeglobals`): la paleta completa.
//! - GNOME, Cinnamon, XFCE y demás: claro/oscuro y acento del portal `org.freedesktop.appearance`, más los
//!   colores que declare `gtk.css` (`@define-color`).
//! - Windows: claro/oscuro y color de acento (registro).
//!
//! Lo que falte se completa con la paleta de la app y el contraste del texto se corrige siempre a 4,5:1.
//! Los cambios llegan por aviso (archivos vigilados y señal del portal), sin sondeos.

use crate::themes::ColorTokens;

pub type Rgb = [u8; 3];

/// Lo que se haya podido leer del escritorio.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Found {
    pub dark: Option<bool>,
    pub background: Option<Rgb>,
    pub surface: Option<Rgb>,
    pub elevated: Option<Rgb>,
    pub text: Option<Rgb>,
    pub text_secondary: Option<Rgb>,
    pub accent: Option<Rgb>,
    pub accent_secondary: Option<Rgb>,
    pub border: Option<Rgb>,
}

pub struct Palette {
    pub dark: bool,
    pub colors: ColorTokens,
}

/// `#rgb`, `#rrggbb`, `#rrggbbaa`, `r,g,b` (kdeglobals) y `rgb()/rgba()`.
pub fn parse_color(text: &str) -> Option<Rgb> {
    let s = text.trim().trim_end_matches(';').trim();
    if let Some(hex) = s.strip_prefix('#') {
        if !hex.is_ascii() || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        let byte = |a: usize, b: usize| u8::from_str_radix(&hex[a..b], 16).ok();
        return match hex.len() {
            3 => Some([byte(0, 1)? * 17, byte(1, 2)? * 17, byte(2, 3)? * 17]),
            6 | 8 => Some([byte(0, 2)?, byte(2, 4)?, byte(4, 6)?]),
            _ => None,
        };
    }
    let inner = s
        .strip_prefix("rgba(")
        .or_else(|| s.strip_prefix("rgb("))
        .map(|r| r.trim_end_matches(')'))
        .unwrap_or(s);
    let mut parts = inner.split(',').map(|p| p.trim().parse::<f64>().ok());
    let mut next = || parts.next().flatten().map(|v| v.round().clamp(0.0, 255.0) as u8);
    Some([next()?, next()?, next()?])
}

fn luminance(c: Rgb) -> f64 {
    let lin = |v: u8| {
        let v = v as f64 / 255.0;
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
}

pub fn contrast(a: Rgb, b: Rgb) -> f64 {
    let (x, y) = (luminance(a), luminance(b));
    (x.max(y) + 0.05) / (x.min(y) + 0.05)
}

fn mix(a: Rgb, b: Rgb, t: f64) -> Rgb {
    let f = |i: usize| (a[i] as f64 + (b[i] as f64 - a[i] as f64) * t).round() as u8;
    [f(0), f(1), f(2)]
}

/// Acerca `color` al blanco o al negro, lo justo para que llegue a `min` sobre todos los `fondos`.
fn readable(color: Rgb, fondos: &[Rgb], min: f64) -> Rgb {
    let ok = |c: Rgb| fondos.iter().all(|b| contrast(c, *b) >= min);
    if ok(color) {
        return color;
    }
    let worst = |c: Rgb| fondos.iter().map(|b| contrast(c, *b)).fold(f64::MAX, f64::min);
    let target = if worst([255, 255, 255]) >= worst([0, 0, 0]) { [255, 255, 255] } else { [0, 0, 0] };
    for step in 1..=20 {
        let c = mix(color, target, step as f64 / 20.0);
        if ok(c) {
            return c;
        }
    }
    target
}

fn hex(c: Rgb) -> String {
    format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2])
}

/// Completa lo que falte con la paleta de Sonora (oscura o clara) y asegura que el texto se lea.
pub fn palette(found: &Found) -> Palette {
    let dark = found
        .dark
        .or_else(|| found.background.map(|b| luminance(b) < 0.2))
        .unwrap_or(true);
    let p = |s: &str| parse_color(s).unwrap_or_default();
    // Los fondos del escritorio solo valen si van con el claro/oscuro que se está usando.
    let fits = |c: &Rgb| (luminance(*c) < 0.35) == dark;
    let base = |d: &str, l: &str| if dark { p(d) } else { p(l) };
    let background = found.background.filter(fits).unwrap_or_else(|| base("#16171a", "#f5f3ef"));
    let surface = found.surface.filter(fits).unwrap_or_else(|| {
        if found.background.filter(fits).is_some() {
            mix(background, [255, 255, 255], if dark { 0.04 } else { 0.55 })
        } else {
            base("#1e1f23", "#ffffff")
        }
    });
    let elevated = found
        .elevated
        .filter(fits)
        .unwrap_or_else(|| mix(surface, [255, 255, 255], if dark { 0.05 } else { 0.6 }));
    let grounds = [background, surface, elevated];
    let text = readable(found.text.unwrap_or_else(|| base("#edeae3", "#1a1a1a")), &grounds, 4.5);
    let text_secondary = readable(found.text_secondary.unwrap_or_else(|| mix(text, background, 0.32)), &grounds, 4.5);
    // El acento se usa en iconos, pestañas y botones: con 3:1 se distingue.
    let accent = readable(found.accent.unwrap_or_else(|| base("#e8a33d", "#c97a2b")), &[background, surface], 3.0);
    let accent_secondary = readable(
        found.accent_secondary.unwrap_or_else(|| mix(accent, base("#3fa9a0", "#2e8b84"), 0.65)),
        &[background, surface],
        3.0,
    );
    let border = found.border.unwrap_or_else(|| mix(surface, text, 0.14));
    Palette {
        dark,
        colors: ColorTokens {
            background: hex(background),
            surface: hex(surface),
            surface_elevated: hex(elevated),
            text_primary: hex(text),
            text_secondary: hex(text_secondary),
            accent: hex(accent),
            accent_secondary: hex(accent_secondary),
            border: hex(border),
        },
    }
}

/// `kdeglobals`: secciones `[Colors:…]` y el acento elegido en `[General]`.
#[cfg(any(target_os = "linux", test))]
pub fn from_kdeglobals(text: &str) -> Found {
    let mut section = "";
    let mut values = std::collections::HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            section = name;
        } else if let Some((k, v)) = line.split_once('=') {
            if let Some(color) = parse_color(v) {
                values.insert((section.to_string(), k.trim().to_string()), color);
            }
        }
    }
    let get = |s: &str, k: &str| values.get(&(s.to_string(), k.to_string())).copied();
    Found {
        dark: get("Colors:View", "BackgroundNormal").map(|b| luminance(b) < 0.2),
        background: get("Colors:View", "BackgroundNormal"),
        surface: get("Colors:Window", "BackgroundNormal"),
        elevated: get("Colors:Button", "BackgroundNormal"),
        text: get("Colors:View", "ForegroundNormal"),
        text_secondary: get("Colors:View", "ForegroundInactive"),
        accent: get("General", "AccentColor").or_else(|| get("Colors:Selection", "BackgroundNormal")),
        accent_secondary: get("Colors:View", "ForegroundLink"),
        border: None,
    }
}

/// `@define-color nombre valor;` de gtk.css (nombres de libadwaita y de GTK 3).
#[cfg(any(target_os = "linux", test))]
pub fn from_gtk_css(text: &str) -> Found {
    let mut raw = std::collections::HashMap::new();
    for statement in text.split(';') {
        if let Some(at) = statement.find("@define-color") {
            let rest = statement[at + "@define-color".len()..].trim();
            if let Some((name, value)) = rest.split_once(char::is_whitespace) {
                raw.insert(name.to_string(), value.trim().to_string());
            }
        }
    }
    let resolve = |name: &str| {
        let mut value = raw.get(name)?;
        // Un color puede nombrar a otro (`@accent_color`); se sigue unas pocas veces.
        for _ in 0..4 {
            match value.strip_prefix('@') {
                Some(other) => value = raw.get(other)?,
                None => break,
            }
        }
        parse_color(value)
    };
    let first = |names: &[&str]| names.iter().find_map(|n| resolve(n));
    Found {
        dark: None,
        background: first(&["view_bg_color", "theme_base_color"]),
        surface: first(&["window_bg_color", "theme_bg_color"]),
        elevated: first(&["card_bg_color", "popover_bg_color"]),
        text: first(&["view_fg_color", "theme_text_color", "window_fg_color", "theme_fg_color"]),
        text_secondary: None,
        accent: first(&["accent_bg_color", "accent_color", "theme_selected_bg_color"]),
        accent_secondary: None,
        border: first(&["borders"]),
    }
}

#[cfg(target_os = "linux")]
mod desktop {
    use super::{from_gtk_css, from_kdeglobals, Found};
    use gtk::gio;
    use gtk::glib::{self, ToVariant};
    use std::path::PathBuf;

    pub fn config_dir() -> Option<PathBuf> {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
    }

    fn portal(key: &str) -> Option<glib::Variant> {
        let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE).ok()?;
        let reply = bus
            .call_sync(
                Some("org.freedesktop.portal.Desktop"),
                "/org/freedesktop/portal/desktop",
                "org.freedesktop.portal.Settings",
                "Read",
                Some(&("org.freedesktop.appearance", key).to_variant()),
                None,
                gio::DBusCallFlags::NONE,
                800,
                gio::Cancellable::NONE,
            )
            .ok()?;
        Some(unwrap_variant(reply.child_value(0)))
    }

    /// `Read` devuelve el valor envuelto en dos variantes. Solo se desenvuelve lo que es una variante:
    /// pedírselo a otro tipo llenaba el registro de avisos de GLib.
    pub(super) fn unwrap_variant(mut value: glib::Variant) -> glib::Variant {
        while value.type_() == glib::VariantTy::VARIANT {
            match value.as_variant() {
                Some(inner) => value = inner,
                None => break,
            }
        }
        value
    }

    /// 1 = prefiere oscuro, 2 = prefiere claro.
    fn portal_dark() -> Option<bool> {
        match portal("color-scheme")?.get::<u32>()? {
            1 => Some(true),
            2 => Some(false),
            _ => None,
        }
    }

    fn portal_accent() -> Option<super::Rgb> {
        let (r, g, b) = portal("accent-color")?.get::<(f64, f64, f64)>()?;
        // Fuera de 0..1 significa «sin acento».
        let channel = |v: f64| (0.0..=1.0).contains(&v).then(|| (v * 255.0).round() as u8);
        Some([channel(r)?, channel(g)?, channel(b)?])
    }

    pub fn read() -> Found {
        let config = config_dir();
        let file = |name: &str| config.as_ref().and_then(|d| std::fs::read_to_string(d.join(name)).ok());
        let is_kde = std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|d| d.to_ascii_uppercase().contains("KDE"));
        if is_kde {
            let kde = file("kdeglobals").map(|t| from_kdeglobals(&t)).unwrap_or_default();
            if kde.background.is_some() {
                return kde;
            }
        }
        let mut found = file("gtk-4.0/gtk.css")
            .or_else(|| file("gtk-3.0/gtk.css"))
            .map(|t| from_gtk_css(&t))
            .unwrap_or_default();
        found.dark = portal_dark();
        found.accent = portal_accent().or(found.accent);
        found
    }
}

#[cfg(windows)]
mod desktop {
    use super::Found;
    use std::os::windows::process::CommandExt;

    const NO_WINDOW: u32 = 0x0800_0000;

    fn dword(key: &str, name: &str) -> Option<u32> {
        let out = std::process::Command::new("reg")
            .args(["query", key, "/v", name])
            .creation_flags(NO_WINDOW)
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let hex = text.split_whitespace().last()?.strip_prefix("0x")?;
        u32::from_str_radix(hex, 16).ok()
    }

    pub fn read() -> Found {
        // AccentColor va como AABBGGRR.
        let accent = dword(r"HKCU\Software\Microsoft\Windows\DWM", "AccentColor")
            .map(|v| [(v & 0xff) as u8, ((v >> 8) & 0xff) as u8, ((v >> 16) & 0xff) as u8]);
        let light = dword(r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme");
        Found { dark: light.map(|v| v == 0), accent, ..Found::default() }
    }
}

pub fn current() -> Palette {
    #[cfg(any(target_os = "linux", windows))]
    return palette(&desktop::read());
    #[cfg(not(any(target_os = "linux", windows)))]
    palette(&Found::default())
}

/// Avisa a la interfaz (`system-colors-changed`) cuando cambian los colores del escritorio. Llamar desde el hilo
/// principal (la señal del portal llega por su bucle). En Windows lo detecta la propia interfaz.
#[cfg(target_os = "linux")]
pub fn watch(app: &tauri::AppHandle) {
    use gtk::gio;
    use notify::{RecursiveMode, Watcher};
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::Emitter;

    let (tx, rx) = mpsc::channel::<()>();

    // Señal del portal (claro/oscuro y acento en GNOME y compañía).
    if let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE) {
        let tx = tx.clone();
        #[allow(deprecated)]
        let _ = bus.signal_subscribe(
            Some("org.freedesktop.portal.Desktop"),
            Some("org.freedesktop.portal.Settings"),
            Some("SettingChanged"),
            Some("/org/freedesktop/portal/desktop"),
            Some("org.freedesktop.appearance"),
            gio::DBusSignalFlags::NONE,
            move |_, _, _, _, _, _| {
                let _ = tx.send(());
            },
        );
    }

    // Archivos: kdeglobals y gtk.css. Se vigilan las carpetas porque se reemplazan enteros al cambiar.
    let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        let Ok(event) = event else { return };
        if matches!(event.kind, notify::EventKind::Access(_)) {
            return;
        }
        let ours = event.paths.iter().any(|p| matches!(p.file_name().and_then(|n| n.to_str()), Some("kdeglobals" | "gtk.css")));
        if ours {
            let _ = tx.send(());
        }
    });
    let watcher = watcher.ok().and_then(|mut w| {
        let config = desktop::config_dir()?;
        for dir in [config.clone(), config.join("gtk-4.0"), config.join("gtk-3.0")] {
            if dir.is_dir() {
                let _ = w.watch(&dir, RecursiveMode::NonRecursive);
            }
        }
        Some(w)
    });

    let app = app.clone();
    let _ = std::thread::Builder::new().name("sonora-colors".into()).spawn(move || {
        let _watcher = watcher;
        while rx.recv().is_ok() {
            // Un cambio de tema escribe varios archivos seguidos: se espera a que termine.
            while rx.recv_timeout(Duration::from_millis(400)).is_ok() {}
            let _ = app.emit("system-colors-changed", ());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn el_valor_del_portal_sale_de_sus_dos_envolturas() {
        use gtk::glib::{self, prelude::*};
        let wrapped = glib::Variant::from_variant(&glib::Variant::from_variant(&1u32.to_variant()));
        assert_eq!(desktop::unwrap_variant(wrapped).get::<u32>(), Some(1));
    }

    #[test]
    fn lee_los_formatos_de_color() {
        assert_eq!(parse_color("#475258"), Some([0x47, 0x52, 0x58]));
        assert_eq!(parse_color("#fff;"), Some([255, 255, 255]));
        assert_eq!(parse_color("61,174,233"), Some([61, 174, 233]));
        assert_eq!(parse_color("rgba(10, 20, 30, 0.5)"), Some([10, 20, 30]));
        assert_eq!(parse_color("#é1"), None);
        assert_eq!(parse_color("Enable"), None);
    }

    #[test]
    fn kde_completo_y_gtk_con_referencias() {
        let kde = "[Colors:View]\nBackgroundNormal=20,22,24\nForegroundNormal=#eeeeee\n[Colors:Selection]\nBackgroundNormal=61,174,233\n";
        let found = from_kdeglobals(kde);
        assert_eq!(found.dark, Some(true));
        assert_eq!(found.accent, Some([61, 174, 233]));
        let css = "@define-color accent_color #3584e4;\n@define-color accent_bg_color @accent_color;\n@define-color window_bg_color #fafafa;";
        let found = from_gtk_css(css);
        assert_eq!(found.accent, Some([0x35, 0x84, 0xe4]));
        assert_eq!(found.surface, Some([0xfa, 0xfa, 0xfa]));
    }

    #[test]
    fn el_texto_siempre_se_lee_y_lo_que_falta_se_completa() {
        let poor = Found { background: Some([30, 30, 30]), text: Some([70, 70, 70]), accent: Some([40, 40, 45]), ..Found::default() };
        for found in [poor, Found::default(), Found { dark: Some(false), ..Found::default() }, Found { dark: Some(false), background: Some([0, 0, 0]), ..Found::default() }] {
            let p = palette(&found);
            let c = |s: &str| parse_color(s).unwrap();
            for ground in [&p.colors.background, &p.colors.surface, &p.colors.surface_elevated] {
                assert!(contrast(c(&p.colors.text_primary), c(ground)) >= 4.5, "{found:?}");
                assert!(contrast(c(&p.colors.text_secondary), c(ground)) >= 4.5, "{found:?}");
            }
            assert!(contrast(c(&p.colors.accent), c(&p.colors.background)) >= 3.0, "{found:?}");
        }
        // Un fondo que no va con el claro/oscuro pedido no se usa.
        assert_eq!(palette(&Found { dark: Some(false), background: Some([0, 0, 0]), ..Found::default() }).colors.background, "#f5f3ef");
    }
}
