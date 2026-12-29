# Evidencia de la Fase 2 — correo y cuentas (v12.44.857)

Auditoría integral del 2026-12-28 (`docs/AUDITORIA-2026-12-28.md`, §8.1). Todo lo de abajo se ejecutó con
comandos reales el 2026-12-29. Las capturas de pantalla quedan en `scripts/qa/shots/` (carpeta local, fuera del
repositorio); aquí están los listados de resultados. Ninguno contiene claves ni tokens.

## Cómo se trabajó

Cuatro agentes en paralelo, cada uno con sus propios archivos (acceso y registro · encuestas · clientes y Google ·
pagos), y el agente principal integrando: revisó cada cambio, los cruzó entre sí y con la instalación real, y
cerró los huecos que aparecieron al cruzarlos. La herramienta de agentes de esta sesión no permite fijar el modelo:
los cuatro fueron del tipo `general-purpose`.

## Antes de publicar — en el equipo (instancia local con datos temporales)

| Qué | Comando | Resultado | Archivo |
|-----|---------|-----------|---------|
| Pruebas de los cuatro paquetes + límite de la API | `DATA_PATH=<temp> NODE_ENV=test npx jest tests/hardening-{auth,surveys,clients-google,payments,rate-limit}-2026-12-29.test.js --runInBand` | **89/89** (11 + 37 + 17 + 19 + 5) | — |
| Pruebas de integración (huecos al cruzar paquetes) | ídem `hardening-fase2-integracion` | **4/4**; vistas fallar sin el arreglo (4 fallos) | — |
| Prueba de las rutas públicas (A22) | ídem `hardening-public-event-routes` | **21/21**; vistas fallar sin el arreglo (9 públicas en 401) | — |
| Suite completa, en serie | `NODE_ENV=test npx jest --passWithNoTests --testPathIgnorePatterns='/tests/e2e.test.js\|/tests/load.test.js' --runInBand` | **50/50 archivos · 812 pruebas ✓ · 0 fallos** (698 + 114) | — |
| Estilo | `npx eslint <todos los .js tocados>` | 0 errores (154 avisos heredados) | — |
| Sintaxis de cada archivo tocado | `node --check` (copias `.mjs` para módulos del navegador) | todos correctos | — |
| Carga de todos los routers | bloque de compuerta de `scripts/qa/deploy.sh` | `GATE_OK routers=54` | — |
| API, Fase 2 | `BASE=http://127.0.0.1:3999 ADMIN_TOKEN=… PROD_TOKEN=… QA_API_MAX=6 QA_LOCK_MAX=4 node scripts/qa/validate-api-fase2.js` | **38 PASS · 0 FAIL** | `api-local-12.44.857.txt` |
| Navegador real, Fase 2 | `EXPECT=12.44.857 node scripts/qa/validate-browser-fase2.js http://127.0.0.1:3999 scripts/qa/.seed.json` | **18 bien · 0 mal** | `navegador-local-12.44.857.txt` |
| Regresión: API Fase 1 | `validate-api-fase1.js` en local | **33/33** | `api-fase1-regresion-local-12.44.857.txt` |
| Regresión: navegador Fase 0 y Fase 1 | `validate-browser.js`, `validate-browser-fase1.js` en local | **20/20** y **26/26** | `navegador-fase{0,1}-regresion-local-…` |
| Regresión: API Fase 0 | `validate-api.js` en local | 32 hasta la comprobación 9; **de la 10 en adelante solo sirve en producción** (trabaja por `ssh contabo`) y corta con «fetch failed» | `api-fase0-regresion-local-…` |

En local el límite de la API por clave se bajó a 6 (`API_RATE_LIMIT_MAX=6`) para ver en vivo el 429: rotando la
cabecera `x-api-key` nueve veces, desde la séptima petición responde 429 (el cubo es la dirección, no la clave).

Lo que el navegador recorre, clic a clic (como haría el dueño):

1. Pantalla de acceso → «¿No tienes cuenta? Solicitar acceso» → **una sola tarjeta** en pantalla (antes quedaban
   dos apiladas) con la cuenta anti-robots.
