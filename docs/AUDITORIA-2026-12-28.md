# Auditoría integral de Check Pro — 2026-12-28 (base v12.44.853)

Informe de análisis completo del proyecto: fallas, errores de diseño y de lógica, y cosas
inconclusas. **Estado: análisis terminado; arreglo pendiente de aprobación del plan (§8).**
Nada de este informe está corregido todavía. Este archivo es lo único que cambia en el repo.

---

## 0. Resumen en dos minutos

| Dato | Valor |
|------|-------|
| Versión analizada | 12.44.853 (`a884e48`) |
| Tamaño | ~75.000 líneas de JS: `public/js/app.js` 21.460 · `src/` 35.000 · `database.js` 1.513 |
| Tests al empezar | 32 suites · 527 ✓ · 1 omitido · 0 fallos (23,7 s, en serie) |
| Lint | 0 errores · 253 avisos |
| Dependencias | **38 vulnerabilidades (1 crítica, 17 altas, 20 moderadas)** · 27 paquetes desactualizados |
| Hallazgos | 4 críticos + 14 altos · 14 medios · 7 de higiene · 10 piezas a medias |
| Reproducción | 8 hallazgos reproducidos **en vivo** contra una instancia local con datos temporales (§1) |

Lo más grave, en cristiano:

1. **Se entra sin pagar a un evento de pago.** El servidor no mira si el evento cobra; esa
   revisión solo existe en el navegador y se salta mandando la petición a mano.
2. **Datos de asistentes a la vista de cualquiera.** El ranking público y el buscador del kiosco
   entregan nombres y empresas sin sesión; el "estado de salud" cuenta versión, rutas, disco y
   si el cifrado está apagado.
3. **Los premios de una promoción los reescribe quien tenga el enlace** (heredado de la política
   "enlace editable" pensada para la ruleta de sorteo).
4. **"Deshacer" cambios de evento no funciona** (responde `no such table: events`).
5. **Las dependencias se podridieron en un mes**: el 25/11 la auditoría de paquetes daba 0 y hoy da 38.
6. **Los respaldos viven en el mismo disco que los datos**: si se pierde el VPS, se pierde todo.

---

## 1. Cómo se hizo y qué se pudo probar

- Lectura directa de: capa de datos (`database.js`, `database-manager.js`, `event-db.js`,
  `schema.js`), servidor, índice de rutas, autenticación, CSRF, JWT, sockets, respaldos,
  bitácora, eventos, rutas públicas, correo, álbum, plugins, despliegue automático, setup.
- Inventarios automáticos: 570 rutas clasificadas por protección; SQL con interpolación;
  ejecución dinámica de código; comandos del sistema; llamadas a direcciones del usuario;
  rutas que leen tablas de evento solo en la base maestra; botones del frontal (497 destinos
  `data-call`) contra métodos existentes; `innerHTML` con datos sin escape.
- Herramientas: suite completa, ESLint, `npm audit`, `npm outdated`.
- **Reproducción en vivo (local, aislada):** instancia con `DATA_PATH` temporal, puerto
  aleatorio, claves generadas al vuelo y `NODE_ENV=production`. No se tocó `data/` local ni
  producción. El árbol de trabajo quedó limpio y la carpeta temporal se borró.

Salidas de la reproducción (resumidas, literal del script):

```
T1  GET /api/health/full (sin sesión) → HTTP 200 | versión=12.44.853 | ruta de datos=… | eventos=N
T3  POST /api/public-register en evento payment_required=true, categoría $500
    → success=true | mensaje: Registro exitoso            ← BUG CONFIRMADO
T4  GET /api/leaderboard/:eventId (sin sesión) → HTTP 200 [{"guest_name":"Invitado Real Uno","organization":"Empresa S.A."…
T5  GET /api/kiosk/:eventId/search?q=Invitado (sin token) → HTTP 200 [{"name":"Invitado Real Uno",…"checked_in":0}…]
T6  PUT nombre → POST …/changes/:id/undo → {"error":"no such table: events"} ← BUG CONFIRMADO
T7  GET /mi-evento/registro → HTTP 404 | GET /registro.html → HTTP 200
T8  PUT /api/fortunas/:id/public-config (sin sesión) premios "100% GRATIS" chance 99 qty 9999
    → success=true                                       ← BUG CONFIRMADO
T9  DELETE /api/events/:id → leaderboard: 2 filas huérfanas en la maestra
T10 socket anónimo: join_event rechazado ✓ · poll_vote retransmitido sin rechazo
Ruido: 157 líneas de bitácora en ~40 peticiones ([DB-EXISTS] 30 · [GET-EVENT-DB] 14)
```

Lo marcado como **(código)** se afirma por lectura, no por reproducción.

---

## 2. Hallazgos

### 🔴 Críticos — dinero, privacidad, acceso

| ID | Hallazgo | Dónde | Evidencia | Causa raíz |
|----|----------|-------|-----------|------------|
| **C1** | **Evasión de pago.** El registro público crea el invitado sin comprobar si el evento exige pago ni si la categoría tiene precio. | `src/routes/public.routes.js:396-641` · `public/js/pages/registro.js:380` | T3 | La regla de negocio vive solo en el cliente. |
| **C2** | **Asistentes sin sesión.** (a) Ranking público: nombre, empresa, puntos, con `top` sin tope. (b) Kiosco: nombre, empresa y estado de check-in sin token (modo por defecto `optional`). (c) `/api/health/full`: versión exacta, ruta de datos, nº eventos, disco, memoria, cifrado, respaldos. | `leaderboard.routes.js:15,39,51` · `public.routes.js:197` · `version.routes.js:57` | T1, T4, T5 | Rutas pensadas "para la pantalla del evento" sin control de audiencia. |
| **C3** | **Premios reescribibles por cualquiera con el enlace.** `PUT …/public-config` reemplaza premios (tipo, valor, cantidad, probabilidad) en promociones publicadas; el id es el mismo del enlace de juego. Repetido en raspa, tragamonedas, trivia, quiz y sorteo. | `fortunas.routes.js:332` · `raspas.routes.js:328` · `slots.routes.js:350` · `trivias.routes.js:421` · `quizzes.routes.js:387` · `raffles.routes.js:601` | T8 | Política "enlace compartido editable" decidida para la ruleta, copiada a juegos con premios reales. |
| **C4** | **38 vulnerabilidades en dependencias.** Producción: `engine.io`, `ws`, `socket.io-adapter` (socket en vivo), `mailparser` + `html-to-text` + `htmlparser2` + `domutils` (buzón IMAP), `dompurify` (vía jspdf), `exceljs`/`unzipper` (importación), `axios` (vía twilio), `cross-spawn` crítica (vía swagger-jsdoc). Desarrollo: cadena jest/jsdom. | `package.json` | `npm audit` | Sin rutina de actualización; `npm audit` en 0 el 25/11. |

### 🟠 Altos — funcionalidad rota o autorización incompleta

| ID | Hallazgo | Dónde | Evidencia | Causa raíz |
|----|----------|-------|-----------|------------|
| **A1** | **Deshacer/rehacer evento roto.** Ejecuta `UPDATE events` en la BD *del evento* (no tiene esa tabla) → `no such table: events`. Además la foto "previa" se toma **después** de actualizar (v852 P9): deshacer re-aplicaría lo mismo. | `src/utils/change-log.js:34-35,56,93` · `events.routes.js:392-393` | T6 | Arreglo anterior sin prueba que lo cubriera. |
| **A2** | **Borrar evento deja huérfanos y no es transaccional.** Tablas maestras sin FK al evento (`leaderboard`, `point_history`, `guest_badges`, `networking_connections`, `polls`…) no se limpian; sin transacción, un fallo a medias deja el evento medio borrado. | `events.routes.js:398-469` | T9 | Limpieza "por descubrimiento de FK" en vez de lista explícita. |
| **A3** | **Pre-inscripciones: función muerta.** Nadie escribe `pre_registrations`; la vista lee columnas que no existen (`full_name`, `created_at`); aprobar no crea el invitado (comentario "handled above" falso); lee solo la maestra. | `events.routes.js:489,500-513` · `app.js:7733-7789` | (código) | Resto de la V11.6: hoy el registro público auto-acepta. |
| **A4** | **"Aprobar usuario" no hace nada.** Llama `App.approveUser`, que no existe (el flujo masivo sí funciona). | `app.js:4260,7605,19860` | (código) | Botón migrado sin su método. |
| **A5** | **`/api/events/:id/database` destruye datos.** `DELETE` borra la BD del evento (todos los invitados) y marca `has_own_db=0` sin migrar ni confirmar; `POST` crea la BD vacía y los invitados "desaparecen". Sin botón específico para el conmutador, pero **sí hay un botón "🗑 Borrar DB" en la cabecera del evento** (corrección del 28/12, véase más abajo) que dispara el `DELETE`. | `events.routes.js:580-647` | (código) | Endpoint de administración sin red de seguridad. |
| **A6** | **Sockets sin control por evento.** Cualquier usuario con sesión entra a la sala de cualquier evento (check-ins en vivo con nombres, presencia); `poll_vote` lo emite cualquiera sin sesión; sin límite por conexión. | `src/socket/index.js:33-50,68,81` | T10 | La v850 añadió "sesión sí/no" pero no "¿sesión *para este evento*?". |
| **A7** | **IP falseable en la evidencia.** La bitácora de auditoría y el consentimiento (Ley 1581) guardan el primer `X-Forwarded-For`, que lo pone el cliente. | `src/security/audit.js:76` · `public.routes.js:525` | (código) | Dos formas de obtener la IP; se usa la incorrecta. |
| **A8** | **Álbum de fotos.** Con sesión, se sube foto *aprobada* a cualquier evento sin comprobar acceso; aprobar no exige acceso al evento; las fotos pendientes son accesibles por URL antes de aprobarse; sin cuota. | `album.routes.js:37-56,78` | (código) | Falta `requireEventAccess`. |
| **A9** | **Correo: tres huecos, corregido tras revisión.** ~~"Acceso por id sin dueño"~~ — revisado de nuevo el 28/12: **falso en lo de las cuentas**: `router.param('id')` con `canUseEventRow` ya cubre cuentas, plantillas y campañas por id (`email.routes.js`, bloque HELPERS). Lo real: **(a)** las campañas y el planificador sacan los destinatarios de la BD **maestra**, así que un evento con BD propia manda la campaña a **cero** personas; **(b)** los listados `GET /campaigns` y `GET /templates` y el alta `POST /campaigns` no comprueban de qué cuenta son; **(c)** los listados de una empresa quedan fuera del filtro. Detalle en el anexo R1. | `email.routes.js` | (código) | Lectura rápida de la primera pasada (lo de las cuentas) + destino de datos repartido en dos bases. |
| **A10** | **Respaldo sin copia externa.** Viven en `DATA_PATH/system/backups` (mismo disco que los datos); cada 6 h copia completa de maestra + todas las de evento + tar de subidas, 7 días, sin tope de tamaño. | `src/utils/backup.js:17,247-252` | (código) | Diseño de respaldo local pensado como recuperación, no como desastre. |
| **A11** | **Registro público sin validación.** Sin esquema (`name`/`email` hasta 10 MB), email sin normalizar (whitelist/blacklist se saltan con `A@Dominio.com`; duplicados con distinta mayúscula), `category_id` inexistente aceptado, registra en eventos BORRADOR o terminados. | `public.routes.js:396-518` | (código) | Zod existe en el proyecto pero esta ruta no lo usa. |
| **A12** | **4 rutas públicas siguen mirando solo la maestra.** `POST /kiosk/checkin`, `GET /portal/:guestId`, `GET /guests/qr/:guestId(/token)` y `GET /unsubscribe/:token` no encuentran a los asistentes creados por el organizador, importados o de Stripe (viven en la BD del evento). | `public.routes.js:127,217,330,345,376` | (código) | Familia D6 de la auditoría anterior, incompleta. |
| **A13** | **Baja por enlace en GET.** Los escáneres de seguridad del correo (Outlook SafeLinks…) abren el enlace y dan de baja sin querer. | `public.routes.js:376` | (código) | Cambio de estado por GET. |
| **A14** | **Plugins ejecutan texto con `vm`.** `vm` **no** es una frontera de seguridad (lo dice la documentación de Node). Hoy solo ADMIN instala y el script lo trae el sistema: riesgo latente, no explotable por terceros. | `src/engine/plugin-engine.js:70` | (código) | Falsa sensación de aislamiento. |

