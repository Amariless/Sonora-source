//! Motor de reproducción.
//!
//! Arquitectura: un hilo "de audio" dedicado que abre el dispositivo de
//! salida, construye el `cpal::Stream` y lo mantiene vivo en su propia pila
//! hasta que se pide detener la reproducción. Esto es necesario porque
//! `cpal::Stream` (y en general los objetos de audio de bajo nivel en
//! Windows/WASAPI, que usan apartments de COM) **no implementan `Send`** —
//! no pueden guardarse en una struct que se comparte entre threads via
//! `Mutex` en el estado de Tauri. Todo lo que SÍ cruza threads hacia el
//! resto de la app son primitivas atómicas (`Arc<AtomicXxx>`), que son
//! Send+Sync sin problema.
//!
//! Dentro del hilo de audio se lanza además un hilo hijo de decodificación
//! (productor) que empuja samples a un ring buffer lock-free (`rtrb`); el
//! callback de audio de cpal (consumidor) lee de ahí. Ninguno de los dos
//! lados del ring buffer necesita compartir el `Stream` en sí.

use crate::audio::decoder::DecodedSource;
use crate::audio::eq::{EqEngine, EqProfile};
use crate::audio::wasapi_exclusive::{self, ExclusiveStream};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::SampleRate;
use rtrb::RingBuffer;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const RING_CAPACITY_SAMPLES: usize = 1024 * 8; // ~90ms @ 48kHz estéreo — chico a propósito
// para que un seek "se sienta" casi instantáneo (el buffer viejo se vacía
// rápido); en un PC de alta gama decodificar más rápido que el playback
// para rellenarlo de nuevo no es un problema.

// Reporte del usuario: "el volumen no parece cambiar mucho hasta que se
// acaba" — el control mandaba su posición 0.0-1.0 directo como ganancia
// lineal de la señal. El oído no percibe el volumen así, sino en escala de
// decibeles (logarítmica): de 100% a 50% de ganancia lineal son apenas
// -6dB (casi imperceptible), así que toda la caída de volumen que sí se
// nota terminaba amontonada en el último tramo, cerca del 0%. Se convierte
// la posición lineal del control a una ganancia con "taper" logarítmico
// (0% = -50dB, prácticamente silencio; 100% = 0dB, sin cambio) para que
// cada tramo del control se sienta parejo.
const VOLUME_TAPER_MIN_DB: f32 = 50.0;

fn perceptual_volume_gain(linear: f32) -> f32 {
    if linear <= 0.0 {
        0.0
    } else {
        10f32.powf((linear - 1.0) * VOLUME_TAPER_MIN_DB / 20.0)
    }
}

/// Handle devuelto al resto de la app. Solo contiene tipos Send+Sync — el
/// `cpal::Stream` real vive y muere dentro del hilo de audio, referenciado
/// únicamente por `stop_flag` para pedirle que se cierre.
pub struct PlaybackHandle {
    pub volume: Arc<AtomicU32>,
    pub eq: Arc<Mutex<EqEngine>>,
    pub is_paused: Arc<AtomicBool>,
    pub position_samples_played: Arc<AtomicU64>,
    pub output_sample_rate: u32,
    channels: u16,
    pub ended: Arc<AtomicBool>,
    /// La salida de audio dejó de funcionar (se desconectó el dispositivo, el equipo volvió de suspensión,
    /// el servidor de sonido se reinició…): el stream ya está cerrado y hay que abrirlo de nuevo.
    pub output_lost: Arc<AtomicBool>,
    /// Ventana de los últimos samples reales que sonaron (mono, post-EQ),
    /// para que el visualizador del frontend pueda reaccionar al audio de
    /// verdad en vez de a silencio. Se sobreescribe en cada callback de
    /// audio; el frontend la lee periódicamente (ver `get_visualizer_samples`).
    pub visualizer_samples: Arc<Mutex<Vec<f32>>>,
    /// Punto 1 (ronda I): si se pidió bit-perfecto (WASAPI exclusivo) Y
    /// efectivamente se consiguió para ESTE archivo puntual — puede ser
    /// `false` aunque se haya pedido, si el archivo no calificaba (no es
    /// FLAC/WAV/ALAC/AIFF de 16/24 bit) o el dispositivo no soportó el
    /// formato exacto, en cuyo caso se cayó de vuelta al modo compartido de
    /// siempre sin cortar la reproducción. El frontend lo usa para mostrar
    /// el estado real, no solo lo que el usuario pidió.
    pub bit_perfect_active: bool,
    stop_flag: Arc<AtomicBool>,
    seek_request: Arc<Mutex<Option<f64>>>,
    seek_epoch: Arc<AtomicU64>,
}

