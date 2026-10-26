declare module "butterchurn" {
  interface VisualizerOptions {
    width: number;
    height: number;
    pixelRatio?: number;
    textureRatio?: number;
  }

  interface Visualizer {
    render(options?: { audioLevels?: { timeByteArray: Uint8Array; timeByteArrayL: Uint8Array; timeByteArrayR: Uint8Array }; elapsedTime?: number }): void;
    connectAudio(node: AudioNode): void;
    loadPreset(preset: unknown, blendTime: number): void;
    setRendererSize(width: number, height: number): void;
  }

  function createVisualizer(
    audioContext: AudioContext | null,
    canvas: HTMLCanvasElement,
    options: VisualizerOptions
  ): Visualizer;

  const butterchurn: { createVisualizer: typeof createVisualizer };
  export default butterchurn;
}

declare module "butterchurn-presets" {
  const presets: Record<string, unknown>;
  export default presets;
}

// Punto 126 (reporte del usuario): cada colección del paquete por
// separado (antes solo se usaba "base") — se importan una por una en vez
// de "all" junto para poder prender/apagar cada una desde la config
// general del visualizador (ver visualizer-packs-config.ts).
//
// Ojo: apuntan a `dist/*` (el bundle ya armado por webpack), NO a la raíz
// del paquete (`butterchurn-presets/base` sin "dist/") — la raíz es código
// fuente sin procesar con un `require()` por preset, pensado para que lo
// reprocese webpack, no para importarlo tal cual. Ver el comentario grande
// en cinema.ts (bug real: "ya no abre el visualizador").
declare module "butterchurn-presets/dist/base" {
  const presets: Record<string, unknown>;
  export default presets;
}
declare module "butterchurn-presets/dist/extra" {
  const presets: Record<string, unknown>;
  export default presets;
}
declare module "butterchurn-presets/dist/image" {
  const presets: Record<string, unknown>;
  export default presets;
}
declare module "butterchurn-presets/dist/md1" {
  const presets: Record<string, unknown>;
  export default presets;
}
declare module "butterchurn-presets/dist/minimal" {
  const presets: Record<string, unknown>;
  export default presets;
}
declare module "butterchurn-presets/dist/nonMinimal" {
  const presets: Record<string, unknown>;
  export default presets;
}
