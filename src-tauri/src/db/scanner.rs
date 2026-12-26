//! Escaneo de librería pensado para ser rápido con muchos archivos:
//!
//! 1. Recorrido con `walkdir` filtrando por extensiones de audio soportadas.
//! 2. Para cada archivo, se compara (mtime, tamaño) contra lo que ya hay en
//!    la base de datos. Si coincide, se salta por completo (no se vuelve a
//!    leer el archivo ni sus tags) — esto es lo que hace que un re-escaneo
//!    de una librería de 50k+ canciones sea de segundos y no minutos.
//! 3. Solo los archivos nuevos o modificados pasan por `metadata::read_metadata`.
//! 4. Los archivos que ya no existen en disco se eliminan de la base.
//!
//! El escaneo corre en un hilo aparte (ver `commands.rs`) y reporta progreso
//! a la UI vía eventos de Tauri, para no bloquear la interfaz.

use crate::library::metadata::{self, TrackMetadata};
use rusqlite::{params, Connection};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use walkdir::WalkDir;

pub const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "wav", "aac", "m4a", "ogg", "oga", "mp2", "opus", "wma", "alac", "aiff", "ape", "dsf",
];

pub struct ScanProgress {
    pub scanned: usize,
    pub added_or_updated: usize,
    pub removed: usize,
    pub total_candidates: usize,
}

