# Evidencia de la Fase 3 — dependencias, imagen y librerías auto-alojadas (v12.44.858)

Auditoría integral del 2026-12-28 (`docs/AUDITORIA-2026-12-28.md`, §8.1). Todo lo de abajo se ejecutó con
comandos reales el 2026-12-29 (y la limpieza, ya el 30/12 de madrugada, hora del servidor). Las capturas de
pantalla quedan en `scripts/qa/shots/` (carpeta local, fuera del repositorio); aquí están los listados de
resultados. Ninguno contiene claves ni tokens.

## Cómo se trabajó

La fase salió en **dos partes dentro de la misma versión**:

1. **Primera parte** (commit `a0a2571`, etiqueta `v12.44.858`): dependencias sin vulnerabilidades de producción,
   imagen en dos etapas, librerías del panel auto-alojadas, puerto fijo y plantilla única de despliegue. Tres
   agentes con archivos dueños (puerto y arranque · dependencias · librerías auto-alojadas y versionado) y el
   agente principal integrando y validando.
2. **Segunda parte** (commits `516084e` y `f8eb2be`, misma versión): el **hallazgo A27**, que apareció al validar
   la primera parte con navegador en producción. Un agente auto-alojó el mapa, el editor de texto y la captura de
   imagen; el agente principal, el lector y el generador de códigos, el permiso de cámara y los guiones.

La herramienta de agentes de esta sesión no permite fijar el modelo.

## Primera parte — en el equipo

| Qué | Comando | Resultado | Archivo |
|-----|---------|-----------|---------|
| Dependencias, solo producción | `npm audit --omit=dev` con el manifiesto de cada etiqueta | **16 avisos (1 crítica, 11 altas, 4 moderadas) → 0** | `dependencias-12.44.858.txt` |
| Dependencias, con herramientas de desarrollo | `npm audit` | 38 → 22 (todos de la cadena de pruebas; no entran en la imagen) | ídem |
| Imagen construida con la plantilla del repo | `docker compose -p checkf3 build` + `up -d` | **1,03 GB** (antes 2,26) · 8 librerías comprobadas dentro (sharp con imagen real) · sin jest/playwright/eslint/supertest ni g++/make/python3 · sana a los ~9 s · puerto solo en `127.0.0.1` | `imagen-local-12.44.858.txt` |
| Suite completa, en serie | `NODE_ENV=test npx jest --passWithNoTests --testPathIgnorePatterns='/tests/e2e.test.js\|/tests/load.test.js' --runInBand` | 54/54 archivos · 849 pruebas ✓ (primera parte) | `suite-local-12.44.858.txt` |
| API Fase 1 y Fase 2 sobre el contenedor definitivo | `validate-api-fase1.js`, `validate-api-fase2.js` | **33/33** y **38/38** | `api-fase{1,2}-local-12.44.858.txt` |
| Navegador real sobre el contenedor definitivo | `validate-browser{,-fase1,-fase2,-fase3}.js` | 20/20 · 26/26 · 18/18 · 16/16 | `navegador-fase{0,1,2,3}-local-12.44.858.txt` |

Hallazgos que aparecieron al ejecutar esta parte (detalle en el informe, §2): **A23** (una base general creada
desde cero no tenía `sessions.stream_url`; salió al pasar la suite sobre una copia limpia), **A24** (sin
`REDIS_HOST` la app intentaba `localhost:6379` «por si acaso»; salió al cargar `server.js` en una prueba),
**A25** (el enlace del kiosco de la tarjeta de Ajustes abría la pantalla de acceso) y **A26** (el código QR del
registro apuntaba a `/register.html`). Los cuatro estaban también en producción.

## Primera parte — publicación y despliegue

```
commit a0a2571 — fix(auditoria): Fase 3 — dependencias sin vulnerabilidades de producción, imagen en dos etapas, …
tag v12.44.858 · push origin main · push origin v12.44.858

En el servidor, y en este orden (la app corriendo todo el tiempo menos el recreado del contenedor):
  1. respaldar y copiar solo package.json, package-lock.json, Dockerfile y .dockerignore
  2. docker compose build                → imagen nueva 4921a94830b5 (1,04 GB), 530 s
  3. scripts/qa/deploy.sh 12.44.857 12.44.858 --sin-reiniciar
  4. recrear el contenedor con el volumen de dependencias renovado → sano a los ~58 s
```

