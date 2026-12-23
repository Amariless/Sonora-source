pub mod scanner;

use rusqlite::Connection;
use std::path::Path;

/// Abre la base de la biblioteca. Si el archivo está dañado (corte de luz, disco lleno, una
/// copia a medias), la app NO puede quedar sin arrancar: se aparta el archivo dañado como
/// `library.dañada-<fecha>.sqlite3` (por si se quiere rescatar algo) y se empieza con una base
/// nueva; la biblioteca se vuelve a escanear sola. Se pierden solo lo escaneado, el historial de
/// reproducciones y las playlists inteligentes guardadas en la base — no las canciones.
pub fn open(db_path: &Path) -> anyhow::Result<Connection> {
    match open_checked(db_path) {
        Ok(conn) => Ok(conn),
        Err(first) if db_path.exists() => {
            log::error!("La base de la biblioteca no se pudo abrir ({first:#}); se aparta y se crea una nueva.");
            quarantine(db_path);
            open_checked(db_path)
        }
        Err(e) => Err(e),
    }
}

fn open_checked(db_path: &Path) -> anyhow::Result<Connection> {
    let conn = Connection::open(db_path)?;
    // Un solo hilo escribe a la vez, pero por si un escaneo y una consulta se cruzan: esperar un
    // poco en vez de fallar con "database is locked".
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    // Una base dañada a veces abre bien y falla recién al leer; `quick_check` lo detecta al arrancar.
    let verdict: String = conn.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    if verdict != "ok" {
        anyhow::bail!("la verificación de la base dijo: {verdict}");
    }
    conn.execute_batch(include_str!("schema.sql"))?;
    migrate(&conn)?;
    register_search(&conn)?;
    Ok(conn)
}

/// Texto para comparar en las búsquedas: sin mayúsculas ni tildes («Corazón» = «corazon»). La interfaz hace lo
/// mismo en las vistas que filtran solas (src/lib/text-search.ts).
pub fn fold(text: &str) -> String {
    // La mayoría de los textos no lleva tildes: así buscar en una biblioteca grande cuesta un tercio.
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    text.chars()
        .flat_map(char::to_lowercase)
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c)) // tildes escritas como carácter aparte
        .map(|c| match c {
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
            'é' | 'è' | 'ê' | 'ë' | 'ē' | 'ė' | 'ę' | 'ě' => 'e',
            'í' | 'ì' | 'î' | 'ï' | 'ī' | 'į' => 'i',
            'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'ō' | 'ő' => 'o',
            'ú' | 'ù' | 'û' | 'ü' | 'ū' | 'ů' | 'ű' | 'ų' => 'u',
            'ñ' | 'ń' | 'ň' => 'n',
            'ç' | 'ć' | 'č' => 'c',
            'ý' | 'ÿ' => 'y',
            'š' | 'ś' => 's',
            'ž' | 'ź' | 'ż' => 'z',
            other => other,
        })
        .collect()
}

/// `sonora_match(búsqueda_ya_plegada, título, artista, álbum)`: cierto si CADA palabra aparece en alguno de los
/// tres campos, en cualquier orden. Una búsqueda vacía acepta todo (también las canciones sin etiquetas).
fn register_search(conn: &Connection) -> rusqlite::Result<()> {
    use rusqlite::functions::FunctionFlags;
    conn.create_scalar_function(
        "sonora_match",
        4,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            let query = ctx.get_raw(0).as_str().unwrap_or("");
            if query.trim().is_empty() {
                return Ok(true);
            }
            // El separador evita que una palabra «cruce» de un campo al siguiente.
            let mut haystack = String::new();
            for i in 1..4 {
                haystack.push_str(ctx.get_raw(i).as_str().unwrap_or(""));
                haystack.push('\n');
            }
            let haystack = fold(&haystack);
            Ok(query.split_whitespace().all(|word| haystack.contains(word)))
        },
    )
}

/// Aparta la base (y sus archivos -wal / -shm) con un nombre que no pisa nada.
fn quarantine(db_path: &Path) {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let dir = db_path.parent().unwrap_or_else(|| Path::new("."));
    let target = dir.join(format!("library.dañada-{stamp}.sqlite3"));
    if std::fs::rename(db_path, &target).is_err() {
        // Si no se puede mover (permisos, otro programa lo tiene abierto), al menos borrarlo para poder arrancar.
        let _ = std::fs::remove_file(db_path);
    }
    for ext in ["sqlite3-wal", "sqlite3-shm"] {
        let _ = std::fs::remove_file(db_path.with_extension(ext));
    }
}

