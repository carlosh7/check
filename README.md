# Check Pro | Sistema de Gestión de Eventos

Aplicación web auto-alojada para la gestión de invitados en eventos: registro público,
check-in con QR y kiosco, mailing, pagos, encuestas y juegos, con panel de
administración y datos de cada evento en su propia base SQLite.

- **Backend:** Node.js 22 + Express 5 + better-sqlite3 (SQLite)
- **Tiempo real:** Socket.IO 4
- **Frontend:** HTML/CSS/JavaScript vanilla (sin frameworks de build)
- **Despliegue:** Docker Compose (una sola receta), contenedor sin root

## Estado actual (2026-12-30)

- **Versión:** v12.44.864 (cierre de la auditoría integral: documentación, el arreglo de las fechas de los
  eventos —A39–A41— y el de las importaciones entre módulos —A42—; el número
  vigente siempre en [`package.json`](package.json)).
- **Auditoría integral 2026-12-28, CERRADA:** siete fases arregladas y validadas en producción
  (v12.44.854 → v12.44.864): dinero y privacidad, integridad de datos, correo y cuentas,
  dependencias e imagen, esquema/bitácora/frontal, respaldos, y documentación con **A39–A42** (la
  fecha de un evento sin hora se pintaba un día antes en Colombia; el servidor entendía las fechas en
  hora UTC; Google Calendar con hora de México; y las importaciones entre módulos sin versión, que
  costaron 18 minutos de panel caído). Acta, estado por fase y evidencia:
  [`docs/AUDITORIA-2026-12-28.md`](docs/AUDITORIA-2026-12-28.md).
- **Decisiones pendientes del dueño** (no bloquean el uso): la plantilla de correo al crear
  un evento está inerte (M19: retirarla o reconectarla); el billete digital lleva
  identificadores sin secreto (decisión de diseño); el script que Cloudflare inyecta en
  producción choca con la política de contenido (ajuste en su Cloudflare); `/legal/*` sin
  conectar al panel; retirar la cuenta de prueba `e2e-prod@test.local` (ADMIN) en
  producción y dar clave de kiosco a los dos eventos reales.
- **NO VERIFICADO con servicios reales:** pagos Stripe y Google con cuentas reales (probados
  con simuladores), 2FA con aplicación auténtica y la lectura del kiosco con cámara física
  (en las pruebas se usa una cámara fingida).

## Qué sabe hacer

| Módulo | Resumen |
|--------|---------|
| Eventos | Crear, configurar, clonar (hereda marca y contenido) y borrar en una sola transacción; base de datos propia por evento |
| Invitados | Importación (Excel/CSV), categorías con cupo, pipeline de estados, check-in QR/OTP, kiosco con clave por evento, billete digital y gafetes PDF |
| Pre-inscripción | Revisión de registros por evento (aprobación desde el panel, apagado por defecto) |
| Mailing | Cuentas SMTP/IMAP cifradas, plantillas, campañas masivas con pausa/reanudar, baja por enlace confirmada |
| Pagos | Stripe por evento: categorías con precio, checkout, cupones, recibos, webhooks |
| Encuestas y juegos | Encuestas, quiz en vivo (estilo Kahoot), ruleta de sorteo y 4 promociones (fortuna, raspa, tragamonedas, trivia) con enlace de edición con clave |
| Agenda y contenido | Sesiones con streaming, mapa del recinto, álbum de fotos con moderación y optimización, networking por QR |
| Panel y BI | Estadísticas por evento, dashboard BI, exportaciones CSV/Excel sin celdas-fórmula, historial de cambios con deshacer/rehacer |
| Multi-empresa | Empresas (tenants), roles (ADMIN, PRODUCTOR, ORGANIZER, LOGISTICO…), control de acceso por evento |
| Legal | Consentimientos con prueba (Ley 1581/2012), exportación/borrado de datos por invitado, páginas `/legal/*` |
| Operación | Respaldos cifrados en tres capas con verificación diaria, salud del sistema, bitácora de auditoría |

El detalle paso a paso, con capturas y casos, está en el índice de guías de usuario:
[`docs/user/00-indice.md`](docs/user/00-indice.md).

## Cómo correrlo

### Con Docker (recomendado; la misma receta sirve para local y servidor)

