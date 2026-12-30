# Postura de Seguridad IA — Check Pro

Basado en el documento **"Proteger los Sistemas de IA: Manual para Responsables de Seguridad"** de CrowdStrike.

---

## Estado al cierre de la auditoría integral (v12.44.863, 2026-12-30)

> Todo lo de abajo del apartado se escribió en **septiembre de 2026** y describe cómo estaba
> el proyecto entonces. Entre el 28 y el 30 de diciembre de 2026 se ejecutó una **auditoría
> integral** (acta: `docs/AUDITORIA-2026-12-28.md`, fases 0 a 5, v12.44.854 → v12.44.862) que
> cambió bastante la postura de seguridad. Este apartado resume **lo que cambió desde
> septiembre**, comprobado en el código de la v12.44.863. Lo que las tablas de abajo marcan
> como «❌ No existe» hay que leerlo a la luz de esta lista.

### Lo que cambió desde septiembre (comprobado en el código)

| Cambio | Dónde está hoy |
|--------|----------------|
| **Asistentes sin sesión cerrados (C2):** el ranking público y las pantallas del evento exigen credencial de pantalla (clave de kiosco del evento, token del portal o sesión con acceso al evento); el detalle de `/api/health/full` y `/api/health/redis` solo se entrega con sesión **ADMIN** verificada contra la tabla de usuarios (o `x-health-token`). | `src/middleware/screen-access.js` (`requireScreenAccess`, usado en `leaderboard.routes.js:15`), `src/routes/public.routes.js:198` (`kioskTokenOk`), `src/routes/version.routes.js:44-53` |
| **Clave de kiosco por evento:** todo evento nuevo nace con su clave y los antiguos muestran un aviso en el panel para generarla; con la clave, búsquedas y check-ins del kiosco la exigen. Variable `KIOSK_TOKEN_MODE=strict` para bloquear kioscos sin clave. | `src/utils/schema.js:1990` (`events.kiosk_token`), `public.routes.js:180-228`, tarjeta en Ajustes del evento |
| **Premios por enlace con clave (C3):** en promociones, raspa, tragamonedas, trivia y quiz, el enlace de juego ya no permite editar premios; la edición va por un enlace aparte con clave (`edit_key`, botón 🔑 en el panel). La ruleta queda como estaba (decisión del dueño). | `src/routes/fortunas.routes.js:72-104` (`editKeyMatches`), igual en raspas/slots/trivias/quizzes |
| **La dirección del visitante es la real (A34/A7):** el servidor solo confía en el salto de proxy propio (redes privadas) y, detrás de él, en los rangos publicados de Cloudflare (renovados al arrancar; configurables con `TRUSTED_PROXY_CIDRS`). La bitácora de auditoría y el consentimiento guardan la dirección real, no un nodo de Cloudflare ni lo que diga una cabecera falsificada. | `src/middleware/trust-proxy.js` (rangos Cloudflare + `TRUSTED_PROXY_CIDRS`), `src/security/audit.js`, `public.routes.js` (consentimiento) |
| **Topes por dirección re-dimensionados y configurables:** tras corregir la dirección, los topes pasaron a cumplirse de verdad y se recalibraron para una multitud detrás de una misma salida: general 60 000 por cuarto de hora (`RATE_LIMIT_GENERAL_MAX`), público (invitados, sorteos, encuestas, votaciones) 2 500 (`RATE_LIMIT_PUBLIC_MAX`), verificación de códigos de acreditación 200 (`OTP_RATE_MAX`). Acceso 10 por minuto por dirección (B5), registro de cuentas 10 solicitudes por hora (`SIGNUP_RATE_MAX`), API por clave 1000 por 15 min (`API_RATE_LIMIT_MAX`) con cubo por dirección (rotar la cabecera ya no abre cubos nuevos, M11). | `src/middleware/rate-limiter.js:154-172`, `src/routes/auth.routes.js:63-66`, `src/routes/guests.routes.js:180` |
| **Registro de cuentas con desafío anti-robots e interruptor (M9):** el registro de usuarios reutiliza el captcha aritmético de un solo uso (5 minutos de validez), respeta el interruptor `signup_enabled` (casilla «Permitir solicitar cuenta», solo ADMIN) y añade Nombre completo y aceptación de términos. Política de contraseñas con longitud mínima + mayúscula + minúscula + número y lista de contraseñas prohibidas. Bloqueo por cuenta tras 8 fallos en 15 min (M10), mensajes que no delatan cuentas, código 2FA de un solo uso, sin registro de contraseñas. | `src/routes/auth.routes.js:42-46` y handler `signupRoute` (v12.44.857), `src/security/captcha.js`, `src/security/validation.js:17` |
| **Cabeceras y política de contenido solo `'self'`:** `scriptSrc`, `styleSrc` y `fontSrc` solo admiten el propio servidor; las nueve librerías que antes venían de CDN (sweetalert2, jsPDF, autoTable, qrcode, html5-qrcode, leaflet, quill, html2canvas…) van auto-alojadas en `public/vendor` con licencia y huella cotejada. La cámara solo se permite en kiosco y portal. | `server.js:306-321`, `public/vendor/`, `tests/hardening-qr-2026-12-29.test.js` |
| **Dependencias a cero en producción (C4):** `npm audit` de producción pasó de 38 avisos (1 crítica) a **0**; imagen multi-etapa sin herramientas de desarrollo (2,26 GB → 1,04 GB). Los 22 avisos restantes son de dependencias de desarrollo, fuera de la imagen. | acta Fase 3 (v12.44.858), `Dockerfile`, `rebuild-image.sh` |
| **Respaldo cifrado, verificado y con copia fuera del servidor (A10, Fase 5):** respaldos cifrados (gzip + AES-256-GCM, `BACKUP_ENCRYPTION_KEY`), verificación periódica automática de restauración (cada 24 h, `BACKUP_VERIFY_HOURS`, estado en `check_verify_status.json`), tope de espacio (`BACKUP_MAX_SETS`/`BACKUP_MAX_BYTES`) y **copia externa «tirar, no empujar»**: el servidor expone solo lectura al usuario `checkbak` (sin contraseña, sin intérprete, sólo desde la red privada) y el equipo de respaldo descarga los archivos cifrados cada 3 horas. | `src/utils/backup.js:37-53,126-146,236-242`, guía [Respaldos y recuperación](user/07-administracion/14-respaldos.md) |
| **Auditoría de acciones:** la bitácora (`audit_logs`) registra conexiones de Google, exportaciones e importaciones de Sheets, conexiones y desconexiones de cuentas, deshacer/rehacer de cambios, borrado de eventos (transaccional) y acciones del panel, con la dirección real del visitante. Accesos y consentimientos conservan evidencia con IP real. | `src/security/audit.js`, llamadas `logAction` en `google.routes.js`, `events.routes.js`, `change-log.js` |
| **Otras cerradas relevantes:** pago comprobado en servidor (C1); sockets con acceso por evento (A6); álbum con acceso al evento y foto optimizada tras el permiso (A8/A31); borrado de evento en una sola transacción con tablas descubiertas en la base real, incluidos consentimientos (A2/A19); deshacer/restaurar fiel a la base y con pantalla al día (A1/A20); exportaciones CSV/Excel con celdas-fórmula neutralizadas (M8); el lo público bajo `/api/events` respeta una lista explícita de 9 rutas públicas (A22); esquema reparable en bases viejas (M16/A16/A23). | acta §8.1 (fases 0, 1 y 4) |

