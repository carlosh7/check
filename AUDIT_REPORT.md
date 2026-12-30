# AUDIT_REPORT.md — Check Pro v12.44.864

**Auditoría técnica independiente** · Fecha: 2026-08-21 · Alcance: commit `85f52be` (1.955 commits)
**Método:** análisis estático + verificación runtime real (`npm ci`, tests, arranque, curl). No se modificó código fuente.

> **ACTUALIZACIÓN v12.44.863 — CIERRE DE LA AUDITORÍA INTEGRAL (2026-12-30).**
> Punto de partida (acta del 2026-12-28, `docs/AUDITORIA-2026-12-28.md`, base v12.44.853): barrido completo del
> proyecto con **4 hallazgos críticos + 14 altos · 14 medios · 7 de higiene · 10 piezas a medias**, y un plan de
> arreglo en **7 fases** aprobado por el dueño (§8 del acta). **Las siete fases quedaron cerradas y validadas en
> vivo en producción** entre el 28 y el 30 de diciembre (v12.44.854 → v12.44.864). La **Fase 6** (documentación y
> cierre, más lo que destapó al repasar la última regresión: **A39–A41**) salió en la **v12.44.863**; el mismo día
> salió la **v12.44.864** con el **arreglo urgente A42** (un módulo viejo en caché dejó el panel sin arrancar
> durante 18 minutos; las importaciones entre módulos llevan ahora la versión). El ciclo de
> cada fase: suite completa en serie + pruebas nuevas que fallan sin el arreglo + guiones de API y de navegador
> real contra producción + limpieza verificada (los datos de prueba se borran y las bases reales quedan idénticas).
> La suite pasó de **621 pruebas (Fase 0) a 1.261 ✓ en 78/78 archivos** (v12.44.864, 1 omitida); el detalle por
> versión, en `docs/STATUS_HISTORY.md`. Evidencia por fase:
> `docs/auditoria-2026-12-28/evidencia-fase0..6/` · estado por hallazgo: acta §8.1 · actas fechadas:
> `docs/STATUS_HISTORY.md` · herramientas: `scripts/qa/README.md`.
>
> | Fase (plan del acta) | Versión | Qué cerró, en una línea |
> |---|---|---|
> | 0 · Dinero y privacidad | v12.44.854 + 855 | El servidor ya **exige el pago** (antes bastaba mandar la petición a mano); ranking, kiosco y estado de salud sin datos abiertos sin sesión; premios de promociones y quiz solo editables con clave; sockets y álbum con permiso por evento; **IP real** en bitácora y consentimiento; registro público con validación y baja solo por POST; más A15–A17, M15, M17 al ejecutar. |
> | 1 · Integridad de datos | v12.44.856 | **Deshacer/rehacer funciona de verdad** y la pantalla lo refleja al instante; borrar evento es una sola pieza sin huérfanos (en producción quedaban consentimientos sueltos); **pre-inscripciones reales** (ajuste por evento, apagado por defecto); aprobar usuarios visible en Sistema → Equipo; conmutador de BD retirado (410); ~25 botones sin método, arreglados; clonado completo que hereda la configuración; calendario con conteos reales. |
> | 2 · Correo y cuentas | v12.44.857 | Registro con **desafío anti-robots** e interruptor de apagado; el acceso ya no delata cuentas, bloquea por fuerza bruta y el 2FA es de un solo uso; límite de API por clave arreglado; permisos por dueño en encuestas, clientes, Google y pagos; **A22** (nuevo, crítico): lo público bajo `/api/events` llevaba pidiendo sesión en producción desde el 25-nov. |
> | 3 · Dependencias e infraestructura | v12.44.858 | Dependencias de producción de 16 avisos a **0**; imagen de 2,26 GB a **1,04 GB** sin herramientas de desarrollo; **una sola plantilla de despliegue**; 9 librerías auto-alojadas con licencia y huella; **A27** (crítico, nuevo): el lector de cámara del kiosco nunca pudo funcionar (librería en 404 y cámara prohibida por el propio servidor) y el QR del billete se pedía a un tercero — arreglado y visto en producción. |
> | 4 · Esquema, bitácora y frontal | v12.44.859 + 860 + 861 | Bases antiguas que arrancan completas sin inventar tablas; exports sin **celdas-fórmula**; un clic = una ejecución; fuentes de Google retiradas; kiosco que lee el billete digital y el código del portal; networking guardado donde viven los asistentes; **A34** la «dirección del cliente» era un nodo de Cloudflare (topes re-dimensionados para la multitud); **A35** los avisos en vivo del cuestionario nunca salieron; **A36** guardar Configuración borraba la fecha del evento. |
> | 5 · Respaldo fuera del servidor | v12.44.862 | Respaldos con **tope de espacio y cantidad**, verificación periódica diaria con manifiesto de huellas, **copia cifrada cada 3 h al MacBook del laboratorio** con avisos por Telegram y restaurador de un archivo (guía: `docs/user/07-administracion/14-respaldos.md`; detalle: sección «Fase 5» de `scripts/qa/README.md`; reconocimientos de producción y del MacBook fechados el 30/12 en `docs/auditoria-2026-12-28/evidencia-fase5/`). |
> | 6 · Documentación y cierre | v12.44.863 + v12.44.864 | Documentación puesta al día (informe, plan maestro, README, WORKFLOW, instalación, arquitectura, API, SDK y guías de usuario; ocho guías que no figuraban en el índice, añadidas). **Y lo que destapó al repasar la regresión de la Fase 5:** **A39** la fecha de un evento sin hora se pintaba un día antes en Colombia (24 sitios en el navegador y su espejo en el servidor); **A40** el servidor entendía las fechas en hora UTC (un evento de 8 p.m. salía al día siguiente en chat, PDF y certificados; el calendario `.ics` del evento real caía cinco horas antes; «hoy» cambiaba a las 7 p.m.); **A41** Google Calendar con la hora de Ciudad de México. Zona horaria de la aplicación configurable: `APP_TIMEZONE`. **Y lo que destapó la propia publicación:** **A42** las importaciones entre módulos no llevaban versión y la v12.44.863 dejó el panel sin arrancar 18 minutos (arreglo urgente v12.44.864). |
>
> **Queda abierto — decisiones del dueño y sin verificar** (copiado de las anotaciones «Pendiente que la Fase N
> deja anotado» del acta): plantillas legales con abogado + RNBD + datos del responsable (**L-0/N-6**, bloqueado
> desde septiembre); **M19** reconectar o dejar retirado el flujo «plantilla de correo al crear evento» (retirado
> en v12.44.859, defendido con pruebas); **billete digital** con identificadores sin secreto en el QR (decisión de
> diseño); `/legal/*` sin conectar al panel; el script y contador que **Cloudflare** inyecta en producción y la
> política de contenido bloquea (configuración de su Cloudflare); **claves de kiosco** de los dos eventos reales;
> cuenta de prueba `e2e-prod@test.local` **ADMIN pendiente en producción** (baja recomendada); `guest.sessions`
> vacío en eventos con base propia (→ siguiente barrido); ~170 avisos de estilo (limpieza continua);
> **NO VERIFICADO**: Stripe real, Google real, 2FA real y la lectura del kiosco con cámara física.
>
> **Sobre la puntuación:** el **62/100** de este informe corresponde a la instantánea de agosto de 2026 y **NO se
> ha recalculado**; el estado real hoy, hallazgo por hallazgo, está en `docs/AUDITORIA-2026-12-28.md` §8.1.
>
> **Recuento de los hallazgos de este informe:** de los **47 inventariados** (24 de la tabla §12 + 9 «B» del §5 +
> 8 «L» + 6 «N»), **45 quedan cerrados con evidencia** (código, pruebas, delta 2026-10-05 o acta 2026-12-28) y
> **2 sin cierre completo**: P3-3 (parcial deliberado: los logs de arranque se conservan a propósito) y N-6
> (cláusulas de encargado/DPA, bloqueado con el abogado). Los pendientes «solo operador» que arrastran algunas
> filas (tokens de kiosco, PAT de GitHub, HTTPS/HSTS) no son código: están en la lista del ROADMAP.

