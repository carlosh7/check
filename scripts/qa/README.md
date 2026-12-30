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
| 6. Validación en vivo | los guiones de API (`validate-api.js`, `validate-api-fase1.js`, `validate-api-fase2.js`) con tokens acuñados dentro del contenedor, y los de navegador (`validate-browser.js`, `validate-browser-fase{1,2,3}.js https://chek.smarteventos.co <seed>`), con un minuto entre ellos. Respaldos: `validate-respaldos.js` (sólo lecturas; con `QA_MACBOOK=1` mira también la copia externa) | Contra producción, con datos de prueba. La versión esperada se toma de `package.json` |
| 7. Limpieza | borrar los eventos de prueba y los usuarios `qa-*@test.local`; `qa-state.js` para la foto final | Producción debe quedar como estaba |
| — Comprobación de la compuerta | `scripts/qa/test-deploy-gate.sh` | Demuestra que el despliegue aborta con archivos rotos |

Los guiones de validación toman la versión esperada de `package.json` (salvo que se indique `EXPECT=`), así que
no hay que editarlos en cada subida.

Ayudas que se ejecutan **dentro del contenedor** (`ssh contabo "sudo -n docker exec -i -e VAR=… check-app node -" < archivo`):
`predeploy-snapshot.js`, `mint-token.js` (`MINT_USER`), `qa-user.js` (`MODE=create|delete QA_USER=qa-…@test.local QA_ROLE=`),
`qa-pass.js`, `qa-guest.js` (`MODE=get|set-unsub|list-orphans` — este último recorre todas las tablas de la maestra con
`event_id`), `qa-state.js` (foto de solo lectura: versión, eventos, usuarios por estado, usuarios de prueba) y
`qa-backup.js` (`RESTORE=1` para probar además una restauración real; lo llama `validate-respaldos.js`).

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

## A34/A35 (v12.44.860): la dirección real del visitante, los topes y los avisos del cuestionario

Salió de la validación EN VIVO de la Fase 4 en producción: el paso 26 del guion de la API (el 11.º y el 12.º
acceso fallido desde una misma dirección deben recibir 429) no se cumplía — y resultó ser un fallo de verdad.

- **A34 — la dirección del cliente era la de un nodo de Cloudflare.** El servidor confiaba en UN salto (su nginx);
  como por delante está Cloudflare, `req.ip` era el nodo por el que entró la petición, repartido entre unos cinco.
  Los topes por dirección quedaban varios veces más holgados y la auditoría guardaba direcciones de Cloudflare.
  Ahora sólo se cree en el salto propio (redes privadas) y, detrás de él, en los rangos publicados de Cloudflare
  (`src/middleware/trust-proxy.js`, que renueva la lista al arrancar).
- **A34 (parte 2) — los topes por dirección había que volver a dimensionarlos.** Al cumplirse de verdad, la gente
  de un evento detrás de una misma dirección (el kiosco, los asistentes en el Wi‑Fi del recinto) se quedaba sin
  baliza: el tope de códigos de acreditación admitía 20 por cuarto de hora. Suben y quedan configurables:
  `RATE_LIMIT_GENERAL_MAX` (10 000 → 60 000), `RATE_LIMIT_PUBLIC_MAX` (500/200 → 2 500) y `OTP_RATE_MAX` (20 → 200).
- **A34 (parte 3) — el jugador del cuestionario sondeaba cada 1,2 s siempre**, aunque ya estuviera en el canal de
  tiempo real: ~750 consultas por cuarto de hora por jugador. Ahora, con el canal conectado, sólo una consulta de
  seguridad cada 15 s; si el canal se cae, vuelve al sondeo rápido.
- **A35 — los avisos en tiempo real del cuestionario NUNCA salieron** (desde v12.44.829): el archivo de rutas
  buscaba el servidor de sockets una carpeta más arriba (`require('../../socket')`), y como el fallo queda en un
  «no bloquea», se ocultó tras el sondeo. La partida parecía en vivo por los sondeos, no por los avisos.

Guiones:

- `validate-proxy.js <base> <seed>` — nuevo: tres accesos fallidos (uno sin cabecera y dos con la cabecera de
  dirección fingida) y la bitácora debe apuntar la dirección real del visitante. Repetir si cambian el proxy
  inverso, la red de distribución o `trust-proxy.js`.
