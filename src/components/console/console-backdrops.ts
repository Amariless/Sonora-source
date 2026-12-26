// Los fondos en movimiento de los temas de consola que no imitan un ordenador.

const smooth = (from: number, to: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** Altura (0 a 1 de la pantalla) de un hilo de la cinta: `strand` va de 0 (arriba) a 1 (abajo). */
function silkY(x: number, strand: number, time: number): number {
  const twist = Math.sin(x * 3.1 - time * 0.21 + 1.3);
  const spread = 0.01 + 0.042 * twist * twist;
  return 0.8 + 0.036 * Math.sin(x * 4.2 + time * 0.33) + 0.018 * Math.sin(x * 9.1 - time * 0.19) + (strand - 0.5) * 2 * spread + 0.012 * Math.sin(x * 7 + strand * 2.6 + time * 0.4);
}

const STRANDS = 17;
const STEPS = 80;

export function drawRibbon(ctx: CanvasRenderingContext2D, w: number, h: number, time: number) {
  const sky = ctx.createLinearGradient(0, 0, w * 0.35, h);
  sky.addColorStop(0, "#020716");
  sky.addColorStop(0.6, "#071a44");
  sky.addColorStop(1, "#0d3274");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  // Un resplandor tenue bajo la cinta: la asienta sin aclarar la lista.
  const glow = ctx.createLinearGradient(0, h * 0.62, 0, h * 0.98);
  glow.addColorStop(0, "rgba(70,140,255,0)");
  glow.addColorStop(0.5, "rgba(70,140,255,0.13)");
  glow.addColorStop(1, "rgba(70,140,255,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, h * 0.62, w, h * 0.36);

  // Los hilos se apagan en los dos bordes.
  const ink = ctx.createLinearGradient(0, 0, w, 0);
  ink.addColorStop(0, "rgba(150,200,255,0)");
  ink.addColorStop(0.18, "rgba(150,200,255,1)");
  ink.addColorStop(0.55, "rgba(230,244,255,1)");
  ink.addColorStop(0.85, "rgba(150,200,255,1)");
  ink.addColorStop(1, "rgba(150,200,255,0)");

  const line = (strand: number, from = 0) => {
    for (let i = 0; i <= STEPS; i++) {
      const x = (from ? STEPS - i : i) / STEPS;
      if (i || from) ctx.lineTo(x * w, silkY(x, strand, time) * h);
      else ctx.moveTo(x * w, silkY(x, strand, time) * h);
    }
  };

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  // El velo entre los dos hilos de fuera.
  ctx.globalAlpha = 0.07;
  ctx.beginPath();
  line(0);
  line(1, 1);
  ctx.fill();
  for (let i = 0; i < STRANDS; i++) {
    const strand = i / (STRANDS - 1);
    const edge = i === 0 || i === STRANDS - 1;
    ctx.globalAlpha = edge ? 0.55 : 0.1 + 0.12 * Math.abs(strand - 0.5);
    ctx.lineWidth = edge ? 1.1 : 0.7;
    ctx.beginPath();
    line(strand);
    ctx.stroke();
  }
  // Unos pocos destellos que viajan por la cinta.
  ctx.fillStyle = "#ffffff";
  for (let i = 0; i < 7; i++) {
    const x = (i * 0.6180339 + time * (0.012 + (i % 3) * 0.004)) % 1;
    const pulse = Math.max(0, Math.sin(time * 0.9 + i * 2.2));
    ctx.globalAlpha = 0.85 * pulse * Math.sin(Math.PI * x);
    ctx.beginPath();
    ctx.arc(x * w, silkY(x, i % 2, time) * h, 1.3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** Una esfera de energía verde con anillos girando: dibujo propio. */
export function drawCore(ctx: CanvasRenderingContext2D, w: number, h: number, time: number) {
  ctx.fillStyle = "#010601";
  ctx.fillRect(0, 0, w, h);
  const cx = w * 0.74;
  const cy = h * 0.6;
  const r = Math.min(w, h) * 0.24;
  const breath = 1 + 0.03 * Math.sin(time * 1.4);

  const halo = ctx.createRadialGradient(cx, cy, r * 0.5, cx, cy, r * 3.2);
  halo.addColorStop(0, "rgba(90, 230, 40, 0.34)");
  halo.addColorStop(0.4, "rgba(40, 140, 20, 0.14)");
  halo.addColorStop(1, "rgba(0, 40, 0, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  // Las líneas de fuga que salen de la esfera.
  ctx.lineWidth = 1;
  for (let i = 0; i < 22; i++) {
    const angle = i * 2.39996 + time * 0.03;
    const from = r * (1.25 + 0.2 * Math.sin(i));
    const to = from + r * (0.7 + ((i * 7) % 5) * 0.35);
    ctx.strokeStyle = `rgba(150, 255, 90, ${0.05 + 0.08 * Math.max(0, Math.sin(time * 0.8 + i))})`;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(angle) * from, cy + Math.sin(angle) * from);
    ctx.lineTo(cx + Math.cos(angle) * to, cy + Math.sin(angle) * to);
    ctx.stroke();
  }

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r * breath, 0, Math.PI * 2);
  const ball = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.35, r * 0.05, cx, cy, r);
  ball.addColorStop(0, "#eaffc8");
  ball.addColorStop(0.18, "#8ee63a");
  ball.addColorStop(0.55, "#2f8f12");
  ball.addColorStop(1, "#04200a");
  ctx.fillStyle = ball;
  ctx.fill();
  ctx.clip();
  // Remolinos por dentro.
  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < 5; i++) {
    ctx.strokeStyle = `rgba(170, 255, 80, ${0.08 + i * 0.02})`;
    ctx.lineWidth = r * (0.16 - i * 0.022);
    ctx.beginPath();
    ctx.ellipse(cx + Math.sin(time * 0.5 + i) * r * 0.18, cy + Math.cos(time * 0.37 + i * 2) * r * 0.18, r * (0.85 - i * 0.12), r * (0.3 + i * 0.07), time * (0.22 + i * 0.07) * (i % 2 ? -1 : 1) + i, 0, Math.PI * 1.45);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.lineWidth = 1.5;
  for (const [tilt, flat, size, speed] of [[-0.45, 0.3, 1.38, 0.12], [0.55, 0.5, 1.55, -0.09], [1.5, 0.2, 1.72, 0.06]]) {
    ctx.strokeStyle = "rgba(190, 255, 110, 0.28)";
    ctx.beginPath();
    ctx.ellipse(cx, cy, r * size, r * size * flat, tilt + time * speed * 0.3, 0, Math.PI * 2);
    ctx.stroke();
    // Una chispa recorriendo cada órbita.
    const at = time * speed * 6;
    const rot = tilt + time * speed * 0.3;
    const ex = Math.cos(at) * r * size;
    const ey = Math.sin(at) * r * size * flat;
    ctx.fillStyle = "#eaffc8";
    ctx.beginPath();
    ctx.arc(cx + ex * Math.cos(rot) - ey * Math.sin(rot), cy + ex * Math.sin(rot) + ey * Math.cos(rot), 2.2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // La lista pasa por encima: se rebaja el brillo para que se lea.
  ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
  ctx.fillRect(0, 0, w, h);

  // Penumbra a la izquierda, donde va la lista.
  const shade = ctx.createLinearGradient(0, 0, w, 0);
  shade.addColorStop(0, "rgba(0, 0, 0, 0.45)");
  shade.addColorStop(0.65, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, w, h);
}

/** El fondo de «Orbe ácido»: gotas de metal líquido que se juntan y se separan, con curvas de nivel como un
 *  mapa. Dibujo propio; se calcula muy pequeño y se amplía. */
let acid: HTMLCanvasElement | null = null;
let pixels: ImageData | null = null;

export function drawAcid(ctx: CanvasRenderingContext2D, w: number, h: number, time: number) {
  const lw = Math.max(1, Math.round(w / 3));
  const lh = Math.max(1, Math.round(h / 3));
  acid ??= document.createElement("canvas");
  if (acid.width !== lw || acid.height !== lh) [acid.width, acid.height] = [lw, lh];
  const g = acid.getContext("2d")!;
  if (!pixels || pixels.width !== lw || pixels.height !== lh) pixels = g.createImageData(lw, lh);
  // Cada gota: dónde anda y cuánto pesa. La grande, abajo a la derecha; las otras la rodean y se desprenden.
  const drops = [[0.77, 0.66, 0.15], ...Array.from({ length: 5 }, (_, i) => {
    const a = time * (0.16 + i * 0.045) * (i % 2 ? -1 : 1) + i * 1.9;
    const far = 0.2 + 0.11 * Math.sin(time * 0.23 + i * 2.1);
    return [0.74 + Math.cos(a) * far * 0.9, 0.62 + Math.sin(a * 1.3) * far * 1.2, 0.045 + 0.011 * i];
  })];
  const aspect = lw / lh;
  const data = pixels.data;
  for (let y = 0, at = 0; y < lh; y++)
    for (let x = 0; x < lw; x++, at += 4) {
      let field = 0;
      for (const [dx, dy, r] of drops) {
        const px = (x / lw - dx) * aspect;
        const py = y / lh - dy;
        field += (r * r) / (px * px + py * py + 0.0004);
      }
      // Fuera: curvas de nivel tenues. Dentro (campo > 1): metal con bandas y un borde encendido.
      let light: number;
      // Se queda en tonos medios: la lista y sus duraciones pasan por encima.
      if (field > 1) light = 0.14 + 0.09 * Math.sin(Math.min(field, 9) * 3.1 - time * 1.1) + (field < 1.18 ? 0.2 : 0);
      else light = Math.abs((field * 6 - time * 0.35) % 1) < 0.13 ? 0.03 + field * 0.11 : field * 0.04;
      // El lado izquierdo, donde va la lista, queda en penumbra.
      light *= 0.3 + 0.7 * smooth(0.2, 0.75, x / lw);
      data[at] = light * light * 300;
      data[at + 1] = 6 + light * 270;
      data[at + 2] = light * 36;
      data[at + 3] = 255;
    }
  g.putImageData(pixels, 0, 0);
  ctx.drawImage(acid, 0, 0, w, h);
}