Dos cosas que no salieron como se planeaba, y quedaron dichas en su momento:

- **La imagen anterior no se conservó.** Se construyó la nueva con la misma etiqueta antes de guardar la vieja y
  el almacén del servidor la retiró: no hubo vuelta atrás instantánea, solo por reconstrucción desde los
  respaldos (verificados: `~/check-backups/v12.44.858-pre-build/` con Dockerfile, lock, package.json y
  .dockerignore anteriores). `rebuild-image.sh` guarda ahora la imagen que **usa** el contenedor y aborta si no puede.
- **El guion automático de reconstrucción se detuvo** por dos gazapos propios (una «ñ» en un nombre de variable y
  pedir la versión nueva antes de cambiar el contenedor). El cambio se hizo a mano con `set -e`; el guion quedó
  corregido y su ensayo (`--dry-run`) probado contra producción.

Estado antes y después en producción: `produccion-antes-y-despues-12.44.858.txt` (2,26 GB → 1,04 GB; node
22.23.3 → 22.24.0; 366 → 338 paquetes; sin g++ ni python3; `/vendor` servido; los enlaces rotos de A25 y A26 ya
abren lo que deben). Salida del guion de despliegue de esta parte: `despliegue-parte1-12.44.858.txt`.

**Una precisión al mensaje del commit `a0a2571`:** dice «38 avisos → 0»; en **solo producción eran 16 → 0**. Los 38
incluían las herramientas de desarrollo, que quedan en 22 (ninguno en la imagen). El dato correcto está en
`dependencias-12.44.858.txt`.

## Primera parte — validación en producción (29/12, 16:57–17:20)

Con dos usuarios de prueba (`qa-f3-admin-…` y `qa-f3-prod-…@test.local`) y un evento de prueba; nada de esto tocó
cuentas reales. Una sola pasada de cada guion.

| Guion | Resultado | Archivo |
|---|---|---|
| API Fase 0 | **34 PASS · 0 FAIL** | `api-fase0-regresion-produccion-12.44.858.txt` |
| API Fase 1 | **33 PASS · 0 FAIL** | `api-fase1-regresion-produccion-12.44.858.txt` |
| API Fase 2 | **38 PASS · 0 FAIL** | `api-fase2-regresion-produccion-12.44.858.txt` |
| Navegador Fase 1 | 26 bien · 0 mal | `navegador-fase1-regresion-produccion-12.44.858.txt` |
| Navegador Fase 2 | 18 bien · 0 mal | `navegador-fase2-regresion-produccion-12.44.858.txt` |
| Navegador Fase 0 | 19 PASS · 1 FAIL | `navegador-fase0-produccion-12.44.858-r1.txt` |
| Navegador Fase 3 | 15 bien · 1 mal | `navegador-fase3-produccion-12.44.858-r1.txt` |

Los «mal» de esa primera pasada no se dieron por buenos sin más:

- **Navegador Fase 0, paso 2**: comparaba el enlace del kiosco con la clave del archivo de datos de prueba, que el
  propio guion renueva en su paso 4 (la de varias pasadas antes). No era fallo de la aplicación. El guion compara
  ahora con la clave que el servidor tiene en ese momento.
- **Navegador Fase 3, paso 13**: la espera daba por bueno el estado inicial del kiosco (título fijo «Kiosko | Check
  Pro» y «Cargando evento…»). Tampoco era de la aplicación; el guion excluye ahora el texto de carga.
- **Lo que sí era de la aplicación** apareció al mirar la red de esa página: una librería pedida a una dirección que
  no existe. Fue el origen del hallazgo siguiente.

## Segunda parte — el hallazgo A27

