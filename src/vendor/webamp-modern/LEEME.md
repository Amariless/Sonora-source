# webamp-modern (copia adaptada)

Motor de skins modernas de Winamp (`.wal`) de Jordan Eldredge y colaboradores, licencia MIT (`LICENSE.txt`).
Origen: `packages/webamp-modern` de https://github.com/captbaritone/webamp, commit `934e9c3b7ddc22a8c250bd942bbadc7068f84c6e`.

Se copia solo `src/` y el CSS. **No** se incluyen `assets/` (los marcos «freeform» y la skin de fábrica vienen de
Nullsoft) ni los motores de Sonique, K-Jofol, WMZ y compañía.

Cambios sobre el original (al actualizar hay que repetirlos):

- `skin/AudioPlayer.ts`: reescrito; no reproduce nada, es el puente con Sonora (`window.parent.__sonoraWal`).
- `skin/makiClasses/PlayList.ts`: la lista es la cola de Sonora; sin lectura de etiquetas (se quitó `AudioMetadata.ts`).
- `skin/makiClasses/Avs.ts`: sin butterchurn; usa el visualizador sencillo.
- `skin/makiClasses/AlbumArt.ts`: la portada es la que da Sonora.
- `skin/makiClasses/Movable.ts`: arrastrar la skin arrastra la ventana.
- `skin/makiClasses/ConfigPersistent.ts`: claves de `localStorage` con el prefijo `wal:`.
- `UIRoot.ts`: siguiente, anterior, abrir, minimizar y cerrar van a Sonora.
- `WebampModern.ts`: no carga ninguna skin si no se le pide.
- Seguridad: nada de `innerHTML` con textos de fuera (`PlayListGui.ts`, `MenuItem.ts`, `Text.ts`); `File.ts` no
  pide nada por red; `SkinEngine_WAL.ts` no busca marcos «freeform»; se quitó `SkinEngine_WinampClassic.ts`.
  `wal.html` lleva una CSP estricta. Al actualizar, buscar `innerHTML`, `eval` y `fetch` nuevos.

`tsconfig.json` de esta carpeta: `useDefineForClassFields` en falso (si no, las subclases borran lo que pone `super()`).

La página que lo carga es `wal.html` + `src/wal/main.js`; queda fuera de `tsc` (el `tsconfig.json` del proyecto).
