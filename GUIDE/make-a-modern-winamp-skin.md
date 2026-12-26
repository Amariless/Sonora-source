# Make a modern Winamp skin (.wal)

A modern skin is a `.zip` renamed to `.wal`: XML files that describe windows, plus PNG images. Sonora draws them with the webamp-modern engine, which supports most of the format but not all of it.

## Try the example

Download [`examples/modern-winamp.wal`](examples/modern-winamp.wal), drop it on Sonora's window and choose it as the mini player skin.

## The files

`skin.xml` names the skin, lists the images and includes the window:

```xml
<WinampAbstractionLayer version="0.8">
  <skininfo><name>Tiny</name><version>1.0</version></skininfo>
  <elements>
    <bitmap id="bg" file="bg.png"/>
    <bitmap id="play" file="play.png"/>
    <bitmap id="play.down" file="play-down.png"/>
  </elements>
  <include file="player.xml"/>
</WinampAbstractionLayer>
```

`player.xml` is the window:

```xml
<WinampAbstractionLayer>
  <container id="main" name="Main Window" default_visible="1">
    <layout id="normal" background="bg" default_w="240" default_h="80"
            minimum_w="240" maximum_w="240" minimum_h="80" maximum_h="80">
      <layer id="drag" image="bg" x="0" y="0" move="1"/>
      <button id="play" action="PLAY" image="play" downImage="play.down" x="76" y="34" tooltip="Play"/>
    </layout>
  </container>
</WinampAbstractionLayer>
```

- Put each window in an **included file**. A window written straight into `skin.xml` shows up twice.
- `move="1"` makes that area drag the window.
- Common actions: `PLAY`, `PAUSE`, `STOP`, `PREV`, `NEXT`.

## Pack it

Zip the files (not their folder) and rename to `.wal`.
