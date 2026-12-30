# Herramientas de publicación y validación (`scripts/qa`)

Ciclo de cada versión de Check. Todo se ejecuta en el equipo local; GitHub solo guarda código.

| Paso | Comando | Qué hace |
|------|---------|----------|
| 1. Compuerta | `NODE_ENV=test npx jest --passWithNoTests --testPathIgnorePatterns='/tests/e2e.test.js\|/tests/load.test.js' --runInBand` + `npx eslint <.js tocados>` | Suite completa en serie y estilo antes de nada |
| 2. Versión | `node scripts/bump-version.js` (antes: `… --dry-run` para ver qué tocaría) | Sube el último dígito en todas las referencias. Desde la v12.44.858 cubre también `public/js/i18n.js` y `public/js/modules/app-theme.js` y barre cualquier `?v=X.Y.Z` de `public/js` |
| 3. Prueba con navegador (local) | `scripts/qa/local-up.sh` → `node scripts/qa/validate-browser.js http://127.0.0.1:3999` → `node scripts/qa/validate-browser-fase1.js http://127.0.0.1:3999` → `scripts/qa/local-up.sh stop` | Levanta una copia con datos temporales y recorre la interfaz con Chrome real (Fase 0 y Fase 1 de la auditoría) |
| 3b. Prueba por API (local) | tokens por `POST /api/login` con el usuario del seed → `BASE=http://127.0.0.1:3999 ADMIN_TOKEN=… PROD_TOKEN=… node scripts/qa/validate-api-fase1.js` | Lo que el navegador no llega a ver (caché, transacciones, conteos en la base) |
| 4. Publicación | `git commit`, `git tag vX.Y.Z`, `git push origin main vX.Y.Z` | — |
| 5. Despliegue | `scripts/qa/deploy.sh <versión-anterior> <versión-nueva>` (antes: `… --dry-run` para ensayar sin tocar el servidor). Para un segundo commit dentro de la misma versión: `scripts/qa/deploy.sh <versión> HEAD` | Compuerta de sintaxis y carga de routers → respaldo del código y de las bases → copia solo lo cambiado (nunca `docker-compose.yml`) → compara huellas → reinicia y espera "sano" |
| 5b. Si cambian dependencias o Dockerfile | `scripts/qa/deploy.sh <anterior> <nueva> --sin-reiniciar` → `scripts/qa/rebuild-image.sh <nueva> --dry-run` → `scripts/qa/rebuild-image.sh <nueva>` | Copiar y reiniciar **no basta**: las dependencias viven en un volumen que tapa el de la imagen. El segundo guion guarda la imagen actual, reconstruye con la plantilla del servidor (la app sigue corriendo), renueva el volumen y recrea el contenedor |
| 6. Validación en vivo | los guiones de API (`validate-api.js`, `validate-api-fase1.js`, `validate-api-fase2.js`) con tokens acuñados dentro del contenedor, y los de navegador (`validate-browser.js`, `validate-browser-fase{1,2,3}.js https://chek.smarteventos.co <seed>`), con un minuto entre ellos | Contra producción, con datos de prueba. La versión esperada se toma de `package.json` |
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
  Se usó por primera vez el 29-dic-2026 (v12.44.858). Su parte automática se detuvo ese día por dos gazapos
  propios (una «ñ» en un nombre de variable, y pedir la versión nueva antes de cambiar el contenedor) y el
  cambio se hizo a mano; quedó corregido y su ensayo (`--dry-run`) probado contra producción.
- `validate-browser-fase3.js` — 27 comprobaciones en navegador real: librerías auto-alojadas (cargan desde
  `/vendor`, aviso con su estilo, PDF real con tabla), portal del asistente sin sesión, **enlace del kiosco de la
  tarjeta de Ajustes** (A25) y, desde el hallazgo A27: el **billete digital dibuja su código y ese código se lee** con
  el lector del kiosco, el **kiosco lee una credencial por cámara y registra la entrada**, el panel tiene generador de
  códigos propio, la página pública carga el mapa sin CDN, y consola sin avisos de la política de contenido.
  La prueba de cámara usa la cámara fingida del navegador: necesita **ffmpeg** en el equipo (fabrica un vídeo con
  el código) y ningún permiso real. Da de alta un asistente y lo borra al final.