### El asistente de IA del propio Check (lo verificado hoy)

- El panel **Sistema → Seguridad IA** existe (`sys-content-ai-security` en el shell del panel)
  y sus ajustes (`ai_enabled`, `ai_openrouter_key`, `ai_model`, `ai_system_prompt`) solo los
  cambia un ADMIN por la API (`src/routes/ai-security.routes.js:383-385`). La tabla de abajo
  («settings de IA en BD huérfanas») quedó **superada**: desde v12.44.815 hay kill-switch
  aplicado y gestión ADMIN.
- El chatbot (`src/chatbot/engine.js`) respeta el kill-switch `ai_enabled` y solo llama a
  OpenRouter si hay clave guardada; su endpoint público (`POST /api/chatbot/message`) tiene
  tope propio de 50 peticiones por cuarto de hora por dirección (`rate-limiter.js:224`).
  **No hay** validación de inyección de prompts ni registro de prompts/respuestas: eso sigue
  en la lista de «Lo que NO tenemos» (secciones 4 y 5) y en el plan FS-03.
- El motor de plugins (`src/engine/plugin-engine.js:70`) sigue ejecutando scripts con `vm` de
  Node, que **no** es una frontera de seguridad (hallazgo A14 del acta): hoy solo un ADMIN
  instala plugins y el script lo trae el sistema, así que el riesgo queda latente y anotado.