> **ACTUALIZACIÓN v12.44.820 — FASE L-4b + CIERRE DE PARCIALES (2026-09-28).** Cierre del bloque
> legal pendiente y limpieza de deuda: **L-4b ✅ RESUELTO** (backups cifrados gzip+AES-256-GCM con
> `BACKUP_ENCRYPTION_KEY`; claves Twilio cifradas en `settings` con migración automática al
> arranque; fallback sin `ENCRYPTION_KEY` ahora alerta en logs + audita `ENCRYPTION_KEY_MISSING` +
> estado `encryption` en `/api/health/full`; retención POR TABLA — `consent_logs` protegido y
> auditoría a 730 días). **C-6 ✅** códigos de recuperación con HMAC-SHA256 + contador de intentos
> (máx 5) + email ligado. **C-7 ✅** erasure/export completos (campos personalizados, plus-ones en
> cascada, fotos, transacciones anonimizadas salvo fiscal). **C-4 ✅** consentimiento diferenciado
> `sensitive_data` + clasificación seed. **C-11 ✅** `reg_min_age` por evento full-stack + cláusula
> menores/Ley 679-1336 en la política. **C-8 ✅** cambio de email con re-verificación por token al
> correo nuevo. **F6 ✅** `scripts/verify-backup-restore.js` + test del ciclo backup→cifrado→
> restauración (6/6). **Bug de productividad corregido**: `updateEvent` filtraba en silencio 9
> campos (reg_policy, reg_require_agreement, pagos…). **Test inestable muerto** (arrastrado desde
> v12.44.818): fixture de admin propio en e2e, seed con `INSERT OR IGNORE` en paralelo, clone sin
> body tolerante, cascada de borrado tolerante a tablas/FK ausentes — 10/10 corridas 370/371.
> P1-5 sigue para el operador; L-0 (abogado/RNBD) y N-6 siguen bloqueados con el operador.

