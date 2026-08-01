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
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::SampleRate;
use rtrb::RingBuffer;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const RING_CAPACITY_SAMPLES: usize = 1024 * 8; // ~90ms @ 48kHz estéreo — chico a propósito
// para que un seek "se sienta" casi instantáneo (el buffer viejo se vacía
// rápido); en un PC de alta gama decodificar más rápido que el playback
// para rellenarlo de nuevo no es un problema.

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
    /// Ventana de los últimos samples reales que sonaron (mono, post-EQ),
    /// para que el visualizador del frontend pueda reaccionar al audio de
    /// verdad en vez de a silencio. Se sobreescribe en cada callback de
    /// audio; el frontend la lee periódicamente (ver `get_visualizer_samples`).
    pub visualizer_samples: Arc<Mutex<Vec<f32>>>,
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
        self.eq.lock().unwrap().set_profile(profile);
    }

    pub fn set_eq_bypass(&self, bypass: bool) {
        self.eq.lock().unwrap().set_bypass(bypass);
    }

    pub fn set_normalization_enabled(&self, enabled: bool) {
        self.eq.lock().unwrap().set_normalization_enabled(enabled);
    }

    pub fn set_normalization_gain_db(&self, gain_db: f32) {
        self.eq.lock().unwrap().set_normalization_gain_db(gain_db);
    }

    pub fn position_secs(&self) -> f64 {
        let frames = self.position_samples_played.load(Ordering::Relaxed) as f64 / self.channels.max(1) as f64;
        frames / self.output_sample_rate as f64
    }

    pub fn seek_to(&self, position_secs: f64) {
        *self.seek_request.lock().unwrap() = Some(position_secs);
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
    Ok { output_rate: u32, channels: u16 },
    Err(String),
}

/// Abre el dispositivo de salida por defecto e inicia la reproducción de
/// `path` desde el principio. Bloquea brevemente (lo que tarda en abrirse
/// el dispositivo, no en decodificar el archivo completo) hasta confirmar
/// que el stream arrancó, y devuelve el handle de control.
pub fn play_file(path: PathBuf, initial_volume: f32) -> anyhow::Result<PlaybackHandle> {
    play_file_on_device(path, initial_volume, None)
}

/// Punto 2 (novena ronda): igual que `play_file`, pero permite fijar a mano
/// un dispositivo de salida por NOMBRE en vez de usar siempre el
/// predeterminado del sistema — Configuración → Reproducción lo expone como
/// una selección explícita. `None` (o un nombre que ya no exista, ej. un
/// USB desconectado) cae de vuelta al predeterminado del sistema en vez de
/// fallar.
pub fn play_file_on_device(
    path: PathBuf,
    initial_volume: f32,
    output_device_name: Option<String>,
) -> anyhow::Result<PlaybackHandle> {
    let stop_flag = Arc::new(AtomicBool::new(false));
    let volume = Arc::new(AtomicU32::new(initial_volume.clamp(0.0, 1.0).to_bits()));
    let eq = Arc::new(Mutex::new(EqEngine::new(44_100.0))); // sample rate real se fija apenas se conoce, abajo
    let is_paused = Arc::new(AtomicBool::new(false));
    let position_samples_played = Arc::new(AtomicU64::new(0));
    let seek_request: Arc<Mutex<Option<f64>>> = Arc::new(Mutex::new(None));
    let seek_epoch = Arc::new(AtomicU64::new(0));
    let ended = Arc::new(AtomicBool::new(false));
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
        let visualizer_samples = visualizer_samples.clone();

        thread::Builder::new()
            .name("sonora-audio".into())
            .spawn(move || {
                run_audio_thread(
                    path,
                    output_device_name,
                    stop_flag,
                    volume,
                    eq,
                    is_paused,
                    position_samples_played,
                    seek_request,
                    seek_epoch,
                    ended,
                    visualizer_samples,
                    setup_tx,
                );
            })?;
    }

    match setup_rx.recv_timeout(Duration::from_secs(10)) {
        Ok(SetupResult::Ok { output_rate, channels }) => Ok(PlaybackHandle {
            volume,
            eq,
            is_paused,
            position_samples_played,
            output_sample_rate: output_rate,
            channels,
            ended,
            visualizer_samples,
            stop_flag,
            seek_request,
            seek_epoch,
        }),
        Ok(SetupResult::Err(msg)) => Err(anyhow::anyhow!(msg)),
        Err(_) => Err(anyhow::anyhow!(
            "Tiempo de espera agotado abriendo el dispositivo de audio"
        )),
    }
}

