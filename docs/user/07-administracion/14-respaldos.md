# Respaldos y recuperación

> **Versión:** v12.44.820 (cifrado) · v12.44.847 (bases de evento y subidas) · **v12.44.862 (tope de espacio, verificación periódica y copia fuera del servidor)** | **Módulo:** Administración

## ¿Qué es?

Check saca, cada 6 horas, una copia de seguridad **cifrada** de todo lo tuyo. A partir de la
v12.44.862 esa copia además ocupa un espacio acotado, se comprueba sola una vez al día y sale
del servidor hacia el MacBook del laboratorio (`casasmart`).

La idea en una frase: **tres capas**, cada una para un problema distinto.

| Capa | Qué es | Cada cuánto | Para qué sirve |
|---|---|---|---|
| 1 · Respaldo de la app | Archivos cifrados en `DATOS/system/backups`, en el propio servidor | 6 horas (y uno al arrancar) | Recuperar un evento, la base general o unas fotos en minutos |
| 2 · Copia fuera del servidor | Esos mismos archivos, en el MacBook del laboratorio | 3 horas (los trae el MacBook) | Sobrevivir si se pierde o se rompe el servidor |
| 3 · Paquete diario del servidor | El respaldo del laboratorio (`VPS1_Backups`), que incluye **todo** el servidor y también Check | 1 día, a la 01:00 | Reconstruir el servidor entero desde cero |

Las capas 1 y 2 las mantiene Check. La capa 3 es la del laboratorio y no cambia.

## ¿Qué incluye cada respaldo

Los archivos de una misma tanda comparten la marca de tiempo `<fecha>` (por ejemplo
`2026-12-30T18-32-33-008Z`):

| Archivo | Qué contiene |
|---|---|
| `check_app_backup_<fecha>.db.enc` | La base de datos general (usuarios, eventos, empresas) |
| `check_event_backup_<fecha>_<id de evento>.db.enc` | La base de datos de cada evento: **aquí están los invitados** |
| `check_uploads_backup_<fecha>.tar.gz.enc` | Los archivos subidos: logos de gafetes, fotos del álbum aprobadas y **pendientes de moderación** |
| `check_manifest_<fecha>.sha256` | **Nuevo en v12.44.862.** La «huella digital» de cada archivo de la tanda, para comprobar que una copia es idéntica al original |
| `check_verify_status.json` | **Nuevo en v12.44.862.** El resultado de la última comprobación automática |

Todos van cifrados con `BACKUP_ENCRYPTION_KEY` (o `ENCRYPTION_KEY` si no hay una dedicada);
mira [Cifrado de datos sensibles](09-cifrado-datos.md).

## Cuánto espacio ocupa (v12.44.862)

Hasta la v12.44.861 los respaldos sólo se borraban por antigüedad (7 días) y no había tope de
tamaño: con eventos grandes y muchas fotos, la carpeta podía llenar el disco. Ahora hay tres
topes a la vez, configurables en el `.env` del servidor:

| Variable | Por defecto | Qué hace |
|---|---|---|
| `BACKUP_KEEP_DAYS` | `7` | Días que se conserva una tanda (`0` = sin límite) |
| `BACKUP_MAX_SETS` | `60` | Máximo de tandas guardadas (`0` = sin límite) |
| `BACKUP_MAX_BYTES` | `5368709120` (5 GiB) | Máximo de espacio de todas las tandas juntas (`0` = sin límite) |
| `BACKUP_MIN_SETS` | `3` | Nunca se baja de este número de tandas, ni aunque se pase del tope de espacio |

Cuando se supera un tope se borran las tandas **más viejas primero**; la más nueva nunca se
borra. Si con el mínimo de tandas aún se pasa del tope de espacio, la aplicación deja un aviso
de error en su diario (`[BACKUP] ⚠️`) para que subas el tope o revises qué ha crecido.

### Las instantáneas de despliegue

Antes de cada despliegue, el guion `scripts/qa/deploy.sh` saca una foto de las bases en
`DATOS/system/backups/predeploy-v<versión>-<fecha>/`. Sirven para volver atrás si una versión
sale mal. Hasta la v12.44.861 **nadie las borraba** (se acumulaban para siempre). Ahora se
conservan las 10 últimas y como mucho 30 días (`BACKUP_KEEP_PREDEPLOY`, `BACKUP_PREDEPLOY_KEEP_DAYS`).

> Ojo: estas instantáneas están **sin cifrar** (son copias directas de las bases). Por eso
> **no** viajan a la copia externa: sólo salen del servidor los archivos cifrados.