2. Sin resolver la cuenta: el navegador no deja enviar. Mal resuelta: el servidor rechaza (400), avisa, la pregunta
   se renueva y el campo se vacía. Bien resuelta: «✓ Solicitud enviada» y vuelve la tarjeta de acceso.
3. Panel → Equipo: el usuario nuevo figura **pendiente**, como PRODUCTOR, con el nombre escrito.
4. Casilla **Permitir solicitar cuenta**: al quitarla el registro queda apagado (un solo aviso), al marcarla vuelve.
5. Con el registro apagado, la pantalla de acceso oculta «Solicitar acceso» y lo explica.
6. Las páginas públicas de registro y de encuesta cargan **sin sesión** y ninguna petición recibe «Token requerido».
7. Un productor no ve la casilla. Consola sin errores de la aplicación. El usuario de prueba se borra.

## Ensayo de despliegue y publicación

```
scripts/qa/deploy.sh 12.44.856 12.44.857 --dry-run
  ▸ 39 archivos a desplegar (docker-compose.yml no está en la lista)
  ▸ compuerta local: GATE_OK routers=54
  ✓ ensayo: lista y compuerta locales correctas; no se tocó el servidor

commit b8562e9 — fix(auditoria): Fase 2 — correo y cuentas … (v12.44.857)
tag v12.44.857 · push origin main · push origin v12.44.857   (el gancho del proyecto pasó test:ai 39/39)

scripts/qa/deploy.sh 12.44.856 12.44.857
  ▸ 4) huella md5 (local vs servidor): archivos con huella distinta: 0
  ▸ 5) reinicio del contenedor: contenedor sano a los ~54 s · estado=running salud=healthy usuario=10001:10001
      errores de arranque en la bitácora: líneas con error: 0
  ▸ versión servida en chek.smarteventos.co: 12.44.857 (esperada 12.44.857)
  ✓ despliegue completo. Respaldo: ~/check-backups/v12.44.857-20261229-150112 en el servidor
```

## Validación en producción (2026-12-29)

Con dos usuarios de prueba (`qa-f2-admin-…` y `qa-f2-prod-…@test.local`), un evento de prueba y tokens sacados
para ellos; nada de esto tocó cuentas reales. Se hizo **una sola pasada de cada guion**: los topes de acceso y
registro son por dirección de origen y no dan para más en 15 minutos.

| Guion | Resultado | Archivo |
|---|---|---|
| API Fase 0 (regresión) | **34 PASS · 0 FAIL** | `api-fase0-regresion-produccion-12.44.857.txt` |
| API Fase 1 (regresión) | **33 PASS · 0 FAIL** | `api-fase1-regresion-produccion-12.44.857.txt` |
| Navegador Fase 0 (regresión) | **20/20** | `navegador-fase0-regresion-produccion-…` |
| Navegador Fase 1 (regresión) | **26/26** | `navegador-fase1-regresion-produccion-…` |
| **API Fase 2** | **38 PASS · 0 FAIL** (incluido el bloqueo real de cuenta tras 8 fallos) | `api-produccion-12.44.857.txt` (ver su nota) |
| **Navegador Fase 2** | 17 bien · 1 mal en el listado: el «mal» es D1, que contó como error propio el **400 de `/api/signup` que la propia prueba provoca** (desafío mal resuelto a propósito). En producción Chrome escribe ese aviso con otro texto y el filtro no lo reconoció. Las 17 comprobaciones funcionales, incluida la limpieza, pasan | `navegador-produccion-12.44.857.txt` |
| Consola en producción (pasada aparte, sin registros) | **7/7 · 0 errores propios de la aplicación** | `consola-produccion-12.44.857.txt` |
| Rutas públicas sin sesión, antes y después | 6 de 6 en 401 antes → atienden al visitante después; las protegidas siguen en 401 | dentro de `api-produccion-12.44.857.txt` |

