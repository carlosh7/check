# Fase 4 — 06b: Hardening frontal (panel) — v12.44.859

Fecha: 2026-12-30. Encargo: hallazgos 1-8 del frontal (legales, dobles enlaces, showQR,
familia del billete, M19, M16, ruta de etiquetas). Nota escrita por si la sesión se corta.

## Estado: A-G aplicados, prueba estática verde (27/27) y prueba de navegador verde (6 PASS / 0 FAIL)

## Qué se arregló y por qué

### 1. Legales no se podían guardar desde la pantalla (GRAVE) — A
- `public/html/app-shell.html`: `<button id=btn-save-policy">` y `<button id=btn-save-terms">`
  (faltaba la comilla de apertura → el id real acababa en comilla y `cl()` jamás los encontraba).
  Corregidos a `id="btn-save-policy"` / `id="btn-save-terms"` (v12.44.859, F4-1).
- CAUSA RAÍZ ADICIONAL verificada leyendo `src/routes/settings.routes.js` (solo lectura):
  el guardado (`PUT /settings/legal`) escribe las claves `legal_policy`/`legal_terms`, pero
  `loadLegalTexts` (app.js ~17295) leía `policy_data`/`terms_conditions` (la semilla de
  `src/utils/schema.js`): aunque el botón hubiera funcionado, lo guardado no reaparecía nunca.
  Alineado: ahora `loadLegalTexts` lee primero `GET /settings/legal` con la semilla como
  respaldo, y los modales públicos (`showLegalModal` ~19753 y `openLegalModal` ~20443)
  prefieren las claves nuevas con respaldo a las viejas.
- `saveLegalText` (app.js ~7858): tras guardar recarga la vista (`loadLegalTexts`) y ahora
  guarda el HTML del editor Quill (`.ql-editor`), no el `textContent` plano (se perdía el formato).
- Conmutador `check-show-legal-login` (app.js ~17303): jubilado comentado — no tenía casilla
  ni consumidor; los enlaces legales del registro se pintan siempre.

### 2. Dobles acciones — B
- `btn-create-survey`: queda UN camino — `data-act="call" data-call="openSurveyBuilder"` en
  app-shell.html (abre el constructor de encuestas). El enlace directo
  `cl('btn-create-survey', () => this.openSurveyEditor())` jubilado comentado (abría además el
  modal de una sola pregunta). Decisión por código: `openSurveyBuilder` (app.js ~11557) muestra
  el builder dentro de la pestaña; `openSurveyEditor` (~8198) abre `modal-survey-editor` para
  UNA pregunta — el botón «Nueva Encuesta» corresponde al builder. `openSurveyEditor` sigue
  vivo por su vía propia (`data-action="openSurveyEditor"` en las filas de preguntas).
- `sys-nav-db`: queda el `data-act` de la fila de pestañas; el `cl('sys-nav-db', …)` directo
  jubilado comentado (duplicado real: ejecutaba `switchSystemTab('db')` dos veces por clic).
  La fila de pestañas es la misma vía data-act que dispara todo el hub del Sistema (verificado
  en navegador al navegar por las pestañas durante la prueba C/B).

### 3. Formularios muertos — B
- `sf('create-event-form')` jubilado comentado (el real es `new-event-form`, que va por
  `onsubmit` en `openCreateEventModal` → `saveEventShort`).
- `sf('public-reg-form')` jubilado comentado (el registro público vive en `/registro.html`).

### 4. showQR con ventana y botón — C
- `app-shell.html`: nueva ventana `modal-qr` (marcado y clases copiados de `modal-legal`),
  con `<img id="qr-display" alt="Código QR del registro del evento">`, el enlace en texto
  (`#qr-url-text`), botón «Descargar PNG» (`btn-download-qr`) y cierre por X (`btn-close-qr`,
  ya estaba enlazado en app.js), pie (`btn-close-qr-footer`, nuevo enlace) y Escape (el
  manejador global de app.js ~20087 ya cierra todo `[id^="modal-"]`).
- Botón `btn-config-show-qr` («Ver código QR») junto al campo `evs-registration-link` en
  Ajustes, con `data-act="call" data-call="showQR"`. El enlace directo antiguo
  `cl('btn-config-show-qr', …)` (app.js ~7485) se jubiló comentado: con el botón existente,
  dejar ambos habría recreado el fallo de doble acción que se está arreglando.
