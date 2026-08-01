#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

echo "================================"
echo "  Sonora - iniciando modo dev"
echo "================================"
echo

if [ ! -d "node_modules" ]; then
    echo "[1/2] Instalando dependencias de Node por primera vez..."
    npm install
else
    echo "[1/2] node_modules ya existe, salteando npm install."
fi

echo
echo "[2/2] Levantando la app (la primera vez Rust va a tardar varios minutos compilando)..."
echo
npm run tauri dev