Al abrir en producción la página del kiosco con la red a la vista salió una petición bloqueada: la librería del
lector de cámaras se pedía a jsDelivr con una ruta que da 404. Un barrido de todas las librerías que piden las
páginas encontró un segundo 404, y al probar el lector con una cámara fingida, que **el propio servidor prohibía la
cámara** en todas sus páginas. El detalle está en el informe (§2, A27).

| Qué | Resultado | Archivo |
|---|---|---|
| Pruebas nuevas `tests/hardening-qr-2026-12-29.test.js` | **20/20**; vistas morder con una página falsa que vuelve a pedir las librerías externas (2 fallos) | — |
| Servidor real (`hardening-fase3-servidor`) | 11/11: `/vendor` y sus licencias, política de contenido sin jsDelivr, cámara solo en kiosco y portal | — |
| Suite completa, en serie (repetida tras los últimos cambios) | **55/55 archivos · 869 pruebas ✓** (849 + 20) | `suite-local-12.44.858-r2.txt` |
| Estilo | 0 errores (97 avisos heredados) | `lint-12.44.858-r2.txt` |
| Suite sobre una **copia limpia con base de datos nueva** | 52/55 · 866 pruebas ✓; los 3 rojos leídos uno a uno: 2 pruebas viejas que buscan `<repo>/data` en vez de la carpeta de datos (→ Fase 4) y 1 que fallaba al azar 1 de cada 30 segundos por el reloj (corregida; demostrado con reloj simulado) | `suite-copia-limpia-12.44.858.txt` |
| Borrado real de un evento con base propia (por si los archivos «huérfanos» de la suite fueran de la aplicación) | archivo y fila borrados, **0 huérfanos** | `borrado-de-evento-12.44.858.txt` |
| Navegador Fase 3 sobre el contenedor de ensayo (27 comprobaciones) | 1.ª pasada 23/27 → reveló la cámara prohibida; **27 bien · 0 mal** | `navegador-fase3-local-12.44.858-r2.txt` |
| Navegador Fase 0 sobre el contenedor de ensayo | **20 PASS · 0 FAIL** | `navegador-fase0-local-12.44.858-r2.txt` |

Lo que el navegador recorre, clic a clic (como haría el dueño), además de lo de la primera parte:

16–20. Abre el **billete digital** de un asistente de prueba, sin sesión: el código QR se dibuja en la página con
el generador propio, **ese código se lee con el lector del kiosco** y dice quién es (asistente y evento), la página
no habla con ningún otro servidor (solo con las fuentes de Google) y nada pide sesión.
21–23. Abre el **kiosco** con el enlace de la tarjeta de Ajustes, pulsa «Escanear código QR», la cámara arranca
(cámara fingida del navegador: un vídeo con la credencial del asistente), **el kiosco la lee y registra la entrada
de verdad** — «¡Bienvenido, QA F3 Portal!» con respuesta 200 del servidor.
24. En el **panel**, el generador de códigos propio está cargado desde `/vendor` y produce una imagen.
25–26. La **página pública** carga el mapa y su generador de códigos desde `/vendor`, sin CDN.

## Segunda parte — publicación y despliegue

```
commit 516084e — fix(auditoria): Fase 3, 2.ª parte — librerías de las páginas públicas auto-alojadas, … (A27)
commit f8eb2be — fix(auditoria): iconos de los marcadores del mapa dentro del repositorio …
                 (.gitignore ignora todos los *.png; los cinco iconos de leaflet quedaban fuera del commit anterior)
push origin main   (sin etiqueta nueva: es la misma versión)

scripts/qa/deploy.sh 12.44.858 HEAD --dry-run   → 35 archivos · GATE_OK routers=54 · sin docker-compose.yml ni .env
scripts/qa/deploy.sh 12.44.858 HEAD             → 0 huellas distintas · contenedor sano a los ~54 s · 0 errores de arranque
                                                  sin reconstruir la imagen (las dependencias no cambian)
```

Salida completa en `despliegue-parte2-12.44.858.txt`. El guion avisó al final por dos detalles suyos, corregidos
después: comparaba la versión servida con la palabra «HEAD» (ahora es la de `package.json`) y el respaldo del paso 1
intentaba copiar también los archivos nuevos, que aún no existían en el servidor (ahora solo respalda lo que hay;
se comprobó que los 15 archivos sobrescritos quedaron guardados).

