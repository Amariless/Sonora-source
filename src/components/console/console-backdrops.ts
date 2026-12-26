// Los fondos en movimiento de los temas de consola que no imitan un ordenador.
//
// La cinta adapta a lienzo 2D la del menú XMB de RetroArch (`gfx/drivers/menu_ribbon_shader.h`, las mismas fórmulas):
// RetroArch - Copyright (c) The RetroArch team, https://github.com/libretro/RetroArch. GPL-3.0; sin ninguna garantía.

/** La cinta se calcula a media resolución: es luz difusa y así cuesta la cuarta parte. */
let layer: HTMLCanvasElement | null = null;

const COLUMNS = 72;
const ROWS = 22;

const smooth = (from: number, to: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** Posición en pantalla (de -1 a 1) y luz de un punto de la malla. */
function ribbonPoint(x: number, z: number, time: number): [number, number, number] {
  const a = x * 1.45 + time * 0.08;
  const b = z * 1.75 + x * (1.2 + 0.45 * z) - time * 0.06;
  const c = z * (5.8 + 1.2 * z) + x * 0.75 - time * 0.09;
  const d = z * 10 + x * (2.2 - 0.6 * z) + time * 0.075;
  const width = 0.13 + 0.05 * Math.cos(a);
  const y = -0.28 + 0.12 * Math.sin(a) + width * Math.cos(b) * Math.cos(c) + 0.04 * Math.sin(d) + 0.06 * z;
  const dx = 0.174 * Math.cos(a) - 0.0725 * Math.sin(a) * Math.cos(b) * Math.cos(c) - width * ((1.2 + 0.45 * z) * Math.sin(b) * Math.cos(c) + 0.75 * Math.cos(b) * Math.sin(c)) + 0.04 * (2.2 - 0.6 * z) * Math.cos(d);
  const dz = -width * ((1.75 + 0.45 * x) * Math.sin(b) * Math.cos(c) + (5.8 + 2.4 * z) * Math.cos(b) * Math.sin(c)) + 0.04 * (10 - 0.6 * x) * Math.cos(d) + 0.06;
  const w = 1 + 0.1 * z;
  const normal = [dx, -1.12, 1.12 * dz];
  const eye = [-0.112 * x, -0.1 * y, -w];
  const facing = (normal[0] * eye[0] + normal[1] * eye[1] + normal[2] * eye[2]) / Math.hypot(...normal) / Math.hypot(...eye);
  const rim = Math.max(0, 1 - Math.abs(facing));
  const fade = 1 - smooth(0.65, 1, Math.abs(z));
  const light = (0.018 + 1.8 * rim ** 6) * fade * smooth(0.14, 0.34, Math.abs((dz * w - 0.1 * y) / (w * w))) * (0.65 + 0.35 * Math.cos(z * 28));
  return [(1.12 * x) / w, y / w, light];
}

export function drawRibbon(ctx: CanvasRenderingContext2D, w: number, h: number, time: number) {
  const sky = ctx.createLinearGradient(0, 0, w, h);
  sky.addColorStop(0, "#04102e");
  sky.addColorStop(0.55, "#0b2a6b");
  sky.addColorStop(1, "#1a52a8");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h);

  layer ??= document.createElement("canvas");
  const lw = Math.max(1, Math.round(w / 2));
  const lh = Math.max(1, Math.round(h / 2));
  if (layer.width !== lw || layer.height !== lh) [layer.width, layer.height] = [lw, lh];
  const g = layer.getContext("2d")!;
  g.clearRect(0, 0, lw, lh);
  g.globalCompositeOperation = "lighter";
  g.fillStyle = "#ffffff";
  // 1,2 de fase por segundo, la velocidad de RetroArch.
  const points = Array.from({ length: ROWS + 1 }, (_, r) => Array.from({ length: COLUMNS + 1 }, (_, c) => ribbonPoint((c / COLUMNS) * 2 - 1, (r / ROWS) * 2 - 1, time * 1.2)));
  // La cinta queda en la mitad de abajo, detrás de la lista.
  const px = (p: number[]) => ((p[0] + 1) / 2) * lw;
  const py = (p: number[]) => (0.42 - p[1] * 0.75) * lh;
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLUMNS; c++) {
      const quad = [points[r][c], points[r][c + 1], points[r + 1][c + 1], points[r + 1][c]];
      const light = (quad[0][2] + quad[1][2] + quad[2][2] + quad[3][2]) / 4;
      if (light < 0.006) continue;
      g.globalAlpha = Math.min(0.7, light * 0.9);
      g.beginPath();
      g.moveTo(px(quad[0]), py(quad[0]));
      for (let i = 1; i < 4; i++) g.lineTo(px(quad[i]), py(quad[i]));
      g.fill();
    }
  // Motas de luz que derivan junto a la cinta.
  for (let i = 0; i < 36; i++) {
    const x = ((i * 0.6180339 + time * (0.006 + (i % 5) * 0.0015)) % 1) * lw;
    const y = (0.56 + 0.2 * Math.sin(i * 2.4 + time * 0.21) + 0.1 * Math.sin(i * 5.1)) * lh;
    g.globalAlpha = 0.18 + 0.3 * Math.max(0, Math.sin(time * 1.3 + i * 1.9));
    g.beginPath();
    g.arc(x, y, 0.7 + (i % 3) * 0.35, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
  ctx.drawImage(layer, 0, 0, w, h);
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
