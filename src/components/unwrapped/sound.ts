import { listen } from "@tauri-apps/api/event";
import { api, type TrackRow } from "../../lib/invoke";
import { getOutputDevice } from "../../lib/output-device-config";

// Sonido del Unwrapped. TODO sale por un mezclador nativo propio (Rust, `audio/uw_mixer.rs`), una
// segunda salida de audio igual a la del reproductor, y no por el audio del navegador: el audio de
// la página (Web Audio y elementos <audio>) no se oía en algunas máquinas, trababa la pantalla al
// tocar muestras sueltas y cortaba las canciones.
//
// Los sonidos se siguen sintetizando con Web Audio, pero SIN dispositivo: un OfflineAudioContext
// los "graba" en memoria (clics, notas, colchón ambiente, grillos, pájaros…) a la frecuencia de la
// salida, se mandan UNA vez al mezclador y después solo se le dan órdenes chicas (tocar, fundido,
// pausa). Las canciones del usuario las decodifica Rust (un tramo de 100 s desde el punto elegido).
// Nada de esto toca el motor del reproductor, la cola ni las estadísticas.

const MUTE_KEY = "sonora:unwrappedSound";
const VOLUME_KEY = "sonora:unwrappedVolume";
/** Volumen de las canciones por defecto: más bajo que el del reproductor. */
const DEFAULT_SONG_VOLUME = 0.5;
/** Cuánto dura el tramo que se pide de cada canción. */
const CLIP_SECONDS = 100;
/** Frecuencia de la salida (se fija al abrirla). */
let SR = 44100;
/** Largo de los bucles de ambiente y cuánto se funden las puntas para que no se note el empalme. */
const LOOP_SECONDS = 16;
const LOOP_XFADE = 3;

export interface Mood {
  /** Matiz (0-360) del que sale la nota raíz. */
  hue: number;
  /** Acorde menor (más oscuro) o mayor (más luminoso). */
  minor: boolean;
  /** 0-1: cuánto brilla el sonido (apertura del filtro). */
  bright: number;
  /** 0-1: cuántas notitas sueltas caen por encima del colchón (ya no se usa: el colchón es un bucle). */
  density: number;
}

export type NatureKind = "night" | "morning" | "afternoon" | "evening";

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);
const MAJOR_PENT = [0, 2, 4, 7, 9];
const MINOR_PENT = [0, 3, 5, 7, 10];

function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === "off";
  } catch {
    return false;
  }
}
function readVolume(): number {
  try {
    const v = parseFloat(localStorage.getItem(VOLUME_KEY) ?? "");
    if (Number.isFinite(v)) return Math.max(0, Math.min(1, v));
  } catch {
    /* sin almacenamiento */
  }
  return DEFAULT_SONG_VOLUME;
}

export interface PreviewOptions {
  /** Desde qué punto de la canción (0-1) arranca; por defecto un tramo "bueno", no el silencio del principio. */
  startFrac?: number;
  fadeIn?: number;
}

// --- síntesis fuera de línea ---------------------------------------------------------------
interface Rig {
  ctx: OfflineAudioContext;
  out: GainNode;
  send: GainNode;
  noise: AudioBuffer;
}

// Impulsos de reverberación: se calculan UNA vez (generarlos cuesta decenas de milisegundos en el
// hilo principal) y cada grabación solo los copia.
const irCache = new Map<number, Float32Array[]>();
function impulse(seconds: number): Float32Array[] {
  let ir = irCache.get(seconds);
  if (!ir) {
    const len = Math.floor(SR * seconds);
    ir = [0, 1].map(() => {
      const d = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        const k = 1 - i / len;
        d[i] = (Math.random() * 2 - 1) * k * k * k;
      }
      return d;
    });
    irCache.set(seconds, ir);
  }
  return ir;
}
let sharedNoise: Float32Array | null = null;