- `validate-browser-quiz.js <base> <seed>` — nuevo: partida real con presentador y tres jugadores (dos con canal de
  tiempo real y uno con el canal bloqueado a propósito): cuenta las consultas de estado, mide cuánto tarda la
  pregunta en aparecer y recorre pregunta → respuestas → revelado → marcador → podio. Crea un cuestionario y lo borra.
- `validate-api.js` admite `QA_CONTAINER=<contenedor>` (igual que el de la Fase 4) y reintenta UNA vez sólo si no
  llega respuesta (error de red), nunca ante un 4xx/5xx.

Reglas que dejó esta ronda:

- **Cuando cambie cómo se calcula `req.ip`, revisa TODOS los topes por dirección.** Los cubos anónimos son por
  dirección, y una multitud tras una misma red (un recinto) cuenta como uno solo. Clasifícalos: los caminos que
  exigen sesión cubren por usuario (no cambian); los públicos, por dirección (hay que dimensionarlos para la
  multitud). Aquí: general, invitados, sorteos, encuestas, votaciones y códigos de acreditación.
- **Un «no bloquea» alrededor de un `require` esconde una función muerta.** El aviso del cuestionario falló en
  silencio desde su nacimiento. Un aviso de nivel WARN en la bitácora («notify fallo») era la única pista. La
  prueba 25 de `tests/hardening-trust-proxy-2026-12-30.test.js` comprueba que ninguna ruta busca el módulo de
  sockets por una carpeta que no existe.
- **Antes de frenar un sondeo, demuestra que el canal de inserción funciona.** El sondeo enmascara el fallo. Para
  verlo: registrar las tramas del canal desde Playwright (`page.on('websocket')` → `framereceived`) con hora y
  comprobar que el aviso llega justo tras la acción.
- **Cómo llega la cadena de direcciones en producción** (comprobado en la documentación de Cloudflare y en la
  configuración del nginx del servidor): Cloudflare AÑADE al final la dirección de quien se conecta, y el nginx
  del servidor usa `X-Forwarded-For $proxy_add_x_forwarded_for` (también añade al final). Resultado:
  `<lo fingido…>, <visitante>, <nodo de Cloudflare>`. Por eso el recorrido de derecha a izquierda se salta el nodo,
  encuentra al visitante y ahí se para.
- **Un token de prueba muere cuando un guion posterior cambia la clave de ese usuario de prueba** (el de la Fase 2
  lo hace; es la revocación de tokens funcionando). Saca los tokens AL PRINCIPIO de cada ronda y no los reutilices
  entre rondas. Un token retirado responde «Token requerido» (el texto es equívoco: vale también para uno que ya no vale).
- **Después del guion que gasta el tope de accesos a propósito (API de la Fase 4, 12 intentos), deja ≥65 s antes de
  cualquier guion que inicie sesión** — en el ensayo todo viene de una misma dirección y el siguiente recibía 429 al entrar.
- **Tras una subida rechazada antes de leer el cuerpo (403 del álbum), la conexión queda a medias** y la petición
  siguiente que la reutiliza puede fallar sin respuesta («fetch failed»). Los navegadores reintentan solos; el
  ayudante `req()` de `validate-api.js` imita eso UNA vez, sólo ante error de red.
- **Un guion que sólo apuntaba a producción no sirve para el ensayo.** `validate-api.js` preparaba al invitado de
  prueba dentro del contenedor de producción por SSH; en el ensayo los pasos 10 y 10b daban 404 (y en producción
  la orden caía sobre un invitado inexistente: inofensiva, pero no era lo previsto). Ahora respeta `QA_CONTAINER`.
- **Ninguna versión escrita a mano dentro de una prueba.** La de la Fase 3 tenía `?v=12.44.859` en su patrón y falló
  al subir de versión, sin que nada estuviera roto. Se lee de `package.json`.
- **El «visto en el ensayo» no es opcional.** A35 (los avisos muertos) no lo vio ni la suite ni los guiones de la
  Fase 4: sólo apareció al frenar el sondeo en un navegador real y medir cuánto tardaba la pregunta en llegar.

## A36 (v12.44.861): guardar Configuración ya no borra la fecha del evento

Salió de un paso «mal» del guion de navegador de la Fase 1 en producción, que parecía un fallo del guion y no lo era.

- **Guardar los datos de un evento desde Configuración le borraba la fecha en silencio.** Casi todos los eventos
  tienen la fecha SIN hora («2027-02-14»); el campo de fecha y hora de los formularios del panel no acepta ese valor
  y se mostraba vacío; al guardar se enviaba `date: ""` y el servidor lo aplicaba. Y el registro de cambios anotaba
  la fecha vieja como «nueva» (`d.date || anterior`): el historial decía que no había cambiado nada.
