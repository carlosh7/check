# Fase 4 — 04 · Rutas jubiladas, alias de registro, montajes únicos, optimizador de fotos y topes de acceso (v12.44.859)

Nota de aterrizaje del paquete B2/B3/B4/B5/B6 de la auditoría 2026-12-28, Fase 4.
Escrita por si la sesión se corta: el estado vive aquí.

## Qué se arregló y por qué

### B2 — toolbar_v16.html jubilada (`server.js`)
- La página `public/html/pages/toolbar_v16.html` ya no existe, pero `server.js` seguía con
  `res.sendFile` para `/toolbar_v16.html`: la URL caía al manejador de errores (404 con cuerpo
  «Error interno del servidor» y ruido en el log). Línea retirada **comentada**
  (`// BLOQUE RETIRADO (v12.44.859, B2)…`). Ahora responde el 404 limpio «Recurso no encontrado».
- Complemento necesario: el final del fallback SPA servía `index.html` (200) a cualquier ruta
  con punto que no existiera; se añadió el mismo guardia que ya usaba el catch-all de
  `src/routes/index.js` (`!req.path.includes('.')`), con comentario. Sin él, la jubilación
  habría convertido el fallo en un 200 del SPA, no en el 404 pedido.

### B3 — `GET /mi-evento/registro` respondía 404 (`src/routes/index.js`)
- El alias `/:eventName/registro` apuntaba a `rootDir/registro.html` (no existe); el archivo
  real vive en `public/html/pages/registro.html` — igual que sus hermanos `/:slug/kiosko`,
  `/:slug/portal`, …, que ya resolvían bien. Se resuelve ahora con una **lista corta de carpetas
  candidatas** (con comentario): `public/html/pages/registro.html` → `public/registro.html` →
  `registro.html` (raíz, por compatibilidad; nunca ha existido). El parámetro `:eventName`
  **nunca** entra en el path del archivo: no hay agujero posible.
- Endurecimiento extra pedido por el encargo: el fallback SPA de `server.js` respondía
  index.html (200, sin fuga) a rutas con `..` tipo `/mi-evento/../.env`. Ahora un guardia
  `req.path.includes('..')` las manda al 404 limpio (comentario B3). Los recorridos contra
  `/uploads` siguen en 403 (`preventPathTraversal` + `serve-static`), sin lectura fuera de
  `public/` y sin contenido de `.env` ni de `server.js` (fijado por el test nuevo).

### B4 — un solo registro de `/` y un solo montaje de `/uploads`
- `/` estaba registrada 3 veces (`server.js` anti-caché → `src/routes/index.js` que responde →
  fallback de `server.js`). El que decidía era el segundo: la respuesta real llevaba
  `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate` (sin `private`).
  Queda UN registro en `src/routes/index.js` con exactamente esas cabeceras; los otros dos
  bloques quedan comentados (`// BLOQUE RETIRADO (v12.44.859, B4)…`). La parte `/index.html`
  del fallback se conserva (llegaba de verdad y lleva su `Cache-Control: no-cache`).
- `/uploads` se montaba 4 veces (3 en `server.js` — repo, `DATA_PATH/uploads`,
  `DATA_PATH/photos` — y 1 en `src/routes/index.js`, la única con `preventPathTraversal`
  delante). Queda UN montaje en `src/routes/index.js`: protección delante y las MISMAS raíces
  en el MISMO orden (repo → `DATA_PATH/uploads` → `DATA_PATH/photos`) con las opciones
  endurecidas (`dotfiles: 'deny'`, `index: false`, `maxAge: '1d'`). Respuesta idéntica: mismo
  MIME, `Cache-Control: public, max-age=86400`, 404 JSON para lo inexistente, sin listado de
  directorios, 403 para `..`.

### B6 — optimizador real de fotos del álbum (`src/routes/album.routes.js` + `src/routes/index.js`)
- Antes: `optimizeUploadedImage` (`src/routes/index.js`) solo volvía a llamar al middleware de
  subida y **no estaba montado en ninguna ruta** — las fotos del álbum se guardaban tal cual,
  con sus EXIF (la ubicación donde se tomó la foto viajaba a la carpeta pública).
