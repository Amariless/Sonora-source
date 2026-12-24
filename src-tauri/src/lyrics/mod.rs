pub mod lrc;
mod netease;

use serde::Deserialize;
use std::path::Path;

/// Busca un .lrc con el mismo nombre base que el archivo de audio, en la
/// misma carpeta (convención estándar que usan foobar2000, MusicBee, etc.).
pub fn find_local_lrc(audio_path: &Path) -> Option<std::path::PathBuf> {
    let lrc_path = audio_path.with_extension("lrc");
    if lrc_path.exists() {
        Some(lrc_path)
    } else {
        None
    }
}

/// Bug real (reporte del usuario): letras puestas por un editor de
/// metadata EXTERNO (no Sonora) — que las escribe embebidas en el propio
/// archivo, tag `ItemKey::Lyrics` (USLT en ID3, campo "LYRICS" en Vorbis,
/// etc.) — nunca se veían, ni recién editadas ni después de un reescaneo
/// completo o de reiniciar la app entera. La causa: `metadata.rs` extrae
/// esa letra embebida al escanear (`TrackMetadata::embedded_lyrics`), pero
/// ese valor nunca se guardaba en ningún lado ni lo consultaba nada acá —
/// se descartaba apenas se leía. Este camino de lectura (.lrc primero,
/// esto como respaldo) es la pieza que faltaba.
pub fn load_embedded_lyrics(audio_path: &Path) -> Option<lrc::SyncedLyrics> {
    use lofty::file::{AudioFile, TaggedFileExt};
    use lofty::probe::Probe;

    let tagged = Probe::open(audio_path).ok()?.read().ok()?;
    let duration_secs = tagged.properties().duration().as_secs_f64();
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    let raw = tag.get_string(&lofty::tag::ItemKey::Lyrics)?;
    if raw.trim().is_empty() {
        return None;
    }
    Some(parse_lyrics_text(raw, Some(duration_secs)))
}

/// El texto puede venir con marcas de tiempo LRC de verdad (algunos
/// editores las escriben así, embebidas igual que en un .lrc) o como texto
/// plano sin ninguna sincronía (lo más común en un tag USLT) — mismo
/// criterio que ya usa `to_synced_lyrics` más abajo para LRCLIB: si el
/// parseo LRC no encuentra ninguna línea de verdad, se trata como texto
/// plano y se reparten tiempos sintéticos parejos a lo largo de la
/// duración real de la canción.
fn parse_lyrics_text(raw: &str, duration_secs: Option<f64>) -> lrc::SyncedLyrics {
    let parsed = lrc::parse(raw);
    if !parsed.lines.is_empty() {
        return parsed;
    }
    let split = split_plain_lyrics(raw);
    lrc::SyncedLyrics {
        lines: build_synthetic_lines(split, duration_secs),
        has_word_level_sync: false,
        is_synthetic_sync: true,
        untimed: Vec::new(),
    }
}

/// Bug real (reporte del usuario: "al buscar una canción el programa se
/// congela y crashea"): un mp3 con un frame ID3 mal formado (un valor de
/// "unsynchronisation" fuera del rango que espera el crate) hace que
/// `id3::Tag::read_from_path` entre en PÁNICO en vez de devolver un
/// `Result::Err` como cualquier otro archivo raro que ya se tolera acá.
/// El problema real no era el pánico en sí — era DÓNDE ocurría: el
/// escaneo de biblioteca (`db::scanner::scan_library`, que llama a
/// `load_local_lyrics` por cada archivo nuevo/modificado, ver más abajo)
/// mantiene el mutex de la conexión a la base tomado durante TODO el
/// escaneo. Al desenrollarse el pánico en medio de eso, ese mutex queda
/// "envenenado" (poisoned) para siempre, hasta reiniciar la app — y desde
/// ahí CUALQUIER comando que toque la base (`list_tracks`, el que corre
/// al buscar, incluido) empieza a fallar de una. Resultado: el primer
/// escaneo después de tocar ese archivo se sentía pesado (el pánico +
/// desenrollado real), y buscar después "no hacía nada" (la promesa de
/// `list_tracks` rechazaba en silencio, sin ningún catch del lado del
/// frontend). `catch_unwind` corta el pánico ACÁ, antes de que llegue a
/// tocar nada compartido — el archivo se trata como cualquier otro con
/// tags ilegibles: se salta, no rompe el resto de la app.
/// Corre `f` (cualquier interacción con el crate `id3` — parsear,
/// recorrer frames, escribir) bajo `catch_unwind`. Punto importante:
/// envuelve la operación COMPLETA, no solo el parseo inicial — el primer
/// intento de este arreglo solo protegía `Tag::read_from_path` y el
/// pánico real seguía escapando (`unsynch.rs:9`, un `assert!` interno del
/// crate) igual, aparentemente disparado recién al leer el CONTENIDO de
/// un frame en vez de durante el parseo del tag en sí — así que cualquier
/// código que siga tocando el `Tag` después de un `read_id3_tag_safe`
/// separado quedaba sin protección.
fn catch_id3_panic<T>(audio_path: &Path, f: impl FnOnce() -> T + std::panic::UnwindSafe) -> Option<T> {
    match std::panic::catch_unwind(f) {
        Ok(v) => Some(v),
        Err(_) => {
            // `log::warn!` sin logger inicializado no imprime nada (el
            // facade queda mudo) — `eprintln!` sí llega siempre a stderr,
            // que es de donde el usuario puede leerlo si hace falta
            // identificar el archivo puntual.
            eprintln!(
                "[sonora] El crate id3 entró en pánico procesando las etiquetas de '{}' (datos ID3 corruptos); se lo salta.",
                audio_path.display()
            );
            None
        }
    }
}

