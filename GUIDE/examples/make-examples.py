#!/usr/bin/env python3
"""Builds the minimal theme and skin examples used by the guides. All art is drawn here: no third-party assets.

    python3 make-examples.py
"""
import json
import struct
import zipfile
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
BG, PANEL, INK, ACCENT = (24, 28, 44), (44, 52, 78), (235, 238, 248), (255, 143, 171)


def canvas(w, h, color):
    return [[color] * w for _ in range(h)]


def rect(img, x, y, w, h, color):
    for row in img[y:y + h]:
        row[x:x + w] = [color] * len(row[x:x + w])


def triangle(img, x, y, size, color, left=False):
    for i in range(size):
        width = min(i, size - 1 - i) + 1
        rect(img, x + size // 2 - width if left else x, y + i, width, 1, color)


def icon(img, kind, x, y, color):
    """A 9x9 transport icon with its top-left corner at (x, y)."""
    if kind == "play":
        triangle(img, x + 2, y, 9, color)
    elif kind == "pause":
        rect(img, x + 1, y, 3, 9, color)
        rect(img, x + 5, y, 3, 9, color)
    elif kind == "stop":
        rect(img, x, y, 9, 9, color)
    elif kind == "prev":
        rect(img, x, y, 2, 9, color)
        triangle(img, x + 2, y, 9, color, left=True)
    elif kind == "next":
        triangle(img, x, y, 9, color)
        rect(img, x + 7, y, 2, 9, color)
    elif kind == "eject":
        for i in range(5):
            rect(img, x + 4 - i, y + i, 1 + 2 * i, 1, color)
        rect(img, x, y + 7, 9, 2, color)


def button(w, h, kind, face=PANEL, ink=INK):
    img = canvas(w, h, face)
    icon(img, kind, (w - 9) // 2, (h - 9) // 2, ink)
    return img


def bmp(img):
    h, w = len(img), len(img[0])
    stride = (w * 3 + 3) // 4 * 4
    rows = b"".join(bytes(c for r, g, b in row for c in (b, g, r)).ljust(stride, b"\0") for row in reversed(img))
    return b"BM" + struct.pack("<IHHIIiiHHIIiiII", 54 + len(rows), 0, 0, 54, 40, w, h, 1, 24, 0, len(rows), 0, 0, 0, 0) + rows


def png(img):
    def chunk(name, data):
        return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))

    h, w = len(img), len(img[0])
    raw = b"".join(b"\0" + bytes(c for px in row for c in px) for row in img)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def pack(name, files):
    with zipfile.ZipFile(HERE / name, "w", zipfile.ZIP_DEFLATED) as z:
        for path, data in files.items():
            info = zipfile.ZipInfo(path, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data)


# ---- Classic Winamp: fixed file names and fixed positions ----
def classic():
    main = canvas(275, 116, BG)
    rect(main, 0, 0, 275, 14, PANEL)
    rect(main, 9, 22, 257, 56, (12, 14, 24))
    rect(main, 9, 82, 257, 1, ACCENT)
    # main window buttons: x = 16, 39, 62, 85, 108 (23 px each) and eject at 136
    kinds = ["prev", "play", "pause", "stop", "next"]
    sheet = canvas(136, 36, BG)
    for row, face in enumerate([PANEL, ACCENT]):  # normal, pressed
        for i, kind in enumerate(kinds):
            w = 22 if kind == "next" else 23
            art = button(w - 1, 17, kind, face)
            for y, line in enumerate(art):
                sheet[row * 18 + y][i * 23:i * 23 + w - 1] = line
                if row == 0:
                    main[88 + y][16 + i * 23:16 + i * 23 + w - 1] = line
    for row, face in enumerate([PANEL, ACCENT]):
        for y, line in enumerate(button(21, 15, "eject", face)):
            sheet[row * 16 + y][114:135] = line
            if row == 0:
                main[89 + y][136:157] = line
    # Equalizer and playlist windows: without these two sheets they show up blank.
    equalizer = canvas(275, 315, BG)
    rect(equalizer, 0, 0, 275, 14, PANEL)
    playlist = canvas(280, 186, BG)
    rect(playlist, 0, 0, 280, 20, PANEL)
    pack("classic-winamp.wsz", {"main.bmp": bmp(main), "cbuttons.bmp": bmp(sheet), "eqmain.bmp": bmp(equalizer), "pledit.bmp": bmp(playlist)})


