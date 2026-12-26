#!/usr/bin/env python3
"""Arma src/assets/licenses.txt: los avisos de licencia de todo lo ajeno que viaja dentro de Sonora.

Se corre a mano al cambiar dependencias:  python3 scripts/gen-licenses.py
"""
import json
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PREFIXES = ("license", "licence", "copying", "notice", "unlicense", "ofl")


CRT_FONTS = [
    ("Terminess", "terminess", "OFL-1.1"),
    ("BigBlue Terminal, by VileR", "bigblue", "CC-BY-SA-4.0, subset"),
    ("Departure Mono", "departure", "OFL-1.1"),
    ("3270 font", "ibm-3278", "BSD-3-Clause"),
    ("Iosevka", "iosevka", "OFL-1.1"),
    ("JetBrains Mono", "jetbrains-mono", "OFL-1.1"),
    ("Fira Code", "fira-code", "OFL-1.1"),
    ("Hack", "hack", "MIT and Bitstream Vera"),
    ("Px IBM VGA 8x16, by VileR (int10h.org)", "ibm-vga", "CC-BY-SA-4.0"),
    ("Pet Me, by Kreative Korporation", "pet-me", "Kreative Software Relay Fonts Free Use License 1.2f"),
    ("Pet Me 64, by Kreative Korporation", "pet-me-64", "Kreative Software Relay Fonts Free Use License 1.2f"),
    ("Print Char 21, by Kreative Korporation", "print-char-21", "Kreative Software Relay Fonts Free Use License 1.2f"),
    ("Atari Classic, by Mark Simonson", "atari-classic", "freeware, free redistribution"),
]


def license_files(folder: Path):
    texts = []
    for f in sorted(folder.iterdir()):
        if f.is_file() and f.name.lower().startswith(PREFIXES) and f.stat().st_size < 200_000:
            texts.append(f.read_text(encoding="utf-8", errors="replace").strip())
    return texts


def key_of(text: str) -> str:
    """Agrupa copias del mismo texto aunque cambien los saltos de línea; el texto de Apache 2.0 es uno solo."""
    flat = " ".join(text.split())
    if "Apache License" in flat[:200] and "TERMS AND CONDITIONS FOR USE" in flat and len(flat) > 8000:
        return "apache-2.0"
    return flat


def crates():
    found = {}
    for target in ("x86_64-unknown-linux-gnu", "x86_64-pc-windows-msvc"):
        meta = json.loads(subprocess.check_output(
            ["cargo", "metadata", "--format-version", "1", "--filter-platform", target],
            cwd=ROOT / "src-tauri",
        ))
        by_id = {p["id"]: p for p in meta["packages"]}
        nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
        # Solo lo que acaba dentro del programa: nada de dependencias de pruebas ni de compilación.
        pending, seen = [meta["resolve"]["root"]], set()
        while pending:
            node = pending.pop()
            if node in seen:
                continue
            seen.add(node)
            for dep in nodes[node]["deps"]:
                if any(k["kind"] is None for k in dep["dep_kinds"]):
                    pending.append(dep["pkg"])
        for pid in seen - {meta["resolve"]["root"]}:
            p = by_id[pid]
            found[(p["name"], p["version"])] = (p.get("license") or "ver archivo", Path(p["manifest_path"]).parent, p.get("repository") or "")
    return found


def npm_packages():
    root = json.loads((ROOT / "package.json").read_text())
    pending, found = list(root.get("dependencies", {})), {}
    while pending:
        name = pending.pop()
        folder = ROOT / "node_modules" / name
        if name in found or not (folder / "package.json").exists():
            continue
        pkg = json.loads((folder / "package.json").read_text())
        repo = pkg.get("repository") or ""
        found[name] = (pkg.get("license") or "ver archivo", folder, repo.get("url", "") if isinstance(repo, dict) else repo, pkg.get("version", ""))
        pending.extend(pkg.get("dependencies", {}))
    return found


