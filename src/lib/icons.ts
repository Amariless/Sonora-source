// Íconos centralizados — TODOS vienen de lucide-static (SVG puro, sin
// dependencias de fuentes de emoji del sistema operativo, que es justo lo
// que causaba que se vieran chicos/borrosos e inconsistentes entre sí:
// cada emoji lo dibuja el SO con su propia fuente y métricas, mientras que
// estos SVG comparten exactamente el mismo viewBox 24x24 y stroke-width 2.
//
// Todos usan `stroke="currentColor"` (viene así de fábrica en lucide), así
// que se tiñen solos con el `color` CSS que tengan alrededor — por eso el
// helper `icon()` no fuerza ningún color, solo tamaño.

import play from "lucide-static/icons/play.svg?raw";
import pause from "lucide-static/icons/pause.svg?raw";
import skipBack from "lucide-static/icons/skip-back.svg?raw";
import skipForward from "lucide-static/icons/skip-forward.svg?raw";
import maximize from "lucide-static/icons/maximize.svg?raw";
import tv from "lucide-static/icons/tv.svg?raw";
import minimize2 from "lucide-static/icons/minimize-2.svg?raw";
import volume1 from "lucide-static/icons/volume-1.svg?raw";
import volume2 from "lucide-static/icons/volume-2.svg?raw";
import volumeX from "lucide-static/icons/volume-x.svg?raw";
import x from "lucide-static/icons/x.svg?raw";
import eye from "lucide-static/icons/eye.svg?raw";
import eyeOff from "lucide-static/icons/eye-off.svg?raw";
import eyeDashed from "lucide-static/icons/eye-dashed.svg?raw";
import eyeClosed from "lucide-static/icons/eye-closed.svg?raw";
import panelRight from "lucide-static/icons/panel-right.svg?raw";
import panelBottom from "lucide-static/icons/panel-bottom.svg?raw";
import panelTop from "lucide-static/icons/panel-top.svg?raw";
import panelLeft from "lucide-static/icons/panel-left.svg?raw";
import music from "lucide-static/icons/music.svg?raw";
import captions from "lucide-static/icons/captions.svg?raw";
import captionsOff from "lucide-static/icons/captions-off.svg?raw";
import star from "lucide-static/icons/star.svg?raw";
import starOff from "lucide-static/icons/star-off.svg?raw";
import heart from "lucide-static/icons/heart.svg?raw";
import search from "lucide-static/icons/search.svg?raw";
import externalLink from "lucide-static/icons/external-link.svg?raw";
import settings from "lucide-static/icons/settings.svg?raw";
import pin from "lucide-static/icons/pin.svg?raw";
import minus from "lucide-static/icons/minus.svg?raw";
import keyboard from "lucide-static/icons/keyboard.svg?raw";
import share2 from "lucide-static/icons/share-2.svg?raw";
import minimize from "lucide-static/icons/minimize.svg?raw";
import square from "lucide-static/icons/square.svg?raw";
import copy from "lucide-static/icons/copy.svg?raw";
import shuffle from "lucide-static/icons/shuffle.svg?raw";
import repeat from "lucide-static/icons/repeat.svg?raw";
import repeat1 from "lucide-static/icons/repeat-1.svg?raw";
import trash2 from "lucide-static/icons/trash-2.svg?raw";
import pencil from "lucide-static/icons/pencil.svg?raw";
import thumbsUp from "lucide-static/icons/thumbs-up.svg?raw";
import clock from "lucide-static/icons/clock.svg?raw";
import listMusic from "lucide-static/icons/list-music.svg?raw";
import gripVertical from "lucide-static/icons/grip-vertical.svg?raw";
import chevronsRight from "lucide-static/icons/chevrons-right.svg?raw";
import monitor from "lucide-static/icons/monitor.svg?raw";
import pictureInPicture2 from "lucide-static/icons/picture-in-picture-2.svg?raw";
import palette from "lucide-static/icons/palette.svg?raw";
import plus from "lucide-static/icons/plus.svg?raw";
import check from "lucide-static/icons/check.svg?raw";
import triangle from "lucide-static/icons/triangle.svg?raw";
import listPlus from "lucide-static/icons/list-plus.svg?raw";
import chevronUp from "lucide-static/icons/chevron-up.svg?raw";
import chevronDown from "lucide-static/icons/chevron-down.svg?raw";
import folderPlus from "lucide-static/icons/folder-plus.svg?raw";
import refreshCw from "lucide-static/icons/refresh-cw.svg?raw";
import slidersHorizontal from "lucide-static/icons/sliders-horizontal.svg?raw";
import layoutGrid from "lucide-static/icons/layout-grid.svg?raw";
import user from "lucide-static/icons/user.svg?raw";
import disc3 from "lucide-static/icons/disc-3.svg?raw";
import calendar from "lucide-static/icons/calendar.svg?raw";
import tag from "lucide-static/icons/tag.svg?raw";
import headphones from "lucide-static/icons/headphones.svg?raw";
import imageIcon from "lucide-static/icons/image.svg?raw";
import type_ from "lucide-static/icons/type.svg?raw";
import moveHorizontal from "lucide-static/icons/move-horizontal.svg?raw";
import folderOpen from "lucide-static/icons/folder-open.svg?raw";
import upload from "lucide-static/icons/upload.svg?raw";
import download from "lucide-static/icons/download.svg?raw";
import chevronLeft from "lucide-static/icons/chevron-left.svg?raw";
import chevronRight from "lucide-static/icons/chevron-right.svg?raw";
import minimizeIcon from "lucide-static/icons/minimize.svg?raw";
import rotateCw from "lucide-static/icons/rotate-cw.svg?raw";
import rotateCcw from "lucide-static/icons/rotate-ccw.svg?raw";
import pipette from "lucide-static/icons/pipette.svg?raw";
import lock from "lucide-static/icons/lock.svg?raw";
import listVideo from "lucide-static/icons/list-video.svg?raw";
import scissors from "lucide-static/icons/scissors.svg?raw";
import barChart2 from "lucide-static/icons/bar-chart-2.svg?raw";
import audioWaveform from "lucide-static/icons/audio-waveform.svg?raw";
import contrast from "lucide-static/icons/contrast.svg?raw";