## La comprobación automática (v12.44.862)

Un respaldo que no se puede restaurar no sirve de nada, y hasta ahora nadie lo comprobaba salvo
a mano. Desde la v12.44.862 la aplicación lo hace sola:

- **Cuándo:** 15 minutos después de arrancar y luego cada 24 horas (`BACKUP_VERIFY_FIRST_MINUTES`,
  `BACKUP_VERIFY_HOURS`; `0` apaga la comprobación).
- **Qué hace:** descifra la tanda más nueva, abre cada base, revisa su integridad y que existan
  las tablas importantes (invitados, usuarios, eventos…), y comprueba que el paquete de subidas
  es un archivo comprimido válido. No toca los datos reales: trabaja sobre copias temporales
  que borra al terminar.
- **Dónde queda el resultado:** en `check_verify_status.json`, dentro de la carpeta de respaldos,
  y en la respuesta de estado del servidor (más abajo). La copia externa se lleva también ese
  archivo, así que desde el MacBook se ve si el servidor se considera sano.

Si la comprobación falla, en el diario aparece `[BACKUP] ⚠️ Verificación periódica FALLÓ` con el
detalle y el estado de cifrado pasa a «atención».

## La copia fuera del servidor (v12.44.862)

La copia la **trae** el MacBook, nunca la empuja el servidor. Es al revés de lo habitual a
propósito: si alguien entra en el servidor y borra todo, **no puede tocar la copia**, porque
el servidor no tiene ninguna llave para entrar en el MacBook.

**Cómo funciona, paso a paso:**

1. En el servidor hay un usuario llamado `checkbak` que **sólo** puede leer la carpeta de
   respaldos: no tiene contraseña, no tiene intérprete de órdenes, no puede ejecutar nada y sólo
   acepta conexiones desde la dirección de `casasmart` en la red privada (Tailscale).
2. Cada 3 horas (y al despertar, si estaba apagado), `casasmart` descarga los archivos nuevos a
   `~/Check_Backups/`. Lo que ya tiene no se vuelve a bajar.
3. Comprueba las huellas de cada tanda con su manifiesto: todas una vez al día, y en cada pasada las de las 8
   tandas más recientes (son las únicas que pueden haber llegado a medias; revisar toda la copia cada 3 horas
   sería leerla entera ocho veces al día). Si un archivo llegó mal, lo aparta en `corruptos/` y lo vuelve a bajar
   en la siguiente pasada; las copias rotas se guardan 14 días por si hay que mirarlas.
4. Aplica su propia retención: **14 días**, como máximo **10 GiB** y nunca por debajo de las 3
   tandas más recientes. Lo que el servidor borra **sigue** en el MacBook hasta que venza ese plazo.
5. Si algo no cuadra, avisa por Telegram con el mismo bot del laboratorio
   (`⚠️ check-backup-pull (casasmart): …`).

**Cuándo avisa:**

- El servidor lleva más de 12 horas sin producir una tanda nueva (está apagado, o la app no corre).
- La última comprobación automática del servidor falló.
- Un archivo no coincide con su huella.
- No hay ninguna tanda completa, o no se pudo contactar con el servidor.

Los éxitos no avisan: sólo quedan en el diario.

**Lo que no baja:** las instantáneas de despliegue (`predeploy-*`), porque están sin cifrar.

**Para cambiar la retención o el horario en el MacBook:** las opciones viven en
`~/.config/check-backup.env` y el temporizador en
`~/.config/systemd/user/check-backup-pull.timer`. La referencia técnica de todas las piezas
(estas dos, el usuario del servidor, cómo instalarlo y cómo quitarlo) está en
[`scripts/backup/README.md`](../../../scripts/backup/README.md).

### Relación con el respaldo del laboratorio

El paquete diario del servidor (`VPS1_Backups`, a la 01:00) **ya incluye a Check**: dentro lleva
`check-data.tar.gz` (los datos, el `.env` y el compose) y `check-system.db`. Eso no cambia. La
copia externa de Check le añade tres cosas que ese paquete no da:

- **Cada 3 horas en vez de cada 24**: como mucho se pierden unas horas, no un día.
- **Cifrada en el destino**: los archivos de Check van cifrados; sin la clave no sirven.
- **Una alerta propia** si el servidor deja de producir respaldos.

## Cómo saber si todo va bien

### Desde la API (con sesión de administrador)

```bash
curl -s -H "Authorization: Bearer <tu token>" https://tudominio.com/api/health/full | jq .encryption
```

