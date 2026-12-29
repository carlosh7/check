# Anexos de la auditoría integral — 2026-12-28

Hallazgos de los auditores de lectura profunda que accompany la ejecución del plan
(informe principal: `AUDITORIA-2026-12-28.md`). Cada anexo lleva la verificación del agente
principal: **confirmado** (leído en código o reproducido), **falso positivo** o **por confirmar**.

---

## Anexo R2 — Esquema de datos y rutas restantes

Método: columnas reales de la maestra y de una BD de evento nueva obtenidas con `PRAGMA table_info`
en carpeta temporal; lectura completa de 10 archivos de rutas.

### Verificación del agente principal

| Hallazgo del auditor | Verificación | Estado |
|---|---|---|
| "CRÍTICO: `PUT /api/users/:id/role` permite auto-escalada a ADMIN" | **Falso positivo.** La ruta es `authMiddleware(['ADMIN','PRODUCTOR'])`: un STAFF/CLIENTE recibe 403 antes de llegar al código, y a PRODUCTOR se le prohíbe asignar ADMIN en la línea previa. Leído en `users.routes.js:462-481` y `auth.js:78`. | Cerrado sin cambio |
| "ALTO: `GET /api/stats/:eventId` sin acceso al evento entrega asistentes con restricciones (nombre, email, teléfono, dato de salud)" | **Confirmado** (`stats.routes.js:156`, `authMiddleware()` sin roles ni `requireEventAccess`). | ✅ Corregido en v12.44.854: `requireEventAccess()` |

### 1. Columnas que el código usa y faltan

| tabla.columna | falta en | usada en | impacto |
|---|---|---|---|
| `sessions.stream_url` | maestra (solo existe en BD de evento) | `sessions.routes.js:103,150` | Crear/editar sesión con enlace en evento sin BD propia → 500 |
| `session_guests.seat_id` | BD de evento recién creada | `sessions.routes.js:218` | Asignar asiento falla durante el primer proceso de vida de la BD |
| `raffle_results.notes` | BD de evento | hoy nadie la escribe | mina futura |

`guests`, `pre_registrations`, `guest_categories`, `registration_field_values`, `survey_responses`,
`transactions`, `event_photos`, `polls`, `quizzes`, `fortunas`: idénticas en ambas bases.

### 2. Nombres distintos y escritura inconsistente

- `position`/`cargo` y `dietary_notes`/`restricciones` existen en las dos bases, pero
  `events.routes.js:752` escribe las dos columnas gemelas con el mismo valor y `guests.routes.js:317`
  solo una → lo capturado por una ruta es invisible para un SELECT que lea la otra.

### 3. Índices que fallan en silencio

- `schema.js:1856-1935`: 6 índices apuntan a tablas creadas más abajo (se autocompensan con la
  segunda pasada de `database.js:1054` en la maestra).
- En BDs de evento no hay segunda pasada: fallan siempre `idx_raffle_spins_raffle`,
  `idx_proposals_event_status`, `idx_password_resets_code_used` (`database-manager.js:874,911,913`), y
  el índice único de asientos (línea 296) corre antes de crear `session_guests` → nunca se aplica.
- `_migrations` tiene dos esquemas en conflicto (`schema.js:85` id TEXT vs `migrate.js:21` id INTEGER).

### 4. Rutas

| archivo:línea | Sev | qué falla | arreglo sugerido |
|---|---|---|---|
| `surveys.routes.js:60-84,95-156,226,302` | Alta | CRUD/export de plantillas y preguntas por id sin dueño | resolver el evento de la plantilla y aplicar `hasEventAccess` |
| `surveys.routes.js:197,215` | Alta | Respuesta pública inserta en la MAESTRA con `guest_id` de un invitado que vive en la BD del evento → FK falla → 500 | usar `getEventDb` |
| `clients.routes.js:148,181,218,237` | Media | `GET/PUT /:id`, `/:id/events`, `/:id/staff` sin filtro de dueño | aplicar el filtro de `GET /` |
| `google.routes.js:328-379` | Media | cuentas Google por grupo sin `assertGroupAccess` | comprobar grupo |
| `google.routes.js:753-768` | Media | sync-config no valida que la cuenta sea del grupo | validar |
| `google.routes.js:656` | Media | busca `group_google_accounts WHERE id = req.params.eventId` | usar `event.google_account_id` |
| `payments.routes.js:159-205` | Media | checkout antiguo no valida aforo | replicar el chequeo de `checkout-session` |
| `payments.routes.js:251-270,296-304` | Media (sospecha) | la transacción solo cubre la maestra; los INSERT en la BD del evento no revierten | transacción en `eventDb` + `status='pending'` en el WHERE |
| `settings.routes.js:115-117` | Media | la purga no borra las BDs de evento pero responde "limpiada" | iterar `getEventDatabases()` |
| `payments.routes.js:430-453` | Baja | `coupons/validate` público sin limitador; checkout inserta transacciones pendientes sin límite | limitadores |
| `payments.routes.js:327` | Baja | `GET /transactions/:id` sin `requireEventAccess` | añadirlo |
| `stats.routes.js:410-467`, `apikeys.routes.js:190-197` | Baja | BI/tendencias/export leen solo la maestra | reusar `guestConns()` |
| `stats.routes.js:81-119` | Baja | `querySum/queryAll` tragan errores | loguear |

**Verificado que está bien:** webhook de Stripe con cuerpo crudo y firma; precios tomados del
servidor; cupón consumido una sola vez; URL de retorno validada; `state` de OAuth firmado;
`castId` bloquea inyección; `changes.routes.js` y `groups.routes.js` bien protegidos; claves de API
guardadas como hash.

