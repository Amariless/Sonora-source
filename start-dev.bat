@echo off
setlocal
title Sonora - modo desarrollo
cd /d "%~dp0"

echo ================================
echo   Sonora - iniciando modo dev
echo ================================
echo.

if not exist "node_modules" (
    echo [1/2] Instalando dependencias de Node por primera vez...
    call npm install
    if errorlevel 1 (
        echo.
        echo ERROR instalando dependencias de npm. Revisa el mensaje de arriba.
        pause
        exit /b 1
    )
) else (
    echo [1/2] node_modules ya existe, salteando npm install.
)

echo.
echo [2/2] Levantando la app ^(la primera vez Rust va a tardar varios minutos compilando^)...
echo.
call npm run tauri dev

echo.
echo La app se cerro. Presiona una tecla para salir.
pause >nul
