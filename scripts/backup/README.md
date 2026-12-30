# Copia externa por arrastre de respaldos (hallazgo A10)

La app genera respaldos **cifrados** cada 6 h en `DATA_PATH/system/backups` del VPS.
Este paquete mantiene una **copia externa** de esos respaldos en el MacBook del
laboratorio (`casasmart`), iniciada siempre por el MacBook (*pull*): si el VPS se
rompe o lo comprometen, nadie desde el VPS puede borrar la copia externa.

## Qué hace cada pieza

| Archivo | Dónde corre | Qué hace |
|---|---|---|
| `setup-export-user.sh` | VPS (con sudo) | Crea el usuario `checkbak` con su única clave limitada en `authorized_keys` a `restrict,from=<cidr del MacBook>,command="rrsync -ro <carpeta>"`: sólo rsync de lectura de la carpeta de respaldos, sin shell. `--uninstall [--yes]` para quitarlo. |
| `check-backup-pull.sh` | MacBook | Arrastra con `rsync` (sólo archivos cifrados + manifiestos + `check_verify_status.json`; jamás `predeploy-*`), verifica huellas del manifiesto (`sha256sum`), manda a `corruptos/` lo que no coincide, aplica SU propia retención por juego (edad, cantidad, tamaño, piso `MIN_SETS`; nunca borra el más nuevo; sin `--delete`: lo borrado en el VPS aquí se conserva), vigila que el servidor siga produciendo respaldos (`STALE_HOURS`) y la verificación del servidor (`ok=false`), y avisa por Telegram (`⚠️ check-backup-pull (casasmart): …`) sólo cuando algo va mal. |
| `install-pull.sh` | MacBook (sin sudo) | Instala el guion en `~/bin`, las unidades en `~/.config/systemd/user/`, crea `~/.config/check-backup.env` desde el ejemplo y activa el temporizador. |
| `check-backup-pull.service` / `.timer` | MacBook | Unidades de systemd **de usuario**: corrida cada 3 h (minuto 20, hora de Bogotá), `Persistent=true`, tope de 30 min por corrida. |
| `check-backup.env.example` | MacBook | Plantilla de configuración (host Tailscale del VPS, retención local, modos ensayo). |

## Orden de instalación

1. **En el MacBook**: genera una clave sólo para esto:
   `ssh-keygen -t ed25519 -f ~/.ssh/check_backup_ed25519 -N ""`
2. **En el VPS** (con la pública del paso 1 en un archivo):
   `sudo bash setup-export-user.sh --pubkey-file clave.pub --from <cidr-tailscale-del-macbook>`
   El guion valida, imprime la línea exacta de `authorized_keys` y verifica que
   `checkbak` puede leer los respaldos.
3. **En el MacBook**: `bash install-pull.sh`, luego edita
   `~/.config/check-backup.env` y pon `CHECK_BACKUP_HOST=<ip-tailscale-del-vps>`.
4. Prueba a mano (sin esperar al temporizador):
   - corrida real: `systemctl --user start check-backup-pull.service`
   - ensayo sin cambios: `CHECK_BACKUP_DRY_RUN=1 bash ~/bin/check-backup-pull.sh`
   - registro: `journalctl --user -u check-backup-pull.service -f`

## Probar sin red

`CHECK_BACKUP_SRC_DIR=/ruta/de-prueba bash check-backup-pull.sh` hace que la
"fuente" sea una carpeta local (rsync sin ssh): así se prueba el flujo completo
(huellas, corruptos, retención, vejez) en una carpeta temporal. Es el modo que
usan las pruebas de `tests/hardening-respaldo-arrastre-2026-12-30.test.js`.

## Cómo quitarlo todo

- MacBook: `systemctl --user disable --now check-backup-pull.timer`, borra
  `~/bin/check-backup-pull.sh`, las unidades en `~/.config/systemd/user/` y
  `~/.config/check-backup.env` (y si quieres, la copia en `~/Check_Backups`).
- VPS: `sudo bash setup-export-user.sh --pubkey-file clave.pub --uninstall`
  (añade `--yes` para eliminar también el usuario `checkbak` y su home).

## Advertencia importante

La copia externa está **CIFRADA**: los `.enc` no sirven de nada sin la clave de
cifrado que vive en el `.env` del servidor (`BACKUP_ENCRYPTION_KEY` /
`ENCRYPTION_KEY`). Resguarda esa clave por separado (por ejemplo en un gestor de
secretos): sin ella, tener los respaldos no permite restaurar nada. Las
carpetas `predeploy-*` (instantáneas en claro previas a despliegues) **no** se
copian a propósito: el arrastre sólo trae contenido cifrado.

## Detalles de formato (para debugging)

- Juego = misma marca de tiempo `<ts>` (`YYYY-MM-DDTHH-MM-SS-mmmZ`) en
  `check_app_backup_<ts>.db.enc`, `check_event_backup_<ts>_<evento>.db.enc`,
  `check_uploads_backup_<ts>.tar.gz.enc` y su `check_manifest_<ts>.sha256`
  (formato exacto de `sha256sum`: `<hex minúsculas>␣␣<archivo>`).
- Un archivo con huella inválida se mueve a `<destino>/corruptos/<nombre>.<fecha>.roto`
  y el siguiente arrastre lo vuelve a bajar del servidor (auto-reparación).
- `check_verify_status.json` refleja la verificación periódica que hace la app
  en el servidor; si llega con `ok=false` hay alerta (pero la corrida del
  arrastre sigue exit 0: es un problema del servidor, no de la copia).
