# Fase 4 — Networking por QR: el código del asistente ya sirve para conectar (11-networking-qr)

**Versión:** v12.44.859 · **Fecha:** 2026-12-30 · **Agente:** sub-agente Fase 4 (networking/QR)

## Qué se arregló y por qué

En el portal del asistente, «Conectar» por QR (`toggleNetQR`/`handleNetQR` en
`public/js/pages/portal.js`) mandaba el texto leído como `to_guest_token` a
`POST /api/networking/connect`, y esa ruta (`src/routes/networking.routes.js`) esperaba un
**token de portal firmado** (`<guestId>.<hmac>`, ver `src/security/portal-token.js`). Pero desde
el hallazgo A28 la imagen QR que comparte cada asistente (`GET /api/guests/qr/:guestId?t=<token
de portal>`) codifica su **`qr_token` crudo** (UUID, la credencial de check-in). Resultado: todo
escaneo respondía **404 «Invitado no encontrado»** y la función llevaba rota desde que los QR ya
no llevaban tokens de portal (antes mandaba el identificador del invitado, también fallaba).

**Solución de raíz (la recomendada por el encargo, un solo código por asistente):** la MISMA
imagen sirve para entrar por kiosco y para conectar. `POST /api/networking/connect` resolvió
siempre el destino con `guestByPortalToken`; ahora lo hace con un ayudante nuevo
`resolverDestino(toToken, eventId)` que prueba primero el token de portal firmado (camino que
usan las sugerencias del portal, `connectSuggestion`) y luego el `qr_token` crudo con
`findGuestByQrToken` (`src/utils/event-db.js`), **exigiendo que ambos asistentes sean del mismo
evento**. La credencial del que escanea sigue siendo SOLO su token de portal (`from_guest_token`);
su `qr_token` no vale como credencial — es la llave del check-in.

### Reglas del endpoint arreglado (`POST /api/networking/connect`)

- `from_guest_token`: token de portal firmado y válido → si no, **403 «Token de portal
  inválido»** (antes: 404 genérico «Invitado no encontrado»).
- `to_guest_token`: token de portal firmado del otro **o** su `qr_token` crudo.
  - No identifica a nadie → **404 «No se reconoce ese código»**.
  - Es de otro evento → **403 «Ese código no es de este evento»**.
- Autoconexión (el propio código) → **400 «No puedes conectarte contigo mismo»** (como antes).
- Idempotente: repetir el escaneo devuelve `alreadyConnected: true` y NO duplica filas (ya lo
  era: `UNIQUE(event_id, from_guest_id, to_guest_id)` + chequeo previo; sigue igual).
- Sigue siendo mutua: se inserta la fila en ambos sentidos (como antes).
- La respuesta solo expone `guest: { name }` — ni email ni `qr_token` del otro (como antes).

### Cliente (`public/js/pages/portal.js`)

- El recorte a ciegas `qrText.split('/').pop()` (pensado para la vieja URL by-id) se jubila
  comentado; lo sustituye `textoQrLeido(qrText)`: el QR lleva el `qr_token` crudo y se manda tal
  cual, solo recortando espacios (algunos lectores añaden saltos de línea).
- El aviso «¡Este es tu propio código!» compara ahora también con el `qr_token` propio
  (`guestData.guest.qr_token`, que el portal ya recibe de `/portal/:guestId`); el servidor ya
  rechazaba la autoconexión, esto solo mejora el mensaje.
- Los errores del servidor ya se muestran tal cual en el `alert` («Ese código no es de este
  evento», «No se reconoce ese código», etc.); no hizo falta cambiar ese camino.

## Archivos tocados

| Archivo | Cambio |
|---|---|
| `src/routes/networking.routes.js` | Import de `findGuestByQrToken`; ayudante `resolverDestino`; bloque viejo del handler jubilado comentado (`BLOQUE RETIRADO (v12.44.859, networking por QR)`); errores 403/404 claros; comentario de cabecera de la ruta actualizado. |
| `public/js/pages/portal.js` | `textoQrLeido()` nueva; `split('/')` jubilado comentado; auto-detección de propio código con `qr_token`. |
| `tests/networking-qr-2026-12-30.test.js` | NUEVO: 9 pruebas (NET-1…NET-8), supertest, sin token de usuario, BD privada temporal. |
| `docs/user/06-webhooks/02-networking-portal.md` | Guía de usuario actualizada (un solo código + mensajes de error). |
| `docs/auditoria-2026-12-28/fase4/11-networking-qr.md` | Esta nota. |

NO se tocó `public.routes.js` (no hizo falta la línea extra de parámetro: `findGuestByQrToken`
ya existía en `src/utils/event-db.js` y la imagen QR ya codifica el `qr_token` desde A28).

## Evidencia

### Rojo (antes del arreglo) — el defecto reproducido

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/networking-qr-2026-12-30.test.js --runInBand; rm -rf "$D"
  ● NET-1 — el qr_token crudo del otro asistente (lo que lleva hoy su QR) conecta › A escanea el código de B → 200, conexión mutua y solo el nombre en la respuesta
    Expected: 200
    Received: 404
  ● NET-2 … ● NET-7 (todas las del nuevo camino y de errores claros fallan igual)
