import { api, type EqBand, type EqProfile } from "../lib/invoke";
import { icon } from "../lib/icons";
import { getPersistedEqProfile, savePersistedEqProfile, getPersistedEqActive, savePersistedEqActive } from "../lib/eq-store";

const TOOLTIP_DELAY_MS = 1200; // "1-2 segundos" pedido: quedamos en el medio
const BAND_MIN_DB = -12;
const BAND_MAX_DB = 12;
const BAND_STEP_DB = 0.5;

// Punto 20/23: rango de frecuencias que se dibuja en la curva — el rango
// audible completo, como cualquier ecualizador de verdad.
const CURVE_MIN_HZ = 20;
const CURVE_MAX_HZ = 20000;
const CURVE_MAX_DB = 15; // tope visual de la escala (las bandas van hasta 12dB + preamp)

function log10(n: number) {
  return Math.log(n) / Math.LN10;
}

const TOOLTIP_WIDTH_PX = 220;
const TOOLTIP_VIEWPORT_MARGIN_PX = 8;

// Punto 13 (ronda C): `.tooltip-bubble` es `position: fixed` (ver
// global.css) — su `left`/`top` hay que ponérselos a mano acá, centrados
// sobre el anchor real (la banda) pero recortados para que la burbuja de
// 220px nunca se salga por los bordes de la ventana, sin importar cuán
// cerca del borde del panel esté esa banda en particular.
function positionTooltip(bubble: HTMLElement, anchorEl: HTMLElement) {
  const rect = anchorEl.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const half = TOOLTIP_WIDTH_PX / 2;
  const clampedCenterX = Math.min(
    Math.max(centerX, TOOLTIP_VIEWPORT_MARGIN_PX + half),
    window.innerWidth - TOOLTIP_VIEWPORT_MARGIN_PX - half
  );
  bubble.style.left = `${clampedCenterX}px`;
  bubble.style.top = `${rect.top - 10}px`;
}

/// Punto 23: aproximación visual de la respuesta en frecuencia resultante
/// (no es la matemática exacta del filtro biquad que corre en Rust — para
/// eso habría que evaluar la función de transferencia real — pero es la
/// misma técnica de "campana" en escala logarítmica que usan la mayoría de
/// los ecualizadores visuales, y reacciona en la dirección y forma
/// correctas a cada banda). Sirve para que alguien sin experiencia VEA lo
/// que le está haciendo a la señal en vez de mirar números sueltos.
function responseAtHz(hz: number, preampDb: number, bands: EqBand[]): number {
  let total = preampDb;
  for (const band of bands) {
    if (band.gain_db === 0) continue;
    const distanceOctaves = log10(hz / band.hz) / log10(2);
    // Q más alto = campana más angosta. El factor 1.4 deja el ancho visual
    // parecido al del filtro real para valores de Q típicos (0.3–3).
    const width = 1.4 / Math.max(0.1, band.q);
    total += band.gain_db * Math.exp(-(distanceOctaves * distanceOctaves) / (2 * width * width));
  }
  return total;
}

function drawCurve(canvas: HTMLCanvasElement, profile: EqProfile | null, bypassed: boolean) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const styles = getComputedStyle(document.documentElement);
  const accent = styles.getPropertyValue("--color-accent").trim() || "#e8a33d";
  const border = styles.getPropertyValue("--color-border").trim() || "#33343a";
  const textSecondary = styles.getPropertyValue("--color-text-secondary").trim() || "#9a9a9f";
  // El contexto 2D de <canvas> no entiende var(...) en `font` — a
  // diferencia del CSS normal, necesita el nombre de fuente ya resuelto.
  const monoFont = (styles.getPropertyValue("--font-mono").trim() || "monospace").split(",")[0].trim();

  const minLog = log10(CURVE_MIN_HZ);
  const maxLog = log10(CURVE_MAX_HZ);
  const xForHz = (hz: number) => ((log10(hz) - minLog) / (maxLog - minLog)) * w;
  const yForDb = (db: number) => h / 2 - (db / CURVE_MAX_DB) * (h / 2 - 4);

  // Líneas de referencia: 0dB (marcada) + grilla de frecuencias típicas.
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  [30, 100, 300, 1000, 3000, 10000].forEach((hz) => {
    const x = xForHz(hz);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
    ctx.fillStyle = textSecondary;
    ctx.font = `9px ${monoFont}`;
    ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, x + 3, h - 4);
  });
  ctx.strokeStyle = border;
  ctx.beginPath();
  ctx.moveTo(0, yForDb(0));
  ctx.lineTo(w, yForDb(0));
  ctx.stroke();

  if (!profile) return;

  const points: [number, number][] = [];
  const steps = 160;
  for (let i = 0; i <= steps; i++) {
    const hz = Math.pow(10, minLog + ((maxLog - minLog) * i) / steps);
    const db = bypassed ? 0 : responseAtHz(hz, profile.preamp_db, profile.bands);
    points.push([xForHz(hz), yForDb(db)]);
  }

  // Área rellena bajo la curva (encima de 0dB) para que se lea de un
  // vistazo dónde se está reforzando vs. recortando, no solo la línea.
  ctx.beginPath();
  ctx.moveTo(points[0][0], yForDb(0));
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.lineTo(points[points.length - 1][0], yForDb(0));
  ctx.closePath();
  ctx.fillStyle = bypassed ? "transparent" : `color-mix(in srgb, ${accent} 18%, transparent)`;
  ctx.fill();

  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.strokeStyle = bypassed ? textSecondary : accent;
  ctx.lineWidth = 2;
  ctx.stroke();
}