- Ahora la subida real del álbum (`POST /api/album/upload`, multer de **disco**) pasa por el
  optimizador, implementado en `album.routes.js` y **montado solo ahí**:
  - `.rotate()` hornea la orientación EXIF en los píxeles;
  - **sin metadatos**: sharp los descarta salvo lo pedido — el EXIF/GPS se va; solo se conserva
    el perfil de color (`.keepIccProfile()`), que no es dato personal;
  - lado mayor máximo **1920 px** (`MAX_ALBUM_PHOTO_SIDE`), `withoutEnlargement` (no agranda);
  - recompresión **en su propio formato**: JPEG calidad **82** con mozjpeg, WebP 82,
    PNG sin pérdida (`compressionLevel: 9`) — un logo con transparencia sigue siendo PNG con
    transparencia; la extensión no cambia (el nombre lo pone multer según el mimetype);
  - **400** para archivos que declaran ser imagen pero no tienen su firma mágica (un texto
    disfrazado de jpg) y para fotos de más de **50 megapíxeles** (`MAX_ALBUM_PHOTO_PIXELS`),
    borrando el archivo ya escrito por multer;
  - escritura atómica (temp + rename): nunca queda un archivo a medias servible;
  - **tolerancia deliberada**: una imagen con firma válida pero ilegible (p. ej. el JPEG mínimo
    de 22 bytes que usa `tests/hardening-album-2026-12-28.test.js`) se conserva tal cual — el
    mismo comportamiento de antes — para no romper subidas existentes;
  - los **GIF pasan intactos** (sharp no trata bien los animados).
- ¿A quién NO afecta? **Solo** está montado en la subida del álbum. Llamadores revisados:
  `optimizeUploadedImage` no tenía ninguno (estaba sin montar) y `imageUploadMiddleware` solo
  lo referenciaba el propio `optimizeUploadedImage`. Logos, favoritos y fotos de perfil usan
  multer en `events.routes.js` y otras rutas que no pasan por aquí — sin cambios.
- En `src/routes/index.js`, `optimizeUploadedImage` conserva el nombre y **delega** en el real
  (requerir en el otro sentido sería una carga circular: index.js ya requiere album.routes);
  exporta el middleware y las dos constantes para pruebas y montajes futuros. El viejo bloque
  de import de `imageOptimizer` quedó comentado (`BLOQUE RETIRADO (v12.44.859, B6)`).

### B5 — topes de acceso (`server.js` + `src/middleware/rate-limiter.js` + `src/routes/auth.routes.js`)
- `GET /api/signup/status` **sale del tope `auth`**: tiene tope propio y holgado
  `limiters.signupStatus` (**600/15 min**, configurable con `SIGNUP_STATUS_RATE_MAX/_WINDOW_MS`).
  Detalle importante descubierto al probar: el montaje por prefijo `/api/signup` coincidía
  TAMBIÉN con `/api/signup/status`, así que montar el holgado antes no bastaba — el `auth`
  50/15 seguía contando (la 51.ª consulta daba 429 en la corrida roja). **Arreglo de causa
  raíz**: se retiró `app.use('/api/signup', limiters.auth)` (comentado) porque el POST ya lleva
  sus topes estrictos propios dentro del router (authLimiter 5/min + signupRateLimiter 10/h):
  la protección se afina, no se debilita.
- **Login por dirección**: sube de 5 a **10 intentos/minuto** — limitador nuevo
  `limiters.login` (`LOGIN_RATE_MAX/_WINDOW_MS`, por defecto 10/60 s), montado en `server.js`
  junto al `auth` (50/15). El `authLimiter` (5/min) se retiró de la ruta de login (comentado)
  y se queda para **signup, setup/admin y delete-account** (estrictos, 5/min por dirección).
  Se monta en `server.js` (nivel app) a propósito: así los tests que montan el router aislado
  (hardening-auth) no lo ven y no hay que tocarlos.
