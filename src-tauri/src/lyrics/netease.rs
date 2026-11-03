//! Segunda fuente de letras: NetEase Cloud Music (music.163.com). No tiene una API pública
//! oficial, pero los endpoints de su propio buscador web devuelven JSON sin cifrar ni token
//! (`/api/cloudsearch/pc` para buscar, `/api/song/lyric` para la letra en formato LRC).
//! Mismo enfoque que usa Atelier (Alejo Tools). Sirve de respaldo cuando LRCLIB no tiene la canción.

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
}
#[derive(Deserialize)]
struct LyricBody {
    lyric: Option<String>,
}

async fn search_song_id(artist: &str, title: &str, duration_secs: Option<f64>) -> Option<i64> {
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
    let mut best: Option<(i64, i64)> = None;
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
        let delta = match (duration_secs, song.duration) {
            (Some(d), Some(ms)) => (d as i64 - ms / 1000).abs(),
            _ => 0,
        };
        if best.map(|(_, bd)| delta < bd).unwrap_or(true) {
            best = Some((song.id, delta));
        }
    }
    best.map(|(id, _)| id)
}

async fn fetch_lyric_text(id: i64) -> Option<String> {
    let url = format!("https://music.163.com/api/song/lyric?id={id}&lv=1&kv=1&tv=-1");
    let resp: LyricResp = http()
        .get(&url)
        .header("Referer", "https://music.163.com/")
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    resp.lrc?.lyric.filter(|s| !s.trim().is_empty())
}

/// Letra sincronizada de NetEase, o `None` si no la tiene (o solo tiene texto sin tiempos,
/// como los instrumentales marcados en una sola línea).
pub(crate) async fn fetch(artist: &str, title: &str, duration_secs: Option<f64>) -> Option<lrc::SyncedLyrics> {
    let (ca, ct) = (clean_query_text(artist), clean_query_text(title));
    let mut attempts = vec![(artist.to_string(), title.to_string())];
    if ca != artist || ct != title {
        attempts.push((ca, ct));
    }
    for (a, t) in &attempts {
        if let Some(id) = search_song_id(a, t, duration_secs).await {
            if let Some(text) = fetch_lyric_text(id).await {
                let parsed = lrc::parse(&text);
                if parsed.lines.len() > 1 {
                    return Some(parsed);
                }
            }
        }
    }
    None
}
