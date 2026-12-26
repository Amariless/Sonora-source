// Sonidos del menú de consola: se calculan (no hay archivos) y salen por el mezclador nativo, no por el audio
// de la página. La salida se abre con el primer sonido y se suelta al salir o tras 20 s de silencio.
// Cada familia de pantallas suena distinto: monitor, terminal, PC, los ordenadores de 8 bits, televisor y las
// tres sin tubo. Son imitaciones propias, sin muestras de ninguna máquina.
import { api } from "../../lib/invoke";
import { getOutputDevice } from "../../lib/output-device-config";

export type ConsoleSound = "move" | "category" | "select" | "open" | "back" | "on" | "off";
const NAMES: ConsoleSound[] = ["move", "category", "select", "open", "back", "on", "off"];

export type SoundFamily = "monitor" | "terminal" | "pc" | "c64" | "pet" | "apple" | "atari" | "tv" | "soft" | "deep" | "acid" | "remote" | "knob" | "tape" | "chip";
const FAMILIES: SoundFamily[] = ["monitor", "terminal", "pc", "c64", "pet", "apple", "atari", "tv", "soft", "deep", "acid", "remote", "knob", "tape", "chip"];

/** La familia de cada pantalla de fábrica; las propias suenan como un monitor. */
const BY_PROFILE: Record<string, SoundFamily> = {
  "IBM 3278 Reborn": "terminal",
  "Clean LCD": "terminal",
  "IBM VGA 8x16": "pc",
  "Deep Blue": "pc",
  "Commodore 64": "c64",
  "Commodore PET": "pet",
  "Apple ][": "apple",
  "Atari 400": "atari",
  "Colour Television": "tv",
  "Worn Television": "tv",
  "Blue Ribbon": "soft",
  "Green Core": "deep",
  "Acid Orb": "acid",
  Teletext: "remote",
  Oscilloscope: "knob",
  "VHS Rental": "tape",
  "Pocket LCD": "chip",
  Plasma: "acid",
  "Neon Cyan": "acid",
};
export const soundFamily = (profile: string): SoundFamily =>
  Object.prototype.hasOwnProperty.call(BY_PROFILE, profile) ? BY_PROFILE[profile] : "monitor";

const FIRST_SAMPLE = 9200;
const FIRST_VOICE = 9400;

interface Tone {
  /** Segundos desde el principio y duración. */
  at: number;
  len: number;
  hz: number;
  /** Frecuencia a la que llega al final (barrido). */
  to?: number;
  gain: number;
  wave?: "sine" | "square" | "soft-square" | "pulse" | "saw" | "noise" | "crunch";
  /** Cuánto se apaga a lo largo de la nota (0 sostenida, 1 hasta el silencio). */
  fade?: number;
  /** Solo `saw`: resonancia de un filtro que se cierra (el chillido «ácido»). */
  squelch?: boolean;
}

/** Los cinco gestos del menú como alturas (0 = nota base) y duraciones; cada familia les pone su timbre. */
const SHAPES: Record<"move" | "category" | "select" | "open" | "back", [number, number, number][]> = {
  move: [[0, 0, 0.035]],
  category: [[-7, 0, 0.03], [-2, 0.03, 0.05]],
  select: [[-4, 0, 0.05], [3, 0.05, 0.11]],
  open: [[-9, 0, 0.04], [-4, 0.04, 0.04], [0, 0.08, 0.07]],
  back: [[-4, 0, 0.04], [-11, 0.04, 0.08]],
};
const note = (base: number, semitones: number) => base * 2 ** (semitones / 12);

function shaped(name: keyof typeof SHAPES, base: number, stretch: number, tone: Partial<Tone>): Tone[] {
  return SHAPES[name].map(([st, at, len]) => ({ at: at * stretch, len: len * stretch, hz: note(base, st), gain: 0.2, ...tone }));
}

