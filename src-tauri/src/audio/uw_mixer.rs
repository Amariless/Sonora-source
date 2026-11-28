//! Mezclador de sonido del Unwrapped.
//!
//! Todo lo que suena en el Unwrapped (clics, notas, ambiente, sonidos de la hora y las
//! canciones del usuario) sale por AQUÍ, por una segunda salida de audio nativa (la misma
//! vía de `cpal` que el reproductor), y no por el audio del navegador: el audio de la
//! página (Web Audio y elementos `<audio>`) no se oía en algunas máquinas, trababa la
//! pantalla al reproducir muestras sueltas y se cortaba. Esto es independiente de todo eso:
//! la interfaz sintetiza las muestras (sin dispositivo) y las manda una vez; después solo
//! manda órdenes chicas (tocar, fundido, pausa).
//!
//! No toca el motor del reproductor ni la cola ni las estadísticas.
//!
//! Los fundidos los hace el propio hilo de audio (rampa lineal por muestra), así que no
//! dependen de que la pantalla esté ocupada.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SizedSample};
use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// Órdenes de la interfaz al hilo de audio.
pub enum Cmd {
    /// Guarda una muestra (estéreo intercalada, ya a la frecuencia del dispositivo).
    Load { id: u32, data: Arc<Vec<f32>> },
    Free { id: u32 },
    /// Empieza a sonar `sample` en la voz `voice`. `tail_secs` > 0: se apaga sola esos segundos antes del final.
    Play { voice: u32, sample: u32, gain: f32, looping: bool, tail_secs: f32 },
    /// Lleva el volumen de la voz a `target` en `secs`; con `stop` la voz se libera al llegar a cero.
    Fade { voice: u32, target: f32, secs: f32, stop: bool },
    Pause { voice: u32, paused: bool },
    Master(f32),
}

struct Voice {
    id: u32,
    data: Arc<Vec<f32>>,
    pos: usize,
    gain: f32,
    target: f32,
    step: f32,
    looping: bool,
    paused: bool,
    stop_at_zero: bool,
    tail_frames: usize,
    tail_started: bool,
}

#[derive(Default)]
struct State {
    samples: HashMap<u32, Arc<Vec<f32>>>,
    voices: Vec<Voice>,
    master: f32,
    master_now: f32,
}

impl State {
    fn handle(&mut self, cmd: Cmd, rate: f32) {
        match cmd {
            Cmd::Load { id, data } => {
                self.samples.insert(id, data);
            }
            Cmd::Free { id } => {
                self.samples.remove(&id);
            }
            Cmd::Play { voice, sample, gain, looping, tail_secs } => {
                if let Some(data) = self.samples.get(&sample) {
                    self.voices.retain(|v| v.id != voice);
                    self.voices.push(Voice {
                        id: voice,
                        data: data.clone(),
                        pos: 0,
                        gain,
                        target: gain,
                        step: 0.0,
                        looping,
                        paused: false,
                        stop_at_zero: false,
                        tail_frames: (tail_secs * rate) as usize,
                        tail_started: false,
                    });
                }
            }
            Cmd::Fade { voice, target, secs, stop } => {
                if let Some(v) = self.voices.iter_mut().find(|v| v.id == voice) {
                    let frames = (secs.max(0.005) * rate).max(1.0);
                    v.target = target;
                    v.step = (target - v.gain) / frames;
                    v.stop_at_zero = stop;
                }
            }
            Cmd::Pause { voice, paused } => {
                if let Some(v) = self.voices.iter_mut().find(|v| v.id == voice) {
                    v.paused = paused;
                }
            }
            Cmd::Master(g) => self.master = g.clamp(0.0, 1.5),
        }
    }