/** `reverb`: segundos de cola (0 = sin reverberación, lo más barato). */
function makeRig(seconds: number, outGain: number, reverb: number): Rig {
  const ctx = new OfflineAudioContext(2, Math.ceil(SR * seconds), SR);
  const out = ctx.createGain();
  out.gain.value = outGain;
  out.connect(ctx.destination);
  const send = ctx.createGain();
  send.gain.value = 0.6;
  if (reverb > 0) {
    const ir = impulse(reverb);
    const imp = ctx.createBuffer(2, ir[0].length, SR);
    imp.copyToChannel(ir[0] as Float32Array<ArrayBuffer>, 0);
    imp.copyToChannel(ir[1] as Float32Array<ArrayBuffer>, 1);
    const conv = ctx.createConvolver();
    conv.buffer = imp;
    send.connect(conv);
    conv.connect(out);
  }
  const noise = ctx.createBuffer(1, SR * 2, SR);
  if (!sharedNoise) {
    sharedNoise = new Float32Array(SR * 2);
    for (let i = 0; i < sharedNoise.length; i++) sharedNoise[i] = Math.random() * 2 - 1;
  }
  noise.copyToChannel(sharedNoise as Float32Array<ArrayBuffer>, 0);
  return { ctx, out, send, noise };
}

async function render(seconds: number, outGain: number, build: (rig: Rig) => void, reverb = 1.2): Promise<AudioBuffer> {
  const rig = makeRig(seconds, outGain, reverb);
  build(rig);
  return rig.ctx.startRendering();
}

function pluck(rig: Rig, freq: number, level: number, decay: number, when = 0, wet = 0.8) {
  const { ctx } = rig;
  const t = when;
  const o = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = "sine";
  o2.type = "triangle";
  o.frequency.value = freq;
  o2.frequency.value = freq * 2.003;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(level, t + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  const g2 = ctx.createGain();
  g2.gain.value = 0.25;
  o.connect(g);
  o2.connect(g2);
  g2.connect(g);
  g.connect(rig.out);
  const send = ctx.createGain();
  send.gain.value = wet;
  g.connect(send);
  send.connect(rig.send);
  o.start(t);
  o2.start(t);
  o.stop(t + decay + 0.1);
  o2.stop(t + decay + 0.1);
}

function noiseBurst(rig: Rig, dur: number, filter: BiquadFilterType, from: number, to: number, level: number, when = 0, q = 1) {
  const { ctx } = rig;
  const src = ctx.createBufferSource();
  src.buffer = rig.noise;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = filter;
  f.Q.value = q;
  f.frequency.setValueAtTime(from, when);
  f.frequency.exponentialRampToValueAtTime(to, when + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(level, when + dur * 0.3);
  g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  src.connect(f);
  f.connect(g);
  g.connect(rig.out);
  src.start(when, Math.random());
  src.stop(when + dur + 0.05);
}

/** Viento / brisa: ruido filtrado cuyo volumen sube y baja despacio. */
function windBed(rig: Rig, freq: number, q: number, level: number, lfo: number) {
  const { ctx } = rig;
  const src = ctx.createBufferSource();
  src.buffer = rig.noise;
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = "bandpass";
  f.frequency.value = freq;
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.value = level;
  const l = ctx.createOscillator();
  l.frequency.value = lfo;
  const lg = ctx.createGain();
  lg.gain.value = level * 0.8;
  l.connect(lg);
  lg.connect(g.gain);
  src.connect(f);
  f.connect(g);
  g.connect(rig.out);
  src.start();
  l.start();
}

const rootNote = (m: Mood) => 40 + Math.round(((((m.hue % 360) + 360) % 360) / 360) * 11);

/** Colchón: cinco voces de un acorde con un filtro que "respira". */
function buildPad(rig: Rig, root: number, minor: boolean, bright: number, seconds: number) {
  const { ctx } = rig;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.value = 0.7;
  filter.frequency.value = 420 + bright * 1500;
  filter.connect(rig.out);
  const wet = ctx.createGain();
  wet.gain.value = 0.9;
  filter.connect(wet);
  wet.connect(rig.send);
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 0.0625; // 16 s = 1 vuelta: el bucle cierra donde empezó
  const lfoGain = ctx.createGain();
  lfoGain.gain.value = 260;
  lfo.connect(lfoGain);
  lfoGain.connect(filter.frequency);
  lfo.start();
  const chord = minor ? [-12, 0, 7, 10, 14] : [-12, 0, 7, 11, 14];
  chord.forEach((d, v) => {
    const gain = ctx.createGain();
    gain.gain.value = v === 0 ? 0.13 : 0.075;
    gain.connect(filter);
    for (const [type, detune] of [
      ["triangle", -6],
      ["sawtooth", 7],
    ] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.detune.value = detune;
      o.frequency.value = midi(root + 12 + d);
      const g = ctx.createGain();
      g.gain.value = type === "sawtooth" ? 0.28 : 1;
      o.connect(g);
      g.connect(gain);
      o.start();
      o.stop(seconds);
    }
  });
  // Notitas sueltas encima, repartidas por el bucle.
  const scale = minor ? MINOR_PENT : MAJOR_PENT;
  for (let t = 1.5; t < seconds - LOOP_XFADE; t += 2.2 + Math.random() * 2.4) {
    const deg = scale[Math.floor(Math.random() * scale.length)] + 12 * (2 + Math.floor(Math.random() * 2));
    pluck(rig, midi(root + deg), 0.05 + Math.random() * 0.03, 2.4, t);
  }
}

function buildNature(rig: Rig, kind: NatureKind, seconds: number) {
  const { ctx } = rig;
  if (kind === "night") {
    windBed(rig, 380, 0.5, 0.012, 0.0625);
    // Grillos: grupitos de tres pulsos muy agudos.
    for (let t = 0.2; t < seconds - 0.4; t += 0.52) {
      const f = 4100 + Math.random() * 500;
      for (let i = 0; i < 3; i++) pluck(rig, f, 0.016, 0.07, t + i * 0.085, 0);
    }
  } else if (kind === "morning") {
    windBed(rig, 1400, 0.4, 0.006, 0.125);
    for (let t = 0.3; t < seconds - 0.6; t += 0.7) {
      if (Math.random() < 0.35) continue;
      const base = 2300 + Math.random() * 1400;
      const notes = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < notes; i++) {
        const at = t + i * 0.11;
        const o = ctx.createOscillator();
        o.type = "sine";
        o.frequency.setValueAtTime(base, at);
        o.frequency.exponentialRampToValueAtTime(base * (i % 2 ? 0.7 : 1.35), at + 0.09);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.03, at + 0.015);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.1);
        o.connect(g);
        g.connect(rig.out);
        g.connect(rig.send);
        o.start(at);
        o.stop(at + 0.12);
      }
    }
  } else if (kind === "afternoon") {
    windBed(rig, 700, 0.5, 0.02, 0.0625);
    windBed(rig, 1900, 0.8, 0.008, 0.125);
  } else {
    windBed(rig, 520, 0.6, 0.012, 0.0625);
    // Campanillas de viento.
    for (let t = 0.4; t < seconds - 0.8; t += 0.9) {
      if (Math.random() < 0.3) continue;
      const deg = MAJOR_PENT[Math.floor(Math.random() * 5)] + 12 * (3 + Math.floor(Math.random() * 2));
      pluck(rig, midi(60 + deg), 0.04, 3.2, t, 1);
    }
  }
}

