//! La vista previa de una skin importada, sacada de sus propios gráficos. Clásica (.wsz): la ventana principal
//! de Winamp armada con sus mapas de bits. Moderna (.wal): la captura que la skin declara en `skin.xml`.

use std::io::{Cursor, Read};
use std::path::Path;

use image::{imageops, DynamicImage, ImageFormat, ImageReader, Limits, RgbaImage};
use zip::ZipArchive;

const MAX_SIDE: u32 = 2048;
const MAX_FILE: u64 = 8 * 1024 * 1024;
const MAX_XML: u64 = 1024 * 1024;

/// `source` es el `main.bmp` de una skin clásica o el `skin.wal` de una moderna. Devuelve un PNG. La ruta llega
/// desde la interfaz: solo se lee dentro de `themes_root`.
pub fn render(source: &Path, themes_root: &Path) -> anyhow::Result<Vec<u8>> {
    let file = source.canonicalize()?;
    if !file.starts_with(themes_root.canonicalize()?) || !file.is_file() {
        anyhow::bail!("Ese archivo no es una skin importada.");
    }
    let picture = match file.file_name().and_then(|n| n.to_str()) {
        Some("main.bmp") => classic(file.parent().ok_or_else(|| anyhow::anyhow!("Sin carpeta"))?)?,
        Some("skin.wal") => modern(&file)?,
        _ => anyhow::bail!("Ese archivo no es una skin importada."),
    };
    let mut out = Cursor::new(Vec::new());
    picture.write_to(&mut out, ImageFormat::Png)?;
    Ok(out.into_inner())
}

/// Decodifica sin fiarse de la cabecera: un BMP puede decir que mide millones de píxeles.
fn decode(mut bytes: Vec<u8>) -> anyhow::Result<DynamicImage> {
    super::winamp_wsz::opaque(&mut bytes);
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    reader.limits(limits);
    Ok(reader.decode()?)
}

fn classic(dir: &Path) -> anyhow::Result<RgbaImage> {
    let sheet = |name: &str| -> Option<RgbaImage> {
        let path = dir.join(name);
        // Sin seguir enlaces y con tope de tamaño.
        let meta = std::fs::symlink_metadata(&path).ok()?;
        (meta.is_file() && meta.len() <= MAX_FILE).then_some(())?;
        Some(decode(std::fs::read(path).ok()?).ok()?.to_rgba8())
    };
    let main = sheet("main.bmp").ok_or_else(|| anyhow::anyhow!("No se pudo leer main.bmp"))?;
    let mut canvas = RgbaImage::from_pixel(275, 116, image::Rgba([0, 0, 0, 255]));
    imageops::replace(&mut canvas, &main, 0, 0);

    // (archivo, recorte en la hoja, dónde va). Las coordenadas son las fijas del formato. Lo que falte se salta.
    let balance = if dir.join("balance.bmp").is_file() { "balance.bmp" } else { "volume.bmp" };
    let digits = if dir.join("nums_ex.bmp").is_file() { "nums_ex.bmp" } else { "numbers.bmp" };
    let mut pieces: Vec<(&str, [u32; 4], [i64; 2])> = vec![
        ("titlebar.bmp", [27, 0, 275, 14], [0, 0]),
        ("cbuttons.bmp", [0, 0, 23, 18], [16, 88]),
        ("cbuttons.bmp", [23, 0, 23, 18], [39, 88]),
        ("cbuttons.bmp", [46, 0, 23, 18], [62, 88]),
        ("cbuttons.bmp", [69, 0, 23, 18], [85, 88]),
        ("cbuttons.bmp", [92, 0, 22, 18], [108, 88]),
        ("cbuttons.bmp", [114, 0, 22, 16], [136, 89]),
        ("shufrep.bmp", [28, 0, 47, 15], [164, 89]),
        ("shufrep.bmp", [0, 0, 28, 15], [210, 89]),
        ("shufrep.bmp", [0, 61, 23, 12], [219, 58]),
        ("shufrep.bmp", [23, 61, 23, 12], [242, 58]),
        ("volume.bmp", [0, 330, 68, 13], [107, 57]),
        ("volume.bmp", [15, 422, 14, 11], [150, 58]),
        (balance, [9, 0, 38, 13], [177, 57]),
        (balance, [15, 422, 14, 11], [189, 58]),
        ("posbar.bmp", [0, 0, 248, 10], [16, 72]),
        ("posbar.bmp", [248, 0, 29, 10], [86, 72]),
        ("playpaus.bmp", [0, 0, 9, 9], [26, 28]),
        ("monoster.bmp", [29, 12, 27, 12], [212, 41]),
        ("monoster.bmp", [0, 0, 29, 12], [239, 41]),
    ];
    // El tiempo, «01:23».
    for (digit, x) in [(0u32, 48i64), (1, 60), (2, 78), (3, 90)] {
        pieces.push((digits, [digit * 9, 0, 9, 13], [x, 26]));
    }
    // El título, con la letra de 5x6 de la skin (la primera fila de text.bmp va de la A a la Z).
    for (i, letter) in "SONORA".bytes().enumerate() {
        pieces.push(("text.bmp", [u32::from(letter - b'A') * 5, 0, 5, 6], [111 + 5 * i as i64, 27]));
    }

    let mut loaded: std::collections::HashMap<&str, Option<RgbaImage>> = std::collections::HashMap::new();
    for (name, [x, y, w, h], [left, top]) in pieces {
        let Some(image) = loaded.entry(name).or_insert_with(|| sheet(name)) else { continue };
        if x + w > image.width() || y + h > image.height() {
            continue;
        }
        imageops::replace(&mut canvas, &*imageops::crop_imm(image, x, y, w, h), left, top);
    }
    Ok(canvas)
}