impl PlaybackHandle {
    pub fn set_volume(&self, v: f32) {
        self.volume.store(v.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
    }

    pub fn set_paused(&self, paused: bool) {
        self.is_paused.store(paused, Ordering::Relaxed);
    }

    pub fn set_eq_profile(&self, profile: &EqProfile) {
        self.eq.lock().unwrap_or_else(|e| e.into_inner()).set_profile(profile);
    }

    pub fn set_eq_bypass(&self, bypass: bool) {
        self.eq.lock().unwrap_or_else(|e| e.into_inner()).set_bypass(bypass);
    }

    pub fn set_normalization_enabled(&self, enabled: bool) {
        self.eq.lock().unwrap_or_else(|e| e.into_inner()).set_normalization_enabled(enabled);
    }

    pub fn set_normalization_gain_db(&self, gain_db: f32) {
        self.eq.lock().unwrap_or_else(|e| e.into_inner()).set_normalization_gain_db(gain_db);
    }

    pub fn position_secs(&self) -> f64 {
        let frames = self.position_samples_played.load(Ordering::Relaxed) as f64 / self.channels.max(1) as f64;
        frames / self.output_sample_rate as f64
    }

    pub fn seek_to(&self, position_secs: f64) {
        *self.seek_request.lock().unwrap_or_else(|e| e.into_inner()) = Some(position_secs);
        // Se corrige de una el contador de posición mostrado en la UI; el
        // valor exacto se re-sincroniza solo con el próximo audio real que
        // llegue, pero esto evita que la barra "salte para atrás" mientras
        // el hilo de decodificación procesa el pedido de seek.
        let frames = (position_secs * self.output_sample_rate as f64) as u64;
        self.position_samples_played
            .store(frames * self.channels.max(1) as u64, Ordering::Relaxed);
        // Punto (cuarta ronda), bug real: el ring buffer de salida (~90ms de
        // audio ya decodificado, ver RING_CAPACITY_SAMPLES) NO se vaciaba al
        // hacer seek — solo se reposicionaba el decoder. Mientras suena, eso
        // se autocorrige casi al instante (el callback de cpal sigue
        // consumiendo en tiempo real y el resto viejo se vacía en milisegundos),
        // pero en PAUSA el callback nunca consume nada (rellena con
        // silencio y listo) — el buffer quedaba lleno de audio VIEJO
        // esperando, y al reanudar sonaba eso primero antes de llegar al
        // audio nuevo (ej: usar "detener" — pausa + seek a 0 — y después
        // "reproducir" sonaba un instante en la posición de antes). Este
        // contador le avisa al callback de audio (que corre SIEMPRE, esté
        // pausado o no) que hay un seek nuevo para vaciar el buffer de una,
        // sin importar el estado de pausa.
        self.seek_epoch.fetch_add(1, Ordering::SeqCst);
    }

    /// Pide al hilo de audio que se detenga. No bloquea: el hilo de audio
    /// nota el flag y suelta el `Stream` (que se dropea, deteniendo la
    /// salida) en su propio tiempo, típicamente en milisegundos.
    pub fn stop(&self) {
        self.stop_flag.store(true, Ordering::SeqCst);
    }
}

enum SetupResult {
    Ok { output_rate: u32, channels: u16, bit_perfect_active: bool },
    Err(String),
}

/// Abre el dispositivo de salida por defecto e inicia la reproducción de
/// `path` desde el principio. Bloquea brevemente (lo que tarda en abrirse
/// el dispositivo, no en decodificar el archivo completo) hasta confirmar
/// que el stream arrancó, y devuelve el handle de control.
pub fn play_file(path: PathBuf, initial_volume: f32) -> anyhow::Result<PlaybackHandle> {
    play_file_on_device(path, initial_volume, None, false, false)
}

/// Punto 2 (novena ronda): igual que `play_file`, pero permite fijar a mano
/// un dispositivo de salida por NOMBRE en vez de usar siempre el
/// predeterminado del sistema — Configuración → Reproducción lo expone como
/// una selección explícita. `None` (o un nombre que ya no exista, ej. un
/// USB desconectado) cae de vuelta al predeterminado del sistema en vez de
/// fallar.
///
/// Punto 1 (ronda I): `bit_perfect` pide salida bit-perfecta real (WASAPI
/// modo exclusivo, ver `wasapi_exclusive.rs`) en vez del modo compartido de
/// siempre — solo tiene efecto si el archivo califica (sin pérdida, 16/24
/// bit) Y el dispositivo soporta ese formato exacto; si no, sigue con el
/// camino de siempre sin fallar la reproducción por eso (ver
/// `PlaybackHandle::bit_perfect_active` para saber si de verdad se logró).
pub fn play_file_on_device(
    path: PathBuf,
    initial_volume: f32,
    output_device_name: Option<String>,
    bit_perfect: bool,
    start_paused: bool,
) -> anyhow::Result<PlaybackHandle> {
    let stop_flag = Arc::new(AtomicBool::new(false));
    let volume = Arc::new(AtomicU32::new(initial_volume.clamp(0.0, 1.0).to_bits()));
    let eq = Arc::new(Mutex::new(EqEngine::new(44_100.0))); // sample rate real se fija apenas se conoce, abajo
    // Bug real (reporte del usuario): al restaurar la sesión guardada con
    // "retomar reproducción" desactivado, esto antes SIEMPRE arrancaba en
    // false (sonando) y recién un comando `set_paused` aparte lo pausaba —
    // ese comando es un viaje de ida y vuelta (IPC) DESPUÉS de que el
    // stream de audio ya está sonando de verdad (`stream.play()` corre
    // antes de siquiera avisarle al frontend que terminó de abrir), así que
    // se alcanzaba a escuchar un instante de audio real antes de que la
    // pausa surtiera efecto. Arrancar directo en el estado correcto evita
    // esa ventana por completo.
    let is_paused = Arc::new(AtomicBool::new(start_paused));
    let position_samples_played = Arc::new(AtomicU64::new(0));
    let seek_request: Arc<Mutex<Option<f64>>> = Arc::new(Mutex::new(None));
    let seek_epoch = Arc::new(AtomicU64::new(0));
    let ended = Arc::new(AtomicBool::new(false));
    let output_lost = Arc::new(AtomicBool::new(false));
    let visualizer_samples: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::new()));

    let (setup_tx, setup_rx) = mpsc::channel::<SetupResult>();

    {
        let stop_flag = stop_flag.clone();
        let volume = volume.clone();
        let eq = eq.clone();
        let is_paused = is_paused.clone();
        let position_samples_played = position_samples_played.clone();
        let seek_request = seek_request.clone();
        let seek_epoch = seek_epoch.clone();
        let ended = ended.clone();
        let output_lost = output_lost.clone();
        let visualizer_samples = visualizer_samples.clone();

        thread::Builder::new()
            .name("sonora-audio".into())
            .spawn(move || {
                run_audio_thread(
                    path,
                    output_device_name,
                    bit_perfect,
                    stop_flag,
                    volume,
                    eq,
                    is_paused,
                    position_samples_played,
                    seek_request,
                    seek_epoch,
                    ended,
                    output_lost,
                    visualizer_samples,
                    setup_tx,
                );
            })?;
    }

    match setup_rx.recv_timeout(Duration::from_secs(10)) {
        Ok(SetupResult::Ok { output_rate, channels, bit_perfect_active }) => Ok(PlaybackHandle {
            volume,
            eq,
            is_paused,
            position_samples_played,
            output_sample_rate: output_rate,
            channels,
            ended,
            output_lost,
            visualizer_samples,
            bit_perfect_active,
            stop_flag,
            seek_request,
            seek_epoch,
        }),
        Ok(SetupResult::Err(msg)) => Err(anyhow::anyhow!(msg)),
        Err(_) => {
            // Si el dispositivo termina de abrirse DESPUÉS del timeout, el hilo
            // de audio seguiría sonando sin dueño: se le pide que pare.
            stop_flag.store(true, std::sync::atomic::Ordering::SeqCst);
            Err(anyhow::anyhow!(
                "Tiempo de espera agotado abriendo el dispositivo de audio"
            ))
        }
    }
}