Respuesta esperada:

```json
{
  "status": "ok",
  "data_at_rest": "encrypted",
  "backup_encrypted": true,
  "last_backup": { "file": "check_app_backup_….db.enc", "encrypted": true, "total": 11 },
  "backup_verification": { "version": 1, "ran_at": "2026-12-30T18:48:12.000Z", "set": "2026-12-30T18-32-33-008Z", "ok": true }
}
```

`backup_verification` sólo aparece a partir de v12.44.862, pasados los primeros 15 minutos de
vida del contenedor.

### En el servidor

```bash
docker logs check-app 2>&1 | grep -E "\[BACKUP\]|Verificación"
```

### En el MacBook

```bash
systemctl --user list-timers check-backup-pull.timer          # la próxima pasada
journalctl --user -u check-backup-pull.service -n 20 --no-pager  # las últimas pasadas
ls -lh ~/Check_Backups | tail                                  # lo último que llegó
```

### A mano, en el servidor

```bash
node scripts/verify-backup-restore.js          # la tanda más reciente
node scripts/verify-backup-restore.js --all    # todas las vigentes
```

## Cómo restaurar

> Restaura siempre con la aplicación **detenida** (`docker compose stop check-app`), y hazlo
> primero en una copia de prueba si puedes. Necesitas la clave de respaldos.

### Dónde está la clave

Los respaldos se descifran con `BACKUP_ENCRYPTION_KEY` (o `ENCRYPTION_KEY` si no hay una
dedicada), la del `.env` del servidor. **Sin esa clave, ningún respaldo sirve.** Copias de ella:

- Tu gestor de contraseñas (lo recomendable; es la única copia que no depende del servidor).
- El kit semanal de recuperación del laboratorio (`kit-dr-*.enc`), que guarda el `.env` de Check
  cifrado con la frase del kit.
- El paquete diario del servidor (`check-data.tar.gz` incluye `check/.env`).

### Un archivo suelto (un evento, la base general o las subidas)

```bash
# dentro de la carpeta del proyecto, con el .env a mano
node scripts/backup/restore-backup.js <archivo> /tmp/salida.db
```

Descifra `<archivo>` y lo deja en la ruta que digas (no sobrescribe si ya existe). Después:

1. **Base general:** colócala como `DATOS/system/database.db`.
2. **Evento:** colócala como `DATOS/events/<id de evento>.db` (el id va en el nombre del respaldo).
3. **Subidas:** descomprime con `tar -xzf <archivo> -C <carpeta de datos>`.

### Desde cero (servidor perdido)

1. Consigue tres cosas: el código (`git clone`), el `.env` (con la clave de respaldos) y el
   `docker-compose.yml` del proyecto. Todo eso está en el kit del laboratorio.
2. Baja de `~/Check_Backups/` del MacBook la tanda **completa** más reciente (la que tenga su
   `check_manifest_<fecha>.sha256` y todos sus archivos). Compruébala:
   `cd carpeta && sha256sum -c check_manifest_<fecha>.sha256`.
3. Descifra cada archivo con `restore-backup.js` y colócalos como en el apartado anterior.
4. Arranca (`docker compose up -d`) y revisa `/api/health` y que los eventos y sus invitados aparecen.

## Solución de problemas

| Síntoma | Qué mira |
|---|---|
| `[BACKUP] ⚠️ Verificación periódica FALLÓ` | Ejecuta a mano `node scripts/verify-backup-restore.js` para ver el archivo y el error; espacio libre en disco; que la clave del `.env` no haya cambiado |
| Aviso «sin respaldos nuevos» en Telegram | ¿Está el servidor encendido y el contenedor `check-app` corriendo? Revisa `docker logs check-app` |
| Aviso «huella no coincide» | Suelo arreglarse solo en la siguiente pasada; si persiste, mira el espacio en el MacBook y la red |
| El disco del servidor se llena | Baja `BACKUP_MAX_BYTES` o `BACKUP_MAX_SETS`, o mira qué evento o qué fotos han crecido |
| Aviso de tope superado (`overLimit`) | Una tanda sola ya pasa del tope: sube `BACKUP_MAX_BYTES` |
| La copia externa no arranca | En el MacBook: `journalctl --user -u check-backup-pull.service -n 50`; que `CHECK_BACKUP_HOST` esté puesto en `~/.config/check-backup.env`; que Tailscale esté activo |

## Ver también

- [Cifrado de datos sensibles](09-cifrado-datos.md)
- [Historial de cambios](10-historial-cambios.md)