/** Lo grabado como estéreo intercalado (f32). Con `loop`, empalma el final con el principio. */
function toStereo(buf: AudioBuffer, loop = false): Float32Array {
  const total = buf.length;
  const x = loop ? Math.floor(LOOP_XFADE * SR) : 0;
  const len = loop ? total - x : total;
  const l = buf.getChannelData(0);
  const r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
  const out = new Float32Array(len * 2);
  for (let i = 0; i < len; i++) {
    let a = l[i];
    let b = r[i];
    if (loop && i < x) {
      // Equal-power: el tramo final (sonando) se apaga mientras entra el comienzo.
      const k = i / x;
      const s = Math.sin((k * Math.PI) / 2);
      const c = Math.cos((k * Math.PI) / 2);
      a = l[i] * s + l[len + i] * c;
      b = r[i] * s + r[len + i] * c;
    }
    out[i * 2] = a;
    out[i * 2 + 1] = b;
  }
  return out;
}

interface Voice {
  id: number;
  key: string;
  sample: number;
}

let nextId = 1;

export class UwAudio {
  muted = readMuted();
  /** Aviso a la interfaz: qué canción suena ahora (o `null`; `failed` si no se pudo preparar). */
  onPreviewChange: (track: TrackRow | null, failed?: boolean) => void = () => {};
  /** Volumen de las canciones (0-1), lo elige el usuario. */
  songVolume = readVolume();
  /** La canción está en pausa (la eligió el usuario). */
  paused = false;