/// Cuerpo del hilo de audio dedicado. Todo lo que no es Send (Device,
/// Stream) vive únicamente en variables locales de esta función y nunca
/// se devuelve ni se comparte.
fn run_audio_thread(
    path: PathBuf,
    output_device_name: Option<String>,
    stop_flag: Arc<AtomicBool>,
    volume: Arc<AtomicU32>,
    eq: Arc<Mutex<EqEngine>>,
    is_paused: Arc<AtomicBool>,
    position_samples_played: Arc<AtomicU64>,
    seek_request: Arc<Mutex<Option<f64>>>,
    seek_epoch: Arc<AtomicU64>,
    ended: Arc<AtomicBool>,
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
    let supported_configs: Vec<_> = match device.supported_output_configs() {
        Ok(c) => c.collect(),
        Err(e) => {
            let _ = setup_tx.send(SetupResult::Err(format!("Error consultando el dispositivo: {e}")));
            return;
        }
    };

    let chosen = supported_configs
        .iter()
        .find(|c| desired_rate >= c.min_sample_rate().0 && desired_rate <= c.max_sample_rate().0)
        .cloned();

    let (config, output_rate, needs_resample) = match chosen {
        Some(range) => {
            let cfg = range.with_sample_rate(SampleRate(desired_rate));
            (cfg.config(), desired_rate, false)
        }
        None => match device.default_output_config() {
            Ok(default_cfg) => {
                let rate = default_cfg.sample_rate().0;
                (default_cfg.config(), rate, rate != desired_rate)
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
    eq.lock().unwrap().set_sample_rate(output_rate as f32);

    let channels = config.channels as usize;
    let (mut producer, mut consumer) = RingBuffer::<f32>::new(RING_CAPACITY_SAMPLES);

    // --- Hilo hijo de decodificación (productor) ---
    let decode_stop_flag = stop_flag.clone();
    let decode_thread = thread::Builder::new().name("sonora-decode".into()).spawn(move || {
        let resample_ratio = output_rate as f64 / desired_rate as f64;
        let mut resample_acc: f64 = 0.0;

        loop {
            if decode_stop_flag.load(Ordering::SeqCst) {
                break;
            }

            if let Some(target_secs) = seek_request.lock().unwrap().take() {
                if let Err(e) = source.seek(target_secs) {
                    log::error!("Error haciendo seek: {e}");
                }
                resample_acc = 0.0;
            }

            match source.next_block() {
                Ok(Some(block)) => {
                    let block = if needs_resample {
                        linear_resample(&block, channels, resample_ratio, &mut resample_acc)
                    } else {
                        block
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
                        if seek_request.lock().unwrap().is_some() {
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
                Err(_) => {
                    ended.store(true, Ordering::SeqCst);
                    break;
                }
            }
        }
    });

    let volume_cb = volume;
    let eq_cb = eq;
    let is_paused_cb = is_paused;
    let position_cb = position_samples_played;
    let visualizer_samples_cb = visualizer_samples;
    let seek_epoch_cb = seek_epoch;
    let mut last_seen_seek_epoch = seek_epoch_cb.load(Ordering::SeqCst);

    let stream_result = device.build_output_stream(
        &config,
        move |data: &mut [f32], _| {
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
                return;
            }
            let vol = f32::from_bits(volume_cb.load(Ordering::Relaxed));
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
                buf.clear();
                buf.extend_from_slice(data);
            }
        },
        move |err| {
            log::error!("Error en el stream de audio: {err}");
        },
        None,
    );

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
        return;
    }

    let _ = setup_tx.send(SetupResult::Ok {
        output_rate,
        channels: config.channels,
    });

    // Mantener el stream (y este hilo) vivo hasta que se pida detener.
    while !stop_flag.load(Ordering::SeqCst) {
        thread::sleep(Duration::from_millis(50));
    }

    drop(stream); // deja de sonar acá, al final del hilo, nunca "viajó" a otro thread
    if let Ok(handle) = decode_thread {
        let _ = handle.join();
    }
}

/// Resampleo lineal simple (fallback para cuando el dispositivo no soporta
/// el sample rate nativo del archivo). Ver nota en el README sobre
/// reemplazarlo por `rubato::SincFixedIn` si se necesita más fidelidad en
/// ese caso puntual.
fn linear_resample(input: &[f32], channels: usize, ratio: f64, acc: &mut f64) -> Vec<f32> {
    if channels == 0 || input.is_empty() {
        return Vec::new();
    }
    let frames_in = input.len() / channels;
    let frames_out = ((frames_in as f64) * ratio) as usize;
    let mut out = Vec::with_capacity(frames_out * channels);

    for i in 0..frames_out {
        let src_pos = *acc + (i as f64) / ratio;
        let idx = src_pos.floor() as usize;
        let frac = src_pos.fract() as f32;
        for ch in 0..channels {
            let i0 = (idx * channels + ch).min(input.len() - 1);
            let i1 = ((idx + 1) * channels + ch).min(input.len() - 1);
            out.push(input[i0] * (1.0 - frac) + input[i1] * frac);
        }
    }
    *acc = 0.0;
    out
}