- `tests/hardening-qr-2026-12-29.test.js` — 20 pruebas del hallazgo A27: ninguna página servida carga librerías de
  fuera (salvo las fuentes de Google), las dos direcciones que daban 404 no vuelven, el código QR nunca más se pide
  a un tercero, las copias de `public/vendor` son exactas (huella), el generador propio (`check-qr.js`) produce
  matrices válidas con UTF-8, cada página carga su librería antes del código que la usa, y git guarda estas
copias byte a byte (`public/vendor/** -text` en `.gitattributes`).
- `tests/hardening-fase3-integracion-2026-12-29.test.js` — 7 pruebas del hallazgo A23 (la base general creada desde
  cero no tenía `sessions.stream_url`; crear o editar una sesión de un evento sin base propia respondía 500).
- `tests/hardening-fase3-servidor-2026-12-29.test.js` — 10 pruebas sobre el servidor real arrancado aparte: `/vendor`,
  licencias, política de contenido, Redis solo si está configurado (A24), planificador de respaldos, y **ningún
  enlace que el panel construye lleva a la pantalla de acceso** (A25). `QA_APPJS=<otro app.js>` la repite contra
  otra copia (así se vio fallar con la anterior).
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
- **Los enlaces se dan por buenos abriéndolos en el navegador.** El servidor responde la pantalla de acceso a cualquier
  dirección de página que no encuentra, así que un enlace roto «funciona» (HTTP 200) y solo se ve al abrirlo. Las páginas
  públicas viven en `/html/pages/…` o en rutas tipo `/<algo>/kiosko`, `/<algo>/portal` (ver `src/routes/index.js`).
  Así se encontró A25: el enlace del kiosco de Ajustes llevaba al acceso. `tests/hardening-fase3-servidor` revisa ahora
  todos los enlaces que `app.js` arma con `window.location.origin`.
- **`validate-api-fase2.js` cierra la sesión del token de administrador al final** (prueba del cierre de sesión): cada
  corrida necesita tokens nuevos, y va después de los guiones que usan ese mismo token. Y no hagas accesos a mano entre
  guiones: también gastan el tope de 5 por minuto.
- **Para cambiar imagen y código a la vez, construir primero.** Con `deploy.sh --sin-reiniciar` los archivos nuevos
  quedan en el servidor mientras el proceso viejo sigue corriendo; si la imagen se construye después, hay varios
  minutos de archivos nuevos con servidor viejo. Orden que evitó eso el 29-dic: respaldar y copiar solo
  `package.json`, `package-lock.json`, `Dockerfile` y `.dockerignore` → `docker compose build` (la app sigue
  corriendo) → `deploy.sh … --sin-reiniciar` → `rebuild-image.sh` (la construcción ya está en caché: segundos).
- **La imagen anterior se guarda ANTES de construir.** Al construir con la misma etiqueta, la imagen vieja queda sin
  nombre y el almacén del servidor la retiró: no hubo vuelta atrás instantánea, solo por reconstrucción desde los
  respaldos. `rebuild-image.sh` guarda ahora la imagen que **usa** el contenedor y aborta si no puede.
- **`deploy.sh` copia lo que hay en el árbol de trabajo**, aunque la lista salga de las etiquetas: no edites archivos
  versionados entre la etiqueta y el despliegue (los guiones de `scripts/qa/` sí, quedan fuera de la copia).
- **Las licencias viajan.** `deploy.sh` excluye los `.md`… excepto `public/vendor/` (la imagen se construye en el
  servidor con lo que allí haya, y las licencias MIT deben ir con las librerías). Los archivos retirados del repo se
  respaldan y se quitan del servidor; `docker-compose.yml` nunca se toca.