/// Punto 2/21 (décima ronda), bug real: la versión anterior usaba un
/// <input type="range"> con `-webkit-appearance: slider-vertical` — en la
/// práctica, dentro de este layout (flex column dentro de un panel con
/// scroll) Chromium le da al input una caja de arrastre real MUCHO más
/// baja que los 160px pedidos por CSS (una rareza conocida del control
/// nativo vertical, que no siempre respeta `height` como esperarías), así
/// que un clic cualquiera ya cubría todo el recorrido y saltaba directo al
/// mínimo. En vez de pelear con esa rareza, esto es un slider vertical
/// HECHO A MANO (mismo patrón que ya usa el dial de volumen de la barra de
/// reproducción) — control total sobre alto real y área de clic, sin
/// depender de cómo cada motor interprete un input nativo en vertical.
function createBandSlider(
  initialDb: number,
  onChange: (db: number) => void
): { el: HTMLDivElement; setValue: (db: number) => void } {
  const el = document.createElement("div");
  el.className = "eq-band__hitarea";
  el.innerHTML = `
    <div class="eq-band__track"></div>
    <div class="eq-band__center-line"></div>
    <div class="eq-band__fill"></div>
    <div class="eq-band__thumb"></div>
  `;
  const fill = el.querySelector<HTMLDivElement>(".eq-band__fill")!;
  const thumb = el.querySelector<HTMLDivElement>(".eq-band__thumb")!;

  function paint(db: number) {
    const frac = (BAND_MAX_DB - db) / (BAND_MAX_DB - BAND_MIN_DB); // 0 arriba (+12), 1 abajo (-12)
    thumb.style.top = `${frac * 100}%`;
    if (db >= 0) {
      const zeroFrac = 0.5;
      fill.style.top = `${frac * 100}%`;
      fill.style.height = `${(zeroFrac - frac) * 100}%`;
    } else {
      fill.style.top = `50%`;
      fill.style.height = `${(frac - 0.5) * 100}%`;
    }
  }

  function dbFromClientY(clientY: number): number {
    const rect = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    const raw = BAND_MAX_DB - frac * (BAND_MAX_DB - BAND_MIN_DB);
    const stepped = Math.round(raw / BAND_STEP_DB) * BAND_STEP_DB;
    return Math.min(BAND_MAX_DB, Math.max(BAND_MIN_DB, stepped));
  }

  let dragging = false;
  el.addEventListener("pointerdown", (e) => {
    dragging = true;
    el.setPointerCapture(e.pointerId);
    const db = dbFromClientY(e.clientY);
    paint(db);
    onChange(db);
  });
  el.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const db = dbFromClientY(e.clientY);
    paint(db);
    onChange(db);
  });
  const endDrag = () => (dragging = false);
  el.addEventListener("pointerup", endDrag);
  el.addEventListener("pointercancel", endDrag);

  paint(initialDb);
  return { el, setValue: paint };
}

