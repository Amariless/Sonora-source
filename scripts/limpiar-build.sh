#!/usr/bin/env bash
# Mantiene src-tauri/target/ dentro de un tope sin perder lo que acelera la próxima compilación.
#   bash scripts/limpiar-build.sh            # (o: npm run limpiar)
#   LIMITE_GB=6 bash scripts/limpiar-build.sh
# De menos a más drástico, y solo mientras el total pase de LIMITE_GB:
#   1) la compilación incremental (`incremental/`) se vacía si pasa de 400 MB: crece con cada
#      cambio y es lo primero que se hincha;
#   2) se borra target/debug (solo sirve para `cargo test`; se rehace en ~1,5 min);
#   3) se borra la compilación release completa (la siguiente tarda ~10 min, pero acota el disco).
# No se borra por antigüedad: este disco es `noatime` y no se sabe qué archivos se usan.
set -u
cd "$(dirname "$0")/../src-tauri" || exit 1
T=target
[ -d "$T" ] || exit 0
LIMITE_GB="${LIMITE_GB:-8}"
mb() { du -sm "$1" 2>/dev/null | cut -f1; }
antes=$(mb "$T")
sobra() { [ "$(mb "$T")" -gt $((LIMITE_GB * 1024)) ]; }

for inc in "$T"/*/incremental "$T"/*/*/incremental; do
  [ -d "$inc" ] && [ "$(mb "$inc")" -gt 400 ] && rm -rf "$inc"
done
if sobra; then
  for d in "$T"/debug "$T"/*/debug; do [ -d "$d" ] && rm -rf "$d"; done
fi
if sobra; then
  for d in "$T"/release "$T"/*/release; do [ -d "$d" ] && rm -rf "$d"; done
fi
echo "target/: $((antes / 1024)) GB → $(( $(mb "$T") / 1024 )) GB (límite ${LIMITE_GB} GB)"
