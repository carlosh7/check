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
# La versión que debe servir el servidor: con HEAD es la de package.json (un segundo commit dentro de la misma
# versión). Antes se comparaba con la palabra «HEAD» y el respaldo quedaba llamado «vHEAD-…»: aviso en falso.
VER=$TO; [ "$TO" = "HEAD" ] && VER=$(node -p "require('./package.json').version")
# v12.44.858 (auditoría 2026-12-28, M5): package-lock.json YA se copia — es el candado de versiones
# con el que se reconstruye la imagen en el servidor (docker compose build lee el del directorio).
# Las plantillas retiradas (portainer-stack*.yml, nginx-stack.yml) viven en docs/ desde la v12.44.858.
# La exclusión de *.md no alcanza a public/vendor: sus licencias y su nota de procedencia viajan con
# las librerías (la imagen se construye en el servidor con lo que allí haya).
EXCL=(-- . ':!docs' ':!tests' ':!docker-compose.yml' ':!*.md' ':!scripts/qa' ':!.gitignore')
# … y public/vendor entra aparte y entera (git no tiene «volver a incluir» después de una exclusión):
{ git diff --name-only "v$FROM" "$DST" "${EXCL[@]}"; git diff --name-only "v$FROM" "$DST" -- public/vendor; } | awk '!visto[$0]++' > "$LIST"
# Archivos que el repo YA NO TIENE (borrados, o movidos a otro sitio): no se copian; se respaldan y se
# retiran del servidor para que quede igual que el repositorio.
git diff --name-only --no-renames --diff-filter=D "v$FROM" "$DST" -- . ':!docs' ':!tests' ':!*.md' ':!scripts/qa' 2>/dev/null > "$LIST.gone" || true
# Solo se copian los que existen en el equipo
: > "$LIST.keep"
while IFS= read -r f; do [ -n "$f" ] && [ -f "$REPO/$f" ] && printf '%s\n' "$f" >> "$LIST.keep"; done < "$LIST"
N=$(wc -l < "$LIST.keep"); G=$(wc -l < "$LIST.gone")
echo "▸ $N archivos a desplegar (v$FROM → $DST):"; sed 's/^/   /' "$LIST.keep"
if [ "$G" -gt 0 ]; then echo "▸ $G archivo(s) retirado(s) del repositorio (se respaldan y se quitan del servidor):"; sed 's/^/   /' "$LIST.gone"; fi
[ "$N" -gt 0 ] || { echo "Nada que desplegar."; rm -f "$LIST" "$LIST.keep" "$LIST.gone"; exit 0; }

echo "▸ 0) compuerta local: sintaxis de cada archivo y carga de todos los routers (no se toca el servidor si algo falla)"
GATE=0
while IFS= read -r f; do
  case "$f" in
    *.js) if printf '%s' "$f" | grep -q '^public/'; then cp "$REPO/$f" "$TOOLS/_gate.mjs"; node --check "$TOOLS/_gate.mjs" 2>/dev/null || { echo "   ✗ NO COMPILA: $f"; GATE=1; }; else node --check "$REPO/$f" 2>/dev/null || { echo "   ✗ NO COMPILA: $f"; GATE=1; }; fi;;
  esac