### 🟡 Medios

| ID | Hallazgo | Dónde |
|----|----------|-------|
| **M1** | **Dos fuentes de verdad de invitados.** El registro público duplica cada fila en la maestra; las altas manuales, importaciones y Stripe no. El check-in actualiza una sola copia; `GET /api/events/calendar/data` cuenta sobre la maestra → conteos erróneos. Es la causa raíz de C-A12 y de la familia D6. | `public.routes.js:626-633` · `events.routes.js:1081-1099` |
| **M2** | **Ruido de bitácora.** `eventDatabaseExists()` escribe 3 líneas por llamada; `getEventDbForAttendance` ~9 más. En la prueba: 157 líneas en ~40 peticiones. Oculta errores reales y llena disco. | `database-manager.js:68-70` · `events.routes.js:64-98,687-712` |
| **M3** | **Esquema en 4 sitios y migraciones que se tragan errores.** `schema.js`, `database.js` (decenas de `try { ALTER } catch {}`), `database-manager.js`, `migrations/` + 3 scripts. Índices creados antes de su tabla fallan en silencio (`idx_scheduled_notifications_status`: índice en línea 1107, tabla en 1227). `user_version` se pisa a 339. | `database.js:33,1107,1227` |
| **M4** | **Auto-puerto dentro del contenedor** (dos veces: `server.js` y entrypoint). Puede escuchar en 3001 mientras Docker publica 3000 → "caído" sin error claro. | `server.js:78` · `docker-entrypoint.sh:50-80` |
| **M5** | **Imagen de producción con herramientas de desarrollo y compiladores.** `npm ci` sin `--omit=dev`, sin multi-stage: incluye jest/jsdom (cadena vulnerable) y g++/python. | `Dockerfile` |
| **M6** | **Versionado con huecos.** 2 `?v=` atrasados: `i18n.js:19` (v762) y `app-theme.js:1` (v789). Para el navegador un módulo con distinto `?v=` es **otro módulo**: `Theme.js` se carga dos veces. `scripts/bump-version.js` no cubre esos archivos. Además sweetalert2 desde CDN (439 usos). | `public/js/i18n.js:19` · `modules/app-theme.js:1` |
| **M7** | **Frontal: 27 `innerHTML` con datos de usuario sin escape visible** (la CSP impide ejecutar script, pero permite inyectar marcado) y **17 métodos llamados que no existen** (vivos: `approveUser`, `updateWizardSummary`, `saveEventFull`, `changeUserRole`; el resto, código muerto). | `app.js` (lista en §3) |
| **M8** | **Inyección de fórmulas en CSV.** 13 exportadores; solo `compliance.routes.js` neutraliza `= + - @`. Un invitado llamado `=HYPERLINK(…)` se ejecuta al abrir en Excel. (H12 de la auditoría anterior, sigue abierto.) | 13 archivos |
| **M9** | **Registro de usuarios abierto sin captcha ni interruptor.** Cualquiera crea cuentas PENDING (5/min por IP). | `auth.routes.js:228` |
| **M10** | **Autenticación, endurecimiento pendiente:** mensajes distintos delatan cuentas existentes; sin bloqueo por cuenta; el código de 2FA sirve dos veces en sus 30 s; se registra `Password match: true/false`; el cierre de sesión se audita como `LOGIN`. | `auth.routes.js:128-180,198-206` |
| **M11** | **Límite de la API por clave rota rotando la cabecera.** `keyGenerator: req.headers['x-api-key'] \|\| req.ip`. | `rate-limiter.js:146` |
| **M12** | **Puerto publicado `3000:3000` en la plantilla de stack.** Quien golfee el puerto directo evita Cloudflare y, con `trust proxy = 1`, falsifica la IP con `X-Forwarded-For`. Verificar cómo está publicado en producción. | `portainer-stack.yml:9` · `server.js:273` |
| **M13** | **Clonar evento a medias.** Copia configuración e invitados, pero no categorías, agenda ni encuestas (el ROADMAP F1-03 prometía "configuración, agenda, categorías, encuestas"); los invitados copiados conservan `category_id` de categorías inexistentes. | `events.routes.js:871-950` |
| **M14** | **`repairEventDatabase` apaga FK dentro de una transacción** (en SQLite esa orden no hace efecto ahí). Ruta latente. | `database-manager.js:993-995` |

### 🔵 Higiene

| ID | Hallazgo |
|----|----------|
| **B1** | **Documentación atrasada:** ROADMAP dice v838 (van 853); `AUDIT_REPORT.md` y `ACTION_PLAN.md` sin tocar desde 2026-09-28; README 2026-09-05; `ARQUITECTURA_SISTEMA.md` 2026-09-06 (anterior a BD por evento, CSP y contenedor sin root); cabecera de `server.js` "v12.44.775". |
| **B2** | **Residuos versionados:** `.agent/`, `.cqa/`, `.gemini/` (herramientas de IA), `tests/test_browser.js`, `tests/test_login.js`, `toolbar_v16.html` (página huérfana), "auto-reparación" vacía que solo imprime mensajes (`database.js:1150`), `ESTOY_VIVO.txt` en el volumen de datos. |
| **B3** | `GET /:eventName/registro` → 404: apunta a `rootDir/registro.html`, que no existe (`src/routes/index.js:135`). |
| **B4** | Rutas `/` y `/uploads` registradas por duplicado (`server.js` y `src/routes/index.js`). |
| **B5** | 253 avisos de lint: 86 `no-await-in-loop` (esperas en serie dentro de bucles), 62 expresiones sin efecto. |
| **B6** | Tres plantillas de despliegue con recetas distintas (una corre como root e instala con `npm install` sin lockfile en cada arranque). Confusión sobre cómo se despliega de verdad. |
| **B7** | Suite verde pero con huecos: sin pruebas de escritura de correo, deshacer, borrado de evento, registro con pago; los tests de humo solo comprueban "no hay 500". |

### 🆕 Hallazgos que aparecieron al ejecutar (28/12, durante la Fase 0)

Ninguno estaba en la lista original. Salieron de cruzar el trabajo de varios agentes, del barrido
general de rutas con los datos reales de este equipo y de **usar la versión con un navegador de
verdad** antes de publicarla. Los dos primeros no los habría revelado ninguna lectura de código.

| ID | Sev | Hallazgo | Cómo apareció | Estado |
|----|-----|----------|---------------|--------|
| **C5** | **Crítico funcional** | **El registro público no se puede completar en eventos sin edad mínima.** El campo "edad" está oculto, pero el formulario lo exige igual: al enviar sale "Debes declarar tu edad para registrarte en este evento" y no llega ninguna petición al servidor. Existe desde la v12.44.820. | Prueba con navegador: se miraba el estilo *en línea* del campo, pero el campo se oculta por *clase*. **Reproducido en producción** en el evento real (campo no visible, diálogo, 0 llamadas al servidor). | ✅ v12.44.854 |
| **A15** | Alto | **La búsqueda del kiosco responde 500 si la base de datos del evento no abre.** Asignaba el módulo entero de base de datos donde iba la conexión (el mismo fallo que la v12.44.846 corrigió en otra ruta). | Navegador: la clave nueva daba 500. | ✅ v12.44.854 |
| **A16** | Alto | **Las bases de datos de evento creadas antes de la v12.44.852 no recibieron 7 columnas** de la tabla de invitados (`unsubscribed`, `unsubscribe_token`, `otp_code`, `bio`, `interests`, `social_linkedin`, `photo_url`): la adición quedó dentro de otra condición y solo corría al crear la base. Con el correo leyendo por fin la base del evento, **la baja por enlace y el envío de campañas habrían fallado en producción** desde el primer minuto. | Barrido general de rutas (500 en el enlace de baja) y lectura del esquema real: 128 de 137 bases de este equipo sin columnas; **la base del evento de producción tampoco las tenía** (978 invitados). | ✅ v12.44.854: al abrir una base se completan las columnas que falten; la búsqueda de la baja salta una base dañada en vez de caerse |
| **A18** | Alto | **Los asistentes que el organizador añade a mano desde el panel nacen sin código QR**: no tienen QR para su ticket y el kiosco no puede registrar su entrada. | Validación en vivo en producción: el enlace del token devolvía `{token:null}`. Los 978 asistentes del evento real sí tienen QR (entraron por registro o importación), así que hoy nadie está afectado. | ✅ v12.44.855 (el alta genera el QR; a los antiguos se les crea al pedirlo) |
| **A17** | Alto | **El editor del quiz abierto por enlace borraba las respuestas correctas** al guardar: cargaba por la ruta pública, que dejó de entregarlas en la v12.44.848. | Cruce entre el agente del servidor y el del panel (cada uno correcto por su lado). | ✅ v12.44.854 |
| **M15** | Medio | **Tras renovar la clave del kiosco, el detalle del evento seguía entregando la anterior hasta 5 minutos** (caché sin invalidar). | Prueba propia de la tarjeta de Kiosco. | ✅ v12.44.854 |
| **M16** | Medio | **La opción "base de datos independiente" del formulario de nuevo evento no tiene efecto**: el campo no llega al esquema de validación y todo evento creado desde el panel nace con base propia. | Prueba del token de kiosco (todos los eventos nacían con base). | Pendiente → Fase 4 (decidir: respetar la opción o retirarla del formulario) |
| **M17** | Medio | Un juego **no publicado** abierto por enlace avisaba "falta la clave de edición" en vez de "no está publicado". | Cruce de los agentes de enlaces. | ✅ v12.44.854 |
| — | Proceso | **Error propio, atrapado antes de publicar:** al cerrar el hueco de estadísticas añadí una importación duplicada y `stats.routes.js` dejó de compilar (el servidor no habría arrancado). Lo detectó un sub-agente que no podía correr sus pruebas. | Compuerta nueva: sintaxis de cada archivo tocado + carga de los 53 routers antes de cada publicación. | ✅ Corregido; compuerta incorporada al despliegue |
| — | Corrección | **A5 estaba mal descrito:** sí hay botón en la interfaz ("🗑 Borrar DB" en la cabecera del evento), y borra todos los invitados del evento con la base. | Captura de pantalla de la instancia local. | → Fase 1 con más razón |

### 🆕 Hallazgos que aparecieron al ejecutar la Fase 1 (28–29/12)

Casi todos salieron de **cruzar el trabajo de los agentes con la instalación real** (el esquema que
tiene producción) y de **probar por la API con la instancia corriendo**, no solo mirando la base de datos.

