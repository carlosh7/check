# Instalación de Check Pro

> Actualizado a v12.44.863 (auditoría 2026-12-28). La referencia de la plantilla de
> despliegue es [`docker-compose.yml`](../docker-compose.yml) y del contenedor, el
> [`Dockerfile`](../Dockerfile); este documento explica cómo usarlas.

## Requisitos

- **Con Docker (recomendado):** Docker y el plugin `docker compose`. La imagen final es de
  **dos etapas** (`node:22-slim`): solo lleva dependencias de producción, sin herramientas
  de desarrollo ni compiladores (~1 GB).
- **Sin Docker:** Node.js 22 y npm.

## Instalación con Docker

```bash
# 1. Clonar
git clone https://github.com/carlosh7/check.git
cd check

# 2. Crear el .env (OBLIGATORIO: la plantilla lo exige; sin él el arranque falla)
cp .env.example .env
#    Edítalo y genera los secretos:  openssl rand -hex 32

# 3. Dar la carpeta de datos al usuario del contenedor (una sola vez por host)
chown -R 10001:10001 data/

# 4. Construir y arrancar
docker compose up -d --build

# 5. Comprobar
docker compose ps                     # debe quedar "running healthy"
curl http://localhost:13000/api/health
```

Qué hace la plantilla por ti (todo verificable en `docker-compose.yml`):

- **Publica el puerto solo en `127.0.0.1`** del host: `127.0.0.1:${HOST_PORT:-13000}:3000`.
  La app NO queda expuesta a internet directamente; un **proxy inverso** (en producción,
  nginx-proxy-manager en el mismo servidor) es quien la publica con HTTPS. Si cambias el
  puerto, define `HOST_PORT` en el `.env`.
- **Corre sin root** como el usuario `10001:10001` (por eso el `chown` previo de la carpeta
  de datos).
- **Persistencia:** `./data` se monta en `/usr/src/app/persistence` (bases, subidas y
  respaldos) y las dependencias viven en un **volumen con nombre** (`node_modules`) sobre
  `/usr/src/app/node_modules`.
- **Salud:** healthcheck contra `/api/health` cada 30 s.
- **Límites:** 1 GB de memoria y 1 CPU, con rotación de registros (3 × 10 MB).
- **Puerto interno:** `PORT=3000` lo fija la plantilla (como producción); `NODE_ENV` cae a
  `production` si no se define.

### Primer acceso

1. Abre `http://localhost:13000` (o el dominio que publicó tu proxy).
2. **No hay credenciales precargadas** (retiradas en v12.44.802): la app detecta que no hay
   usuarios y abre el **asistente de primer arranque** para crear el administrador.
   Guía con capturas:
   [`docs/user/07-administracion/12-primer-arranque.md`](user/07-administracion/12-primer-arranque.md).
3. La contraseña debe cumplir la política: mínimo **8 caracteres**, mayúscula, minúscula
   y número (`src/security/password-policy.js`).
4. Alternativa sin navegador (automatización): define `ADMIN_EMAIL` y `ADMIN_PASSWORD`
   (ambas) en el `.env` y el primer arranque crea ese admin sin wizard. Nunca uses
   contraseñas de ejemplo de la documentación.

### Variables de entorno

El `.env` es obligatorio y [`../.env.example`](../.env.example) es la lista completa y
comentada. Resumen de las que importan:

| Variable | Obligatoria | Para qué |
|----------|-------------|----------|
| `JWT_SECRET` | Sí | Firma de sesiones (`openssl rand -hex 32`) |
| `ENCRYPTION_KEY` | Recomendada | Cifrado AES-256-GCM de credenciales guardadas (SMTP/IMAP, tokens). Sin ella se guardan sin cifrar y la app lo avisa |
| `BACKUP_ENCRYPTION_KEY` | Recomendada | Clave dedicada de los respaldos; si falta, usa `ENCRYPTION_KEY` |
| `APP_URL` / `ALLOWED_ORIGINS` | Sí en producción | URL pública y orígenes que el navegador puede usar contra la API (CORS). Debe incluir la URL con la que abres la app |
| `HOST_PORT` | No (default `13000`) | Puerto del host, solo en `127.0.0.1` |
| `NODE_ENV` | No (default `production`) | En local puedes poner `development` |
| `DATA_PATH` | No | Carpeta de datos (en la plantilla cae a `/usr/src/app/persistence`) |
| `REDIS_HOST` | No | Caché con Redis. **Si no se define NO se intenta ningún Redis** (caché en memoria) |
| `VAPID_*` | No | Notificaciones push web |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | No | Pagos con Stripe |
| `TRUSTED_PROXY_CIDRS` | No | Sustituye los rangos de la red de distribución para calcular la IP real del visitante (por defecto se usan los rangos publicados de Cloudflare) |
| `TRUST_PROXY_REFRESH` | No | `0` desactiva la renovación de la lista al arrancar |
| `RATE_LIMIT_GENERAL_MAX` | No | Tope general por dirección por cuarto de hora (default 60000) |
| `RATE_LIMIT_PUBLIC_MAX` | No | Tope público (invitados, sorteos, encuestas, votaciones; default 2500) |
| `OTP_RATE_MAX` | No | Tope de verificación de códigos de acreditación (default 200) |
| `BACKUP_KEEP_DAYS`, `BACKUP_MAX_SETS`, `BACKUP_MAX_BYTES`, `BACKUP_MIN_SETS` | No | Retención de respaldos (defaults: 7 días, 60 tandas, 5 GiB, mínimo 3) |
| `BACKUP_KEEP_PREDEPLOY`, `BACKUP_PREDEPLOY_KEEP_DAYS` | No | Retención de las instantáneas de despliegue (defaults: 10, 30 días) |
| `BACKUP_VERIFY_HOURS`, `BACKUP_VERIFY_FIRST_MINUTES` | No | Verificación periódica de respaldos (defaults: cada 24 h, primera a los 15 min; `0` apaga) |
| `APP_TIMEZONE` | No | Zona horaria de la aplicación (nombre IANA) en la que el servidor entiende las fechas de los eventos al armar el calendario `.ics`, Google Calendar, los PDF, los certificados y las respuestas del asistente (default `America/Bogota`; desde v12.44.863) |