# ---- Modern Winamp: skin.xml plus PNG images ----
def modern():
    back = canvas(240, 80, BG)
    rect(back, 0, 0, 240, 20, PANEL)
    rect(back, 0, 78, 240, 2, ACCENT)
    files = {"bg.png": png(back)}
    xml_bitmaps, xml_buttons = "", ""
    for i, (kind, action) in enumerate([("prev", "PREV"), ("play", "PLAY"), ("pause", "PAUSE"), ("next", "NEXT")]):
        files[f"{kind}.png"] = png(button(40, 32, kind))
        files[f"{kind}-down.png"] = png(button(40, 32, kind, ACCENT))
        xml_bitmaps += f'    <bitmap id="{kind}" file="{kind}.png"/>\n    <bitmap id="{kind}.down" file="{kind}-down.png"/>\n'
        xml_buttons += f'      <button id="{kind}" action="{action}" image="{kind}" downImage="{kind}.down" x="{28 + i * 48}" y="34" tooltip="{kind.title()}"/>\n'
    # Windows go in an included file, as in real skins: one written straight into skin.xml would appear twice.
    files["skin.xml"] = f"""<WinampAbstractionLayer version="0.8">
  <skininfo><name>Tiny</name><version>1.0</version></skininfo>
  <elements>
    <bitmap id="bg" file="bg.png"/>
{xml_bitmaps}  </elements>
  <include file="player.xml"/>
</WinampAbstractionLayer>
""".encode()
    files["player.xml"] = f"""<WinampAbstractionLayer>
  <container id="main" name="Main Window" default_visible="1">
    <layout id="normal" background="bg" default_w="240" default_h="80" minimum_w="240" maximum_w="240" minimum_h="80" maximum_h="80">
      <layer id="drag" image="bg" x="0" y="0" move="1"/>
{xml_buttons}    </layout>
  </container>
</WinampAbstractionLayer>
""".encode()
    pack("modern-winamp.wal", files)


# ---- Windows Media Player: a .wms layout, images and optional JScript ----
def wmp():
    back = canvas(240, 80, BG)
    rect(back, 0, 0, 240, 20, PANEL)
    rect(back, 0, 78, 240, 2, ACCENT)
    files = {"back.bmp": bmp(back)}
    buttons = ""
    for i, (kind, script) in enumerate([("prev", "player.controls.previous()"), ("play", "player.controls.play()"), ("pause", "player.controls.pause()"), ("next", "player.controls.next()")]):
        files[f"{kind}.bmp"] = bmp(button(40, 32, kind))
        files[f"{kind}_down.bmp"] = bmp(button(40, 32, kind, ACCENT))
        buttons += f'    <button left="{28 + i * 48}" top="34" image="{kind}.bmp" downImage="{kind}_down.bmp" onClick="{script};" upToolTip="{kind.title()}"/>\n'
    files["tiny.wms"] = f"""<theme title="Tiny">
  <view id="main" width="240" height="80" backgroundImage="back.bmp" titleBar="false">
    <text left="8" top="4" width="224" height="14" foregroundColor="#EBEEF8" value="wmpprop:player.currentMedia.name"/>
{buttons}  </view>
</theme>
""".encode()
    pack("windows-media-player.wmz", files)


# ---- Normal-mode theme and console screen: plain JSON ----
def json_examples():
    theme = {
        "id": "tiny-night",
        "name": "Tiny Night",
        "author": "Sonora guide",
        "extends": "sonora-dark",
        "scheme": "dark",
        "colors": {"background": "#181c2c", "surface": "#222840", "surface_elevated": "#2c344e", "accent": "#ff8fab"},
        "radius": 14,
        "bar": "float",
        "backdrop": {"kind": "glow", "react": "music", "strength": 0.5},
    }
    (HERE / "tiny-night").mkdir(exist_ok=True)
    (HERE / "tiny-night" / "theme.json").write_text(json.dumps(theme, indent=2) + "\n")
    profile = {
        "format": "crt-profile",
        "formatVersion": 1,
        "name": "Tiny Green",
        "parameters": {"background": "#001204", "text": "#5cff8a", "bloom": 0.5, "screenCurvature": 0.25, "staticNoise": 0.05},
    }
    (HERE / "tiny-green-screen.json").write_text(json.dumps(profile, indent=2) + "\n")


if __name__ == "__main__":
    classic()
    modern()
    wmp()
    json_examples()
