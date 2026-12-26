// Panel «Ajustar la pantalla» del modo consola: los controles del CRT, aplicados en vivo sobre la pantalla.
//
// La lista de ajustes, sus rangos y sus secciones salen de app/qml/config/sections.js, del fork de
// cool-retro-term. Copyright (c) 2013-2021 Filippo Scognamiglio — https://github.com/Swordfish90/cool-retro-term
// Versión modificada: reescrito en TypeScript con los controles de Sonora, diciembre de 2026.
// Licencia GPL-3.0-or-later; sin ninguna garantía. Texto completo en el archivo LICENSE.
//
// Queda fuera la opacidad de la ventana, que es de la terminal. Los textos van en español y se traducen solos
// (lib/i18n.ts).
import { createColorPicker } from "../color-picker";
import { icon } from "../../lib/icons";
import { tr } from "../../lib/i18n";
import type { CrtProfile } from "../../lib/crt/profiles";
import { CRT_FONTS } from "../../lib/crt/fonts";

type Keys<T> = { [K in keyof CrtProfile]: CrtProfile[K] extends T ? K : never }[keyof CrtProfile];

type Control =
  | { type: "color"; key: Keys<string>; label: string; hint?: string }
  | { type: "number"; key: Keys<number>; label: string; hint?: string; min?: number; max?: number; step?: number; unit?: string }
  | { type: "enum"; key: Keys<number>; label: string; hint?: string; options: string[] }
  | { type: "bool"; key: Keys<boolean>; label: string; hint?: string }
  | { type: "font"; key: "fontName"; label: string; hint?: string };

const n = (key: Keys<number>, label: string, extra: Partial<Extract<Control, { type: "number" }>> = {}): Control => ({
  type: "number",
  key,
  label,
  ...extra,
});

const SECTIONS: { title: string; controls: Control[] }[] = [
  {
    title: "Texto",
    controls: [
      { type: "font", key: "fontName", label: "Tipo de letra" },
      n("fontWidth", "Ancho de letra", { min: 0.5, max: 1.5, step: 0.05 }),
      n("lineSpacing", "Interlineado"),
      { type: "bool", key: "blinkingCursor", label: "Cursor parpadeante" },
    ],
  },
  {
    title: "Colores",
    controls: [
      { type: "color", key: "fontColor", label: "Color del texto" },
      { type: "color", key: "backgroundColor", label: "Color de fondo" },
      { type: "color", key: "frameColor", label: "Color del marco" },
      n("saturationColor", "Saturación"),
      n("contrast", "Contraste"),
      n("chromaColor", "Color original", { hint: "Cuánto conserva cada cosa su propio color en vez del color del texto." }),
      n("rgbShift", "Separación de colores", { hint: "Separa el rojo y el azul hacia los lados." }),
      n("brightness", "Brillo"),
    ],
  },
  {
    title: "Cristal y marco",
    controls: [
      n("screenCurvature", "Curvatura"),
      n("screenRadius", "Esquinas redondeadas"),
      n("margin", "Margen"),
      n("frameSize", "Grosor del marco"),
      n("frameShininess", "Reflejo del marco"),
      n("ambientLight", "Luz ambiente", { hint: "La luz de la habitación reflejada en el cristal." }),
      n("bloom", "Resplandor"),
    ],
  },
  {
    title: "Líneas",
    controls: [
      { type: "enum", key: "rasterization", label: "Tipo de línea", options: ["Ninguna", "De barrido", "Píxeles", "Subpíxeles"] },
      n("scanlineIntensity", "Intensidad de las líneas"),
      n("scanlineSpacing", "Separación de las líneas", { min: 0.5, max: 4, step: 0.05 }),
      n("glowingLine", "Brillo de la franja"),
      n("sweepThickness", "Ancho de la franja", { min: 10, max: 400, step: 1 }),
      n("sweepSpeed", "Velocidad de la franja", { max: 2, hint: "Pasadas por segundo; en 0 se queda quieta." }),
      { type: "bool", key: "sweepUp", label: "La franja sube" },
    ],
  },
  {
    title: "Rastro",
    controls: [
      n("burnIn", "Cantidad de rastro", { hint: "Lo que queda dibujado un momento después de cambiar." }),
      n("fadeDuration", "Duración del rastro", { max: 5, step: 0.05, unit: "s", hint: "En 0 se calcula según la cantidad de rastro." }),
      n("fadeIntensity", "Brillo del rastro"),
      n("fadeCurve", "Caída del rastro", { min: 0.25, max: 4, step: 0.05, hint: "En 1 se apaga de forma pareja; más alto, aguanta y cae de golpe." }),
    ],
  },
  {
    title: "Ruido y movimiento",
    controls: [
      n("staticNoise", "Ruido"),
      n("flickering", "Parpadeo"),
      n("horizontalSync", "Inestabilidad horizontal"),
      n("jitter", "Temblor"),
    ],
  },
];