## Instalación en local sin Docker

```bash
git clone https://github.com/carlosh7/check.git
cd check
npm install        # el postinstall prepara el .env desde .env.example si falta
node setup.js      # completa .env y data/, inicializa la base y ARRANCA el servidor
```

`setup.js` verifica Node, crea el `.env` si no existe, instala dependencias, crea `data/`,
inicializa la base y levanta el servidor. Para levantarlo después a mano: `npm start`
(prefiere el puerto `PORT`, 3000; fuera de Docker, si está ocupado busca el siguiente libre).
El primer administrador se crea igual que arriba (wizard o `ADMIN_EMAIL`/`ADMIN_PASSWORD`).

## Actualización

**Vía guion (la del día a día, producción):** `scripts/qa/deploy.sh <versión-anterior>
<versión-nueva>`, con `--dry-run` antes para ensayar. Respalda código y bases, copia solo lo
que cambió, compara huellas, reinicia y espera a que esté sano. Receta completa y ciclo:
[`../WORKFLOW.md`](../WORKFLOW.md) y [`../scripts/qa/README.md`](../scripts/qa/README.md).

**Manual (equivalente, para un entorno propio):**

```bash
git pull                      # o copiar los archivos cambiados
docker compose up -d --build  # reconstruye y recrea el contenedor
curl http://localhost:13000/api/health
```

Ojo: si cambiaron `package.json` / `package-lock.json` / `Dockerfile`, recrear el contenedor
**no basta** — las dependencias viven en el volumen `node_modules` y hay que renovarlo
(orden exacto: `deploy.sh … --sin-reiniciar` + `scripts/qa/rebuild-image.sh`, o a mano:
`docker compose down && docker volume rm <proyecto>_node_modules && docker compose up -d --build`).

## Respaldos (configurar desde el primer día)

- El `.env` debe llevar `BACKUP_ENCRYPTION_KEY` (o `ENCRYPTION_KEY`): **sin clave, los
  respaldos no sirven para restaurar de verdad.**
- La retención y la verificación automática se ajustan con las variables `BACKUP_*` de la
  tabla de arriba (por defecto: copia cada 6 h, tope de 5 GiB, verificación diaria).
- Si quieres la **copia fuera del servidor** (capa 2: otro equipo las trae por rsync), la
  referencia técnica completa es [`../scripts/backup/README.md`](../scripts/backup/README.md).
- Guía de usuario con restauración paso a paso:
  [`user/07-administracion/14-respaldos.md`](user/07-administracion/14-respaldos.md).

## Solución de problemas

| Síntoma | Qué mirar |
|---------|-----------|
| El contenedor se reinicia o no pasa el healthcheck | `docker logs check-app`; que el `.env` exista junto a la plantilla; que `data/` sea del usuario 10001 |
| «configurar la aplicación» al abrir | Falta una variable esencial del `.env` (compáralo con `../.env.example`) |
| `Cannot find module` (local sin Docker) | `npm install` |
| Puerto en uso | Cambia `HOST_PORT` en el `.env` y `docker compose up -d` |
| La app responde en el servidor pero no desde internet | El puerto solo sale en `127.0.0.1`: el proxy inverso debe apuntar a `127.0.0.1:HOST_PORT`; revisa `ALLOWED_ORIGINS` |
| Los respaldos avisan «sin cifrar» | Define `BACKUP_ENCRYPTION_KEY` y reinicia; la clave debe copiarse también fuera del servidor (gestor de contraseñas) |

¿Algo más? La guía completa de respaldos, la documentación de operación
([`../WORKFLOW.md`](../WORKFLOW.md)) y las guías de usuario
([`user/00-indice.md`](user/00-indice.md)) cubren el resto de los casos.
