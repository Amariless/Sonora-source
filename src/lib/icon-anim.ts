// Iconos animados: al pasar el puntero (o llegar con el teclado) por un control, su icono hace su movimiento UNA
// vez y queda como estaba; no se repite hasta que pasa una pausa (COOLDOWN_MS), así nunca queda en bucle.
// Los botones del transporte (aleatorio, anterior, siguiente, reproducir, repetir) no se animan al pasar el
// puntero: se mueven al pulsarlos (transport-motion.ts). Las animaciones están en icon-motions.js (una por dibujo
// de lucide) y se enganchan solas a cualquier `icon()` metido en un botón: no hay que tocar nada más.
// En reposo no corre ningún bucle de cuadros.
import { ANIMS } from "./icon-motions";
import { iconSpeed } from "./motion";

const HOST =
  "button, a[href], summary, label, [role='button'], [role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox'], [role='tab'], [role='option'], .nav-item";

// Reproducir/pausa y repetir tienen su propia animación al pulsar (transport-motion.ts) y su dibujo dice el estado.
const NEVER = new Set(["play", "pause", "repeat", "repeat-1"]);
// Botones del transporte: solo se mueven al pulsarlos.
const CLICK_ONLY = ".transport__secondary, .transport__play, .cinema__transport-btn, #btn-shuffle, #btn-prev, #btn-next";
const COOLDOWN_MS = 1400;
const cooldown = new WeakMap<Element, number>();
// Corazón y estrellas se rellenan al moverse: en un control que marca algo, hacerlo solo al pasar por encima engaña.
const STATEFUL = new Set(["heart", "star"]);
const STATE_HOST = "[aria-pressed], [data-star], .cinema-menu__star, .star-btn";

interface Run {
  host: Element;
  svg: SVGSVGElement;
  draw: (k: number) => void;
  ms: number;
  start: number;
  end: number;
  leaving: boolean;
  html: string;
  style: string | null;
}

const runs = new Map<Element, Run>();
let frame = 0;

type Rgba = [number, number, number, number];

function parseColor(value: string): Rgba | null {
  const v = value.trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255, 1];
  }
  const nums = v.match(/[\d.]+(?:e-?\d+)?/g)?.map(Number);
  if (!nums) return null;
  if (v.startsWith("rgb")) return [nums[0], nums[1], nums[2], nums[3] ?? 1];
  if (v.startsWith("color(srgb")) return [nums[0] * 255, nums[1] * 255, nums[2] * 255, nums[3] ?? 1];
  return null;
}

/** El color que se ve detrás del icono (algunas animaciones tapan piezas pintando con el fondo). */
function backdrop(el: Element): string {
  const layers: Rgba[] = [];
  for (let node = el.parentElement; node; node = node.parentElement) {
    const color = parseColor(getComputedStyle(node).backgroundColor);
    if (!color || color[3] === 0) continue;
    layers.push(color);
    if (color[3] >= 0.999) break;
  }
  const base = parseColor(getComputedStyle(el).getPropertyValue("--color-bg")) ?? [18, 18, 22, 1];
  let [r, g, b] = base;
  for (const [lr, lg, lb, a] of layers.reverse()) {
    r = lr * a + r * (1 - a);
    g = lg * a + g * (1 - a);
    b = lb * a + b * (1 - a);
  }
  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}

function restore(run: Run) {
  runs.delete(run.host);
  if (!run.svg.isConnected) return;
  run.svg.innerHTML = run.html;
  if (run.style === null) run.svg.removeAttribute("style");
  else run.svg.setAttribute("style", run.style);
}

function tick(now: number) {
  frame = 0;
  for (const run of [...runs.values()]) {
    if (!run.svg.isConnected) {
      runs.delete(run.host);
      continue;
    }
    let k = Math.max(0, (now - run.start) / run.ms);
    if (k >= run.end) {
      // La vuelta se completa siempre: nunca se corta a medias.
      if (run.leaving || run.end < 1 || !run.svg.getClientRects().length) {
        restore(run);
        continue;
      }
      // Una sola vuelta con el puntero encima; se vuelve a permitir tras una pausa.
      cooldown.set(run.host, now + COOLDOWN_MS);
      restore(run);
      continue;
    }
    run.draw(k);
  }
  if (runs.size) frame = requestAnimationFrame(tick);
}

