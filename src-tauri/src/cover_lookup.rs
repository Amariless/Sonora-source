//! Busca en internet la portada de una canción para mostrarla en la tarjeta de Discord (que no puede leer
//! archivos de este equipo: pide una dirección pública). Solo se usa si el usuario lo activa; envía el artista y el
//! título a la búsqueda de iTunes (sin clave, sin cuenta). No siempre hay resultado: lo que no se encuentra queda
//! sin portada y se recuerda mientras la app está abierta, para no repetir la consulta.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

const SEARCH_URL: &str = "https://itunes.apple.com/search";
const USER_AGENT: &str = concat!("Sonora/", env!("CARGO_PKG_VERSION"));

static REMEMBERED: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

/// Minúsculas y solo letras/números: así "Beyoncé - Halo (Remastered)" y "beyonce halo" se parecen.
fn simple(text: &str) -> String {
    crate::db::fold(text).chars().filter(|c| c.is_alphanumeric()).collect()
}

fn related(a: &str, b: &str) -> bool {
    let (a, b) = (simple(a), simple(b));
    !a.is_empty() && !b.is_empty() && (a.contains(&b) || b.contains(&a))
}

/// Elige de la respuesta de la búsqueda el resultado que de verdad es esa canción (mismo artista y título; si hay
/// varios, el del mismo álbum) y devuelve su portada en tamaño grande.
pub fn pick(response: &serde_json::Value, artist: &str, title: &str, album: Option<&str>) -> Option<String> {
    let results = response.get("results")?.as_array()?;
    let text = |r: &serde_json::Value, key: &str| r.get(key).and_then(|v| v.as_str()).unwrap_or("").to_string();
    let matches: Vec<&serde_json::Value> = results
        .iter()
        .filter(|r| related(&text(r, "trackName"), title) && related(&text(r, "artistName"), artist) && r.get("artworkUrl100").is_some())
        .collect();
    let best = album
        .filter(|a| !a.is_empty())
        .and_then(|a| matches.iter().find(|r| related(&text(r, "collectionName"), a)))
        .or_else(|| matches.first())?;
    let small = text(best, "artworkUrl100");
    let url = small.replace("100x100bb", "600x600bb");
    (url.starts_with("https://") && url.len() <= 256).then_some(url)
}

/// La portada de la canción, o `None` si no se encontró (o no hubo internet).
pub async fn find(artist: &str, title: &str, album: Option<&str>) -> Option<String> {
    if artist.trim().is_empty() || title.trim().is_empty() {
        return None;
    }
    let key = format!("{}|{}", simple(artist), simple(title));
    if let Some(known) = REMEMBERED.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(&key)) {
        return known.clone();
    }
    let result = async {
        let client = reqwest::Client::builder().user_agent(USER_AGENT).timeout(Duration::from_secs(6)).build().ok()?;
        let term = format!("{artist} {title}");
        let response: serde_json::Value = client
            .get(SEARCH_URL)
            .query(&[("term", term.as_str()), ("media", "music"), ("entity", "song"), ("limit", "10")])
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .json()
            .await
            .ok()?;
        Some(pick(&response, artist, title, album))
    }
    .await;
    // Si la consulta falló (sin internet) no se recuerda: se vuelve a intentar con la siguiente canción.
    let found = result?;
    REMEMBERED.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(key, found.clone());
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample() -> serde_json::Value {
        json!({ "results": [
            { "trackName": "Halo (Karaoke)", "artistName": "Otro grupo", "collectionName": "Karaoke", "artworkUrl100": "https://x/a/100x100bb.jpg" },
            { "trackName": "Halo", "artistName": "Beyoncé", "collectionName": "I Am... Sasha Fierce", "artworkUrl100": "https://x/b/100x100bb.jpg" },
            { "trackName": "Halo", "artistName": "Beyoncé", "collectionName": "Greatest Hits", "artworkUrl100": "https://x/c/100x100bb.jpg" }
        ]})
    }

    #[test]
    fn elige_la_cancion_correcta_y_agranda_la_portada() {
        assert_eq!(pick(&sample(), "Beyonce", "Halo", None).unwrap(), "https://x/b/600x600bb.jpg");
        // Con el álbum conocido se prefiere ese disco.
        assert_eq!(pick(&sample(), "Beyoncé", "Halo", Some("Greatest Hits")).unwrap(), "https://x/c/600x600bb.jpg");
    }

    #[test]
    fn sin_coincidencia_no_inventa_una_portada() {
        assert!(pick(&sample(), "Alguien más", "Otra canción", None).is_none());
        assert!(pick(&json!({ "results": [] }), "A", "B", None).is_none());
        assert!(pick(&json!({}), "A", "B", None).is_none());
        // Un artista parecido pero distinto no cuenta como coincidencia por el solo título.
        assert!(pick(&sample(), "Rihanna", "Halo", None).is_none());
    }
}
