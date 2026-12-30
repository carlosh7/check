# Fase 4 — Esquema de base de datos (v12.44.859)

Nota de aterrizaje del agente de la Fase 4 (auditoría integral 2026-12-28). Estado de este
documento: trabajo terminado y verificado el 2026-12-30 (horas 01:49–02:14 UTC). Todo lo que
no se pueda comprobar está marcado NO VERIFICADO.

## Qué se arregló y por qué

Medición previa (huella «antes», `/tmp/fase4-huella-antes.json`): una base general nueva
tenía 112 tablas / 137 índices y una base de evento 54 tablas / 69 índices. Instrumentando
`Database.prototype.exec/prepare` sobre una base nueva, la carga lanzaba decenas de
sentencias que fallan en silencio (ALTER duplicados, ALTER/índices antes de su tabla,
seed antes de su tabla).

| # | Hallazgo | Arreglo |
|---|----------|---------|
| a | `consent_logs` nacía en `compliance.routes.js` dentro de un `try {} catch(e) {}` | DDL **exacto** (columnas e índices `idx_consent_guest`/`idx_consent_event`) copiado a `src/utils/schema.js`, tras `data_access_log`. Una base nueva de `require('./database')` ya la tiene. El bloque del router NO se tocó (lo retira el coordinador). |
| b | Seed de políticas IA consultaba `ai_policies` antes de crearla (3× `[SEED] Error`) y se repetía en `database.js` (3× «creada») | Seed único en `schema.js`, justo después del `CREATE TABLE ai_policies`; la copia de `database.js` está **jubilada comentada** (`BLOQUE RETIRADO (v12.44.859, M3)`), igual que el listado gemelo `defaultAiPolicies` (queda como referencia, con eslint-disable). |
| c | ALTERs de `guests` (otp_code, bio, interests, social_linkedin, photo_url) y `groups.tenant_id`, y 7 CREATE INDEX corrían antes de su tabla | MOVIDOS con comentario `MOVIDO (v12.44.859)`: las 5 columnas + `idx_guests_otp` viven tras el `CREATE TABLE guests`; el bucle de «ÍNDICES ADICIONALES (Performance V12.3)» corre ahora al FINAL de `initSchema`. `groups.tenant_id` se **jubiló comentado**: su ALTER falló en TODAS las instalaciones (corría antes del CREATE groups), ninguna base real tiene la columna y nada la lee (verificado con grep y con la huella). |
| d | ~46 `ALTER TABLE … ADD COLUMN` re-lanzaban «duplicate column name» en cada arranque | Ayudante `addColumnIfMissing(db, tabla, columna, definicion)` en `schema.js` (exportado; copia local en `database-manager.js` para evitar el ciclo schema↔database-manager). 118 ALTERs convertidos en `schema.js`, 27+6 en `database.js`, 5 en `database-manager.js`. Reabrir la misma base (general o de evento) deja **0 sentencias fallidas**. |
| e | «Auto-reparación v12.37.20» solo escribía 2 logs, 2 veces por arranque | Jubilada comentada en `schema.js` y `database.js`. En su lugar, `PRAGMA quick_check` al abrir la maestra que avisa por consola solo si el resultado no es `ok`. |
| f | M14: pragmas `foreign_keys` DENTRO de `db.transaction()` (bloque 2 de `repairEventDatabase`) → no-ops | Fuera de la transacción, patrón del bloque 1 (`database-manager.js`). |
| g | `_migrations` con dos definiciones incompatibles; scripts muertos apuntando a `check_app.db` (inexistente) | Definición **única** en `schema.js` con la forma de `src/utils/migrate.js` (`id INTEGER PRIMARY KEY AUTOINCREMENT`); el CREATE de `migrate.js` está jubilado comentado (migrate.js ESTÁ VIVO: lo llama `server.js:531` después de cargar `./database` en la línea 9 — por eso la sede es schema.js). `scripts/run_migrations.js`, `scripts/migrations_catchup.js`, `scripts/create_indexes.js` → `docs/legacy/scripts/` + README (nada los llamaba: ni package.json, ni Dockerfile, ni entrypoint, ni hooks). `migrations/002_f4_features.js` → `docs/legacy/migrations/` (duplicaba DDL de schema.js y su única diferencia era añadir `REFERENCES guests(id)`, la FK que el sistema elimina hoy con `rebuildGuestFkTables`). `migrations/001_baseline_schema.sql` se queda (solo documentación) con `migrations/README.md` nuevo. |
| h | M2: 3 `logger.info` por llamada en `eventDatabaseExists` + 1 en `getEventConnection` | Pasan a `logger.debug` (lo extraordinario sigue en warn/error). Confirmado leyendo `src/utils/logger.js` (solo lectura): con `NODE_ENV=production` el nivel es `info` y `debug` NO se escribe (ni consola ni archivo); con NODE_ENV=test/dev el nivel es `debug` y sí se imprime — por eso en los tests se ven. |
| i | Duplicación schema.js ↔ database.js (56 CREATE TABLE + bucle de índices copiado) | **Se conserva a propósito** (regla del dueño: duplicado funcional > limpieza arriesgada); hoy sigue actuando de red. Anotada como deuda consciente. El bucle de database.js también se movió al final del archivo para que sus índices no corran antes de sus tablas. |