```bash
git clone https://github.com/carlosh7/check.git
cd check

# 1. Crear el .env (OBLIGATORIO: sin él el arranque falla) y rellenar los secretos
cp .env.example .env

# 2. Dar la carpeta de datos al usuario del contenedor (una sola vez por host)
chown -R 10001:10001 data/

# 3. Construir y arrancar
docker compose up -d --build

# 4. Comprobar salud y versión
curl http://localhost:13000/api/health
```

- El puerto se publica **solo en `127.0.0.1`** del host (default `13000`, variable
  `HOST_PORT`); para exponerlo a internet va un proxy inverso delante (en producción,
  nginx-proxy-manager).
- El contenedor corre como el usuario `10001:10001` (sin root) y la imagen final es de dos
  etapas y solo lleva dependencias de producción.
- **Primer acceso:** `http://localhost:13000`. No hay credenciales precargadas (retiradas en
  v12.44.802): la app abre el **asistente de primer arranque** para crear el administrador
  con contraseña fuerte. Alternativa sin navegador: define `ADMIN_EMAIL` y `ADMIN_PASSWORD`
  en el `.env` y el primer arranque crea ese admin.

Guía completa de instalación (variables, actualización, requisitos del host):
[`docs/INSTALL.md`](docs/INSTALL.md). Ciclo de publicación y operación:
[`WORKFLOW.md`](WORKFLOW.md).

### En local, sin Docker

Requisitos: Node.js 22 y npm.

```bash
git clone https://github.com/carlosh7/check.git
cd check
npm install          # el postinstall prepara el .env a partir de .env.example
node setup.js        # crea/completa .env, data/ y la base; ARRANCA el servidor
# o manualmente:     cp .env.example .env && editar secretos && npm start
```

`setup.js` verifica Node, crea el `.env` si falta, instala dependencias, crea `data/`,
inicializa la base y levanta el servidor; el administrador lo crea el wizard al abrir la app.

## Variables de entorno

El `.env` es **obligatorio** (se copia de [`.env.example`](.env.example), que es la lista
completa y comentada). Las esenciales:

| Variable | Para qué |
|----------|----------|
| `JWT_SECRET` | Firma de las sesiones. Generar con `openssl rand -hex 32` |
| `ENCRYPTION_KEY` | Cifrado en reposo de credenciales (SMTP/IMAP, tokens) |
| `BACKUP_ENCRYPTION_KEY` | Clave dedicada de los respaldos (cae a `ENCRYPTION_KEY` si falta) |
| `APP_URL` / `ALLOWED_ORIGINS` | URL pública y orígenes permitidos (CORS) |
| `HOST_PORT` | Puerto del host (solo `127.0.0.1`); default `13000`. `PORT` interno lo fija la plantilla en 3000 |
| `REDIS_HOST` | Opcional: caché con Redis; sin él, caché en memoria (si no se define, NO intenta ningún Redis) |
| `RATE_LIMIT_*`, `OTP_RATE_MAX` | Topes de peticiones por dirección (defaults calibrados para un recinto lleno) |
| `TRUSTED_PROXY_CIDRS`, `TRUST_PROXY_REFRESH` | De quién fiarse para la IP del visitante detrás de un proxy/red de distribución |
| `BACKUP_*` | Retención y verificación de respaldos (días, tandas, tope de espacio) |
| `APP_TIMEZONE` | Zona horaria (nombre IANA) con la que el servidor interpreta las fechas de los eventos al armar calendarios, PDF y respuestas del chat (default `America/Bogota`) |

## Pruebas

La compuerta de publicación es la suite **en serie** (así la corre el despliegue):

```bash
NODE_ENV=test npx jest --passWithNoTests --testPathIgnorePatterns='/tests/e2e.test.js\|/tests/load.test.js' --runInBand
```

Verificada el 2026-12-30 sobre la v12.44.864: **78 suites · 1.261 pruebas ✓ · 1 omitida**. Cubre, entre lo
demás: permisos y control de acceso por evento, registro y acceso (desafío, bloqueo, 2FA),
esquema de bases nuevas y antiguas, historial de cambios, exportaciones sin celdas-fórmula,
librerías auto-alojadas (`public/vendor`) y política de contenido, puerto en contenedor,
confianza en proxys (`trust-proxy`), respaldos (cifrado, retención, verificación) y
comportamiento del frontal (delegación de eventos, escapes).

`npm test` (suite en paralelo) también existe y es **autosuficiente**: fija sus valores de
prueba y usa una carpeta temporal (`tests/setup-env.js`), así que no toca la carpeta `data/`
del desarrollador aunque no haya `.env`. Las validaciones adicionales contra un entorno
levantado (navegador real y API) viven en [`scripts/qa/README.md`](scripts/qa/README.md).

