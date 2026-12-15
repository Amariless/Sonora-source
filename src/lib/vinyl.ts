// El disco de vinilo del modo portada. Los surcos se dibujan una sola vez en un lienzo (con gradientes CSS tan
// finos aparecen ondas); los brillos quietos y el brazo van aparte, en CSS y SVG.

const SIZE = 1400;

/** Brazo: ángulo de reposo (fuera del disco) y de principio y fin de la canción. */
export const ARM_REST = -11;
export const ARM_START = 4;
export const ARM_END = 27.5;

export const TONEARM_SVG = `
<svg class="cinema__tonearm" viewBox="-14 -14 128 128" aria-hidden="true">
  <defs>
    <linearGradient id="arm-metal" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#6d7076"/><stop offset="0.45" stop-color="#eef0f3"/><stop offset="1" stop-color="#7b7f86"/>
    </linearGradient>
    <radialGradient id="arm-base" cx="0.38" cy="0.32" r="0.75">
      <stop offset="0" stop-color="#5a5d63"/><stop offset="0.6" stop-color="#26272b"/><stop offset="1" stop-color="#0e0f11"/>
    </radialGradient>
  </defs>
  <circle cx="96" cy="10" r="7.4" fill="url(#arm-base)" stroke="rgba(255,255,255,.14)" stroke-width="0.3"/>
  <g class="cinema__tonearm-arm">
    <rect x="93.4" y="-2.4" width="5.2" height="7.6" rx="1.2" fill="url(#arm-base)" stroke="rgba(255,255,255,.16)" stroke-width="0.3"/>
    <rect x="95.3" y="3" width="1.4" height="62" rx="0.7" fill="url(#arm-metal)"/>
    <g transform="rotate(24 96 64)">
      <rect x="93.7" y="62.6" width="4.6" height="9.6" rx="0.9" fill="#17181b" stroke="rgba(255,255,255,.22)" stroke-width="0.3"/>
      <rect x="94.6" y="70.4" width="2.8" height="1.8" fill="#c9ccd2"/>
      <path d="M98.3 64.5h2.2" stroke="url(#arm-metal)" stroke-width="0.7" stroke-linecap="round"/>
    </g>
    <circle cx="96" cy="10" r="3" fill="url(#arm-metal)"/>
    <circle cx="96" cy="10" r="1.1" fill="#2a2b2f"/>
  </g>
</svg>`;

export function drawVinyl(canvas: HTMLCanvasElement) {
  if (canvas.width === SIZE) return;
  canvas.width = canvas.height = SIZE;
  const g = canvas.getContext("2d")!;
  const c = SIZE / 2;
  // Radios en proporción al disco: etiqueta 0,38; los surcos van de 0,44 a 0,96.
  const ring = (r: number, width: number, style: string) => {
    g.beginPath();
    g.arc(c, c, r * c, 0, Math.PI * 2);
    g.lineWidth = width;
    g.strokeStyle = style;
    g.stroke();
  };
  g.beginPath();
  g.arc(c, c, c, 0, Math.PI * 2);
  g.fillStyle = "#0a0a0c";
  g.fill();

  // Una semilla fija: el disco es siempre el mismo y no «cambia» al volver a abrirlo.
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  // Surcos: cada vuelta con su propio brillo, que es lo que da la textura.
  for (let px = 0.44 * c; px < 0.962 * c; px += 2.6) {
    const light = rand();
    ring(px / c, 1.2, `rgba(255,255,255,${0.025 + light * light * 0.085})`);
  }
  // Separaciones entre canciones: bandas lisas y algo más oscuras con un filo claro.
  for (const r of [0.575, 0.69, 0.815]) {
    ring(r, 9, "#0a0a0c");
    ring(r - 0.005, 1, "rgba(255,255,255,0.12)");
  }
  // Zona de salida (lisa, con dos surcos sueltos) y el borde del disco, levantado.
  ring(0.415, 0.05 * c, "#0d0d10");
  ring(0.425, 1.2, "rgba(255,255,255,0.14)");
  ring(0.4, 1.2, "rgba(255,255,255,0.08)");
  ring(0.979, 0.03 * c, "#141418");
  ring(0.995, 3, "rgba(255,255,255,0.22)");
  ring(0.966, 1.5, "rgba(255,255,255,0.1)");
  // La orilla de la etiqueta de papel.
  ring(0.386, 5, "#050506");
}
