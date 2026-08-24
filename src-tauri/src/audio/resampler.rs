//! Remuestreo de alta calidad para cuando el dispositivo de salida NO
//! soporta el sample rate nativo del archivo (caso poco común — la mayoría
//! de las tarjetas/DACs modernas soportan 44.1kHz y 48kHz, que cubren casi
//! toda la música).
//!
//! Punto 125 (evaluar remuestrador): `rubato` ya estaba declarado como
//! dependencia en Cargo.toml ("resampleo de alta calidad cuando el
//! dispositivo no soporta el sample rate nativo") pero nunca se usaba de
//! verdad — el camino real (`linear_resample` en engine.rs) era interpolación
//! lineal artesanal, que introduce aliasing audible (agudos "sucios") en
//! este caso puntual. Esto lo reemplaza por `rubato::SincFixedIn`, un
//! resampler sinc-windowed de calidad de estudio.

use rubato::{Resampler as _, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction};

/// Frames de ENTRADA que junta antes de cada pasada por el resampler —
/// rubato (variante "FixedIn") necesita un tamaño de chunk fijo, así que
/// hay que acumular los bloques de tamaño variable que entrega el decoder
/// hasta juntar esto. ~23ms @ 44.1kHz: agrega latencia despreciable frente
/// a los ~90ms de margen que ya tiene el ring buffer de salida.
const CHUNK_SIZE_FRAMES: usize = 1024;

pub struct StreamResampler {
    resampler: SincFixedIn<f32>,
    channels: usize,
    // Un Vec por canal — es el formato "no intercalado" que pide rubato.
    input_buf: Vec<Vec<f32>>,
    output_buf: Vec<Vec<f32>>,
}

impl StreamResampler {
    pub fn new(input_rate: u32, output_rate: u32, channels: usize) -> anyhow::Result<Self> {
        let ratio = output_rate as f64 / input_rate as f64;
        let params = SincInterpolationParameters {
            sinc_len: 128,
            f_cutoff: 0.95,
            oversampling_factor: 128,
            interpolation: SincInterpolationType::Linear,
            window: WindowFunction::BlackmanHarris2,
        };
        // max_resample_ratio_relative = 1.0: nunca se cambia el ratio en
        // caliente (se fija una vez, al abrir el dispositivo), así que no
        // hace falta margen para variarlo después.
        let resampler = SincFixedIn::<f32>::new(ratio, 1.0, params, CHUNK_SIZE_FRAMES, channels)?;
        let output_buf = resampler.output_buffer_allocate(true);
        Ok(Self {
            resampler,
            channels,
            input_buf: vec![Vec::with_capacity(CHUNK_SIZE_FRAMES * 2); channels],
            output_buf,
        })
    }

    /// Punto (seek): descarta cualquier muestra acumulada sin procesar y
    /// reinicia el estado interno del filtro — sin esto, después de un seek
    /// las muestras de ANTES (todavía en el buffer de entrada) se
    /// mezclarían con las de la posición nueva.
    pub fn reset(&mut self) {
        for ch in &mut self.input_buf {
            ch.clear();
        }
        rubato::Resampler::reset(&mut self.resampler);
    }

    /// Acepta samples intercalados nuevos (mismo formato que ya produce
    /// `DecodedSource::next_block`) y devuelve todo el audio remuestreado
    /// (también intercalado) que se pudo producir hasta ahora — vacío si
    /// todavía no se juntó un chunk de entrada completo.
    pub fn push(&mut self, interleaved: &[f32]) -> Vec<f32> {
        let channels = self.channels;
        if channels == 0 {
            return Vec::new();
        }
        let frames = interleaved.len() / channels;
        for f in 0..frames {
            for (ch, buf) in self.input_buf.iter_mut().enumerate() {
                buf.push(interleaved[f * channels + ch]);
            }
        }

        let mut out = Vec::new();
        while self.input_buf[0].len() >= CHUNK_SIZE_FRAMES {
            let chunk: Vec<&[f32]> = self.input_buf.iter().map(|c| &c[..CHUNK_SIZE_FRAMES]).collect();
            match self.resampler.process_into_buffer(&chunk, &mut self.output_buf, None) {
                Ok((_in_frames, out_frames)) => {
                    for f in 0..out_frames {
                        for ch_out in &self.output_buf {
                            out.push(ch_out[f]);
                        }
                    }
                }
                Err(e) => log::error!("Error remuestreando audio: {e}"),
            }
            for ch in &mut self.input_buf {
                ch.drain(0..CHUNK_SIZE_FRAMES);
            }
        }
        out
    }

    /// Punto (fin de canción): al llegar al final del archivo puede quedar
    /// menos de un chunk completo sin procesar en el buffer de entrada —
    /// sin esto, esa colita (hasta ~23ms) se perdía en vez de sonar. Rellena
    /// con silencio hasta completar un chunk y descarta el sobrante de
    /// salida correspondiente al relleno, para no agregar silencio audible
    /// de más al final.
    pub fn flush(&mut self) -> Vec<f32> {
        let leftover_frames = self.input_buf[0].len();
        if leftover_frames == 0 {
            return Vec::new();
        }
        let ratio = self.output_buf[0].len().max(1) as f64 / CHUNK_SIZE_FRAMES as f64;
        for ch in &mut self.input_buf {
            ch.resize(CHUNK_SIZE_FRAMES, 0.0);
        }
        let mut out = Vec::new();
        let chunk: Vec<&[f32]> = self.input_buf.iter().map(|c| c.as_slice()).collect();
        if let Ok((_in_frames, out_frames)) = self.resampler.process_into_buffer(&chunk, &mut self.output_buf, None) {
            // Proporción de la salida que corresponde a audio real (no al
            // relleno de silencio que se agregó arriba) — un recorte
            // aproximado, suficiente para no dejar un silencio audible
            // pegado al final de la canción.
            let keep_frames = ((leftover_frames as f64) * ratio).ceil() as usize;
            let keep_frames = keep_frames.min(out_frames);
            for f in 0..keep_frames {
                for ch_out in &self.output_buf {
                    out.push(ch_out[f]);
                }
            }
        }
        for ch in &mut self.input_buf {
            ch.clear();
        }
        out
    }
}
