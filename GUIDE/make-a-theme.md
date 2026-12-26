# Living themes

*[Español](../docs/temas.md)*

A theme changes the colors, shapes, background and sounds of the **main app**.

It is a folder (or a `.zip`) with a `theme.json` file and, if you like, images, cursors and sounds. A theme cannot
carry code or its own styles: only the values below. Anything Sonora does not recognise is ignored.

## Try the example

1. Download the folder [`examples/tiny-night`](examples/tiny-night).
2. In Sonora, open **Settings → Appearance → Themes** and press **Install from a folder**.
3. Pick the folder. The theme is applied right away: pink accent, floating playback bar, soft glow.
4. To make your own, edit `theme.json`, change `id` and `name`, and install it again.

## The file

```json
{
  "id": "my-theme",
  "name": "My theme",
  "author": "Me",
  "extends": "sonora-dark",
  "scheme": "dark",
  "colors": { "accent": "#ff8fab", "background": "#0b1020" },
  "bar": "float",
  "backdrop": { "kind": "image", "image": "background.png", "react": "music", "strength": 0.6 },
  "sounds": { "click": "tick", "track": "bell.wav" },
  "options": [
    { "id": "green", "label": { "en": "Green accent", "es": "Acento verde" }, "default": false,
      "on": { "colors": { "accent": "#8fffab" } } }
  ]
}
```

| Field | Values |
| --- | --- |
| `id` | lowercase letters, digits and hyphens (required) |
| `name` | required |
| `extends` | `sonora-dark`, `sonora-light`… anything missing is inherited from it |
| `scheme` | `dark`, `light` |
| `colors` | `background`, `surface`, `surface_elevated`, `text_primary`, `text_secondary`, `accent`, `accent_secondary`, `border` (`#rrggbb` or `rgba()`) |
| `surfaces` | `titlebar`, `sidebar`, `playerbar` (can be translucent to let the backdrop show) |
| `fonts` | `display`, `body`: Inter, Space Grotesk, Bricolage Grotesque, Comfortaa, Fraunces, IBM Plex Mono, JetBrains Mono, Outfit |
| `radius` | 0 to 28 |
| `controls` | `soft`, `sharp`, `pill` |
| `bar` | `classic`, `wide`, `line`, `float` |
| `playButton` | `icon`, `filled`, `solid`, `light`, `ring`, `accentRing`, `soft`, `square`, `pill` |
| `seek` | `line`, `waveform`, `reactive` |
| `backdrop` | `kind`: `none`, `glow`, `horizon`, `rain`, `image`; `react`: `music`, `none`; `colors`: `theme`, `cover`; `strength`: 0 to 1 |
| `transitionMs` | 0 to 600 |
| `cursors` | `default`, `pointer`: a `.png` or `.cur` in the folder (32×32 at most) |
| `sounds` | `click`, `track`: `tick`, `clack`, `drop`, `chime` or an audio file in the folder. Off by default |

Limits: 5 MB per file, 20 MB in total, 40 files.

Animated backdrops only move while music is playing and the window is in use. In light mode or with "reduce motion"
they stay still.
