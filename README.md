# Sonora — reproductor de música de escritorio

Proyecto base (Tauri + Rust + frontend web) construido a partir de los 14 puntos
que pediste. Este documento es la parte más importante del entregable: dice
honestamente qué está implementado de verdad, qué es un esqueleto a terminar,
y qué necesita probarse en tu máquina porque este entorno no tenía Rust
instalado ni pantalla/hardware de audio para verificarlo en vivo.

## Qué SÍ se verificó en este entorno

- El **frontend compila y tipa correctamente** (`npx tsc --noEmit` y
  `npx vite build` corridos con éxito).
- La lógica pura de Rust (parsers, EQ, temas) está escrita contra las APIs
  reales de cada crate, pero **no se pudo compilar `cargo build`** porque
  este sandbox no tiene Rust instalable (la red está restringida a
  registries de paquetes, no a `sh.rustup.rs`). Es lo primero que tenés que
  correr en tu máquina.

## Cómo arrancar

```bash
# 1. Instalar Rust si no lo tenés: https://rustup.rs
# 2. Instalar el CLI de Tauri y dependencias del sistema:
#    https://v2.tauri.app/start/prerequisites/ (en Linux hace falta
#    webkit2gtk, libayatana-appindicator, etc. — la guía de arriba los lista
#    por distro)

npm install
npm run tauri dev
```

La primera compilación de Rust va a tardar varios minutos (está bajando y
compilando symphonia, cpal, rusqlite con sqlite bundled, etc.). Es normal.

## Qué mapea a cada punto que pediste

| # | Punto | Dónde está |
|---|---|---|
| 1 | Escanear/editar .m3u8 y .mbp | `src-tauri/src/playlist/` |
| 2 | Rápido con librerías grandes | `src-tauri/src/db/scanner.rs` (escaneo incremental por mtime+tamaño) |
| 3 | Visual atractivo + mucha customización | `src/styles/`, `src-tauri/src/themes/`, página Temas |
| 4 | Metadata configurable | `src-tauri/src/library/metadata.rs` + pestaña "Metadata" en Configuración |
| 5 | Menú de configuración | `src/pages/settings.ts` |
| 6 | Modo cine/visualizador con letra | `src/components/cinema.ts` |
| 7 | Letra scrolleando con la canción (o por %) | `src-tauri/src/lyrics/lrc.rs` + `cinema.ts` |
| 8 | Visualizadores de calidad | Butterchurn (MilkDrop en WebGL, comunidad open source — ver nota abajo) |
| 9 | Máxima calidad de audio | `src-tauri/src/audio/engine.rs` |
| 10 | Slider de volumen | `src/components/player-bar.ts` (estilo aguja de VU-metro) |
| 11 | EQ con presets + tooltips | `src-tauri/src/audio/eq.rs` + `src/pages/equalizer.ts` |
| 12 | Perfiles por auricular + auto-switch | `src-tauri/src/audio/device_profiles.rs`, `device_manager.rs`, `tools/fetch_autoeq_profiles.py` |
| 13 | Funcionar bien con juegos abiertos | Ver sección dedicada más abajo |
| 14 | QOL extra | Pestaña "Extras" en Configuración |

## Lo más importante: limitaciones reales que tenés que saber

### Formato .mbp (MusicBee)
MusicBee no publica una especificación oficial. El parser en
`playlist/mbp.rs` es **tolerante** (busca cualquier ruta con extensión de
audio en el XML, en vez de asumir nombres de etiqueta exactos), pero
probalo contra un .mbp real exportado por tu MusicBee y ajustá si hace
falta — está todo comentado en el archivo.

### Calidad de audio máxima (punto 9)
El motor usa `cpal`, que en Windows abre WASAPI en **modo compartido**, no
exclusivo/bit-perfecto. Para bit-perfecto real hace falta un backend
dedicado sobre `IAudioClient` en modo exclusivo usando el crate `windows`
directamente (ya está como dependencia condicional en `Cargo.toml` para
Windows, lista para ese trabajo). Lo que sí está implementado: se abre el
dispositivo al sample rate nativo del archivo siempre que el dispositivo lo
soporte, para evitar resampleo innecesario.

### Perfiles de auricular (punto 12)
Se incluye **un** perfil de ejemplo con valores aproximados
(`src-tauri/eq_profiles/headphones/Sony_WH-1000XM4_example.json`, marcado
como tal en el propio archivo). Para la base de datos real y completa,
corré:

```bash
cd tools
python3 fetch_autoeq_profiles.py --source oratory1990
```

Esto baja las curvas medidas reales desde
[AutoEq](https://github.com/jaakkopasanen/AutoEq) (proyecto open source de
la comunidad, exactamente el tipo de fuente que mencionaste sobre
Poweramp) y las deja en el formato que la app espera. Sin token de GitHub
el rate limit es bajo (60 req/hora) — el script acepta `--token` si querés
bajar todo el catálogo de una.

### Visualizadores (punto 8)
Se usa **Butterchurn** (puerto en WebGL de MilkDrop) con los miles de
presets libres de la comunidad de Winamp/MilkDrop. Es la alternativa
abierta a "tomar" los visualizadores de Poweramp, que son parte de una app
cerrada y no serían legales de extraer. Pendiente de conectar: rutear el
PCM real que suena (hoy vive en el backend de Rust) hacia el
`AudioContext` del frontend para que el visualizador reaccione a la música
de verdad — está señalado con un comentario en `cinema.ts` en el lugar
exacto donde conectar eso.

### Temas importados (.wsz / .wmz)
- **.wsz (Winamp)**: formato bien documentado, el importador
  (`themes/winamp_wsz.rs`) extrae botones/sliders de coordenadas fijas y
  conocidas del spec clásico de Winamp 2.x.
- **.wmz (Windows Media Player)**: formato **no** documentado
  oficialmente. El importador (`themes/windows_media_wmz.rs`) es
  best-effort: interpreta el XML del `.wms` y mapea imágenes a controles
  por heurística de nombre de archivo. Probalo contra skins reales y
  ajustá `guess_control_role()` si un botón no mapea bien.

### Punto 13 — funcionar bien con juegos abiertos
Lo que ya ayuda por diseño: Tauri es mucho más liviano en reposo que
Electron (no carga un Chromium completo), el callback de audio en tiempo
real no hace locks ni I/O (ring buffer lock-free `rtrb`), y el
visualizador se puede pausar cuando la ventana está minimizada (falta ese
último hook puntual — es una línea en el listener de eventos de ventana de
Tauri).

### Seek real
El seek bar de la UI está listo visualmente, pero mover la posición de
reproducción real requiere un comando `seek_to` adicional en
`commands.rs` que reposicione el decodificador de symphonia (symphonia
soporta seek por tiempo). Quedó señalado con un comentario en
`player-bar.ts` en el punto exacto a conectar.

## Estructura del proyecto

```
sonora/
├── src-tauri/          # backend Rust
│   ├── src/
│   │   ├── audio/      # decodificación, salida, EQ, dispositivos
│   │   ├── db/         # SQLite + escaneo incremental
│   │   ├── library/    # lectura de metadata
│   │   ├── lyrics/     # LRC + LRCLIB
│   │   ├── playlist/   # m3u8 + mbp
│   │   ├── themes/     # esquema de tema + importadores wsz/wmz
│   │   └── commands.rs # comandos expuestos al frontend
│   └── eq_profiles/    # presets de fábrica
├── src/                # frontend (TypeScript vanilla + Vite)
│   ├── components/
│   ├── pages/
│   └── styles/
└── tools/
    └── fetch_autoeq_profiles.py
```
