import { speedFactor } from "../../lib/motion";

// Fondo animado del Unwrapped: manchas de color que derivan, cintas tipo
// aurora y polvo brillante. Se dibuja chico (40 %) y a 30 cuadros: son formas
// suaves y así gasta poco. Dos matices (el de la diapositiva y uno vecino)
// que se deslizan al cambiar de diapositiva, más un destello corto de luz.

export interface Background {
  setHue(h: number): void;
  /** Destello breve (al cambiar de diapositiva). */
  flash(): void;
  stop(): void;
}

export function startBackground(canvas: HTMLCanvasElement): Background {
  const ctx = canvas.getContext("2d")!;
  const SCALE = 0.4;
  let w = 0;
  let h = 0;
  const resize = () => {
    w = canvas.width = Math.max(2, Math.round(canvas.clientWidth * SCALE));
    h = canvas.height = Math.max(2, Math.round(canvas.clientHeight * SCALE));
  };
  resize();
  window.addEventListener("resize", resize);

  let hue = 262;
  let targetHue = 262;
  let flash = 0;
  const blobs = Array.from({ length: 5 }, (_, i) => ({
    a: Math.random() * 6.28,
    sp: 0.00011 + Math.random() * 0.00017,
    off: i * 34 - 50,
    r: 0.42 + Math.random() * 0.3,
  }));
  const ribbons = Array.from({ length: 3 }, (_, i) => ({ ph: Math.random() * 6.28, sp: 0.00028 + i * 0.00009, y: 0.3 + i * 0.22, off: i * 52 - 30 }));
  const dust = Array.from({ length: 64 }, () => ({
    x: Math.random(),
    y: Math.random(),
    s: 0.4 + Math.random() * 1.5,
    v: 0.00002 + Math.random() * 0.00006,
    p: Math.random() * 6.28,
  }));
  let raf = 0;
  let last = -1000;

  const draw = (now: number) => {
    if (now - last >= 32) {
      last = now;
      const d = ((targetHue - hue + 540) % 360) - 180;
      hue = (hue + d * 0.05 + 360) % 360;
      flash *= 0.9;
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = `hsl(${hue} 40% 4%)`;
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "lighter";
      blobs.forEach((b, i) => {
        const t = now * b.sp + b.a;
        const x = w * (0.5 + 0.4 * Math.sin(t * 1.3 + i));
        const y = h * (0.5 + 0.36 * Math.cos(t * 0.9 + i * 2));
        const rad = Math.max(w, h) * b.r;
        const hh = (hue + b.off + 360) % 360;
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, `hsla(${hh} 75% 38% / ${0.3 + flash * 0.25})`);
        g.addColorStop(1, `hsla(${hh} 75% 38% / 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      });
      // Cintas: bandas horizontales onduladas, muy tenues.
      ribbons.forEach((r) => {
        const hh = (hue + r.off + 360) % 360;
        const g = ctx.createLinearGradient(0, 0, 0, h * 0.34);
        g.addColorStop(0, `hsla(${hh} 85% 60% / 0)`);
        g.addColorStop(0.5, `hsla(${hh} 85% 60% / 0.1)`);
        g.addColorStop(1, `hsla(${hh} 85% 60% / 0)`);
        ctx.save();
        ctx.translate(0, h * r.y);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        for (let x = 0; x <= w; x += 6) ctx.lineTo(x, Math.sin(x / (w * 0.18) + now * r.sp * 6 + r.ph) * h * 0.06);
        ctx.lineTo(w, h * 0.3);
        ctx.lineTo(0, h * 0.3);
        ctx.closePath();
        ctx.fillStyle = g;
        ctx.fill();
        ctx.restore();
      });
      dust.forEach((p) => {
        p.y -= p.v * 32;
        if (p.y < -0.02) p.y = 1.02;
        const a = 0.25 + 0.25 * Math.sin(now * 0.002 + p.p);
        ctx.fillStyle = `hsla(${hue} 90% 85% / ${a})`;
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, p.s, 0, 6.28);
        ctx.fill();
      });
    }
    if (animated) raf = requestAnimationFrame(draw);
  };
  const animated = speedFactor() > 0;
  if (animated) raf = requestAnimationFrame(draw);
  else draw(0);

  return {
    setHue(h2) {
      targetHue = h2;
      if (!animated) {
        hue = h2;
        last = -1000;
        draw(0);
      }
    },
    flash() {
      flash = 1;
    },
    stop() {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    },
  };
}