  private opening: Promise<boolean> | null = null;
  private ready = false;
  private started = false;
  private disposed = false;
  private mood: Mood = { hue: 262, minor: true, bright: 0.4, density: 0.4 };
  private ducked = false;
  private pad: Voice | null = null;
  private natureVoice: Voice | null = null;
  private natureKind: NatureKind | null = null;
  private song: (Voice & { dur: number }) | null = null;
  private current: TrackRow | null = null;
  private previewToken = 0;
  private padToken = 0;
  private natureToken = 0;
  private padTimer = 0;
  private unlisten: (() => void) | null = null;

  /** Muestras ya grabadas y enviadas (clave -> id de muestra), y lo que está en curso. */
  private samples = new Map<string, number>();
  private inflight = new Map<string, Promise<number | null>>();
  private loopOrder: string[] = [];

  /** Arranca (seguro repetirlo): abre la salida de audio y prepara los sonidos de siempre. */
  start() {
    if (this.disposed || this.started) return;
    this.started = true;
    this.opening = (async () => {
      try {
        const rate = await api.uwAudioOpen(getOutputDevice() ?? null);
        if (this.disposed) {
          void api.uwAudioClose();
          return false;
        }
        SR = rate;
        this.ready = true;
        void api.uwAudioMaster(this.muted ? 0 : 0.9);
        this.unlisten = await listen<number>("uw-voice-ended", (e) => this.onEnded(e.payload)).then((f) => f);
        void this.warm();
        this.refreshPad();
        return true;
      } catch (e) {
        console.warn("Sonora: no se pudo abrir el audio del Unwrapped:", e);
        return false;
      }
    })();
  }

  get running() {
    return this.ready && !this.disposed;
  }

  setMuted(m: boolean) {
    this.muted = m;
    try {
      localStorage.setItem(MUTE_KEY, m ? "off" : "on");
    } catch {
      /* sin almacenamiento: vale solo para esta vez */
    }
    if (this.ready) void api.uwAudioMaster(m ? 0 : 0.9).catch(() => {});
  }

  setSongVolume(v: number) {
    this.songVolume = Math.max(0, Math.min(1, v));
    try {
      localStorage.setItem(VOLUME_KEY, String(this.songVolume));
    } catch {
      /* sin almacenamiento: vale solo para esta vez */
    }
    if (this.song && !this.paused) void api.uwAudioFade(this.song.id, this.songVolume, 0.08, false).catch(() => {});
  }

  // --- muestras ------------------------------------------------------------------------------------
  /** Graba (una vez) y envía una muestra; devuelve su id. */
  private async sample(key: string, make: () => Promise<Float32Array>): Promise<number | null> {
    if (!this.ready || this.disposed) return null;
    const have = this.samples.get(key);
    if (have !== undefined) return have;
    let p = this.inflight.get(key);
    if (!p) {
      p = (async () => {
        try {
          const data = await make();
          const id = nextId++;
          await api.uwAudioLoad(id, data);
          this.samples.set(key, id);
          return id;
        } catch (e) {
          console.warn("Sonora: no se pudo preparar un sonido del Unwrapped:", e);
          return null;
        } finally {
          this.inflight.delete(key);
        }
      })();
      this.inflight.set(key, p);
    }
    return p;
  }

  private async playSample(key: string, make: () => Promise<AudioBuffer>, level = 1) {
    const id = await this.sample(key, async () => toStereo(await make()));
    if (id === null || this.disposed) return;
    void api.uwAudioPlay(nextId++, id, Math.max(0, Math.min(1.5, level)), false, 0).catch(() => {});
  }

  /** Graba por adelantado los sonidos que no dependen del color. */
  private async warm() {
    const click = (dir: 1 | -1) => () => render(0.5, 2.4, (r) => this.buildClick(r, dir), 0);
    const whoosh = (dir: 1 | -1) => () => render(0.8, 2.4, (r) => noiseBurst(r, 0.55, "bandpass", dir === 1 ? 260 : 2400, dir === 1 ? 2400 : 260, 0.1, 0, 0.9), 0);
    const pairs: [string, () => Promise<AudioBuffer>][] = [
      ["click:1", click(1)],
      ["click:-1", click(-1)],
      ["pop", () => render(0.7, 2.4, (r) => this.buildPop(r))],
      ["whoosh:1", whoosh(1)],
      ["whoosh:-1", whoosh(-1)],
    ];
    for (const [key, make] of pairs) await this.sample(key, async () => toStereo(await make()));
  }

