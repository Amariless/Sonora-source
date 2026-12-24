//! Segunda fuente de letras: NetEase Cloud Music (music.163.com). No tiene una API pública
//! oficial, pero los endpoints de su propio buscador web devuelven JSON sin cifrar ni token
//! (`/api/cloudsearch/pc` para buscar, `/api/song/lyric` para la letra en formato LRC).
//! Mismo enfoque que usa Atelier. Sirve de respaldo cuando LRCLIB no tiene la canción.

use serde::Deserialize;
use std::sync::OnceLock;
use std::time::Duration;

use super::{clean_query_text, loose_match, lrc, norm};

fn http() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(concat!("Sonora/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(8))
            .build()
            .expect("cliente http")
    })
}

#[derive(Deserialize)]
struct SearchResp {
    result: Option<SearchResult>,
}
#[derive(Deserialize)]
struct SearchResult {
    songs: Option<Vec<SongHit>>,
}
#[derive(Deserialize)]
struct SongHit {
    id: i64,
    name: Option<String>,
    #[serde(alias = "ar")]
    artists: Option<Vec<ArtistHit>>,
    #[serde(alias = "dt")]
    duration: Option<i64>, // milisegundos
}
#[derive(Deserialize)]
struct ArtistHit {
    name: Option<String>,
}
#[derive(Deserialize)]
struct LyricResp {
    lrc: Option<LyricBody>,
    /// NetEase marca así las canciones instrumentales.
    #[serde(rename = "pureMusic", default)]
    pure_music: bool,
}
#[derive(Deserialize)]
struct LyricBody {
    lyric: Option<String>,
}

/// El candidato elegido: su id, cuántos segundos se aparta su duración (`None` si no se sabe) y cómo se llama.
struct Picked {
    id: i64,
    off_secs: Option<i64>,
    name: String,
}

async fn search_song_id(artist: &str, title: &str, duration_secs: Option<f64>) -> Option<Picked> {
    let q = format!("{artist} {title}");
    let url = reqwest::Url::parse_with_params(
        "https://music.163.com/api/cloudsearch/pc",
        &[("s", q.as_str()), ("type", "1"), ("offset", "0"), ("limit", "8")],
    )
    .ok()?;
    let resp: SearchResp = http()
        .get(url)
        .header("Referer", "https://music.163.com/")
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let songs = resp.result?.songs?;

    // Entre los candidatos que coinciden en artista y título, el de duración más parecida
    // (NetEase suele devolver varias versiones de la misma canción).
    let mut best: Option<(Picked, i64)> = None;
    for song in &songs {
        let name = song.name.as_deref().unwrap_or("");
        if norm(name) != norm(title) && !loose_match(title, name) {
            continue;
        }
        let artist_names = song
            .artists
            .as_ref()
            .map(|a| a.iter().filter_map(|x| x.name.as_deref()).collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        if !loose_match(artist, &artist_names) {
            continue;
        }
        let off_secs = match (duration_secs, song.duration) {
            (Some(d), Some(ms)) => Some((d as i64 - ms / 1000).abs()),
            _ => None,
        };
        let delta = off_secs.unwrap_or(0);
        if best.as_ref().map(|(_, bd)| delta < *bd).unwrap_or(true) {
            best = Some((Picked { id: song.id, off_secs, name: name.to_string() }, delta));
        }
    }
    best.map(|(picked, _)| picked)
}

async fn fetch_lyric(id: i64) -> Option<LyricResp> {
    let url = format!("https://music.163.com/api/song/lyric?id={id}&lv=1&kv=1&tv=-1");
    http().get(&url).header("Referer", "https://music.163.com/").send().await.ok()?.json().await.ok()
}

pub(crate) enum Found {
    /// Letra sincronizada de verdad.
    Lyrics(lrc::SyncedLyrics),
    /// La misma canción (mismo nombre y duración) figura como instrumental: cualquier letra que
    /// ofrezca otra base es un error de quien la subió.
    Instrumental,
    /// Nada útil (no está, o solo tiene texto sin tiempos).
    Nothing,
}

/// Solo se cree la marca de instrumental si es sin duda la misma grabación: el nombre tal cual
/// (las pistas de karaoke llevan un añadido) y la duración casi igual.
fn same_recording(picked_name: &str, title: &str, off_secs: Option<i64>) -> bool {
    norm(picked_name) == norm(title) && off_secs.is_some_and(|off| off <= 3)
}

pub(crate) async fn fetch(artist: &str, title: &str, duration_secs: Option<f64>) -> Found {
    let (ca, ct) = (clean_query_text(artist), clean_query_text(title));
    let mut attempts = vec![(artist.to_string(), title.to_string())];
    if ca != artist || ct != title {
        attempts.push((ca, ct));
    }
    for (a, t) in &attempts {
        let Some(picked) = search_song_id(a, t, duration_secs).await else { continue };
        let Some(resp) = fetch_lyric(picked.id).await else { continue };
        if resp.pure_music && same_recording(&picked.name, title, picked.off_secs) {
            return Found::Instrumental;
        }
        if let Some(text) = resp.lrc.and_then(|l| l.lyric).filter(|s| !s.trim().is_empty()) {
            let parsed = lrc::parse(&text);
            if parsed.lines.len() > 1 {
                return Found::Lyrics(parsed);
            }
        }
    }
    Found::Nothing
}

#[cfg(test)]
mod tests {
    use super::same_recording;

    #[test]
    fn instrumental_solo_si_es_la_misma_grabacion() {
        assert!(same_recording("Night Owl", "Night Owl", Some(0)));
        // Versión de karaoke, otra duración o duración desconocida: no alcanza para descartar la letra.
        assert!(!same_recording("Night Owl (Instrumental)", "Night Owl", Some(0)));
        assert!(!same_recording("Night Owl", "Night Owl", Some(20)));
        assert!(!same_recording("Night Owl", "Night Owl", None));
    }
}