function tones(family: SoundFamily, name: ConsoleSound): Tone[] {
  if (name === "on") {
    if (family === "soft") return [{ at: 0, len: 0.5, hz: 523, to: 1047, gain: 0.1, fade: 1 }, { at: 0.08, len: 0.5, hz: 784, gain: 0.07, fade: 1 }];
    if (family === "deep") return [{ at: 0, len: 0.55, hz: 55, to: 220, gain: 0.3, fade: 1 }, { at: 0.1, len: 0.4, hz: 330, gain: 0.08, fade: 1 }];
    if (family === "acid") return [{ at: 0, len: 0.5, hz: 55, to: 110, gain: 0.3, wave: "saw", squelch: true, fade: 0.6 }];
    if (family === "chip")
      return [0, 12, 19, 24].map((st, i) => ({ at: i * 0.055, len: i === 3 ? 0.2 : 0.05, hz: note(523, st), gain: 0.1, wave: "square" as const, fade: i === 3 ? 1 : 0 }));
    if (family === "tape")
      return [
        { at: 0, len: 0.02, hz: 0, gain: 0.3, wave: "noise", fade: 1 },
        { at: 0, len: 0.09, hz: 140, to: 50, gain: 0.4, fade: 1 },
        { at: 0.09, len: 0.45, hz: 90, to: 320, gain: 0.08, wave: "saw", fade: 0.5 },
        { at: 0.12, len: 0.4, hz: 0, gain: 0.04, wave: "noise", fade: 0.6 },
      ];
    // El chasquido del interruptor, el golpe del transformador y el silbido del tubo al calentarse.
    return [
      { at: 0, len: 0.02, hz: 0, gain: 0.3, wave: "noise", fade: 1 },
      { at: 0.01, len: 0.22, hz: 120, to: 45, gain: 0.4, fade: 1 },
      { at: 0.03, len: 0.5, hz: 3200, to: 9800, gain: 0.035, fade: 0.7 },
    ];
  }
  if (name === "off") {
    if (family === "soft") return [{ at: 0, len: 0.32, hz: 784, to: 392, gain: 0.1, fade: 1 }];
    if (family === "deep") return [{ at: 0, len: 0.4, hz: 220, to: 44, gain: 0.3, fade: 1 }];
    if (family === "acid") return [{ at: 0, len: 0.35, hz: 220, to: 40, gain: 0.3, wave: "saw", squelch: true, fade: 0.8 }];
    if (family === "chip")
      return [12, 0, -12].map((st, i) => ({ at: i * 0.06, len: 0.07, hz: note(523, st), gain: 0.1, wave: "square" as const, fade: 0.5 }));
    if (family === "tape")
      return [
        { at: 0, len: 0.25, hz: 300, to: 60, gain: 0.09, wave: "saw", fade: 0.7 },
        { at: 0.22, len: 0.02, hz: 0, gain: 0.3, wave: "noise", fade: 1 },
        { at: 0.22, len: 0.08, hz: 130, to: 45, gain: 0.4, fade: 1 },
      ];
    return [
      { at: 0, len: 0.28, hz: 8800, to: 500, gain: 0.05, fade: 1 },
      { at: 0.02, len: 0.18, hz: 90, to: 30, gain: 0.35, fade: 1 },
      { at: 0.19, len: 0.015, hz: 0, gain: 0.2, wave: "noise", fade: 1 },
    ];
  }
  switch (family) {
    case "monitor":
      return shaped(name, 660, 1, { wave: "soft-square" });
    case "terminal": {
      // Chasquido de tecla con relé; al entrar en algo, además, el timbre.
      const click: Tone[] = [{ at: 0, len: 0.012, hz: 0, gain: 0.22, wave: "noise", fade: 1 }, { at: 0, len: 0.018, hz: name === "back" ? 700 : 1500, gain: 0.12, fade: 1 }];
      return name === "select" ? [...click, { at: 0.02, len: 0.22, hz: 1760, gain: 0.12, fade: 1 }] : name === "move" ? click : [...click, ...click.map((c) => ({ ...c, at: c.at + 0.045 }))];
    }
    case "pc":
      return shaped(name, 880, 0.8, { wave: "square", gain: 0.12 });
    case "c64":
      // Pulso estrecho y arpegio rápido, como se hacían los acordes con tres voces.
      return name === "move"
        ? [{ at: 0, len: 0.05, hz: 523, to: 1046, gain: 0.16, wave: "pulse", fade: 0.5 }]
        : SHAPES[name].flatMap(([st, at, len]) => [0, 4, 7].map((chord, i) => ({ at: at + (i * len) / 3, len: len / 3 + 0.012, hz: note(392, st + chord), gain: 0.15, wave: "pulse" as const })));
    case "pet":
      return shaped(name, 1760, 0.75, { wave: "square", gain: 0.07 });
    case "apple":
      // El altavoz de un solo bit: ráfagas de chasquidos.
      return SHAPES[name].flatMap(([st, at, len]) => Array.from({ length: Math.max(2, Math.round(len * 90)) }, (_, i) => ({ at: at + i / 90, len: 0.0025, hz: note(900, st), gain: 0.26, wave: "square" as const })));
    case "atari":
      return shaped(name, 392, 1.15, { wave: "crunch", gain: 0.16, fade: 0.6 });
    case "tv": {
      const hiss: Tone = { at: 0, len: name === "move" ? 0.02 : 0.07, hz: 0, gain: name === "move" ? 0.1 : 0.14, wave: "noise", fade: 1 };
      return name === "move" ? [hiss, { at: 0, len: 0.03, hz: 190, gain: 0.2, fade: 1 }] : [hiss, ...shaped(name, 440, 1.2, { gain: 0.12, fade: 0.8 })];
    }
    // El pitido corto de un mando a distancia.
    case "remote":
      return name === "move" ? [{ at: 0, len: 0.025, hz: 1244, gain: 0.09 }] : shaped(name, 932, 1.1, { gain: 0.1 });
    // El tope de un conmutador giratorio de laboratorio: un golpe seco y, al elegir, un tono limpio.
    case "knob": {
      const detent: Tone[] = [{ at: 0, len: 0.006, hz: 0, gain: 0.3, wave: "noise", fade: 1 }, { at: 0, len: 0.022, hz: 2400, to: 900, gain: 0.14, fade: 1 }];
      return name === "select" || name === "open" ? [...detent, { at: 0.02, len: 0.14, hz: 1000, gain: 0.08, fade: 0.8 }] : detent;
    }
    // Los mecanismos de un magnetoscopio: teclas que encajan y el motor que arranca.
    case "tape": {
      const clunk: Tone[] = [{ at: 0, len: 0.018, hz: 0, gain: 0.28, wave: "noise", fade: 1 }, { at: 0, len: 0.06, hz: 150, to: 60, gain: 0.34, fade: 1 }];
      if (name === "move") return [{ at: 0, len: 0.01, hz: 0, gain: 0.18, wave: "noise", fade: 1 }, { at: 0, len: 0.02, hz: 320, gain: 0.1, fade: 1 }];
      return name === "select" || name === "open" ? [...clunk, { at: 0.04, len: 0.18, hz: 180, to: 420, gain: 0.07, wave: "saw", fade: 0.6 }] : clunk;
    }
    // Dos voces cuadradas de una portátil: notas cortas y saltos de octava.
    case "chip":
      return name === "move"
        ? [{ at: 0, len: 0.03, hz: 988, gain: 0.11, wave: "square", fade: 0.3 }]
        : SHAPES[name].flatMap(([st, at, len]) => [0, 12].map((up, i) => ({ at: at + (i * len) / 2, len: len / 2 + 0.006, hz: note(660, st + up), gain: 0.1, wave: "square" as const })));
    case "soft":
      return name === "move" ? [{ at: 0, len: 0.05, hz: 1568, gain: 0.07, fade: 1 }] : shaped(name, 1319, 2, { gain: 0.08, fade: 1 });
    case "deep":
      return name === "move" ? [{ at: 0, len: 0.05, hz: 220, gain: 0.25, fade: 1 }] : shaped(name, 262, 1.8, { gain: 0.22, fade: 1 });
    case "acid":
      return shaped(name, 110, 1.7, { wave: "saw", squelch: true, gain: 0.22, fade: 0.4 });
  }
}