  private buildClick(r: Rig, dir: 1 | -1) {
    noiseBurst(r, 0.05, "highpass", 3200, 5200, 0.06);
    pluck(r, dir === 1 ? 1180 : 840, 0.07, 0.16, 0, 0.1);
  }
  private buildPop(r: Rig) {
    pluck(r, 520, 0.09, 0.14, 0, 0.2);
    pluck(r, 780, 0.06, 0.12, 0.05, 0.2);
  }

  /** Clic suave al pasar de diapositiva (un poco más agudo al avanzar, más grave al volver). */
  click(dir: 1 | -1 = 1) {
    void this.playSample(`click:${dir}`, () => render(0.5, 2.4, (r) => this.buildClick(r, dir), 0));
  }

  /** "Fuuush" que acompaña al cambio de diapositiva. */
  whoosh(dir: 1 | -1 = 1) {
    const [a, b] = dir === 1 ? [260, 2400] : [2400, 260];
    void this.playSample(`whoosh:${dir}`, () => render(0.8, 2.4, (r) => noiseBurst(r, 0.55, "bandpass", a, b, 0.1, 0, 0.9), 0));
  }

  /** "Pop" de un elemento que se elige (un género, un álbum…). */
  pop() {
    void this.playSample("pop", () => render(0.7, 2.4, (r) => this.buildPop(r)));
  }

  /** Notita de marimba de la escala del color actual; `i` sube por la escala (una por cada fila que aparece). */
  note(i: number, level = 0.1) {
    const m = this.mood;
    const root = rootNote(m);
    const scale = m.minor ? MINOR_PENT : MAJOR_PENT;
    const idx = i % 10;
    const deg = scale[idx % scale.length] + 12 * (2 + Math.floor(idx / scale.length));
    void this.playSample(`note:${root}:${m.minor ? 1 : 0}:${idx}`, () => render(1.6, 2.4, (r) => pluck(r, midi(root + deg), 0.1, 0.9, 0, 0.45)), Math.min(1, 0.55 + level * 4));
  }

  /** Clic mínimo para los contadores que suben. */
  tick(frac: number) {
    const b = Math.max(0, Math.min(7, Math.round(frac * 7)));
    void this.playSample(`tick:${b}`, () => render(0.3, 2.4, (r) => pluck(r, 900 + (b / 7) * 1500, 0.025, 0.07, 0, 0), 0), 0.7);
  }

  /** Acorde que se abre (para revelar algo importante). */
  swell(level = 0.07) {
    const m = this.mood;
    const root = rootNote(m) + 12;
    void this.playSample(
      `swell:${root}:${m.minor ? 1 : 0}`,
      () =>
        render(4.6, 2.4, (r) => {
          const chord = m.minor ? [0, 7, 12, 15, 19] : [0, 7, 12, 16, 19];
          chord.forEach((d, i) => {
            const t = i * 0.07;
            const o = r.ctx.createOscillator();
            o.type = "triangle";
            o.frequency.value = midi(root + d);
            const g = r.ctx.createGain();
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(0.07, t + 0.9);
            g.gain.exponentialRampToValueAtTime(0.0001, t + 3.4);
            o.connect(g);
            g.connect(r.out);
            g.connect(r.send);
            o.start(t);
            o.stop(t + 3.5);
          });
        }),
      Math.min(1, 0.6 + level * 5)
    );
  }

  /** Una lluvia de notitas agudas hacia arriba (resultado listo). */
  sparkle() {
    const m = this.mood;
    const root = rootNote(m);
    const scale = m.minor ? MINOR_PENT : MAJOR_PENT;
    void this.playSample(`sparkle:${root}:${m.minor ? 1 : 0}`, () =>
      render(3.2, 2.4, (r) => {
        for (let i = 0; i < 7; i++) {
          const deg = scale[i % scale.length] + 12 * (3 + Math.floor(i / scale.length));
          pluck(r, midi(root + deg), 0.06, 1.6, i * 0.07, 0.9);
        }
      })
    );
  }

