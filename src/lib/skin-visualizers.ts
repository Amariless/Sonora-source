// Los visualizadores de Sonora dentro de las skins de Windows Media Player (apagado de fábrica). La skin está en una
// página aislada sin acceso a nada: aquí se dibuja el visualizador y se le pasa cada cuadro ya pintado.
import { api } from "./invoke";
import { createLightAnalyzer, LIGHT_VIZ, type LightViz } from "./light-viz";
import { ALL_VISUALIZER_PACKS, VISUALIZER_PACK_LABELS, type VisualizerPackId } from "./visualizer-packs-config";
import { getCinemaState } from "./cinema-config";
import type { PoolFilter } from "./visualizer-pool";
import { getBlacklistedPresets, getLikedPresets, presetReactivity } from "./visualizer-prefs";

export type SkinVizMode = "off" | "favorites" | "packs" | "all";
export interface SkinVizConfig {
  mode: SkinVizMode;
  /** Las colecciones elegidas, para el modo `packs`. */
  packs: VisualizerPackId[];
}

const KEY = "sonora:wmzVisualizers";

export function getSkinVizConfig(): SkinVizConfig {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return {
      mode: ["favorites", "packs", "all"].includes(raw.mode) ? raw.mode : "off",
      packs: Array.isArray(raw.packs) ? ALL_VISUALIZER_PACKS.filter((p) => raw.packs.includes(p)) : ["light"],
    };
  } catch {
    return { mode: "off", packs: ["light"] };
  }
}

export function saveSkinVizConfig(config: SkinVizConfig) {
  localStorage.setItem(KEY, JSON.stringify(config));
  window.dispatchEvent(new CustomEvent("sonora:wmz-visualizers-changed"));
}

/** Los mismos nombres que en el modo cine, para que favoritos y lista negra valgan en los dos sitios. */
const LIGHT_PREFIX = "Ligero · ";

type Source = { light: LightViz } | Record<string, unknown>;
export interface SkinVisualizer {
  group: string;
  name: string;
  source: Source;
}

async function packPresets(pack: VisualizerPackId): Promise<Record<string, Source>> {
  if (pack === "light") return Object.fromEntries(LIGHT_VIZ.map((v) => [LIGHT_PREFIX + v.name, { light: v }]));
  if (pack === "custom") {
    const out: Record<string, Source> = {};
    for (const file of await api.listVisualizerPresetFiles().catch(() => [])) {
      try {
        out[file.name] = JSON.parse(file.json);
      } catch {
        // No es un preset: se salta.
      }
    }
    return out;
  }
  // Los paquetes pesan: solo se cargan los que hagan falta.
  const load = {
    base: () => import("butterchurn-presets/dist/base"),
    extra: () => import("butterchurn-presets/dist/extra"),
    image: () => import("butterchurn-presets/dist/image"),
    md1: () => import("butterchurn-presets/dist/md1"),
    minimal: () => import("butterchurn-presets/dist/minimal"),
    nonMinimal: () => import("butterchurn-presets/dist/nonMinimal"),
  }[pack];
  const module = (await load()) as { default?: unknown };
  return (module.default ?? module) as Record<string, Source>;
}

/** Lo que se salta y lo que no, con la misma lista negra, favoritos y filtros que el modo cine. */
export function skinVizFilter(list: SkinVisualizer[]): PoolFilter {
  const { favFilter, reactiveFilter } = getCinemaState();
  const sources = new Map(list.map((v) => [v.name, v.source]));
  return {
    hidden: getBlacklistedPresets(),
    liked: getLikedPresets(),
    favFilter,
    passes: reactiveFilter === "off" ? undefined : (name) => presetReactivity(name, sources.get(name)) >= (reactiveFilter === "strong" ? 2 : 1),
  };
}

/** Los visualizadores que entran en las skins según lo elegido, agrupados por colección. Van todos, también los de
 *  la lista negra: su número en la lista no puede cambiar al ocultar uno (se saltan al mostrar). */
export async function listSkinVisualizers(): Promise<SkinVisualizer[]> {
  const config = getSkinVizConfig();
  if (config.mode === "off") return [];
  const liked = getLikedPresets();
  const packs = config.mode === "packs" ? config.packs : ALL_VISUALIZER_PACKS;
  const seen = new Set<string>();
  const out: SkinVisualizer[] = [];
  for (const pack of packs) {
    const presets = await packPresets(pack).catch((err) => {
      console.error(`No se pudo cargar la colección de visualizadores «${pack}»:`, err);
      return {} as Record<string, Source>;
    });
    for (const name of Object.keys(presets).sort((a, b) => a.localeCompare(b))) {
      if (seen.has(name) || (config.mode === "favorites" && !liked.has(name))) continue;
      seen.add(name);
      out.push({ group: VISUALIZER_PACK_LABELS[pack], name, source: presets[name]! });
    }
  }
  return out;
}

