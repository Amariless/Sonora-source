#!/usr/bin/env python3
"""
Descarga la base de datos pública de AutoEq (github.com/jaakkopasanen/AutoEq,
licencia open source) y la convierte al formato de perfiles de EQ por
auricular que usa Sonora (src-tauri/eq_profiles/headphones/*.json).

AutoEq mide cientos de modelos de auriculares y publica la curva de
compensación paramétrica (ParametricEQ.txt) necesaria para que cada modelo
suene "neutro". Es exactamente la fuente que mencionaste de Poweramp/config
por marca-modelo, y es de la comunidad / abierta, así que la usamos tal cual
en vez de intentar extraer nada de apps cerradas.

Uso:
    python3 fetch_autoeq_profiles.py --out ../src-tauri/eq_profiles/headphones

Nota: este script pega contra la API de GitHub, que tiene rate limit bajo
sin autenticación (60 req/hora). Si tienes muchos modelos que convertir,
generá un token personal de GitHub y pásalo con --token para subir el
límite a 5000 req/hora.
"""
import argparse
import json
import re
import sys
import time
import urllib.parse
import urllib.request

API_BASE = "https://api.github.com/repos/jaakkopasanen/AutoEq/contents"
RAW_BASE = "https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master"


def gh_get(path: str, token: str | None):
    # Bug real: los nombres de carpeta/archivo de AutoEq traen espacios y
    # paréntesis (ej. "Apple AirPods (1st generation)") — sin
    # URL-encodearlos, urllib rechaza la URL entera con "control characters".
    encoded_path = "/".join(urllib.parse.quote(seg) for seg in path.split("/"))
    req = urllib.request.Request(f"{API_BASE}/{encoded_path}")
    req.add_header("User-Agent", "sonora-eq-fetcher")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read())


def parse_parametric_eq_txt(text: str):
    """
    Las líneas de ParametricEQ.txt lucen así:
        Preamp: -6.6 dB
        Filter 1: ON PK Fc 21 Hz Gain 6.7 dB Q 0.32
        Filter 2: ON PK Fc 41 Hz Gain 3.5 dB Q 0.60
        ...
    """
    preamp = 0.0
    bands = []
    for line in text.splitlines():
        m_pre = re.match(r"Preamp:\s*(-?\d+(\.\d+)?)\s*dB", line)
        if m_pre:
            preamp = float(m_pre.group(1))
            continue
        m_band = re.search(
            r"Fc\s+(-?\d+(\.\d+)?)\s*Hz\s+Gain\s+(-?\d+(\.\d+)?)\s*dB\s+Q\s+(-?\d+(\.\d+)?)",
            line,
        )
        if m_band:
            bands.append(
                {
                    "hz": float(m_band.group(1)),
                    "gain_db": float(m_band.group(3)),
                    "q": float(m_band.group(5)),
                }
            )
    return preamp, bands


def walk_and_convert(path: str, out_dir: str, token: str | None, limit: int | None, count: list):
    if limit is not None and count[0] >= limit:
        return
    entries = gh_get(path, token)
    if isinstance(entries, dict) and entries.get("message"):
        print(f"[!] API error en {path}: {entries['message']}", file=sys.stderr)
        return

    for entry in entries:
        if limit is not None and count[0] >= limit:
            return
        if entry["type"] == "dir":
            walk_and_convert(entry["path"].replace("results/", "results/", 1), out_dir, token, limit, count)
            time.sleep(0.1)
        elif entry["name"].endswith("ParametricEQ.txt"):
            raw_url = entry["download_url"]
            with urllib.request.urlopen(raw_url) as resp:
                text = resp.read().decode("utf-8", errors="ignore")
            preamp, bands = parse_parametric_eq_txt(text)
            if not bands:
                continue
            model_name = entry["name"].replace(" ParametricEQ.txt", "")
            safe_name = re.sub(r"[^a-zA-Z0-9_.-]+", "_", model_name)
            out_obj = {
                "name": model_name,
                "preamp_db": preamp,
                "bands": bands,
                "source": "AutoEq (github.com/jaakkopasanen/AutoEq)",
            }
            with open(f"{out_dir}/{safe_name}.json", "w") as f:
                json.dump(out_obj, f, indent=2)
            count[0] += 1
            print(f"  -> {model_name}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="../src-tauri/eq_profiles/headphones")
    ap.add_argument("--token", default=None, help="GitHub personal access token (opcional, sube el rate limit)")
    ap.add_argument("--limit", type=int, default=None, help="máximo de perfiles a bajar (útil para probar)")
    ap.add_argument(
        "--source",
        default="oratory1990",
        help="carpeta fuente dentro de results/ (oratory1990, crinacle, Rtings, etc.)",
    )
    args = ap.parse_args()

    import os

    os.makedirs(args.out, exist_ok=True)
    count = [0]
    walk_and_convert(f"results/{args.source}", args.out, args.token, args.limit, count)
    print(f"\nListo: {count[0]} perfiles convertidos en {args.out}")
