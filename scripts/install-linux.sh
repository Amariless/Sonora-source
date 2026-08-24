#!/usr/bin/env bash
# Sonora — instalador Linux (portable, sin gestor de paquetes).
#
# Compila la app desde este repo y la deja lista, de una, en una carpeta
# "Sonora" adentro de la carpeta que elijas — mismo criterio que la build
# de Windows (una carpeta con el ejecutable adentro, nada de instalar de
# verdad en el sistema). Corré esto UNA vez, parado en cualquier lado (el
# script se ubica solo respecto al repo).
#
# Uso:
#   bash scripts/install-linux.sh
#
# NOTA (avísenle a quien lea esto en el futuro): este script nunca se
# probó corriendo en Linux de verdad — se escribió sin poder compilar acá
# (esta máquina es Windows). Si algo falla, es la primera pasada real —
# revisar el error y ajustar.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

echo "== Sonora — instalador Linux =="
echo "Repositorio: $REPO_DIR"
echo

# --- 1. Herramientas básicas ---
missing=()
command -v npm >/dev/null 2>&1 || missing+=("npm (Node.js)")
command -v cargo >/dev/null 2>&1 || missing+=("cargo (Rust — instalalo con https://rustup.rs)")
if [ "${#missing[@]}" -gt 0 ]; then
    echo "Faltan estas herramientas antes de poder compilar:"
    for m in "${missing[@]}"; do echo "  - $m"; done
    exit 1
fi

# --- 2. Librerías del sistema que pide Tauri en Linux ---
# Se ofrece instalarlas solo si hay apt (Debian/Ubuntu) — en otras distros
# (Fedora, Arch, openSUSE...) hay que instalar el equivalente a mano, así
# que se imprime la lista y se sigue de largo.
APT_PACKAGES="libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev build-essential curl wget file libssl-dev libxdo-dev libasound2-dev libdbus-1-dev pkg-config"
if command -v apt-get >/dev/null 2>&1; then
    read -rp "¿Instalar las librerías del sistema que hacen falta (sudo apt install ...)? [S/n]: " ans
    if [ "${ans:-s}" != "n" ] && [ "${ans:-s}" != "N" ]; then
        sudo apt-get update
        # shellcheck disable=SC2086
        sudo apt-get install -y $APT_PACKAGES
    fi
else
    echo "No se detectó 'apt' — instalá a mano el equivalente de estos paquetes en tu distro:"
    echo "  $APT_PACKAGES"
    read -rp "Presioná Enter cuando ya los tengas instalados para seguir..." _
fi
echo

# --- 3. Carpeta destino ---
DEFAULT_DEST="$HOME/Aplicaciones"
read -rp "¿En qué carpeta querés instalar Sonora? [$DEFAULT_DEST]: " dest
dest="${dest:-$DEFAULT_DEST}"
dest="${dest/#\~/$HOME}"
INSTALL_DIR="$dest/Sonora"

if [ -e "$INSTALL_DIR" ]; then
    read -rp "Ya existe \"$INSTALL_DIR\" — ¿la reemplazo? [s/N]: " confirm
    case "$confirm" in
        s|S|si|Si|SI|sí|Sí) rm -rf "$INSTALL_DIR" ;;
        *) echo "Cancelado."; exit 1 ;;
    esac
fi

# --- 4. Compilar ---
echo
echo "Instalando dependencias de Node (npm install)..."
npm install

echo
echo "Compilando Sonora (release) — puede tardar varios minutos la primera vez..."
npm run tauri build -- --no-bundle

BIN_PATH="$REPO_DIR/src-tauri/target/release/sonora"
if [ ! -f "$BIN_PATH" ]; then
    echo
    echo "No se encontró el ejecutable compilado en:"
    echo "  $BIN_PATH"
    echo "Revisá los errores de arriba — la compilación no terminó bien."
    exit 1
fi

# --- 5. Armar la carpeta de instalación ---
mkdir -p "$INSTALL_DIR"
cp "$BIN_PATH" "$INSTALL_DIR/sonora"
chmod +x "$INSTALL_DIR/sonora"
cp "$REPO_DIR/src-tauri/icons/icon.png" "$INSTALL_DIR/icon.png" 2>/dev/null || true

# --- 6. Acceso directo en el menú de aplicaciones (opcional) ---
read -rp "¿Agregar Sonora al menú de aplicaciones del escritorio? [S/n]: " add_desktop
if [ "${add_desktop:-s}" != "n" ] && [ "${add_desktop:-s}" != "N" ]; then
    DESKTOP_DIR="$HOME/.local/share/applications"
    mkdir -p "$DESKTOP_DIR"
    cat > "$DESKTOP_DIR/sonora.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Sonora
Comment=Reproductor de música
Exec=$INSTALL_DIR/sonora
Icon=$INSTALL_DIR/icon.png
Terminal=false
Categories=Audio;Music;Player;
EOF
    echo "Agregado al menú de aplicaciones (puede tardar un rato en aparecer)."
fi

echo
echo "== Listo =="
echo "Sonora quedó instalado en: $INSTALL_DIR"
echo "Para abrirlo a mano: $INSTALL_DIR/sonora"
