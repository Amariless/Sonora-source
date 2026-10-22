//! Carga los perfiles de EQ por modelo de auricular (formato AutoEq, ver
//! `tools/fetch_autoeq_profiles.py`) desde el directorio de recursos de la
//! app, y hace un match difuso contra el nombre de dispositivo que reporta
//! el sistema operativo (ej. "Auriculares Sony WH-1000XM4 Hands-Free AG
//! Audio" en Windows) contra el nombre de archivo del perfil.

use crate::audio::eq::EqProfile;
use std::fs;
use std::path::Path;

/// Punto 22 (novena ronda): los perfiles base (AutoEq, ver
/// tools/fetch_autoeq_profiles.py) quedan EMBEBIDOS en el binario en tiempo
/// de compilación (ver build.rs) — no dependen de que exista una carpeta de
/// recursos al lado del .exe, que es justo lo que fallaba antes con el
/// flujo de distribución real de esta app (.exe copiado a mano, sin pasar
/// por el instalador que arma esa carpeta).
const EMBEDDED_PROFILES_JSON: &str = include_str!(concat!(env!("OUT_DIR"), "/headphone_eq_profiles.json"));

fn load_embedded_profiles() -> Vec<EqProfile> {
    serde_json::from_str(EMBEDDED_PROFILES_JSON).unwrap_or_default()
}

/// Perfiles disponibles: los embebidos de fábrica + cualquier archivo
/// adicional que el usuario haya agregado a mano en su propia carpeta de
/// datos (mismo formato) — así alguien puede sumar un perfil propio sin
/// tener que recompilar la app.
pub fn load_all_profiles(user_profiles_dir: &Path) -> Vec<EqProfile> {
    let mut out = load_embedded_profiles();
    if let Ok(entries) = fs::read_dir(user_profiles_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(text) = fs::read_to_string(&path) {
                if let Ok(profile) = serde_json::from_str::<EqProfile>(&text) {
                    if !out.iter().any(|p: &EqProfile| p.name == profile.name) {
                        out.push(profile);
                    }
                }
            }
        }
    }
    out
}

/// Normaliza un nombre de dispositivo/modelo para comparar de forma
/// tolerante a mayúsculas, guiones, "Hands-Free AG Audio", etc.
fn normalize(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// Encuentra el mejor perfil para un nombre de dispositivo dado, con un
/// simple criterio de "el nombre del perfil normalizado está contenido en
/// el nombre del dispositivo normalizado (o viceversa)". Es deliberadamente
/// simple: para un match más fino (ej. por VID/PID de Bluetooth) hace falta
/// un dataset adicional que AutoEq no expone.
pub fn best_match<'a>(device_name: &str, profiles: &'a [EqProfile]) -> Option<&'a EqProfile> {
    let device_norm = normalize(device_name);
    profiles
        .iter()
        .filter(|p| {
            let profile_norm = normalize(&p.name);
            // Hallazgo (auditoría): sin un largo mínimo, un perfil con
            // nombre corto (ej. "AKG K" tras normalizar) podía "matchear"
            // por substring contra casi cualquier nombre de dispositivo que
            // compartiera esos pocos caracteres — falso positivo. 5
            // caracteres es un umbral simple que descarta esos casos sin
            // complicar el criterio.
            profile_norm.len() >= 5 && (device_norm.contains(&profile_norm) || profile_norm.contains(&device_norm))
        })
        .max_by_key(|p| normalize(&p.name).len()) // preferir el match más específico/largo
}
