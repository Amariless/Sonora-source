#!/usr/bin/env bash
# Quita del AppImage las bibliotecas de Wayland que empaqueta linuxdeploy y lo vuelve a armar y firmar.
#
# Por qué: con libwayland-client.so.0 dentro del AppImage, WebKitGTK usa SU copia con el Mesa/EGL del sistema
# (que espera otra) y falla con «Could not create default EGL display: EGL_BAD_PARAMETER»: la ventana abre negra.
# Sin ella usa la del sistema y funciona (comprobado en Linux Mint 22 con el programa suelto y el AppImage ya
# arreglado a mano). Uso: scripts/fix-appimage.sh ruta/Sonora_x.y.z_amd64.AppImage
# Si hay TAURI_SIGNING_PRIVATE_KEY vuelve a firmar (el .sig cambia porque el archivo cambia).
set -euo pipefail

APPIMAGE="$(readlink -f "${1:?uso: fix-appimage.sh archivo.AppImage}")"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/tauri"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# appimagetool viene dentro del complemento que Tauri ya descargó para empaquetar.
# Desde la CLI 2.13, Tauri lo guarda en una subcarpeta.
PLUGIN="$CACHE/linuxdeploy-plugin-appimage-x86_64/linuxdeploy-plugin-appimage.AppImage"
[ -x "$PLUGIN" ] || PLUGIN="$CACHE/linuxdeploy-plugin-appimage.AppImage"
[ -x "$PLUGIN" ] || { echo "No encuentro $PLUGIN (¿se corrió «tauri build» antes?)"; exit 1; }
mkdir "$WORK/tool" "$WORK/src"
( cd "$WORK/tool" && "$PLUGIN" --appimage-extract >/dev/null )
TOOL="$WORK/tool/squashfs-root/usr/bin/appimagetool"
[ -x "$TOOL" ] || { echo "No encuentro appimagetool dentro del complemento"; exit 1; }

# Se saca el contenido del AppImage (sin ejecutarlo).
( cd "$WORK/src" && "$APPIMAGE" --appimage-extract >/dev/null )
EXTRACTED="$WORK/src/squashfs-root"
[ -d "$EXTRACTED" ] || { echo "No se pudo extraer $APPIMAGE"; exit 1; }

find "$EXTRACTED" -name 'libwayland-client.so*' -print -delete
# Al extraer, las carpetas quedan solo para su dueño; así appimagetool se niega a empaquetar (y otra cuenta
# del equipo no podría abrirlo).
chmod -R a+rX "$EXTRACTED"

OUT="$WORK/nuevo.AppImage"
# Se conserva el «runtime» del AppImage original (sus primeros bytes): así no se descarga nada.
head -c "$("$APPIMAGE" --appimage-offset)" "$APPIMAGE" > "$WORK/runtime"
if ! ARCH=x86_64 "$TOOL" --runtime-file "$WORK/runtime" "$EXTRACTED" "$OUT" >"$WORK/appimagetool.log" 2>&1; then
  tail -30 "$WORK/appimagetool.log"
  echo "ERROR: appimagetool no pudo volver a armar el AppImage"; exit 1
fi
chmod +x "$OUT"

# Comprobación automática: el resultado NO debe llevar libwayland-client y debe seguir siendo un AppImage.
CHECK="$WORK/check"; mkdir "$CHECK"
( cd "$CHECK" && "$OUT" --appimage-extract >/dev/null )
if find "$CHECK/squashfs-root" -name 'libwayland-client.so*' | grep -q .; then
  echo "ERROR: el AppImage nuevo todavía lleva libwayland-client"; exit 1
fi
[ -x "$CHECK/squashfs-root/AppRun" ] || { echo "ERROR: el AppImage nuevo no tiene AppRun"; exit 1; }

mv "$OUT" "$APPIMAGE"
echo "AppImage sin libwayland-client: $APPIMAGE"

if [ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  rm -f "$APPIMAGE.sig"
  npx tauri signer sign "$APPIMAGE"
fi