- **Bloqueo por cuenta**: se conserva el mecanismo único que ya existía (M10b de la Fase 2 en
  `auth.routes.js`): **8 fallos en 15 min** → bloqueo de 15 min (variables
  `AUTH_LOCKOUT_*`; se deja en 8 como estaba, según coordinador). Ya se **reinicia al acertar**
  (`clearLoginFailures`, línea ~313) — se añadió prueba que lo fija. **NO se creó un segundo
  bloqueo por cuenta.** Novedad: el 429 del bloqueo ahora lleva cabecera **`Retry-After`**
  en segundos (`loginLockRetryAfterSeconds`). Los 429 de express-rate-limit ya llevan
  `Retry-After` (standardHeaders). Mensajes claros en español en todos los topes nuevos.
- Interacción cuidada: 8 fallos por cuenta caben holgados en 10/min por dirección.
- `trust proxy`: la app ya hace `app.set('trust proxy', 1)` en `server.js:381`, coherente con
  el proxy inverso (Nginx Proxy Manager; con Cloudflare delante serían 2 saltos). express-rate-limit
  7.5.1 solo avisa si es `true` (no lo es): **sin avisos de validación en consola**. No se tocó.

## Archivos tocados (dueños)
| Archivo | Cambio |
|---|---|
| `server.js` | B2 línea toolbar retirada; guardia `..` y guardia `.` en el fallback; `/` única y `/uploads` única (bloques comentados B4); montajes `limiters.login` y `limiters.signupStatus` (B5) |
| `src/routes/index.js` | B3 candidatas para `/:eventName/registro`; `/` única (comentario B4); `/uploads` única con protección; `optimizeUploadedImage` delega y exporta (B6); import viejo comentado |
| `src/routes/album.routes.js` | B6 optimizador real (constantes + firmas + middleware con escritura atómica), montado en `POST /upload`, exportado |
| `src/routes/auth.routes.js` | B5 `authLimiter` fuera del login (comentado); `Retry-After` en el 429 del bloqueo por cuenta |
| `src/middleware/rate-limiter.js` | B5 limitadores nuevos `login` (10/min) y `signupStatus` (600/15 min) con env configurables |
| `tests/hardening-rate-limit-2026-12-29.test.js` | Añadido describe B5 (5 pruebas) sobre el montaje réplica de server.js; M11 intacto |
| `tests/hardening-imagenes-2026-12-30.test.js` | **Nuevo**: optimizador con supertest sobre la ruta real del álbum (5 pruebas) |
| `tests/hardening-rutas-2026-12-30.test.js` | **Nuevo**: servidor real (`node server.js`) para B2/B3/B4 (7 pruebas) |
| `docs/user/12-contenido/02-album.md` | «las fotos del álbum se reducen automáticamente a 1920 píxeles y se les retira la información de ubicación» + formato conservado y rechazos |
| `docs/user/07-administracion/13-solicitar-acceso-y-registro.md` | cómo funciona ahora el bloqueo por intentos (10/min por conexión, 8 fallos por cuenta que se reinicia al acertar) |

## Evidencia (comandos y salidas)

### Rojo (código de HEAD reconstruido con `git archive` en /tmp — el árbol vivo ya tenía los arreglos)
```
tests/hardening-rutas-2026-12-30.test.js
  ● B2 … toolbar_v16.html da un 404 limpio
  ● B3 … /mi-evento/registro sirve el registro.html real
  ● B3 … ninguna ruta con ".." deja leer archivos fuera de public/
  Tests:       3 failed, 4 passed, 7 total
tests/hardening-imagenes-2026-12-30.test.js
  ● 1..5 (todas las B6)
  Tests:       5 failed, 5 total
tests/hardening-rate-limit-2026-12-29.test.js
  ● B5 1 (11.º intento → 429)   ● B5 2 (bloqueo por cuenta + Retry-After)
  ● B5 4 (60× signup/status)    ● B5 5 (topes nuevos existen)
  Tests:       4 failed, 6 passed, 10 total
```
(B5-3, «reinicio al acertar», pasa en rojo: ese comportamiento ya existía y la prueba lo fija.)

### Verde (árbol real)
```
rutas:       Tests:       7 passed, 7 total
imagenes:    Tests:       5 passed, 5 total
rate-limit:  Tests:       10 passed, 10 total
```