- **Guiones de consola:** nombres de variable sin «ñ» ni acentos (`OLD_tamano`, no `OLD_tamaño`); con
  `docker exec -e`, cada variable con su propio `-e` (`-e MODE=create -e QA_USER=…`, no `-e MODE=create QA_USER=…`).
  `qa-user.js` no devuelve la contraseña: para los guiones de navegador usa después `qa-pass.js`.
- **Datos de ensayo cuyo dueño es `10001`:** tu usuario no puede borrarlos; usa un contenedor como root
  (`docker run --rm -v ./data:/d node:22-slim rm -rf /d/* /d/.[!.]*`), nunca `sudo` ni `rm -rf` a ciegas.
  Los contadores de los topes viven en el proceso: `docker restart` del contenedor de ensayo los vacía.
- **Para detener procesos de prueba, por su identificador** (`kill <pid>`), nunca con `pkill -f` o «el primero de la
  lista»: en esta fase se mató por error un proceso de prueba de otro agente.
- **Una página puede «cargar» con una librería rota.** El kiosco abría bien y su lector no funcionaba: la librería
  venía de una dirección que da 404 y el navegador la bloqueaba sin más ruido que una línea de red. Al validar una
  página, mira también sus **peticiones fallidas** (`page.on('requestfailed')`), no solo la consola. Así apareció A27.
- **Las esperas no deben dar por bueno el estado inicial.** El kiosco nace con el título fijo «Kiosko | Check Pro» y el
  texto «Cargando evento…»: una espera que solo pide «título que empiece por Kiosko y nombre no vacío» se cumple al
  instante, antes de que llegue el evento (en local pasaba por milisegundos y en producción no). Excluye siempre el
  texto de carga.
- **Lo rápido hay que observarlo, no ir a mirarlo después.** El lector del kiosco lee, registra y recoge el vídeo en
  menos de un segundo, y la pantalla de bienvenida dura 5 s: registrar los hechos con un `MutationObserver` desde
  antes de pulsar. Con la cámara fingida, el código va pequeño y centrado (la ventana de lectura solo ve el centro).
- **Cuando una cabecera no cambia, busca quién la escribe de verdad.** Helmet fijaba la política de permisos, pero
  `securityHeaders` (`src/middleware/csrf.js`) la reescribía después: el arreglo puesto junto a helmet no hacía nada.
  `curl -sI <página> | grep -i permissions-policy` dice la verdad.

## Fase 4 (v12.44.859): esquema, bitácora, frontal y residuos

- `validate-api-fase4.js` — 35 comprobaciones por API: rutas (registro por alias, página jubilada, cabeceras, política de
  contenido), base propia obligatoria, los tres códigos del kiosco, el álbum (foto a 1920 px sin metadatos **y servida por
  su dirección**), exportaciones sin celdas-fórmula, estadísticas que cuentan la base del evento, textos legales, marca del
  evento saneada, webhook de despliegue desactivado, topes de registro y de acceso, y limpieza sin filas huérfanas.
- `validate-browser-fase4.js` — 29 comprobaciones en navegador real: fuentes propias (letra e iconos medidos), textos legales
  que sobreviven a la recarga, un clic = una ejecución, «Ver código QR» que se lee, nombres como texto, exportaciones
  (CSV y **Excel de verdad**), kiosco leyendo billete digital y portal por cámara, **networking por cámara en el portal**,
  registro público con la marca saneada, `/algo/registro`, consola limpia.

Cómo se montó el ensayo (siguiendo la receta de la Fase 3, arriba): directorio con el código sin `node_modules`, `.git`,
`data`, `.env`; `.env` de prueba generado al vuelo con `HOST_PORT=3998`; `docker compose -p checkensayo up -d --build`;
siembra dentro del contenedor (`local-seed.js` con `root = '/usr/src/app'`); tokens con `POST /api/login` (campo `username`).

Reglas que dejó esta fase (cada una salió de un tropiezo real):

- **La suite ya se basta sola y no toca `data/`.** `tests/setup-env.js` (que corre antes de cada prueba) fija valores de
  PRUEBA (`JWT_SECRET`, `ENCRYPTION_KEY`) y, si nadie fijó `DATA_PATH`, una carpeta temporal que `tests/teardown-env.js`
  borra al terminar. Antes, sin el `.env` del desarrollador la suite moría en el arranque, y lanzada a secas corría sobre
  la base de desarrollo. Para varias suites a la vez, fija una `DATA_PATH` distinta a cada una.