// Punto 4: set "situacional" para playlists (entrenar, relajarse, estudiar,
// fiesta, viajar, etc.) — antes solo había un puñado de íconos genéricos.
import footprints from "lucide-static/icons/footprints.svg?raw";
import dumbbell from "lucide-static/icons/dumbbell.svg?raw";
import activity from "lucide-static/icons/activity.svg?raw";
import zap from "lucide-static/icons/zap.svg?raw";
import bike from "lucide-static/icons/bike.svg?raw";
import moon from "lucide-static/icons/moon.svg?raw";
import waves from "lucide-static/icons/waves.svg?raw";
import coffee from "lucide-static/icons/coffee.svg?raw";
import leaf from "lucide-static/icons/leaf.svg?raw";
import cloudRain from "lucide-static/icons/cloud-rain.svg?raw";
import partyPopper from "lucide-static/icons/party-popper.svg?raw";
import sparkles from "lucide-static/icons/sparkles.svg?raw";
import mic from "lucide-static/icons/mic.svg?raw";
import guitar from "lucide-static/icons/guitar.svg?raw";
import bookOpen from "lucide-static/icons/book-open.svg?raw";
import graduationCap from "lucide-static/icons/graduation-cap.svg?raw";
import briefcase from "lucide-static/icons/briefcase.svg?raw";
import plane from "lucide-static/icons/plane.svg?raw";
import car from "lucide-static/icons/car.svg?raw";
import tent from "lucide-static/icons/tent.svg?raw";
import mountain from "lucide-static/icons/mountain.svg?raw";
import palmtree from "lucide-static/icons/palmtree.svg?raw";
import gamepad from "lucide-static/icons/gamepad.svg?raw";
import film from "lucide-static/icons/film.svg?raw";
import flame from "lucide-static/icons/flame.svg?raw";
import moreVertical from "lucide-static/icons/more-vertical.svg?raw";
import sunrise from "lucide-static/icons/sunrise.svg?raw";
import info from "lucide-static/icons/info.svg?raw";
import bell from "lucide-static/icons/bell.svg?raw";