### Brechas que siguen abiertas (del acta y de este documento)

**Del acta de la auditoría integral (`docs/AUDITORIA-2026-12-28.md`, pendientes anotados por fase):**

1. **Cifrado de la base en reposo:** SQLite sin SQLCipher (riesgo aceptado; se recomienda cifrado a nivel de disco en el servidor).
2. **Páginas `/legal/*` sin conectar al panel:** siguen sirviendo las plantillas del operador; el texto que se edita en Sistema → Legales sale en los modales del acceso, no en esas páginas.
3. **Billete digital con identificadores sin secreto** en el código QR (decisión de diseño pendiente).
4. **Cuenta de prueba `e2e-prod@test.local` sigue como ADMIN pendiente en producción** (recomendada su baja) y **dos eventos reales sin clave de kiosco** (avisado al dueño).
5. **El script que Cloudflare inyecta en producción es bloqueado por la política de contenido** (ensucia la consola del visitante): decidir si se autoriza ese origen en la configuración de Cloudflare del dueño.
6. **`guest.sessions` del portal se lee de la base general:** sale vacío en eventos con base propia (las sesiones viven en la del evento).
7. **Lectura real del kiosco con cámara física no verificada** (las pruebas usan cámara simulada, que es intermitente).
8. **Stripe real, Google real y 2FA real NO verificados** (las pruebas se hicieron con simuladores).
9. **`KIOSK_TOKEN_MODE=strict` es decisión pendiente del operador** (modo estricto que bloquearía kioscos antiguos sin clave).
10. **`DEPLOY_WEBHOOK_SECRET` no definido en producción:** la ruta de aviso de despliegue rechaza todo (comportamiento seguro), pero el mecanismo quedó huérfano.
11. **fail2ban del proxy del servidor** (archivos `custom/` de nginx-proxy-manager) fuera del alcance de la auditoría, sin tocar.
12. **≈170 avisos de estilo en el código** (limpieza continua; sin efecto en seguridad).
13. **Notificación de brechas sin protocolo escrito formal** (véase tabla de la sección 3).

**De este documento (septiembre), que sigue en pie:**

- Sin detección de anomalías en IA ni validación contra inyección de prompts (FS-03 pendiente).
- Sin SIEM/monitoreo centralizado, sin alertas automatizadas de seguridad, sin detección de account takeover.
- Sin plan de respuesta a incidentes documentado.
- Rate limiting por dirección, no por usuario autenticado.
- Sin DLP en exportaciones, sin red teaming de IA, sin SAST/DAST ni escaneo automatizado de dependencias en el flujo de trabajo (el escaneo se hizo a mano durante la auditoría).

---

## Resumen Ejecutivo

