import { tr } from "../lib/i18n";
import { icon } from "../lib/icons";

// Punto (pedido del usuario): Ctrl+Z revierte el ÚLTIMO scrubber tocado —
// estas cajitas de arrastre no reciben foco de teclado normal (no hay uno
// "activo" al que atarle un listener propio con sentido), así que se
// comparte un único listener global entre todas las instancias, apuntando
// siempre al cambio más reciente de CUALQUIERA de ellas. Un solo Ctrl+Z
// por cambio (no cicla) — para deshacer varios pasos hay que volver a
// tocar el control de nuevo.
let lastRevert: (() => void) | null = null;
let globalUndoListenerInstalled = false;
function ensureGlobalUndoListener() {
  if (globalUndoListenerInstalled) return;
  globalUndoListenerInstalled = true;
  window.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z" || !lastRevert) return;
    // No interceptar si el foco está en un campo de texto de verdad (ej.
    // este mismo control en su modo "escribir el valor", u otro input
    // cualquiera) — ahí Ctrl+Z tiene que deshacer texto, no el slider.
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) return;
    e.preventDefault();
    const revert = lastRevert;
    lastRevert = null;
    revert();
  });
}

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
  ensureGlobalUndoListener();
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
      // Conserva su hueco: al aparecer no corre la caja que se está arrastrando.
      resetBtn.style.visibility = atDefault ? "hidden" : "visible";
    }
  }
  paint();

  function clampSnap(v: number): number {
    const snapped = Math.round(v / step) * step;
    return Math.min(max, Math.max(min, Number(snapped.toFixed(6))));
  }

  // Mientras se escribe el valor, los clics dentro de la cajita son del <input>: sin esto, el
  // pointerdown/up del contenedor volvía a armar el campo y dejaba TODO seleccionado otra vez
  // (no se podía poner el cursor ni quitar la selección).
  let editing = false;

  function showControls() {
    editing = false;
    el.innerHTML = "";
    el.appendChild(fill);
    el.appendChild(valueEl);
    paint();
  }

  function startEditing() {
    if (editing) return;
    editing = true;
    const valueBeforeEdit = value;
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
        if (value !== valueBeforeEdit) {
          lastRevert = () => {
            value = valueBeforeEdit;
            paint();
            opts.onChange(value);
          };
        }
        opts.onChange(value);
      }
      showControls();
    };
    input.addEventListener("blur", commit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") input.blur();
      // Hallazgo 9 (auditoría): al remover el <input> del DOM (dentro de
      // showControls(), vía el innerHTML = "" de más abajo) el navegador le
      // dispara un blur sincrónico — sin sacar este listener ANTES, ese
      // blur llamaba a commit() con el texto que el usuario había escrito
      // (y quería descartar), aplicando el cambio igual a pesar de Escape.
      if (e.key === "Escape") {
        input.removeEventListener("blur", commit);
        showControls();
      }
    });
  }

  let dragging = false;
  let movedEnough = false;
  let startX = 0;
  let startValue = value;
  const DRAG_THRESHOLD_PX = 3;
  const PX_PER_STEP = 4; // sensibilidad del arrastre

  el.addEventListener("pointerdown", (e) => {
    if (editing || e.target instanceof HTMLInputElement) return;
    dragging = true;
    movedEnough = false;
    startX = e.clientX;
    startValue = value;
    // Se fija ACÁ (antes de saber si el arrastre termina moviendo algo de
    // verdad) para que Ctrl+Z siempre apunte al valor de antes de este
    // gesto puntual — si no se mueve nada, revertir es un no-op inocuo.
    const beforeThisChange = value;
    lastRevert = () => {
      value = beforeThisChange;
      paint();
      opts.onChange(value);
    };
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    if (Math.abs(dx) > DRAG_THRESHOLD_PX) movedEnough = true;
    if (!movedEnough) return;
    // Punto (pedido del usuario): con Shift apretado, el arrastre se
    // vuelve más lento/preciso — mismo criterio que Blender y varios
    // editores 3D para ajustar valores finos sin tener que soltar y volver
    // a escribir el número a mano.
    const sensitivity = e.shiftKey ? PX_PER_STEP * 6 : PX_PER_STEP;
    value = clampSnap(startValue + (dx / sensitivity) * step);
    paint();
    opts.onChange(value);
  });
  el.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    el.releasePointerCapture(e.pointerId);
    if (!movedEnough) startEditing();
  });
  // Hallazgo 8 (auditoría): un arrastre cancelado por el sistema (ej. una
  // notificación del SO, alt-tab, el navegador decidiendo que este puntero
  // ya no es válido) nunca disparaba "pointerup" — sin este handler,
  // `dragging` se quedaba en `true` para siempre y el control quedaba
  // "trabado" reaccionando a cualquier `pointermove` futuro que compartiera
  // el mismo elemento. Mismo criterio que side-panel.ts (el resize handle
  // del panel lateral) para su propio arrastre. A diferencia de pointerup,
  // esto NO cuenta como un clic (no abre el editor) — es un gesto abortado,
  // no uno completado.
  el.addEventListener("pointercancel", (e) => {
    if (!dragging) return;
    dragging = false;
    el.releasePointerCapture(e.pointerId);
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
    resetBtn.title = `${tr("Restablecer")} (${formatNumber(opts.defaultValue)}${unit ? unit.replace(unit.trim(), tr(unit.trim())) : ""})`;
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
