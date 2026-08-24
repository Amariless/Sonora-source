# Sonora

Reproductor de música de escritorio para Windows. Backend en Rust sobre
Tauri 2, frontend en TypeScript sin framework (DOM armado a mano, sin
React/Vue/Svelte/etc).

## Stack y arranque

```bash
npm install
npm run tauri dev      # dev, con hot-reload del frontend
npm run tauri build    # build de release (instalador NSIS)
```

Requiere Rust (rustup) y las dependencias nativas de Tauri 2
(https://v2.tauri.app/start/prerequisites/). La primera compilación de Rust
tarda varios minutos (symphonia, cpal, rusqlite con sqlite bundled, etc.).

Verificación básica antes de cualquier cambio (no hay tests automatizados —
ver "Cómo se verifica" más abajo):

```bash
npx tsc --noEmit              # tipos del frontend
cd src-tauri && cargo check   # tipos de Rust, rápido, sin generar el .exe
```

## Arquitectura

```
src-tauri/
├── src/
│   ├── audio/
│   │   ├── engine.rs            # motor de reproducción (ver abajo)
│   │   ├── decoder.rs           # symphonia: archivo -> f32 intercalado
│   │   ├── wasapi_exclusive.rs  # salida bit-perfecta (WASAPI modo exclusivo)
│   │   ├── eq.rs                # ecualizador + normalización de volumen
│   │   ├── device_manager.rs    # detección nativa de cambio de dispositivo
│   │   └── device_profiles.rs   # perfiles EQ por auricular (AutoEq)
│   ├── db/               # SQLite + escaneo incremental de biblioteca
│   ├── library/          # lectura de metadata (lofty), portada, letra
│   ├── lyrics/            # LRC local + LRCLIB
│   ├── playlist/          # lectura/escritura .m3u8, .mbp (MusicBee), .pls
│   ├── themes/             # esquema de tema + importadores .wsz/.wmz
│   ├── legacy_wmp.rs      # handoff a Windows Media Player real (ver abajo)
│   ├── native_fullscreen.rs # pantalla completa vía Win32 puro
│   ├── smtc.rs             # System Media Transport Controls (Windows)
│   ├── taskbar_media.rs    # botones sobre la vista previa de la barra de tareas
│   └── commands.rs        # todos los comandos invocables desde el frontend
├── eq_profiles/           # presets de fábrica + perfiles AutoEq
└── tools/fetch_autoeq_profiles.py  # baja curvas reales desde AutoEq (GitHub)

src/
├── components/    # UI armada a mano (`createXxx(): HTMLElement`)
├── pages/         # vistas de nivel superior (Configuración, Ecualizador...)
├── lib/           # estado (store.ts), wrappers de invoke, config persistida
└── styles/        # CSS
```

Ventana normal vs. modo compacto/mini-reproductor: clases en `<body>`
(`compact-mode`, `has-skin-layout`) controlan el CSS relevante en
`src/styles/global.css`.

### Motor de audio (`audio/engine.rs`)

Un hilo "de audio" dedicado abre el dispositivo de salida (vía `cpal`, modo
WASAPI compartido en Windows) y mantiene el `cpal::Stream` vivo en su propia
pila hasta que se pide detener — necesario porque los objetos de audio de
bajo nivel (Windows/WASAPI usa apartments de COM) no implementan `Send`.
Dentro de ese hilo corre un hilo hijo de decodificación (productor) que
empuja samples f32 a un ring buffer lock-free (`rtrb`, ~90ms de capacidad);
el callback de audio (consumidor) lee de ahí en tiempo real, sin locks ni
I/O.

Todo lo que cruza hacia el resto de la app (`PlaybackHandle`) son
primitivas atómicas (`Arc<AtomicXxx>`) — volumen, pausa, posición, EQ
(detrás de un `Mutex`), todo Send+Sync.

**Seek**: se implementa reposicionando el decoder de symphonia. Un
`seek_epoch: AtomicU64` le avisa al callback de audio que vacíe el ring
buffer de una (sin esto, en pausa, el buffer quedaba lleno de audio VIEJO
que sonaba antes que el nuevo al reanudar). Además, `decoder.rs` pide el
seek con un margen de 1s ANTES del punto exacto y descarta a mano las
muestras de más hasta llegar al segundo pedido — symphonia solo promete
llegar "tan cerca como el contenedor lo permita" (en MP3 sin tabla de
búsqueda precisa puede pasarse de largo, no solo quedarse corto).

**Remuestreo** (`resampler.rs`, poco común — la mayoría de los DACs
soportan 44.1/48kHz nativo): si el dispositivo de salida no soporta el
sample rate nativo del archivo, se remuestrea con `rubato::SincFixedIn`
(sinc-windowed, calidad de estudio) antes de empujar al ring buffer.

**Salida bit-perfecta** (`wasapi_exclusive.rs`): además del camino de
siempre (`cpal`, modo compartido), hay un segundo camino completo que abre
WASAPI en modo EXCLUSIVO directo sobre `IAudioClient`/`IAudioRenderClient`
del crate `windows`, sin pasar por `cpal` (que en Windows solo soporta modo
compartido). Se activa con la opción "Salida bit-perfecta" en Configuración
→ Sonido, y solo aplica a archivos sin pérdida (FLAC/WAV/ALAC/AIFF) de 16 o
24 bit — el dispositivo tiene que soportar el formato EXACTO del archivo o
se cae de vuelta al modo compartido para esa canción puntual (sin cortar la
reproducción). Mientras está activo: nada de EQ ni normalización de volumen
por software (dejarían de ser bit-perfecto por definición), y el volumen lo
maneja el hardware. No es compatible con crossfade (mezclar dos streams
tampoco es bit-perfecto). Advertencia honesta: es el código más nuevo y
menos probado en hardware real de todo el proyecto — cada firma de la API
de Windows se verificó contra el código fuente del crate, pero conviene
probarlo con atención (una canción sola, atento a chicharra/silencio) antes
de dejarlo prendido siempre.

### Skins de Winamp (.wsz) y Windows Media Player (.wmz)

- **.wsz**: formato bien documentado (spec clásico de Winamp 2.x),
  `themes/winamp_wsz.rs` extrae botones/sliders de coordenadas fijas y
  conocidas.
- **.wmz**: formato no documentado oficialmente. En vez de reimplementar el
  motor de skins de WMP adentro de Sonora (se intentó — un iframe aislado
  ejecutando el script del skin — y se abandonó por decisión del usuario:
  nunca iba a alcanzar a todos los skins, y perdía la ventaja de simplicidad
  frente a usar el WMP real), el camino actual (`legacy_wmp.rs`) le pasa el
  mando al **Windows Media Player legacy real** que el usuario ya tiene
  instalado: `wmplayer.exe /layout:"skin.wmz"` registra el skin una sola
  vez, después cualquier cola se pasa como playlist `.wpl` y WMP la abre ya
  vestido con esa piel — sin que Sonora tenga que interpretar el layout de
  verdad. Se pierde a propósito: mientras WMP tiene el mando, decodifica y
  reproduce él (el EQ/efectos de Sonora no aplican ahí), y no hay
  sincronización de posición al volver. `windows_media_wmz.rs` sigue
  existiendo como fallback heurístico (botones en posiciones fijas, sin
  ejecutar nada) para cuando no hay un WMP real disponible.

### Otras piezas nativas de Windows (todas en `src-tauri/src/`, `#[cfg(windows)]`)

- `native_fullscreen.rs`: pantalla completa manual vía `SetWindowPlacement`
  (no `ShowWindow`, que dispara una animación asíncrona del compositor DWM
  que puede pisar el tamaño ya aplicado un instante después).
- `smtc.rs`: System Media Transport Controls — integra los controles
  multimedia del sistema (incluye lo que llega desde gestos de audífonos
  Bluetooth, que Windows ya traduce a botones SMTC antes de que lleguen acá).
- `taskbar_media.rs`: botones dibujados a mano (glyphs propios, sin librería
  de íconos) sobre la vista previa de la app en la barra de tareas
  (`ITaskbarList3`).

## Base de datos y escaneo

SQLite (rusqlite, bundled) con escaneo incremental por mtime+tamaño
(`db/scanner.rs`) — no relee metadata de archivos sin cambios. Migraciones
de esquema simples vía `PRAGMA table_info` + `ALTER TABLE` en `db/mod.rs`.

## Metadata y rating embebido

`library/metadata.rs` usa `lofty` para tags/portada/letra embebida. Nota
real de esta librería: los frames POPM (rating) de ID3v2 en MP3 **nunca**
llegan a la API genérica `Tag` de lofty 0.21 (a pesar de que su propio
comentario de código dice lo contrario) — hay que releer el archivo como
`MpegFile` concreto y sacar `Frame::Popularimeter` directo. Vorbis comments
(FLAC/OGG) y MP4 sí exponen el rating vía la API genérica normal.

## Visualizador

Butterchurn (puerto en WebGL de MilkDrop) con los presets libres de la
comunidad Winamp/MilkDrop — alternativa abierta, no una copia de
visualizadores de apps cerradas.

## Cómo se verifica

No hay suite de tests automatizados. El ciclo real de verificación es:
compilar, instalar la build nueva sobre el .exe que el usuario usa a diario,
y probarla ahí (hardware de audio real, Windows Media Player real, etc. —
cosas que no existen en un entorno de desarrollo en la nube). Ver
`CLAUDE.md` para el ciclo completo paso a paso si estás iterando con
asistencia de un agente.

## Limitaciones conocidas

- **.mbp (MusicBee)**: MusicBee no publica spec oficial — el parser es
  tolerante (busca cualquier ruta con extensión de audio en el XML) en vez
  de asumir nombres de etiqueta exactos.
- **Perfiles de auricular (AutoEq)**: la base completa no viene incluida —
  `tools/fetch_autoeq_profiles.py` la baja desde el repo de AutoEq.
- **Salida bit-perfecta**: solo mono/estéreo, 16/24 bit, formatos sin
  pérdida — ver la sección de arriba.
