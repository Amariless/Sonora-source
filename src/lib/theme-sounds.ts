// Sonidos de los temas vivos (apagados de fábrica). Salen por el mezclador nativo, no por el audio de la página:
// la salida se abre al primer sonido y se suelta a los 20 s de silencio.
import { api } from "./invoke";
import { getOutputDevice } from "./output-device-config";
import { isUnwrappedOpen } from "./unwrapped-state";
import { store } from "./store";

let sounds: { click?: string; track?: string } = {};
let dir = "";
let rate = 0;
let voice = 0;
let idle = 0;
const loaded = new Map<string, number>();
/** Números sin repetir (hasta 9099: desde 9100 son las voces): uno que falló al cargar no deja el suyo a otro. */
let lastId = 0;
const nextId = () => 9000 + (lastId++ % 100);

/** Los sonidos de fábrica se calculan: estéreo intercalado a la frecuencia del dispositivo. */
function synth(name: string, sr: number): Float32Array {
  const secs = name === "chime" ? 0.5 : name === "drop" ? 0.12 : 0.06;
  const out = new Float32Array(Math.ceil(sr * secs) * 2);
  let phase = 0;
  for (let i = 0; i < out.length / 2; i++) {
    const t = i / sr;
    let v = 0;
    if (name === "tick") v = Math.sin(2 * Math.PI * 2100 * t) * Math.exp(-t * 160) * 0.5;
    else if (name === "clack") v = ((Math.random() * 2 - 1) * Math.exp(-t * 420) + Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 90)) * 0.5;
    else if (name === "drop") {
      phase += (2 * Math.PI * (750 + 9000 * t)) / sr;
      v = Math.sin(phase) * Math.sin((Math.PI * t) / secs) * Math.exp(-t * 22);
    } else v = (Math.sin(2 * Math.PI * 880 * t) + 0.6 * Math.sin(2 * Math.PI * 1318.5 * t)) * Math.min(1, t * 200) * Math.exp(-t * 9) * 0.4;
    out[i * 2] = out[i * 2 + 1] = v;
  }
  return out;
}

function release() {
  rate = 0;
  loaded.clear();
}

async function play(kind: "click" | "track") {
  const name = sounds[kind];
  if (!name) return;
  // El Unwrapped usa el mismo mezclador: mientras está abierto, los temas callan.
  if (isUnwrappedOpen()) return release();
  try {
    if (!rate) {
      rate = await api.uwAudioOpen(getOutputDevice() ?? null);
      await api.uwAudioMaster(1);
    }
    let id = loaded.get(name);
    if (id === undefined) {
      id = nextId();
      if (name.includes(".")) await api.uwAudioSong(id, `${dir}/${name}`, 0, 1.5);
      else await api.uwAudioLoad(id, synth(name, rate));
      loaded.set(name, id);
    }
    voice = (voice + 1) % 4;
    await api.uwAudioPlay(9100 + voice, id, kind === "click" ? 0.22 : 0.3, false, 0);
    closeSoon();
  } catch {
    release();
  }
}

/** Un sonido suelto de un archivo (los de las skins de Windows Media Player), por la misma salida. */
export async function playSoundFile(path: string, gain: number) {
  if (gain <= 0 || isUnwrappedOpen()) return;
  try {
    if (!rate) {
      rate = await api.uwAudioOpen(getOutputDevice() ?? null);
      await api.uwAudioMaster(1);
    }
    let id = loaded.get(path);
    if (id === undefined) {
      if (loaded.size >= 64) return;
      id = nextId();
      loaded.set(path, id);
      await api.uwAudioSong(id, path, 0, 10);
    }
    voice = (voice + 1) % 4;
    await api.uwAudioPlay(9100 + voice, id, Math.min(1, gain), false, 0);
    closeSoon();
  } catch (err) {
    loaded.delete(path);
    console.warn("No se pudo tocar el sonido:", err);
  }
}

/** La salida se suelta a los 20 s de silencio. */
function closeSoon() {
  window.clearTimeout(idle);
  idle = window.setTimeout(() => {
    release();
    if (!isUnwrappedOpen()) void api.uwAudioClose().catch(() => {});
  }, 20000);
}

export function setThemeSounds(next: { click?: string; track?: string } | undefined, themeDir = "") {
  sounds = next ?? {};
  dir = themeDir;
  loaded.clear();
}

export function installThemeSounds() {
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button === 0 && (e.target as Element).closest?.('button, [role="button"], [role="tab"], .nav-item, label:has(> input[type="checkbox"])')) {
        void play("click");
      }
    },
    true
  );
  let current: string | undefined;
  store.subscribe(() => {
    const { currentTrack, isPlaying } = store.get();
    if (!isPlaying || !currentTrack || currentTrack.path === current) return;
    const first = current === undefined;
    current = currentTrack.path;
    if (!first) void play("track");
  });
}
