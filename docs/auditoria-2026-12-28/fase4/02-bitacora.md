# Fase 4 — Bitácora, casilla M16, photos-pending en respaldo, Redis y webhook (bitácora)

**Versión:** v12.44.859 · **Fecha:** 2026-12-30 · **Agente:** sub-agente Fase 4 (bitácora)

## Qué se arregló y por qué

### A (M2) — Ruido de bitácora en `src/routes/events.routes.js`

`getEventDbForAttendance()` corre en CADA petición de asistencia y escribía 13-14 líneas
`logger.info` por llamada (7 propias + 2 llamadas a `eventDatabaseExists()` que a su vez
escribían 3 cada una), más 3 líneas `[ATTENDANCE DEBUG]` en la ruta que la usa. Además el
`const logger = require(...)` vivía en la línea 105, DESPUÉS de la función que lo usa.

Cambios (todos con comentario `v12.44.859 (M2)`):
- La declaración de `logger` se movió ENCIMA de `getEventDbForAttendance`.
- Toda la función pasa a `logger.debug`; quedan `logger.warn` solo para lo extraordinario:
  evento no encontrado en la maestra (datos inconsistentes), base propia que existe pero no
  abrió, y evento con `has_own_db=1` cuyo archivo de base falta (reparación pendiente).
- `eventDatabaseExists()` se llama UNA vez por petición (antes dos).
- Rutinarios del mismo archivo bajados a `debug`: `[EVENT CREATE SERVER]`, 4×
  `[DEBUG EVENT POST]`, 3× `[ATTENDANCE DEBUG]`. Se conservan en `info` los de operaciones
  significativas y poco frecuentes (creación de base por evento, limpieza de borrado, clonado).

**Objetivo cumplido:** una petición normal que pasa por `getEventDbForAttendance` escribe
**0 líneas de nivel info o superior** (medido con espía de consola en
`tests/hardening-bitacora-2026-12-30.test.js`).

### B (M16) — La base propia por evento es obligatoria

La validación (`src/security/validation.js`, `schemas.createEvent`) nunca aceptó `has_own_db`
(Zod la elimina), así que la casilla del panel no tenía efecto y la línea
`const hasOwnDb = (has_own_db !== undefined) ? ... : 1` era un condicional muerto que siempre
valía 1. Decisión del dueño para esta versión: la base propia es obligatoria (aislamiento y
borrado limpio) y la casilla se retira del panel (eso lo hace otro agente). El servidor queda
acorde: `const hasOwnDb = 1;` con comentario `v12.44.859 (M16)`, la línea jubilada queda
comentada encima (`BLOQUE RETIRADO`) y `has_own_db` salió de la desestructuración. Comportamiento
idéntico al real de antes (siempre 1), ahora explícito.

### C — `photos-pending` entra en el respaldo (`src/utils/backup.js`)

Las fotos del álbum pendientes de moderación viven en `$DATA_PATH/photos-pending`
(`src/routes/album.routes.js:21`, carpeta NO servida estáticamente). `backupUploads()` solo
copiaba `['uploads','photos']`: un desastre habría perdido todas las fotos sin moderar. Se
añadió `photos-pending` a la lista; el filtro existente ya ignora carpetas inexistentes, así
que «si la carpeta no existe no falla» queda cubierto (probado en la prueba nueva). La
restauración no necesitó cambios: el tar se crea con rutas relativas (`tar -czf … -C root`) y
la restauración documentada (`tar -xzf … -C DATOS`) recupera las tres carpetas; también probado
en la prueba nueva (restaura en carpeta vacía y aparecen los tres archivos).

`scripts/qa/predeploy-snapshot.js` y `scripts/verify-backup-restore.js` NO incluían la carpeta:
el snapshot predeploy solo copia bases de datos (tampoco copiaba `uploads`/`photos`, es su
diseño de «solo BDs»), y `verify-backup-restore.js` verifica el paquete de subidas como gzip
genérico, así que entiende el nuevo contenido sin cambios.

### D — Redis: sin host no conecta; caído, UN solo aviso (`src/utils/redis-cache.js`)

