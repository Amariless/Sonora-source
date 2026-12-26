#!/usr/bin/env bash
# Publica una versión nueva de Sonora.
#
#   bash scripts/release.sh 0.2.0
#
# Sube la versión en package.json / Cargo.toml / tauri.conf.json, hace commit,
# crea la etiqueta y la sube. Eso dispara .github/workflows/release.yml, que
# compila para Windows y Linux y deja los instaladores como artefactos; se
# publican con scripts/publish-release.py (ver la cabecera del workflow). Las
# apps instaladas se enteran solas desde Configuración → Actualizaciones.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

VERSION="${1:-}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "Uso: bash scripts/release.sh X.Y.Z   (ej. 0.2.0)"
    exit 1
fi
if [ -n "$(git status --porcelain)" ]; then
    echo "Hay cambios sin guardar en git. Haz commit (o guárdalos) antes de publicar."
    exit 1
fi

python3 - "$VERSION" <<'PY'
import json, re, sys
v = sys.argv[1]
def sub_file(path, pattern, repl):
    s = open(path, encoding="utf-8").read()
    s2, n = re.subn(pattern, repl, s, count=1, flags=re.M)
    if n != 1:
        sys.exit(f"No pude actualizar la versión en {path}")
    open(path, "w", encoding="utf-8").write(s2)
sub_file("package.json", r'^(\s*"version":\s*)"[^"]+"', rf'\1"{v}"')
sub_file("src-tauri/tauri.conf.json", r'^(\s*"version":\s*)"[^"]+"', rf'\1"{v}"')
sub_file("src-tauri/Cargo.toml", r'^version = "[^"]+"', f'version = "{v}"')
sub_file("src-tauri/Cargo.lock", r'(name = "sonora"\nversion = )"[^"]+"', rf'\1"{v}"')
# package-lock.json repite la versión dos veces (la raíz y el paquete "").
lock = open("package-lock.json", encoding="utf-8").read()
lock, n = re.subn(r'("name": "sonora",\n\s*"version": )"[^"]+"', rf'\1"{v}"', lock)
if n != 2:
    sys.exit("No pude actualizar la versión en package-lock.json")
open("package-lock.json", "w", encoding="utf-8").write(lock)
PY

git add package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock
# Si la versión ya se había subido a mano al preparar la publicación, no hay nada que confirmar.
git diff --cached --quiet || git commit -m "Versión $VERSION"
git tag "v$VERSION"
git push origin HEAD "v$VERSION"
echo
echo "Listo: la etiqueta v$VERSION está en GitHub. Sigue el progreso en la pestaña Actions y después publica con:"
echo "  gh run download <id> -D release-files && python3 scripts/publish-release.py --repo Amariless/Sonora --dir release-files"
