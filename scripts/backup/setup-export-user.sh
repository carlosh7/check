#!/usr/bin/env bash
# =====================================================================
# setup-export-user.sh — prepara el VPS para la copia externa POR ARRASTRE
# (hallazgo A10, auditoría 2026-12-28, fase 5)
#
# Se ejecuta EN EL VPS, con sudo. Crea un usuario del sistema (checkbak)
# cuya ÚNICA vía de entrada es rsync de LECTURA sobre la carpeta de
# respaldos, limitado en authorized_keys con:
#   restrict,from="<cidr del MacBook>",command="rrsync -ro <carpeta>" <clave>
# Sin shell, sin reenvío de puertos, sólo desde la dirección del MacBook.
# La copia siempre la INICIA el MacBook: el VPS no puede empujar ni borrar
# la copia externa.
#
# USO:
#   sudo bash setup-export-user.sh --pubkey-file <archivo> [--from <cidr>] \
#        [--backups-dir /opt/check/data/system/backups] [--user checkbak] \
#        [--rrsync /usr/bin/rrsync] [--dry-run] [--uninstall] [--yes]
#
#   --pubkey-file  archivo con UNA clave pública ed25519 o rsa del MacBook
#   --from         CIDR desde el que podrá conectar el MacBook (Tailscale);
#                  si se omite se escribe el marcador <ip-tailscale-del-macbook>/32
#                  y HAY QUE revisarlo antes de conectar
#   --backups-dir  carpeta de respaldos a exportar (defecto /opt/check/data/system/backups)
#   --user         usuario exportador (defecto checkbak)
#   --rrsync       ruta de rrsync (defecto /usr/bin/rrsync)
#   --dry-run      imprime cada acción con "(simulación)" y NO cambia nada
#                  (se puede ejecutar sin root)
#   --uninstall    quita la línea de esa clave del authorized_keys
#   --yes          junto a --uninstall: además elimina el usuario y su home
# =====================================================================
set -euo pipefail

PUBKEY_FILE=""
FROM=""
BACKUPS_DIR="/opt/check/data/system/backups"
USER_NAME="checkbak"
RRSYNC="/usr/bin/rrsync"
SIMULACION=0
UNINSTALL=0
YES=0

log() { printf '[setup-export] %s\n' "$*"; }
sim() { printf '[setup-export] (simulación) %s\n' "$*"; }

uso() {
  cat <<'FINUSO'
uso: sudo bash setup-export-user.sh --pubkey-file <archivo> [--from <cidr>] [--backups-dir /opt/check/data/system/backups] [--user checkbak] [--rrsync /usr/bin/rrsync] [--dry-run] [--uninstall] [--yes]

Opciones:
  --pubkey-file <archivo>  clave pública ed25519/rsa del MacBook, UNA línea (obligatoria)
  --from <cidr>            dirección/CIDR Tailscale del MacBook que podrá conectar
  --backups-dir <ruta>     carpeta a exportar (defecto: /opt/check/data/system/backups)
  --user <nombre>          usuario exportador (defecto: checkbak)
  --rrsync <ruta>          ruta de rrsync (defecto: /usr/bin/rrsync)
  --dry-run                simular: mostrar cada acción sin cambiar nada
  --uninstall              quitar la línea de esa clave del authorized_keys
  --yes                    con --uninstall: eliminar también el usuario y su home
FINUSO
}

# Parseo de argumentos (sin secretos: nunca se registran claves privadas)
while (( $# > 0 )); do
  case "$1" in
    --pubkey-file) PUBKEY_FILE="${2:-}"; shift 2 ;;
    --from) FROM="${2:-}"; shift 2 ;;
    --backups-dir) BACKUPS_DIR="${2:-}"; shift 2 ;;
    --user) USER_NAME="${2:-}"; shift 2 ;;
    --rrsync) RRSYNC="${2:-}"; shift 2 ;;
    --dry-run) SIMULACION=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --yes) YES=1; shift ;;
    -h|--help) uso; exit 0 ;;
    *) printf 'argumento desconocido: %s\n' "$1" >&2; uso >&2; exit 2 ;;
  esac