## Publicación

Todo se compila y publica **en local** (GitHub Actions está congelado por orden del dueño):
compuerta → bump del último dígito (`node scripts/bump-version.js`) → ensayo con contenedor
y navegador reales → commit + tag + push → `scripts/qa/deploy.sh` (antes `--dry-run`) →
validación en producción → limpieza de datos de prueba. La receta detallada está en
[`scripts/qa/README.md`](scripts/qa/README.md) y el flujo narrado en [`WORKFLOW.md`](WORKFLOW.md).

## Seguridad, en cuatro puntos

1. **Contraseñas:** hash con bcrypt y política mínima (8 caracteres, mayúscula, minúscula
   y número); las contraseñas públicas están prohibidas permanentemente. La política se
   aplica en wizard, registro, recuperación, cambio de contraseña y alta de usuarios.
2. **Sesiones:** JWT con expiración y lista de revocación (cambiar la clave retira los
   tokens), 2FA TOTP opcional de un solo uso, bloqueo por cuenta tras fallos repetidos y
   mensajes de acceso que no delatan cuentas.
3. **Cifrado en reposo:** las credenciales guardadas (contraseñas de cuentas de correo,
   claves de SMS/Twilio, códigos de recuperación) van cifradas con `ENCRYPTION_KEY`
   (AES-256-GCM) y los respaldos con `BACKUP_ENCRYPTION_KEY`; sin clave, la app arranca
   pero avisa y guarda sin cifrar.
4. **Cabeceras y contenido:** helmet con política de contenido estricta (sin
   `unsafe-inline`), librerías de las páginas públicas auto-alojadas en `public/vendor`
   (con licencia y huella cotejada), cámara permitida solo en el kiosco y el portal, y
   exportaciones neutralizadas contra inyección de fórmulas.

## Respaldos

Tres capas, cada una para un problema distinto (guía completa:
[`docs/user/07-administracion/14-respaldos.md`](docs/user/07-administracion/14-respaldos.md)):

| Capa | Qué es | Cada cuánto |
|------|--------|-------------|
| 1 · La app | Copias cifradas en `DATOS/system/backups`, con tope de espacio y verificación automática diaria | 6 horas |
| 2 · Copia externa | El MacBook del laboratorio **trae** esos archivos por rsync (el servidor no puede tocar la copia) | 3 horas |
| 3 · Paquete del servidor | El respaldo diario del laboratorio, que incluye todo el servidor | 1 día |

Piezas técnicas de la capa 2 (usuario de solo lectura en el servidor, temporizador del
MacBook, restauración): [`scripts/backup/README.md`](scripts/backup/README.md).

## Estructura del proyecto

```
├── index.html                 # Pantalla de acceso
├── public/
│   ├── html/app-shell.html    # Aplicación principal (SPA del panel)
│   ├── html/pages/            # Páginas públicas (registro, kiosco, portal, quiz, ticket, legales…)
│   ├── js/app.js              # Lógica del panel (módulos en public/js/modules/)
│   ├── js/sw.js               # Service Worker (PWA)
│   ├── css/                   # Estilos modulares
│   └── vendor/                # Librerías auto-alojadas con su licencia
├── server.js                  # Servidor Express (API, sockets, estáticos)
├── database.js                # Esquema y operaciones de la base general
├── src/
│   ├── routes/                # Endpoints de la API (montados en src/routes/index.js)
│   ├── middleware/            # Autenticación, topes, CSRF, trust-proxy, acceso por evento…
│   ├── security/              # Auditoría, cifrado, política de contraseñas, JWT
│   ├── utils/                 # Bases por evento, respaldos, historial de cambios…
│   └── docs/                  # openapi-generated.json (mapa completo de la API)
├── scripts/
│   ├── qa/                    # Publicación y validación (deploy, ensayos, guiones)
│   ├── backup/                # Copia externa y restauración de respaldos
│   └── bump-version.js        # Bump del último dígito en todas las referencias
├── sdk/                       # Cliente de ejemplo para la API pública v1
├── tests/                     # Suite (autosuficiente: no toca data/)
├── docs/                      # Documentación (ver índice abajo)
├── docker-compose.yml         # Plantilla única de despliegue
├── Dockerfile                 # Imagen en dos etapas (solo dependencias de producción)
└── .env.example               # Plantilla de configuración (el .env real no se versiona)
```

## Documentación

Vigente (describe la versión actual):

