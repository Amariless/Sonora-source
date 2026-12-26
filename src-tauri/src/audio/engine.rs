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
use crate::audio::resampler::StreamResampler;
use crate::audio::wasapi_exclusive::{self, ExclusiveStream};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::SampleRate;
use rtrb::{Consumer, Producer, RingBuffer};
use std::path::{Path, PathBuf};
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

/// Cuánto multiplicar lo que sale para recuperar la señal sin volumen (la del visualizador). El corte es para el
/// silencio: con 0.01 se apagaba el visualizador por debajo de ~20 % de volumen (-40 dB en la curva de arriba).
fn undo_volume_gain(vol: f32) -> f32 {
    if vol > 0.001 {
        1.0 / vol
    } else {
        0.0
    }
}

/// Sin cambio de canción pendiente (ver `Chain::boundary`).
const NO_BOUNDARY: u64 = u64::MAX;

/// Fundido muy corto al pausar y reanudar: cortar la onda de golpe suena como un chasquido.
const PAUSE_RAMP_SECS: f32 = 0.01;

/// La canción que viene, ya abierta, esperando a que termine la que suena.
#[derive(Default)]
struct NextSlot {
    next: Option<(PathBuf, DecodedSource)>,
    /// La que el decodificador ya empezó a leer pero que todavía no se oye.
    chained: Option<PathBuf>,
    /// El decodificador terminó (o esta salida no admite encadenar): ya no se puede poner nada.
    closed: bool,
}

/// Lo que comparten el decodificador, la salida y el resto de la app para pasar de una canción a la
/// siguiente sin silencio (misma salida abierta, las muestras van seguidas en el mismo buffer).
struct Chain {
    slot: Mutex<NextSlot>,
    /// Número de muestra (contando todas las que pasaron por el buffer) donde empieza la canción
    /// siguiente, o `NO_BOUNDARY`. Quien lo cambia a `NO_BOUNDARY` primero (la salida al llegar, o un
    /// salto de posición antes de llegar) decide qué pasa.
    boundary: AtomicU64,
    /// Muestras sacadas del buffer. Solo la escribe la salida.
    consumed: AtomicU64,
    /// Cuántas veces ya se oyó empezar la canción siguiente.
    transitions: AtomicU64,
    /// Un salto de posición canceló un cambio pendiente: el decodificador debe volver a la anterior.
    rollback: AtomicBool,
    /// Ganancia (ReplayGain) de la canción que suena y de la que viene.
    gain: AtomicU32,
    next_gain: AtomicU32,
    /// Ganancia del fundido cruzado, aparte del volumen: el volumen pasa por una curva logarítmica y
    /// mezclarlos hundía el sonido a la mitad del cruce.
    fade: Arc<AtomicU32>,
}

impl Chain {
    fn new(gain: f32, fade: f32) -> Self {
        Chain {
            slot: Mutex::new(NextSlot::default()),
            boundary: AtomicU64::new(NO_BOUNDARY),
            consumed: AtomicU64::new(0),
            transitions: AtomicU64::new(0),
            rollback: AtomicBool::new(false),
            gain: AtomicU32::new(gain.to_bits()),
            next_gain: AtomicU32::new(1f32.to_bits()),
            fade: Arc::new(AtomicU32::new(fade.to_bits())),
        }
    }