done

if [[ -z "$PUBKEY_FILE" ]]; then
  uso >&2
  exit 2
fi

# --- validar la clave pública de entrada (esto aplica SIEMPRE, también en --dry-run)
if [[ ! -f "$PUBKEY_FILE" || ! -r "$PUBKEY_FILE" ]]; then
  printf 'ERROR: no puedo leer el archivo de clave pública: %s\n' "$PUBKEY_FILE" >&2
  exit 1
fi
CLAVE_PUBLICA="$(sed '/^[[:space:]]*$/d' "$PUBKEY_FILE")"
if [[ -z "$CLAVE_PUBLICA" || "$CLAVE_PUBLICA" == *$'\n'* ]]; then
  printf 'ERROR: el archivo debe contener EXACTAMENTE una línea de clave pública\n' >&2
  exit 1
fi
if printf '%s' "$CLAVE_PUBLICA" | grep -q '[[:space:]]$'; then
  printf 'ERROR: la clave pública termina en espacios o tabuladores\n' >&2
  exit 1
fi
if ! [[ "$CLAVE_PUBLICA" =~ ^(ssh-ed25519|ssh-rsa)[[:space:]][A-Za-z0-9+/=]+([[:space:]]+[^[:space:]][[:print:]]*)?$ ]]; then
  printf 'ERROR: la línea no parece una clave pública ssh-ed25519/ssh-rsa válida\n' >&2
  exit 1
fi
log "clave pública leída (comentario: $(printf '%s' "$CLAVE_PUBLICA" | awk '{print $3}'))"

# --- la restricción de origen: sólo desde la dirección Tailscale del MacBook
if [[ -z "$FROM" ]]; then
  FROM='<ip-tailscale-del-macbook>/32'
  log "AVISO: no pasaste --from; se escribirá el marcador ${FROM} en authorized_keys."
  log "AVISO: revisa ese archivo (o vuelve a pasar --from) antes de dejar el acceso activo."
else
  if ! [[ "$FROM" =~ ^[0-9A-Fa-f.:]+/[0-9]{1,3}$ ]]; then
    printf 'ERROR: --from no parece un CIDR válido (ejemplo de forma: <cidr-tailscale-del-macbook>, tipo 100.64.x.x/32)\n' >&2
    exit 2
  fi
fi

# --- comprobar root SOLO cuando el guion va a cambiar algo (en --dry-run no)
if (( SIMULACION == 0 )) && [[ "$(id -u)" != "0" ]]; then
  printf 'ERROR: este guion debe ejecutarse con sudo (o usa --dry-run para simular sin cambiar nada)\n' >&2
  exit 1
fi

HOME_USUARIO="/var/lib/${USER_NAME}"

# rrsync y carpeta de respaldos: sólo importan cuando hay cambios reales
if (( SIMULACION == 1 )); then
  sim "comprobaría que ${RRSYNC} existe y es ejecutable"
  sim "comprobaría que ${BACKUPS_DIR} existe"
else
  if [[ ! -x "$RRSYNC" ]]; then
    printf 'ERROR: no existe rrsync ejecutable en %s (paquete rsync de Ubuntu lo trae)\n' "$RRSYNC" >&2
    exit 1
  fi
  if [[ ! -d "$BACKUPS_DIR" ]]; then
    printf 'ERROR: no existe la carpeta de respaldos %s\n' "$BACKUPS_DIR" >&2
    exit 1
  fi
  log "ok: ${RRSYNC} ejecutable y ${BACKUPS_DIR} existe"
fi

