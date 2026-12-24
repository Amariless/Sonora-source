# Temas vivos

*[English](themes.md)*

Un tema es una carpeta (o un `.zip`) con un archivo `theme.json` y, si quieres, imágenes, cursores y sonidos
sueltos. Se instala desde **Configuración → Apariencia → Temas**. No puede traer código ni estilos propios: solo
los valores de abajo. Lo que no se reconoce se ignora.

```json
{
  "id": "mi-tema",
  "name": "Mi tema",
  "author": "Yo",
  "extends": "aurora",
  "scheme": "dark",
  "colors": { "accent": "#ff8fab", "background": "#0b1020" },
  "bar": "float",
  "backdrop": { "kind": "image", "image": "fondo.png", "react": "music", "strength": 0.6 },
  "sounds": { "click": "tick", "track": "campana.wav" },
  "options": [
    { "id": "verde", "label": { "es": "Acento verde", "en": "Green accent" }, "default": false,
      "on": { "colors": { "accent": "#8fffab" } } }
  ]
}
```

| Campo | Valores |
| --- | --- |
| `id` | minúsculas, números y guiones (obligatorio) |
| `name` | obligatorio |
| `extends` | `sonora-dark`, `sonora-light`, `aurora`, `casete`, `lluvia`… lo que falte se hereda de ahí |
| `scheme` | `dark`, `light` |
| `colors` | `background`, `surface`, `surface_elevated`, `text_primary`, `text_secondary`, `accent`, `accent_secondary`, `border` (`#rrggbb` o `rgba()`) |
| `surfaces` | `titlebar`, `sidebar`, `playerbar` (pueden ser translúcidos para que se vea el fondo) |
| `fonts` | `display`, `body`: Inter, Space Grotesk, Bricolage Grotesque, Comfortaa, Fraunces, IBM Plex Mono, JetBrains Mono, Outfit |
| `radius` | 0 a 28 |
| `controls` | `soft`, `sharp`, `pill` |
| `bar` | `classic`, `wide`, `line`, `float` |
| `playButton` | `icon`, `filled`, `solid`, `light`, `ring`, `accentRing`, `soft`, `square`, `pill` |
| `seek` | `line`, `waveform`, `reactive` |
| `backdrop` | `kind`: `none`, `glow`, `horizon`, `rain`, `image`; `react`: `music`, `none`; `colors`: `theme`, `cover`; `strength`: 0 a 1 |
| `transitionMs` | 0 a 600 |
| `cursors` | `default`, `pointer`: un `.png` o `.cur` de la carpeta (32×32 como mucho) |
| `sounds` | `click`, `track`: `tick`, `clack`, `drop`, `chime` o un audio de la carpeta. Vienen apagados |

Límites: 5 MB por archivo, 20 MB en total, 40 archivos.

Los fondos animados solo se mueven mientras suena música y la ventana está en uso. En modo ligero o con «reducir
movimiento» quedan quietos.
