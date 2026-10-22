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
# Soporta instalar dependencias solo (todavía) en distros basadas en
# Debian/Ubuntu (apt) o Arch (pacman) — en otras (Fedora, openSUSE...) se
# imprime la lista de paquetes equivalentes y hay que instalarlos a mano.
#
# NOTA: la rama de pacman se agregó pensando en CachyOS (Arch) pero
# todavía no se corrió de punta a punta en una máquina real; la rama de
# apt tampoco (se escribió sin poder compilar en una máquina Debian/
# Ubuntu). Si algo falla, revisar el error y ajustar.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

echo "== Sonora — instalador Linux =="
echo "Repositorio: $REPO_DIR"
echo

# --- Detectar gestor de paquetes ---
PKG_MANAGER=""
if command -v apt-get >/dev/null 2>&1; then
    PKG_MANAGER="apt"
elif command -v pacman >/dev/null 2>&1; then
    PKG_MANAGER="pacman"
fi

# --- 1. Node.js / npm ---
if ! command -v npm >/dev/null 2>&1; then
    echo "Falta Node.js/npm."
    case "$PKG_MANAGER" in
        apt)
            read -rp "¿Instalar nodejs/npm con apt (sudo apt install nodejs npm)? [S/n]: " ans
            if [ "${ans:-s}" != "n" ] && [ "${ans:-s}" != "N" ]; then
                sudo apt-get update
                sudo apt-get install -y nodejs npm
            fi
            ;;
        pacman)
            read -rp "¿Instalar nodejs/npm con pacman (sudo pacman -S nodejs npm)? [S/n]: " ans
            if [ "${ans:-s}" != "n" ] && [ "${ans:-s}" != "N" ]; then
                sudo pacman -Syu --needed nodejs npm
            fi
            ;;
        *)
            echo "No se detectó 'apt' ni 'pacman' — instalá Node.js a mano: https://nodejs.org"
            ;;
    esac
    if ! command -v npm >/dev/null 2>&1; then
        echo "Sigue faltando npm — no se puede continuar."
        exit 1
    fi
    echo
fi

# --- 2. Rust / cargo ---
# Se instala siempre vía rustup (no con el paquete de la distro) — es lo
# que recomienda el propio Tauri, y evita versiones de cargo desactualizadas
# en los repos de algunas distros.
if ! command -v cargo >/dev/null 2>&1; then
    echo "Falta Rust/cargo."
    read -rp "¿Instalar Rust con rustup (recomendado, https://rustup.rs)? [S/n]: " ans
    if [ "${ans:-s}" != "n" ] && [ "${ans:-s}" != "N" ]; then
        curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
        # rustup instala en ~/.cargo — cargarlo ahora para seguir en esta
        # misma ejecución del script sin tener que abrir una terminal nueva.
        # shellcheck disable=SC1091
        source "$HOME/.cargo/env"
    fi
    if ! command -v cargo >/dev/null 2>&1; then
        echo "Sigue faltando cargo — no se puede continuar."
        echo "Instalalo a mano desde https://rustup.rs y volvé a correr este script."
        exit 1
    fi
    echo
fi

# --- 3. Librerías del sistema que pide Tauri en Linux ---
case "$PKG_MANAGER" in
    apt)
        APT_PACKAGES="libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev build-essential curl wget file libssl-dev libxdo-dev libasound2-dev libdbus-1-dev pkg-config"
        read -rp "¿Instalar las librerías del sistema que hacen falta (sudo apt install ...)? [S/n]: " ans
        if [ "${ans:-s}" != "n" ] && [ "${ans:-s}" != "N" ]; then
            sudo apt-get update
            # shellcheck disable=SC2086
            sudo apt-get install -y $APT_PACKAGES
        fi
        ;;
    pacman)
        # xdotool: en Arch trae la lib runtime, pero no siempre los headers
        # de compilación (libxdo.h) — si el build se queja de libxdo, puede
        # hacer falta instalar "libxdo" desde el AUR (yay -S libxdo) aparte.
        PACMAN_PACKAGES="webkit2gtk-4.1 base-devel curl wget file openssl appmenu-gtk-module libayatana-appindicator librsvg alsa-lib dbus pkgconf xdotool"
        read -rp "¿Instalar las librerías del sistema que hacen falta (sudo pacman -S ...)? [S/n]: " ans
        if [ "${ans:-s}" != "n" ] && [ "${ans:-s}" != "N" ]; then
            # shellcheck disable=SC2086
            sudo pacman -Syu --needed $PACMAN_PACKAGES
        fi
        ;;
    *)
        echo "No se detectó 'apt' ni 'pacman' — instalá a mano el equivalente de estas librerías en tu distro (nombres de referencia, Debian):"
        echo "  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev build-essential curl wget file libssl-dev libxdo-dev libasound2-dev libdbus-1-dev pkg-config"
        read -rp "Presioná Enter cuando ya los tengas instalados para seguir..." _
        ;;
esac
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
Exec=$INSTALL_DIR/sonora %F
Icon=$INSTALL_DIR/icon.png
Terminal=false
Categories=AudioVideo;Audio;Music;Player;
MimeType=audio/aac;audio/mp4;audio/mpeg;audio/mpegurl;audio/ogg;audio/vnd.rn-realaudio;audio/vorbis;audio/x-flac;audio/x-mp3;audio/x-mpegurl;audio/x-ms-wma;audio/x-musepack;audio/x-oggflac;audio/x-pn-realaudio;audio/x-scpls;audio/x-speex;audio/x-vorbis;audio/x-vorbis+ogg;audio/x-wav;audio/flac;audio/wav;audio/opus;audio/x-opus+ogg;audio/x-m4a;audio/x-aac;audio/aiff;audio/x-aiff;audio/x-ape;audio/mp3;audio/x-matroska;
EOF
    command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true
    echo "Agregado al menú de aplicaciones (puede tardar un rato en aparecer)."
fi

echo
echo "== Listo =="
echo "Sonora quedó instalado en: $INSTALL_DIR"
echo "Para abrirlo a mano: $INSTALL_DIR/sonora"
