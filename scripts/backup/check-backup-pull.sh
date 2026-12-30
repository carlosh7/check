#!/usr/bin/env bash
# =====================================================================
# check-backup-pull.sh — COPIA EXTERNA POR ARRASTRE de respaldos cifrados
# (hallazgo A10, auditoría 2026-12-28, fase 5)
#
# El MACBOOK inicia la copia (pull) desde el VPS: si el VPS se rompe o lo
# comprometen, nadie puede borrar esta copia externa. Sólo trae archivos
# CIFRADOS + manifiestos + estado de verificación; jamás las instantáneas
# en claro predeploy-*.
#
# USO:
#   bash check-backup-pull.sh
# (sin argumentos: toda la configuración llega por variables de entorno o
#  por el archivo opcional $HOME/.config/check-backup.env; las variables
#  ya presentes en el entorno NUNCA se sobrescriben desde ese archivo).
#
# Variables (ver check-backup.env.example para detalle):
#   CHECK_BACKUP_HOST        (obligatoria si no es modo local) IP Tailscale del VPS
#   CHECK_BACKUP_USER        (defecto checkbak)     usuario exportador del VPS
#   CHECK_BACKUP_SSH_PORT    (defecto 22)
#   CHECK_BACKUP_KEY         (defecto ~/.ssh/check_backup_ed25519)
#   CHECK_BACKUP_DEST        (defecto ~/Check_Backups)
#   CHECK_BACKUP_KEEP_DAYS   (defecto 14; 0 = sin límite)  retención local por edad
#   CHECK_BACKUP_MAX_SETS    (defecto 0 = sin límite)      retención por cantidad
#   CHECK_BACKUP_MAX_BYTES   (defecto 10737418240; 0 = sin límite) retención por tamaño
#   CHECK_BACKUP_MIN_SETS    (defecto 3) piso de juegos que la retención respeta
#   CHECK_BACKUP_STALE_HOURS (defecto 12) avisa si el juego más nuevo es más viejo
#   CHECK_BACKUP_VERIFY_SETS (defecto 8) juegos más nuevos cuyas huellas se comprueban en CADA pasada
#   CHECK_BACKUP_VERIFY_ALL_HOURS (defecto 24) cada cuánto se comprueban las huellas de TODOS
#   CHECK_BACKUP_DRY_RUN=1   muestra lo que haría y no cambia nada (sale 0)
#   CHECK_BACKUP_NO_ALERT=1  registra las alertas pero no las envía por Telegram
#   CHECK_BACKUP_NO_LOGGER=1 no escribe en syslog (útil en pruebas)
#   CHECK_BACKUP_SRC_DIR     SI está definida, modo de PRUEBA SIN RED: la fuente
#                            es esa carpeta local y el rsync no usa ssh.
#
# Salida: líneas "[check-pull] ..." + avisos Telegram (formato del laboratorio:
# "⚠️ check-backup-pull (<host>): <mensaje>") usando ~/.config/telegram.env.
# Los ÉXITOS jamás avisan por Telegram; sólo se registran.
# =====================================================================
set -euo pipefail
shopt -s nullglob

# Red de seguridad: cualquier fallo no anticipado avisa (Telegram si procede)
# y sale con el código del fallo. Los fallos anticipados van por fatal().
# shellcheck disable=SC2154  # codigo se asigna en la propia cadena del trap con $?
trap 'codigo=$?; printf "[check-pull] FATAL: fallo inesperado (linea %s, codigo %s)\n" "${LINENO:-0}" "$codigo" >&2; enviar_telegram "fallo inesperado del arrastre de respaldos (codigo $codigo)" || true; exit "$codigo"' ERR

RE_TS='[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z'

ENV_FILE="${HOME}/.config/check-backup.env"
LOCAL_MODE=0
ERROR_FLAG=0
NUEVOS=0
ESTADO_SERVIDOR="sin datos"
ULTIMO_TS=""
declare -A COMPLETOS=()

# --------------------------- registro y avisos ---------------------------

# Registro único: una línea por paso en pantalla y, si existe logger (syslog),
# lo mismo ahí. CHECK_BACKUP_NO_LOGGER=1 lo apaga (pruebas).
log() {
  printf '[check-pull] %s\n' "$*"
  if [[ "${CHECK_BACKUP_NO_LOGGER:-0}" != "1" ]] && command -v logger >/dev/null 2>&1; then
    logger -t check-backup-pull "$*" 2>/dev/null || true
  fi
}

