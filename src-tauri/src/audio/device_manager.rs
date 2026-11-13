//! Detección de cambios de dispositivo de salida por defecto (bafle <->
//! auriculares, y demás) para disparar el auto-switch de perfil de EQ del
//! punto 12, y el "seguir reproduciendo en el nuevo dispositivo" del
//! reproductor.
//!
//! Punto 8 (décima ronda), bug real encontrado: la primera versión de esto
//! usaba `cpal::default_host().default_output_device()` desde un hilo
//! propio, en un loop de polling. cpal cachea SU PROPIO `IMMDeviceEnumerator`
//! (COM) una única vez por proceso (`OnceLock`, ver
//! cpal-0.15.3/src/host/wasapi/device.rs) — creado en el apartment STA del
//! hilo que lo haya llamado PRIMERO. En esta app eso termina siendo
//! *el hilo de audio de la primera canción reproducida*, un hilo que
//! además se destruye y se vuelve a crear en cada cambio de canción. El
//! hilo de este archivo (separado, corre para siempre) terminaba llamando
//! métodos de ese objeto COM desde OTRO apartment — a veces uno cuyo hilo
//! dueño original ya ni existe — una violación lisa y llana de las reglas
//! de threading de COM. El resultado: el valor devuelto queda pegado para
//! siempre (o se comporta de forma indefinida), sin ningún error visible,
//! así que el "cambio de dispositivo" nunca se detectaba de verdad.
//!
//! La solución (Windows): este módulo arma su PROPIO `IMMDeviceEnumerator`,
//! scoped enteramente al hilo que corre acá — nunca comparte nada con cpal
//! ni con ningún otro hilo. En otras plataformas se sigue usando cpal (ahí
//! no hay ningún problema de apartment COM).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

pub struct DeviceWatcherHandle {
    running: Arc<AtomicBool>,
}

impl DeviceWatcherHandle {
    pub fn stop(&self) {
        self.running.store(false, Ordering::SeqCst);
    }
}

/// Punto 6 (ronda C): antes solo se avisaba el nombre del nuevo dispositivo
/// por defecto, sin distinguir SI ese cambio fue porque apareció un
/// dispositivo nuevo (auriculares recién conectados) o porque el que sonaba
/// desapareció (se desconectaron, y Windows volvió al que había antes). El
/// frontend trataba ambos casos igual — en particular, "pausar al cambiar
/// de dispositivo" pausaba tanto al conectar como al desconectar, cuando en
/// realidad solo tiene sentido pausar cuando el dispositivo que sonaba se
/// fue (no cuando aparece uno nuevo, que debería simplemente seguir sonando
/// ahí).
#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceChangeKind {
    /// El nuevo dispositivo por defecto no estaba en la lista de activos la
    /// última vez que se revisó — recién se conectó.
    Connected,
    /// El dispositivo que era el default anterior ya no está en la lista de
    /// activos — se desconectó, y Windows cayó de vuelta a otro.
    Disconnected,
    /// El default cambió pero ambos dispositivos (el viejo y el nuevo) ya
    /// existían de antes (ej. el usuario lo cambió a mano en Windows).
    Changed,
}

#[derive(Clone, serde::Serialize)]
pub struct DeviceChangeEvent {
    pub name: String,
    pub kind: DeviceChangeKind,
}

