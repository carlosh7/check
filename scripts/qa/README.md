# Herramientas de publicación y validación (`scripts/qa`)

Ciclo de cada versión de Check. Todo se ejecuta en el equipo local; GitHub solo guarda código.

| Paso | Comando | Qué hace |
|------|---------|----------|
| 1. Compuerta | `NODE_ENV=test npx jest --passWithNoTests --testPathIgnorePatterns='/tests/e2e.test.js\|/tests/load.test.js' --runInBand` + `npx eslint <.js tocados>` | Suite completa en serie y estilo antes de nada |
| 2. Versión | `node scripts/bump-version.js` (antes: `… --dry-run` para ver qué tocaría) | Sube el último dígito en todas las referencias. Desde la v12.44.858 cubre también `public/js/i18n.js` y `public/js/modules/app-theme.js` y barre cualquier `?v=X.Y.Z` de `public/js` |
| 3. Prueba con navegador (local) | `scripts/qa/local-up.sh` → `node scripts/qa/validate-browser.js http://127.0.0.1:3999` → `node scripts/qa/validate-browser-fase1.js http://127.0.0.1:3999` → `scripts/qa/local-up.sh stop` | Levanta una copia con datos temporales y recorre la interfaz con Chrome real (Fase 0 y Fase 1 de la auditoría) |
| 3b. Prueba por API (local) | tokens por `POST /api/login` con el usuario del seed → `BASE=http://127.0.0.1:3999 ADMIN_TOKEN=… PROD_TOKEN=… node scripts/qa/validate-api-fase1.js` | Lo que el navegador no llega a ver (caché, transacciones, conteos en la base) |
| 4. Publicación | `git commit`, `git tag vX.Y.Z`, `git push origin main vX.Y.Z` | — |
| 5. Despliegue | `scripts/qa/deploy.sh <versión-anterior> <versión-nueva>` (antes: `… --dry-run` para ensayar sin tocar el servidor) | Compuerta de sintaxis y carga de routers → respaldo del código y de las bases → copia solo lo cambiado (nunca `docker-compose.yml`) → compara huellas → reinicia y espera "sano" |
| 5b. Si cambian dependencias o Dockerfile | `scripts/qa/deploy.sh <anterior> <nueva> --sin-reiniciar` → `scripts/qa/rebuild-image.sh <nueva> --dry-run` → `scripts/qa/rebuild-image.sh <nueva>` | Copiar y reiniciar **no basta**: las dependencias viven en un volumen que tapa el de la imagen. El segundo guion guarda la imagen actual, reconstruye con la plantilla del servidor (la app sigue corriendo), renueva el volumen y recrea el contenedor |
| 6. Validación en vivo | `scripts/qa/validate-api.js`, `scripts/qa/validate-api-fase1.js`, `scripts/qa/validate-browser.js https://chek.smarteventos.co <seed>` y `scripts/qa/validate-browser-fase1.js https://chek.smarteventos.co <seed>` | Contra producción, con datos de prueba. La versión esperada se toma de `package.json` |
| 7. Limpieza | borrar los eventos de prueba y los usuarios `qa-*@test.local`; `qa-state.js` para la foto final | Producción debe quedar como estaba |
| — Comprobación de la compuerta | `scripts/qa/test-deploy-gate.sh` | Demuestra que el despliegue aborta con archivos rotos |

Los guiones de validación toman la versión esperada de `package.json` (salvo que se indique `EXPECT=`), así que
no hay que editarlos en cada subida.

Ayudas que se ejecutan **dentro del contenedor** (`ssh contabo "sudo -n docker exec -i -e VAR=… check-app node -" < archivo`):
`predeploy-snapshot.js`, `mint-token.js` (`MINT_USER`), `qa-user.js` (`MODE=create|delete QA_USER=qa-…@test.local QA_ROLE=`),
`qa-pass.js`, `qa-guest.js` (`MODE=get|set-unsub|list-orphans` — este último recorre todas las tablas de la maestra con
`event_id`) y `qa-state.js` (foto de solo lectura: versión, eventos, usuarios por estado, usuarios de prueba).

El `<seed>` es un JSON local (`scripts/qa/.seed.json`, fuera del repositorio) con `{ adminEmail, adminPass, eventId, kioskToken }`
de un usuario y un evento **de prueba**. `local-up.sh` lo genera para local; para producción se escribe a mano con
permiso 600 y se borra al terminar.

Reglas aprendidas por las malas (28/12/2026):

- **Nunca "el primero" en producción.** En la franja de pendientes, en las tablas y en cualquier lista puede haber
  filas que no son de la prueba. Los guiones localizan por identificador y comprueban que **ningún otro registro
  cambia** durante la prueba (véase `validate-browser-fase1.js`, paso 2h).
- Lo que se pasa a `page.waitForFunction` se ejecuta **dentro del navegador**: no puede usar variables del guion
  (se le pasan como argumento). Y sus esperas sondean por tiempo (`polling`), porque el navegador deja de pintar
  una pestaña que acaba de volver a primer plano.
- Los avisos del panel se cierran solos a los 3 s; para comprobarlos se registra lo que pide mostrar (`espiarAvisos`).
- En las pruebas automáticas la caché **no está arrancada**: una prueba que dependa de ella debe arrancarla con
  `cache.init(new NodeCache(...), { redis: false })` o dará verde sin reproducir nada.

