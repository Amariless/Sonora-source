// Pone en la ventana principal lo que un tema vivo trae además de los colores: forma de la barra, visualizador,
// cursores, fondo animado y sonidos. Los colores, la forma de los controles y las transiciones van en `applyTheme`
// (valen también para Configuración).
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Theme } from "./invoke";
import { effectiveManifest } from "./living-themes";
import { getCurrentTheme } from "./theme-engine";
import { applyPlayerBarLayout } from "./player-bar-layout";
import { applyPlayButtonStyle } from "./play-button-style";
import { getSeekBarStyle } from "./player-bar-config";
import { installBackdrop, setBackdrop } from "./theme-backdrop";
import { installThemeSounds, setThemeSounds } from "./theme-sounds";

let seek = "";
let cursorStyle: HTMLStyleElement | null = null;

function apply(theme: Theme) {
  const manifest = effectiveManifest(theme)?.manifest;
  const dir = theme.extra.dir ?? "";
  const url = (v: string) => (v.startsWith("data:") ? v : convertFileSrc(`${dir}/${v}`));

  applyPlayerBarLayout();
  applyPlayButtonStyle();
  if (seek !== getSeekBarStyle()) {
    seek = getSeekBarStyle();
    window.dispatchEvent(new CustomEvent("sonora:seek-bar-style-changed"));
  }

  const cursors = manifest?.cursors;
  cursorStyle ??= document.head.appendChild(document.createElement("style"));
  cursorStyle.textContent = [
    cursors?.default ? `body, body .track-row td { cursor: url("${url(cursors.default)}") 3 2, default; }` : "",
    cursors?.pointer
      ? `body :is(button, a, [role="button"], [role="tab"], input[type="range"], label, .track-row, .track-row td) { cursor: url("${url(cursors.pointer)}") 4 3, pointer; }`
      : "",
  ].join("\n");

  const b = manifest?.backdrop;
  const image = b?.kind === "image" && b.image ? url(b.image) : undefined;
  setBackdrop(
    b?.kind && b.kind !== "none" && (b.kind !== "image" || image)
      ? { kind: b.kind, strength: b.strength ?? 0.6, music: b.react !== "none", cover: b.colors === "cover", image }
      : null
  );
  setThemeSounds(manifest?.sounds, dir);
}

export function installLivingTheme() {
  installBackdrop();
  installThemeSounds();
  seek = getSeekBarStyle();
  window.addEventListener("sonora:theme-applied", (e) => apply((e as CustomEvent<Theme>).detail));
  const current = getCurrentTheme();
  if (current) apply(current);
}
