#!/bin/bash
# deploy.sh — ciclo de despliegue a producción de Check (Contabo).
# Uso: scripts/qa/deploy.sh <versión-origen> <versión-destino> [--dry-run] [--sin-reiniciar]
#   --dry-run: solo lista los archivos y pasa la compuerta local; no toca el servidor
#   --sin-reiniciar: hace los pasos 1 a 4 y NO reinicia el contenedor. Se usa cuando cambian
#     package.json / package-lock.json / Dockerfile: después hay que reconstruir la imagen con
#     scripts/qa/rebuild-image.sh (copiar y reiniciar no basta: el volumen node_modules tapa el de
#     la imagen).
#   1) respalda en el servidor el código que se va a pisar (~/check-backups/v<dest>-<ts>)
#   2) respalda las bases de datos (dentro del contenedor)
#   3) copia SOLO los archivos que cambiaron entre los dos tags (nunca docker-compose.yml)
#   4) compara huella md5 de cada archivo local vs servidor
#   5) reinicia el contenedor y espera a que esté sano y sirva la versión nueva
set -euo pipefail
FROM=$1; TO=$2
DRY=0; SINREINICIAR=0
for arg in "${@:3}"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --sin-reiniciar) SINREINICIAR=1 ;;
    *) echo "opción desconocida: $arg"; exit 2 ;;
  esac
done
REPO=$(cd "$(dirname "$0")/../.." && pwd)
TOOLS=$(cd "$(dirname "$0")" && pwd)
TS=$(date +%Y%m%d-%H%M%S)
LIST=$(mktemp)
cd "$REPO"
# destino: una etiqueta (vX.Y.Z) o HEAD (lo último confirmado en la rama)
DST="v$TO"; [ "$TO" = "HEAD" ] && DST="HEAD"
# v12.44.858 (auditoría 2026-12-28, M5): package-lock.json YA se copia — es el candado de versiones
# con el que se reconstruye la imagen en el servidor (docker compose build lee el del directorio).
# Las plantillas retiradas (portainer-stack*.yml, nginx-stack.yml) viven en docs/ desde la v12.44.858.
EXCL=(-- . ':!docs' ':!tests' ':!docker-compose.yml' ':!*.md' ':!scripts/qa' ':!.gitignore')
git diff --name-only "v$FROM" "$DST" "${EXCL[@]}" > "$LIST"
# los archivos borrados no se copian; los que ya no existen localmente se retiran de la lista
grep -vFf <(git diff --name-only --diff-filter=D "v$FROM" "$DST" 2>/dev/null || true) "$LIST" > "$LIST.keep" || true
N=$(wc -l < "$LIST.keep")
echo "▸ $N archivos a desplegar (v$FROM → $DST):"; sed 's/^/   /' "$LIST.keep"
[ "$N" -gt 0 ] || { echo "Nada que desplegar."; rm -f "$LIST" "$LIST.keep"; exit 0; }

echo "▸ 0) compuerta local: sintaxis de cada archivo y carga de todos los routers (no se toca el servidor si algo falla)"
GATE=0
while IFS= read -r f; do
  case "$f" in
    *.js) if printf '%s' "$f" | grep -q '^public/'; then cp "$REPO/$f" "$TOOLS/_gate.mjs"; node --check "$TOOLS/_gate.mjs" 2>/dev/null || { echo "   ✗ NO COMPILA: $f"; GATE=1; }; else node --check "$REPO/$f" 2>/dev/null || { echo "   ✗ NO COMPILA: $f"; GATE=1; }; fi;;
  esac