| Area | Estado | Prioridad |
|------|--------|-----------|
| Visibilidad y gobernanza de IA | ❌ No implementado | 🔴 Alta |
| Cumplimiento normativo | 🟡 Parcial (40%) | 🟡 Media |
| Gobernanza de datos | 🟡 Parcial (50%) | 🟡 Media |
| Deteccion y respuesta | 🟡 Parcial (30%) | 🔴 Alta |
| Red Teaming | 🟡 Parcial (25%) | 🟡 Media |

**Conclusion:** El proyecto tiene bases solidas de seguridad web tradicional (JWT, CSRF, rate limiting, helmet, validacion Zod, auditoria) pero **CERO implementacion de seguridad especifica para IA**. Las settings de IA pre-creadas en BD son un riesgo si se activan sin los controles adecuados.

---

## 1. Visibilidad y Gobernanza de IA ❌ CRITICO

| Documento dice | Nosotros |
|---|---|
| Inventariar sistemas de IA | ❌ No existe |
| Detectar Shadow AI | ❌ No existe |
| Politicas de uso de IA | ❌ No existen |
| Gobernanza de agentes | ❌ No existe |
| Concienciacion/formacion | ❌ No existe |

### Settings de IA en BD (huerfanas)

En `/home/carlosh/Check/database.js` lineas 339-343 existen 4 settings pre-creadas:

| Setting | Valor |
|---------|-------|
| `ai_enabled` | `1` (habilitado por defecto) |
| `ai_openrouter_key` | `''` (vacia) |
| `ai_model` | `google/gemini-2.0-flash-lite-preview-02-05:free` |
| `ai_system_prompt` | Texto de system prompt para asistente |

**Riesgo:** La configuracion de IA esta pre-creada en BD pero **no hay backend, frontend, ni logica que las use**. Si se activa sin los controles adecuados (validacion de prompts, rate limiting por usuario de IA, logs de consultas, deteccion de inyeccion de prompts), representa un riesgo de seguridad.

### Archivo de referencia

- `/home/carlosh/Check/securing-ai-systems-a-playbook-for-security-leaders-es-es.pdf` — PDF de CrowdStrike presente en el repo pero no integrado ni referenciado en codigo.

---

## 2. Cumplimiento Normativo 🟡 PARCIAL

| Documento dice | Nosotros |
|---|---|
| Inventariar sistemas IA | ❌ No existe |
| Clasificar por riesgo | ❌ No existe |
| Trazabilidad (logs inmutables) | ✅ Sistema completo de audit logs |
| Codificar uso aceptado | ❌ No existe |
| Involucrar legal/privacidad | 🟡 Politicas en BD pero no GDPR explicito |

### Lo que SI tenemos

| Componente | Archivo | Detalle |
|---|---|---|
| Audit logging completo | `/home/carlosh/Check/src/security/audit.js` | 20+ acciones predefinidas, tabla `audit_logs` con indices |
| Logging de autenticacion | `/home/carlosh/Check/src/routes/auth.routes.js` | Login exitoso/fallido, creacion usuario, cambio password |
| Logging CRUD | Multiples rutas | EVENT_CREATED, GUEST_CHECKIN, etc. |
| Politica de privacidad | `/home/carlosh/Check/database.js:290-310` | Texto legal completo en BD |
| Terminos y condiciones | `/home/carlosh/Check/database.js:312-327` | Texto legal completo en BD |
| Consentimiento en registro | `/home/carlosh/Check/database.js:111` | Campo `reg_require_agreement` |
| Editor de textos legales | `/home/carlosh/Check/src/routes/settings.routes.js:35-51` | Endpoint PUT/GET `/api/settings/legal` |
| Boton de baja (unsubscribe) | `/home/carlosh/Check/database.js:149,531-532` | Columnas `unsubscribed` y `unsubscribe_token` |
| Whitelist/Blacklist emails | `/home/carlosh/Check/database.js:81-86,118-119` | `reg_email_whitelist`, `reg_email_blacklist` |
| Logger con sanitizacion | `/home/carlosh/Check/src/utils/logger.js` | Sanitiza passwords, tokens, API keys |