Medido ANTES (sonda `/tmp/fase4-redis-probe.js` contra el Redis local real):
- Sin `REDIS_HOST`: `initRedis()` conectaba a `localhost:6379` por defecto — «CLIENTE creado».
- Con `REDIS_HOST=127.0.0.1` y puerto cerrado: **8 avisos** para el mismo episodio de
  degradación (por cada intento: «Max reconnect attempts» + «Connection failed»). La app sí
  seguía funcionando con NodeCache (`cacheOrFetch` devolvía el dato del fetch).
- La frase `got undefined` **NO existe** en el código (búsqueda sobre `src`, `tests`,
  `scripts`, `server.js`, `database.js`, `public`: cero coincidencias). No hay nada que arreglar
  ahí y no se inventó nada.

Cambios:
- `initRedis()` sin `REDIS_HOST` configurado devuelve `null` de inmediato: sin cliente, sin
  aviso, sin reconexión programada (antes caía a `localhost:6379`).
- Nuevo `avisarDegradacion()`: **un solo `logger.warn` por episodio** de degradación; la bandera
  se rearma al reconectar (`on('connect')`), así que una caída nueva vuelve a avisar una vez.
  Antes cada intento avisaba dos veces (reconnectStrategy + catch).
- `close()` ya no puede colgarse: carrera de 1 s sobre `quit()` + `destroy()` de seguro (un
  cliente que nunca llegó a conectar dejaba `quit()` pendiente para siempre — esto colgaba el
  `afterEach` de las pruebas). Además, el estado (`closing`, `clearTimeout(reconnectTimer)`)
  se aplica ANTES del early-return: con cliente nulo (tras un fallo) el early-return dejaba el
  temporizador de reconexión de 30 s ARMADO y el proceso de pruebas vivo otros 30 s — medido
  como la causa del «Jest did not exit» de esta fase (32 s de duración total, callback
  «Attempting reconnect» disparándose tras el fin de la suite).
- El temporizador de `scheduleReconnect()` lleva `.unref()`: un reintento de fondo no debe
  mantener vivo el proceso (en producción el servidor tiene otros handles vivos: sin cambio de
  comportamiento). El mensaje «Attempting reconnect» baja a `debug` (rutinario, criterio M2).

Medido DESPUÉS: sin host → `initRedis → null (no conecta)`, 0 avisos; caído → **1 aviso WARN**
para todo el episodio y `cacheOrFetch` sigue devolviendo el dato (NodeCache).

### E — «Jest did not exit one second after…»

Causas medidas y arregladas:
- `src/utils/logger.js:187`: la limpieza inicial de logs a los 2 s sin `.unref()` → añadido
  `.unref()` (con guard `typeof unref === 'function'`).
- `src/utils/logger.js` `scheduleFlush()`: el temporizador de volcado (500 ms) mantenía el
  proceso vivo → `.unref()`. Comprobado con sonda aparte: las líneas en búfer SIGUEN
  escribiéndose mientras el proceso vive («VERDE: el temporizador escribió el búfer mientras el
  proceso vivía») y `tests/logger.test.js` sigue 4/4.
- `tests/socket.integration.test.js`: las guardas `setTimeout(…, 4000/5000)` no se limpiaban →
  patrón `guarda`/`clearTimeout` en las 6 guardas (quiz, JWT válido, sin acceso, ADMIN con
  acceso, poll_vote anónimo, token de usuario borrado).
- `tests/hardening-undo-2026-12-28.test.js` (~línea 254): el `new NodeCache({ stdTTL: 300 })`
  dejaba su temporizador interno (600 s) vivo al soltar la referencia con
  `cache.init(null, …)` → la instancia se conserva en `cachetest` y se cierra con
  `cachetest.close()` antes de apagar la caché.

Evidencia antes/después de la suite completa del encargo: ver «Evidencia» más abajo.

### F — Webhook de despliegue desactivado → 503 (sin retirar código)

- `src/routes/deploy.routes.js`: si `DEPLOY_WEBHOOK_SECRET` no está definida, la ruta responde
  **503** `{ error: 'Webhook de despliegue desactivado en este servidor' }` con un `logger.warn`
  (antes 401 «Invalid signature», que hacía creer que el secreto de quien llamaba estaba mal).
  `verifyGitHubSignature` NO se tocó (el 401 con secreto configurado y firma inválida se
  conserva; probado en la prueba nueva).
