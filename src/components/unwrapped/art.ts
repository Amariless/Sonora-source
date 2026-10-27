// Ilustraciones del Unwrapped hechas con trazos de SVG (nada de emojis):
// un emblema por forma de escuchar, íconos de las partes del día, y la
// silueta de una nota. Los trazos con `data-draw` se "escriben" al aparecer
// (ver `draw` en anim.ts); todos usan `currentColor`/`--uw-accent`.

const SVG = (inner: string, vb = "0 0 200 200") =>
  `<svg class="uw-art" viewBox="${vb}" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

const p = (d: string, extra = "") => `<path data-draw pathLength="1" d="${d}" ${extra}/>`;
const star = (cx: number, cy: number, r: number) =>
  p(`M${cx} ${cy - r} Q${cx} ${cy} ${cx + r} ${cy} Q${cx} ${cy} ${cx} ${cy + r} Q${cx} ${cy} ${cx - r} ${cy} Q${cx} ${cy} ${cx} ${cy - r}Z`);
const ring = (cx: number, cy: number, r: number, extra = "") => `<circle data-draw pathLength="1" cx="${cx}" cy="${cy}" r="${r}" ${extra}/>`;

export type EmblemId = "explorer" | "loyal" | "owl" | "lark" | "marathon" | "chameleon" | "focus" | "eclectic";

export const EMBLEMS: Record<EmblemId, string> = {
  // Constelación con un camino que zigzaguea: siempre buscando algo nuevo.
  explorer: SVG(
    ring(100, 100, 86) +
      p("M34 138 L72 92 L112 118 L146 62 L172 98") +
      [34, 72, 112, 146, 172]
        .map((x, i) => `<circle class="uw-art__dot" cx="${x}" cy="${[138, 92, 118, 62, 98][i]}" r="6" fill="currentColor" stroke="none" style="--i:${i}"/>`)
        .join("") +
      star(70, 52, 12) +
      star(150, 150, 9)
  ),
  // Ancla: lo que te gusta, lo escuchás hasta quedarte.
  loyal: SVG(
    ring(100, 44, 14) +
      p("M100 58 V160") +
      p("M72 82 H128") +
      p("M40 118 C44 160 76 178 100 178 C124 178 156 160 160 118") +
      p("M40 118 L28 132 M40 118 L54 130 M160 118 L146 130 M160 118 L172 132")
  ),
  // Luna creciente y estrellas.
  owl: SVG(
    p("M122 28 A74 74 0 1 0 172 134 A58 58 0 0 1 122 28Z", 'fill="currentColor" fill-opacity=".14"') +
      star(150, 52, 12) +
      star(172, 92, 7) +
      star(112, 100, 8)
  ),
  // Sol que asoma sobre el horizonte.
  lark: SVG(
    p("M22 136 H178") +
      p("M54 136 A46 46 0 0 1 146 136", 'fill="currentColor" fill-opacity=".14"') +
      [-75, -50, -25, 0, 25, 50, 75]
        .map((a) => {
          const r1 = 62;
          const r2 = 84;
          const t = (a * Math.PI) / 180;
          const x = (r: number) => (100 + r * Math.sin(t)).toFixed(1);
          const y = (r: number) => (136 - r * Math.cos(t)).toFixed(1);
          return p(`M${x(r1)} ${y(r1)} L${x(r2)} ${y(r2)}`);
        })
        .join("") +
      p("M60 160 H140 M80 178 H120")
  ),
  // Infinito: no frena nunca.
  marathon: SVG(p("M100 100 C130 52 180 52 180 100 C180 148 130 148 100 100 C70 52 20 52 20 100 C20 148 70 148 100 100Z", 'stroke-width="5"')),
  // Tres círculos que se mezclan: cada uno de un color.
  chameleon: SVG(
    ring(78, 88, 46, 'style="color:hsl(var(--uw-hue) 90% 70%)"') +
      ring(124, 88, 46, 'style="color:hsl(calc(var(--uw-hue) + 70) 90% 70%)"') +
      ring(101, 128, 46, 'style="color:hsl(calc(var(--uw-hue) + 140) 90% 70%)"')
  ),
  // Diana con la flecha clavada.
  focus: SVG(
    ring(100, 100, 82) + ring(100, 100, 56) + ring(100, 100, 30) + `<circle cx="100" cy="100" r="7" fill="currentColor" stroke="none"/>` + p("M100 100 L176 24 M176 24 H148 M176 24 V52")
  ),
  // Estrella grande con chispas alrededor.
  eclectic: SVG(star(100, 100, 74) + star(40, 52, 16) + star(160, 46, 12) + star(158, 152, 18) + star(46, 148, 10)),
};

const ICON = (inner: string) =>
  `<svg class="uw-daypart__icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;

/** Madrugada, mañana, tarde, noche. */
export const DAYPART_ICONS: string[] = [
  // luna y estrella
  ICON(`<path d="M30 8a16 16 0 1 0 10 28A13 13 0 0 1 30 8Z"/><path d="M38 8v6M35 11h6"/>`),
  // sol naciente
  ICON(`<path d="M8 34h32M14 34a10 10 0 0 1 20 0M24 10v6M9 20l4 3M39 20l-4 3M4 28h4M40 28h4"/>`),
  // sol alto
  ICON(`<circle cx="24" cy="24" r="8"/><path d="M24 6v5M24 37v5M6 24h5M37 24h5M11 11l3.5 3.5M33.5 33.5L37 37M11 37l3.5-3.5M33.5 14.5L37 11"/>`),
  // atardecer
  ICON(`<path d="M6 36h36M12 36a12 12 0 0 1 24 0M24 14v4M10 22l3 3M38 22l-3 3M8 30H4M44 30h-4"/><path d="M14 42h20"/>`),
];

/** Silueta de una corchea, para adornos que flotan. */
export const NOTE = `<svg class="uw-notesvg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17 3v12.2A3.5 3.5 0 1 1 15 12V6.3L9 7.6V17a3.5 3.5 0 1 1-2-3.2V5.4Z"/></svg>`;