    /// Mezcla `frames` cuadros estéreo en `buf` (intercalado L, R).
    fn mix(&mut self, buf: &mut [f32], rate: f32, ended: &Mutex<Vec<u32>>) {
        let frames = buf.len() / 2;
        buf.iter_mut().for_each(|s| *s = 0.0);
        let mut finished: Vec<u32> = Vec::new();
        for v in self.voices.iter_mut() {
            if v.paused {
                continue;
            }
            let total = v.data.len() / 2;
            for f in 0..frames {
                if v.gain != v.target {
                    v.gain += v.step;
                    if (v.step >= 0.0 && v.gain >= v.target) || (v.step < 0.0 && v.gain <= v.target) {
                        v.gain = v.target;
                    }
                }
                if v.pos >= total {
                    if v.looping && total > 0 {
                        v.pos = 0;
                    } else {
                        v.target = 0.0;
                        v.gain = 0.0;
                        v.stop_at_zero = true;
                        finished.push(v.id);
                        break;
                    }
                }
                if v.tail_frames > 0 && !v.tail_started && total - v.pos <= v.tail_frames {
                    v.tail_started = true;
                    v.target = 0.0;
                    v.step = -v.gain / (total - v.pos).max(1) as f32;
                }
                buf[f * 2] += v.data[v.pos * 2] * v.gain;
                buf[f * 2 + 1] += v.data[v.pos * 2 + 1] * v.gain;
                v.pos += 1;
            }
        }
        self.voices.retain(|v| !(v.stop_at_zero && v.gain == 0.0));
        if !finished.is_empty() {
            if let Ok(mut e) = ended.try_lock() {
                e.extend(finished);
            }
        }
        // Volumen general con rampa corta (silenciar/activar sin chasquidos).
        let k = 1.0 - (-1.0 / (0.03 * rate)).exp();
        for f in 0..frames {
            self.master_now += (self.master - self.master_now) * k;
            for c in 0..2 {
                let s = &mut buf[f * 2 + c];
                *s = (*s * self.master_now).clamp(-1.0, 1.0);
            }
        }
    }
}

struct Handle {
    tx: Sender<Cmd>,
    rate: u32,
    /// Al soltarlo, el hilo que guarda la salida termina.
    _close: Sender<()>,
}

static MIXER: OnceLock<Mutex<Option<Handle>>> = OnceLock::new();
fn slot() -> &'static Mutex<Option<Handle>> {
    MIXER.get_or_init(|| Mutex::new(None))
}

fn build<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    rx: Receiver<Cmd>,
    ended: Arc<Mutex<Vec<u32>>>,
) -> Result<cpal::Stream, cpal::BuildStreamError>
where
    T: SizedSample + FromSample<f32>,
{
    let channels = config.channels as usize;
    let rate = config.sample_rate.0 as f32;
    let mut state = State { master: 0.9, master_now: 0.0, ..Default::default() };
    let mut scratch: Vec<f32> = Vec::new();
    device.build_output_stream(
        config,
        move |out: &mut [T], _| {
            while let Ok(cmd) = rx.try_recv() {
                state.handle(cmd, rate);
            }
            let frames = out.len() / channels.max(1);
            scratch.resize(frames * 2, 0.0);
            state.mix(&mut scratch, rate, &ended);
            for f in 0..frames {
                let (l, r) = (scratch[f * 2], scratch[f * 2 + 1]);
                for c in 0..channels {
                    let s = match (channels, c) {
                        (1, _) => (l + r) * 0.5,
                        (_, 0) => l,
                        (_, 1) => r,
                        _ => 0.0,
                    };
                    out[f * channels + c] = T::from_sample(s);
                }
            }
        },
        |e| {
            log::warn!("Unwrapped (audio): {e}");
            // Si el dispositivo desaparece, ALSA llama aquí sin parar hasta que se cierra la salida.
            std::thread::sleep(std::time::Duration::from_millis(100));
        },
        None,
    )
}