**Limpieza en producción:** evento de prueba borrado (DELETE 200, GET 404, **0 filas suyas en 51 tablas de la
maestra**); los dos usuarios de prueba borrados; ajuste del registro encendido; foto final idéntica a la previa
(2 eventos reales, 3 usuarios reales, el pendiente `e2e-prod@test.local` intacto); salud `ok`; versión 12.44.857.

## Lo que NO está verificado

- **Stripe real.** La confirmación de pago (todo o nada entre las dos bases, reserva, compensación, reintento) está
  probada con el aviso de Stripe simulado en las pruebas automáticas y rechazando firmas inválidas en producción.
  No se hizo un pago real con tarjeta: **NO VERIFICADO con Stripe real.**
- **Google real.** Las cuentas por empresa y la vinculación de eventos están probadas con las API de Google
  simuladas; no se conectó ninguna cuenta real.
- El 2FA de un solo uso y el bloqueo por cuenta están probados por API y en pruebas automáticas; no hay un
  recorrido de navegador que introduzca códigos de un aplicativo.

## Hallazgos que aparecieron al ejecutar la Fase 2 (no estaban en la auditoría)

| # | Hallazgo | Cómo apareció | Arreglo |
|---|---|---|---|
| **A22** | **Lo público bajo `/api/events` pedía sesión en producción desde la v12.44.848** (25-nov): cupón del registro, formulario previo, inicio del pago con tarjeta, ver y responder encuestas, sugerencias. El router de eventos (y desde la Fase 1 el de pre-inscripciones) se montan primero y pedían sesión para todo el prefijo | El guion de API pidió una ruta "pública" sin token y respondió 401; confirmado con `curl` en producción | Guardia compartido `src/middleware/event-public-routes.js`: sesión para todo salvo una lista explícita de 9 rutas públicas. Prueba con el montaje real del servidor |
| — | **«Solicitar acceso» no funcionaba desde la pantalla**: el formulario de acceso tiene otro identificador que el que busca el código (dos tarjetas apiladas), la marca `data-act="block"` anulaba el clic en casillas, selectores y enlaces (la casilla de términos nunca se marcaba), y el servidor exige el nombre, que el formulario no pedía ni enviaba (400 siempre) | La primera pasada en navegador real | Identificador corregido en 5 sitios; `block` deja pasar controles, etiquetas, enlaces y botones; campo «Nombre completo»; una sola tarjeta visible |
| — | Quien crea o importa un cliente no quedaba asignado y no lo veía en su lista | Cruzar clientes con el listado | El creador/importador queda asignado; prueba 4/4 |
| — | Se podía crear un cliente dentro de una empresa ajena | Informe del paquete de clientes | 403; prueba |
| — | El sorteo «poblar desde encuesta» leería solo la base general tras mover las respuestas a la base del evento | Informe del paquete de encuestas | Lee las dos bases; prueba |
| — | La casilla de registro disparaba tres avisos y tres guardados por clic | Se vio en el navegador («Registro cerrado» ×3) | Enlazada a «change»; anotado el patrón general para la Fase 4 |
| — | `getRateLimitStatus()` devolvía los techos vacíos | Al probar M11 | Corregido; cubierto por la prueba 5 del limitador y por la comprobación 3 en producción |

## Aprender de los tropiezos (todo arreglado en los guiones o en el README de `scripts/qa/`)

- Rutas públicas **sin token** y con el **montaje real**: cada router solo, o con token de administrador, no
  detecta un guardia que corta lo que viene detrás.
- Una pantalla se da por buena cuando se ha **visto en navegador**.
- Los topes cuentan para los guiones: 5 accesos por minuto, 50 entre acceder, registrarse y consultar el estado
  cada 15 minutos, y 10 registros por hora, todos por dirección.
- Para comparar «sin mi cambio» con varios agentes a la vez: copia en `/tmp`, edición, prueba y restauración
  comparando la huella. Nunca `git stash`.
- Al preparar la prueba en producción, los archivos de variables se cargan con `set -a` (sin exportar, los
  guiones reciben el token vacío) y las asignaciones de entorno van **antes** del comando.
- Al borrar temporales, patrones exactos: uno demasiado ancho se llevó los listados de resultados de esta fase.
