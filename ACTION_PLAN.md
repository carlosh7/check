# ACTION_PLAN.md — Plan Maestro por Fases · Check Pro v12.44.783

**Estrategia acordada:** consolidar → reparar integración → conectar lo oculto → rediseñar UI/UX → diferenciarse → ecosistema → calidad continua.
Se ejecuta **fase por fase**, una a la vez, con confirmación del usuario antes de cada fase.

> **Nota fechada (2026-12-30, v12.44.863):** la versión del título y el «score 62/100» de las fuentes son la
> instantánea de cuando se escribió este plan (agosto-septiembre de 2026), no el estado actual. El estado vivo
> del proyecto está en `docs/ROADMAP.md` y en el apartado «Estado al cierre» de más abajo.

**Fuentes:** `AUDIT_REPORT.md` (score 62/100) + análisis de conectividad FE↔BE (458 endpoints backend vs ~150 usados) + benchmark competitivo 2026 (zkipster, RSVPify, Whova, Diobox, Cvent, Attendize, pretix, alf.io, FOSSASIA).

**Reglas inviolables durante toda la ejecución:**
- Nada sustitutivo: todo incremental (regla #1 del proyecto).
- Version bump Z + tag por fase completada.
- Actualizar este archivo al cerrar cada ítem.

---

## Estado al cierre de la auditoría integral (v12.44.863, 2026-12-30)

**Qué significa este documento hoy.** Sigue siendo el **plan maestro de producto** (Fases 0-6 + Fase L): su
«Registro de Ejecución» (abajo) muestra que F0-F5 y la Fase L se ejecutaron, y este archivo conserva vigencia
como hoja de ruta para lo que quedó diferido. **La auditoría integral fue otra cosa**: un barrido de defectos de
todo el proyecto (acta: `docs/AUDITORIA-2026-12-28.md`, base v12.44.853) con su propio plan de 7 fases, que se
ejecutó aparte entre el 28 y el 30 de diciembre (v12.44.854 → v12.44.862, más la v12.44.863 y la v12.44.864 con la
documentación y los hallazgos A39–A42 sobre las fechas de los eventos y la caché de los módulos), con validación en vivo
en producción fase a fase (suite completa en serie, pruebas nuevas que fallan sin el arreglo, guiones de API y
navegador contra producción, y limpieza verificada). Esa auditoría además re-ensayó varios arreglos de este plan
y reparó lo que el tiempo había vuelto a romper (se indica en la tabla). Estado por hallazgo: acta §8.1 ·
actas fechadas: `docs/STATUS_HISTORY.md` · evidencia: `docs/auditoria-2026-12-28/evidencia-fase0..5/`.

### Ítem del plan → estado a v12.44.863 → evidencia

Leyenda: ✅ hecho · 🟡 parcial · 🔴 pendiente o diferido. «Acta» = `docs/AUDITORIA-2026-12-28.md`; «delta» = `AUDIT_DELTA_2026-10-05.md`.

| Ítem | Estado a v12.44.863 | Evidencia |
|---|---|---|
| **F0 · 0.1** Seed admin roto | ✅ Hecho (v12.44.784) | delta §2; la auditoría integral lo re-ensayó con bases viejas y creadas de cero (A16 v12.44.854, A23 v12.44.858) |
| **F0 · 0.2** Exposición de raíz por HTTP | ✅ Hecho (v12.44.784) | delta §2 (solo whitelists; sin `express.static(__dirname)`); el acta ya no lo lista |
| **F0 · 0.3** `npm test` autodestructivo | ✅ Hecho (v12.44.784) | delta §3; y desde v12.44.859 la suite es **autosuficiente** (A33: `tests/setup-env.js`, no toca `data/`); 1.261 pruebas ✓ en v12.44.864 |
| **F0 · 0.4** DATA_PATH imposible | ✅ Hecho (v12.44.784) | delta §2 |
| **F0 · 0.5** Secretos débiles shipeados | ✅ Hecho (v12.44.802) | delta §2 (sin seeds; wizard de primer arranque; `password-policy.js`) |
| **F0 · 0.6** CI mínima | 🟡 Hecho entonces, congelado hoy | `.github/workflows/ci.yml` (F0); desde el 2026-11-02 está **prohibido compilar en GitHub por orden del dueño** (acta §3, pieza 10); el guardarraíl real hoy son las compuertas de `scripts/qa/deploy.sh` |
| **F1 · 1.1-1.5, 1.7** Llamadas FE rotas (encuestas, INBOX, registro público, SMTP/IMAP, sin token, catch vacíos) | ✅ Hecho | Registro de Ejecución F1 (abajo) |
| **F1 · 1.6** Contrato de errores de `fetchAPI` | ✅ Hecho | Registro F1 («ahora lanza», +timeout 30 s) |
| **F1 · 1.8** Sockets huérfanos | ✅ Hecho + re-reforzado | Registro F1 (`poll_updated`/`import_progress`); la auditoría integral cerró lo que faltaba: acceso por evento (A6, v12.44.854) y los avisos en vivo del cuestionario, muertos desde su nacimiento (A35, v12.44.860) |
| **F1 · 1.9** `ApiService.js` muerto | ✅ Resuelto (vive realineado) | Hoy es un servicio usado por el panel: `public/js/modules/services/ApiService.js`, importado en `app.js:32` |
| **F2 · 2.1** Recovery + 2FA | ✅ Hecho | Registro F2; endurecido en v12.44.857 (M10: mensajes uniformes, bloqueo por cuenta, 2FA de un solo uso) |
| **F2 · 2.2** Coupons + Transactions | ✅ Hecho | Registro F2; permisos por dueño en pagos (v12.44.857, `hardening-payments`) |
| **F2 · 2.3** Intelligence | ✅ Hecho | Registro F2 |
| **F2 · 2.4** Networking/matchmaking | 🟡 Parcial | Rutas vivas (`networking.routes.js`); conexiones desde el portal por QR (v12.44.861: `networking-qr` 9/9, `hardening-networking-bd` 6/6); **sin vista de matchmaking en el panel** (app.js apenas lo referencia) |
| **F2 · 2.5** Certificates | ✅ Hecho | Registro F2 |
| **F2 · 2.6** Speakers + Proposals + Budget | ✅ Hecho | Pestañas con CRUD en el panel (`app.js`: `switchEventTab` → `loadBudget`/`loadSpeakers`/`loadProposals`); no constaba en el registro de F2 |
| **F2 · 2.7** Users invite/approve | ✅ Hecho | `users.routes.js:208` `POST /invite` (ADMIN); aprobar individual: A4/A21 (v12.44.856, franja visible en Sistema → Equipo) |
| **F2 · 2.8** Push avanzado | ✅ Hecho | Registro F2 |
| **F3 · 3A** Design system | ✅ Hecho (alcance del registro) | Registro F3 |
| **F3 · 3B** Shell & navegación | 🟡 Parcial | skip-to-content y `App.uiState()` (F3); **buscador global ⌘K, breadcrumbs y onboarding checklist sin evidencia** |
| **F3 · 3C** Rediseño módulo a módulo | 🟡 Parcial | Sin guía visual ni capturas antes/después; hubo auditorías UI (v12.44.809/813/814, `STATUS_HISTORY`) y el saneo frontal de la auditoría integral (v12.44.861: un clic = una ejecución, M7) |
| **F4 · 4.1** Wallet Passes Apple/Google | 🔴 Pendiente (diferido) | «Diferidos honestos» #1: requiere certificados Apple Developer / issuer de Google Wallet (STATUS_HISTORY 2026-09-06); sin rastro de passkit/wallet en `src/` |
| **F4 · 4.2** Plus-ones | ✅ Hecho | Registro F4; consentimiento de acompañantes (v12.44.818, L-1A.2); erasure en cascada (v12.44.820, C-7); el clon hereda el cupo (v12.44.856) |
| **F4 · 4.3** Campos personalizados + lógica condicional | ✅ Hecho | Registro F4 |
| **F4 · 4.4** Restricciones alimentarias / menús | ✅ Hecho | Campo en el registro con interruptor (`registro.js`, `reg_show_dietary`) y distribución en analíticas (`app.js`, `dietaryDistribution`); consentimiento diferenciado `sensitive_data` (v12.44.820, C-4) |
| **F4 · 4.5** Sponsors + lead retrieval + ROI | ✅ Hecho | Registro F4 |
| **F4 · 4.6** Multi-divisa + impuestos | 🟡 Parcial | `currency` por evento y heredada por el clon (`events.routes.js`); **impuestos en checkout sin evidencia** |
| **F5 · 5.1** API keys + Zapier/Make | 🟡 Parcial | UI de API keys (F5, consumo E2E verificado; `apikeys.routes.js`); **conector Zapier/Make sin evidencia** |
| **F5 · 5.2** CRM bidireccional | ✅ Hecho | Registro F5 (HubSpot/Salesforce/Zoho; `crm.routes.js`) |
| **F5 · 5.3** Híbrido/virtual | 🟡 Parcial | `stream_url` por sesión (F5), reparado para bases nuevas (A23, v12.44.858); streaming embebido/Zoom sin evidencia |
| **F5 · 5.4** Portal asistente v2 | 🔴 Pendiente (diferido) | «Diferidos honestos» #2; el portal actual (BL-28) sigue operativo con gamificación (`portal.js`: encuestas, leaderboard, insignias) |
| **F6** Campaña ESLint | 🟡 Parcial | 0 errores desde v12.44.804 (registro de ejecución: 8→0); avisos 2.742 (agosto) → ~170 hoy (acta, B5) — limpieza continua |
| **F6** Modularizar `app.js` | 🔴 Pendiente | Hoy **22.638 líneas** (creció desde las 19.005 de esta auditoría) |
| **F6** Modernización sintáctica | 🟡 Parcial | Tramos 1-4 (v12.44.804-808) |
| **F6** Artefactos IA + console.log | ✅ / 🟡 | Caracteres chinos 0 (v12.44.811; delta §2); console.log parcial deliberado (logs de arranque, delta §2) |
| **F6** N+1 audit | 🔴 Pendiente | 86 `await-in-loop` en v12.44.853 (acta, B5) |
| **F6** Deps: Express 5 / multer 2 / sharp 0.35 | ✅ Hecho | Express 5 + helmet 8 (v12.44.792); multer 2.4.0 + sharp 0.35.4 (v12.44.819); **0 avisos de producción** (v12.44.858, Fase 3 del acta) |
| **F6** Tests (visual.test.js, cobertura contractual) | ✅ / 🟡 | visual.test.js real (v12.44.804; delta); suite 1.261 ✓ (v12.44.864); simuladores de pagos/Google (v12.44.857) — **Stripe, Google y 2FA reales NO verificados** (acta) |
| **F6** Backups verificados | ✅ Hecho | v12.44.820 (script + test de restauración) y **verificación periódica automática** (v12.44.862, Fase 5 del acta) |
| **Fase L** Legal & Compliance | ✅ Ejecutada (v12.44.818-820) con 🔴 del operador | Tabla Fase L (abajo); abiertos: L-0/N-6 (abogado + RNBD + datos del responsable) y `/legal/*` sin conectar al panel (acta, Fase 4) |

### Lo que el dueño tiene que decidir

Lista corta y exacta, recogida de las anotaciones del acta (`docs/AUDITORIA-2026-12-28.md`, «Pendiente que la
Fase N deja anotado» y §8.0):

1. **Legal (L-0/N-6, abierta desde septiembre):** datos del responsable en las plantillas `/legal/*`, revisión con abogado (incluye DPA con organizadores) e inscripción RNBD.
2. **M19:** reconectar o dejar retirado el flujo «plantilla de correo al crear evento» (el bloque inerte se retiró en v12.44.859 y `saveEventWithTemplate` queda defendido con pruebas).
3. **Billete digital:** el código QR lleva identificadores sin secreto — decisión de diseño.
4. **`/legal/*` sin conectar al panel** (hoy solo por URL).
5. **Cloudflare:** autorizar (o no) en la política de contenido el script y el contador que su Cloudflare inyecta en producción.
6. **Producción:** claves de kiosco de los dos eventos reales (y valorar `KIOSK_TOKEN_MODE=strict`); baja de la cuenta de prueba `e2e-prod@test.local` (queda como ADMIN pendiente).
7. **Diferidos con recursos externos:** Wallet Passes (certificados Apple/Google) y Portal v2 (feature XL) — reactivar o mantener diferidos.

**No es una decisión sino una verificación pendiente:** probar con servicios reales **Stripe, Google y 2FA**, y la
lectura del kiosco con una **cámara física** (todo lo demás quedó validado con simuladores y cámara fingida).

### Próximos pasos recomendados

1. Cerrar las decisiones de la lista anterior, empezando por la legal: es la única bloqueada desde septiembre y toca a los clientes.
2. Verificación real contra servicios externos (Stripe, Google, 2FA) usando como red los simuladores ya montados (v12.44.857) y los guiones de `scripts/qa/`.
3. Limpiar los pendientes del operador en producción: claves de kiosco, `e2e-prod@test.local`, y la lista del ROADMAP (rotar PAT de GitHub, verificar HTTPS/HSTS).
4. Barrido pequeño siguiente: `guest.sessions` vacío en eventos con base propia y el resto de «observaciones que deja la Fase 4» del acta.
5. Mantenimiento continuo: ~170 avisos de estilo (B5) y, si se aprueba, retomar la modularización de `app.js` (22.638 líneas).
6. Conservar como rutina el ciclo de la auditoría integral: suite completa en serie + compuertas de `scripts/qa/` antes de cada publicación.

---

## FASE 0 — Estabilización Crítica (P0) 🔴

> Objetivo: instalación fresca funcional + servidor sin fugas + suite de tests confiable + guardarraíl CI.
> Sin esto, cualquier trabajo posterior es arena sobre barro.

| # | Tarea | Detalle | Esf. |
|---|-------|---------|------|
| 0.1 | ✅→ Seed admin roto | `src/utils/schema.js:1481` usa `uuidv4()` sin import top-level (imports solo en scopes locales :884,:1172). Añadir `const { v4: uuidv4 } = require('uuid');` arriba. Verificar borrando `data/system/`. | S |
| 0.2 | Exposición de raíz por HTTP | `server.js:274` sirve `express.static(__dirname)` → `/server.js`, `/package.json`, `/docker-compose.yml` descargables (verificado curl). Reemplazar por whitelist explícita (`index.html`, `manifest.json`, `favicon.ico`, `sw.js`). Re-test curl debe dar 404. | S |
| 0.3 | `npm test` autodestructivo | `database.js:39` `process.exit(1)` mata Jest completo vía require en `tests/backend.test.js`. Opción: flag env `CHECK_DB_WRITABLE=1` en tests o mockear exit. Añadir cierre de open handles (`afterAll`) y retirar `--forceExit` gradualmente. | M |
| 0.4 | DATA_PATH imposible | `.env.example:22` apunta a `/home/data_check` (requiere root); fallo mkdir tragado en catch. Cambiar default a `./data`, hacer error fatal visible con instrucciones claras. | S |
| 0.5 | ✅→ Secretos débiles shipeados | Resuelto en dos pasos: (1) `scripts/bootstrap-env.js` rota JWT_SECRET/ENCRYPTION_KEY débiles automáticamente; (2) **v12.44.802**: eliminados los seeds con credenciales expuestas (`admin@check.com`/`admin123`, `admin@example.com`/`changeme123`), el primer admin se crea con el **wizard de primer arranque** (`/api/setup`) o con env explícita, y la política centralizada (`src/security/password-policy.js`) prohíbe esas contraseñas para siempre y exige 10+ caracteres con mayúscula/minúscula/número. | S |
| 0.6 | CI mínima (guardarraíl) | GitHub Actions: `npm ci && npm test && npx eslint . --max-warnings=<baseline>` en cada PR + gitleaks `--redact`. Baseline de warnings = estado actual, bajar progresivamente. | M |

**Criterio de salida Fase 0:** `npm ci && npm start` funciona en directorio limpio · `npm test` verde · curl a `/server.js` da 404 · CI corriendo en PRs.

---

## FASE 1 — Reparación Integración FE↔BE 🟠

> Objetivo: que todo botón que existe funcione. Hoy hay features visibles ROTAS para el usuario final.

| # | Tarea | Detalle | Esf. |
|---|-------|---------|------|
| 1.1 | Encuestas QR rotas (404) | Frontend llama `GET /api/events/:id/surveys` y `/responses`, `DELETE /api/events/surveys/:id` (app.js:7414,7452,7476 + survey.html) — backend no las expone ahí. Crear rutas o realinear paths. Módulo completo caído. | M |
| 1.2 | Bandeja INBOX 404 | `GET /api/email/email-logs?type=INBOX` (app.js:6090) no existe; backend tiene `/mailbox/*`. Realinear. | S |
| 1.3 | Registro público ROTO (crítico) | app.js:17281 usa `App.constants.API_URL` pero `App.constants` no existe → fetch a literal `undefined/register`. El endpoint real es `/api/public-register`. **El form público nunca registra.** | S |
| 1.4 | Test SMTP/IMAP legacy 404 | app.js:15072/15099 llama `/api/email/test-smtp` y `/test-imap` sin `:id`; la correcta es `/accounts/:id/test-*` (:15163). Eliminar versión vieja. | S |
| 1.5 | Llamadas sin token → 401 seguro | `System.js:136` (`GET /api/clients`) y `EventConfig.js:90` (`GET /api/events/:id`) sin Authorization. Usar `fetchAPI`. | S |
| 1.6 | Contrato de errores de `fetchAPI` | Hoy ante 404/500 devuelve `{success:false}` sin lanzar → los ~390 try/catch de vistas NUNCA capturan; fallos silenciosos (pantallas vacías sin aviso). Decidir contrato (lanzar error normalizado) y migrar vistas críticas. | L |
| 1.7 | 20 `catch(e) {}` vacíos en app.js | Reemplazar por toast/log visible. Errores tragados = bugs invisibles. | S |
| 1.8 | Socket events huérfanos | Servidor emite `poll_updated` e `import_progress` que nadie escucha (progreso de import y votos de polls no se ven en vivo); cliente emite `leave_event`/`stop_editing`/`collab_update`/`poll_vote` que nadie escucha. Cablear o documentar como dead. | M |
| 1.9 | Purgar `ApiService.js` muerto | Apunta a rutas inexistentes y nadie lo usa. Documentar decisión (borrar o realinear) sin tocar nada vivo. | S |

**Criterio de salida:** flujo registro público OK end-to-end · encuestas QR admin+públicas funcionan · inbox carga · 0 llamadas 404/401 en consola durante smoke test de todos los módulos.

---

## FASE 2 — Conectar Backend Huérfano (features ocultas → UI) 🟡

> Objetivo: monetizar el 55% del backend ya construido que nadie ve. Quick wins: backend listo, falta vista.

Orden de ataque (valor/riesgo):

| # | Módulo huérfano | Qué se expone | Equivale a (competencia) |
|---|------------------|---------------|--------------------------|
| 2.1 | Password recovery + 2FA | UI de recuperación (código 6 dígitos ya implementado en BE) + setup/verify/disable 2FA | Estándar mínimo profesional |
| 2.2 | Coupons + Transactions | CRUD cupones, validación, lista transacciones Stripe | Eventbrite/RSVPify |
| 2.3 | Intelligence | Tags automáticos, predicción asistencia, recomendaciones | Whova/Cvent insights |
| 2.4 | Networking/matchmaking | Matchmaking entre asistentes (rutas viven en BE) | Whova ⭐ diferenciador |
| 2.5 | Certificates | Generación certificados asistencia | Conferencias pro |
| 2.6 | Speakers + Proposals + Budget | Vistas de ponentes, propuestas públicas, presupuesto por evento | Whova/Attendize |
| 2.7 | Users invite/approve | Invitar usuarios, aprobar registros pendientes | Admin pro |
| 2.8 | Push avanzado | Templates, programados, envío segmentado | zkipster comms |

**Criterio de salida:** cada módulo tiene al menos vista funcional (tabla/form + acción principal) conectada a sus rutas reales, probada contra BD de desarrollo.

---

## FASE 3 — Rediseño UI/UX Integral 🎨

> Objetivo: percepción profesional inmediata. Se hace DESPUÉS de Fases 1–2 para no rediseñar módulos rotos ni rediseñar dos veces.

### 3A — Design System (fundación)
- Tokens CSS únicos (color, tipografía, espaciado, radios, sombras) en `:root`; dark/light coherentes.
- Auditoría y consolidación de componentes (`Form, Modal, Table, Dropdown, Toast, Sidebar`) — eliminar estilos duplicados/inline.
- Estados estándar para TODAS las vistas: loading (skeletons), empty states ilustrados, error states accionables. Hoy: solo 9 menciones de loading en 19k líneas.
- Accesibilidad: aria-labels, focus-visible, contraste AA, navegación teclado.

### 3B — Shell & Navegación
- Sidebar/topbar rediseñadas, breadcrumbs, buscador global (⌘K), responsive móvil first-class.
- Onboarding primera vez (checklist de configuración).

### 3C — Rediseño módulo por módulo (incremental, nada sustitutivo)
Orden: Dashboard → Eventos → Invitados (tabla/pipeline kanban) → Check-in/Kiosco → Mailing → Pagos → Config/Admin.

**Criterio de salida:** guía visual en `docs/user/`, screenshots antes/después, cero regresión funcional (smoke test por módulo).

---

## FASE 4 — Features Diferenciadoras vs Competencia 🚀

> Lo que los líderes tienen y NO existe ni siquiera en el backend.

| # | Feature | Referencia | Nota técnica |
|---|---------|-----------|--------------|
| 4.1 | **Wallet Passes Apple/Google** | zkipster, RSVPify | `passkit-generator` + Google Wallet API. Pass actualizable + push desde wallet. Máximo impacto de percepción pro. |
| 4.2 | Plus-ones / acompañantes | Diobox | Relación guest→guests, check-in parcial, cupo por plus-one. |
| 4.3 | Campos personalizados + lógica condicional en pre-registro | RSVPify | Builder drag&drop de campos; visibilidad condicional. |
| 4.4 | Restricciones alimentarias / menús | RSVPify | Campo estándar + reporte para catering. |
| 4.5 | Sponsors/expositores + lead retrieval + ROI | Whova/Cvent | Módulo nuevo: booths, scans de leads, dashboard ROI patrocinador. Fuente #1 ingresos plataformas pro. |
| 4.6 | Multi-divisa + impuestos en checkout | alf.io | Extender payments existente. |

---

## FASE 5 — Ecosistema e Integraciones 🔗

| # | Feature | Detalle |
|---|---------|---------|
| 5.1 | API keys gestionables + conector Zapier/Make | Keys por usuario, scopes, revocación; triggers/actions estándar. Complementa webhooks+Swagger existentes. |
| 5.2 | CRM bidireccional | HubSpot primero (API gratuita), Salesforce después. Sync registro/check-in/asistencia → contact/campaign. Ya existe esqueleto `crm.routes.js` huérfano. |
| 5.3 | Híbrido/virtual | Embed streaming por sesión, sesiones virtuales, links Zoom (ya existe base Zoom huérfana). |
| 5.4 | Portal asistente v2 | Community feed, document sharing (slides/handouts), gamification leaderboard (extiende BL-28). |

---

## FASE 6 — Calidad Continua 🟢

- Campaña ESLint: config por entorno (browser/node) → elimina ~985 falsos `no-undef`; bajar errores 1.031 → <100.
- Modularizar `app.js` (19k líneas) incrementalmente hacia `public/js/modules/*`.
- Modernización sintáctica automatizada por carpetas (`no-var`→`const`, PRs pequeños, suite verde).
- Limpiar artefactos IA (caracteres chinos en server.js:48,453; jwt.js:41) + 85 console.log → logger estructurado.
- N+1 audit: 46 `await-in-loop` → transacciones better-sqlite3 donde aplique.
- Deps: sharp→0.35 (cierra 4 CVE high), multer→2.x, evaluar Express 5 con tests de regresión.
- Tests: convertir `visual.test.js` en Jest real o mover a scripts/; cobertura contractual Stripe/Twilio/Google mockeados.
- Backups verificados: test periódico de restauración real.

---

## Métricas de Éxito

| Indicador | Hoy | Meta F0 | Meta F1-2 | Meta F3+ |
|---|---|---|---|---|
| Instalación fresca | ❌ falla | ✅ | ✅ | ✅ |
| `npm test` | ❌ crash | ✅ verde | ✅ + CI | ✅ |
| Exposición raíz HTTP | ❌ abierta | ✅ cerrada | ✅ | ✅ + regresión |
| Llamadas API rotas FE | 7 familias | — | 0 | 0 |
| Backend sin UI | ~55% | — | <20% | <10% |
| Errores ESLint | 1.031 | baseline CI | <400 | <100 |
| Vulnerab. prod high | 12 | ≤5 | ≤2 | 0 |
| Score estimado | 62 | ~68 | ~74 | ~82+ |

---

## Registro de Ejecución

| Fase | Estado | Versión | Resultado clave |
|------|--------|---------|-----------------|
| F0 | ✅ Completada | 12.44.784 | Instalación fresca OK · exposición raíz cerrada (404 verificado) · **252/252 tests** · CI en `.github/workflows/ci.yml` · secretos auto-rotados vía `scripts/bootstrap-env.js`. Extra: segundo bug P0 encontrado y corregido (`bcrypt` sin import, la auditoría solo vio `uuidv4`). |
| F1 | ✅ Completada | — | Registro público reparado (`App.constants` inexistente) · encuestas QR admin+públicas realineadas al builder API (+ endpoints compat por evento) · bandeja INBOX conectada a mailbox real · test SMTP/IMAP raw añadido al backend · llamadas sin token en System/EventConfig corregidas · **contrato de errores de fetchAPI ahora lanza** (+timeout 30s) → los ~390 try/catch de vistas vuelven a funcionar · 8 catch vacíos visibles · sockets `poll_updated`/`import_progress` cableados. |
| F2 | ✅ Completada | — | Recuperación de contraseña E2E (código 6 dígitos + email) · **2FA TOTP obligatorio en login** + setup/verify/disable en Perfil (E2E verificado con speakeasy) · Intelligence (predict/recommendations/tags) con tab nuevo · Certificados (plantillas+generación+descarga) · Push avanzado (templates/segmentado/programadas) · Transacciones de pago en tab cupones. |
| F3 | ✅ Completada | — | Design system ya existente (Minimalista Premium) consolidado · helper unificado `App.uiState()` (loading skeletons/empty/error con retry) aplicado a módulos nuevos · clase `.error-state` · skip-to-content en shell y login · seed de tests determinista (fin del flaky). |
| F4 | ✅ Completada | — | **Plus-ones** full-stack (quota por evento, registro público, check-in por QR propio) · **campos personalizados con lógica condicional** (builder admin + form público dinámico) · **Sponsors/expositores con lead retrieval + ROI summary** · migración idempotente `002_f4_features.js`. Wallet Passes nativos: diferido (requiere certificados Apple/issuer Google — documentado abajo). |
| F5 | ✅ Completada | — | UI de API keys (crear/listar/toggle/revocar) sobre `/api/v1` existente — consumo E2E verificado · UI CRM (HubSpot/Salesforce/Zoho conectar+sync) sobre rutas existentes · `stream_url` por sesión para eventos híbridos (full-stack). Portal v2 (feed/docs): diferido, ver notas. |
| F6 | ✅ Parcial | — | Migración 002 idempotente · artefactos IA limpios (server.js, jwt.js) · console.log backend → logger estructurado (schema, database-manager, cache, email-service…) · flaky de tests eliminado (INSERT OR IGNORE en seed + credenciales deterministas). Pendiente programático: campaña ESLint completa, modularización app.js, sharp/multer upgrades, Express 5. *(Nota 2026-12-30, v12.44.863: sharp/multer/Express 5 ya están aplicados — ver «Diferidos honestos» #3; la campaña ESLint quedó en 0 errores con ~170 avisos y la modularización de `app.js` sigue pendiente, hoy con 22.638 líneas.)* |
| Hardening P1-2 | ✅ Completada | 12.44.802 | **Fin de las credenciales expuestas** (hallazgo P1-2 / ítem 0.5): seeds de admin retirados de `schema.js`/`database.js`/`setup.js`/`.env.example`; **wizard de primer arranque full-stack** (`GET/POST /api/setup` + UI 3 pasos en `index.html`/`app.js`, guía en `docs/user/07-administracion/12-primer-arranque.md`); política de contraseñas centralizada (expuestas prohibidas, mínimo 10 con mayúscula/minúscula/número) aplicada en setup/signup/reset/cambio/alta de usuarios; `POST /api/signup` fuerza `PRODUCTOR` (cierra auto-asignación de rol). Scripts E2E y tests sin credenciales por defecto. **279/279 tests** (16 suites, incluye `tests/setup.test.js` con BD temporal limpia). |
| Endurecimiento integral | ✅ Completada | 12.44.804 | **Deploy**: `portainer-stack-v2.yml` con PAT por variable de entorno (nada literal en YAML), Node 22, sin `chmod 777`; docker-compose con `env_file required:false` y sin `container_name` fijo. **Seguridad**: CORS LAN auto-accept solo por `CORS_TRUST_LAN` (default off en producción, smoke test verificado: LAN ajeno 500, host propio 200) · Socket.io con política compartida sin `'*'` (P3-5) · descargas con JWT por header (P2-1 mitigado) · scriptSrc sin `unsafe-inline` (11 scripts externalizados a `/js/pages/`, P2-3 parcial) · sin `.env` reescrito en producción. **Bugs productivos encontrados y corregidos**: registro público muerto desde v12.44.712 (llave sobrante → script sin parsear, P2-5) · `escJs` inexistente en portal · `toast` inexistente en wheel · Leaflet bloqueado por CSP en landing · duplicado `closeModal` en wheel. **Cableado**: SessionManager/EventManager/GuestManager en barrel + `App.*` (tests de módulos verdes) · `?v=` de imports unificado. **Calidad**: 0 errores ESLint (8→0), visual.test.js real (20 estáticos + live Playwright, P2-2), `test:coverage` + `coverageThreshold` (ratchet 37/18/26/37), `npm audit fix` + nodemailer@10 (21→5 CVEs, solo transitive uuid), baseline CI ajustada a 2100 warnings (tramo 1 de campaña). **299/299 tests** (21 suites). Pendiente operador: rotar PAT de GitHub, cambiar contraseña admin, Redeploy con stack v2. |
| Tramo 3 + Wizard 2FA | ✅ Completada | 12.44.806 | **ESLint tramo 3**: warnings 538→504 (imports muertos puros eliminados/recortados: bcrypt/uuid/castId/AUDIT_ACTIONS…, 16 puntos; 52 bindings muertos de riesgo cero retirados; sentencias puras muertas eliminadas). Composición del resto documentada en AUDIT (require-await = contrato de API, no-await-in-loop = patrón secuencial intencional). **Wizard 2FA**: paso 4 opcional de 2FA TOTP con token de sesión de un solo uso emitido por `POST /api/setup/admin` — verificado E2E con navegador real + test de regresión (16 tests en setup.test.js). **P3-7 documentado**: permisos/chips/usableH muertos con posible impacto de producto. **Restricción CSP documentada**: scriptSrcAttr/styleSrc ligados a la modularización de app.js. 300/301 tests (17 suites). |
| Duplicados + tramo 4 + auto-deploy | ✅ Completada | 12.44.808 | **P3-8**: 6 métodos duplicados en App eliminados (la sombreada nunca corría; guard de Swal fusionado) · **CVEs: 0 vulnerabilidades** (override uuid ≥11.1.1 para exceljs/gaxios/googleapis-common) · **tramo 4 ESLint**: 504→455 (26 handlers backend de-async con Express 5 capturando sync-throw, var→let seguros, initializers muertos fuera; se conservan documentados: require-await frontend/SDK=contrato, no-await-in-loop=patrón secuencial, 16 var con hoisting real) · **C6-14 auto-deploy**: modo script en /api/deploy/webhook (DEPLOY_SCRIPT_PATH) + scripts/vps-redeploy.sh — activación requiere decisión del operador (socket docker). 300/301 tests. |

### Diferidos honestos (requieren recursos externos o sesiones dedicadas)
1. **Wallet Passes nativos**: necesita certificado Apple Developer (WWDR) + issuer ID de Google Wallet. Backend preparado para añadirse sin tocar UI.
2. **Portal asistente v2** (community feed + document sharing): feature XL propia; el portal actual (BL-28) sigue operativo.
3. **Express 5 + multer 2 + sharp 0.35**: aplicar en ventana de mantenimiento con suite completa como red (`npm audit fix` parcial ya aplicable). *(Nota 2026-12-30, v12.44.863: los tres quedaron aplicados — Express 5 + helmet 8 en v12.44.792, multer 2.4.0 y sharp 0.35.4 en v12.44.819, y **0 avisos de producción** de dependencias desde v12.44.858; ver el apartado «Estado al cierre» de arriba.)*
4. **Campaña ESLint**: baseline fijada en CI (`--max-warnings=2800`); bajar gradualmente.

### Métricas finales vs inicio
| Indicador | Inicio | Ahora |
|---|---|---|
| Instalación fresca | ❌ falla | ✅ verificada ×N |
| `npm test` | ❌ crash | ✅ **252/252 estable (3 runs)** |
| Exposición raíz HTTP | ❌ abierta | ✅ cerrada (curl verificado) |
| Llamadas API rotas FE | 7 familias | **0** |
| Password recovery / 2FA | backend sin UI | ✅ full-stack E2E |
| Backend sin UI | ~55% | <25% |
| Features nuevas (F4/F5) | — | plus-ones, forms condicionales, sponsors+leads, API keys UI, CRM UI, streaming híbrido |

*Nota 2026-12-30, v12.44.863: la columna «Ahora» de esta tabla corresponde al cierre de estas fases (septiembre de 2026). La suite hoy es **78/78 archivos · 1.261 pruebas ✓** (v12.44.864, `docs/STATUS_HISTORY.md`).*

---

## FASE L — Legal & Compliance (Ley 1581 de 2012) ⚖️

> Objetivo: blindaje legal del operador y de los organizadores frente a la SIC, sin romper
> flujos existentes (todo incremental). Análisis completo en `docs/LEGAL/` (00-03).
> Ejecutada el 2026-09-23 en v12.44.818. Tests: 337/337.

| # | Tarea | Estado | Evidencia |
|---|-------|--------|-----------|
| L-1A.1 | Consentimiento del registro público: enforcement server-side + evidencia (texto+hash de política, IP, UA, fecha) en `consent_logs` | ✅ | `public.routes.js` (`public-register`) |
| L-1A.2 | Declaración de autorización de acompañantes + consent por plus-one + email de aviso | ✅ | `public.routes.js` + `registro.html/js` |
| L-1A.3 | Signup exige T&C + Política y registra evidencia (`event_id='PLATFORM'`) | ✅ | `auth.routes.js`, `index.html`, `app.js` |
| L-1A.4 | Export CSV de consentimientos por evento + cierre de `POST /compliance/consent` público | ✅ | `compliance.routes.js` |
| L-1B.1 | Importación exige declaración de autorización + log auditable `GUEST_IMPORTED` (tipo, archivo, conteos) | ✅ | `import.routes.js`, `app-import.js`, `app.js`, `app-shell.html` |
| L-1B.2 | Campañas de email con pie "¿por qué recibes esto?" + opt-out por destinatario (Ley 1335) | ✅ | `email.routes.js` |
| L-2.1 | Token de kiosco por evento (opcional/estricto) + email enmascarado en búsqueda kiosco | ✅ | `public.routes.js`, `events.routes.js`, `kiosk.js` |
| L-2.2 | `/guests/qr/:id/token` protegido por token de kiosco; `/api/guests/by-id` minimizado | ✅ | `public.routes.js`, `guests.routes.js` |
| L-3.2 | Documentos legales públicos `/legal/terminos`, `/legal/privacidad`, `/legal/cookies` (plantillas) | ✅ | `public/html/pages/legal-*.html` |
| L-4.1 | Rate limit propio para `/api/verify-reset-code` y `/api/reset-password` (código 6 dígitos) | ✅ | `server.js` |
| L-4.2 | Fix auditoría cambio de email (`USER_PROFILE_UPDATED` inexistente) | ✅ | `auth.routes.js` |
| L-4.3 | Portabilidad self-service del usuario (`GET /api/me/export`) | ✅ | `auth.routes.js` |
| N-4 (A20) | **v12.44.819**: `npm audit fix` — multer 2.2.0→2.4.0, sharp 0.35.3→0.35.4 (2 high); `npm audit --omit=dev` = 0 | ✅ | `package-lock.json` |
| N-1 (B3) | **v12.44.819**: uso de IA declarado en la política (§7: asistente + análisis vía API Google Gemini, sin decisiones jurídicas automatizadas) | ✅ | `legal-privacidad.html` |
| N-2 (B4) | **v12.44.819**: terceros nombrados en la política (§8: Google, Stripe, Twilio, email, hosting/BD) | ✅ | `legal-privacidad.html` |
| N-5 (A12) | **v12.44.819**: captcha obligatorio en `public-register` (server-side) + desafío en el formulario público; `GET /api/captcha` con `req.ip` real y límite 30/10min (antes 5 y clave compartida) | ✅ | `public.routes.js`, `captcha.js`, `registro.html/js` |
| N-3 (B5) | **v12.44.819**: `POST /api/me/delete-account` (anonimiza + status DELETED + ADMIN bloqueado + evidencia conservada) y botones "Exportar mis datos"/"Eliminar mi cuenta" en Sistema → Cuenta | ✅ | `auth.routes.js`, `app-shell.html`, `app.js` |
| N-6 (C) | Cláusulas de encargado (DPA) en T&C con organizadores | 🔴 | requiere abogado (L-0) |
| L-0 | **Operador**: rotar credenciales de `.env` de desarrollo; definir razón social/NIT/email de privacidad; completar plantillas `/legal/*` y validarlas con abogado; inscripción RNBD (2 ene–31 mar actualización anual) | 🔴 | — |
| L-4b | Cifrar backups y claves Twilio en `settings`; alertar si falta `ENCRYPTION_KEY`; retención por tabla (no borrar consentimientos); checkbox diferenciado para datos de salud | ✅ **v12.44.820** | `encryption.js` (encryptBuffer/decryptBuffer + migrateTwilioSettings + warnPlaintextFallback auditado) · `backup.js` (.enc gzip+AES-256-GCM, compat legados, verifyBackupRestorable) · `server.js` (migración en arranque) · `version.routes.js` (checks.encryption en /health/full) · `compliance.routes.js` (RETENTION_POLICY por tabla, consent_logs protegido) · consentimiento `sensitive_data` en `public-register` |
| C-6 (resto) | Código de recuperación hasheado + contador de intentos + ligado a email | ✅ **v12.44.820** | `auth.routes.js` (HMAC-SHA256 con JWT_SECRET, registerResetAttempt máx 5, email en password_resets) · `schema.js` (columnas email/attempts) · wizard FE envía username |
| C-7 (resto) | Erasure/export completos (custom fields, plus_ones, fotos, transacciones) | ✅ **v12.44.820** | `compliance.routes.js`: export incluye custom_fields/plus_ones/photos/transactions; erasure borra custom fields (ambas BD), anonimiza plus-ones en cascada, rompe fotos, anonimiza transacciones salvo registro fiscal (DIAN) |
| C-8 (resto) | Re-verificación de email al cambiar correo | ✅ **v12.44.820** | `auth.routes.js` (`PUT /me/email` genera token 24h al correo nuevo; `GET /me/email/confirm` aplica con prueba de posesión) · `schema.js` (email_change_tokens) · `app.js` (dialog actualizado) |
| C-11 | Menores de edad: control por evento + cláusula legal | ✅ **v12.44.820** | `schema.js` (reg_min_age) · `validation.js` · `events.routes.js` (POST/PUT/clone) · `public.routes.js` (validación backend rechaza < min) · `registro.html/js` (campo edad condicional) · política §4 (menores + Ley 679/1336) |
| F6 | Verificación periódica de restauración de backups | ✅ **v12.44.820** | `scripts/verify-backup-restore.js` (--all/--create) + `tests/backup-restore.test.js` (6/6 ✓) |
| Estabilidad | Test inestable (suite caída 1 de N corridas, arrastrado desde v12.44.818) | ✅ **v12.44.820** | fixture admin propio en e2e · seeds con INSERT OR IGNORE (backend/api/e2e/data_classification) · clone tolerante a POST sin body · cascada de borrado tolerante a tablas/FK ausentes · updateEvent dejaba de filtrar 9 campos (bug real corregido) · **10/10 corridas 370/371** |

**Guía de usuario:** `docs/user/13-cumplimiento-legal/README.md`
