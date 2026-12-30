# F4-06a — Delegación de eventos: un gesto = una ejecución (v12.44.859)

Nota de aterrizaje del sub-agente de `DelegatedEvents.js`. Escrita por si la sesión se corta.

## Qué se arregló y por qué

Una misma acción del panel saltaba **2-3 veces por un solo clic**. Causa: la delegación global
registraba los siete eventos (`click, change, input, submit, keydown, focus, blur`) y ejecutaba
cualquier `data-act` para cualquiera de `click, submit, input, change, focus, blur`. Pero un gesto
único del usuario llega como varios eventos nativos:

- casilla: `click → input → change` en UN clic → acción ×3 (medido en la prueba: 3 ejecuciones).
- `select`: clic al abrir (click) + elegir (input) + confirmar (change) → ×3.
- input de texto: clic al enfocar (focus/click) + un `input` por tecla + `change` al salir → repetición
  por cada tecla y dos extras.

**Arreglo**: tabla `DISPARO_POR_ELEMENTO` en `DelegatedEvents.js` que fija qué evento nativo dispara
cada tipo de elemento. Un gesto = UNA ejecución. Lo jubilado quedó comentado con
`// BLOQUE RETIRADO (v12.44.859, delegación ×3): …` (regla del dueño: no borrar).

## Archivos tocados (solo los dueños)

| Archivo | Cambio |
|---|---|
| `public/js/modules/core/DelegatedEvents.js` | Tabla `DISPARO_POR_ELEMENTO` + `DISPARO_POR_MODIFICADOR` + `disparoDe()`; `eventTriggersAct(kind, type, node)` usa la tabla; `USER_EVENT_TYPES` jubilada (comentada); `act()` separa el modificador `:on<evento>` del `kind`; registro de `focus`/`blur` pasa a captura; cabecera documentada |
| `tests/delegated-events-2026-12-30.test.js` | NUEVO — 9 pruebas jsdom con eventos nativos despachados |

NO se tocó `public/js/app.js` ni `public/html/app-shell.html` (los leyó solo con `sed -n`).

## La tabla: qué evento dispara cada elemento ahora

Inventario completo de `data-act` (solo lectura, con script Node en `/tmp`):

**app-shell.html — 88 campos de formulario + resto de elementos:**

| Elemento | Cantidad (acción) | Evento ahora |
|---|---|---|
| `input[type=checkbox]` | 15 `call` (select-all-events, select-all-attendance,…) | `change` |
| `input[type=radio]` | 3 `call` | `change` |
| `input[type=file]` | 3 `call` | `change` |
| `input[type=number]` | 8 `call` | `input` (en vivo) |
| `input[type=color]` | 5 `call` | `input` (en vivo) |
| `input[type=range]` | 1 `call` | `input` (en vivo) |
| `input[type=text]` | 4 `call` + 5 `clearCall` (event-search, attendance-search,…) | `input` (en vivo) |
| `input` sin `type` | 1 `onEnter` | `keydown` Enter (sin cambio: `ACT_KEY_EVENTS`) |
| `select` | 36 `call` + 5 `clearCall` (filtros, analytics-period,…) | `change` |
| `textarea` | 2 `call` | `input` (en vivo) |
| `button` | ~330 (`call`, `hide`, `show`, `thenCall`, `clickTarget`, `sidebarToggle`, `lang`, `openLanding`) | `click` |
| `th` ordenables | 11 `call` (sortEventsTable, sortAttendance) | `click` |
| `span` (iconos) | 6 `call` + 6 `clearCall` | `click` |
| `div` | 6 `call` + 1 `sidebarClose` (overlay) | `click` |
| `form` | 8 `submitForm` | `submit` (elemento FORM → `submit`, explícito en `disparoDe`) |

**app.js (plantillas generadas) — 42 campos:**