function begin(host: Element, svg: SVGSVGElement, from = 0): Run | null {
  const anim = ANIMS[svg.dataset.anim ?? ""];
  const speed = iconSpeed();
  if (!anim || !speed) return null;
  const [make, ms] = anim;
  const run: Run = {
    host,
    svg,
    ms: ms * speed,
    start: performance.now() - from * ms * speed,
    end: 1,
    leaving: false,
    html: svg.innerHTML,
    style: svg.getAttribute("style"),
    draw: () => {},
  };
  svg.style.overflow = "visible";
  // Los movimientos no cambian de color: el «énfasis» es el mismo color del icono (así respeta el de cada playlist).
  svg.style.setProperty("--acc", "currentColor");
  svg.style.setProperty("--ico-bg", backdrop(svg));
  run.draw = make(svg, [...svg.children] as SVGElement[]);
  run.draw(from);
  runs.set(host, run);
  if (!frame) frame = requestAnimationFrame(tick);
  return run;
}

function iconOf(host: Element): SVGSVGElement | null {
  if (host.matches("[data-no-anim]")) return null;
  const svg = host.querySelector<SVGSVGElement>("svg[data-anim]");
  // Con menos de 16 px el movimiento deforma el dibujo y no se entiende: queda quieto. La barra de título es la
  // excepción: sus botones son pequeños pero se quieren con movimiento.
  if (svg && (svg.width.baseVal.value || 16) < 16 && !host.matches(".titlebar__btn")) return null;
  return svg;
}

function enter(host: Element) {
  const current = runs.get(host);
  if (current) {
    current.leaving = false;
    return;
  }
  const svg = iconOf(host);
  const name = svg?.dataset.anim;
  if (!svg || !name || NEVER.has(name) || (STATEFUL.has(name) && host.matches(STATE_HOST))) return;
  if (host.matches(CLICK_ONLY)) return;
  if ((cooldown.get(host) ?? 0) > performance.now()) return;
  begin(host, svg);
}

function leave(host: Element) {
  const run = runs.get(host);
  if (run) run.leaving = true;
}

/**
 * Una sola vuelta del icono de `host`, para acompañar un cambio de estado (prender aleatorio, marcar favorito,
 * tachar). `from` y `to` (0 a 1) tocan solo un tramo: con `to` menor que 1 se termina ahí y queda el dibujo normal.
 */
export function playIcon(host: Element, from = 0, to = 1) {
  const svg = host.querySelector<SVGSVGElement>("svg[data-anim]");
  if (!svg) return;
  const running = runs.get(host);
  if (running) restore(running);
  const run = begin(host, svg, from);
  if (!run) return;
  run.end = to;
  run.leaving = !host.matches(":hover");
}

export function installIconAnimations() {
  const hostOf = (target: EventTarget | null) => (target instanceof Element ? target.closest(HOST) : null);
  const crossing = (e: PointerEvent, run: (host: Element) => void) => {
    const host = hostOf(e.target);
    if (!host || (e.relatedTarget instanceof Node && host.contains(e.relatedTarget))) return;
    run(host);
  };
  document.addEventListener("pointerover", (e) => e.pointerType !== "touch" && crossing(e, enter), { passive: true });
  document.addEventListener("pointerout", (e) => crossing(e, leave), { passive: true });
  document.addEventListener("focusin", (e) => {
    const host = hostOf(e.target);
    if (host && (e.target as Element).matches(":focus-visible")) enter(host);
  });
  document.addEventListener("focusout", (e) => {
    const host = hostOf(e.target);
    if (host) leave(host);
  });
  window.addEventListener("blur", () => runs.forEach((run) => (run.leaving = true)));
}
