// El trozo de onda que suena, pedido al motor como mucho 30 veces por segundo y solo cuando alguien lo dibuja.
import { api } from "../../lib/invoke";

const EVERY_MS = 33;

export function createSampler() {
  let last = new Float32Array();
  let asked = 0;
  let waiting = false;
  return {
    read(): Float32Array {
      const now = performance.now();
      if (!waiting && now - asked >= EVERY_MS) {
        asked = now;
        waiting = true;
        void api
          .getVisualizerSamples()
          .then((samples) => (last = samples))
          .catch(() => {})
          .finally(() => (waiting = false));
      }
      return last;
    },
  };
}
