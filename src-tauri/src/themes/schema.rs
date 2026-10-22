//! Esquema universal de tema. Un tema "nativo" de Sonora se escribe
//! directamente en esta estructura (y se serializa a JSON en disco). Los
//! temas importados (.wsz de Winamp) pasan por un adaptador que los
//! traduce a esta misma estructura — el motor de renderizado del frontend
//! no necesita saber de dónde vino un tema.
//!
//! El soporte de skins .wmz de Windows Media Player (y el layout real por
//! posición absoluta que existía solo para esas) se descartó por completo
//! — decisión del usuario, no queda nada de eso acá.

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
    /// (muy común en skins de Winamp: un solo PNG con todos los estados).
    pub sprite_rect: Option<[u32; 4]>, // [x, y, w, h]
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
    pub extra: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum ThemeSource {
    Native,
    WinampWsz,
}
