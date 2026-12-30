# Fase 4 — A28: un solo código secreto, tres formatos de compatibilidad (kiosco)

**Versión:** v12.44.859 · **Fecha:** 2026-12-30 · **Agente:** sub-agente Fase 4 (kiosco)

## Qué se arregló y por qué

El kiosco solo entendía UNO de los tres códigos QR que la propia aplicación genera: el del
`qr_token` (credencial impresa). Los otros dos — el JSON `{"g","e"}` del billete digital
(`public/js/pages/ticket.js:76`) y la URL `…/api/guests/by-id/<id>` que codifica la imagen del
portal (`src/routes/public.routes.js`, ruta `GET /guests/qr/:guestId`) — llegaban al lector, que
hacía `split('/').pop()` a ciegas, y el servidor respondía 404 «Invitado no encontrado».

La solución elegida, según el encargo: **el secreto (`qr_token`) es el formato universal** y los
dos formatos antiguos (billetes ya abiertos en teléfonos, imágenes ya impresas/descargadas) se
aceptan **solo con autorización de kiosco válida para ese evento** — el mismo nivel que ya exigía
la búsqueda por nombre.

### Punto 1 — Billete digital (`ticket.js`) — SIN cambios, con motivo

`ticket.js` obtiene `guest` de `GET /api/guests/by-id/:id` (`src/routes/guests.routes.js:145`) y
`event` de `GET /api/event/:id`. La ruta `by-id` NO devuelve `qr_token`: hace `SELECT id, event_id,
name, category_id, checked_in, guest_type, parent_guest_id` de forma explícita (minimización L-2.2,
v12.44.818). El encargo decía «la ruta by-id ya devuelve qr_token», pero eso corresponde a la ruta
del **portal** (`/portal/:guestId`, `public.routes.js` línea ~170), que sí lo devuelve; el `by-id`
de `guests.routes.js` no. Como `guests.routes.js` NO es archivo dueño de esta fase — y darle el
secreto a una ruta pública sin ninguna credencial sería un retroceso — **el billete sigue
codificando `JSON.stringify({g, e})`** y se resolvió por el camino del punto 3 (el servidor y el
kiosco entienden ese JSON). El texto que codifica el billete NO cambió, así que la prueba del
generador (`tests/hardening-qr-2026-12-29.test.js`, A27-5) no se tocó.

### Punto 2 — Lector del kiosco (`public/js/pages/kiosk.js`)

- Nueva `normalizarCodigoQr(texto)`: reconoce explícitamente los tres formatos y devuelve algo
  tipado — `{ tipo:'token', token }` · `{ tipo:'billete', guestId, eventId }` · `{ tipo:'por-id',
  guestId }` — o `null`.
- Nueva `handleCodigoQr(codigo)`: si el billete trae un evento distinto al del kiosco, muestra
  «Ese código no es de este evento» sin llamar al servidor; si el texto no es ninguno de los tres
  formatos, muestra «Código no reconocido…» (rechaza `data:`, URLs y esquemas extraños). Para
  billete/por-id manda al servidor `{ guest_id, event_id }` (el evento propio del kiosco).
- `handleQRToken` quedó **retirada comentada** (regla no-borrar) con el rótulo
  `BLOQUE RETIRADO (v12.44.859, A28)`.

### Punto 3 — Servidor (`POST /kiosk/checkin` en `src/routes/public.routes.js`)

- Nueva `normalizarCodigoCheckin(body)`: acepta el token crudo (formato de siempre), el JSON del
  billete y la URL `by-id`, además del `guest_id` explícito (+ `event_id`) que manda el kiosco.
- Identificación por id: se resuelve con `findGuestAnywhere` y se exige
  `kioskTokenOk(guest.event_id, req)` — sin clave válida → 403 «Kiosco no autorizado para este
  evento». Si el código declara un evento (`e` del JSON o `event_id` del body) y no coincide con el
  del invitado → 400 «Ese código no es de este evento». JSON roto / URL ajena → 400 «Código no
  reconocido». Nada de 500.
- La respuesta por id es EXACTAMENTE la de siempre (`{ success, alreadyCheckedIn, guest: { name } }`):
  no crea ni filtra `qr_token` de nadie. El flujo del token crudo no cambió (incluido su orden
  404→403 actual).
- `GET /guests/qr/:guestId` (la imagen que muestra el portal): pasa a codificar el **qr_token**
  (creándolo si falta, misma regla que `/guests/qr/:id/token`) y exige el **token de portal del
  propio invitado** (`?t=`, HMAC, `src/security/portal-token.js`). Quien tiene el enlace del portal
  ya recibe ese `qr_token` en la respuesta de `/portal/:guestId`, así que no se expone nada nuevo;
  sin el token → 403 (antes bastaba el id del invitado y la imagen llevaba el id a la vista). La
  línea del `by-id` quedó comentada como `BLOQUE RETIRADO (v12.44.859, A28)`. El caché de la imagen
  pasó de `public, max-age=3600` a `private, no-store` (ahora la URL lleva el `?t=` y la imagen el
  secreto). El 404 para invitado inexistente se conserva (lo usa `tests/backend.test.js:414`).