/// Punto (unificación de letras, pedido del usuario): Atelier (la app
/// hermana que descarga letras) no escribe un .lrc — embebe la letra
/// sincronizada directo en el mp3, frame ID3v2 SYLT (distinto de USLT, la
/// letra plana que ya leía `load_embedded_lyrics`). lofty no expone SYLT
/// como tipo estructurado, así que esto usa el crate `id3` (el mismo que
/// ya usa Atelier para escribirlo) para leerlo de verdad. SYLT es
/// exclusivo de ID3v2 — no existe un frame equivalente estandarizado en
/// flac/m4a/ogg, así que esto solo tiene sentido para mp3.
///
/// Bug real (reporte del usuario: "al buscar una canción el programa se
/// congela y crashea"): un mp3 con un frame ID3 mal formado (un valor de
/// "unsynchronisation" fuera del rango que espera el crate) hace que el
/// crate entre en PÁNICO en vez de devolver un `Result::Err` como
/// cualquier otro archivo raro que ya se tolera acá. El problema real no
/// era el pánico en sí — era DÓNDE ocurría: el escaneo de biblioteca
/// (`db::scanner::scan_library`, que llama a `load_local_lyrics` por
/// cada archivo nuevo/modificado, ver más abajo) mantiene el mutex de la
/// conexión a la base tomado durante TODO el escaneo. Al desenrollarse
/// el pánico en medio de eso, ese mutex queda "envenenado" (poisoned)
/// para siempre, hasta reiniciar la app — y desde ahí CUALQUIER comando
/// que toque la base (`list_tracks`, el que corre al buscar, incluido)
/// empieza a fallar de una. Resultado: el primer escaneo después de
/// tocar ese archivo se sentía pesado, y buscar después "no hacía nada"
/// (la promesa de `list_tracks` rechazaba en silencio). `catch_id3_panic`
/// corta el pánico ACÁ, antes de que llegue a tocar nada compartido — el
/// archivo se trata como cualquier otro con tags ilegibles: se salta, no
/// rompe el resto de la app.
fn read_embedded_synced_lyrics(audio_path: &Path) -> Option<lrc::SyncedLyrics> {
    let is_mp3 = audio_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("mp3"));
    if !is_mp3 {
        return None;
    }
    catch_id3_panic(audio_path, || {
        let tag = id3::Tag::read_from_path(audio_path).ok()?;
        let sylt = tag.synchronised_lyrics().next()?;
        if sylt.content.is_empty() {
            return None;
        }
        let lines: Vec<lrc::LyricLine> = sylt
            .content
            .iter()
            .map(|(ms, text)| lrc::LyricLine {
                start_ms: *ms,
                text: text.clone(),
                words: None,
            })
            .collect();
        Some(lrc::SyncedLyrics {
            lines,
            has_word_level_sync: false,
            is_synthetic_sync: false,
            untimed: Vec::new(),
        })
    })
    .flatten()
}

