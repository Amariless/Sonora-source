// Opciones de los modos "portada" y "negro" del modo cine. El mismo bloque se muestra dentro del modo cine
// (panel "Ajustar") y en Configuración → Modo cine: elige y se guarda al momento.
import {
  getCinemaSettings,
  saveCinemaSettings,
  type BlackStyle,
  type CinemaSettings,
  type CoverBackdrop,
  type CoverLayout,
  type CoverShape,
  type SpinSpeed,
} from "../lib/cinema-config";
import { reveal } from "../lib/reveal";
import { createColorPicker } from "./color-picker";

export type CinemaTunableMode = "cover" | "black";

/** Colores (fondo, mancha 1, mancha 2) de cada fondo de color del modo negro. "cover" = los de la canción. */
export const BLACK_PALETTES: Record<Exclude<BlackStyle, "black" | "custom">, [string, string, string]> = {
  cover: ["#07070a", "var(--cover-target, var(--color-accent))", "var(--cover-target-2, var(--color-accent-secondary))"],
  aurora: ["#040a10", "#21d3a0", "#5b4cf0"],
  sunset: ["#0e0608", "#f2663c", "#a8328c"],
  ocean: ["#03090f", "#1795d4", "#14c2b0"],
  forest: ["#050b07", "#3f9d55", "#b7a63a"],
  violet: ["#0a0612", "#8b5cf6", "#e255a1"],
};

const BLACK_LABELS: Record<BlackStyle, string> = {
  black: "Negro",
  cover: "De la portada",
  aurora: "Aurora",
  sunset: "Atardecer",
  ocean: "Océano",
  forest: "Bosque",
  violet: "Violeta",
  custom: "Mis colores",
};

/** Qué ajustes se pueden tocar en cada sitio: en el modo cine, los de cada rato; en Configuración, todos. */
export type CinemaOptionsPlace = "cinema" | "settings";

export type Choice<T extends string> = { value: T; label: string; art: string };

/** Fila de opciones con dibujo (una elegida); también la usa la pestaña del mini reproductor. */
export function choiceRow<T extends string>(label: string, current: T, choices: Choice<T>[], pick: (value: T) => void, swatches = false): HTMLElement {
  const row = document.createElement("div");
  row.className = "cine-opt";
  const title = document.createElement("div");
  title.className = "cine-opt__label";
  title.textContent = label;
  const group = document.createElement("div");
  group.className = swatches ? "cine-opt__choices cine-opt__choices--swatches" : "cine-opt__choices";
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", label);
  for (const choice of choices) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cine-opt__choice";
    btn.setAttribute("role", "radio");
    btn.title = choice.label;
    btn.dataset.value = choice.value;
    btn.innerHTML = `${choice.art}<span class="cine-opt__name">${choice.label}</span>`;
    btn.setAttribute("aria-checked", String(choice.value === current));
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      group.querySelectorAll("[role=radio]").forEach((other) => other.setAttribute("aria-checked", String(other === btn)));
      pick(choice.value);
    });
    group.appendChild(btn);
  }
  row.append(title, group);
  return row;
}

export function toggleRow(label: string, checked: boolean, change: (value: boolean) => void): HTMLElement {
  const row = document.createElement("label");
  row.className = "cine-opt cine-opt--toggle";
  row.innerHTML = `<span class="cine-opt__label">${label}</span><span class="switch"><input type="checkbox" /><span></span></span>`;
  const input = row.querySelector("input")!;
  input.checked = checked;
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("change", () => change(input.checked));
  return row;
}

// Dibujitos de cada opción (solo cajas: el color lo pone el CSS).
const LAYOUT_ART: Record<CoverLayout, string> = {
  center: `<span class="cine-thumb cine-thumb--center"><i></i></span>`,
  left: `<span class="cine-thumb cine-thumb--left"><i></i><b></b></span>`,
  right: `<span class="cine-thumb cine-thumb--right"><b></b><i></i></span>`,
};
const SHAPE_ART: Record<CoverShape, string> = {
  square: `<span class="cine-thumb cine-thumb--center"><i></i></span>`,
  round: `<span class="cine-thumb cine-thumb--center"><i class="is-round"></i></span>`,
  vinyl: `<span class="cine-thumb cine-thumb--center"><i class="is-vinyl"></i></span>`,
};
const BACKDROP_ART: Record<CoverBackdrop, string> = {
  blur: `<span class="cine-thumb cine-thumb--blur"></span>`,
  gradient: `<span class="cine-thumb cine-thumb--gradient"></span>`,
  black: `<span class="cine-thumb cine-thumb--black"></span>`,
};

/** Fila con un deslizador; `change` se llama mientras se arrastra (como mucho una vez por cuadro). */
export function sliderRow(label: string, value: number, min: number, max: number, unit: string, change: (value: number) => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "cine-opt cine-opt--slider";
  row.innerHTML = `<div class="cine-opt__head"><span class="cine-opt__label">${label}</span><output data-no-i18n>${value}${unit}</output></div><input type="range" min="${min}" max="${max}" step="1" value="${value}" aria-label="${label}" />`;
  const input = row.querySelector("input")!;
  const output = row.querySelector("output")!;
  let frame = 0;
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("input", () => {
    output.textContent = `${input.value}${unit}`;
    if (!frame) frame = requestAnimationFrame(() => ((frame = 0), change(Number(input.value))));
  });
  return row;
}