| ID | Sev | Hallazgo | Cómo apareció | Estado |
|----|-----|----------|---------------|--------|
| **A19** | **Alto** | **Borrar un evento dejaba huérfanos sus consentimientos.** El arreglo del agente limpiaba una lista *fija* de 50 tablas generada sobre una base recién creada; pero en producción existe `consent_logs` (registro legal, con datos personales y columna `event_id`) y no estaba, porque esa tabla la crea otro archivo, no `schema.js`. | Inventario de solo lectura del esquema de producción antes de publicar. | ✅ v12.44.856: el borrado **descubre** las tablas en la base real en el momento de borrar y ordena hijas antes que padres. |
| **A20** | **Alto** | **"Deshacer" cambiaba la base de datos pero la pantalla seguía mostrando el valor anterior** (`GET /events/:id` sale de caché y ni deshacer ni rehacer la limpiaban). Las pruebas del agente miraban la base directamente y daban verde. | Primera ejecución del guion por API contra la instancia local: "deshacer → 200" y el nombre viejo en la petición siguiente. | ✅ v12.44.856. Prueba nueva que falla sin el arreglo. |
| **A21** | Medio | **El administrador no tenía aviso de usuarios pendientes ni botón para aprobarlos:** la franja de "solicitudes pendientes" se pintaba en un contenedor que no existe en ninguna pantalla y con clases que no están en el CSS del panel. Solo se podía aprobar marcando en la tabla y pasando por el carrusel de edición. | Guion de navegador: el botón "APROBAR ACCESO" no aparecía por ningún sitio. | ✅ v12.44.856: contenedor añadido a Sistema → Equipo y botón con clases existentes. |
| **M18** | Medio | **Duplicar un evento perdía casi 20 ajustes:** logo del formulario, textos y color de marca, CSS propio, diseño de la página pública y de los gafetes, mapa, música/vídeo, cupo de acompañantes y la revisión de registros. | Comparar la lista de columnas de `events` con las que copiaba el `INSERT` del clon. | ✅ v12.44.856: la copia hereda la configuración. El cobro solo lo hereda si la copia la hace el dueño del original. |
| **M19** | Bajo | **El flujo "plantilla de correo al crear un evento" está inerte desde hace versiones:** el selector `#ev-email-template` no existe en ningún HTML y el esquema de alta no admite `email_template_id`. | Revisión del código que el agente del panel trajo del histórico. | Pendiente → Fase 2: retirar o reconectar (método restaurado, defendido, sin efecto hoy). |
| — | Documentación | La guía **"Usuarios y roles" estaba enlazada en el índice y el menú pero el archivo no existía** (lo mismo para "Espacios" y "Google Sheets"). | Al escribir la guía de la aprobación de acceso. | ✅ "Usuarios y roles" creada; las otras dos → Fase 6 |
| — | Proceso | **Dos errores propios, atrapados antes de publicar:** (1) un "respaldo" que añadí al orden del borrado dejaba una tabla padre antes que su hija con clave foránea — con una campaña vinculada a una cuenta de correo, borrar el evento habría fallado; lo atrapó la prueba nueva. (2) La prueba de la caché daba verde **sin** reproducir el fallo (en pruebas la caché no está arrancada); se rehízo para que falle sin el arreglo. | Pruebas nuevas + ejecutar con el arreglo desactivado. | ✅ Corregidos |
| — | Pruebas viejas | Dos pruebas antiguas del historial daban por bueno un deshacer que **no restauraba nada** (usaban un invitado inventado). | Suite completa tras integrar. | ✅ Actualizadas para comprobar el dato real |

---

## 3. Cosas inconclusas o a medias (inventario explícito)

| # | Pieza | Estado real | Dónde |
|---|-------|-------------|-------|
| 1 | Pre-inscripciones (aprobación de registros) | Carcasa vacía, fin a fin | A3 |
| 2 | Deshacer/rehacer cambios de evento | Roto | A1 |
| 3 | Aprobar usuario individual | Botón sin método | A4 |
| 4 | **Branding por evento (BL-16, marcado ✅)** | El editor guarda `custom_css`, `brand_header_html`, `brand_footer_html`, `brand_logo_url` y **ninguna página los pinta** (solo se lee `brand_primary_color` en el kiosco) | `app.js:12828-12843` |
| 5 | Optimizador de imágenes | `optimizeUploadedImage` definido, "sin montar aún" | `src/routes/index.js:97` |
| 6 | Conmutador de BD propia (`/database`) | Existe y destruye datos; sin interfaz | A5 |
| 7 | Clonar evento | Parcial respecto a lo prometido | M13 |
| 8 | SDK (`sdk/`) y Swagger | Desactualizados (I12 de la auditoría anterior) | `sdk/`, `src/docs/` |
| 9 | Editor 3D de recintos | La CSP y los stacks mencionan `check-3d-planner`, que vive en otro proyecto | `server.js:219`, `portainer-stack*.yml` |
| 10 | Operador (solo manual, ya anotado en ROADMAP): plantillas legales con abogado + RNBD, cuenta `e2e-prod@test.local` ADMIN preexistente en producción (recomendar baja), `KIOSK_TOKEN_MODE=strict`, flujo de CI congelado por orden del dueño. | Pendiente | ROADMAP · memoria |

Métodos llamados y no existentes en `app.js` (17): `approveUser`, `changeUserRole`, `closeMailView`,
`closeTemplateEditor`, `loadJsPDF`, `loadSystemUsers`, `loadUsers`, `navigate`→ existe (falso
positivo), `processGuestCheckin`, `saveEventFull`, `saveEventWithTemplate`,
`showEventSelectorForCompany`, `showGroupSelector`, `showLegalModal`, `switchTemplateEditorTab`,
`updateMailingSummaryUI`, `updateWizardSummary`, `_formatFileSize`.

---

## 4. Causas raíz (los patrones que producen los bugs)

1. **"¿Dónde viven los invitados?" tiene dos respuestas** (maestra o BD del evento, más un
   espejo parcial en la maestra). Cada módulo debe acordarse de usar la conexión correcta; los
   que se olvidan fallan en silencio en producción. → C-A12, M1, A3, calendario, A2.
2. **Reglas de negocio en el cliente.** El servidor confía en que la interfaz ya validó. → C1, A11.
3. **Arreglos sin prueba que los fije.** Varios "fix" de auditorías anteriores (undo P9, 2FA,
   public-config) se cerraron por lectura y hoy están rotos o son un riesgo. → A1, A3, A4.
4. **Autorización por "¿tiene sesión?" y no por "¿tiene sesión *y* permiso sobre este recurso?".**
   → A6, A8, A9, C2.
5. **Fallos tragados en silencio** (`catch {}` por todas partes, índices antes de tablas). → M3, B2.
6. **Sin rutina de mantenimiento** (dependencias, documentación, residuos). → C4, B1, B2.

---

## 5. Lo que está bien (no tocar)

- Autenticación y sesión: JWT con lista de revocación, revocación por cambio de clave, 2FA con
  confirmación de contraseña, códigos de recuperación cifrados y con contador, wizard de primer
  arranque atómico, política de contraseñas.
- CSP estricta sin `unsafe-inline`; 0 manejadores `onclick` en HTML; delegación de eventos
  centralizada; los 497 destinos `data-call` del frontal resuelven a métodos existentes.
- Los 527 tests pasan en serie y la suite no ensucia el repo.
- Contenedor sin root, `.env` nunca versionado, sin credenciales reales en el historial del
  repo público (verificado: solo textos de relleno).
- Respaldo cifrado (gzip + AES-256-GCM) con verificación de restauración.
- Control de acceso por evento (S11) en 113 rutas; SSRF con lista de redes permitidas.

---

## 6. Dependencias — detalle

`npm audit` (2026-12-28): 38 · `npm outdated`: 27 paquetes.

| Cadena | Paquete vulnerable | Se arregla con |
|--------|--------------------|----------------|
| Socket en vivo | `engine.io` ≤6.6.12, `ws` ≤8.22.2, `socket.io-adapter` | `socket.io@4.8.4` (en rango) o `overrides` |
| Buzón IMAP | `mailparser` ≤3.15.10 (+ `html-to-text`, `htmlparser2`, `domutils`) | `mailparser@3.15.16` (en rango) |
| PDF | `dompurify` ≤3.4.18 vía `jspdf@4.2.1` | `overrides: { dompurify: "≥3.4.19" }` |
| Importación | `exceljs` (todas) + `unzipper` ≤0.12.4 | evaluar `overrides` de `unzipper`; si no, sustituir lector |
| Twilio | `axios` ≤1.21.1 | `twilio@6.4.1` (en rango) o `overrides` |
| Swagger | `cross-spawn` crítica, `glob`, `minimatch`, `semver` vía `swagger-jsdoc@6.3.0` | servir el JSON ya generado (`src/docs/openapi-generated.json`) y retirar `swagger-jsdoc` de producción |
| Tests | `jest-environment-jsdom` + `jsdom` + `parse5` | actualizar (solo desarrollo; fuera de la imagen con `--omit=dev`) |

---

## 7. Límites de este análisis (lo que NO se revisó a fondo)

- `app.js` (21.460 líneas) se revisó por inventarios automáticos y lectura dirigida, no línea a línea.
- `email.routes.js` (1.890), `import.routes.js` (1.484), `schema.js` (2.380), `guests.routes.js`
  y los 5 juegos: revisados por clases (acceso, SQL, datos de evento), no íntegros.
- No se ejecutó la interfaz en un navegador: los hallazgos del frontal son estáticos.
- No se tocó producción: los estados "en producción" (puerto publicado, `BACKUP_ENCRYPTION_KEY`,
  kiosco estricto, cuenta de prueba ADMIN) hay que confirmarlos en la validación en vivo.
- Stripe, Google, Twilio, web-push: revisión por lectura; nada se probó contra servicios reales.

---

### 🆕 Hallazgos que aparecieron al ejecutar la Fase 2 (29/12)

Todos salieron de **probar sin token**, con el **montaje real del servidor** y **en navegador**.

| ID | Sev | Hallazgo | Cómo apareció | Estado |
|----|-----|----------|---------------|--------|
| **A22** | **Crítico** | **Lo público bajo `/api/events` respondía «Token requerido» en producción desde la v12.44.848 (25-nov):** cupón del registro público, formulario previo, inicio del pago con tarjeta, ver y responder encuestas, sugerencias. El router de eventos (v12.44.848) y el de pre-inscripciones (v12.44.856) se montan primero en ese prefijo y pedían sesión para todo lo que pasa por él; las rutas públicas de otros routers quedaban detrás | El guion de API pidió una ruta pública sin token: 401. Confirmado con `curl` en producción (6 rutas en 401) | ✅ Guardia compartido `src/middleware/event-public-routes.js`: sesión para todo salvo una lista explícita de 9 rutas. Prueba con el montaje real (21; sin el arreglo fallan las 9 públicas). En producción: 6/6 atienden al visitante |
| — | Alto | **«Solicitar acceso» no servía desde la pantalla**, aunque sus pruebas por API pasaran: el formulario de acceso es `#form-login` y el código buscaba `#login-form` (nunca se ocultaba: dos tarjetas apiladas); `data-act="block"` cancelaba el clic en casillas, selectores y enlaces (la casilla de términos no se marcaba, y los enlaces a Términos no se abrían); el servidor exige `display_name` y el formulario no lo pedía ni enviaba (400 siempre) | Primera pasada en navegador real | ✅ Identificador corregido en 5 sitios; `block` deja pasar controles, etiquetas, enlaces y botones; campo «Nombre completo»; una sola tarjeta |
| — | Medio | Quien crea o importa un cliente no quedaba asignado y no lo veía en su lista (y desde esta fase tampoco podría editarlo) | Cruzar clientes con el listado | ✅ Creador asignado; `hardening-fase2-integracion` 4/4 |
| — | Medio | Se podía crear un cliente dentro de una empresa ajena | Informe del paquete de clientes | ✅ 403 |
| — | Medio | El sorteo «poblar desde encuesta» se quedaría sin las respuestas nuevas al moverlas a la base del evento | Informe del paquete de encuestas | ✅ Lee las dos bases |
| — | Bajo | La casilla de registro disparaba tres avisos y tres guardados por clic (la delegación ejecuta la acción por `click`, `input` y `change`) | Se vio en el navegador | ✅ Esa casilla, enlazada a «change». El patrón general → Fase 4 |
| — | Bajo | `getRateLimitStatus()` devolvía los techos vacíos (express-rate-limit 7 ya no expone `.max`) | Al probar M11 | ✅ Corregido |