Producción después: `produccion-despues-parte2-12.44.858.txt` — política de contenido `script-src 'self'`; la
cámara permitida solo en `/html/pages/kiosk.html`, `/html/pages/portal.html`, `/<algo>/kiosko` y `/<algo>/portal`;
las librerías nuevas servidas con la misma huella que su paquete.

## Segunda parte — validación en producción (29/12, 18:10–18:26)

Mismos usuarios y evento de prueba. Una pasada de cada guion, con un minuto entre ellos (`orden-produccion-r2-12.44.858.txt`).

| Guion | Resultado | Archivo |
|---|---|---|
| API Fase 0 | **34 PASS · 0 FAIL** | `api-fase0-regresion-produccion-12.44.858-r2.txt` |
| API Fase 1 | **33 PASS · 0 FAIL** | `api-fase1-regresion-produccion-12.44.858-r2.txt` |
| API Fase 2 | **38 PASS · 0 FAIL** | `api-fase2-regresion-produccion-12.44.858-r2.txt` |
| Navegador Fase 3 | **27 bien · 0 mal** | `navegador-fase3-regresion-produccion-12.44.858-r2.txt` |
| Navegador Fase 0 | **20 PASS · 0 FAIL** | `navegador-fase0-regresion-produccion-12.44.858-r2.txt` |
| Navegador Fase 1 | **26 bien · 0 mal** | `navegador-fase1-regresion-produccion-12.44.858-r2.txt` |
| Navegador Fase 2 | **18 bien · 0 mal** | `navegador-fase2-regresion-produccion-12.44.858-r2.txt` |

En producción, con navegador real: el billete dibuja su código y **se lee** (18); la página del billete solo habla
con las fuentes de Google (19); el kiosco carga el lector, el servidor le deja usar la cámara, la cámara arranca y
**registra la entrada de verdad** (21–23: «¡Bienvenido, QA F3 Portal!» · respuesta 200); el panel tiene generador
propio (24); la página pública sin CDN (25–26). Consola: 14 avisos en total, **0 de la aplicación** (7 son el
script que inyecta Cloudflare, fuera de la aplicación).

## Limpieza en producción

`produccion-limpieza-12.44.858.txt`: evento de prueba borrado por su identificador (`DELETE` → 200) y los tres
usuarios de prueba (`deleted: 1` cada uno). Después: 2 eventos (los reales), 1 archivo de base de evento (el de
«Matrimonio de cami»), **0 huérfanos** en 51 tablas, 0 usuarios de prueba, 0 invitados sueltos. La foto final
coincide con la de antes de la fase salvo en la versión (12.44.857 → 12.44.858). Contenedor `running healthy`.

## Lo que esta fase deja anotado para las siguientes

- **A28 (Fase 4):** el kiosco solo entiende el código QR de la credencia impresa; no el del billete digital ni el
  que genera el servidor para el portal.
- **Fase 4:** las fuentes de Google son lo único que sigue viniendo de fuera; funciones del panel sin ventana ni
  botón (`showQR`, `showTicket`, `downloadTicket`, `shareTicketWhatsApp`); el script que Cloudflare inyecta en
  producción y la política de contenido bloquea; «Jest did not exit» al final de la suite; el ruido de arranque
  `[SEED] Error creando politica IA`; `googleapis` ocupa 241 MB; `DEPLOY_WEBHOOK_SECRET` ausente; y la suite
  autosuficiente (dos pruebas viejas que asumen `./data`, y varias que dejan datos de prueba en la base temporal).
- **No verificado con servicios reales:** pago con Stripe, cuentas de Google (ahora con `googleapis` 191: los
  clientes se construyen y cargan en la imagen) y 2FA con una aplicación auténtica.
- **Avisos al dueño, sin respuesta hasta ahora:** la cuenta `e2e-prod@test.local` sigue como ADMIN **pendiente** en
  producción (no se tocó); los dos eventos reales no tienen clave de kiosco (así estaban).