Asignación a fases del plan: encuestas y clientes → Fase 2 (con correo) · pagos y Google → Fase 2 ·
esquema/índices/asientos → Fase 4 · purga → Fase 4.

---

## Anexo R1 — Correo, importación e invitados

Método: lectura completa de `guests.routes.js`, `import.routes.js` y `email.routes.js`, cruzada con
las llamadas del frontal (`app.js`, `modules/*`).

### Verificación del agente principal

| Hallazgo del auditor | Verificación | Estado |
|---|---|---|
| "El buzón IMAP, las cuentas y las campañas por id se leen de cualquier empresa" | **Falso en lo de los ids**: `router.param('id')` con `canUseEventRow` resuelve el evento de la fila y exige acceso antes de cualquier ruta `/accounts/:id`, `/templates/:id`, `/campaigns/:id`. | A9 corregida en el informe |
| "Las campañas sacan los destinatarios de la BD maestra" | **Confirmado.** Un evento con BD propia tiene a sus asistentes solo en su BD → la campaña sale a 0 destinatarios. Es el fallo funcional grave de este módulo. | Fase 0 (W-F) |
| "`GET /api/guests/:eventId/network` sin sesión entrega nombre, email, biografía y LinkedIn" | **Confirmado** (sin `authMiddleware`). El único llamador (`app.js`, Networking) lleva sesión, así que no se rompe nada al cerrarlo. | Fase 0 (W-E) |
| "`GET /:type` de importación exporta TODOS los clientes/eventos a cualquier PRODUCTOR" | Reportado; la corrección lleva test propio que lo fija. | Fase 0 (W-E) |

### `guests.routes.js` — rutas sin control de acceso al evento

| ruta | qué expone | destino |
|---|---|---|
| `GET /:eventId/network` (967) | nombre, email, biografía, LinkedIn | Fase 0 |
| `GET /:eventId/achievements/:guestId` (995) | logros de un asistente | Fase 0 |
| listado `GET /:eventId` (184), `export-excel` (359), `guest-status` (529), `guest-category` (691), badges ×3, report, pipeline, categorías GET, disponibilidad | datos de asistentes con sesión de cualquier evento | Fase 0 |
| `otp/generate` | genera códigos de acceso sin comprobar dueño y solo en la maestra | Fase 0 |
| `otp/verify`, portal-link, `PUT profile`, achievements | solo miran la maestra (familia D6) | Fase 0 |
| `import-confirm` | ruta muerta: `tempImport` nunca se llega a llenar | Fase 4 (retirar) |

### `import.routes.js`

| hallazgo | sev | destino |
|---|---|---|
| `GET /:type` exporta los datos de TODAS las empresas a cualquier PRODUCTOR | Alta | Fase 0 |
| el PDF ignora `:type` y saca siempre lo mismo | Media | Fase 0 |
| parser CSV escrito a mano (no respeta comillas ni saltos de línea dentro de un campo) | Media | Fase 0 |
| `/execute` solo acepta `xlsx` aunque la interfaz ofrece CSV | Media | Fase 0 |
| bloque de jsPDF vacío (import que no se usa) | Baja | Fase 4 |

### `email.routes.js`

| hallazgo | sev | destino |
|---|---|---|
| campañas y planificador leen destinatarios de la maestra → 0 en eventos con BD propia | Crítico funcional | Fase 0 |
| `GET /campaigns` y `GET /templates` sin filtro de dueño | Alta | Fase 0 |
| `POST /campaigns` no valida que `account_id` sea del usuario | Alta | Fase 0 |
| variables de plantilla (`{{guest_name}}`) sin escapar → un asistente puede inyectar HTML en el correo masivo | Alta | Fase 0 |
| URL del pie legal construida con el `Host` que manda el cliente (envenenamiento de enlace) | Media | Fase 0 |
| pausa/reanudar deja filas `PAUSED` sin reprocesar | Media | Fase 0 |
| `PUT /accounts/:id` con un campo `undefined` → 500 | Media | Fase 0 |
| exportación de registros CSV sin neutralizar fórmulas (`=HYPERLINK…`) | Media | Fase 0 |

---

## Anexo R3 — Frontal: llamado mecánico de rutas y acabado

Método: script propio que cruza cada `fetch`/`fetchAPI` del frontal con las rutas registradas de
Express (`node /tmp/audit-check.js --seccion=0..5`).

### Verificación del agente principal

| Hallazgo | Verificación | Estado |
|---|---|---|
| `public/js/app.js:13160` llama `GET /api/intelligence/guests/:eventId/tags`, que no existe (la real es `/api/guests/:eventId/tags`) | **Confirmado** por lectura | Fase 4 |
| 0 llamadas con verbo HTTP equivocado | Confirmado | — |
| 74 rutas del servidor a las que el frontal nunca llama (entre ellas `POST …/changes/:id/undo\|redo`, `POST /api/verify-reset-code`, correo cancel/logs/stats/duplicate/retry/export-logs, `DELETE /api/guests/:eventId/guests/:guestId/erase`) | Confirmado | Fase 4: decidir interfaz o retirar |

### Accesibilidad y estructura

| hallazgo | destino |
|---|---|
| 151 entradas sin etiqueta (`<label>`/`aria-label`), casi todas en los editores de promociones | Fase 4 |
| 40 `div` clicables sin `role` ni `tabindex` (no se usan con teclado) | Fase 4 |
| 2 `<img>` sin `alt` | Fase 4 |
| traducción (i18n) completa pero muerta: 79/79 claves, 0 `data-i18n`, nadie importa `i18n.js` | Fase 4: aplicarla o retirarla |
| sesión en `localStorage` (`user`, `token`) leída a mano en `app.js` y páginas sueltas | Fase 2 (endurecimiento de sesión) |
