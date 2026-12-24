// Lo que el tema activo decide de la barra de reproducción (diseño, botón, visualizador). No escribe en los
// ajustes del usuario: se superpone mientras el tema está puesto, y si eliges otra cosa en Configuración, gana
// tu elección (`releaseThemeShape`).
export interface ThemeShape {
  bar?: string;
  playButton?: string;
  seek?: string;
}

let shape: ThemeShape = {};
let release: () => void = () => {};

export const themeShape = () => shape;

export function setThemeShape(next: ThemeShape, onRelease: () => void = () => {}) {
  shape = next;
  release = onRelease;
}

export function releaseThemeShape() {
  if (!shape.bar && !shape.playButton && !shape.seek) return;
  shape = {};
  release();
}
