/// Color wheel real (no un <input type="color"> del navegador): un disco
/// donde el ángulo es el matiz (hue) y la distancia al centro es la
/// saturación, más un slider aparte para la luminosidad. Pensado para
/// personalizar temas nativos sin tocar código (punto 43).

export interface ColorWheelHandle {
  el: HTMLElement;
  setHex: (hex: string) => void;
  getHex: () => string;
  /// Hallazgo 1 (auditoría): saca los dos listeners de `window` que
  /// `createColorWheel` deja puestos (mousemove/mouseup, para arrastrar el
  /// disco incluso si el mouse sale del canvas) — sin llamar esto al cerrar
  /// el diálogo que la creó, quedan vivos para siempre, uno por cada rueda
  /// abierta (hasta 8 por apertura de "Personalizar tema").
  destroy: () => void;
}

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const toHex = (x: number) =>
    Math.round(255 * x)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(f(0))}${toHex(f(8))}${toHex(f(4))}`;
}

function hexToHsl(hex: string): [number, number, number] {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    switch (max) {
      case r:
        h = ((g - b) / d) % 6;
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
    }
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, s * 100, l * 100];
}

export function createColorWheel(initialHex = "#e8a33d", onChange?: (hex: string) => void): ColorWheelHandle {
  const size = 160;
  const radius = size / 2;

  const wrapper = document.createElement("div");
  wrapper.className = "color-wheel";
  wrapper.innerHTML = `
    <canvas width="${size}" height="${size}" class="color-wheel__canvas"></canvas>
    <div class="color-wheel__cursor"></div>
    <input type="range" min="0" max="100" value="50" class="color-wheel__lightness" />
    <div class="color-wheel__preview"></div>
  `;

  const canvas = wrapper.querySelector<HTMLCanvasElement>(".color-wheel__canvas")!;
  const cursor = wrapper.querySelector<HTMLDivElement>(".color-wheel__cursor")!;
  const lightnessSlider = wrapper.querySelector<HTMLInputElement>(".color-wheel__lightness")!;
  const preview = wrapper.querySelector<HTMLDivElement>(".color-wheel__preview")!;
  const ctx = canvas.getContext("2d")!;

  let hue = 30;
  let sat = 70;
  let light = 55;

  function drawWheel() {
    const imgData = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - radius;
        const dy = y - radius;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const idx = (y * size + x) * 4;
        if (dist <= radius) {
          const angle = (Math.atan2(dy, dx) * 180) / Math.PI + 180;
          const s = Math.min(100, (dist / radius) * 100);
          const hex = hslToHex(angle, s, light);
          imgData.data[idx] = parseInt(hex.slice(1, 3), 16);
          imgData.data[idx + 1] = parseInt(hex.slice(3, 5), 16);
          imgData.data[idx + 2] = parseInt(hex.slice(5, 7), 16);
          imgData.data[idx + 3] = 255;
        } else {
          imgData.data[idx + 3] = 0;
        }
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  function updateCursorPosition() {
    const angleRad = ((hue - 180) * Math.PI) / 180;
    const dist = (sat / 100) * radius;
    const x = radius + dist * Math.cos(angleRad);
    const y = radius + dist * Math.sin(angleRad);
    cursor.style.left = `${x}px`;
    cursor.style.top = `${y}px`;
  }

  function emitChange() {
    const hex = hslToHex(hue, sat, light);
    preview.style.background = hex;
    onChange?.(hex);
  }

  function pickFromEvent(clientX: number, clientY: number) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left - radius;
    const y = clientY - rect.top - radius;
    const dist = Math.min(radius, Math.sqrt(x * x + y * y));
    hue = (Math.atan2(y, x) * 180) / Math.PI + 180;
    sat = (dist / radius) * 100;
    updateCursorPosition();
    emitChange();
  }

  let dragging = false;
  canvas.addEventListener("mousedown", (e) => {
    dragging = true;
    pickFromEvent(e.clientX, e.clientY);
  });
  const onWindowMouseMove = (e: MouseEvent) => {
    if (dragging) pickFromEvent(e.clientX, e.clientY);
  };
  const onWindowMouseUp = () => (dragging = false);
  window.addEventListener("mousemove", onWindowMouseMove);
  window.addEventListener("mouseup", onWindowMouseUp);

  lightnessSlider.addEventListener("input", () => {
    light = Number(lightnessSlider.value);
    drawWheel();
    emitChange();
  });

  drawWheel();

  const handle: ColorWheelHandle = {
    el: wrapper,
    setHex: (hex: string) => {
      const [h, s, l] = hexToHsl(hex);
      hue = h;
      sat = s;
      light = l;
      lightnessSlider.value = String(Math.round(l));
      drawWheel();
      updateCursorPosition();
      preview.style.background = hex;
    },
    getHex: () => hslToHex(hue, sat, light),
    destroy: () => {
      window.removeEventListener("mousemove", onWindowMouseMove);
      window.removeEventListener("mouseup", onWindowMouseUp);
    },
  };
  handle.setHex(initialHex);
  return handle;
}
