//! Importador de skins de Windows Media Player (.wmz).
//!
//! Formato real (verificado contra 3 skins de muestra reales, no solo
//! documentación): un .zip con un `.wms` (XML, a veces en UTF-16 con BOM)
//! que define una jerarquía `<theme><view><subview>...<subview>` — cada
//! `<subview>` es un panel posicionado con su propia imagen de fondo, y
//! adentro van los controles (`<playbutton>`, `<slider>`, etc.) en
//! posiciones fijas relativas a SU subview. Algunos controles vienen
//! agrupados en un `<buttongroup>`: una única imagen combinada con varios
//! botones adentro, donde cada botón se identifica por una "imagen mapa"
//! (`mappingImage`) — un bitmap donde cada botón es un bloque de un color
//! sólido distinto (`mappingColor`), y el rectángulo de ESE color en el
//! mapa es el recorte real del botón dentro de la imagen combinada.
//!
//! Los skins más simples (ej. "anemone") tienen todo en números fijos y se
//! interpretan bien. Los más avanzados (ej. el "9 Series"/Corona de
//! Microsoft) calculan posiciones con expresiones de script
//! (`left="jscript:algo.left+10;"`) que este importador NO evalúa — para
//! esos, `extract_skin_layout` simplemente no encuentra suficientes
//! valores numéricos y devuelve `None`, y el tema cae de vuelta al
//! tratamiento anterior (solo colores promedio + reemplazo de íconos
//! puntuales), en vez de romper la importación entera.

use super::schema::{ColorTokens, SkinAsset, SkinControl, SkinLayout, Theme, ThemeSource};
use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use zip::ZipArchive;

