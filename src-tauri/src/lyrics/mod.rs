pub mod lrc;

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
    }
}

pub fn load_local_lyrics(audio_path: &Path) -> Option<lrc::SyncedLyrics> {
    if let Some(path) = find_local_lrc(audio_path) {
        let raw = std::fs::read_to_string(path).ok()?;
        return Some(lrc::parse(&raw));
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
        .user_agent("Sonora Music Player (https://github.com/tu-usuario/sonora)")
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

    if let Some(result) = exact? {
        return Ok(Some(result));
    }
    if let Some(result) = fuzzy? {
        return Ok(Some(result));
    }
    if let Some(result) = clean_exact? {
        return Ok(Some(result));
    }
    clean_fuzzy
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