- Arreglo: `valorFechaHora` en `app.js` (sin hora → medianoche) en los cuatro campos de los dos formularios; el
  servidor rechaza una fecha vacía con 400 (la de fin sí se puede retirar); el registro anota lo que quedó en la base.
- `validate-browser-fase1.js` lo comprueba desde ahora (pasos 3b y 3c): el campo muestra la fecha y guardar sin
  cambios la conserva. Para que mida de verdad, el evento de la semilla debe tener fecha **sin hora**.

Reglas que dejó:

- **Un campo `<input type="datetime-local">` sólo acepta «AAAA-MM-DDTHH:mm».** Una fecha sin hora lo deja VACÍO sin
  error; y un formulario que envía `getVal(campo)` manda `""`. Todo campo de ese tipo se rellena con un valor válido.
- **`""` no es `null`: `COALESCE(?, col)` con `""` VACÍA la columna.** En un UPDATE parcial, decide campo por campo qué
  significa vacío (retirar el valor o «no viene») y no dejes que un campo obligatorio se vacíe por un formulario.
- **El registro de cambios se escribe con lo que quedó en la base, leído DESPUÉS del UPDATE** — nunca recalculado con
  `||` sobre lo que venía: un campo vaciado quedaba anotado como «sin cambio» y eso ocultó el fallo.
- **Cuando un paso de guion falle por un dato previo (la fecha del evento de prueba), no lo restaures y sigas:
  pregúntate quién lo cambió.** El registro de cambios y la bitácora de peticiones del servidor (con hora) cuentan la
  historia; aquí llevaron de «falso positivo» a un fallo que afectaba a todos los eventos.
- **En `app.js`, casi todo desde `async function initApp()` hacia abajo vive DENTRO de esa función.** Una función
  insertada allí queda anidada: la sintaxis es válida, `node --check` pasa, y en el navegador salta «is not defined»
  desde cualquier otro sitio. Lo de primer nivel empieza en la columna 0 y va ANTES de `initApp()`.
- **La compuerta local de `deploy.sh` cargaba los routers con la configuración del equipo y abría
  `data/system/database.db` del desarrollador** (la aplicación escribe al arrancar; al salir sin cerrar dejaba su
  archivo de trabajo junto a la base). Ahora la carga va sobre una carpeta temporal (`DATA_PATH` temporal).
- **No abras la base de desarrollo ni «sólo para mirar» en modo de solo lectura:** deja `-wal`/`-shm` (A32). Si hay que
  leerla, hazlo con una conexión normal y ciérrala (integra lo pendiente y retira los residuos), y comprueba después
  que sólo queda `database.db`.

## Fase 5 (v12.44.862): respaldos con tope, verificación periódica y copia fuera del servidor

Hallazgo **A10**, corregido a medias por el propio trabajo: el diagnóstico decía «sin copia externa», pero el
respaldo diario del laboratorio (`VPS1_Backups`, a la 01:00) **ya incluye a Check** (`check-data.tar.gz` con
`data`, `.env` y compose). Lo que faltaba de verdad: la carpeta de respaldos de la app crecía sin tope, las
instantáneas `predeploy-v*` de cada despliegue no las borraba nadie, nadie comprobaba que los respaldos restauraran
y la copia fuera era una vez al día. Salen tres capas: la app (cada 6 h, cifrada, con tope), el MacBook del
laboratorio (trae los archivos cifrados cada 3 h) y el paquete diario del servidor (sin tocar).

Qué se añadió: en `src/utils/backup.js`, retención por juego (antigüedad, cantidad y tamaño; `predeploy-v*` por
cantidad y antigüedad), manifiesto `check_manifest_<ts>.sha256` por juego, `verifyLatestSet()` cada 24 h con su
resultado en `check_verify_status.json` (y en `/api/health/full` → `encryption.backup_verification`), y
`scripts/backup/restore-backup.js` para descifrar un archivo. En el MacBook: `scripts/backup/check-backup-pull.sh`
arrastra por `rsync` desde un usuario del servidor que **sólo** puede leer esa carpeta (`setup-export-user.sh`:
`restrict,from=«dirección del MacBook»,command="rrsync -ro «carpeta»"`), comprueba huellas, aplica su propia
retención y avisa por Telegram. Instalación: `install-pull.sh`. Guía de usuario: `docs/user/07-administracion/14-respaldos.md`.