    fn slot(&self) -> std::sync::MutexGuard<'_, NextSlot> {
        self.slot.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Cómo abrir una canción (ver `play_file_on_device`).
pub struct PlayOptions {
    pub volume: f32,
    /// `None` = el predeterminado del sistema.
    pub output_device: Option<String>,
    pub bit_perfect: bool,
    pub start_paused: bool,
    /// Ganancia ReplayGain ya calculada (1.0 = sin cambio).
    pub gain: f32,
    /// Ganancia inicial del fundido cruzado (1.0 fuera de un cruce).
    pub fade: f32,
}

impl Default for PlayOptions {
    fn default() -> Self {
        PlayOptions { volume: 1.0, output_device: None, bit_perfect: false, start_paused: false, gain: 1.0, fade: 1.0 }
    }
}

/// Ganancias (saliente, entrante) de un fundido cruzado, con `t` de 0 a 1. Curva de potencia constante
/// (cuarto de seno), para que no haya un "pozo" de volumen a la mitad, con un poco de margen en el centro
/// para que dos canciones fuertes sumadas no recorten.
pub fn crossfade_gains(t: f32) -> (f32, f32) {
    let t = t.clamp(0.0, 1.0);
    let angle = t * std::f32::consts::FRAC_PI_2;
    let headroom = 1.0 - 0.15 * (t * std::f32::consts::PI).sin();
    (angle.cos().max(0.0) * headroom, angle.sin() * headroom)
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
    chain: Arc<Chain>,
    /// Frecuencia y canales del archivo: solo se encadena otro con el mismo formato (si no, habría que
    /// remuestrear y se perdería calidad).
    source_format: (u32, usize),
}

impl PlaybackHandle {
    /// true si `path` ya está en espera (o ya se está leyendo para sonar a continuación).
    pub fn is_queued(&self, path: &Path) -> bool {
        let slot = self.chain.slot();
        slot.next.as_ref().is_some_and(|(p, _)| p == path)
            || (self.chain.boundary.load(Ordering::SeqCst) != NO_BOUNDARY && slot.chained.as_deref() == Some(path))
    }

    /// Deja `source` esperando para sonar pegada a la actual. `false` si no se puede (otro formato,
    /// salida bit-perfecta o ya es tarde).
    pub fn queue_next(&self, path: PathBuf, source: DecodedSource, gain: f32) -> bool {
        if (source.spec.rate, source.spec.channels.count()) != self.source_format {
            self.clear_next();
            return false;
        }
        let mut slot = self.chain.slot();
        if slot.closed || self.chain.boundary.load(Ordering::SeqCst) != NO_BOUNDARY {
            return false;
        }
        self.chain.next_gain.store(gain.to_bits(), Ordering::SeqCst);
        slot.next = Some((path, source));
        true
    }

    pub fn clear_next(&self) {
        self.chain.slot().next = None;
    }

    /// Cuántas canciones encadenadas ya empezaron a oírse en esta salida.
    pub fn transitions(&self) -> u64 {
        self.chain.transitions.load(Ordering::SeqCst)
    }

    pub fn set_gain(&self, gain: f32) {
        self.chain.gain.store(gain.to_bits(), Ordering::Relaxed);
    }

    pub fn fade(&self) -> f32 {
        f32::from_bits(self.chain.fade.load(Ordering::Relaxed))
    }