pub fn scan_library<F: FnMut(ScanProgress)>(
    // Hallazgo de auditoría (crítico): antes esto recibía la conexión ya
    // tomada (`&mut Connection`) y la mantenía así durante TODO el escaneo
    // (una transacción, un lock del mutex de `AppState.db`) — cualquier
    // otro comando que necesitara la base (`list_tracks`, el que corre en
    // cada tecleo de búsqueda) quedaba bloqueado hasta que el escaneo
    // completo terminara. Ahora recibe el `Mutex` en sí y lo toma/suelta
    // por lotes chicos (ver `BATCH_SIZE` más abajo): cada lote abre su
    // propia transacción, hace commit, y recién ahí suelta el lock — una
    // búsqueda del usuario nunca espera más que el tiempo de un lote.
    db: &Mutex<Connection>,
    library_roots: &[PathBuf],
    cover_cache_dir: &Path,
    // Punto M-1 (segunda ronda): algunos programas de edición de tags
    // preservan a propósito la fecha de modificación del archivo al
    // reescribir metadata (para no confundir herramientas de sync/backup) —
    // en esos casos (mtime, tamaño) sin cambios es una señal falsa de "nada
    // cambió", y el escaneo incremental normal nunca nota la edición. Esta
    // opción salta ese atajo e igual relee la metadata de cada archivo.
    force_full_reread: bool,
    // Punto 108 (bloque de personalización): archivos por debajo de este
    // tamaño se ignoran del todo (ni se indexan ni quedan en la base) — 0
    // desactiva el filtro. Pensado para jingles/efectos/notificaciones
    // sueltas que a veces terminan en la misma carpeta que la música real.
    min_file_size_bytes: u64,
    mut on_progress: F,
) -> anyhow::Result<()> {
    // 1) Recolectar candidatos de todas las carpetas raíz configuradas.
    // Con los datos que ya trae el recorrido: en Windows volver a pedirlos abre cada archivo.
    let mut candidates: Vec<(PathBuf, Option<std::fs::Metadata>)> = Vec::new();
    // Si alguna carpeta no se pudo recorrer entera (disco externo/red sin
    // montar, permisos), lo que "no apareció" NO significa que se borró: en
    // ese caso no se limpia nada de la base (ver más abajo). Sin esto, abrir
    // la app con el USB desconectado borraba toda la biblioteca, con sus
    // reproducciones y su lugar en las playlists.
    let mut scan_complete = true;
    // Carpetas donde no se halló ni una canción (un recurso de red desmontado suele dejar la carpeta vacía):
    // lo que la base tenga ahí no se borra, aunque otras carpetas sí tengan canciones.
    // Aquí van también los enlaces rotos (apuntan a un disco que no está): tampoco se borra lo de debajo.
    let mut protected: Vec<PathBuf> = Vec::new();
    let real_roots: Vec<PathBuf> = library_roots.iter().filter_map(|r| r.canonicalize().ok()).collect();
    for root in library_roots {
        let before = candidates.len();
        if !root.is_dir() {
            scan_complete = false;
            continue;
        }
        // Se siguen los enlaces (hay quien arma su carpeta de música con ellos); los que apuntan a algo que ya
        // está dentro de la biblioteca se saltan, para no listar lo mismo dos veces.
        let walker = WalkDir::new(root)
            .follow_links(true)
            .into_iter()
            .filter_entry(|e| {
                !(e.depth() > 0
                    && e.path_is_symlink()
                    && e.path().canonicalize().is_ok_and(|real| real_roots.iter().any(|r| real.starts_with(r))))
            })
            .filter_map(|e| match e {
                Ok(entry) => Some(entry),
                Err(err) => {
                    if err.loop_ancestor().is_none() {
                        match (err.path(), err.io_error().map(|io| io.kind())) {
                            (Some(path), Some(std::io::ErrorKind::NotFound)) => protected.push(path.to_path_buf()),
                            _ => scan_complete = false,
                        }
                    }
                    None
                }
            });
        for entry in walker {
            if !entry.file_type().is_file() {
                continue;
            }
            let ext = entry
                .path()
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase());
            if let Some(ext) = ext {
                if AUDIO_EXTENSIONS.contains(&ext.as_str()) {
                    let fs_meta = entry.metadata().ok();
                    if fs_meta.as_ref().is_some_and(|m| m.len() < min_file_size_bytes) {
                        continue;
                    }
                    // Un nombre que no es texto válido (discos viejos en latin1) no se puede guardar tal cual: la
                    // canción aparecería en la lista y no sonaría. Se anota para que se sepa por qué no está.
                    if entry.path().to_str().is_none() {
                        log::warn!("No se agregó '{}': el nombre del archivo no es texto válido (renómbralo).", entry.path().display());
                        continue;
                    }
                    candidates.push((entry.path().to_path_buf(), fs_meta));
                }
            }
        }
        if candidates.len() == before {
            protected.push(root.clone());
        }
    }

    let total_candidates = candidates.len();
    let mut scanned = 0usize;
    let mut added_or_updated = 0usize;
    // Punto M-4: antes era un Vec — .contains() sobre él es O(n), así que
    // el paso de limpieza de abajo (un .contains() por cada fila ya en
    // la base) terminaba siendo O(n²) sobre el tamaño de la librería.
    // Con librerías grandes (la razón de ser de este módulo) esto solo
    // no se notaba porque nada lo había medido — un HashSet lo deja en
    // O(n) sin cambiar ningún comportamiento.
    let mut seen_paths: HashSet<String> = HashSet::with_capacity(candidates.len());

    // Tamaño de lote: bastante grande como para no perder el rendimiento
    // de hacer todo en una sola transacción (ver comentario en la firma de
    // la función), bastante chico como para que ninguna búsqueda del
    // usuario espere más que el tiempo de leer tags de ~100 archivos.
    const BATCH_SIZE: usize = 100;

    // Carpetas ya miradas en busca de una imagen de portada suelta (una vez por carpeta y escaneo).
    let mut folder_images: std::collections::HashMap<PathBuf, bool> = Default::default();
    // La portada de cada carpeta ya guardada en la caché. Sin esto, cada canción sin portada volvía a leer la carpeta
    // entera (y la imagen): con miles en una sola, el escaneo crecía con el cuadrado.
    let mut folder_covers: std::collections::HashMap<PathBuf, Option<String>> = Default::default();

    let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2).clamp(1, 6);

    for batch in candidates.chunks(BATCH_SIZE) {
        // a) Cuáles cambiaron (consulta rápida, con el candado).
        let mut changed: Vec<Changed> = Vec::new();
        {
            let conn = db.lock().unwrap_or_else(|e| e.into_inner());
            let mut check_stmt = conn.prepare("SELECT file_mtime, file_size, cover_cache_path FROM tracks WHERE path = ?1")?;
            for (path, fs_meta) in batch {
                scanned += 1;
                let path_str = path.to_string_lossy().to_string();
                seen_paths.insert(path_str.clone());

                let Some(fs_meta) = fs_meta else { continue }; // desapareció justo ahora: se limpiará en el paso 2
                let mtime = fs_meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                let size = fs_meta.len() as i64;

                let existing: Option<(i64, i64, Option<String>)> = check_stmt
                    .query_row(params![path_str], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                    .ok();
                if let Some((db_mtime, db_size, db_cover)) = &existing {
                    if !force_full_reread && *db_mtime == mtime && *db_size == size {
                        // Sin cambios, no releer tags. Salvo que no tenga portada y en su carpeta haya una imagen.
                        let new_folder_cover = db_cover.is_none()
                            && path.parent().is_some_and(|dir| {
                                *folder_images
                                    .entry(dir.to_path_buf())
                                    .or_insert_with(|| metadata::folder_image(dir).is_some())
                            });
                        if !new_folder_cover {
                            continue;
                        }
                    }
                }
                changed.push(Changed { path, mtime, size, old_cover: existing.and_then(|e| e.2) });
            }
        }

        // b) Leer etiquetas y portadas sin el candado (las búsquedas no esperan) y repartido entre núcleos.
        let read: Vec<Option<(TrackMetadata, Option<String>)>> = std::thread::scope(|scope| {
            let per_worker = changed.len().div_ceil(workers).max(1);
            let handles: Vec<_> = changed
                .chunks(per_worker)
                .map(|part| (part.len(), scope.spawn(move || part.iter().map(|c| read_one(c.path, cover_cache_dir)).collect::<Vec<_>>())))
                .collect();
            handles
                .into_iter()
                .flat_map(|(len, h)| h.join().unwrap_or_else(|_| (0..len).map(|_| None).collect()))
                .collect()
        });

        // Las que no traen portada toman la imagen de su carpeta.
        let read: Vec<_> = changed
            .iter()
            .zip(read)
            .map(|(c, result)| {
                result.map(|(meta, cover_path)| {
                    let cover_path = cover_path.or_else(|| {
                        let dir = c.path.parent()?.to_path_buf();
                        folder_covers
                            .entry(dir)
                            .or_insert_with(|| metadata::folder_cover(c.path).and_then(|cover| save(&cover, cover_cache_dir)))
                            .clone()
                    });
                    (meta, cover_path)
                })
            })
            .collect();

        // c) Guardar el lote en una transacción.
        if !changed.is_empty() {
            let mut conn = db.lock().unwrap_or_else(|e| e.into_inner());
            let tx = conn.transaction()?;
            for (c, result) in changed.iter().zip(read) {
                let Some((meta, cover_path)) = result else { continue };
                upsert_track(&tx, &meta, c.mtime, c.size, cover_path.clone())?;
                if let Some(old) = &c.old_cover {
                    if cover_path.as_ref() != Some(old) {
                        remove_cover_if_unused(&tx, old);
                    }
                }
                added_or_updated += 1;
            }
            tx.commit()?;
        }
        on_progress(ScanProgress {
            scanned,
            added_or_updated,
            removed: 0,
            total_candidates,
        });
    }

    // 2) Eliminar de la base los que ya no están en disco — lock aparte,
    // corto, después de que `seen_paths` ya está completo.
    {
        let mut conn = db
            .lock()
            .map_err(|_| anyhow::anyhow!("el mutex de la base de datos quedó envenenado"))?;
        let tx = conn.transaction()?;
        let mut removed = 0usize;
        {
            let mut existing_paths_stmt = tx.prepare("SELECT path, cover_cache_path FROM tracks")?;
            let all_db_rows: Vec<(String, Option<String>)> = existing_paths_stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?
                .filter_map(|r| r.ok())
                .collect();

            for (db_path, cover_cache_path) in all_db_rows {
                let in_protected = protected.iter().any(|r| Path::new(&db_path).starts_with(r));
                if scan_complete && total_candidates > 0 && !in_protected && !seen_paths.contains(&db_path) {
                    tx.execute("DELETE FROM tracks WHERE path = ?1", params![db_path])?;
                    // La portada se borra solo si ninguna otra canción la usa (se comparten por contenido).
                    if let Some(cover_path) = cover_cache_path {
                        remove_cover_if_unused(&tx, &cover_path);
                    }
                    removed += 1;
                }
            }
        }
        tx.commit()?;

        on_progress(ScanProgress {
            scanned,
            added_or_updated,
            removed,
            total_candidates,
        });
    }

    Ok(())
}