/// Saca el/los frame(s) SYLT de un mp3 si hay alguno — no toca el archivo
/// para nada si no encuentra ninguno (evita una escritura de disco de
/// más en el caso común, que después del primer paso por acá es
/// "ninguno"). Se llama cada vez que el .lrc pasa a ser la fuente real
/// para esta canción (recién migrado, o ya existía de antes) — dos
/// fuentes de sincronía real conviviendo es exactamente lo que causaba el
/// desfasaje visto en OTROS reproductores (ej. Poweramp mostrando el
/// SYLT viejo mientras Sonora mostraba el .lrc ya corregido): con esto,
/// el .lrc queda como la única fuente de verdad de una, no solo para
/// Sonora. Ver el comentario grande en `read_embedded_synced_lyrics`
/// sobre por qué esto también corre bajo `catch_id3_panic`.
pub fn strip_embedded_synced_lyrics(audio_path: &Path) {
    let is_mp3 = audio_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("mp3"));
    if !is_mp3 {
        return;
    }
    catch_id3_panic(audio_path, || {
        use id3::TagLike;
        let Ok(mut tag) = id3::Tag::read_from_path(audio_path) else { return };
        if tag.synchronised_lyrics().next().is_none() {
            return;
        }
        tag.remove_all_synchronised_lyrics();
        if let Err(e) = tag.write_to_path(audio_path, id3::Version::Id3v24) {
            log::warn!("No se pudo limpiar el SYLT embebido de '{}': {e}", audio_path.display());
        }
    });
}

/// Si no hay .lrc real todavía pero SÍ hay una sincronía SYLT embebida
/// (de Atelier u otra fuente), la promueve a .lrc de una: la escribe
/// como archivo real y borra el SYLT del audio (ver
/// `strip_embedded_synced_lyrics`) — de ahí en más, esa canción ya tiene
/// una única fuente de sincronía, sin que el usuario tenga que hacer nada
/// a mano. `None` si no había nada para migrar (no hay SYLT, o ya hay
/// .lrc — nunca se pisa un .lrc existente).
fn migrate_embedded_sync_to_lrc(audio_path: &Path) -> Option<lrc::SyncedLyrics> {
    if find_local_lrc(audio_path).is_some() {
        return None;
    }
    let synced = read_embedded_synced_lyrics(audio_path)?;
    let lrc_path = audio_path.with_extension("lrc");
    if crate::fsutil::atomic_write(&lrc_path, lrc::to_lrc_text(&synced)).is_err() {
        return None;
    }
    strip_embedded_synced_lyrics(audio_path);
    Some(synced)
}

/// Igual que `load_local_lyrics_inner`, pero un pánico de las librerías de
/// etiquetas con un archivo dañado se corta acá: el escaneo de la biblioteca
/// llama a esto con el candado de la base tomado, y un pánico ahí dejaba la
/// base inutilizable hasta reiniciar la app.
pub fn load_local_lyrics(audio_path: &Path) -> Option<lrc::SyncedLyrics> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| load_local_lyrics_inner(audio_path))) {
        Ok(result) => result,
        Err(_) => {
            eprintln!(
                "[sonora] Pánico leyendo la letra de '{}' (etiquetas dañadas); se salta.",
                audio_path.display()
            );
            None
        }
    }
}

/// Lo único de las letras que le toca al escaneo: pasar a un `.lrc` la letra sincronizada embebida (SYLT).
/// No vuelve a abrir el archivo para leer la letra plana, que ahí no se usa.
pub fn migrate_synced_on_scan(audio_path: &Path) {
    let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if find_local_lrc(audio_path).is_some() {
            strip_embedded_synced_lyrics(audio_path);
        } else {
            let _ = migrate_embedded_sync_to_lrc(audio_path);
        }
    }));
    if done.is_err() {
        log::warn!("Pánico leyendo la letra de '{}' (etiquetas dañadas); se salta.", audio_path.display());
    }
}

fn load_local_lyrics_inner(audio_path: &Path) -> Option<lrc::SyncedLyrics> {
    if let Some(path) = find_local_lrc(audio_path) {
        // El .lrc ya es la fuente real acá — si además queda un SYLT
        // viejo dando vueltas (de antes de que existiera este .lrc), se
        // limpia de una vez que se toca la canción, en vez de dejarlo
        // convivir indefinidamente con la posibilidad de desincronizarse
        // entre sí.
        strip_embedded_synced_lyrics(audio_path);
        let raw = std::fs::read_to_string(path).ok()?;
        return Some(lrc::parse(&raw));
    }
    if let Some(migrated) = migrate_embedded_sync_to_lrc(audio_path) {
        return Some(migrated);
    }
    load_embedded_lyrics(audio_path)
}

