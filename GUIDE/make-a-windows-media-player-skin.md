# Make a Windows Media Player skin (.wmz)

A `.wmz` is a `.zip` with a `.wms` file (the layout, in XML), bitmap images and, if you want, `.js` scripts. Sonora runs them on Linux and Windows.

## Try the example

Download [`examples/windows-media-player.wmz`](examples/windows-media-player.wmz), drop it on Sonora's window and choose it as the mini player skin.

## The layout

```xml
<theme title="Tiny">
  <view id="main" width="240" height="80" backgroundImage="back.bmp" titleBar="false">
    <text left="8" top="4" width="224" height="14" foregroundColor="#EBEEF8"
          value="wmpprop:player.currentMedia.name"/>
    <button left="76" top="34" image="play.bmp" downImage="play_down.bmp"
            onClick="player.controls.play();" upToolTip="Play"/>
  </view>
</theme>
```

- `wmpprop:` keeps a value up to date, here the song title.
- Buttons run a line of JScript: `player.controls.play()`, `.pause()`, `.stop()`, `.previous()`, `.next()`.
- A `clippingColor` on the view (often magenta, `#FF00FF`) cuts that color out of the background.
- Scripts run isolated: they can't reach your files or the internet.

## Pack it

Zip the files (not their folder) and rename to `.wmz`.

## What isn't supported

Video (the cover shows instead), disc burning and reading, web pages, and clicks passing through transparent areas.