Test Suites: 1 failed, 1 total
Tests:       8 failed, 1 passed, 9 total
```

(Nota: las primeras ejecuciones no llegaron a correr porque otro agente estaba reordenando
`src/utils/schema.js` a la vez y la carga de `database.js` fallaba con «no such table: guests»;
se esperó a que el árbol estabilizara — verificado con carga limpia de `database.js` — y este
rojo ya es del defecto real.)

### Verde (tras el arreglo)

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/networking-qr-2026-12-30.test.js --runInBand; rm -rf "$D"
  NET-1 ✓ A escanea el código de B → 200, conexión mutua y solo el nombre en la respuesta
  NET-2 ✓ escanear de nuevo → alreadyConnected y siguen habiendo 2 filas
  NET-3 ✓ A escanea su propio qr_token → 400
  NET-4 ✓ qr_token de C (evento B) con event_id A → 403 claro
  NET-5 ✓ from_guest_token basura → 403   ✓ el qr_token propio no vale como credencial de from
  NET-6 ✓ código desconocido → 404 claro
  NET-7 ✓ A conecta con D vía token de portal → 200   ✓ portal token de otro evento → 404 claro
Test Suites: 1 passed, 1 total
Tests:       9 passed, 9 total
```

### Regresión

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/networking-qr-2026-12-30.test.js tests/backend.test.js tests/hardening-kiosco-codigos-2026-12-30.test.js --runInBand; rm -rf "$D"
Test Suites: 1 failed, 2 passed, 3 total
Tests:       1 failed, 129 passed, 130 total
```

El único fallo NO es de networking: `backend.test.js` → «POST /api/deploy/webhook returns 401
without valid signature» espera 401 y recibe **503**, porque OTRO agente acaba de cambiar
`src/routes/deploy.routes.js` (v12.44.859: sin `DEPLOY_WEBHOOK_SECRET` el webhook responde 503)
y aún no ha actualizado esa expectativa de `tests/backend.test.js` (el diff sin commitear de
`deploy.routes.js` está en el árbol). Anotado para el coordinador; no lo toqué (no es mi
archivo dueño y el cambio es legítimo y reciente).

### Lint y sintaxis

```
$ npx eslint src/routes/networking.routes.js public/js/pages/portal.js tests/networking-qr-2026-12-30.test.js
✖ 3 problems (0 errors, 3 warnings)   ← los 3 avisos son PREEXISTENTES: portal.js:1 'API' let,
                                        portal.js:45 no-useless-escape (escJs antiguo) y
                                        portalSelfOkLegacy sin usar (conservada a propósito, v12.44.854)
$ node --check src/routes/networking.routes.js   → OK
$ node --check public/js/pages/portal.js         → OK
```

## Qué debería verse en un navegador real (guion para el coordinador)

Montaje: dos pestañas del portal del MISMO evento (asistente A y asistente B), cada una con su
enlace `…/portal.html?g=<guestId>&t=<token de portal>`; como cámara, valen las DevTools
(«Capture node screenshot» no vale: hace falta un lector — lo práctico es abrir el QR de B en
otra pantalla/móvil y apuntar con la cámara del equipo de A; o inyectar el texto con un lector
fingido). Pasos:

1. **Pestaña de B → pestaña «Billete» (o Networking):** ve su QR personal (la imagen
   `networking-qr-img` / `qr-img`). Ese QR ahora lleva el `qr_token` crudo de B (desde A28).
2. **Pestaña de A → pestaña «Networking» → «Escanear código»:**
   - Al leer el QR de B, A ve `alert('✅ ¡Conexión realizada con <nombre de B>!')` y su lista de
     conexiones se refresca con B (nombre + email/organización).
   - En la pestaña de B, al recargar la pestaña Networking, B también ve a A (la conexión es
     mutua: dos filas, una por sentido).
3. **Casos de error visibles:**
   - A escanea SU propio QR → `alert('¡Este es tu propio código!')` (nada se crea).
   - A escanea de nuevo a B → `alert('Ya estás conectado con <nombre de B>')` (sin duplicar).
   - A escanea el QR de un asistente de OTRO evento → `alert('❌ Ese código no es de este evento')`.
   - Un texto que no identifica a nadie (QR de prueba con «texto-de-nadie») → `alert('❌ No se
     reconoce ese código')`.
4. **Camino antiguo intacto:** en «Sugerencias», el botón «Conectar» sigue funcionando (manda el
   token de portal firmado del sugerido; NET-7 lo fija).

## Pendiente / para el coordinador

1. **`tests/backend.test.js` (no es mío):** la expectativa del deploy webhook (401 → ahora 503)
   quedó desfasada por el cambio simultáneo de otro agente en `src/routes/deploy.routes.js`;
   quién cierre ese hallazgo debe actualizarla.
2. **Prueba de navegador:** la de arriba (dos pestañas + cámara real o lector fingido); yo NO
   levanté la app (otros agentes editan).
3. `src/utils/schema.js`/`database.js` estaban a mitad de edición de otro agente durante parte
   de mi sesión (rompían la carga de la BD para TODOS los jest); al cerrar su edit quedó
   estable y mi rojo/verde se tomó después. Si algo de mi fase falla en integración, revisar
   primero que la carga de `database.js` sigue limpia.