- `docker-entrypoint.sh`: `DEPLOY_WEBHOOK_SECRET` salió del bucle de secrets obligatorios
  (JWT_SECRET/ENCRYPTION_KEY conservan su ❌ intacto). Su bloque propio: ✅ si viene del entorno
  o del `.env` fuerte, regeneración con `⚠️` si está presente pero débil (<32 caracteres, el
  ❌ solo queda para el caso débil que además no se pudo regenerar), auto-generado ✅ igual que
  antes, y cuando simplemente no está definida y no hay `.env` escribible → aviso
  **informativo ℹ️** («queda DESACTIVADO… responde 503»), no error.
  **Nota para el coordinador:** el `Dockerfile` hace `COPY . .` (línea 51), así que una copia
  del entrypoint SÍ vive dentro de la imagen; PERO `docker-compose.yml` monta `.:/usr/src/app`
  (línea 43), que la tapa en tiempo de ejecución: el entrypoint que corre es el de la carpeta
  montada y el cambio surte efecto reiniciando el contenedor, sin reconstruir imagen. Si algún
  flujo de producción NO monta el código, allí sí haría falta rebuild.
- `docs/user/07-administracion/08-auto-deploy.md`: nueva sección «Estado: DESACTIVADO por
  defecto (v12.44.859)» — qué hace, qué responde (503 con mensaje exacto), cómo se activa
  (variables sin pegar secretos) y el aviso informativo del arranque como estado normal.

## Archivos tocados (dueños)

| Archivo | Cambio |
|---|---|
| `src/routes/events.routes.js` | A (M2): debug para rutinario, warns solo extraordinarios, logger antes de usarlo, una sola `eventDatabaseExists`. B (M16): `hasOwnDb = 1` explícito con línea jubilada comentada |
| `src/utils/backup.js` | C: `photos-pending` en `backupUploads()` |
| `src/utils/redis-cache.js` | D: guard de `REDIS_HOST`, aviso único por episodio, `close()` sin colgue |
| `src/utils/logger.js` | E: `.unref()` en los dos temporizadores |
| `src/routes/deploy.routes.js` | F: 503 sin secreto (401 solo con secreto + firma inválida) |
| `docker-entrypoint.sh` | F: bloque informativo propio para `DEPLOY_WEBHOOK_SECRET` |
| `tests/socket.integration.test.js` | E: `clearTimeout` en las 6 guardas (solo limpieza de recursos) |
| `tests/logger.test.js` | Sin cambios de lógica (solo se verificó que sigue en verde) |
| `tests/backup-restore.test.js` | Sin cambios de lógica (respetada su carpeta temporal propia) |
| `tests/hardening-undo-2026-12-28.test.js` | E: `cachetest.close()` del NodeCache (solo limpieza de recursos) |
| `tests/hardening-bitacora-2026-12-30.test.js` | G: prueba nueva (rojo→verde) |
| `docs/user/07-administracion/08-auto-deploy.md` | F: webhook desactivado por defecto |
| `docs/user/07-administracion/09-cifrado-datos.md` | C: guía de respaldos existente actualizada (photos-pending) |

## Evidencia

### Línea base (ANTES)
- Prueba nueva en ROJO (`DATA_PATH` temporal, `--runInBand`): `Tests: 8 failed, 4 passed, 12 total`.
  Fallaban: petición de asistencia ≤1 línea info (16 hoy), orden de declaración de `logger`,
  condicional muerto M16, respaldo sin `photos-pending` (dirs y restauración), Redis sin host
  (creaba cliente), Redis caído (2 avisos por intento y colgaba), webhook 401≠503. Pasaban ya
  (comportamiento real ya era ese): crear sin `has_own_db` → 1, crear con `has_own_db:0` → 1,
  respaldo sin la carpeta no falla, 401 con firma inválida.
- Sonda Redis: sin `REDIS_HOST` → «initRedis → CLIENTE creado» (se conectaba a localhost:6379);
  caído → `RESUMEN avisos Redis: 8`.