    pub fn set_fade(&self, fade: f32) {
        self.chain.fade.store(fade.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
    }

    /// El control del fundido suelto, para el hilo que hace el cruce cuando el handle ya está guardado.
    pub fn fade_control(&self) -> Arc<AtomicU32> {
        self.chain.fade.clone()
    }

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
        // Si el decodificador ya iba por la canción siguiente pero todavía se oye la actual, el salto es
        // dentro de la actual: se cancela el cambio pendiente.
        if self.chain.boundary.swap(NO_BOUNDARY, Ordering::SeqCst) != NO_BOUNDARY {
            self.chain.rollback.store(true, Ordering::SeqCst);
        }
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
    Ok { output_rate: u32, channels: u16, bit_perfect_active: bool, source_format: (u32, usize) },
    Err(String),
}

/// Abre el dispositivo de salida por defecto e inicia la reproducción de
/// `path` desde el principio. Bloquea brevemente (lo que tarda en abrirse
/// el dispositivo, no en decodificar el archivo completo) hasta confirmar
/// que el stream arrancó, y devuelve el handle de control.
pub fn play_file(path: PathBuf, initial_volume: f32) -> anyhow::Result<PlaybackHandle> {
    play_file_on_device(path, PlayOptions { volume: initial_volume, ..Default::default() })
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
pub fn play_file_on_device(path: PathBuf, options: PlayOptions) -> anyhow::Result<PlaybackHandle> {
    let PlayOptions { volume: initial_volume, output_device: output_device_name, bit_perfect, start_paused, gain, fade } =
        options;
    let chain = Arc::new(Chain::new(gain, fade));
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
        let chain = chain.clone();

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
                    chain,
                    setup_tx,
                );
            })?;
    }

    match setup_rx.recv_timeout(Duration::from_secs(10)) {
        Ok(SetupResult::Ok { output_rate, channels, bit_perfect_active, source_format }) => Ok(PlaybackHandle {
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
            chain,
            source_format,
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

struct DecodeControl {
    stop: Arc<AtomicBool>,
    seek_request: Arc<Mutex<Option<f64>>>,
    seek_epoch: Arc<AtomicU64>,
    ended: Arc<AtomicBool>,
    chain: Arc<Chain>,
    paused: Arc<AtomicBool>,
}

impl DecodeControl {
    fn seek_pending(&self) -> bool {
        self.seek_request.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }
}

/// Hilo productor: decodifica y mete las muestras en el buffer de salida. Al terminar un archivo sigue
/// directamente con el que esté en espera, sin cerrar nada.
fn decode_loop(
    mut producer: Producer<f32>,
    mut source: DecodedSource,
    mut path: PathBuf,
    mut resampler: Option<StreamResampler>,
    channels: usize,
    control: &DecodeControl,
) {
    let chain = &control.chain;
    // Todos los encadenados tienen los mismos canales que el primero (ver `queue_next`).
    let source_channels = source.spec.channels.count();
    // Muestras metidas en el buffer desde que se abrió la salida.
    let mut pushed = 0u64;
    // La que sonaba antes de encadenar, mientras todavía no se oye la siguiente.
    let mut previous: Option<(PathBuf, DecodedSource)> = None;
    let mut chained_at = 0u64;
    // Hallazgo (auditoría): epoch visto ANTES de tomar un `seek_request`
    // pendiente — si cambia mientras se decodifica ese seek (porque llegó
    // uno más nuevo), los samples que este bloque está por empujar
    // corresponden a un seek ya obsoleto y hay que descartarlos en vez de
    // dejar que el callback de audio (que va a notar el epoch nuevo) los
    // confunda con audio "viejo" y borre de más — o, peor, que sean
    // samples correctos del seek nuevo y el vaciado los borre a ELLOS por
    // error. Ver el comentario grande en `PlaybackHandle::seek_to`.
    let mut pending_seek_epoch: Option<u64> = None;

    // Mete un bloque entero. `false` = hay que cortar el hilo.
    let mut push = |block: &[f32], pushed: &mut u64, interruptible: bool| -> bool {
        let mut idx = 0;
        while idx < block.len() {
            // Punto (cuarta ronda): si mientras se está empujando este bloque (viejo, de ANTES del
            // seek) llega un pedido de seek nuevo, se descarta el resto del bloque en vez de seguir
            // insistiendo en meterlo — sin esto, justo cuando el callback de audio vaciaba el buffer
            // para hacerle lugar al seek, este bucle aprovechaba ese espacio recién liberado para
            // terminar de meter el resto del audio VIEJO. Solo se corta entre cuadros completos, para
            // no desparejar los canales.
            if interruptible && idx % channels == 0 && control.seek_pending() {
                break;
            }
            match producer.push(block[idx]) {
                Ok(()) => {
                    idx += 1;
                    *pushed += 1;
                }
                Err(_) => {
                    if control.stop.load(Ordering::SeqCst) {
                        return false;
                    }
                    // En pausa nadie vacía el buffer: mirar cada 5 ms despertaba el equipo 200 veces por segundo
                    // sin nada que hacer. Con 30 ms al reanudar sobran 60 ms de audio en el buffer.
                    thread::sleep(Duration::from_millis(if control.paused.load(Ordering::Relaxed) { 30 } else { 5 }));
                }
            }
        }
        true
    };

    loop {
        if control.stop.load(Ordering::SeqCst) {
            break;
        }
        if previous.is_some() && chain.transitions.load(Ordering::SeqCst) != chained_at {
            previous = None;
        }

        let pending_seek = control.seek_request.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(target_secs) = pending_seek {
            pending_seek_epoch = Some(control.seek_epoch.load(Ordering::SeqCst));
            let cancelled = chain.rollback.swap(false, Ordering::SeqCst)
                | (chain.boundary.swap(NO_BOUNDARY, Ordering::SeqCst) != NO_BOUNDARY);
            if cancelled {
                if let Some((previous_path, previous_source)) = previous.take() {
                    let next_path = std::mem::replace(&mut path, previous_path);
                    source = previous_source;
                    // La siguiente vuelve a quedar en espera, desde el principio.
                    let again = DecodedSource::open(&next_path).ok();
                    let mut slot = chain.slot();
                    slot.chained = None;
                    if slot.next.is_none() {
                        slot.next = again.map(|s| (next_path, s));
                    }
                }
            }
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
            if control.seek_epoch.load(Ordering::SeqCst) != seen {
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
                let block = remap_channels(block, source_channels, channels);
                let block = match resampler.as_mut() {
                    Some(r) => r.push(&block),
                    None => block,
                };
                if !push(&block, &mut pushed, true) {
                    return;
                }
                continue;
            }
            Ok(None) => {}
            // No es el final normal (eso es `Ok(None)`): se anota y se pasa a lo que siga.
            Err(e) => log::error!("Error decodificando: {e}"),
        }

        // Fin del archivo.
        if chain.boundary.load(Ordering::SeqCst) != NO_BOUNDARY || control.seek_pending() {
            thread::sleep(Duration::from_millis(5));
            continue;
        }
        let queued = {
            let mut slot = chain.slot();
            let queued = slot.next.take();
            match &queued {
                Some((next_path, _)) => slot.chained = Some(next_path.clone()),
                None => slot.closed = true,
            }
            queued
        };
        match queued {
            Some((next_path, next_source)) => {
                previous = Some((std::mem::replace(&mut path, next_path), std::mem::replace(&mut source, next_source)));
                chained_at = chain.transitions.load(Ordering::SeqCst);
                pending_seek_epoch = None;
                chain.boundary.store(pushed, Ordering::SeqCst);
            }
            None => {
                // Punto 125: si se estaba remuestreando, puede quedar
                // menos de un chunk sin procesar en el buffer interno
                // del resampler — sin esto se perdía la colita final de
                // la canción (hasta ~23ms).
                if let Some(r) = resampler.as_mut() {
                    let tail = r.flush();
                    if !push(&tail, &mut pushed, false) {
                        return;
                    }
                }
                control.ended.store(true, Ordering::SeqCst);
                break;
            }
        }
    }
}

struct OutputState {
    /// 0 = en pausa, 1 = sonando; entre medio, el fundido corto.
    ramp: f32,
    ramp_step: f32,
    /// Último salto de posición ya atendido.
    seek_epoch: u64,
}

/// Llena un bloque de salida desde el buffer. Devuelve `false` si quedó entero en silencio por la pausa.
/// Balance izquierda/derecha del reproductor clásico (-1 a 1, en bits de f32). Vale para toda salida, también
/// la de la canción siguiente; la interfaz lo devuelve a 0 al salir de ese modo.
static BALANCE: AtomicU32 = AtomicU32::new(0);

pub fn set_balance(value: f32) {
    let value = if value.is_finite() { value.clamp(-1.0, 1.0) } else { 0.0 };
    BALANCE.store(value.to_bits(), Ordering::Relaxed);
}

/// Baja el canal contrario al lado elegido; en mono no hace nada.
fn apply_balance(data: &mut [f32], channels: usize, balance: f32) {
    if balance == 0.0 || channels < 2 {
        return;
    }
    let (left, right) = (1.0 - balance.max(0.0), 1.0 + balance.min(0.0));
    for frame in data.chunks_mut(channels) {
        frame[0] *= left;
        if let Some(sample) = frame.get_mut(1) {
            *sample *= right;
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn fill_output(
    data: &mut [f32],
    consumer: &mut Consumer<f32>,
    channels: usize,
    state: &mut OutputState,
    paused: bool,
    seek_epoch: u64,
    volume: f32,
    chain: &Chain,
    position: &AtomicU64,
) -> bool {
    let channels = channels.max(1);
    let mut consumed = chain.consumed.load(Ordering::Relaxed);
    // Ver el comentario en `PlaybackHandle::seek_to` — esto corre
    // en CADA callback (esté pausado o no) para vaciar de una
    // cualquier audio viejo que haya quedado en el buffer de un
    // seek reciente, en vez de dejar que se reproduzca antes que
    // el audio nuevo cuando se reanuda desde pausa.
    if seek_epoch != state.seek_epoch {
        state.seek_epoch = seek_epoch;
        while consumer.pop().is_ok() {
            consumed += 1;
        }
        chain.consumed.store(consumed, Ordering::Relaxed);
    }

    if paused && state.ramp <= 0.0 {
        data.fill(0.0);
        return false;
    }

    let boundary = chain.boundary.load(Ordering::SeqCst);
    let mut gain = f32::from_bits(chain.gain.load(Ordering::Relaxed));
    let mut changed_track = false;
    let mut advanced = 0u64;
    for frame in data.chunks_mut(channels) {
        if paused && state.ramp <= 0.0 {
            frame.fill(0.0);
            continue;
        }
        if !changed_track
            && boundary != NO_BOUNDARY
            && consumed >= boundary
            && chain.boundary.compare_exchange(boundary, NO_BOUNDARY, Ordering::SeqCst, Ordering::SeqCst).is_ok()
        {
            // Aquí empieza a oírse la canción siguiente.
            gain = f32::from_bits(chain.next_gain.load(Ordering::SeqCst));
            chain.gain.store(gain.to_bits(), Ordering::Relaxed);
            chain.transitions.fetch_add(1, Ordering::SeqCst);
            changed_track = true;
            advanced = 0;
        }
        state.ramp = if paused {
            (state.ramp - state.ramp_step).max(0.0)
        } else {
            (state.ramp + state.ramp_step).min(1.0)
        };
        let level = gain * volume * state.ramp;
        // Solo cuadros completos: sacar medio cuadro dejaría los canales cruzados.
        if consumer.slots() >= frame.len() {
            for sample in frame.iter_mut() {
                *sample = consumer.pop().unwrap_or(0.0) * level;
            }
            consumed += frame.len() as u64;
        } else {
            frame.fill(0.0);
        }
        advanced += frame.len() as u64;
    }
    chain.consumed.store(consumed, Ordering::Relaxed);
    if changed_track {
        position.store(advanced, Ordering::Relaxed);
    } else {
        position.fetch_add(advanced, Ordering::Relaxed);
    }
    true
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
    chain: Arc<Chain>,
    setup_tx: mpsc::Sender<SetupResult>,
) {
    let source = match DecodedSource::open(&path) {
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
                    // El modo bit-perfecto necesita reabrir la salida con el formato de cada archivo.
                    chain.slot().closed = true;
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
    let (producer, consumer) = RingBuffer::<f32>::new(RING_CAPACITY_SAMPLES);

    // --- Hilo hijo de decodificación (productor) ---
    // Punto 125 (evaluar remuestrador): solo se construye si de verdad hace
    // falta (el dispositivo no soporta el sample rate nativo del archivo —
    // caso poco común). `rubato::SincFixedIn` puede fallar a construirse
    // con parámetros inválidos (no debería pasar con los fijos de acá,
    // pero por las dudas cae de vuelta a NO remuestrear antes que fallar
    // toda la reproducción por esto).
    let resampler = if needs_resample {
        match StreamResampler::new(desired_rate, output_rate, channels) {
            Ok(r) => Some(r),
            Err(e) => {
                log::error!("No se pudo crear el remuestreador ({e}), sigue sin remuestrear");
                None
            }
        }
    } else {
        None
    };
    let source_format = (source.spec.rate, source.spec.channels.count());
    let control = DecodeControl {
        stop: stop_flag.clone(),
        seek_request: seek_request.clone(),
        seek_epoch: seek_epoch.clone(),
        ended: ended.clone(),
        chain: chain.clone(),
        paused: is_paused.clone(),
    };
    let decode_thread = thread::Builder::new().name("sonora-decode".into()).spawn(move || {
        // Un archivo corrupto puede hacer entrar en pánico al decodificador: sin
        // esto el hilo moría en silencio, la app quedaba muda y nunca se enteraba
        // de que la canción "terminó".
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            decode_loop(producer, source, path, resampler, channels, &control);
        }));
        if outcome.is_err() {
            log::error!("El hilo de decodificación entró en pánico (archivo dañado)");
            control.ended.store(true, Ordering::SeqCst);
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
        let chain_cb = chain.clone();
        let lost_cb = output_lost.clone();
        let mut watch = StreamErrorWatch::new(Instant::now());
        let mut state = OutputState {
            ramp: if is_paused_cb.load(Ordering::SeqCst) { 0.0 } else { 1.0 },
            ramp_step: 1.0 / (output_rate as f32 * PAUSE_RAMP_SECS).max(1.0),
            seek_epoch: seek_epoch_cb.load(Ordering::SeqCst),
        };
        device.build_output_stream(
            cfg,
            move |data: &mut [f32], _| {
                let Ok(mut consumer) = consumer.try_lock() else {
                    data.fill(0.0);
                    return;
                };
                let vol = perceptual_volume_gain(f32::from_bits(volume_cb.load(Ordering::Relaxed)))
                    * f32::from_bits(chain_cb.fade.load(Ordering::Relaxed));
                let playing = fill_output(
                    data,
                    &mut consumer,
                    channels,
                    &mut state,
                    is_paused_cb.load(Ordering::Relaxed),
                    seek_epoch_cb.load(Ordering::SeqCst),
                    vol,
                    &chain_cb,
                    &position_cb,
                );
                if !playing {
                    // En pausa el visualizador debe quedar en silencio, no
                    // repitiendo el último trozo.
                    if let Ok(mut buf) = visualizer_samples_cb.try_lock() {
                        buf.clear();
                    }
                    return;
                }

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
                    push_visualizer_mono(&mut buf, data, channels, undo_volume_gain(vol));
                }
                // Después del visualizador: mover el balance no debe cambiar lo que se ve.
                apply_balance(data, channels, f32::from_bits(BALANCE.load(Ordering::Relaxed)));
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
        source_format,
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
    let source_format = (source.spec.rate, source.spec.channels.count());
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
        source_format,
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
    use super::*;
    use crate::audio::test_wav;

    /// Motor sin dispositivo: el decodificador corre en su hilo y la prueba hace de salida de audio.
    struct Bench {
        chain: Arc<Chain>,
        consumer: Consumer<f32>,
        state: OutputState,
        position: AtomicU64,
        control: (Arc<AtomicBool>, Arc<Mutex<Option<f64>>>, Arc<AtomicU64>, Arc<AtomicBool>),
        decoder: Option<thread::JoinHandle<()>>,
        files: Vec<PathBuf>,
        out: Vec<f32>,
    }

    /// Canción mono de `frames` cuadros, todos con el mismo valor.
    fn song(tag: &str, value: i16, frames: usize) -> PathBuf {
        let path = std::env::temp_dir().join(format!("sonora-motor-{tag}-{}.wav", std::process::id()));
        test_wav::write(&path, 8_000, &vec![value; frames]);
        path
    }

    impl Bench {
        fn new(first: PathBuf, second: Option<PathBuf>) -> Self {
            let (producer, consumer) = RingBuffer::<f32>::new(512);
            let chain = Arc::new(Chain::new(1.0, 1.0));
            let mut files = vec![first.clone()];
            if let Some(path) = second {
                chain.slot().next = Some((path.clone(), DecodedSource::open(&path).unwrap()));
                files.push(path);
            }
            let control = (
                Arc::new(AtomicBool::new(false)),
                Arc::new(Mutex::new(None)),
                Arc::new(AtomicU64::new(0)),
                Arc::new(AtomicBool::new(false)),
            );
            let ctl = DecodeControl {
                stop: control.0.clone(),
                seek_request: control.1.clone(),
                seek_epoch: control.2.clone(),
                ended: control.3.clone(),
                chain: chain.clone(),
                paused: Arc::new(AtomicBool::new(false)),
            };
            let source = DecodedSource::open(&first).unwrap();
            let decoder = thread::spawn(move || decode_loop(producer, source, first, None, 1, &ctl));
            Bench {
                chain,
                consumer,
                state: OutputState { ramp: 1.0, ramp_step: 0.25, seek_epoch: 0 },
                position: AtomicU64::new(0),
                control,
                decoder: Some(decoder),
                files,
                out: Vec::new(),
            }
        }

        /// Un "callback" de la salida. Antes espera a que haya con qué llenarlo.
        fn pull(&mut self, frames: usize, paused: bool) {
            for _ in 0..500 {
                if self.consumer.slots() >= frames || self.control.3.load(Ordering::SeqCst) {
                    break;
                }
                thread::sleep(Duration::from_millis(1));
            }
            let mut data = vec![0.0; frames];
            let epoch = self.control.2.load(Ordering::SeqCst);
            fill_output(&mut data, &mut self.consumer, 1, &mut self.state, paused, epoch, 1.0, &self.chain, &self.position);
            self.out.extend(data);
        }

        /// Hace lo mismo que `PlaybackHandle::seek_to`.
        fn seek(&self, secs: f64) {
            if self.chain.boundary.swap(NO_BOUNDARY, Ordering::SeqCst) != NO_BOUNDARY {
                self.chain.rollback.store(true, Ordering::SeqCst);
            }
            *self.control.1.lock().unwrap() = Some(secs);
            self.position.store((secs * 8_000.0) as u64, Ordering::SeqCst);
            self.control.2.fetch_add(1, Ordering::SeqCst);
        }

        fn ended(&self) -> bool {
            self.control.3.load(Ordering::SeqCst) && self.consumer.slots() == 0
        }
    }

    impl Drop for Bench {
        fn drop(&mut self) {
            self.control.0.store(true, Ordering::SeqCst);
            if let Some(h) = self.decoder.take() {
                let _ = h.join();
            }
            for f in &self.files {
                let _ = std::fs::remove_file(f);
            }
        }
    }

    fn count(out: &[f32], value: f32) -> usize {
        out.iter().filter(|v| (**v - value).abs() < 1e-3).count()
    }

    #[test]
    fn dos_canciones_suenan_pegadas_sin_una_muestra_de_silencio() {
        let mut b = Bench::new(song("a1", 8192, 3000), Some(song("b1", 16384, 2000)));
        while !b.ended() {
            b.pull(80, false);
        }
        assert!(b.out[..5000].iter().all(|v| *v != 0.0), "hay un hueco");
        assert_eq!(count(&b.out, 0.25), 3000);
        assert_eq!(count(&b.out, 0.5), 2000);
        assert_eq!(b.chain.transitions.load(Ordering::SeqCst), 1);
        // La posición volvió a empezar con la segunda.
        assert!(b.position.load(Ordering::SeqCst) < 2100);
    }

    #[test]
    fn la_ganancia_cambia_justo_en_la_primera_muestra_de_la_siguiente() {
        let mut b = Bench::new(song("a2", 8192, 1000), Some(song("b2", 8192, 1000)));
        b.chain.next_gain.store(0.5f32.to_bits(), Ordering::SeqCst);
        while !b.ended() {
            b.pull(64, false);
        }
        assert_eq!(count(&b.out[..1000], 0.25), 1000);
        assert_eq!(count(&b.out[1000..2000], 0.125), 1000);
    }

    #[test]
    fn saltar_cuando_ya_se_leia_la_siguiente_se_queda_en_la_actual() {
        // La primera cabe casi entera en el buffer: el decodificador pasa a la segunda enseguida.
        let mut b = Bench::new(song("a3", 8192, 400), Some(song("b3", 16384, 600)));
        for _ in 0..500 {
            if b.chain.boundary.load(Ordering::SeqCst) != NO_BOUNDARY {
                break;
            }
            thread::sleep(Duration::from_millis(1));
        }
        assert_ne!(b.chain.boundary.load(Ordering::SeqCst), NO_BOUNDARY);
        b.pull(100, false);
        b.out.clear();
        b.seek(0.0);
        b.pull(1, true); // vacía lo viejo, como haría la salida
        b.state.ramp = 1.0;
        while !b.ended() {
            b.pull(50, false);
        }
        assert_eq!(count(&b.out, 0.25), 400, "la primera vuelve a sonar entera");
        assert_eq!(count(&b.out, 0.5), 600, "y después la segunda, entera");
        assert_eq!(b.chain.transitions.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn sin_siguiente_termina_como_siempre() {
        let mut b = Bench::new(song("a4", 8192, 700), None);
        while !b.ended() {
            b.pull(64, false);
        }
        assert_eq!(count(&b.out, 0.25), 700);
        assert_eq!(b.chain.transitions.load(Ordering::SeqCst), 0);
        assert!(b.chain.slot().closed);
    }

    #[test]
    fn pausar_baja_en_rampa_y_deja_de_consumir() {
        let mut b = Bench::new(song("a5", 8192, 4000), None);
        b.pull(10, false);
        b.pull(20, true);
        let tail = &b.out[10..];
        assert_eq!(&tail[..4], &[0.1875, 0.125, 0.0625, 0.0]);
        assert!(tail[4..].iter().all(|v| *v == 0.0));
        let position = b.position.load(Ordering::SeqCst);
        b.pull(20, true);
        assert_eq!(b.position.load(Ordering::SeqCst), position);
        b.pull(8, false);
        assert_eq!(&b.out[b.out.len() - 8..][..4], &[0.0625, 0.125, 0.1875, 0.25]);
    }

    #[test]
    fn el_fundido_cruzado_no_hunde_el_volumen_ni_recorta() {
        assert_eq!(crossfade_gains(0.0), (1.0, 0.0));
        assert!(crossfade_gains(1.0).1 > 0.999 && crossfade_gains(1.0).0 < 0.001);
        let (out, into) = crossfade_gains(0.5);
        let db = 20.0 * out.log10();
        assert!(db > -4.6 && db < -4.0, "a la mitad cada una a {db} dB");
        assert!((out - into).abs() < 1e-6);
        assert!((out * out + into * into).sqrt() < 1.0);
    }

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
    fn el_visualizador_no_se_apaga_con_el_volumen_bajo() {
        for linear in [0.01, 0.1, 0.19, 0.5, 1.0] {
            let gain = perceptual_volume_gain(linear);
            assert!((gain * undo_volume_gain(gain) - 1.0).abs() < 1e-4, "volumen {linear}");
        }
        assert_eq!(undo_volume_gain(perceptual_volume_gain(0.0)), 0.0);
    }

    #[test]
    fn el_balance_solo_baja_el_canal_contrario() {
        let mut data = [1.0, 1.0, 0.5, 0.5];
        apply_balance(&mut data, 2, 0.5);
        assert_eq!(data, [0.5, 1.0, 0.25, 0.5]);
        let mut data = [1.0, 1.0];
        apply_balance(&mut data, 2, -1.0);
        assert_eq!(data, [1.0, 0.0]);
        let mut mono = [1.0, 1.0];
        apply_balance(&mut mono, 1, 1.0);
        assert_eq!(mono, [1.0, 1.0]);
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