/// Convierte un bloque intercalado de `from` canales a `to` canales.
/// Mono se duplica; varios canales a menos se mezclan (5.1 → estéreo con la
/// fórmula habitual, el resto promediando/tomando los primeros); estéreo
/// hacia más canales deja los extra en silencio.
fn remap_channels(block: Vec<f32>, from: usize, to: usize) -> Vec<f32> {
    if from == to || from == 0 || to == 0 {
        return block;
    }
    let frames = block.len() / from;
    let mut out = Vec::with_capacity(frames * to);
    for frame in block.chunks_exact(from) {
        if from == 1 {
            out.extend(std::iter::repeat(frame[0]).take(to));
        } else if to == 1 {
            out.push(frame.iter().sum::<f32>() / from as f32);
        } else if to == 2 && from >= 6 {
            // Orden estándar: FL FR C LFE SL SR (...). Se baja el LFE.
            let c = frame[2] * 0.707;
            let (sl, sr) = (frame[4] * 0.707, frame[5] * 0.707);
            out.push((frame[0] + c + sl) * 0.6);
            out.push((frame[1] + c + sr) * 0.6);
        } else {
            for ch in 0..to {
                out.push(if ch < from { frame[ch] } else { 0.0 });
            }
        }
    }
    out
}

/// Cuerpo del hilo de audio dedicado. Todo lo que no es Send (Device,
/// Stream) vive únicamente en variables locales de esta función y nunca
/// se devuelve ni se comparte.
fn run_audio_thread(
    path: PathBuf,
    output_device_name: Option<String>,
    bit_perfect: bool,
    stop_flag: Arc<AtomicBool>,
    volume: Arc<AtomicU32>,
    eq: Arc<Mutex<EqEngine>>,
    is_paused: Arc<AtomicBool>,
    position_samples_played: Arc<AtomicU64>,
    seek_request: Arc<Mutex<Option<f64>>>,
    seek_epoch: Arc<AtomicU64>,
    ended: Arc<AtomicBool>,
    output_lost: Arc<AtomicBool>,
    visualizer_samples: Arc<Mutex<Vec<f32>>>,
    setup_tx: mpsc::Sender<SetupResult>,
) {
    let mut source = match DecodedSource::open(&path) {
        Ok(s) => s,
        Err(e) => {
            let _ = setup_tx.send(SetupResult::Err(format!("No se pudo abrir el archivo: {e}")));
            return;
        }
    };

    // Punto 1 (ronda I): si se pidió bit-perfecto y el archivo califica
    // (sin pérdida, 16/24 bit conocido), se intenta el camino WASAPI
    // exclusivo ANTES de tocar cpal para nada — si funciona, este hilo
    // termina acá adentro (nunca llega al código de cpal de más abajo). Si
    // no califica o el dispositivo no soporta el formato exacto, sigue de
    // largo hacia el camino de siempre sin haber tocado nada del estado de
    // cpal todavía.
    if bit_perfect {
        let channels = source.spec.channels.count() as u16;
        if let Some(fmt) =
            wasapi_exclusive::native_format_for(&path, source.spec.rate, channels, source.source_bit_depth)
        {
            match ExclusiveStream::open(output_device_name.as_deref(), fmt) {
                Ok(exclusive) => {
                    run_audio_thread_exclusive(
                        source,
                        exclusive,
                        stop_flag,
                        is_paused,
                        position_samples_played,
                        seek_request,
                        seek_epoch,
                        ended,
                        output_lost,
                        visualizer_samples,
                        setup_tx,
                    );
                    return;
                }
                Err(e) => {
                    log::warn!(
                        "No se pudo abrir modo exclusivo bit-perfecto para '{}' ({e}); se usa modo compartido normal",
                        path.display()
                    );
                }
            }
        }
    }

    let host = cpal::default_host();
    // Punto 2 (novena ronda): si el usuario fijó un dispositivo de salida a
    // mano (Configuración → Reproducción), se busca por nombre entre TODOS
    // los dispositivos de salida — si ya no existe (se desconectó, o el
    // nombre cambió) cae de vuelta al predeterminado del sistema en vez de
    // fallar la reproducción entera por una preferencia vieja.
    //
    // Punto (ronda H): `host.default_output_device()` es el mismo
    // `IMMDeviceEnumerator` cacheado de cpal que el módulo device_manager ya
    // documentó como no confiable para detectar cambios (ver el comentario
    // grande al principio de device_manager.rs) — acá el síntoma no era "no
    // se entera del cambio" sino directamente reabrir el dispositivo VIEJO
    // (o ninguno) al reconectar auriculares, dejando la canción sonando en
    // silencio. Se resuelve el default real con la MISMA enumeración nativa
    // que ya usa el watcher de cambios, buscando ESE nombre entre los
    // dispositivos que cpal sí puede abrir — cpal solo entra en juego para
    // abrir el stream, nunca para decidir cuál es el default.
    let device = output_device_name
        .as_deref()
        .and_then(|wanted| {
            host.output_devices().ok()?.find(|d| d.name().map(|n| n == wanted).unwrap_or(false))
        })
        .or_else(|| {
            // Solo en Windows hace falta buscar el "default real" por nombre.
            // En Linux enumerar los dispositivos abre cada PCM de ALSA e
            // intenta conectarse a JACK en CADA canción (CPU y posibles
            // cortes) — ahí alcanza con el default de cpal.
            if !cfg!(windows) {
                return None;
            }
            let real_default_name = crate::audio::device_manager::current_default_output_name()?;
            host.output_devices()
                .ok()?
                .find(|d| d.name().map(|n| n == real_default_name).unwrap_or(false))
        })
        .or_else(|| host.default_output_device());
    let device = match device {
        Some(d) => d,
        None => {
            let _ = setup_tx.send(SetupResult::Err(
                "No hay dispositivo de salida de audio disponible".into(),
            ));
            return;
        }
    };

    let desired_rate = source.spec.rate;
    let source_channels = source.spec.channels.count() as u16;
    let supported_configs: Vec<_> = match device.supported_output_configs() {
        Ok(c) => c.collect(),
        Err(e) => {
            let _ = setup_tx.send(SetupResult::Err(format!("Error consultando el dispositivo: {e}")));
            return;
        }
    };

    // Bug real (reporte del usuario: "toda la música suena en cámara
    // lenta, como si fuera 0.5x" — en Linux/ALSA): antes esto elegía la
    // PRIMERA config del dispositivo cuyo rango de sample rate incluyera
    // el del archivo, sin mirar el número de canales — un dispositivo ALSA
    // suele anunciar varias configs para el mismo hardware (una mono, una
    // estéreo, a veces más), y `find()` se quedaba con la que apareciera
    // primero en la lista, sin importar si coincidía con los canales
    // reales del archivo. Como el ring buffer entre el decoder y el
    // callback de audio es un simple stream de floats intercalados (sin
    // noción de canal propia), abrir el dispositivo en MONO mientras el
    // archivo es ESTÉREO hace que el callback consuma la mitad de samples
    // por segundo de reloj real que los que el archivo necesita — sonando
    // exactamente a la mitad de velocidad. Ahora se prioriza una config
    // que además tenga el MISMO número de canales que el archivo; si
    // ninguna coincide en canales (dispositivo mono real con un archivo
    // estéreo, por ejemplo), se cae al comportamiento de antes en vez de
    // fallar la reproducción — no hay downmix/upmix implementado todavía,
    // así que ese caso puntual puede seguir sonando mal, pero es mucho
    // menos común que el caso de arriba.
    let rate_and_channels_match = supported_configs.iter().find(|c| {
        desired_rate >= c.min_sample_rate().0 && desired_rate <= c.max_sample_rate().0 && c.channels() == source_channels
    });
    let rate_only_match = supported_configs
        .iter()
        .find(|c| desired_rate >= c.min_sample_rate().0 && desired_rate <= c.max_sample_rate().0);
    let chosen = rate_and_channels_match.or(rate_only_match).cloned();

    let (config, output_rate, needs_resample, supported_buffer) = match chosen {
        Some(range) => {
            let buffer = range.buffer_size().clone();
            let cfg = range.with_sample_rate(SampleRate(desired_rate));
            (cfg.config(), desired_rate, false, buffer)
        }
        None => match device.default_output_config() {
            Ok(default_cfg) => {
                let rate = default_cfg.sample_rate().0;
                let buffer = default_cfg.buffer_size().clone();
                (default_cfg.config(), rate, rate != desired_rate, buffer)
            }
            Err(e) => {
                let _ = setup_tx.send(SetupResult::Err(format!(
                    "No se encontró una configuración de salida válida: {e}"
                )));
                return;
            }
        },
    };

    // Ahora que conocemos el sample rate real de salida, actualizamos el
    // motor de EQ compartido (hasta ahora tenía un valor placeholder).
    eq.lock().unwrap_or_else(|e| e.into_inner()).set_sample_rate(output_rate as f32);

    let channels = config.channels as usize;
    eq.lock().unwrap_or_else(|e| e.into_inner()).set_channels(channels);
    let (mut producer, consumer) = RingBuffer::<f32>::new(RING_CAPACITY_SAMPLES);

    // --- Hilo hijo de decodificación (productor) ---
    // Punto 125 (evaluar remuestrador): solo se construye si de verdad hace
    // falta (el dispositivo no soporta el sample rate nativo del archivo —
    // caso poco común). `rubato::SincFixedIn` puede fallar a construirse
    // con parámetros inválidos (no debería pasar con los fijos de acá,
    // pero por las dudas cae de vuelta a NO remuestrear antes que fallar
    // toda la reproducción por esto).
    let mut resampler = if needs_resample {
        match crate::audio::resampler::StreamResampler::new(desired_rate, output_rate, channels) {
            Ok(r) => Some(r),
            Err(e) => {
                log::error!("No se pudo crear el remuestreador ({e}), sigue sin remuestrear");
                None
            }
        }
    } else {
        None
    };
    let decode_stop_flag = stop_flag.clone();
    // Hallazgo (auditoría, carrera de seek): se necesita una copia propia de
    // `seek_epoch` para el hilo de decodificación — ver el comentario grande
    // más abajo, junto a `pending_seek_epoch`, sobre por qué.
    let seek_epoch_decode = seek_epoch.clone();
    let decode_thread = thread::Builder::new().name("sonora-decode".into()).spawn(move || {
      // Un archivo corrupto puede hacer entrar en pánico al decodificador: sin
      // esto el hilo moría en silencio, la app quedaba muda y nunca se enteraba
      // de que la canción "terminó".
      let ended_on_panic = ended.clone();
      let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        // Hallazgo (auditoría): epoch visto ANTES de tomar un `seek_request`
        // pendiente — si cambia mientras se decodifica ese seek (porque llegó
        // uno más nuevo), los samples que este bloque está por empujar
        // corresponden a un seek ya obsoleto y hay que descartarlos en vez de
        // dejar que el callback de audio (que va a notar el epoch nuevo) los
        // confunda con audio "viejo" y borre de más — o, peor, que sean
        // samples correctos del seek nuevo y el vaciado los borre a ELLOS por
        // error. Ver el comentario grande en `PlaybackHandle::seek_to`.
        let mut pending_seek_epoch: Option<u64> = None;
        loop {
            if decode_stop_flag.load(Ordering::SeqCst) {
                break;
            }

            let pending_seek = seek_request.lock().unwrap_or_else(|e| e.into_inner()).take();
            if let Some(target_secs) = pending_seek {
                pending_seek_epoch = Some(seek_epoch_decode.load(Ordering::SeqCst));
                if let Err(e) = source.seek(target_secs) {
                    log::error!("Error haciendo seek: {e}");
                }
                if let Some(r) = resampler.as_mut() {
                    r.reset();
                }
            }

            // Si mientras se decodificaba este bloque llegó un seek MÁS
            // NUEVO (el epoch ya no coincide con el que vimos al arrancar
            // este seek), estos samples son de un pedido obsoleto — se
            // descartan sin empujarlos, ya viene otro bloque en camino con
            // los samples correctos del seek más reciente.
            if let Some(seen) = pending_seek_epoch {
                if seek_epoch_decode.load(Ordering::SeqCst) != seen {
                    pending_seek_epoch = None;
                    continue;
                }
            }

            match source.next_block() {
                Ok(Some(block)) => {
                    // El ring buffer y el callback de salida hablan en los
                    // canales del DISPOSITIVO: si el archivo tiene otra
                    // cantidad (mono en un dispositivo estéreo, 5.1 en
                    // estéreo) se convierte acá — sin esto sonaba al doble
                    // de velocidad (mono) o desfasado.
                    let block = remap_channels(block, source_channels as usize, channels);
                    let block = match resampler.as_mut() {
                        Some(r) => r.push(&block),
                        None => block,
                    };
                    let mut idx = 0;
                    while idx < block.len() {
                        // Punto (cuarta ronda): si mientras se está
                        // empujando este bloque (viejo, de ANTES del seek)
                        // llega un pedido de seek nuevo, se descarta el
                        // resto del bloque en vez de seguir insistiendo en
                        // meterlo — sin esto, justo cuando el callback de
                        // audio vaciaba el buffer para hacerle lugar al
                        // seek, este bucle (que estaba reintentando cada
                        // 5ms porque el buffer estaba lleno) aprovechaba
                        // ese espacio recién liberado para terminar de
                        // meter el resto del audio VIEJO, reintroduciendo
                        // el mismo glitch que se estaba arreglando.
                        if seek_request.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                            break;
                        }
                        match producer.push(block[idx]) {
                            Ok(()) => idx += 1,
                            Err(_) => {
                                if decode_stop_flag.load(Ordering::SeqCst) {
                                    return;
                                }
                                thread::sleep(Duration::from_millis(5));
                            }
                        }
                    }
                }
                Ok(None) => {
                    // Punto 125: si se estaba remuestreando, puede quedar
                    // menos de un chunk sin procesar en el buffer interno
                    // del resampler — sin esto se perdía la colita final de
                    // la canción (hasta ~23ms).
                    if let Some(r) = resampler.as_mut() {
                        let tail = r.flush();
                        let mut idx = 0;
                        while idx < tail.len() {
                            match producer.push(tail[idx]) {
                                Ok(()) => idx += 1,
                                Err(_) => {
                                    if decode_stop_flag.load(Ordering::SeqCst) {
                                        return;
                                    }
                                    thread::sleep(Duration::from_millis(5));
                                }
                            }
                        }
                    }
                    ended.store(true, Ordering::SeqCst);
                    break;
                }
                Err(e) => {
                    // Hallazgo (auditoría): antes se tragaba el error real
                    // (`Err(_)`) sin loguearlo — a diferencia del resto del
                    // archivo, que sí loguea sistemáticamente errores de
                    // seek/remuestreo. Esto no es el EOF benigno (que ya se
                    // maneja arriba como `Ok(None)`), es un error de verdad.
                    log::error!("Error decodificando: {e}");
                    ended.store(true, Ordering::SeqCst);
                    break;
                }
            }
        }
      }));
      if outcome.is_err() {
          log::error!("El hilo de decodificación entró en pánico (archivo dañado)");
          ended_on_panic.store(true, Ordering::SeqCst);
      }
    });

    // Buffer de salida corto (~20 ms) cuando el dispositivo deja elegirlo: el valor por defecto de
    // ALSA/PipeWire/WASAPI suele ser de 100-500 ms, y eso es lo que se oía como retraso al pausar,
    // reanudar o saltar de lugar (y desplazaba las marcas del sincronizador de letras). Si el
    // dispositivo rechaza ese tamaño se reintenta con el que trae por defecto.
    let consumer = Arc::new(Mutex::new(consumer));
    let build_stream = |cfg: &cpal::StreamConfig| {
        let consumer = consumer.clone();
        let volume_cb = volume.clone();
        let eq_cb = eq.clone();
        let is_paused_cb = is_paused.clone();
        let position_cb = position_samples_played.clone();
        let visualizer_samples_cb = visualizer_samples.clone();
        let seek_epoch_cb = seek_epoch.clone();
        let lost_cb = output_lost.clone();
        let mut watch = StreamErrorWatch::new(Instant::now());
        let mut last_seen_seek_epoch = seek_epoch_cb.load(Ordering::SeqCst);
        device.build_output_stream(
            cfg,
            move |data: &mut [f32], _| {
                let Ok(mut consumer) = consumer.try_lock() else {
                    data.fill(0.0);
                    return;
                };
                // Ver el comentario en `PlaybackHandle::seek_to` — esto corre
                // en CADA callback (esté pausado o no) para vaciar de una
                // cualquier audio viejo que haya quedado en el buffer de un
                // seek reciente, en vez de dejar que se reproduzca antes que
                // el audio nuevo cuando se reanuda desde pausa.
                let current_seek_epoch = seek_epoch_cb.load(Ordering::SeqCst);
                if current_seek_epoch != last_seen_seek_epoch {
                    last_seen_seek_epoch = current_seek_epoch;
                    while consumer.pop().is_ok() {}
                }

                if is_paused_cb.load(Ordering::Relaxed) {
                    data.fill(0.0);
                    // En pausa el visualizador debe quedar en silencio, no
                    // repitiendo el último trozo.
                    if let Ok(mut buf) = visualizer_samples_cb.try_lock() {
                        buf.clear();
                    }
                    return;
                }
                let vol = perceptual_volume_gain(f32::from_bits(volume_cb.load(Ordering::Relaxed)));
                for sample in data.iter_mut() {
                    *sample = consumer.pop().unwrap_or(0.0) * vol;
                }
                position_cb.fetch_add(data.len() as u64, Ordering::Relaxed);

                if let Ok(mut eq) = eq_cb.try_lock() {
                    eq.process(data);
                }

                // Punto: alimentar al visualizador con audio real. `try_lock`
                // (no `lock`) para no arriesgar bloquear jamás el callback de
                // audio en tiempo real si el frontend está leyendo justo en
                // este instante — si está ocupado, simplemente se salta este
                // frame y se actualiza en el próximo callback (son ~cada
                // 10-90ms, no se nota).
                if let Ok(mut buf) = visualizer_samples_cb.try_lock() {
                    // Sin el volumen: el visualizador no debe apagarse ni
                    // ensuciarse al bajar la perilla.
                    let undo_volume = if vol > 0.01 { 1.0 / vol } else { 0.0 };
                    push_visualizer_mono(&mut buf, data, channels, undo_volume);
                }
            },
            move |err| {
                // OJO: en ALSA, cuando el dispositivo desaparece, cpal llama aquí sin parar (miles de veces
                // por segundo) y no se detiene solo. Registrar cada llamada llegó a escribir 18 GB en seis
                // minutos. Se anota una vez, se avisa al hilo de audio para que cierre el stream y, mientras
                // lo hace, se frena este hilo.
                if lost_cb.load(Ordering::SeqCst) {
                    thread::sleep(Duration::from_millis(20));
                    return;
                }
                if watch.first() {
                    log::error!("Error en el stream de audio: {err}");
                }
                // En Windows (WASAPI) cpal abandona el stream al primer error.
                let fatal = cfg!(windows) || matches!(err, cpal::StreamError::DeviceNotAvailable);
                if watch.report(fatal, Instant::now()) {
                    log::error!("La salida de audio dejó de responder ({err}); se cierra para abrirla de nuevo");
                    lost_cb.store(true, Ordering::SeqCst);
                }
            },
            None,
        )
    };

    let low_latency_frames: Option<u32> = match &supported_buffer {
        cpal::SupportedBufferSize::Range { min, max } if *max >= 128 => {
            Some(((output_rate as f64 * 0.02) as u32).clamp((*min).max(128), *max))
        }
        _ => None,
    };
    let mut stream_result = None;
    if let Some(frames) = low_latency_frames {
        let mut low = config.clone();
        low.buffer_size = cpal::BufferSize::Fixed(frames);
        match build_stream(&low) {
            Ok(s) => {
                log::info!("Salida de audio con buffer de {frames} cuadros");
                stream_result = Some(Ok(s));
            }
            Err(e) => log::warn!("El dispositivo rechazó un buffer de {frames} cuadros ({e}); se usa el predeterminado"),
        }
    }
    let stream_result = stream_result.unwrap_or_else(|| build_stream(&config));

    let stream = match stream_result {
        Ok(s) => s,
        Err(e) => {
            let _ = setup_tx.send(SetupResult::Err(format!("No se pudo abrir el stream de audio: {e}")));
            stop_flag.store(true, Ordering::SeqCst);
            let _ = decode_thread.map(|h| h.join());
            return;
        }
    };

    if let Err(e) = stream.play() {
        let _ = setup_tx.send(SetupResult::Err(format!("No se pudo iniciar la reproducción: {e}")));
        // Hallazgo (auditoría): a diferencia de los dos caminos de error de
        // arriba (falla `build_output_stream`), acá faltaba avisarle al
        // hilo de decodificación que se corte y esperarlo — sin esto el
        // hilo quedaba corriendo para siempre (fuga), reintentando empujar
        // samples a un ring buffer que ya nadie iba a consumir.
        stop_flag.store(true, Ordering::SeqCst);
        let _ = decode_thread.map(|h| h.join());
        return;
    }

    let _ = setup_tx.send(SetupResult::Ok {
        output_rate,
        channels: config.channels,
        bit_perfect_active: false,
    });

    // Mantener el stream (y este hilo) vivo hasta que se pida detener o la salida se pierda.
    while !stop_flag.load(Ordering::SeqCst) && !output_lost.load(Ordering::SeqCst) {
        thread::sleep(Duration::from_millis(50));
    }

    drop(stream); // deja de sonar acá, al final del hilo, nunca "viajó" a otro thread
    stop_flag.store(true, Ordering::SeqCst); // el hilo de decodificación también termina
    if let Ok(handle) = decode_thread {
        let _ = handle.join();
    }
}