/// Un archivo nuevo o modificado que hay que leer.
struct Changed<'a> {
    path: &'a PathBuf,
    mtime: i64,
    size: i64,
    old_cover: Option<String>,
}

fn save(cover: &metadata::Cover, cache_dir: &Path) -> Option<String> {
    metadata::save_cover(cover, cache_dir).ok().map(|p| p.to_string_lossy().to_string())
}

/// Lee un archivo (etiquetas, portada a la caché y letra sincronizada embebida). `None` si no se pudo.
fn read_one(path: &Path, cover_cache_dir: &Path) -> Option<(TrackMetadata, Option<String>)> {
    match metadata::read_for_scan(path) {
        Ok((meta, cover)) => {
            let cover_path = cover.and_then(|c| save(&c, cover_cache_dir));
            crate::lyrics::migrate_synced_on_scan(path);
            Some((meta, cover_path))
        }
        Err(e) => {
            // Archivo corrupto o no soportado: queda anotado para saber por qué "no aparece".
            log::warn!("No se agregó '{}' a la biblioteca: {e}", path.display());
            None
        }
    }
}

/// Borra un archivo de la caché de portadas si ya ninguna canción lo usa.
pub fn remove_cover_if_unused(conn: &Connection, cover_path: &str) {
    let used = conn
        .query_row("SELECT 1 FROM tracks WHERE cover_cache_path = ?1 LIMIT 1", params![cover_path], |_| Ok(()))
        .is_ok();
    if !used {
        let _ = std::fs::remove_file(cover_path);
    }
}

