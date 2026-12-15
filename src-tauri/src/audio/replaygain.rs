//! ReplayGain: emparejar el volumen usando las etiquetas que muchos archivos ya traen
//! (`REPLAYGAIN_TRACK_GAIN`, `…_PEAK`, y las de álbum). No se analiza el audio: una canción sin
//! etiquetas suena tal cual.

use lofty::file::TaggedFileExt;
use lofty::probe::Probe;
use lofty::tag::ItemKey;
use std::path::Path;

#[derive(Default, Debug, PartialEq)]
pub struct ReplayGain {
    track_db: Option<f32>,
    track_peak: Option<f32>,
    album_db: Option<f32>,
    album_peak: Option<f32>,
}

impl ReplayGain {
    /// Multiplicador para `mode` ("track" o "album"; otra cosa = 1.0). Si falta la etiqueta del modo
    /// pedido se usa la otra. El pico limita cuánto se puede subir para que nunca recorte; sin pico
    /// anotado solo se permite bajar.
    pub fn linear(&self, mode: &str) -> f32 {
        let track = self.track_db.map(|db| (db, self.track_peak));
        let album = self.album_db.map(|db| (db, self.album_peak));
        let chosen = match mode {
            "track" => track.or(album),
            "album" => album.or(track),
            _ => None,
        };
        let Some((db, peak)) = chosen else { return 1.0 };
        let gain = 10f32.powf(db.clamp(-30.0, 30.0) / 20.0);
        match peak {
            Some(peak) if peak > 0.0 => gain.min(1.0 / peak),
            _ => gain.min(1.0),
        }
    }
}

/// "-7.43 dB", "+2,1 dB" o "0.988547" → número.
fn number(text: &str) -> Option<f32> {
    let clean = text.trim().to_ascii_lowercase().replace("db", "").replace(',', ".");
    clean.trim().parse::<f32>().ok().filter(|v| v.is_finite())
}

pub fn read(path: &Path) -> ReplayGain {
    // lofty puede entrar en pánico con etiquetas dañadas (ver library/metadata.rs).
    std::panic::catch_unwind(|| {
        let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) else {
            return ReplayGain::default();
        };
        let value = |key: ItemKey| tagged.tags().iter().find_map(|tag| tag.get_string(&key)).and_then(number);
        ReplayGain {
            track_db: value(ItemKey::ReplayGainTrackGain),
            track_peak: value(ItemKey::ReplayGainTrackPeak),
            album_db: value(ItemKey::ReplayGainAlbumGain),
            album_peak: value(ItemKey::ReplayGainAlbumPeak),
        }
    })
    .unwrap_or_default()
}

/// Multiplicador de `path` según `mode`; sin leer nada si está apagado.
pub fn gain_for(path: &Path, mode: Option<&str>) -> f32 {
    match mode {
        Some(mode @ ("track" | "album")) => read(path).linear(mode),
        _ => 1.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lofty::config::WriteOptions;
    use lofty::id3::v2::Id3v2Tag;
    use lofty::tag::TagExt;

    #[test]
    fn lee_los_numeros_como_vienen_en_las_etiquetas() {
        assert_eq!(number("-7.43 dB"), Some(-7.43));
        assert_eq!(number("+2,5 DB"), Some(2.5));
        assert_eq!(number(" 0.988547 "), Some(0.988547));
        assert_eq!(number("nada"), None);
    }

    #[test]
    fn calcula_la_ganancia_sin_pasarse_del_pico() {
        let rg = ReplayGain { track_db: Some(-6.0206), track_peak: Some(0.9), album_db: Some(6.0206), album_peak: Some(0.8) };
        assert!((rg.linear("track") - 0.5).abs() < 1e-4);
        // Pide duplicar, pero el pico 0.8 solo deja subir 1.25.
        assert!((rg.linear("album") - 1.25).abs() < 1e-4);
        assert_eq!(rg.linear("off"), 1.0);
        let sin_pico = ReplayGain { track_db: Some(5.0), ..Default::default() };
        assert_eq!(sin_pico.linear("album"), 1.0);
        assert_eq!(ReplayGain::default().linear("track"), 1.0);
    }

    #[test]
    fn lee_las_etiquetas_en_minusculas_de_un_archivo() {
        let path = std::env::temp_dir().join(format!("sonora-rg-{}.wav", std::process::id()));
        crate::audio::test_wav::write(&path, 44_100, &[0i16; 200]);
        let mut tag = Id3v2Tag::default();
        tag.insert_user_text("replaygain_track_gain".into(), "-3.50 dB".into());
        tag.insert_user_text("replaygain_track_peak".into(), "0.5".into());
        tag.save_to_path(&path, WriteOptions::default()).unwrap();
        let rg = read(&path);
        let _ = std::fs::remove_file(&path);
        assert_eq!(rg.track_db, Some(-3.5));
        assert_eq!(rg.track_peak, Some(0.5));
    }
}
