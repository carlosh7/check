# Fase 4 · 09 — Fuentes auto-alojadas (v12.44.859, 2026-12-29)

Las fuentes de Google eran **lo único que la aplicación seguía pidiendo a servidores ajenos**
(14 páginas). Desde este cambio no queda ninguna petición externa en las páginas de
`public/html/pages/`: Inter, Plus Jakarta Sans, Manrope y Material Symbols se sirven de
`/vendor/fonts` mediante `/css/fonts.css`. El estado vive aquí por si la sesión se corta.

## Qué se hizo

1. **Inventario** (2026-12-29): 13 páginas de `public/html/pages/` + `index.html` pedían
   `fonts.googleapis.com`; `fonts.gstatic.com` solo aparecía como destino del CSS de Google.
   Familias: Inter 300-900 (landing) / 400-900 (12 páginas); Plus Jakarta Sans 400-800 +
   Manrope 800 + Material Symbols **variable** `wght,FILL@100..700,0..1` (ticket.html);
   Inter 400-700 + Material Symbols estática (index.html). Sin `@import` ni `@font-face`
   en `public/css/`; sin cadenas de Google en `public/js/**` (solo `server.js` la CSP).
   Iconos Material Symbols en uso: **136 ligaduras distintas** (app-shell 113, index 2,
   registro 3, ticket 4 en HTML + `error`/`event` que inyecta `ticket.js`, resto en el JS
   del panel). **No hay `font-variation-settings`/FILL en ningún CSS**: la variable de
   1,1 MB no aportaba nada en el billete.
2. **Descarga** con `curl` y User-Agent de Chrome 131 a carpeta temporal nueva
   (`/tmp/fase4-descarga`), verificación de firma `wOF2` + apertura con fontTools, y copia
   a `public/vendor/fonts/<familia>/`. Google sirve **fuentes variables** (un woff2 por
   subconjunto para todos los pesos; verificado: los 7 woff2 de Inter que devuelve css2 son
   idénticos entre sí por md5). Licencias oficiales: OFL-1.1 de Inter, Plus Jakarta Sans y
   Manrope; **Apache-2.0** para Material Symbols (no es OFL).
3. **Subconjuntos de Material Symbols** generados aquí con fontTools 4.69.1 (venv efímero en
   `/tmp`): se recorta el GSUB a las ligaduras pedidas y luego `fontTools.subset`.
   - `material-symbols-outlined-pages.woff2` — 2.864 B, ligaduras
     `download, error, event, location_on, share, shield_checked` (ticket + registro).
   - `material-symbols-outlined-app.woff2` — 35.220 B, las 136 del panel; **preparada para
     index.html/app-shell**, la activa el coordinador (ver abajo).
   - La variable completa era **1.147.036 B**.
4. **`public/css/fonts.css`** (nuevo): 7 `@font-face` (Inter 300-900 latin/latin-ext, PJS
   400-800 latin/latin-ext, Manrope 800 latin/latin-ext, Material Symbols) con los mismos
   `unicode-range` y `font-display: swap` que servía Google, más la regla de clase
   `.material-symbols-outlined` idéntica a la de la hoja css2 (métricas de los iconos).
5. **Etiquetas reescritas** en las 13 páginas (bloque viejo dejado comentado con
   `BLOQUE RETIRADO (v12.44.859…)`): 11 páginas Inter + landing + ticket apuntan ahora a
   `/css/fonts.css?v=12.44.859`. **registro.html** (que no tenía etiqueta de fuentes y usaba
   `material-symbols-outlined` sin cargarla — icono como texto crudo) recibe el link y SU
   ICONO QUEDA ARREGLADO (ligaduras `shield_checked`, `location_on`, `error` presentes).
6. **`public/vendor/README.md`**: 4 filas nuevas (origen, fecha, huellas md5) + nota de
   mantenimiento (cómo regenerar un subconjunto).
7. **Tests**: A27-1 (`tests/hardening-qr-2026-12-29.test.js`) sin la excepción de Google;
   lista LICENCIAS del test fase3 con las 4 licencias de fuentes; test nuevo
   `tests/hardening-fuentes-2026-12-30.test.js` (F1 archivos de cada @font-face, F2
   licencias, F3 huellas md5 fijadas, F4 nada de Google vivo en HTML de `public/`, F5 las
   páginas cargan fonts.css, F6 el subconjunto cubre todas las ligaduras de ticket/registro).

## Bytes por página (primera visita, sin caché)

| Página | Antes (Google) | Después (local) | Diferencia |
|---|---|---|---|
| Página Inter típica (11) | 14.826 css2 + 48.368 Inter latin + 85.164 latin-ext = **148.358 B** | 4.444 fonts.css + 133.532 (mismos woff2) = **137.976 B** | −10.382 B y **0 peticiones a terceros** |
| landing.html (Inter 300-900) | 17.297 + 133.532 = **150.829 B** | **137.976 B** | −12.853 B |
| ticket.html | 10.611 css2 PJS+Manrope + 688 css2 MSym + 49.076 PJS + 22.056 Manrope + **1.147.036 MSym variable** = **1.229.467 B** | 4.444 + 49.076 + 22.056 + **2.864 MSym subconjunto** = **78.440 B** | **−1.151.027 B (−93,6 %)** |
| registro.html | 0 de fuentes (icono ROTO: texto crudo) | 4.444 + 2.864 (+ Inter ≤133.532 si su CSS la usa) | icono arreglado |

En la tanda de páginas Inter el ahorro bruto es pequeño (los woff2 son los mismos): el
beneficio real es **cero terceros** (privacidad, CSP más dura, autonomía si Google cae o
bloquea).

## Para el coordinador (archivos que no son míos)

