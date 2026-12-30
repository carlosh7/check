# Fase 4 / ítem 4 — La marca del evento se ve en su registro público (v12.44.859)

Agente: branding-registro. Fecha: 2026-12-29/30. Estado: **TERMINADO Y VERIFICADO**.

## Qué se arregló y por qué

La pestaña **Marca** de la configuración del evento guarda cinco valores (`brand_primary_color`,
`brand_logo_url`, `custom_css`, `brand_header_html`, `brand_footer_html` — los guarda
`public/js/app.js:13179-13196` y los persiste `src/routes/events.routes.js` GET/PUT `/:id/branding`)
y **ninguna página los pintaba**: el único consumidor era `brand_primary_color` en el kiosco
(alias `primary_color`, `src/routes/public.routes.js:345`). El texto de ayuda del editor apunta al
registro público («así se ve en el formulario de registro») y este no aplicaba nada.

Ahora el registro público (`public/html/pages/registro.html`) pide la marca ya saneada al servidor y
la aplica: color (variables CSS `--brand-primary` / `--brand-primary-rgb`), logo (hueco `#event-logo`
de la tarjeta), hoja CSS propia (`<link>` a `custom.css`) y cabecera/pie saneados en contenedores
propios encima y debajo del formulario. **Sin abrir la puerta a inyecciones**, con DOS barreras:

1. **Servidor** (`src/routes/brand.routes.js`, nuevo, público sin autenticación como el registro):
   - `GET /api/brand/:eventId` → JSON saneado: `{ primary_color, logo_url, has_custom_css,
     custom_css_url, header_html, footer_html }`. Evento inexistente → 404.
     - `primary_color`: solo `#RRGGBB`/`#RGB` (regex anclada) — cualquier otra cosa → `null`.
     - `logo_url`: solo rutas del propio servidor: relativas que empiezan por `/` (sin `//`, sin `..`,
       sin `\`) o absolutas http(s) cuyo host coincide con el de la petición; otro origen → `null`
       (un servidor ajeno delataría la IP de cada visitante).
     - `header_html`/`footer_html`: se sirven tal cual los guardó el organizador pero RECORTADOS a
       5.000 caracteres (`MAX_BRAND_HTML_CHARS`) — el saneado de verdad lo hace el navegador con
       lista blanca, donde se construye el documento (comentado así en el código).
     - `custom_css` no se devuelve como texto: se sirve por la ruta de abajo.
   - `GET /api/brand/:eventId/custom.css` → `text/css; charset=utf-8` y
     `Cache-Control: public, max-age=300` (con `Pragma` retirado, que el middleware de seguridad de
     `src/middleware/csrf.js` marca no-cache para todo `/api/`; el último middleware que toca la
     cabecera manda). Si la hoja contiene `@import`, `javascript:`, `expression(`, `-moz-binding`,
     `behavior:` o `url(...)` con origen ajeno al propio servidor, o pasa de 50 KB
     (`MAX_CUSTOM_CSS_BYTES`), **la hoja entera se retira**: responde
     `/* hoja retirada por seguridad */` (retirar solo la línea dejaría pasar ofuscaciones
     multilínea). Sin CSS propio → 404. Tipos MIME y caché fijados con `res.type`/`res.setHeader`
     con valores constantes: nada del contenido del organizador llega a una cabecera.
2. **Navegador** (`public/js/modules/safe-html.js`, nuevo, script clásico, expone `window.SafeHtml`):
   - `SafeHtml.limpiar(html) → DocumentFragment`: analiza con `DOMParser` (no ejecuta nada) y
     construye **nodos nuevos** solo con la lista blanca de etiquetas
     (`p, h1..h6, span, div, strong, em, b, i, u, s, small, ul, ol, li, br, hr, blockquote, a, img`);
     las peligrosas (`script, style, iframe, object, embed, form, input, button, svg, math`, …) se
     descartan ENTERAS; las desconocidas se desenrollan conservando el texto; comentarios fuera.
   - Atributos: `href` solo `http:`/`https:`/`mailto:`; `src` solo del propio servidor (un `img`
     sin ruta propia se descarga entero, así el navegador ni dispara la petición fantasma);
     `alt`, `title`, `target` estándar; **`rel="noopener noreferrer"` añadido SIEMPRE a los
     enlaces**; `on*` y resto de atributos nunca pasan.
   - Estilos en línea sin atributo `style`: se pasan por CSSOM (`nodo.style.cssText`), aceptando
     solo la lista blanca de propiedades inofensivas (`color`, `background-color`, `font-size`,
     `font-weight`, `font-style`, `font-family`, `text-align`, `text-decoration`, `margin*`,
     `padding*`, `border-radius`, `max-width`, `width`, `height`, `line-height`, `letter-spacing`);
     `position`, `top`, `z-index`, `background-image`, `transform`, `opacity`, `cursor`, `content`,
     `pointer-events`, … se descartan; valores con `url(`/`expression(`/`javascript:` también.
   - `SafeHtml.colorValido(texto)` → el color `#RGB`/`#RRGGBB` o `null`.
   - Al final lleva un guard de compatibilidad CommonJS para Jest (`module.exports = window.SafeHtml`
     solo si `module` existe; en el navegador no hace nada).

En la página: el script carga `safe-html.js?v=12.44.859` ANTES de `registro.js?v=12.44.859`.
`registro.js` añade `aplicarMarcaEvento()`: pide `GET /api/brand/<evento>` (el mismo id `?event=` que
ya usaba la página), fija las variables CSS del color (el CSS propio de la página las consume con
respaldo `#7c3aed` = el valor de siempre), pinta el logo de marca en `#event-logo` (tiene prioridad
sobre `reg_logo_url` del formulario; se ejecuta tras `loadEvent` para no pisarlo a mitad), añade el
`<link>` del CSS propio si procede, y llena `#brand-header` / `#brand-footer` (nuevos en el HTML,
`hidden` hasta tener contenido saneado) con `SafeHtml.limpiar`. **Si la petición falla o el evento no
tiene marca, no se toca nada y la página queda EXACTAMENTE como hoy** (los respaldos de las `var()`
son los valores fijos anteriores y los bloques de marca permanecen ocultos). Las etiquetas `<link>`
de fuentes NO se tocaron (cambio reciente de otro agente).

## Archivos tocados (dueños)

| Archivo | Cambio |
|---------|--------|
| `src/routes/brand.routes.js` | NUEVO — router público de marca (JSON saneado + custom.css) |
| `public/js/modules/safe-html.js` | NUEVO — saneador de navegador con listas blancas |
| `public/js/pages/registro.js` | Añade `aplicarMarcaEvento()` + `hexARgbTripleta()`; llamada final cambia de `loadEvent(); loadCaptcha();` a capturar la promesa de `loadEvent()` y llamar a la marca después (nada se retiró) |
| `public/html/pages/registro.html` | Contenedores `#brand-header`/`#brand-footer` + `<script>` de safe-html antes del de la página + `?v=12.44.859` en registro.js y registro.css |
| `public/css/modules/registro.css` | Acentos de marca a `var(--brand-primary, #7c3aed)` / `rgba(var(--brand-primary-rgb, 124, 58, 237), x)` (respaldo = valor de siempre) + estilos nuevos de `.registro-brand-block` al final |
| `public/css/pages/registro-page.css` | `--color-primary` y accent de radios siguen la marca con respaldo idéntico |
| `tests/hardening-branding-2026-12-30.test.js` | NUEVO — contrato del router (14 pruebas) |
| `tests/safe-html-2026-12-30.test.js` | NUEVO — contrato del saneador con jsdom (19 pruebas) |
| `docs/user/07-administracion/05-branding.md` | Guía reescrita: qué se ve, qué admiten header/footer, qué se retira |

## Evidencia

### Rojo antes (los módulos no existían)

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/hardening-branding-2026-12-30.test.js --runInBand
Cannot find module '../src/routes/brand.routes' from 'tests/hardening-branding-2026-12-30.test.js'
Tests:       0 total

$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/safe-html-2026-12-30.test.js --runInBand
Cannot find module '../public/js/modules/safe-html.js' from 'tests/safe-html-2026-12-30.test.js'
Tests:       0 total
```

(Durante el desarrollo hubo además un rojo funcional intermedio del jsdom:
`SafeHtml.colorValido is not a function` — el require de un script clásico devuelve `{}`; se resolvió
con el guard de compatibilidad CommonJS.)

### Verde después

```
$ D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/hardening-branding-2026-12-30.test.js tests/safe-html-2026-12-30.test.js --runInBand
PASS tests/hardening-branding-2026-12-30.test.js (14 pruebas: 404 inexistente/basura, color válido,
  color inválido→null, logo externo→null, logo propio respetado (relativo y absoluto del mismo host),
  cabecera recortada ≤5000, sin marca→nulos con color DEFAULT del esquema #7c3aed,
  hoja legítima text/css charset utf-8 cache-control public max-age=300,
  @import externo→retirada, url(externa)→retirada, hoja >50KB→retirada, sin CSS→404)
PASS tests/safe-html-2026-12-30.test.js (19 pruebas: script/img onerror/a javascript:/iframe/object/
  embed/form/button/svg/math/comentarios fuera; img propio conserva src; estilos solo lista blanca —
  color:red sí, position/top no, url()/expression() fuera; a https sale con rel="noopener noreferrer";
  mailto ok; on* nunca; colorValido #A1B2C3/#abc ok, 'red; background:url(x)'→null)
Tests:       33 passed, 33 total
```

### Navegador real (Chrome del sistema sin cabeza, Playwright, puerto 3987, CSP estricta activa)

Servidor de prueba propio en `/tmp/fase4-branding/` (estáticos de `public/` + `/api/brand` falsas con
una marca MALICIOSA a propósito + CSP idéntica en espíritu a la de la app). Resultado
(`/tmp/fase4-branding/resultado.json`):

- Con marca: `--brand-primary: #e11d48`, botón `rgb(225,29,72)`, nombre del evento del color de
  marca, logo `/uploads/logo.svg` cargado, cabecera y pie visibles con el contenido sano
  (`h3` conserva SOLO `color` — `position/top/z-index` descartados), enlace con
  `rel="noopener noreferrer"`, hoja custom.css cargada y aplicada (borde del card).
- La marca maliciosa (`<img src=x onerror="window.__xss=1">` + `<script>window.__xss=1</script>` +
  `<a href="javascript:...">`) NO ejecuta nada: `window.__xss` INDEFINIDO.
- `avisosConsola: []` (CERO avisos, ni de la política de contenido) y `peticionesExternas: []`
  (CERO peticiones fuera de 127.0.0.1).
- Sin marca (`?event=e2`): botón morado por defecto `rgb(124,58,237)`, bloques de marca ocultos,
  sin logo, sin custom.css — la página es la de siempre.
- Capturas: `/tmp/fase4-branding-con-marca.png`, `/tmp/fase4-branding-sin-marca.png`.
- Servidor de prueba terminado con `kill 4129653` (PID exacto; puerto 3987 comprobado libre).

### Lint y sintaxis

```
$ npx eslint src/routes/brand.routes.js public/js/modules/safe-html.js public/js/pages/registro.js tests/hardening-branding-2026-12-30.test.js tests/safe-html-2026-12-30.test.js
(sin salida: 0 problemas)

$ node --check src/routes/brand.routes.js && node --check public/js/modules/safe-html.js && node --check public/js/pages/registro.js && node --check tests/*.js (los 2 nuevos)
node --check OK (5 archivos)
```

## Para el COORDINADOR (archivos que no son míos)

1. **MONTAJE DEL ROUTER NUEVO** — en `src/routes/index.js`:
   - Con los demás `require` de la cabecera:
     `const brandRoutes = require('./brand.routes');`
   - Montaje (junto a `app.use('/api', publicRoutes);`, antes de los montajes autenticados):
     `app.use('/api/brand', brandRoutes);`
   Sin este montaje las peticiones de la página (`/api/brand/<evento>`) caen al 404 limpio y el
   registro simplemente no pinta marca (degradación segura, probado: el caso 2 del navegador).

## Qué hace la página cuando NO hay marca (resumen para pruebas)

- No fija `--brand-primary`: el CSS usa sus respaldos (morado `#7c3aed` de siempre) → aspecto idéntico.
- `#brand-header` y `#brand-footer` siguen `hidden` (además `:empty { display:none }` como doble seguro).
- No añade `<link>` de custom.css.
- No toca `#event-logo` (queda como lo dejó `loadEvent`: oculto si no hay `reg_logo_url`).
- Si `/api/brand` responde 404 o falla la red: ídem, sin errores en consola.

## Guion de prueba en un navegador real contra la APLICACIÓN COMPLETA

1. Arrancar la app con `DATA_PATH` temporal y el montaje de arriba puesto.
2. Entrar al panel con un usuario ADMIN/PRODUCTOR → elegir un evento → pestaña **Marca** y guardar:
   - Color primario: `#e11d48` (rojo, se distingue del morado de siempre).
   - Logo URL: `/uploads/logos/<un logo existente>.png` (subirlo desde la pestaña de gafetes o usar
     uno ya presente bajo `/uploads/`).
   - CSS personalizado: `.registro-card { border: 2px solid #e11d48; }`
   - Header HTML: `<h3 style="color:#e11d48">Bienvenidos a la Gala</h3>`
   - Footer HTML: `<p>Organizado por <a href="https://ejemplo.com" target="_blank">MarcaQA</a></p>`
3. Abrir `http://<host>:<puerto>/registro.html?event=<id-del-evento>` (el enlace público de siempre).
   Debe verse: logo en el hueco superior, nombre del evento y botón en rojo, «Bienvenidos a la Gala»
   entre el contador y el formulario, el pie con el enlace (con `rel="noopener noreferrer"` en el
   inspector) y el borde rojo de la tarjeta (custom.css).
4. Probar la seguridad desde el propio panel: guardar como Header HTML
   `<img src=x onerror="alert(1)"><script>alert(2)</script><h4>Solo esto debe verse</h4>` →
   al recargar el registro NO debe saltar ningún alert y solo se ve el `h4`.
5. Vaciar la pestaña Marca (guardar valores vacíos) → el registro vuelve a verse exactamente como antes.

## Pendiente / anotaciones (sin tocar)

- El alias `GET /:eventName/registro` (`src/routes/index.js:155`) sirve `registro.html` SIN
  `?event=`, así que la página muestra «Evento no encontrado» — preexistente (lo de B3 arregló el
  404 del archivo, no el id del evento). Fuera de mi alcance; la marca solo llega con `?event=<id>`.
- `public/html/pages/registro.html:112` usa `text-[var(--primary)]` (carrito) pero `--primary` no
  está definida en ninguna hoja de la página; y `--color-primary` de registro-page.css no la consume
  nadie. Preexistente, cosmético, sin tocar.
- `public/js/pages/registro.js` pinta `reg_logo_url` con `innerHTML` (línea ~104) — el campo es del
  organizador autenticado y no es mi hallazgo; la marca nueva lo evita asignando `img.src`.
- En la captura de prueba aparece «LOCATION_ON» como texto crudo: la fuente Material Symbols no
  terminó de aplicar en el Chrome sin cabeza al momento de la foto (las fuentes las trajo otro
  agente; no toqué sus `<link>`). En la app real es materia de esa otra tarea.
- package.json sigue en `12.44.858`: el bump a `12.44.859` y el tag lo lleva el coordinador.
