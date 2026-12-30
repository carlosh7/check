# Arquitectura del Sistema — Check Pro v12.44.863

> **Documento vigente.** Cierre de la auditoría integral de 2026-12-28. Todo dato de este
> documento (rutas, variables, puertos, algoritmos, nombres de middleware) fue verificado
> contra el código actual (`server.js`, `src/**`, `docker-compose.yml`, `Dockerfile`,
> `.env.example`, `scripts/**`) el 2026-12-30 sobre la base v12.44.862.
> El contenido de la versión anterior (cabecera «v12.44.520», último toque 2026-09-06) se
> conserva íntegro al final, bajo «Historia».

## Índice

1. [Vista general](#1-vista-general)
2. [Datos](#2-datos)
3. [Respaldos en tres capas (v12.44.862)](#3-respaldos-en-tres-capas-v1244862)
4. [Servidor HTTP y seguridad](#4-servidor-http-y-seguridad)
5. [Tiempo real (Socket.IO)](#5-tiempo-real-socketio)
6. [Rutas](#6-rutas)
7. [Cifrado](#7-cifrado)
8. [Variables de entorno](#8-variables-de-entorno)
9. [Salud y operación](#9-salud-y-operación)
10. [Frontend](#10-frontend)
11. [Pruebas y validación](#11-pruebas-y-validación)
12. [Decisiones de diseño pendientes del dueño](#12-decisiones-de-diseño-pendientes-del-dueño)
13. [Limitaciones conocidas](#13-limitaciones-conocidas)
14. [Historia](#historia)

---

## 1. Vista general

**Check Pro** es un sistema de gestión de invitados y eventos (registro público, check-in
con QR y kiosco, correo, encuestas, juegos con premios, pagos) construido como **monolito
modular**: un solo proceso Node.js/Express que sirve la API REST y el frontend, con tiempo
real vía Socket.IO.

### Stack (leído de `package.json`)

| Capa | Tecnología | Versión |
|------|------------|---------|
| Runtime | Node.js | 22 (imagen `node:22-slim`) |
| Framework HTTP | Express | 5.x (`express@^5.2.1`) |
| Base de datos | SQLite embebido | `better-sqlite3@^13.0.3` |
| Tiempo real | Socket.IO | 4.x (`socket.io@^4.7.5`) |
| Autenticación | JWT (`jsonwebtoken@^9`) + 2FA TOTP (`speakeasy`) | — |
| Imagen de documentos | `exceljs`, `jspdf` + `jspdf-autotable` | — |
| Imágenes | `sharp` | 0.35 |
| Correo | `nodemailer` (salida), `imapflow` + `mailparser` (buzón IMAP) | — |
| Pagos | `stripe` | 22.x |
| Pruebas | Jest 30 + Supertest + Playwright (E2E, fuera de la imagen) | — |
| Frontend | Vanilla JS (módulo ES `public/js/app.js` + módulos en `public/js/modules/`) | — |

### Forma de correr

- **Una sola plantilla de despliegue**: `docker-compose.yml` (las antiguas
  `portainer-stack*.yml` y `nginx-stack.yml` están retiradas a `docs/legacy/deploys/`,
  v12.44.858/B6). El `.env` es obligatorio (bloque `env_file`).
- **Imagen en dos etapas** (`Dockerfile`, v12.44.858/M5): la etapa `deps` instala solo las
  dependencias de producción (`npm ci --omit=dev`, con compiladores que no llegan a la
  imagen final); la etapa `runtime` copia ese resultado sobre una base limpia de
  `node:22-slim`. Verifica dentro que las librerías críticas cargan y que NO hay
  herramientas de desarrollo (jest/playwright/eslint/supertest) ni compiladores. Imagen de
  2,26 GB → 1,04 GB.
- **Usuario sin root**: `10001:10001` (`docker-compose.yml` campo `user`; el `Dockerfile`
  crea el usuario `checkapp` uid/gid 10001 sin shell ni contraseña, v12.44.847/I2). El
  dueño del volumen de datos en el host debe ser 10001.
- **Puertos**: la app escucha **dentro** del contenedor en el puerto interno `PORT=3000`
  (fijo en la plantilla). El host publica **solo en 127.0.0.1**:
  `127.0.0.1:${HOST_PORT:-13000}:3000` (v12.44.858/M12 — antes era `3000:3000` a todas las
  interfaces). Es el proxy inverso del mismo servidor (nginx-proxy-manager), con
  Cloudflare por delante, quien saca la app a internet.
- **Puerto sin auto-cambio en contenedor** (v12.44.858/M4): `server.js` y
  `docker-entrypoint.sh` comparten una única política (`AUTO_PORT`): dentro de un
  contenedor el puerto es fijo y, si está ocupado, se aborta con error claro; fuera del
  contenedor se conserva la búsqueda del siguiente libre. `server.js` no arranca nada al
  cargarlo con `require` (`require.main === module`).
- **Volúmenes**: `./data:/usr/src/app/persistence` (datos), `.:/usr/src/app` (código) y
  volumen nominal `node_modules`. `DATA_PATH` apunta por defecto a
  `/usr/src/app/persistence`.
- **Cadena de proxies en producción**: visitante → Cloudflare → nginx-proxy-manager (mismo
  host) → app (`127.0.0.1:13000`). Ver §4.2 para cómo se calcula la dirección del cliente.
- **Arranque**: `docker-entrypoint.sh` prepara `DATA_PATH`, `.env` (lo crea desde
  `.env.example` si falta), genera `JWT_SECRET`/`ENCRYPTION_KEY` fuertes si no existen y
  ejecuta `node server.js`. Healthcheck: `GET /api/health` cada 30 s (en la plantilla y en
  el `Dockerfile`).
- El despliegue a producción se hace **en local** (orden del dueño: GitHub sin Actions)
  con `scripts/qa/deploy.sh` — ver §9.

### Estructura de directorios

```
/
├── server.js               # Entry point: middlewares, CSP, limitadores, arranque protegido
├── database.js             # Abre la BD maestra y ejecuta initSchema (schema.js)
├── docker-compose.yml      # Plantilla ÚNICA de despliegue (v12.44.858)
├── Dockerfile              # Imagen en dos etapas (deps → runtime)
├── docker-entrypoint.sh    # Arranque del contenedor (política de puerto, secrets)
├── migrations/             # Migraciones numeradas (001_baseline_schema.sql)
├── config/                 # jest.config.js
├── src/
│   ├── routes/             # 54 routers por recurso + index.js (registro central)
│   ├── middleware/         # auth, csrf, rate-limiter, trust-proxy, event-access,
│   │                       #  event-public-routes, screen-access, logger, ai-*
│   ├── security/           # jwt, encryption, audit, captcha, validation,
│   │                       #  password-policy, portal-token, network-policy
│   ├── socket/             # Servidor Socket.IO (salas, presencia)
│   ├── utils/              # database-manager, event-db, schema, backup, change-log,
│   │                       #  migrate, cache/redis-cache, email-service, webhooks, logger…
│   ├── engine/             # plugin-engine.js (vm: riesgo latente, solo ADMIN instala)
│   ├── chatbot/            # Motor de chatbot (reglas)
│   └── docs/               # swagger.js + openapi-generated.json
├── public/
│   ├── index.html          # Pantalla de acceso
│   ├── html/app-shell.html # Panel SPA + pages/ (20 páginas públicas)
│   ├── js/                 # app.js (~22.6k líneas) + modules/ + sw.js
│   ├── css/                # CSS modular
│   └── vendor/             # Librerías y fuentes auto-alojadas (con licencias)
├── scripts/                # qa/ (publicación y validación), backup/ (copia externa)
├── sdk/                    # SDK oficial Node.js (desactualizado, ver §13)
├── tests/                  # Jest + Supertest (autosuficiente, A33)
└── docs/                   # Este documento, acta de auditoría, guías de usuario…
```

---

## 2. Datos

### 2.1 Disposición en disco (`DATA_PATH`)

Todo vive bajo `DATA_PATH` (en el contenedor `/usr/src/app/persistence`, montado desde
`./data` del host; el entrypoint crea `system/`, `events/` y `uploads/`):

```
$DATA_PATH/
├── system/
│   ├── database.db        ← BASE DE DATOS MAESTRA (usuarios, eventos, configuración global)
│   └── backups/           ← respaldos cifrados de la app + manifiestos + predeploy-v* (§3)
├── events/
│   └── <eventId>.db       ← UNA BASE POR EVENTO — obligatoria para todo evento nuevo (M16)
├── uploads/               ← logos y archivos subidos (servidos en /uploads)
├── photos/                ← fotos del álbum APROBADAS (servidas en /uploads/photos)
└── photos-pending/        ← fotos pendientes de moderación — carpeta NO servida estáticamente
```

Fuentes: maestra en `database.js` (abre `system/database.db`); eventos en
`src/utils/database-manager.js` (`DATA_DIR = DATA_PATH/events`); fotos en
`src/routes/album.routes.js` (`UPLOAD_DIR` = `DATA_PATH/photos`, `PENDING_DIR` =
`DATA_PATH/photos-pending`, que «NO se sirve estáticamente»); montajes estáticos únicos de
`/uploads` y `/uploads/photos` en `src/routes/index.js` (v12.44.859/B4: un solo registro,
con protección de recorrido de rutas delante).

### 2.2 Jerarquía de bases y `has_own_db`

- **Maestra** (`system/database.db`): `users`, `groups`, `events` (con `has_own_db`,
  `kiosk_token`…), `user_events`, `settings`, `smtp_config`/`email_accounts`,
  `email_templates`, `password_resets`, `audit_logs`, `change_log`, `token_blacklist`,
  `webhooks`, `consent_logs` (creada por `src/routes/compliance.routes.js`, fuera de
  `schema.js`), y la tabla `guests` de compatibilidad para eventos históricos sin base
  propia.
- **Base por evento** (`events/<eventId>.db`): `guests` del evento (aquí viven los
  asistentes de los eventos nuevos) y las tablas que `createEventTables` crea
  (`src/utils/database-manager.js`): `pre_registrations`, `surveys`, `survey_responses`,
  `event_agenda`, `guest_suggestions`, `registration_fields`/`registration_field_values`,
  `sponsors`/`sponsor_leads`, `guest_categories`, `guest_status_log`, `sessions`,
  `session_guests`, `seat_layouts`, `polls`/`poll_options`/`poll_votes`, `leaderboard`,
  `point_history`, `badges`/`guest_badges`, `event_photos`, `networking_connections`
  (desde v12.44.859/A29 las conexiones de networking se guardan donde viven los
  asistentes) y `plugins`/`plugin_instances`/`plugin_logs`. Las bases antiguas pueden
  traer tablas ya no creadas (p. ej. `event_wheels` del documento histórico): el borrado
  de evento las descubre en la base real y las limpia igual (§4.5).
- **`has_own_db` obligatorio para eventos nuevos (v12.44.859/M16)**: en
  `src/routes/events.routes.js` el alta hace `const hasOwnDb = 1;` (la lectura de la
  opción del formulario quedó «BLOQUE RETIRADO»): todo evento creado desde el panel nace
  con base propia y la casilla del formulario fue retirada. Los eventos históricos con
  `has_own_db = 0` siguen leyendo la maestra mediante `getEventDb()`.
- **Resolución de conexión**: `src/utils/event-db.js` (`getEventDb(eventId)`) devuelve la
  conexión del evento si `has_own_db = 1` y el archivo existe; si no, la maestra. Las
  conexiones de evento se guardan en una caché LRU de **50** conexiones
  (`database-manager.js`, `MAX_CONNECTIONS`). Al abrir una base antigua se completan las
  columnas de `guests` que falten (`ensureGuestColumns`, las 7 columnas de la v12.44.852/A16)
  y `initSchema` repara lo que falte (§2.3).
- Búsqueda de invitados entre bases: `findGuestByQrToken()` / `findGuestAnywhere()` y
  `scanEventDbs()` (salta una base dañada con aviso en vez de caerse).

### 2.3 `initSchema` (qué crea y repara en bases antiguas)

`src/utils/schema.js` exporta `initSchema(db)`; `database.js` lo ejecuta sobre la maestra
al arrancar (línea 74). Desde la Fase 4 (v12.44.859): «`initSchema` crea lo que falta en
una base antigua sin inventar tablas»; añade columnas ausentes con `addColumnIfMissing`
(p. ej. `sessions.stream_url`, hallazgo A23), los seeds de la maestra viven en un solo
sitio y los índices se crean al FINAL (cuando sus tablas ya existen). El mismo esquema se
aplica a las bases de evento al crearlas (`createEventTables` en
`src/utils/database-manager.js`). La maestra ya no acumula filas huérfanas de eventos con
base propia.

### 2.4 `change_log` (deshacer/rehacer)

- Tabla `change_log` en la **maestra** (creada en `database.js` y en `src/utils/schema.js`
  con la misma forma, con índices por `event_id`, `(entity_type, entity_id)` y
  `created_at`).
- `src/utils/change-log.js`: `logChange()` anota cada cambio con foto antes/después;
  `undoChange()`/`redoChange()` restauran **el dato de verdad**: la tabla `events` en la
  MAESTRA (foto aplicada campo a campo contra la whitelist de columnas reales por `PRAGMA`,
  sin tocar nunca `id`, `user_id`, `group_id`, `has_own_db`, `kiosk_token`, `created_at`)
  y los invitados en la base de SU evento (`getEventDb`). El propio undo/redo se registra
  en la bitácora. Las funciones `undoChangeLegacy`/`redoChangeLegacy` (las que escribían
  `events` en la base del evento y fallaban con «no such table: events», hallazgo A1) se
  conservan SIN montar por la regla de no borrar.
- API: `src/routes/changes.routes.js` — `GET /api/events/:eventId/changes`,
  `POST …/changes/:changeId/undo`, `POST …/changes/:changeId/redo`, con
  `requireEventAccess()`.

### 2.5 Migraciones

- `src/utils/migrate.js` ejecuta al arrancar (`server.js`: `runPending()`) los archivos
  `.sql`/`.js` de `migrations/` pendientes, registrándolos en `_migrations` (tabla definida
  en UN solo sitio, `schema.js`, desde la v12.44.859/M6). Hoy el directorio tiene la
  migración base (`001_baseline_schema.sql`).
- El grueso del esquema evoluciona con `ALTER TABLE` idempotentes (`initSchema`,
  `addColumnIfMissing`) en lugar de migraciones numeradas; los errores de «índice antes de
  tabla» y las definiciones duplicadas de `_migrations` se cerraron en la Fase 4.

### 2.6 Aislamiento por evento (`requireEventAccess`)

- `src/middleware/event-access.js`: `requireEventAccess(paramName)` — **ADMIN pasa
  siempre**; el resto necesita ser dueño del evento, estar asignado en `user_events` o
  pertenecer al grupo del evento (`hasEventAccess()` de `src/utils/helpers.js`). Se monta
  SIEMPRE después del middleware de autenticación. Hay ≈180 usos en los routers de
  `src/routes/` (auditoría 2026-11-25 S11 y remates de la auditoría 2026-12-28).
- El kiosco y el portal usan credenciales propias: clave de kiosco por evento
  (`events.kiosk_token`, obligatoria en todo evento nuevo desde la v12.44.854/C2b; modo
  `KIOSK_TOKEN_MODE=strict` bloquea eventos sin clave) y token de portal derivado por
  HMAC (`src/security/portal-token.js`, `PORTAL_TOKEN_SECRET`), distinto del `qr_token`
  de check-in.

---

## 3. Respaldos en tres capas (v12.44.862)

Hallazgo A10 cerrado en la Fase 5. La referencia de usuario es
`docs/user/07-administracion/14-respaldos.md` y la técnica de la copia externa
`scripts/backup/README.md`.

| Capa | Qué es | Frecuencia |
|------|--------|------------|
| 1 · Respaldo de la app | Archivos cifrados en `$DATA_PATH/system/backups` (mismo servidor) | cada 6 h (`startBackupScheduler`) + uno al arrancar |
| 2 · Copia fuera del servidor | El MacBook del laboratorio **arrastra** (`rsync`, usuario de solo lectura `checkbak`) esos archivos cifrados | cada 3 h (systemd de usuario, `Persistent=true`) |
| 3 · Paquete diario del servidor | Respaldo diario del laboratorio (`VPS1_Backups`, 01:00), que ya incluye a Check | 1 día |

- **Qué genera la capa 1** (por «juego», misma marca de tiempo `<ts>`):
  `check_app_backup_<ts>.db.enc` (maestra), `check_event_backup_<ts>_<evento>.db.enc`
  (cada base de evento), `check_uploads_backup_<ts>.tar.gz.enc` (logos + fotos aprobadas
  y pendientes), `check_manifest_<ts>.sha256` (manifiesto, formato `sha256sum`) y
  `check_verify_status.json` (estado de la última verificación). Cifrado gzip +
  AES-256-GCM (`$bkenc1$`, §7).
- **Retención** (`src/utils/backup.js`, `retentionConfig()`): `BACKUP_KEEP_DAYS` (7),
  `BACKUP_MAX_SETS` (60), `BACKUP_MAX_BYTES` (5368709120 = 5 GiB), `BACKUP_MIN_SETS` (3
  piso), `BACKUP_KEEP_PREDEPLOY` (10) y `BACKUP_PREDEPLOY_KEEP_DAYS` (30) para las
  carpetas `predeploy-v*` del script de despliegue (que están SIN cifrar y por eso no
  viajan a la copia externa). Nunca se borra el juego más nuevo; si con el mínimo de
  juegos aún se pasa del tope de tamaño, queda un aviso de error y `overLimit: true`.
  La limpieza vieja de 7 días fijos por archivo quedó RETIRADA (regla aprendida:
  «dos políticas de limpieza a la vez se anulan entre sí»; la función
  `cleanupOldBackups` sigue exportada sin conectar).
- **Verificación periódica** (`verifyLatestSet()`, agendada por
  `startBackupVerification()`): 15 minutos tras el arranque y luego cada 24 h
  (`BACKUP_VERIFY_FIRST_MINUTES`, `BACKUP_VERIFY_HOURS`; `0` apaga). Descifra el juego más
  nuevo, abre cada base, comprueba integridad y tablas críticas, y valida que el paquete
  de subidas es gzip válido — sobre copias temporales que se borran. Resultado en
  `check_verify_status.json` y expuesto en `/api/health/full` dentro de
  `encryption.backup_verification` (§9).
- **Copia externa por arrastre** (`scripts/backup/`): `setup-export-user.sh` crea en el
  servidor el usuario `checkbak` cuya única clave está limitada a
  `restrict,from=<red del MacBook>,command="rrsync -ro <carpeta>"` (solo rsync de lectura,
  sin shell); `check-backup-pull.sh` en el MacBook trae los archivos cifrados + manifiestos
  + estado de verificación (jamás `predeploy-*`), comprueba huellas (todo el día, y en cada
  pasada los 8 juegos más recientes), aparta a `corruptos/` lo que no coincide, aplica su
  propia retención (14 días, 10 GiB, piso de 3 juegos, sin `--delete`) y avisa por Telegram
  solo cuando algo va mal. Instalación con `install-pull.sh`.
- **Restauración**: `scripts/backup/restore-backup.js <archivo> <salida>` descifra un
  archivo; `scripts/verify-backup-restore.js` verifica a mano (`--all` para todo). Guía
  completa (incluido «desde cero») en la guía de usuario.

---

## 4. Servidor HTTP y seguridad

### 4.1 Orden de montaje en `server.js`

El orden en que `server.js` monta las piezas (arriba → abajo) es:

1. `compression()` — gzip nivel 6, umbral 1 KiB, que respeta `x-no-compression` y delega
   en `compression.filter` (no recomprime PNG/JPEG/PDF ya comprimidos, P7).
2. `app.disable('x-powered-by')` y **helmet** con la CSP (§4.1.1), `frameguard: deny`,
   `noSniff`, `referrerPolicy: strict-origin-when-cross-origin`, HSTS desactivado (lo
   maneja el proxy), `crossOriginResourcePolicy: cross-origin`.
3. Retiro del header `Origin-Agent-Cluster`.
4. `requestLogger` (`src/middleware/logger.js`) y contador de peticiones de
   `stats.routes.js`.
5. `cors()` con la **política de origen compartida con Socket.IO** (`corsOriginCheck`):
   sin `Origin` pasa; red local solo si `CORS_TRUST_LAN` lo permite (por defecto activo
   solo fuera de producción); y whitelist `ALLOWED_ORIGINS` + los orígenes reales del host
   (localhost, nombre e IPs LAN, calculados al arrancar).
6. **Body crudo** para los tres webhooks con firma: `/api/webhooks/stripe`,
   `/api/deploy/webhook` y `/api/ecommerce/webhook` (`express.raw`), antes de
   `express.json({ limit: '10mb' })`.
7. **`app.set('trust proxy', trustProxy)`** (§4.2) y los **limitadores por prefijo**
   (§4.3).
8. `securityHeaders` de `src/middleware/csrf.js` (§4.1.2) y `csrfMiddleware`
   (verificación de `Origin`/`Referer` contra `ALLOWED_ORIGINS` en mutaciones de las rutas
   `/api/users|events|guests|groups|clients|settings|email|webhooks`; las IPs locales
   pasan).
9. Estáticos: `/css`, `/js`, `/html` (caché 1 día), **`/vendor`** (librerías
   auto-alojadas, sin listado de directorio, `dotfiles: deny`, fase 3) y whitelist raíz
   (`manifest.json`, `favicon.ico`, iconos, `robots.txt`, `sw.js` con `no-cache`).
10. Swagger UI solo fuera de producción (en producción `/api-docs` responde 404).
11. Migraciones automáticas (`src/utils/migrate`). Rutas públicas de ruleta (regex
    `/wheel/:id/public`) ANTES del registro central.
12. **`registerRoutes(app)`** (§6) — todos los routers de API y los alias de páginas
    públicas (`/:slug/kiosko`, `/:slug/portal`, `/:slug/quiz/:id`, …), el montaje ÚNICO de
    `/uploads` + `/uploads/photos`, y el registro ÚNICO de `/` (index con cabeceras
    anti-caché; B4).
13. SPA fallback (sirve `index.html` a rutas HTML sin punto; `registro.html`,
    `survey.html`, `wheel.html`, `ticket.html`, `app-shell.html` y `/legal/*` por su
    nombre; `..` y archivos inexistentes → 404 limpio, B2/B3).
14. Manejador de errores (sin stack traces en producción; 400 «JSON inválido», 413
    «Payload demasiado grande») y 404 final.

#### 4.1.1 CSP real (cabecera tal como la emite helmet)

`script-src`, `style-src` y `font-src` quedaron en **solo `'self'`**: desde la fase 3
(v12.44.858/A27) y la fase 4 (v12.44.859, fuentes) **la aplicación no carga nada de
fuera** — ni CDNs ni jsDelivr ni Google Fonts; las diez librerías y las cuatro fuentes
viven en `public/vendor` (§10). El resto de directivas: `default-src 'self'`;
`img-src 'self' data: https: blob:`; `connect-src 'self' wss: https:`; `media-src 'self'
https:`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`;
`frame-src 'self'` más `PLANNER_3D_ORIGIN` si está definida (iframe del editor 3D, que
vive en otro proyecto). Sin `'unsafe-inline'` en scripts ni estilos ni atributos desde
v12.44.804/810/811.

#### 4.1.2 Cabeceras de `securityHeaders` (`src/middleware/csrf.js`)

`X-Frame-Options: DENY`, `X-XSS-Protection`, `X-Content-Type-Options: nosniff`,
`Referrer-Policy`, `Cache-Control: no-store` en `/api/*`, y la **Permissions-Policy**:
`geolocation=(), microphone=(self), camera=(self)` SOLO en el kiosco y el portal
(regex `/^\/html\/pages\/(?:kiosk|portal)\.html$|^\/[^/]+\/(?:kiosko|portal)$/`); en todas
las demás páginas `camera=()` (v12.44.858/A27 — antes el propio servidor prohibía la
cámara incluso al lector de credenciales del kiosco). Este middleware se monta DESPUÉS de
helmet y es el que manda en esa cabecera.

### 4.2 Confianza en proxys (`src/middleware/trust-proxy.js`, v12.44.860/A34)

Por qué: la cadena real es **visitante → Cloudflare → nginx-proxy-manager → app**. Antes
`app.set('trust proxy', 1)` confiaba en un salto (el nginx) y `req.ip` era el NODO de
Cloudflare: los topes por dirección se repartían entre 4–5 cubos y la auditoría guardaba
direcciones de Cloudflare.

Ahora la función de confianza de Express es `trustProxy(dirección, índice)`:

- **Índice 0** (la conexión que entra): solo si es una red propia (`127.0.0.0/8`, `::1`,
  `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `fc00::/7`, `fe80::/10`) — el nginx del
  mismo host o la puerta de enlace de Docker.
- **Saltos siguientes**: solo si son nodos de la red de distribución — los rangos
  publicados de Cloudflare, **renovados al arrancar** (3 s después, sin bloquear, desde
  `cloudflare.com/ips-v4`/`ips-v6`) o los que fije `TRUSTED_PROXY_CIDRS`;
  `TRUST_PROXY_REFRESH=0` desactiva la renovación (queda la lista incluida en el módulo).
- Todo lo demás es el visitante; una cabecera `X-Forwarded-For` falsificada queda a la
  izquierda del visitante y no se consulta.

La IP única para evidencia es `clientIp(req)` (`src/utils/client-ip.js`: `req.ip`, nunca
la cabecera leída a mano) — la usa la auditoría (`src/security/audit.js`) y el
consentimiento. El guion `scripts/qa/validate-proxy.js` la comprueba en producción.

### 4.3 Topes por dirección (`src/middleware/rate-limiter.js`)

La clave del cubo es `user:<id>` con sesión verificada y `ip:<req.ip>` sin ella (el
cliente no puede rotarla: el User-Agent y la cabecera `x-api-key` salieron de la clave en
v12.44.846 y v12.44.857/M11). La exención por red es SOLO `RATE_LIMIT_EXEMPT_CIDRS`
(vacía por defecto: nadie exento), comparada contra la dirección del socket. Ventana
general: 15 minutos. Topes tras el re-dimensionado de la v12.44.860/A34 (verificado en
producción: `401×10, 429, 429`):

| Prefijo (montaje en `server.js`) | Limitador | Tope | Variable |
|---|---|---|---|
| `/api/` (toda la API) | `general` | 60 000 / 15 min | `RATE_LIMIT_GENERAL_MAX` |
| `/api/guests`, `/api/events` | `guests` | 2 500 / 15 min | `RATE_LIMIT_PUBLIC_MAX` |
| `/api/raffles`, `/api/surveys`, `/api/polls`, `/api/leaderboard` | `raffles`/`surveys`/`polls` | 2 500 / 15 min | `RATE_LIMIT_PUBLIC_MAX` |
| `/api/login` | `auth` + `login` | 50 / 15 min **y** 10 / min | `LOGIN_RATE_MAX`, `LOGIN_RATE_WINDOW_MS` |
| `/api/signup/status` | `signupStatus` | 600 / 15 min | `SIGNUP_STATUS_RATE_MAX`, `SIGNUP_STATUS_RATE_WINDOW_MS` |
| `/api/setup`, `/api/password-reset`, `/api/password-reset-request`, `/api/verify-reset-code`, `/api/reset-password` | `auth` | 50 / 15 min | — |
| `/api/email` | `email` | 100 / 15 min | — |
| `/api/webhooks` | `webhooks_out` | 200 / 15 min | — |
| `/api/stats`, `/api/analytics`, `/api/reports`, `/api/bi`, `/api/health` | `stats` | 300 / 15 min | — |
| `/api/deploy` | `deploy` | 20 / 15 min | — |
| `/api/compliance` | `compliance` | 100 / 15 min | — |
| `/api/proposals`, `/api/automation`, `/api/settings`, `/api/security` | 100 / 15 min | — | — |
| `/api/sessions` | 200 / 15 min; `/api/venues` 100; `/api/chatbot` 50; `/api/api-keys` 50 | — | — |
| `/api/v1` (API por clave) | `apiKeyLimit` (anti-abuso por dirección) | 1000 / 15 min | `API_RATE_LIMIT_MAX`, `API_RATE_LIMIT_WINDOW_MS` |
| Verificación de códigos de acreditación (OTP del kiosco) | dentro del router | 200 / 15 min | `OTP_RATE_MAX` |
| Alta de cuentas (`POST /api/signup`) | `authLimiter` + propio | 5 / min y 10 / h | — |
| Importaciones | `importLimiter` | 3 / min | — |

El bloqueo por CUENTA (8 fallos / 15 min, reiniciado al acertar) vive en
`auth.routes.js`, no aquí. `getRateLimitStatus()` expone los techos reales de cada
limitador (desde v12.44.857 se guardan en `LIMITER_OPTS` al crearlos).

### 4.4 Autenticación (`src/security/jwt.js`)

- **JWT HS256** con `jti` único (uuid) registrado en `token_blacklist` (revocación por
  cierre de sesión; limpieza de expirados cada 6 h en `server.js`). Solo se acepta el
  token por el header `Authorization: Bearer` (el fallback por query se retiró en
  v12.44.805).
- **`token_valid_after`** (v12.44.846): al resetear o cambiar la clave se fija
  `users.token_valid_after` y todo token emitido antes se rechaza (fail-closed si la BD no
  responde). `revokeUserTokens()` en `jwt.js`.
- `JWT_SECRET` es **obligatorio** (sin ella el proceso no arranca) y en producción un
  secreto débil (placeholder conocido, longitud menor que `JWT_SECRET_MIN_LENGTH` —
  defecto 32— o un carácter repetido) **aborta el arranque**, salvo
  `ALLOW_WEAK_JWT_SECRET=true`. `JWT_EXPIRES_IN` por defecto `24h`.
- `src/middleware/auth.js` (`authMiddleware(roles)`): resuelve el usuario en la tabla
  `users` en cada petición (el rol NUNCA se toma del payload del token), exige estado
  `APPROVED` y valida el rol contra la lista pedida. Roles del sistema: `ADMIN`,
  `PRODUCTOR`, `ORGANIZER`, `LOGISTICO`, `STAFF`, `CLIENTE`.
- Registro y acceso con desafío anti-robots de un solo uso, mensajes uniformes que no
  delatan cuentas, bloqueo por cuenta y 2FA TOTP (Fase 2); wizard de primer arranque
  atómico (`setup.routes.js`, token de un solo uso funcional —solo responde con la tabla
  `users` vacía—).

### 4.5 Permisos por rol y por dueño

- **Por rol**: `authMiddleware(['ADMIN', …])` en cada ruta. ADMIN es superusuario;
  PRODUCTOR gestiona sus eventos; ORGANIZER/LOGISTICO/STAFF operan en terreno (check-in,
  escaneo de sponsors); CLIENTE es acceso de consulta. El alta siempre crea `PRODUCTOR`
  (el rol que envíe el cliente se ignora, v12.44.802).
- **Por dueño de recurso**: además de `requireEventAccess()` (§2.6), los módulos de
  correo, clientes, Google, pagos y encuestas exigen ser el dueño de la cuenta/recurso
  (Fase 2: quien no tiene acceso recibe 403/404). El borrado de eventos es UNA transacción
  que limpia las tablas del evento descubiertas en la base real, en orden hija→padre
  (v12.44.856/A2/A19), sin dejar huérfanos.
- **Credenciales de pantalla**: kiosco con clave por evento (`x-kiosk-token` o `?kt=`,
  `kioskTokenOk()` en `public.routes.js`; `KIOSK_TOKEN_MODE=strict` para exigirla
  también en eventos viejos sin clave) y portal con token HMAC por invitado
  (`src/security/portal-token.js`). Los juegos con premios separan enlace de juego y
  enlace de edición con clave (`edit_key`, comparación en tiempo constante) — C3.

### 4.6 Registro de auditoría (`src/security/audit.js`)

- Escribe en `audit_logs` (maestra): acción, usuario, detalles JSON, IP y hora. Más de 30
  tipos de evento (`AUDIT_ACTIONS`: login/logout, usuarios, eventos, invitados, correo,
  webhooks, push, IA…).
- La IP se toma de `clientIp(req)` (`req.ip` resuelta por Express con la confianza de
  §4.2) — NUNCA de la cabecera `X-Forwarded-For` que el cliente puede falsear (A7; la
  función vieja `getClientIPLegacy` queda sin montar).
- Complementos: bitácora de peticiones del servidor (`src/middleware/logger.js`, con
  redacción de contraseñas/tokens en `src/utils/logger.js`), `change_log` (§2.4) y
  `consent_logs` de cumplimiento (Ley 1581/GDPR, `src/routes/compliance.routes.js`).

---

## 5. Tiempo real (Socket.IO)

Módulo único: `src/socket/index.js` (`init(server, opts)`, `getIO()`, `emitToRoom()`),
inicializado en `server.js` con la MISMA política de origen que Express.

- **Autenticación por conexión** (`io.use`): el token viaja en `handshake.auth.token`,
  header `Authorization` o `query.token`. Token inválido presentado → conexión RECHAZADA;
  sin token el socket queda anónimo (solo vale para salas de quiz).
- **Salas por evento**: `join_event <eventId>` crea/une a la sala `roomOf(eventId)`
  (texto recortado a 80 caracteres). Las salas `quiz:<id>` quedan abiertas a los jugadores
  anónimos. Para las salas de evento real: sin sesión se rechaza; con sesión hace falta
  además `canAccessEvent()` — que lee **rol y estado desde la tabla `users`** en cada
  comprobación (no del JWT) y aplica `hasEventAccess()` (dueño, asignación o grupo; ADMIN
  incluido). Es el mismo criterio del REST (A6).
- **Eventos atendidos**: `join_event`, `leave_event`, `editing_guest`, `stop_editing`,
  `collab_update`, `poll_vote` (solo retransmite desde sockets con acceso al evento; el
  aviso canónico lo emite el servidor al guardar el voto) y `presence_heartbeat`. La
  identidad del editor (`userName`) se lee de la BD maestra, no del payload del cliente.
  Emite `presence_update`, `guest_updated`, `poll_updated`.
- **Límite por conexión**: más de 40 eventos de socket en 1 segundo → desconexión (A6).
- **Consumidor tipo**: `src/routes/quizzes.routes.js` — `notifySession()` obtiene el
  servidor con `require('../socket').getIO()` y emite `quiz_state`, `quiz_kicked`,
  `quiz_player_joined` a la sala `quiz:<sessionId>` (ruta corregida en v12.44.860/A35:
  antes buscaba el módulo una carpeta más arriba y los avisos NUNCA salían; la reserva es
  el sondeo por `version` del jugador, que con el canal conectado baja a una consulta de
  seguridad cada 15 s).

---

## 6. Rutas

### 6.1 Registro central

`server.js` llama a `registerRoutes(app)` de `src/routes/index.js`, que:

- Monta los routers con `app.use(prefijo, router)`. Bajo el prefijo `/api/events` hay
  VARIOS routers en cadena (events → preregistrations → surveys → f4): el primero que
  coincide atiende, por lo que **todo router bajo `/api/events` debe usar el guardia
  compartido `authSalvoRutasPublicas()` de `src/middleware/event-public-routes.js`** (A22:
  sesión para todo, salvo la lista explícita de 9 rutas públicas — encuestas publicadas y
  sus respuestas, sugerencias, formulario de registro previo, cupón y checkout).
- Las **rutas públicas** van antes que las privadas: en `server.js` (ruleta por regex) y
  en `src/routes/index.js` el orden es auth → setup → version/health → public → resto;
  el router de plugins se monta en `/api/plugins` ANTES que el de ecosystem (que también
  define `/plugins` y lo tapaba).
- Sirve las **librerías auto-alojadas** en `/vendor` (montaje en `server.js`, §4.1) y las
  páginas públicas por alias: `/:eventName/registro`, `/:slug/kiosko`, `/:slug/portal`,
  `/:slug/quiz/:id(/play)`, `/:slug/fortuna/:id(/jugar)`, `/:slug/raspa/:id(/jugar)`,
  `/:slug/trivia/:id(/jugar)`, `/:slug/tragamonedas/:id(/jugar)`, `/:slug/survey/:id`,
  `/:slug/raffle/:id`, `/:slug/landing` — todas responden su página de
  `public/html/pages/`.
- Multer de memoria (5 MB, whitelist MIME) para import/export, protección de recorrido de
  rutas (`preventPathTraversal`) delante del montaje ÚNICO de `/uploads` (+ `/uploads/photos`
  con su prefijo propio), registro ÚNICO de `/` y SPA catch-all al final.
- La optimización de imágenes (`optimizeUploadedImage`) vive en `album.routes.js`
  (máximo 1920 px, sin metadatos, y SIEMPRE después de comprobar el permiso,
  `authorizeAlbumUpload`, A31); el helper homónimo de `routes/index.js` delega.

**Rutas jubiladas**: el conmutador de base de datos por evento. `POST
/api/events/:id/database` y `DELETE /api/events/:id/database` responden **410** desde la
v12.44.856 (decisión del dueño sobre A5: creaban/borraban la base de un evento en marcha y
destruían el acceso a sus datos; el botón «🗑 Borrar DB» del panel se retiró). `GET
/api/events/:id/database` (consulta de estado) sigue existiendo. También está jubilado el
flujo de auto-despliegue por webhook de Portainer: sin `DEPLOY_WEBHOOK_SECRET`,
`/api/deploy/webhook` responde **503 «desactivado en este servidor»** (v12.44.859).

### 6.2 Módulos → archivo de rutas → qué hacen

| Prefijo(s) | Archivo (`src/routes/`) | Qué hace (alto nivel) |
|---|---|---|
| `/api` (login, signup, password-reset, 2FA, sesión) | `auth.routes.js` | Acceso, registro con desafío, bloqueo por cuenta, 2FA TOTP |
| `/api/setup` | `setup.routes.js` | Wizard de primer arranque (admin inicial + 2FA opcional) |
| `/api` (app-version, health, health/full, health/redis) | `version.routes.js` | Salud y versión (§9) |
| `/api` (public-register, unsubscribe, captcha, kiosco/portal público) | `public.routes.js` | Registro público validado (pago exigido en servidor), baja por enlace con confirmación POST, captcha, endpoints de kiosco y portal con su credencial |
| `/api/users`, `/api/groups`, `/api/clients` | `users.routes.js`, `groups.routes.js`, `clients.routes.js` | Cuentas, empresas y clientes (aprobación de accesos incluida) |
| `/api/events` | `events.routes.js` | CRUD de eventos, clonado completo, borrado transaccional, token de kiosco, historial de configuración; conmutador de BD jubilado (410) |
| `/api/events` | `preregistrations.routes.js` | Pre-inscripciones con «Revisión de registros» por evento (apagado por defecto) |
| `/api/events` | `surveys.routes.js` | Encuestas, sugerencias y agenda del evento |
| `/api/events` | `f4.routes.js` | Campos personalizados del registro, sponsors y leads |
| `/api/guests` | `guests.routes.js` | Invitados (altas con QR, check-in, categorías, estados) |
| `/api/email` | `email.routes.js` | Mailing: cuentas SMTP/IMAP, plantillas, campañas (destinatarios de la base del evento) |
| `/api/settings`, `/api/security` | `settings.routes.js`, `ai-security.routes.js` | Configuración global y seguridad IA |
| `/api/sessions`, `/api/seat-layouts`, `/api/venues` | `sessions.routes.js`, `seat-layouts.routes.js`, `venues.routes.js` | Agenda de sesiones, planos de asientos, sedes |
| `/api/compliance` | `compliance.routes.js` | Ley 1581/GDPR: consentimientos, clasificación, derecho al olvido, retención |
| `/api/webhooks`, `/api/push` | `webhooks.routes.js`, `push.routes.js` | Webhooks salientes con firma HMAC y Web Push (VAPID) |
| `/api` (payments) + `/api/events/:id/checkout*` | `payments.routes.js` | Stripe: checkout con aforo, cupones, webhooks con body crudo |
| `/api/sms` | `sms.routes.js` | Twilio (credenciales cifradas en settings) |
| `/api` (budget, speakers, proposals, automation) | `budget.routes.js`, `speakers.routes.js`, `proposals.routes.js`, `automation.routes.js` | Presupuesto, ponentes, propuestas y reglas por evento |
| `/api/tenants`, `/api/chatbot`, `/api/api-keys`, `/api/deploy`, `/api` (changes) | `tenants.routes.js`, `chatbot.routes.js`, `apikeys.routes.js`, `deploy.routes.js`, `changes.routes.js` | Multi-tenant, chatbot, API keys con límites, webhook de despliegue (503 sin secreto), historial de cambios undo/redo |
| `/api/ecommerce`, `/api` (crm) | `ecommerce.routes.js`, `crm.routes.js` | Integraciones de comercio y CRM |
| `/api/plugins`, `/api` (ecosystem, intelligence, automation-v2) | `plugins.routes.js`, `ecosystem.routes.js`, `intelligence.routes.js`, `automation-v2.routes.js` | Plugins (motor en `src/engine/plugin-engine.js`), marketplace/pricing, etiquetado/predicción, reglas de negocio v2 (ver §13: ecosystem y automation-v2 sin llamador en el frontal) |
| `/api/google` | `google.routes.js` | Integración Google Sheets (worker de sincronización) |
| `/api/raffles` | `raffles.routes.js` | Sorteos (enlace de edición con clave) |
| `/api/quizzes` | `quizzes.routes.js` | Quiz en vivo estilo Kahoot (PIN, salas `quiz:<id>`) |
| `/api/fortunas`, `/api/raspas`, `/api/trivias`, `/api/slots` | `fortunas.routes.js`, `raspas.routes.js`, `trivias.routes.js`, `slots.routes.js` | Promociones con premios (enlace de juego vs. edición con clave, C3) |
| `/api/polls`, `/api/leaderboard`, `/api/certificates` | `polls.routes.js`, `leaderboard.routes.js`, `certificates.routes.js` | Votaciones en vivo (con credencial de pantalla), ranking e insignias, certificados |
| `/api/networking`, `/api/album`, `/api/landing`, `/api/brand` | `networking.routes.js`, `album.routes.js`, `landing.routes.js`, `brand.routes.js` | Networking del portal (conexiones en la base del evento), álbum de fotos con moderación y cuota, landing, marca del registro público |
| `/api` (stats) | `stats.routes.js` | Analítica del panel (exige acceso al evento) |
| `/api/import`, `/api/export` | `import.routes.js` | Importación/exportación de invitados (CSV neutralizado, filtrado por empresa) |

Referencia endpoint a endpoint: `docs/API_REFERENCE.md` (actualizada por otro paquete).

---

## 7. Cifrado

`src/security/encryption.js`, AES-256-GCM (IV de 96 bits, clave derivada por SHA-256 de
la variable de entorno):

| Uso | Prefijo en el dato | Clave | Dónde se aplica |
|---|---|---|---|
| Campos en base | `$aes-gcm$` | `ENCRYPTION_KEY` | Contraseñas SMTP/IMAP de `email_accounts`, credenciales Twilio en `settings` (`sms_auth_token`, `sms_account_sid`, migradas al arrancar) |
| Respaldos | `$bkenc1$` | `BACKUP_ENCRYPTION_KEY` (si no hay, `ENCRYPTION_KEY`) | Todo archivo `.enc` del juego de respaldo (gzip + AES-256-GCM con tag de autenticidad) |
| Tokens de portal | firma HMAC-SHA256 truncada | `PORTAL_TOKEN_SECRET` (o `JWT_SECRET`) | `src/security/portal-token.js` |

Sin `ENCRYPTION_KEY` las credenciales se guardan/leen SIN CIFRAR con un aviso ruidoso una
vez por proceso y una entrada en `audit_logs` (`ENCRYPTION_KEY_MISSING`). El estado se
consulta en `/api/health/full` (bloque `encryption`). Sin la clave de respaldos, ningún
respaldo sirve — hay que resguardarla fuera del servidor (guía de respaldos).

---

## 8. Variables de entorno

Obligatorias (sin ellas la app no arranca o queda degradada): `JWT_SECRET`,
`ENCRYPTION_KEY` (su ausencia no tumba el proceso pero deja credenciales y respaldos sin
cifrar), `DATA_PATH` (en la plantilla del contenedor), `APP_URL` y `ALLOWED_ORIGINS` en
producción.

### Definidas en `.env.example`

| Variable | Defecto | Para qué (fuente verificada) |
|---|---|---|
| `PORT` | `3000` | Puerto DENTRO del contenedor (fijo en la plantilla) — `server.js`, entrypoint |
| `HOST_PORT` | `13000` | Puerto del HOST (solo 127.0.0.1) — `docker-compose.yml` |
| `NODE_ENV` | `production` en la plantilla | Modo de ejecución |
| `JWT_SECRET` | — | Firma de tokens (`src/security/jwt.js`; débil → aborta en producción) |
| `ENCRYPTION_KEY` | — | Cifrado de campos en base y respaldo alternativo (`encryption.js`) |
| `APP_URL` | `http://localhost:3000` | URL pública (pie legal de correo, etc.) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | — | Admin inicial automatizado (si faltan, wizard web) |
| `ALLOWED_ORIGINS` | — | Whitelist CORS/CSRF (`server.js`, `csrf.js`) |
| `DATA_PATH` | `./data` | Raíz de datos (`database.js`, `database-manager.js`, `backup.js`…) |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` | — | Redis OPCIONAL: sin `REDIS_HOST` se usa NodeCache en memoria (A24 — ya no prueba localhost «por si acaso») |
| `JWT_EXPIRES_IN` | `24h` | Caducidad del token (`jwt.js`) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | — | Pagos (`payments.routes.js`) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | — | Web Push (`push.routes.js`) |
| `DEPLOY_WEBHOOK_SECRET` | — | Sin ella el webhook de despliegue queda DESACTIVADO (503) |
| `PORTAINER_WEBHOOK_URL` | — | Legado del flujo Portainer (leída por `deploy.routes.js`) |
| `BACKUP_KEEP_DAYS` / `BACKUP_MAX_SETS` / `BACKUP_MAX_BYTES` / `BACKUP_MIN_SETS` / `BACKUP_KEEP_PREDEPLOY` / `BACKUP_PREDEPLOY_KEEP_DAYS` | 7 / 60 / 5368709120 / 3 / 10 / 30 | Retención de respaldos (`backup.js`) |
| `BACKUP_VERIFY_HOURS` / `BACKUP_VERIFY_FIRST_MINUTES` | 24 / 15 | Verificación periódica (`backup.js`) |
| `APP_TIMEZONE` | America/Bogota | Zona horaria de la aplicación: la hora de reloj en que el servidor interpreta las fechas de los eventos (sin zona en la base, p. ej. `2026-09-11T18:00`) al armar `.ics`, Google Calendar, PDF, certificados y chat (`src/utils/fecha.js`, A39–A41) |

### Leídas por el código (no están en `.env.example`)

| Variable | Para qué (fuente) |
|---|---|
| `AUTO_PORT`, `DOCKER_CONTAINER` | Política única de puerto (`server.js`, `docker-entrypoint.sh`, M4) |
| `CORS_TRUST_LAN` | Aceptación de orígenes LAN fuera de producción (`server.js`) |
| `TRUSTED_PROXY_CIDRS`, `TRUST_PROXY_REFRESH` | Confianza en proxys (`src/middleware/trust-proxy.js`, A34) |
| `RATE_LIMIT_GENERAL_MAX`, `RATE_LIMIT_PUBLIC_MAX`, `OTP_RATE_MAX` | Topes re-dimensionados (`rate-limiter.js`, A34) |
| `LOGIN_RATE_MAX`, `LOGIN_RATE_WINDOW_MS`, `SIGNUP_STATUS_RATE_MAX`, `SIGNUP_STATUS_RATE_WINDOW_MS` | Topes de acceso y estado de registro (`rate-limiter.js`, B5) |
| `API_RATE_LIMIT_MAX`, `API_RATE_LIMIT_WINDOW_MS` | Techo anti-abuso de `/api/v1` (`rate-limiter.js`, M11) |
| `RATE_LIMIT_EXEMPT_CIDRS` | Exención de limitadores por CIDR del socket (vacía = nadie) |
| `JWT_SECRET_MIN_LENGTH`, `ALLOW_WEAK_JWT_SECRET` | Política de secreto fuerte (`jwt.js`) |
| `HEALTH_TOKEN` | Vía alternativa para ver el detalle de `/api/health/full` (`version.routes.js`) |
| `KIOSK_TOKEN_MODE` | `strict` bloquea kioscos de eventos sin clave (`public.routes.js`, `screen-access.js`) |
| `PORTAL_TOKEN_SECRET` | Firma de tokens del portal (`portal-token.js`) |
| `PLANNER_3D_ORIGIN` | Autoriza el origen del iframe del editor 3D en `frame-src` (`server.js`) |
| `ERASURE_EXTRA_GUEST_COLUMNS` | Columnas extra a anonimizar en el derecho al olvido (`compliance.routes.js`) |
| `GOOGLE_OAUTH_STATE_SECRET` | Estado OAuth de Google (`google.routes.js`) |
| `MAIL_TEST_ALLOWED_HOSTS` | Destinos permitidos para correo de prueba (`email.routes.js`) |
| `PAYMENT_RETURN_ORIGINS`, `PAYMENTS_PENDING_DEDUP_MINUTES` | Retorno de pago y deduplicación (`payments.routes.js`) |
| `WEBHOOK_RESPONSE_LOG_MAX_BYTES`, `DEPLOY_SCRIPT_PATH` | Bitácora de respuestas de webhooks y ruta del script de despliegue (`src/utils/webhooks.js`, `deploy.routes.js`) |
| `SIGNUP_RATE_MAX`, `SIGNUP_RATE_WINDOW_MS` | Tope de alta de cuentas (defecto 10/hora; `auth.routes.js`) |
| `AUTH_LOCKOUT_MAX_ATTEMPTS`, `AUTH_LOCKOUT_WINDOW_MS`, `AUTH_LOCKOUT_DURATION_MS` | Bloqueo por cuenta: 8 fallos / 15 min de ventana y duración (defectos; `auth.routes.js`) |

### Matiz señalado: `BACKUP_DIR`

`BACKUP_DIR` **no es** la variable de la carpeta de respaldos: esa carpeta es siempre
`<DATA_PATH>/system/backups` (`src/utils/backup.js`) y el propio `.env.example` lo aclara
(«no existe la variable BACKUP_DIR»). Aun así, el código SÍ lee `process.env.BACKUP_DIR`
en UN sitio: el respaldo LEGADO de webhooks (`src/utils/webhooks.js`, defecto `./backups`),
un mecanismo aparte de la app. No se borró nada: queda anotado aquí para que nadie confunda
ambos.

---

## 9. Salud y operación

| Endpoint | Acceso | Qué devuelve (verificado en `version.routes.js`) |
|---|---|---|
| `GET /api/health` | público | `{ status: 'ok', timestamp }` — lo usa el healthcheck del contenedor |
| `GET /api/app-version` | público | `{ version }` (leído de `package.json`) |
| `GET /api/health/full` | detalle SOLO con sesión ADMIN (Bearer verificado y rol ADMIN leído de la tabla `users`) o cabecera `x-health-token` igual a `HEALTH_TOKEN` (comparación en tiempo constante) | Sin credenciales: solo `{ status, timestamp }` con 200/503. Con credenciales: `status`, `timestamp`, `uptime`, `version`, `responseTimeMs`, `database` (sqlite, nº eventos), `cache` (motor y claves), `disk` (ruta y espacio de `DATA_PATH`), `memory` (RSS/heap), y `encryption` con `data_at_rest`, `backup_encrypted`, `last_backup` y `backup_verification` (resultado de la última verificación de restauración, v12.44.862 — un fallo aquí deja el bloque en «warning» sin degradar la salud global) |
| `GET /api/health/redis` | igual protección para el detalle | Estado de la caché (`connected`/`fallback` y motor) |

El detalle completo quedó cerrado al público en la Fase 0 (C2c: antes entregaba versión,
rutas de datos, disco, memoria y estado de cifrado sin sesión).

**Despliegue** (`scripts/qa/deploy.sh <anterior> <nueva>`; ciclo completo y reglas en
`scripts/qa/README.md`): paso 0 compuerta local (sintaxis de cada archivo tocado y carga
de todos los routers sobre una carpeta de datos temporal — no se publica nada roto);
1) respaldo del código actual en el servidor; 2) respaldo de las bases (dentro del
contenedor); 3) copia SOLO de los archivos que cambiaron entre los dos tags (nunca
`docker-compose.yml`; los retirados del repo se respaldan y se quitan del servidor);
4) comparación de huella md5 de cada archivo; 5) reinicio del contenedor y espera a que
esté sano y sirva la versión nueva. Si cambian dependencias o el `Dockerfile`:
`deploy.sh … --sin-reiniciar` + `scripts/qa/rebuild-image.sh` (guarda la imagen actual
ANTES de construir). La validación posterior en producción usa los guiones
`scripts/qa/validate-*.js` y la limpieza deja producción como estaba.

---

## 10. Frontend

- **Pantalla de acceso**: `index.html` (raíz del proyecto). **Panel SPA**:
  `public/html/app-shell.html` (se pide por `/app-shell.html`).
- **Páginas públicas** en `public/html/pages/` (20): `registro.html`, `kiosk.html`,
  `portal.html`, `ticket.html`, `survey.html`, `wheel.html`, `quiz.html`,
  `fortuna.html`/`fortuna-play.html`, `raspa.html`/`raspa-play.html`,
  `trivia.html`/`trivia-play.html`, `slot.html`/`slot-play.html`, `landing.html`,
  `calendar.html` y las legales `legal-terminos|privacidad|cookies.html`. Se sirven por
  `/html/pages/<página>` y por los alias `/:slug/<tipo>` de `src/routes/index.js`.
  Ojo para quien documenta enlaces: el kiosco real es
  `/html/pages/kiosk.html?eid=<id>&kt=<clave>` (A25).
- **Lógica principal**: módulo ES `public/js/app.js` (~22.600 líneas). **Casi todo desde
  `async function initApp()` (línea ~20053) hacia abajo vive DENTRO de esa función**: lo
  de primer nivel va antes de ella y empieza en columna 0 — regla aprendida en la Fase 4
  (A36) tras varias inserciones anidadas por error. La delegación de eventos es
  centralizada (`public/js/modules/`, `data-act`/`data-call`; un clic = una ejecución,
  corregido en Fase 4) y los nombres de usuario se pintan como TEXTO (`safe-html.js`).
- **Módulos ES** en `public/js/modules/` (tema, push, componentes, vistas, servicios,
  `check-qr.js` — generador de QR propio sobre `qrcode-generator` —, `csv-safe.js`…).
  Los `?v=X.Y.Z` de todos los módulos los cubre `scripts/bump-version.js`.
- **Librerías auto-alojadas** en `public/vendor/` (fase 3, A27): `sweetalert2`, `jspdf`,
  `jspdf-autotable`, `qrcode-generator`, `qrcodejs`, `html5-qrcode`, `leaflet`, `quill`,
  `html2canvas`, `exceljs`, más las fuentes en `public/vendor/fonts/` (Inter, Plus Jakarta
  Sans, Manrope, Material Symbols — fase 4). Cada copia lleva su licencia y su huella
  cotejada con el registro de npm; `.gitattributes` las guarda byte a byte. La CSP solo
  admite el propio servidor (§4.1.1): ninguna página carga de fuera.
- **PWA**: `public/js/sw.js` servido en `/sw.js` (con `Cache-Control: no-cache`),
  `manifest.json` e iconos en la whitelist raíz.
- Estructura de vistas y pantallas: ver `docs/ESTRUCTURA_UI_CHECK_PRO.md`.

---

## 11. Pruebas y validación

- **Suite autosuficiente** (`npm test`): Jest 30 con `tests/setup-env.js` (fija
  `JWT_SECRET` y `ENCRYPTION_KEY` de PRUEBA y, si nadie fijó `DATA_PATH`, una carpeta
  temporal por repositorio) y `tests/teardown-env.js` (la borra al terminar). Lanzada a
  secas NO toca `data/` del repositorio y no necesita `.env` de desarrollador (A33). Para
  varias suites a la vez, una `DATA_PATH` distinta por suite. Excluye `tests/e2e.test.js`
  y `tests/load.test.js` del comando normal.
- **Guiones** en `scripts/qa/`: validación por API (`validate-api.js` y por fase
  `validate-api-fase{1,2,4}.js`), con navegador real Playwright (`validate-browser.js`,
  `validate-browser-fase{1,2,3,4}.js`, `validate-browser-quiz.js`), de proxys
  (`validate-proxy.js`) y de respaldos (`validate-respaldos.js`, solo lecturas). Ayudas
  dentro del contenedor (`mint-token.js`, `qa-user.js`, `qa-backup.js` con `RESTORE=1`…).
  Instancia local con `local-up.sh`; semilla con `local-seed.js`.
- **Ensayo en contenedor** antes de publicar: copia limpia del código + la
  `docker-compose.yml` del repo + `.env` de prueba con claves generadas al vuelo y
  `HOST_PORT` libre; se siembra dentro del contenedor y se validan salud, versión y que
  el puerto solo sale en 127.0.0.1. Receta completa y reglas aprendidas (por qué una
  suite verde puede deberse a la historia de la base local, cómo se prueba una página,
  etc.): `scripts/qa/README.md`.
- Cierre de cada fase del ciclo de publicación (compuerta → versión → pruebas →
  publicación → despliegue → validación en vivo → limpieza): §9 y
  `scripts/qa/README.md`.

---

## 12. Decisiones de diseño pendientes del dueño

Copiadas del acta `docs/AUDITORIA-2026-12-28.md` (pendientes que las fases 3–4 dejan
anotadas):

1. **M19** — la plantilla de correo al crear un evento está inerte (el selector no existe
   en ningún HTML): retirar o reconectar.
2. **Billete digital** codifica identificadores sin secreto (`{"g":<id>,"e":<id>}`):
   decisión de diseño pendiente (el kiosco ya exige la clave del kiosco para actuar).
3. **El script que Cloudflare inyecta en producción** (detección + contador) y la CSP lo
   bloquea: autorizar ese origen es configuración del Cloudflare del dueño.
4. **`guest.sessions`** en el perfil público del portal se sigue leyendo de la base
   general (sale vacío en eventos con base propia) → Fase 6 o siguiente barrido.
5. **`/legal/*`** sin conectar al panel (páginas servidas, sin gestor).
6. **`googleapis`** ocupa ~241 MB de las dependencias (trae todas sus API): pasar a
   clientes por servicio, mejora futura.
7. **B5** — ~170 avisos de estilo (esperas en bucles sobre todo en pruebas): limpieza
   continua, no bloquea.
8. Operación (del acta §3.10): plantillas legales con abogado; cuenta
   `e2e-prod@test.local` como ADMIN pendiente de baja en producción; `KIOSK_TOKEN_MODE`
   de producción (dos eventos reales sin clave de kiosco, avisado al dueño); fail2ban del
   proxy (archivos `custom/` de nginx-proxy-manager), fuera del alcance de esta auditoría.

---

## 13. Limitaciones conocidas

Lo que esta documentación NO puede afirmar, con la razón:

- **Stripe, Google y 2FA reales NO verificados con servicios reales**: todas las pruebas
  de las fases 0–5 usaron simuladores (acta, evidencias por fase). La integración Stripe
  se probó con webhook de firma real pero pagos simulados.
- **La cámara fingida del ensayo es intermitente**: uno de cada dos o tres intentos de
  lectura del kiosco falla un paso y pasa al repetir; **la lectura real del kiosco no está
  verificada con una cámara física** (las validaciones usan la cámara falsa de Playwright
  con vídeo fabricado por ffmpeg).
- **`/api/ecosystem` y `/api/automation-v2` sin llamador**: los routers están montados y
  responden (`/api/plugins`, `/api/marketplace/*`, `/api/pricing/*`; `/api/rules`,
  `/api/workflows`), pero ni `public/js` ni `src` los consumen (barrido del 2026-12-30:
  cero referencias). Están accesibles por API con rol ADMIN; el panel no tiene pantalla
  para ellos.
- **SDK (`sdk/`) y Swagger** desactualizados respecto a la API (I12 de la auditoría
  anterior; en producción `/api-docs` responde 404 a propósito).
- **El editor 3D de recintos** vive en OTRO proyecto (`check-3d-planner`); solo se le
  autoriza el iframe vía `PLANNER_3D_ORIGIN`.
- **Eventos históricos** con `has_own_db = 0` siguen leyendo la maestra; todo evento nuevo
  nace con base propia obligatoria (§2.2).
- Los contadores de los limitadores viven en el proceso: un `docker restart` los vacía.

---

## Historia

> Contenido del documento anterior, conservado tal cual (regla de no reescribir historia).
> Origen: cabecera «v12.44.520», pie «Sistema Check Pro v12.44.814», última actualización
> 2026-09-06. Está SUPERADO en estos puntos, que este documento cubre con la versión
> vigente: la opción de base propia por evento es hoy obligatoria (§2.2, M16); la CSP ya
> no mantiene `'unsafe-inline'` en `scriptSrcAttr` ni `styleSrc` (se eliminaron en
> v12.44.810/811 y hoy todo va en `'self'`, §4.1.1); las plantillas de despliegue múltiples
> se redujeron a `docker-compose.yml`; y los «endpoints de gestión de BD»
> (`POST`/`DELETE /api/events/:id/database`) están jubilados con 410 (§6.1). El resto del
> texto describe el estado de septiembre de 2026.

# Arquitectura del Sistema Check Pro v12.44.520

## Resumen del Proyecto

Sistema de gestión de invitados con soporte para múltiples bases de datos por evento. Cada evento puede tener su propia base de datos independiente para aislar sus datos.

---

## JERARQUÍA DE LA BASE DE DATOS

### Estructura de Archivos de Datos

```
data/
└── system/database.db        ← BASE DE DATOS MAESTRA (usuarios, eventos, configuración global) — v12.44.804 corrige drift
│   ├── users                 → Usuarios del sistema
│   ├── groups                → Empresas/Grupos
│   ├── events                → Eventos (contiene campo has_own_db)
│   ├── user_events           → Relación usuarios-eventos
│   ├── settings              → Configuración global
│   ├── smtp_config           → Configuración de correo
│   ├── email_templates       → Plantillas de email
│   ├── audit_logs            → Logs de auditoría
│   └── guests*               → Tabla de compatibilidad (solo si evento NO tiene BD propia)
│
└── events/                   ← DIRECTORIO DE EVENTOS CON BD PROPIA
    ├── {event_id_1}.db      → BD independiente del evento 1
    │   ├── guests            → Invitados del evento 1
    │   ├── event_wheels      → Ruletas del evento 1
    │   ├── wheel_participants
    │   ├── wheel_spins
    │   ├── wheel_leads
    │   ├── surveys           → Encuestas del evento 1
    │   ├── survey_responses
    │   ├── event_agenda      → Agenda del evento 1
    │   └── guest_suggestions → Sugerencias del evento 1
    │
    ├── {event_id_2}.db      → BD independiente del evento 2
    └── {event_id_n}.db      → BD independiente del evento N
```

### Flujo de Datos

```
┌─────────────────────────────────────────────────────────────────┐
│                     BASE DE DATOS MAESTRA                       │
│                     (system/database.db)                              │
├─────────────────────────────────────────────────────────────────┤
│  users    │  groups  │  events (has_own_db)  │  settings      │
└───────────┴──────────┴───────────────────────┴────────────────┘
        │           │              │
        │           │              └─→ has_own_db = 0 ──→ USA BD MAESTRA
        │           │              └─→ has_own_db = 1 ──→ USA {event_id}.db
        │           │
        │           └─→ users + events ──→ ADMIN / PRODUCTOR
        │
        └─→ AUTHENTICATION (login/logout)
```

---

## ESTRUCTURA DE ARCHIVOS DEL PROYECTO

```
C:\Users\carlo\OneDrive\Documentos\APP\Registro\
├── package.json                    ← Versión actual: 12.31.86 (doc historico — version real del proyecto: 12.44.520)
├── server.js                       ← Servidor principal
├── database.js                     ← Configuración de BD + funciones
│
├── src/
│   ├── utils/
│   │   ├── database-manager.js     ← NUEVO: Gestor de BD por evento
│   │   ├── cache.js
│   │   ├── helpers.js
│   │   ├── emailQueue.js
│   │   ├── webhooks.js
│   │   └── logger.js
│   │
│   ├── routes/
│   │   ├── events.routes.js        ← MODIFICADO: Gestión de BD por evento
│   │   ├── guests.routes.js        ← MODIFICADO: Usa BD del evento
│   │   ├── public.routes.js        ← MODIFICADO: Registro usa BD del evento
│   │   ├── surveys.routes.js       ← MODIFICADO: Encuestas usan BD del evento
│   │   ├── auth.routes.js
│   │   ├── users.routes.js
│   │   ├── groups.routes.js
│   │   ├── email.routes.js
│   │   ├── push.routes.js
│   │   └── ...
│   │
│   ├── middleware/
│   │   ├── auth.js
│   │   └── csrf.js
│   │
│   ├── security/
│   │   ├── validation.js
│   │   ├── audit.js
│   │   ├── captcha.js
│   │   └── jwt.js
│   │
│   └── frontend/
│       ├── api.js
│       └── utils.js
│
├── public/
│   ├── js/
│   │   └── app.js                  ← MODIFICADO: Eliminado código duplicado
│   │
│   ├── html/
│   │   ├── app-shell.html          ← Interfaz principal
│   │   └── pages/
│   │       ├── login.html          ← Versión: 12.31.86 (doc historico — version real actual: 12.44.520)
│   │       ├── registro.html       ← Versión: 12.31.86 (doc historico — version real actual: 12.44.520)
│   │       ├── survey.html         ← Versión: 12.31.86 (doc historico — version real actual: 12.44.520)
│   │       ├── ticket.html         ← Versión: 12.31.86 (doc historico — version real actual: 12.44.520)
│   │       └── wheel.html          ← Versión: 12.31.86 (doc historico — version real actual: 12.44.520)
│   │
│   └── css/
│       ├── styles.css
│       └── modern.css
│
└── data/
    ├── system/database.db             ← BD Maestra
    └── events/                    ← Directorio de BDs de eventos
        └── (archivos .db por evento)
```

---

## FLJO DE TRABAJO DEL SISTEMA

### 1. Creación de Evento

```
Frontend → POST /api/events {has_own_db: true}
              ↓
events.routes.js → Crea registro en BD maestra
                      ↓
              → Llama createEventDatabase(eventId)
                      ↓
database-manager.js → Crea data/events/{eventId}.db
                         ↓
                    Crea todas las tablas del evento
```

### 2. Registro Público de Invitado

```
Usuario → POST /api/public/register
              ↓
public.routes.js → Busca evento en BD maestra
                      ↓
              → Verifica has_own_db + existe BD del evento
                      ↓
              → SI tiene BD propia → usa {eventId}.db
              → NO tiene BD propia → usa system/database.db
                      ↓
              → Inserta invitado en la BD correspondiente
```

### 3. Consulta de Invitados (Admin)

```
Admin → GET /api/guests/{eventId}
            ↓
guests.routes.js → Llama getEventDb(eventId)
                      ↓
              → Determina qué BD usar
                      ↓
              → Consulta en la BD correcta
```

---

## TABLAS POR BASE DE DATOS

### BD Maestra (system/database.db)

| Tabla | Función |
|-------|---------|
| `users` | Usuarios del sistema (admin, productores) |
| `groups` | Empresas/Organizaciones |
| `events` | Metadatos de eventos + `has_own_db` |
| `user_events` | Relación usuarios-eventos |
| `settings` | Configuración global |
| `smtp_config` | Configuración de correo |
| `email_templates` | Plantillas de email globales |
| `password_resets` | Recuperación de contraseñas |
| `audit_logs` | Logs de auditoría |
| `webhooks` | Configuración de webhooks |

### BD de Evento (events/{eventId}.db)

| Tabla | Función |
|-------|---------|
| `guests` | Invitados registrados en el evento |
| `pre_registrations` | Pre-registros del evento |
| `event_wheels` | Ruletas del evento |
| `wheel_participants` | Participantes de ruletas |
| `wheel_spins` | Historial de giros |
| `wheel_leads` | Leads captados |
| `surveys` | Encuestas del evento |
| `survey_responses` | Respuestas de encuestas |
| `event_agenda` | Agenda del evento |
| `guest_suggestions` | Sugerencias de invitados |

---

## RESUMEN VISUAL

```
┌──────────────────────────────────────────────────────────────────┐
│                        CHECK APP v12.44.520                     │
├──────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ┌─────────────┐      ┌─────────────────────────────────────┐  │
│  │  USUARIOS   │      │           EVENTOS                   │  │
│  │  (ADMIN)    │      │                                     │  │
│  └─────────────┘      │  ┌─────────────┐  ┌──────────────┐  │  │
│  │             │      │  │  Evento A   │  │  Evento B    │  │  │
│  └─────────────┘      │  │ (BD propia) │  │ (BD propia)  │  │  │
│         │             │  └─────────────┘  └──────────────┘  │  │
│         ▼             │        │                │           │  │
│  ┌─────────────┐      │        ▼                ▼           │  │
│  │   EVENTOS   │      │  ┌──────────┐    ┌──────────┐      │  │
│  │ (maestra)   │      │  │event_A.db│    │event_B.db│      │  │
│  │             │      │  │ guests   │    │ guests   │      │  │
│  │ has_own_db  │──────┼─▶│ wheels   │    │ surveys  │      │  │
│  │ = 0/1       │      │  │ surveys  │    │ agenda   │      │  │
│  └─────────────┘      │  │ agenda   │    │ ...      │      │  │
│         │             │  └──────────┘    └──────────┘      │  │
│         ▼             │                                     │  │
│  ┌─────────────┐      └─────────────────────────────────────┘  │
│  │  guests     │                     │                          │
│  │ (compatib.) │◀────────────────────┘                          │
│  └─────────────┘        (si no tiene BD propia)                 │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```

---

## BENEFICIOS DEL SISTEMA

1. **Aislamiento de datos**: Cada evento tiene sus propios datos
2. **Escalabilidad**: Puedo eliminar la BD de un evento sin afectar otros
3. **Rendimiento**: Consultas más rápidas al tener BDs más pequeñas
4. **Personalización**: Cada evento puede tener su propia configuración
5. **Backwards Compatibility**: Los eventos antiguos siguen funcionando con BD maestra

---

## ENDPOINTS DE GESTIÓN

| Endpoint | Método | Descripción |
|----------|--------|-------------|
| `/api/events/:id/database` | GET | Verificar estado de BD del evento |
| `/api/events/:id/database` | POST | Crear BD independiente para evento |
| `/api/events/:id/database` | DELETE | Eliminar BD independiente del evento |

---

## HISTORIAL DE VERSIONES

| Versión | Fecha | Descripción |
|---------|-------|-------------|
| 12.31.86 | 2026-03-29 | Fase 6: Pruebas finales |
| 12.31.85 | 2026-03-29 | Fase 5: Rutas de encuestas, sugerencias y agenda |
| 12.31.84 | 2026-03-29 | Fase 4: Rutas de invitados |
| 12.31.83 | 2026-03-29 | Fase 3: Crear eventos con BD propia |
| 12.31.82 | 2026-03-29 | Fase 2: Sistema de gestión de múltiples BD |
| 12.31.81 | 2026-03-29 | Fase 1: Limpieza y código duplicado |
| 12.31.80 | 2026-03-28 | Versión base |

---

## CÓMO USAR EL SISTEMA

### 1. Crear evento con BD propia

Enviar `has_own_db: true` al crear evento:
```json
{
  "name": "Mi Evento",
  "date": "2026-04-15",
  "location": "Mi Ubicación",
  "has_own_db": true
}
```

O activar después usando el endpoint:
```bash
curl -X POST http://localhost:3000/api/events/{eventId}/database
```

### 2. Estructura de datos

- BD maestra: `data/system/database.db`
- BD de eventos: `data/events/{event_id}.db`

### 3. Verificar estado de BD del evento

```bash
curl http://localhost:3000/api/events/{eventId}/database
```

---

## ARQUITECTURA DE SEGURIDAD

### Controles de Seguridad Implementados

| Control | Componente | Estado |
|---------|-----------|--------|
| Autenticacion JWT | `src/security/jwt.js` | ✅ Tokens con expiracion |
| RBAC (5 roles) | `src/middleware/auth.js` | ✅ ADMIN, PRODUCTOR, STAFF, CLIENTE, LOGISTICO |
| CSRF Protection | `src/middleware/csrf.js` | ✅ Origin header + whitelist |
| CORS | `server.js:130-149` | ✅ Whitelist configurable |
| Rate Limiting | `server.js:167-206` | ✅ 4 niveles (general, auth, guests, uploads) |
| Helmet Headers | `server.js:95-129` | ✅ CSP, HSTS, X-Frame-Options, etc. |
| Validacion Zod | `src/security/validation.js` | ✅ Schemas para endpoints criticos |
| Captcha | `src/security/captcha.js` | ✅ Matematico simple |
| Webhooks HMAC | `src/utils/webhooks.js` | ✅ Firma HMAC-SHA256 |
| Path Traversal | `src/routes/index.js:70-78` | ✅ Bloqueo `..`, `%2e%2e` |
| Upload Seguro | `src/routes/index.js:33-55` | ✅ Multer + MIME whitelist |
| Audit Logging | `src/security/audit.js` | ✅ 20+ tipos de eventos |
| Logger Sanitizado | `src/utils/logger.js` | ✅ Redaccion de passwords/tokens |
| Aislamiento BD x Evento | `src/utils/database-manager.js` | ✅ BD SQLite independiente por evento |
| Backups | `src/utils/backup.js` | ✅ Cada 6h, retencion 7d |
| Error Handler | `server.js:324-355` | ✅ Sin stack traces en produccion |

### Brechas de Seguridad Identificadas

Evaluacion basada en **"Proteger los Sistemas de IA: Manual para Responsables de Seguridad"** (CrowdStrike):

| Area | Estado | Criticidad |
|------|--------|------------|
| Visibilidad y gobernanza de IA | ❌ No implementado | 🔴 Alta |
| Cumplimiento normativo (GDPR) | 🟡 Parcial (40%) | 🟡 Media |
| Gobernanza de datos (clasificacion, DLP) | 🟡 Parcial (50%) | 🟡 Media |
| Deteccion y respuesta para IA | 🟡 Parcial (30%) | 🔴 Alta |
| Red Teaming / Pruebas adversariales | 🟡 Parcial (25%) | 🟡 Media |

**Hallazgo critico:** El proyecto tiene settings de IA pre-creadas en BD (`ai_enabled`, `ai_openrouter_key`, `ai_model`, `ai_system_prompt`) en `database.js:339-343` pero **no hay backend, frontend ni controles de seguridad que las respalden**. Si se activan, representan un riesgo sin los controles adecuados.

Ver analisis completo en `docs/SECURITY_IA.md`.

---

*Documento actualizado por última vez: 2026-09-06*
*Sistema Check Pro v12.44.814*

---

## Decisiones de Arquitectura (2026-09-05, v12.44.806)

### Logger único
- **`src/utils/logger.js`** es el logger estándar de toda la aplicación (33 módulos lo usan).
- **`src/middleware/logger.js`** NO es un duplicado: es el request-logger HTTP de Express (se usa solo en `server.js`). Decisión: mantener ambos con roles distintos.
- Los `console.log` de `database.js`/`plugin-engine` (boot/migraciones/seed) se conservan deliberadamente: corren antes de inicializar el logger y dan visibilidad directa en `docker logs`.

### Cache
- **`utils/cache.js` (NodeCache)** es el cache en memoria por defecto (`server.js` lo inicializa y lo expone como `global.cache`).
- **`utils/redis-cache.js`** es opcional: si no hay Redis (p.ej. VPS sin Redis), la app arranca con fallback a NodeCache. Decisión: mantener el patrón opcional; no forzar Redis como dependencia dura.

### Content-Security-Policy (restricción estructural)
- `script-src` ya NO permite `'unsafe-inline'` (v12.44.804): los scripts estáticos viven en archivos.
- `scriptSrcAttr` y `styleSrc` mantienen `'unsafe-inline'` **por diseño temporal**: `app.js` (monolito de 20k líneas) y las páginas generan atributos `onclick`/`style` dinámicamente en strings HTML inyectadas por `innerHTML`. Eliminar esa directiva exige modularizar esos renders — está ligado al plan de modularización de `app.js` (Fase 6 de ACTION_PLAN), no es un cambio aislado.

### Wizard de primer arranque + 2FA (v12.44.806)
- `POST /api/setup/admin` devuelve un **token de sesión de un solo uso funcional**: solo responde cuando la tabla `users` está vacía (transacción atómica), por lo que el token solo puede emitirse en el único arranque legítimo.
- El wizard ofrece un **paso 4 opcional** de 2FA TOTP con ese token (endpoints `/api/me/2fa/*` existentes). Verificado E2E con navegador real y test de regresión en `tests/setup.test.js`.

---

*Documento vigente: `docs/ARQUITECTURA_SISTEMA.md` — Check Pro v12.44.863 (2026-12-30).
Verificado contra el código con la suite verde de la Fase 4 (1172 pruebas) y la
validación en vivo de las fases 0–5.*