| Elemento | Cantidad (acción) | Evento ahora |
|---|---|---|
| `input[type=checkbox]` | 15 `call` (toggleEventSelection, updateGuestSelection `@this.checked`, toggleAttendance, toggleGroupSelection, negrita/zIndex de insignia,…) | `change` |
| `input[type=text]` | 14 `call` | `input` (en vivo) |
| `input[type=number]` | 5 `call` (tamaño/X/Y/W/H de insignia,…) | `input` (en vivo) |
| `input[type=color]` | 2 `call` (**updateWheelSegColor**, updateBadgeElementProperty) | `input` (en vivo) |
| `input[type=file]` | 1 `call` (uploadBadgeElementLogo) | `change` |
| `input[type=range]` | 1 `badgeOpacityInput` (opacidad de logo de insignia) | `input` (en vivo) |
| `input` sin `type` | 1 `call` (texto de insignia) | `input` (en vivo) |
| `select` | 3 `call` (**changeGuestStatus** en asistencia, alineación de insignia,…) | `change` |
| `button` | ~237 (`call`, `removeEl`, `removeParent`, `hide`, `clickTarget`) | `click` |
| `div` | 57 `call` + 1 `thenCall` | `click` |
| `a` | 3 `submitForm` | `click` (submitForm hace preventDefault + llamada, igual que hoy) |
| `span` | 1 `call` | `click` |

## Casos especiales y por qué

1. **Modificador explícito `data-act="call:onchange"`** (nuevo, documentado en la cabecera): si algún
   campo necesita dispararse al SALIR del campo o en focus/blur, se declara EN el atributo
   (`:onchange, :oninput, :onclick, :onsubmit, :onkeydown, :onkeyup, :onfocus, :onblur, :onbeforeinput`).
   Sin modificador manda la tabla. Nada implícito. Sufijo desconocido → `console.warn` y tabla.
2. **`form` → `submit`**: `disparoDe` devuelve `submit` para FORMs (los `submitForm` de formularios).
   Los `submitForm` sobre `a` (3 en app.js) quedan en `click` (preventDefault + llamada, igual que hoy).
3. **`block` sin cambio**: sigue retornando `true` para cualquier evento (cancela el envío y deja pasar
   los controles, comportamiento v12.44.857 intacto). Los 5 formularios con `data-act="block"`
   (form-login, form-recovery-*, form-setup-admin) están en **`index.html`**, no en app-shell.html.
4. **`onEnter`**: sigue solo con `keydown` Enter vía `ACT_KEY_EVENTS` (v12.44.848), sin cambio.
5. **focus/blur ahora en captura**: no burbujean, así que el listener en documento en burbuja nunca los
   recibía; en captura llegan SOLO para el modificador `:onfocus/:onblur` (ningún data-act del código
   actual lo usa; sin él, la tabla los descarta). `block` no cambia: los controles siguen pasando.
6. **checkbox con `@this.checked`**: en `change` el estado ya está actualizado; la prueba fija
   `toHaveBeenCalledWith('g1', true)`.

## Evidencia

ROJO (test definitivo contra el código de hoy, carpeta temporal de datos):

```
✕ casilla: un clic (click+input+change nativos) ejecuta la acción 1 vez
    Expected number of calls: 1  /  Received number of calls: 3
✕ select: elegir ejecuta 1 vez al cambiar y 0 al abrir
    Expected number of calls: 1  /  Received number of calls: 3
✕ input de texto: 1 ejecución por carácter, 0 al enfocar y 0 al salir del campo
    Expected number of calls: 2  /  Received number of calls: 3
✕ modificador data-act="call:onchange": solo change dispara, input no
    Expected number of calls: 1  /  Received number of calls: 0
Tests: 4 failed, 5 passed, 9 total
```

Comando: `D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/delegated-events-2026-12-30.test.js --runInBand; rm -rf "$D"`

VERDE (con el arreglo, mismo comando):

```
✓ casilla / ✓ select / ✓ input de texto / ✓ botón / ✓ th
✓ formulario con block (no se envía y los controles pasan)
✓ hijo dentro de contenedor (burbujeo intacto) / ✓ modificador call:onchange
Tests: 9 passed, 9 total
```

Lint y sintaxis:

```
npx eslint public/js/modules/core/DelegatedEvents.js tests/delegated-events-2026-12-30.test.js
→ ESLINT OK (sin errores ni avisos)
node --input-type=module --check < public/js/modules/core/DelegatedEvents.js → SYNTAX OK (ESM)
node --check tests/delegated-events-2026-12-30.test.js → SYNTAX OK (CJS)
```

## Lista de comprobación para el coordinador (navegador, un solo clic por gesto)

1. **`sys-signup-enabled`** (Configuración → Acceso): marcar y desmarcar UNA vez. Ojo: va SIN
   `data-act` — se enlaza con listener directo `change` (arreglo de Fase 2, app.js ~L6620) — la
   delegación no la toca y no debe llamarse dos veces.
2. **Una casilla de selección de invitado** (tabla Invitados o Asistencia): marcarla una vez →
   `toggleEventSelection`/`toggleAttendance` debe ejecutarse UNA vez (antes ×3). Igual la cabecera
   «seleccionar todo» (`select-all-events` / `select-all-attendance`).
3. **Un selector de la configuración del evento**: p. ej. `analytics-period` (Analítica) o los filtros
   `filter-attendance-*`: abrir NO dispara nada; elegir una opción dispara UNA vez (antes ×3).
   También el `changeGuestStatus` (selector de estado en la fila de asistencia).
4. **Un color de segmento de ruleta** (Configuración → Ruleta → `updateWheelSegColor`): elegir color →
   actualización continua, UNA llamada por cada tick del picker, sin triple salto.
5. Extra útil — **buscadores** (`event-search`, `attendance-search`): escribir filtra por tecla en vivo;
   al HACER CLIC para escribir NO limpia el texto ya escrito (antes el focus disparaba `clearCall`); al
   salir del campo no repite.
6. Extra — **editor de insignia**: tamaño X/Y/W/H, color, texto y opacidad reaccionan en vivo una vez
   por gesto; el `%` de opacidad no se desfasa.
7. Los botones siguen abriendo modales una vez por clic. NOTA: los **6 dobles enlaces** (p. ej.
   `btn-create-survey` con addEventListener directo + `data-act`, `sys-nav-db`) siguen duplicando hasta
   que los quite el agente encargado de `app.js`/`app-shell.html` — fuera de mi alcance.

## Para el coordinador

1. **`tests/functionality-audit-2026-11-25.test.js` F6 (líneas 179-183) queda en rojo** (1 de 22):
   sus aserciones exigen en el fuente `function eventTriggersAct(kind, type)` y la llamada
   `eventTriggersAct(node.dataset.act, event.type)` — la firma nueva es `(kind, type, node)` y el
   kind se separa del modificador. La SEMÁNTICA que ese test protegía (el teclado no dispara acciones
   salvo `onEnter`) está PRESERVADA: `ACT_KEY_EVENTS = { onEnter: ['keydown'] }` sigue intacto y esa
   tercera aserción pasa. No es archivo dueño mío: sugiero actualizar las dos primeras aserciones a
   `/function eventTriggersAct\(kind, type, node\)/` y
   `/eventTriggersAct\(node\.dataset\.act\.split\(':'\)\[0\], event\.type, node\)/`.
2. **`eslint.config.js`**: los tests ESM con `import` están permitidos solo por lista explícita
   (línea 176); el test nuevo se escribió en CommonJS (estilo form.test.js) para no tocar ese archivo.
   Si se prefiere ESM, añadir `tests/delegated-events-2026-12-30.test.js` a esa lista.
3. Los dobles enlaces y el `sys-signup-enabled` son del agente de `app.js`/`app-shell.html`.
4. Detalle visto sin tocar: en jsdom, `checkbox.click()` reproduce la activación completa (emite
   click+input+change como un navegador real) — por eso el rojo marca exactamente 3; con
   `dispatchEvent(MouseEvent)` jsdom TAMBIÉN activa la casilla (primer intento del test dio 5: cascada
   manual + implícitos). El test final usa `.click()`, fiel al gesto del usuario.
