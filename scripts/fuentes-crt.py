#!/usr/bin/env python3
"""Prepara las letras de los temas CRT a partir de app/qml/fonts del fork de cool-retro-term.

Las que permiten modificación (OFL, MIT, BSD, CC BY-SA) se recortan a los alfabetos latino, griego y cirílico y
a los signos de cajas y figuras, en WOFF. Las que no la permiten (Kreative, Atari) se copian sin tocar.

Uso: python3 scripts/fuentes-crt.py <carpeta app/qml/fonts del fork>   (necesita fontTools)
"""
import pathlib
import shutil
import subprocess
import sys

from fontTools import subset

OUT = pathlib.Path(__file__).resolve().parent.parent / "src" / "assets" / "crt" / "fonts"
RANGES = "0020-007E,00A0-024F,0370-03FF,0400-04FF,2000-206F,20AC,2122,2190-2199,2500-259F,25A0-25FF,2661,2665,266A,2759,275A,276E,276F"

# nombre en el perfil -> (archivo del fork, archivo de salida, se puede recortar, licencia)
FONTS = {
    "terminess": ("terminus/TerminessNerdFontMono-Regular.ttf", True, "terminus/LICENSE-Terminess.txt"),
    "bigblue": ("bigblue-terminal/BigBlueTerm437NerdFontMono-Regular.ttf", True, "bigblue-terminal/LICENSE.TXT"),
    "departure": ("departure-mono/DepartureMonoNerdFontMono-Regular.otf", True, "departure-mono/LICENSE"),
    "ibm-3278": ("ibm-3278/3270NerdFontMono-Regular.ttf", True, "ibm-3278/LICENSE.txt"),
    "iosevka": ("iosevka/IosevkaTermNerdFontMono-Regular.ttf", True, "iosevka/LICENSE.txt"),
    "jetbrains-mono": ("jetbrains-mono/JetBrainsMonoNerdFontMono-Regular.ttf", True, "jetbrains-mono/LICENSE.txt"),
    "fira-code": ("fira-code/FiraCodeNerdFontMono-Regular.ttf", True, "fira-code/LICENSE.txt"),
    "hack": ("hack/HackNerdFontMono-Regular.ttf", True, "hack/LICENSE.txt"),
    "ibm-vga": ("oldschool-pc-fonts/PxPlus_IBM_VGA_8x16.ttf", False, "oldschool-pc-fonts/LICENSE.TXT"),
    "pet-me": ("pet-me/PetMe.ttf", False, "pet-me/FreeLicense.txt"),
    "pet-me-64": ("pet-me/PetMe64.ttf", False, "pet-me/FreeLicense.txt"),
    "print-char-21": ("apple2/PrintChar21.ttf", False, "apple2/FreeLicense.txt"),
    "atari-classic": ("atari-400-800/AtariClassic-Regular.ttf", False, "atari-400-800/Read Me.pdf"),
}


def main() -> None:
    src = pathlib.Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)
    for name, (file, cut, licence) in FONTS.items():
        source = src / file
        if cut:
            options = subset.Options(flavor="woff", layout_features=["kern"], name_IDs=["*"], notdef_outline=True)
            font = subset.load_font(source, options)
            subsetter = subset.Subsetter(options)
            subsetter.populate(unicodes=subset.parse_unicodes(RANGES))
            subsetter.subset(font)
            subset.save_font(font, OUT / f"{name}.woff", options)
        else:
            shutil.copyfile(source, OUT / f"{name}.ttf")
        if licence.endswith(".pdf"):
            # La licencia va dentro de su documentación: se guarda el PDF (lo exige) y su texto.
            shutil.copyfile(src / licence, OUT / f"{name}.LICENSE.pdf")
            subprocess.run(["pdftotext", "-layout", str(src / licence), str(OUT / f"{name}.LICENSE.txt")], check=True)
        else:
            shutil.copyfile(src / licence, OUT / f"{name}.LICENSE.txt")
        out = OUT / (f"{name}.woff" if cut else f"{name}.ttf")
        print(f"{out.name}: {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
