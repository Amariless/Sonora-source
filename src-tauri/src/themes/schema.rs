//! Esquema universal de tema. Un tema "nativo" de Sonora se escribe
//! directamente en esta estructura (y se serializa a JSON en disco). Los
//! temas importados (.wsz de Winamp, .wmz de Windows Media Player) pasan
//! por un adaptador que los traduce a esta misma estructura — el motor de
//! renderizado del frontend no necesita saber de dónde vino un tema.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColorTokens {
    pub background: String,
    pub surface: String,
    pub surface_elevated: String,
    pub text_primary: String,
    pub text_secondary: String,
    pub accent: String,
    pub accent_secondary: String,
    pub border: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkinAsset {
    /// Nombre del control: "play_button", "pause_button", "volume_slider_track",
    /// "volume_slider_handle", "seek_bar_track", "seek_bar_handle", "window_background", etc.
    pub control: String,
    /// Ruta al recurso extraído (imagen recortada), relativa a la carpeta del tema.
    pub image_path: String,
    /// Región dentro de la imagen origen, si el asset viene de un spritesheet
    /// (muy común en skins de Winamp/WMP: un solo PNG con todos los estados).
    pub sprite_rect: Option<[u32; 4]>, // [x, y, w, h]
}

/// Punto 3 (skins de verdad): un control puntual dentro del layout REAL de
/// un skin de Windows Media Player — posición absoluta (relativa al origen
/// del layout, no de toda la pantalla) más sus imágenes de estado. A
/// diferencia de `SkinAsset` (pensado para "reemplazar el ícono de un botón
/// que Sonora ya dibuja en su propio lugar"), esto es "dibujar el control
/// ENTERO en la posición que el skin realmente le dio".
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkinControl {
    /// "play" | "pause" | "stop" | "prev" | "next" | "minimize" | "close" |
    /// "seek" | "volume" | "unknown" (reconocido visualmente pero sin una
    /// acción de Sonora equivalente — se dibuja igual, sin click).
    pub role: String,
    pub left: i32,
    pub top: i32,
    pub width: u32,
    pub height: u32,
    pub image_path: String,
    pub hover_image_path: Option<String>,
    pub down_image_path: Option<String>,
    /// Recorte dentro de `image_path`, para controles que salen de un
    /// "buttongroup" (una única imagen combinada con varios botones adentro
    /// — mismo mecanismo de recorte que ya usan los skins de Winamp).
    pub sprite_rect: Option<[u32; 4]>,
}

/// Punto 3 (skins de verdad): el layout real de la subvista "principal" de
/// un skin de WMP — su tamaño nativo y cada control en su posición real,
/// en vez de solo los colores promedio. Sonora arma el mini-reproductor
/// con esto cuando está disponible.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkinLayout {
    pub width: u32,
    pub height: u32,
    pub background_image_path: Option<String>,
    pub controls: Vec<SkinControl>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Theme {
    pub id: String,
    pub name: String,
    pub author: Option<String>,
    pub source: ThemeSource,
    pub colors: ColorTokens,
    pub font_display: Option<String>,
    pub font_body: Option<String>,
    pub corner_radius_px: u32,
    /// Assets gráficos importados de un skin (vacío en temas 100% CSS).
    pub assets: Vec<SkinAsset>,
    /// Layout real del skin (solo WMP, y solo si se pudo interpretar la
    /// estructura del .wms — algunos skins más avanzados calculan
    /// posiciones con scripts en vez de números fijos, y esos quedan sin
    /// layout propio, con los colores/assets de siempre como respaldo).
    pub skin_layout: Option<SkinLayout>,
    pub extra: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum ThemeSource {
    Native,
    WinampWsz,
    WindowsMediaPlayerWmz,
}