### Punto 4 — Portal (`public/js/pages/portal.js`)

Las dos imágenes de QR (`qr-img` de la pestaña billete y `networking-qr-img` de networking) llevan
ahora `?t=<portal_token>` en la URL. El cambio ES seguro: el token de portal es la credencial que
el asistente ya tiene en su enlace (sin ella la página entera no abre), y el servidor valida que
sea el del propio invitado. Beneficio: el QR que el asistente muestra en el kiosco lleva ahora el
secreto y funciona incluso en un kiosco sin actualizar. El portal.html no carga generador de QR en
cliente, así que la vía imagen del servidor era la única sin tocar `public/html/**` (prohibido).

## Archivos tocados

| Archivo | Cambio |
|---|---|
| `src/routes/public.routes.js` | `normalizarCodigoCheckin` + checkin multi-formato con `kioskTokenOk`; imagen `/guests/qr/:id` con portal_token y qr_token (by-id retirado comentado) |
| `public/js/pages/kiosk.js` | `normalizarCodigoQr` + `handleCodigoQr`; `handleQRToken` retirada comentada |
| `public/js/pages/portal.js` | las dos URLs de imagen de QR con `?t=` |
| `tests/hardening-kiosco-codigos-2026-12-30.test.js` | NUEVA: 23 pruebas |
| `docs/user/02-invitados/02-checkin.md` | «qué código lee el kiosco» actualizado (los tres formatos) + solución de problemas |
| `docs/auditoria-2026-12-28/fase4/05-kiosco.md` | esta nota |

`ticket.js` NO se tocó (motivo arriba). Ningún archivo prohibido fue modificado.

## Evidencia

### Prueba nueva — ROJO (antes del arreglo, código v12.44.858 vigente)

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/hardening-kiosco-codigos-2026-12-30.test.js --runInBand; rm -rf "$D"
Test Suites: 1 failed, 1 total
Tests:       19 failed, 4 passed, 23 total
```
Los 4 que pasan fijan lo que ya funcionaba (token crudo 200, token crudo con clave ajena 403,
`by-id` sin `qr_token`, imagen 404 para inexistente). Los 19 en rojo son exactamente los casos
nuevos (JSON del billete → hoy 404, `by-id` → hoy 404, imagen sin `?t` → hoy 200, etc.).
Extracto representativo:
```
● A28-6 … › sin token de portal → 403 (ANTES devolvía la imagen con el id)
    Expected: 403
    Received: 200
```

### Prueba nueva — VERDE (después del arreglo)

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/hardening-kiosco-codigos-2026-12-30.test.js --runInBand; rm -rf "$D"
A28-1 … ✓ qr_token + clave del evento → 200 ✓ el mismo token con la clave del OTRO evento → 403
A28-2 … ✓ JSON completo + clave del evento → 200 y checked_in=1 (ANTES daba 404)
        ✓ sin clave → 403 ✓ clave del OTRO evento → 403 ✓ código de otro evento → 403 claro
        ✓ e que no coincide → 400 claro ✓ JSON roto → 400 claro ✓ URL ajena → 400 claro
A28-3 … ✓ URL by-id + clave → 200 (ANTES daba 404) ✓ guest_id explícito → 200
        ✓ sin clave → 403 ✓ clave del OTRO evento → 403 ✓ inexistente → 404, no 500
A28-4 … ✓ respuesta solo con el nombre, sin qr_token, idempotente (alreadyCheckedIn)
A28-5 … ✓ GET /api/guests/by-id/:id → 200 con el nombre y SIN qr_token
A28-6 … ✓ imagen sin ?t → 403 ✓ ?t de otro invitado → 403
        ✓ ?t propio → PNG idéntico al de codificar su qr_token (y se lo crea si faltaba)
        ✓ inexistente → 404
Test Suites: 1 passed, 1 total
Tests:       23 passed, 23 total
```

### Regresión (encargo)

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/kiosk-token-2026-12-28.test.js tests/hardening-public-2026-12-28.test.js tests/hardening-qr-2026-12-29.test.js --runInBand; rm -rf "$D"
Test Suites: 3 passed, 3 total
Tests:       42 passed, 42 total
```

### Regresión adicional (por el cambio en `/guests/qr/:id`)

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/backend.test.js --runInBand; rm -rf "$D"
Test Suites: 1 passed, 1 total
Tests:       98 passed, 98 total   (incluye "GET /api/guests/qr/:id returns 404 for invalid guest")
```