export interface TuningOptions {
  name: string;
  /** El perfil tal como se ve ahora. */
  profile: CrtProfile;
  /** El perfil sin retoques: a esto vuelve cada botón de restablecer. */
  base: CrtProfile;
  onChange: <K extends keyof CrtProfile>(key: K, value: CrtProfile[K]) => void;
  onResetAll: () => void;
  onExport: () => void;
  onClose: () => void;
}

/** Tramos de las barras. */
const CELLS = 18;

export function createTuningPanel(options: TuningOptions): HTMLElement {
  const { base, onChange } = options;
  const profile = { ...options.profile };
  const el = document.createElement("aside");
  el.className = "console__tune";
  el.innerHTML = `
    <header class="console__tune-head">
      <div>
        <h2>Ajustar la pantalla</h2>
        <p data-no-i18n></p>
      </div>
      <button type="button" class="console__tune-close" title="Cerrar" aria-label="Cerrar">${icon("x", 16)}</button>
    </header>
    <div class="console__tune-body"></div>
    <footer class="console__tune-foot">
      <button type="button" class="console__tune-button" data-nav data-action="reset">Restablecer todo</button>
      <button type="button" class="console__tune-button" data-nav data-action="export">Exportar este perfil…</button>
    </footer>`;
  el.querySelector("p")!.textContent = options.name;
  el.querySelector(".console__tune-close")!.addEventListener("click", options.onClose);
  el.querySelector('[data-action="reset"]')!.addEventListener("click", options.onResetAll);
  el.querySelector('[data-action="export"]')!.addEventListener("click", options.onExport);
  // Lo que se teclea aquí es del panel: que no mueva además el volumen ni dispare atajos. ↑/↓ van de un
  // ajuste a otro, como en el menú de un televisor.
  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    const target = e.target as HTMLElement;
    if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || !target.hasAttribute("data-nav")) return;
    e.preventDefault();
    const all = [...el.querySelectorAll<HTMLElement>("[data-nav]")];
    all[Math.min(all.length - 1, Math.max(0, all.indexOf(target) + (e.key === "ArrowUp" ? -1 : 1)))].focus();
  });

  const set = <K extends keyof CrtProfile>(key: K, value: CrtProfile[K]) => {
    profile[key] = value;
    onChange(key, value);
  };

  /** El botón de volver al valor del tema. Ocupa su sitio siempre, para que nada se mueva al aparecer. */
  function resetButton(line: HTMLElement, apply: () => void) {
    const button = document.createElement("button");
    button.type = "button";
    button.tabIndex = -1;
    button.className = "console__tune-undo";
    button.title = tr("Restablecer");
    button.setAttribute("aria-label", button.title);
    button.innerHTML = icon("rotateCcw", 12);
    button.addEventListener("click", (e) => {
      e.stopPropagation();
      apply();
    });
    line.append(button);
    return (changed: boolean) => (button.style.visibility = changed ? "visible" : "hidden");
  }

  /** Una fila que se maneja entera: ←→ cambian, Intro pulsa y Supr la deja como venía. */
  function keys(line: HTMLElement, step: (by: number) => void, reset: () => void, press: () => void = () => step(1)) {
    line.tabIndex = 0;
    line.setAttribute("data-nav", "");
    line.addEventListener("keydown", (e) => {
      if (e.target !== line) return;
      if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else if (e.key === "Enter" || e.key === " ") press();
      else if (e.key === "Delete" || e.key === "Backspace") reset();
      else return;
      e.preventDefault();
    });
  }

  /** «◂ valor ▸»: para lo que se elige de una lista (y los sí/no). */
  function cycler(line: HTMLElement, choices: { value: string; label: string }[], get: () => string, put: (value: string) => void) {
    const box = document.createElement("div");
    box.className = "console__tune-cycle";
    const value = document.createElement("output");
    const move = (by: number) => {
      const at = Math.max(0, choices.findIndex((c) => c.value === get()));
      put(choices[(at + by + choices.length) % choices.length].value);
      paint();
    };
    const arrow = (by: number, glyph: string) => {
      const button = document.createElement("button");
      button.type = "button";
      button.tabIndex = -1;
      button.textContent = glyph;
      button.setAttribute("aria-label", tr(by < 0 ? "Anterior" : "Siguiente"));
      button.addEventListener("click", () => {
        line.focus();
        move(by);
      });
      return button;
    };
    const paint = () => (value.textContent = choices.find((c) => c.value === get())?.label ?? "");
    box.append(arrow(-1, "◂"), value, arrow(1, "▸"));
    line.append(box);
    paint();
    return { move, paint };
  }

  function row(control: Control): HTMLElement {
    const line = document.createElement("div");
    line.className = "console__tune-row";
    const label = document.createElement("span");
    label.textContent = control.label;
    if (control.hint) line.title = control.hint;
    line.append(label);

    if (control.type === "number") {
      // Una barra por tramos, sin bolita: la posición del ratón dentro de ella es el valor.
      const { key } = control;
      const step = control.step ?? 0.01;
      const min = control.min ?? 0;
      const max = control.max ?? 1;
      const format = (v: number) => `${v.toFixed(step < 1 ? 2 : 0)}${control.unit ?? ""}`;
      const bar = document.createElement("div");
      bar.className = "console__tune-bar";
      bar.innerHTML = "<i></i>".repeat(CELLS);
      const value = document.createElement("output");
      line.setAttribute("role", "slider");
      line.setAttribute("aria-label", control.label);
      line.setAttribute("aria-valuemin", String(min));
      line.setAttribute("aria-valuemax", String(max));
      line.append(bar, value);
      const paint = () => {
        const filled = Math.round(((profile[key] - min) / (max - min)) * CELLS);
        [...bar.children].forEach((cell, i) => cell.classList.toggle("is-on", i < filled));
        value.textContent = format(profile[key]);
        line.setAttribute("aria-valuenow", String(profile[key]));
        show(Math.abs(profile[key] - base[key]) > step / 2);
      };
      const apply = (v: number) => {
        const rounded = Number(Math.min(max, Math.max(min, Math.round(v / step) * step)).toFixed(4));
        if (rounded === profile[key]) return;
        set(key, rounded);
        paint();
      };
      const reset = () => {
        set(key, base[key]);
        paint();
      };
      const show = resetButton(line, reset);
      // Cada pulsación avanza un tramo de la barra (o el paso, si es más grande).
      keys(line, (by) => apply(profile[key] + by * Math.max(step, (max - min) / CELLS / 2)), reset, () => {});
      const point = (e: PointerEvent) => {
        const rect = bar.getBoundingClientRect();
        apply(min + ((e.clientX - rect.left) / rect.width) * (max - min));
      };
      bar.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        bar.setPointerCapture(e.pointerId);
        line.focus();
        point(e);
      });
      bar.addEventListener("pointermove", (e) => {
        if (bar.hasPointerCapture(e.pointerId)) point(e);
      });
      paint();
    } else if (control.type === "enum" || control.type === "font") {
      const { key } = control;
      const choices =
        control.type === "enum"
          ? control.options.map((text, i) => ({ value: String(i), label: tr(text) }))
          : Object.entries(CRT_FONTS).map(([value, font]) => ({ value, label: font.label }));
      // El tipo de línea 4 («Modern») de la terminal solo cambia la letra: aquí equivale a ninguna.
      const shown = (v: number | string) => String(control.type === "enum" && Number(v) >= choices.length ? 0 : v);
      const apply = (v: string) => {
        if (control.type === "enum") set(control.key, Number(v));
        else set("fontName", v);
        show(shown(profile[key]) !== shown(base[key]));
      };
      const list = cycler(line, choices, () => shown(profile[key]), apply);
      const reset = () => {
        set(key, base[key]);
        list.paint();
        show(false);
      };
      const show = resetButton(line, reset);
      keys(line, list.move, reset);
      show(shown(profile[key]) !== shown(base[key]));
    } else if (control.type === "bool") {
      const { key } = control;
      const list = cycler(
        line,
        [{ value: "0", label: tr("No") }, { value: "1", label: tr("Sí") }],
        () => (profile[key] ? "1" : "0"),
        (v) => {
          set(key, v === "1");
          show(profile[key] !== base[key]);
        },
      );
      const reset = () => {
        set(key, base[key]);
        list.paint();
        show(false);
      };
      const show = resetButton(line, reset);
      keys(line, list.move, reset);
      show(profile[key] !== base[key]);
    } else {
      const { key } = control;
      const wrap = document.createElement("div");
      const swatch = document.createElement("button");
      swatch.type = "button";
      swatch.tabIndex = -1;
      swatch.className = "console__tune-swatch";
      swatch.style.background = profile[key];
      swatch.setAttribute("aria-label", control.label);
      swatch.setAttribute("aria-expanded", "false");
      const value = document.createElement("output");
      line.append(swatch, value);
      wrap.append(line);
      let picker: HTMLElement | null = null;
      const toggle = (open: boolean) => {
        picker?.remove();
        picker = null;
        if (open) {
          picker = createColorPicker(profile[key], (hex) => {
            swatch.style.background = hex;
            set(key, hex);
            paint();
          }).el;
          wrap.append(picker);
          picker.scrollIntoView({ block: "nearest" });
        }
        swatch.setAttribute("aria-expanded", String(open));
      };
      const paint = () => {
        value.textContent = profile[key].toUpperCase();
        show(profile[key].toLowerCase() !== base[key].toLowerCase());
      };
      const reset = () => {
        swatch.style.background = base[key];
        set(key, base[key]);
        if (picker) toggle(true);
        paint();
      };
      const show = resetButton(line, reset);
      swatch.addEventListener("click", () => toggle(!picker));
      keys(line, () => {}, reset, () => toggle(!picker));
      paint();
      return wrap;
    }
    return line;
  }

  const body = el.querySelector(".console__tune-body")!;
  for (const section of SECTIONS) {
    const title = document.createElement("h3");
    title.textContent = section.title;
    body.append(title, ...section.controls.map(row));
  }
  return el;
}