/// Punto 1 (ronda I): cuerpo del hilo de audio cuando se consiguió abrir
/// modo exclusivo bit-perfecto — reemplaza por completo la sección de cpal
/// de `run_audio_thread` de más arriba (nunca se llega a esa parte si esta
/// función corre). El hilo hijo de decodificación es CASI idéntico al del
/// camino compartido (mismo ring buffer, mismo manejo de seek) — la única
/// diferencia real es que acá NUNCA se resamplea: bit-perfecto exige el
/// sample rate nativo exacto, no uno "parecido".
///
/// Deliberadamente NO se aplica `eq` ni `volume` acá — ver el comentario
/// grande al principio de `wasapi_exclusive.rs` sobre por qué cualquier
/// procesamiento por software rompería la promesa de "bit-perfecto". El
/// volumen/EQ de Sonora quedan sin efecto mientras suena así (documentado
/// en Configuración).
fn run_audio_thread_exclusive(
    mut source: DecodedSource,
    exclusive: ExclusiveStream,
    stop_flag: Arc<AtomicBool>,
    is_paused: Arc<AtomicBool>,
    position_samples_played: Arc<AtomicU64>,
    seek_request: Arc<Mutex<Option<f64>>>,
    seek_epoch: Arc<AtomicU64>,
    ended: Arc<AtomicBool>,
    output_lost: Arc<AtomicBool>,
    visualizer_samples: Arc<Mutex<Vec<f32>>>,
    setup_tx: mpsc::Sender<SetupResult>,
) {
    let channels = exclusive.channels as usize;
    let (mut producer, mut consumer) = RingBuffer::<f32>::new(RING_CAPACITY_SAMPLES);

    let decode_stop_flag = stop_flag.clone();
    // Ver el comentario grande en el hilo de decodificación del camino
    // compartido (`run_audio_thread`) sobre por qué hace falta esta copia
    // de `seek_epoch` y `pending_seek_epoch` — mismo fix, mismo bug de
    // carrera, aplicado acá también (punto 2 del hallazgo de auditoría).
    let seek_epoch_decode = seek_epoch.clone();
    let decode_thread = thread::Builder::new().name("sonora-decode-exclusive".into()).spawn(move || {
        let mut pending_seek_epoch: Option<u64> = None;
        loop {
            if decode_stop_flag.load(Ordering::SeqCst) {
                break;
            }
            if let Some(target_secs) = seek_request.lock().unwrap_or_else(|e| e.into_inner()).take() {
                pending_seek_epoch = Some(seek_epoch_decode.load(Ordering::SeqCst));
                if let Err(e) = source.seek(target_secs) {
                    log::error!("Error haciendo seek: {e}");
                }
            }
            if let Some(seen) = pending_seek_epoch {
                if seek_epoch_decode.load(Ordering::SeqCst) != seen {
                    pending_seek_epoch = None;
                    continue;
                }
            }
            match source.next_block() {
                Ok(Some(block)) => {
                    let mut idx = 0;
                    while idx < block.len() {
                        if seek_request.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
                            break;
                        }
                        match producer.push(block[idx]) {
                            Ok(()) => idx += 1,
                            Err(_) => {
                                if decode_stop_flag.load(Ordering::SeqCst) {
                                    return;
                                }
                                thread::sleep(Duration::from_millis(5));
                            }
                        }
                    }
                }
                Ok(None) => {
                    ended.store(true, Ordering::SeqCst);
                    break;
                }
                Err(e) => {
                    log::error!("Error decodificando: {e}");
                    ended.store(true, Ordering::SeqCst);
                    break;
                }
            }
        }
    });

    if let Err(e) = exclusive.start() {
        let _ = setup_tx.send(SetupResult::Err(format!("No se pudo iniciar el modo exclusivo: {e}")));
        stop_flag.store(true, Ordering::SeqCst);
        let _ = decode_thread.map(|h| h.join());
        return;
    }

    let _ = setup_tx.send(SetupResult::Ok {
        output_rate: exclusive.sample_rate,
        channels: exclusive.channels,
        bit_perfect_active: true,
    });

    ExclusiveStream::boost_current_thread_priority();

    let bits = exclusive.bits_per_sample;
    let bytes_per_sample = (bits / 8) as usize;
    let mut last_seen_seek_epoch = seek_epoch.load(Ordering::SeqCst);
    let mut scratch: Vec<f32> = vec![0.0; exclusive.buffer_frame_count() as usize * channels];

    while !stop_flag.load(Ordering::SeqCst) {
        let current_seek_epoch = seek_epoch.load(Ordering::SeqCst);
        if current_seek_epoch != last_seen_seek_epoch {
            last_seen_seek_epoch = current_seek_epoch;
            while consumer.pop().is_ok() {}
        }

        let paused = is_paused.load(Ordering::Relaxed);
        let result = exclusive.wait_and_fill(|ptr, frames| {
            let total_samples = frames as usize * channels;
            if scratch.len() != total_samples {
                scratch.resize(total_samples, 0.0);
            }
            for sample in scratch.iter_mut() {
                *sample = if paused { 0.0 } else { consumer.pop().unwrap_or(0.0) };
            }
            if !paused {
                position_samples_played.fetch_add(total_samples as u64, Ordering::Relaxed);
            }
            // SAFETY: `ptr` viene de `IAudioRenderClient::GetBuffer(frames)`,
            // que garantiza espacio para `frames * channels * bytes_per_sample`
            // bytes — exactamente `total_samples * bytes_per_sample`.
            let dst = unsafe { std::slice::from_raw_parts_mut(ptr, total_samples * bytes_per_sample) };
            for (i, s) in scratch.iter().enumerate() {
                wasapi_exclusive::write_sample_bytes(&mut dst[i * bytes_per_sample..(i + 1) * bytes_per_sample], *s, bits);
            }
            if let Ok(mut buf) = visualizer_samples.try_lock() {
                push_visualizer_mono(&mut buf, &scratch, channels, 1.0);
            }
        });

        if let Err(e) = result {
            log::error!("Error en el stream exclusivo: {e}");
            // Igual que en el camino compartido: la interfaz se entera y vuelve a abrir la salida.
            output_lost.store(true, Ordering::SeqCst);
            break;
        }
    }

    drop(exclusive);
    stop_flag.store(true, Ordering::SeqCst);
    if let Ok(handle) = decode_thread {
        let _ = handle.join();
    }
}