### Lint y sintaxis

```
$ node --check src/routes/public.routes.js   → OK
$ npx eslint src/routes/public.routes.js public/js/pages/kiosk.js public/js/pages/portal.js tests/hardening-kiosco-codigos-2026-12-30.test.js
✖ 3 problems (0 errors, 3 warnings)
```
Los 3 warnings son preexistentes y de líneas no tocadas: `portal.js:1` (`prefer-const`, línea 1
antigua), `portal.js:45` (`no-useless-escape`, antigua), `public.routes.js:199`
(`no-useless-assignment` en `kioskTokenOk`, código de v12.44.846 sin tocar).

## Qué debería verse el coordinador en la prueba con cámara real (navegador)

1. **Billete digital**: abrir el billete (`/html/pages/ticket.html?g=<id>&e=<idEvento>`). El QR del
   billete SIGUE codificando el mismo texto que antes: `{"g":"<id invitado>","e":"<id evento>"}`
   (se puede verificar escaneándolo con cualquier lector de teléfono). NO cambió su contenido: lo
   que cambió es que el kiosco/servidor ahora lo aceptan. Apuntar la cámara del kiosco a ese QR →
   pantalla verde con «¡Bienvenido, \<nombre\>!» (antes: error rojo «Invitado no encontrado»).
2. **Código del portal**: abrir el portal del asistente (`/html/pages/portal.html?g=<id>&t=<token
   de portal>`). El QR de la pestaña billete (y el de networking) ahora codifica el **qr_token
   crudo** del invitado (como la credencial impresa; se ve escaneándolo con un lector cualquiera).
   En un kiosco sin actualizar ese QR también funcionaría, porque el token crudo es el formato
   original. Apuntar la cámara del kiosco → check-in verde.
3. **Sin clave**: si la tablet abre el kiosco SIN el `?kt=` de un evento con clave configurada, los
   códigos de billete/portal dan 403 «Kiosco no autorizado para este evento»; el de credencial
   (token crudo) también exige la clave cuando el evento la tiene (comportamiento previo, sin
   cambios).
4. **Códigos ajenos**: escanear el QR de un invitado de OTRO evento → «Kiosco no autorizado para
   este evento» (o «Ese código no es de este evento» si el evento declarado no coincide con el del
   invitado). Un código ajeno (URL suelta) → «Código no reconocido…».

## Hallazgos para el coordinador (sin tocar — archivos que no son míos)

1. **`src/routes/guests.routes.js:145` (`GET /api/guests/by-id/:id`) expone datos del invitado sin
   ningún secreto**: con solo el id (enumerable si los ids fueran predecibles; hoy son UUID) la
   ruta pública devuelve `name, event_id, category_id, checked_in, guest_type, parent_guest_id`.
   La minimización de v12.44.818 ya retiró teléfono/dieta/organización, pero el nombre y el estado
   de asistencia siguen siendo consultables por cualquiera que tenga el enlace del billete. Es
   también la razón por la que el billete no puede llevar el secreto: si se quiere ese cambio,
   hay que decidir cómo se protege (p. ej. token de portal en el enlace del billete) — decisión del
   coordinador/dueño.
2. **`public/js/pages/portal.js` — networking por escaneo de QR sigue roto (preexistente, S12)**:
   `toggleNetQR`/`handleNetQR` mandan lo escaneado como `to_guest_token` a `/networking/connect`,
   que espera un **token de portal** firmado (`src/routes/networking.routes.js:87-89`), mientras la
   imagen `/guests/qr/:id` que escanean codifica ahora el `qr_token` (antes codificaba el id).
   Con el cambio de esta fase el QR de networking al menos lleva un secreto estable por invitado,
   pero networking/connect no lo aceptará hasta que esa ruta (o el lector del portal) hable el
   mismo idioma. Ya estaba roto antes (mandaba el id). No es de esta fase: sugerencia para la
   siguiente — que el QR de networking codifique el portal_token o que networking/connect acepte
   el qr_token.
3. **`public/html/pages/portal.html` no carga generador de QR**: si algún día se quiere el QR del
   portal dibujado en el cliente (sin depender de la imagen del servidor), hay que añadir
   `/vendor/qrcode-generator/1.4.4/qrcode.js` + `/js/modules/check-qr.js` ANTES de `portal.js`
   (la prueba A27-6 fija el orden). No fue necesario para este hallazgo.

## Pendientes / NO VERIFICADO

- La prueba con cámara real y navegador la hace el coordinador (guion arriba).
- Version bump + tag: lo registra el coordinador al integrar (yo no hago git de escritura).
