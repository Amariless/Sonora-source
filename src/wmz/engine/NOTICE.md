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
