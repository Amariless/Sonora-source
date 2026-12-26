import { invoke } from "@tauri-apps/api/core";
import { appliedZoom } from "./ui-scale-apply";

// El sitio que hay para una ventana lo dice Rust: si la escala de pantalla cambia con la app abierta, `screen.*`
// del navegador se queda con medidas que ya no son (decía 1920x1080 en una pantalla de 1280x720 lógicos).
let room: [number, number] | null = null;

/** Volver a preguntar por la pantalla actual, antes de medir un mini. */
export async function refreshScreenRoom(): Promise<void> {
  room = await invoke<[number, number] | null>("get_screen_room").catch(() => null);
}

/** El ancho que hay para una ventana, en px de la interfaz. */
export function screenRoomWidth(): number {
  return room ? room[0] / appliedZoom() : Infinity;
}

/** El alto que hay para una ventana, en px de la interfaz. */
export function screenRoomHeight(): number {
  return room ? room[1] / appliedZoom() : Infinity;
}

/** 1, o lo que haya que encoger algo de `width`x`height` (px de la interfaz) para que su ventana quepa. */
export function screenFit(width: number, height: number): number {
  if (!room) return 1;
  const zoom = appliedZoom();
  return Math.min(1, room[0] / zoom / Math.max(1, width), room[1] / zoom / Math.max(1, height));
}
