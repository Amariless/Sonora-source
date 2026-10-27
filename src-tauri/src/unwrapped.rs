// "Sonora Unwrapped": cuentas del resumen de escucha a partir de `play_history`.
//
// Acá solo hay matemática pura (sin base de datos ni ventana), para poder
// probarla con datos inventados: `aggregate` recibe una fila por reproducción
// y una función que pasa un instante a la hora local del usuario (las horas del
// día, los días de la semana y las rachas se cuentan en SU reloj, no en UTC).
use chrono::{Datelike, NaiveDate, NaiveDateTime, Timelike};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};

/// Una reproducción, ya unida con los datos de su canción.
pub struct PlayRow {
    pub played_at: i64,
    pub track_id: i64,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub duration_secs: f64,
    pub cover: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct ArtistStat {
    pub name: String,
    pub plays: i64,
    pub listening_secs: f64,
    /// Portada de la canción más escuchada de ese artista.
    pub cover_cache_path: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct AlbumStat {
    pub album: String,
    pub artist: Option<String>,
    pub plays: i64,
    pub cover_cache_path: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct DayCount {
    /// AAAA-MM-DD en hora local.
    pub date: String,
    pub plays: i64,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Binge {
    pub track_id: i64,
    pub date: String,
    pub plays: i64,
}

#[derive(Serialize, Debug, Default)]
pub struct Aggregates {
    pub total_plays: i64,
    pub total_listening_secs: f64,
    pub distinct_tracks: i64,
    pub distinct_artists: i64,
    /// (id de canción, reproducciones), de más a menos.
    pub top_tracks: Vec<(i64, i64)>,
    pub top_artists: Vec<ArtistStat>,
    pub top_albums: Vec<AlbumStat>,
    pub top_genres: Vec<(String, i64)>,
    pub plays_by_hour: [i64; 24],
    /// Lunes = 0 … domingo = 6.
    pub plays_by_weekday: [i64; 7],
    /// Enero = 0 … diciembre = 11.
    pub plays_by_month: [i64; 12],
    pub active_days: i64,
    pub busiest_day: Option<DayCount>,
    pub longest_streak_days: i64,
    pub streak_start: Option<String>,
    pub streak_end: Option<String>,
    /// La canción que más veces sonó en un solo día.
    pub binge: Option<Binge>,
    /// (id de canción, instante) de la primera y la última reproducción.
    pub first_play: Option<(i64, i64)>,
    pub last_play: Option<(i64, i64)>,
    #[serde(skip)]
    pub artist_names: BTreeSet<String>,
}

fn clean(s: &Option<String>) -> Option<&str> {
    s.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

/// Ordena de mayor a menor y, a igualdad, por nombre (para que el resultado no cambie de una corrida a otra).
fn sort_desc<T, K: Ord>(items: &mut [T], plays: impl Fn(&T) -> i64, name: impl Fn(&T) -> K) {
    items.sort_by(|a, b| plays(b).cmp(&plays(a)).then_with(|| name(a).cmp(&name(b))));
}

pub fn aggregate(plays: &[PlayRow], to_local: &dyn Fn(i64) -> NaiveDateTime) -> Aggregates {
    let mut out = Aggregates::default();
    if plays.is_empty() {
        return out;
    }

    struct TrackAgg {
        plays: i64,
        cover: Option<String>,
    }
    struct ArtistAgg {
        plays: i64,
        secs: f64,
        best_plays: i64,
        cover: Option<String>,
    }
    let mut per_track: HashMap<i64, TrackAgg> = HashMap::new();
    let mut per_artist: HashMap<String, ArtistAgg> = HashMap::new();
    let mut per_album: HashMap<(String, Option<String>), (i64, Option<String>, i64)> = HashMap::new();
    // clave en minúsculas -> (nombre tal como aparece primero, reproducciones)
    let mut per_genre: HashMap<String, (String, i64)> = HashMap::new();
    let mut per_day: HashMap<NaiveDate, i64> = HashMap::new();
    let mut track_day: HashMap<(i64, NaiveDate), i64> = HashMap::new();

    for p in plays {
        let local = to_local(p.played_at);
        let day = local.date();
        out.total_plays += 1;
        out.total_listening_secs += p.duration_secs.max(0.0);
        out.plays_by_hour[local.hour() as usize] += 1;
        out.plays_by_weekday[local.weekday().num_days_from_monday() as usize] += 1;
        out.plays_by_month[local.month0() as usize] += 1;
        *per_day.entry(day).or_default() += 1;
        *track_day.entry((p.track_id, day)).or_default() += 1;

        let t = per_track.entry(p.track_id).or_insert(TrackAgg { plays: 0, cover: p.cover.clone() });
        t.plays += 1;

        if let Some(artist) = clean(&p.artist) {
            out.artist_names.insert(artist.to_string());
            let a = per_artist
                .entry(artist.to_string())
                .or_insert(ArtistAgg { plays: 0, secs: 0.0, best_plays: 0, cover: None });
            a.plays += 1;
            a.secs += p.duration_secs.max(0.0);
        }
        if let Some(album) = clean(&p.album) {
            let by = clean(&p.album_artist).or_else(|| clean(&p.artist)).map(str::to_string);
            let e = per_album.entry((album.to_string(), by)).or_insert((0, None, 0));
            e.0 += 1;
        }
        if let Some(genre) = clean(&p.genre) {
            let e = per_genre.entry(genre.to_lowercase()).or_insert((genre.to_string(), 0));
            e.1 += 1;
        }
        match out.first_play {
            Some((_, at)) if at <= p.played_at => {}
            _ => out.first_play = Some((p.track_id, p.played_at)),
        }
        match out.last_play {
            Some((_, at)) if at >= p.played_at => {}
            _ => out.last_play = Some((p.track_id, p.played_at)),
        }
    }

    // La portada de cada artista / álbum sale de su canción más escuchada.
    for p in plays {
        let track_plays = per_track[&p.track_id].plays;
        if let Some(artist) = clean(&p.artist) {
            let a = per_artist.get_mut(artist).unwrap();
            if p.cover.is_some() && track_plays > a.best_plays {
                a.best_plays = track_plays;
                a.cover = p.cover.clone();
            }
        }
        if let Some(album) = clean(&p.album) {
            let by = clean(&p.album_artist).or_else(|| clean(&p.artist)).map(str::to_string);
            let e = per_album.get_mut(&(album.to_string(), by)).unwrap();
            if p.cover.is_some() && track_plays > e.2 {
                e.2 = track_plays;
                e.1 = p.cover.clone();
            }
        }
    }

    out.distinct_tracks = per_track.len() as i64;
    out.distinct_artists = per_artist.len() as i64;

    let mut tracks: Vec<(i64, i64)> = per_track.iter().map(|(id, t)| (*id, t.plays)).collect();
    sort_desc(&mut tracks, |t| t.1, |t| t.0);
    tracks.truncate(10);
    out.top_tracks = tracks;

    let mut artists: Vec<ArtistStat> = per_artist
        .into_iter()
        .map(|(name, a)| ArtistStat { name, plays: a.plays, listening_secs: a.secs, cover_cache_path: a.cover })
        .collect();
    sort_desc(&mut artists, |a| a.plays, |a| a.name.clone());
    artists.truncate(8);
    out.top_artists = artists;

    let mut albums: Vec<AlbumStat> = per_album
        .into_iter()
        .map(|((album, artist), (plays, cover, _))| AlbumStat { album, artist, plays, cover_cache_path: cover })
        .collect();
    sort_desc(&mut albums, |a| a.plays, |a| a.album.clone());
    albums.truncate(6);
    out.top_albums = albums;

    let mut genres: Vec<(String, i64)> = per_genre.into_values().collect();
    sort_desc(&mut genres, |g| g.1, |g| g.0.clone());
    genres.truncate(6);
    out.top_genres = genres;

    out.active_days = per_day.len() as i64;
    out.busiest_day = per_day
        .iter()
        .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0)))
        .map(|(d, n)| DayCount { date: d.to_string(), plays: *n });
    out.binge = track_day
        .iter()
        .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0 .1.cmp(&a.0 .1)).then_with(|| b.0 .0.cmp(&a.0 .0)))
        .filter(|(_, n)| **n >= 3)
        .map(|((id, d), n)| Binge { track_id: *id, date: d.to_string(), plays: *n });