### Lo que NO tenemos

| Aspecto | Impacto |
|---|---|
| Derecho al olvido (data deletion) | No hay endpoint para solicitar eliminacion de datos personales |
| Portabilidad de datos | No hay exportacion de datos personales en formato estandar |
| Consentimiento granular | Solo checkbox unico "acepto terminos" |
| Notificacion de brechas | No hay sistema para notificar violaciones de datos |
| DPO (Data Protection Officer) | No hay figura de DPO ni canal de contacto |
| Evaluacion de impacto (DPIA) | No hay proceso de evaluacion de impacto en privacidad |
| Registro de actividades de tratamiento (RAT) | No hay inventario de actividades de tratamiento de datos |

---

## 3. Gobernanza de Datos 🟡 PARCIAL

| Documento dice | Nosotros |
|---|---|
| Clasificacion y confidencialidad | ❌ No hay etiquetado PII/PHI/IP |
| Consentimiento y procedencia | 🟡 Consentimiento basico, sin procedencia |
| Limites de acceso Zero Trust | ✅ JWT + RBAC (5 roles) + CORS whitelist |
| Sanear datos de entrenamiento | ❌ No aplica (no hay training de modelos) |
| Segmentacion entornos | ✅ BD separadas por evento |

### Lo que SI tenemos

| Componente | Archivo | Detalle |
|---|---|---|
| Aislamiento de datos por evento | `/home/carlosh/Check/src/utils/database-manager.js` | BD SQLite independiente por evento |
| Autenticacion JWT | `/home/carlosh/Check/src/security/jwt.js` | Tokens con expiracion configurable |
| RBAC (5 roles) | `/home/carlosh/Check/src/middleware/auth.js` | ADMIN, PRODUCTOR, STAFF, CLIENTE, LOGISTICO |
| Proteccion CSRF | `/home/carlosh/Check/src/middleware/csrf.js` | Verificacion de Origin header + whitelist |
| CORS configurado | `/home/carlosh/Check/server.js:130-149` | Whitelist con soporte red local |
| Rate limiting | `/home/carlosh/Check/server.js:167-206` | 4 niveles: general, auth, guests, uploads |
| Helmet Security Headers | `/home/carlosh/Check/server.js:95-129` | CSP, HSTS, X-Frame-Options, etc. |
| Validacion Zod | `/home/carlosh/Check/src/security/validation.js` | Schemas para endpoints criticos |
| Captcha matematico | `/home/carlosh/Check/src/security/captcha.js` | Sin dependencias externas |
| Webhooks con HMAC | `/home/carlosh/Check/src/utils/webhooks.js` | Firma HMAC-SHA256 |
| Proteccion path traversal | `/home/carlosh/Check/src/routes/index.js:70-78` | Bloqueo `..`, `%2e%2e`, `//` |
| Upload seguro (Multer) | `/home/carlosh/Check/src/routes/index.js:33-55` | memoryStorage, 5MB limite, MIME whitelist |
| Limite payload JSON | `/home/carlosh/Check/server.js:151` | `express.json({ limit: '50mb' })` |
| Backups automatizados | `/home/carlosh/Check/src/utils/backup.js` | Cada 6 horas, retencion 7 dias |
| Error handler seguro | `/home/carlosh/Check/server.js:324-355` | Sin stack traces en produccion |

### Lo que NO tenemos (ACTUALIZADO v12.44.820 — varios cerrados con la Fase L)

> **Corrección de drift (v12.44.820):** la lista original de esta sección quedó obsoleta con la
> Fase L (v12.44.818-820). Estado real:

| Aspecto | Estado |
|---|---|
| Derecho al olvido (data deletion) | ✅ v12.44.818/820: `DELETE /api/events/:id/guests/:id/personal-data` + borrado self-service de cuenta `POST /api/me/delete-account`; erasure COMPLETO desde v12.44.820 (custom fields, plus-ones, fotos, transacciones anonimizadas) |
| Portabilidad de datos | ✅ `GET /api/me/export` + export por invitado (v12.44.820 incluye custom fields, plus-ones, fotos, transacciones) |
| Consentimiento granular | ✅ `consent_logs` por tipo (data_treatment, sensitive_data, plus_one_declaration, platform_tos) con texto+hash+IP+UA |
| Notificación de brechas | 🟡 declaración en la política (§6, art. 17.8 Ley 1581); falta protocolo escrito formal |
| DPO / canal de privacidad | 🟡 canal ARCO declarado en plantilla; falta designación formal (L-0, operador) |
| Evaluación de impacto (DPIA) | ❌ No hay proceso formal |
| Registro de actividades de tratamiento (RAT) | 🟡 `data_classification` existe y seeds automáticos; RAT documental completo pendiente |
| Clasificación de datos | ✅ tabla `data_classification` con seeds (dietary_notes marcado SENSIBLE desde v12.44.820) |
| Cifrado en reposo (BD) | ❌ SQLite sin SQLCipher (riesgo aceptado: cifrado a nivel disco/LUKS recomendado en el VPS) |
| Cifrado de backups | ✅ v12.44.820: gzip + AES-256-GCM (`BACKUP_ENCRYPTION_KEY`) + verificación de restauración (`scripts/verify-backup-restore.js`) |
| Credenciales de terceros | ✅ v12.44.820: Twilio cifrado en settings (migración automática); SMTP/IMAP ya lo estaba |
| Retención de datos | ✅ v12.44.820: política por tabla (consentimientos protegidos, auditoría 730 días, transacciones fiscales intocadas) |
| DLP (Data Loss Prevention) | ❌ No hay prevención automática de pérdida en exportaciones |
| Máscara de datos en UI | 🟡 kiosco enmascara email; resto de la UI muestra datos completos (rol-based) |
| Auditoría de lectura de datos | ✅ `data_access_log` registra export/erasure/accesos confidenciales |

---

## 4. Deteccion y Respuesta 🟡 PARCIAL

| Documento dice | Nosotros |
|---|---|
| Visibilidad runtime IA | ❌ No existe |
| Deteccion basada en comportamiento | ❌ No existe |
| Proteccion datos en tiempo real | ❌ No hay DLP |
| Respuesta automatizada | ❌ No existe |
| Integracion SOC/SIEM | ❌ No existe |

### Lo que SI tenemos

| Componente | Archivo | Detalle |
|---|---|---|
| Health checks | `/home/carlosh/Check/src/routes/version.routes.js:18-95` | `/api/health`, `/api/health/redis`, `/api/health/full` |
| Monitoreo de emails | `/home/carlosh/Check/database.js:696-727` | Tablas `email_logs` y `email_queue` con reintentos |
| Webhook status tracking | `/home/carlosh/Check/src/utils/webhooks.js:177-202` | Resultados de envio con exito/fallo |
| Logging de errores global | `/home/carlosh/Check/server.js:324-355` | Logea IP, path, method por error |
| Prevencion de fuerza bruta | `/home/carlosh/Check/server.js:176-183,201-206` | Rate limit estricto en login, signup, password-reset |
| Deteccion de path traversal | `/home/carlosh/Check/src/routes/index.js:70-78` | Bloqueo y log de intentos |

### Lo que NO tenemos

| Aspecto | Impacto |
|---|---|
| Deteccion de anomalias en IA | No hay monitoreo de patrones anomalos (prompts inusuales, volumenes anormales) |
| SIEM / Monitoreo centralizado | No hay integracion con SIEM ni exportacion de logs |
| Alertas automatizadas | No hay sistema de alertas para eventos de seguridad |
| Deteccion de inyeccion de prompts | No hay validacion de prompts contra inyeccion |
| Rate limiting por usuario | Los rate limiters son por IP, no por usuario autenticado |
| Deteccion de account takeover | No hay deteccion de accesos desde ubicaciones inusuales |
| Incident response plan | No hay documentacion de procedimientos de respuesta a incidentes |
| Threat intelligence | No hay feeds de amenazas ni integracion con bases de datos de vulnerabilidades |