# --- authorized_keys: ruta y línea EXACTA que se instalará
AK_DIR="${HOME_USUARIO}/.ssh"
AK_FILE="${AK_DIR}/authorized_keys"
LINEA_NUEVA="restrict,from=\"${FROM}\",command=\"${RRSYNC} -ro ${BACKUPS_DIR}\" ${CLAVE_PUBLICA}"

# Ejecuta un comando COMO el usuario exportador (para las comprobaciones reales)
como_usuario() {
  if command -v sudo >/dev/null 2>&1; then
    sudo -u "$USER_NAME" "$@"
  else
    runuser -u "$USER_NAME" -- "$@"
  fi
}

desinstalar() {
  local resto=""
  if (( SIMULACION == 1 )); then
    sim "quitaría de ${AK_FILE} la línea de esta clave"
  else
    if [[ -f "$AK_FILE" ]]; then
      # conserva cualquier OTRA línea; sólo sale la de esta clave
      resto="$(grep -v -F -- "$CLAVE_PUBLICA" "$AK_FILE" 2>/dev/null || true)"
      if [[ -z "$resto" ]]; then
        rm -f -- "$AK_FILE"
        log "authorized_keys quedó sin claves: archivo eliminado"
      else
        printf '%s\n' "$resto" > "$AK_FILE"
        chown "$USER_NAME":"$(id -gn "$USER_NAME")" "$AK_FILE" 2>/dev/null || true
        chmod 600 "$AK_FILE"
        log "línea de la clave eliminada; se conservaron otras líneas"
      fi
    else
      log "no había authorized_keys para ${USER_NAME}; nada que quitar"
    fi
  fi
  if (( YES == 1 )); then
    if (( SIMULACION == 1 )); then
      sim "eliminaría el usuario ${USER_NAME} y su home ${HOME_USUARIO} (userdel -r)"
    else
      if id "$USER_NAME" >/dev/null 2>&1; then
        userdel -r "$USER_NAME" || log "aviso: userdel no pudo terminar (revisa restos de ${HOME_USUARIO})"
        log "usuario ${USER_NAME} y su home eliminados"
      else
        log "el usuario ${USER_NAME} no existía"
      fi
    fi
  else
    log "el usuario ${USER_NAME} y su home SE CONSERVAN; pásame --yes para eliminarlos también"
  fi
  exit 0
}

if (( UNINSTALL == 1 )); then
  # localizar el home real si el usuario ya existe
  if id "$USER_NAME" >/dev/null 2>&1; then
    HOME_USUARIO="$(getent passwd "$USER_NAME" | cut -d: -f6)"
  fi
  desinstalar
fi

# --- crear el usuario del sistema si no existe
if (( SIMULACION == 1 )); then
  if id "$USER_NAME" >/dev/null 2>&1; then
    log "el usuario ${USER_NAME} ya existe; no se tocaría"
    HOME_USUARIO="$(getent passwd "$USER_NAME" | cut -d: -f6)"
  else
    sim "crearía el usuario del sistema ${USER_NAME} (home ${HOME_USUARIO}, shell /bin/sh, sin contraseña)"
    sim "bloquearía la contraseña de ${USER_NAME} (passwd -l)"
  fi
else
  if id "$USER_NAME" >/dev/null 2>&1; then
    HOME_USUARIO="$(getent passwd "$USER_NAME" | cut -d: -f6)"
    log "el usuario ${USER_NAME} ya existe (home ${HOME_USUARIO}); se reutiliza"
  else
    # --shell /bin/sh es necesario: sshd lanza el comando forzado con el shell del usuario
    log "creando usuario del sistema ${USER_NAME} (home ${HOME_USUARIO}, shell /bin/sh)"
    useradd --system --create-home --home-dir "$HOME_USUARIO" --shell /bin/sh "$USER_NAME"
  fi
  # contraseña bloqueada: el acceso es SÓLO por la clave con comando forzado
  passwd -l "$USER_NAME" >/dev/null 2>&1 || log "aviso: passwd -l no terminó bien (la contraseña ya suele estar bloqueada tras useradd --system)"