/** Estéreo intercalado a la frecuencia del dispositivo. */
function synth(name: ConsoleSound, rate: number, family: SoundFamily): Float32Array {
  const list = tones(family, name);
  const secs = Math.max(...list.map((t) => t.at + t.len));
  const out = new Float32Array(Math.ceil(rate * secs) * 2);
  // Ruido repetible: el mismo sonido siempre suena igual.
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const tone of list) {
    const from = Math.floor(tone.at * rate);
    let phase = 0;
    let held = 0;
    let low = 0;
    let band = 0;
    for (let i = 0; i < tone.len * rate && (from + i) * 2 < out.length; i++) {
      const s = i / rate;
      const k = s / tone.len;
      const hz = tone.hz * ((tone.to ?? tone.hz) / (tone.hz || 1)) ** k;
      phase += hz / rate;
      const cycle = phase % 1;
      let wave: number;
      switch (tone.wave) {
        case "square":
          wave = cycle < 0.5 ? 0.8 : -0.8;
          break;
        case "soft-square":
          wave = Math.tanh(3 * Math.sin(2 * Math.PI * phase));
          break;
        case "pulse":
          wave = cycle < 0.12 + 0.3 * k ? 0.8 : -0.8;
          break;
        case "noise":
          wave = random();
          break;
        case "crunch":
          // Onda cuadrada que de vez en cuando se salta un medio ciclo, como el ruido «sucio» de los 8 bits de Atari.
          if (i % 37 === 0) held = random() > 0.2 ? 1 : -0.4;
          wave = (cycle < 0.5 ? 0.8 : -0.8) * held;
          break;
        case "saw":
          wave = cycle * 2 - 1;
          break;
        default:
          wave = Math.sin(2 * Math.PI * phase);
      }
      if (tone.squelch) {
        // Filtro resonante de dos polos que se cierra mientras dura la nota.
        const f = 2 * Math.sin(Math.PI * Math.min(0.16, (2600 * (1 - k) ** 2 + 180) / rate));
        const high = wave - low - 0.18 * band;
        band += f * high;
        low += f * band;
        wave = Math.tanh(low * 1.4);
      }
      // Entrada y salida de 2 ms para que no chasquee.
      const envelope = Math.min(1, s / 0.002, (tone.len - s) / 0.002) * (1 - (tone.fade ?? 0) * k);
      const value = wave * tone.gain * Math.max(0, envelope);
      out[(from + i) * 2] += value;
      out[(from + i) * 2 + 1] += value;
    }
  }
  return out;
}

