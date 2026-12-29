#!/usr/bin/env bash
# Prueba NEGATIVA de la compuerta de scripts/qa/deploy.sh (en seco; no toca el repo ni el servidor).
# Hace una copia temporal del repo, confirma dos archivos rotos y lanza el despliegue de esa copia
# con --dry-run: debe abortar con código 1 señalando los archivos, antes de tocar nada.
# Uso: scripts/qa/test-deploy-gate.sh [raíz-del-repo]
set -u
SRC=${1:-$(cd "$(dirname "$0")/../.." && pwd)}
T=$(mktemp -d)
cd "$SRC" || exit 1
# copia de trabajo: código y scripts; node_modules enlazado; sin .git, datos ni subidas
mkdir -p "$T"
tar -c --exclude=node_modules --exclude=.git --exclude=data --exclude=uploads . | tar -x -C "$T"
ln -s "$SRC/node_modules" "$T/node_modules"
cp "$SRC/.env" "$T/.env" 2>/dev/null
cd "$T" || exit 1
git init -q . && git add -A >/dev/null 2>&1 && git -c user.email=qa@test.local -c user.name=qa commit -qm base >/dev/null 2>&1 && git tag v1.0.0
# cambio posterior a la etiqueta: un archivo con error de sintaxis y un router con importación duplicada
printf 'const x = ;\n' > public/js/roto.js
printf 'const a = require("express");\nconst a = 1;\nmodule.exports = a;\n' > src/routes/zz-duplicado.routes.js
git add -A >/dev/null 2>&1 && git -c user.email=qa@test.local -c user.name=qa commit -qm roto >/dev/null 2>&1
bash scripts/qa/deploy.sh 1.0.0 HEAD --dry-run > "$T/salida.txt" 2>&1
CODIGO=$?
grep -aE "NO COMPILA|NO CARGA|GATE_|ABORTO|ensayo" "$T/salida.txt" | sed 's/^/   /' | cut -c1-150
rm -rf "$T"
echo "código de salida del despliegue: $CODIGO (debe ser 1)"
[ "$CODIGO" -eq 1 ] || { echo "FALLA: la compuerta dejó pasar archivos rotos."; exit 1; }
echo "✓ la compuerta aborta el despliegue con archivos rotos"