fi

# --- escribir authorized_keys con EXACTAMENTE la línea limitada
if (( SIMULACION == 1 )); then
  sim "escribiría ${AK_FILE} (carpeta 0700, archivo 0600, propietario ${USER_NAME})"
  # línea exacta que se instalaría (útil para revisar antes de ejecutar en serio)
  printf '%s\n' "$LINEA_NUEVA"
  if [[ -f "$AK_FILE" ]]; then
    if grep -q -F -- "$CLAVE_PUBLICA" "$AK_FILE"; then
      sim "la clave ya estaba; se SUSTITUIRÍA su línea (instalación idempotente)"
    fi
    if grep -v -q -F -- "$CLAVE_PUBLICA" "$AK_FILE"; then
      sim "habría OTRAS líneas/claves en ${AK_FILE}: se conservarían (revísalas)"
    fi
  fi
else
  if [[ -f "$AK_FILE" ]]; then
    if grep -q -F -- "$CLAVE_PUBLICA" "$AK_FILE"; then
      log "la clave ya estaba autorizada; sustituyo su línea (idempotente)"
    fi
    if grep -v -q -F -- "$CLAVE_PUBLICA" "$AK_FILE"; then
      log "AVISO: ${USER_NAME} tenía OTRAS claves autorizadas; se conservan — revísalas"
    fi
  fi
  OTRO_RESTO="$(grep -v -F -- "$CLAVE_PUBLICA" "$AK_FILE" 2>/dev/null || true)"
  install -d -m 0700 -o "$USER_NAME" -g "$(id -gn "$USER_NAME")" "$AK_DIR"
  {
    if [[ -n "$OTRO_RESTO" ]]; then printf '%s\n' "$OTRO_RESTO"; fi
    printf '%s\n' "$LINEA_NUEVA"
  } > "${AK_FILE}.tmp"
  install -m 0600 -o "$USER_NAME" -g "$(id -gn "$USER_NAME")" "${AK_FILE}.tmp" "$AK_FILE"
  rm -f -- "${AK_FILE}.tmp"
  log "authorized_keys instalado: sólo rsync de lectura de ${BACKUPS_DIR}, sólo desde ${FROM}"
fi

# --- comprobación final REAL (sólo fuera de simulación): el usuario debe poder leer
if (( SIMULACION == 0 )); then
  if como_usuario test -r "$BACKUPS_DIR"; then
    log "OK: ${USER_NAME} puede leer ${BACKUPS_DIR}"
  else
    printf 'ERROR: %s NO puede leer %s; revisa permisos (se espera carpeta 755, archivos 644)\n' "$USER_NAME" "$BACKUPS_DIR" >&2
    exit 1
  fi
  MUESTRA="$(find "$BACKUPS_DIR" -maxdepth 1 \( -name 'check_manifest_*.sha256' -o -name 'check_*_backup_*' \) 2>/dev/null | head -n 1 || true)"
  if [[ -n "$MUESTRA" ]]; then
    if como_usuario head -c 16 "$MUESTRA" >/dev/null 2>&1; then
      log "OK: lectura de archivos verificada (muestra: $(basename "$MUESTRA"))"
    else
      printf 'ERROR: %s no pudo leer %s; corrige dueño/permisos o rsync fallará\n' "$USER_NAME" "$MUESTRA" >&2
      exit 1
    fi
  else
    log "aviso: aún no hay archivos de respaldo en ${BACKUPS_DIR} para probar la lectura"
  fi
fi

# --- cómo probar desde el MacBook (sin secretos ni direcciones reales en el registro)
log "listo. Prueba desde el MacBook:"
printf '  rsync -a -e "ssh -i <clave privada en el MacBook> -o IdentitiesOnly=yes" %s@<ip-tailscale-del-vps>:/ <destino>/\n' "$USER_NAME"
