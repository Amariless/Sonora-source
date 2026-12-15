fn main() {
    embed_headphone_eq_profiles();
    embed_sharing_keys();

    // Bug real (reporte del usuario): pantalla completa nativa
    // (native_fullscreen.rs) ligeramente más chica que el monitor, con un
    // borde por donde se colaba lo que hubiera atrás. `tauri_build::build()`
    // (la versión sin argumentos, la que había acá antes) usa el manifiesto
    // de Windows por DEFECTO de Tauri, que no declara nada de DPI — deja
    // que la app quede "DPI-aware" únicamente por una llamada en tiempo de
    // ejecución que tao hace sola (`SetProcessDpiAwarenessContext`), y esa
    // llamada es exactamente el tipo de cosa que Windows puede pisar en
    // silencio con su propio modo de compatibilidad "escalado por bitmap"
    // para un .exe sin firmar que corre copiado a mano en vez de instalado
    // (ver CLAUDE.md — así se distribuye Sonora). `windows-app-manifest.xml`
    // (al lado de este archivo) declara `dpiAwareness`/`dpiAware`
    // directamente en el manifiesto EMBEBIDO del .exe — eso es lo único que
    // realmente le saca a Windows la posibilidad de aplicar ese modo de
    // compatibilidad.
    //
    // Bug real pisado haciendo esto: `tauri_winres::WindowsResource::set_manifest`
    // (lo que `app_manifest(...)` usa por detrás) mete el contenido del XML
    // en el `.rc` generado línea por línea, cada una como un string literal
    // ANSI separado (`"linea1"` / `"linea2"` / ...) — NO como UTF-8. Un
    // comentario en español con tildes/rayas en `windows-app-manifest.xml`
    // rompía esa codificación y corrompía el recurso entero: la app dejaba
    // de abrir con "la configuración en paralelo no es correcta" /
    // "sintaxis XML no válida en la línea 1" (visible en el Visor de
    // eventos > Aplicación, origen "SideBySide"). `windows-app-manifest.xml`
    // tiene que quedarse en ASCII puro — cualquier explicación en español
    // va acá en build.rs, no en el XML.
    tauri_build::try_build(
        tauri_build::Attributes::new().windows_attributes(
            tauri_build::WindowsAttributes::new().app_manifest(include_str!("windows-app-manifest.xml")),
        ),
    )
    .expect("fallo tauri_build::try_build");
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

/// Claves de la app para compartir lo escuchado: el archivo local si existe, o nada (ver `scrobble.rs`).
fn embed_sharing_keys() {
    println!("cargo:rerun-if-changed=sharing-keys.json");
    let text = std::fs::read_to_string("sharing-keys.json").unwrap_or_else(|_| "{}".into());
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR no está seteado durante el build");
    std::fs::write(std::path::Path::new(&out_dir).join("sharing-keys.json"), text).expect("no se pudo copiar sharing-keys.json");
}