Cómo se valida (todo son lecturas; sólo se escriben copias temporales que se borran al momento):

```
BASE=https://chek.smarteventos.co ADMIN_TOKEN=… node scripts/qa/validate-respaldos.js          # 12 pasos
QA_CONTAINER=check-app BASE=http://127.0.0.1:3998 ADMIN_TOKEN=… node scripts/qa/validate-respaldos.js   # ensayo local
QA_MACBOOK=1 BASE=… ADMIN_TOKEN=… node scripts/qa/validate-respaldos.js                        # + la copia externa (6 pasos más)
```

En el ensayo local, con `BACKUP_VERIFY_FIRST_MINUTES=1` en el `.env` del ensayo, la primera verificación llega al
minuto (en producción, a los 15). `scripts/qa/qa-backup.js` se puede correr a mano dentro del contenedor con
`RESTORE=1` para ver una restauración real de los respaldos más nuevos.

Reglas que dejó:

- **Antes de declarar «no hay X», mira fuera de la app.** El hallazgo A10 nació de leer sólo `src/utils/backup.js`;
  el servidor tenía montado desde septiembre un respaldo diario que incluía a Check. Lista primero lo que ya existe
  en las máquinas (`systemctl list-timers`, carpetas de respaldo) y diseña para **complementarlo**, no para
  duplicarlo.
- **Un archivo que debe leer otro usuario no puede nacer con permiso 600.** El encargo pedía manifiesto y estado
  «sólo para el dueño»; el usuario de sólo lectura del servidor no los habría podido leer y la copia externa habría
  fallado en su primera pasada. Permisos = quién tiene que leerlo, no «privado por defecto».
- **Dos políticas de limpieza a la vez se anulan entre sí.** La limpieza vieja (7 días fijos por fecha de archivo)
  siguió corriendo junto a la nueva: `BACKUP_KEEP_DAYS=14` no hacía nada. Retirada la llamada vieja (BLOQUE RETIRADO;
  la función sigue exportada). Cuando añadas una política que sustituye a otra, comprueba que la vieja ya no corre.
- **Un proceso aparte no carga `database.js` ni `src/utils/backup.js` contra el servidor vivo**: abre la base
  maestra una segunda vez. Por eso `qa-backup.js` y `restore-backup.js` sólo leen archivos y usan `encryption.js`.
- **La prueba «testigo» (reactivar lo viejo para ver el rojo) se restaura desde una copia**, no deshaciendo el
  cambio con otra orden: `cp` del archivo antes, `cp` de vuelta después. Y ojo con lo que afirmas: la limpieza vieja
  borraba los archivos de datos y dejaba huérfano el manifiesto, así que mirar «¿sigue el nombre del juego?» pasaba.
- **`.gitignore` tiene `*-backup.*`**: se tragaba `scripts/backup/restore-backup.js`. Excepción `!scripts/backup/**`.
  Antes de confirmar, `git check-ignore -v <carpeta>/*`.
- **El archivo de Telegram del laboratorio puede traer `export` y comillas** (`export TG_TOKEN="…"`): sin
  quitarlos, la dirección del bot no existe y el aviso se pierde en silencio. Se prueba con un `curl` fingido en
  `PATH` que apunta con qué lo llamaron.
- **Leer todas las huellas de toda la copia cada 3 horas es leer hasta 10 GiB ocho veces al día.** `rsync` ya
  comprueba lo que transfiere: completa una vez al día, y entre medias sólo los 8 juegos más nuevos.
- **El temporizador del MacBook es de usuario**: necesita que la sesión del usuario sobreviva al cierre de sesión
  (`loginctl show-user <usuario> -p Linger` → `yes`; en casasmart ya lo estaba, porque el temporizador del
  laboratorio es también de usuario).

## A39–A41 (v12.44.863): la fecha de los eventos, en el navegador y en el servidor

Lo que destapó al repasar con ojos nuevos el paso 3 del navegador de la Fase 1: la fecha sin hora de un evento
(«2027-02-14») se pintaba **un día antes** en Colombia. El navegador la lee como medianoche UTC. Y en el servidor
pasaba lo contrario: corre en UTC y entendía como UTC las fechas con hora que están guardadas **sin zona**.

