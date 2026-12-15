// Selector de color propio: un cuadro de saturación/brillo, una barra de tono y un campo HEX donde se
// puede escribir o pegar el color. Todo es CSS (sin lienzos) y funciona con mouse, dedo y teclado.
// En Windows (WebView2) suma el cuentagotas del sistema.

import { icon } from "../lib/icons";

export interface ColorPickerHandle {
  el: HTMLElement;
  setHex: (hex: string) => void;
  getHex: () => string;
}

/** Saca un color de un texto pegado: "#1a2b3c", "1A2B3C", "color: #abc;", "#1A2B3CFF" (sin la transparencia)… */
export function hexFromText(text: string): string | null {
  const t = text.trim();
  const found = t.match(/#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-f])/i) ?? t.match(/(?<![0-9a-z])([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z])/i);
  return found ? parseHex(found[1].length === 8 ? found[1].slice(0, 6) : found[1]) : null;
}

/** Acepta "#abc", "abc", "#aabbcc" o "aabbcc" y devuelve "#AABBCC"; `null` si no es un color. */
export function parseHex(text: string): string | null {
  const raw = text.trim().replace(/^#/, "");
  if (!/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) return null;
  const full = raw.length === 3 ? [...raw].map((c) => c + c).join("") : raw;
  return `#${full.toUpperCase()}`;
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

function toHsv(hex: string): [number, number, number] {
  const [r, g, b] = channels(hex);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, max ? d / max : 0, max];
}

function fromHsv(h: number, s: number, v: number): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))))
      .toString(16)
      .padStart(2, "0");
  };
  return `#${f(5)}${f(3)}${f(1)}`.toUpperCase();
}

/** Contraste entre dos colores según WCAG (1 = iguales, 21 = blanco contra negro). */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = channels(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

type EyeDropperCtor = new () => { open: () => Promise<{ sRGBHex: string }> };

export function createColorPicker(initialHex: string, onChange: (hex: string) => void): ColorPickerHandle {
  const Dropper = (window as unknown as { EyeDropper?: EyeDropperCtor }).EyeDropper;
  const el = document.createElement("div");
  el.className = "cpick";
  el.innerHTML = `
    <div class="cpick__area" tabindex="0" role="slider" aria-label="Saturación y brillo"><i class="cpick__dot"></i></div>
    <input type="range" class="cpick__hue" min="0" max="359" step="1" aria-label="Tono" />
    <div class="cpick__row">
      <span class="cpick__chip" aria-hidden="true"></span>
      <label class="cpick__hex"><span data-no-i18n>HEX</span><input type="text" spellcheck="false" autocomplete="off" maxlength="7" data-no-i18n /></label>
      ${Dropper ? `<button type="button" class="cpick__eye" title="Tomar un color de la pantalla" aria-label="Tomar un color de la pantalla">${icon("pipette", 16)}</button>` : ""}
    </div>`;
  const area = el.querySelector<HTMLDivElement>(".cpick__area")!;
  const hueInput = el.querySelector<HTMLInputElement>(".cpick__hue")!;
  const hexInput = el.querySelector<HTMLInputElement>(".cpick__hex input")!;
  const hexBox = el.querySelector<HTMLLabelElement>(".cpick__hex")!;

  // El color se guarda como texto: pasarlo por tono/saturación/brillo y volver cambiaría el HEX escrito.
  let hex = parseHex(initialHex) ?? "#888888";
  let [h, s, v] = toHsv(hex);

  function paint(writeInput = true) {
    el.style.setProperty("--cp-hue", `hsl(${h} 100% 50%)`);
    el.style.setProperty("--cp-color", hex);
    el.style.setProperty("--cp-x", `${s * 100}%`);
    el.style.setProperty("--cp-y", `${(1 - v) * 100}%`);
    hueInput.value = String(Math.round(h));
    area.setAttribute("aria-valuetext", hex);
    if (writeInput) hexInput.value = hex;
    hexBox.classList.remove("is-invalid");
  }
  function fromControls() {
    hex = fromHsv(h, s, v);
    paint();
    onChange(hex);
  }
  /** Un color que llega entero (escrito, cuentagotas, muestra): el tono se conserva en grises. */
  function adopt(next: string) {
    const [nh, ns, nv] = toHsv(next);
    hex = next;
    if (ns > 0 && nv > 0) h = nh;
    s = ns;
    v = nv;
  }

  function pick(e: PointerEvent) {
    const r = area.getBoundingClientRect();
    s = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    v = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    fromControls();
  }
  area.addEventListener("pointerdown", (e) => {
    area.setPointerCapture(e.pointerId);
    area.focus({ preventScroll: true });
    pick(e);
  });
  area.addEventListener("pointermove", (e) => {
    if (area.hasPointerCapture(e.pointerId)) pick(e);
  });
  area.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const d = move[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    s = Math.min(1, Math.max(0, s + d[0]));
    v = Math.min(1, Math.max(0, v + d[1]));
    fromControls();
  });
  hueInput.addEventListener("input", () => {
    h = Number(hueInput.value);
    fromControls();
  });

  // Mientras se escribe solo cuenta un HEX completo (6 cifras); la forma corta se acepta al salir.
  hexInput.addEventListener("input", () => {
    const next = hexInput.value.replace(/^#/, "").trim().length === 6 ? parseHex(hexInput.value) : null;
    hexBox.classList.remove("is-invalid");
    if (!next) return;
    adopt(next);
    paint(false);
    onChange(hex);
  });
  function commitHex() {
    const next = parseHex(hexInput.value);
    if (!next) {
      hexBox.classList.add("is-invalid");
      return;
    }
    const changed = next !== hex;
    adopt(next);
    paint();
    if (changed) onChange(hex);
  }
  hexInput.addEventListener("change", commitHex);
  // El primer clic selecciona todo el código, para escribir o pegar encima. Sin cancelar ese clic, WebKit
  // deshacía la selección al soltar el botón y, con el campo ya lleno, no entraba nada de lo que se pegaba.
  hexInput.addEventListener("mousedown", (e) => {
    if (document.activeElement === hexInput || e.button !== 0) return;
    e.preventDefault();
    hexInput.focus();
  });
  hexInput.addEventListener("focus", () => hexInput.select());
  // Pegar reemplaza el color entero, venga como venga escrito y esté donde esté el cursor.
  hexInput.addEventListener("paste", (e) => {
    const next = hexFromText(e.clipboardData?.getData("text") ?? "");
    e.preventDefault();
    if (!next) {
      hexBox.classList.add("is-invalid");
      return;
    }
    adopt(next);
    paint();
    onChange(hex);
  });
  hexInput.addEventListener("blur", () => {
    commitHex();
    // Si quedó algo que no es un color, vuelve a verse el que está puesto.
    if (hexBox.classList.contains("is-invalid")) paint();
  });
  hexInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") commitHex();
    if (e.key === "Escape") {
      paint();
      hexInput.blur();
    }
  });

  el.querySelector<HTMLButtonElement>(".cpick__eye")?.addEventListener("click", async () => {
    try {
      const picked = parseHex((await new Dropper!().open()).sRGBHex);
      if (!picked) return;
      adopt(picked);
      paint();
      onChange(hex);
    } catch {
      /* se canceló */
    }
  });

  paint();
  return {
    el,
    setHex: (next) => {
      const clean = parseHex(next);
      if (!clean) return;
      adopt(clean);
      paint();
    },
    getHex: () => hex,
  };
}