- **Una fuente no se carga hasta que algo la usa.** `document.fonts.check()` daba «no cargada» en la pantalla de acceso
  (donde no hay iconos) y también en el panel, porque la familia de iconos está declarada dos veces (subconjunto de las
  páginas y del panel) y la declaración pisada no se carga nunca. Lo que dice la verdad: medir cada icono (con la fuente
  ocupa UN cuadro del tamaño de su letra; sin ella se ve la palabra) y ver en `performance` que el `.woff2` se pidió.
- **Las páginas de móvil se prueban con tamaño de móvil.** El lector del portal arrancaba bien pero no decodificaba: con
  el ancho de un escritorio el vídeo se estira a más de 1200 px y su ventana de lectura (250 px) no cubre el código de la
  cámara fingida. Con `viewport: { width: 390, height: 844 }` lee a la primera.
- **`App.openEventConfig(id)` abre el EVENTO, no su configuración**: a la configuración se llega pulsando «Configuración» en
  el menú (como hacen los guiones de la Fase 1 y 3). Saltando directo a una pestaña, la pantalla sigue oculta y sus
  botones miden 0×0 (el clic «no entra» sin decir por qué).
- **La casilla «Permitir solicitar cuenta» sólo aparece cuando la pantalla de Usuarios terminó de pintarse**: espera a que
  su contenedor no tenga `hidden` (`waitForFunction`), no un tiempo fijo.
- **Un aviso del portal es un cuadro de diálogo DESPUÉS de la respuesta del servidor**: espera esa respuesta (o el aviso,
  o 30 s). Una espera por texto se cumple al instante con texto que ya estaba en pantalla.
- **`fetch()` sobre una imagen `data:` lo prohíbe la política de contenido** (y con razón): para leer una imagen incrustada
  en la página, decodifícala con `atob`. Ese `fetch` fallido además ensuciaba la consola que revisa el último paso.
- **Los topes cuentan también las llamadas hechas a mano.** Cinco accesos para sacar tokens justo antes del guion
  hicieron parecer que el tope era de 5. El guion espera ahora 61 s antes de medirlo; y de todas formas reinicia el
  contenedor de ensayo antes de una ronda.
- **El conteo de filas dentro del contenedor de ensayo se pregunta dentro**: `QA_CONTAINER=check-app` en
  `validate-api-fase4.js`. La carpeta de datos es del usuario del contenedor y desde el equipo da «permiso denegado».
- **Lo que la prueba planta, lo ignora la revisión de consola**: los nombres-trampa (`__xss`) acaban en direcciones de
  archivo que no existen (404 esperado).
- **Las listas de la aplicación tienen copia en el navegador**: tras cambiar algo por fuera (por API), fuerza la recarga
  (`App.loadEvents(true)`). Y ojo con `loadEvents(false)`: era justo el camino del fallo «evento borrado que reaparece».
- **Abrir una base en solo lectura deja a su lado `-wal` y `-shm`** (SQLite no puede hacer el cierre limpio). Ver 302 de
  estos archivos desaparecer de `data/events` **no es que se borren bases**: son los borradores que SQLite recoge cuando
  la aplicación abre y cierra esas bases. Comprueba siempre el conjunto de `.db` antes y después, no el total de archivos.
- **Al comparar dos listas de archivos, normaliza los sufijos en las dos.** Un cruce entre `id.db` e `id` dio «0
  coincidencias» falso y hizo parecer que 151 bases no tenían cuerpo.
- **Antes de levantar un ensayo, mira quién ocupa el puerto** (`ss -ltnp | grep :3998`): hubo que detener un servidor de
  un ensayo anterior que llevaba horas vivo (por su pid exacto).
- **No corras la suite de jest mientras corren guiones de navegador**: sus esperas son sensibles a la carga (el lector del
  kiosco falló una vez por esto y pasó las otras cuatro).
