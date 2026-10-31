import { speedFactor } from "../../lib/motion";
import type { Palette } from "./palette";

// Fondo animado del Unwrapped, en capas: un degradado radial de base, manchas de color que
// derivan, cortinas tipo aurora (columnas finas que ondulan), rayos de luz que giran muy
// despacio, polvo con tres profundidades, y — al cambiar de diapositiva — un anillo de luz
// que se expande y una estrella fugaz. Se dibuja chico (40 %) y a 30 cuadros: son formas
// suaves. Un grano fino por encima (CSS) evita las bandas del degradado.
//
// Si dibujar cuesta demasiado en la máquina (cuadros de más de 18 ms), se apagan los rayos y
// se baja a menos cuadros por segundo.

export interface Background {
  setHue(h: number): void;
  setPalette(p: Palette): void;
  /** Destello breve (al cambiar de diapositiva). */
  flash(): void;
  stop(): void;
}

interface Shooting {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
}

/** Textura de grano (para el CSS de `.uw__grain`). */
function grainUrl(): string {
  const c = document.createElement("canvas");
  c.width = c.height = 160;
  const g = c.getContext("2d")!;
  const img = g.createImageData(160, 160);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() * 255;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
    img.data[i + 3] = 16;
  }
  g.putImageData(img, 0, 0);
  return c.toDataURL("image/png");
}

