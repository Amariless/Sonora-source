# Motor de skins de Windows Media Player

Código de [data-tuna/nts-desktop-wmp](https://github.com/data-tuna/nts-desktop-wmp), carpeta `src/skin`,
commit `12b3e9ca8af822c42d27624950222ba2dada1310`. Licencia MIT (ver `LICENSE`).

Cambios de Sonora:
- `engine.ts`: la lista inicial ya no sale de sus canales de radio (`../player.ts`), empieza vacía.
- `milkdrop.ts`: sustituido por un archivo vacío (no se incluye Butterchurn en las skins).
- No se incluyen `main.ts` ni `index.html`: los sustituye `../page.ts`.
- En cada `.ts`, una cabecera con su origen y `// @ts-nocheck` (se compila con la configuración de Sonora).
- Al compilar, `localStorage` se sustituye por un almacén que guarda Sonora (ver `vite.config.ts`).
- `engine.ts`, `runtime.ts`: las ventanas de la skin (`openView`, `closeView`, `currentViewID`), la lista
  `itemsplaylist`, los textos de los botones predefinidos y el magenta de los grupos de botones.
- `engine.ts`: `alphaBlendTo` funde de verdad (con `onEndAlphaBlend`) y se añade `moveSizeTo`.
- `runtime.ts`: `theme.playSound` se envía a Sonora, que lo reproduce por su salida de audio.
- Los GIF animados se descomponen en `../gif.ts` y `../page.ts` va cambiando sus cuadros.
- `engine.ts`, `effects.ts`, `runtime.ts`: los relojes salen de `../natives.ts`; una skin que define su propio
  `setTimeout` los dejaba sin efecto.
- `engine.ts`, `runtime.ts`: aleatorio y repetir (`getMode`/`setMode`, `modeChange`, botones predefinidos), los
  ajustes del ecualizador de Sonora (`eq.nextPreset` y compañía), la portada en `<video>`, los textos
  `res://-/RT_STRING/…` y textos de ayuda en los deslizadores.
- `engine.ts`: el menú emergente (`popup`), y el texto de ayuda también en los botones desactivados.
- `engine.ts`, `effects.ts`: los visualizadores de Sonora como efectos de la skin (tipo `Sonora`; la imagen llega de fuera).
- `engine.ts`: una ventana sin `scriptFile` usa los guiones de las demás; `<listbox>` y `<editbox>` existen (sin
  dibujarse) y los `jscript:if (…)` de un atributo se ejecutan.
- `runtime.ts`, `engine.ts`: calificar (`setItemInfo("UserRating")`), unidad de discos vacía, `nextPreset`/`previousPreset`
  de los visualizadores y otros miembros que pedían las skins.
- `engine.ts`: la ventana se ve aunque diga `visible="false"`, y el fondo blanco de un grupo de botones se recorta.
- `engine.ts`: un botón se recorta con su `clippingImage`, y un `<popup>` se registra aunque no se dibuje.
- `library.ts` (nuevo), `runtime.ts`, `engine.ts`: `player.mediaCollection`, `playlistCollection`, `newPlaylist` y
  `currentPlaylist` sobre la biblioteca de Sonora; `<listbox>` se dibuja, `<editbox>` es un `<input>` puesto encima y
  `<playlist>.playlist` acepta la lista que arme el guion (buscador y lista de playlists de Alienware).
- `engine.ts`: `_onchange` de lo enlazado con `wmpprop:` (contadores de tiempo), sin devolver órdenes al reproductor;
  `currentMedia_onChange`, `WMPImage_AlbumArt…` y `resizeBackgroundImage` (la portada).
- `engine.ts`: `<visualization>` es un área de efectos, como `<effects>`; `<playlist dropDownVisible>` lleva arriba un
  renglón para cambiar de lista.
- `runtime.ts`: `player.versionInfo` es la 12 (con la 9, Halo 2 o WALL·E solo mostraban «actualiza tu reproductor»).
- `engine.ts`: huecos como en Windows Media Player: la visualización de detrás rellena los del fondo, el negro que nadie
  declara va por debajo, un fondo en blanco y negro recorta su panel, y se tolera el color de hueco guardado en 16 bits.
- `engine.ts`: `view.close()` dentro de `onClose` ya no se repite sin fin, y `<playlist>.itemCount` existe.
- `engine.ts`: la tolerancia del color de hueco sube a 8 tonos (TinyPlayer), el `clippingColor` de `<theme>` vale para las
  ventanas sin uno propio (TitlebarXP) y la visualización `windowed` se ve aunque debajo no haya skin.
- `wmz.ts`, `engine.ts`: los archivos conservan su carpeta (RevertSuperior repite 13 nombres); un nombre suelto
  sigue encontrando el archivo aunque esté en una carpeta. Guiones también con extensión propia (`.wms_js`).
- `engine.ts`: los cambios de la skin se juntan en una pintada por cuadro, y un `<subview>` con `zIndex` menor que el de
  su `<subview>` padre con fondo va detrás de ese fondo (como en Windows Media Player).
- `engine.ts`, `pixels.ts`: la máscara de cada visualización se reutiliza mientras lo que la tapa se vea igual, y
  reescribir una propiedad con el mismo valor no repinta.
- `engine.ts`: el id de una pieza ya no tapa a `player`, `theme` ni `mediacenter` (Porsche Carrera GT y Snecx Compact
  Player llaman `player` a su ventana y se quedaban sin volumen ni reproducir).
- `engine.ts`, `page.ts`: Sonora puede poner un visualizador suyo sin abrir el menú (`setSonora`), decir cuáles saltarse
  (`sonoraHidden`) y abrir el menú de visualizaciones con la tecla de menú o Mayús+F10.