Extras de la misma familia (sentencias que fallaban en silencio en bases de EVENTO), no
enumerados en el encargo pero necesarios para el objetivo «0 fallos»:

- `idx_session_guests_seat` (índice único de asientos, P5 v12.44.852) se intentaba ANTES de
  crear `session_guests` y fallaba en TODA base de evento nueva: bases sin la garantía de
  asiento no repetido. MOVIDO al final de `createEventTables` con bandera `faltaGuestType`
  (solo bases nuevas/migradas) y `addColumnIfMissing(session_guests, seat_id)` previo;
  además el CREATE de `session_guests` ahora incluye `seat_id`. La huella del evento gana
  ese índice (intencional).
- 3 índices muertos en la lista de `createEventTables` sobre tablas que NO existen en bases
  de evento (`idx_raffle_spins_raffle` → raffle_spins, `idx_proposals_event_status` →
  proposals, `idx_password_resets_code_used` → password_resets): jubilados comentados. La
  huella no cambia (nunca llegaron a crearse).
- `plugins` forEach de ALTERs duplicados en schema.js/database.js → `addColumnIfMissing`.
- `defaultAiPolicies` de database.js y `uuidv4` global quedan con `eslint-disable` + motivo
  (regla no-borrar).

Confirmación pedida sin cambio: `database.js:33` fija `user_version = 339` en cada carga de
la maestra y `database-manager.js` usa 338 (2 lugares, líneas 1093/1101) en bases de evento;
sigue sin relación con ninguna tabla de migraciones. NO se tocó.

## Archivos tocados (todos dueños)

1. `src/utils/schema.js` — ayudante `addColumnIfMissing` (+export), `consent_logs`, seed IA
   reubicado, ALTERs idempotentes (118), mudanzas OTP/bio/… y `tenant_id` jubilado, bucle de
   índices al final de initSchema, `_migrations` unificada (forma INTEGER), auto-reparación
   jubilada.
2. `database.js` — importa el ayudante, seed IA jubilado comentado, ALTERs idempotentes
   (27 + 6 de plugins), bucle de índices al final del archivo, auto-reparación jubilada +
   `quick_check`, eslint-disable documentados.
3. `src/utils/database-manager.js` — copia local del ayudante, 5 ALTER idempotentes, M14
   (pragmas fuera de transacción), `idx_session_guests_seat` reubicado (+ seat_id en CREATE),
   3 índices muertos jubilados, M2 (`logger.debug` en `eventDatabaseExists` y
   `getEventConnection`).
4. `src/utils/migrate.js` — CREATE de `_migrations` jubilado comentado (sede única: schema.js).
5. `tests/hardening-esquema-2026-12-30.test.js` — NUEVO (14 pruebas).
6. Movidos con `mv` (no eran llamados por nada): `scripts/run_migrations.js`,
   `scripts/migrations_catchup.js`, `scripts/create_indexes.js` → `docs/legacy/scripts/`;
   `migrations/002_f4_features.js` → `docs/legacy/migrations/`.
7. NUEVOS: `docs/legacy/scripts/README.md`, `migrations/README.md`, esta nota.

NO tocados (recordatorio del encargo): `src/routes/**` (compliance.routes.js y
events.routes.js intactos), `src/utils/logger.js`, ningún otro test.

## Evidencia

Prueba nueva `tests/hardening-esquema-2026-12-30.test.js` (Jest, carpeta de datos temporal):

- ROJO (antes de arreglar, huella ya corregida para comparar el mismo estado): 11 fallan /
  3 pasan — consent_logs no existe; 1ª y 2ª carga con fallos de SQL; `[SEED] Error` y
  «auto-reparación» en consola; creación de base de evento con fallos; `_migrations` TEXT;
  falta `idx_session_guests_seat`. Evidencia completa en `/tmp/fase4-rojo.txt`.
- Intermedios durante los arreglos: capturó ALTERs adelantados de guests (explotaban al
  quitar el try), los 6 ALTER de plugins, `groups.tenant_id` (+1 columna no intencional →
  jubilada) y `seat_id` faltante para el índice de asientos.