def main():
    groups = {}  # clave del texto -> (texto, paquetes que lo llevan)
    without = []
    entries = [(f"{n} {v}", lic, folder, repo) for (n, v), (lic, folder, repo) in crates().items()]
    entries += [(f"{n} {v}", lic, folder, repo) for n, (lic, folder, repo, v) in npm_packages().items()]
    for label, lic, folder, repo in sorted(entries, key=lambda e: e[0].lower()):
        if label.startswith("webamp "):
            continue
        texts = license_files(folder)
        line = f"{label} — {lic}" + (f" — {repo}" if repo else "")
        if not texts:
            without.append(line)
            continue
        for text in texts:
            lines = groups.setdefault(key_of(text), (text, []))[1]
            if line not in lines:
                lines.append(line)
    # Webamp llega ya empaquetado (sin texto propio ni dependencias declaradas): sus avisos van aparte.
    for extra in json.loads((ROOT / "scripts" / "licencias-webamp.json").read_text(encoding="utf-8")):
        line = f"{extra['name']} — {extra['license']}" + (f" — {extra['repo']}" if extra["repo"] else "")
        groups.setdefault(key_of(extra["text"]), (extra["text"], []))[1].append(line)

    # Las letras de los temas CRT y el código copiado dentro del repositorio.
    for name, font, licence in CRT_FONTS:
        text = (ROOT / "src" / "assets" / "crt" / "fonts" / f"{font}.LICENSE.txt").read_text(encoding="utf-8", errors="replace").replace("\r", "").strip()
        groups.setdefault(key_of(text), (text, []))[1].append(f"{name} (console mode font) — {licence}")
    text = (ROOT / "src" / "assets" / "theme-fonts" / "ChicagoFLF.LICENSE.txt").read_text(encoding="utf-8").strip()
    groups.setdefault(key_of(text), (text, []))[1].append("ChicagoFLF, by Robin Casady (\"1-bit\" theme font) — public domain")
    vendored = ROOT / "src" / "vendor" / "webamp-modern" / "LICENSE.txt"
    if vendored.exists():
        text = vendored.read_text(encoding="utf-8").strip()
        groups.setdefault(key_of(text), (text, []))[1].append("webamp-modern (Winamp .wal skins), included in modified form — MIT — https://github.com/captbaritone/webamp")

    text = (ROOT / "src" / "wmz" / "engine" / "LICENSE").read_text(encoding="utf-8").strip()
    groups.setdefault(key_of(text), (text, []))[1].append("nts-desktop-wmp skin engine (Windows Media Player .wmz skins), adapted — MIT — https://github.com/data-tuna/nts-desktop-wmp")

    text = (ROOT / "src" / "styles" / "7css.LICENSE.txt").read_text(encoding="utf-8").replace("\r", "").strip()
    groups.setdefault(key_of(text), (text, []))[1].append("7.css 0.21.1 (\"Cristal\" theme), adapted — MIT — https://github.com/khang-nd/7.css")

    out = [
        # En inglés, como las propias licencias: es el mismo texto para todos los idiomas de la app.
        "SONORA — THIRD-PARTY NOTICES",
        "",
        "Sonora is free software under the GNU General Public License, version 3 or later, without any",
        "warranty. Source code: https://github.com/Amariless/Sonora-source",
        "What follows keeps its own license.",
        "",
        "CRT screen (console mode)",
        "· cool-retro-term, Copyright (c) 2013-2021 Filippo Scognamiglio. GPL-3.0-or-later. Modified: ported",
        "  to WebGL2 and TypeScript in December 2026. https://github.com/Swordfish90/cool-retro-term",
        "· RetroArch, Copyright (c) The RetroArch team. GPL-3.0. The ribbon of its XMB menu, ported to",
        "  a 2D canvas in December 2026. https://github.com/libretro/RetroArch",
        "",
        "Data and resources",
        "· Headphone equalizer profiles: AutoEq, by Jaakko Pasanen (MIT).",
        "· Continent map in Unwrapped: Natural Earth (public domain).",
        "· Artists' home cities: MusicBrainz (CC0 data); coordinates © OpenStreetMap contributors (ODbL).",
        "· Lyrics: LRCLIB and NetEase; Discord cover art: iTunes Search. Content belongs to its authors.",
        "· Fonts: each under its own license, included below.",
        "",
    ]
    for text, lines in sorted(groups.values(), key=lambda g: g[1][0].lower()):
        out += ["-" * 78, *lines, "", text, ""]
    if without:
        out += ["-" * 78, "Paquetes que declaran su licencia pero no incluyen el texto:", *without, ""]
    target = ROOT / "src" / "assets" / "licenses.txt"
    target.write_text("\n".join(out), encoding="utf-8")
    print(f"{len(entries)} paquetes, {len(groups)} textos, {target.stat().st_size // 1024} KB")


if __name__ == "__main__":
    os.chdir(ROOT)
    main()