export function renderEqualizerPage(container: HTMLElement, onClose?: () => void) {
  container.innerHTML = `
    <div class="eq-header">
      <h1>Ecualizador</h1>
      <label class="eq-header__bypass" title="Desactivalo para escuchar la señal sin procesar">
        <input type="checkbox" id="eq-bypass" checked />
        <span>Activo</span>
      </label>
      <div class="eq-header__spacer"></div>
      ${onClose ? `<button class="eq-header__close" id="eq-close-btn" title="Cerrar" aria-label="Cerrar">✕</button>` : ""}
    </div>

    <div class="eq-body" id="eq-body">
      <div style="display:grid; grid-template-columns: 1fr 1fr; gap:20px; margin-bottom: 20px;">
        <div class="panel">
          <h2>Presets por género</h2>
          <select id="genre-preset-select" style="width:100%; padding:8px; background:var(--color-bg);
            border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);"></select>
        </div>
        <div class="panel">
          <h2>Perfil por auricular (AutoEq)</h2>
          <div class="eq-headphone-combo" id="headphone-combo">
            <button type="button" class="eq-headphone-combo__trigger" id="headphone-combo-trigger">
              <span id="headphone-combo-label">Elegir auricular…</span>
              ${icon("chevronDown", 14)}
            </button>
            <div class="eq-headphone-combo__menu" id="headphone-combo-menu">
              <div class="eq-headphone-combo__search">
                ${icon("search", 14)}
                <input id="headphone-search" placeholder="Buscar (ej. Sony WH-1000XM4)..." autocomplete="off" />
              </div>
              <div class="eq-headphone-combo__list" id="headphone-combo-list"></div>
            </div>
          </div>
          <label style="display:flex; align-items:center; gap:8px; margin-top:12px; cursor:pointer; font-size:12.5px; color:var(--color-text-secondary);">
            <input type="checkbox" id="auto-switch-device" />
            <span>Cambiar automáticamente de perfil según el dispositivo de salida conectado</span>
          </label>
        </div>
      </div>

      <div class="panel" style="margin-bottom:20px;">
        <div class="eq-curve-header">
          <h2 style="margin:0;">Respuesta en frecuencia</h2>
          <span class="eq-curve-header__hint">Así queda el sonido con estos ajustes. Más arriba de la línea es más fuerte, más abajo es más suave.</span>
        </div>
        <canvas class="eq-curve" id="eq-curve"></canvas>
      </div>

      <div class="panel">
        <div class="eq-bands-header">
          <h2 style="margin:0;">Bandas (manual)</h2>
          <div class="eq-bands-header__controls">
            <div class="eq-preamp">
              <span class="eq-preamp__label">Preamp</span>
              <input type="range" id="eq-preamp-slider" min="-12" max="12" step="0.5" value="0" />
              <span class="eq-preamp__value" id="eq-preamp-value">0.0dB</span>
            </div>
            <button class="btn-secondary" id="eq-reset-btn" title="Vuelve todas las bandas y el preamp a 0dB" aria-label="Restablecer">${icon("rotateCcw", 15)}</button>
          </div>
        </div>
        <div class="eq-bands" id="eq-bands"></div>
      </div>
    </div>
  `;

  if (onClose) {
    container.querySelector<HTMLButtonElement>("#eq-close-btn")!.addEventListener("click", (e) => {
      e.stopPropagation();
      onClose();
    });
  }

  const eqBody = container.querySelector<HTMLDivElement>("#eq-body")!;
  const bandsContainer = container.querySelector<HTMLDivElement>("#eq-bands")!;
  const genreSelect = container.querySelector<HTMLSelectElement>("#genre-preset-select")!;
  const headphoneCombo = container.querySelector<HTMLDivElement>("#headphone-combo")!;
  const headphoneComboTrigger = container.querySelector<HTMLButtonElement>("#headphone-combo-trigger")!;
  const headphoneComboLabel = container.querySelector<HTMLSpanElement>("#headphone-combo-label")!;
  const headphoneComboList = container.querySelector<HTMLDivElement>("#headphone-combo-list")!;
  const headphoneSearch = container.querySelector<HTMLInputElement>("#headphone-search")!;
  const bypassCheckbox = container.querySelector<HTMLInputElement>("#eq-bypass")!;
  const autoSwitchCheckbox = container.querySelector<HTMLInputElement>("#auto-switch-device")!;
  const curveCanvas = container.querySelector<HTMLCanvasElement>("#eq-curve")!;
  const preampSlider = container.querySelector<HTMLInputElement>("#eq-preamp-slider")!;
  const preampValue = container.querySelector<HTMLSpanElement>("#eq-preamp-value")!;
  const resetBtn = container.querySelector<HTMLButtonElement>("#eq-reset-btn")!;

  let currentProfile: EqProfile | null = null;

  function redrawCurve() {
    drawCurve(curveCanvas, currentProfile, !bypassCheckbox.checked);
  }

  // Punto 4 (décima ronda): antes esto era un panel aparte ("Ecualizador
  // activo") — ahora es un check chiquito al lado del título, y cuando
  // está desactivado el resto del panel se ve en gris y no se puede tocar
  // (en vez de solo dejar de aplicarse en silencio).
  function syncBypassStyle() {
    eqBody.classList.toggle("eq-body--disabled", !bypassCheckbox.checked);
    eqBody.setAttribute("aria-disabled", bypassCheckbox.checked ? "false" : "true");
  }
  // Punto (ronda H): antes este checkbox siempre arrancaba tildado (el
  // HTML lo trae fijo así) y nunca se guardaba — la app "olvidaba" si el
  // usuario lo había apagado. Ahora arranca reflejando lo último elegido.
  bypassCheckbox.checked = getPersistedEqActive();
  api.setEqBypass(!bypassCheckbox.checked);
  bypassCheckbox.addEventListener("change", () => {
    api.setEqBypass(!bypassCheckbox.checked);
    savePersistedEqActive(bypassCheckbox.checked);
    syncBypassStyle();
    redrawCurve();
  });
  syncBypassStyle();

  autoSwitchCheckbox.checked = localStorage.getItem("sonora:eqAutoSwitch") === "true";
  autoSwitchCheckbox.addEventListener("change", () => {
    localStorage.setItem("sonora:eqAutoSwitch", String(autoSwitchCheckbox.checked));
  });

  function renderBandSliders(profile: EqProfile, explanations: [number, string][]) {
    bandsContainer.innerHTML = "";
    profile.bands.forEach((band: EqBand, i: number) => {
      const explanation = explanations.find(([hz]) => Math.abs(hz - band.hz) < 1)?.[1] ?? "";
      const wrapper = document.createElement("div");
      wrapper.className = "eq-band";

      const gainLabel = document.createElement("span");
      gainLabel.className = "eq-band__gain";
      gainLabel.id = `gain-${i}`;
      gainLabel.textContent = `${band.gain_db.toFixed(1)}dB`;
      gainLabel.classList.toggle("eq-band__gain--active", band.gain_db !== 0);

      const tw = document.createElement("div");
      tw.className = "tooltip-wrapper";
      const bubble = document.createElement("div");
      bubble.className = "tooltip-bubble";
      bubble.textContent = explanation;
      tw.appendChild(bubble);

      const { el: sliderEl } = createBandSlider(band.gain_db, (db) => {
        band.gain_db = db;
        gainLabel.textContent = `${db.toFixed(1)}dB`;
        gainLabel.classList.toggle("eq-band__gain--active", db !== 0);
        if (currentProfile) {
          api.applyEqProfile(currentProfile);
          savePersistedEqProfile(currentProfile);
        }
        redrawCurve();
      });
      tw.appendChild(sliderEl);

      let hoverTimer: number | undefined;
      sliderEl.addEventListener("mouseenter", () => {
        hoverTimer = window.setTimeout(() => {
          positionTooltip(bubble, sliderEl);
          tw.classList.add("is-visible");
        }, TOOLTIP_DELAY_MS);
      });
      sliderEl.addEventListener("mouseleave", () => {
        window.clearTimeout(hoverTimer);
        tw.classList.remove("is-visible");
      });

      const hzLabel = document.createElement("span");
      hzLabel.className = "eq-band__hz";
      hzLabel.textContent = `${band.hz >= 1000 ? (band.hz / 1000).toFixed(1) + "k" : band.hz}Hz`;

      wrapper.append(gainLabel, tw, hzLabel);
      bandsContainer.appendChild(wrapper);
    });
  }

  preampSlider.addEventListener("input", () => {
    if (!currentProfile) return;
    currentProfile.preamp_db = parseFloat(preampSlider.value);
    preampValue.textContent = `${currentProfile.preamp_db.toFixed(1)}dB`;
    api.applyEqProfile(currentProfile);
    savePersistedEqProfile(currentProfile);
    redrawCurve();
  });

  resetBtn.addEventListener("click", () => {
    if (!currentProfile) return;
    currentProfile.preamp_db = 0;
    currentProfile.bands.forEach((b) => (b.gain_db = 0));
    preampSlider.value = "0";
    preampValue.textContent = "0.0dB";
    renderBandSliders(currentProfile, currentExplanations);
    api.applyEqProfile(currentProfile);
    savePersistedEqProfile(currentProfile);
    redrawCurve();
  });

  window.addEventListener("resize", redrawCurve);

  let currentExplanations: [number, string][] = [];

  async function init() {
    const [genrePresets, headphoneProfiles, explanations] = await Promise.all([
      api.getEqGenrePresets(),
      api.getHeadphoneEqProfiles(),
      api.getEqBandExplanations(),
    ]);
    currentExplanations = explanations;

    genreSelect.innerHTML = genrePresets
      .map((p, i) => `<option value="${i}">${p.name}</option>`)
      .join("");

    // Punto 12 (ronda C): con miles de perfiles reales de AutoEq, ni el
    // <select> gigante original ni el <input list="..."> (autocompletado
    // nativo, incómodo de recorrer) alcanzaban — esto es un combobox
    // propio: un botón que despliega un menú con el filtro arriba y la
    // lista completa (ya filtrada) abajo, para poder tanto buscar como
    // simplemente explorar todo lo que hay.
    const sortedHeadphoneProfiles = headphoneProfiles.slice().sort((a, b) => a.name.localeCompare(b.name));

    function applyProfile(profile: EqProfile) {
      currentProfile = structuredClone(profile);
      renderBandSliders(currentProfile, currentExplanations);
      preampSlider.value = String(currentProfile.preamp_db);
      preampValue.textContent = `${currentProfile.preamp_db.toFixed(1)}dB`;
      api.applyEqProfile(currentProfile);
      savePersistedEqProfile(currentProfile);
      redrawCurve();
    }

    function renderHeadphoneList(filter: string) {
      const q = filter.trim().toLowerCase();
      const matches = q ? sortedHeadphoneProfiles.filter((p) => p.name.toLowerCase().includes(q)) : sortedHeadphoneProfiles;
      if (matches.length === 0) {
        headphoneComboList.innerHTML = `<div class="eq-headphone-combo__empty">Sin resultados.</div>`;
        return;
      }
      headphoneComboList.innerHTML = matches
        .map((p, i) => `<button type="button" class="eq-headphone-combo__item" data-idx="${i}">${p.name}</button>`)
        .join("");
      headphoneComboList.querySelectorAll<HTMLButtonElement>(".eq-headphone-combo__item").forEach((btn, i) => {
        btn.addEventListener("click", () => selectHeadphoneProfile(matches[i]));
      });
    }

    function openHeadphoneMenu() {
      headphoneCombo.classList.add("is-open");
      headphoneSearch.value = "";
      renderHeadphoneList("");
      headphoneSearch.focus();
    }
    function closeHeadphoneMenu() {
      headphoneCombo.classList.remove("is-open");
    }
    function selectHeadphoneProfile(profile: EqProfile) {
      headphoneComboLabel.textContent = profile.name;
      closeHeadphoneMenu();
      applyProfile(profile);
    }
    headphoneComboTrigger.addEventListener("click", () => {
      if (headphoneCombo.classList.contains("is-open")) closeHeadphoneMenu();
      else openHeadphoneMenu();
    });
    headphoneSearch.addEventListener("input", () => renderHeadphoneList(headphoneSearch.value));
    document.addEventListener("click", (e) => {
      if (!headphoneCombo.contains(e.target as Node)) closeHeadphoneMenu();
    });
    headphoneCombo.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeHeadphoneMenu();
        headphoneComboTrigger.focus();
      } else if (e.key === "Enter") {
        const firstMatch = headphoneComboList.querySelector<HTMLButtonElement>(".eq-headphone-combo__item");
        firstMatch?.click();
      }
    });

    // Punto (ronda H): antes esto aplicaba el primer preset de género
    // SIEMPRE al abrir el panel, sin importar qué hubiera elegido antes el
    // usuario — de ahí la sensación de que el ecualizador "no se acuerda
    // de nada". Si hay un perfil guardado de una sesión anterior, arranca
    // ahí (y si coincide por nombre con un auricular o preset conocido,
    // queda reflejado en el selector correspondiente en vez de mostrar
    // "Elegir auricular…" con otro perfil ya puesto).
    const persisted = getPersistedEqProfile();
    if (persisted) {
      const matchingHeadphone = sortedHeadphoneProfiles.find((p) => p.name === persisted.name);
      const matchingGenreIdx = genrePresets.findIndex((p) => p.name === persisted.name);
      if (matchingHeadphone) headphoneComboLabel.textContent = matchingHeadphone.name;
      else if (matchingGenreIdx >= 0) genreSelect.value = String(matchingGenreIdx);
      else headphoneComboLabel.textContent = persisted.name || "Personalizado";
      applyProfile(persisted);
    } else {
      applyProfile(genrePresets[0]);
    }

    genreSelect.addEventListener("change", () => {
      headphoneComboLabel.textContent = "Elegir auricular…";
      applyProfile(genrePresets[Number(genreSelect.value)]);
    });
  }

  init();
}
