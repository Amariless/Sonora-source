fn main() {
    embed_headphone_eq_profiles();
    tauri_build::build()
}

/// Punto 22 (novena ronda), bug real: los perfiles de AutoEq por auricular
/// (eq_profiles/headphones/*.json) se copiaban al directorio de datos del
/// usuario leyendo `app.path().resource_dir()` en tiempo de ejecución — pero
/// esta app NO se distribuye instalada de verdad (ver CLAUDE.md: se copia el
/// .exe a mano, sin pasar por el instalador NSIS que es lo único que
/// realmente empaqueta la carpeta de recursos al lado del ejecutable). Con
/// --no-bundle, resource_dir() no tiene ningún "eq_profiles" real esperando
/// del otro lado — de ahí que la lista quedara vacía en la práctica. En vez
/// de depender de que algún día se use el instalador, se empaquetan los
/// perfiles DIRECTO ADENTRO DEL BINARIO en tiempo de compilación (ver
/// audio/device_profiles.rs) — funcionan sin importar cómo se distribuya el
/// .exe después.
fn embed_headphone_eq_profiles() {
    let dir = std::path::Path::new("eq_profiles/headphones");
    println!("cargo:rerun-if-changed={}", dir.display());

    let mut jsons = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            if let Ok(text) = std::fs::read_to_string(&path) {
                // Validar que cada archivo sea JSON de verdad antes de
                // meterlo en el array combinado — un solo archivo corrupto
                // no debe romper el parseo de TODOS los demás en runtime.
                if serde_json::from_str::<serde_json::Value>(&text).is_ok() {
                    jsons.push(text);
                }
            }
        }
    }

    let combined = format!("[{}]", jsons.join(","));
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR no está seteado durante el build");
    let dest = std::path::Path::new(&out_dir).join("headphone_eq_profiles.json");
    std::fs::write(dest, combined).expect("no se pudo escribir el bundle de perfiles de EQ generado");
}