fn upsert_track(
    conn: &Connection,
    meta: &TrackMetadata,
    mtime: i64,
    size: i64,
    cover_path: Option<String>,
) -> anyhow::Result<()> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;

    conn.execute(
        "INSERT INTO tracks (
            path, title, artist, album, album_artist, year, genre,
            track_number, disc_number, duration_secs, sample_rate, bit_depth,
            channels, bitrate_kbps, has_cover, cover_cache_path,
            file_mtime, file_size, date_added_at, embedded_rating
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20
        )
        ON CONFLICT(path) DO UPDATE SET
            title=excluded.title, artist=excluded.artist, album=excluded.album,
            album_artist=excluded.album_artist, year=excluded.year, genre=excluded.genre,
            track_number=excluded.track_number, disc_number=excluded.disc_number,
            duration_secs=excluded.duration_secs, sample_rate=excluded.sample_rate,
            bit_depth=excluded.bit_depth, channels=excluded.channels,
            bitrate_kbps=excluded.bitrate_kbps, has_cover=excluded.has_cover,
            cover_cache_path=excluded.cover_cache_path,
            file_mtime=excluded.file_mtime, file_size=excluded.file_size,
            embedded_rating=excluded.embedded_rating",
        params![
            meta.path,
            meta.title,
            meta.artist,
            meta.album,
            meta.album_artist,
            meta.year,
            meta.genre,
            meta.track_number,
            meta.disc_number,
            meta.duration_secs,
            meta.sample_rate,
            meta.bit_depth,
            meta.channels,
            meta.bitrate_kbps,
            meta.has_embedded_cover as i32,
            cover_path,
            mtime,
            size,
            now,
            meta.embedded_rating,
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod bench {
    /// Medición a mano: `SONORA_BENCH_DIR=<música> SONORA_BENCH_OUT=<carpeta vacía> cargo test --release --lib -- --ignored escaneo_medido --nocapture`
    #[test]
    #[ignore]
    fn escaneo_medido() {
        let (Ok(dir), Ok(out)) = (std::env::var("SONORA_BENCH_DIR"), std::env::var("SONORA_BENCH_OUT")) else { return };
        let out = std::path::PathBuf::from(out);
        std::fs::create_dir_all(&out).unwrap();
        let db = std::sync::Mutex::new(crate::db::open(&out.join("library.sqlite3")).unwrap());
        let covers = out.join("cover_cache");
        for pass in ["primero", "segundo"] {
            let t = std::time::Instant::now();
            super::scan_library(&db, &[dir.clone().into()], &covers, false, 0, |_| {}).unwrap();
            eprintln!("escaneo {pass}: {:?}", t.elapsed());
        }
        let n: i64 = db.lock().unwrap().query_row("SELECT count(*) FROM tracks", [], |r| r.get(0)).unwrap();
        let (mut files, mut bytes) = (0u64, 0u64);
        for e in std::fs::read_dir(&covers).into_iter().flatten().flatten() {
            files += 1;
            bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
        }
        eprintln!("canciones: {n}; portadas: {files} archivos, {} MB", bytes / 1_000_000);
    }
}

#[cfg(test)]
mod casos_raros {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    fn wav(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let spec = hound::WavSpec { channels: 1, sample_rate: 8000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
        let mut w = hound::WavWriter::create(path, spec).unwrap();
        for _ in 0..800 {
            w.write_sample(0i16).unwrap();
        }
        w.finalize().unwrap();
    }

    fn scan(db: &Mutex<rusqlite::Connection>, covers: &Path, roots: &[PathBuf]) -> Vec<String> {
        super::scan_library(db, roots, covers, false, 0, |_| {}).unwrap();
        let conn = db.lock().unwrap();
        let mut stmt = conn.prepare("SELECT path FROM tracks ORDER BY path").unwrap();
        let paths = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap().filter_map(|r| r.ok()).collect();
        paths
    }

    fn setup() -> (PathBuf, Mutex<rusqlite::Connection>) {
        let dir = std::env::temp_dir().join(format!("sonora-casos-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = Mutex::new(crate::db::open(&dir.join("library.sqlite3")).unwrap());
        (dir, db)
    }

    #[test]
    fn una_carpeta_de_red_desmontada_no_borra_sus_canciones() {
        let (dir, db) = setup();
        let (local, red) = (dir.join("local"), dir.join("red"));
        wav(&local.join("a.wav"));
        wav(&red.join("Disco/b.wav"));
        let roots = [local.clone(), red.clone()];
        assert_eq!(scan(&db, &dir.join("covers"), &roots).len(), 2);
        // Desmontada: queda la carpeta vacía (el punto de montaje).
        std::fs::remove_dir_all(red.join("Disco")).unwrap();
        assert_eq!(scan(&db, &dir.join("covers"), &roots).len(), 2);
        // O desaparece del todo.
        std::fs::remove_dir(&red).unwrap();
        assert_eq!(scan(&db, &dir.join("covers"), &roots).len(), 2);
        // En una carpeta que sí tiene música, lo borrado se quita como siempre.
        wav(&red.join("c.wav"));
        let after = scan(&db, &dir.join("covers"), &roots);
        assert!(after.iter().any(|p| p.ends_with("c.wav")) && !after.iter().any(|p| p.ends_with("b.wav")), "{after:?}");
        drop(db); // Windows no borra un archivo abierto
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn la_imagen_de_la_carpeta_sirve_de_portada() {
        let (dir, db) = setup();
        let disc = dir.join("music/Disco");
        wav(&disc.join("a.wav"));
        let roots = [dir.join("music")];
        let cover = |db: &Mutex<rusqlite::Connection>| -> Option<String> {
            db.lock().unwrap().query_row("SELECT cover_cache_path FROM tracks", [], |r| r.get(0)).unwrap()
        };
        scan(&db, &dir.join("covers"), &roots);
        assert_eq!(cover(&db), None);
        // Se añade después: la canción no cambió, pero el siguiente escaneo la toma.
        std::fs::write(disc.join("Folder.PNG"), b"imagen").unwrap();
        std::fs::write(disc.join("otra.jpg"), b"no es la portada").unwrap();
        scan(&db, &dir.join("covers"), &roots);
        let saved = cover(&db).expect("portada de la carpeta");
        assert!(saved.ends_with(".png"), "{saved}");
        assert_eq!(std::fs::read(&saved).unwrap(), b"imagen");
        // Dos canciones nuevas de la misma carpeta comparten la portada guardada.
        wav(&disc.join("b.wav"));
        wav(&disc.join("c.wav"));
        scan(&db, &dir.join("covers"), &roots);
        let same: i64 = db.lock().unwrap().query_row("SELECT count(*) FROM tracks WHERE cover_cache_path = ?1", [&saved], |r| r.get(0)).unwrap();
        assert_eq!(same, 3);
        drop(db);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn enlaces_nombres_raros_y_bucles() {
        use std::os::unix::ffi::OsStrExt;
        use std::os::unix::fs::symlink;
        let (dir, db) = setup();
        let (music, outside) = (dir.join("music"), dir.join("outside"));
        for name in ["100% #1?.wav", "🎵 日本.wav", "con\nsalto.wav", ".oculta.wav", "MAYUS.WAV"] {
            wav(&music.join(name));
        }
        wav(&music.join(std::ffi::OsStr::from_bytes(b"latin1-\xe9.wav")));
        wav(&outside.join("enlazada.wav"));
        symlink(&outside, music.join("enlace")).unwrap(); // carpeta de fuera: entra
        symlink(&music, music.join("bucle")).unwrap(); // bucle y duplicado: no
        symlink(music.join("MAYUS.WAV"), music.join("copia.wav")).unwrap(); // mismo archivo: una vez
        symlink(dir.join("no-existe"), music.join("roto")).unwrap();
        std::fs::write(music.join("vacio.mp3"), b"").unwrap();
        std::fs::write(music.join("texto.mp3"), b"esto no es audio\n").unwrap();
        let roots = [music.clone()];
        let found = scan(&db, &dir.join("covers"), &roots);
        assert_eq!(found.len(), 6, "{found:?}");
        // Un enlace roto no impide quitar lo que de verdad se borró.
        std::fs::remove_file(music.join(".oculta.wav")).unwrap();
        assert_eq!(scan(&db, &dir.join("covers"), &roots).len(), 5);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