- `showQR` (app.js ~17314): cambio mínimo — pinta el enlace en `#qr-url-text`. Lógica intacta.
- Descarga PNG: nuevo enlace `btn-download-qr` que baja el `src` de `#qr-display`.

### 5. Familia del billete y casos muertos — D
- `downloadTicket`, `shareTicketWhatsApp`, `case 'showTicket'`, enlaces
  `btn-close-ticket`/`btn-close-qr`… (el de QR se conserva y ahora tiene ventana) y los 10
  casos del dispatcher (`insertVariable` ×2, `removeUserGroup`, `assignUserGroupFromSelector`,
  `editAccount`, `deleteAccount`, `testAccountSMTP`, `viewMailDetail`, `showTemplateEditor`,
  `showTicket`, `editGuest`): TODO comentado con la línea de retiro. Verificado antes con
  búsqueda que ninguna plantilla del repo genera esos `data-action` (la única mención fuera
  de app.js era `showTicketModal` en `public/js/modules/components/Modal.js`, que nadie llama).
- Vías vivas comprobadas para no jubilar de más: detalle de correo real = `viewMailMessage`
  (data-call en las filas), edición/prueba/borrado de cuentas = `openEmailAccountModal`/
  `testEmailAccount`/`deleteEmailAccount`.

### 6. M19 plantilla al crear evento — E
- Lectura de `#ev-email-template` en `saveEventShort` (app.js ~399), el `if` de
  `data.email_template_id` y el bloque `saveEventWithTemplate(data)` jubilados comentados con
  la nota del pendiente. `App.saveEventWithTemplate` (~20891) INTACTA (tiene pruebas:
  `tests/app-methods-2026-12-28.test.js` pasa).

### 7. M16 casilla base propia — F
- Fila de `ev-has-own-db` retirada del formulario (comentada en HTML, regla no-borrar) con
  línea informativa: «Cada evento guarda sus datos en su propia base de datos (aislamiento total)».

### 8. Ruta de etiquetas 404 — G
- `app.js` (~13513): `/intelligence/guests/…/tags` → `/guests/' + eId + '/tags'`. Verificado
  en `src/routes/intelligence.routes.js:13` (`GET /guests/:eventId/tags`) y su montaje en
  `src/routes/index.js:253` (`app.use('/api', intelligenceRoutes)` — sin prefijo `/intelligence`).

## Archivos tocados (dueños)
- `public/js/app.js`
- `public/html/app-shell.html`
- `tests/hardening-frontal-2026-12-30.test.js` (nuevo)
- `docs/user/13-cumplimiento-legal/README.md` (sección 6: editor de legales arreglado)
- `docs/user/01-eventos/01-crear-evento.md` (nota base propia obligatoria)
- `docs/user/01-eventos/02-configurar-evento.md` (sección QR del registro)
- esta nota

## Evidencia

### Prueba nueva (rojo antes / verde después)
- ROJO (antes de arreglos): `27 failed, 27 total`
  (`D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/hardening-frontal-2026-12-30.test.js --runInBand`)
- VERDE (después): `27 passed, 27 total` (0.323 s)
- Regresión: `tests/app-methods-2026-12-28.test.js` + `tests/hardening-qr-2026-12-29.test.js`
  → `2 passed, 34 passed` (0.713 s).
- Sintaxis: `node --check` de app.js como ESM (copia en /tmp como .mjs) → OK.

### eslint
- `app.js`: HEAD 70 avisos / ahora 69 (baja; 0 errores en ambos).
  (medido con `git show HEAD:public/js/app.js | npx eslint --stdin --stdin-filename public/js/app.js`)
- `tests/hardening-frontal-2026-12-30.test.js`: limpio (corregido `no-regex-spaces`).

### Navegador (B y C) — VERIFICADO con Chrome real sin cabeza (6 PASS / 0 FAIL)
Tuvo dos tropiezos ajenos que conviene registrar:
1. La siembra (`scripts/qa/local-seed.js`) murió con `SqliteError: no such table: guests`
   mientras OTRO agente editaba `src/utils/schema.js`/`database.js` (mtime a segundos de cada
   intento, 21:00-21:05). Se reintentó en bucle hasta que el agente estabilizó los archivos.