  // --- colchón ambiente y sonidos de la hora ------------------------------------------------------------
  /** Cambia el carácter del colchón (con un fundido de un acorde al siguiente). */
  setMood(m: Partial<Mood>) {
    this.mood = { ...this.mood, ...m };
    window.clearTimeout(this.padTimer);
    this.padTimer = window.setTimeout(() => this.refreshPad(), 160);
  }

  private bed(kind: "pad" | "nature") {
    return kind === "pad" ? 0.85 : 0.9;
  }

  private async loopId(key: string, seconds: number, outGain: number, build: (r: Rig) => void, reverb: number): Promise<number | null> {
    const id = await this.sample(key, async () => toStereo(await render(seconds + LOOP_XFADE, outGain, build, reverb), true));
    if (id !== null) {
      this.loopOrder = this.loopOrder.filter((k) => k !== key);
      this.loopOrder.push(key);
      // Se guardan pocos bucles: los más viejos se sueltan (si ya no suenan).
      while (this.loopOrder.length > 8) {
        const old = this.loopOrder.shift()!;
        const oldId = this.samples.get(old);
        if (oldId !== undefined && oldId !== this.pad?.sample && oldId !== this.natureVoice?.sample) {
          this.samples.delete(old);
          void api.uwAudioFree(oldId).catch(() => {});
        }
      }
    }
    return id;
  }

  private refreshPad() {
    if (!this.ready || this.disposed) return;
    const m = this.mood;
    const root = rootNote(m);
    const key = `pad:${root}:${m.minor ? 1 : 0}:${m.bright > 0.5 ? 1 : 0}`;
    if (this.pad?.key === key) return;
    const token = ++this.padToken;
    void this.loopId(key, LOOP_SECONDS, 1, (r) => buildPad(r, root, m.minor, m.bright > 0.5 ? 0.7 : 0.35, LOOP_SECONDS + LOOP_XFADE), 1.8).then((sample) => {
      if (sample === null || token !== this.padToken || this.disposed) return;
      const old = this.pad;
      if (old) void api.uwAudioFade(old.id, 0, 2, true).catch(() => {});
      const voice: Voice = { id: nextId++, key, sample };
      this.pad = voice;
      void api.uwAudioPlay(voice.id, sample, 0, true, 0).catch(() => {});
      void api.uwAudioFade(voice.id, this.bed("pad") * (this.ducked ? 0.14 : 1), old ? 2.2 : 3, false).catch(() => {});
    });
  }

  /** Sonido de fondo que acompaña a la hora favorita del usuario (o `null` para apagarlo). */
  nature(kind: NatureKind | null) {
    if (kind === this.natureKind) return;
    this.natureKind = kind;
    const token = ++this.natureToken;
    if (this.natureVoice) {
      void api.uwAudioFade(this.natureVoice.id, 0, 1.2, true).catch(() => {});
      this.natureVoice = null;
    }
    if (!kind || !this.ready || this.disposed) return;
    const reverb = kind === "morning" || kind === "evening" ? 1.6 : 0;
    void this.loopId(`nature:${kind}`, LOOP_SECONDS, 2.4, (r) => buildNature(r, kind, LOOP_SECONDS + LOOP_XFADE), reverb).then((sample) => {
      if (sample === null || token !== this.natureToken || this.disposed) return;
      const voice: Voice = { id: nextId++, key: `nature:${kind}`, sample };
      this.natureVoice = voice;
      void api.uwAudioPlay(voice.id, sample, 0, true, 0).catch(() => {});
      void api.uwAudioFade(voice.id, this.bed("nature") * (this.ducked ? 0.14 : 1), 2, false).catch(() => {});
    });
  }

  /** Baja el ambiente mientras suena una canción (y lo devuelve después). */
  private duckTo(on: boolean) {
    this.ducked = on;
    const f = on ? 0.14 : 1;
    const secs = on ? 0.6 : 1.6;
    if (this.pad) void api.uwAudioFade(this.pad.id, this.bed("pad") * f, secs, false).catch(() => {});
    if (this.natureVoice) void api.uwAudioFade(this.natureVoice.id, this.bed("nature") * f, secs, false).catch(() => {});
  }

  // --- canciones del usuario -----------------------------------------------------------------------------
  currentPreview(): TrackRow | null {
    return this.current;
  }

