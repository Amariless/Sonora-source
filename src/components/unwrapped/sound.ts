import { convertFileSrc } from "@tauri-apps/api/core";
import type { TrackRow } from "../../lib/invoke";

// Sonido del Unwrapped. Todo lo que no es música del usuario se sintetiza acá
// (osciladores y ruido con Web Audio): clics y notas de las diapositivas, un
// colchón ambiente que cambia de acorde con cada color, y sonidos de ambiente
// según el resultado (grillos de noche, pájaros de mañana…). No hay archivos de
// audio ni licencias de por medio.
//
// Las canciones del usuario suenan con un <audio> aparte, no con el motor de la
// app: así no cuentan como reproducciones (no ensucian las estadísticas) ni
// tocan la cola. Siempre con fundido de entrada y de salida.

const MUTE_KEY = "sonora:unwrappedSound";

export interface Mood {
  /** Matiz (0-360) del que sale la nota raíz. */
  hue: number;
  /** Acorde menor (más oscuro) o mayor (más luminoso). */
  minor: boolean;
  /** 0-1: cuánto brilla el sonido (apertura del filtro). */
  bright: number;
  /** 0-1: cuántas notitas sueltas caen por encima del colchón. */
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

export interface PreviewOptions {
  /** Desde qué punto de la canción (0-1) arranca; por defecto un tramo "bueno", no el silencio del principio. */
  startFrac?: number;
  fadeIn?: number;
  volume?: number;
}

export class UwAudio {
  muted = readMuted();
  /** Aviso a la interfaz: qué canción suena ahora (o `null`). */
  onPreviewChange: (track: TrackRow | null, failed?: boolean) => void = () => {};

  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfxBus!: GainNode;
  private ambientBus!: GainNode;
  private reverb!: ConvolverNode;
  private reverbSend!: GainNode;
  private noise!: AudioBuffer;
  private pad: { osc: OscillatorNode[]; gain: GainNode }[] = [];
  private padFilter!: BiquadFilterNode;
  private padLfo!: OscillatorNode;
  private mood: Mood = { hue: 262, minor: true, bright: 0.4, density: 0.4 };
  private sparkleTimer = 0;
  private natureTimer = 0;
  private natureNodes: AudioNode[] = [];
  private disposed = false;

  private audio: HTMLAudioElement | null = null;
  private current: TrackRow | null = null;
  private fades = new Map<HTMLAudioElement, number>();
  private previewToken = 0;

  /** Crea el contexto de audio (hay que llamarlo desde un gesto del usuario: clic o tecla). */
  start() {
    if (this.ctx || this.disposed) {
      void this.ctx?.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
    } catch {
      return;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    this.master.connect(ctx.destination);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 0.9;
    this.sfxBus.connect(this.master);
    this.ambientBus = ctx.createGain();
    this.ambientBus.gain.value = 0;
    this.ambientBus.connect(this.master);

    // Reverberación: un impulso de ruido que se apaga solo.
    const len = Math.floor(ctx.sampleRate * 3.2);
    const imp = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = imp.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
    }
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = imp;
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.6;
    this.reverbSend.connect(this.reverb);
    this.reverb.connect(this.master);

    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = this.noise.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

    this.buildPad();
    this.applyMood(true);
    this.scheduleSparkle();
    // El colchón entra despacio.
    this.ambientBus.gain.setTargetAtTime(this.previewPlaying() ? 0.16 : 1, ctx.currentTime, 1.4);
  }

  get running() {
    return !!this.ctx && this.ctx.state === "running";
  }

  setMuted(m: boolean) {
    this.muted = m;
    try {
      localStorage.setItem(MUTE_KEY, m ? "off" : "on");
    } catch {
      /* sin almacenamiento: vale solo para esta vez */
    }
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.15);
    if (this.audio) {
      if (m) this.audio.pause();
      else {
        const el = this.audio;
        void el.play().then(() => this.fadeAudio(el, 0.85, 1)).catch(() => {});
      }
    }
  }

  // --- colchón ambiente ----------------------------------------------------
  private buildPad() {
    const ctx = this.ctx!;
    this.padFilter = ctx.createBiquadFilter();
    this.padFilter.type = "lowpass";
    this.padFilter.Q.value = 0.7;
    this.padFilter.frequency.value = 900;
    this.padFilter.connect(this.ambientBus);
    const wet = ctx.createGain();
    wet.gain.value = 0.9;
    this.padFilter.connect(wet);
    wet.connect(this.reverbSend);
    // El filtro "respira" despacio.
    this.padLfo = ctx.createOscillator();
    this.padLfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 260;
    this.padLfo.connect(lfoGain);
    lfoGain.connect(this.padFilter.frequency);
    this.padLfo.start();
    for (let v = 0; v < 5; v++) {
      const gain = ctx.createGain();
      gain.gain.value = v === 0 ? 0.075 : 0.042;
      gain.connect(this.padFilter);
      const osc: OscillatorNode[] = [];
      for (const [type, detune] of [
        ["triangle", -6],
        ["sawtooth", 7],
      ] as const) {
        const o = ctx.createOscillator();
        o.type = type;
        o.detune.value = detune;
        const g = ctx.createGain();
        g.gain.value = type === "sawtooth" ? 0.28 : 1;
        o.connect(g);
        g.connect(gain);
        o.start();
        osc.push(o);
      }
      this.pad.push({ osc, gain });
    }
  }