1. **`index.html` (líneas 11-13)** — tres etiquetas:
   - RETIRAR `<link rel="preconnect" href="https://fonts.googleapis.com">`.
   - SUSTITUIR `<link href="…css2?family=Inter:wght@400;500;600;700…">` por
     `<link rel="stylesheet" href="/css/fonts.css?v=<VERSIÓN>">`.
   - SUSTITUIR `<link href="…css2?family=Material+Symbols+Outlined">` — el panel usa 113+
     iconos y el subconjunto de fonts.css solo trae 6: hace falta una hoja del panel
     (p. ej. `public/css/fonts-app.css`, NO creada — fuera de mis archivos) cuyo único
     @font-face apunte a `/vendor/fonts/material-symbols/material-symbols-outlined-app.woff2`
     (`font-weight: 100 700`, sin unicode-range) + la regla de clase
     `.material-symbols-outlined` (misma que fonts.css). Cargándola DESPUÉS de fonts.css,
     su declaración pisará la de pages solo en el panel. La variante `…-app.woff2` (136
     ligaduras, 35 KB) ya está en el vendor con huella fijada en el test nuevo.
2. **`app-shell.html`**: NO hay que cambiar nada (no pide fuentes; se abre dentro de
   index.html y hereda sus hojas).
3. **`tests/hardening-qr-2026-12-29.test.js`**: cuando index.html esté cambiado, devolver
   `index.html` a la lista `paginas` (hay comentario en el sitio exacto) — el test debe
   volver a cubrirlo y pasar en verde.
4. **`server.js` (política de contenido, ~líneas 306-327)**: quitar
   `https://fonts.googleapis.com` de `styleSrc` y `https://fonts.gstatic.com` de `fontSrc`
   (dejan de usarse; `fontSrc` queda en `'self'`, que sirve los woff2). Actualizar el
   comentario «Solo quedan las fuentes de Google… pendientes de auto-alojar».
5. **M6-1 (`tests/hardening-fase3-servidor-2026-12-29.test.js`)**: los woff2 no van en la
   lista VENDOR porque el content-type esperado solo admite js/css/png; si se quieren
   cubrir por HTTP, ampliar ese regex (fuera de mi encargo). Las LICENCIAS de fuentes sí
   están añadidas (M6-2 las sirve: la Apache de MSym matchea el regex de textos).

## Evidencia

- **Rojo antes** (A27-1 sin excepción, con las etiquetas viejas aún en index.html):
  `Tests: 1 failed, 19 passed` — fallo exacto:
  `index.html → https://fonts.googleapis.com`, `…css2?family=Inter:wght@400;500;600;700…`,
  `…css2?family=Material+Symbols+Outlined`.
- **Verde después**: `npx jest tests/hardening-qr-2026-12-29.test.js` → `Tests: 20 passed`;
  `tests/hardening-fuentes-2026-12-30.test.js` → `Tests: 8 passed`; tanda conjunta de las
  dos → `Test Suites: 2 passed, Tests: 28 passed`. El test nuevo se vio fallar también
  retirando temporalmente un woff2 (`F1+F3 en rojo, 2 failed`) y restaurado con huella
  intacta (`773c6eeb…` re-verificada).
- **Navegador** (servidor estático mínimo propio en 127.0.0.1:3987, Playwright + Chrome del
  sistema `channel:'chrome' headless`, patrón de `scripts/qa/validate-browser.js`):
  - `registro`: 12 peticiones, **EXTERNAS: 0**, `fonts.check` Inter=true, Material Symbols=true.
  - `ticket`: 14 peticiones, **EXTERNAS: 0**, PJS=true, Manrope=true, Material Symbols=true.
  - `kiosk`: 6 peticiones, **EXTERNAS: 0**.
  - Capturas: `/tmp/fase4-fuentes-registro.png`, `/tmp/fase4-fuentes-ticket.png`,
    `/tmp/fase4-fuentes-kiosk.png` (iconos dibujados como iconos, no texto crudo).
  - Servidor matado con `kill 4068997` exacto (verificado: curl sin conexión).
- `npx eslint` de los tres tests: OK. `node --check` de los tres: OK.

## Pendiente / cosas vistas sin tocar

- **NO VERIFICADO con servidor real**: la tanda conjunta con
  `tests/hardening-fase3-servidor-2026-12-29.test.js` falla COMPLETA porque el servidor no
  arranca con base temporal limpia: `SqliteError: no such table: guests` en
  `src/utils/schema.js:184` (vía `database.js`) — archivos que OTRO agente está editando
  (`git status`: `database.js` M). No es de esta fase; cuando el esquema vuelva a arrancar,
  M6-1/M6-2 deben pasar (la lista LICENCIAS nueva es sintácticamente correcta: eslint +
  node --check OK; las licencias existen y los textos matchean el regex de M6-2).
- **kiosk.html** usa `font-family: Inter` (kiosk-page.css) y NO carga ninguna fuente — ANTES
  tampoco (nunca tuvo etiqueta de Google): Inter caída **preexistente**, sin regresión con
  este cambio. Si se quiere arreglar, es una etiqueta para el coordinador.
- `calendar.html`, `survey.html`, `legal-*.html` no usan ni cargan fuentes: sin cambios.
- `document.fonts.check` en kiosk da `true` para Inter aunque nadie declara la fuente: es
  un artefacto de la API (sin @font-face, check no puede fallar). La prueba real de kiosk
  es 0 externas + sin regresión.
- La CSP actual (`styleSrc` con fonts.googleapis.com) sigue permitiendo que index.html
  cargue Google hasta que el coordinador cierre el punto 1 y 4 de arriba.
- Descarga y venv efímeros en `/tmp/fase4-descarga` y `/tmp/fase4-venv` (datos no
  confiables nunca ejecutados desde allí; el repo solo recibió copias verificadas).
