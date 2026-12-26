import { api } from "./invoke";
import { isSoftwareGpu } from "./gpu";

// Modo ligero: sin desenfoques, sin animaciones que no paran y con los fondos quietos. Se prende solo en equipos
// modestos (pocos núcleos, poca memoria o dibujo sin tarjeta gráfica) y se puede forzar en Configuración → Apariencia.
const KEY = "sonora:performanceMode";
const PROBE_KEY = "sonora:perfProbe";

export type PerformanceSetting = "auto" | "light" | "full";

export function getPerformanceSetting(): PerformanceSetting {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "full" ? v : "auto";
}

export function setPerformanceSetting(v: PerformanceSetting) {
  if (v === "auto") localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, v);
  void applyPerformanceMode();
}

/** ¿Hay que ir ligero? Resultado de la última evaluación (se calcula en `applyPerformanceMode`). */
export function isLightMode(): boolean {
  return document.body.classList.contains("is-light");
}

interface Probe {
  light: boolean;
  why: string;
}

/** Evalúa el equipo una vez y lo recuerda: crear un contexto WebGL de prueba cuesta ~100 ms en un equipo lento. */
async function probe(): Promise<Probe> {
  try {
    const saved = JSON.parse(localStorage.getItem(PROBE_KEY) ?? "null") as (Probe & { at: number }) | null;
    if (saved && Date.now() - saved.at < 7 * 864e5) return saved;
  } catch {
    /* se vuelve a medir */
  }
  // Los núcleos y la memoria los lee Rust: respeta los límites de la máquina virtual o del contenedor.
  const info = await api.getMachineInfo().catch(() => null);
  const cores = info?.cores ?? (navigator.hardwareConcurrency || 4);
  let why = "";
  if (cores <= 2) why = `${cores} núcleos`;
  else if (info?.ramMb && info.ramMb <= 4096) why = `${info.ramMb} MB de memoria`;
  else if (info?.softwareGpu || isSoftwareGpu()) why = "dibujo sin tarjeta gráfica";
  const result = { light: !!why, why, at: Date.now() };
  try {
    localStorage.setItem(PROBE_KEY, JSON.stringify(result));
  } catch {
    /* sin almacenamiento: se vuelve a medir la próxima vez */
  }
  return result;
}

/** Lo que elige «Automático» en este equipo: `true` = modo ligero. */
export const autoIsLight = () => probe().then((p) => p.light);

/** Pone o quita `is-light` (y `is-software-render`, que ya abarata el modo cine y los visualizadores). */
export async function applyPerformanceMode(): Promise<void> {
  const setting = getPerformanceSetting();
  // Rust elige el dibujo (y si la ventana es opaca) ANTES de crear la ventana: se le avisa para el próximo arranque.
  void api.setPerformanceMode(setting).catch(() => {});
  let light = setting === "light";
  if (setting === "auto") light = (await probe()).light;
  const forcedSoftware = (await api.getRenderMode().catch(() => "gpu")) === "software";
  document.body.classList.toggle("is-light", light);
  document.body.classList.toggle("is-software-render", light || forcedSoftware || isSoftwareGpu());
  window.dispatchEvent(new Event("sonora:performance-changed"));
}

export function installPerformanceMode() {
  void applyPerformanceMode();
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) void applyPerformanceMode();
  });
}
