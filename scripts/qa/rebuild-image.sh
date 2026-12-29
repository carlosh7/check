#!/bin/bash
# rebuild-image.sh — reconstruye la imagen de Check en el servidor y renueva node_modules.
# Uso: scripts/qa/rebuild-image.sh <versión-destino> [--dry-run]
#
# Cuándo: cuando cambian package.json, package-lock.json o Dockerfile. Con copiar archivos y
# reiniciar el contenedor NO basta: en producción las dependencias viven en un volumen con nombre
# montado sobre /usr/src/app/node_modules que tapa el de la imagen.
#
# Antes hay que haber copiado los archivos: scripts/qa/deploy.sh <origen> <destino> --sin-reiniciar
# (ese guion deja los archivos nuevos en /opt/check y NO reinicia; aquí se parte de ahí).
#
#   1) comprueba que en el servidor está el candado de versiones de esta versión (package-lock.json
#      y package.json idénticos a los del equipo) — si no, no empieza
#   2) guarda la imagen actual con una etiqueta de respaldo (para poder volver)
#   3) docker compose build en /opt/check con la plantilla DEL SERVIDOR (no se toca docker-compose.yml),
#      con la app todavía corriendo: aquí no hay caída
#   4) para y quita el contenedor, borra el volumen de node_modules y lo levanta de nuevo
#      (el volumen nuevo se llena con las dependencias de la imagen nueva) — caída de segundos
#   5) espera a que esté sano y sirva la versión, y comprueba las dependencias de dentro
#
# Volver atrás si algo falla (el guion lo escribe con los nombres reales al terminar):
#   docker tag check-check-app:<etiqueta de respaldo> check-check-app:latest
#   restaurar el código de ~/check-backups/<destino>-<fecha>/ en /opt/check
#   docker stop check-app && docker rm check-app && docker volume rm <volumen> && docker compose up -d
set -euo pipefail
TO=${1:-}
DRY=0
for arg in "${@:2}"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    *) echo "opción desconocida: $arg"; exit 2 ;;
  esac
done
[ -n "$TO" ] || { echo "Uso: scripts/qa/rebuild-image.sh <versión-destino> [--dry-run]"; exit 2; }
REPO=$(cd "$(dirname "$0")/../.." && pwd)
SSH="ssh -o BatchMode=yes contabo"
D="sudo -n docker"
cd "$REPO"

