//! Skins de verdad, apoyándose en el Windows Media Player legacy real que
//! ya viene con Windows (o que el usuario ya tiene instalado), en vez de
//! reimplementar su motor de dibujo/animación/script nosotros.
//!
//! Decisión consciente (pedida explícitamente): esto renuncia al
//! aislamiento que tenía el intento anterior (un iframe en caja aparte
//! ejecutando el script del skin). Acá el skin lo corre WMP mismo, con
//! acceso total a la máquina — aceptable porque el usuario elige a mano
//! qué skin usar y de dónde la bajó, y no le importa perder esa pared para
//! su uso personal. Tampoco es portable: solo funciona si WMP legacy está
//! instalado (es una función opcional y discontinuada de Windows).
//!
//! El mecanismo completo se probó a mano contra la instalación real del
//! usuario antes de escribir esto:
//! 1. La marca "descargado de internet" (NTFS Zone.Identifier, la misma
//!    que hace preguntar antes de abrir un .exe bajado) es la ÚNICA razón
//!    del cartel de seguridad de WMP al aplicar un skin. Sacándola una vez
//!    con `unblock_file`, el cartel no vuelve a aparecer para ese archivo.
//! 2. WMP se acuerda solo del último skin aplicado (`register_skin`, una
//!    vez por skin). Después de eso, alcanza con abrirle un archivo de
//!    música cualquiera — sin mencionar el skin para nada — para que abra
//!    directo con esa piel puesta, sin ningún cartel.
//! 3. Una lista `.wpl` (el formato de playlist de WMP, XML tipo SMIL) con
//!    varios `<media src=.../>` se carga como cola ordenada de verdad, y
//!    WMP avanza solo de una canción a la siguiente.

use std::io;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};

/// Le saca a un archivo la marca de "descargado de internet". Es una
/// secuencia de datos alternativa de NTFS (`Zone.Identifier`) — referenciarla
/// con `:` y borrarla alcanza, sin necesitar ninguna API especial de
/// Windows.
pub fn unblock_file(path: &Path) -> io::Result<()> {
    let stream_path = format!("{}:Zone.Identifier", path.display());
    match std::fs::remove_file(&stream_path) {
        Ok(()) => Ok(()),
        // Ya estaba limpio (nunca tuvo la marca, o ya se le sacó antes).
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

fn find_wmplayer() -> anyhow::Result<PathBuf> {
    for candidate in [
        r"C:\Program Files\Windows Media Player\wmplayer.exe",
        r"C:\Program Files (x86)\Windows Media Player\wmplayer.exe",
    ] {
        let p = PathBuf::from(candidate);
        if p.exists() {
            return Ok(p);
        }
    }
    anyhow::bail!(
        "No se encontró Windows Media Player en este equipo. Esta función necesita el \
         reproductor clásico de Windows instalado (es una característica opcional de Windows)."
    )
}

/// Registra este `.wmz` como el skin "activo" de WMP — una sola vez por
/// skin (ver el comentario del módulo). Puede hacer aparecer, la primera
/// vez, un cartel inofensivo de "¿reemplazar el archivo?" si el skin ya
/// estaba guardado de una importación anterior — no es un cartel de
/// seguridad, solo confirma sobreescribir la copia interna de WMP. No
/// espera a que el usuario cierre la ventana: es una acción de
/// configuración puntual, se deja abierta para que la confirme.
pub fn register_skin(wmz_path: &Path) -> anyhow::Result<()> {
    unblock_file(wmz_path)?;
    close_existing_instance();
    let exe = find_wmplayer()?;
    Command::new(exe).arg(format!("/layout:{}", wmz_path.display())).spawn()?;
    Ok(())
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Arma una lista `.wpl` con estas rutas, en este orden. WMP la recorre
/// como una cola de verdad y avanza solo de una canción a la siguiente —
/// confirmado contra una lista real de varios archivos.
pub fn write_queue_wpl(tracks: &[String], out_path: &Path) -> io::Result<()> {
    let mut body = String::from(
        "<?wpl version=\"1.0\"?>\n<smil>\n    <head>\n        <meta name=\"Generator\" content=\"Sonora\"/>\n        <title>Sonora</title>\n    </head>\n    <body>\n        <seq>\n",
    );
    for t in tracks {
        body.push_str("            <media src=\"");
        body.push_str(&xml_escape(t));
        body.push_str("\"/>\n");
    }
    body.push_str("        </seq>\n    </body>\n</smil>\n");
    std::fs::write(out_path, body)
}

/// Si ya hay una instancia de WMP corriendo (de una prueba anterior, o
/// porque el usuario nunca la cerró), la cierra antes de abrir una nueva.
/// Bug real encontrado en la máquina del usuario: WMP puede reusar una
/// ventana YA ABIERTA en vez de abrir una limpia con la skin correcta —
/// el síntoma era "abrí con Alienware pero mostró headspace" (la skin de
/// una prueba vieja, todavía abierta) y canciones que arrancaban solas
/// sin relación con la cola pedida.
///
/// Bug real #2 (encontrado al arreglar el #1): la primera versión de esto
/// mataba la instancia vieja A LA FUERZA (`taskkill /F`) — pero WMP
/// aparentemente guarda "cuál es el skin activo" recién al cerrarse
/// NORMAL, no en cada cambio. Matarlo de un hachazo cada vez se saltaba
/// ese guardado, y esa fue la causa real de que el skin dejara de
/// aplicarse del todo (siempre volvía a abrir en blanco/de fábrica). Ahora
/// se le pide un cierre NORMAL primero y se espera de verdad a que
/// termine solo; recién si sigue vivo después de un rato largo (colgado
/// de verdad) se insiste a la fuerza, como último recurso.
fn close_existing_instance() {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        fn is_running() -> bool {
            Command::new("tasklist")
                .args(["/FI", "IMAGENAME eq wmplayer.exe", "/NH"])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map(|o| String::from_utf8_lossy(&o.stdout).to_ascii_lowercase().contains("wmplayer.exe"))
                .unwrap_or(false)
        }

        if !is_running() {
            return;
        }

        let _ = Command::new("taskkill").args(["/IM", "wmplayer.exe"]).creation_flags(CREATE_NO_WINDOW).status();

        for _ in 0..40 {
            if !is_running() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }

        // Pasaron 4 segundos y sigue vivo: probablemente colgado de
        // verdad, no simplemente guardando ajustes. Ahí sí, a la fuerza.
        let _ = Command::new("taskkill").args(["/IM", "wmplayer.exe", "/F"]).creation_flags(CREATE_NO_WINDOW).status();
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
}

/// Lanza WMP con esa cola — sin mencionar el skin para nada: ya quedó
/// puesto por `register_skin` en algún momento anterior. Siempre parte de
/// una instancia limpia (ver `close_existing_instance`). Devuelve el
/// proceso para que el llamador pueda esperar a que el usuario lo cierre.
pub fn launch(wpl_path: &Path) -> anyhow::Result<Child> {
    close_existing_instance();
    let exe = find_wmplayer()?;
    Ok(Command::new(exe).arg(wpl_path).spawn()?)
}