done < "$LIST.keep"
rm -f "$TOOLS/_gate.mjs"
GATE_DATA=$(mktemp -d /tmp/check-gate-XXXXXX)
LOAD=$(cd "$REPO" && DATA_PATH="$GATE_DATA/data" NODE_ENV=test node -e "
require('dotenv').config();
const fs=require('fs');let mal=0,n=0;
for(const f of fs.readdirSync('src/routes')){ if(!f.endsWith('.js')) continue; n++; try{ require('./src/routes/'+f); }catch(e){ mal++; console.log('   ✗ NO CARGA src/routes/'+f+': '+String(e.message).split('\n')[0]); } }
console.log(mal?('GATE_FAIL '+mal):('GATE_OK routers='+n));
setTimeout(function(){ process.exit(0); }, 1500);
" 2>&1 | grep -aE "GATE_|NO CARGA" | tail -8)
[ -n "$LOAD" ] && echo "$LOAD" | sed 's/^/   /'      # muestra "GATE_OK routers=N" o las líneas que no cargan
echo "$LOAD" | grep -q "GATE_FAIL" && GATE=1
echo "$LOAD" | grep -q "GATE_OK" || { echo "   ✗ la carga de routers no llegó a completarse"; GATE=1; }
[ "$GATE" -eq 0 ] || { echo "ABORTO: la compuerta local falló; nada se copió al servidor."; rm -f "$LIST" "$LIST.keep" "$LIST.gone"; rm -rf "$GATE_DATA"; exit 1; }
# v12.44.861 (auditoría 2026-12-28, A36, visto al revisar la base de desarrollo): la compuerta cargaba los routers
# con la configuración del equipo y ABRÍA data/system/database.db del desarrollador (la aplicación escribe al
# arrancar lo que tenga que escribir, y al salir sin cerrar dejaba su archivo de trabajo junto a la base). Ahora
# la carga se hace sobre una carpeta de datos temporal: data/ no se toca.
rm -rf "$GATE_DATA"

# Ensayo (tercer argumento --dry-run): lista los archivos y pasa la compuerta local, pero NO toca el servidor.
if [ "$DRY" = "1" ]; then
    echo "✓ ensayo (v$FROM → $DST): lista y compuerta locales correctas; no se tocó el servidor."
    rm -f "$LIST" "$LIST.keep" "$LIST.gone"; exit 0
fi

echo "▸ 1) respaldo del código actual en el servidor"
# Solo lo que YA existe allí (los archivos nuevos no tienen versión anterior que guardar); si rsync falla de
# verdad, se aborta: este respaldo es la red de seguridad para volver atrás.
ssh -o BatchMode=yes contabo "mkdir -p ~/check-backups/v$VER-$TS && cd /opt/check && while IFS= read -r f; do [ -n \"\$f\" ] && [ -e \"\$f\" ] && printf '%s\n' \"\$f\"; done | rsync -aR --files-from=- . ~/check-backups/v$VER-$TS/ && ls ~/check-backups/v$VER-$TS | wc -l" < <(cat "$LIST.keep" "$LIST.gone")

echo "▸ 2) respaldo de las bases de datos"
ssh -o BatchMode=yes contabo "sudo -n docker exec -i -e VER=$VER -e TS=$TS check-app node -" < "$TOOLS/predeploy-snapshot.js" 2>&1 | { grep -avE '^\S*\[|✓|✗|🔍|✨' || true; } | tail -3

echo "▸ 3) copia de los archivos"
rsync -aiR --files-from="$LIST.keep" "$REPO/" contabo:/opt/check/ | sed 's/^/   /'
# Los retirados del repositorio se quitan del servidor (ya respaldados en el paso 1). Una sola sesión,
# con permisos de administrador (algunos archivos no son del usuario) y comprobando que de verdad faltan.
if [ "$G" -gt 0 ]; then
  # v12.44.859: aquí decía `$SSH` (una variable que nunca se definió) en vez de la orden `ssh`. Este tramo
  # sólo corre cuando el repositorio retiró archivos, y la Fase 4 fue la primera: el guion abortó con
  # «SSH: variable sin asignar» después de copiar y antes de retirar, comprobar huellas y reiniciar.
  RET=$(ssh -o BatchMode=yes contabo "cd /opt/check && while IFS= read -r f; do [ -n \"\$f\" ] || continue; if [ -e \"\$f\" ]; then sudo -n rm -f -- \"\$f\"; fi; if [ -e \"\$f\" ]; then echo \"NO:\$f\"; else echo \"si:\$f\"; fi; done" < "$LIST.gone")
  # `|| true`: sin coincidencias grep devuelve 1 y, con `set -o pipefail`, el guion abortaba aquí en silencio
  # justo cuando TODO había salido bien (ningún archivo sin retirar).
  echo "$RET" | { grep '^si:' || true; } | sed 's/^si:/   - retirado del servidor: /'
  echo "$RET" | { grep '^NO:' || true; } | sed 's/^NO:/   ✗ NO SE PUDO RETIRAR: /'
fi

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
    echo "✓ archivos copiados y verificados en el servidor (v$VER); el contenedor NO se reinició."
    echo "  Siguiente paso: scripts/qa/rebuild-image.sh $VER   (reconstruye la imagen, renueva node_modules y recrea el contenedor)"
    rm -f "$LIST" "$LIST.keep" "$LIST.gone"; exit 0
fi

echo "▸ 5) reinicio del contenedor"
ssh -o BatchMode=yes contabo 'sudo -n docker restart check-app >/dev/null && for i in $(seq 1 40); do S=$(sudo -n docker inspect -f "{{.State.Health.Status}}" check-app 2>/dev/null); [ "$S" = "healthy" ] && { echo "   contenedor sano a los ~$((i*3)) s"; break; }; sleep 3; done; sudo -n docker inspect -f "   estado={{.State.Status}} salud={{.State.Health.Status}} usuario={{.Config.User}}" check-app; echo "   errores de arranque en la bitácora:"; sudo -n docker logs --since 90s check-app 2>&1 | grep -ciE "error|uncaught|fatal" | sed "s/^/      líneas con error: /"'
for i in $(seq 1 20); do V=$(curl -s -m 10 https://chek.smarteventos.co/api/app-version | sed -nE 's/.*"version":"([^"]+)".*/\1/p'); [ "$V" = "$VER" ] && break; sleep 2; done
echo "▸ versión servida en chek.smarteventos.co: $V (esperada $VER)"
[ "$V" = "$VER" ] || { echo "ADVERTENCIA: la versión servida no es la esperada."; exit 1; }
echo "✓ despliegue v$VER completo. Respaldo: ~/check-backups/v$VER-$TS en el servidor."
rm -f "$LIST" "$LIST.keep" "$LIST.gone"