#[derive(Deserialize)]
struct LrcLibResult {
    #[serde(rename = "syncedLyrics")]
    synced_lyrics: Option<String>,
    #[serde(rename = "plainLyrics")]
    plain_lyrics: Option<String>,
    duration: Option<f64>,
}

/// Consulta LRCLIB (lrclib.net), una base de datos pública y gratuita de
/// letras sincronizadas, cuando no hay .lrc local ni letra embebida.
///
/// Se intenta primero `/api/get` (coincidencia exacta, más rápido) y si
/// falla se cae a `/api/search` (búsqueda difusa: tolera mayúsculas,
/// "feat.", remasters, etc. — que es la causa más común de que a un usuario
/// le figure "sin letra" para una canción que sí la tiene en la base).
pub async fn fetch_from_lrclib(
    artist: &str,
    title: &str,
    album: Option<&str>,
    duration_secs: Option<f64>,
) -> anyhow::Result<Option<lrc::SyncedLyrics>> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("Sonora/", env!("CARGO_PKG_VERSION"), " (reproductor de escritorio; https://github.com/Amariless/Sonora)"))
        // Sin esto, un pedido colgado de red podía convertir el "varios
        // segundos" en un cuelgue indefinido de la búsqueda de letra.
        .timeout(std::time::Duration::from_secs(6))
        .build()?;

    // Extra: la causa más común de "no encuentra letra" es que el
    // título/artista de metadata trae sufijos que LRCLIB no matchea bien
    // ("(feat. X)", "- Remastered 2011", "(Live)", etc.) — de ahí las
    // versiones "limpias" de la consulta.
    let clean_title = clean_query_text(title);
    let clean_artist = clean_query_text(artist);
    let has_clean = clean_title != title || clean_artist != artist;

    // Punto 1 (ronda C): esto antes probaba hasta 4 pedidos a LRCLIB EN
    // CADENA (exacto -> difuso -> exacto limpio -> difuso limpio), cada uno
    // esperando a que el anterior terminara y fallara. Cuando la metadata
    // traía sufijos raros (bastante común), eso eran 3-4 viajes de red
    // seguidos antes de encontrar algo o rendirse — ahí estaban los
    // "varios segundos" de demora. Ahora se disparan los 4 en paralelo
    // (más pedidos de red de golpe, pero LRCLIB es gratuito/público y el
    // volumen es insignificante) y se elige el primero que sirva
    // manteniendo el mismo orden de preferencia de antes.
    let (exact, fuzzy, clean_exact, clean_fuzzy) = tokio::join!(
        try_exact_get(&client, artist, title, album, duration_secs),
        try_fuzzy_search(&client, artist, title, duration_secs),
        async {
            if has_clean {
                try_exact_get(&client, &clean_artist, &clean_title, album, duration_secs).await
            } else {
                Ok(None)
            }
        },
        async {
            if has_clean {
                try_fuzzy_search(&client, &clean_artist, &clean_title, duration_secs).await
            } else {
                Ok(None)
            }
        },
    );

    // Se elige el primer resultado válido en orden de preferencia; el error de
    // red de UNA de las 4 consultas ya no descarta los resultados buenos de
    // las otras. Si ninguna dio nada y alguna falló, recién ahí se propaga.
    let mut first_error: Option<anyhow::Error> = None;
    for outcome in [exact, fuzzy, clean_exact, clean_fuzzy] {
        match outcome {
            Ok(Some(result)) => return Ok(Some(result)),
            Ok(None) => {}
            Err(e) => {
                if first_error.is_none() {
                    first_error = Some(e);
                }
            }
        }
    }
    match first_error {
        Some(e) => Err(e),
        None => Ok(None),
    }
}