export function startBackground(canvas: HTMLCanvasElement, initial: Palette): Background {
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

  const grain = canvas.parentElement?.querySelector<HTMLElement>(".uw__grain");
  if (grain) grain.style.backgroundImage = `url(${grainUrl()})`;

  let pal = initial;
  let hue = 262;
  let flash = 0;
  // Cambio de color: una onda que sale del centro; adentro ya está el color nuevo, afuera todavía el viejo.
  let prevHue: number | null = null;
  let reveal = -1; // 0..1 mientras la onda se expande
  let revealStart = 0;
  // Foto del fondo anterior: durante la onda, lo de afuera es esta imagen (un solo drawImage) en
  // vez de dibujar la escena completa dos veces por cuadro.
  const snap = document.createElement("canvas");
  const snapCtx = snap.getContext("2d")!;
  let low = false;
  let drawMs = 0;
  const shooting: Shooting[] = [];

  const blobs = Array.from({ length: 4 }, (_, i) => ({
    a: Math.random() * 6.28,
    sp: 0.00011 + Math.random() * 0.00017,
    off: i * 38 - 55,
    r: 0.42 + Math.random() * 0.3,
  }));
  const curtains = [
    { y: 0.3, f: 5.2, sp: 0.00032, ph: Math.random() * 6.28, off: -25, len: 0.46 },
    { y: 0.62, f: 3.4, sp: -0.00024, ph: Math.random() * 6.28, off: 40, len: 0.4 },
  ];
  const dust = Array.from({ length: 80 }, () => {
    const z = Math.random();
    return { x: Math.random(), y: Math.random(), z, s: 0.4 + z * 1.6, v: 0.00002 + z * 0.00007, p: Math.random() * 6.28 };
  });

  // Columna de una cortina: transparente arriba, luz al centro, transparente abajo.
  const sprite = document.createElement("canvas");
  sprite.width = 2;
  sprite.height = 128;
  const sctx = sprite.getContext("2d")!;
  let spriteHue = -999;
  let spriteMode = "";
  const paintSprite = (hh: number) => {
    const dark = pal.dark;
    sctx.clearRect(0, 0, 2, 128);
    const g = sctx.createLinearGradient(0, 0, 0, 128);
    const l = dark ? 62 : 66;
    const s = (dark ? 85 : 70) * Math.min(1, pal.sat + 0.15);
    g.addColorStop(0, `hsla(${hh} ${s}% ${l}% / 0)`);
    g.addColorStop(0.55, `hsla(${hh} ${s}% ${l}% / 1)`);
    g.addColorStop(1, `hsla(${hh} ${s}% ${l}% / 0)`);
    sctx.fillStyle = g;
    sctx.fillRect(0, 0, 2, 128);
    spriteHue = hh;
    spriteMode = pal.id;
  };

  let raf = 0;
  let last = -1000;
  const animated = speedFactor() > 0;

  const drawScene = (now: number, hue: number, interval: number) => {
      const dark = pal.dark;
      const sat = pal.sat;

      // Base: degradado radial (nunca lineal: las bandas horizontales se notan mucho en oscuro).
      ctx.globalCompositeOperation = "source-over";
      const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
      if (dark) {
        bg.addColorStop(0, `hsl(${(hue + 18) % 360} ${48 * sat}% 9%)`);
        bg.addColorStop(1, `hsl(${hue} ${42 * sat}% 3.5%)`);
      } else {
        bg.addColorStop(0, `hsl(${(hue + 12) % 360} ${55 * sat}% 97%)`);
        bg.addColorStop(1, `hsl(${hue} ${48 * sat}% 90%)`);
      }
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Manchas de color.
      ctx.globalCompositeOperation = dark ? "lighter" : "source-over";
      blobs.forEach((b, i) => {
        const t = now * b.sp + b.a;
        const x = w * (0.5 + 0.4 * Math.sin(t * 1.3 + i));
        const y = h * (0.5 + 0.36 * Math.cos(t * 0.9 + i * 2));
        const rad = Math.max(w, h) * b.r;
        const hh = (hue + b.off * pal.spread + 360) % 360;
        const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
        const col = dark ? `${hh} ${75 * sat}% 38%` : `${hh} ${80 * sat}% 76%`;
        const a = (dark ? 0.3 : 0.5) + flash * 0.2;
        g.addColorStop(0, `hsla(${col} / ${a})`);
        g.addColorStop(1, `hsla(${col} / 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      });

      // Rayos de luz que giran despacio (los primeros en apagarse si el equipo va justo).
      if (!low && dark && "createConicGradient" in ctx) {
        const ang = -Math.PI / 2 + 0.5 * Math.sin(now * 0.00006);
        const g = ctx.createConicGradient(ang, w * 0.5, -h * 0.1);
        const c = `hsla(${(hue + 25) % 360} ${70 * sat}% 70% / `;
        g.addColorStop(0, `${c}0)`);
        g.addColorStop(0.03, `${c}0.07)`);
        g.addColorStop(0.06, `${c}0)`);
        g.addColorStop(0.1, `${c}0.045)`);
        g.addColorStop(0.14, `${c}0)`);
        g.addColorStop(0.9, `${c}0)`);
        g.addColorStop(0.94, `${c}0.05)`);
        g.addColorStop(1, `${c}0)`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }

      // Cortinas tipo aurora (columnas pegadas sin solaparse: si se solapan en `lighter` dejan rayas).
      ctx.globalCompositeOperation = dark ? "screen" : "source-over";
      curtains.forEach((cu, ci) => {
        const hh = (hue + cu.off * pal.spread + 360) % 360;
        if (Math.abs(((hh - spriteHue + 540) % 360) - 180) > 3 || spriteMode !== pal.id) paintSprite(hh);
        const cw = Math.max(2, Math.round(w / 260));
        for (let x = 0; x < w; x += cw) {
          const ph = (x / w) * cu.f * 6.28 + now * cu.sp + cu.ph;
          const cy = h * (cu.y + 0.09 * Math.sin(ph) + 0.04 * Math.sin(ph * 2.3 + ci));
          const len = h * (cu.len + 0.1 * Math.sin(ph * 0.7 + cu.ph));
          ctx.globalAlpha = Math.max(0, (dark ? 0.13 : 0.16) + 0.06 * Math.sin(ph * 1.7 + now * 0.0004) + flash * 0.05);
          ctx.drawImage(sprite, 0, 0, 2, 128, x, cy - len * 0.5, cw, len);
        }
        ctx.globalAlpha = 1;
      });

      // Polvo con tres profundidades (las partículas lejanas son más tenues).
      dust.forEach((p) => {
          const a = (0.15 + 0.35 * p.z) * (0.6 + 0.4 * Math.sin(now * 0.002 + p.p));
        ctx.fillStyle = dark ? `hsla(${hue} 90% 88% / ${a})` : `hsla(${hue} 50% 40% / ${a * 0.8})`;
        ctx.beginPath();
        ctx.arc(p.x * w, p.y * h, p.s, 0, 6.28);
        ctx.fill();
      });

  };

  const draw = (now: number) => {
    // La onda va a 60 cuadros (a 30 se veía a tirones); el resto del tiempo basta con 30.
    const rippling = reveal >= 0 && prevHue !== null;
    const interval = rippling && !low ? 12 : low ? 50 : 33;
    if (now - last >= interval) {
      const t0 = performance.now();
      last = now;
      flash *= 0.9;
      const dark = pal.dark;
      dust.forEach((p) => {
        p.y -= p.v * interval;
        if (p.y < -0.02) p.y = 1.02;
      });

      if (reveal >= 0 && prevHue !== null) {
        // La onda cambia el color: afuera sigue el color anterior, adentro ya está el nuevo.
        if (!revealStart) revealStart = now;
        reveal = (now - revealStart) / 1150;
        const e = 1 - Math.pow(1 - Math.min(1, reveal), 3);
        const R = e * Math.hypot(w, h) * 0.55;
        ctx.globalCompositeOperation = "source-over";
        ctx.drawImage(snap, 0, 0, w, h);
        ctx.save();
        ctx.beginPath();
        ctx.arc(w * 0.5, h * 0.5, R, 0, 6.28);
        ctx.clip();
        drawScene(now, hue, interval);
        ctx.restore();
        ctx.globalCompositeOperation = dark ? "lighter" : "source-over";
        ctx.lineWidth = 3 + (1 - e) * 7;
        ctx.strokeStyle = dark ? `hsla(${hue} 90% 72% / ${0.5 * (1 - e) + 0.08})` : `hsla(${hue} 60% 35% / ${0.35 * (1 - e) + 0.05})`;
        ctx.beginPath();
        ctx.arc(w * 0.5, h * 0.5, R, 0, 6.28);
        ctx.stroke();
        if (reveal >= 1) {
          reveal = -1;
          revealStart = 0;
          prevHue = null;
        }
      } else {
        drawScene(now, hue, interval);
      }

      // Estrella fugaz.
      if (dark) {
        ctx.globalCompositeOperation = "lighter";
        for (let i = shooting.length - 1; i >= 0; i--) {
          const s = shooting[i];
          s.x += s.vx * interval;
          s.y += s.vy * interval;
          s.life -= interval / 900;
          if (s.life <= 0) {
            shooting.splice(i, 1);
            continue;
          }
          const g = ctx.createLinearGradient(s.x, s.y, s.x - s.vx * 260, s.y - s.vy * 260);
          g.addColorStop(0, `hsla(${hue} 80% 92% / ${s.life * 0.8})`);
          g.addColorStop(1, `hsla(${hue} 80% 92% / 0)`);
          ctx.strokeStyle = g;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(s.x - s.vx * 260, s.y - s.vy * 260);
          ctx.stroke();
        }
      }
      ctx.globalCompositeOperation = "source-over";

      // ¿Dibujar cuesta demasiado? Se aligera (y no vuelve a subir en esta sesión).
      drawMs = drawMs * 0.85 + (performance.now() - t0) * 0.15;
      if (!low && drawMs > 18) low = true;
    }
    if (animated) raf = requestAnimationFrame(draw);
  };
  if (animated) raf = requestAnimationFrame(draw);
  else draw(0);

  return {
    setHue(h2) {
      const diff = Math.abs(((h2 - hue + 540) % 360) - 180);
      if (animated && diff > 2) {
        snap.width = w;
        snap.height = h;
        snapCtx.drawImage(canvas, 0, 0);
        prevHue = hue;
        reveal = 0;
        revealStart = 0;
      }
      hue = h2;
      if (!animated) {
        last = -1000;
        draw(0);
      }
    },
    setPalette(p) {
      pal = p;
      if (!animated) {
        last = -1000;
        draw(0);
      }
    },
    flash() {
      flash = 1;
      if (animated && pal.dark && shooting.length < 2) {
        const dir = Math.random() < 0.5 ? 1 : -1;
        const sp = 0.32 * SCALE * 2.6;
        shooting.push({ x: w * (dir > 0 ? 0.1 + Math.random() * 0.3 : 0.6 + Math.random() * 0.3), y: h * (0.05 + Math.random() * 0.3), vx: sp * dir, vy: sp * 0.45, life: 1 });
      }
    },
    stop() {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    },
  };
}