### Regresión (encargo 7)
```
D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest \
  tests/hardening-rate-limit-2026-12-29.test.js tests/hardening-fase3-servidor-2026-12-29.test.js \
  tests/hardening-auth-2026-12-29.test.js tests/hardening-album-2026-12-28.test.js tests/api.test.js \
  --runInBand
Test Suites: 5 passed, 5 total
Tests:       52 passed, 52 total
```
Extra de seguridad: `hardening-fase2-integracion` + `hardening-public` + `hardening-events`
→ `Test Suites: 3 passed, Tests: 39 passed`.

### eslint y node --check
```
node --check server.js src/routes/index.js src/routes/album.routes.js \
  src/routes/auth.routes.js src/middleware/rate-limiter.js   → OK
npx eslint <los 5 + los 3 tests> → 0 errors; 8 warnings, TODOS preexistentes en HEAD
  (await-in-loop del buscador de puertos y de los tests M11; db sin usar en rate-limiter línea 3;
  prefer-const en auth.routes:364)
```

### Paso 0 — captura en vivo (producción simulada, puerto 3987, DATA_PATH temporal)
`/tmp/fase4-rutas-antes.txt` → `/tmp/fase4-rutas-despues.txt`. El `diff` solo muestra:
1. `/mi-evento/registro`: **404 (error interno) → 200 HTML** (esperado, B3);
2. `/toolbar_v16.html`: **404 cuerpo «Error interno del servidor» (62 B) → 404 «Recurso no encontrado» (33 B)** (esperado, B2);
3. `/api/signup/status`: **RateLimit-Policy 50;w=900 → 600;w=900** (esperado, B5);
4. `/mi-evento/../.env`: **200 index.html → 404 JSON** (esperado, endurecimiento B3 pedido por el encargo);
5. `Content-Length` de `/html/app-shell.html` y `/registro.html` **cambió por edits de OTRO agente** en `public/` durante la sesión (48 y +4 líneas; verificación: `git status --porcelain public/html/`). No es de este paquete.
Todo lo demás (códigos y cabeceras de `/`, `/favicon.ico`, `/uploads/…`, `/uploads/`, `/api/health`, `/mi-evento/kiosko` y los 403 de recorrido) salió **idéntico**, incl. `RateLimit-Remaining: 299` en health en ambas capturas. Los servidores de prueba se mataron con `kill <pid>` exactos (4041998, 4082282).

## Pendiente / para el coordinador
1. `scripts/qa/validate-api-fase2.js` (no es mío): con el tope por dirección en 10/min, las esperas de un minuto de las líneas **103, 116 y 118** (`setTimeout(r, 62000)`) ya no son necesarias — hoy solo frenan el guion. La comprobación «2b» en sí sigue pasando (8 fallos → 429 con mensaje «bloqueada»; ahora además lleva `Retry-After`, que el guion no mira).
2. `public/html/app-shell.html` y `public/html/pages/registro.html` los está editando otro agente (48/+4 líneas); mis pruebas fijan cabeceras/códigos, no contenido, así que no hay conflicto.
3. Observación fuera de alcance: `GET /api/setup/status` (wizard) sigue bajo el tope `auth` 50/15 por el prefijo `/api/setup` (`server.js`). Es la pantalla de primer arranque (solo visible sin usuarios), así que el riesgo es bajo; si se quiere, mismo tratamiento que signup/status.
4. `docs/user/10-seguridad/01-dos-factores-y-recuperacion.md` ya describía «8 intentos → bloqueo 15 min» y sigue exacto; no se tocó.
5. El version bump y los tags: los registra el coordinador (package.json no es mío); comentarios en código usan v12.44.859.

## Cosas raras vistas sin tocar
- En la primera captura «antes» había contaminación del limitador de `/api/health` (la sonda de arranque gastaba peticiones y el `RateLimit-Remaining` salía 296); se recapturó con sonda contra `/` (sin limitador) y quedaron limpios ambos lados.
- `grep` del equipo es ugrep y con regex largas falla (ya avisaba el reglamento): se usaron patrones cortos.
- Había otros dos `node server.js` corriendo en la máquina (otros agentes): solo se mataron los PID propios.
