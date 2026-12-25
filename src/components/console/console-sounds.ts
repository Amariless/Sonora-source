// Sonidos del menú de consola: se calculan (no hay archivos) y salen por el mezclador nativo, no por el audio
// de la página. La salida se abre con el primer sonido y se suelta al salir o tras 20 s de silencio.
import { api } from "../../lib/invoke";
import { getOutputDevice } from "../../lib/output-device-config";

export type ConsoleSound = "move" | "category" | "select" | "open" | "back";

const FIRST_SAMPLE = 9200;
const FIRST_VOICE = 9300;

/** Notas de cada sonido: [frecuencia en Hz, inicio y duración en segundos, volumen]. */
const NOTES: Record<ConsoleSound, [number, number, number, number][]> = {
  move: [[660, 0, 0.035, 0.18]],
  category: [[440, 0, 0.03, 0.2], [587, 0.03, 0.05, 0.2]],
  select: [[523, 0, 0.05, 0.25], [784, 0.05, 0.11, 0.25]],
  open: [[392, 0, 0.04, 0.2], [523, 0.04, 0.04, 0.2], [659, 0.08, 0.07, 0.2]],
  back: [[523, 0, 0.04, 0.2], [349, 0.04, 0.08, 0.2]],
};

type Notes = typeof NOTES;
/** Sonidos de los temas sin tubo, con ondas lisas: agudos y suaves, o graves. Propios, no los de ninguna consola. */
const SETS: Record<"soft" | "deep", Notes> = {
  soft: {
    move: [[1568, 0, 0.05, 0.07]],
    category: [[1047, 0, 0.07, 0.09], [1568, 0.03, 0.09, 0.06]],
    select: [[1047, 0, 0.12, 0.1], [1319, 0.05, 0.16, 0.09], [2093, 0.1, 0.22, 0.05]],
    open: [[784, 0, 0.1, 0.08], [1175, 0.05, 0.16, 0.08]],
    back: [[1175, 0, 0.08, 0.08], [784, 0.05, 0.14, 0.08]],
  },
  deep: {
    move: [[220, 0, 0.05, 0.25]],
    category: [[147, 0, 0.08, 0.28], [220, 0.04, 0.09, 0.2]],
    select: [[196, 0, 0.08, 0.28], [294, 0.06, 0.1, 0.22], [392, 0.12, 0.18, 0.14]],
    open: [[110, 0, 0.14, 0.3], [220, 0.06, 0.14, 0.2]],
    back: [[294, 0, 0.06, 0.2], [147, 0.04, 0.14, 0.26]],
  },
};

/** Onda cuadrada suavizada, como el altavoz de un ordenador de la época (lisa en los temas sin tubo). Estéreo intercalado. */
function synth(name: ConsoleSound, rate: number, set?: "soft" | "deep"): Float32Array {
  const notes = (set ? SETS[set] : NOTES)[name];
  const secs = Math.max(...notes.map(([, at, length]) => at + length));
  const out = new Float32Array(Math.ceil(rate * secs) * 2);
  for (const [hz, at, length, gain] of notes) {
    const from = Math.floor(at * rate);
    for (let i = 0; i < length * rate && (from + i) * 2 < out.length; i++) {
      const s = i / rate;
      const wave = set ? Math.sin(2 * Math.PI * hz * s) : Math.tanh(3 * Math.sin(2 * Math.PI * hz * s));
      // Entrada y salida de 3 ms para que no chasquee; las lisas, además, se van apagando.
      const envelope = Math.min(1, s / 0.003, (length - s) / 0.003) * (set ? 1 - s / length : 1);
      const value = wave * gain * Math.max(0, envelope);
      out[(from + i) * 2] += value;
      out[(from + i) * 2 + 1] += value;
    }
  }
  return out;
}

export function createConsoleSounds(enabled: () => boolean, soundSet: () => "soft" | "deep" | undefined = () => undefined) {
  let opening: Promise<number> | null = null;
  const loaded = new Map<number, Promise<void>>();
  let voice = 0;
  let idle = 0;

  function close() {
    window.clearTimeout(idle);
    if (!opening) return;
    opening = null;
    loaded.clear();
    void api.uwAudioClose().catch(() => {});
  }

  async function play(name: ConsoleSound) {
    if (!enabled()) return;
    try {
      opening ??= api.uwAudioOpen(getOutputDevice() ?? null).then(async (rate) => {
        await api.uwAudioMaster(1);
        return rate;
      });
      const rate = await opening;
      const set = soundSet();
      const id = FIRST_SAMPLE + (set === "soft" ? 10 : set === "deep" ? 20 : 0) + Object.keys(NOTES).indexOf(name);
      let ready = loaded.get(id);
      if (!ready) loaded.set(id, (ready = api.uwAudioLoad(id, synth(name, rate, set))));
      await ready;
      voice = (voice + 1) % 4;
      await api.uwAudioPlay(FIRST_VOICE + voice, id, 0.5, false, 0);
      window.clearTimeout(idle);
      idle = window.setTimeout(close, 20000);
    } catch {
      opening = null;
      loaded.clear();
    }
  }

  return { play: (name: ConsoleSound) => void play(name), close };
}