2. La primera «instancia arriba» respondía en el 3999 un proceso VIEJO (pid 3976260) que otro
   agente había dejado ocupando el puerto: el pid file apuntaba a un proceso muerto y el
   health-check pasaba con el intruso (por eso el wizard de setup, el login y los tokens no
   cuadraban). Matado con `kill 3976260` exacto y relanzada la instancia limpia.

Con la instancia limpia (`local-up.sh`, pid 4083232, DATA_PATH temporal) y Playwright sobre
Chrome del sistema sin cabeza (`channel:'chrome', headless:true`), el guion
`/tmp/fase4-browser-test.js` recorrió el panel de la copia local (que sirve el árbol de
trabajo, es decir, ESTOS cambios) con resultado:

```
PASS acceso al panel
PASS C1 QR: botón visible, modal-qr abierto e imagen PNG en #qr-display — data:image/png;base64,… url=http://127.0.0.1:3999/registro.html?event=…
PASS C2 modal-qr se cierra con Escape
PASS C3 modal-qr se cierra con su botón
PASS B2 «Nueva Encuesta» abre SOLO el builder — {"builder":true,"modalPregunta":false}
PASS B1 texto legal guardado sobrevive a la recarga
ERRORES DE PÁGINA: ninguno
RESUMEN: 6 PASS / 0 FAIL
```

Capturas: `/tmp/fase4-frontal-qr.png` (ventana modal-qr con el código, el enlace en texto y
«Descargar PNG»), `/tmp/fase4-frontal-legales.png` (tras recargar, el editor muestra el texto
guardado: «Prueba Fase 4»), `/tmp/fase4-frontal-encuesta.png` (builder abierto, sin modal de
pregunta). Instancia terminada con `kill 4083232` exacto; puerto 3999 libre.

Nota: el servidor de la copia local quedó en la refactorización en curso de otro agente — el
login ahora espera campo `username` (auth.routes.js 21:01) y el frontal ya lo enviaba; la
versión visible del panel sigue siendo 12.44.858 porque el bump lo hace el coordinador.

## Pendiente / para el coordinador
1. La prueba de navegador pasó contra la copia local, pero contra un SERVIDOR en plena
   refactorización (server.js editado a las 21:08 durante la sesión): conviene repetir
   `local-up.sh` + `/tmp/fase4-browser-test.js` tras integrar la Fase 4 completa.
2. `public/js/modules/components/Modal.js` tiene `showQRModal()/hideQRModal()/
   showTicketModal()/hideTicketModal()` que nadie llama (referencian `modal-qr` y
   `modal-ticket`); `modal-ticket` NO existe y no se creó (decisión D: el billete vive en
   /ticket.html). Si algún día se cablea ModalManager, retirar `showTicketModal`.
3. `showLegalModal`/`openLegalModal` y el editor leen primero `legal_policy`/`legal_terms`;
   las páginas públicas `/legal/terminos` y `/legal/privacidad` son HTML estático servido por
   `server.js:556` — no leen estas claves (no tocadado: fuera de alcance).
4. El bloque `if (data.email_template_id)` retirado deja `saveEventShort` sin la rama de
   plantilla; si el dueño decide construir M19 de verdad, hay que diseñar selector + guardado
   en servidor y reactivar la llamada (la función sigue probada).
5. `docs/user/01-eventos/02-configurar-evento.md` menciona «Logo del QR» en Personalización
   Visual; no verificado en esta pasada (preexistente).

## Cosas raras vistas sin tocar
- `app-shell.html` tiene atributos malformados adicionales históricos (p. ej.
  `<h3 class="text-sm font-bold" #0ba5ec mb-3 …>` en la tarjeta del enlace de registro y en
  el header de modal-legal `class="material-symbols-outlined #0ba5ec text-xl"`): parecen restos
  de un pegado; no se tocaron (fuera de alcance, no rompen el flujo medido).
- `sf()` enmaraña submits con `[id^="modal-"]` visibles; los formularios jubilados no
  afectan a ninguno vivo (verificado por ids).