### 🆕 Hallazgos que aparecieron al ejecutar la Fase 3 (29/12)

Salieron de **probar sobre una copia limpia del repo**, de **levantar el servidor de verdad** y de **abrir en
navegador los enlaces que el panel le da al usuario**. Los cuatro estaban también en producción.

| ID | Sev | Hallazgo | Cómo apareció | Estado |
|----|-----|----------|---------------|--------|
| **A25** | **Alto** | **El enlace del kiosco que muestra la tarjeta «Kiosco de auto-registro» (Ajustes del evento) abría la pantalla de acceso.** Apuntaba a `/kiosk.html?event=…`, una dirección que no existe desde que las páginas viven en `public/html/pages/`: el servidor responde con el acceso a cualquier dirección de página que no encuentra. Además la página del kiosco lee el evento en el parámetro `eid`, no en `event`. La API devolvía la misma pista errónea (`kioskUrlHint`) | Al escribir la prueba del portal del asistente se probó `/portal.html` y salió el acceso; se buscó y el barrido de enlaces de `app.js` dio dos rotos | ✅ El enlace es `/html/pages/kiosk.html?eid=…&kt=…`, comprobado en navegador local y en producción (tarjeta → abrir sin sesión → kiosco del evento); API corregida; guía de usuario actualizada; prueba que revisa **todos** los enlaces que construye el panel (`hardening-fase3-servidor`, A25) |
| **A26** | Medio | **El código QR del registro (`showQR`, botón de configuración) apuntaba a `/register.html`**, que no existe: quien lo escaneaba llegaba a la pantalla de acceso. El registro público es `/registro.html?event=…`, como los demás enlaces del panel | Mismo barrido | ✅ Corregido; cubierto por la misma prueba |
| **A23** | Medio | **Una base general creada desde cero no tenía la columna `sessions.stream_url`** (solo la añadía el esquema de las bases de evento). Crear o editar una sesión de un evento sin base propia respondía 500 («no such column»). Producción no lo veía porque su base la tiene por historia; cualquier instalación nueva (p. ej. el laboratorio) sí | La suite completa sobre una copia limpia del repo dio 1 fallo; en el árbol de siempre pasaba por la historia de la base local | ✅ `initSchema` la crea y la repara (idempotente); `hardening-fase3-integracion` 7/7, vista fallar (6 rojos) |
| **A24** | Medio | **Sin `REDIS_HOST` configurado la app intentaba `localhost:6379` «por si acaso»**: en un equipo con Redis de otro proyecto lo usaba de caché sin que nadie lo hubiera decidido (`.env.example` promete «si no se configura, usa la caché en memoria»). De paso: cargar `server.js` con `require` arrancaba el planificador de respaldos (creaba un respaldo real a los 5 s) | La prueba del puerto carga `server.js` y la suite no terminaba: connection a un Redis ajeno y un temporizador vivo | ✅ Redis solo si `REDIS_HOST` está definido; el planificador arranca con el servidor, no al cargar el archivo; `hardening-fase3-servidor` A24/A24-b, vistas fallar |
| — | Bajo | Cargar `server.js` arrancaba el servidor HTTP (un `require` ocupaba puerto) | El paquete del puerto (M4) | ✅ Arranque protegido con `require.main === module` |
| — | Bajo | `validate-browser-fase2.js` contaba como error propio un aviso que la prueba provoca (en producción la URL del aviso es absoluta) | En la Fase 2, 17/18 en el listado | ✅ Filtro corregido y probado con los dos textos; el aviso de estilos en línea ya no se excluye (con la librería auto-alojada no debe aparecer) |
| **A27** | **Crítico** | **Dos librerías externas se pedían a direcciones que no existen (404), el código QR del billete se encargaba a un servicio de terceros y el propio servidor prohibía la cámara.** (1) `kiosk.html` pedía `html5-qrcode@2.3.8/dist/html5-qrcode.min.js`; ese archivo está en la raíz del paquete, así que la librería nunca cargaba y el lector de cámara del kiosco se abría mudo. (2) `ticket.html` pedía `qrcode@1.5.3/build/qrcode.min.js`; ese paquete no publica versión de navegador. Sin ella, el billete caía al plan B: pedir la imagen del código a `api.qrserver.com` —un tercero— con el identificador del asistente dentro de la dirección. Eso era lo que pasaba **siempre**, en producción. (3) El panel no cargaba ningún generador: «Mostrar QR» hacía lo mismo y los códigos de las credenciales quedaban en blanco. (4) La política de permisos del servidor decía `camera=()` en **todas** las páginas: aunque la librería hubiera cargado, el lector del kiosco no podía abrir la cámara | Al mirar la red de la página del kiosco en producción durante la validación de la Fase 3 (una petición bloqueada a jsDelivr); un barrido de todas las librerías que piden las páginas dio el segundo 404; la cámara, al probar el lector con una cámara fingida («Permission denied»), y el sitio que la prohibía, al ver que mi primer arreglo no hacía nada: había un segundo middleware que reescribía la cabecera | ✅ Las seis librerías de las páginas públicas van ahora en `public/vendor` (huella cotejada con el registro de npm; `html5-qrcode` y `qrcodejs` son exactamente el mismo archivo que ya venía del CDN) y la política de contenido deja de admitir jsDelivr. `/js/modules/check-qr.js` pone sobre `qrcode-generator` la misma firma que el código ya usaba. El tercero queda retirado (`ticket.js`, `app.js`); el kiosco avisa si la librería no carga o la cámara no abre; la cámara se permite solo en el kiosco y en el portal. Pruebas: `hardening-qr` 20/20 (vistas morder con una página falsa) y el servidor real (vendor, licencias, política de contenido y de permisos). En navegador: el billete se dibuja **y su código se lee con el lector**, y el kiosco **lee una credencial por cámara y registra la entrada** |
| **A28** | Medio | **El kiosco solo entiende el código QR de la credencia impresa.** El lector se queda con lo que va tras la última `/` del contenido y lo manda al servidor como `guest_token`. Las credenciales codifican el `qr_token` del invitado y funcionan; pero el **billete digital** codifica `{"g":<id>,"e":<id>}` y el **código que genera el servidor para el portal** (`…/api/guests/by-id/<id>`) lleva el identificador del invitado, que no es su `qr_token`: con esos dos el kiosco responde «Invitado no encontrado» | Al leer `toggleQR` en `kiosk.js` para arreglar A27 y cotejarlo con `ticket.js` y con `public.routes.js` | ✅ Corregido en la Fase 4 (v12.44.859): el kiosco y el servidor entienden la credencial impresa, el billete digital y el código del portal, siempre con la clave del kiosco (identificarse sólo por el identificador ya no basta). Visto en navegador real, en local y en producción: el kiosco lee por cámara el billete y el portal y registra la entrada; sin la clave, 403 |

Observaciones que deja la Fase 3 para las siguientes (no son fallos de esta fase):

- Al final de la suite completa la herramienta de pruebas avisa «Jest did not exit one second after…» (sale con código 0;
  849 ✓). Cada archivo nuevo sale limpio por separado: queda algún temporizador o conexión de pruebas antiguas → Fase 4.
- Con una base recién creada, el arranque escribe tres veces `[SEED] Error creando politica IA: no such table: ai_policies`
  antes de crear las políticas: ruido de inicialización (la tabla se crea después del primer intento) → Fase 4.
- Las librerías externas de las páginas públicas (leaflet, qrcode, qrcodejs, html5-qrcode, html2canvas, Quill) **ya están
  auto-alojadas** (A27). Lo único que sigue viniendo de fuera son las **fuentes de Google** (Inter, Plus Jakarta Sans,
  Manrope, Material Symbols) → Fase 4.
- En el panel hay funciones de la credencial **sin ventana ni botón**: `showQR`, `showTicket`, `downloadTicket` y
  `shareTicketWhatsApp` existen en `app.js`, pero `modal-qr`, `modal-ticket` y `btn-config-show-qr` no están en
  `app-shell.html`; y `downloadTicket` reclama `html2canvas`, que el panel no carga. No es un botón roto a la vista
  (no hay botón), es código huérfano → repaso general de pantallas en la Fase 4.
- Cloudflare inyecta en producción un script en línea (su plataforma de detección) y su contador
  (`static.cloudflareinsights.com`), y la política de contenido de la aplicación bloquea ambos: no es de la aplicación,
  pero ensucia la consola de todo visitante. Silenciarlo pasa por autorizar ese origen en la política (decisión del dueño:
  es configuración de su Cloudflare) → Fase 4.
- `DEPLOY_WEBHOOK_SECRET` no está definido en producción: la ruta `/api/deploy/webhook` rechaza cualquier aviso (seguro),
  pero el arranque escribe un `❌` informativo. El mecanismo quedó huérfano al retirar el flujo de Portainer → Fase 4/6.
- `googleapis` ocupa 241 MB de los 575 MB de dependencias (trae todas sus API). Se podría pasar a clientes por servicio
  (sheets, drive, calendar, gmail) → mejora futura, no urgente.

### 🆕 Hallazgos que aparecieron al ejecutar la Fase 4 (29–30/12)

Salieron de **probar en navegador real contra la imagen de la fase**, de **pasar la suite sobre una copia limpia del
proyecto** y de **repetir la regresión de las fases anteriores**. Ocho estaban también en producción (A34, A35 y A36
salieron de validar EN VIVO las versiones anteriores de la propia fase).

