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
    /// Año de lanzamiento de la canción (la etiqueta `year`).
    pub year: Option<i64>,
}

#[derive(Debug, PartialEq)]
pub struct ArtistStat {
    pub name: String,
    pub plays: i64,
    pub listening_secs: f64,
    /// Portada de la canción más escuchada de ese artista.
    pub cover_cache_path: Option<String>,
    /// La canción de ese artista que más sonó.
    pub top_track_id: Option<i64>,
}

#[derive(Debug, PartialEq)]
pub struct AlbumStat {
    pub album: String,
    pub artist: Option<String>,
    pub plays: i64,
    pub cover_cache_path: Option<String>,
    pub top_track_id: Option<i64>,
}

#[derive(Debug, PartialEq)]
pub struct GenreStat {
    pub name: String,
    pub plays: i64,
    pub top_track_id: Option<i64>,
}

/// Una sesión de escucha: reproducciones seguidas sin una pausa larga de por medio.
#[derive(Serialize, Debug, PartialEq)]
pub struct Session {
    pub start: i64,
    pub plays: i64,
    pub secs: f64,
}

/// Partes del día: madrugada (0-5), mañana (6-11), tarde (12-18) y noche (19-23).
pub const DAYPARTS: usize = 4;
pub fn daypart(hour: u32) -> usize {
    match hour {
        0..=5 => 0,
        6..=11 => 1,
        12..=18 => 2,
        _ => 3,
    }
}

/// Una pausa más larga que esto (más lo que dura la canción) corta la sesión.
const SESSION_GAP_SECS: i64 = 20 * 60;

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

#[derive(Debug, Default)]
pub struct Aggregates {
    pub total_plays: i64,
    pub total_listening_secs: f64,
    pub distinct_tracks: i64,
    pub distinct_artists: i64,
    /// (id de canción, reproducciones), de más a menos.
    pub top_tracks: Vec<(i64, i64)>,
    pub top_artists: Vec<ArtistStat>,
    pub top_albums: Vec<AlbumStat>,
    pub top_genres: Vec<GenreStat>,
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
    /// (década, reproducciones), de la más vieja a la más nueva.
    pub decades: Vec<(i64, i64)>,
    /// Por década (misma orden que `decades`): su canción más escuchada.
    pub decade_tracks: Vec<Option<(i64, i64)>>,
    /// Por parte del día: (id de la canción más escuchada, veces).
    pub daypart_tracks: [Option<(i64, i64)>; DAYPARTS],
    pub daypart_plays: [i64; DAYPARTS],
    /// Por mes (enero = 0): (id de la canción más escuchada, veces).
    pub month_tracks: [Option<(i64, i64)>; 12],
    pub session_count: i64,
    pub longest_session: Option<Session>,
    pub avg_session_secs: f64,
    /// Nombres de artista en minúsculas (para comparar con el historial anterior).
    pub artist_names: BTreeSet<String>,
}

fn clean(s: &Option<String>) -> Option<&str> {
    s.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

/// Ordena de mayor a menor y, a igualdad, por nombre (para que el resultado no cambie de una corrida a otra).
fn sort_desc<T, K: Ord>(items: &mut [T], plays: impl Fn(&T) -> i64, name: impl Fn(&T) -> K) {
    items.sort_by(|a, b| plays(b).cmp(&plays(a)).then_with(|| name(a).cmp(&name(b))));
}

/// La canción con más reproducciones de un conteo `id -> veces` (a igualdad, la de id menor).
fn best_track(counts: &HashMap<i64, i64>) -> Option<(i64, i64)> {
    counts.iter().map(|(id, n)| (*id, *n)).max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(&a.0)))
}

