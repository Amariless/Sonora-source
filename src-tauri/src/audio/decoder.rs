//! Envoltorio sobre symphonia para decodificar un archivo de audio a
//! bloques de f32 intercalados, preservando el sample rate y bit depth
//! originales del archivo tanto como sea posible (punto 9: máxima calidad).

use std::fs::File;
use std::path::Path;
use symphonia::core::audio::{SampleBuffer, SignalSpec};
use symphonia::core::codecs::{DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

pub struct DecodedSource {
    format: Box<dyn symphonia::core::formats::FormatReader>,
    decoder: Box<dyn symphonia::core::codecs::Decoder>,
    track_id: u32,
    pub spec: SignalSpec,
    /// Bit depth original reportado por el códec (para mostrar en la UI,
    /// ej. "FLAC 24-bit/96kHz" — importante para el usuario audiófilo).
    pub source_bit_depth: Option<u32>,
    /// Timebase de la pista — necesario para convertir el `ts` (en unidades
    /// del códec) de cada paquete decodificado a segundos reales, usado por
    /// `seek` para recortar el sobrante hasta el segundo exacto pedido.
    time_base: Option<symphonia::core::units::TimeBase>,
    /// Ajuste (punto 102, reporte del usuario: "el clic en la letra cae un
    /// poco después del inicio de línea"). `format.seek()` de symphonia solo
    /// promete llegar "tan cerca como el contenedor lo permita" — en MP3 sin
    /// tabla de búsqueda precisa (VBR sin TOC/Xing exacto, típico de rips no
    /// oficiales) la estimación por bitrate promedio puede pasarse de largo
    /// del punto pedido, no solo quedarse corta. `seek()` ahora pide el
    /// salto un poco ANTES del objetivo real (nunca por debajo de 0) y este
    /// campo guarda el segundo exacto al que hay que recortar — `next_block`
    /// descarta paquetes enteros anteriores a ese punto y recorta las
    /// muestras de más del paquete que lo cruza, así el primer audio que
    /// sale del decoder arranca siempre exacto, sin importar para qué lado
    /// se haya equivocado la estimación de symphonia.
    trim_to_secs: Option<f64>,
    /// Hallazgo (auditoría): `next_block` corre en el hilo de decodificación
    /// en tiempo real — antes creaba un `SampleBuffer` nuevo (con su propia
    /// allocación interna) en CADA paquete decodificado. Se reusa acá entre
    /// llamadas, reconstruyéndolo solo si cambia la capacidad/spec del
    /// paquete (no debería pasar en el mismo archivo, pero por las dudas).
    sample_buf: Option<SampleBuffer<f32>>,
}

impl DecodedSource {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let file = File::open(path)?;
        let mss = MediaSourceStream::new(Box::new(file), Default::default());

        let mut hint = Hint::new();
        if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
            hint.with_extension(ext);
        }

        let probed = symphonia::default::get_probe().format(
            &hint,
            mss,
            // Quita el silencio de relleno que los MP3/Ogg guardan al principio y al final: sin esto no
            // hay forma de pegar una canción con la siguiente.
            &FormatOptions { enable_gapless: true, ..Default::default() },
            &MetadataOptions::default(),
        )?;

        let format = probed.format;
        let track = format
            .tracks()
            .iter()
            .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
            .ok_or_else(|| anyhow::anyhow!("El archivo no tiene una pista de audio decodificable"))?;

        let track_id = track.id;
        let source_bit_depth = track.codec_params.bits_per_sample;
        let time_base = track.codec_params.time_base;
        let decoder = symphonia::default::get_codecs()
            .make(&track.codec_params, &DecoderOptions::default())?;

        let sample_rate = track.codec_params.sample_rate.unwrap_or(44_100);
        let channels = track
            .codec_params
            .channels
            .map(|c| c.count())
            .unwrap_or(2) as u16;

        let spec = SignalSpec::new(
            sample_rate,
            symphonia::core::audio::Channels::from_bits(
                (1u32 << channels) - 1,
            )
            .unwrap_or(symphonia::core::audio::Channels::FRONT_LEFT | symphonia::core::audio::Channels::FRONT_RIGHT),
        );

        Ok(Self {
            format,
            decoder,
            track_id,
            spec,
            source_bit_depth,
            time_base,
            trim_to_secs: None,
            sample_buf: None,
        })
    }

    /// Reposiciona la decodificación al tiempo dado (segundos). Usado para
    /// el seek real de la barra de progreso.
    pub fn seek(&mut self, position_secs: f64) -> anyhow::Result<()> {
        use symphonia::core::formats::{SeekMode, SeekTo};
        use symphonia::core::units::Time;

        // Margen de seguridad — ver el comentario de `trim_to_secs` en la
        // definición del struct: se pide el salto un poco antes del punto
        // real para poder recortar a mano y garantizar precisión exacta.
        const SEEK_MARGIN_SECS: f64 = 1.0;
        let seek_target = (position_secs - SEEK_MARGIN_SECS).max(0.0);

        let time = Time::new(seek_target.trunc() as u64, seek_target.fract());
        self.format.seek(
            SeekMode::Accurate,
            SeekTo::Time {
                time,
                track_id: Some(self.track_id),
            },
        )?;
        self.decoder.reset();
        self.trim_to_secs = Some(position_secs);
        Ok(())
    }

    /// Decodifica el siguiente paquete y devuelve samples f32 intercalados.
    /// Devuelve `Ok(None)` en fin de stream.
    pub fn next_block(&mut self) -> anyhow::Result<Option<Vec<f32>>> {
        loop {
            let packet = match self.format.next_packet() {
                Ok(p) => p,
                Err(symphonia::core::errors::Error::IoError(e))
                    if e.kind() == std::io::ErrorKind::UnexpectedEof =>
                {
                    return Ok(None)
                }
                Err(e) => return Err(e.into()),
            };

            if packet.track_id() != self.track_id {
                continue;
            }

            match self.decoder.decode(&packet) {
                Ok(decoded) => {
                    let spec = *decoded.spec();
                    // Hallazgo (auditoría): reusar el `SampleBuffer` entre
                    // llamadas en vez de allocar uno nuevo por paquete —
                    // `next_block` corre en el hilo de decodificación en
                    // tiempo real, y la mayoría de los paquetes de un mismo
                    // archivo tienen la misma capacidad, así que casi nunca
                    // hace falta reallocar después del primer paquete.
                    let needed = decoded.capacity() as usize * spec.channels.count().max(1);
                    let need_new = self.sample_buf.as_ref().map(|b| b.capacity() < needed).unwrap_or(true);
                    if need_new {
                        self.sample_buf = Some(SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
                    }
                    let sample_buf = self.sample_buf.as_mut().unwrap();
                    sample_buf.copy_interleaved_ref(decoded);
                    let mut samples = sample_buf.samples().to_vec();

                    if let Some(target) = self.trim_to_secs {
                        let channels = spec.channels.count().max(1);
                        let frames = samples.len() / channels;
                        let start_secs = self
                            .time_base
                            .map(|tb| {
                                let t = tb.calc_time(packet.ts());
                                t.seconds as f64 + t.frac
                            })
                            .unwrap_or(0.0);
                        let rate = spec.rate.max(1) as f64;
                        let end_secs = start_secs + frames as f64 / rate;

                        if end_secs <= target {
                            // Paquete entero anterior al objetivo: se descarta
                            // completo y se sigue decodificando.
                            continue;
                        }
                        self.trim_to_secs = None;
                        if start_secs < target {
                            let skip_frames = ((target - start_secs) * rate).round().max(0.0) as usize;
                            let skip_samples = (skip_frames * channels).min(samples.len());
                            samples.drain(0..skip_samples);
                        }
                    }

                    return Ok(Some(samples));
                }
                Err(symphonia::core::errors::Error::DecodeError(_)) => {
                    // Paquete corrupto puntual: se salta y se sigue (mejor que
                    // abortar toda la reproducción por un frame malo).
                    continue;
                }
                Err(e) => return Err(e.into()),
            }
        }
    }
}