| ID | Sev | Hallazgo | Cómo apareció | Estado |
|----|-----|----------|---------------|--------|
| **A29** | **Alto** | **Guardar una conexión de networking fallaba siempre.** La tabla `networking_connections` de la base general exige que el asistente exista en la base general; los asistentes viven en la base de su evento (todos tienen base propia). El portal respondía «Error interno» (500: `FOREIGN KEY constraint failed`) y las listas, el puntaje y la tabla de líderes salían vacíos. En producción: 0 conexiones en el único evento con base propia | Al probar en navegador real el escaneo por código en el ensayo de la Fase 4: el portal leía el código, llamaba al servidor y éste respondía 500. La prueba del paquete metía los asistentes en la base general (disposición antigua) y por eso pasaba | ✅ Las conexiones se guardan y se leen en la base del evento (que ya traía la tabla junto a sus asistentes); las antiguas de la general se copian sin borrar nada allí. `hardening-networking-bd` 6/6, vista fallar (500) con el código anterior; en navegador: «✅ ¡Conexión realizada!» con respuesta 200 |
| **A30** | Medio | **Un evento borrado volvía a aparecer en la lista.** El panel guarda la lista 30 s; pasado ese tiempo la pedía al servicio sin forzar, y el servicio devolvía SU copia —que no caducaba nunca y de la que el borrado no quitaba nada—: el evento borrado reaparecía hasta pulsar F5, y lo cambiado desde otro equipo no aparecía nunca. El CSV de eventos exportado desde esa lista salía con el nombre viejo | Fallo del paso 12 del guion de navegador de la Fase 4 («el evento no aparece en la lista»); al investigarlo, reproducido con el flujo real de borrado del panel | ✅ El panel vuelve a pedir siempre al servidor cuando su copia vence, y la copia del servicio caduca a los 30 s. `hardening-lista-eventos` 5/5, vista fallar; reproducido antes y después en navegador |
| **A31** | Medio | **La foto del álbum se procesaba antes de comprobar el permiso.** El optimizador de imágenes (nuevo en esta fase) corría entre la subida y la comprobación de acceso: quien no tenía acceso hacía gastar procesador al servidor (hasta 50 megapíxeles por intento) y recibía «400: no es una imagen» en vez de «403: no tienes acceso» | La regresión de la Fase 0 en el ensayo («usuario ajeno subió foto» esperaba 403 y recibió 400) | ✅ Nueva puerta `authorizeAlbumUpload` antes del optimizador; las comprobaciones del manejador siguen como estaban (dos puertas). `hardening-imagenes` 8/8 (3 vistas fallar); regresión F0 34/34 |
| **A32** | Bajo | **Residuos de SQLite en los respaldos.** Abrir una base en solo lectura deja a su lado sus archivos de trabajo (`-wal`/`-shm`), que una conexión de solo lectura no puede recoger: el verificador de respaldos dejaba dos en la carpeta temporal por cada respaldo revisado, y el respaldo de eventos, dos junto a cada base | Al terminar la suite sobre la copia limpia quedaban 4 archivos sueltos en `/tmp` por pasada; y al explicarse por qué desaparecieron 302 de `data/events` del equipo de desarrollo | ✅ Se recogen, sólo si no existían antes y la aplicación no tiene esa base abierta. `hardening-residuos-sqlite` 4/4, vistas fallar; 0 restos por pasada |
| **A33** | Bajo | **La suite de pruebas no se bastaba sola.** Sin el `.env` del desarrollador moría en el arranque (`JWT_SECRET` ausente → `process.exit(1)`); lanzada a secas corría sobre `data/` del repositorio, la base de desarrollo | Pasar la suite sobre una copia limpia del proyecto, sin `.env` | ✅ `tests/setup-env.js` fija valores de prueba y una carpeta temporal por defecto; `tests/teardown-env.js` la borra al terminar. Lanzada a secas: `data/` intacta (huella idéntica antes y después); copia limpia 72/72 |
| — | Bajo | Guion de despliegue: abortaba dos veces cuando hay archivos retirados del repositorio (una variable `$SSH` nunca definida; un filtro sin coincidencias con `pipefail`) | Primer despliegue con archivos jubilados (esta fase) | ✅ Corregido; a la tercera completó los cinco pasos. Quedó unos 4 minutos con archivos nuevos en disco y el proceso anterior corriendo, sin daño |
| — | Bajo | Los dos guiones de validación de esta fase se escribieron sin poder ejecutarse y necesitaron nueve correcciones (dirección de la foto, la palabra «Invitado» tomada por un nombre, conteo dentro del contenedor, fuentes que no cargan hasta que se usan, tamaño de teléfono en el portal, `openEventConfig` no abre la configuración, espera débil del aviso, `fetch` de una imagen `data:`, ruido de consola provocado por la prueba) | Ensayo en contenedor | ✅ En verde; las reglas quedaron en `scripts/qa/README.md` |
| **A34** | **Alto** | **La «dirección del cliente» era la de un nodo de Cloudflare.** El servidor confiaba en UN salto (su nginx), pero por delante está Cloudflare: `req.ip` era el nodo por el que entró la petición, repartido entre unos cinco. Consecuencias: (1) los topes por dirección quedaban, sin que nadie lo supiera, varias veces más holgados — doce accesos fallidos seguidos pasaban todos; (2) la bitácora de auditoría y el consentimiento guardaban direcciones de Cloudflare. **Al corregirlo aparecieron dos cosas más:** (a) los topes por dirección pasaban a cumplirse de verdad y estaban calibrados sobre el contador roto: la verificación de códigos de acreditación admitía **20** por cuarto de hora por dirección (la persona 21 de un kiosco se quedaba sin entrar), las encuestas, votaciones y sorteos 200, y el general 10 000; (b) el jugador del cuestionario en vivo sondeaba cada 1,2 s **siempre** (~750 consultas por cuarto de hora por jugador): una sala de 14 jugadores en el Wi‑Fi del recinto agotaba el tope general y se quedaba sin partida | El paso 26 del guion de la API de la Fase 4 falló en producción (el 11.ᵉʳ y el 12.ᵉʳ acceso fallido debían recibir 429 y pasaron); al investigarlo, la bitácora mostraba direcciones `172.69.x`, `108.162.x`… (rangos de Cloudflare). Las partes (a) y (b) salieron de preguntarse qué más cambiaba al cumplirse los topes de verdad | ✅ **v12.44.860.** `src/middleware/trust-proxy.js`: sólo se cree en el salto propio (redes privadas) y, detrás de él, en los rangos publicados de Cloudflare (renovados al arrancar; configurables con `TRUSTED_PROXY_CIDRS`). Topes re-dimensionados y configurables: `RATE_LIMIT_GENERAL_MAX` (60 000), `RATE_LIMIT_PUBLIC_MAX` (2 500), `OTP_RATE_MAX` (200). Jugador del cuestionario: con el canal conectado sólo una consulta de seguridad cada 15 s; si el canal cae, vuelve al sondeo de 1,2 s. `hardening-trust-proxy` (parte 1–24), vistas fallar con el código viejo (3 de 5 casos de producción devolvían el nodo). **En producción:** paso 26 ✓ (`401×10, 429, 429`); `validate-proxy.js` 8/8 — tres accesos fallidos (uno sin cabecera y dos con la dirección fingida `1.2.3.4`) y la bitácora apunta la dirección real en las tres filas; cuestionario en vivo `validate-browser-quiz.js` 13/13 (con canal: 1–2 consultas de estado en 20 s frente a 16 sin canal; la pregunta aparece en 0,85 s; partida hasta el podio; ningún 429) |
| **A35** | Medio | **Los avisos en tiempo real del cuestionario NUNCA salieron** (desde su nacimiento, v12.44.829). El archivo de rutas buscaba el servidor de tiempo real una carpeta más arriba de donde está (`require('../../socket')`: no existe) en sus cuatro sitios (cambio de estado, expulsión, entrada de jugador, reacciones). El fallo quedaba en un «no bloquea» con un aviso WARN, y como todos sondeaban cada 1,2 s la partida *parecía* en vivo | Al frenar el sondeo del jugador (A34) en un navegador real: con el canal conectado, la pregunta tardó 10–14 s en llegar (hasta la consulta de seguridad). Registrando las tramas del canal se vio que el aviso `quiz_state` nunca llegaba; la bitácora del servidor tenía `[QUIZ] notify fallo (no bloquea): Cannot find module '../../socket'` | ✅ **v12.44.860.** Ruta corregida en los cuatro sitios; prueba 25–26 de `hardening-trust-proxy` (ninguna ruta del servidor busca el módulo de sockets por una carpeta inexistente). **En el ensayo:** el aviso llega 0,1 s después de pulsar «Empezar» y el jugador ve la pregunta en 67–81 ms (antes del arreglo: 10,4 s). **En producción:** 0,85 s a través de Cloudflare |
| **A36** | **Alto** | **Guardar los datos de un evento desde Configuración le borraba la fecha en silencio.** Casi todos los eventos tienen la fecha SIN hora («2027-02-14»); el campo de fecha y hora de los dos formularios del panel no acepta ese valor y se mostraba vacío. Al guardar se enviaba `date: ""`, el servidor lo aplicaba (vacío no es nulo) y el evento quedaba sin fecha. Y el registro de cambios calculaba el valor «nuevo» con `d.date \|\| anterior`, así que anotaba la fecha vieja: el historial decía que no había cambiado nada. En la base de desarrollo del dueño, **los 338 eventos** tienen fecha sin hora: cualquiera de ellos perdía la fecha la primera vez que se guardaba su configuración | Al fallar en producción el paso 3 del guion de navegador de la Fase 1 («la cabecera de Configuración muestra el nombre y la fecha»): el evento de prueba había perdido su fecha durante la validación de la madrugada. El registro de cambios mostraba la fecha intacta en las dos anotaciones de aquel minuto; la bitácora de peticiones señaló la edición de las 05:19:28; se reprodujo en navegador real con un evento de fecha sin hora (campo vacío → guardar → fecha borrada con HTTP 200) | ✅ **v12.44.861.** El frente rellena el campo con un valor válido (`valorFechaHora`: sin hora → medianoche) en los cuatro campos de los dos formularios; el servidor rechaza una fecha vacía con 400 («La fecha del evento no puede quedar vacía»; la de fin sí se puede retirar); el registro de cambios anota lo que quedó de verdad en la base. `hardening-fecha-evento` 10/10 (el ayudante del frente, y el servidor real: 400, fecha intacta, fin retirable, historial fiel). En el ensayo, navegador real: el campo muestra «2027-05-01T00:00» y guardar conserva la fecha (antes: campo vacío y fecha borrada). El guion de navegador de la Fase 1 lo comprueba desde ahora (pasos 3b y 3c) |

Observaciones que deja la Fase 4 para las siguientes (no son fallos cerrados en esta):

- La cámara fingida del ensayo no siempre decodifica a la primera (el lector del kiosco del guion de la Fase 3
  falló 2 de cada 5 pasadas, siempre sin avisos; el guion de la Fase 4, que hace lo mismo dos veces, pasó siempre):
  los guiones repiten la lectura y anotan el intento en que salió.
- En el perfil público del portal, `guest.sessions` se sigue leyendo de la base general: sale vacío en eventos
  con base propia (las sesiones viven en la del evento) → Fase 6 o siguiente barrido.
- B5 (avisos de estilo): 0 errores de estilo en los 81 archivos tocados; quedan ~170 avisos (esperas en bucles
  dentro de pruebas, sobre todo) → limpieza continua, no bloquea.

### 🆕 Hallazgos que aparecieron al ejecutar la Fase 5 (30/12)

Salieron del **reconocimiento antes de diseñar** (mirar qué había montado en el servidor y en el MacBook del
laboratorio, no sólo dentro de la aplicación) y de **repasar la ronda de regresión** con ojos nuevos.