#[cfg(windows)]
mod native {
    //! Enumeración WASAPI de bajo nivel, independiente de cpal — ver el
    //! comentario del módulo padre para el porqué.
    use windows::core::BSTR;
    use windows::Win32::Devices::Properties::DEVPKEY_Device_FriendlyName;
    use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
    };
    use windows::Win32::System::Variant::VT_EMPTY;

    /// Debe llamarse una vez por hilo antes de usar cualquier otra cosa de
    /// acá. Con MTA (a diferencia del STA que usa cpal) el mismo hilo puede
    /// reintentar sin líos de mensajería de ventana, y no compite con el
    /// modo que haya elegido cpal en SU propio hilo — son apartments
    /// completamente separados.
    pub fn init_com_for_this_thread() {
        unsafe {
            // Puede devolver S_FALSE si este hilo ya estaba inicializado
            // (no pasa acá, pero es inofensivo) o RPC_E_CHANGED_MODE si en
            // algún momento se llamó con otro modo en este mismo hilo —
            // ninguno de los dos es un error real para lo que hace falta.
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        }
    }

    fn friendly_name_of(device: &windows::Win32::Media::Audio::IMMDevice) -> Option<String> {
        unsafe {
            let store = device.OpenPropertyStore(STGM_READ).ok()?;
            let value: PROPVARIANT = store
                .GetValue(&DEVPKEY_Device_FriendlyName as *const _ as *const _)
                .ok()?;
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

    /// Arma un enumerador COM nuevo y de una sola vez lee el nombre del
    /// dispositivo de salida predeterminado — pensado para llamarse en loop
    /// desde el mismo hilo que llamó `init_com_for_this_thread`. Crear el
    /// enumerador de nuevo en cada vuelta (en vez de cachearlo) es barato
    /// (es un objeto liviano) y evita cualquier duda sobre si sigue siendo
    /// válido de una vuelta a la otra.
    pub fn current_default_output_name() -> Option<String> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
            friendly_name_of(&device)
        }
    }

    pub fn list_output_devices() -> Vec<String> {
        unsafe {
            let Ok(enumerator) =
                CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            else {
                return Vec::new();
            };
            let Ok(collection) = enumerator.EnumAudioEndpoints(
                eRender,
                windows::Win32::Media::Audio::DEVICE_STATE_ACTIVE,
            ) else {
                return Vec::new();
            };
            let Ok(count) = collection.GetCount() else {
                return Vec::new();
            };
            (0..count)
                .filter_map(|i| collection.Item(i).ok())
                .filter_map(|d| friendly_name_of(&d))
                .collect()
        }
    }
}

#[cfg(windows)]
pub fn current_default_output_name() -> Option<String> {
    native::init_com_for_this_thread();
    native::current_default_output_name()
}

#[cfg(windows)]
pub fn list_output_devices() -> Vec<String> {
    native::init_com_for_this_thread();
    native::list_output_devices()
}

#[cfg(not(windows))]
pub fn current_default_output_name() -> Option<String> {
    use cpal::traits::{DeviceTrait, HostTrait};
    let host = cpal::default_host();
    host.default_output_device().and_then(|d| d.name().ok())
}

#[cfg(not(windows))]
pub fn list_output_devices() -> Vec<String> {
    use cpal::traits::{DeviceTrait, HostTrait};
    let host = cpal::default_host();
    host.output_devices()
        .map(|it| it.filter_map(|d| d.name().ok()).collect())
        .unwrap_or_default()
}

/// Dispositivo de salida tal como se le muestra al usuario: `name` es el
/// nombre real (el que entiende el motor de audio) y `label` el texto legible.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct OutputDevice {
    pub name: String,
    pub label: String,
}

/// Lista para el selector de Configuración. En Windows son los mismos
/// nombres; en Linux, ALSA enumera decenas de "dispositivos" por cada placa
/// (pulse, pipewire, default, surround51, sysdefault, hdmi x4, usbstream…) y
/// aquí se dejan solo las salidas de cada placa, con su nombre. Las salidas HDMI/
/// DisplayPort no se listan: "Predeterminado del sistema" ya sigue a la que el
/// usuario elija en el escritorio.
/// (El monitoreo de cambios usa `list_output_devices`, sin filtrar.)
pub fn user_output_devices() -> Vec<OutputDevice> {
    let all = list_output_devices();
    #[cfg(windows)]
    {
        all.into_iter().map(|n| OutputDevice { label: n.clone(), name: n }).collect()
    }
    #[cfg(not(windows))]
    {
        let filtered = filter_alsa_devices(&all, &read_alsa_cards());
        if filtered.is_empty() {
            all.into_iter().map(|n| OutputDevice { label: n.clone(), name: n }).collect()
        } else {
            filtered
        }
    }
}

/// `/proc/asound/cards` -> (id corto, nombre largo) de cada placa.
#[cfg(not(windows))]
fn read_alsa_cards() -> Vec<(String, String)> {
    let Ok(text) = std::fs::read_to_string("/proc/asound/cards") else {
        return Vec::new();
    };
    text.lines()
        .filter_map(|line| {
            let open = line.find('[')?;
            let close = line.find(']')?;
            let id = line[open + 1..close].trim().to_string();
            let long = line[close..].split_once(" - ")?.1.trim().to_string();
            Some((id, long))
        })
        .collect()
}

