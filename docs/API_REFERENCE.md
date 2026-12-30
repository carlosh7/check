# Referencia Técnica de la API

> Actualizado a v12.44.863 (2026-12-30). Este documento explica **cómo autenticarse** y
> conserva un catálogo orientativo de grupos de endpoints. La lista **completa y vigente**
> de rutas es la especificación generada: [`src/docs/openapi-generated.json`](../src/docs/openapi-generated.json)
> (cientos de endpoints; no se documentan a mano uno a uno).

## La especificación completa (fuente de verdad)

El mapa completo de la API se **genera desde los routers montados**:

```bash
node scripts/generate-openapi.js     # → src/docs/openapi-generated.json
```

- El guion recorre todos los routers reales montados en `src/routes/index.js` y emite cada
  ruta con su etiqueta (`src/docs/swagger.js` mezcla encima los endpoints documentados a
  mano, que tienen prioridad por sus esquemas y ejemplos).
- Tras cambios de rutas, el integrador regenera el JSON dentro del ciclo de publicación.
- **Swagger UI (`/api-docs`):** solo se sirve fuera de producción; en producción la
  dirección responde 404 a propósito (no expone la superficie de la API).

## Información General

- **Base URL:** `http://127.0.0.1:<HOST_PORT>/api` en tu servidor (default del host
  `13000`, solo en localhost) o tu dominio público detrás del proxy (`…/api`). El antiguo
  `https://check.app` de este documento era un marcador de posición: no existe.
- **Formato:** JSON.
- **Autenticación:** **JWT Bearer**. El header `x-user-id` fue ELIMINADO por seguridad
  (v12.44.8xx; hoy solo JWT).
- **API Keys:** header `x-api-key` para la API pública `/api/v1/*` (ver más abajo).

## Autenticación (JWT)

### `POST /api/login`
Inicia sesión. El campo de usuario es `username` (el correo o nombre con el que se creó la
cuenta). No hay credenciales precargadas en ninguna instalación desde v12.44.802.

```json
{ "username": "tu@cuenta.com", "password": "tu contraseña" }
```

→ `{ token, user: { id, username, role, display_name } }` — el `token` viaja después como
cabecera `Authorization: Bearer <token>`.

Errores de acceso endurecidos (v12.44.857): mismo mensaje con o sin cuenta existente,
bloqueo por cuenta tras 8 fallos, código 2FA de un solo uso. Con 2FA activado, el login
pide el código TOTP.

### `POST /api/signup`
Registro de usuarios. Desde v12.44.857 exige un **desafío anti-robots** de un solo uso
(`GET /api/signup/status` informa si el registro está abierto y sirve el desafío) y puede
estar **apagado** por el administrador (interruptor en Equipo). Los nuevos usuarios nacen
pendientes de aprobación (franja «Solicitudes de acceso pendientes» en Sistema → Equipo).

### Recuperación de contraseña
- `POST /api/password-reset-request` — solicita el token de recuperación
  *(hasta mayo de 2026 este documento la llamaba `/api/request-password-reset`: esa ruta no
  existe; corrección 2026-12-30)*.
- `POST /api/reset-password` — restablece con el token.

### 2FA (TOTP)
Las rutas viven bajo `/api/me/2fa` *(este documento las situaba en `/api/2fa/…`: corrección
2026-12-30)*, todas con sesión:

- `POST /api/me/2fa/setup` → `{ secret, qr_code }`
- `POST /api/me/2fa/verify`
- `POST /api/me/2fa/disable`
- `GET /api/me/2fa/status`

### `GET /api/me/export`
Exportación de los datos propios del usuario (portabilidad).

## Errores comunes (todas las rutas)

| Código | Cuándo |
|--------|--------|
| `401` | Sin token, token inválido o **revocado** (el mensaje «Token requerido» vale también para un token que ya no vale, p. ej. tras cambiar la clave) |
| `403` | Con sesión pero sin permiso sobre el recurso (rol insuficiente o sin acceso a ese evento/cliente) |
| `404` | Recurso inexistente (en rutas por id puede ser un 403 disimulado) |
| `429` | Tope de peticiones por dirección superado (topes configurables: `RATE_LIMIT_*`, `OTP_RATE_MAX`) |

## Eventos

