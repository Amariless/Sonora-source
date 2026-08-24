import { icon } from "../lib/icons";

/// Control numérico compacto tipo Blender: arrastrar cambia el valor,
/// un clic sin arrastre lo convierte en un input editable para escribirlo
/// directo. Pensado para reemplazar sliders largos en espacios chicos.
export interface DragScrubberOptions {
  min: number;
  max: number;
  step: number;
  value: number;
  unit?: string;
  decimals?: number;
  onChange: (value: number) => void;
  /// Punto 132 (reporte del usuario): si se pasa, aparece un ícono chico al
  /// lado para restablecer este control puntual a este valor.
  defaultValue?: number;
  /// Se llama una sola vez, sincrónicamente, con un `reset()` que hace
  /// exactamente lo mismo que el ícono de arriba — para que un botón
  /// externo de "restablecer toda la pestaña" pueda accionar este control
  /// sin duplicar su lógica de reset ni tener que leer/escribir su estado
  /// interno desde afuera.
  onReady?: (controls: { reset: () => void }) => void;
}

export function createDragScrubber(opts: DragScrubberOptions): HTMLDivElement {
  const { min, max, step, unit = "", decimals = 0 } = opts;
  let value = opts.value;

  const el = document.createElement("div");
  el.className = "drag-scrubber";
  const fill = document.createElement("div");
  fill.className = "drag-scrubber__fill";
  const valueEl = document.createElement("span");
  valueEl.className = "drag-scrubber__value";
  el.appendChild(fill);
  el.appendChild(valueEl);

  // Punto 132 (reporte del usuario): el ícono de reset solo se ve cuando el
  // valor actual difiere del default — si ya está en el default, no hay
  // nada que restablecer, y dejarlo siempre a la vista era ruido.
  let resetBtn: HTMLButtonElement | null = null;

  // Bug real (reporte del usuario): la unidad ("canciones", no solo "px"/
  // "ms") vivía DENTRO de la cajita de 88px junto al número — con una
  // unidad larga, el texto se envolvía en dos líneas adentro de una caja
  // pensada para una sola. Ahora la unidad es su propio <span>, afuera de
  // la caja arrastrable (que solo muestra el número) — más legible y sin
  // depender de que la caja crezca para acompañarla.
  function formatNumber(v: number): string {
    return v.toFixed(decimals);
  }
  function paint() {
    const pct = max > min ? (value - min) / (max - min) : 0;
    fill.style.width = `${Math.min(1, Math.max(0, pct)) * 100}%`;
    valueEl.textContent = formatNumber(value);
    if (resetBtn) {
      const atDefault = opts.defaultValue !== undefined && Math.abs(value - opts.defaultValue) < 1e-9;
      resetBtn.style.display = atDefault ? "none" : "flex";
    }
  }
  paint();

  function clampSnap(v: number): number {
    const snapped = Math.round(v / step) * step;
    return Math.min(max, Math.max(min, Number(snapped.toFixed(6))));
  }

  function showControls() {
    el.innerHTML = "";
    el.appendChild(fill);
    el.appendChild(valueEl);
    paint();
  }

  function startEditing() {
    const input = document.createElement("input");
    input.type = "number";
    input.value = String(value);
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    el.innerHTML = "";
    el.appendChild(input);
    input.focus();
    input.select();
    const commit = () => {
      const parsed = Number(input.value);
      if (!isNaN(parsed)) {
        value = clampSnap(parsed);
        opts.onChange(value);
      }
      showControls();
    };
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") input.blur();
      if (e.key === "Escape") showControls();
    });
  }

  let dragging = false;
  let movedEnough = false;
  let startX = 0;
  let startValue = value;
  const DRAG_THRESHOLD_PX = 3;
  const PX_PER_STEP = 4; // sensibilidad del arrastre

  el.addEventListener("pointerdown", (e) => {
    dragging = true;
    movedEnough = false;
    startX = e.clientX;
    startValue = value;
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) > DRAG_THRESHOLD_PX) movedEnough = true;
    if (!movedEnough) return;
    value = clampSnap(startValue + (dx / PX_PER_STEP) * step);
    paint();
    opts.onChange(value);
  });
  el.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    el.releasePointerCapture(e.pointerId);
    if (!movedEnough) startEditing();
  });

  function reset() {
    if (opts.defaultValue === undefined) return;
    value = clampSnap(opts.defaultValue);
    paint();
    opts.onChange(value);
  }
  opts.onReady?.({ reset });

  if (opts.defaultValue === undefined && !unit) return el;

  const wrap = document.createElement("div");
  wrap.className = "drag-scrubber-wrap";
  wrap.appendChild(el);

  if (unit) {
    const unitEl = document.createElement("span");
    unitEl.className = "drag-scrubber-unit";
    unitEl.textContent = unit.trim();
    wrap.appendChild(unitEl);
  }

  if (opts.defaultValue !== undefined) {
    resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "drag-scrubber-reset";
    resetBtn.title = `Restablecer (${formatNumber(opts.defaultValue)}${unit})`;
    resetBtn.innerHTML = icon("rotateCcw", 12);
    resetBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      reset();
    });
    wrap.appendChild(resetBtn);
    paint(); // ahora que resetBtn existe, decide si arranca visible u oculto
  }

  return wrap;
}
