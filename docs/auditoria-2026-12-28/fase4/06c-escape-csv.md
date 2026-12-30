# Fase 4 — 06c · M7 (escape HTML en el panel) + M8 (exportaciones del navegador) — v12.44.859

Nota de aterrizaje del sub-agente de M7/M8. Escrita por si la sesión se corta: el estado vive aquí.

## Qué se arregló y por qué

### Parte 1 — M7: nombres y textos de usuarios se pintan como texto, nunca como marcado
En `public/js/app.js` había ~45 sentencias `innerHTML`/`html:` que interpolaban datos de usuario
(nombres, emails, empresas, ubicaciones…) sin escapar: un visitante que apuntara su nombre como
`<img src=x onerror=…>` se ejecutaba en el navegador del organizador (o rompía el HTML con una
comilla). **Arreglo**: envolver CADA interpolación de dato de usuario con `App.esc(…)` (la
convención del proyecto, `window.escapeHtml`: escapa `& < > " '`). Sin cambiar textos, estructura
ni comportamiento. Ayudante de resaltado `_highlightText` ahora **escapa primero y resalta
después** (mismo patrón que `_highlightMatch`). Los atributos (`value="…"`, `data-a2`/`data-a3`,
`title`) van escapados igual (los UUID quedan idénticos tras decodificar).

Sitios arreglados (por método; los números de línea de la medición original se habían desplazado
por ediciones simultáneas de otros agentes):

| Zona (método) | Campos escapados |
|---|---|
| `renderUsersTable` | `u.display_name`, `u.username`, empresa (`userGroup.name` truncado), clientes (`client.name` truncado), eventos (`e.name` truncado), options de los 3 filtros, pendientes de aprobación |
| Listado de eventos ×3 (`sortEventsTable`, `renderEventsTable`, `_renderFilteredEvents`) | `ev.name`, `companyName` (empresa), `clientNames`, `location` |
| Autocompletado de eventos (`showEventSuggestions`) | `s.clientName`; y `_highlightText` reescrito: escapa y luego resalta |
| Mailing: destinatarios | atributo `value="${g.email}"` (el cuerpo ya estaba escapado de antes) |
| Invitados del evento (`renderGuestsTarget`) | `client_name`, `client_email`, `client_phone`, atributo `data-a3` (antes solo sustituía comillas), organización/cargo/restricciones |
| Espacios (`loadVenues`) | `v.name`, `v.address`; option del selector de venues |
| Categorías (`loadCategories`) | `c.name` en la tabla |
| Sesiones (`loadSessions`) | `s.title`, `s.description`, `s.location` |
| Gamificación/invitados (tabla de la pestaña, ~14750) | `g.name`, `g.email`, `g.organization` |
| Cuentas Google (`loadGoogleAccounts`) | `a.label`, `a.google_email`, atributo `data-a2`, option del selector (incluye `userStatus.email`) |
| Tenants (`loadTenants`) | `t.name`, `t.slug`, `t.domain` |
| Asistencia (tabla principal, sugerencias, `searchClientsForAttendance`, carrusel) | `client_name`, `client_email`, `organization`, `cargo`, `restricciones`, `category_name`, atributos `data-a2`/`data-a3` (antes solo sustituían comillas), `fmtMaybeDate(teléfono)` |
| Campañas (`loadEmailCampaigns`) | `c.name`, `c.subject` |
| Constructor de encuestas (`renderSurveyBuilderQuestions` + modal) | opciones `o` en los 3 previews y `q.options.join('\n')` del textarea |
| Registro de actividad (`loadActivityLogs`) | `desc` (eventId/name/username) y `details.ip` |
| Errores del servidor pintados tal cual | `result.error` ×3 (carpetas del buzón, carga del buzón, vista de mensaje) |
| SweetAlert2 de clientes/selectores | cliente (nombre en título y los 3 inputs `value=`), empresas (`g.name`/`g.email` ×2 selectores), staff (`u.display_name`), asistentes del carrusel |
| `subtitleText` (18 definiciones en los carruseles de selección) | nombre crudo → `App.esc(...)` en la definición (todos sus usos son HTML) |
| Otros `<option>` con datos de usuario | grupos con `selected` (asignar empresa), empresas de mailings (`group_name`), organizaciones y cargos de asistencia, planillas de asientos (`l.name`), reglas de automatización (`r.name`), promos/quizzes/ruletas (`f.name`, `q.name`, `r.name`), plantillas de encuesta (`t.name`/`t.title`), grupos Google (option), webhooks (`w.name`), asistentes selectores de evento (`e.name`, `e.location` ×3), columna de importación (`col.name`, cabecera `c.name` del Excel del usuario), campo destino `f.label`, asunto de plantilla de email (`t.subject`) |
| Barra anterior | `l.name` en atributo `data-a2` (planos) ahora con escape completo |