| ID | Sev | Hallazgo | Cómo apareció | Estado |
|----|-----|----------|---------------|--------|
| **Corrección de A10** | — | **El diagnóstico de A10 («respaldo sin copia externa») era incompleto.** El análisis sólo miró `src/utils/backup.js`. El respaldo diario del laboratorio (`VPS1_Backups`, a la 01:00, retención 14 días, subida cifrada a dos nubes y copia a dos máquinas cada madrugada) **ya incluye a Check**: `check-data.tar.gz` (datos, `.env` y compose; 17,6 MB comprimidos en el paquete del 30/12) y `check-system.db`. Lo que sí era cierto: la carpeta de respaldos de la aplicación crecía sin tope, nadie comprobaba que **esos** respaldos restauraran, y la copia fuera era una vez al día y dependía de un `tar` con `\|\| true` (si falla, el trozo de Check se omite sin avisar). | `systemctl list-timers` en el servidor y listado del paquete del día | ✅ La fase se rediseñó para **complementar** (tres capas: aplicación cada 6 h → MacBook cada 3 h → paquete diario del servidor, que no se toca). Lección: antes de declarar «no hay X», mirar fuera de la aplicación. |
| **A37** | Medio | **Las instantáneas previas a cada despliegue (`predeploy-v…`) no las borraba nadie y están sin cifrar.** El guion de despliegue deja una carpeta con copia directa de las bases cada vez que se publica; su nombre no encaja con el de los respaldos y la limpieza no las veía: 20 carpetas (65 MB) en producción, desde la v12.44.846, en claro (SQLite), a diferencia de los respaldos de la aplicación. | Listado de la carpeta de respaldos | ✅ Retención propia: las 10 últimas y 30 días (`BACKUP_KEEP_PREDEPLOY`, `BACKUP_PREDEPLOY_KEEP_DAYS`); en producción 21 → 10 al arrancar la v12.44.862. Siguen sin cifrar (mismo nivel de protección que las bases vivas del disco) y **no viajan** a la copia externa; cifrarlas queda como decisión. |
| **A38** | Bajo | **Respaldo de emergencia en claro en `src/utils/webhooks.js`.** Si falla el sistema principal de respaldos, ese módulo cae a un método antiguo: copia sólo de la base maestra, **sin cifrar**, en `BACKUP_DIR` (defecto `./backups`). Nunca se ha ejecutado en producción (la carpeta no existe). | El paquete de documentación, al rastrear variables de entorno | ⏳ Anotado: retirar el camino viejo en la siguiente limpieza de código. |
| **A39** | **Alto** | **La fecha de un evento sin hora se muestra un día antes en Colombia.** Casi todos los eventos tienen la fecha sin hora («2026-12-31»). El navegador lee esa fecha como medianoche en UTC y, al pintarla en hora colombiana, son las 19:00 del día anterior: la lista de eventos decía «30 dic 2026, 07:00 p. m.» para un evento del 31, la cabecera de Configuración «13 de febrero» para uno del 14; lo mismo en la página de aterrizaje, el portal del asistente y el billete (24 sitios en 6 archivos). Dos formularios además recalculaban la hora con el signo cambiado (el carrusel «Editar Evento» mostraba `2027-02-13T19:00` y, al guardar, movía el evento de día). | La ronda de regresión de la Fase 5: el paso 3 del navegador de la Fase 1 imprimía «13 de febrero de 2027» para un evento del 14, y había pasado como bueno porque sólo comprobaba que hubiera «una fecha» | 🔧 Publicado en la v12.44.863 (ayudante `fechaDeEvento` en el navegador: la fecha sin hora es un día de calendario, medianoche local; 20 sitios de `app.js` más las páginas de aterrizaje, portal y billete; en las listas ya no se inventa una hora; «Editar Evento» y «Aplazar evento» usan el mismo criterio que los formularios). Pruebas `hardening-fecha-evento` 20/20 y guion nuevo `validate-browser-fecha.js`. |
| **A40** | **Alto** | **El servidor entendía las fechas en hora UTC.** Produce en UTC sin zona configurada y pintaba con `new Date(fecha).toLocaleDateString()` a secas: un evento a las 8 p.m. de Bogotá salía con el día siguiente en el asistente de chat, el recibo de pago y los certificados; «hoy» de las encuestas y el contador diario de correo cambiaban de día a las 7 p.m.; los sellos «Generado» de los PDF iban 5 horas atrás. Y **las fechas con hora están guardadas sin zona** (el evento real «Matrimonio de cami», `2026-09-11T18:00`): el servidor las leía como hora UTC, así que su calendario `.ics` caía a la 1 p.m. (comprobado en producción: `DTSTART:20260911T180000Z`). La fecha sin hora, además, salía en el `.ics` como medianoche UTC (el día anterior en Colombia). | Revisión mía del trabajo de A39: el agente dejó anotado el `.ics` como «fuera de alcance»; al leerlo vi el mismo defecto y consulté la base real para saber qué formato tenía | ✅ v12.44.863: módulo `src/utils/fecha.js` con la zona horaria de la aplicación (`APP_TIMEZONE`, defecto `America/Bogota`); la hora sin zona se interpreta como hora de reloj de esa zona; el `.ics` de un día sin hora va como evento de día completo (`VALUE=DATE`); los sitios de chat, PDF, certificados, recibo, calendario y «hoy» usan el módulo. Pruebas `hardening-fecha-servidor` 21/21. |
| **A41** | Medio | **Google Calendar con la hora de Ciudad de México.** La sincronización fijaba `timeZone: 'America/Mexico_City'` (una hora distinta a la de Colombia) y mandaba la fecha cruda: un día sin hora ni siquiera era un evento de día completo. | La misma revisión | ✅ v12.44.863: `fechasDeCalendario()` arma el rango con la zona de la aplicación; día sin hora → evento de día completo con fin exclusivo. **NO VERIFICADO** con una cuenta real de Google (sólo pruebas unitarias). |

### 🆕 Hallazgos que aparecieron al ejecutar la Fase 6 (30/12)

| ID | Sev | Hallazgo | Cómo apareció | Estado |
|----|-----|----------|---------------|--------|
| **A42** | **Crítico — incidencia causada por esta auditoría** | **Las importaciones entre módulos del navegador no llevaban número de versión.** Los archivos de `/js` se cachean un día (navegador) y Cloudflare los guarda en su borde. Las etiquetas `<script>` del HTML piden `app.js?v=…`, pero dentro de `app.js` la línea era `import … from './src/frontend/utils.js'`, sin versión. Mientras ese módulo no cambiaba de exportaciones, la mezcla no hacía daño; **A39 le añadió dos** (`fechaDeEvento`, `esFechaSoloDia`). Al publicar la v12.44.863, el navegador recibió el `app.js` nuevo y el `utils.js` viejo de la caché: el enlace de módulos falla («does not provide an export named 'fechaDeEvento'») y **el panel no arranca** («App is not defined»). | La ronda de validación en producción, 3 minutos después del despliegue: los dos guiones de navegador cayeron a 0. Ronda detenida; arreglo comprobado antes en navegador local (F0 20/20, fecha 9/9, F1 28/28) | ✅ v12.44.864 (commit `1ce291f`): las 63 importaciones estáticas entre módulos propios llevan `?v=<versión>` —`bump-version.js` las mantiene, igual que a las etiquetas del HTML—; jest ignora la versión al resolver; prueba `hardening-modulos-version` 5/5, vista en rojo con un testigo. **Incidencia:** de 21:06 a 21:24 UTC (**18 minutos**) el panel no cargó para navegadores limpios, y quien tuviera el `utils.js` viejo en su caché lo tendría roto hasta 24 horas después: lo resuelve la misma versión (dirección nueva). Las API públicas siguieron respondiendo (salud «ok», calendario `.ics` correcto). Lección: **cargar la página en un navegador real contra producción es lo primero tras un despliegue que toca módulos**; mejor aún, que el enlace entre módulos nunca dependa de la caché. |

## 8. Plan de arreglo propuesto (aprobado por el dueño el 28/12)

Cada fase: arreglo + test de regresión → bump del último dígito → commit + tag + push →
despliegue → **validación en vivo en producción** con datos de prueba y limpieza verificada.
Nada se cierra sin esa validación.

### 8.0 Decisiones del dueño (28/12)

1. **Premios por enlace (C3):** enlace de edición con clave en promociones y en el quiz; **la ruleta queda como estaba**.
2. **Pre-inscripciones (A3):** aprobación real, como ajuste por evento, **apagado por defecto**.
3. **Kiosco (C2b):** **clave de kiosco a todo evento nuevo** + aviso en el panel para los eventos antiguos que no la tienen.
4. **Conmutador de BD (A5):** **desmontar los endpoints `…/database`** (retirarlos).
5. **Respaldo externo (A10):** destino = **MacBook del laboratorio** (`casasmart`).
6. **Flujo autorizado por fase:** bump + commit + tag + push + despliegue + validación en vivo con datos de prueba y limpieza. Los datos de producción de Check son de prueba.
7. **Trabajo repartido en agentes** (GLM-5.3-Flash) con archivos dueños sin solapes; el agente principal integra, pasa la suite completa en serie y valida.

### 8.1 Estado de ejecución

| Fase | Versión | Estado | Evidencia |
|------|---------|--------|-----------|
| **0 · Dinero y privacidad** | v12.44.854 + v12.44.855 | **CERRADA — validada en producción el 28/12** | API 34/34 · navegador producción 20/20 · suite 621 ✓ · acta en STATUS_HISTORY y en docs/auditoria-2026-12-28/evidencia-fase0/ | `_tests` nuevos: `hardening-*`, `kiosk-token-*` (de 527 a 619 pruebas) |
| 1 · Integridad de datos | v12.44.856 | **CERRADA — validada en producción el 28/12** | API producción 33/33 · navegador producción 26/26 · regresión Fase 0: API 34/34 y navegador 20/20 · suite 698 ✓ · acta en STATUS_HISTORY y en docs/auditoria-2026-12-28/evidencia-fase1/ |
| 2 · Correo y cuentas | v12.44.857 | **CERRADA — validada en producción el 29/12** | Regresión en producción: API F0 34/34, API F1 33/33, navegador F0 20/20 y F1 26/26 · nuevos: API F2 38/38, navegador F2 17/18 en el listado (el «mal» es un aviso que la prueba provoca; pasada de consola 7/7) · rutas públicas sin sesión 6/6 · suite 812 ✓ · acta en STATUS_HISTORY y en docs/auditoria-2026-12-28/evidencia-fase2/ · Stripe y Google reales NO verificados | `_tests` nuevos: `hardening-{auth,surveys,clients-google,payments,rate-limit,fase2-integracion,public-event-routes}` (de 698 a 812) |
| 3 · Dependencias e infraestructura | v12.44.858 (dos commits más dentro de la versión: `516084e`, `f8eb2be`) | **CERRADA — validada en producción el 29/12** | Producción (2.ª pasada): API F0 34/34, F1 33/33, F2 38/38; navegador F3 **27/27**, F0 20/20, F1 26/26, F2 18/18 · dependencias de producción: 16 avisos → 0 · imagen 2,26 GB → 1,04 GB · suite 869 ✓ · acta en STATUS_HISTORY y en docs/auditoria-2026-12-28/evidencia-fase3/ · Stripe, Google real y 2FA real NO verificados | `_tests` nuevos: `hardening-{port,vendor,fase3-integracion,fase3-servidor,qr}` (de 812 a 869); herramientas: `rebuild-image.sh` |
| 4 · Esquema, bitácora y frontal | v12.44.859 + v12.44.860 + v12.44.861 | **CERRADA — validada en producción el 30/12** | Producción (v12.44.861): API F0 34/34, F1 33/33, F2 38/38, F4 **35/35**; navegador F0 20/20, F1 **28/28**, F2 18/18, F3 27/27, F4 29/29; cuestionario en vivo 14/14; dirección real del visitante 8/8 · bases reales idénticas antes y después · suite **74/74 · 1172 ✓** · acta en STATUS_HISTORY y en docs/auditoria-2026-12-28/evidencia-fase4/ · Stripe, Google real y 2FA real NO verificados | `_tests` nuevos (todos `*-2026-12-30`): `hardening-{esquema,bitacora,frontal,csv,m7,rutas,fuentes,imagenes,residuos-sqlite,lista-eventos,networking-bd,kiosco-codigos,branding,bi,trust-proxy,fecha-evento}`, `safe-html`, `networking-qr`, `delegated-events` (de 869 a 1172 pruebas); guiones: `validate-browser-quiz.js`, `validate-proxy.js` |
| **5 · Respaldo fuera del servidor** | v12.44.862 | **CERRADA — validada en producción el 30/12** | Producción: respaldos **17/17** (12 del servidor y 5 del MacBook del laboratorio): restauración real de la base maestra y del evento real de 978 invitados, primera verificación automática OK (330 ms), 35 manifiestos de huellas creados para los juegos antiguos, instantáneas predeploy 21 → 10, copia en el MacBook al día (36 juegos, 77 archivos, 11,2 MB, 77 huellas bien), 9 pruebas de acceso denegado al usuario de sólo lectura · regresión: dirección real 9/9, API F0 34/34, F1 33/33, F2 38/38, F4 35/35; navegador F0 20/20, F1 28/28 (27/28 en la primera pasada por una carrera del paso 1; 28/28 en dos repeticiones), F2 18/18, F3 27/27, F4 29/29; cuestionario 14/14 · bases reales idénticas antes y después · suite **76/76 · 1225 ✓** · acta en STATUS_HISTORY y en docs/auditoria-2026-12-28/evidencia-fase5/ · restaurar en un servidor nuevo desde la copia del MacBook NO ensayado de punta a punta | `_tests` nuevos: `hardening-respaldo-2026-12-30`, `hardening-respaldo-arrastre-2026-12-30` (de 1172 a 1225 pruebas); herramientas: `restore-backup.js`, `check-backup-pull.sh`, `setup-export-user.sh`, `validate-respaldos.js`, `qa-backup.js`; guía `docs/user/07-administracion/14-respaldos.md` |
| **6 · Documentación y cierre** | v12.44.863 + v12.44.864 | **CERRADA — validada en producción el 30/12** | Producción (v12.44.864): calendario `.ics` 2/2 (el del evento real pasó de la 1 p.m. a las 6 p.m. de Colombia), respaldos 13/13 (dos pasadas), fecha en navegador **9/9**, dirección real 9/9, API F0 34/34, F1 33/33, F2 38/38, F4 35/35; navegador F0 20/20, F1 28/28, F2 18/18, F3 27/27, F4 29/29 (28/29 en la primera pasada: cámara simulada; 29/29 al repetir), cuestionario 14/14 · **incidencia A42: con la 863 el panel no cargó 18 minutos (21:06–21:24 UTC)**, destapada por esta misma validación y arreglada en la 864 · bases reales idénticas antes y después · suite **78/78 · 1261 ✓** · acta en STATUS_HISTORY y en docs/auditoria-2026-12-28/evidencia-fase6/ · Google Calendar real NO verificado | `_tests` nuevos: `hardening-fecha-servidor-2026-12-30` (21), `hardening-modulos-version-2026-12-30` (5), +10 en `hardening-fecha-evento` (de 1225 a 1261 pruebas); herramienta: `validate-browser-fecha.js`; variable `APP_TIMEZONE` |

