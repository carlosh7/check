# Herramientas de publicación y validación (`scripts/qa`)

Ciclo de cada versión de Check. Todo se ejecuta en el equipo local; GitHub solo guarda código.

| Paso | Comando | Qué hace |
|------|---------|----------|
| 1. Compuerta | `NODE_ENV=test npx jest --passWithNoTests --testPathIgnorePatterns='/tests/e2e.test.js\|/tests/load.test.js' --runInBand` + `npx eslint <.js tocados>` | Suite completa en serie y estilo antes de nada |
| 2. Versión | `node scripts/bump-version.js` | Sube el último dígito en todas las referencias. **Ojo:** no toca `public/js/i18n.js` (línea del `?v=`) ni `public/js/modules/app-theme.js` (import de `Theme.js?v=`): se cambian a mano |
| 3. Prueba con navegador (local) | `scripts/qa/local-up.sh` → `node scripts/qa/validate-browser.js http://127.0.0.1:3999` → `node scripts/qa/validate-browser-fase1.js http://127.0.0.1:3999` → `scripts/qa/local-up.sh stop` | Levanta una copia con datos temporales y recorre la interfaz con Chrome real (Fase 0 y Fase 1 de la auditoría) |
| 3b. Prueba por API (local) | tokens por `POST /api/login` con el usuario del seed → `BASE=http://127.0.0.1:3999 ADMIN_TOKEN=… PROD_TOKEN=… node scripts/qa/validate-api-fase1.js` | Lo que el navegador no llega a ver (caché, transacciones, conteos en la base) |
| 4. Publicación | `git commit`, `git tag vX.Y.Z`, `git push origin main vX.Y.Z` | — |
| 5. Despliegue | `scripts/qa/deploy.sh <versión-anterior> <versión-nueva>` (antes: `… --dry-run` para ensayar sin tocar el servidor) | Compuerta de sintaxis y carga de routers → respaldo del código y de las bases → copia solo lo cambiado (nunca `docker-compose.yml`) → compara huellas → reinicia y espera "sano" |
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