- `GET /api/events` · `POST /api/events` · `GET|PUT|DELETE /api/events/:id`
- Asistencia: `GET|POST /api/events/:id/attendance`, `PUT|DELETE /api/events/:id/attendance/:attendanceId`
- `POST /api/events/:id/clone` — clona configuración (marca, página, gafetes, mapa,
  pre-inscripción), categorías, sesiones, agenda y encuestas; los invitados copian con QR
  nuevo y categoría remapeada (v12.44.856).
- **Conmutador de base propia RETIRADO (v12.44.856):** `POST /api/events/:id/database` y
  `DELETE /api/events/:id/database` responden **410** — crear/cambiar o borrar la base de un
  evento en marcha destruía el acceso a los datos de sus invitados. Los eventos nuevos nacen
  con base propia; para «otro evento igual» se usa el clon.
- Historial de cambios: `GET /api/events/:eventId/changes` (`?limit=100`),
  `POST …/changes/:changeId/undo`, `POST …/changes/:changeId/redo` — deshacer/rehacer
  restaura el dato real (evento en la maestra, invitados en la base de su evento) y la
  pantalla lo refleja al instante (v12.44.856).

## Invitados

Las rutas de invitado por evento exigen sesión y **acceso a ese evento** (desde v12.44.854
lo revisó toda la familia G2):

- `GET /api/guests/:eventId` — listado con paginación y búsqueda
- `POST /api/guests/checkin/:guestId` — toggle check-in (roles de equipo del evento)
- `POST /api/guests/otp/generate/:guestId` · `POST /api/guests/otp/verify` — código OTP y
  check-in público
- `PATCH /api/guests/:eventId/guest-status/:guestId` · `PATCH …/guest-category/:guestId`
- `PUT /api/guests/:eventId/guests/:guestId/profile` — perfil de networking
- `GET /api/guests/:eventId/pipeline` · `GET …/availability` — pipeline y cupos
- `GET /api/guests/export-excel/:eventId` — Excel (con neutralización de celdas-fórmula)
- `GET /api/guests/:eventId/badges` — PDF de gafetes · `GET …/report` — reporte PDF
- `GET /api/guests/:eventId/editors` · `POST …/presence` — edición simultánea
- `GET /api/guests/by-id/:guestId` — **público** (billete digital)
- Borrado GDPR: `DELETE /api/guests/:eventId/guests/:guestId/erase`
- Exportación GDPR: `GET /api/compliance/events/:eventId/guests/:guestId/export`
  *(antes estaba anotada bajo `/api/guests/…`: corrección 2026-12-30; vive en el router de
  cumplimiento)*.
- **Retirado del «público» (v12.44.854):** el directorio `GET /api/guests/:eventId/network`
  y los logros `GET /api/guests/:eventId/achievements/:guestId` ya NO son públicos — exigen
  sesión y acceso al evento. El ranking público equivalente también exige credencial de
  pantalla (clave de kiosco o token de portal).

## Estadísticas y BI

- `GET /api/analytics` — dashboard global (admin), `?period=30`
- `GET /api/stats/:eventId` · `GET /api/reports/:eventId` — exigen acceso al evento
- `GET /api/bi/dashboard` · `GET /api/bi/trends` (`?period=30&compare=30`) ·
  `GET /api/bi/export/:format` (csv/json)
- `GET /api/health/system` — salud de la aplicación; **detalle solo para ADMIN**
- `GET /api/performance/logs` — logs de rendimiento
- Salud pública: `GET /api/health` (estado y versión, sin detalle). `GET /api/health/full` y
  `GET /api/health/redis` solo dan detalle con sesión ADMIN (sin sesión responden solo
  estado y hora, desde v12.44.854). Versión: `GET /api/app-version`.

## Webhooks

- `GET|POST /api/webhooks` · `PUT|DELETE /api/webhooks/:id`
- `POST /api/webhooks/:id/test` · `GET /api/webhooks/:id/logs`
- `GET /api/webhooks/events/available` — eventos disponibles
- (Todas ADMIN/PRODUCTOR.)

## Pagos (Stripe, por evento)

*(corrección 2026-12-30: las rutas de pago viven por evento desde hace varias versiones;
las antiguas `/api/create-checkout-session`, `/api/coupons` y `/api/receipt/:id` de este
documento ya no existen)*