pub fn import(wmz_path: &Path, extract_dir: &Path) -> anyhow::Result<Theme> {
    std::fs::create_dir_all(extract_dir)?;
    let file = std::fs::File::open(wmz_path)?;
    let mut archive = ZipArchive::new(file)?;

    let mut wms_content: Option<String> = None;
    let mut image_files: Vec<String> = Vec::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        // Punto (quinta ronda), bug real destapado por la skin "Alienware
        // Invader": antes esto se quedaba solo con el NOMBRE del archivo
        // (`file_name()`), aplastando las carpetas del .zip. Esa skin trae
        // 568 cuadros de animación en `png24/`, y su script arma la ruta a
        // mano concatenando texto (`"png24/intro_anim_f" + n + ".png"`) —
        // con la estructura aplastada, esa ruta no existía y la intro
        // entera quedaba muerta. Ahora se preserva la jerarquía tal cual.
        let Some(rel_path) = sanitized_zip_path(entry.name()) else {
            // Entrada con ruta absoluta o con ".." (zip-slip): escribiría
            // fuera de la carpeta del tema. Se descarta en vez de confiar.
            log::warn!("Entrada de .wmz con ruta sospechosa, ignorada: {}", entry.name());
            continue;
        };

        let mut buf = Vec::new();
        entry.read_to_end(&mut buf)?;
        let out_path = extract_dir.join(&rel_path);
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&out_path, &buf)?;

        let lower = rel_path.to_ascii_lowercase();
        if lower.ends_with(".wms") {
            wms_content = Some(decode_wms_text(&buf));
        } else if lower.ends_with(".png") || lower.ends_with(".bmp") || lower.ends_with(".jpg") {
            image_files.push(rel_path);
        }
        // El resto (.js, sonidos, .gif, etc) se extrae igual arriba pero ya
        // no hace falta categorizarlo acá: el motor real es el WMP legacy de
        // verdad (ver legacy_wmp.rs), que lee estos archivos solo desde el
        // propio .wmz — Sonora ya no necesita saber qué hay adentro.
    }

    let tree = wms_content.as_deref().and_then(parse_xml_tree);

    let mut assets = Vec::new();
    let mut image_refs_in_xml: Vec<String> = Vec::new();
    let mut skin_layout: Option<SkinLayout> = None;

    if let Some(root) = &tree {
        // Punto 3: el layout real, con cada control en su posición
        // verdadera — esto es lo nuevo. Si el skin es demasiado avanzado
        // (posiciones calculadas por script) esto da None y seguimos con
        // el tratamiento de siempre más abajo.
        skin_layout = extract_skin_layout(root, extract_dir);

        // Además de lo anterior, seguimos juntando TODAS las referencias a
        // imagen del árbol entero (para el fallback de color de abajo, que
        // no depende de haber entendido la estructura).
        collect_image_refs(root, &mut image_refs_in_xml);
    }

    let source_list: Vec<String> = if !image_refs_in_xml.is_empty() { image_refs_in_xml } else { image_files.clone() };
    let referenced_file_names: Vec<String> = source_list
        .iter()
        .map(|img| Path::new(img).file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default())
        .collect();

    // Punto 1 (tercera ronda), bug real: antes esto SIEMPRE armaba assets
    // adivinados por nombre de archivo a partir de TODAS las imágenes
    // referenciadas en el .wms — incluyendo decorados sin relación real
    // con ningún botón ("blback.bmp" matcheaba "prev_button" por contener
    // "back"). Como se agregaban ANTES que los del layout real, y
    // `findAssetImage` se queda con la PRIMERA coincidencia, el botón
    // "anterior" de la ventana principal terminaba mostrando el fondo
    // entero del skin en miniatura — corrupto, no un error visual menor.
    // Ahora: si el layout real se pudo interpretar, sus controles (con rol
    // de verdad, no adivinado) son la ÚNICA fuente de assets puntuales. El
    // adivinado por nombre de archivo queda solo para cuando NO hay layout.
    if let Some(layout) = &skin_layout {
        for control in &layout.controls {
            if control.role == "unknown" {
                continue;
            }
            let control_name = match control.role.as_str() {
                "play" => "play_button",
                "pause" => "pause_button",
                "stop" => "stop_button",
                "prev" => "prev_button",
                "next" => "next_button",
                _ => continue,
            };
            assets.push(SkinAsset {
                control: control_name.to_string(),
                image_path: control.image_path.clone(),
                sprite_rect: control.sprite_rect,
            });
        }
        if let Some(bg) = &layout.background_image_path {
            assets.push(SkinAsset {
                control: "window_background".to_string(),
                image_path: bg.clone(),
                sprite_rect: None,
            });
        }
    } else {
        // Último recurso, sin layout interpretable: adivinar por nombre de
        // archivo. Punto 2 (tercera ronda): además, descartar cualquier
        // imagen demasiado grande para ser un botón individual — sin un
        // recorte conocido, mostrarla entera adentro de un botón chico se
        // ve rota (confirmado con "9 Series", donde esto pasaba con
        // láminas combinadas de varios botones/estados en un solo archivo).
        //
        // Punto 2 (cuarta ronda), bug real confirmado con "9 Series" DOS
        // veces seguidas: adivinar un "window_background" por nombre de
        // archivo es demasiado arriesgado sin poder confirmar su forma real
        // contra la ventana — hasta filtrando la franja obviamente mala
        // (346×25px, ver `image_aspect_ok`) el resultado seguía sin ser el
        // panel principal de verdad (este skin en particular no tiene NI
        // UN solo archivo así — el fondo se arma combinando varias piezas
        // de borde, algo que esta importación no sabe reconstruir). Mejor
        // ningún fondo puntual (el mini-reproductor cae al panel normal de
        // Sonora, solo con la paleta de color del skin) que uno adivinado
        // mal y estirado por toda la ventana. Por eso `guess_control_role`
        // ya NO asigna el rol "window_background" en absoluto — ver más
        // abajo, `background_file_names` para este caso usa su propio
        // selector con la misma validación de forma, sin exponer la imagen
        // elegida como asset (solo para promediar el color).
        const MAX_SINGLE_BUTTON_PX: u32 = 80;
        for file_name in &referenced_file_names {
            let control = guess_control_role(file_name);
            if control == "window_background" {
                continue;
            }
            if control.ends_with("_button") {
                let path = extract_dir.join(file_name);
                match image_dimensions(&path) {
                    Some((w, h)) if w > MAX_SINGLE_BUTTON_PX || h > MAX_SINGLE_BUTTON_PX => continue,
                    None => continue,
                    _ => {}
                }
            }
            let abs_path = extract_dir.join(file_name).to_string_lossy().to_string();
            assets.push(SkinAsset { control, image_path: abs_path, sprite_rect: None });
        }
    }

    let name = wmz_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "WMP skin".to_string());

    // Temas #1: antes esto era SIEMPRE default_theme_colors(), que son los
    // mismos colores que un tema nativo — por eso aplicar una skin de WMP
    // "no hacía nada" a simple vista. Ahora se intenta extraer una paleta
    // real a partir de las imágenes del propio skin; si no se puede (zip
    // sin imágenes decodificables, formato raro), cae al default de
    // siempre en vez de fallar la importación entera.
    //
    // Punto 9 (bug real, primera vuelta): esto le pasaba TODAS las
    // imágenes del .zip (`image_files`), incluyendo cualquier captura/
    // miniatura de presentación que el skin traiga suelta pero que la
    // interfaz de verdad NUNCA usa. Se acotó a las imágenes que el .wms
    // realmente referencia (`referenced_file_names`).
    //
    // Punto 4 (segunda vuelta): entre VARIAS imágenes referenciadas, "la
    // más grande de todas" podía seguir sin ser el panel de fondo. Ahora,
    // si el layout real encontró un fondo de verdad, se usa ESE.
    let background_file_names: Vec<String> = if let Some(layout) = &skin_layout {
        layout
            .background_image_path
            .as_ref()
            .and_then(|p| Path::new(p).file_name())
            .map(|f| vec![f.to_string_lossy().to_string()])
            .unwrap_or_default()
    } else {
        // Punto 2 (cuarta ronda): ya no hay un asset "window_background"
        // adivinado (ver arriba) — para el promedio de color igual
        // conviene una imagen que "suene" a panel principal antes que
        // cualquiera al azar, así que se busca acá con la misma
        // validación de forma (nada de franjas/bordes finitos).
        pick_background_like_image(extract_dir, &referenced_file_names).into_iter().collect()
    };
    let color_candidates: &[String] = if !background_file_names.is_empty() {
        &background_file_names
    } else if !referenced_file_names.is_empty() {
        &referenced_file_names
    } else {
        &image_files
    };
    let colors = colors_from_skin_images(extract_dir, color_candidates).unwrap_or_else(super::default_theme_colors);

    // Punto 10: muchos .wmz traen una imagen de presentación aparte — la
    // mejor preview posible para la tarjeta del tema en Configuración (una
    // foto real del skin, no una aproximación nuestra).
    let mut extra = HashMap::new();
    if let Some(preview_file) = find_preview_image(&image_files) {
        let preview_path = extract_dir.join(&preview_file).to_string_lossy().to_string();
        extra.insert("preview_image_path".to_string(), preview_path);
    }

    // Punto (séptima ronda): la ruta al `.wmz` ORIGINAL (no la carpeta
    // extraída) — la necesita `register_legacy_wmp_skin` para aplicarlo de
    // verdad en el Windows Media Player legacy real (ver `legacy_wmp.rs`).
    // `skin_dir` queda igual, por si hace falta para soporte/depuración.
    extra.insert("skin_dir".to_string(), extract_dir.to_string_lossy().to_string());
    extra.insert("skin_wmz_path".to_string(), wmz_path.to_string_lossy().to_string());

    Ok(Theme {
        id: Uuid::new_v4().to_string(),
        name,
        author: None,
        source: ThemeSource::WindowsMediaPlayerWmz,
        colors,
        font_display: None,
        font_body: None,
        corner_radius_px: 4,
        assets,
        skin_layout,
        extra,
    })
}