- Suite del encargo E (5 archivos): `Tests: 55 passed` PERO con
  `Jest did not exit one second after the test run has completed.`
- `grep got undefined` sobre todo el repo: **0 coincidencias**.

### DESPUÉS
- Sonda Redis: sin host → `initRedis → null (no conecta)`, 0 avisos; caído →
  `RESUMEN avisos Redis (warn/error/log): 1` (un WARN de degradación) y
  `cacheOrFetch → "DATO-FETCH"` (la app sigue sin caché).
- `node --check` OK en los 11 `.js` tocados; `sh -n docker-entrypoint.sh` OK.
- `eslint` (archivos tocados): **0 errores**; 6 avisos PREEXISTENTES de líneas que no toqué
  (backup.js 211/222, cache.js 70/91, logger.js 92) + 1 de mi prueba, corregido.
- `tests/logger.test.js`: 4/4 en verde tras el `.unref()`, sin aviso de salida.
- Sonda aparte: «VERDE: el temporizador escribió el búfer mientras el proceso vivía».
- Prueba nueva en VERDE: `Tests: 12 passed, 12 total`, **sin** aviso de salida
  (`duracion: 24 s`, dominada por los dos ciclos de reintento del Redis muerto, ~11 s cada uno,
  inherentes al escenario probado).
- Suite del encargo E tras el arreglo (salida real):
  `Test Suites: 5 passed, 5 total · Tests: 55 passed, 55 total · Time: 4.429 s`
  **y NO aparece «Jest did not exit one second after the test run has completed.»**
- Regresión H (salida real):
  `Test Suites: 3 passed, 3 total · Tests: 43 passed, 43 total · Time: 2.107 s`
  (kiosk-token-2026-12-28 + hardening-events-2026-12-28 + backup-restore).

## Pendiente / para el coordinador

1. **BLOQUEO EXTERNO medido:** otro agente está refactorizando `src/utils/schema.js` +
   `database.js` y, en el estado intermedio visto durante esta fase,
   `addColumnIfMissing(db, "guests", "bio", …)` (schema.js ~184) corre ANTES del
   `CREATE TABLE guests` → `SqliteError: no such table: guests` al requerir `database.js`.
   Eso tumba TODAS las suites que abren la BD (lo reproducí también con
   `tests/backup-restore.test.js` sin tocar yo su lógica). Mis corridas en verde se hicieron
   cuando el árbol lo permitió; si al leer esta nota la suite sigue en rojo por ese motivo, es
   de ese archivo, no de estos cambios.
2. **`tests/backend.test.js` (NO es archivo dueño de esta fase):** con el 503 nuevo, el test
   `POST /api/deploy/webhook returns 401 without valid signature` (línea ~798) se romperá
   cuando el entorno no tenga `DEPLOY_WEBHOOK_SECRET`. Parche propuesto (una línea antes del
   POST + expect):
   ```js
   process.env.DEPLOY_WEBHOOK_SECRET = 'qa-secreto-de-prueba-0123456789abcdef'; // 401 sigue siendo firma inválida
   ```
   (restaurar al final como ya hace ese archivo). La prueba nueva de esta fase cubre ambos
   casos (503 sin secreto / 401 con secreto y firma inválida).
3. **Bug viejo visto sin tocar:** `src/utils/cache.js` `del()` calcula `success` pero termina
   con `return false;` fijo (línea ~73) — la invalidación reporta fallo aunque borre bien.
   Es archivo dueño de esta fase pero el arreglo no estaba en mi encargo; no se tocó por no
   ampliar alcance sin decisión.
4. `scripts/qa/predeploy-snapshot.js` (no dueño) solo respalda bases de datos: tampoco incluye
   `uploads`/`photos` ni `photos-pending`. Si el dueño quiere archivos en el snapshot
   pre-despliegue, es una decisión aparte.
5. La plantilla unica `docker-compose.yml` monta `.:/usr/src/app`: los cambios de
   `docker-entrypoint.sh` aplican reiniciando el contenedor (sin rebuild). Si algún entorno NO
   monta el código, allí el entrypoint vendría de la imagen (`COPY . .`) y haría rebuild.