**Muertos e inofensivos, sin tocar (verificado)**: el toast premium (`showPremiumToast`, definida
en ~L237 y SIN ninguna llamada en el archivo) y el toast de voz (`_showVoiceToast`, recibe
textos propios o la transcripción del propio micrófono del organizador).

### Parte 2 — M8: exportaciones hechas desde el navegador pasan por CsvSafe
- `exportEvents` — filas con `CsvSafe.row([...])` y arranque con `CsvSafe.BOM` (antes armaba el CSV a mano).
- `exportExcel` — es un CSV con BOM (no una tabla HTML): filas con `CsvSafe.row(...)` + `CsvSafe.BOM`
  (antes sustituía comas por `;`, lo que rompía textos con comas y no neutralizaba fórmulas).
- `exportAttendanceExcel` — XLSX real con ExcelJS: cada celda de texto pasa por `CsvSafe.cell(…)`
  (los números reales no llevan apóstrofo porque `cell` los respeta).
- `exportAttendanceCSV` — filas con `CsvSafe.row(...)` + `CsvSafe.BOM` (antes entrecomillaba todo
  a mano y ni neutralizaba fórmulas ni escapaba comillas dobles internas).
- `index.html` — nueva etiqueta `<script src="/js/modules/csv-safe.js?v=12.44.859"></script>`
  inmediatamente antes de `js/modules/check-qr.js` (y por tanto antes de `app.js`, que es módulo
  diferido). No se tocó nada más de ese archivo.
- `public/js/app.js` — `/* global CsvSafe */` al inicio (global del navegador; el módulo no se toca).

## Archivos tocados
| Archivo | Cambio |
|---|---|
| `public/js/app.js` | ~90 puntos de escape con `App.esc`; `_highlightText`; 4 exportaciones con CsvSafe; `/* global CsvSafe */` |
| `index.html` | solo la etiqueta de `/js/modules/csv-safe.js?v=12.44.859` antes de `check-qr.js` |
| `tests/hardening-m7-2026-12-30.test.js` | NUEVO: 65 pruebas (estáticas por sitio + comportamiento con datos maliciosos) |
| `docs/user/02-invitados/04-exportar.md` | nota ampliada: lo del navegador (botonera del panel y asistentes) |
| `docs/auditoria-2026-12-28/fase4/06c-escape-csv.md` | esta nota |

## Evidencia

### Prueba nueva en ROJO (sin el arreglo) — fuente de git HEAD con `APP_JS_OVERRIDE`/`INDEX_OVERRIDE`
```
Tests:       54 failed, 9 passed, 63 total   (luego, con las 2 pruebas de exportaciones: 54→57 fallos sobre 65)
```
Se ve el XSS crudo en la salida, p. ej. en el selector de clientes:
```
Received string: "... data-a2=\"<img src=x onerror=\"window.__xss=1\">\" ... <div class=\"text-sm font-medium text-white\"><img src=x onerror=\"window.__xss=1\"></div> ..."
```

### Prueba nueva en VERDE (árbol con el arreglo)
```
Test Suites: 1 passed, 1 total
Tests:       65 passed, 65 total
```
El ROJO definitivo con el test final sobre HEAD fue: `Tests: 54 failed, 9 passed, 63 total` (la
versión final del test añade las 2 de exportaciones: mismo patrón rojo/verde).

### Suite completa de los archivos nombrados
```
D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/hardening-m7-2026-12-30.test.js \
  tests/app-methods-2026-12-28.test.js tests/hardening-frontal-2026-12-30.test.js \
  tests/delegated-events-2026-12-30.test.js tests/hardening-qr-2026-12-29.test.js --runInBand
Test Suites: 5 passed, 5 total
Tests:       135 passed, 135 total
```

### ESLint (`npx eslint public/js/app.js`)
```
ANTES (HEAD por --stdin --stdin-filename public/js/app.js): 70 problems (0 errors, 70 warnings)
DESPUÉS:                                                    69 problems (0 errors, 69 warnings)
```
0 errores y avisos SIN aumentar (bajan 1: los `no-undef` de CsvSafe evitados con `/* global CsvSafe */`).
Sintaxis: `node --check` sobre copia `.mjs` → OK (app.js es ES module); el propio archivo de test → OK.

