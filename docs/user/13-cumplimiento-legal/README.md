# 13 — Cumplimiento Legal (Fase L, v12.44.818-819)

Guía de las funciones de protección de datos (Ley 1581 de 2012) incorporadas en
v12.44.818 y ampliadas en v12.44.819 (secciones 8 y 9).
Base de análisis: `docs/LEGAL/` (informe ejecutivo, marco normativo y modelo de evidencias).

## 1. Consentimiento en el registro público (invitados)

- El checkbox **"Acepto la política de tratamiento de datos personales"** ahora se valida
  **en el servidor**: si el evento exige acuerdo (`reg_require_agreement`) y el invitado no lo
  marca, el registro se rechaza aunque manipulen la página.
- **Queda prueba de la autorización**: texto de la política aceptado (con hash de versión),
  fecha/hora, IP y navegador, guardados en el registro de consentimientos del evento.
- **Acompañantes (plus-ones):** al añadir acompañantes aparece una declaración
  ("Declaro que cuento con la autorización de mis acompañantes…") obligatoria. Cada
  acompañante recibe, si hay SMTP configurado, un email de aviso con canal de salida.

## 2. Aceptación de Términos al solicitar cuenta (organizadores)

- El formulario "Solicitar Cuenta" ahora exige aceptar los
  [Términos](/legal/terminos) y la [Política de Privacidad](/legal/privacidad).
- La aceptación queda registrada con fecha, IP y versión del documento.
- Cada usuario puede descargar sus datos y consentimientos desde
  `GET /api/me/export` (portabilidad, Ley 1581 / GDPR).

## 3. Declaración de autorización al importar datos (¡la más importante!)

Cuando importas tu base de invitados (Excel/CSV/Sheets), la plataforma te pide marcar:

> *"Declaro que cuento con la **autorización previa de los titulares** de estos datos
> personales para su tratamiento (Ley 1581 de 2012)."*

- Sin esa marca, la importación **no se ejecuta**.
- Cada importación queda **auditada**: quién, cuándo, qué archivo, cuántos registros.
- Este registro es tu defensa (y la de Check Pro) ante una queja de un titular o la SIC:
  demuestra que la plataforma exigió la garantía en cada importación.

## 4. Kiosco de auto-registro y su clave (v12.44.854)

El **kiosco** es la tablet en la puerta: el asistente se busca por nombre o escanea su
código QR y queda registrado su ingreso. Como esa tablet se usa sin iniciar sesión, el
kiosco va protegido con una **clave propia de cada evento** que viaja dentro del enlace.

**Cómo se usa (desde la v12.44.854 hay una tarjeta para eso):**

1. Abre el evento → **Configuración del Evento** → pestaña **Ajustes**.
2. Bajo el enlace de registro está la tarjeta **"Kiosco de auto-registro"**, con el
   enlace ya preparado: `…/html/pages/kiosk.html?eid=<ID>&kt=<CLAVE>`.
3. Pulsa el botón de **copiar** y pégalo en el navegador de la tablet. La tablet
   recuerda la clave; no hace falta volver a pegarla.
4. El botón de **abrir** levanta el kiosco en otra pestaña para probarlo.

> **Novedad de la versión 12.44.858.** El enlace de esa tarjeta estaba roto: apuntaba a
> `…/kiosk.html?event=…`, una dirección que ya no existe, así que al abrirlo aparecía la pantalla
> de acceso en vez del kiosco (y la página del kiosco no entendía el nombre del parámetro). Ahora
> lleva a la dirección que sirve de verdad el kiosco. Si copiaste el enlace antes de esta versión,
> vuelve a copiarlo: el antiguo no funciona.

**Renovar la clave** (botón ↻): genera una clave nueva. Úsalo si el enlace se filtró o
al prestárselo a alguien que ya no debe entrar. Las tablets que quedaron con el enlace
anterior dejan de funcionar y hay que abrirles el enlace nuevo.

**Eventos creados antes de esta versión.** Nacen sin clave: su kiosco está abierto a
cualquiera que conozca el id del evento (que viaja en los enlaces y QR). La tarjeta lo
avisa con un recuadro ámbar — pulsa **renovar clave** para cerrarlo. Los eventos nuevos
y las copias ya traen su propia clave.

Mientras el evento tenga clave, las búsquedas y los registros de entrada sin ella se
rechazan. Los correos nunca se muestran completos en el kiosco (aparecen `j***@dominio`).

Los administradores pueden activar el modo estricto (kioscos sin clave = bloqueados,
incluidos los eventos antiguos) con la variable de entorno `KIOSK_TOKEN_MODE=strict`.

## 5. Emails masivos con fuente de datos y baja (Ley 1335)

Toda campaña de email incluye, si la plantilla no trae su propio enlace de baja,
un pie legal: **por qué recibes este mensaje** (fuente de los datos), derecho de ARCO y
enlace **"No quiero recibir más mensajes"**. Los destinatarios dados de baja siguen
excluidos de los envíos.