#[cfg(not(windows))]
fn filter_alsa_devices(
    names: &[String],
    cards: &[(String, String)],
) -> Vec<OutputDevice> {
    let card_of = |n: &str| -> Option<String> {
        n.split_once(':')?.1.split(',').find_map(|p| p.strip_prefix("CARD=").map(str::to_string))
    };
    let dev_of = |n: &str| -> u32 {
        n.split(',').find_map(|p| p.strip_prefix("DEV=")).and_then(|d| d.parse().ok()).unwrap_or(0)
    };
    let long_of = |card: &str| -> String {
        cards.iter().find(|(id, _)| id == card).map(|(_, l)| l.clone()).unwrap_or_else(|| card.to_string())
    };
    let has_front = |card: &str| names.iter().any(|n| n.starts_with("front:") && card_of(n).as_deref() == Some(card));
    let mut out = Vec::new();
    for n in names {
        let kind = n.split(':').next().unwrap_or("");
        let Some(card) = card_of(n) else { continue };
        let long = long_of(&card);
        let label = match kind {
            "front" if dev_of(n) == 0 => long,
            "sysdefault" if !has_front(&card) => long,
            "iec958" if dev_of(n) == 0 => format!("{long} (digital)"),
            _ => continue,
        };
        out.push(OutputDevice { name: n.clone(), label });
    }
    out
}

/// Lanza el hilo de monitoreo. `on_device_changed` recibe el nuevo nombre
/// de dispositivo por defecto cada vez que cambia. Vive en su propio hilo
/// dedicado — nunca comparte ese hilo con nada de cpal (ver comentario del
/// módulo).
pub fn spawn_watcher(
    poll_interval: Duration,
    mut on_device_changed: impl FnMut(DeviceChangeEvent) + Send + 'static,
) -> DeviceWatcherHandle {
    // Linux: el servidor de sonido (PipeWire/PulseAudio) avisa al instante de cada cambio. Con cpal
    // el "predeterminado" siempre se llama igual ("default" de ALSA): nunca se notaba ningún cambio.
    #[cfg(target_os = "linux")]
    {
        match pulse::spawn(on_device_changed) {
            Ok(handle) => return handle,
            Err((returned, why)) => {
                log::warn!("Sin vigilancia por pactl ({why}); se vigila por sondeo");
                on_device_changed = returned;
            }
        }
    }
    let running = Arc::new(AtomicBool::new(true));
    let running_thread = running.clone();

    thread::Builder::new()
        .name("sonora-device-watcher".into())
        .spawn(move || {
            #[cfg(windows)]
            native::init_com_for_this_thread();

            let mut last_known = current_default_output_name();
            let mut last_devices = list_output_devices();
            let mut ticks_since_list_refresh = 0u32;
            while running_thread.load(Ordering::SeqCst) {
                thread::sleep(poll_interval);
                let current = current_default_output_name();
                // La "foto" de dispositivos se refresca también cada ~5s aunque
                // el predeterminado no cambie: si no, un parlante que se
                // conectó mientras los auriculares seguían siendo el default
                // quedaba fuera de la foto vieja y, al caer los auriculares
                // hacia ese parlante, se contaba como "dispositivo nuevo
                // conectado" (y la música seguía/arrancaba ahí) en vez de
                // "se desconectó el que sonaba". No se enumera en cada vuelta
                // (cada 400ms) ni seguido: en Linux enumerar dispositivos de
                // audio abre cada PCM de ALSA e intenta conectarse a JACK, lo
                // que cuesta CPU y puede entrecortar el audio. Cada ~60s
                // alcanza para esta foto (el chequeo de "se desconectó"
                // usa siempre una lista recién pedida).
                ticks_since_list_refresh += 1;
                if current == last_known && ticks_since_list_refresh >= 150 {
                    last_devices = list_output_devices();
                    ticks_since_list_refresh = 0;
                }
                if current != last_known {
                    let current_devices = list_output_devices();
                    ticks_since_list_refresh = 0;
                    if let Some(name) = current.clone() {
                        // "Se desconectó" tiene prioridad: el default anterior
                        // ya no existe. Solo si el anterior sigue existiendo y
                        // el nuevo no estaba antes, es un dispositivo nuevo.
                        let kind = if last_known.as_ref().is_some_and(|old| !current_devices.contains(old)) {
                            DeviceChangeKind::Disconnected
                        } else if !last_devices.contains(&name) {
                            DeviceChangeKind::Connected
                        } else {
                            DeviceChangeKind::Changed
                        };
                        on_device_changed(DeviceChangeEvent { name, kind });
                    }
                    last_known = current;
                    last_devices = current_devices;
                }
            }
        })
        .expect("no se pudo lanzar el hilo de monitoreo de dispositivo de audio");

    DeviceWatcherHandle { running }
}