/// Abre la salida (si ya estaba abierta devuelve su frecuencia). `device`: nombre elegido en
/// Configuración, o `None` para el predeterminado del sistema.
pub fn open(device: Option<String>, app: tauri::AppHandle) -> Result<u32, String> {
    let mut guard = slot().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(h) = guard.as_ref() {
        return Ok(h.rate);
    }
    let (tx, rx) = mpsc::channel::<Cmd>();
    let (close_tx, close_rx) = mpsc::channel::<()>();
    let (ready_tx, ready_rx) = mpsc::channel::<Result<u32, String>>();
    let ended: Arc<Mutex<Vec<u32>>> = Arc::new(Mutex::new(Vec::new()));
    let ended_thread = ended.clone();
    std::thread::Builder::new()
        .name("sonora-uw-audio".into())
        .spawn(move || {
            let host = cpal::default_host();
            let chosen = device
                .as_deref()
                .and_then(|wanted| host.output_devices().ok()?.find(|d| d.name().map(|n| n == wanted).unwrap_or(false)))
                .or_else(|| host.default_output_device());
            let Some(dev) = chosen else {
                let _ = ready_tx.send(Err("no hay dispositivo de salida".into()));
                return;
            };
            let supported = match dev.default_output_config() {
                Ok(c) => c,
                Err(e) => {
                    let _ = ready_tx.send(Err(e.to_string()));
                    return;
                }
            };
            let fmt = supported.sample_format();
            let config: cpal::StreamConfig = supported.into();
            let rate = config.sample_rate.0;
            let stream = match fmt {
                cpal::SampleFormat::F32 => build::<f32>(&dev, &config, rx, ended_thread.clone()),
                cpal::SampleFormat::I16 => build::<i16>(&dev, &config, rx, ended_thread.clone()),
                cpal::SampleFormat::U16 => build::<u16>(&dev, &config, rx, ended_thread.clone()),
                cpal::SampleFormat::I32 => build::<i32>(&dev, &config, rx, ended_thread.clone()),
                other => {
                    let _ = ready_tx.send(Err(format!("formato de salida no soportado: {other:?}")));
                    return;
                }
            };
            let stream = match stream {
                Ok(s) => s,
                Err(e) => {
                    let _ = ready_tx.send(Err(e.to_string()));
                    return;
                }
            };
            if let Err(e) = stream.play() {
                let _ = ready_tx.send(Err(e.to_string()));
                return;
            }
            let _ = ready_tx.send(Ok(rate));
            // Esta salida vive mientras exista el `Handle`; mientras tanto avisa de las voces que terminaron.
            use tauri::Emitter;
            loop {
                match close_rx.recv_timeout(Duration::from_millis(100)) {
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        let ids: Vec<u32> = ended_thread.lock().map(|mut e| std::mem::take(&mut *e)).unwrap_or_default();
                        for id in ids {
                            let _ = app.emit("uw-voice-ended", id);
                        }
                    }
                    _ => break,
                }
            }
            drop(stream);
        })
        .map_err(|e| e.to_string())?;
    let rate = ready_rx.recv_timeout(Duration::from_secs(6)).map_err(|_| "la salida de audio no respondió".to_string())??;
    *guard = Some(Handle { tx, rate, _close: close_tx });
    Ok(rate)
}

pub fn close() {
    if let Ok(mut g) = slot().lock() {
        *g = None;
    }
}

pub fn send(cmd: Cmd) -> Result<(), String> {
    let guard = slot().lock().unwrap_or_else(|e| e.into_inner());
    match guard.as_ref() {
        Some(h) => h.tx.send(cmd).map_err(|_| "la salida se cerró".to_string()),
        None => Err("la salida de audio no está abierta".into()),
    }
}

pub fn rate() -> Option<u32> {
    slot().lock().ok()?.as_ref().map(|h| h.rate)
}