---

## 5. Red Teaming 🟡 PARCIAL

| Documento dice | Nosotros |
|---|---|
| Inyeccion de prompts | ❌ No existe |
| Filtracion de datos | ❌ No testeado |
| Manipulacion de salida | ❌ No testeado |
| Uso indebido de complementos | ❌ No testeado |
| Validacion comportamiento agentes | ❌ No existe |

### Lo que SI tenemos

| Componente | Archivo | Detalle |
|---|---|---|
| Tests de validacion Zod | `/home/carlosh/Check/tests/security.test.js` | 25+ tests de schemas de validacion |
| Tests de helpers de seguridad | `/home/carlosh/Check/tests/helpers.security.test.js` | Sanitizacion, SQL injection, path traversal |
| Tests de CSRF middleware | `/home/carlosh/Check/tests/middleware.test.js` | Allowed origins, GET/POST, paths |
| Tests de logger sanitization | `/home/carlosh/Check/tests/security.test.js:8-79` | Redaccion de passwords, tokens |
| Validacion de entrada con Zod | `/home/carlosh/Check/src/security/validation.js` | Schemas para login, signup, eventos, invitados, etc. |

### Lo que NO tenemos

| Aspecto | Impacto |
|---|---|
| Tests de penetracion | No hay pruebas automatizadas (OWASP ZAP, etc.) |
| Red teaming para IA | No hay pruebas adversariales de modelos (jailbreaking, prompt injection, data poisoning) |
| Validacion de modelos de IA | No hay evaluacion de sesgo, precision o robustness |
| Fuzzing de API | No hay tests de fuzzing en endpoints |
| Dependency scanning | No hay escaneo automatizado de vulnerabilidades en dependencias |
| SAST/DAST | No hay analisis estatico (SAST) ni dinamico (DAST) |
| Security hardening tests | No hay tests de configuracion de headers, CSP, CORS |
| Pruebas de carga/estres | No hay pruebas de resistencia contra DoS/DDoS |

---

## Features Planificadas (FASE S)

### [FS-01] Shadow AI Detection & Governance

| Campo | Valor |
|---|---|
| **Prioridad** | 🔴 Alta |
| **Dependencias** | Ninguna |
| **Inspiracion** | `docs/SECURITY_IA.md` + PDF CrowdStrike |
| **Complejidad** | M |

**Descripcion:** Detectar y gobernar el uso de IA no autorizada (Shadow AI) en el entorno:
- Inventario de modelos/agentes de IA en uso
- Deteccion de extensiones de navegador y herramientas SaaS con IA
- Politicas de uso aceptado de IA
- Panel de gobernanza con listado de sistemas de IA detectados

**Backend:**
- Endpoint `GET /api/security/ai/inventory` — listar sistemas de IA detectados
- Endpoint `POST /api/security/ai/policies` — gestionar politicas de uso

**Frontend:**
- Panel "Seguridad IA" en configuracion global
- Tabla de inventario con tipo, modelo, datos que procesa, riesgo

**Criterios de Aceptacion:**
- [ ] Inventario visible de sistemas de IA en el entorno
- [ ] Politicas de uso aceptado configurables
- [ ] Alertas cuando se detecta IA no autorizada

---

### [FS-02] AI Compliance & Data Governance

| Campo | Valor |
|---|---|
| **Prioridad** | 🟡 Media |
| **Dependencias** | Ninguna |
| **Inspiracion** | `docs/SECURITY_IA.md` + Ley de IA UE |
| **Complejidad** | M |