- VERDE final (`/tmp/fase4-verde.txt`): `Tests: 14 passed, 14 total`.

```
$ npx eslint database.js src/utils/schema.js src/utils/database-manager.js \
    src/utils/migrate.js tests/hardening-esquema-2026-12-30.test.js
(sin salida: 0 problemas)

$ node --check database.js && node --check src/utils/schema.js \
  && node --check src/utils/database-manager.js && node --check src/utils/migrate.js
NODE --CHECK OK (4 archivos)
```

Regresión del encargo (Paso 4), con `DATA_PATH` temporal:

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/backend.test.js \
  tests/setup.test.js tests/session-manager.test.js tests/hardening-events-2026-12-28.test.js \
  tests/hardening-undo-2026-12-28.test.js tests/hardening-fase3-integracion-2026-12-29.test.js \
  --runInBand; rm -rf "$D"
Test Suites: 6 passed, 6 total
Tests:       163 passed, 163 total
```

Paso 3 — la base «vieja» (`/tmp/fase4-base-vieja/`, creada el 2026-12-30 01:49 con el código
de ANTES: evento `evt-viejo-2026` con `has_own_db=1`, categoría VIP, invitado `guest-viejo-1`
con check-in 1, marcador en settings) abierta con el código NUEVO:

```
EVENTO: {"id":"evt-viejo-2026","name":"Evento Viejo F4","has_own_db":1}
MARCADOR settings: ok
INVITADO: {"id":"guest-viejo-1","name":"Ana Vieja","checked_in":1,...}
CATEGORIAS: 1
SENTENCIAS QUE FALLARON al abrir base vieja (maestra + evento): 0
consent_logs disponible en maestra vieja (tabla nueva, 0 filas): 0
RESULTADO: TODO INTACTO, 0 FALLOS
```

Diff de huellas (base nueva ANTES vs DESPUÉS; total 163 líneas de diff, todo explicado):
`_migrations.id` TEXT→INTEGER y notnull 0→1 (M6, definición única); tabla `consent_logs`
completa (9 columnas) + `idx_consent_guest` + `idx_consent_event` (general: 112→113 tablas,
137→139 índices); en la base de evento solo `idx_session_guests_seat` (69→70 índices).
Ningún otro cambio de tablas, columnas o índices.

## Pendiente / para el coordinador

1. **`src/routes/compliance.routes.js:398-422`** (no es mío): retirar el bloque de creación
   de `consent_logs` (el DDL ya vive en schema.js). OJO: el mismo bloque siembra la
   clasificación C-4 (`data_classification` fila guests.dietary_notes, dato sensible) con
   `INSERT OR IGNORE` — si se retira el try entero, esa fila dejará de sembrarse en bases
   nuevas (la huella contaba 24 filas). Decidir: mover ese INSERT a schema.js o dejarlo en
   el router fuera del try de la tabla. El router sigue usando `consent_logs` y su
   `CREATE TABLE IF NOT EXISTS` es inofensivo mientras tanto.
2. **Version bump** (12.44.859 → 12.44.860), commit, tag y Redeploy: del coordinador
   (prohibido cualquier git de escritura para este agente).
3. `server.js:531` sigue llamando a `migrate.runPending()`; `src/utils/migrate.js` quedó
   vivo y con sede única de datos en schema.js. Si algún día se jubila migrate.js, recordar
   que `migrations/` ya no tiene `002` (movida a docs/legacy).
4. El índice único de asientos solo se crea en bases de evento NUEVAS (condición
   `faltaGuestType`, como el comportamiento previo). Las ~128 bases de evento antiguas que
   recibieron `seat_id` por apertura NO tienen el índice; si se quiere backfill, es una
   tarea aparte (requiere revisar duplicados históricos).

## Cosas raras vistas sin tocar

- `tests/setup-env.js` + `.env` del repo aportan `ENCRYPTION_KEY` en los tests: database.js
  registra «✓ Passwords SMTP/IMAP encriptadas en reposo» al cargar (no-op sin cuentas).
- `getEventConnection` mantiene un `db.pragma('user_version = 338')` informativo; la maestra
  usa 339 desde `database.js:33`. Sin relación con `_migrations` (confirmado, sin tocar).
- `ensureEventPreRegistrations` (schema.js) y los ALTER del bloque de migraciones globales
  de `getEventConnection` (status/category_id/waitlist…, con guard PRAGMA) quedaron como
  están: idempotentes o fuera del arranque instrumentado.
- Los 3× «[SEED] Politica IA creada» del primer arranque ahora salen de schema.js vía
  `logger.info` (una sola vez, tras crear la tabla). Si se prefiere silenciar en producción,
  sería un cambio aparte.