  private rootNote(): number {
    return 40 + Math.round(((((this.mood.hue % 360) + 360) % 360) / 360) * 11);
  }

  private applyMood(instant = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const root = this.rootNote();
    const chord = this.mood.minor ? [-12, 0, 7, 10, 14] : [-12, 0, 7, 11, 14];
    const octave = 12;
    this.pad.forEach((v, i) => {
      const f = midi(root + octave + chord[i]);
      v.osc.forEach((o) => (instant ? (o.frequency.value = f) : o.frequency.setTargetAtTime(f, t, 0.9)));
    });
    const cutoff = 420 + this.mood.bright * 1500;
    this.padFilter.frequency.setTargetAtTime(cutoff, t, 1.2);
  }

  /** Cambia el carácter del colchón (con un deslizamiento suave de un acorde al siguiente). */
  setMood(m: Partial<Mood>) {
    this.mood = { ...this.mood, ...m };
    this.applyMood();
  }

  private previewPlaying() {
    return !!this.audio && !this.audio.paused;
  }

  private duck(on: boolean) {
    if (!this.ctx) return;
    this.ambientBus.gain.setTargetAtTime(on ? 0.14 : 1, this.ctx.currentTime, on ? 0.5 : 1.6);
  }

  private scheduleSparkle() {
    window.clearTimeout(this.sparkleTimer);
    if (this.disposed) return;
    const wait = (1200 + Math.random() * 2600) / Math.max(0.25, this.mood.density + 0.35);
    this.sparkleTimer = window.setTimeout(() => {
      if (this.ctx && this.running && !this.muted && !this.previewPlaying()) {
        const scale = this.mood.minor ? MINOR_PENT : MAJOR_PENT;
        const deg = scale[Math.floor(Math.random() * scale.length)] + 12 * (2 + Math.floor(Math.random() * 2));
        this.pluck(midi(this.rootNote() + deg), 0.05 + Math.random() * 0.03, 2.4);
      }
      this.scheduleSparkle();
    }, wait);
  }

