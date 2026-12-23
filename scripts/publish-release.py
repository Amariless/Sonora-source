#!/usr/bin/env python3
"""Publica los instaladores ya compilados en el repo PÚBLICO de releases.

Se corre a mano con los archivos descargados de una corrida de
.github/workflows/release.yml (que compila pero no publica):

    gh run download <id> -R <dueño/repo> -D release-files
    python3 scripts/publish-release.py --repo Amariless/Sonora --dir release-files

Necesita la CLI `gh` autenticada con permiso de escritura sobre el repo
público (variable GH_TOKEN, o una sesión de `gh auth login`).

Qué hace:
  1. Lee la versión de src-tauri/tauri.conf.json -> etiqueta v<versión>.
  2. Junta los archivos (Windows .exe, Linux .AppImage/.deb/.rpm), los firma aquí
     y los sube con NOMBRES FIJOS (Sonora-Windows-Setup.exe, etc.) — así el
     enlace .../releases/latest/download/Sonora-Windows-Setup.exe siempre baja
     la última versión.
  3. Genera latest.json (lo que lee el actualizador de la app) con la firma
     de cada paquete, y lo sube junto con los instaladores.
"""
import argparse
import datetime
import glob
import hashlib
import json
import os
import subprocess
import sys

STABLE_NAMES = {
    "windows": "Sonora-Windows-Setup.exe",
    "linux-appimage": "Sonora-Linux-x86_64.AppImage",
    "linux-deb": "Sonora-Linux-amd64.deb",
    "linux-rpm": "Sonora-Linux-x86_64.rpm",
    # El programa suelto: con él se actualizan solas las copias que no son AppImage (ver updater.rs).
    "linux-bin": "Sonora-Linux-x86_64",
}


def find_one(directory, pattern):
    hits = sorted(glob.glob(os.path.join(directory, "**", pattern), recursive=True))
    return hits[0] if hits else None


def run(cmd, check=True):
    print("+", " ".join(cmd), flush=True)
    return subprocess.run(cmd, check=check)


def notes_for(root, version):
    """Las notas de esa versión en docs/release-notes.md (el bloque «## X.Y.Z»)."""
    path = os.path.join(root, "docs", "release-notes.md")
    if not os.path.exists(path):
        return ""
    with open(path, encoding="utf-8") as f:
        for block in f.read().split("## "):
            title, _, body = block.partition("\n")
            if title.strip() == version:
                return body.strip()
    return ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True, help="repo público, ej. Amariless/Sonora")
    ap.add_argument("--dir", required=True, help="carpeta con los archivos compilados")
    ap.add_argument("--notes", default="", help="notas de la versión (opcional)")
    ap.add_argument("--draft", action="store_true", help="dejarla en borrador, para probarla antes")
    args = ap.parse_args()

    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(root, "src-tauri", "tauri.conf.json"), encoding="utf-8") as f:
        version = json.load(f)["version"]
    tag = f"v{version}"

    exe = find_one(args.dir, "*-setup.exe")
    appimage = find_one(args.dir, "*.AppImage")
    deb = find_one(args.dir, "*.deb")
    rpm = find_one(args.dir, "*.rpm")
    binary = find_one(args.dir, STABLE_NAMES["linux-bin"])
    if not exe and not appimage:
        sys.exit("No se encontró ningún instalador en " + args.dir)

    staging = os.path.join(args.dir, "_publish")
    os.makedirs(staging, exist_ok=True)
    uploads = []
    platforms = {}
    base_url = f"https://github.com/{args.repo}/releases/download/{tag}"

    key = os.environ.get("TAURI_SIGNING_KEY_FILE", os.path.expanduser("~/.tauri/sonora-updater.key"))

    def sign(path):
        """Firma en este equipo; la clave se pasa por ruta y no se lee aquí."""
        if not os.path.exists(key):
            sys.exit(f"Falta la clave de las actualizaciones: {key}")
        env = {**os.environ, "TAURI_SIGNING_PRIVATE_KEY_PASSWORD": os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "")}
        subprocess.run(["npx", "tauri", "signer", "sign", "-f", key, os.path.abspath(path)], check=True, cwd=root, env=env,
                       stdout=subprocess.DEVNULL)

    def stage(src, stable, platform_key=None):
        dst = os.path.join(staging, stable)
        with open(src, "rb") as a, open(dst, "wb") as b:
            b.write(a.read())
        uploads.append(dst)
        if platform_key:
            sig_path = src + ".sig"
            sign(src)
            with open(sig_path, encoding="utf-8") as sf:
                platforms[platform_key] = {"signature": sf.read().strip(), "url": f"{base_url}/{stable}"}

    if exe:
        stage(exe, STABLE_NAMES["windows"], "windows-x86_64")
    if appimage:
        stage(appimage, STABLE_NAMES["linux-appimage"], "linux-x86_64")
    if deb:
        stage(deb, STABLE_NAMES["linux-deb"])
    if rpm:
        stage(rpm, STABLE_NAMES["linux-rpm"])
    if binary:
        stage(binary, STABLE_NAMES["linux-bin"], "linux-x86_64-bin")

    if not args.notes:
        args.notes = notes_for(root, version)

    latest = {
        "version": version,
        "notes": args.notes,
        "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }
    latest_path = os.path.join(staging, "latest.json")
    with open(latest_path, "w", encoding="utf-8") as f:
        json.dump(latest, f, indent=2)
    uploads.append(latest_path)

    sums_path = os.path.join(staging, "SHA256SUMS")
    with open(sums_path, "w", encoding="utf-8") as f:
        for path in uploads:
            if path != latest_path:
                with open(path, "rb") as h:
                    f.write(f"{hashlib.file_digest(h, 'sha256').hexdigest()}  {os.path.basename(path)}\n")
    uploads.append(sums_path)

    exists = subprocess.run(["gh", "release", "view", tag, "--repo", args.repo],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    if exists:
        run(["gh", "release", "upload", tag, "--repo", args.repo, "--clobber", *uploads])
    else:
        run(["gh", "release", "create", tag, "--repo", args.repo, "--title", f"Sonora {version}",
             "--notes", args.notes or f"Sonora {version}", *(["--draft"] if args.draft else []), *uploads])
    print(f"Publicado {tag} en {args.repo}")


if __name__ == "__main__":
    main()