> **ACTUALIZACIÓN v12.44.818 — FASE L: AUDITORÍA LEGAL-COMPLIANCE (2026-09-23).** Auditoría de
> protección de datos (Ley 1581/2012) con informes completos en `docs/LEGAL/` (00 ejecutivo,
> 01 benchmark competencia, 02 marco normativo, 03 modelo de evidencias). Hallazgos
> **L-1..L-8** y su estado:
>
> | ID | Sev | Hallazgo | Estado v12.44.818 |
> |---|---|---|---|
> | L-1 | P0 | Consentimiento del registro público sin enforcement ni prueba (checkbox solo cliente; `consent_logs` vacía) | ✅ **RESUELTO**: `public-register` exige `agreement` + registra consentimiento con texto+hash de política, IP, UA (`public.routes.js`); `POST /compliance/consent` ya no es público; export CSV de consentimientos |
> | L-2 | P0 | Endpoints públicos exponen PII de invitados (`/kiosk/:id/search` con emails completos; `/guests/qr/:id/token` entrega token de check-in) | ✅ **RESUELTO (2 capas)**: emails enmascarados siempre en kiosk search; token de kiosco por evento (`events.kiosk_token` + endpoints POST/DELETE `/api/events/:id/kiosk-token`) obligatorio si configurado, modo estricto global vía `KIOSK_TOKEN_MODE=strict`; `/api/guests/by-id` reducido a campos mínimos. **Pendiente del operador**: generar tokens y/o activar modo strict en producción *(a 2026-12-30 sigue pendiente: dos eventos reales sin clave de kiosco, avisado al dueño — acta 2026-12-28, Fase 3; además el acta decidió clave por defecto a todo evento nuevo + aviso en el panel para los antiguos, cerrado en v12.44.854)* |
> | L-3 | P0 | Sin documentos legales del operador (T&C, política de datos, cookies) ni aceptación de T&C en signup | ✅ **RESUELTO (plantillas)**: `/legal/terminos`, `/legal/privacidad`, `/legal/cookies` publicadas (marcadas PLANTILLA — validar con abogado); signup exige `accepted_terms` y registra evidencia en `consent_logs` (`event_id='PLATFORM'`). **Pendiente**: completar datos del responsable + revisión de abogado + RNBD *(sigue abierto a 2026-12-30: L-0/N-6, acta 2026-12-28 §3 pieza 10)* |
> | L-4 | P1 | Datos importados sin declaración de autorización (import sin trazabilidad) | ✅ **RESUELTO**: `POST /api/import/execute` exige `attestation` y registra `GUEST_IMPORTED` con tipo, archivo, conteos, declaración textual (Ley 1581 art. 18); checkbox en ambos modales de importación; campañas de email inyectan pie "¿por qué recibes esto?" + opt-out (Ley 1335) |
> | L-5 | P1 | Códigos de recuperación de 6 dígitos fuerza-bruteables (`/api/verify-reset-code` y `/api/reset-password` sin limiter propio) | ✅ **RESUELTO**: ambos bajo `limiters.auth` (50/ventana) en `server.js` |
> | L-6 | P2 | Cambio de email sin auditoría (constante `USER_PROFILE_UPDATED` inexistente) | ✅ **RESUELTO**: usa `USER_UPDATED` con action `email_change` |
> | L-7 | P2 | Sin portabilidad self-service para usuarios de plataforma | ✅ **RESUELTO**: `GET /api/me/export` (perfil + consentimientos, JSON descargable) |
> | L-8 | P1/P2 | Cifrado en reposo parcial (backups sin cifrar, claves Twilio en claro en `settings`, fallback silencioso sin `ENCRYPTION_KEY`); datos sensibles sin checkbox diferenciado; retención única borra consentimientos; plus-ones sin declaración | 🟡 **PARCIAL**: declaración de acompañantes + evidencia ✅; cifrado de backups/settings, checkbox de salud y retención por tabla **ABIERTOS** (próxima iteración Fase L-4 del plan) — *(cerrado del todo en v12.44.820: L-4b + C-4, véase el bloque de actualización de arriba; verificación propia en el delta 2026-10-05)* |