- **Navegador** (`validate-browser-fecha.js <base> <seed>`): 9 comprobaciones con Chrome real, con el evento de
  prueba en fecha sin hora: fila de la lista (día correcto y sin hora inventada), cabecera de Configuración,
  formulario, carrusel «Editar Evento», página de aterrizaje y billete; restaura la fecha al terminar y borra al
  invitado que crea. `validate-browser-fase1.js`, paso 3, exige ahora el **día exacto**; el paso 1 espera a que la
  versión se pinte (leída al entrar salió vacía una vez).
- **Servidor**: `src/utils/fecha.js` (zona horaria de la aplicación `APP_TIMEZONE`, defecto `America/Bogota`) y la
  prueba `tests/hardening-fecha-servidor-2026-12-30.test.js`. En producción, el `.ics` se comprueba leyendo la ruta
  pública `/api/event/<id>/ics`: el evento sin hora debe dar `DTSTART;VALUE=DATE:` y el evento real (guardado como
  `2026-09-11T18:00`) debe dar `DTSTART:20260911T230000Z` (antes: `…T180000Z`, la 1 p.m. de Colombia).

Reglas de esta ronda:

- **Antes de diseñar, mirar cómo están guardados los datos reales.** El formato con hora sin zona no estaba en
  ninguna suposición; apareció al leer la base de producción (sólo lectura).
- **Una prueba que comprueba que «hay una fecha» no comprueba el día.** El paso 3 llevaba dos versiones dejando
  pasar un día equivocado.
- **Revisar el diff de cada agente línea a línea, también lo ajeno a su tarea.** El de A39 dejó
  `script.integrity` donde la variable era `link` (habría roto `loadStyle` con `integrity`).
- **Cuando una función extraída de `app.js` gana una dependencia de módulo, el arnés de la prueba debe
  suministrarla** (`hardening-m7` ejecutaba `renderEventsTable` aislado y falló con
  `fechaDeEvento is not defined`): se carga el ayudante del texto real de `utils.js`.
- **Google Calendar no se pudo probar con cuenta real** (NO VERIFICADO): sólo pruebas unitarias del rango que se
  le manda.
- La API de campañas de correo guarda `scheduled_at` sin normalizar la zona; hoy **ningún formulario del panel lo
  envía** (y en producción no hay campañas), así que se dejó anotado, sin tocar.

## A42 (v12.44.864): arreglo urgente — las importaciones entre módulos llevan la versión

**Qué pasó.** La v12.44.863 se desplegó a las 21:06 UTC y el panel dejó de arrancar en producción: los archivos de
`/js` se cachean un día (navegador) y Cloudflare los guarda en su borde; el HTML pedía `app.js?v=12.44.863`
(nuevo), pero dentro de `app.js` la línea era `import … from './src/frontend/utils.js'` (sin versión): el navegador
recibía el `utils.js` viejo, sin `fechaDeEvento`, y el enlace de módulos falla. **Lo destapó la ronda a los 3
minutos** (`validate-browser-fecha.js` y `validate-browser-fase1.js` en 0: «App is not defined»). Se detuvo la ronda,
se arregló, se probó en navegador local y se publicó la v12.44.864 a las 21:24 UTC (18 minutos).

**El arreglo.** Las 63 importaciones estáticas entre módulos propios llevan `?v=<versión>`; `bump-version.js` las
mantiene; jest las resuelve ignorando la versión (`moduleNameMapper` de `package.json`); la prueba
`tests/hardening-modulos-version-2026-12-30.test.js` no deja añadir una sin versión.

Reglas:

- **Tras un despliegue que toque módulos del navegador, lo PRIMERO es cargar la página en un navegador real contra
  producción**, antes de cualquier otra prueba. Esa noche los API y el `.ics` iban bien y el panel estaba caído.
- **Ver la cabecera `cf-cache-status`** de un archivo estático (`curl -D - …`) dice si Cloudflare lo está sirviendo
  de su caché; con `MISS` y luego `HIT` ya se sabe que cachea. `md5sum` en repo, disco y contenedor descarta el
  servidor; si los tres coinciden y el navegador recibe otra cosa, es la caché.
- **Un «0 bien» de un guion de navegador puede ser un panel caído, no un fallo del guion**: leer la línea
  `[pageerror]` del registro antes de tocar el guion.
- **La primera pasada de un testigo con jest puede venir de su caché**: usar `--no-cache` para ver el rojo de verdad.
- **Detener una ronda**: el conductor real no es el pid que devuelve `setsid nohup` (éste es el padre); buscar
  `ps -eo pid,ppid,cmd | grep correr-NNN` y matar primero el `bash` del guion y luego el `node` que corre.
