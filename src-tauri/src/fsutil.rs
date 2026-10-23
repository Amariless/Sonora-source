//! Escritura de archivos del usuario (letras, playlists) sin riesgo de
//! dejarlos a medias: se escribe a un archivo temporal en la misma carpeta y
//! se renombra encima del destino. Si se corta la luz o se llena el disco a
//! mitad de camino, el archivo original queda intacto.

use std::path::Path;

pub fn atomic_write(dest: &Path, bytes: impl AsRef<[u8]>) -> std::io::Result<()> {
    let parent = dest.parent().unwrap_or_else(|| Path::new("."));
    let file_name = dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = parent.join(format!(".{file_name}.{}.sonora-tmp", uuid::Uuid::new_v4().simple()));
    if let Err(e) = std::fs::write(&tmp, bytes) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = std::fs::rename(&tmp, dest) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}
