// Sustituye al reproductor de audio de webamp-modern: aquí no suena nada. El sonido, la cola y el ecualizador son
// los de Sonora; la skin solo los muestra y manda órdenes a través de `window.parent.__sonoraWal` (ver
// `components/wal-player.ts`). Conserva los nombres de métodos que usa el resto del motor.
import { Emitter } from "../utils";

export const AUDIO_PAUSED = "paused";
export const AUDIO_STOPPED = "stopped";
export const AUDIO_PLAYING = "playing";

export type Track = {
  id?: number;
  filename: string;
  file?: File;
  metadata?: { artist?: string; title?: string };
  title?: string;
  rating?: number;
  duration?: number | null;
};

export const sonora = () => (window.parent as any).__sonoraWal;

const FFT = 1024;
const EQ_KINDS = ["preamp", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];

/** Magnitudes en dB de la señal (ventana de Hann + FFT de base 2), en bytes como las de `AnalyserNode`. */
function spectrum(samples: ArrayLike<number>, out: Uint8Array) {
  const re = new Float32Array(FFT);
  const im = new Float32Array(FFT);
  for (let i = 0; i < FFT; i++) re[i] = (samples[i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT - 1)));
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let len = 2; len <= FFT; len <<= 1) {
    const step = (-2 * Math.PI) / len;
    for (let i = 0; i < FFT; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(step * k);
        const s = Math.sin(step * k);
        const a = i + k;
        const b = a + len / 2;
        const x = re[b] * c - im[b] * s;
        const y = re[b] * s + im[b] * c;
        re[b] = re[a] - x;
        im[b] = im[a] - y;
        re[a] += x;
        im[a] += y;
      }
    }
  }
  for (let i = 0; i < out.length; i++) {
    const db = 20 * Math.log10(Math.hypot(re[i], im[i]) / (FFT / 4) + 1e-9);
    // Mismo margen que trae de fábrica un AnalyserNode: de -100 a -30 dB.
    out[i] = Math.max(0, Math.min(255, Math.round(((db + 100) / 70) * 255)));
  }
}

const analyser = {
  fftSize: FFT,
  frequencyBinCount: FFT / 2,
  smoothingTimeConstant: 0,
  _samples(): ArrayLike<number> {
    return sonora()?.state() === AUDIO_PLAYING ? sonora().samples() : [];
  },
  getFloatTimeDomainData(out: Float32Array) {
    const s = this._samples();
    for (let i = 0; i < out.length; i++) out[i] = s[i] ?? 0;
  },
  getByteTimeDomainData(out: Uint8Array) {
    const s = this._samples();
    for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, Math.round(128 + (s[i] ?? 0) * 128)));
  },
  getByteFrequencyData(out: Uint8Array) {
    const s = this._samples();
    if (!s.length) out.fill(0);
    else spectrum(s, out);
  },
};

export class AudioPlayer {
  _eventListener = new Emitter();
  _eqEmitter = new Emitter();
  _timeRemaining = false;
  _trackInfo: {} = null;
  _albumArtUrl: string = null;
  _last: Record<string, unknown> = {};

  on(event: string, callback: Function): Function {
    return this._eventListener.on(event, callback);
  }
  trigger(event: string, ...args: any[]) {
    this._eventListener.trigger(event, ...args);
  }
  off(event: string, callback: Function) {
    this._eventListener.off(event, callback);
  }

  /** Lo llama la página cuando Sonora cambia: avisa a la skin solo de lo que de verdad cambió. */
  sync() {
    const host = sonora();
    if (!host) return;
    const changed = (key: string, value: unknown) => {
      if (this._last[key] === value) return false;
      this._last[key] = value;
      return true;
    };
    if (changed("state", host.state())) {
      this.trigger(this.getState() === AUDIO_PLAYING ? "play" : this.getState() === AUDIO_PAUSED ? "pause" : "stop");
      this.trigger("statchanged");
    }
    const time = host.time();
    const before = this._last.time as number;
    if (changed("time", time)) {
      if (before !== undefined && Math.abs(time - before) > 1.5) this.trigger("seeked");
      this.trigger("timeupdate");
    }
    if (changed("volume", host.volume())) this.trigger("volumechanged");
    if (changed("balance", host.balance())) this.trigger("balancechange");
    for (const kind of EQ_KINDS) if (changed("eq" + kind, host.eq(kind))) this._eqEmitter.trigger(kind);
  }

  getAnalyser() {
    return analyser;
  }
  get _vuMeter(): number {
    const s = analyser._samples();
    let sum = 0;
    for (let i = 0; i < s.length; i++) sum += s[i] * s[i];
    return s.length ? Math.sqrt(sum / s.length) : 0;
  }
  get _isStop(): boolean {
    return this.getState() === AUDIO_STOPPED;
  }

  getState(): string {
    return sonora()?.state() ?? AUDIO_STOPPED;
  }
  play() {
    sonora()?.play();
    this.sync();
  }
  pause() {
    sonora()?.pause();
    this.sync();
  }
  stop() {
    sonora()?.stop();
    this.sync();
  }
  seekTo(secs: number) {
    sonora()?.seek(secs);
    this.trigger("seeked");
  }
  seekToPercent(percent: number) {
    this.seekTo(this.getLength() * percent);
  }
  toggleRemainingTime() {
    this._timeRemaining = !this._timeRemaining;
  }
  getCurrentTime(): number {
    const time = sonora()?.time() ?? 0;
    return this._timeRemaining ? time - this.getLength() : time;
  }
  getCurrentTimePercent(): number {
    return (sonora()?.time() ?? 0) / (this.getLength() || 1);
  }
  getLength(): number {
    return sonora()?.length() ?? 0;
  }

  getVolume(): number {
    return sonora()?.volume() ?? 1;
  }
  setVolume(volume: number) {
    sonora()?.setVolume(volume);
    this.sync();
  }
  getBalance(): number {
    return sonora()?.balance() ?? 0;
  }
  setBalance(balance: number) {
    sonora()?.setBalance(balance);
    this.sync();
  }

  setEqEnabled(enable: boolean) {
    sonora()?.setEqEnabled(enable);
  }
  getEqEnabled(): boolean {
    return sonora()?.eqEnabled() ?? false;
  }
  getEq(kind: string): number {
    return sonora()?.eq(kind) ?? 0.5;
  }
  setEq(kind: string, value: number) {
    sonora()?.setEq(kind, value);
    this.sync();
  }
  onEqChange(kind: string, cb: () => void): Function {
    return this._eqEmitter.on(kind, cb);
  }
  onCurrentTimeChange(cb: () => void): Function {
    return this.on("timeupdate", cb);
  }
  onSeek(cb: () => void): Function {
    return this.on("seeked", cb);
  }
  onVolumeChanged(cb: Function): Function {
    return this.on("volumechanged", cb);
  }
  onBalanceChanged(cb: () => void): Function {
    return this.on("balancechange", cb);
  }
}

const AUDIO_PLAYER = new AudioPlayer();

export default AUDIO_PLAYER;