  // --- sonidos sueltos -----------------------------------------------------
  private pluck(freq: number, level: number, decay: number, when = 0, wet = 0.8) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + when;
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
    g.connect(this.sfxBus);
    const send = ctx.createGain();
    send.gain.value = wet;
    g.connect(send);
    send.connect(this.reverbSend);
    o.start(t);
    o2.start(t);
    o.stop(t + decay + 0.1);
    o2.stop(t + decay + 0.1);
  }

  private noiseBurst(dur: number, filter: BiquadFilterType, from: number, to: number, level: number, when = 0, q = 1) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + when;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.Q.value = q;
    f.frequency.setValueAtTime(from, t);
    f.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + dur * 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.sfxBus);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  /** Clic suave al pasar de diapositiva (un poco más agudo al avanzar, más grave al volver). */
  click(dir: 1 | -1 = 1) {
    if (!this.ctx) return;
    this.noiseBurst(0.05, "highpass", 3200, 5200, 0.06);
    this.pluck(dir === 1 ? 1180 : 840, 0.07, 0.16, 0, 0.1);
  }

  /** "Fuuush" que acompaña al barrido de color entre diapositivas. */
  whoosh(dir: 1 | -1 = 1) {
    if (!this.ctx) return;
    this.noiseBurst(0.55, "bandpass", dir === 1 ? 260 : 2400, dir === 1 ? 2400 : 260, 0.1, 0, 0.9);
  }

  /** Notita de marimba de la escala del color actual; `i` sube por la escala (una por cada fila que aparece). */
  note(i: number, level = 0.1) {
    if (!this.ctx) return;
    const scale = this.mood.minor ? MINOR_PENT : MAJOR_PENT;
    const deg = scale[i % scale.length] + 12 * (2 + Math.floor(i / scale.length));
    this.pluck(midi(this.rootNote() + deg), level, 0.9, 0, 0.45);
  }

  /** Clic mínimo para los contadores que suben. */
  tick(frac: number) {
    if (!this.ctx) return;
    this.pluck(900 + frac * 1500, 0.025, 0.07, 0, 0);
  }

  /** Acorde que se abre (para revelar algo importante). */
  swell(level = 0.07) {
    const ctx = this.ctx;
    if (!ctx) return;
    const root = this.rootNote() + 12;
    const chord = this.mood.minor ? [0, 7, 12, 15, 19] : [0, 7, 12, 16, 19];
    chord.forEach((d, i) => {
      const t = ctx.currentTime + i * 0.07;
      const o = ctx.createOscillator();
      o.type = "triangle";
      o.frequency.value = midi(root + d);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(level, t + 0.9);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 3.4);
      o.connect(g);
      g.connect(this.sfxBus);
      g.connect(this.reverbSend);
      o.start(t);
      o.stop(t + 3.5);
    });
  }

  /** Una lluvia de notitas agudas hacia arriba (resultado listo). */
  sparkle() {
    if (!this.ctx) return;
    const scale = this.mood.minor ? MINOR_PENT : MAJOR_PENT;
    for (let i = 0; i < 7; i++) {
      const deg = scale[i % scale.length] + 12 * (3 + Math.floor(i / scale.length));
      this.pluck(midi(this.rootNote() + deg), 0.06, 1.6, i * 0.07, 0.9);
    }
  }

  /** "Pop" de un elemento que se elige (un género, un álbum…). */
  pop() {
    if (!this.ctx) return;
    this.pluck(520, 0.09, 0.14, 0, 0.2);
    this.pluck(780, 0.06, 0.12, 0.05, 0.2);
  }

  // --- ambiente según el resultado ------------------------------------------
  /** Sonido de fondo que acompaña a la hora favorita del usuario (o `null` para apagarlo). */
  nature(kind: NatureKind | null) {
    window.clearInterval(this.natureTimer);
    this.natureTimer = 0;
    const ctx = this.ctx;
    this.natureNodes.forEach((n) => {
      try {
        (n as AudioScheduledSourceNode).stop?.();
      } catch {
        /* ya estaba detenido */
      }
      n.disconnect();
    });
    this.natureNodes = [];
    if (!ctx || !kind) return;

    const bed = (freq: number, q: number, level: number, lfo: number) => {
      // Ruido filtrado cuyo volumen sube y baja despacio: viento / brisa.
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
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
      g.connect(this.sfxBus);
      src.start();
      l.start();
      this.natureNodes.push(src, l, g, f, lg);
    };

    if (kind === "night") {
      bed(380, 0.5, 0.012, 0.09);
      // Grillos: grupitos de tres pulsos muy agudos.
      this.natureTimer = window.setInterval(() => {
        if (!this.running || this.muted) return;
        const f = 4100 + Math.random() * 500;
        for (let i = 0; i < 3; i++) this.pluck(f, 0.016, 0.07, i * 0.085, 0);
      }, 520);
    } else if (kind === "morning") {
      bed(1400, 0.4, 0.006, 0.12);
      this.natureTimer = window.setInterval(() => {
        if (!this.running || this.muted || Math.random() < 0.35) return;
        const base = 2300 + Math.random() * 1400;
        const notes = 2 + Math.floor(Math.random() * 3);
        for (let i = 0; i < notes; i++) {
          const t = ctx.currentTime + i * 0.11;
          const o = ctx.createOscillator();
          o.type = "sine";
          o.frequency.setValueAtTime(base, t);
          o.frequency.exponentialRampToValueAtTime(base * (i % 2 ? 0.7 : 1.35), t + 0.09);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.03, t + 0.015);
          g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
          o.connect(g);
          g.connect(this.sfxBus);
          g.connect(this.reverbSend);
          o.start(t);
          o.stop(t + 0.12);
        }
      }, 700);
    } else if (kind === "afternoon") {
      bed(700, 0.5, 0.02, 0.1);
      bed(1900, 0.8, 0.008, 0.17);
    } else {
      bed(520, 0.6, 0.012, 0.08);
      // Campanillas de viento.
      this.natureTimer = window.setInterval(() => {
        if (!this.running || this.muted || Math.random() < 0.3) return;
        const deg = MAJOR_PENT[Math.floor(Math.random() * 5)] + 12 * (3 + Math.floor(Math.random() * 2));
        this.pluck(midi(60 + deg), 0.04, 3.2, 0, 1);
      }, 900);
    }
  }

  // --- canciones del usuario -------------------------------------------------
  currentPreview(): TrackRow | null {
    return this.current;
  }

  private fadeAudio(el: HTMLAudioElement, to: number, seconds: number, then?: () => void) {
    const old = this.fades.get(el);
    if (old) window.clearInterval(old);
    const from = el.volume;
    const t0 = performance.now();
    const ms = Math.max(1, seconds * 1000);
    const id = window.setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      // Curva suave para que el fundido no se note a escalones.
      const e = k * k * (3 - 2 * k);
      try {
        el.volume = Math.max(0, Math.min(1, from + (to - from) * e));
      } catch {
        /* el elemento ya no existe */
      }
      if (k >= 1) {
        window.clearInterval(id);
        this.fades.delete(el);
        then?.();
      }
    }, 40);
    this.fades.set(el, id);
  }

  /** Pone a sonar un tramo de la canción con fundido de entrada; la que sonaba antes se apaga con fundido de salida. */
  /**
   * El archivo se lee entero y se reproduce desde memoria: WebKitGTK no puede reproducir un <audio>
   * apuntado directo al protocolo `asset://` (error de formato), pero sí un blob.
   */
  private blobs = new Map<number, string>();
  private async blobUrl(track: TrackRow): Promise<string> {
    const have = this.blobs.get(track.id);
    if (have) return have;
    const res = await fetch(convertFileSrc(track.path));
    if (!res.ok) throw new Error(`audio ${res.status}`);
    const url = URL.createObjectURL(await res.blob());
    this.blobs.set(track.id, url);
    // Se guardan pocas: las más viejas se sueltan.
    while (this.blobs.size > 4) {
      const [oldId, oldUrl] = this.blobs.entries().next().value as [number, string];
      this.blobs.delete(oldId);
      URL.revokeObjectURL(oldUrl);
    }
    return url;
  }

  playPreview(track: TrackRow, opts: PreviewOptions = {}) {
    if (this.disposed) return;
    if (this.current?.id === track.id && this.audio) return;
    const token = ++this.previewToken;
    this.retire(this.audio, 1.1);
    const el = new Audio();
    el.preload = "auto";
    el.volume = 0;
    this.audio = el;
    this.current = track;
    this.onPreviewChange(track);
    this.duck(true);
    const target = opts.volume ?? 0.85;
    const fail = () => {
      if (token !== this.previewToken) return;
      this.current = null;
      this.audio = null;
      this.duck(false);
      this.onPreviewChange(null, true);
    };
    // Empieza en un tramo "bueno" (no en el silencio del principio) y entra con fundido.
    const seek = () => {
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : track.duration_secs;
      const frac = opts.startFrac ?? 0.3;
      try {
        el.currentTime = Math.max(0, Math.min(dur * frac, dur - 30));
      } catch {
        /* sin posición: arranca del principio */
      }
    };
    el.addEventListener("loadedmetadata", seek, { once: true });
    el.addEventListener("error", fail, { once: true });
    el.addEventListener("ended", () => {
      if (token !== this.previewToken) return;
      this.current = null;
      this.audio = null;
      this.duck(false);
      this.onPreviewChange(null);
    });
    // Cerca del final se apaga sola con fundido.
    el.addEventListener("timeupdate", () => {
      if (token !== this.previewToken || !Number.isFinite(el.duration)) return;
      if (el.duration - el.currentTime < 2.2 && !this.fades.has(el) && el.volume > 0.05) this.fadeAudio(el, 0, 2);
    });
    this.blobUrl(track)
      .then((url) => {
        if (token !== this.previewToken) return;
        el.src = url;
        if (this.muted) return;
        return el.play().then(() => {
          if (token === this.previewToken) this.fadeAudio(el, target, opts.fadeIn ?? 1.6);
        });
      })
      .catch(() => fail());
  }

  private retire(el: HTMLAudioElement | null, seconds: number) {
    if (!el) return;
    this.fadeAudio(el, 0, seconds, () => {
      el.pause();
      el.removeAttribute("src");
      el.load();
    });
  }

  /** Apaga la canción que suene con fundido de salida y devuelve el colchón ambiente. */
  stopPreview(seconds = 1.1) {
    if (!this.audio) return;
    this.previewToken++;
    this.retire(this.audio, seconds);
    this.audio = null;
    this.current = null;
    this.onPreviewChange(null);
    this.duck(false);
  }

  /** Cierra todo: lo que suena se apaga con fundido y se libera el contexto de audio. */
  dispose(fadeSeconds = 0.7) {
    this.disposed = true;
    window.clearTimeout(this.sparkleTimer);
    this.nature(null);
    this.previewToken++;
    this.retire(this.audio, fadeSeconds);
    this.audio = null;
    this.current = null;
    window.setTimeout(() => {
      this.blobs.forEach((u) => URL.revokeObjectURL(u));
      this.blobs.clear();
    }, fadeSeconds * 1000 + 500);
    const ctx = this.ctx;
    if (ctx) {
      this.master.gain.setTargetAtTime(0, ctx.currentTime, fadeSeconds / 3);
      window.setTimeout(() => {
        try {
          this.padLfo.stop();
          this.pad.forEach((v) => v.osc.forEach((o) => o.stop()));
        } catch {
          /* ya detenidos */
        }
        void ctx.close().catch(() => {});
      }, fadeSeconds * 1000 + 200);
    }
    this.ctx = null;
  }
}
