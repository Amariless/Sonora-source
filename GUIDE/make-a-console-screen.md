# Make a console screen

A screen profile sets the colors and CRT effect of [console mode](console-mode.md). It is one `.json` file.

The console **layouts** (teletext, video store, oscilloscope, handheld) are built into Sonora and can't be made externally; a profile changes colors and effect.

## Try the example

1. Download [`examples/tiny-green-screen.json`](examples/tiny-green-screen.json).
2. Open console mode (**G**) → **Screen** tab → **Load a CRT profile…** and pick the file.

## The file

```json
{
  "format": "crt-profile",
  "formatVersion": 1,
  "name": "Tiny Green",
  "parameters": { "background": "#001204", "text": "#5cff8a", "bloom": 0.5, "screenCurvature": 0.25, "staticNoise": 0.05 }
}
```

`format`, `formatVersion` (1) and `name` are required. Everything in `parameters` is optional.

| Parameter | Values |
| --- | --- |
| `background`, `text`, `frame` | colors, `#rrggbb` |
| `brightness`, `contrast`, `ambientLight`, `bloom`, `burnIn`, `chromaColor`, `saturation` | 0 to 1 |
| `screenCurvature`, `screenRadius`, `margin`, `frameSize`, `frameShininess` | 0 to 1 |
| `staticNoise`, `jitter`, `horizontalSync`, `flickering`, `glowingLine`, `rgbShift` | 0 to 1 |
| `rasterization` | 0 to 4 (line pattern) |
| `scanlineIntensity` | 0 to 1 |
| `scanlineSpacing` | 0.5 to 4 |
| `fontWidth` | 0.5 to 1.5 |
| `blinkingCursor` | `true` or `false` |

Values outside the range are pulled back into it. Profiles exported from cool-retro-term also load.

The easiest way to make one: change a screen with **Adjust the screen…** and save it to a file.