| Documento | Qué es |
|-----------|--------|
| [`docs/INSTALL.md`](docs/INSTALL.md) | Instalación y puesta en marcha (Docker y local) |
| [`WORKFLOW.md`](WORKFLOW.md) | Flujo de publicación y operación, versión legible del ciclo |
| [`scripts/qa/README.md`](scripts/qa/README.md) | La referencia exacta del ciclo de publicación y sus guiones |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | Plan maestro y estado (tabla superior) |
| [`docs/STATUS_HISTORY.md`](docs/STATUS_HISTORY.md) | Historial fechado de sesiones |
| [`docs/AUDITORIA-2026-12-28.md`](docs/AUDITORIA-2026-12-28.md) (+ `_ANEXOS.md`) | Acta de la auditoría integral cerrada y sus hallazgos |
| [`docs/ARQUITECTURA_SISTEMA.md`](docs/ARQUITECTURA_SISTEMA.md) | Arquitectura de BD y sistema |
| [`docs/SECURITY_IA.md`](docs/SECURITY_IA.md) | Postura de seguridad frente a riesgos de IA |
| [`docs/user/00-indice.md`](docs/user/00-indice.md) | Guías de usuario por módulo |
| [`docs/API_REFERENCE.md`](docs/API_REFERENCE.md) | Cómo autenticarse y cómo se genera el mapa OpenAPI |
| [`AUDIT_REPORT.md`](AUDIT_REPORT.md) / [`ACTION_PLAN.md`](ACTION_PLAN.md) | Auditoría previa y plan priorizado (se actualizan al cerrar hallazgos) |

Histórico (NO describe la versión actual; se conserva por su valor de contexto):

- [`docs/legacy/deploys/README.md`](docs/legacy/deploys/README.md) — las plantillas de
  despliegue retiradas (`portainer-stack*.yml`, `nginx-stack.yml`) y por qué no se usan.
- Documentos de diseño de **UI Studio / React Native** — movidos a
  [`docs/legacy/ui-studio/`](docs/legacy/ui-studio/README.md). Describen un proyecto
  externo («UI Studio — Visual App Builder Universal») del que no hay ninguna línea de código
  en este repositorio: son investigación/diseño de agosto de 2026, no funcionalidad de Check
  (nota fechada 2026-12-30).
- Auditories y planes de ciclos anteriores:
  [`docs/AUDITORIA-2026-11-13-COMPLETA.md`](docs/AUDITORIA-2026-11-13-COMPLETA.md),
  [`docs/AUDITORIA-2026-11-25-REMEDIACION.md`](docs/AUDITORIA-2026-11-25-REMEDIACION.md),
  [`docs/AUDITORIA_INTERACCIONES_2026-09-07.md`](docs/AUDITORIA_INTERACCIONES_2026-09-07.md),
  [`docs/BENCHMARK_BLASTTICKETS.md`](docs/BENCHMARK_BLASTTICKETS.md),
  [`docs/COBERTURA_FE_BE.md`](docs/COBERTURA_FE_BE.md),
  [`docs/REA-APPSORTEOS.md`](docs/REA-APPSORTEOS.md),
  [`docs/REA-KAHOOT.md`](docs/REA-KAHOOT.md).

## Solución de problemas comunes

- **`Cannot find module`** al arrancar: `npm install`.
- **Puerto en uso** (local con Docker): cambia `HOST_PORT` en el `.env` y `docker compose up -d`.
- **El contenedor no pasa el healthcheck:** mira los registros (`docker logs check-app`) y
  comprueba que el `.env` existe y que la carpeta de datos es del usuario 10001
  (`chown -R 10001:10001 data/`). El detalle de salud, con sesión de administrador, está en
  `/api/health/full` (sin sesión solo responde estado y hora).
- **La app pide «configurar la aplicación» al abrir:** falta o sobra algo en el `.env`;
  compáralo con [`.env.example`](.env.example). Sin usuarios creados, el asistente de primer
  arranque guía la creación del administrador (guía:
  [`docs/user/07-administracion/12-primer-arranque.md`](docs/user/07-administracion/12-primer-arranque.md)).
- **Residuos `-wal`/`-shm` junto a las bases:** son archivos de trabajo de SQLite; la propia
  app los recoge al cerrar limpio. No borres bases por su culpa (contexto en la guía de
  respaldos).

## Licencia

Este proyecto está bajo la Licencia MIT. Consulta el archivo [LICENSE](LICENSE) para más detalles.