Desde la v12.44.854 el enlace de baja **pide confirmación**: al abrirlo aparece una
página con el botón "Confirmar baja" y el asistente sale de las listas solo si lo pulsa.
Antes bastaba con abrir el enlace, y los revisores de seguridad del correo (Outlook
SafeLinks y similares) lo abren solos: la gente quedaba dada de baja sin querer.

Las campañas ahora sacan sus destinatarios de la base de datos del evento, también
cuando el evento tiene una base propia (antes en ese caso salían a cero personas).

## 6. Documentos legales públicos

Rutas públicas con plantillas listas para completar (marcadas como PLANTILLA —
validar con abogado antes del uso definitivo):

- `/legal/terminos` — Términos y Condiciones del servicio
- `/legal/privacidad` — Política de Tratamiento de Datos Personales
- `/legal/cookies` — Política de cookies y almacenamiento local

**Editar los textos desde el panel (arreglado en v12.44.859).** En
**Sistema → Legales** se editan la Política de Privacidad y los Términos del
Servicio con el editor de texto enriquecido, y se guardan con los botones
"Guardar Política" y "Guardar Términos". Hasta esta versión esos botones
estaban rotos (su identificador interno estaba mal escrito: el texto se editaba
y **se perdía al salir de la pantalla**) y lo que se guardaba no reaparecía al
volver a abrir el editor ni en los modales legales del acceso. Ahora el guardado
va por la ruta propia (`PUT /api/settings/legal`), tras guardar la vista se
recarga con lo guardado, y los modales legales muestran siempre el texto más
reciente.

## 7. Export de consentimientos (panel de compliance)

En Compliance → Consentimientos: `GET /api/compliance/consent/<eventId>/export`
descarga un **CSV con la evidencia de autorización** de todos los registrados del evento
(fecha, tipo, aceptación, nombre, email, IP, texto+hash de la política). Úsalo como
expediente ante una queja o auditoría.

## 8. Verificación anti-robots en el registro público (v12.44.819)

El formulario de registro de invitados muestra ahora un **desafío matemático
anti-bots** ("Verificación anti-robots: 4 × 7 + 2 = ?"). Es obligatorio y se valida
**en el servidor** (`POST /api/public-register` rechaza el registro sin solución
válida); cada desafío es de un solo uso y expira a los 5 minutos. Tras un intento
fallido el desafío se renueva automáticamente. La generación está limitada por IP
(30 desafíos cada 10 minutos): si un visitante la agota, debe esperar unos minutos.

## 9. Mis datos: portabilidad y borrado de cuenta (v12.44.819)

En **Sistema → Cuenta** hay una tarjeta "Mis Datos (Ley 1581)" con dos botones:

- **Exportar mis datos**: descarga un JSON con tu perfil y tus consentimientos
  (`GET /api/me/export` — portabilidad, Ley 1581 / GDPR).
- **Eliminar mi cuenta**: pide tu contraseña y escribir **ELIMINAR** como
  confirmación. El borrado **anonimiza** tus datos de forma irreversible (email
  sustituido por un identificador no atribuible, nombre y teléfono fuera,
  contraseña inutilizable) y la cuenta queda inaccesible al momento. La evidencia
  de consentimientos y bitácoras se conserva por deber legal (Ley 1581). Las
  cuentas **ADMIN no pueden autodestruirse**: un administrador solo puede ser
  eliminado desde la gestión de usuarios por otro administrador.

## 10. Novedades v12.44.820 (cierre de parciales)

### Cambio de correo con confirmación (C-8)
Al cambiar el email en **Sistema → Perfil**, el sistema ya no lo aplica de
inmediato: envía un enlace de confirmación al correo NUEVO (vence en 24 horas).
Solo cuando el titular confirma desde su buzón se hace el cambio. Esto evita que
alguien apunte la cuenta a un correo ajeno.

### Edad mínima por evento (C-11)
En la configuración del evento puedes definir una **edad mínima**
(`reg_min_age`). El formulario público mostrará el campo "Edad" y el backend
rechazará registros de menores sin autorización. La política de privacidad
incluye ya la cláusula de menores y las advertencias de las Leyes 679/1336.

### Datos de salud con consentimiento propio (C-4)
Si un invitado declara alergias/restricciones alimentarias, se registra un
consentimiento **separado** de tipo `sensitive_data` (art. 6, Ley 1581: dato
sensible). Visible en el panel de compliance y en el export CSV.

### Retención por tabla (C-9)
La limpieza de datos antiguos **ya no borra los consentimientos**: la prueba de
la autorización se conserva toda la vida de la base. La auditoría se retiene 24
meses. La política completa está en Panel compliance → Retención.

### Recuperación de contraseña endurecida (C-6)
Los códigos de 6 dígitos se guardan hasheados (irrecuperables ante robo de BD),
con máximo 5 intentos por código y ligados al email solicitado.

### Derecho al olvido completo (C-7)
Al anonimizar un invitado se limpian TAMBIÉN sus campos personalizados, sus
acompañantes, las fotos asociadas y sus transacciones (estas últimas solo se
anonimizan los datos de persona: el registro contable se conserva por DIAN).
