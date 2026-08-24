//! Salida bit-perfecta real: WASAPI en modo EXCLUSIVO, sobre las interfaces
//! COM del crate `windows` directamente — NO pasa por `cpal`.
//!
//! Contexto (punto 1, ronda I): el README del proyecto ya documentaba esta
//! limitación honestamente — `cpal` en Windows solo abre WASAPI en modo
//! COMPARTIDO (el mezclador de Windows sigue de por medio: puede resamplear,
//! aplicar el volumen del sistema, mezclar con otras apps). Modo exclusivo
//! le pide al dispositivo el formato EXACTO del archivo (sample rate + bit
//! depth + canales) y saca al mezclador de Windows de la ecuación por
//! completo — ninguna otra app puede sonar a la vez, y las muestras que
//! llegan al DAC son las mismas que decodificó Sonora, sin resampleo ni
//! redondeo de por medio.
//!
//! Lo que esto implica y por qué NO se puede combinar con el resto del
//! motor (ver el punto donde `engine.rs` decide si usar este camino):
//! - Nada de EQ ni normalización de volumen — cualquier procesamiento por
//!   software deja de ser "bit-perfecto" por definición.
//! - El volumen de Sonora (el slider) tampoco se aplica — bajarlo
//!   multiplicaría las muestras, lo mismo que el EQ. El volumen real queda
//!   en manos del dispositivo/hardware mientras este modo está activo.
//! - Solo tiene sentido para fuentes sin pérdida (FLAC/WAV/ALAC/AIFF) con
//!   bit depth conocido de 16 o 24 — un MP3/AAC no tiene "bits originales"
//!   que preservar, así que para esos formatos este modo ni se intenta:
//!   `engine.rs` sigue con el camino de siempre (cpal, modo compartido).
//! - Si el dispositivo no soporta el formato EXACTO pedido, no hay
//!   "segunda opción" (eso ya no sería bit-perfecto) — se falla acá y
//!   `engine.rs` cae de vuelta al camino compartido de siempre para esa
//!   canción puntual.
//! - Solo mono/estéreo por ahora — formatos multicanal necesitarían mapear
//!   bien el `dwChannelMask` de cada altavoz, que queda fuera de alcance.
//!
//! ⚠️ Nota para el usuario: esto es código 100% nuevo, no existía ningún
//! camino de audio parecido antes en el proyecto. Cada firma de la API de
//! Windows de acá abajo se verificó a mano contra el código fuente real del
//! crate `windows` 0.61.3 (no adivinada de memoria), igual que el resto del
//! código Win32 de esta sesión — pero este entorno no tiene hardware de
//! audio real para probar el resultado (ver CLAUDE.md). Es la parte más
//! propensa a fallar o sonar mal en la práctica de todo lo hecho hasta
//! ahora: probalo con cuidado (una canción sola, atento a chicharra/
//! silencio/velocidad rara) antes de confiar en dejarlo prendido siempre.

use std::path::PathBuf;

/// Formato exacto que puede pedirse en modo exclusivo. `bits_per_sample`
/// solo admite 16 o 24 — ver el comentario del módulo.
#[derive(Clone, Copy)]
pub struct ExclusiveFormat {
    pub sample_rate: u32,
    pub bits_per_sample: u16,
    pub channels: u16,
}

impl ExclusiveFormat {
    pub fn is_supported_shape(&self) -> bool {
        (self.bits_per_sample == 16 || self.bits_per_sample == 24) && (self.channels == 1 || self.channels == 2)
    }
}

#[cfg(windows)]
mod native {
    use super::ExclusiveFormat;
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows::core::GUID;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioClient, IAudioRenderClient, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator,
        AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED, AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
        DEVICE_STATE_ACTIVE, WAVEFORMATEX, WAVEFORMATEXTENSIBLE, WAVEFORMATEXTENSIBLE_0,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
    use windows::Win32::System::Threading::{
        CreateEventW, SetThreadPriority, WaitForSingleObject, THREAD_PRIORITY_TIME_CRITICAL,
    };