// ---------- Árbol XML genérico ----------
//
// quick-xml es un parser "de streaming" (no arma un DOM solo) — esto
// construye un árbol mínimo (etiqueta + atributos + hijos, todo en
// minúsculas) sobre el que es mucho más simple escribir la lógica de
// "buscar la subview principal y sus hijos directos" de más abajo, en vez
// de manejar la pila de apertura/cierre a mano en cada función.

struct XmlNode {
    tag: String,
    attrs: HashMap<String, String>,
    children: Vec<XmlNode>,
}

impl XmlNode {
    fn attr(&self, key: &str) -> Option<&str> {
        self.attrs.get(key).map(|s| s.as_str())
    }
    fn attr_i32(&self, key: &str) -> Option<i32> {
        self.attr(key)?.trim().parse::<i32>().ok()
    }
    fn attr_u32(&self, key: &str) -> Option<u32> {
        self.attr(key)?.trim().parse::<u32>().ok()
    }
}

fn read_attrs(e: &BytesStart) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for attr in e.attributes().flatten() {
        let key = String::from_utf8_lossy(attr.key.as_ref()).to_ascii_lowercase();
        let val = attr.unescape_value().unwrap_or_default().to_string();
        map.insert(key, val);
    }
    map
}

/// Muchos .wms de skins más viejos (fines de los '90/2000) vienen en
/// UTF-16 con BOM en vez de UTF-8/Latin-1 — sin detectar esto, el parser
/// XML recibe bytes ilegibles y no encuentra nada (confirmado con una de
/// las 3 muestras reales usadas para este importador).
fn decode_wms_text(buf: &[u8]) -> String {
    if buf.len() >= 2 && buf[0] == 0xFF && buf[1] == 0xFE {
        let units: Vec<u16> = buf[2..].chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&units)
    } else if buf.len() >= 2 && buf[0] == 0xFE && buf[1] == 0xFF {
        let units: Vec<u16> = buf[2..].chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(buf).to_string()
    }
}