/// La entrada del zip con ese nombre, sin distinguir mayúsculas (las skins se hicieron para Windows).
fn read_entry(archive: &mut ZipArchive<std::fs::File>, name: &str, limit: u64) -> Option<Vec<u8>> {
    let index = (0..archive.len()).find(|&i| {
        archive.by_index_raw(i).ok().is_some_and(|e| e.name().is_ok_and(|n| n.replace('\\', "/").eq_ignore_ascii_case(name)))
    })?;
    let mut bytes = Vec::new();
    archive.by_index(index).ok()?.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

fn modern(wal: &Path) -> anyhow::Result<RgbaImage> {
    let mut archive = ZipArchive::new(std::fs::File::open(wal)?)?;
    let names: Vec<(String, u64)> = (0..archive.len())
        .filter_map(|i| {
            let entry = archive.by_index_raw(i).ok()?;
            let name = entry.name().ok()?.replace('\\', "/");
            Some((name, entry.size()))
        })
        .collect();
    let xml_name = names
        .iter()
        .map(|(name, _)| name)
        .filter(|n| n.split('/').count() <= 2 && n.rsplit('/').next().is_some_and(|f| f.eq_ignore_ascii_case("skin.xml")))
        .min_by_key(|n| n.len())
        .ok_or_else(|| anyhow::anyhow!("La skin no trae skin.xml"))?;
    let folder = &xml_name[..xml_name.len() - "skin.xml".len()];
    let declared = read_entry(&mut archive, xml_name, MAX_XML).and_then(|xml| {
        let text = String::from_utf8_lossy(&xml).into_owned();
        let lower = text.to_ascii_lowercase();
        let start = lower.find("<screenshot>")? + "<screenshot>".len();
        let end = start + lower[start..].find("</screenshot>")?;
        Some(format!("{folder}{}", text[start..end].trim().replace('\\', "/")))
    });
    // Sin captura declarada, el dibujo más grande del reproductor.
    let fallback = || {
        names
            .iter()
            .filter(|(n, size)| {
                let n = n.to_ascii_lowercase();
                *size <= MAX_FILE && n.ends_with(".png") && n.contains("player")
            })
            .max_by_key(|(_, size)| *size)
            .map(|(name, _)| name.clone())
    };
    let bytes = declared
        .and_then(|name| read_entry(&mut archive, &name, MAX_FILE))
        .or_else(|| fallback().and_then(|name| read_entry(&mut archive, &name, MAX_FILE)))
        .ok_or_else(|| anyhow::anyhow!("La skin no trae ninguna imagen de muestra"))?;
    let picture = decode(bytes)?;
    let picture = if picture.width() > 550 || picture.height() > 400 { picture.thumbnail(550, 400) } else { picture };
    Ok(picture.to_rgba8())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn bmp(w: u32, h: u32, color: [u8; 4]) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        RgbaImage::from_pixel(w, h, image::Rgba(color)).write_to(&mut out, ImageFormat::Bmp).unwrap();
        out.into_inner()
    }

    fn pixel(png: &[u8], x: u32, y: u32) -> [u8; 4] {
        image::load_from_memory(png).unwrap().to_rgba8().get_pixel(x, y).0
    }

    #[test]
    fn la_vista_previa_sale_de_los_graficos_de_la_skin() {
        let tmp = std::env::temp_dir().join(format!("sonora-preview-{}", uuid::Uuid::new_v4()));
        let skin = tmp.join("themes/clasica");
        std::fs::create_dir_all(&skin).unwrap();
        std::fs::write(skin.join("main.bmp"), bmp(275, 116, [10, 20, 30, 255])).unwrap();
        std::fs::write(skin.join("cbuttons.bmp"), bmp(136, 36, [200, 0, 0, 255])).unwrap();
        // Una hoja rota o demasiado chica no impide la vista previa.
        std::fs::write(skin.join("volume.bmp"), b"basura").unwrap();
        std::fs::write(skin.join("posbar.bmp"), bmp(4, 4, [0, 0, 0, 255])).unwrap();
        let png = render(&skin.join("main.bmp"), &tmp.join("themes")).unwrap();
        assert_eq!(pixel(&png, 5, 110), [10, 20, 30, 255]);
        assert_eq!(pixel(&png, 20, 95), [200, 0, 0, 255]);

        std::fs::write(tmp.join("main.bmp"), bmp(275, 116, [0; 4])).unwrap();
        assert!(render(&tmp.join("main.bmp"), &tmp.join("themes")).is_err());

        let modern = tmp.join("themes/moderna");
        std::fs::create_dir_all(&modern).unwrap();
        let mut shot = Cursor::new(Vec::new());
        RgbaImage::from_pixel(8, 8, image::Rgba([0, 255, 0, 255])).write_to(&mut shot, ImageFormat::Png).unwrap();
        let mut zip = zip::ZipWriter::new(std::fs::File::create(modern.join("skin.wal")).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("Skin/skin.xml", options).unwrap();
        zip.write_all(b"<skininfo><Screenshot> Muestra.png </Screenshot></skininfo>").unwrap();
        zip.start_file("Skin/muestra.png", options).unwrap();
        zip.write_all(shot.get_ref()).unwrap();
        zip.finish().unwrap();
        let png = render(&modern.join("skin.wal"), &tmp.join("themes")).unwrap();
        assert_eq!(pixel(&png, 2, 2), [0, 255, 0, 255]);
        std::fs::remove_dir_all(tmp).ok();
    }
}
