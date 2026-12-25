// Página aislada que dibuja una skin moderna de Winamp (.wal) con webamp-modern. Va dentro de un iframe del mini
// reproductor (`components/wal-player.ts`): así sus estilos y su código no tocan el resto de Sonora.
import "../vendor/webamp-modern/css/webamp.css";
import "../vendor/webamp-modern/skin/SkinEngine_WAL";
import { Webamp5 } from "../vendor/webamp-modern/WebampModern";

const host = window.parent.__sonoraWal;
const stage = document.getElementById("web-amp");
const PL_CONFIG = "{45F3F7C1-A6F3-4EE6-A15E-125E92FC3F8D}";
/** Las ventanas que se abren de entrada; las demás de la skin (biblioteca, vídeo, AVS) quedan cerradas. */
const OPEN = ["main", "pledit"];

async function start() {
  const webamp = new Webamp5(stage, { skin: null, tracks: [] });
  await webamp.switchSkin(`${host.skin}#skin.wal`);
  const ui = webamp._uiRoot;
  for (const container of ui.getContainers()) {
    if (!OPEN.includes(container.getId())) container.hide();
  }
  // La skin recuerda su propio aleatorio y repetir: mandan los de Sonora.
  const attribute = (name) => ui.CONFIG.getitem(PL_CONFIG).getattribute(name);
  const sync = () => {
    attribute("shuffle").setdata(host.shuffle() ? "1" : "0");
    attribute("repeat").setdata(String(host.repeat()));
    ui.playlist.sync();
    ui.audio.sync();
  };
  sync();
  host.onSync(sync);

  // Las ventanas de la skin van una debajo de otra, y la de Sonora mide justo lo que ellas.
  let last = "";
  const layout = () => {
    let width = 0;
    let height = 0;
    for (const container of ui.getContainers()) {
      const div = container.getDiv();
      const body = div.firstElementChild;
      if (!container.getVisible() || !body || !body.offsetWidth) continue;
      div.style.left = "0px";
      div.style.top = `${height}px`;
      width = Math.max(width, body.offsetWidth);
      height += body.offsetHeight;
    }
    const size = `${width}x${height}`;
    if (!width || size === last) return;
    last = size;
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    host.resize(width, height);
  };
  layout();
  // Los cajones de las skins cambian de tamaño con animaciones propias: se mira cada poco.
  const timer = window.setInterval(layout, 200);
  window.addEventListener("pagehide", () => window.clearInterval(timer));
  host.ready();
}

// Clic derecho: el menú del mini, salvo donde la propia skin ya lo use y sobre sus visualizadores (lienzos).
document.addEventListener("contextmenu", (e) => {
  if (!e.defaultPrevented && !(e.target instanceof HTMLCanvasElement)) host.menu(e.clientX, e.clientY);
  e.preventDefault();
});
document.addEventListener(
  "wheel",
  (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    host.zoomWheel(e.wheelDeltaY ? -e.wheelDeltaY / 120 : Math.sign(e.deltaY));
  },
  { capture: true, passive: false },
);

start().catch((err) => {
  console.error(err);
  host.failed(`${err}\n${err?.stack ?? ""}`);
});