/// Quita acentos y signos y pasa a minúsculas, para comparar nombres sin que importen detalles.
fn norm(s: &str) -> String {
    let folded: String = s
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            c => c,
        })
        .collect::<String>()
        .to_lowercase();
    folded
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == ' ' { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Igual (ya normalizado) o uno contiene al otro (con al menos 3 letras).
fn loose_match(a: &str, b: &str) -> bool {
    let (na, nb) = (norm(a), norm(b));
    if na.is_empty() || nb.is_empty() {
        return false;
    }
    if na == nb {
        return true;
    }
    let (shorter, longer) = if na.len() <= nb.len() { (&na, &nb) } else { (&nb, &na) };
    shorter.len() >= 3 && longer.contains(shorter.as_str())
}

/// Artista y título sacados del nombre del archivo con el formato "Artista - Título"
/// (se ignora un número de pista al principio: "03 - Artista - Título").
pub fn artist_title_from_filename(audio_path: &Path) -> Option<(String, String)> {
    let stem = audio_path.file_stem()?.to_str()?;
    let mut parts: Vec<&str> = stem.split(" - ").map(str::trim).filter(|p| !p.is_empty()).collect();
    if parts.len() >= 3 && parts[0].len() <= 3 && parts[0].chars().all(|c| c.is_ascii_digit()) {
        parts.remove(0);
    }
    let (artist, title) = parts.split_first()?;
    if title.is_empty() {
        return None;
    }
    Some((artist.to_string(), title.join(" - ")))
}

/// Busca la letra de una canción en internet (LRCLIB y NetEase a la vez). Prueba primero con el
/// artista y título de las etiquetas y, si faltan o no hay resultado, con el nombre del archivo
/// ("Artista - Título"). Prefiere una letra sincronizada de verdad (LRCLIB, luego NetEase) y deja
/// como último recurso el texto repartido de forma aproximada.
pub async fn search_online(
    audio_path: &Path,
    artist: Option<&str>,
    title: Option<&str>,
    album: Option<&str>,
    duration_secs: Option<f64>,
) -> Option<lrc::SyncedLyrics> {
    let mut candidates: Vec<(String, String)> = Vec::new();
    if let (Some(a), Some(t)) = (artist.map(str::trim), title.map(str::trim)) {
        if !a.is_empty() && !t.is_empty() {
            candidates.push((a.to_string(), t.to_string()));
        }
    }
    if let Some((a, t)) = artist_title_from_filename(audio_path) {
        let repeated = candidates.iter().any(|(ca, ct)| norm(ca) == norm(&a) && norm(ct) == norm(&t));
        if !repeated {
            candidates.push((a, t));
        }
    }
    let limit = std::time::Duration::from_secs(12);
    let mut fallback: Option<lrc::SyncedLyrics> = None;
    for (a, t) in candidates {
        let (lrclib, netease) = tokio::join!(
            tokio::time::timeout(limit, fetch_from_lrclib(&a, &t, album, duration_secs)),
            tokio::time::timeout(limit, netease::fetch(&a, &t, duration_secs)),
        );
        let lrclib = lrclib.ok().and_then(|r| r.ok()).flatten().filter(|l| !l.lines.is_empty());
        let netease = match netease.unwrap_or(netease::Found::Nothing) {
            // LRCLIB es de aporte libre y a veces le cuelga letra a un instrumental.
            netease::Found::Instrumental => return None,
            netease::Found::Lyrics(l) => Some(l),
            netease::Found::Nothing => None,
        };
        if let Some(l) = lrclib.as_ref().filter(|l| !l.is_synthetic_sync) {
            return Some(l.clone());
        }
        if let Some(l) = netease {
            return Some(l);
        }
        if fallback.is_none() {
            fallback = lrclib;
        }
    }
    fallback
}

/// Saca sufijos/paréntesis que suelen aparecer en la metadata local pero
/// no en la forma en que LRCLIB tiene indexada la canción: "(feat. ...)",
/// "(Live)", "(Remastered ...)", " - Remastered 2011", "[...]" al final.
fn clean_query_text(text: &str) -> String {
    // Nos quedamos con la parte antes del primer paréntesis o corchete...
    let cut_at_bracket = text.split(['(', '[']).next().unwrap_or(text);
    // ...y si además termina en "- algo" que suene a remaster/live/versión,
    // lo recortamos también (pero NO si el "- algo" es simplemente el
    // nombre real de la canción, por eso solo actuamos cuando reconocemos
    // una de estas palabras clave).
    let cut_at_dash = match cut_at_bracket.rsplit_once(" - ") {
        Some((before, after)) => {
            let after_lower = after.to_ascii_lowercase();
            let looks_like_edition_suffix = after_lower.contains("remaster")
                || after_lower.contains("live")
                || after_lower.contains("mono")
                || after_lower.contains("version");
            if looks_like_edition_suffix { before } else { cut_at_bracket }
        }
        None => cut_at_bracket,
    };
    cut_at_dash.trim().to_string()
}

fn to_synced_lyrics(parsed: LrcLibResult) -> Option<lrc::SyncedLyrics> {
    if let Some(synced) = parsed.synced_lyrics {
        if !synced.trim().is_empty() {
            return Some(lrc::parse(&synced));
        }
    }
    if let Some(plain) = parsed.plain_lyrics {
        if !plain.trim().is_empty() {
            // Punto 19: sin timestamps reales por línea. Antes esto se
            // guardaba como una sola LyricLine gigante con todo el texto
            // adentro — ahora se separa en líneas de verdad (por saltos
            // de línea reales si los hay, o si no con un heurístico de
            // mayúsculas) y se les reparte un timestamp sintético
            // uniforme a lo largo de la duración real de la canción, para
            // que avance de línea en línea en vez de quedarse pegada.
            let split_lines = split_plain_lyrics(&plain);
            return Some(lrc::SyncedLyrics {
                lines: build_synthetic_lines(split_lines, parsed.duration),
                has_word_level_sync: false,
                is_synthetic_sync: true,
                untimed: Vec::new(),
            });
        }
    }
    None
}

/// Separa un bloque de letra sin sincronía en líneas individuales.
fn split_plain_lyrics(plain: &str) -> Vec<String> {
    let normalized = plain.replace("\r\n", "\n").replace('\r', "\n");
    let by_newline: Vec<String> = normalized
        .split('\n')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if by_newline.len() > 1 {
        return by_newline;
    }
    // No había saltos de línea reales: probamos separar por mayúsculas que
    // arrancan palabra justo después de una palabra en minúscula, como
    // pista de dónde debería empezar cada línea nueva (punto 19).
    split_by_capitalization_heuristic(&normalized)
}

fn split_by_capitalization_heuristic(text: &str) -> Vec<String> {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.len() < 4 {
        return vec![text.trim().to_string()];
    }

    let mut result = Vec::new();
    let mut current = String::new();
    for (i, word) in words.iter().enumerate() {
        let starts_upper = word.chars().next().is_some_and(|c| c.is_uppercase());
        let prev_ends_lowerish = current
            .chars()
            .last()
            .is_some_and(|c| c.is_lowercase() || c.is_ascii_digit());
        // Al menos 3 palabras acumuladas antes de cortar, para no picar la
        // letra en fragmentos de 1-2 palabras sueltas.
        if i > 0 && starts_upper && prev_ends_lowerish && current.split_whitespace().count() >= 3 {
            result.push(current.trim().to_string());
            current.clear();
        }
        if !current.is_empty() {
            current.push(' ');
        }
        current.push_str(word);
    }
    if !current.trim().is_empty() {
        result.push(current.trim().to_string());
    }
    if result.len() <= 1 {
        // El heurístico no encontró nada razonable: mejor una sola línea
        // completa que fragmentos sin sentido.
        return vec![text.trim().to_string()];
    }
    result
}

/// Reparte timestamps sintéticos a lo largo de la duración real (o una
/// estimación de ~3s por línea si no la tenemos), para que la letra sin
/// sincronía real igual avance línea por línea en vez de quedar fija.
///
/// Punto (reporte del usuario): "falla especialmente con canciones que no
/// empiezan directamente con la letra, y aun así empieza a scrollear sola".
/// La versión anterior repartía las líneas PAREJO de punta a punta (línea 1
/// en el segundo 0 exacto) — para una canción con cualquier intro
/// instrumental, eso hace que la letra arranque a moverse ANTES de que
/// empiece a cantarse de verdad, sin importar cuán largo sea el intro. Esto
/// es inevitable sin saber de verdad cuándo empiezan las voces (no hay
/// forma de detectarlo sin analizar el audio) — pero se puede mitigar: la
/// gran mayoría de canciones con intro tienen entre unos pocos segundos y
/// ~15-20s antes de la voz, y muy pocas tienen instrumental de cierre más
/// largo que eso. Reservar un margen chico al principio Y al final (en vez
/// de ocupar el 0%-100% completo) acerca la primera línea a un punto de
/// partida más realista para el caso común, sin inventar nada — para una
/// canción SIN intro, el costo es que la letra arranca uno o dos segundos
/// tarde en vez de exactamente a tiempo, un error mucho más chico e inocuo
/// que arrancar minutos antes de que se cante nada. Esto sigue siendo una
/// aproximación, no una sincronía real — la única forma de que quede
/// perfecta es con timestamps por línea de verdad (ver el editor de letra
/// numerado, para eso está).
fn build_synthetic_lines(texts: Vec<String>, duration_secs: Option<f64>) -> Vec<lrc::LyricLine> {
    let n = texts.len().max(1) as f64;
    let total_ms = duration_secs
        .map(|d| (d * 1000.0) as u32)
        .unwrap_or((n * 3000.0) as u32);
    // Margen reservado en cada punta: 4% de la duración total, con un tope
    // de 12s — para una canción de 3-4 minutos da ~7-10s de intro asumido,
    // razonable sin pasarse para canciones cortas.
    let margin_ms = ((total_ms as f64 * 0.04) as u32).min(12_000);
    let usable_ms = total_ms.saturating_sub(margin_ms * 2);
    texts
        .into_iter()
        .enumerate()
        .map(|(i, text)| lrc::LyricLine {
            start_ms: margin_ms + ((i as f64 / n) * usable_ms as f64) as u32,
            text,
            words: None,
        })
        .collect()
}

async fn try_exact_get(
    client: &reqwest::Client,
    artist: &str,
    title: &str,
    album: Option<&str>,
    duration_secs: Option<f64>,
) -> anyhow::Result<Option<lrc::SyncedLyrics>> {
    let mut query = vec![
        ("artist_name".to_string(), artist.to_string()),
        ("track_name".to_string(), title.to_string()),
    ];
    if let Some(album) = album {
        query.push(("album_name".to_string(), album.to_string()));
    }
    if let Some(dur) = duration_secs {
        query.push(("duration".to_string(), (dur.round() as i64).to_string()));
    }

    let resp = client.get("https://lrclib.net/api/get").query(&query).send().await?;
    if !resp.status().is_success() {
        return Ok(None);
    }
    let parsed: LrcLibResult = resp.json().await?;
    Ok(to_synced_lyrics(parsed))
}

async fn try_fuzzy_search(
    client: &reqwest::Client,
    artist: &str,
    title: &str,
    duration_secs: Option<f64>,
) -> anyhow::Result<Option<lrc::SyncedLyrics>> {
    let resp = client
        .get("https://lrclib.net/api/search")
        .query(&[("artist_name", artist), ("track_name", title)])
        .send()
        .await?;
    if !resp.status().is_success() {
        return Ok(None);
    }
    let mut candidates: Vec<LrcLibResult> = resp.json().await.unwrap_or_default();
    if candidates.is_empty() {
        return Ok(None);
    }

    // Preferir el candidato cuya duración esté más cerca de la real (si la
    // tenemos), para no traer una versión equivocada (ej. un remix); si no
    // hay duración para comparar, nos quedamos con el primer resultado.
    if let Some(target) = duration_secs {
        candidates.sort_by(|a, b| {
            let da = (a.duration.unwrap_or(f64::MAX) - target).abs();
            let db = (b.duration.unwrap_or(f64::MAX) - target).abs();
            da.partial_cmp(&db).unwrap_or(std::cmp::Ordering::Equal)
        });
    }

    for candidate in candidates {
        if let Some(result) = to_synced_lyrics(candidate) {
            return Ok(Some(result));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod search_tests {
    use super::*;

    #[test]
    fn nombre_de_archivo_artista_titulo() {
        let p = |s: &str| artist_title_from_filename(Path::new(s));
        assert_eq!(p("/m/Daft Punk - Digital Love.mp3"), Some(("Daft Punk".into(), "Digital Love".into())));
        assert_eq!(p("/m/03 - Soda Stereo - De música ligera.flac"), Some(("Soda Stereo".into(), "De música ligera".into())));
        assert_eq!(p("/m/Solo un nombre.mp3"), None);
    }

    #[test]
    fn coincidencia_floja() {
        assert!(loose_match("Beyoncé", "beyonce"));
        assert!(loose_match("Love Story", "Love Story (Taylor's Version)"));
        assert!(!loose_match("ab", "abc"));
    }
}

/// Estado de la letra de una canción, para la regla "Letra" de las playlists inteligentes:
/// `none` (sin letra), `plain` (texto sin marcas de tiempo), `partial` (sincronizada solo hasta cierto renglón), `auto` (con marcas, pero repartidas
/// a intervalos iguales: sincronía inventada que no sigue a la voz) y `synced` (marcas reales).
pub fn lyrics_status(audio_path: &Path) -> &'static str {
    let parsed = match find_local_lrc(audio_path) {
        Some(path) => match std::fs::read_to_string(path) {
            Ok(raw) if raw.trim().is_empty() => return "none",
            Ok(raw) => {
                let p = lrc::parse(&raw);
                if p.lines.is_empty() {
                    return "plain"; // un .lrc con solo texto
                }
                p
            }
            Err(_) => return "none",
        },
        None => {
            let embedded = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| load_embedded_lyrics(audio_path))).ok().flatten();
            match embedded {
                None => return "none",
                Some(l) if l.is_synthetic_sync => return "plain",
                Some(l) => l,
            }
        }
    };
    if !parsed.untimed.is_empty() {
        "partial"
    } else if parsed.is_synthetic_sync || looks_evenly_spaced(&parsed) {
        "auto"
    } else {
        "synced"
    }
}

/// Las marcas automáticas se reparten con el mismo paso de punta a punta (ver `build_synthetic_lines`);
/// una sincronía hecha oyendo la canción nunca deja 5 o más renglones seguidos a intervalos iguales.
fn looks_evenly_spaced(l: &lrc::SyncedLyrics) -> bool {
    let mut starts: Vec<i64> = l.lines.iter().filter(|x| !x.text.trim().is_empty()).map(|x| x.start_ms as i64).collect();
    starts.sort_unstable();
    if starts.len() < 5 {
        return false;
    }
    let mut gaps: Vec<i64> = starts.windows(2).map(|w| w[1] - w[0]).collect();
    gaps.sort_unstable();
    let median = gaps[gaps.len() / 2];
    median > 0 && gaps.iter().all(|g| (g - median).abs() <= 60)
}

static LYRICS_STATUS_CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, (u64, u64, &'static str)>>> =
    std::sync::OnceLock::new();

fn mtime_secs(p: &Path) -> u64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// `lyrics_status` de varias canciones, con caché por (fecha del audio, fecha del .lrc): la primera vez
/// lee las etiquetas de cada archivo; después solo mira las fechas.
pub fn lyrics_statuses(paths: &[String]) -> std::collections::HashMap<String, String> {
    let cache = LYRICS_STATUS_CACHE.get_or_init(Default::default);
    let mut out = std::collections::HashMap::with_capacity(paths.len());
    for p in paths {
        let path = Path::new(p);
        let audio_m = mtime_secs(path);
        let lrc_m = mtime_secs(&path.with_extension("lrc"));
        let cached = cache.lock().ok().and_then(|c| c.get(p).copied());
        let status = match cached {
            Some((a, l, s)) if a == audio_m && l == lrc_m => s,
            _ => {
                let s = lyrics_status(path);
                if let Ok(mut c) = cache.lock() {
                    c.insert(p.clone(), (audio_m, lrc_m, s));
                }
                s
            }
        };
        out.insert(p.clone(), status.to_string());
    }
    out
}

#[cfg(test)]
mod status_tests {
    use super::*;

    fn lines(starts: &[u32]) -> lrc::SyncedLyrics {
        lrc::SyncedLyrics {
            lines: starts.iter().map(|&s| lrc::LyricLine { start_ms: s, text: "x".into(), words: None }).collect(),
            has_word_level_sync: false,
            is_synthetic_sync: false,
            untimed: Vec::new(),
        }
    }

    #[test]
    fn detects_even_spacing() {
        let synth = build_synthetic_lines((0..20).map(|i| format!("l{i}")).collect(), Some(200.0));
        let l = lrc::SyncedLyrics { lines: synth, has_word_level_sync: false, is_synthetic_sync: false, untimed: Vec::new() };
        assert!(looks_evenly_spaced(&l));
    }

    #[test]
    fn even_spacing_survives_saving_to_lrc() {
        // "Sincronizar todas" guarda las marcas inventadas como .lrc (centésimas): se siguen reconociendo.
        let synth = build_synthetic_lines((0..37).map(|i| format!("l{i}")).collect(), Some(213.4));
        let l = lrc::SyncedLyrics { lines: synth, has_word_level_sync: false, is_synthetic_sync: true, untimed: Vec::new() };
        let back = lrc::parse(&lrc::to_lrc_text(&l));
        assert!(looks_evenly_spaced(&back));
    }

    #[test]
    fn real_sync_is_not_even() {
        assert!(!looks_evenly_spaced(&lines(&[12_000, 16_400, 21_900, 25_100, 33_000, 36_200, 41_800])));
    }

    #[test]
    fn few_lines_are_not_judged() {
        assert!(!looks_evenly_spaced(&lines(&[1000, 2000, 3000])));
    }
}