- `POST /api/events/:eventId/checkout-session` — crear sesión de pago
- `POST /api/events/:eventId/checkout` — inicio de pago con tarjeta del registro público
- `POST /api/webhooks/stripe` — webhook de Stripe (raw body)
- Cupones por evento: `GET|POST /api/events/:eventId/coupons`,
  `PUT|DELETE …/coupons/:couponId`, `POST …/coupons/validate`
- `GET /api/transactions/:id/receipt` — recibo PDF de una transacción

## Email / Mailing

- Cuentas: `GET|POST /api/email/accounts`, `GET|PUT|DELETE /api/email/accounts/:id`
- Pruebas de conexión: `POST /api/email/accounts/:id/test-smtp` · `POST …/test-imap`
- `POST /api/email/send` — envío individual
- Campañas: `POST /api/email/campaigns` (crea), `POST /api/email/campaigns/:id/send`,
  con `pause` / `resume` / `cancel` / `logs` / `stats`
- Las campañas leen los destinatarios de la **base del evento** (v12.44.854) y las
  contraseñas de cuenta van cifradas en reposo con `ENCRYPTION_KEY`.

## Sistema y operación

- `POST /api/db/maintenance` — mantenimiento de BD (analyze, vacuum, reindex)
- `POST /api/deploy/webhook` — **desactivado por defecto:** sin `DEPLOY_WEBHOOK_SECRET`
  definida responde 503. El despliegue oficial es `scripts/qa/deploy.sh` (el flujo original
  de Portainer se retiró; nota 2026-12-30)
- `GET /api/deploy/logs`, `GET /api/deploy/encryption-status`,
  `POST /api/deploy/migrate-encryption`, `GET /api/deploy/rate-limit-status` — ADMIN

## API Pública (v1, con API key)

Header `x-api-key`. Las claves las crea un ADMIN en el panel (Configuración → API Keys,
empiezan con `ck_`, llevan scopes y caducidad; la base guarda solo su hash).

| Ruta | Scope |
|------|-------|
| `GET /api/v1/events` | `events:read` |
| `GET /api/v1/events/:id` | `events:read` |
| `GET /api/v1/events/:id/guests` | `guests:read` |
| `GET /api/v1/analytics` | `analytics:read` |

Errores: `401` sin clave o inválida, `403` sin el scope requerido, `429` tope por clave
(con `retry_after`), `404` recurso inexistente. Respuestas de lista: `{ data: […], total }`;
de elemento: `{ data: {…} }`; de error: `{ error: "…" }`.

## Otros grupos (ver el JSON generado para el detalle)

`/api/tenants` (empresas, ADMIN) · `/api/automation/rules` (automatizaciones) ·
`/api/compliance/*` (clasificación de datos, logs de acceso, exportación GDPR) ·
`/api/proposals` (propuestas públicas por evento) · `/api/raffles`, `/api/quizzes`,
`/api/fortunas`, `/api/raspas`, `/api/trivias`, `/api/slots` (juegos y promociones; los
enlaces de edición llevan clave desde v12.44.854) · `/api/leaderboard` (credencial de
pantalla) · `/api/public-register` (registro público, exige pago cuando el evento cobra).

## WebSockets (Socket.IO)

Conexión automática al cargar la app. **Desde v12.44.854 solo entra a la sala de un evento
quien tiene acceso a él** (usuario y rol leídos de la tabla real), con límite por conexión.

| Evento | Dirección | Descripción |
|--------|-----------|-------------|
| `join_event` | C → S | Unirse a sala de evento (con credenciales del usuario) |
| `leave_event` | C → S | Salir de sala |
| `editing_guest` | C → S | Editando invitado |
| `stop_editing` | C → S | Dejar de editar |
| `collab_update` | C → S | Guardar cambio |
| `presence_heartbeat` | C → S | Heartbeat de presencia |
| `update_stats` | S → C | Refrescar KPIs |
| `live_checkin` | S → C | Check-in en vivo |
| `guest_updated` | S → C | Otro usuario editó |
| `presence_update` | S → C | Editores activos |

## SDK Oficial

Cliente de ejemplo en [`sdk/`](../sdk/) (paquete local, no publicado en npm):

```js
const { CheckClient } = require('./sdk');
const client = new CheckClient({ apiKey: 'ck_…', baseUrl: 'https://tu-dominio.com' });
const events = await client.getEvents();     // GET /api/v1/events
```

Incluye tipos TypeScript en `sdk/index.d.ts`. Detalles y errores 401/403/429 en
[`sdk/README.md`](../sdk/README.md).
