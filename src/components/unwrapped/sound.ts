import { api, type TrackRow } from "../../lib/invoke";

// Sonido del Unwrapped. Todo lo que no es música del usuario se sintetiza acá
// (osciladores y ruido con Web Audio): clics y notas de las diapositivas, un
// colchón ambiente que cambia de acorde con cada color, y sonidos de ambiente
// según el resultado (grillos de noche, pájaros de mañana…). No hay archivos de
// audio ni licencias de por medio.
//
// Las canciones del usuario no pasan por el motor de la app (no cuentan como
// reproducciones ni tocan la cola): Rust decodifica un tramo (`uw_preview_clip`)
// y se reproduce aquí mismo con Web Audio, con fundidos de entrada y de salida
// hechos por el hilo de audio (sin cortes aunque la pantalla esté ocupada).

const MUTE_KEY = "sonora:unwrappedSound";
const VOLUME_KEY = "sonora:unwrappedVolume";
/** Volumen de las canciones por defecto: más bajo que el del reproductor. */
const DEFAULT_SONG_VOLUME = 0.5;
/** Cuánto dura el tramo que se pide de cada canción. */
const CLIP_SECONDS = 100;

const fadeCurve = (up: boolean) => {
  const n = 96;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1);
    c[i] = Math.sin(((up ? x : 1 - x) * Math.PI) / 2);
  }
  return c;
};
const FADE_UP = fadeCurve(true);
const FADE_DOWN = fadeCurve(false);