# Alerta: siempre al registro y, si hay credenciales y no hay NO_ALERT, por
# Telegram. Jamás imprime el token (curl en silencio, salida a /dev/null).
alerta() {
  log "ALERTA: $*"
  enviar_telegram "$*"
}

fatal() {
  alerta "FATAL: $*"
  exit 1
}

# Lee un archivo tipo CLAVE=VALOR (sin eval, por seguridad) y exporta sólo las
# variables que AÚN NO existen en el entorno: el entorno manda siempre.
leer_env_seguro() {
  local f="$1" linea k v
  [[ -f "$f" ]] || return 0
  while IFS= read -r linea || [[ -n "$linea" ]]; do
    linea="${linea%$'\r'}"
    if [[ "$linea" =~ ^[[:space:]]*# ]]; then continue; fi
    if [[ "$linea" =~ ^[[:space:]]*$ ]]; then continue; fi
    if [[ "$linea" != *"="* ]]; then continue; fi
    k="${linea%%=*}"
    v="${linea#*=}"
    k="${k//[[:space:]]/}"
    # sólo nombres válidos de variable: evita exportar basura hostil
    if [[ ! "$k" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then continue; fi
    # quitar UNA capa de comillas envolventes simples o dobles
    if [[ "${#v}" -ge 2 ]]; then
      if [[ "${v:0:1}" == "'" && "${v: -1}" == "'" ]]; then v="${v:1:${#v}-2}"
      elif [[ "${v:0:1}" == '"' && "${v: -1}" == '"' ]]; then v="${v:1:${#v}-2}"
      fi
    fi
    if [[ -z "${!k+x}" ]]; then
      export "$k=$v"
    fi
  done < "$f"
}

enviar_telegram() {
  local msg="$1" f="${HOME}/.config/telegram.env" linea k v token="" chat="" host
  if [[ "${CHECK_BACKUP_NO_ALERT:-0}" == "1" ]]; then return 0; fi
  [[ -f "$f" ]] || return 0
  while IFS= read -r linea || [[ -n "$linea" ]]; do
    linea="${linea%$'\r'}"
    if [[ "$linea" != *"="* ]]; then continue; fi
    k="${linea%%=*}"; v="${linea#*=}"
    k="${k//[[:space:]]/}"
    k="${k#export}"   # vale también «export TG_TOKEN=…»
    # quitar UNA capa de comillas envolventes (con ellas dentro, la dirección del bot no existiría
    # y el aviso se perdería en silencio)
    if [[ ${#v} -ge 2 ]]; then
      if [[ "${v:0:1}" == "'" && "${v: -1}" == "'" ]]; then v="${v:1:${#v}-2}"
      elif [[ "${v:0:1}" == '"' && "${v: -1}" == '"' ]]; then v="${v:1:${#v}-2}"
      fi
    fi
    case "$k" in
      TG_TOKEN) token="$v" ;;
      TG_CHAT_ID) chat="$v" ;;
    esac
  done < "$f"
  [[ -n "$token" && -n "$chat" ]] || return 0
  # nombre del equipo para el formato del laboratorio: (casasmart)
  host="${CHECK_BACKUP_HOSTNAME:-$(hostname -s 2>/dev/null || echo casasmart)}"
  # --max-time 10 y salida silenciada: el token jamás aparece en pantalla
  curl -s --max-time 10 -o /dev/null 2>/dev/null \
    "https://api.telegram.org/bot${token}/sendMessage" \
    --data-urlencode "chat_id=${chat}" \
    --data-urlencode "text=⚠️ check-backup-pull (${host}): ${msg}" \
    || log "no se pudo enviar el aviso por Telegram (se queda sólo en el registro)"
  return 0
}

# --------------------------- ayuda de marcas de tiempo ---------------------------

# El formato YYYY-MM-DDTHH-MM-SS-mmmZ ordena igual en texto que en el tiempo
# (todo va con ceros), así que "orden por ts" = sort textual.
ts_de_archivo() {
  # Extrae el <ts> SOLO de los tres tipos de archivo de juego. Anclado por tipo:
  # NO casa predeploy-* (no empieza por check_), ni check_manifest_*/verify (no llevan _backup_).
  local base
  base=$(basename "$1")
  if [[ "$base" =~ ^check_(app|event|uploads)_backup_(${RE_TS}) ]]; then
    printf '%s\n' "${BASH_REMATCH[2]}"
  fi
}

ts_de_manifiesto() {
  local base
  base=$(basename "$1")
  if [[ "$base" =~ ^check_manifest_(${RE_TS})\.sha256$ ]]; then
    printf '%s\n' "${BASH_REMATCH[1]}"
  fi
}

# ts -> época unix (segundos). Sin milisegundos: no aportan precisión aquí.
# Si GNU date no lo entiende, devuelve vacío y el llamador salta esa regla temporal.
ts_a_epoca() {
  local ts="$1" iso
  iso="${ts:0:10}T${ts:11:2}:${ts:14:2}:${ts:17:2}Z"
  date -u -d "$iso" +%s 2>/dev/null || printf ''
}

# Lista de <ts> con manifiesto en el destino, del más nuevo al más viejo.
ts_con_manifiesto_desc() {
  local mf ts
  local -a tss=()
  for mf in "${CHECK_BACKUP_DEST}"/check_manifest_*.sha256; do
    if [[ -f "$mf" ]]; then
      ts=$(ts_de_manifiesto "$mf")
      if [[ -n "$ts" ]]; then tss+=("$ts"); fi
    fi
  done
  if [[ ${#tss[@]} -eq 0 ]]; then return 0; fi
  printf '%s\n' "${tss[@]}" | sort -r
}

num_manifiestos() {
  local mf n=0
  for mf in "${CHECK_BACKUP_DEST}"/check_manifest_*.sha256; do
    if [[ -f "$mf" ]]; then n=$(( n + 1 )); fi
  done
  printf '%s\n' "$n"
}

# Bytes ocupados por respaldos + manifiestos en el destino (para MAX_BYTES y el resumen).
bytes_destino() {
  local f b total=0
  for f in "${CHECK_BACKUP_DEST}"/check_*_backup_* "${CHECK_BACKUP_DEST}"/check_manifest_*.sha256; do
    if [[ -f "$f" ]]; then
      b=$(stat -c %s "$f" 2>/dev/null) || continue
      total=$(( total + b ))
    fi
  done
  printf '%s\n' "$total"
}

# Borra un juego completo (archivos de juego + su manifiesto). En DRY_RUN sólo avisa.
quitar_juego() {
  local ts="$1" f
  if [[ "${CHECK_BACKUP_DRY_RUN}" == "1" ]]; then
    log "(simulación) se borraría el juego ${ts}"
    return 0
  fi
  for f in "${CHECK_BACKUP_DEST}"/check_*_backup_"${ts}"*; do
    if [[ -e "$f" ]]; then rm -f -- "$f"; fi
  done
  rm -f -- "${CHECK_BACKUP_DEST}/check_manifest_${ts}.sha256"
  log "retención: juego ${ts} eliminado (archivos + manifiesto)"
}

# --------------------------- retención local ---------------------------
# Misma lógica que en el servidor, aplicada por JUEGO (mismo <ts>): primero
# antigüedad por el <ts> del nombre, luego cantidad, luego tamaño; los tres
# sin tocar jamás el juego más nuevo (índice 0 del orden desc) y las reglas
# de cantidad/tamaño sin bajar de CHECK_BACKUP_MIN_SETS. La antigüedad no usa
# MIN_SETS a propósito: igual que en el servidor, lo caducado por edad caduca.

aplicar_antiguedad() {
  if [[ "${CHECK_BACKUP_KEEP_DAYS}" == "0" ]]; then return 0; fi
  local -a tss=()
  local ahora corte ts ts_ep i
  mapfile -t tss < <(ts_con_manifiesto_desc)
  if [[ ${#tss[@]} -eq 0 ]]; then return 0; fi
  ahora=$(date -u +%s)
  corte=$(( ahora - CHECK_BACKUP_KEEP_DAYS * 86400 ))
  for (( i = ${#tss[@]} - 1; i >= 1; i-- )); do
    ts="${tss[$i]}"
    ts_ep=$(ts_a_epoca "$ts")
    if [[ -z "$ts_ep" ]]; then
      log "aviso: no pude interpretar la fecha de ${ts}; salto la regla de antigüedad para ese juego"
      continue
    fi
    if (( ts_ep < corte )); then
      log "retención: el juego ${ts} supera ${CHECK_BACKUP_KEEP_DAYS} días de antigüedad"
      quitar_juego "$ts"
    fi
  done
  return 0
}

aplicar_cantidad() {
  if (( CHECK_BACKUP_MAX_SETS <= 0 )); then return 0; fi
  local -a tss=()
  local objetivo exceso i
  mapfile -t tss < <(ts_con_manifiesto_desc)
  objetivo="$CHECK_BACKUP_MAX_SETS"
  # MIN_SETS manda: nunca dejar menos juegos que ese piso
  if (( CHECK_BACKUP_MIN_SETS > objetivo )); then objetivo="$CHECK_BACKUP_MIN_SETS"; fi
  if (( ${#tss[@]} <= objetivo )); then return 0; fi
  exceso=$(( ${#tss[@]} - objetivo ))
  log "retención: hay ${#tss[@]} juegos y el máximo es ${CHECK_BACKUP_MAX_SETS}; se eliminarán ${exceso} del más viejo"
  for (( i = ${#tss[@]} - 1; exceso > 0 && i >= 1; i--, exceso-- )); do
    quitar_juego "${tss[$i]}"
  done
  return 0
}

aplicar_tamano() {
  if (( CHECK_BACKUP_MAX_BYTES <= 0 )); then return 0; fi
  local -a tss=()
  local total vivos ts i
  mapfile -t tss < <(ts_con_manifiesto_desc)
  if [[ ${#tss[@]} -eq 0 ]]; then return 0; fi
  total=$(bytes_destino)
  for (( i = ${#tss[@]} - 1; i >= 1; i-- )); do
    if (( total <= CHECK_BACKUP_MAX_BYTES )); then break; fi
    vivos=$(num_manifiestos)
    if (( CHECK_BACKUP_MIN_SETS > 0 && vivos <= CHECK_BACKUP_MIN_SETS )); then
      log "retención: se llegó al piso de ${CHECK_BACKUP_MIN_SETS} juegos sin bajar del límite de bytes; se detiene"
      break
    fi
    ts="${tss[$i]}"
    log "retención: ${total} bytes superan el máximo (${CHECK_BACKUP_MAX_BYTES}); se elimina el juego más viejo ${ts}"
    quitar_juego "$ts"
    total=$(bytes_destino)
  done
  return 0
}

# Archivos de juego SIN manifiesto (juego que el servidor no terminó): no
# cuentan como juego; sólo se borran cuando su modificación caduca por edad.
aplicar_sueltos() {
  if [[ "${CHECK_BACKUP_KEEP_DAYS}" == "0" ]]; then return 0; fi
  local ahora corte f fbase ts mtime
  ahora=$(date -u +%s)
  corte=$(( ahora - CHECK_BACKUP_KEEP_DAYS * 86400 ))
  for f in "${CHECK_BACKUP_DEST}"/check_*_backup_*; do
    if [[ ! -f "$f" ]]; then continue; fi
    fbase=$(basename "$f")
    ts=$(ts_de_archivo "$f")
    if [[ -n "$ts" && -f "${CHECK_BACKUP_DEST}/check_manifest_${ts}.sha256" ]]; then
      continue # pertenece a un juego con manifiesto: lo gestiona la retención por juego
    fi
    mtime=$(stat -c %Y "$f" 2>/dev/null) || continue
    if (( mtime < corte )); then
      if [[ "${CHECK_BACKUP_DRY_RUN}" == "1" ]]; then
        log "(simulación) se borraría el archivo suelto ${fbase} (sin manifiesto y caducado)"
      else
        rm -f -- "$f"
        log "retención: archivo suelto ${fbase} borrado (sin manifiesto y caducado por edad de modificación)"
      fi
    fi
  done
  return 0
}

retener() {
  aplicar_antiguedad
  aplicar_cantidad
  aplicar_tamano
  aplicar_sueltos
  limpiar_corruptos
}

# --------------------------- arrastre y huellas ---------------------------

arrastar() {
  local intento rc=0 espera salida
  local -a rsync_args=(-a --timeout=180 --partial-dir=.rsync-partial)
  # Filtro: SÓLO respaldos cifrados + manifiestos + estado de verificación.
  # El exclude final '*' deja fuera predeploy-*, .rsync-partial y cualquier otro archivo. Los
  # *.tmp* son volcados a medio escribir del servidor (v12.44.862): tampoco.
  local -a filtros=(
    --exclude='*.tmp*'
    --include='check_manifest_*.sha256'
    --include='check_verify_status.json'
    --include='check_*_backup_*'
    --exclude='predeploy*'
    --exclude='.rsync-partial*'
    --exclude='*'
  )
  if (( LOCAL_MODE == 1 )); then
    rsync_args+=("${filtros[@]}" "${CHECK_BACKUP_SRC_DIR}/" "${CHECK_BACKUP_DEST}/")
  else
    local ssh_opts="ssh -i ${CHECK_BACKUP_KEY} -p ${CHECK_BACKUP_SSH_PORT} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20"
    rsync_args+=(-e "$ssh_opts" "${filtros[@]}" "${CHECK_BACKUP_USER}@${CHECK_BACKUP_HOST}:/" "${CHECK_BACKUP_DEST}/")
  fi
  if [[ "${CHECK_BACKUP_DRY_RUN}" == "1" ]]; then
    rsync_args+=(-n)
    log "(simulación) el arrastre corre con rsync -n: no se descargará nada"
  fi
  # Sin --delete a propósito: lo que el servidor borre se conserva aquí hasta
  # que venza la retención LOCAL (la copia externa es independiente).
  for intento in 1 2 3; do
    log "arrastre rsync desde la fuente (intento ${intento}/3)"
    if salida=$(rsync "${rsync_args[@]}" 2>&1); then
      if [[ -n "$salida" ]]; then
        log "rsync terminó: $(printf '%s' "$salida" | tr '\n' ' ')"
      fi
      return 0
    fi
    rc=$?
    log "el intento ${intento} falló (código ${rc})"
    if [[ -n "$salida" ]]; then
      log "detalle de rsync (recortado): $(printf '%s' "$salida" | head -c 400 | tr '\n' ' ')"
    fi
    if (( intento < 3 )); then
      if (( intento == 1 )); then espera=10; else espera=30; fi
      log "reintento en ${espera} segundos"
      sleep "$espera"
    fi
  done
  fatal "el arrastre rsync falló tras 3 intentos (último código ${rc})"
}

# Qué manifiestos se comprueban en esta pasada. Calcular la huella de TODO cada 3 horas sería leer
# toda la copia (hasta el tope de 10 GiB) ocho veces al día por nada: rsync ya comprueba cada
# archivo que transfiere. Así que: completa una vez al día (CHECK_BACKUP_VERIFY_ALL_HOURS) o la
# primera vez que corra sobre esta carpeta, y entre medias sólo los CHECK_BACKUP_VERIFY_SETS juegos
# más nuevos, que son los únicos que pueden traer archivos a medias.
MODO_VERIFICACION="completa"
VERIFICACION_COMPLETA=1
SELLO_COMPLETA=""
decidir_que_verificar() {
  local -n salida_local=$1   # referencia al arreglo del llamador (bash ≥ 4.3)
  local ahora hace mf n=0
  local -a todos=()
  SELLO_COMPLETA="${CHECK_BACKUP_DEST}/.ultima-verificacion-completa"
  for mf in "${CHECK_BACKUP_DEST}"/check_manifest_*.sha256; do
    [[ -f "$mf" ]] && todos+=("$mf")
  done
  ahora=$(date -u +%s)
  if (( ${#todos[@]} == 0 )); then
    salida_local=()
    return 0
  fi
  local completa=1
  if [[ -f "$SELLO_COMPLETA" ]]; then
    hace=$(( ahora - $(stat -c %Y "$SELLO_COMPLETA" 2>/dev/null || printf '%s' "$ahora") ))
    if (( hace < CHECK_BACKUP_VERIFY_ALL_HOURS * 3600 )); then completa=0; fi
  fi
  if (( CHECK_BACKUP_VERIFY_ALL_HOURS <= 0 )) || (( completa == 1 )); then
    VERIFICACION_COMPLETA=1
    MODO_VERIFICACION="completa"
    salida_local=("${todos[@]}")
    return 0
  fi
  VERIFICACION_COMPLETA=0
  MODO_VERIFICACION="parcial"
  while IFS= read -r mf; do
    salida_local+=("$mf")
    n=$(( n + 1 ))
    if (( n >= CHECK_BACKUP_VERIFY_SETS )); then break; fi
  done < <(printf '%s\n' "${todos[@]}" | sort -r)   # por nombre = del más nuevo al más viejo
  return 0
}

# Verifica el manifiesto de cada juego contra los archivos del destino.
# - archivo presente con OTRA huella -> alerta + se mueve a corruptos/ (con
#   sufijo de fecha); al faltar en el destino, el siguiente arrastre lo vuelve
#   a bajar del servidor (así se auto-repara) y marca ERROR_FLAG -> exit 1.
# - archivo FALTANTE (juego a medio bajar) -> NO es error: el siguiente
#   arrastre lo completa.
verificar_huellas() {
  local mf linea hex nombre real ts completa fecha
  local -a a_verificar=()
  decidir_que_verificar a_verificar
  VERIFICADOS=${#a_verificar[@]}
  log "comprobación de huellas ${MODO_VERIFICACION}: ${VERIFICADOS} de $(num_manifiestos) juegos"
  for mf in "${a_verificar[@]}"; do
    if [[ ! -f "$mf" ]]; then continue; fi
    ts=$(ts_de_manifiesto "$mf")
    completa=1
    # shellcheck disable=SC2094  # falso positivo: el bucle lee el manifiesto ($mf) y mueve el archivo de juego ($nombre), jamás escribe en $mf
    while IFS= read -r linea || [[ -n "$linea" ]]; do
      if [[ -z "$linea" ]]; then continue; fi
      # formato sha256sum: 64 hex + DOS espacios + nombre
      hex="${linea:0:64}"
      nombre="${linea:66}"
      if [[ -f "${CHECK_BACKUP_DEST}/${nombre}" ]]; then
        real=$(sha256sum "${CHECK_BACKUP_DEST}/${nombre}" 2>/dev/null | awk '{print $1}')
        if [[ "$real" != "$hex" ]]; then
          alerta "huella no coincide para ${nombre} (manifiesto $(basename "$mf"))"
          ERROR_FLAG=1
          completa=0
          if [[ "${CHECK_BACKUP_DRY_RUN}" == "1" ]]; then
            log "(simulación) se movería ${nombre} a corruptos/"
          else
            mkdir -p "${CHECK_BACKUP_DEST}/corruptos"
            fecha=$(date +%Y%m%d-%H%M%S)
            mv -- "${CHECK_BACKUP_DEST}/${nombre}" "${CHECK_BACKUP_DEST}/corruptos/${nombre}.${fecha}.roto"
            log "${nombre} movido a corruptos/ con sufijo ${fecha}: el siguiente arrastre lo vuelve a bajar del servidor"
          fi
        fi
      else
        # a medio bajar: el siguiente arrastre lo trae; no es un error
        completa=0
        log "falta ${nombre} del juego ${ts:-desconocido} (a medio bajar); no es error"
      fi
    done < "$mf"
    if [[ -n "$ts" && "$completa" == "1" ]]; then
      COMPLETOS["$ts"]=1
    fi
  done
  # La pasada completa deja sello; la parcial no (para que la completa siga tocando cada día)
  if (( VERIFICACION_COMPLETA == 1 )) && [[ "${CHECK_BACKUP_DRY_RUN}" != "1" ]]; then
    touch "$SELLO_COMPLETA" 2>/dev/null || true
  fi
  return 0
}

# Las copias rotas se conservan un tiempo por si hay que mirarlas, pero no para siempre:
# corruptos/ no crece sin tope. Caducan con el mismo plazo que los juegos.
limpiar_corruptos() {
  local f corte
  if [[ "${CHECK_BACKUP_KEEP_DAYS}" == "0" || ! -d "${CHECK_BACKUP_DEST}/corruptos" ]]; then return 0; fi
  corte=$(( $(date -u +%s) - CHECK_BACKUP_KEEP_DAYS * 86400 ))
  for f in "${CHECK_BACKUP_DEST}/corruptos"/*; do
    [[ -f "$f" ]] || continue
    if (( $(stat -c %Y "$f" 2>/dev/null || printf '%s' "$corte") < corte )); then
      if [[ "${CHECK_BACKUP_DRY_RUN}" == "1" ]]; then
        log "(simulación) se borraría la copia rota caducada $(basename "$f")"
      else
        rm -f -- "$f"
        log "retención: copia rota caducada borrada ($(basename "$f"))"
      fi
    fi
  done
  return 0
}

# Estado de la verificación periódica que hace la app en el servidor.
leer_estado_servidor() {
  local vf="${CHECK_BACKUP_DEST}/check_verify_status.json" ok=""
  ESTADO_SERVIDOR="sin datos"
  if [[ ! -f "$vf" ]]; then return 0; fi
  if command -v jq >/dev/null 2>&1; then
    # ojo: NO usar '.ok // empty' aquí: jq trata false como falsy y perderíamos
    # justamente el caso ok=false; '.ok' a secas imprime true/false/null.
    ok=$(jq -r '.ok' "$vf" 2>/dev/null || true)
  else
    # sin jq: arrancamos el "ok" con grep+sed (mismo resultado para true/false)
    ok=$(grep -o '"ok"[[:space:]]*:[[:space:]]*[a-z]*' "$vf" 2>/dev/null | head -n 1 | sed 's/.*:[[:space:]]*//' || true)
  fi
  if [[ "$ok" == "true" ]]; then
    ESTADO_SERVIDOR="ok"
  elif [[ "$ok" == "false" ]]; then
    ESTADO_SERVIDOR="fallo"
    # es un problema del SERVIDOR (la copia pull funcionó): alerta, sin cambiar el código de salida
    alerta "la verificación del servidor falló (check_verify_status.json con ok=false)"
  fi
  return 0
}

# Vejez y existencia de juegos: dos cortes de salida con exit 1.
comprobar_vejez() {
  local -a tss=()
  local ts hay=0 ts_ep ahora edad limite
  mapfile -t tss < <(ts_con_manifiesto_desc)
  for ts in "${tss[@]}"; do
    if [[ "${COMPLETOS[$ts]:-0}" == "1" ]]; then
      hay=1
      ULTIMO_TS="$ts"
      break
    fi
  done
  if (( hay == 0 )); then
    alerta "no hay ningún juego completo en el destino ($(num_manifiestos) manifiestos sin todos sus archivos correctos)"
    exit 1
  fi
  ts_ep=$(ts_a_epoca "$ULTIMO_TS")
  if [[ -n "$ts_ep" ]]; then
    ahora=$(date -u +%s)
    edad=$(( ahora - ts_ep ))
    limite=$(( CHECK_BACKUP_STALE_HOURS * 3600 ))
    if (( edad > limite )); then
      alerta "el juego más nuevo (${ULTIMO_TS}) tiene $(( edad / 3600 )) horas de antigüedad (límite ${CHECK_BACKUP_STALE_HOURS} h): el servidor dejó de producir respaldos"
      exit 1
    fi
  fi
  return 0
}

resumen_final() {
  local total_bytes mb
  total_bytes=$(bytes_destino)
  mb=$(awk -v b="$total_bytes" 'BEGIN { printf "%.1f", b / 1048576 }')
  log "OK: último juego ${ULTIMO_TS} (completo), $(num_manifiestos) juegos en la copia, ${mb} MB, huellas ${MODO_VERIFICACION} (${VERIFICADOS} de $(num_manifiestos)), verificación del servidor: ${ESTADO_SERVIDOR}, nuevos: ${NUEVOS}"
  # Los juegos con huella inválida ya avisaron y están en corruptos/: la
  # corrida termina en 1 para que systemd de usuario la marque como fallida.
  if (( ERROR_FLAG == 1 && CHECK_BACKUP_DRY_RUN != 1 )); then
    log "fin con código 1: hubo archivos con huella inválida (ver corruptos/)"
    exit 1
  fi
  exit 0
}

# --------------------------- principal ---------------------------

main() {
  # Configuración opcional desde el archivo del usuario; el entorno manda.
  leer_env_seguro "$ENV_FILE"

  CHECK_BACKUP_USER="${CHECK_BACKUP_USER:-checkbak}"
  CHECK_BACKUP_SSH_PORT="${CHECK_BACKUP_SSH_PORT:-22}"
  CHECK_BACKUP_KEY="${CHECK_BACKUP_KEY:-${HOME}/.ssh/check_backup_ed25519}"
  CHECK_BACKUP_DEST="${CHECK_BACKUP_DEST:-${HOME}/Check_Backups}"
  CHECK_BACKUP_KEEP_DAYS="${CHECK_BACKUP_KEEP_DAYS:-14}"
  CHECK_BACKUP_MAX_SETS="${CHECK_BACKUP_MAX_SETS:-0}"
  CHECK_BACKUP_MAX_BYTES="${CHECK_BACKUP_MAX_BYTES:-10737418240}"
  CHECK_BACKUP_MIN_SETS="${CHECK_BACKUP_MIN_SETS:-3}"
  CHECK_BACKUP_STALE_HOURS="${CHECK_BACKUP_STALE_HOURS:-12}"
  CHECK_BACKUP_VERIFY_SETS="${CHECK_BACKUP_VERIFY_SETS:-8}"
  CHECK_BACKUP_VERIFY_ALL_HOURS="${CHECK_BACKUP_VERIFY_ALL_HOURS:-24}"
  CHECK_BACKUP_DRY_RUN="${CHECK_BACKUP_DRY_RUN:-0}"
  CHECK_BACKUP_NO_ALERT="${CHECK_BACKUP_NO_ALERT:-0}"
  CHECK_BACKUP_NO_LOGGER="${CHECK_BACKUP_NO_LOGGER:-0}"

  # --- paso 1: dependencias y configuración mínima
  command -v rsync >/dev/null 2>&1 || fatal "falta rsync en este equipo"
  command -v sha256sum >/dev/null 2>&1 || fatal "falta sha256sum en este equipo"
  if [[ -n "${CHECK_BACKUP_SRC_DIR:-}" ]]; then
    # Modo de prueba sin red: la "fuente" es una carpeta local.
    LOCAL_MODE=1
    [[ -d "$CHECK_BACKUP_SRC_DIR" ]] || fatal "CHECK_BACKUP_SRC_DIR=${CHECK_BACKUP_SRC_DIR} no existe o no es carpeta"
    log "inicio en modo de prueba local (fuente ${CHECK_BACKUP_SRC_DIR})"
  else
    [[ -n "${CHECK_BACKUP_HOST:-}" ]] || fatal "CHECK_BACKUP_HOST no está definida (IP Tailscale del VPS)"
    [[ -r "$CHECK_BACKUP_KEY" ]] || fatal "no se puede leer la clave privada ${CHECK_BACKUP_KEY}"
    command -v ssh >/dev/null 2>&1 || fatal "falta ssh en este equipo"
    log "inicio (servidor ${CHECK_BACKUP_USER}@${CHECK_BACKUP_HOST}:${CHECK_BACKUP_SSH_PORT})"
  fi
  if [[ "${CHECK_BACKUP_DRY_RUN}" == "1" ]]; then
    log "(simulación) CHECK_BACKUP_DRY_RUN=1: no se borrará, moverá ni descargará nada"
  fi
  mkdir -p "$CHECK_BACKUP_DEST"

  # Juegos presentes ANTES del arrastre, para poder contar los nuevos al final.
  local previos ts
  previos=$(ts_con_manifiesto_desc | sort)

  # --- paso 2: arrastre (rsync, sin --delete, con reintentos)
  arrastar

  # --- contar juegos nuevos que trajo esta corrida
  local actuales
  actuales=$(ts_con_manifiesto_desc | sort)
  NUEVOS=$(comm -13 <(printf '%s\n' "$previos") <(printf '%s\n' "$actuales") | grep -c . || true)

  # --- paso 3: huellas del manifiesto (y conteo de juegos completos)
  verificar_huellas

  # --- paso 4: retención LOCAL por juego (independiente de la del servidor)
  retener

  # --- paso 5: estado de la verificación del servidor
  leer_estado_servidor

  # --- paso 6: vejez y existencia de juegos (salidas con exit 1)
  comprobar_vejez

  # --- paso 7: resumen y salida
  resumen_final
}

main "$@"