export const ICONS = {
  play,
  pause,
  skipBack,
  skipForward,
  maximize,
  tv,
  minimize,
  captions,
  captionsOff,
  keyboard,
  share2,
  minimize2,
  volume1,
  volume2,
  volumeX,
  x,
  eye,
  eyeOff,
  eyeDashed,
  eyeClosed,
  panelRight,
  panelBottom,
  panelTop,
  panelLeft,
  music,
  star,
  starOff,
  heart,
  search,
  externalLink,
  settings,
  pin,
  minus,
  square,
  copy,
  shuffle,
  repeat,
  repeat1,
  trash2,
  pencil,
  thumbsUp,
  clock,
  listMusic,
  gripVertical,
  chevronsRight,
  monitor,
  pictureInPicture2,
  palette,
  plus,
  check,
  triangle,
  listPlus,
  chevronUp,
  chevronDown,
  folderPlus,
  refreshCw,
  slidersHorizontal,
  layoutGrid,
  user,
  disc3,
  calendar,
  tag,
  headphones,
  image: imageIcon,
  type: type_,
  moveHorizontal,
  folderOpen,
  upload,
  download,
  chevronLeft,
  chevronRight,
  minimizeIcon,
  rotateCw,
  rotateCcw,
  pipette,
  lock,
  listVideo,
  scissors,
  footprints,
  dumbbell,
  activity,
  zap,
  bike,
  moon,
  waves,
  coffee,
  leaf,
  cloudRain,
  partyPopper,
  sparkles,
  mic,
  guitar,
  bookOpen,
  graduationCap,
  briefcase,
  plane,
  car,
  tent,
  mountain,
  palmtree,
  gamepad,
  film,
  flame,
  sunrise,
  moreVertical,
  info,
  bell,
  barChart2,
  audioWaveform,
  contrast,
} as const;

export type IconName = keyof typeof ICONS;

/// Devuelve el markup del ícono ya ajustado a `sizePx` (width/height del
/// propio <svg>, no depende de CSS externo para el tamaño base).
///
/// Bug real (reporte del usuario: ícono de "Letra" en modo cine se veía
/// corrido): los .svg de lucide-static vienen con un salto de línea justo
/// después de `<svg` (no un espacio) antes del siguiente atributo — el
/// `.replace("<svg ", ...)` de acá nunca encontraba ese literal exacto, así
/// que NUNCA insertaba el width/height nuevos. Todos los íconos de la app
/// quedaban en su tamaño nativo del archivo (24x24), sin importar qué
/// `sizePx` se pidiera — mitigado la mayoría de las veces porque 24x24 dentro
/// de un contenedor centrado igual queda razonable, pero rompía cualquier
/// composición que dependiera de tamaños relativos distintos entre íconos
/// vecinos. La regex de acá matchea `<svg` seguido de CUALQUIER espacio en
/// blanco (space o salto de línea), sin importar el formato exacto del
/// archivo de origen.
export function icon(name: IconName, sizePx = 18): string {
  // Nombre del archivo de lucide: con él lib/icon-anim.ts sabe qué animación le toca.
  const file = name === "minimizeIcon" ? "minimize" : name.replace(/([A-Z])|(\d+)/g, "-$&").toLowerCase();
  // Paneles: la línea divisoria llegaba hasta el borde de fuera del marco y, suavizada, asomaba un píxel arriba.
  const art = name.startsWith("panel") ? ICONS[name].replace('d="M15 3v18"', 'd="M15 4v16"').replace('d="M9 3v18"', 'd="M9 4v16"') : ICONS[name];
  return art.replace(
    /<svg\s/,
    `<svg data-anim="${file}" width="${sizePx}" height="${sizePx}" style="display:block;flex-shrink:0;" `
  );
}