function readVolume(): number {
  try {
    const v = parseFloat(localStorage.getItem(VOLUME_KEY) ?? "");
    if (Number.isFinite(v)) return Math.max(0, Math.min(1, v));
  } catch {
    /* sin almacenamiento */
  }
  return DEFAULT_SONG_VOLUME;
}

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

  private songBus!: GainNode;
  private analyser!: AnalyserNode;
  private current: TrackRow | null = null;
  private song: { src: AudioBufferSourceNode; stop: GainNode; buf: AudioBuffer; startedAt: number; offset: number } | null = null;
  private clips = new Map<string, AudioBuffer>();
  private previewToken = 0;
  /** Volumen de las canciones (0-1), lo elige el usuario. */
  songVolume = readVolume();
  /** La canción está en pausa (la eligió el usuario). */
  paused = false;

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
    // Medidor de nivel (solo para comprobar volúmenes; no cambia el sonido).
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.master.connect(this.analyser);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = 2.4;
    this.sfxBus.connect(this.master);
    this.songBus = ctx.createGain();
    this.songBus.gain.value = this.songVolume;
    this.songBus.connect(this.master);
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

  /** Nivel actual de la salida en dBFS (RMS), para comprobar que suena y a qué volumen. */
  level(): number {
    if (!this.ctx) return -Infinity;
    const buf = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    return 20 * Math.log10(Math.sqrt(sum / buf.length) || 1e-9);
  }

  setMuted(m: boolean) {
    this.muted = m;
    try {
      localStorage.setItem(MUTE_KEY, m ? "off" : "on");
    } catch {
      /* sin almacenamiento: vale solo para esta vez */
    }
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.15);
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
      gain.gain.value = v === 0 ? 0.13 : 0.075;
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
    return !!this.song && !this.paused;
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

  setSongVolume(v: number) {
    this.songVolume = Math.max(0, Math.min(1, v));
    try {
      localStorage.setItem(VOLUME_KEY, String(this.songVolume));
    } catch {
      /* sin almacenamiento: vale solo para esta vez */
    }
    if (this.ctx) this.songBus.gain.setTargetAtTime(this.songVolume, this.ctx.currentTime, 0.05);
  }

  /** Arranca el tramo `buf` desde `offset` segundos, con entrada suave y un fundido de salida antes del final. */
  private launch(buf: AudioBuffer, offset: number, fadeIn: number, token: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const env = ctx.createGain();
    const stop = ctx.createGain();
    const t = ctx.currentTime + 0.03;
    const remain = buf.duration - offset;
    const fin = Math.min(fadeIn, Math.max(0.1, remain / 2));
    env.gain.setValueAtTime(0, t);
    env.gain.setValueCurveAtTime(FADE_UP, t, fin);
    // Cerca del final del tramo se apaga solo.
    const fout = Math.min(2.6, remain / 2);
    if (remain > fin + fout + 0.2) {
      env.gain.setValueAtTime(1, t + remain - fout);
      env.gain.setValueCurveAtTime(FADE_DOWN, t + remain - fout, fout);
    }
    src.connect(env);
    env.connect(stop);
    stop.connect(this.songBus);
    src.start(t, offset);
    src.onended = () => {
      if (token !== this.previewToken || this.song?.src !== src) return;
      this.song = null;
      this.current = null;
      this.paused = false;
      this.duck(false);
      this.onPreviewChange(null);
    };
    this.song = { src, stop, buf, startedAt: t, offset };
  }

  /** Apaga la canción actual con fundido de salida (y la suelta). */
  private release(seconds: number) {
    const old = this.song;
    this.song = null;
    if (!old || !this.ctx) return;
    old.src.onended = null;
    const t = this.ctx.currentTime;
    old.stop.gain.setValueAtTime(1, t);
    old.stop.gain.linearRampToValueAtTime(0, t + seconds);
    try {
      old.src.stop(t + seconds + 0.05);
    } catch {
      /* ya había terminado */
    }
    window.setTimeout(() => {
      old.src.disconnect();
      old.stop.disconnect();
    }, seconds * 1000 + 300);
  }

  /** Tramo decodificado de una canción (guarda los últimos para que volver a tocarla sea inmediato). */
  private async clipFor(track: TrackRow, start: number, length: number): Promise<AudioBuffer> {
    const key = `${track.id}:${Math.round(start)}`;
    const have = this.clips.get(key);
    if (have) return have;
    const bytes = await api.uwPreviewClip(track.path, start, length);
    const buf = await this.ctx!.decodeAudioData(bytes);
    this.clips.set(key, buf);
    while (this.clips.size > 3) this.clips.delete(this.clips.keys().next().value as string);
    return buf;
  }

  /** Pone a sonar un tramo de la canción con fundido de entrada; la que sonaba antes se apaga con fundido de salida. */
  playPreview(track: TrackRow, opts: PreviewOptions = {}) {
    if (this.disposed || !this.ctx) return;
    if (this.current?.id === track.id && this.song) return;
    const token = ++this.previewToken;
    this.release(1.1);
    this.current = track;
    this.paused = false;
    this.onPreviewChange(track);
    this.duck(true);
    const dur = track.duration_secs > 0 ? track.duration_secs : 200;
    const length = Math.min(CLIP_SECONDS, dur);
    // Empieza en un tramo "bueno" (no en el silencio del principio).
    const start = Math.max(0, Math.min(dur * (opts.startFrac ?? 0.3), dur - length));
    this.clipFor(track, start, length)
      .then((buf) => {
        if (token !== this.previewToken || this.disposed) return;
        this.launch(buf, 0, opts.fadeIn ?? 1.6, token);
      })
      .catch((e) => {
        console.warn("Sonora: no se pudo preparar la canción del Unwrapped:", e);
        if (token !== this.previewToken) return;
        this.current = null;
        this.duck(false);
        this.onPreviewChange(null, true);
      });
  }

  /** Pausa o reanuda la canción que suena (botón de "Sonando"). */
  togglePause() {
    const ctx = this.ctx;
    if (!ctx || !this.current) return;
    if (!this.paused && this.song) {
      const cur = this.song;
      this.pausedAt = Math.max(0, Math.min(cur.buf.duration, cur.offset + ctx.currentTime - cur.startedAt));
      this.pausedBuf = cur.buf;
      this.previewToken++;
      this.release(0.18);
      this.paused = true;
      this.duck(false);
    } else if (this.paused && this.pausedBuf) {
      this.paused = false;
      this.duck(true);
      this.launch(this.pausedBuf, Math.min(this.pausedAt, this.pausedBuf.duration - 0.5), 0.4, ++this.previewToken);
    }
    this.onPreviewChange(this.current);
  }
  private pausedAt = 0;
  private pausedBuf: AudioBuffer | null = null;

  /** Apaga la canción que suene con fundido de salida y devuelve el colchón ambiente. */
  stopPreview(seconds = 1.1) {
    if (!this.current && !this.song) return;
    this.previewToken++;
    this.release(seconds);
    this.current = null;
    this.paused = false;
    this.onPreviewChange(null);
    this.duck(false);
  }

  /** Cierra todo: lo que suena se apaga con fundido y se libera el contexto de audio. */
  dispose(fadeSeconds = 0.7) {
    this.disposed = true;
    window.clearTimeout(this.sparkleTimer);
    this.nature(null);
    this.previewToken++;
    this.release(fadeSeconds);
    this.current = null;
    this.clips.clear();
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