/// Decide cuándo los errores de la salida de audio significan que la salida se perdió: uno grave, o varios
/// seguidos en poco tiempo (un hipo suelto no obliga a reabrir nada).
struct StreamErrorWatch {
    window: Instant,
    count: u32,
    logged: bool,
}

impl StreamErrorWatch {
    const LIMIT: u32 = 5;
    const WINDOW: Duration = Duration::from_secs(2);

    fn new(now: Instant) -> Self {
        StreamErrorWatch { window: now, count: 0, logged: false }
    }

    /// true solo la primera vez dentro de la ventana actual (para no repetir el mensaje).
    fn first(&mut self) -> bool {
        !std::mem::replace(&mut self.logged, true)
    }

    fn report(&mut self, fatal: bool, now: Instant) -> bool {
        if now.duration_since(self.window) > Self::WINDOW {
            self.window = now;
            self.count = 0;
            self.logged = false;
        }
        self.count += 1;
        fatal || self.count >= Self::LIMIT
    }
}

/// Cuántas muestras mono (las últimas) se le entregan al visualizador por
/// pedido: el análisis de butterchurn usa justo una ventana de 1024.
const VISUALIZER_WINDOW: usize = 1024;

/// Agrega al buffer del visualizador el audio de un callback: mezcla los
/// canales intercalados a mono, deshace el volumen (`gain`) y conserva solo
/// la ventana más reciente. Antes se entregaba el último trozo tal cual,
/// con los canales intercalados leídos como si fueran uno solo, y de largo
/// variable según el dispositivo: eso ensuciaba el análisis de graves y
/// agudos del visualizador.
fn push_visualizer_mono(buf: &mut Vec<f32>, data: &[f32], channels: usize, gain: f32) {
    let channels = channels.max(1);
    for frame in data.chunks_exact(channels) {
        let mono = frame.iter().sum::<f32>() / channels as f32;
        buf.push((mono * gain).clamp(-1.0, 1.0));
    }
    if buf.len() > VISUALIZER_WINDOW {
        let excess = buf.len() - VISUALIZER_WINDOW;
        buf.drain(..excess);
    }
}

