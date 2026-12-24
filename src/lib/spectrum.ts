/** Magnitudes de la señal en bytes, como las de un `AnalyserNode` de fábrica (de -100 a -30 dB): ventana de Hann
 *  y FFT de base 2. Sonora no tiene un analizador del navegador: el sonido lo saca Rust y aquí llegan las muestras. */
export function byteSpectrum(samples: ArrayLike<number>, out: Uint8Array) {
  const n = out.length * 2;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const size = Math.min(n, samples.length);
  for (let i = 0; i < size; i++) re[i] = samples[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1)));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let len = 2; len <= n; len <<= 1) {
    const step = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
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
    const db = 20 * Math.log10(Math.hypot(re[i], im[i]) / (size / 4 || 1) + 1e-9);
    out[i] = Math.max(0, Math.min(255, Math.round(((db + 100) / 70) * 255)));
  }
}