fn parse_xml_tree(xml: &str) -> Option<XmlNode> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut stack: Vec<XmlNode> = Vec::new();
    let mut root: Option<XmlNode> = None;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                stack.push(XmlNode {
                    tag: String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase(),
                    attrs: read_attrs(&e),
                    children: Vec::new(),
                });
            }
            Ok(Event::Empty(e)) => {
                let node = XmlNode {
                    tag: String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase(),
                    attrs: read_attrs(&e),
                    children: Vec::new(),
                };
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                } else {
                    root = Some(node);
                }
            }
            Ok(Event::End(_)) => {
                if let Some(node) = stack.pop() {
                    if let Some(parent) = stack.last_mut() {
                        parent.children.push(node);
                    } else {
                        root = Some(node);
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    root
}

fn collect_image_refs(node: &XmlNode, out: &mut Vec<String>) {
    for val in node.attrs.values() {
        let val_lower = val.to_ascii_lowercase();
        if val_lower.ends_with(".png")
            || val_lower.ends_with(".bmp")
            || val_lower.ends_with(".jpg")
            || val_lower.ends_with(".gif")
        {
            out.push(val.clone());
        }
    }
    for child in &node.children {
        collect_image_refs(child, out);
    }
}

// ---------- Layout real (punto 3) ----------

const TRANSPORT_CHILD_TAGS: &[&str] = &["playbutton", "pausebutton", "stopbutton", "prevbutton", "nextbutton", "buttongroup"];

/// Encuentra la subview que representa el reproductor "de verdad" (no una
/// bandeja de playlist/EQ/video, que quedan ocultas u ocupan otra parte de
/// la ventana) — la primera con imagen de fondo Y al menos un control de
/// transporte reconocible entre sus hijos directos.
fn find_primary_subview(view: &XmlNode) -> Option<&XmlNode> {
    view.children.iter().find(|c| {
        c.tag == "subview"
            && c.attr("visible") != Some("false")
            && c.attrs.contains_key("backgroundimage")
            && c.children.iter().any(|gc| TRANSPORT_CHILD_TAGS.contains(&gc.tag.as_str()))
    })
}

/// Normaliza y valida la ruta de una entrada del .zip antes de escribirla a
/// disco. Un .wmz es un archivo que el usuario se bajó de internet: una
/// entrada con `..` o con ruta absoluta podría hacernos escribir FUERA de la
/// carpeta del tema (el ataque clásico de "zip slip"). Devuelve `None` para
/// esos casos, en vez de confiar en que el archivo venga sano.
fn sanitized_zip_path(raw: &str) -> Option<String> {
    let normalized = raw.replace('\\', "/");
    // Ruta absoluta tipo "/algo" o "C:/algo".
    if normalized.starts_with('/') || normalized.chars().nth(1) == Some(':') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in normalized.split('/') {
        match part {
            "" | "." => continue,
            ".." => return None,
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

fn image_dimensions(path: &Path) -> Option<(u32, u32)> {
    image::open(path).ok().map(|img| (img.width(), img.height()))
}

/// Una imagen "razonable" para ser EL fondo entero de la ventana del
/// mini-reproductor: no una franja/borde decorativo (relación de aspecto
/// extrema) ni algo demasiado chico para ser un panel completo. Ver el bug
/// real de "9 Series" documentado más abajo, donde una franja de 346×25px
/// terminaba de fondo, estirada, con una costura visible al medio.
/// Entre varios candidatos (por nombre de archivo), el más razonable para
/// promediar como "el color de fondo del skin": preferimos los que suenan a
/// panel principal por nombre Y tienen una forma razonable; si ninguno pasa
/// ambos filtros, cualquiera con forma razonable; si ninguno, no hay buen
/// candidato (mejor caer al degradado por defecto que a un promedio
/// engañoso sacado de un ícono chico o una franja decorativa).
fn pick_background_like_image(extract_dir: &Path, candidates: &[String]) -> Option<String> {
    let name_matches = |f: &str| {
        let n = f.to_ascii_lowercase();
        n.contains("bg") || n.contains("background") || n.contains("main") || n.contains("skin")
    };
    let best_by = |preferred_only: bool| -> Option<String> {
        candidates
            .iter()
            .filter(|f| !preferred_only || name_matches(f))
            .filter_map(|f| image_dimensions(&extract_dir.join(f)).map(|(w, h)| (f, w, h)))
            .filter(|(_, w, h)| image_aspect_ok(*w, *h))
            .max_by_key(|(_, w, h)| w * h)
            .map(|(f, _, _)| f.clone())
    };
    best_by(true).or_else(|| best_by(false))
}

fn image_aspect_ok(w: u32, h: u32) -> bool {
    if w == 0 || h == 0 {
        return false;
    }
    let (long, short) = if w > h { (w, h) } else { (h, w) };
    short >= 80 && (long as f32 / short as f32) <= 2.5
}

/// Punto 4/9 (bug real, confirmado mirando la imagen real de Headspace):
/// los .bmp de estos skins no tienen canal alfa — la "transparencia" es
/// por color clave (`transparencyColor`, un magenta bien saturado que
/// nunca aparece en el dibujo real), y aparte suele haber un
/// `clippingColor` (acá, un rojo igual de saturado) marcando OTRA región
/// que tampoco es parte del dibujo visible (en Headspace, un rectángulo
/// enorme alrededor de la cabeza). Si no se tiene esto en cuenta, esos
/// píxeles se ven (y se promedian para sacar la paleta) como si fueran
/// parte del dibujo real — así fue como el verde real de "Headspace"
/// salía rosado y después amarillento (promediado primero con el magenta,
/// después con el rojo del recorte). Esto decodifica el bitmap, vuelve
/// transparentes los píxeles de cualquiera de los dos colores clave, y lo
/// guarda como PNG (que sí soporta alfa) al lado del original — listo
/// tanto para promediar bien el color como para mostrarse sin el marco de
/// color feo alrededor en el frontend.
fn color_key_to_transparent_png(src_path: &Path, key_colors: &[(u8, u8, u8)]) -> Option<PathBuf> {
    if key_colors.is_empty() {
        return None;
    }
    // Punto (quinta ronda): los formatos que YA traen transparencia real no
    // necesitan este truco — y sobre todo, un .gif NO puede pasar por acá
    // bajo ningún concepto: re-codificarlo con la crate `image` lo aplasta a
    // su primer cuadro y se pierde la animación. Varios botones de la skin
    // "Alienware Invader" usan un .gif animado (de hasta 25 cuadros) como
    // imagen de hover; ese es todo su efecto visual. Devolver None hace que
    // el llamador use el archivo original tal cual, que es lo correcto.
    let ext = src_path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if ext == "gif" || ext == "png" {
        return None;
    }
    let mut img = image::open(src_path).ok()?.to_rgba8();
    for px in img.pixels_mut() {
        if key_colors.contains(&(px[0], px[1], px[2])) {
            px[3] = 0;
        }
    }
    let out_path = src_path.with_extension("keyed.png");
    img.save(&out_path).ok()?;
    Some(out_path)
}

fn extract_skin_layout(root: &XmlNode, extract_dir: &Path) -> Option<SkinLayout> {
    let view = if root.tag == "view" { Some(root) } else { root.children.iter().find(|c| c.tag == "view") }?;
    let primary = find_primary_subview(view)?;

    let bg_file = primary.attr("backgroundimage")?;
    let raw_bg_path = extract_dir.join(bg_file);
    let key_colors: Vec<(u8, u8, u8)> = [primary.attr("transparencycolor"), primary.attr("clippingcolor")]
        .into_iter()
        .flatten()
        .filter_map(parse_hex_color)
        .collect();
    let bg_path = color_key_to_transparent_png(&raw_bg_path, &key_colors).unwrap_or(raw_bg_path);
    let (nat_w, nat_h) = image_dimensions(&bg_path).unwrap_or((0, 0));
    let width = primary.attr_u32("width").filter(|w| *w > 0).unwrap_or(nat_w);
    let height = primary.attr_u32("height").filter(|h| *h > 0).unwrap_or(nat_h);
    if width == 0 || height == 0 {
        return None;
    }

    let mut controls = Vec::new();
    for child in &primary.children {
        collect_controls(child, extract_dir, &mut controls);
    }
    // Un layout sin un solo control reconocido no es mejor que no tener
    // layout — nos quedamos con el tratamiento de colores/assets de
    // siempre en vez de mostrar una ventana vacía con solo el fondo.
    if controls.is_empty() {
        return None;
    }

    Some(SkinLayout {
        width,
        height,
        background_image_path: Some(bg_path.to_string_lossy().to_string()),
        controls,
    })
}

fn simple_role(tag: &str, node: &XmlNode) -> Option<&'static str> {
    match tag {
        "playbutton" => Some("play"),
        "pausebutton" => Some("pause"),
        "stopbutton" => Some("stop"),
        "prevbutton" => Some("prev"),
        "nextbutton" => Some("next"),
        "minimizebutton" => Some("minimize"),
        "closebutton" => Some("close"),
        // Punto 1 (tercera ronda): "Return to Full Mode" — literalmente
        // "volver al reproductor grande", el equivalente exacto de salir
        // del modo compacto en Sonora. Antes se descartaba del todo.
        "returnbutton" => Some("return"),
        "button" => Some(infer_extra_role(node)),
        _ => None,
    }
}

/// Punto 1/3 (tercera ronda): estos skins traen botones "extra" sin un tag
/// dedicado (minimizar/cerrar sí lo tienen) — WMP no tiene una convención
/// fija para ellos, así que se infiere por lo que el propio autor del skin
/// escribió en el evento de clic o el tooltip (los nombres de función y
/// textos SÍ son consistentes entre los 3 skins de muestra reales:
/// "openPlaylist"/"TogglePlView" para playlist, "openAudioControls"/
/// "ToggleEqView" para el ecualizador, "returnToMediaCenter" para volver).
/// Sonora no tiene playlist/ecualizador/visualizador embebidos en el
/// mini-reproductor, así que estos se reasignan a la acción de Sonora más
/// parecida en espíritu (ver wireSkinControlAction en player-bar.ts) en
/// vez de no hacer nada — mejor que un botón real del skin quede muerto.
fn infer_extra_role(node: &XmlNode) -> &'static str {
    let combined = format!(
        "{} {}",
        node.attr("onclick").unwrap_or_default(),
        node.attr("uptooltip").unwrap_or_default()
    )
    .to_ascii_lowercase();

    if combined.contains("minimize") {
        "minimize"
    } else if combined.contains("returntomedia") || combined.contains("returntofull") || combined.contains("return to full") {
        "return"
    } else if combined.contains("close") {
        "close"
    // Punto 5 (cuarta ronda): "playlist"/"shuffle" mapean los dos a la
    // acción de aleatorio de Sonora (no hay playlist embebida en el
    // mini-reproductor) — algunos skins que no probamos podrían nombrar el
    // botón de una forma u otra según qué haga en el WMP original.
    } else if combined.contains("playlist") || combined.contains("shuffle") {
        "playlist"
    } else if combined.contains("audiocontrol") || combined.contains("equalizer") || combined.contains("eqview") || combined.contains("grapheq") {
        "eq_toggle"
    } else if combined.contains("visualiz") || combined.contains("repeat") {
        "vis_toggle"
    } else if combined.contains("switchtosmall") || combined.contains("small") || combined.contains("mute") {
        "mini_toggle"
    } else {
        "unknown"
    }
}

fn resolve_image(extract_dir: &Path, file_name: &str) -> String {
    extract_dir.join(file_name).to_string_lossy().to_string()
}

/// Como resolve_image, pero además le saca el color de transparencia
/// propio del control (si tiene uno) — punto 3 (tercera ronda), bug real:
/// algunos botones individuales (no solo el fondo general) declaran su
/// PROPIO `transparencyColor`, distinto del de la subview — el botón de
/// pausa de Headspace es uno de ellos. Sin esto, el color clave (un
/// magenta bien saturado) se veía como un fondo sólido rosado detrás del
/// ícono en vez de dejar ver lo que hay debajo.
fn resolve_image_keyed(extract_dir: &Path, file_name: &str, key_colors: &[(u8, u8, u8)]) -> String {
    let raw_path = extract_dir.join(file_name);
    color_key_to_transparent_png(&raw_path, key_colors)
        .unwrap_or(raw_path)
        .to_string_lossy()
        .to_string()
}

fn build_simple_control(node: &XmlNode, extract_dir: &Path, role: &str) -> Option<SkinControl> {
    let left = node.attr_i32("left")?;
    let top = node.attr_i32("top")?;
    let image_file = node.attr("image")?;
    let key_colors: Vec<(u8, u8, u8)> = node.attr("transparencycolor").and_then(parse_hex_color).into_iter().collect();
    let image_path_str = resolve_image_keyed(extract_dir, image_file, &key_colors);
    let (w, h) = image_dimensions(Path::new(&image_path_str))?;
    Some(SkinControl {
        role: role.to_string(),
        left,
        top,
        width: node.attr_u32("width").unwrap_or(w),
        height: node.attr_u32("height").unwrap_or(h),
        image_path: image_path_str,
        hover_image_path: node.attr("hoverimage").map(|f| resolve_image_keyed(extract_dir, f, &key_colors)),
        down_image_path: node.attr("downimage").map(|f| resolve_image_keyed(extract_dir, f, &key_colors)),
        sprite_rect: None,
    })
}

fn build_slider_control(node: &XmlNode, extract_dir: &Path) -> Option<SkinControl> {
    let left = node.attr_i32("left")?;
    let top = node.attr_i32("top")?;
    let bg_file = node.attr("backgroundimage")?;
    let key_colors: Vec<(u8, u8, u8)> = node.attr("transparencycolor").and_then(parse_hex_color).into_iter().collect();
    let image_path_str = resolve_image_keyed(extract_dir, bg_file, &key_colors);
    let (w, h) = image_dimensions(Path::new(&image_path_str))?;

    let value_attr = node.attr("value").unwrap_or_default().to_ascii_lowercase();
    let id_attr = node.attr("id").unwrap_or_default().to_ascii_lowercase();
    let tooltip = node.attr("tooltip").unwrap_or_default().to_ascii_lowercase();
    let role = if value_attr.contains("currentposition") || id_attr.contains("seek") || tooltip.contains("seek") {
        "seek"
    } else if value_attr.contains("volume") || id_attr.contains("volume") || tooltip.contains("volume") {
        "volume"
    } else {
        return None; // slider de EQ/balance u otro que esta fase no cubre
    };

    Some(SkinControl {
        role: role.to_string(),
        left,
        top,
        width: node.attr_u32("width").unwrap_or(w),
        height: node.attr_u32("height").unwrap_or(h),
        image_path: image_path_str,
        hover_image_path: None,
        down_image_path: None,
        sprite_rect: None,
    })
}

const GROUP_ELEMENT_ROLES: &[(&str, &str)] =
    &[("playelement", "play"), ("pauseelement", "pause"), ("stopelement", "stop"), ("prevelement", "prev"), ("nextelement", "next")];

fn collect_buttongroup(node: &XmlNode, extract_dir: &Path, out: &mut Vec<SkinControl>) {
    let (Some(group_left), Some(group_top)) = (node.attr_i32("left"), node.attr_i32("top")) else { return };
    let Some(image_file) = node.attr("image") else { return };
    let image_path = resolve_image(extract_dir, image_file);
    let hover_path = node.attr("hoverimage").map(|f| resolve_image(extract_dir, f));
    let down_path = node.attr("downimage").map(|f| resolve_image(extract_dir, f));

    let Some(mapping_file) = node.attr("mappingimage") else { return };
    let mapping_path = extract_dir.join(mapping_file);
    let Ok(bboxes) = compute_color_bboxes(&mapping_path) else { return };

    for child in &node.children {
        let role = GROUP_ELEMENT_ROLES
            .iter()
            .find(|(tag, _)| *tag == child.tag)
            .map(|(_, role)| role.to_string())
            .or_else(|| (child.tag == "buttonelement").then(|| infer_extra_role(child).to_string()));
        let Some(role) = role else { continue };
        let Some(color_hex) = child.attr("mappingcolor") else { continue };
        let Some(rgb) = parse_hex_color(color_hex) else { continue };
        let Some(&(min_x, min_y, max_x, max_y)) = bboxes.get(&rgb) else { continue };

        out.push(SkinControl {
            role,
            left: group_left + min_x as i32,
            top: group_top + min_y as i32,
            width: max_x - min_x + 1,
            height: max_y - min_y + 1,
            image_path: image_path.clone(),
            hover_image_path: hover_path.clone(),
            down_image_path: down_path.clone(),
            sprite_rect: Some([min_x, min_y, max_x - min_x + 1, max_y - min_y + 1]),
        });
    }
}

fn collect_controls(node: &XmlNode, extract_dir: &Path, out: &mut Vec<SkinControl>) {
    match node.tag.as_str() {
        "buttongroup" => collect_buttongroup(node, extract_dir, out),
        "slider" => {
            if let Some(c) = build_slider_control(node, extract_dir) {
                out.push(c);
            }
        }
        tag => {
            if let Some(role) = simple_role(tag, node) {
                if let Some(c) = build_simple_control(node, extract_dir, role) {
                    out.push(c);
                }
            }
        }
    }
}

fn parse_hex_color(s: &str) -> Option<(u8, u8, u8)> {
    let s = s.trim().trim_start_matches('#');
    if s.len() != 6 {
        return None;
    }
    let r = u8::from_str_radix(&s[0..2], 16).ok()?;
    let g = u8::from_str_radix(&s[2..4], 16).ok()?;
    let b = u8::from_str_radix(&s[4..6], 16).ok()?;
    Some((r, g, b))
}

/// Para cada color sólido presente en la imagen-mapa de un buttongroup,
/// el rectángulo (min/max x/y) que ocupa — el recorte real de "el botón de
/// ese color" dentro de la imagen combinada del grupo.
fn compute_color_bboxes(path: &Path) -> anyhow::Result<HashMap<(u8, u8, u8), (u32, u32, u32, u32)>> {
    let img = image::open(path)?.to_rgb8();
    let mut map: HashMap<(u8, u8, u8), (u32, u32, u32, u32)> = HashMap::new();
    for (x, y, px) in img.enumerate_pixels() {
        let color = (px[0], px[1], px[2]);
        map.entry(color)
            .and_modify(|(min_x, min_y, max_x, max_y)| {
                *min_x = (*min_x).min(x);
                *min_y = (*min_y).min(y);
                *max_x = (*max_x).max(x);
                *max_y = (*max_y).max(y);
            })
            .or_insert((x, y, x, y));
    }
    Ok(map)
}

// ---------- Fallback previo (colores promedio / assets por nombre) ----------

/// Busca entre TODAS las imágenes del zip (no solo las que el .wms usa de
/// verdad) una que parezca una miniatura/captura de presentación del skin
/// — el nombre es la única pista disponible, no hay convención fija.
/// "thumb" a secas queda afuera a propósito: es un nombre común para la
/// perilla de un slider (ej. "horizontal_thumb.bmp" en varios de estos
/// skins), no para una miniatura de presentación — confirmado con uno de
/// los 3 archivos de muestra reales, que hacía justo ese match falso.
fn find_preview_image(image_files: &[String]) -> Option<String> {
    image_files
        .iter()
        .find(|f| {
            let n = f.to_ascii_lowercase();
            n.contains("preview") || n.contains("thumbnail") || n.contains("screenshot") || n.contains("sample")
        })
        .cloned()
}

/// Intenta extraer una paleta de color real a partir de las imágenes del
/// skin (temas #1/#2). Preferimos la que "suene" a fondo principal del
/// panel por nombre de archivo; si ninguna matchea, nos quedamos con la de
/// mayor resolución (suele ser el panel principal, no un ícono suelto).
fn colors_from_skin_images(extract_dir: &Path, image_files: &[String]) -> Option<ColorTokens> {
    let preferred = image_files.iter().find(|f| {
        let n = f.to_ascii_lowercase();
        n.contains("bg") || n.contains("background") || n.contains("main") || n.contains("skin")
    });

    let mut best: Option<image::DynamicImage> = None;
    let mut best_area = 0u32;
    let ordered: Vec<&String> = preferred.into_iter().chain(image_files.iter()).collect();
    for file_name in ordered {
        let path = extract_dir.join(file_name);
        let Ok(img) = image::open(&path) else { continue };
        let area = img.width() * img.height();
        if area > best_area {
            best_area = area;
            best = Some(img);
        }
        if preferred.is_some() {
            break;
        }
    }

    let img = best?;
    // Punto 4/9: si esto vino de color_key_to_transparent_png, los píxeles
    // "clave" (el color de transparencia del skin) ya están con alfa 0 —
    // se saltan del promedio, si no el color clave (típicamente un magenta
    // bien saturado que ocupa buena parte de la imagen) tira el promedio
    // hacia un tono que no tiene nada que ver con lo que se ve de verdad.
    let rgba = img.to_rgba8();
    let (mut r_sum, mut g_sum, mut b_sum, mut n) = (0u64, 0u64, 0u64, 0u64);
    for (i, px) in rgba.pixels().enumerate() {
        if i % 7 != 0 || px[3] == 0 {
            continue;
        }
        r_sum += px[0] as u64;
        g_sum += px[1] as u64;
        b_sum += px[2] as u64;
        n += 1;
    }
    if n == 0 {
        return None;
    }
    let avg = ((r_sum / n) as u8, (g_sum / n) as u8, (b_sum / n) as u8);
    Some(build_palette_from_average(avg))
}

fn rgb_to_hsl(r: u8, g: u8, b: u8) -> (f32, f32, f32) {
    let (r, g, b) = (r as f32 / 255.0, g as f32 / 255.0, b as f32 / 255.0);
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = (max + min) / 2.0;
    if (max - min).abs() < 1e-6 {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 { d / (2.0 - max - min) } else { d / (max + min) };
    let h = if (max - r).abs() < 1e-6 {
        ((g - b) / d).rem_euclid(6.0)
    } else if (max - g).abs() < 1e-6 {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    ((h * 60.0).rem_euclid(360.0), s, l)
}

fn hsl_to_rgb(h: f32, s: f32, l: f32) -> (u8, u8, u8) {
    if s <= 0.0001 {
        let v = (l * 255.0).round() as u8;
        return (v, v, v);
    }
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - (((h / 60.0) % 2.0) - 1.0).abs());
    let m = l - c / 2.0;
    let (r1, g1, b1) = match (h.rem_euclid(360.0)) as u32 {
        0..=59 => (c, x, 0.0),
        60..=119 => (x, c, 0.0),
        120..=179 => (0.0, c, x),
        180..=239 => (0.0, x, c),
        240..=299 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    (
        ((r1 + m) * 255.0).round() as u8,
        ((g1 + m) * 255.0).round() as u8,
        ((b1 + m) * 255.0).round() as u8,
    )
}

fn to_hex(rgb: (u8, u8, u8)) -> String {
    format!("#{:02x}{:02x}{:02x}", rgb.0, rgb.1, rgb.2)
}

/// A partir de un único color "promedio" extraído del skin, arma una
/// paleta completa (fondo/superficie/texto/acento) con reglas simples de
/// HSL: oscurecemos/aclaramos para fondo y superficie según si el
/// promedio ya es oscuro o claro, y elegimos texto claro u oscuro según
/// corresponda para que el contraste siga siendo legible sea cual sea la
/// paleta original del skin. El acento sale del mismo tono pero llevado a
/// saturación/brillo altos para que resalte sobre el fondo derivado.
fn build_palette_from_average(avg: (u8, u8, u8)) -> ColorTokens {
    let (h, s, l) = rgb_to_hsl(avg.0, avg.1, avg.2);
    let is_dark_base = l < 0.55;

    let bg_l = if is_dark_base { l.min(0.14) } else { (l + 0.35).min(0.94) };
    let surface_l = (bg_l + 0.05).min(0.95);
    let surface_elevated_l = (bg_l + 0.09).min(0.97);

    let background = to_hex(hsl_to_rgb(h, (s * 0.5).min(0.35), bg_l));
    let surface = to_hex(hsl_to_rgb(h, (s * 0.45).min(0.3), surface_l));
    let surface_elevated = to_hex(hsl_to_rgb(h, (s * 0.4).min(0.28), surface_elevated_l));
    let border = to_hex(hsl_to_rgb(h, (s * 0.3).min(0.2), (bg_l + 0.14).min(0.98)));

    let text_primary = if is_dark_base { "#f2f0ea".to_string() } else { "#20180c".to_string() };
    let text_secondary = if is_dark_base { "#b8b3a6".to_string() } else { "#4a4234".to_string() };

    let accent = to_hex(hsl_to_rgb(h, s.max(0.55).min(0.85), 0.56));
    let accent_secondary = to_hex(hsl_to_rgb((h + 150.0) % 360.0, s.max(0.4).min(0.7), 0.5));

    ColorTokens {
        background,
        surface,
        surface_elevated,
        text_primary,
        text_secondary,
        accent,
        accent_secondary,
        border,
    }
}

/// Heurística por nombre de archivo — WMP no tiene convención fija como
/// Winamp, pero los autores de skins casi siempre nombran los archivos de
/// forma descriptiva ("play.png", "btn_pause.bmp", "vol_slider.png", etc.).
/// Solo se usa como último recurso, cuando el layout real (arriba) no se
/// pudo interpretar.
fn guess_control_role(file_name: &str) -> String {
    let n = file_name.to_ascii_lowercase();
    let has = |s: &str| n.contains(s);

    if has("play") && !has("player") && !has("playlist") {
        // Punto 2 (cuarta ronda), bug real confirmado con "9 Series": "play"
        // a secas también matcheaba "player_top_middle.bmp" (una pieza de
        // BORDE de ventana, nada que ver con el botón) y "playlist_*.bmp"
        // — ambas palabras contienen "play" como substring. Sin este
        // filtro, el botón de reproducir de la ventana normal terminaba
        // mostrando cualquiera de esas imágenes en vez del ícono real.
        "play_button".to_string()
    } else if has("pause") {
        "pause_button".to_string()
    } else if has("stop") {
        "stop_button".to_string()
    } else if has("next") || has("skip") {
        "next_button".to_string()
    } else if has("prev") {
        // Punto 1/2 (tercera ronda): "back" a secas quedó afuera a
        // propósito — matcheaba falsos positivos como "blback.bmp" (un
        // fondo decorativo de anemone, nada que ver con "anterior"), que
        // terminaba mostrándose entero adentro del botón "anterior".
        "prev_button".to_string()
    } else if has("vol") {
        "volume_slider".to_string()
    } else if has("seek") || has("pos") || has("scrub") || has("progress") {
        "seek_bar_track".to_string()
    } else if has("bg") || has("background") || has("main") {
        "window_background".to_string()
    } else {
        format!("unmapped:{n}")
    }
}

