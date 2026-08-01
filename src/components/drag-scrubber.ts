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

  function format(v: number): string {
    return `${v.toFixed(decimals)}${unit}`;
  }
  function paint() {
    const pct = max > min ? (value - min) / (max - min) : 0;
    fill.style.width = `${Math.min(1, Math.max(0, pct)) * 100}%`;
    valueEl.textContent = format(value);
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

  return el;
}