/// Decodifica un tramo de una canción a estéreo intercalado a `to_rate` (interpolación lineal).
pub fn decode_clip(path: &std::path::Path, start_secs: f64, seconds: f64, to_rate: u32) -> anyhow::Result<Vec<f32>> {
    use crate::audio::decoder::DecodedSource;
    let mut src = DecodedSource::open(path)?;
    let rate = src.spec.rate.max(1);
    let ch = src.spec.channels.count().max(1);
    let want_frames = (seconds.clamp(1.0, 180.0) * rate as f64) as usize;
    if start_secs > 0.5 && src.seek(start_secs).is_err() {
        // Sin posición (archivo sin tabla de búsqueda): suena desde el principio.
        src = DecodedSource::open(path)?;
    }
    let mut pcm: Vec<f32> = Vec::with_capacity(want_frames * 2);
    'outer: loop {
        let block = match src.next_block() {
            Ok(Some(b)) => b,
            Ok(None) => break,
            Err(e) if pcm.is_empty() => return Err(e),
            Err(_) => break,
        };
        for frame in block.chunks_exact(ch) {
            let l = frame[0];
            let r = if ch > 1 { frame[1] } else { frame[0] };
            pcm.push(l);
            pcm.push(r);
            if pcm.len() / 2 >= want_frames {
                break 'outer;
            }
        }
    }
    if pcm.is_empty() {
        anyhow::bail!("sin audio en ese tramo");
    }
    if rate == to_rate {
        return Ok(pcm);
    }
    let in_frames = pcm.len() / 2;
    let ratio = rate as f64 / to_rate as f64;
    let out_frames = (in_frames as f64 / ratio) as usize;
    let mut out = Vec::with_capacity(out_frames * 2);
    for i in 0..out_frames {
        let p = i as f64 * ratio;
        let i0 = p as usize;
        let i1 = (i0 + 1).min(in_frames - 1);
        let t = (p - i0 as f64) as f32;
        for c in 0..2 {
            out.push(pcm[i0 * 2 + c] * (1.0 - t) + pcm[i1 * 2 + c] * t);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp(frames: usize, v: f32) -> Arc<Vec<f32>> {
        Arc::new(vec![v; frames * 2])
    }

    #[test]
    fn un_fundido_llega_al_destino_y_la_voz_se_libera() {
        let ended = Mutex::new(Vec::new());
        let mut st = State { master: 1.0, master_now: 1.0, ..Default::default() };
        st.handle(Cmd::Load { id: 1, data: ramp(10_000, 0.5) }, 1000.0);
        st.handle(Cmd::Play { voice: 7, sample: 1, gain: 1.0, looping: true, tail_secs: 0.0 }, 1000.0);
        st.handle(Cmd::Fade { voice: 7, target: 0.0, secs: 0.1, stop: true }, 1000.0);
        let mut buf = vec![0.0; 400];
        st.mix(&mut buf, 1000.0, &ended);
        assert!(st.voices.is_empty(), "la voz apagada se libera");
        assert!(buf[0] > 0.4, "al principio todavía suena");
        assert_eq!(buf[buf.len() - 1], 0.0, "al final ya es silencio");
    }

    #[test]
    fn una_voz_sin_bucle_avisa_cuando_termina() {
        let ended = Mutex::new(Vec::new());
        let mut st = State { master: 1.0, master_now: 1.0, ..Default::default() };
        st.handle(Cmd::Load { id: 2, data: ramp(50, 0.3) }, 1000.0);
        st.handle(Cmd::Play { voice: 9, sample: 2, gain: 1.0, looping: false, tail_secs: 0.0 }, 1000.0);
        let mut buf = vec![0.0; 400];
        st.mix(&mut buf, 1000.0, &ended);
        assert_eq!(*ended.lock().unwrap(), vec![9]);
    }

    #[test]
    fn la_cola_apaga_la_voz_antes_del_final() {
        let ended = Mutex::new(Vec::new());
        let mut st = State { master: 1.0, master_now: 1.0, ..Default::default() };
        st.handle(Cmd::Load { id: 3, data: ramp(1000, 1.0) }, 1000.0);
        st.handle(Cmd::Play { voice: 1, sample: 3, gain: 1.0, looping: false, tail_secs: 0.2 }, 1000.0);
        let mut buf = vec![0.0; 2 * 990];
        st.mix(&mut buf, 1000.0, &ended);
        assert!(buf[2 * 100] > 0.9, "en medio suena entero");
        assert!(buf[2 * 985] < 0.1, "casi al final ya se apagó");
    }
}
