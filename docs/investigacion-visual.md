# Sonora — investigación para subir el nivel visual

## 1. Qué tiene la app hoy (inventario)

Frontend en TypeScript puro (sin framework), CSS propio, íconos Lucide (SVG).

| Zona | Qué es | Cómo se dibuja hoy |
| --- | --- | --- |
| Barra lateral | Biblioteca, "Ver por", inteligentes, playlists | Botones DOM; sin animación de entrada/salida |
| Biblioteca (lista) | Tabla de canciones | `<table>` reconstruida entera al refrescar; sin virtualización |
| Biblioteca (cuadrícula) | Tarjetas con portada | `innerHTML` + `<img>`; pulso de escala al seleccionar |
| "Ver por" | Lista de grupos + canciones | Una fila por grupo (cientos), portada miniatura |
| Barra del reproductor | Transporte, volumen, barra de progreso | 3 estilos: línea, onda (canvas 2D), mini-visualizador reactivo |
| Panel lateral | Ahora suena / letra / cola | Carril de letra con scroll suave |
| Modo cine | Visualizador (Butterchurn, WebGL), letra tipo karaoke, portada | WebGL + canvas 2D + transform CSS |
| Editores | Letra sincronizada, cortador, "Editar canción" | Canvas 2D (ondas), DOM absoluto (marcadores) |
| Ecualizador | Curvas / bandas | Canvas 2D |
| Temas | 5+ temas nativos, recolor, skins Winamp | Variables CSS (`--color-*`) |
| Unwrapped | Estadísticas | DOM estático |
| Diálogos / menús | Confirmaciones, menús contextuales | Overlay + CSS |

## 2. Lo que el motor web ya trae (probado en esta máquina, WebKitGTK 2.52)

No hace falta ninguna librería para esto — confirmado con una prueba real:

- **View Transitions API** (`document.startViewTransition`): transiciones entre vistas y de "portada pequeña → portada grande" con elementos compartidos. **Disponible.**
- **Animaciones ligadas al scroll** (`animation-timeline: scroll()`): cabeceras que se encogen, filas que aparecen. **Disponible.**
- **Container queries**, **`@property`** (degradados animados), **`color-mix()`**, **`backdrop-filter`**, **WAAPI** (`element.animate`), **`linear()`** (curvas de resorte en CSS). **Todo disponible.**
- WebGPU: **no** disponible (WebGL2 sí, y ahora con GPU real).

Recomendación: usar esto primero; es cero peso y cero licencias.

## 3. Librerías que valen la pena (todas se pueden distribuir)

Criterio: licencia permisiva (MIT/Apache/BSD/OFL), sin framework, poco peso.

| Librería | Para qué | Licencia | Peso aprox. | Comentario |
| --- | --- | --- | --- | --- |
| **Motion** (`motion`) | Resortes, secuencias, scroll, `inView` sobre WAAPI | MIT | ~2.5 KB (mini) | La mejor base para micro-animaciones: botones con "rebote", aparición escalonada de filas |
| **AutoAnimate** (`@formkit/auto-animate`) | Anima solo altas/bajas/reordenes de una lista | MIT | ~3 KB | Perfecto para la cola, playlists y "Ver por" (hoy aparecen/desaparecen en seco) |
| **node-vibrant** | Sacar la paleta de la portada | MIT | ~25 KB | **Mayor impacto visual por poco esfuerzo**: acento/fondo que cambian con la portada de la canción |
| **@tanstack/virtual-core** | Virtualizar la tabla (solo dibuja las filas visibles) | MIT | ~5 KB | Hace posible animar filas con miles de canciones; arregla el costo de "Ver por" en bibliotecas grandes |
| **OGL** | WebGL mínimo para fondos propios | MIT | ~30 KB | Para un fondo "malla de degradado" estilo Apple Music con colores de la portada, mucho más liviano que Butterchurn |
| **lottie-web** (versión light) | Íconos/ilustraciones animadas | MIT | ~60 KB | Para estados vacíos, "cargando", confirmaciones |
| **uPlot** | Gráficos (Unwrapped, estadísticas) | MIT | ~45 KB | Muy rápido, estética limpia |
| **@fontsource-variable/\*** | Tipografías variables | OFL | por fuente | Una fuente de carácter (Geist, Inter Tight, Fraunces) distingue a la app |

### Ojo con las licencias (importa porque querés distribuir la app)

- **GSAP**: descartada, no se va a usar. Su licencia es propia de Webflow (no MIT), puede cambiar sus términos y limita ciertos usos. Motion (MIT) cubre lo mismo.
- **audioMotion-analyzer** (analizador de espectro popular): su licencia es AGPL-3.0 (copyleft fuerte) — **evitarla** en una app que se distribuya cerrada.
- **p5.js** es LGPL: usable pero con condiciones; no hace falta.
- Butterchurn (ya incluida) es MIT; sus presets son de la comunidad (ver licencias de cada pack si se redistribuyen).

## 4. Plan sugerido por impacto / esfuerzo

1. **Color dinámico por portada** (node-vibrant): acento, fondo del panel y modo cine toman los colores del álbum, con transición suave. Esfuerzo medio, impacto enorme.
2. **Transiciones nativas**: View Transitions al cambiar de vista y al abrir la portada; AutoAnimate en cola y listas. Esfuerzo bajo.
3. **Micro-animaciones con Motion**: botón play/pausa con resorte, corazón de "me gusta" con rebote, aparición escalonada de tarjetas en la cuadrícula, hover con elevación suave.
4. **Virtualizar la tabla** (tanstack virtual): fluidez con bibliotecas grandes y base para animar filas.
5. **Fondo vivo propio** (OGL): opcional, alternativa liviana al visualizador completo (útil en equipos sin GPU).
6. **Pulido tipográfico y de superficies**: fuente variable con carácter, vidrio esmerilado (`backdrop-filter`) en paneles flotantes, sombras en capas, granulado sutil.
7. **Estados vacíos y de carga ilustrados** (Lottie).

Regla del proyecto: solo se agregan librerías con licencia permisiva (MIT, Apache, BSD, ISC, OFL).

## Estado

Hecho: tipografías incluidas en la app (Fontsource, OFL; sin Google Fonts), color según la
portada (propio, sin node-vibrant: ~100 líneas), Motion (MIT) para entrada escalonada de
tarjetas, rebote de play/pausa y aparición de la portada del panel lateral, menús que
aparecen con un leve zoom, y elevación de portadas al pasar el mouse.
Segunda ronda: color de portada reescrito (medido contra 949 portadas reales: de 37 % sin color
a 0 %; las blanco y negro quedan en gris neutro), cambio de vista con fantasma + barra de
búsqueda que se estira/encoge + botones que "salen", filas que cargan de arriba hacia abajo,
zoom de portada desde la miniatura, apertura/cierre del modo cine en círculo desde su botón,
entrada de la interfaz al abrir la app y pantalla de carga nueva (trazo de la palabra sobre
ondas, sin librerías).
Tercera ronda: barras de arrastre con el mismo gesto suave (lateral, panel derecho, lista de
"Ver por", columnas), "Ver por" sin parpadeo ni puntos sueltos al abrir (lista cerrada de verdad,
espaciador para la barra), arranque en Linux con ventana única transparente (el panel de carga
se expande hasta ser la app) y modo cine con mancha irregular + capas de color (sin portada de fondo).
Pendiente: virtualizar la tabla, fondo propio con OGL, estados vacíos ilustrados, uPlot para
Unwrapped (se decide con esa fase).
