//! De dónde es cada artista (para la diapositiva "Tus ciudades musicales" del Unwrapped).
//!
//! Es lo ÚNICO que Sonora consulta en internet por su cuenta, y solo cuando el usuario abre el
//! Unwrapped: MusicBrainz (ciudad de origen del artista) y OpenStreetMap/Nominatim (coordenadas de
//! esa ciudad). Los dos piden máximo una consulta por segundo y un User-Agent propio. Todo lo que se
//! averigua se guarda (tabla `artist_origins`), así que la próxima vez no hace falta internet.
//! Si no se encuentra el lugar de un artista, se anota ("no hallado") y se sigue con el siguiente.

use rusqlite::{params, Connection};
use serde::Serialize;
use std::time::Duration;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ArtistOrigin {
    pub artist: String,
    pub city: String,
    pub country: String,
    pub lat: f64,
    pub lon: f64,
}

const USER_AGENT: &str = concat!("Sonora/", env!("CARGO_PKG_VERSION"), " (reproductor de escritorio; https://github.com/Amariless/sonora-releases)");
/// Lo "no hallado" se vuelve a intentar pasado este tiempo.
const NOT_FOUND_RETRY_SECS: i64 = 30 * 24 * 3600;

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Qué hay guardado de un artista: `Some(Some(origen))` hallado, `Some(None)` no hallado (reciente), `None` nunca consultado.
pub fn cached(conn: &Connection, artist: &str) -> Option<Option<ArtistOrigin>> {
    let key = artist.trim().to_lowercase();
    conn.query_row("SELECT city, country, lat, lon, checked_at FROM artist_origins WHERE artist = ?1", params![key], |r| {
        let city: Option<String> = r.get(0)?;
        let at: i64 = r.get(4)?;
        Ok(match city {
            Some(city) => Some(Some(ArtistOrigin { artist: artist.to_string(), city, country: r.get::<_, Option<String>>(1)?.unwrap_or_default(), lat: r.get(2)?, lon: r.get(3)? })),
            None if now() - at < NOT_FOUND_RETRY_SECS => Some(None),
            None => None,
        })
    })
    .ok()
    .flatten()
}

pub fn store(conn: &Connection, artist: &str, origin: Option<&ArtistOrigin>) {
    let key = artist.trim().to_lowercase();
    let _ = conn.execute(
        "INSERT OR REPLACE INTO artist_origins (artist, city, country, lat, lon, checked_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![key, origin.map(|o| o.city.clone()), origin.map(|o| o.country.clone()), origin.map(|o| o.lat), origin.map(|o| o.lon), now()],
    );
}

pub fn client() -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder().user_agent(USER_AGENT).timeout(Duration::from_secs(8)).build()?)
}

/// ¿Hay internet? (Cualquier respuesta de MusicBrainz sirve.)
pub async fn is_online() -> bool {
    match client() {
        Ok(c) => c.head("https://musicbrainz.org/").timeout(Duration::from_secs(4)).send().await.is_ok(),
        Err(_) => false,
    }
}

/// Ciudad (o lugar) de origen y país, según MusicBrainz.
async fn find_place(client: &reqwest::Client, name: &str) -> anyhow::Result<Option<(String, Option<String>)>> {
    let q = format!("artist:\"{}\"", name.replace('"', ""));
    let v: serde_json::Value = client
        .get("https://musicbrainz.org/ws/2/artist/")
        .query(&[("query", q.as_str()), ("fmt", "json"), ("limit", "5")])
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let want = name.trim().to_lowercase();
    for a in v["artists"].as_array().into_iter().flatten() {
        let score = a["score"].as_i64().unwrap_or(0);
        if score < 85 || a["name"].as_str().unwrap_or("").to_lowercase() != want {
            continue;
        }
        let begin = a["begin-area"]["name"].as_str();
        let area = a["area"]["name"].as_str();
        if let Some(place) = begin.or(area) {
            let country = area.filter(|x| *x != place).map(String::from);
            return Ok(Some((place.to_string(), country)));
        }
    }
    Ok(None)
}

/// Coordenadas y nombre en español del lugar, según OpenStreetMap.
async fn geocode(client: &reqwest::Client, place: &str, country: Option<&str>) -> anyhow::Result<Option<(f64, f64, String, String)>> {
    let q = match country {
        Some(c) => format!("{place}, {c}"),
        None => place.to_string(),
    };
    let v: serde_json::Value = client
        .get("https://nominatim.openstreetmap.org/search")
        .query(&[("q", q.as_str()), ("format", "jsonv2"), ("limit", "1"), ("addressdetails", "1"), ("accept-language", "es")])
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let Some(first) = v.as_array().and_then(|a| a.first()) else { return Ok(None) };
    let lat: f64 = first["lat"].as_str().and_then(|s| s.parse().ok()).unwrap_or(f64::NAN);
    let lon: f64 = first["lon"].as_str().and_then(|s| s.parse().ok()).unwrap_or(f64::NAN);
    if !lat.is_finite() || !lon.is_finite() {
        return Ok(None);
    }
    let name = first["name"].as_str().unwrap_or(place).to_string();
    let country = first["address"]["country"].as_str().or(country).unwrap_or("").to_string();
    Ok(Some((lat, lon, name, country)))
}

/// Busca en internet el origen de un artista (con la pausa que piden los dos servicios).
pub async fn lookup_online(client: &reqwest::Client, artist: &str) -> anyhow::Result<Option<ArtistOrigin>> {
    let Some((place, country)) = find_place(client, artist).await? else { return Ok(None) };
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let Some((lat, lon, city, country)) = geocode(client, &place, country.as_deref()).await? else { return Ok(None) };
    Ok(Some(ArtistOrigin { artist: artist.to_string(), city, country, lat, lon }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lo_hallado_y_lo_no_hallado_se_recuerdan() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE artist_origins (artist TEXT PRIMARY KEY, city TEXT, country TEXT, lat REAL, lon REAL, checked_at INTEGER NOT NULL);").unwrap();
        assert!(cached(&conn, "Radiohead").is_none(), "nunca consultado");
        let o = ArtistOrigin { artist: "Radiohead".into(), city: "Oxford".into(), country: "Reino Unido".into(), lat: 51.75, lon: -1.25 };
        store(&conn, "Radiohead", Some(&o));
        assert_eq!(cached(&conn, "radiohead").unwrap().unwrap().city, o.city, "no distingue mayúsculas");
        store(&conn, "Banda Rara", None);
        assert_eq!(cached(&conn, "Banda Rara"), Some(None), "no hallado reciente: no se vuelve a pedir");
    }
}
