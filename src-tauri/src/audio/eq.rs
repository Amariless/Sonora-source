//! Ecualizador paramétrico multibanda mediante filtros biquad (peaking EQ),
//! la técnica estándar usada por casi todo EQ de software (Winamp, Poweramp,
//! foobar2000, etc.). Cada banda es un filtro "peaking" independiente
//! (RBJ Audio EQ Cookbook), y se encadenan en serie.

use serde::{Deserialize, Serialize};
use std::f32::consts::PI;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct Band {
    pub hz: f32,
    pub gain_db: f32,
    /// Q más alto = banda más angosta. 1.0 es un buen default general.
    pub q: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EqProfile {
    pub name: String,
    pub preamp_db: f32,
    pub bands: Vec<Band>,
}

/// Coeficientes de un filtro biquad + su estado (para procesar en streaming
/// sample a sample sin discontinuidades).
#[derive(Debug, Clone, Copy, Default)]
struct BiquadState {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl BiquadState {
    fn from_peaking(hz: f32, sample_rate: f32, gain_db: f32, q: f32) -> Self {
        // Valores fuera de rango (una banda de 16 kHz a 22 kHz de muestreo, un
        // perfil con Q=0, un NaN) producían coeficientes inválidos que
        // dejaban el filtro "envenenado" (ruido o silencio) hasta cambiar de
        // perfil.
        let sample_rate = sample_rate.max(8_000.0);
        let hz = if hz.is_finite() { hz.clamp(10.0, sample_rate * 0.45) } else { 1_000.0 };
        let q = if q.is_finite() { q.max(0.1) } else { 1.0 };
        let gain_db = if gain_db.is_finite() { gain_db.clamp(-24.0, 24.0) } else { 0.0 };
        let a = 10f32.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * hz / sample_rate;
        let alpha = w0.sin() / (2.0 * q);
        let cos_w0 = w0.cos();

        let b0 = 1.0 + alpha * a;
        let b1 = -2.0 * cos_w0;
        let b2 = 1.0 - alpha * a;
        let a0 = 1.0 + alpha / a;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha / a;

        Self {
            b0: b0 / a0,
            b1: b1 / a0,
            b2: b2 / a0,
            a1: a1 / a0,
            a2: a2 / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    #[inline]
    fn process(&mut self, x: f32) -> f32 {
        // Transposed Direct Form II — numéricamente estable y barato.
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// Normalización de volumen (punto 40): en vez de requerir un análisis
/// previo de toda la librería (estilo ReplayGain, que necesitaría un
/// escaneo aparte de cada archivo), esto es un control automático de
/// ganancia en tiempo real: sigue el nivel RMS de la señal con una media
/// móvil muy lenta y ajusta la ganancia gradualmente hacia un nivel
/// objetivo, con el cambio de ganancia limitado (slew-rate) para que no se
/// note como "bombeo". Es más simple que ReplayGain pero soluciona el
/// mismo problema práctico: que no pegue un salto de volumen al pasar de
/// una canción muy comprimida a una muy dinámica.
pub struct LoudnessNormalizer {
    enabled: bool,
    target_rms: f32,
    current_gain: f32,
    running_rms: f32,
    // Punto 124 (ronda H): la normalización automática apunta a un target
    // fijo (-20 dBFS aprox) — este es un ajuste MANUAL extra encima de eso,
    // en dB, para quien lo sienta parejo pero igual quiere todo más fuerte o
    // más suave en general. Lineal, se multiplica después del gain
    // automático (no reemplaza el clamp de seguridad final).
    extra_gain_linear: f32,
    // Hallazgo (auditoría): `RMS_SMOOTHING`/`MAX_GAIN_STEP` de abajo son
    // constantes pensadas para 44100Hz (de ahí que el comentario diga
    // "segundos, no muestras individuales" — a ese sample rate, tantas
    // muestras equivalen a tantos segundos) pero se aplicaban tal cual sin
    // importar el sample rate real de salida. A un sample rate más alto
    // (ej. 96kHz) la misma constante por-muestra corresponde a MENOS tiempo
    // real, así que la media móvil y el slew-rate quedaban más rápidos de lo
    // pensado (y más lentos a un sample rate menor) — se escala acá.
    sample_rate: u32,
}

impl LoudnessNormalizer {
    pub fn new() -> Self {
        Self {
            enabled: false,
            target_rms: 0.1, // aprox -20 dBFS, un objetivo conservador
            current_gain: 1.0,
            running_rms: 0.05,
            extra_gain_linear: 1.0,
            sample_rate: 44_100,
        }
    }

    pub fn set_enabled(&mut self, enabled: bool) {
        self.enabled = enabled;
    }

    pub fn set_extra_gain_db(&mut self, gain_db: f32) {
        self.extra_gain_linear = 10f32.powf(gain_db.clamp(-12.0, 12.0) / 20.0);
    }

    /// Igual que `EqEngine::set_sample_rate` — hace falta para que la media
    /// móvil y el slew-rate de abajo (calibrados a 44100Hz) se ajusten al
    /// sample rate real de salida en vez de correr más rápido/lento de lo
    /// pensado.
    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        self.sample_rate = sample_rate.max(1);
    }

    pub fn process(&mut self, buffer: &mut [f32]) {
        if !self.enabled {
            return;
        }
        const RMS_SMOOTHING: f32 = 0.0005; // media móvil lenta (segundos, no muestras individuales), calibrado a 44100Hz
        const MAX_GAIN_STEP: f32 = 0.0008; // slew-rate: cuánto puede cambiar la ganancia por muestra, calibrado a 44100Hz
        let scale = 44_100.0 / self.sample_rate as f32;
        let rms_smoothing = RMS_SMOOTHING * scale;
        let max_gain_step = MAX_GAIN_STEP * scale;

        for sample in buffer.iter_mut() {
            self.running_rms += rms_smoothing * (sample.powi(2) - self.running_rms);
            let rms = self.running_rms.sqrt().max(1e-4);
            let desired_gain = (self.target_rms / rms).clamp(0.3, 3.0);
            self.current_gain += (desired_gain - self.current_gain).clamp(-max_gain_step, max_gain_step);
            *sample = (*sample * self.current_gain * self.extra_gain_linear).clamp(-1.0, 1.0);
        }
    }
}

impl Default for LoudnessNormalizer {
    fn default() -> Self {
        Self::new()
    }
}

pub struct EqEngine {
    /// Un juego de filtros POR CANAL: el audio llega intercalado (L,R,L,R…)
    /// y un único estado compartido mezclaba los dos canales y hacía que
    /// cada banda actuara a la frecuencia equivocada.
    stages: Vec<Vec<BiquadState>>,
    profile: Option<EqProfile>,
    channels: usize,
    preamp_linear: f32,
    sample_rate: f32,
    bypass: bool,
    normalizer: LoudnessNormalizer,
}

impl EqEngine {
    pub fn new(sample_rate: f32) -> Self {
        Self {
            stages: Vec::new(),
            profile: None,
            channels: 2,
            preamp_linear: 1.0,
            sample_rate,
            bypass: true,
            normalizer: LoudnessNormalizer::new(),
        }
    }

    pub fn set_normalization_enabled(&mut self, enabled: bool) {
        self.normalizer.set_enabled(enabled);
    }

    pub fn set_normalization_gain_db(&mut self, gain_db: f32) {
        self.normalizer.set_extra_gain_db(gain_db);
    }

    pub fn set_channels(&mut self, channels: usize) {
        self.channels = channels.max(1);
        self.rebuild_stages();
    }

    fn rebuild_stages(&mut self) {
        let Some(profile) = self.profile.as_ref() else {
            self.stages.clear();
            return;
        };
        self.stages = (0..self.channels)
            .map(|_| {
                profile
                    .bands
                    .iter()
                    .map(|b| BiquadState::from_peaking(b.hz, self.sample_rate, b.gain_db, b.q))
                    .collect()
            })
            .collect();
    }

    pub fn set_sample_rate(&mut self, sample_rate: f32) {
        self.sample_rate = sample_rate;
        // Hallazgo (auditoría): el normalizador tiene sus propias constantes
        // calibradas por-muestra (ver `LoudnessNormalizer::process`) que
        // también necesitan saber el sample rate real para escalarse bien.
        self.normalizer.set_sample_rate(sample_rate.round().max(1.0) as u32);
        self.rebuild_stages();
    }

    pub fn set_profile(&mut self, profile: &EqProfile) {
        self.preamp_linear = 10f32.powf(profile.preamp_db / 20.0);
        self.profile = Some(profile.clone());
        self.rebuild_stages();
        self.bypass = false;
    }

    pub fn set_bypass(&mut self, bypass: bool) {
        self.bypass = bypass;
    }

    /// Procesa un buffer intercalado (stereo: L,R,L,R,...) in-place.
    pub fn process(&mut self, buffer: &mut [f32]) {
        if !self.bypass && !self.stages.is_empty() {
            let channels = self.channels.max(1);
            let last_stage_set = self.stages.len() - 1;
            for frame in buffer.chunks_mut(channels) {
                for (ch, sample) in frame.iter_mut().enumerate() {
                    let mut v = *sample * self.preamp_linear;
                    for stage in self.stages[ch.min(last_stage_set)].iter_mut() {
                        v = stage.process(v);
                    }
                    *sample = v.clamp(-1.0, 1.0);
                }
            }
        }
        // La normalización es independiente del bypass del EQ (son dos
        // controles distintos: uno da forma al tono, el otro pareja el
        // volumen entre canciones).
        self.normalizer.process(buffer);
    }
}

/// Presets de fábrica por género + explicación de cada banda para los
/// tooltips de la UI (punto 11). Las frecuencias siguen el esquema clásico
/// de 10 bandas ISO.
pub fn band_explanations() -> Vec<(f32, &'static str)> {
    vec![
        (31.0, "Sub-graves: se sienten más que se escuchan. Súbelo para más \"cuerpo\" en electrónica/hip-hop, bájalo si el sonido se siente sucio o retumbante."),
        (62.0, "Graves: golpe del bombo y bajo. Controla cuán \"lleno\" o \"pesado\" suena el ritmo."),
        (125.0, "Graves altos: calidez general. Demasiado aquí puede sonar \"embarrado\"."),
        (250.0, "Medios bajos: cuerpo de voces graves e instrumentos como el chelo. Exceso = sonido \"a caja\"."),
        (500.0, "Medios: presencia de voces e instrumentos principales. Es la banda más sensible para que algo suene natural."),
        (1000.0, "Medios altos: claridad e inteligibilidad de la voz. Subirlo ayuda a entender letras en ambientes ruidosos."),
        (2000.0, "Presencia: ataque de guitarras/voces, sensación de \"cercanía\". Exceso puede sonar áspero."),
        (4000.0, "Brillo bajo: define nitidez de consonantes y platillos. Clave para auriculares que suenan \"apagados\"."),
        (8000.0, "Brillo alto: aire y definición en agudos. Súbelo para más \"detalle\", bájalo si sientes silbidos molestos (sibilancia)."),
        (16000.0, "Extremo agudo: sensación de \"espacio\" y apertura. La mayoría de personas dejan de percibir cambios aquí después de cierta edad."),
    ]
}

pub fn genre_presets() -> Vec<EqProfile> {
    let mk = |name: &str, gains: [f32; 10]| EqProfile {
        name: name.to_string(),
        preamp_db: -3.0, // headroom para evitar clipping al sumar bandas con ganancia positiva
        bands: gains
            .iter()
            .zip(iso_10_band_freqs())
            .map(|(g, hz)| Band { hz, gain_db: *g, q: 1.0 })
            .collect(),
    };

    vec![
        mk("Plano (referencia)", [0.0; 10]),
        mk("Electrónica / EDM", [5.0, 4.0, 2.0, 0.0, -1.0, 0.0, 1.0, 2.0, 3.0, 4.0]),
        mk("Hip-Hop / Trap", [6.0, 5.0, 2.0, 1.0, -1.0, -1.0, 0.0, 1.0, 2.0, 2.0]),
        mk("Rock", [3.0, 2.0, 0.0, -1.0, -1.0, 0.0, 2.0, 3.0, 3.0, 2.0]),
        mk("Pop", [1.0, 2.0, 1.0, 0.0, -1.0, 0.0, 1.0, 2.0, 2.0, 1.0]),
        mk("Jazz", [2.0, 1.0, 0.0, 1.0, 0.0, 0.0, 1.0, 2.0, 2.0, 2.0]),
        mk("Clásica", [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 2.0, 2.5]),
        mk("Voz / Podcast", [-2.0, -2.0, -1.0, 1.0, 3.0, 3.0, 2.0, 1.0, 0.0, -1.0]),
        mk("Refuerzo de graves", [7.0, 6.0, 4.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
        mk("Reducir sibilancia", [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, -1.0, -3.0, -3.0, -1.0]),
    ]
}

pub fn iso_10_band_freqs() -> [f32; 10] {
    [31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0]
}