## Fase 2 (v12.44.857): registro, acceso, permisos por dueño y rutas públicas

- `validate-api-fase2.js` — 38 comprobaciones por API: registro con desafío anti-robots e interruptor, mensajes del acceso,
  bloqueo por cuenta, estado de los límites, y permisos por dueño en encuestas, clientes, Google y pagos. Limpia todo al final.
- `validate-browser-fase2.js` — 18 comprobaciones en navegador real: «Solicitar acceso» (desafío vacío, malo y bueno),
  casilla «Permitir solicitar cuenta», registro apagado en la pantalla de acceso y páginas públicas sin sesión.

Reglas que dejó esta fase (cada una salió de un tropiezo real):

- **Los topes cuentan también para los guiones.** Entrar, registrarse y consultar el estado del registro comparten un tope
  general de **50 cada 15 minutos por dirección**, además del de 5 accesos por minuto y 10 registros por hora. En
  producción cabe **una pasada** de cada guion cada 15 minutos; los guiones esperan solos los topes cortos, pero no
  repitas a mano. En local reinicia la instancia (`local-up.sh stop` + `local-up.sh`) para vaciar los contadores.
- **Lo público se prueba SIN token y con el montaje real.** Los routers de `/api/events` se montan en cadena y el
  guardia del primero corta lo que venga detrás. Probar cada router solo (o con token de administrador) no lo detecta:
  por eso la página pública llevaba un mes respondiendo «Token requerido» (hallazgo A22). Cualquier router nuevo bajo
  `/api/events` debe usar `authSalvoRutasPublicas()` de `src/middleware/event-public-routes.js`.
- **Una pantalla se da por buena cuando se ha visto en navegador.** El código puede estar bien y la pantalla rota:
  un identificador equivocado, una marca que anula los clics o un campo obligatorio que el formulario no enviaba
  hicieron que «Solicitar acceso» no funcionara aunque sus pruebas por API pasaran.
- `validate-api.js` (Fase 0) solo sirve completo en producción: desde la comprobación 10 trabaja por `ssh contabo`.
  En local se queda en la 9 y corta con «fetch failed»; no es un fallo de la aplicación.
- Cuando varios agentes trabajan a la vez en el mismo árbol, **nadie usa `git stash`, `git checkout` ni `git reset`**:
  guardan o cambian el árbol completo, incluido el trabajo de los demás. Para comparar «sin mi cambio» se copia el
  archivo a `/tmp`, se edita, se prueba y se restaura comparando la huella (`md5`).

Requisitos: `playwright` (ya en devDependencies) y Google Chrome en el equipo. Ningún script guarda secretos.

## Fase 3 (v12.44.858): dependencias, imagen, librerías auto-alojadas, puerto y plantilla única

- `rebuild-image.sh` — reconstruye la imagen en el servidor y renueva el volumen de dependencias (arriba, paso 5b).
- `tests/hardening-fase3-integracion-2026-12-29.test.js` — 7 pruebas del hallazgo A23 (la base general creada desde
  cero no tenía `sessions.stream_url`; crear o editar una sesión de un evento sin base propia respondía 500).
- `tests/hardening-vendor-2026-12-29.test.js`, `tests/hardening-port-2026-12-29.test.js` — lo de los paquetes de esta fase.

Reglas que dejó esta fase:

- **La imagen se prueba antes de ir al servidor, con la misma plantilla.** En el Docker local: un directorio de ensayo
  con el código (sin `node_modules`, `.git`, `data`, `.env`), la `docker-compose.yml` del repo y un `.env` de prueba
  generado al vuelo (claves con `openssl rand -hex 32`, nunca las reales). El dueño de `./data` debe ser `10001`
  (`docker run --rm -v ./data:/d node:22-slim chown -R 10001:10001 /d`). Se levanta con `docker compose -p <otro nombre>
  up -d --build` y `HOST_PORT=<puerto libre>` en el `.env`; se comprueba salud, versión y que el puerto solo sale en
  `127.0.0.1`. Después se le pueden correr los guiones de API: se siembra **dentro del contenedor** (copia de
  `local-seed.js` con `root = '/usr/src/app'` por `docker exec -i check-app node -`), los tokens se sacan con
  `POST /api/login` contra ese puerto (el guion `mint-token.js` firma con el secreto del `.env` del equipo, que no vale
  allí) y `QA_DATA_DIR` apunta a la carpeta `data` del ensayo en el equipo.
- **Dos guiones seguidos comparten los topes.** El de 5 accesos o registros por minuto es por dirección: si el final de
  uno y el principio del siguiente caen en el mismo minuto, el segundo recibe un 429 que no es de la aplicación
  (pasó con Fase 1 → Fase 2 en el mismo minuto). Deja pasar un minuto entre guiones, o reinicia la instancia.
- **Una suite verde puede deberse a la historia de la base local.** La suite completa usa `data/` del equipo, que arrastra
  años de reparaciones. Correrla sobre una copia limpia del repo destapó A23: una columna que solo tenía el esquema de
  las bases de evento. Antes de cerrar una fase, pásala también con `DATA_PATH` recién creado o sobre una copia limpia.