**Qué cierra la Fase 0 (v12.44.854):**

| Hallazgo | Arreglo |
|---|---|
| C1 evasión de pago | El servidor rechaza el registro directo en eventos de pago y en categorías con precio; el formulario avisa antes de enviar |
| C2 asistentes sin sesión | Ranking y pantallas exigen credencial de pantalla (clave de kiosco, token de portal o sesión); `/health/full` y `/health/redis` solo dan detalle a ADMIN; kiosco con clave propia por evento y tarjeta en Ajustes |
| C3 premios reescribibles | Enlace de edición con clave (`🔑` en el panel) en fortuna, raspa, tragamonedas, trivia y quiz; el enlace de juego solo sirve para jugar |
| C5 registro bloqueado por edad | Corregido (hallazgo nuevo, véase §2) |
| A6 sockets | Solo entra a la sala quien tiene acceso a ese evento, con usuario y rol leídos de la tabla real; límite por conexión |
| A7 IP falseable | Auditoría y consentimiento usan la IP del proxy (`req.ip`), no la cabecera del cliente |
| A8 álbum | Subida y aprobación exigen acceso al evento; fotos de asistentes pendientes en carpeta no servida; cuota |
| A9/A12 correo e invitados | Campañas leen destinatarios de la base del evento; 15 rutas de invitados con control de acceso; rutas públicas buscan en la base correcta |
| A10 (parcial) | — |
| A11 registro sin validación | Esquema de validación, email normalizado, categorías existentes, eventos cerrados no registran |
| A13 baja por GET | Página de confirmación; la baja ocurre solo por POST |
| R1 importación | Exportación filtrada por empresa del productor; PDF respeta el tipo; parser CSV correcto; CSV aceptado en la importación |
| R1 correo | Listados y altas con dueño; variables de plantilla escapadas; pie legal con `APP_URL`; pausa/reanudar; `PUT /accounts` arreglado; CSV de registros neutralizado |
| R2 estadísticas | `GET /stats/:eventId` exige acceso al evento |
| Nuevos A15–A17, M15, M17 | Cerrados en esta misma versión |

**Pendiente que la Fase 0 deja anotado:** M16 (opción de base independiente ignorada), la cabecera de
Configuración que se queda en "Cargando…" al entrar por el menú (✅ cerrada en la Fase 1), `photos-pending` dentro de los respaldos (Fase 4/5), avisos de consola ajenos a la aplicación (estilos en
línea de sweetalert2 y el contador que inyecta Cloudflare, Fase 3), y el resto según la tabla de fases.

Herramientas de publicación y validación: `scripts/qa/` (despliegue con compuerta de sintaxis y carga de routers,
respaldos previos, comparación de huellas; validación por API y con navegador real).

**Qué cierra la Fase 1 (v12.44.856) — integridad de datos:**

| Hallazgo | Arreglo |
|---|---|
| A1 deshacer roto | Deshacer/rehacer restaura **el dato de verdad** (evento en la base maestra, invitados en la base de su evento), campo a campo y con la foto anterior real; se anota quién deshizo; 404/409/403 según el caso; y **la pantalla lo refleja al instante** (caché invalidada). Nunca restaura dueño, empresa, base propia ni clave de kiosco. |
| A2 borrado a medias | `DELETE /events/:id` es **una sola transacción**: o se borra todo o no se borra nada. Limpia todas las tablas del evento **descubiertas en la base real** (no en una lista fija) en orden hija→padre, las hijas con clave foránea, y el archivo de su base. |
| A3 aprobación de registros (carcasa vacía) | Ajuste por evento **"Revisión de registros"** (apagado por defecto) en Configuración → Ajustes; el registro público queda *pendiente* sin invitado ni QR; pestaña **Pre-Reg** para listar, aprobar (crea el invitado con QR) y rechazar; rutas viejas retiradas. |
| A4 "Aprobar acceso" sin efecto | Método `approveUser` con **una sola confirmación**; y la franja **"Solicitudes de acceso pendientes"** por fin visible en Sistema → Equipo (antes su contenedor no existía en ninguna pantalla). |
| A5 conmutador de base | `POST/DELETE /events/:id/database` retirados (410) y botón "🗑 Borrar DB" eliminado del panel. |
| Botones del panel sin método (≈25) | `changeUserRole`, `processGuestCheckin`, `showGroupSelector`, `loadJsPDF`, `showLegalModal`, `updateWizardSummary`, `closeMailView`, `saveEventFull`… — cada botón del panel tiene ahora su método (prueba automática que lo exige). |
| Cabecera "Cargando…" | Configuración muestra nombre y fecha del evento al entrar. |
| M13 clon a medias | La copia trae **categorías, sesiones con su distribución, agenda y encuestas con preguntas**; invitados con QR nuevo y categoría remapeada; siempre nace con base propia; y **hereda la configuración** (marca, página, gafetes, mapa, pre-inscripción). |
| M1 calendario en cero | Cuenta invitados y entradas en la base de cada evento. |
| Rutas públicas sin ajuste | `GET /event/:id` ya no entrega las listas de correos permitidos/bloqueados. |

Evidencia en `docs/auditoria-2026-12-28/evidencia-fase1/` (README con el detalle y el resultado en producción).

**Pendiente que la Fase 1 deja anotado:** M16 (opción de base independiente ignorada) y `consent_logs` creado fuera de
`schema.js` (esquema en varios sitios) → Fase 4; M19 (plantilla de correo al crear evento, inerte) → Fase 2; librerías por
CDN (jsPDF, autotable, SweetAlert2) → Fase 3; dos guías enlazadas sin archivo ("Espacios", "Google Sheets") → Fase 6.

**Qué cierra la Fase 2 (v12.44.857) — correo y cuentas:**

| Hallazgo | Arreglo |
|---|---|
| M9 registro sin protección | Desafío anti-robots obligatorio y de un solo uso; tope propio de registro; interruptor `signup_enabled` con casilla en Equipo (solo ADMIN); «Solicitar acceso» funciona de verdad desde la pantalla (campo Nombre, una sola tarjeta, clics en casillas y enlaces) |
| M10 acceso que delata cuentas | Mismo mensaje con y sin cuenta; estado solo tras contraseña correcta; bloqueo por cuenta tras 8 fallos; código 2FA de un solo uso; cierre de sesión auditado; recuperación uniforme; sin log de contraseñas |
| M11 límite de la API por clave | Cubo por dirección del cliente; techo configurable; estado de los límites arreglado |
| R2 encuestas · clientes · Google · pagos | Quien no tiene acceso al evento o al cliente recibe 403/404 en todas las rutas por id; respuesta pública de encuesta en la base del evento; checkout anterior respeta el aforo; aviso de Stripe todo o nada; topes en checkout y cupón |
| **A22 (nuevo, crítico)** | Lo público bajo `/api/events` pedía sesión en producción desde el 25-nov (cupón, formulario previo, pago con tarjeta, encuestas): guardia compartido `src/middleware/event-public-routes.js` |

Evidencia en `docs/auditoria-2026-12-28/evidencia-fase2/` (README con el detalle y el resultado en producción).

**Pendiente que la Fase 2 deja anotado:** M19 (decidido no tocar código; se retira o reconecta en la Fase 4); tope de acceso
compartido entre entrar, registrarse y consultar el estado (5/min y 50/15 min por dirección) → valorar en la Fase 4; la
delegación de eventos del panel dispara una acción por cada tipo de evento (casillas que saltan tres veces) → Fase 4; el
conmutador «mostrar legales en el acceso» no existe en ninguna pantalla → Fase 4; **Stripe real y Google real no verificados**
(pruebas con simuladores).

**Qué cierra la Fase 3 (v12.44.858) — dependencias, imagen y librerías auto-alojadas:**

| Hallazgo | Arreglo |
|---|---|
| C4 dependencias | **16 avisos de producción (1 crítica, 11 altas, 4 moderadas) → 0**; con las herramientas de desarrollo quedan 22 (fuera de la imagen). `googleapis` 140 → 191; tres versiones forzadas en todo el árbol |
| M12 imagen en una etapa | Dos etapas: compiladores solo para instalar, y una imagen final con solo las dependencias de producción. Comprueba dentro que las 8 librerías críticas cargan (sharp con imagen real) y que no hay herramientas de desarrollo ni compiladores. **2,26 GB → 1,04 GB** |
| M4 puerto que cambia solo | En contenedor, puerto fijo y aviso claro si está ocupado; fuera de contenedor se conserva la búsqueda. `server.js` no arranca nada al cargarlo con `require` |
| M6 librerías por CDN | **Nueve librerías en `public/vendor`** con licencia y procedencia, huella de sus paquetes cotejada con el registro de npm: sweetalert2, jsPDF, autoTable, qrcode-generator, html5-qrcode, qrcodejs, leaflet, quill y html2canvas. La política de contenido solo admite ya el propio servidor y las fuentes de Google |
| B6/B5 plantillas de despliegue | Una sola (`docker-compose.yml`); las antiguas retiradas a `docs/legacy/deploys/` y fuera del servidor |
| **A27 (crítico, nuevo)** | Dos librerías pedidas a direcciones inexistentes (el lector de cámara del kiosco nunca cargó; el código del billete se pedía a un tercero), el panel sin generador de códigos y **la cámara prohibida por el propio servidor en todas sus páginas**. Todo arreglado y visto en producción: el billete dibuja su código y se lee; el kiosco lee una credencial por cámara y registra la entrada |
| A23, A24, A25, A26 (nuevos) | Columna de sesión ausente en una base creada desde cero; Redis ajeno usado «por si acaso»; el enlace del kiosco de Ajustes abría la pantalla de acceso; el código del registro apuntaba a una página que no existe |
| Herramientas | `rebuild-image.sh` (reconstruye la imagen en el servidor guardando antes la que está en uso), `deploy.sh` afianzado (ensayo, archivos retirados, un segundo commit dentro de la misma versión) y `validate-browser-fase3.js` con 27 comprobaciones |