echo "▸ 1) el servidor tiene los archivos de la v$TO (hasta terminar seguirá sirviendo la anterior)"
VER=$(curl -s -m 10 https://chek.smarteventos.co/api/app-version | sed -nE 's/.*"version":"([^"]+)".*/\1/p')
echo "   producción sirve ahora: ${VER:-sin respuesta} (al final debe servir $TO)"
# El candado de versiones, el manifiesto y la receta tienen que ser los del equipo: de ellos se construye la imagen.
MAL=0
for f in package.json package-lock.json Dockerfile .dockerignore; do
  L=$(md5sum "$REPO/$f" | cut -d' ' -f1)
  R=$($SSH "md5sum '/opt/check/$f' 2>/dev/null | cut -d' ' -f1")
  if [ "$L" != "$R" ]; then echo "   ✗ DISTINTO en el servidor: $f"; MAL=$((MAL+1)); fi
done
[ "$MAL" -eq 0 ] || { echo "ABORTO: falta copiar archivos. Corre antes: scripts/qa/deploy.sh <origen> $TO --sin-reiniciar"; exit 1; }
echo "   package.json, package-lock.json y Dockerfile idénticos a los del equipo"

# Estado actual (solo lectura): imagen, volumen real de node_modules, versión de Node y nº de paquetes.
ESTADO=$($SSH "cd /opt/check && IMG=\$($D inspect -f '{{.Config.Image}}' check-app) && IMGID=\$($D inspect -f '{{.Image}}' check-app | cut -c8-19) && IMGS=\$($D inspect -f '{{.Image}}' check-app) && VOL=\$($D inspect -f '{{range .Mounts}}{{if eq .Destination \"/usr/src/app/node_modules\"}}{{.Name}}{{end}}{{end}}' check-app) && NODE=\$($D exec check-app node -v) && PAQ=\$($D exec check-app sh -c 'ls node_modules | grep -v \"^\\.\" | wc -l') && SIZE=\$($D images -f \"reference=\$IMG\" --format '{{.Size}}' | head -1) && echo \"imagen=\$IMG id=\$IMGID tamano=\$SIZE volumen=\$VOL node=\$NODE paquetes=\$PAQ\" && echo \"IMGSHA=\$IMGS\"")
echo "▸ ahora en el servidor: $(echo "$ESTADO" | head -1)"
eval "$(echo "$ESTADO" | head -1 | tr ' ' '\n' | sed 's/^/OLD_/')"   # OLD_imagen=… OLD_volumen=… (nombres sin ñ)
eval "$(echo "$ESTADO" | tail -1)"                                    # IMGSHA=sha256:… (la imagen que USA el contenedor)
[ -n "${OLD_volumen:-}" ] && [ "${OLD_volumen#volumen=}" != "" ] || { echo "ABORTO: no pude identificar el volumen de node_modules del contenedor."; exit 1; }
VOL=${OLD_volumen#volumen=}
echo "   volumen de dependencias: $VOL"
[ -n "${IMGSHA:-}" ] || { echo "ABORTO: no pude identificar la imagen que usa el contenedor."; exit 1; }

TAGBAK="backup-$(date +%Y%m%d-%H%M%S)"
if [ "$DRY" = "1" ]; then
  cat <<FIN
✓ ensayo de reconstrucción (v$TO): comprobaciones correctas; no se tocó el servidor.

Haría, en el servidor:
  docker tag $IMGSHA check-check-app:$TAGBAK     (respaldo de la imagen que USA ahora el contenedor)
  cd /opt/check && docker compose build                      (app corriendo; sin caída)
  docker stop check-app && docker rm check-app               (aquí empieza la parada, ~1 min hasta «sano»)
  docker volume rm $VOL
  docker compose up -d                                       (volumen nuevo, desde la imagen)
Vuelta atrás: docker tag check-check-app:$TAGBAK check-check-app:latest, restaurar el código del
respaldo más reciente de ~/check-backups/, y repetir stop / rm / volume rm / up.
FIN
  exit 0
fi

echo "▸ 2) imagen en uso guardada como check-check-app:$TAGBAK"
# Se guarda la imagen que USA el contenedor (por su huella), no la etiqueta «latest»: si alguien
# construyó antes a mano, «latest» ya apunta a la nueva y la anterior quedaría sin respaldo.
if ! $SSH "$D tag $IMGSHA check-check-app:$TAGBAK && $D image inspect -f '{{.Id}} {{.Size}}' check-check-app:$TAGBAK"; then
  echo "ABORTO: no se pudo guardar la imagen actual. Nada cambió en el contenedor."
  echo "  (si ya se construyó a mano antes de guardarla, la imagen anterior puede haber desaparecido del almacén;"
  echo "   en ese caso la vuelta atrás es reconstruir desde los respaldos de ~/check-backups/)"
  exit 1
fi

echo "▸ 3) construcción de la imagen nueva (la app sigue corriendo)"
# La salida completa queda en el servidor (/tmp/check-build-<versión>.log); aquí solo lo importante.
if ! $SSH "cd /opt/check && $D compose build --progress=plain > /tmp/check-build-$TO.log 2>&1; RC=\$?; grep -aE '✅|❌|⚠️|npm error|ERROR' /tmp/check-build-$TO.log | tail -40; exit \$RC"; then
  echo "ABORTO: la construcción falló. Nada cambió en el contenedor (la imagen anterior sigue en uso)."
  echo "  detalle: ssh contabo 'tail -60 /tmp/check-build-$TO.log'"
  exit 1
fi

echo "▸ 4) cambio de contenedor (detención breve)"
$SSH "cd /opt/check && $D stop check-app >/dev/null && $D rm check-app >/dev/null && $D volume rm $VOL >/dev/null && $D compose up -d 2>&1 | tail -3"

echo "▸ 5) espera a que esté sano y sirva la v$TO"
SALUD=""
for i in $(seq 1 60); do
  S=$($SSH "$D inspect -f '{{.State.Health.Status}}' check-app 2>/dev/null" || true)
  [ "$S" = "healthy" ] && { SALUD="healthy a los ~$((i*3)) s"; break; }
  sleep 3
done
V=""
for i in $(seq 1 20); do
  V=$(curl -s -m 10 https://chek.smarteventos.co/api/app-version | sed -nE 's/.*"version":"([^"]+)".*/\1/p')
  [ "$V" = "$TO" ] && break
  sleep 2
done
NUEVO=$($SSH "cd /opt/check && $D exec check-app sh -c 'node -v; ls node_modules | grep -v \"^\\.\" | wc -l; test -d node_modules/jest && echo \"jest: PRESENTE\" || echo \"jest: ausente\"; test -d node_modules/.bin && ls node_modules/.bin | wc -l' | tr '\n' ' '; $D inspect -f '{{.State.Status}} {{.State.Health.Status}} {{.Config.User}}' check-app; $D images --format '{{.Size}}' check-check-app | head -1" | tr '\n' ' ')
echo "   salud: ${SALUD:-NO SANA} · versión servida: ${V:-sin respuesta} (esperada $TO)"
echo "   dentro del contenedor: $NUEVO"
echo "   errores de arranque en la bitácora: $($SSH "$D logs --tail 200 check-app 2>&1 | grep -aciE 'cannot find module|MODULE_NOT_FOUND|Error: Cannot' || true")"
if [ "$SALUD" != "" ] && [ "$V" = "$TO" ]; then
  echo "✓ imagen reconstruida y contenedor renovado (v$TO). Imagen anterior: check-check-app:$TAGBAK"
  echo "  volver atrás: docker tag check-check-app:$TAGBAK check-check-app:latest; restaurar el código de ~/check-backups/; docker stop check-app && docker rm check-app && docker volume rm $VOL && docker compose up -d"
else
  echo "FALLO: el contenedor no quedó sano con la versión esperada. NO se aplicó la vuelta atrás automáticamente."
  echo "  mira: ssh contabo 'sudo docker logs --tail 100 check-app'"
  echo "  volver atrás: docker tag check-check-app:$TAGBAK check-check-app:latest; restaurar el código de ~/check-backups/; docker stop check-app && docker rm check-app && docker volume rm $VOL && docker compose up -d"
  exit 1
fi