/// `CREATE TABLE IF NOT EXISTS` en schema.sql no hace nada si la tabla ya
/// existe pero le falta una columna nueva (una base de una versión anterior
/// de Sonora) — a diferencia de agregar una tabla nueva entera (que sí
/// funciona sola), agregar una COLUMNA a `tracks` necesita este paso
/// aparte. Primera vez que hace falta en este proyecto (punto 5, ronda H).
fn migrate(conn: &Connection) -> anyhow::Result<()> {
    let has_embedded_rating: bool = conn
        .prepare("PRAGMA table_info(tracks)")?
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|name| name == "embedded_rating");
    if !has_embedded_rating {
        conn.execute("ALTER TABLE tracks ADD COLUMN embedded_rating INTEGER", [])?;
    }
    fill_missing_titles(conn)?;
    Ok(())
}

/// Las canciones sin etiquetas guardadas por versiones anteriores quedaron sin título; el escaneo rápido no
/// vuelve a leer un archivo que no cambió, así que se completan acá.
fn fill_missing_titles(conn: &Connection) -> anyhow::Result<()> {
    let missing: Vec<(i64, String)> = conn
        .prepare("SELECT id, path FROM tracks WHERE title IS NULL OR TRIM(title) = ''")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .filter_map(|r| r.ok())
        .collect();
    for (id, path) in missing {
        if let Some(title) = crate::library::metadata::title_from_file(Path::new(&path)) {
            conn.execute("UPDATE tracks SET title = ?1 WHERE id = ?2", rusqlite::params![title, id])?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Una canción sin ninguna etiqueta tiene que entrar en la biblioteca, salir en la lista y poder buscarse.
    #[test]
    fn una_cancion_sin_etiquetas_aparece_en_la_biblioteca() {
        let dir = std::env::temp_dir().join(format!("sonora-sin-etiquetas-{}", std::process::id()));
        let music = dir.join("musica");
        std::fs::create_dir_all(&music).unwrap();
        // Un WAV mínimo (mono, 16 bits, 0,1 s de silencio): sin título, artista ni álbum.
        let data = vec![0u8; 1600];
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&8000u32.to_le_bytes());
        wav.extend_from_slice(&16000u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
        wav.extend_from_slice(&data);
        std::fs::write(music.join("Mi cancion.wav"), wav).unwrap();

        let db = std::sync::Mutex::new(open(&dir.join("library.sqlite3")).unwrap());
        scanner::scan_library(&db, &[music.clone()], &dir.join("covers"), false, 0, |_| {}).unwrap();

        let find = |conn: &Connection, pattern: &str| -> Vec<Option<String>> {
            conn.prepare(&format!("SELECT title FROM tracks WHERE {}", crate::commands::SEARCH_FILTER))
                .unwrap()
                .query_map([pattern], |r| r.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect()
        };
        let conn = db.lock().unwrap();
        assert_eq!(find(&conn, ""), vec![Some("Mi cancion".to_string())]);
        assert_eq!(find(&conn, &fold("CANCIÓN mi")).len(), 1, "sin tildes ni orden");
        assert_eq!(find(&conn, "cancion otra").len(), 0, "tienen que estar todas las palabras");

        // Una base de una versión anterior, con el título vacío: se completa al abrir.
        conn.execute("UPDATE tracks SET title = NULL", []).unwrap();
        assert_eq!(find(&conn, "").len(), 1, "sin título igual tiene que salir en la lista");
        migrate(&conn).unwrap();
        assert_eq!(find(&conn, ""), vec![Some("Mi cancion".to_string())]);
        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn una_base_dañada_se_aparta_y_la_app_arranca_con_una_nueva() {
        let dir = std::env::temp_dir().join(format!("sonora-db-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("library.sqlite3");
        std::fs::write(&path, b"esto no es una base de datos de sqlite, es basura".repeat(50)).unwrap();
        let conn = open(&path).expect("debe abrir con una base nueva");
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
        let apartados = std::fs::read_dir(&dir).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().contains("dañada")).count();
        assert_eq!(apartados, 1, "el archivo dañado queda guardado aparte");
        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn una_base_sana_se_abre_dos_veces_sin_perder_nada() {
        let dir = std::env::temp_dir().join(format!("sonora-db-ok-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("library.sqlite3");
        {
            let c = open(&path).unwrap();
            c.execute("INSERT INTO tracks (path, file_mtime, file_size, date_added_at) VALUES ('/a.mp3', 1, 1, 1)", []).unwrap();
        }
        let c = open(&path).unwrap();
        let n: i64 = c.query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        drop(c);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