#[cfg(test)]
mod tests {
    use super::{push_visualizer_mono, remap_channels, StreamErrorWatch, VISUALIZER_WINDOW};
    use std::time::{Duration, Instant};

    #[test]
    fn un_error_suelto_no_cierra_la_salida_pero_una_rafaga_si() {
        let t = Instant::now();
        let mut w = StreamErrorWatch::new(t);
        assert!(w.first());
        assert!(!w.report(false, t));
        assert!(!w.first());
        // Errores muy separados no se acumulan.
        for i in 1..20u64 {
            assert!(!w.report(false, t + Duration::from_secs(i * 3)));
        }
        let later = t + Duration::from_secs(100);
        let lost: Vec<bool> = (0..5).map(|_| w.report(false, later)).collect();
        assert_eq!(lost, [false, false, false, false, true]);
        assert!(StreamErrorWatch::new(t).report(true, t));
    }

    #[test]
    fn visualizer_buffer_is_mono_window_without_volume() {
        let mut buf = Vec::new();
        // estéreo intercalado: L = 0.25, R = 0.15 → mono 0.2; volumen 0.5 → 0.4
        let data: Vec<f32> = (0..3000).flat_map(|_| [0.25, 0.15]).collect();
        push_visualizer_mono(&mut buf, &data, 2, 2.0);
        assert_eq!(buf.len(), VISUALIZER_WINDOW);
        assert!(buf.iter().all(|v| (v - 0.4).abs() < 1e-6));
        // un callback chico se agrega al final sin pasarse de la ventana
        push_visualizer_mono(&mut buf, &[1.0, 1.0], 2, 1.0);
        assert_eq!(buf.len(), VISUALIZER_WINDOW);
        assert_eq!(*buf.last().unwrap(), 1.0);
    }


    #[test]
    fn mono_se_duplica_a_estereo() {
        assert_eq!(remap_channels(vec![0.1, 0.2, 0.3], 1, 2), vec![0.1, 0.1, 0.2, 0.2, 0.3, 0.3]);
    }

    #[test]
    fn estereo_a_mono_promedia() {
        assert_eq!(remap_channels(vec![0.2, 0.4, 1.0, 0.0], 2, 1), vec![0.3, 0.5]);
    }

    #[test]
    fn cinco_punto_uno_baja_a_estereo() {
        let out = remap_channels(vec![0.5; 12], 6, 2);
        assert_eq!(out.len(), 4); // 2 frames de entrada -> 2 frames estéreo
    }

    #[test]
    fn mismo_numero_de_canales_no_toca_nada() {
        let v = vec![0.1, 0.2, 0.3, 0.4];
        assert_eq!(remap_channels(v.clone(), 2, 2), v);
    }
}