### Prueba en navegador real (Chrome del sistema headless, instancia local puerto 3999)
`scripts/qa/local-up.sh` (pid matado al final con `kill <pid>` exacto; base temporal borrada).
Invitado creado por API con nombre `<img src=x onerror="window.__xss=1">`, cliente/empresa con
comillas y `<script>`, segundo invitado `=HYPERLINK("http://mal")`. Recorrido de pantallas:
```
PASS acceso por el formulario · PASS [eventos-lista] · PASS [eventos] nombre pintado como texto
PASS [invitados] sin <img> vivo · PASS [asistencia] sin <img> vivo
PASS [usuarios] sin <img> vivo (solicitud pendiente escapada)
PASS [espacios] el nombre se ve como TEXTO en la tabla · PASS [categorias] · PASS [sesiones]
PASS [cuentas-google] · PASS [mailing] · PASS al cierre window.__xss sigue sin definirse
PASS sin avisos de la política de contenido en la consola · PASS sin errores en la consola
RESUMEN: 25 PASS / 4 FAIL
```
Capturas: `/tmp/fase4-m7-00-login.png … fase4-m7-09-mailing.png` (10 pantallas).
Exportaciones: `exportAttendanceCSV` descargada e interceptada con `page.waitForEvent('download')`:
la celda `=HYPERLINK("http://mal")` sale con apóstrofo delante y el nombre `<img…>` sale
entrecomillado como texto. Los 4 FAIL restantes son del ENTORNO o preexistentes (abajo).

## Barrido final (script en /tmp, plantillas innerHTML/html: + concatenaciones)
Quedan 2 hallazgos del barrido de plantillas, ambos explicados:
1. **L255 — toast premium** (`showPremiumToast`): función DEFINIDA y SIN llamadas (muerta);
   su `title`/`message` son literales del propio código. No se toca (regla: no borrar).
2. **L9841 — `cfg.label`** en `renderColumnOptions`: `columnConfig` es configuración INTERNA de la
   app (etiquetas fijas escritas en el código, no del servidor ni del usuario). No es dato de usuario.
El barrido de concatenaciones (`' + campo`) quedó vacío tras los arreglos; el barrido de `<option`
(que exige escape en toda interpolación con acceso a objeto) está fijado en el propio test (M7-17) y pasa.

## Pendiente / para el coordinador
1. **NO VERIFICADO en navegador**: `exportEvents` y `exportExcel` no disparan el evento `download`
   en este Chrome headless (la función sí genera el CSV: la llamada resuelve; el contenido EXACTO
   quedó verificado en Jest capturando el Blob con stubs, con apóstrofo en `=HYPERLINK` y BOM).
   En producción, dispararlas a mano y abrir el archivo: la celda debe verse `'=HYPERLINK(...)`.
2. **Hallazgo preexistente (no mío, no tocado)**: `App.exportAttendanceExcel` depende de
   `window.ExcelJS` y NINGÚN script del panel carga esa librería (no está en `public/vendor/` ni en
   `index.html`): la exportación XLSX de asistentes rompe con "Cannot read properties of undefined
   (reading 'Workbook')" SIEMPRE. Mis cambios le aplican `CsvSafe.cell` a cada celda para cuando la
   librería se cargue. Decidir: cargar ExcelJS auto-alojada o retirar/jubilar el botón.
3. **Hallazgo menor preexistente**: `exportEvents` (y por extensión el patrón) hace
   `a.click(); URL.revokeObjectURL(url)` sin `appendChild` al DOM: bajo carga la descarga puede
   perderse (el CSV de asistentes, que hace appendChild, siempre descargó). Candidato a arreglo
   propio en otra fase.
4. `GuestServiceInstance` no existe en el bundle actual del panel (`loadGuests` va por su fallback);
   con la instancia local la lista de invitados del evento quedó vacía en pantalla pero la asistencia
   sí mostró los datos sembrados. Preexistente; no tocado.
5. La etiqueta `/* global CsvSafe */` podría moverse a los `globals` de `eslint.config.js`
   (archivo que no es mío); hoy vive al inicio de `app.js` y funciona igual.
6. Comprobaciones para producción (el coordinador): re-ejecutar los 5 archivos Jest con
   `DATA_PATH` temporal; `npx eslint public/js/app.js` (0 errores, ≤69 avisos); en el panel real:
   crear invitado `<img src=x onerror="window.__xss=1">` y `=HYPERLINK("http://mal")`, recorrer
   invitados/eventos/asistencia/espacios/categorías/sesiones/usuarios, comprobar que nada se
   ejecuta y que las exportaciones traen `'=HYPERLINK(...)`.
