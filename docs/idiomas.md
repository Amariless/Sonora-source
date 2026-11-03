# Idiomas de Sonora

Cada idioma es **un solo archivo JSON**. Se puede cambiar de idioma en vivo (Configuración → Extras → Idioma) sin reiniciar.

## Dónde viven

| Dónde | Para qué |
| --- | --- |
| `src/locales/<código>.json` | Los idiomas que vienen con Sonora (`es` es el base, `en`…). Se cargan solo cuando se usan. |
| `<carpeta de datos de Sonora>/languages/<código>.json` | Los idiomas del usuario. Se abre desde Configuración → Extras → **Abrir carpeta de idiomas**. |

Si un archivo del usuario tiene el mismo código que uno de la app (por ejemplo `en.json`), **lo del usuario manda** clave por clave: sirve para corregir una traducción sin tocar nada más. Lo que falte en un idioma se ve en español.

## Formato

```json
{
  "_meta": { "name": "Português", "native": "Português", "author": "tu nombre" },
  "Configuración": "Configurações",
  "Guardado en {where}": "Salvo em {where}",
  "uw.exportCopied": "Copiado para a área de transferência"
}
```

* Lo que empieza con `_` es información del archivo (el nombre que se ve en la lista de idiomas).
* Hay dos clases de entradas, que conviven en el mismo archivo:
  * **Por texto**: la clave es el texto exacto, en español, que aparece en la interfaz ("Configuración", "Reproducción"…). Se aplica a los menús, botones y ayudas fijas; nunca a canciones, artistas, álbumes ni playlists del usuario.
  * **Con clave** (`uw.…`): textos que arma el código (con números, plurales, nombres). Llevan valores entre llaves: `{n}`, `{date}`… que se dejan tal cual en la traducción. Para plurales hay una variante por forma: `clave_one`, `clave_other` (y `_zero`, `_two`, `_few`, `_many` si el idioma las usa).
* El texto entre llaves dobles `{{n} días}` es lo que se resalta con color en el Unwrapped: se mantienen las llaves de afuera.

## Cómo crear un idioma nuevo

1. Configuración → Extras → Idioma → **Plantilla para un idioma nuevo**: guarda `_plantilla.json` en la carpeta de idiomas con todos los textos en español.
2. Cópialo con el código del idioma (`ru.json`, `ja.json`…), cambia `_meta.name` y traduce los valores (lo que dejes igual se ve en español).
3. **Recargar idiomas** (o reabrir Configuración) y elígelo en la lista. Los archivos con `_` al principio no se listan como idioma.

Para corregir un idioma existente: **Guardar este idioma para editarlo** crea `<código>.json` completo en la carpeta; edita lo que haga falta y recarga.

## Rendimiento

* En español no corre ningún observador ni traducción.
* En otro idioma, traducir es una búsqueda en un objeto plano por cada texto fijo; solo se miran las zonas de la interfaz (ajustes, menús, diálogos, barra lateral…), y los cambios de la página se traducen apenas llegan (antes de pintar), así que no se ve el texto en español ni un instante.
* Cada idioma de la app es un archivo aparte que se carga solo cuando se elige.

## Para quien programa

* Textos armados en el código: `t("clave", { valor })` (`src/lib/i18n.ts`), con su entrada en `src/locales/es.json`.
* Textos fijos en HTML: no hace falta tocar nada; están en español y el idioma los traduce por texto. Si un contenedor muestra datos del usuario, ponle `data-no-i18n`.
* Zonas traducibles: `SCOPES` en `src/lib/i18n.ts`.