type Engine = { connectAudio?: unknown; loadPreset(preset: unknown, blend: number): void; render(o: unknown): void; setRendererSize(w: number, h: number): void };

/** Dibuja uno de ellos cuadro a cuadro, al tamaño que pida la skin. */
export function createSkinVizRenderer() {
  const light = document.createElement("canvas");
  const full = document.createElement("canvas");
  const analyze = createLightAnalyzer();
  let engine: Engine | null = null;
  let loading: Promise<void> | null = null;
  let shown: SkinVisualizer | null = null;
  let state: Record<string, unknown> = {};
  let colors: [string, string] = ["232, 163, 61", "232, 163, 61"];
  const levels = new Uint8Array(1024);

  function readColors() {
    const probe = document.createElement("span");
    probe.style.display = "none";
    document.body.appendChild(probe);
    colors = (["--color-accent", "--color-accent-secondary"] as const).map((name, i) => {
      probe.style.color = `var(${name}, var(--color-accent))`;
      const raw = getComputedStyle(probe).color;
      const m = raw.match(/([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/);
      if (!m) return colors[i]!;
      const rgb = [m[1], m[2], m[3]].map((c) => Number(c) * (raw.startsWith("color(") ? 255 : 1));
      // El fondo es negro: un color oscuro no se vería. Se aclara sin cambiar el tono.
      const max = Math.max(...rgb, 1);
      return rgb.map((c) => Math.round(c * Math.max(1, 230 / max))).join(", ");
    }) as [string, string];
    probe.remove();
  }

  async function startEngine() {
    const butterchurn = (await import("butterchurn")).default;
    // En WebKitGTK, `OffscreenCanvas` no da WebGL2 y butterchurn lo prefiere (ver cinema.ts).
    const saved = window.OffscreenCanvas;
    const linux = /linux/i.test(navigator.userAgent);
    if (linux) (window as { OffscreenCanvas?: unknown }).OffscreenCanvas = undefined;
    try {
      engine = butterchurn.createVisualizer(null as never, full, { width: 320, height: 240 }) as unknown as Engine;
    } catch (err) {
      console.error("No se pudo iniciar el visualizador para la skin:", err);
    } finally {
      if (linux) (window as { OffscreenCanvas?: unknown }).OffscreenCanvas = saved;
    }
  }

  return {
    /** El cuadro siguiente, o `null` si aún no se puede dibujar. */
    async frame(viz: SkinVisualizer, pcm: Float32Array, width: number, height: number): Promise<ImageBitmap | null> {
      const changed = shown !== viz;
      if (changed) {
        shown = viz;
        state = {};
        readColors();
      }
      const lightViz = (viz.source as { light?: LightViz }).light;
      if (lightViz) {
        // Los ligeros miden sus trazos según el alto: se dibujan grandes y la skin los encoge.
        const k = Math.max(1, 360 / height);
        const [w, h] = [Math.round(width * k), Math.round(height * k)];
        if (light.width !== w || light.height !== h) [light.width, light.height] = [w, h];
        const ctx = light.getContext("2d")!;
        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = `rgba(0, 0, 0, ${lightViz.fade ?? 1})`;
        ctx.fillRect(0, 0, w, h);
        ctx.lineCap = "butt";
        ctx.lineJoin = "miter";
        lightViz.draw(ctx, w, h, analyze(pcm, colors[0], colors[1]), state);
        return createImageBitmap(light);
      }
      if (!engine) {
        await (loading ??= startEngine());
        if (!engine) return null;
      }
      if (full.width !== width || full.height !== height) {
        [full.width, full.height] = [width, height];
        (engine as Engine).setRendererSize(width, height);
      }
      try {
        if (changed || full.dataset.preset !== viz.name) {
          full.dataset.preset = viz.name;
          (engine as Engine).loadPreset(viz.source, 0.8);
        }
        const offset = levels.length - pcm.length;
        for (let i = 0; i < levels.length; i++) levels[i] = 128 + Math.round(Math.max(-1, Math.min(1, i < offset ? 0 : pcm[i - offset]!)) * 127);
        (engine as Engine).render({ audioLevels: { timeByteArray: levels, timeByteArrayL: levels, timeByteArrayR: levels } });
      } catch (err) {
        console.warn(`El visualizador «${viz.name}» falló:`, err);
        return null;
      }
      return createImageBitmap(full);
    },
  };
}