**Descripcion:** Implementar controles de cumplimiento normativo y gobernanza de datos para IA:
- Clasificacion de datos por sensibilidad (publico, interno, confidencial, restringido)
- Etiquetado de campos PII/SPI en BD
- Derecho al olvido (endpoint de eliminacion de datos personales)
- Portabilidad de datos (exportacion en formato estandar)
- Logs de acceso a datos (auditoria de lecturas, no solo escrituras)

**Cambios en BD:**
- Tabla `data_classification` (table_name, column_name, classification, notes)
- Columna `data_classification` en metadata de tablas
- Endpoint `DELETE /api/guests/:id/personal-data` — derecho al olvido
- Endpoint `GET /api/guests/:id/export` — portabilidad

**Criterios de Aceptacion:**
- [ ] Campos PII identificados y etiquetados en BD
- [ ] Usuario puede solicitar eliminacion de sus datos
- [ ] Exportacion de datos personales en JSON
- [ ] Logs de acceso a datos sensibles (lectura)

---

### [FS-03] AI Detection & Response (AIDR)

| Campo | Valor |
|---|---|
| **Prioridad** | 🔴 Alta |
| **Dependencias** | FS-01 (inventario de IA) |
| **Inspiracion** | `docs/SECURITY_IA.md` |
| **Complejidad** | XL |

**Descripcion:** Sistema de deteccion y respuesta para interacciones con IA:
- Monitoreo de prompts y respuestas de LLM
- Deteccion de inyeccion de prompts
- Rate limiting por usuario para consultas de IA
- Alertas automatizadas para comportamiento anomalo
- DLP para datos sensibles en prompts/salidas

**Backend:**
- Middleware de validacion de prompts contra inyeccion
- Endpoint `POST /api/ai/chat` — con logging y deteccion
- Endpoint `GET /api/security/ai/logs` — consultas de IA registradas
- Sistema de alertas: `POST /api/security/alerts`

**Criterios de Aceptacion:**
- [ ] Prompts validados contra inyeccion antes de enviar a LLM
- [ ] Logs de todas las consultas de IA con usuario, prompt, respuesta
- [ ] Alertas configuradas para comportamiento anomalo
- [ ] Datos sensibles enmascarados en logs

---

### [FS-04] AI Red Teaming

| Campo | Valor |
|---|---|
| **Prioridad** | 🟡 Media |
| **Dependencias** | FS-01, FS-03 |
| **Inspiracion** | `docs/SECURITY_IA.md` + MITRE ATLAS + OWASP Top 10 LLM |
| **Complejidad** | M |

**Descripcion:** Pruebas de seguridad adversarial para sistemas de IA:
- Tests automatizados de inyeccion de prompts
- Pruebas de filtracion de datos
- Validacion de comportamiento de agentes
- Escaneo de dependencias (npm audit en CI)
- Tests de hardening (headers CSP, CORS, etc.)

**Tests:**
- `tests/ai/` — carpeta nueva con tests de seguridad de IA
- Tests de jailbreaking, prompt injection, data exfiltration
- Integracion con `npm audit` en CI

**Criterios de Aceptacion:**
- [ ] Tests de inyeccion de prompts pasan
- [ ] Tests de filtracion de datos pasan
- [ ] npm audit sin vulnerabilidades criticas
- [ ] Tests de hardening de headers pasan

---

## Referencias

- `/home/carlosh/Check/securing-ai-systems-a-playbook-for-security-leaders-es-es.pdf` — Documento original de CrowdStrike
- `MITRE ATLAS` — https://atlas.mitre.org/
- `OWASP Top 10 LLM` — https://owasp.org/www-project-top-10-for-llm-applications/
- `OWASP Top 10 Agentic` — https://genai.owasp.org/


---
### Actualización 2026-09-06 (v12.44.815)
- Kill-switch `ai_enabled` ENFORCED en getAiResponse() (antes nunca se consultaba).
- Instalaciones frescas: `ai_enabled='0'` por defecto (opt-in). BDs existentes: el admin decide vía API ai-security (ADMIN).
