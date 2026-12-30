#!/usr/bin/env bash
# =====================================================================
# install-pull.sh — instala el arrastre de respaldos EN EL MACBOOK
# (hallazgo A10, auditoría 2026-12-28, fase 5)
#
# Se ejecuta en el MacBook como usuario NORMAL (sin sudo): copia el guion a
# ~/bin, instala las unidades de systemd de USUARIO y activa el temporizador.
# No arranca el servicio a mano: eso lo hace el dueño con
#   systemctl --user start check-backup-pull.service
#
# USO:
#   bash install-pull.sh [--script <ruta de check-backup-pull.sh>] [--dry-run]
# =====================================================================
set -euo pipefail

DIR_ORIGEN="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUTA_SCRIPT="${DIR_ORIGEN}/check-backup-pull.sh"
SIMULACION=0

log() { printf '[install-pull] %s\n' "$*"; }
sim() { printf '[install-pull] (simulación) %s\n' "$*"; }

while (( $# > 0 )); do
  case "$1" in
    --script) RUTA_SCRIPT="${2:-}"; shift 2 ;;
    --dry-run) SIMULACION=1; shift ;;
    -h|--help)
      printf 'uso: bash install-pull.sh [--script <ruta de check-backup-pull.sh>] [--dry-run]\n'
      exit 0 ;;
    *) printf 'argumento desconocido: %s\n' "$1" >&2; exit 2 ;;
  esac
done

# Todo lo que hay que copiar debe existir ANTES de tocar nada
for f in "$RUTA_SCRIPT" "$DIR_ORIGEN/check-backup-pull.service" \
         "$DIR_ORIGEN/check-backup-pull.timer" "$DIR_ORIGEN/check-backup.env.example"; do
  if [[ ! -f "$f" ]]; then
    printf 'ERROR: falta %s (debe estar junto a este guion)\n' "$f" >&2
    exit 1
  fi
done

BIN_DIR="${HOME}/bin"
SYSTEMD_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
ENV_FILE="${HOME}/.config/check-backup.env"

# 1) guion ejecutable en ~/bin
if (( SIMULACION == 1 )); then
  sim "copiaría ${RUTA_SCRIPT} a ${BIN_DIR}/check-backup-pull.sh (0755)"
else
  install -d -m 0755 "$BIN_DIR"
  install -m 0755 "$RUTA_SCRIPT" "${BIN_DIR}/check-backup-pull.sh"
  log "guion instalado en ${BIN_DIR}/check-backup-pull.sh"
fi

# 2) unidades de systemd de USUARIO
if (( SIMULACION == 1 )); then
  sim "copiaría check-backup-pull.service y check-backup-pull.timer a ${SYSTEMD_DIR}/ (0644)"
else
  install -d -m 0755 "$SYSTEMD_DIR"
  install -m 0644 "$DIR_ORIGEN/check-backup-pull.service" "$SYSTEMD_DIR/"
  install -m 0644 "$DIR_ORIGEN/check-backup-pull.timer" "$SYSTEMD_DIR/"
  log "unidades instaladas en ${SYSTEMD_DIR}/"
fi

# 3) configuración del usuario (nunca se sobrescribe si ya existe)
if [[ -e "$ENV_FILE" ]]; then
  log "la configuración ya existe (${ENV_FILE}); no se toca"
else
  if (( SIMULACION == 1 )); then
    sim "crearía ${ENV_FILE} desde check-backup.env.example (0600)"
  else
    install -d -m 0700 "$(dirname "$ENV_FILE")"
    install -m 0600 "$DIR_ORIGEN/check-backup.env.example" "$ENV_FILE"
    log "creado ${ENV_FILE} (0600)"
    log "IMPORTANTE: edita ${ENV_FILE} y pon CHECK_BACKUP_HOST=<ip-tailscale-del-vps>"
    log "IMPORTANTE: necesitas la clave privada en ~/.ssh/check_backup_ed25519"
  fi
fi

# 4) activar el temporizador de usuario
if (( SIMULACION == 1 )); then
  sim "ejecutaría: systemctl --user daemon-reload"
  sim "ejecutaría: systemctl --user enable --now check-backup-pull.timer"
  sim "ejecutaría: systemctl --user list-timers check-backup-pull.timer --no-pager"
  sim "el dueño puede probar a mano con: systemctl --user start check-backup-pull.service"
  exit 0
fi

systemctl --user daemon-reload
systemctl --user enable --now check-backup-pull.timer
systemctl --user list-timers check-backup-pull.timer --no-pager || true

log "instalado. El temporizador correrá cada 3 horas (minuto 20, hora de Bogotá)."
log "Para probar ahora a mano: systemctl --user start check-backup-pull.service"
log "Para ver el registro:     journalctl --user -u check-backup-pull.service -f"