/// Vigilancia de dispositivos con `pactl subscribe` (PipeWire con pipewire-pulse, o PulseAudio).
#[cfg(target_os = "linux")]
mod pulse {
    use super::{DeviceChangeEvent, DeviceChangeKind, DeviceWatcherHandle};
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc};
    use std::thread;
    use std::time::Duration;

    struct Snapshot {
        default: String,
        /// (nombre interno, descripción legible)
        sinks: Vec<(String, String)>,
    }

    fn pactl(args: &[&str]) -> Option<String> {
        let out = Command::new("pactl").args(args).env("LC_ALL", "C").stderr(Stdio::null()).output().ok()?;
        if !out.status.success() {
            return None;
        }
        Some(String::from_utf8_lossy(&out.stdout).to_string())
    }

    fn snapshot() -> Option<Snapshot> {
        let default = pactl(&["get-default-sink"])?.trim().to_string();
        let json: serde_json::Value = serde_json::from_str(&pactl(&["--format=json", "list", "sinks"])?).ok()?;
        let sinks = json
            .as_array()?
            .iter()
            .filter_map(|s| {
                let name = s.get("name")?.as_str()?.to_string();
                let desc = s.get("description").and_then(|d| d.as_str()).unwrap_or(&name).to_string();
                Some((name, desc))
            })
            .collect();
        Some(Snapshot { default, sinks })
    }

    impl Snapshot {
        fn label(&self, name: &str) -> String {
            self.sinks.iter().find(|(n, _)| n == name).map(|(_, d)| d.clone()).unwrap_or_default()
        }
    }

    /// Mismo aparato aunque cambie el perfil (los auriculares Bluetooth pasan de `….1` a otro nombre al usar el
    /// micrófono): se compara por la dirección del aparato, no por el nombre completo del sink.
    fn same_device(a: &str, b: &str) -> bool {
        let key = |n: &str| -> String {
            if n.starts_with("bluez_") {
                n.split('.').nth(1).unwrap_or(n).to_string()
            } else {
                n.to_string()
            }
        };
        key(a) == key(b)
    }

    /// Decide qué pasó entre dos fotos. Se separa para poder probarlo.
    pub(super) fn classify(old: &(String, Vec<String>), new_default: &str, new_sinks: &[String]) -> Option<DeviceChangeKind> {
        let (old_default, old_sinks) = old;
        let gone = !old_default.is_empty() && !new_sinks.iter().any(|n| same_device(n, old_default));
        if !gone && new_default == old_default {
            return None;
        }
        Some(if gone {
            DeviceChangeKind::Disconnected
        } else if same_device(new_default, old_default) || old_sinks.iter().any(|n| same_device(n, new_default)) {
            DeviceChangeKind::Changed
        } else {
            DeviceChangeKind::Connected
        })
    }

    pub fn spawn<F: FnMut(DeviceChangeEvent) + Send + 'static>(mut cb: F) -> Result<DeviceWatcherHandle, (F, String)> {
        let first = match snapshot() {
            Some(s) => s,
            None => return Err((cb, "pactl no responde".into())),
        };
        let mut cmd = Command::new("pactl");
        cmd.arg("subscribe").env("LC_ALL", "C").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
        {
            use std::os::unix::process::CommandExt;
            // Si la app se cierra, `pactl subscribe` se cierra con ella (si no, quedaba huérfano).
            unsafe {
                cmd.pre_exec(|| {
                    libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
                    Ok(())
                });
            }
        }
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return Err((cb, e.to_string())),
        };
        let stdout = child.stdout.take().expect("stdout de pactl");
        let running = Arc::new(AtomicBool::new(true));
        let running_thread = running.clone();
        let (tx, rx) = mpsc::channel::<()>();
        thread::Builder::new()
            .name("sonora-pactl-reader".into())
            .spawn(move || {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    // Solo lo que puede cambiar QUÉ dispositivos hay o cuál es el predeterminado: sinks que
                    // aparecen/desaparecen y cambios del servidor. Los "change" de un sink (volumen, estado
                    // sonando/inactivo) ocurren todo el rato y no importan.
                    let relevant = line.contains(" on server")
                        || line.contains("'new' on sink #")
                        || line.contains("'remove' on sink #");
                    if relevant && tx.send(()).is_err() {
                        break;
                    }
                }
            })
            .expect("hilo lector de pactl");
        thread::Builder::new()
            .name("sonora-device-watcher".into())
            .spawn(move || {
                let mut last = first;
                let mut dirty = false;
                let evaluate = |last: &mut Snapshot, cb: &mut F| {
                    let Some(now) = snapshot() else { return };
                    let old = (last.default.clone(), last.sinks.iter().map(|(n, _)| n.clone()).collect::<Vec<_>>());
                    let names: Vec<String> = now.sinks.iter().map(|(n, _)| n.clone()).collect();
                    if let Some(kind) = classify(&old, &now.default, &names) {
                        cb(DeviceChangeEvent { name: now.label(&now.default), kind });
                    }
                    *last = now;
                };
                while running_thread.load(Ordering::SeqCst) {
                    match rx.recv_timeout(Duration::from_millis(300)) {
                        Ok(()) => {
                            evaluate(&mut last, &mut cb);
                            dirty = true;
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {
                            if dirty {
                                evaluate(&mut last, &mut cb);
                                dirty = false;
                            }
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }
                let _ = child.kill();
            })
            .expect("hilo vigilante de dispositivos");
        Ok(DeviceWatcherHandle { running })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        fn v(a: &[&str]) -> Vec<String> {
            a.iter().map(|s| s.to_string()).collect()
        }
        #[test]
        fn auriculares_que_se_van_son_desconexion() {
            let old = ("bt".to_string(), v(&["bt", "usb"]));
            assert!(matches!(classify(&old, "usb", &v(&["usb"])), Some(DeviceChangeKind::Disconnected)));
        }
        #[test]
        fn dispositivo_nuevo_como_predeterminado_es_conexion() {
            let old = ("usb".to_string(), v(&["usb"]));
            assert!(matches!(classify(&old, "bt", &v(&["usb", "bt"])), Some(DeviceChangeKind::Connected)));
        }
        #[test]
        fn cambio_a_mano_y_sin_cambio() {
            let old = ("usb".to_string(), v(&["usb", "bt"]));
            assert!(matches!(classify(&old, "bt", &v(&["usb", "bt"])), Some(DeviceChangeKind::Changed)));
            assert!(classify(&old, "usb", &v(&["usb", "bt"])).is_none());
        }
        #[test]
        fn cambio_de_perfil_bluetooth_no_es_desconexion() {
            let old = ("bluez_output.AA_BB.1".to_string(), v(&["bluez_output.AA_BB.1", "usb"]));
            assert!(matches!(
                classify(&old, "bluez_output.AA_BB.2", &v(&["bluez_output.AA_BB.2", "usb"])),
                Some(DeviceChangeKind::Changed)
            ));
        }
        #[test]
        fn se_va_el_ultimo_dispositivo() {
            let old = ("bt".to_string(), v(&["bt"]));
            assert!(matches!(classify(&old, "", &[]), Some(DeviceChangeKind::Disconnected)));
        }
    }
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::*;

    #[test]
    fn linux_deja_solo_las_salidas_reales_con_nombre_de_placa() {
        let names: Vec<String> = [
            "null", "pipewire", "pulse", "default", "jack", "hdmi:CARD=NVidia,DEV=0", "hdmi:CARD=NVidia,DEV=1",
            "usbstream:CARD=NVidia", "sysdefault:CARD=Generic", "front:CARD=Generic,DEV=0",
            "surround51:CARD=Generic,DEV=0", "sysdefault:CARD=interface", "iec958:CARD=interface,DEV=0",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let cards = vec![
            ("NVidia".to_string(), "HDA NVidia".to_string()),
            ("Generic".to_string(), "HD-Audio Generic".to_string()),
            ("interface".to_string(), "Pro-Audio USB Audio interface".to_string()),
        ];
        let lista = filter_alsa_devices(&names, &cards);
        let nombres: Vec<&str> = lista.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(nombres, ["front:CARD=Generic,DEV=0", "sysdefault:CARD=interface", "iec958:CARD=interface,DEV=0"]);
        assert_eq!(lista[0].label, "HD-Audio Generic");
    }
}