export function createConsoleSounds(enabled: () => boolean, family: () => SoundFamily) {
  let opening: Promise<number> | null = null;
  const loaded = new Map<number, Promise<void>>();
  let voice = 0;
  let idle = 0;
  /** Cuánto se queda abierta la salida tras el último sonido. */
  let linger = 20000;

  function close() {
    window.clearTimeout(idle);
    if (!opening) return;
    opening = null;
    loaded.clear();
    void api.uwAudioClose().catch(() => {});
  }

  async function play(name: ConsoleSound) {
    if (!enabled()) return;
    linger = 20000;
    try {
      opening ??= api.uwAudioOpen(getOutputDevice() ?? null).then(async (rate) => {
        await api.uwAudioMaster(1);
        return rate;
      });
      const rate = await opening;
      const set = family();
      const id = FIRST_SAMPLE + FAMILIES.indexOf(set) * NAMES.length + NAMES.indexOf(name);
      let ready = loaded.get(id);
      if (!ready) loaded.set(id, (ready = api.uwAudioLoad(id, synth(name, rate, set))));
      await ready;
      voice = (voice + 1) % 4;
      await api.uwAudioPlay(FIRST_VOICE + voice, id, 0.5, false, 0);
      window.clearTimeout(idle);
      idle = window.setTimeout(close, linger);
    } catch {
      opening = null;
      loaded.clear();
    }
  }

  /** Suelta la salida un momento después (para que se oiga el de apagado). */
  const closeSoon = (ms = 700) => {
    linger = ms;
    window.clearTimeout(idle);
    idle = window.setTimeout(close, ms);
  };

  return { play: (name: ConsoleSound) => void play(name), close, closeSoon };
}