    // Racha más larga de días seguidos con música.
    let days: BTreeSet<NaiveDate> = per_day.keys().copied().collect();
    let (mut best, mut best_start, mut best_end) = (0i64, None, None);
    let (mut run, mut run_start): (i64, Option<NaiveDate>) = (0, None);
    let mut prev: Option<NaiveDate> = None;
    for d in &days {
        if prev.map_or(false, |p| p.succ_opt() == Some(*d)) {
            run += 1;
        } else {
            run = 1;
            run_start = Some(*d);
        }
        if run > best {
            best = run;
            best_start = run_start;
            best_end = Some(*d);
        }
        prev = Some(*d);
    }
    out.longest_streak_days = best;
    out.streak_start = best_start.map(|d| d.to_string());
    out.streak_end = best_end.map(|d| d.to_string());
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{DateTime, Utc};

    // Para las pruebas la "hora local" es UTC.
    fn utc(ts: i64) -> NaiveDateTime {
        DateTime::<Utc>::from_timestamp(ts, 0).unwrap().naive_utc()
    }
    fn at(y: i32, m: u32, d: u32, h: u32) -> i64 {
        NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, 0, 0).unwrap().and_utc().timestamp()
    }
    fn play(ts: i64, id: i64, artist: &str, genre: &str) -> PlayRow {
        PlayRow {
            played_at: ts,
            track_id: id,
            artist: Some(artist.into()),
            album: Some(format!("Álbum {id}")),
            album_artist: None,
            genre: Some(genre.into()),
            duration_secs: 200.0,
            cover: Some(format!("c{id}.jpg")),
        }
    }

    #[test]
    fn sin_reproducciones_todo_en_cero() {
        let a = aggregate(&[], &utc);
        assert_eq!(a.total_plays, 0);
        assert!(a.top_tracks.is_empty() && a.busiest_day.is_none() && a.first_play.is_none());
    }

    #[test]
    fn cuenta_totales_horas_y_top() {
        let plays = vec![
            play(at(2026, 3, 1, 23), 1, "Muse", "Rock"),
            play(at(2026, 3, 1, 23), 1, "Muse", "rock"),
            play(at(2026, 3, 2, 8), 2, "Muse", "Rock"),
            play(at(2026, 3, 2, 9), 3, "Bôa", "Pop"),
        ];
        let a = aggregate(&plays, &utc);
        assert_eq!(a.total_plays, 4);
        assert_eq!(a.total_listening_secs, 800.0);
        assert_eq!((a.distinct_tracks, a.distinct_artists), (3, 2));
        assert_eq!(a.top_tracks[0], (1, 2));
        assert_eq!(a.top_artists[0].name, "Muse");
        assert_eq!(a.top_artists[0].plays, 3);
        // la portada del artista sale de su canción más escuchada
        assert_eq!(a.top_artists[0].cover_cache_path.as_deref(), Some("c1.jpg"));
        // "Rock" y "rock" son el mismo género
        assert_eq!(a.top_genres[0], ("Rock".to_string(), 3));
        assert_eq!(a.plays_by_hour[23], 2);
        assert_eq!(a.plays_by_hour[8], 1);
        assert_eq!(a.plays_by_month[2], 4);
        // 1 de marzo de 2026 fue domingo
        assert_eq!(a.plays_by_weekday[6], 2);
        assert_eq!(a.plays_by_weekday[0], 2);
    }

    #[test]
    fn racha_dia_mas_activo_y_repeticion() {
        let mut plays = vec![];
        for d in 10..=13 {
            plays.push(play(at(2026, 5, d, 10), 1, "A", "X"));
        }
        // salto de un día y otra racha más corta
        plays.push(play(at(2026, 5, 20, 10), 2, "A", "X"));
        plays.push(play(at(2026, 5, 21, 10), 2, "A", "X"));
        // un día con la misma canción 3 veces
        for h in 1..=3 {
            plays.push(play(at(2026, 5, 30, h), 9, "B", "Y"));
        }
        let a = aggregate(&plays, &utc);
        assert_eq!(a.longest_streak_days, 4);
        assert_eq!(a.streak_start.as_deref(), Some("2026-05-10"));
        assert_eq!(a.streak_end.as_deref(), Some("2026-05-13"));
        assert_eq!(a.active_days, 7);
        assert_eq!(a.busiest_day, Some(DayCount { date: "2026-05-30".into(), plays: 3 }));
        assert_eq!(a.binge, Some(Binge { track_id: 9, date: "2026-05-30".into(), plays: 3 }));
        assert_eq!(a.first_play.map(|f| f.0), Some(1));
        assert_eq!(a.last_play.map(|f| f.0), Some(9));
    }

    #[test]
    fn dos_repeticiones_no_son_un_maraton() {
        let plays = vec![play(at(2026, 1, 1, 1), 1, "A", "X"), play(at(2026, 1, 1, 2), 1, "A", "X")];
        assert_eq!(aggregate(&plays, &utc).binge, None);
    }

    #[test]
    fn el_resultado_no_depende_del_orden_de_entrada() {
        let a = vec![play(at(2026, 1, 1, 1), 1, "A", "X"), play(at(2026, 1, 2, 1), 2, "B", "Y")];
        let b = vec![play(at(2026, 1, 2, 1), 2, "B", "Y"), play(at(2026, 1, 1, 1), 1, "A", "X")];
        let (ra, rb) = (aggregate(&a, &utc), aggregate(&b, &utc));
        assert_eq!(ra.top_tracks, rb.top_tracks);
        assert_eq!(ra.first_play, rb.first_play);
        assert_eq!(ra.top_artists, rb.top_artists);
    }
}