    // Constantes de mmreg.h/ksmedia.h que no están expuestas por ninguna
    // feature ya habilitada del crate (viven en Win32_Media_KernelStreaming,
    // que no vale la pena sumar entero por 3 valores fijos que no cambian —
    // verificados a mano contra windows-0.61.3/src/.../KernelStreaming/mod.rs).
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;
    const SPEAKER_FRONT_LEFT: u32 = 0x1;
    const SPEAKER_FRONT_RIGHT: u32 = 0x2;
    const SPEAKER_FRONT_CENTER: u32 = 0x4;
    const KSDATAFORMAT_SUBTYPE_PCM: GUID = GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);

    fn init_com_for_this_thread() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    /// Mismo patrón de `device_manager.rs` (enumerador propio, sin tocar el
    /// de cpal) pero devolviendo el `IMMDevice` en sí, no solo su nombre —
    /// acá hace falta el objeto real para `Activate::<IAudioClient>()`.
    fn find_device(wanted_name: Option<&str>) -> Option<IMMDevice> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;

            if let Some(wanted) = wanted_name {
                let collection = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE).ok()?;
                let count = collection.GetCount().ok()?;
                for i in 0..count {
                    let Ok(device) = collection.Item(i) else { continue };
                    if friendly_name_of(&device).as_deref() == Some(wanted) {
                        return Some(device);
                    }
                }
                // El nombre pedido ya no existe (dispositivo desconectado) —
                // cae al predeterminado en vez de fallar, mismo criterio que
                // el resto del motor de audio.
            }
            enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()
        }
    }

    fn friendly_name_of(device: &IMMDevice) -> Option<String> {
        use windows::core::BSTR;
        use windows::Win32::Devices::Properties::DEVPKEY_Device_FriendlyName;
        use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
        use windows::Win32::System::Com::STGM_READ;
        use windows::Win32::System::Variant::VT_EMPTY;
        unsafe {
            let store = device.OpenPropertyStore(STGM_READ).ok()?;
            let value: PROPVARIANT = store.GetValue(&DEVPKEY_Device_FriendlyName as *const _ as *const _).ok()?;
            if value.vt() == VT_EMPTY {
                return None;
            }
            let bstr = BSTR::try_from(&value).ok()?;
            let name = bstr.to_string();
            if name.is_empty() {
                None
            } else {
                Some(name)
            }
        }
    }

    fn build_wave_format(fmt: ExclusiveFormat) -> WAVEFORMATEXTENSIBLE {
        let block_align = fmt.channels * (fmt.bits_per_sample / 8);
        WAVEFORMATEXTENSIBLE {
            Format: WAVEFORMATEX {
                wFormatTag: WAVE_FORMAT_EXTENSIBLE,
                nChannels: fmt.channels,
                nSamplesPerSec: fmt.sample_rate,
                nAvgBytesPerSec: fmt.sample_rate * block_align as u32,
                nBlockAlign: block_align,
                wBitsPerSample: fmt.bits_per_sample,
                // Tamaño fijo de la parte "extra" de WAVEFORMATEXTENSIBLE
                // después de WAVEFORMATEX (2 (Samples) + 4 (dwChannelMask) +
                // 16 (SubFormat) = 22) — documentado así en la MSDN.
                cbSize: 22,
            },
            Samples: WAVEFORMATEXTENSIBLE_0 { wValidBitsPerSample: fmt.bits_per_sample },
            dwChannelMask: if fmt.channels == 1 {
                SPEAKER_FRONT_CENTER
            } else {
                SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT
            },
            SubFormat: KSDATAFORMAT_SUBTYPE_PCM,
        }
    }

    pub struct ExclusiveStream {
        client: IAudioClient,
        render_client: IAudioRenderClient,
        event_handle: HANDLE,
        buffer_frame_count: u32,
        pub channels: u16,
        pub bits_per_sample: u16,
        pub sample_rate: u32,
        stopped: AtomicBool,
    }

    // SAFETY: ninguno de estos objetos COM se comparte entre threads de
    // verdad — `ExclusiveStream` vive entero dentro de un único hilo de
    // audio dedicado (mismo patrón que `cpal::Stream` en engine.rs, que
    // documenta la misma razón). Se necesita `Send` únicamente para poder
    // moverlo hacia ADENTRO del closure de `thread::Builder::spawn` una
    // sola vez al crearlo, nunca para usarlo desde varios threads a la vez.
    unsafe impl Send for ExclusiveStream {}

    impl ExclusiveStream {
        pub fn open(output_device_name: Option<&str>, fmt: ExclusiveFormat) -> anyhow::Result<Self> {
            if !fmt.is_supported_shape() {
                anyhow::bail!("Formato no soportado para modo exclusivo (solo 16/24 bit, mono o estéreo)");
            }
            unsafe {
                init_com_for_this_thread();

                let device = find_device(output_device_name)
                    .ok_or_else(|| anyhow::anyhow!("No se encontró el dispositivo de salida"))?;

                let wave_format = build_wave_format(fmt);
                let fmt_ptr = &wave_format as *const WAVEFORMATEXTENSIBLE as *const WAVEFORMATEX;

                let client: IAudioClient = device.Activate(CLSCTX_ALL, None)?;

                if !client.IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, fmt_ptr, None).is_ok() {
                    anyhow::bail!(
                        "El dispositivo no soporta {}Hz/{}bit/{}ch en modo exclusivo",
                        fmt.sample_rate,
                        fmt.bits_per_sample,
                        fmt.channels
                    );
                }

                let mut default_period: i64 = 0;
                let mut min_period: i64 = 0;
                client.GetDevicePeriod(Some(&mut default_period as *mut i64), Some(&mut min_period as *mut i64))?;

                let init_result = client.Initialize(
                    AUDCLNT_SHAREMODE_EXCLUSIVE,
                    AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                    default_period,
                    default_period,
                    fmt_ptr,
                    None,
                );

                let client = match init_result {
                    Ok(()) => client,
                    Err(e) if windows::core::HRESULT::from(e.clone()) == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED => {
                        // Receta documentada por Microsoft para este error
                        // puntual: el propio cliente (aunque Initialize
                        // falló) ya sabe qué tamaño de buffer hace falta;
                        // hay que tirarlo, reactivar uno nuevo, y reintentar
                        // con la duración alineada a ESE tamaño.
                        let aligned_frames = client.GetBufferSize()?;
                        let aligned_period =
                            (10_000_000.0 * aligned_frames as f64 / fmt.sample_rate as f64).round() as i64;
                        drop(client);
                        let client2: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
                        client2.Initialize(
                            AUDCLNT_SHAREMODE_EXCLUSIVE,
                            AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                            aligned_period,
                            aligned_period,
                            fmt_ptr,
                            None,
                        )?;
                        client2
                    }
                    Err(e) => return Err(anyhow::anyhow!("No se pudo inicializar el modo exclusivo: {e}")),
                };

                let event_handle = CreateEventW(None, false, false, windows::core::PCWSTR::null())?;
                client.SetEventHandle(event_handle)?;

                let buffer_frame_count = client.GetBufferSize()?;
                let render_client: IAudioRenderClient = client.GetService()?;

                Ok(Self {
                    client,
                    render_client,
                    event_handle,
                    buffer_frame_count,
                    channels: fmt.channels,
                    bits_per_sample: fmt.bits_per_sample,
                    sample_rate: fmt.sample_rate,
                    stopped: AtomicBool::new(false),
                })
            }
        }

        pub fn buffer_frame_count(&self) -> u32 {
            self.buffer_frame_count
        }

        /// Llena el buffer inicial con silencio y arranca el reloj del
        /// dispositivo — recomendado por la documentación de WASAPI antes
        /// de `Start()` en modo evento, para no perder el primer período.
        pub fn start(&self) -> anyhow::Result<()> {
            unsafe {
                let ptr = self.render_client.GetBuffer(self.buffer_frame_count)?;
                let total_bytes = self.buffer_frame_count as usize
                    * self.channels as usize
                    * (self.bits_per_sample as usize / 8);
                std::ptr::write_bytes(ptr, 0, total_bytes);
                self.render_client.ReleaseBuffer(self.buffer_frame_count, 0)?;
                self.client.Start()?;
            }
            Ok(())
        }

        /// Espera al próximo período (bloqueante, con timeout corto para
        /// poder reaccionar a un pedido de detener aunque el evento no
        /// llegue por algún motivo) y, si llegó, llama a `fill` con el
        /// puntero crudo del buffer completo y cuántos FRAMES tiene que
        /// escribir — en modo exclusivo siempre hay que llenar el buffer
        /// entero en cada pasada (a diferencia de modo compartido, acá
        /// `GetCurrentPadding` no sirve para saber "cuánto falta").
        pub fn wait_and_fill(&self, mut fill: impl FnMut(*mut u8, u32)) -> anyhow::Result<bool> {
            const TIMEOUT_MS: u32 = 200;
            let wait = unsafe { WaitForSingleObject(self.event_handle, TIMEOUT_MS) };
            if wait != WAIT_OBJECT_0 {
                // Timeout: no es un error — simplemente no hay nada nuevo
                // todavía (o el dispositivo se está por soltar). El llamador
                // reintenta o corta según su propio stop_flag.
                return Ok(false);
            }
            unsafe {
                let ptr = self.render_client.GetBuffer(self.buffer_frame_count)?;
                fill(ptr, self.buffer_frame_count);
                self.render_client.ReleaseBuffer(self.buffer_frame_count, 0)?;
            }
            Ok(true)
        }

        /// Sube la prioridad del hilo actual — reduce el riesgo de que el
        /// scheduler de Windows lo interrumpa justo antes de un período
        /// (que en modo exclusivo, a diferencia de compartido, sí se nota
        /// como un corte audible: no hay mezclador de por medio que
        /// disimule un período perdido).
        pub fn boost_current_thread_priority() {
            unsafe {
                let _ = SetThreadPriority(
                    windows::Win32::System::Threading::GetCurrentThread(),
                    THREAD_PRIORITY_TIME_CRITICAL,
                );
            }
        }
    }

    impl Drop for ExclusiveStream {
        fn drop(&mut self) {
            if self.stopped.swap(true, Ordering::SeqCst) {
                return;
            }
            unsafe {
                let _ = self.client.Stop();
                let _ = CloseHandle(self.event_handle);
            }
        }
    }
}