  private onEnded(id: number) {
    if (this.song?.id !== id) return;
    const s = this.song;
    this.song = null;
    void api.uwAudioFree(s.sample).catch(() => {});
    this.current = null;
    this.paused = false;
    this.duckTo(false);
    this.onPreviewChange(null);
  }

  /** Aparta la canción actual con fundido de salida. */
  private retire(seconds: number) {
    const s = this.song;
    if (!s) return;
    this.song = null;
    void api.uwAudioFade(s.id, 0, seconds, true).catch(() => {});
    window.setTimeout(() => void api.uwAudioFree(s.sample).catch(() => {}), seconds * 1000 + 600);
  }

  /** Pone a sonar un tramo de la canción con fundido de entrada; la que sonaba antes se apaga con fundido de salida. */
  playPreview(track: TrackRow, opts: PreviewOptions = {}) {
    if (this.disposed || !this.started) return;
    if (this.current?.id === track.id && this.song) return;
    const token = ++this.previewToken;
    this.retire(1.1);
    this.current = track;
    this.paused = false;
    this.onPreviewChange(track);
    this.duckTo(true);
    const dur = track.duration_secs > 0 ? track.duration_secs : 200;
    const length = Math.min(CLIP_SECONDS, dur);
    // Empieza en un tramo "bueno" (no en el silencio del principio).
    const start = Math.max(0, Math.min(dur * (opts.startFrac ?? 0.3), dur - length));
    const sample = nextId++;
    void (async () => {
      try {
        if (this.opening) await this.opening;
        if (!this.ready) throw new Error("sin salida de audio");
        const secs = await api.uwAudioSong(sample, track.path, start, length);
        if (token !== this.previewToken || this.disposed) {
          void api.uwAudioFree(sample).catch(() => {});
          return;
        }
        const voice = { id: nextId++, key: "song", sample, dur: secs };
        this.song = voice;
        await api.uwAudioPlay(voice.id, sample, 0, false, 2.4);
        await api.uwAudioFade(voice.id, this.songVolume, opts.fadeIn ?? 1.6, false);
      } catch (e) {
        console.warn("Sonora: no se pudo preparar la canción del Unwrapped:", e);
        if (token !== this.previewToken) return;
        this.current = null;
        this.duckTo(false);
        this.onPreviewChange(null, true);
      }
    })();
  }

  /** Pausa o reanuda la canción que suena (botón de "Sonando"). */
  togglePause() {
    const s = this.song;
    if (!s || !this.current) return;
    if (!this.paused) {
      this.paused = true;
      void api.uwAudioFade(s.id, 0, 0.15, false).catch(() => {});
      window.setTimeout(() => {
        if (this.paused && this.song === s) void api.uwAudioPause(s.id, true).catch(() => {});
      }, 180);
      this.duckTo(false);
    } else {
      this.paused = false;
      void api.uwAudioPause(s.id, false).catch(() => {});
      void api.uwAudioFade(s.id, this.songVolume, 0.3, false).catch(() => {});
      this.duckTo(true);
    }
    this.onPreviewChange(this.current);
  }

  /** Apaga la canción que suene con fundido de salida y devuelve el colchón ambiente. */
  stopPreview(seconds = 1.1) {
    if (!this.current && !this.song) return;
    this.previewToken++;
    this.retire(seconds);
    this.current = null;
    this.paused = false;
    this.onPreviewChange(null);
    this.duckTo(false);
  }

  /** Cierra todo: lo que suena se apaga con fundido y se libera la salida de audio. */
  dispose(fadeSeconds = 0.7) {
    this.disposed = true;
    window.clearTimeout(this.padTimer);
    this.previewToken++;
    this.padToken++;
    this.natureToken++;
    this.unlisten?.();
    if (this.ready) {
      [this.song?.id, this.pad?.id, this.natureVoice?.id].forEach((id) => id !== undefined && void api.uwAudioFade(id, 0, fadeSeconds, true).catch(() => {}));
      window.setTimeout(() => void api.uwAudioClose().catch(() => {}), fadeSeconds * 1000 + 300);
    } else if (this.opening) {
      void this.opening.then(() => api.uwAudioClose().catch(() => {}));
    }
    this.song = null;
    this.pad = null;
    this.natureVoice = null;
    this.current = null;
    this.samples.clear();
  }
}