/** Los tres colores propios del modo negro: se toca uno y se elige debajo. */
function customColorsRow(colors: [string, string, string], change: (colors: [string, string, string]) => void): HTMLElement {
  const row = document.createElement("div");
  row.className = "cine-opt cine-colors";
  row.innerHTML = `<div class="cine-colors__tokens">${["Fondo", "Color 1", "Color 2"]
    .map((name, i) => `<button type="button" class="cine-colors__token" data-i="${i}" aria-expanded="false"><i style="background:${colors[i]}"></i><span>${name}</span></button>`)
    .join("")}</div><div class="cine-colors__picker"></div>`;
  const host = row.querySelector<HTMLDivElement>(".cine-colors__picker")!;
  host.style.display = "none";
  const picked = [...colors] as [string, string, string];
  let open = -1;
  let frame = 0;
  row.addEventListener("click", (e) => e.stopPropagation());
  row.querySelectorAll<HTMLButtonElement>(".cine-colors__token").forEach((token) => {
    token.addEventListener("click", () => {
      const i = Number(token.dataset.i);
      open = open === i ? -1 : i;
      row.querySelectorAll(".cine-colors__token").forEach((other) => other.setAttribute("aria-expanded", String(other === token && open === i)));
      if (open < 0) return reveal(host, false);
      host.replaceChildren(
        createColorPicker(picked[i]!, (hex) => {
          picked[i as 0 | 1 | 2] = hex;
          token.querySelector("i")!.style.background = hex;
          if (!frame) frame = requestAnimationFrame(() => ((frame = 0), change([...picked])));
        }).el
      );
      reveal(host, true);
    });
  });
  return row;
}

/** Arma las opciones de un modo. Guarda cada cambio con `saveCinemaSettings`. */
export function createCinemaModeOptions(mode: CinemaTunableMode, place: CinemaOptionsPlace): HTMLElement {
  const box = document.createElement("div");
  box.className = `cine-opts cine-opts--${place}`;
  const s = getCinemaSettings();
  const save = (patch: Partial<CinemaSettings>) => saveCinemaSettings(patch);

  if (mode === "black") {
    const motion = toggleRow("Colores en movimiento", s.blackMotion, (blackMotion) => save({ blackMotion }));
    motion.hidden = s.blackStyle === "black";
    const paintCustom = (colors: [string, string, string]) =>
      box.querySelector<HTMLElement>(".cine-swatch--custom")?.style.setProperty("background", `linear-gradient(135deg, ${colors[1]}, ${colors[2]})`);
    const custom = customColorsRow(s.blackColors, (blackColors) => {
      paintCustom(blackColors);
      save({ blackColors });
    });
    custom.hidden = s.blackStyle !== "custom";
    box.append(
      choiceRow<BlackStyle>(
        "Color del fondo",
        s.blackStyle,
        (Object.keys(BLACK_LABELS) as BlackStyle[]).map((value) => ({
          value,
          label: BLACK_LABELS[value],
          art: `<span class="cine-swatch cine-swatch--${value}"></span>`,
        })),
        (blackStyle) => {
          reveal(motion, blackStyle !== "black");
          reveal(custom, blackStyle === "custom");
          save({ blackStyle });
        },
        true
      ),
      custom,
      motion
    );
    paintCustom(s.blackColors);
    return box;
  }

  const speed = choiceRow<SpinSpeed>(
    "Velocidad de giro",
    s.spinSpeed,
    [
      { value: "slow", label: "Lenta", art: "" },
      { value: "normal", label: "Normal", art: "" },
      { value: "fast", label: "Rápida", art: "" },
    ],
    (spinSpeed) => save({ spinSpeed })
  );
  speed.hidden = s.coverShape === "square" || !s.coverSpin;
  const spin = toggleRow("Girar mientras suena", s.coverSpin, (coverSpin) => {
    reveal(speed, coverSpin);
    save({ coverSpin });
  });
  spin.hidden = s.coverShape === "square";
  box.append(
    choiceRow<CoverLayout>(
      "Diseño",
      s.coverLayout,
      [
        { value: "center", label: "Centrada", art: LAYOUT_ART.center },
        { value: "left", label: "Izquierda", art: LAYOUT_ART.left },
        { value: "right", label: "Derecha", art: LAYOUT_ART.right },
      ],
      (coverLayout) => save({ coverLayout })
    ),
    choiceRow<CoverShape>(
      "Forma",
      s.coverShape,
      [
        { value: "square", label: "Cuadrada", art: SHAPE_ART.square },
        { value: "round", label: "Redonda", art: SHAPE_ART.round },
        { value: "vinyl", label: "Vinilo", art: SHAPE_ART.vinyl },
      ],
      (coverShape) => {
        reveal(spin, coverShape !== "square");
        reveal(speed, coverShape !== "square" && getCinemaSettings().coverSpin);
        save({ coverShape });
      }
    ),
    spin,
    speed,
    sliderRow("Tamaño de la portada", s.coverScale, 25, 90, " %", (coverScale) => save({ coverScale })),
    choiceRow<CoverBackdrop>(
      "Fondo",
      s.coverBackdrop,
      [
        { value: "blur", label: "Difuminado", art: BACKDROP_ART.blur },
        { value: "gradient", label: "Degradado", art: BACKDROP_ART.gradient },
        { value: "black", label: "Negro", art: BACKDROP_ART.black },
      ],
      (coverBackdrop) => save({ coverBackdrop })
    )
  );
  if (place === "settings") box.append(toggleRow("Título y artista debajo de la portada", s.coverCaption, (coverCaption) => save({ coverCaption })));
  return box;
}