pub fn aggregate(plays: &[PlayRow], to_local: &dyn Fn(i64) -> NaiveDateTime) -> Aggregates {
    let mut out = Aggregates::default();
    if plays.is_empty() {
        return out;
    }

    struct TrackAgg {
        plays: i64,
    }
    struct ArtistAgg {
        plays: i64,
        secs: f64,
        best_plays: i64,
        cover: Option<String>,
        /// Cómo aparece escrito el nombre y cuántas veces ("Radiohead" / "radiohead").
        spellings: HashMap<String, i64>,
        tracks: HashMap<i64, i64>,
    }
    struct AlbumAgg {
        plays: i64,
        best_plays: i64,
        cover: Option<String>,
        tracks: HashMap<i64, i64>,
    }
    struct GenreAgg {
        name: String,
        plays: i64,
        tracks: HashMap<i64, i64>,
    }
    let mut per_track: HashMap<i64, TrackAgg> = HashMap::new();
    // El artista se junta sin distinguir mayúsculas: "Radiohead" y "radiohead" son el mismo.
    let mut per_artist: HashMap<String, ArtistAgg> = HashMap::new();
    let mut per_album: HashMap<(String, Option<String>), AlbumAgg> = HashMap::new();
    // clave en minúsculas -> género tal como aparece primero
    let mut per_genre: HashMap<String, GenreAgg> = HashMap::new();
    let mut per_day: HashMap<NaiveDate, i64> = HashMap::new();
    let mut track_day: HashMap<(i64, NaiveDate), i64> = HashMap::new();
    let mut per_decade: HashMap<i64, i64> = HashMap::new();
    let mut decade_counts: HashMap<i64, HashMap<i64, i64>> = HashMap::new();
    let mut daypart_counts: Vec<HashMap<i64, i64>> = vec![HashMap::new(); DAYPARTS];
    let mut month_counts: Vec<HashMap<i64, i64>> = vec![HashMap::new(); 12];

    for p in plays {
        let local = to_local(p.played_at);
        let day = local.date();
        let dp = daypart(local.hour());
        out.total_plays += 1;
        out.total_listening_secs += p.duration_secs.max(0.0);
        out.plays_by_hour[local.hour() as usize] += 1;
        out.plays_by_weekday[local.weekday().num_days_from_monday() as usize] += 1;
        out.plays_by_month[local.month0() as usize] += 1;
        out.daypart_plays[dp] += 1;
        *daypart_counts[dp].entry(p.track_id).or_default() += 1;
        *month_counts[local.month0() as usize].entry(p.track_id).or_default() += 1;
        *per_day.entry(day).or_default() += 1;
        *track_day.entry((p.track_id, day)).or_default() += 1;
        if let Some(y) = p.year.filter(|y| (1900..=2100).contains(y)) {
            *per_decade.entry(y / 10 * 10).or_default() += 1;
            *decade_counts.entry(y / 10 * 10).or_default().entry(p.track_id).or_default() += 1;
        }

        let t = per_track.entry(p.track_id).or_insert(TrackAgg { plays: 0 });
        t.plays += 1;

        if let Some(artist) = clean(&p.artist) {
            let key = artist.to_lowercase();
            out.artist_names.insert(key.clone());
            let a = per_artist.entry(key).or_insert_with(|| ArtistAgg {
                plays: 0,
                secs: 0.0,
                best_plays: 0,
                cover: None,
                spellings: HashMap::new(),
                tracks: HashMap::new(),
            });
            a.plays += 1;
            a.secs += p.duration_secs.max(0.0);
            *a.spellings.entry(artist.to_string()).or_default() += 1;
            *a.tracks.entry(p.track_id).or_default() += 1;
        }
        if let Some(album) = clean(&p.album) {
            let by = clean(&p.album_artist).or_else(|| clean(&p.artist)).map(str::to_string);
            let e = per_album
                .entry((album.to_string(), by))
                .or_insert_with(|| AlbumAgg { plays: 0, best_plays: 0, cover: None, tracks: HashMap::new() });
            e.plays += 1;
            *e.tracks.entry(p.track_id).or_default() += 1;
        }
        if let Some(genre) = clean(&p.genre) {
            let e = per_genre
                .entry(genre.to_lowercase())
                .or_insert_with(|| GenreAgg { name: genre.to_string(), plays: 0, tracks: HashMap::new() });
            e.plays += 1;
            *e.tracks.entry(p.track_id).or_default() += 1;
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
            let a = per_artist.get_mut(&artist.to_lowercase()).unwrap();
            if p.cover.is_some() && track_plays > a.best_plays {
                a.best_plays = track_plays;
                a.cover = p.cover.clone();
            }
        }
        if let Some(album) = clean(&p.album) {
            let by = clean(&p.album_artist).or_else(|| clean(&p.artist)).map(str::to_string);
            let e = per_album.get_mut(&(album.to_string(), by)).unwrap();
            if p.cover.is_some() && track_plays > e.best_plays {
                e.best_plays = track_plays;
                e.cover = p.cover.clone();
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
        .into_values()
        .map(|a| {
            // El nombre se muestra como aparece más veces (a igualdad, el primero por orden alfabético).
            let name = a
                .spellings
                .iter()
                .max_by(|x, y| x.1.cmp(y.1).then_with(|| y.0.cmp(x.0)))
                .map(|(n, _)| n.clone())
                .unwrap_or_default();
            ArtistStat {
                name,
                plays: a.plays,
                listening_secs: a.secs,
                cover_cache_path: a.cover,
                top_track_id: best_track(&a.tracks).map(|t| t.0),
            }
        })
        .collect();
    sort_desc(&mut artists, |a| a.plays, |a| a.name.clone());
    artists.truncate(8);
    out.top_artists = artists;

    let mut albums: Vec<AlbumStat> = per_album
        .into_iter()
        .map(|((album, artist), e)| AlbumStat {
            album,
            artist,
            plays: e.plays,
            cover_cache_path: e.cover,
            top_track_id: best_track(&e.tracks).map(|t| t.0),
        })
        .collect();
    sort_desc(&mut albums, |a| a.plays, |a| a.album.clone());
    albums.truncate(6);
    out.top_albums = albums;

    let mut genres: Vec<GenreStat> = per_genre
        .into_values()
        .map(|g| GenreStat { name: g.name, plays: g.plays, top_track_id: best_track(&g.tracks).map(|t| t.0) })
        .collect();
    sort_desc(&mut genres, |g| g.plays, |g| g.name.clone());
    genres.truncate(6);
    out.top_genres = genres;

    let mut decades: Vec<(i64, i64)> = per_decade.into_iter().collect();
    decades.sort();
    out.decade_tracks = decades.iter().map(|(d, _)| decade_counts.get(d).and_then(best_track)).collect();
    out.decades = decades;
    for (i, c) in daypart_counts.iter().enumerate() {
        out.daypart_tracks[i] = best_track(c);
    }
    for (i, c) in month_counts.iter().enumerate() {
        out.month_tracks[i] = best_track(c);
    }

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

    // Sesiones: reproducciones seguidas; una pausa larga (más lo que dura la canción anterior) las corta.
    let mut ordered: Vec<&PlayRow> = plays.iter().collect();
    ordered.sort_by_key(|p| (p.played_at, p.track_id));
    let mut sessions: Vec<Session> = Vec::new();
    let mut prev_end: Option<i64> = None;
    for p in ordered {
        let dur = p.duration_secs.max(0.0);
        let continues = prev_end.map_or(false, |end| p.played_at - end <= SESSION_GAP_SECS);
        if continues {
            let s = sessions.last_mut().unwrap();
            s.plays += 1;
            s.secs += dur;
        } else {
            sessions.push(Session { start: p.played_at, plays: 1, secs: dur });
        }
        prev_end = Some(p.played_at + dur as i64);
    }
    out.session_count = sessions.len() as i64;
    out.avg_session_secs = sessions.iter().map(|s| s.secs).sum::<f64>() / sessions.len().max(1) as f64;
    out.longest_session = sessions.into_iter().max_by(|a, b| a.secs.total_cmp(&b.secs).then_with(|| b.start.cmp(&a.start)));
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
            year: Some(1990 + id),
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
        assert_eq!((a.top_genres[0].name.as_str(), a.top_genres[0].plays), ("Rock", 3));
        assert_eq!(a.top_genres[0].top_track_id, Some(1));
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

    #[test]
    fn el_artista_no_distingue_mayusculas_y_nunca_suena_menos_que_su_cancion() {
        let mut plays = vec![];
        for h in 1..=5 {
            plays.push(play(at(2026, 4, 1, h), 7, "Radiohead", "Rock"));
        }
        plays.push(play(at(2026, 4, 2, 1), 8, "radiohead", "Rock"));
        plays.push(play(at(2026, 4, 2, 2), 9, "Radiohead ", "Rock"));
        let a = aggregate(&plays, &utc);
        assert_eq!(a.distinct_artists, 1);
        assert_eq!(a.top_artists[0].name, "Radiohead");
        assert_eq!(a.top_artists[0].plays, 7);
        assert_eq!(a.top_artists[0].top_track_id, Some(7));
        // la canción más escuchada nunca supera a las reproducciones de su artista
        assert!(a.top_tracks[0].1 <= a.top_artists[0].plays);
    }

    #[test]
    fn decadas_partes_del_dia_y_meses() {
        let plays = vec![
            play(at(2026, 1, 5, 2), 1, "A", "X"),  // 1991 -> década 1990, madrugada, enero
            play(at(2026, 1, 6, 2), 1, "A", "X"),
            play(at(2026, 1, 6, 9), 12, "B", "Y"), // 2002 -> década 2000, mañana
            play(at(2026, 3, 6, 20), 12, "B", "Y"), // noche, marzo
            play(at(2026, 3, 7, 20), 33, "C", "Z"), // 2023 -> década 2020
        ];
        let a = aggregate(&plays, &utc);
        assert_eq!(a.decades, vec![(1990, 2), (2000, 2), (2020, 1)]);
        assert_eq!(a.daypart_plays, [2, 1, 0, 2]);
        assert_eq!(a.daypart_tracks[0], Some((1, 2)));
        assert_eq!(a.daypart_tracks[2], None);
        assert_eq!(a.month_tracks[0], Some((1, 2)));
        assert_eq!(a.month_tracks[2], Some((12, 1)));
        assert_eq!(a.month_tracks[5], None);
    }

    #[test]
    fn sesiones_se_cortan_con_pausas_largas() {
        // dos canciones de 200 s seguidas (misma sesión), un corte de 2 horas y otra sesión de una sola
        let plays = vec![
            play(at(2026, 6, 1, 10), 1, "A", "X"),
            play(at(2026, 6, 1, 10) + 210, 2, "A", "X"),
            play(at(2026, 6, 1, 13), 3, "A", "X"),
        ];
        let a = aggregate(&plays, &utc);
        assert_eq!(a.session_count, 2);
        let l = a.longest_session.unwrap();
        assert_eq!((l.plays, l.secs), (2, 400.0));
        assert_eq!(a.avg_session_secs, 300.0);
    }
}
