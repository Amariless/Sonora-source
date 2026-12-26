# Make a classic Winamp skin (.wsz)

A classic skin is a `.zip` renamed to `.wsz`, holding bitmap images with fixed names and fixed sizes.

## Try the example

Download [`examples/classic-winamp.wsz`](examples/classic-winamp.wsz) and drop it on Sonora's window, then choose it in **Settings → Appearance → Mini player skin**.

It has only four images:

| File | Size | What it is |
| --- | --- | --- |
| `main.bmp` | 275 × 116 | Main window background (**required**) |
| `cbuttons.bmp` | 136 × 36 | Previous, play, pause, stop, next and eject; top row normal, bottom row pressed |
| `eqmain.bmp` | 275 × 315 | Equalizer window |
| `pledit.bmp` | 280 × 186 | Playlist window |

Where the buttons sit in `cbuttons.bmp`: each of the first four is 23 pixels wide and next is 22, all 18 high, starting at x = 0; eject is 22 × 16 at x = 114. On the main window they appear at y = 88, starting at x = 16.

## Make it yours

1. Unzip the example.
2. Paint over the images, keeping their sizes. Save them as BMP.
3. Zip the files (not the folder that holds them) and rename to `.wsz`.

## The rest of the sheets

Any sheet you leave out stays blank. A complete skin also has `titlebar.bmp`, `shufrep.bmp`, `volume.bmp`, `balance.bmp`, `posbar.bmp`, `playpaus.bmp`, `numbers.bmp`, `text.bmp`, `monoster.bmp`, `viscolor.txt` and `pledit.txt`. Their layout is the original Winamp 2 one; editing an existing skin is the quickest way to learn it.