done < "$LIST.keep"
rm -f "$TOOLS/_gate.mjs"
LOAD=$(cd "$REPO" && NODE_ENV=test node -e "
require('dotenv').config();
const fs=require('fs');let mal=0,n=0;
for(const f of fs.readdirSync('src/routes')){ if(!f.endsWith('.js')) continue; n++; try{ require('./src/routes/'+f); }catch(e){ mal++; console.log('   ✗ NO CARGA src/routes/'+f+': '+String(e.message).split('\n')[0]); } }
console.log(mal?('GATE_FAIL '+mal):('GATE_OK routers='+n));
setTimeout(function(){ process.exit(0); }, 1500);
" 2>&1 | grep -aE "GATE_|NO CARGA" | tail -8)
[ -n "$LOAD" ] && echo "$LOAD" | sed 's/^/   /'      # muestra "GATE_OK routers=N" o las líneas que no cargan
echo "$LOAD" | grep -q "GATE_FAIL" && GATE=1
echo "$LOAD" | grep -q "GATE_OK" || { echo "   ✗ la carga de routers no llegó a completarse"; GATE=1; }
[ "$GATE" -eq 0 ] || { echo "ABORTO: la compuerta local falló; nada se copió al servidor."; rm -f "$LIST" "$LIST.keep"; exit 1; }

# Ensayo (tercer argumento --dry-run): lista los archivos y pasa la compuerta local, pero NO toca el servidor.
if [ "$DRY" = "1" ]; then
    echo "✓ ensayo (v$FROM → $DST): lista y compuerta locales correctas; no se tocó el servidor."
    rm -f "$LIST" "$LIST.keep"; exit 0
fi

echo "▸ 1) respaldo del código actual en el servidor"
ssh -o BatchMode=yes contabo "mkdir -p ~/check-backups/v$TO-$TS && cd /opt/check && (rsync -aR --files-from=- . ~/check-backups/v$TO-$TS/ 2>&1 | grep -v 'No such file' || true) && ls ~/check-backups/v$TO-$TS | wc -l" < "$LIST.keep"

echo "▸ 2) respaldo de las bases de datos"
ssh -o BatchMode=yes contabo "sudo -n docker exec -i -e VER=$TO -e TS=$TS check-app node -" < "$TOOLS/predeploy-snapshot.js" 2>&1 | grep -vE '^\S*\[|✓|✗|🔍|✨' | tail -3

echo "▸ 3) copia de los archivos"
rsync -aiR --files-from="$LIST.keep" "$REPO/" contabo:/opt/check/ | sed 's/^/   /'

echo "▸ 4) huella md5 (local vs servidor)"
BAD=0
while IFS= read -r f; do
  [ -f "$REPO/$f" ] || continue
  L=$(md5sum "$REPO/$f" | cut -d' ' -f1)
  R=$(ssh -o BatchMode=yes contabo "md5sum '/opt/check/$f' 2>/dev/null | cut -d' ' -f1")
  if [ "$L" != "$R" ]; then echo "   ✗ DISTINTO: $f"; BAD=$((BAD+1)); fi
done < "$LIST.keep"
echo "   archivos con huella distinta: $BAD"
[ "$BAD" -eq 0 ] || { echo "ABORTO antes de reiniciar: hay archivos que no coinciden."; exit 1; }

if [ "$SINREINICIAR" = "1" ]; then
    echo "✓ archivos copiados y verificados en el servidor (v$TO); el contenedor NO se reinició."
    echo "  Siguiente paso: scripts/qa/rebuild-image.sh $TO   (reconstruye la imagen, renueva node_modules y recrea el contenedor)"
    rm -f "$LIST" "$LIST.keep"; exit 0
fi

echo "▸ 5) reinicio del contenedor"
ssh -o BatchMode=yes contabo 'sudo -n docker restart check-app >/dev/null && for i in $(seq 1 40); do S=$(sudo -n docker inspect -f "{{.State.Health.Status}}" check-app 2>/dev/null); [ "$S" = "healthy" ] && { echo "   contenedor sano a los ~$((i*3)) s"; break; }; sleep 3; done; sudo -n docker inspect -f "   estado={{.State.Status}} salud={{.State.Health.Status}} usuario={{.Config.User}}" check-app; echo "   errores de arranque en la bitácora:"; sudo -n docker logs --since 90s check-app 2>&1 | grep -ciE "error|uncaught|fatal" | sed "s/^/      líneas con error: /"'
for i in $(seq 1 20); do V=$(curl -s -m 10 https://chek.smarteventos.co/api/app-version | sed -nE 's/.*"version":"([^"]+)".*/\1/p'); [ "$V" = "$TO" ] && break; sleep 2; done
echo "▸ versión servida en chek.smarteventos.co: $V (esperada $TO)"
[ "$V" = "$TO" ] || { echo "ADVERTENCIA: la versión servida no es la esperada."; exit 1; }
echo "✓ despliegue v$TO completo. Respaldo: ~/check-backups/v$TO-$TS en el servidor."
rm -f "$LIST" "$LIST.keep"
