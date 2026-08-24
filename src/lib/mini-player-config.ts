// Punto 10: el mini-reproductor (el modo compacto al que se entra desde
// "minimizar a mini-reproductor" en la barra de título) antes era fijo —
// solo mostraba los botones de transporte, sin portada ni info. Esto lo
// hace configurable.

export interface MiniPlayerConfig {
  showCover: boolean;
  showTitle: boolean;
  showArtist: boolean;
  showAlbum: boolean;
  /// Punto J: la línea de álbum/año/género/calidad (compartida con la barra
  /// normal) también aparece en el mini-reproductor — con la portada grande
  /// y todo centrado, a veces sobra. Se puede apagar acá sin afectar la
  /// barra normal.
  showExtra: boolean;
}

const KEY = "sonora:miniPlayerConfig";

export const DEFAULT_MINI_PLAYER_CONFIG: MiniPlayerConfig = {
  showCover: true,
  showTitle: true,
  showArtist: true,
  showAlbum: false,
  showExtra: true,
};

export function getMiniPlayerConfig(): MiniPlayerConfig {
  try {
    return { ...DEFAULT_MINI_PLAYER_CONFIG, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return { ...DEFAULT_MINI_PLAYER_CONFIG };
  }
}

export function saveMiniPlayerConfig(config: MiniPlayerConfig) {
  localStorage.setItem(KEY, JSON.stringify(config));
  window.dispatchEvent(new CustomEvent("sonora:mini-player-config-changed"));
}