#[cfg(windows)]
pub use native::ExclusiveStream;

#[cfg(not(windows))]
pub struct ExclusiveStream {
    pub channels: u16,
    pub bits_per_sample: u16,
    pub sample_rate: u32,
}

#[cfg(not(windows))]
impl ExclusiveStream {
    pub fn open(_output_device_name: Option<&str>, _fmt: ExclusiveFormat) -> anyhow::Result<Self> {
        anyhow::bail!("Modo exclusivo WASAPI solo existe en Windows")
    }

    pub fn buffer_frame_count(&self) -> u32 {
        0
    }

    pub fn start(&self) -> anyhow::Result<()> {
        Ok(())
    }

    pub fn wait_and_fill(&self, _fill: impl FnMut(*mut u8, u32)) -> anyhow::Result<bool> {
        Ok(false)
    }

    pub fn boost_current_thread_priority() {}
}

/// Convierte una muestra f32 normalizada (-1.0..=1.0, el mismo formato que
/// ya produce `DecodedSource::next_block`) a su representación entera en
/// bytes little-endian del bit depth pedido, y la escribe en `dst` (que debe
/// tener exactamente `bits/8` bytes de espacio). El redondeo (no truncar) es
/// lo que hace que 16/24-bit int -> f32 -> 16/24-bit int sea sin pérdida:
/// f32 tiene 24 bits de mantisa, exactamente lo que hace falta para
/// representar cualquier entero de hasta 24 bits sin perder precisión.
pub fn write_sample_bytes(dst: &mut [u8], sample: f32, bits_per_sample: u16) {
    let clamped = sample.clamp(-1.0, 1.0);
    match bits_per_sample {
        16 => {
            let v = (clamped * i16::MAX as f32).round() as i16;
            dst[0..2].copy_from_slice(&v.to_le_bytes());
        }
        24 => {
            let v = (clamped * 8_388_607.0 /* 2^23 - 1 */).round() as i32;
            let b = v.to_le_bytes(); // i32 LE: b[0..3] son justo los 3 bytes bajos que hacen falta
            dst[0..3].copy_from_slice(&b[0..3]);
        }
        _ => unreachable!("write_sample_bytes solo admite 16/24 bit, chequeado en is_supported_shape"),
    }
}

/// Bit depth "nativo" utilizable para modo exclusivo a partir de lo que
/// reportó el decoder — solo formatos sin pérdida con 16 o 24 bit conocidos
/// califican (ver el comentario grande del módulo, sobre por qué un
/// MP3/AAC no aplica). `path` decide por extensión: es más confiable que
/// confiar en que `source_bit_depth` venga `None` para todo lo demás (por
/// ejemplo WAV de 8 bit, o un FLAC de 32 bit float, tampoco califican aunque
/// tengan un bit_depth "conocido").
pub fn native_format_for(path: &PathBuf, sample_rate: u32, channels: u16, source_bit_depth: Option<u32>) -> Option<ExclusiveFormat> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(ext.as_str(), "flac" | "wav" | "aiff" | "aif" | "alac" | "m4a") {
        return None;
    }
    let bits = source_bit_depth?;
    if bits != 16 && bits != 24 {
        return None;
    }
    let fmt = ExclusiveFormat { sample_rate, bits_per_sample: bits as u16, channels };
    fmt.is_supported_shape().then_some(fmt)
}