Evidencia en `docs/auditoria-2026-12-28/evidencia-fase3/` (README con el detalle y las dos pasadas en producción).

**Pendiente que la Fase 3 deja anotado:** **A28** — el kiosco solo entiende el código QR de la credencia impresa, no el
del billete digital ni el del portal (→ Fase 4); las **fuentes de Google** como único recurso externo (→ Fase 4);
funciones del panel **sin ventana ni botón** (`showQR`, `showTicket`, `downloadTicket`, `shareTicketWhatsApp`) → Fase 4; el
script que Cloudflare inyecta en producción y la política de contenido bloquea (decisión del dueño sobre su Cloudflare);
«Jest did not exit» al final de la suite; ruido de arranque `[SEED] Error creando politica IA`; `googleapis` (241 MB);
`DEPLOY_WEBHOOK_SECRET` ausente; **suite autosuficiente** (dos pruebas viejas asumen `./data` y varias dejan datos de
prueba); **Stripe real, Google real y 2FA real no verificados**; cuenta `e2e-prod@test.local` como ADMIN pendiente en
producción y dos eventos reales sin clave de kiosco (avisado al dueño).

**Qué cierra la Fase 4 (v12.44.859 + v12.44.860 + v12.44.861) — esquema, bitácora, frontal y residuos:**

- Esquema: `initSchema` crea lo que falta en una base antigua sin inventar tablas; la base general ya no acumula filas huérfanas
  de eventos con base propia; los seeds de la base general viven en un sitio (M16 cerrado en lo que toca al esquema).
- Bitácora: lo rutinario pasa a `debug`; el arranque deja de ensuciar la consola; `has_own_db` ya no produce avisos falsos.
- Exports hechos desde el navegador (M7/M8): celdas-fórmula neutralizadas en CSV y Excel (generador de Excel auto-alojado en
  `/vendor`); nombres escritos por usuarios se pintan como TEXTO en las listas.
- Frontal: un clic = una ejecución (delegación ×3 corregida); funciones del panel que no tenían pantalla (`showQR`,
  `showTicket`, `downloadTicket`, `shareTicketWhatsApp`); fuentes de Google retiradas del panel; iconos de los mapas dentro
  del repositorio; enlace del kiosco con su clave.
- Kiosco y networking: el kiosco lee el código del billete digital y el del portal; las conexiones de networking se guardan
  donde viven los asistentes; el perfil público del portal.
- Álbum: las fotos se optimizan de verdad (máximo 1920 px, sin metadatos) y **después** de comprobar el permiso.
- Residuos: SQLite ya no deja `-wal`/`-shm` al abrir en solo lectura (respaldos y verificador).
- Suite autosuficiente: valores de prueba y carpeta temporal propia; `npm test` a secas no toca `data/`.
- **A34** la dirección del cliente es la del visitante (no un nodo de Cloudflare) y los topes por dirección, re-dimensionados
  para la multitud de un evento; **A35** los avisos en tiempo real del cuestionario salen de verdad (no salían desde su
  nacimiento) y el jugador deja de sondear cada 1,2 s; **A36** guardar los datos de un evento ya no le borra la fecha.

**Pendiente que la Fase 4 deja anotado:** M19 (plantilla de correo al crear evento: decisión del dueño); `/legal/*` sin
conectar al panel; billete digital con identificadores sin secreto (decisión de diseño pendiente); B5 (≈170 avisos de estilo,
limpieza continua); el script que Cloudflare inyecta en producción y la política de contenido bloquea (decisión del dueño
sobre su Cloudflare); `guest.sessions` se sigue leyendo de la base general (sale vacío en eventos con base propia); **la
cámara fingida del ensayo es intermitente** (uno de cada dos o tres pasadas falla un paso de lectura; pasa al repetir) — la
lectura real del kiosco no está verificada con una cámara física; **Stripe real, Google real y 2FA real no verificados**; la
cuenta `e2e-prod@test.local` sigue como ADMIN pendiente en producción y los dos eventos reales no tienen clave de kiosco
(avisado al dueño); la configuración de fail2ban del proxy del servidor (archivos `custom/` de nginx-proxy-manager) no es
de esta auditoría y no se tocó.

**Qué cierra la Fase 5 (v12.44.862) — respaldo fuera del servidor:**

- **Tope al crecimiento** (`src/utils/backup.js`): la retención ahora es por «juego» (maestra + bases de evento + subidas de la
  misma hora): antigüedad (`BACKUP_KEEP_DAYS`, 7), cantidad (`BACKUP_MAX_SETS`, 60) y tamaño (`BACKUP_MAX_BYTES`, 5 GiB), sin
  bajar nunca de `BACKUP_MIN_SETS` (3) ni de tocar el más nuevo. Las instantáneas `predeploy-v*` entran en la regla (10 últimas,
  30 días). La limpieza vieja (7 días fijos por fecha de archivo) se retira del ciclo: corría junto a la nueva y dejaba sin efecto
  el plazo configurable.
- **Manifiesto de huellas** por juego (`check_manifest_<marca>.sha256`, formato de `sha256sum`), creado con cada respaldo y
  relleno al arrancar para los juegos anteriores (35 en producción).
- **Verificación automática**: 15 minutos después de arrancar y cada 24 horas la aplicación descifra el juego más nuevo, abre cada
  base, comprueba integridad y tablas críticas; el resultado queda en `check_verify_status.json` y en `/api/health/full`
  (`encryption.backup_verification`; sólo lo ve un administrador). En producción, primera pasada OK en 330 ms (978 invitados).
- **Copia externa por arrastre**: la inicia el MacBook del laboratorio (si el servidor se rompe o lo comprometen, nadie puede
  borrar la copia). En el servidor, un usuario `checkbak` sin contraseña, sin `sudo` y con una sola llave limitada a
  `restrict,from=«dirección del MacBook»,command="rrsync -ro «carpeta de respaldos»"`. En el MacBook, un temporizador de usuario
  cada 3 horas (`scripts/backup/check-backup-pull.sh`) que trae **sólo lo cifrado** (jamás las `predeploy`, que van en claro),
  comprueba huellas (todo una vez al día, los 8 juegos más nuevos en cada pasada), aplica su propia retención (14 días, 10 GiB,
  nunca por debajo de 3 juegos) y avisa por Telegram con el bot del laboratorio si el servidor deja de producir respaldos, si su
  verificación falla o si una huella no coincide. Instalación: `scripts/backup/setup-export-user.sh` (servidor) e
  `install-pull.sh` (MacBook).
- **Recuperación**: `scripts/backup/restore-backup.js` descifra un archivo (probado con una restauración real en producción).
- **Documentación**: guía de usuario `docs/user/07-administracion/14-respaldos.md` (las tres capas, retención, cómo saber si
  todo va bien, cómo restaurar, dónde vive la clave), técnica en `scripts/backup/README.md`, y el guion de validación en vivo
  `scripts/qa/validate-respaldos.js` (17 comprobaciones, servidor y MacBook).
- **Corrección del propio diagnóstico** (arriba): la copia externa no nació de cero; se sumó a la que el laboratorio ya hacía.

**Pendiente que la Fase 5 deja anotado:** las instantáneas `predeploy-v*` siguen sin cifrar (decisión de diseño; no viajan); A38
(respaldo de emergencia en claro en `webhooks.js`, nunca ejecutado: retirar); la copia externa tiene **un solo destino** (el
MacBook del laboratorio tal como está: para un segundo destino se repite `install-pull.sh`); la retención por tamaño no llegó a
dispararse en producción (datos pequeños: probada en pruebas y en el ensayo); **sugerencias al laboratorio, que no son de esta
auditoría y no se tocaron**: excluir `check/data/system/backups` del paquete diario del servidor
(`/opt/security-alerts/vps-backup.sh`, línea del `tar` de `check-data`) para que no crezca con los respaldos de la aplicación, y
valorar para su propio arrastre un usuario restringido como `checkbak` (hoy usa el usuario con `sudo`); **al dueño**: guardar
`BACKUP_ENCRYPTION_KEY`/`ENCRYPTION_KEY` en su gestor de contraseñas (hoy las copias son el `.env` del servidor, el kit semanal
del laboratorio y el paquete diario); lo NO VERIFICADO con servicios reales sigue igual (Stripe, Google, 2FA, cámara física del
kiosco).

### 8.2 Plan original por fases

(Las versiones de esta tabla son las originales del plan; como la Fase 0 consumió dos versiones, desde la
Fase 1 corren una posición: la numeración vigente es la de la tabla 8.1.)

| Fase | Versión | Contenido |
|------|---------|-----------|
| **0 · Dinero y privacidad** | v12.44.854 | C1 pago · C2 ranking/kiosco/salud · C3 premios (según decisión) · A12 rutas públicas que solo miran la maestra · A13 baja con confirmación · A7 IP · A8 álbum · A6 sockets |
| **1 · Integridad de datos** | v12.44.855 | A1 deshacer · A2 borrado limpio y transaccional · A5 conmutador de BD (según decisión) · A3 pre-inscripciones (según decisión) · A4 aprobar usuario · A11 validación del registro · calendario · clonar |
| **2 · Correo y cuentas** | v12.44.856 | A9 acceso por dueño en cuentas/campañas/buzón · M9 registro de usuarios · M10 endurecimiento de login · M11 |
| **3 · Dependencias e infraestructura** | v12.44.857 | C4 dependencias · M5 imagen sin herramientas de desarrollo · M4 auto-puerto · M6 `?v=` y CDN · M12 puerto · B6 una sola plantilla |
| **4 · Esquema, bitácora y frontal** | v12.44.858 | M2 ruido · M3 esquema (índices, errores tragados) · M7 escapes y métodos fantasma · M8 CSV · branding · B3/B4/B5 · residuos B2 |
| **5 · Respaldo fuera del servidor** | v12.44.859 | A10 retención por conteo/tamaño + copia cifrada externa + verificación periódica |
| **6 · Documentación y cierre** | v12.44.860 | ROADMAP, AUDIT_REPORT, ACTION_PLAN, ARQUITECTURA_SISTEMA, README, guías de usuario, STATUS_HISTORY |

### Preguntas originales (respondidas el 28/12 en el apartado 8.0)

1. **Premios por enlace (C3):** ¿separar enlace de juego y enlace de edición con clave en
   promociones (y también en sorteos)?
2. **Pre-inscripciones (A3):** ¿implementar aprobación real de registros (ajuste por evento) o retirar la pestaña?
3. **Kiosco (C2b):** ¿modo estricto por defecto? (afecta a kioscos hoy sin token)
4. **Conmutador de BD (A5):** ¿migración segura con confirmación, o retirar los endpoints al no tener interfaz?
5. **Respaldo externo (A10):** destino (MacBook del laboratorio u almacenamiento de Contabo).
6. **Autorización del flujo completo** por fase (bump + commit + tag + push + despliegue + prueba en vivo en producción).