> **ACTUALIZACIÓN v12.44.819 — PROTOCOLO DE LANZAMIENTO IA: HALLAZGOS N-1..N-5 RESUELTOS (2026-09-26).**
> Auditoría del protocolo en `INFORME-CUMPLIMIENTO-CHECKLIST-IA.md`; fixes aprobados por el operador:
> **N-1** ✅ IA declarada en la política de privacidad (§7: asistente conversacional + análisis vía
> API de Google Gemini) · **N-2** ✅ terceros nombrados (§8: Google, Stripe, Twilio, proveedores de
> email, hosting/BD) · **N-3** ✅ borrado de cuenta self-service `POST /api/me/delete-account` con
> anonimización irreversible y estado `DELETED` (botones "Exportar mis datos" / "Eliminar mi
> cuenta" en Sistema → Cuenta; ADMIN bloqueado; evidencia de consentimientos conservada) ·
> **N-4** ✅ `npm audit fix` (multer **2.4.0**, sharp **0.35.4** — `npm audit --omit=dev` = **0
> vulnerabilidades**) · **N-5** ✅ captcha anti-bots obligatorio en `public-register`
> (server-side `verifyCaptcha`; desafío visible en el formulario público; `GET /api/captcha` con
> límite por IP real 30/10min, antes 5 con clave 'unknown' compartida). **N-6** (cláusulas de
> encargado/DPA en T&C) sigue 🔴, bloqueado con L-0 (abogado). Tests: **345/345** (19 suites,
> 1 skipped; nuevo `tests/launch-hardening.test.js`).

> **ACTUALIZACIÓN v12.44.802 (2026-08-30):** el hallazgo **P1-2** (secretos con default débil conocido) quedó **RESUELTO**: se eliminaron los seeds de admin con credenciales expuestas (`admin@check.com`/`admin123` y `admin@example.com`/`changeme123`) de `schema.js`, `database.js`, `setup.js` y `.env.example`; el seeding solo procede con `ADMIN_EMAIL`+`ADMIN_PASSWORD` explícitas en el entorno; y las instalaciones nuevas crean su admin mediante un **wizard de primer arranque** (`GET/POST /api/setup`, ver `docs/user/07-administracion/12-primer-arranque.md`). Además, la política centralizada de contraseñas (`src/security/password-policy.js`) prohíbe permanentemente las contraseñas expuestas y exige 10+ caracteres con mayúscula, minúscula y número en todos los flujos que fijan contraseña, y `POST /api/signup` ya ignora el rol enviado por el cliente (siempre `PRODUCTOR`). Tests: **279/279** (16 suites).

---

## 1. Resumen Ejecutivo

Check Pro es un sistema de gestión de eventos e invitados (Node.js + Express + SQLite + frontend vanilla JS) con **~55.000 LOC propias, 458 endpoints API en ~40 routers y una documentación excepcionalmente completa** (roadmap, guías de usuario por módulo, arquitectura). El producto es real y funcional en instalaciones existentes: login JWT, CRUD de eventos/invitados, check-in QR, encuestas, ruleta, pagos, mailing y más están implementados y operan.

Sin embargo, la auditoría runtime destapa **3 problemas P0 que rompen la experiencia de primera instalación y exponen el servidor**:

1. **Instalación fresca rota**: `src/utils/schema.js:1481` usa `uuidv4()` sin importarlo → `ReferenceError` al crear el admin inicial → el servidor no arranca en BD nueva.
2. **`DATA_PATH=/home/data_check`** en `.env.example` requiere permisos root y su fallo se resuelve con `process.exit(1)` silencioso que además **mata la suite de Jest completa**.
3. **Exposición del directorio raíz del proyecto por HTTP** (`server.js:274` sirve `express.static(__dirname)`): `/package.json`, `/server.js`, `/database.js`, `/docker-compose.yml` descargables públicamente (verificado con curl). Solo los dotfiles escapan.

**SCORE GLOBAL: 62/100** — Producto maduro y ambicioso cuya deuda técnica se concentra en bootstrap/deploy, higiene estática y superficie de exposición, no en falta de funcionalidad.

---

## 2. Inventario Técnico (Dimensión 1)

| Componente | Tecnología | Versión | Estado |
|---|---|---|---|
| Runtime | Node.js 22 | LTS | ✅ |
| Backend | Express | 4.22.1 (latest: 5.2) | ⚠️ major atrás |
| BD | better-sqlite3 + WAL | 12.8 (latest 13) | ✅ |
| Frontend | Vanilla JS ES modules, HTML, CSS modular | — | ✅ |
| Tiempo real | Socket.io | 4.7.5 | ✅ |
| Auth | jsonwebtoken HS256 + bcryptjs + blacklist jti | jwt 9 / bcryptjs 2.4 (latest 3) | ✅/⚠️ |
| Pagos/SMS/Email | Stripe 22, Twilio 6, Nodemailer 8, IMAPFlow | — | ✅ |
| IA/Extras | googleapis 140 (-36 majors), redis 6, sharp 0.33, zod 3 | — | ⚠️ |
| Tests | Jest 30 + Supertest + Playwright (no CI config visible) | — | ✅ |
| Deploy | Docker + docker-compose + Portainer webhook auto-deploy | — | ✅ |

**No es monorepo**: app única con SDK interno (`sdk/`) y docs OpenAPI parcial (`src/docs/api/*.yaml`). Sin TypeScript (solo `sdk/index.d.ts`, que pasa `tsc --strict --noEmit` sin errores). Build: **no existe paso de build** (vanilla JS servido directo) — documentado como N/A.

Dependencias totales: 948 paquetes instalados vía `npm ci` ✓ (11s).

## 3. Estado Real de Avance vs Documentación (Dimensión 2)

- `docs/ROADMAP.md` declara "Fases 0-4, S, backlog, Ciclos 2-11 completados al 100%". **En líneas generales es creíble**: los módulos existen, hay 458 endpoints reales montados, 235 tests ejecutables pasan, y las guías de usuario (`docs/user/01..09`) cubren eventos, invitados, ruleta, mailing, pagos, webhooks, administración.
- **"Caja vacía" detectada (menor)**:
  - `tests/visual.test.js`: el último commit dice "visual tests 7/7", pero el archivo es un script Playwright standalone **sin ningún test Jest** → la suite falla al correrla ("must contain at least one test").
  - Integraciones pesadas (Stripe/Twilio/Redis/chatbot) tienen rutas montadas pero no fue posible verificar credenciales/e2e; probablemente dependientes de entorno.
  - Drift documental: ROADMAP menciona BD maestra `check_app.db`; el código actual usa `data/system/database.db` (+ DBs por evento vía `database-manager.js`). README aún referencia estructura antigua (script.js/style.css en raíz).
- **Completitud real estimada: ~80–85%** del roadmap prometido (core 95%+; integraciones externas y bootstrap fresco por debajo).

## 4. Calidad de Código (Dimensión 3)

Evidencia ESLint (`npx eslint .`): **3.773 problemas (1.031 errores, 2.742 warnings)**.

| Regla | Count | Comentario |
|---|---|---|
| no-var | 1.719 | estilo legacy masivo |
| no-undef | 985 | mayoría `document` en archivos frontend (config env de ESLint incorrecta para código browser) |
| no-unused-vars | 727 | dead code significativo |
| prefer-const | 147 | |
| require-await | 90 | async innecesario |
| no-await-in-loop | 46 | posibles N+1 |

Otros indicadores:
- **`public/js/app.js`: 19.005 líneas** — monolito frontend que contradice la modularización anunciada (`public/js/modules/*` coexiste sin migración completa).
- 85 `console.log` residuales en backend pese a tener logger estructurado (`src/utils/logger.js`).
- Artefactos de generación IA con **caracteres chinos en código/comentarios**: `server.js:48` (`始于`), `server.js:453` (`接受ir`), `jwt.js:41` (`检查`) — señal de revisión humana insuficiente.
- `routes/index.js:13` usa `logger` antes de definirlo (solo falla si sharp no está instalado — latent bug).
- `database.js` 1.496 líneas + `schema.js` 1.931: refactor reciente dejó imports rotos (ver P0-1).
- TODO/FIXME: solo 8 — baja deuda declarada, buena señal.

## 5. Bugs Concretos (Dimensión 4)

| ID | Severidad | Archivo:línea | Descripción |
|---|---|---|---|
| B-1 | **P0** | `src/utils/schema.js:1481` | `uuidv4 is not defined` (import faltante tras refactor). En BD vacía, `initSchema()` lanza ReferenceError → `require('./database')` falla → **el servidor no puede bootstrapear instalación nueva** (reproducido en tests). **→ ✅ Resuelto (es el P0-1): F0 v12.44.784; re-verificado en `AUDIT_DELTA_2026-10-05.md`.** |
| B-2 | **P0** | `server.js:274` | `express.static(path.join(__dirname,'/'))` expone código fuente y artefactos por HTTP (ver §6). **→ ✅ Resuelto (es el P0-2): F0 v12.44.784; el delta 2026-10-05 confirma que ya no existe `express.static(__dirname)`.** |
| B-3 | **P1** | `.env.example:22` + `database.js:11-39` | `DATA_PATH=/home/data_check` inaccesible sin root; `mkdirSync` falla silenciosamente (catch traga error), write-test falla → `process.exit(1)`. Instalación según README (`npm start`) muere sin remedio para usuario no-root. **→ ✅ Resuelto (es el P1-1): F0 v12.44.784.** |
| B-4 | **P1** | `package.json:11` (`test`) | La suite estándar **se autodestruye**: `tests/backend.test.js` requiere `database.js` → `process.exit(1)` mata el runner de Jest completo (reproducido: log con 23 líneas). Además backend.test.js nunca termina sin `--forceExit` (open handles: schedulers/socket); solo `test:e2e` lo tiene. **→ ✅ Resuelto (es el P0-3/P1-3): F0 v12.44.784; y desde v12.44.859 la suite es autosuficiente (A33 del acta 2026-12-28: no toca `data/`).** |
| B-5 | **P2** | `tests/visual.test.js` (todo) | Script Playwright sin tests Jest → suite siempre roja en `npm test`. **→ ✅ Resuelto (es el P2-2): v12.44.804.** |
| B-6 | **P2** | `src/middleware/auth.js:51-53` | Acepta JWT por query param (`?token=`) → filtración de tokens en logs/proxies/referrer. **→ ✅ Resuelto (es el P2-1): v12.44.805.** |
| B-7 | **P2** | `src/routes/index.js:8-15` | `logger.warn` usado antes de definir `logger` (línea 112, scope función): si `sharp` faltara, el catch lanzaría ReferenceError. **→ ✅ Resuelto (es el P2-4): v12.44.805.** |
| B-8 | **P3** | `server.js:82` | Socket.io arranca con CORS `origin:'*'`; se corrige a posteriori en línea 439 — ventana de riesgo y fragilidad. **→ ✅ Resuelto (es el P3-5): v12.44.804.** |
| B-9 | **P3** | `docs/ROADMAP.md`, `README.md:297-310` | Docs referencian `check_app.db`, `script.js`, `style.css` inexistentes hoy (drift). **→ ✅ Resuelto (es el P3-4): v12.44.804; hubo una nueva deriva documental (acta 2026-12-28, B1 — este informe y ACTION_PLAN sin tocar desde 2026-09-28), atendida en la Fase 6 (v12.44.863).** |

Revisión manual de rutas críticas: queries parametrizadas (prepared statements) en guests/public/events ✓; authZ verificada runtime (401 sin token, datos correctos con token) ✓; bcrypt + status APPROVED en login ✓; CSRF global + raw body para Stripe/GitHub webhooks ✓. Async races: SQLite síncrono evita la mayoría; los 46 `await-in-loop` son candidatos a transacción/lote.

## 6. Seguridad (Dimensión 5)

### npm audit
- **Producción: 23 vulnerabilidades (12 high, 10 moderate, 1 low)** — destacan CVEs heredadas de libvips vía sharp (CVE-2026-33327/33328/35590/35591).
- Total con dev: 26 (14 high).

### gitleaks (`~/.local/bin/gitleaks detect`, 1.943 commits escaneados)
5 hallazgos, todos de baja severidad real: placeholders en `.env.example` (`genera_una_clave_unica` ×2), `sk_test_placeholder` en `payments.routes.js:9`, claves VAPID de ejemplo en `setup.js:20,37`. **Sin secretos reales filtrados en historial** ✓.

### Revisión manual
- 🔴 **P0 — Exposición de raíz del proyecto** (`server.js:274`): verificado con curl contra servidor vivo:
  ```
  200 /package.json   200 /database.js   200 /server.js   200 /docker-compose.yml
  404 /.env           404 /data/system/database.db (solo porque DATA_PATH apunta fuera)
  ```
  En un despliegue sin `DATA_PATH` externo, **la base de datos SQLite completa quedaría descargable** en `/data/system/database.db`.
- 🟠 **P1 — Secretos con default débil conocido** → ✅ **RESUELTO en v12.44.802**: `ADMIN_PASSWORD=changeme123` retirado de `.env.example` (el admin ya no se siembra por defecto: wizard de primer arranque); `JWT_SECRET=genera_una_clave_unica` placeholder sigue presente pero `scripts/bootstrap-env.js` lo rota automáticamente en el arranque/postinstall.
- 🟠 CSP con `'unsafe-inline'` + 4 CDNs (`server.js:134-136`) y `frameSrc:*`: debilita la defensa XSS del frontend (que renderiza HTML dinámico).
- ✅ Fortalezas: helmet completo, rate limiting granular (~25 buckets), CSRF middleware, bcrypt, blacklist JWT con jti + limpieza programada, audit logging, path-traversal guard en /uploads, multer con límites y mime-whitelist, Swagger desactivado en producción.

## 7. Eficiencia (Dimensión 6)

✅ Positivo: paginación real en guests (`guests.routes.js:119-155` LIMIT/OFFSET), índices compuestos documentados y creados (`schema.js`, `scripts/create_indexes.js`), cache settings con TTL (database.js:64-77), NodeCache global + Redis opcional, compresión gzip, WAL + busy_timeout + cache_size pragmas.
⚠️ Mejorable: 46 `await-in-loop` (N+1 potenciales, p.ej. loops de inserción en import/email); `SELECT * FROM guests` sin paginación en badges/report/export (aceptable para PDFs pero riesgoso en eventos grandes); sync worker de Google Sheets sin backoff visible.

## 8. Actualización Tecnológica (Dimensión 7)

`npm outdated` (resumen): express 4→**5**, multer 1.4.5-lts→**2** (línea legacy EOL-prone), helmet 7→8, better-sqlite3 12→13, bcryptjs 2→3, nodemailer 8→9, dotenv 16→17, pdf-parse 1→2, googleapis 140→**176**, express-rate-limit 7→8, lint-staged 15→17. Dev deps al día (Jest 30.x, ESLint 10.x, Playwright 1.62). Migraciones recomendadas: multer→2 (seguridad activa), express→5 (planificado), sharp 0.35 (cierra los 4 CVE libvips).

## 9. Diseño & Arquitectura / UX (Dimensión 8)

- Arquitectura backend **profesional**: capas claras (routes/middleware/security/utils/engine), DB maestra + DB por evento con aislamiento, plugins engine, webhooks, backups automáticos cada 6h, graceful shutdown, migrations runner.
- Frontend: rediseño "Minimalista Premium" reciente (commit f45b6d9), CSS modular en `public/css/modules/`, dark mode, i18n (es/en), PWA con service worker versionado, páginas kiosko/portal/ruleta/survey. Pero convive con el monolito `app.js` de 19k líneas (arquitectura a medio migrar).
- UX: no evaluada visualmente en esta auditoría (el script de screenshots requiere server + Playwright browsers; documentado como limitación). Por estructura (guías de usuario por módulo, flujos QR públicos, kiosko) el diseño de producto es sólido. **Veredicto: profesional en backend, básico-profesional en frontend, con inconsistencia por la migración modular inconclusa.**

## 10. Runtime REAL (Dimensión 9)

| Paso | Comando | Resultado |
|---|---|---|
| Install | `npm ci` | ✅ 948 paquetes, 11s |
| Test (estándar) | `npm test` | ❌ **CRASHEA**: database.js:39 `process.exit(1)` mata Jest tras 1 suite (log: 23 líneas, exit=1) |
| Test (suites individuales, `DATA_PATH=/tmp/opencode/data_check`) | `npx jest <suite>` | ✅ **235/235 tests pasan** en 10 suites (backend 91, security 27, ai/validation 16, form 17, helpers 17, helpers.security 17, middleware 15, dropdown 12, ai/dlp 10, ai/audit 7, ai/hardening 6) |
| Suites rotas | api.test.js, visual.test.js | ❌ api: ReferenceError uuidv4; visual: 0 tests |
| tsc | `tsc --noEmit sdk/index.d.ts` | ✅ sin errores |
| eslint | `npx eslint .` | ❌ 1.031 errores / 2.742 warnings |
| Build | N/A (sin build step) | — |
| Arranque | `DATA_PATH=/tmp/opencode/data_check PORT=3777 node server.js` | ✅ arriba en ~5s (tras sembrar admin manualmente, porque el seed automático falla por B-1) |
| Login | POST `/api/login` admin@check.com/admin123 | ✅ token JWT válido emitido *(nota v12.44.802: esas credenciales fueron retiradas; hoy el primer admin lo crea el wizard o env explícita)* |
| API autenticada | GET `/api/events` con/sin Bearer | ✅ 200 con token / ✅ 401 sin token |
| Exposición estática | GET `/package.json`, `/server.js`, etc. | ❌ 200 en todos (P0) |

**Nota metodológica:** `npm test` reportado tal cual (crash). Para cuantificar, las suites se ejecutaron individualmente con `DATA_PATH` temporal corregido — ninguna prueba ejecutada falló.

---

## 11. Score Global Desglosado

| Dimensión | Peso | Score | Justificación breve |
|---|---:|---:|---|
| Avance real | 20% | **78** | Core funcional y extenso; bootstrap fresco roto, visual tests fantasma, drift docs |
| Calidad de código | 15% | **55** | 1.031 errores lint, monolito 19k LOC, dead code, artefactos IA |
| Bugs | 15% | **50** | 2×P0 funcionales/exposición + suite de tests autodestructiva |
| Seguridad | 20% | **52** | Exposición raíz confirmada, secrets default débiles, 23 vulns prod; compensa con stack defensivo amplio |
| Eficiencia | 10% | **70** | Caching/index/paginación presentes; N+1 puntuales |
| Stack actual | 5% | **55** | 14 majors atrás en clave; multer 1.x legacy; CVEs sharp |
| Diseño/Arquitectura | 15% | **72** | Backend profesional; frontend a medio migrar; UX no verificada visualmente |
| **GLOBAL** | 100% | **62/100** | Producto maduro con riesgos concentrados en deploy/exposición |

## 12. Tabla Consolidada de Hallazgos

| ID | Sev | Hallazgo | Ubicación |
|---|---|---|---|
| P0-1 | P0 | Bootstrap instalación fresca roto (`uuidv4` sin import) | ✅ **RESUELTO F0 v12.44.784** (instalación fresca verificada E2E; adicional: `bcrypt` sin import corregido también) |
| P0-2 | P0 | Raíz del proyecto servida por HTTP (código fuente; riesgo de descargar BD) | ✅ **RESUELTO F0 v12.44.784** (whitelist de estáticos; 404 verificado) |
| P0-3 | P0 | `npm test` se autodestruye vía `process.exit(1)` en require de BD | ✅ **RESUELTO F0 v12.44.784** (suite estable: 330/331 hoy) |
| P1-1 | P1 | `DATA_PATH=/home/data_check` imposible sin root; fallo silencioso→exit | ✅ **RESUELTO F0 v12.44.784** (migraciones + bootstrap idempotente) |
| P1-2 | P1 | JWT_SECRET/ADMIN_PASSWORD con defaults débiles shipeados | ✅ **RESUELTO v12.44.802**: seeds eliminados + wizard de primer arranque + política de contraseñas (`src/security/password-policy.js`); `.env.example` sin ADMIN_* por defecto |
| P1-3 | P1 | backend.test.js cuelga Jest (open handles sin --forceExit) | ✅ **RESUELTO F0** (config de test actual; suite completa corre sin colgar: 330/331) |
| P2-1 | P2 | Token JWT aceptado por query string | ✅ **RESUELTO v12.44.805**: fallback `req.query.token` retirado de `src/middleware/auth.js` (el frontend ya usaba header desde v12.44.804; verificado que ningún consumidor usa `?token=`) — los JWT ya no aparecen en logs de acceso |
| P2-2 | P2 | Suite visual.test.js sin tests (falsa señal de cobertura) | ✅ **RESUELTO v12.44.804**: 20 tests estáticos (guardián CSP + refs locales) + modo live Playwright opcional (VISUAL_BASE_URL) |
| P2-3 | P2 | CSP con unsafe-inline + frameSrc * | 🟡 **PARCIAL AVANZADO**: scriptSrc sin 'unsafe-inline' desde v12.44.804 (scripts externalizados a /js/pages/) · **styleSrc sin 'unsafe-inline' desde v12.44.810** (11 bloques `<style>` inline externalizados a /css/pages/*.css con orden de cascada preservado; SweetAlert2 con CSS externo por link — su `<style>` inyectado quedaba bloqueado y se detectó/corrigió en verificación; impresión de gafetes por CSS externo + @page CSSOM; guardián anti-regresión en tests/visual.test.js que prohíbe `<script>` y `<style>` inline). ✅ **RESUELTO TOTAL v12.44.811**: además de los elementos (v12.44.804/810), los ~835 handlers on*= y ~950 atributos style= (estáticos de app-shell/páginas + generados en strings de app.js/pages) se convirtieron a **data-act** (dispatcher por delegación con allowlist y tokens, sin eval) y **data-style** (aplicación por CSSOM con MutationObserver); CSP sin unsafe-inline en NINGUNA directiva (script-src-attr=none). Guardián anti-regresión en visual.test.js. E2E verificado: login, sidebar, apertura de evento, tabs, ruleta, registro real, portal, kiosk |
| P2-4 | P2 | `logger` usado antes de definirse en catch de import sharp | ✅ **VERIFICADO RESUELTO v12.44.805**: `src/routes/index.js` define `logger` (línea 7) antes de cualquier uso; el hallazgo original ya no es reproducible |
| P3-1 | P3 | 23 vulnerabilidades en deps de producción (sharp/libvips high) | ✅ **RESUELTO v12.44.808**: override uuid ^11.1.1 (exceljs/gaxios/googleapis-common) — npm audit: **0 vulnerabilidades**. *Nota 2026-12-30: las advisories publicadas después devolvieron avisos (delta 2026-10-05: 7; acta 2026-12-28: 38, su hallazgo C4) → **0 avisos de producción desde v12.44.858** (Fase 3 del acta, validado en producción; con herramientas de desarrollo quedan 22, fuera de la imagen)* |
| P3-2 | P3 | Caracteres chinos residuales en código (artefactos IA) | ✅ **VERIFICADO RESUELTO v12.44.811**: escaneo U+4E00–U+9FFF en server.js y jwt.js sin ocurrencias (limpiados en F6) |
| P3-3 | P3 | 85 console.log residuales en backend | 🟡 **PARCIAL v12.44.804**: runtime logs de socket/index.js → logger; los de boot/migraciones/seed (database.js, plugin-engine) se conservan deliberadamente: corren antes de inicializar logger y dan visibilidad en docker logs |
| P3-4 | P3 | Drift documental (check_app.db, script.css, estructura vieja) | ✅ **RESUELTO v12.44.804**: README y ARQUITECTURA_SISTEMA actualizados a la estructura real. *Nota 2026-12-30: nueva deriva detectada en el acta 2026-12-28 (B1: este informe y ACTION_PLAN sin tocar desde 2026-09-28) — atendida en la Fase 6 (v12.44.863)* |
| P3-5 | P3 | Socket.io CORS `'*'` inicial antes de corrección async | ✅ **RESUELTO v12.44.804**: política `corsOriginCheck` compartida Express/Socket.io evaluada en caliente; sin `'*'` ni mutación de engine.opts |
| P1-4 | P1 | Token GitHub (PAT) pegado literalmente en portainer-stack.yml | ✅ **RESUELTO v12.44.804**: `portainer-stack-v2.yml` usa variable de entorno GITHUB_PAT de Portainer (falla con mensaje claro si falta). **Pendiente del operador: rotar el PAT anterior** *(a 2026-12-30 sigue pendiente según el ROADMAP; las plantillas de stack antiguas se retiraron en v12.44.858 — queda una sola `docker-compose.yml`, Fase 3 del acta)* |
| P2-5 | P2 | registro.html con llave de cierre sobrante desde v12.44.712: TODO el script inline dejaba de parsear → formulario público de registro muerto en producción (loading infinito) | ✅ **RESUELTO v12.44.804**: llave retirada + script externalizado a /js/pages/registro.js (verificado con babel) |
| P3-6 | P3 | Bugs de runtime en páginas públicas: `escJs` usada sin definirse en portal (álbum roto con captions), `toast` llamada sin definirse en wheel (~15 sitios, ReferenceError cortaba guardado), Leaflet cargado de unpkg.com bloqueado por CSP en landing (mapa muerto) | ✅ **RESUELTOS v12.44.804**: escJs definida, toast() implementada con el markup existente, Leaflet movido a cdn.jsdelivr.net (dominio permitido) |
| P3-7 | P3 | **Hallazgos de código muerto con posible impacto de producto** (detectados en tramo 3 ESLint v12.44.806): permisos `isSelf/canEdit/canRemoveGroup/canRemoveEvent` calculados pero nunca usados en la render de usuarios · chips de eventos/staff construidos y nunca renderizados en la vista de clientes (`app.js:1722/1729`) · `usableH` calculado e ignorado en el generador de auditorios de seat-layouts · filtros `userEvents/userGroupIds` muertos en vista de grupos | ✅ **RESUELTOS v12.44.807** (decisión del operador: aplicar lo recomendado): chips y filtros muertos eliminados (el render real usa la versión inline con iconos; el filtrado real usa `userGroupId`) · permisos de la tabla de usuarios verificados server-side (PUT/DELETE = ADMIN/PRODUCTOR, role/group = ADMIN) — no hay agujero de seguridad, las variables muertas se retiraron · **seat-layouts ahora valida que las filas quepan en el largo útil de la sala** y responde 400 con mensaje claro ("Las filas no caben en la sala…") en lugar de dibujar el plano desbordado |
| P3-8 | P3 | **6 métodos duplicados en el objeto App** (fetchAPI, deleteEvent, deleteSurveyQuestion, switchEventTab, _confirmAction, loadMailingData): la segunda definición sombreaba silenciosamente a la primera — la primera nunca se ejecutaba. Verificado que en todos los casos la definición tardía (la viva) es la evolucionada | ✅ **RESUELTOS v12.44.808**: eliminadas las 6 definiciones tempranas sombreadas (comportamiento preservado por definición); el guard de Swal del _confirmAction temprano se fusionó en la tardía |
| P2-6 | P2 | **Búsqueda por voz rota para el usuario**: al dictar en el Dashboard de asistentes la tabla no filtraba (faltaban `filterAttendance`/`filterConfigStaff` en `onend`) y durante la escucha se mostraba el icono `mic_off` (micro tachado) — el usuario lo percibía como micro muteado y "que no reconoce" | ✅ **RESUELTO v12.44.816**: llamadas añadidas + icono `graphic_eq` rojo mientras escucha + `interimResults` para feedback en vivo. Verificado E2E en navegador (dictado simulado: tabla 104→1). Detalle en `docs/AUDITORIA_INTERACCIONES_2026-09-07.md` |
| P3-9 | P3 | **Las 6 barras de búsqueda del shell sin estilos**: el input llevaba `.search-input` (diseñada para contenedor) sin la clase base `.input` → input nativo ~170px sin tema; `.search-box-container`/`.search-icon`/`.search-icon-btn`/`.search-clear-btn` no existían en CSS (iconos sueltos bajo el input) | ✅ **RESUELTO v12.44.816**: bloque nuevo "SEARCH BOX" en `forms.css` (reglas añadidas al lado de las legacy): 560px, tema completo, iconos posicionados, focus visible, móvil 44px/16px. Verificado en pantalla |
| P3-10 | P3 | Atributos `data-act`/`data-call` duplicados en 5 inputs de búsqueda (`app-shell.html`): el navegador conserva el primero — funciona de facto pero el segundo par es muerto y `filterX` recibe argumento basura | ✅ **RESUELTO v12.44.817** (H-1: los 10 atributos duplicados eliminados y llamadas unificadas con el separador del dispatcher; verificado E2E con dropdown de sugerencias. Esta fila quedó marcada abierta por error de consolidación — corregido en v12.44.820) |
| P1-5 | P1 | `.env` de producción con credenciales semilla históricas (`ADMIN_EMAIL`/`ADMIN_PASSWORD` = admin@example.com/changeme123) — el login responde 200 con ellas; el ACTION_PLAN 0.5 eliminó los seeds pero el `.env` real nunca se rotó | 🔴 **ABIERTO — solo operador**: rotar contraseña del admin y usar secretos fuertes en `.env` (coincide con pendiente del operador en ROADMAP). Detectado en auditoría v12.44.816 (H-2). **✅ RESUELTO — verificado en el delta 2026-10-05**: el login con las semillas viejas responde 401 en producción (evidencia del operador documentada en `docs/STATUS_HISTORY.md`, commit `40daec2`). Queda como pendiente del operador la cuenta de prueba `e2e-prod@test.local` ADMIN en producción (acta 2026-12-28, Fases 3-4) |

*Limitaciones de auditoría: UX visual no evaluada en navegador; integraciones externas (Stripe/Twilio/Google) probadas solo hasta nivel de ruta; e2e/load excluidos según configuración del propio proyecto.*
