# STATUS_HISTORY — Check Pro

Historial detallado y fechado de sesiones. La entrada más reciente va arriba.
(Regla: el estado vivo vive en `docs/ROADMAP.md`; el detalle fechado vive aquí, nunca en `AGENTS.md`.)


---

## 2026-12-30 — Auditoría integral, Fase 6: documentación, cierre y la fecha de los eventos (v12.44.863 → v12.44.864)

Salió en **dos versiones el mismo día**. La primera (commit `9b04b56`, etiqueta `v12.44.863`) traía la documentación
puesta al día y el arreglo de las fechas de los eventos (**A39–A41**) —y **rompió el panel en producción** durante
18 minutos (**A42**). La segunda (commit `1ce291f`, etiqueta `v12.44.864`) es el arreglo urgente. Dos agentes
—one para A39 en el navegador, otro para su espejo en el servidor— y cuatro de documentación, integrados por el
principal. Evidencia en `docs/auditoria-2026-12-28/evidencia-fase6/`.

### 1. Qué se cerró

| Hallazgo | Arreglo | Prueba |
|---|---|---|
| **A39** la fecha sin hora se pintaba un día antes | Ayudante `fechaDeEvento` en el navegador: la fecha sin hora es un día de calendario (medianoche local). 20 sitios de `app.js` más las páginas de aterrizaje, portal y billete; las listas ya no inventan una hora; «Editar Evento» y «Aplazar evento» usan el criterio de los formularios | `hardening-fecha-evento` 20/20 · `validate-browser-fecha.js` 9/9 |
| **A40** el servidor entendía las fechas en hora UTC | Módulo `src/utils/fecha.js` con la zona de la aplicación (`APP_TIMEZONE`, defecto `America/Bogota`): la hora guardada sin zona es hora de reloj de esa zona. Calendario `.ics` (día sin hora → evento de día completo), PDF, certificados, recibo, asistente de chat, «hoy» de encuestas y correo, calendario del panel, sellos «Generado» | `hardening-fecha-servidor` 21/21 · visto en producción en el `.ics` del evento real (de la 1 p.m. a las 6 p.m.) |
| **A41** Google Calendar con hora de Ciudad de México | `fechasDeCalendario()` arma el rango con la zona de la aplicación; día sin hora → evento de día completo con fin exclusivo | ídem · **NO VERIFICADO** con cuenta real de Google |
| **A42** importaciones entre módulos sin versión (crítico) | Las 63 importaciones estáticas entre módulos del navegador llevan `?v=<versión>`; el bump las mantiene; jest las resuelve ignorando la versión | `hardening-modulos-version` 5/5, vista en rojo |
| Documentación | README, WORKFLOW, instalación, arquitectura, API, SDK 1.1.0, informe y plan maestro; guías de usuario (dos nuevas: espacios y Google Sheets; ocho que no figuraban en el índice, añadidas); documentos de UI Studio movidos a `docs/legacy/ui-studio/` | 176 enlaces locales revisados · variables de entorno cotejadas contra el código |

### 2. Lo que importa, contado en corto

- **La fecha sin hora.** Casi todos los eventos la tienen sin hora; el navegador la leía como medianoche UTC y en
  Colombia son las 7 de la tarde del día anterior. En la lista además se inventaba una hora.
- **El espejo en el servidor.** Produce en UTC sin zona configurada, y las fechas con hora se guardan **sin zona**
  (`2026-09-11T18:00` es «6 de la tarde en Colombia»). Todo lo que arma el servidor iba cinco horas desplazado: el
  calendario del evento real caía a la 1 p.m.; un evento de 8 p.m. salía al día siguiente en chat, PDF y
  certificados; «hoy» cambiaba de día a las 7 p.m., en pleno evento.
- **Cómo apareció A39:** mi prueba de navegador de la Fase 1 sólo comprobaba que hubiera «una fecha». **Cómo
  apareció A40:** revisé yo el trabajo del agente de A39 y consulté la base real antes de diseñar.
- **La incidencia.** La contamos en el apartado 4, que es donde toca.

### 3. Cómo se publicó y validó

- **Suite:** 77/77 · 1256 ✓ (863) → **78/78 · 1261 ✓** (864).
- **v12.44.863**, desplegada 21:06 UTC: versión servida, salud «ok», calendario del evento real corregido
  (`DTSTART:20260911T230000Z`). **A los 3 minutos la ronda destapó el panel caído** (navegador F1 y fecha en 0:
  «App is not defined»). Ronda detenida.
- **Arreglo:** comprobado antes en navegador local con la instancia del árbol (F0 20/20, fecha 9/9, F1 28/28),
  suite completa, publicado y desplegado a las 21:24 UTC. Navegador real contra producción: fecha **9/9**
  (lista «14 feb 2027» sin hora, cabecera, página de invitación y billete con el día correcto).
- **Ronda de la v12.44.864 en producción:** calendario `.ics` 2/2 (el evento sin hora, de día completo; el evento
  real, a las 6 p.m. de Colombia) · respaldos **13/13** (dos pasadas) · dirección real 9/9 · fecha en navegador
  **9/9** · API F0 34/34, F1 33/33, F2 38/38, F4 35/35 · navegador F0 20/20, F1 28/28, F2 18/18, F3 27/27, F4
  29/29 (28/29 en la primera pasada: el paso 16, la cámara simulada; 29/29 al repetirlo) · cuestionario 14/14.
- **Cierre:** evento y usuarios de prueba borrados (DELETE 200 → 404; también los dos eventos extra que crean los
  guiones de navegador); bases reales **idénticas** a la foto de antes (maestra 339 / 116 tablas; «Matrimonio de
  cami»: 978 invitados, integridad ok).

### 4. La incidencia, contada tal cual

- **Qué pasó.** Al publicar la v12.44.863 el panel dejó de arrancar en producción durante **18 minutos**
  (21:06–21:24 UTC del 30 de diciembre). Las API públicas, la página de invitación y el registro siguieron
  funcionando; lo que falló fue entrar al panel.
- **Por qué.** Los archivos de `/js` se cachean un día en el navegador y Cloudflare los guarda en su borde. El HTML
  pedía `app.js?v=12.44.863` (nuevo), pero `app.js` importaba `./src/frontend/utils.js` **sin versión**: el
  navegador recibía el `utils.js` viejo de la caché, que no tenía `fechaDeEvento` (añadida por A39), y el enlace de
  módulos falla. Mientras ese módulo no cambiaba de exportaciones, la mezcla no hacía daño: llevábamos meses con
  esta bomba puesta sin saberlo.
- **Quién tuvo el fallo en su navegador.** Cualquiera que cargara el panel entre las 21:06 y las 21:24, y quien
  lo hubiera cargado antes con `utils.js` en caché (hasta 24 horas después): la v12.44.864 lo resuelve porque
  estrena direcciones nuevas.
- **Cómo se detectó.** Por la validación en vivo, que es para lo que existe: el primer guion de navegador cayó a 0.
  **Lo que hice mal:** publiqué un cambio que añadía exportaciones a un módulo ya en caché sin cargar antes la
  página en un navegador real contra producción; sólo miré la versión servida y el `.ics`.
- **Arreglo y prevención.** v12.44.864: todas las importaciones entre módulos llevan la versión (regla escrita en
  `AGENTS.md` y `WORKFLOW.md`; prueba que lo exige). Y regla nueva en `scripts/qa/README.md`: tras un despliegue
  que toque módulos, lo primero es abrir la página en un navegador real.

### 5. Errores propios de esta fase

- **La incidencia de A42**, arriba. La más seria de toda la auditoría, y la causé yo.
- A39 se me escapó en la Fase 4: la prueba sólo comprobaba que hubiera «una fecha».
- El agente de A39 dejó rota una línea ajena a su tarea en `utils.js` (`script.integrity` donde la variable era
  `link`): vista en mi revisión del diff.
- El agente del servidor dio por «ajeno a su tarea» el único archivo en rojo de su suite completa; era el cruce
  real entre los dos agentes (`hardening-m7` ejecuta funciones de `app.js` aisladas y le faltaba `fechaDeEvento`).
- Mi especificación del fin exclusivo era ambigua (un evento de día completo con fecha de fin **con hora** saldría
  un día corto); corregido con prueba testigo.
- Escribí una expectativa confusa en la prueba 16 y la corregí antes de ejecutar; dos ediciones fallaron por copiar
  mal el texto a buscar (sin efecto); `validate-respaldos.js` marcó «mal» su paso 12 a los 5 minutos de un arranque
  (la aplicación verifica a los 15): guion corregido para distinguir «pendiente del arranque».
- Los documentos de los agentes traían cifras inventadas (suite «77 · 1.244», contraseña «10», topes «5/min»):
  cotejadas una a una contra el código.

### 6. Pendiente al cerrar el plan (no es código: decisiones del dueño y cosas sin verificar)

- **Decisiones del dueño:** M19 (plantilla de correo al crear evento), `/legal/*` sin conectar al panel, billete
  digital con identificadores sin secreto, el script que Cloudflare inyecta, claves de kiosco de los dos eventos
  reales, la cuenta `e2e-prod@test.local` (ADMIN pendiente en producción), cifrar o no las instantáneas
  `predeploy`, retirar el respaldo de emergencia en claro (A38), legal L-0/N-6 (abogado).
- **Anotado, sin tocar:** la API de campañas de correo guarda `scheduled_at` sin normalizar la zona (hoy ningún
  formulario del panel lo envía).
- **Sugerencias al laboratorio** (no son de esta auditoría): excluir `check/data/system/backups` del paquete diario
  de `vps-backup.sh`, usuario restringido para su propio arrastre, llave privada en un gestor de contraseñas.
- **NO VERIFICADO con servicios reales:** Stripe, Google, 2FA, cámara física del kiosco, Google Calendar (sólo
  pruebas unitarias del rango que se le manda). Restaurar en un servidor nuevo desde el MacBook no se ensayó de
  punta a punta.

---

## 2026-12-30 — Auditoría integral, Fase 5: respaldo fuera del servidor (v12.44.862)

Salió en **una versión** (commit `bb66839`, etiqueta `v12.44.862`), construida por dos agentes —retención,
manifiestos de huellas, verificación periódica y herramienta de restauración; arrastre al MacBook y su
instalación— e integrada por el principal. Evidencia en `docs/auditoria-2026-12-28/evidencia-fase5/`.

### 1. Qué se cerró

| Hallazgo | Arreglo | Prueba |
|---|---|---|
| A10: la carpeta de respaldos crecía sin tope | Retención por juego en cuatro pasos: antigüedad (`BACKUP_KEEP_DAYS`, 7), cantidad (`BACKUP_MAX_SETS`, 60), tamaño (`BACKUP_MAX_BYTES`, 5 GiB, sin bajar de `BACKUP_MIN_SETS`) y aviso en la bitácora si aun así se pasa. La limpieza vieja (7 días fijos, sólo por nombre) quedó retirada. | `hardening-respaldo` 31/31 |
| Nadie comprobaba que esos respaldos restauraran | La aplicación lo hace sola al arrancar (+15 min) y cada 24 h (`BACKUP_VERIFY_HOURS`): descifra, abre, comprueba integridad y deja el resultado en `check_verify_status.json`; llega a `/api/health/full` (bloque «cifrado» en aviso si falla) | ídem |
| Sin forma de notar un archivo dañado | Cada juego lleva `check_manifest_<ts>.sha256` (formato de `sha256sum`); los juegos antiguos reciben el suyo al arrancar (35 en producción) | ídem |
| A37: instantáneas previas a cada despliegue sin poda | Las 10 últimas y 30 días (`BACKUP_KEEP_PREDEPLOY`, `BACKUP_PREDEPLOY_KEEP_DAYS`); nunca la más nueva | ídem |
| Restaurar dependía de la aplicación viva | `scripts/backup/restore-backup.js <archivo.enc> <salida>`: descifra y abre sin cargar la aplicación ni la base | ídem + restauración real en producción |
| Copia fuera del servidor (decisión 5: MacBook del laboratorio) | `scripts/backup/check-backup-pull.sh` cada 3 h por temporizador del usuario: arrastra con rsync de sólo lectura (usuario `checkbak` en el servidor, encerrado en esa carpeta, sin contraseña ni sudo), verifica huellas (8 juegos por pasada, todos cada 24 h), retiene su propia copia (14 días / 10 GiB) y avisa por Telegram; también sirve sin red contra una carpeta local | `hardening-respaldo-arrastre` 22/22 |

### 2. Lo que importa, contado en corto

- **Tres capas, no una.** Aplicación cada 6 h (cifrada, con tope) → MacBook cada 3 h → paquete diario del
  laboratorio, que **ya existía** y no se tocó. La llave privada vive sólo en el MacBook.
- **Mi diagnóstico de A10 estaba incompleto.** Sólo miré `src/utils/backup.js`; el laboratorio ya respaldaba a Check
  a diario. Lo que sí era cierto: sin tope, sin comprobar que esos respaldos restauraran, y una copia diaria que
  podía omitir a Check sin avisar. Lección: antes de declarar «no hay X», mirar fuera de la aplicación.
- **La copia externa no lleva las instantáneas predeploy**, que siguen sin cifrar (decisión pendiente del dueño).

### 3. Cómo se publicó y validó

- **Suite:** **76/76 · 1225 ✓** (1 saltada).
- **Ensayo** (contenedor local con la plantilla del repo): respaldos **12/12** (23 juegos, 58 huellas bien,
  restauración real); cadena completa en local sin red: 23 juegos, 82 archivos, 58 huellas bien con `sha256sum -c`.
- **Producción** (https://chek.smarteventos.co): despliegue con ensayo en seco y real (0 líneas con error, versión
  servida 12.44.862) · respaldos **17/17** (12 del servidor y 5 del MacBook): restauración real de la base maestra y
  del evento real de 978 invitados, primera verificación automática OK en 330 ms, 36 juegos / 77 archivos / 11,2 MB /
  77 huellas bien, instantáneas predeploy 21 → 10, copia del MacBook al día con el estado del servidor en verde ·
  **9 pruebas de acceso denegado** al usuario de sólo lectura (shell, orden, sftp, scp, escribir, leer fuera, subir
  por encima, y la misma llave por la dirección pública ×2).
- **Regresión:** dirección real 9/9 · API F0 34/34, F1 33/33, F2 38/38, F4 35/35 · navegador F0 20/20, F1 28/28,
  F2 18/18, F3 27/27, F4 29/29 · cuestionario 14/14.
- **Cierre:** evento y usuarios de prueba borrados (DELETE 200 → 404); bases reales **idénticas** a la foto del
  cierre de la Fase 4 («Matrimonio de cami»: 978 invitados, integridad ok).
- Herramientas nuevas: `validate-respaldos.js`, `qa-backup.js`, `restore-backup.js`, `check-backup-pull.sh`,
  `setup-export-user.sh`, `install-pull.sh`. Guía nueva: `docs/user/07-administracion/14-respaldos.md`.

### 4. Errores propios de esta fase (ninguno tocó datos reales)

- Contrato mal pensado: di permisos 600 al manifiesto y al estado de verificación; el usuario de sólo lectura de la
  copia externa no habría podido leerlos. Corregido a 644, con prueba.
- Dos limpiezas por antigüedad a la vez (la vieja de 7 días fijos y la nueva). Retirada la vieja; mi primera prueba
  testigo pasaba por la razón equivocada (miraba el manifiesto, que la vieja no tocaba, y no los datos).
- `.gitignore` se tragó `restore-backup.js` y `qa-backup.js` (`*-backup.*`) y habría dejado fuera cinco evidencias
  (`*.log`): excepciones añadidas y evidencias renombradas a `.txt`.
- `.env.example` decía que `BACKUP_DIR` no existía; sí la lee `src/utils/webhooks.js` — camino de emergencia sin
  cifrar, nunca ejecutado en producción (A38).
- Mi prueba del aviso por Telegram destapó un fallo real en el guion del agente: comillas o `export` en el archivo
  de configuración y el aviso se perdía en silencio. Corregido.
- El borrado del evento de prueba dio 401: el token de ADMIN ya lo había revocado otro guion de la ronda. Admin
  temporal, token fresco, borrado y comprobación.
- El paso 1 del navegador de la Fase 1 falló una vez por leer la versión antes de que se pintara (carrera); 28/28 en
  dos repeticiones. Se endurece en la v12.44.863.
- **A39 se me había escapado:** mi prueba de navegador sólo comprobaba que hubiera «una fecha» y dejó pasar un día
  equivocado. Corregido en la v12.44.863.
- Al recoger el ensayo, los archivos eran del usuario del contenedor y mi `rm` no podía con ellos; un contenedor
  desechable arrancó la aplicación en vez de borrar (la imagen tiene punto de entrada propio). Detenido por su
  identificador y borrado con `--entrypoint`.
- La dirección pública del equipo del dueño se coló en el listado de la prueba del proxy; redactada antes de
  confirmar (no llegó al historial de git).

### 5. Pendiente que deja la Fase 5

- **A39** (la fecha sin hora se pinta un día antes; 24 sitios en el navegador y su espejo en el servidor) → v12.44.863.
- **A38:** camino de emergencia sin cifrar en `src/utils/webhooks.js` — retirarlo en la siguiente limpieza.
- Instantáneas predeploy sin cifrar y fuera de la copia externa — decisión del dueño.
- **NO VERIFICADO:** restaurar en un servidor **nuevo** desde la copia del MacBook de punta a punta (sí se restauraron
  juegos reales dentro del servidor y se verificaron las huellas en el MacBook).
- Sugerencias al laboratorio (no son de esta auditoría, no se tocaron): excluir `check/data/system/backups` del
  paquete diario de `vps-backup.sh` (ahora lo cubre el arrastre cada 3 h), un usuario restringido para su propio
  arrastre y guardar la llave privada en un gestor de contraseñas.
- Sigue todo lo de la Fase 4 (M19, `/legal/*`, billete digital sin secreto, script de Cloudflare, `e2e-prod@test.local`,
  claves de kiosco de los eventos reales).

---

## 2026-12-30 — Auditoría integral, Fase 4: esquema, bitácora, frontal y residuos (v12.44.859 → v12.44.861)

Salió en **tres versiones**, cada una por lo que apareció al validar la anterior **en vivo en producción**. La
primera (commit `a75bc2a`, etiqueta `v12.44.859`) con lo previsto en el plan, construido por seis agentes por dominio
(paquetes con archivos dueños, estado en `docs/auditoria-2026-12-28/fase4/`) e integrado por el principal. La segunda
(`8b7d342`, `v12.44.860`) con **A34 y A35**; la tercera (`157177e`, `v12.44.861`) con **A36**. Evidencia en
`docs/auditoria-2026-12-28/evidencia-fase4/`.

### 1. Qué se cerró

| Hallazgo | Arreglo | Prueba |
|---|---|---|
| M16/A15/A16 esquema | `initSchema` crea lo que falta en una base antigua; la general no acumula huérfanos de eventos con base propia; seeds en un sitio | `hardening-esquema` 15/15 |
| Bitácora y arranque | Lo rutinario a `debug`; sin avisos falsos de `has_own_db`; cierre con tope de tiempo en los clientes de pruebas | `hardening-bitacora` 12/12 |
| M7/M8 exports del navegador | Celdas-fórmula neutralizadas en CSV y Excel (generador de Excel en `/vendor`); nombres pintados como texto | `hardening-csv` 16/16, `hardening-m7` 65/65, `safe-html` 19/19 |
| Frontal sin pantalla | Funciones del panel (`showQR`, `showTicket`, `downloadTicket`, `shareTicketWhatsApp`); un clic = una ejecución; fuentes de Google retiradas; iconos del mapa en el repo; enlace del kiosco con su clave | `hardening-frontal` 27/27, `delegated-events` 9/9, `hardening-fuentes` 8/8, `hardening-rutas` 8/8 |
| Kiosco, networking, portal, marca | El kiosco lee el billete digital y el portal; networking por código; perfil del portal; registro con la marca del evento | `hardening-kiosco-codigos` 23/23, `networking-qr` 9/9, `hardening-networking-bd` 6/6, `hardening-branding` 17/17 |
| Álbum y residuos | Fotos optimizadas (≤1920 px, sin metadatos) **después** del permiso; SQLite no deja `-wal`/`-shm` al abrir en solo lectura | `hardening-imagenes` 8/8, `hardening-residuos-sqlite` 4/4 |
| Suite autosuficiente | Valores de prueba y carpeta temporal propia; `npm test` a secas no toca `data/` | 74/74 sobre copia limpia |
| **A29–A33** (al ejecutar) | Guardar una conexión de networking fallaba siempre (500); un evento borrado reaparecía en la lista; la foto se procesaba antes del permiso; residuos en respaldos; la suite no se bastaba sola | `hardening-networking-bd`, `-lista-eventos` 5/5, `-imagenes`, `-residuos-sqlite` |
| **A34** la dirección del cliente era un nodo de Cloudflare | Confianza en proxys por rangos (`trust-proxy.js`); topes por dirección re-dimensionados y configurables; el jugador del cuestionario deja de sondear cada 1,2 s con el canal conectado | `hardening-trust-proxy` 26/26, visto fallar con el código viejo |
| **A35** los avisos en tiempo real del cuestionario nunca salieron | Ruta al servidor de sockets corregida en los cuatro sitios (desde v12.44.829 decía `../../socket`) | ídem (25–26) + tramas del canal en navegador |
| **A36** guardar Configuración borraba la fecha del evento | El frente rellena el campo con un valor válido; el servidor rechaza la fecha vacía (400); el historial anota lo que quedó | `hardening-fecha-evento` 10/10 + navegador real |

### 2. Los tres hallazgos que importan, contados en corto

- **A34 (alto).** El servidor confiaba en UN salto y, por delante, está Cloudflare: para la aplicación el «cliente»
  era el nodo de Cloudflare, repartido entre unos cinco. Los topes por dirección quedaban varias veces holgados y la
  auditoría guardaba direcciones de Cloudflare. Al corregirlo había que **volver a dimensionar los topes**: la
  verificación de códigos de acreditación admitía 20 por cuarto de hora por dirección y un kiosco se quedaba sin
  baliza en la persona 21; el jugador del cuestionario gastaba ~750 consultas por cuarto de hora y una sala de 14
  agotaba el tope general.
- **A35 (medio).** El aviso en tiempo real del cuestionario fallaba en silencio desde que existe; el sondeo de 1,2 s
  lo disimulaba. Sólo se vio al frenar ese sondeo en un navegador real y medir cuánto tardaba la pregunta.
- **A36 (alto).** Casi todos los eventos tienen la fecha sin hora; el campo de fecha y hora del panel la rechazaba,
  se mostraba vacío, y guardar enviaba `date: ""`. El evento perdía su fecha **y el historial decía que no había
  cambiado nada**. En la base de desarrollo del dueño, los 338 eventos tienen fecha sin hora.

### 3. Cómo se publicó y validó

- **Suite:** 72/72 · 1136 ✓ (859) → 73/73 · 1160 ✓ (860) → **74/74 · 1172 ✓** (861). Sobre copia limpia, sin `.env`
  ni `.git`: 72/72. `npm test` a secas: `data/` intacta.
- **Ensayo** (contenedor local con la plantilla del repo), por versión: 859 → API F0 34/34, F1 33/33, F2 38/38, F4
  35/35, navegador F0 20/20, F1 26/26, F2 18/18, F3 27/27, F4 29/29 · 860 → ídem + cuestionario 14/14 · 861 → ídem
  con navegador F1 **28/28** (pasos nuevos 3b/3c, con el evento de prueba en fecha sin hora).
- **Producción** (https://chek.smarteventos.co), por versión: 859 → API F4 **34/35** (el paso 26 falló: A34) · 860 →
  paso 26 ✓ (`401×10, 429, 429`), dirección real con cabecera fingida ✓, API F0/F1/F2 en verde, navegador F1 25/26
  (el mal: A36) · 861 → **dirección real 8/8, API F4 35/35, F0 34/34, F1 33/33, F2 38/38, navegador F1 28/28, F0
  20/20, F2 18/18, F3 27/27, F4 29/29, cuestionario 14/14**.
- **Cierre:** evento y usuarios de prueba borrados (DELETE 200 → 404; archivo de su base retirado); bases reales
  **idénticas** antes de la fase y al cerrar («Matrimonio de cami»: 978 invitados, integridad ok).
- Herramientas nuevas: `validate-proxy.js` (dirección real), `validate-browser-quiz.js` (partida real con tres
  jugadores), `validate-api.js` con `QA_CONTAINER` y un reintento sólo ante error de red; la compuerta de `deploy.sh`
  trabaja sobre una carpeta temporal (antes abría `data/` del desarrollador).

### 4. Errores propios de esta fase (ninguno tocó datos reales)

- El guion de despliegue abortó dos veces en el primer despliegue (una variable `$SSH` nunca definida; un filtro sin
  coincidencias con `pipefail`): producción quedó ~4 minutos con archivos nuevos en disco y el proceso anterior, sin daño.
- Falsa alarma mía: «151 bases sin cuerpo» por comparar `id.db` con `id` (y pedir `stat` de `<id>.db.db`). Eran
  302 borradores `-wal`/`-shm` que SQLite recogió.
- Primera versión de `trust-proxy.js` con la lista de Cloudflare vacía y una función que no existe en Node 22 (`getRules`); corregida antes de confirmar.
- Los dos guiones de validación de la fase necesitaron nueve correcciones; el de despliegue, tres más al paso del tiempo.
- Al cerrar: la primera ubicación de `valorFechaHora` quedó **anidada** dentro de `initApp()` (sintaxis válida,
  `node --check` en verde; falló en el navegador del ensayo con «is not defined»). Movida a primer nivel y prueba que lo impide.
- Abrí la base de desarrollo en solo lectura «para mirar» y dejé sus residuos; al recogerlos vi que la **compuerta de
  `deploy.sh` llevaba abriendo esa base** en cada despliegue. Base íntegra (integridad ok, 338 eventos, 112 usuarios,
  ninguna anotación de cambios ese día); compuerta corregida.
- `validate-api.js` mandaba a producción la preparación del invitado de prueba aunque corriera en el ensayo (SSH fijo):
  inofensivo (invitado inexistente), corregido con `QA_CONTAINER`.
- Escribí en el acta «validate-proxy 5/5» **antes** de correr ese guion en producción; corregido a 8/8 al tener la salida.
- Usé la dirección pública del equipo del dueño como «visitante de ejemplo» en una prueba que ya está en GitHub
  (`8b7d342`); sustituida por una de documentación en `157177e` (el historial de git la conserva).
- Depurando A36 dejé 8 pre-registros pendientes en el evento de ensayo (hizo fallar un paso de contador; limpiados por la API).
- Gazapos: un bucle de espera con comillas mal que se quedó girando; tres guiones sueltos con errores míos de arnés; el mensaje del commit `157177e` dice «reintelo».

### 5. Pendiente que deja la Fase 4

- M19 (plantilla de correo al crear evento), `/legal/*` sin conectar al panel, billete digital con identificadores sin secreto: decisiones del dueño.
- `guest.sessions` se sigue leyendo de la base general (vacío en eventos con base propia) → Fase 6 o siguiente barrido.
- B5: ≈170 avisos de estilo (limpieza continua). La cámara fingida del ensayo es intermitente (pasa al repetir).
- El script que Cloudflare inyecta en producción (decisión del dueño sobre su Cloudflare).
- **NO VERIFICADO con servicios reales:** Stripe, Google y 2FA; lectura del kiosco con cámara física.
- Al dueño, sin respuesta hasta ahora: `e2e-prod@test.local` como ADMIN pendiente en producción; los dos eventos reales sin clave de kiosco.
- La configuración de fail2ban del proxy del servidor (archivos `custom/` de nginx-proxy-manager) no es de esta auditoría y no se tocó.

---

## 2026-12-29 — Auditoría integral, Fase 3: dependencias, imagen y librerías auto-alojadas (v12.44.858)

Salió en **dos partes dentro de la misma versión**. La primera (commit `a0a2571`, etiqueta `v12.44.858`) con tres
agentes en paralelo (puerto y arranque · dependencias · librerías auto-alojadas y versionado); la segunda (commits
`516084e` y `f8eb2be`) con lo que apareció al validar la primera **con navegador en producción** (hallazgo A27),
un agente para el mapa, el editor de texto y la captura de imagen, y el principal para el resto. Evidencia en
`docs/auditoria-2026-12-28/evidencia-fase3/`.

### 1. Qué se cerró

| Hallazgo | Arreglo | Prueba |
|---|---|---|
| C4 dependencias con avisos | **16 avisos de producción (1 crítica, 11 altas, 4 moderadas) → 0**; `googleapis` 140 → 191; tres versiones forzadas (`unzipper`, `glob` de swagger-jsdoc, `uuid`). Con las herramientas de desarrollo quedan 22, todos de la cadena de pruebas y fuera de la imagen | `npm audit --omit=dev`: found 0 vulnerabilities |
| M12 imagen de una sola etapa | Dos etapas (`deps` con python3/make/g++; `runtime` node:22-slim con solo `node_modules` de producción); comprobación dentro de la imagen de 8 librerías (sharp con imagen real) y de que NO hay jest/playwright/eslint/supertest ni compiladores. **2,26 GB → 1,04 GB** | construcción local y en el servidor; `imagen-local-…` |
| M4 puerto que cambia solo | En contenedor, puerto fijo (el de la plantilla) y fallo claro si está ocupado; fuera de contenedor se conserva la búsqueda de puerto libre. `server.js` ya no arranca nada al cargarlo con `require` | `hardening-port` 14 |
| M6 librerías de terceros por CDN | **Nueve librerías en `public/vendor`** con licencia y procedencia, huella sha512 de los paquetes cotejada con el registro de npm: sweetalert2, jsPDF, autoTable, qrcode-generator, html5-qrcode, qrcodejs, leaflet (con sus iconos), quill y html2canvas. `/vendor` servido sin listados; `.dockerignore` deja viajar las licencias; `.gitattributes` guarda el vendor byte a byte | `hardening-vendor` 6 · `hardening-qr` 20 · servidor real 11 |
| B6/B5 varias plantillas de despliegue | Una sola: `docker-compose.yml` (puerto solo en `127.0.0.1`, usuario 10001, límites, secretos por `.env`); las antiguas retiradas a `docs/legacy/deploys/` y fuera del servidor | `deploy.sh` (nunca la copia) |
| A23 (nuevo) | Una base general creada desde cero no tenía `sessions.stream_url` (crear o editar una sesión respondía 500) | `initSchema` la crea; `hardening-fase3-integracion` 7/7, vista fallar |
| A24 (nuevo) | Sin `REDIS_HOST` la app intentaba `localhost:6379` «por si acaso» (usaba el Redis de otro proyecto); cargar `server.js` con `require` arrancaba el planificador de respaldos | Redis solo si está configurado; el planificador arranca con el servidor · servidor real A24, A24-b |
| A25 (nuevo) | **El enlace del kiosco de la tarjeta de Ajustes abría la pantalla de acceso** (`/kiosk.html?event=…` no existe; la página lee `eid`). La API daba la misma pista errónea | Enlace real en el panel y en la API (`kioskUrlHint`); servidor real A25-1/2/3; visto en producción antes (acceso) y después (kiosco) |
| A26 (nuevo) | El código QR del registro apuntaba a `/register.html` (no existe) | Apunta a `/registro.html?event=…` |
| **A27 (nuevo, crítico)** | **Dos librerías pedidas a direcciones que no existen, el código del billete encargado a un tercero y la cámara prohibida.** `kiosk.html` pedía `html5-qrcode@2.3.8/dist/…` (404): el lector de cámara del kiosco nunca cargó. `ticket.html` pedía `qrcode@1.5.3/build/…` (404): sin librería, el billete pedía la imagen del código a `api.qrserver.com` con el identificador del asistente —pasaba siempre—. El panel no cargaba generador (credenciales en blanco). Y el servidor decía `camera=()` en todas sus páginas | Seis librerías más en `/vendor`; `js/modules/check-qr.js` con la misma firma que el código esperaba; el tercero retirado; el kiosco avisa si no hay lector o cámara; cámara permitida **solo** en el kiosco y el portal (`src/middleware/csrf.js`); política de contenido sin jsDelivr · `hardening-qr` 20/20, vistas morder · navegador F3 16–26 |
| — | `tests/setup.test.js` fallaba al azar 1 de cada 30 segundos (código 2FA generado fuera de la ventana admitida) | Corregido; demostrado con reloj simulado (antes 1/30, ahora 0/30) |

### 2. Cómo se publicó y validó

**Primera parte.** Suite 54/54 · 849 ✓ → commit + etiqueta → en el servidor, con la app corriendo: respaldar y
copiar los cuatro archivos de la construcción → `docker compose build` (530 s) → `deploy.sh … --sin-reiniciar`
→ recrear el contenedor con el volumen de dependencias renovado (sano a los ~58 s). Sobre el contenedor definitivo
en local: API F1 33/33, F2 38/38, navegador 20/20, 26/26, 18/18, 16/16.

En producción, primera pasada (16:57–17:20): API F0 **34/34**, F1 **33/33**, F2 **38/38**; navegador F1 **26/26**,
F2 **18/18**; F0 **19/20** y F3 **15/16**. Los «mal»: dos eran de los guiones (clave renovada por la propia prueba;
espera que daba por bueno «Cargando evento…»), corregidos; y el tercero abrió el hallazgo A27 al mirar la red de la
página del kiosco.

**Segunda parte.** Suite **55/55 · 869 ✓** (repetida tras los últimos cambios); sobre copia limpia 52/55, los tres
rojos leídos uno a uno (dos pruebas viejas que asumen `./data`, y la del reloj). Sobre el contenedor de ensayo:
navegador F3 **27/27** (1.ª pasada 23/27: reveló la cámara prohibida) y F0 **20/20**. Dos commits sin etiqueta
nueva → `deploy.sh 12.44.858 HEAD --dry-run` → real (35 archivos, 0 huellas distintas, sano a los ~54 s, 0 errores de
arranque; sin reconstruir imagen).

En producción, segunda pasada (18:10–18:26): API F0 **34/34**, F1 **33/33**, F2 **38/38**; navegador F3 **27/27**,
F0 **20/20**, F1 **26/26**, F2 **18/18**. Visto en vivo: el billete dibuja su código y **ese código se lee con el
lector**; la página del billete solo habla con las fuentes de Google; el kiosco carga el lector, el servidor le deja
usar la cámara, la cámara arranca y **registra una entrada de verdad** (respuesta 200); consola con **0 avisos de la
aplicación**.

Limpieza: evento de prueba y tres usuarios borrados por identificador; 0 filas huérfanas en 51 tablas; 0 archivos
huérfanos; foto final igual a la previa salvo la versión; contenedor `running healthy`.

### 3. Errores propios de esta fase (ninguno tocó datos reales)

- **La imagen anterior no se conservó**: se construyó la nueva con la misma etiqueta antes de guardar la vieja y el
  almacén del servidor la retiró. Sin vuelta atrás instantánea; sí por reconstrucción desde los respaldos
  (verificados). `rebuild-image.sh` guarda ahora la imagen en uso y aborta si no puede.
- El guion automático de reconstrucción se detuvo por una «ñ» en un nombre de variable y por pedir la versión nueva
  antes de cambiar el contenedor; ese cambio se hizo a mano. Guion corregido y su ensayo probado.
- El mensaje del commit `a0a2571` dice «38 avisos → 0»; en solo producción eran **16 → 0** (38 incluía herramientas
  de desarrollo, que quedan en 22).
- `deploy.sh` retiró dos plantillas viejas sin `sudo` (quedaron en el servidor) y avisó en falso al final del segundo
  despliegue (comparaba la versión con «HEAD»); el respaldo del paso 1 intentaba copiar archivos aún inexistentes.
  Todo corregido; las plantillas se retiraron a mano tras comprobar el respaldo.
- Los cinco iconos del mapa no entraron en el commit `516084e` (`.gitignore` ignora todos los `*.png`); se vio en el
  ensayo del despliegue, antes de publicar el arreglo (`f8eb2be`).
- Gazapos de guion: un método llamado como estático siendo de instancia, un vídeo de prueba con el código demasiado
  grande y una carrera contra un lector que lee en menos de un segundo (resuelto con un observador dentro de la página).

### 4. Pendiente que deja la Fase 3

- **A28 (Fase 4):** el kiosco solo entiende el código QR de la credencia impresa; no el del billete digital
  (`{"g":…,"e":…}`) ni el que genera el servidor para el portal (`/api/guests/by-id/<id>`).
- Fase 4: las **fuentes de Google** son lo único que sigue viniendo de fuera; funciones del panel **sin ventana ni
  botón** (`showQR`, `showTicket`, `downloadTicket`, `shareTicketWhatsApp`); el script que Cloudflare inyecta en
  producción y la política de contenido bloquea; «Jest did not exit» al final de la suite; ruido de arranque
  `[SEED] Error creando politica IA`; `googleapis` ocupa 241 MB; `DEPLOY_WEBHOOK_SECRET` ausente; **suite
  autosuficiente** (`functionality-audit` D5 y `backup-restore` asumen `./data`; varias pruebas dejan datos de prueba).
- **NO VERIFICADO con servicios reales:** Stripe, Google (ahora `googleapis` 191; los clientes se construyen y cargan
  en la imagen) y 2FA con aplicación auténtica.
- Al dueño, sin respuesta hasta ahora: `e2e-prod@test.local` sigue como ADMIN pendiente en producción; los dos eventos
  reales no tienen clave de kiosco.

---

## 2026-12-29 — Auditoría integral, Fase 2: correo y cuentas (v12.44.857)

Cuatro agentes en paralelo con archivos dueños (acceso y registro · encuestas · clientes y Google · pagos) y el
agente principal integrando, que cruzó cada paquete con la instalación real y **lo probó en navegador**. Commit
`b8562e9`, etiqueta `v12.44.857`. Evidencia en `docs/auditoria-2026-12-28/evidencia-fase2/`.

### 1. Qué se cerró

| Hallazgo | Arreglo | Prueba |
|---|---|---|
| M9 registro sin protección | desafío anti-robots obligatorio (de un solo uso), tope propio de registro (10/h por dirección), interruptor `signup_enabled` con casilla «Permitir solicitar cuenta» en Equipo (solo ADMIN), estado público `GET /api/signup/status` | `hardening-auth` 11 · API F2 1–1h · navegador A1–B5 |
| M10 acceso que delata | mismo mensaje con y sin cuenta; estado de la cuenta solo tras contraseña correcta; bloqueo por cuenta tras 8 fallos (15 min); código 2FA de un solo uso; cierre de sesión auditado como LOGOUT; recuperación con respuesta uniforme; fuera el log «Password match» | `hardening-auth` 11 · API F2 2, 2b, 10 |
| M11 límite de la API por clave | el cubo es la dirección del cliente (rotar `x-api-key` no reinicia); techo configurable; el estado de los límites vuelve a mostrar los techos | `hardening-rate-limit` 5 · API F2 3, 3b |
| R2 encuestas | quien no tiene acceso al evento recibe 403 en las 10 rutas por id; ids mal formados 400, inexistentes 404; la respuesta pública se escribe en la base del evento (antes 500) y las lecturas unen las dos bases | `hardening-surveys` 37 · API F2 5 |
| R2 clientes | mismo filtro que el listado en todas las rutas por id (404 si no es visible) | `hardening-clients-google` 17 · API F2 6 |
| R2 Google | cuentas de una empresa solo para sus miembros; un evento solo se vincula a cuenta propia o de sus empresas; arreglo del «Token expirado» (buscaba la cuenta con el id del evento) | `hardening-clients-google` 17 · API F2 7 |
| R2 pagos | checkout anterior respeta el aforo; tope en checkout y en cupón; una sola transacción pendiente por comprador; aviso de Stripe todo o nada entre las dos bases; transacciones y recibos solo con acceso al evento | `hardening-payments` 19 · API F2 8 |

### 2. Hallazgos que aparecieron al ejecutar (no estaban en la auditoría)

| ID | Hallazgo | Arreglo |
|---|---|---|
| **A22 (crítico)** | **Lo público bajo `/api/events` pedía sesión en producción desde la v12.44.848 (25-nov)**: cupón del registro, formulario previo, inicio del pago con tarjeta, ver y responder encuestas, sugerencias. Dos routers montados antes pedían sesión para todo el prefijo | Guardia compartido `src/middleware/event-public-routes.js` (sesión para todo salvo 9 rutas públicas); `hardening-public-event-routes` 21 con el montaje real; confirmado en producción antes (401) y después (200) |
| — | **«Solicitar acceso» no servía desde la pantalla**: identificador equivocado del formulario de acceso (dos tarjetas apiladas), `data-act="block"` anulaba casillas, selectores y enlaces (la de términos nunca se marcaba), y el servidor exige el nombre que el formulario no enviaba (400 siempre) | Corregido y visto en navegador (local 18/18; producción 17/18 en el listado, ver §3) |
| — | Quien crea o importa un cliente no quedaba asignado y no lo veía | El creador queda asignado · `hardening-fase2-integracion` 4/4 |
| — | Se podía crear un cliente dentro de una empresa ajena | 403 |
| — | El sorteo «poblar desde encuesta» se quedaría sin respuestas nuevas | Lee las dos bases |
| — | La casilla de registro disparaba tres avisos y tres guardados por clic | Enlazada a «change»; el patrón general queda para la Fase 4 |

### 3. Evidencia

- Local: suite **50/50 · 812 pruebas ✓** (+114); lint 0 errores; 54 routers; API F2 **38/38**; navegador F2 **18/18**;
  regresión local API F1 33/33, navegador F0 20/20 y F1 26/26.
- Producción (una pasada de cada guion por los topes): regresión API F0 **34/34**, API F1 **33/33**, navegador F0 **20/20**,
  navegador F1 **26/26**; nuevos API F2 **38/38**, navegador F2 **17 bien · 1 mal en el listado** — el «mal» es el aviso de
  consola por el 400 que la propia prueba provoca; una pasada aparte sin registros da **consola 7/7 con 0 errores propios**.
- Limpieza: evento y dos usuarios de prueba borrados; 0 filas en 51 tablas; foto final idéntica a la previa; salud ok.
- **NO VERIFICADO:** pago real con Stripe y cuentas reales de Google (simulados en pruebas).

### 4. Pendiente que deja la Fase 2

- M19 (plantilla de correo al crear evento, inerte): **decidido no tocar código**; se documenta y se retira o reconecta en la Fase 4.
- Tope de acceso compartido: 5 por minuto y 50 por 15 minutos **entre entrar, registrarse y consultar el estado**, por
  dirección; en una oficina con salida única puede molestar → valorar en la Fase 4.
- La delegación de eventos del panel ejecuta una acción enlazada por cada tipo de evento (una casilla salta tres veces por clic) → Fase 4.
- El conmutador «mostrar legales en el acceso» (`check-show-legal-login`) no existe en ninguna pantalla → Fase 4.
- Aviso «Redis set error … got undefined» en la bitácora local → revisar en la Fase 4.
- La API por clave (`/api/v1`) es de administrador: solo ADMIN crea claves; anotado en la guía.

### 5. Cómo se publicó y validó

`node scripts/bump-version.js` (856 → 857, 151 referencias) más `i18n.js` y `app-theme.js` a mano → suite completa →
`git commit` + `tag v12.44.857` + push → `scripts/qa/deploy.sh 12.44.856 12.44.857 --dry-run` → real (39 archivos,
huellas idénticas, contenedor sano a los 54 s, 0 errores de arranque) → guiones en producción en este orden: API F0,
API F1, navegador F0, navegador F1, API F2, navegador F2 → limpieza → foto final.

Errores propios de esta fase, todos sin efecto en datos: variables sin exportar y semilla incompleta al preparar la
prueba en producción (dos guiones arrancaron con token vacío y se repitieron), clave de kiosco guardada con un trozo
de JSON, y un patrón de borrado demasiado ancho que se llevó los listados de resultados del guion API F2 (la salida
queda transcripta en la evidencia). Dos agentes usaron `git stash` para comparar «sin mi cambio» mientras los demás
escribían en el mismo árbol: no dañó nada, pero queda prohibido en el README de `scripts/qa/`.

---

## 2026-12-28 — Auditoría integral, Fase 1: integridad de datos (v12.44.856)

Cuatro agentes con archivos dueños (deshacer/rehacer · borrado, conmutador, clonado y calendario ·
pre-inscripciones · panel) e integración del agente principal, que cruzó cada paquete con la instalación real.

### 1. Qué se cerró

| Hallazgo | Arreglo | Prueba |
|---|---|---|
| A1 deshacer roto | restaura el dato real (evento en la maestra, invitados en su base), campo a campo; anota quién; 404/409/403; nunca toca dueño, empresa, base ni clave de kiosco; invalida la caché | `hardening-undo` 13 · API F1 4–4e |
| A2 borrado a medias | una sola transacción: todo o nada; tablas descubiertas en la base real, hijas antes que padres, hijas con clave foránea, archivo de la base | `hardening-events` 21 · API F1 7, 7b |
| A3 aprobación de registros (carcasa) | ajuste por evento "Revisión de registros" (apagado), registro pendiente sin QR, pestaña Pre-Reg con listar/aprobar/rechazar | `hardening-prereg` 27 · API F1 6–6k · navegador 4–7e |
| A4 "Aprobar acceso" sin efecto | método con una sola confirmación y franja "Solicitudes de acceso pendientes" por fin visible en Sistema → Equipo | `app-methods` 14 · navegador 2a–2h |
| A5 conmutador de base | rutas retiradas (410) y botón "Borrar DB" eliminado del panel | `hardening-events` · API F1 2 · navegador 8 |
| Botones sin método (≈25) | rol, check-in manual, selector de grupo, PDF, legal, resumen de campaña, cabecera de Configuración… | `app-methods` 14 · page-functions 495/495 |
| M13 clon a medias | categorías, sesiones, agenda y encuestas con ids nuevos; hereda la configuración; nace con base propia y kiosco propio | `hardening-events` · API F1 5–5e, 6z |
| M1 calendario en cero | cuenta en la base de cada evento | API F1 3 |

### 2. Hallazgos que aparecieron al ejecutar (no estaban en la auditoría)

- **A19 — borrar un evento dejaba huérfanos sus consentimientos.** El arreglo del agente limpiaba una lista fija de
  tablas; en producción existe `consent_logs` (registro legal, con datos personales) y no estaba. Encontrado con un
  inventario de solo lectura del esquema de producción **antes** de publicar. El borrado ahora descubre las tablas.
- **A20 — "deshacer" cambiaba la base y la pantalla seguía igual** (el detalle del evento sale de caché). Encontrado en la
  primera ejecución del guion por API contra la instancia real. Las pruebas del agente miraban la base y daban verde.
- **A21 — el administrador no tenía aviso de pendientes ni botón para aprobarlos**: la franja se pintaba en un contenedor
  que no existe en ninguna pantalla y con clases que no están en el CSS. Encontrado con el navegador.
- **M18 — duplicar un evento perdía casi 20 ajustes** (marca, página, gafetes, mapa, pre-inscripción…). Encontrado al
  comparar las columnas reales con las que copiaba el clon.
- **M19 — el flujo "plantilla de correo al crear evento" está inerte desde hace versiones** (selector inexistente) → Fase 2.
- La guía "Usuarios y roles" estaba enlazada sin archivo → creada. Otras dos ("Espacios", "Google Sheets") → Fase 6.

### 3. Evidencia

```
suite completa (serie, datos locales)   Test Suites: 43 passed, 43 total · Tests: 698 passed, 699 total (1 saltado)   (+77 desde la Fase 0)
lint                                    0 errores · sintaxis de 23 archivos tocados OK · carga de routers GATE_OK routers=54
navegador local   (Chrome real, v856)   26 bien · 0 mal    docs/auditoria-2026-12-28/evidencia-fase1/navegador-local-12.44.856.txt
API local         (v856)                33 PASS · 0 FAIL   …/evidencia-fase1/api-local-12.44.856.txt
navegador local, regresión Fase 0       20 PASS · 0 FAIL   …/evidencia-fase1/navegador-fase0-local-12.44.856.txt
API producción, regresión Fase 0        34 PASS · 0 FAIL   …/evidencia-fase1/api-fase0-regresion-produccion-12.44.856.txt
API producción    (v12.44.856)          33 PASS · 0 FAIL   …/evidencia-fase1/api-produccion-12.44.856.txt
navegador producción, regresión Fase 0  20 PASS · 0 FAIL   …/evidencia-fase1/navegador-fase0-produccion-12.44.856.txt
navegador producción (Chrome real)      26 bien · 0 mal    …/evidencia-fase1/navegador-produccion-12.44.856.txt
borrado en producción con datos reales  2 eventos → 0 tablas con filas de 51 revisadas · consent_logs = 0
despliegue v856                         ensayo OK (37 archivos) · GATE_OK routers=54 · huellas distintas: 0 · sano ~24 s · errores de arranque: 0
respaldos en el servidor                ~/check-backups/v12.44.856-20261228-230459 + bases previas (system/backups/predeploy-v12.44.856*)
producción al cerrar                     v12.44.856 · salud ok · 2 eventos y 3 usuarios (los de siempre) · 0 usuarios de prueba
```

Nota de transparencia — **error con efecto en producción, corregido y revertido**: en la primera pasada del guion de
navegador, el clic en "Aprobar acceso" iba a *el primero* de la franja. En producción había dos pendientes (el usuario
de prueba y la cuenta `e2e-prod@test.local`, administradora pendiente) y se aprobó esta última sin querer. Se detectó en
el mismo instante, se comprobó el estado real y se devolvió a "pendiente" (1 fila). Esa cuenta no se usó para nada más.
El guion localiza ahora el botón por id y comprueba que ningún otro usuario cambia de estado (paso 2h: 5 usuarios comparados).

Otros dos errores propios atrapados antes de publicar: un "respaldo" que rompía el orden del borrado (lo atrapó la prueba
nueva) y una prueba que daba verde sin reproducir el fallo de la caché (rehecha y verificada en rojo sin el arreglo).
Y dos pruebas antiguas del historial daban por bueno un deshacer que no restauraba nada (invitado inventado): actualizadas.

### 4. Pendiente que deja la Fase 1

- **M16** opción "base de datos independiente" sin efecto → Fase 4. **M19** plantilla de correo al crear evento (inerte) → Fase 2.
- `consent_logs` se crea fuera de `schema.js` (esquema en varios sitios, M3) → Fase 4.
- jsPDF, autotable y SweetAlert2 se cargan desde CDN → Fase 3 (M6).
- Aviso al dueño sin respuesta: la cuenta `e2e-prod@test.local` sigue como ADMIN **pendiente** (se tocó por error durante
  2 minutos y se devolvió a su estado; decidir si se borra). Los dos eventos existentes siguen sin clave de kiosco.

### 5. Cómo se publicó y validó

Mismo flujo que la Fase 0 (`scripts/qa/README.md`): instancia local → suite y compuerta → navegador y API en local →
ensayo → commit `5fb9fd4` + etiqueta `v12.44.856` → despliegue con respaldos → API y navegador en producción → limpieza.
Herramientas nuevas: `validate-api-fase1.js`, `validate-browser-fase1.js`, `qa-state.js` (foto de solo lectura del estado).

---

## 2026-12-28 — Auditoría integral, Fase 0: dinero, privacidad y acceso (v12.44.854 + v12.44.855)

Plan de 7 fases aprobado por el dueño (informe: `AUDITORIA-2026-12-28.md`, decisiones en §8.0).
Trabajo repartido en 7 agentes (archivos dueños sin solapes) e integrado por el agente principal.

### 1. Qué se cerró

| Hallazgo | Arreglo | Prueba |
|---|---|---|
| C1 evasión de pago | el servidor rechaza el registro sin pagar; el formulario avisa | API 4, 4b · navegador 10d |
| C2 asistentes sin sesión | ranking y pantallas con credencial; salud con detalle solo para ADMIN; clave de kiosco por evento + tarjeta en Ajustes | API 1, 2, 3–3e, 6, 6b · navegador 2–5 |
| C3 premios reescribibles por enlace | enlace de edición con clave (🔑) en las 4 promociones y el quiz; el enlace de juego solo juega | API 8–8i · navegador 6–9b |
| **C5 (nuevo) registro bloqueado por edad invisible** | la edad solo se exige si el evento tiene mínima | navegador 10, 10b, 10c |
| A6, A7, A8 | sockets por evento, IP real, álbum con acceso y cuota | `socket.integration` 9/9, `hardening-album`, `hardening-public` |
| A9 / R1 correo | destinatarios de la base del evento, dueño en listados y altas, escape de variables, pie legal, pausa/reanudar | `hardening-email` 14 |
| A11, A12, A13 | registro validado, búsqueda en la base correcta, baja con confirmación | API 5, 5b, 7, 7b, 10, 10b |
| R1 invitados e importación | 15 rutas con acceso; exportación filtrada; CSV | `hardening-guests-access` 20 |
| R2 `/stats/:eventId` | exige acceso al evento | suite |
| A15, A16, A17, A18, M15, M17 (nuevos) | véase §2 del informe | `kiosk-token` 9, API 3b, 7, 7b, 11 |

### 2. Hallazgos que aparecieron al ejecutar (no estaban en la auditoría)

- **C5 — el registro público no se podía completar en eventos sin edad mínima** (desde la v12.44.820). Reproducido en producción
  **antes** del arreglo: campo de edad no visible, diálogo "Debes declarar tu edad para registrarte en este evento", 0 llamadas al servidor.
- **A16 — las bases de evento antiguas no tenían 7 columnas de invitados; la del evento real de producción tampoco (978 invitados).** Con el correo
  leyendo por fin la base del evento, la baja y las campañas habrían fallado desde el primer minuto. Se completan ahora al abrir la base.
- A15 búsqueda del kiosco 500 · A17 el editor del quiz por enlace borraba la respuesta correcta · A18 asistentes añadidos a mano sin QR.
- Error propio, atrapado antes de publicar: importación duplicada en `stats.routes.js` (el servidor no habría arrancado). Lo detectó un sub-agente.
  Respuesta: compuerta de sintaxis + carga de los 53 routers dentro del despliegue (`scripts/qa/deploy.sh`, paso 0).

### 3. Evidencia

```
suite completa (serie, datos locales)   Test Suites: 39 passed, 39 total · Tests: 621 passed, 622 total (1 saltado)
lint                                    0 errores (src, tests, server.js, páginas, app.js)
navegador local  (Chrome real, v855)    20 PASS · 0 FAIL   docs/auditoria-2026-12-28/evidencia-fase0/navegador-local-12.44.855.txt
API producción   (v12.44.855)           34 PASS · 0 FAIL   …/evidencia-fase0/api-produccion-12.44.855.txt
navegador producción (Chrome real)      20 PASS · 0 FAIL   …/evidencia-fase0/navegador-produccion-12.44.855.txt
despliegue v854                         huellas distintas: 0 · contenedor sano ~24 s · usuario 10001 · errores de arranque: 0
despliegue v855                         compuerta GATE_OK routers=53 · huellas distintas: 0 · sano ~15 s · errores de arranque: 0
respaldos en el servidor                ~/check-backups/v12.44.854-20261228-210139 (56 archivos) · ~/check-backups/v12.44.855-20261228-211238
                                        + base maestra y base del evento antes de cada despliegue (system/backups/predeploy-v12.44.85*)
producción al cerrar                     v12.44.855 · 2 eventos y 3 usuarios (los de siempre) · 0 usuarios de prueba · 0 restos
```

Nota de transparencia: al probar el `deploy.sh` recién copiado al repo se ejecutó por error un despliegue real de la v12.44.855
sobre sí misma (21:32, mismos archivos, huellas idénticas): producción pasó por un reinicio no previsto. Verificado después:
versión 12.44.855, estado sano, usuario 10001, 0 errores desde el arranque, datos intactos. Dejó un respaldo extra
(`~/check-backups/v12.44.855-20261228-213226` y su `predeploy-v12.44.855-20261228-213226`). Desde entonces el script tiene
`--dry-run` (lista y compuerta sin tocar el servidor) y `scripts/qa/test-deploy-gate.sh` demuestra que la compuerta aborta
con archivos rotos.

Avisos de consola en producción que **no** son de la aplicación: sweetalert2 (CDN) aplica estilos en línea que la CSP bloquea, y el contador
de Cloudflare Insights (inyectado por Cloudflare, no está en el repo) también la viola. Existen desde antes de esta versión.

### 4. Pendiente que deja la Fase 0

- **M16** la opción "base de datos independiente" del formulario de nuevo evento no tiene efecto (todo evento nace con base propia) → Fase 4.
- **Cabecera de Configuración en "Cargando…"** al entrar por el menú (esta fase no tocó esa parte) → Fase 4.
- `photos-pending` fuera de los respaldos → Fase 4/5. Avisos de estilo de sweetalert2 y contador de Cloudflare → Fase 3.
- Aviso al dueño sin respuesta: cuenta `e2e-prod@test.local` sigue como ADMIN **pendiente** en producción (no tocada).
- Los dos eventos existentes no tienen clave de kiosco (son anteriores): el panel les muestra el aviso para renovarla.

### 5. Cómo se publicó y validó

Herramientas dentro del repo: `scripts/qa/` (despliegue con compuerta y respaldos, validación por API y con navegador, instancia local de prueba).
Flujo documentado en `scripts/qa/README.md`.

---

## 2026-09-28 (parte 2) — Redeploy de producción VPS Contabo validado (v12.44.820)

Ejecutado por el agente con autorización explícita del operador (`ssh contabo`, usuario carlos,
docker vía sudo). Procedimiento del 07-09 aplicado:

1. **Backup previo**: `/opt/check-backup-20260928-redeploy.tar.gz` (2.8M — esta vez INCLUYE
   `data/` y `.env`, más completo que el del 07-09).
2. **rsync** con excludes estrictos (`.git/`, `node_modules/`, `data/`, `persistence/`, `.env*`,
   `docker-compose*.yml`, `portainer-stack*.yml`, `coverage/`; sin `--delete`).
3. **`docker-compose.yml` del VPS intacto**: md5 idéntico al backup (`7bb3b15896d0…`).
4. **Build**: el primer intento falló — una capa cacheada de `npm install` de un build anterior
   había fallado en silencio (el Dockerfile traga el error con `|| echo`) y Docker la reutilizó.
   Solución: `docker compose build --no-cache check-app` (instalación limpia). Hubo un corte de
   ssh momentáneo durante el build; se relanzó en background dentro del VPS y completó OK.
5. **up -d --force-recreate check-app** (el `up -d` simple no recreó porque el build seguía
   exportando cuando se lanzó).

| Verificación | Resultado |
|---|---|
| Contenedor `check-app` | **Up (healthy)** ✅ |
| `/api/health` interno (127.0.0.1:13000) | `{"status":"ok"}` ✅ |
| `/api/app-version` interno y externo (https://chek.smarteventos.co) | **12.44.820** ✅ |
| Query strings servidas en `/` | `v=12.44.820` ✅ |
| Captcha del registro público (N-5) | `/api/captcha` interno y externo responden desafío firmado ✅ |
| `/legal/privacidad` | 200 ✅ |
| Login con semillas viejas (P1-5) | **401 — las rechaza** ✅ |
| Logs del contenedor | Sin errores desde el arranque ✅ |
| Otros proyectos (Nextcloud AIO, Dolibarr) | Up 6 horas, intactos ✅ |
| `ENCRYPTION_KEY` en `.env` de producción | **Presente** → backups nuevos salen CIFRADOS automáticamente (`.db.enc`) y `checks.encryption` activo en `/api/health/full` ✅ |

Nota: no se observó línea de migración Twilio en los logs → producción no tenía claves Twilio
guardadas en claro que migrar (nada que hacer). Recomendable (opcional): añadir
`BACKUP_ENCRYPTION_KEY` dedicada para poder rotarla sin tocar las credenciales.

---

## 2026-09-28 — Cierre del cubo del olvido: L-4b + parciales legales + test inestable muerto (v12.44.820)

Petición del operador: *"resuelve todo lo que puedas de una vez"* tras el inventario de pendientes
documentados y olvidados (drift incluido). Todo incremental, nada sustitutivo.

### 1. L-4b — Cifrado en reposo y retención (cerrado)
- **Backups CIFRADOS**: `backup.js` — volcado → gzip → AES-256-GCM (`$bkenc1$`, clave
  `BACKUP_ENCRYPTION_KEY` con fallback a `ENCRYPTION_KEY`), extensión `.db.enc`; el volcado en
  claro NUNCA permanece en disco. Compat: los `.db` legados siguen listándose/limpiándose
  (`listBackups` marca `encrypted`).
- **Twilio cifrado**: `sms_auth_token` se guarda con AES-256-GCM (`sms.routes.js` cifra al
  guardar, descifra al usar); `migrateTwilioSettings()` corre al arranque (`server.js`) y migra
  los valores existentes en claro (idempotente).
- **Fallback RUIDOSO**: sin `ENCRYPTION_KEY`, `encrypt()` ya no falla en silencio — alerta en
  consola + logger + auditoría `ENCRYPTION_KEY_MISSING` (una vez por proceso).
- **Visibilidad**: `/api/health/full` añade `checks.encryption` (estado del cifrado, si el último
  backup está cifrado, total de backups); degrada el health si falta clave.
- **Retención POR TABLA** (`compliance.routes.js`): `consent_logs` PROTEGIDO (la prueba del
  consentimiento ya no se borra con la limpieza — Ley 1581 arts. 8-9); `audit_logs` ventana propia
  730 días; política declarada por tabla en `GET /retention`; `DELETE /retention/clean` solo toca
  auditoría (compat con body `days` viejo).

### 2. Parciales legales cerrados
- **C-6**: códigos de recuperación con HMAC-SHA256(JWT_SECRET) — ya no duermen en claro en
  `password_resets`; contador de intentos (máx 5, invalida el código); email ligado (un código
  activo por usuario; el wizard FE envía el username); `verify-reset-code`/`reset-password`
  aceptan `username` para activar el contador.
- **C-7**: derecho al olvido COMPLETO — export incluye campos personalizados (ambas BD),
  plus-ones, fotos y transacciones; erasure borra custom fields, anonimiza plus-ones en cascada,
  rompe la referencia de las fotos y anonimiza `guest_name/guest_email` de transacciones
  conservando el registro contable (DIAN).
- **C-4**: si el registro público llega con restricciones alimentarias, se registra consentimiento
  diferenciado `sensitive_data` (opt-in, nunca bloquea); seed `data_classification` marca
  `dietary_notes` como `restricted`/`is_spi=1`; política §4 ampliada.
- **C-11**: `reg_min_age` por evento full-stack — columna + POST/PUT/clone de eventos; el backend
  del registro público RECHAZA sin edad o por debajo del mínimo (mensajes 400 claros);
  `registro.html/js` muestra el campo de edad solo si el evento lo exige; cláusula de menores +
  Leyes 679/1336 en la política.
- **C-8**: cambiar email ya no aplica de inmediato — `PUT /me/email` genera token (UUID, 24h, un
  uso) que llega al correo NUEVO; `GET /me/email/confirm` aplica el cambio tras la prueba de
  posesión (página HTML de confirmación); sin SMTP responde 503 con instrucción; auditado.

### 3. Fase 6 — restauración de backups (deuda antigua)
- `scripts/verify-backup-restore.js` (--all/--create) y `tests/backup-restore.test.js` (6/6):
  cifran, restauran, abren la BD y verifican integridad + tablas críticas. Verificado contra la
  BD local real: "✓ RESTAURACIÓN VERIFICADA".

### 4. Bugs de productividad y estabilidad (hallados en el camino)
- **updateEvent filtraba 9 campos**: `validation.js` no incluía `reg_policy`, `reg_logo_url`,
  `reg_show_dietary`, `reg_show_gender`, `reg_require_agreement`, `payment_required`,
  `currency`, `stripe_account`, `paypal_email` → zod los strippeaba y el UPDATE los ignoraba.
  La configuración de registro/pagos del evento no se podía cambiar por PUT. Corregido (+ reg_min_age).
- **Test inestable MUERTO** (arrastrado desde v12.44.818): causa raíz = carreras entre suites
  paralelas sobre la misma BD. Fixes: fixture de admin propio en `e2e.test.js` (dependía de que
  otra suite sembrara el admin), seeds con `INSERT OR IGNORE` (backend/api/e2e y el nuevo seed de
  data_classification), clone tolerante a POST sin body (`req.body` undefined), cascada de borrado
  tolerante a tablas ausentes y a FKs entrantes no contempladas (detección dinámica del esquema).
  **Evidencia: 10/10 corridas consecutivas 370/371 (1 skipped intencional), 21/21 suites.**
- **load.test.js** era un script standalone sin tests Jest (falla "must contain at least one
  test"): movido a `scripts/load-test.js` (git mv, mismo contenido; uso: `node scripts/load-test.js`).
- Artefacto `16;` (expresión muerta) limpiado de `encryption.js`.

### 5. Drift documental corregido
- `AUDIT_REPORT.md`: P3-10 marcado abierto pero estaba cerrado en v12.44.817 → corregido; cabecera
  y entrada v12.44.820.
- `docs/ROADMAP.md`: BL-23 decía "Pendiente" y las migraciones existen desde v12.44.755 →
  corregido; el Ciclo 12 decía "Fase H en curso" y la Fase H está ✅ desde mayo → corregido;
  Estado Actual a v12.44.820.
- `docs/SECURITY_IA.md`: su lista "Lo que NO tenemos" ignoraba todo lo construido en la Fase L →
  tabla actualizada (olvido/portabilidad/consentimiento granular/clasificación/cifrado backups/
  Twilio/retención/audit de lectura: ✅; siguen abiertos: SQLCipher, DLP, DPIA, protocolo formal
  de brechas).

### 6. Versión y verificación
- Version bump 12.44.819 → **12.44.820** (package.json, app-shell.html texto+query strings,
  index.html, registro.html, sw.js CACHE_NAME; comentarios históricos de código intactos).
- Tests: **370/371 (21 suites, 1 skipped) × 10 corridas consecutivas**. ESLint 0 errores en
  archivos tocados.

### Queda del operador (resumen)
Redeploy de 818-820 en VPS (último validado: 817) · `BACKUP_ENCRYPTION_KEY` en producción ·
semillas del `.env` (P1-5) · tokens de kiosco o `KIOSK_TOKEN_MODE=strict` · L-0 abogado+RNBD
(incluye N-6) · rotar PAT de GitHub · HTTPS/HSTS en NPM (A19).

---

## 2026-09-26 — Fixes del protocolo de lanzamiento IA (v12.44.819) + consolidación v12.44.818

- **Consolidación**: la Fase L completa (v12.44.818, 43 archivos) quedó comprometida como
  `ff3a8c7` con tag `v12.44.818` (llevaba 3 días sin commit). ROADMAP "Estado Actual" al día.
- **Tests de arranque**: 3 corridas de `npm test` — 2 limpias (337 passed / 1 skipped / 18
  suites, exit 0) y 1 con una suite fallida no identificada (test inestable a vigilar).
- **Verificación del informe de cumplimiento** (`INFORME-CUMPLIMIENTO-CHECKLIST-IA.md`):
  hallazgos N-1..N-5 seguían abiertos; se aplicaron los 5 fixes aprobados por el operador:
  - **N-4 (A20)**: `npm audit fix` → multer 2.2.0→**2.4.0**, sharp 0.35.3→**0.35.4**;
    `npm audit --omit=dev` = **0 vulnerabilidades** (antes 2 high).
  - **N-1 (B3)**: nueva sección "Tratamiento mediante inteligencia artificial" en
    `/legal/privacidad` (§7): asistente conversacional + análisis/predicción vía API de
    Google (Gemini), sin decisiones jurídicas automatizadas, derechos por canales ARCO.
  - **N-2 (B4)**: terceros NOMBRADOS en §8 de la política: Google (Gemini/cuenta), Stripe
    (pago, PCI-DSS del propio Stripe), Twilio (SMS/WhatsApp), proveedores de email,
    hosting/BD del operador.
  - **N-5 (A12)**: captcha OBLIGATORIO en `public-register` (server-side `verifyCaptcha`
    sobre `captcha_token`+`captcha_answer`); el formulario público muestra el desafío
    (`registro.html/js`, se renueva tras cada intento fallido); `GET /api/captcha` ahora
    pasa `req.ip` (antes clave 'unknown' compartida por todos los visitantes) y el límite
    sube 5→30/10min, con `429` al agotarse.
  - **N-3 (B5)**: `POST /api/me/delete-account` self-service: exige contraseña + frase
    "ELIMINAR"; ANONIMIZA (username → `eliminado+<uuid>@anulado.local`, display_name y
    teléfono fuera, password aleatoria, 2FA desactivada) y deja `status='DELETED'`
    (el middleware de auth rechaza al instante); ADMIN no puede autodestruirse (403);
    consentimientos y bitácoras se conservan (deber legal). UI: botones "Exportar mis
    datos" y "Eliminar mi cuenta" en Sistema → Cuenta.
- **Tests**: 345 passed / 1 skipped / **19 suites, exit 0** (nuevo
  `tests/launch-hardening.test.js`: 8 tests — captcha anti-replay/respuesta mala/faltantes
  + borrado 400/401/403, anonimización verificada en BD y token muerto tras borrado).
  ESLint: 0 errores en archivos tocados.
- **No aplicado**: N-6 (cláusulas de encargado/DPA en T&C) → bloqueado con L-0 (abogado).
- **Queda del operador (sin cambios)**: retirar semillas del `.env` de producción (P1-5
  matizado: el login ya las rechaza), tokens de kiosco o `KIOSK_TOKEN_MODE=strict`,
  L-0 abogado+RNBD, verificar HTTPS/HSTS en NPM (A19), rotar PAT de GitHub.

---

## 2026-09-23 — FASE L: Legal & Compliance (v12.44.818) — auditoría + implementación

- **Investigación** (2 agentes web): benchmark legal de 7 boleterías (Tuboleta, TuTicket,
  LaTiquetera, Ticket Express, MiTaquilla, TaquillaLive, Ticketshows) y marco normativo
  CO/LATAM/internacional verificado a sept-2026. Aterrizado en `docs/LEGAL/00..03`.
  Hallazgo clave: la "Ley 2381 de 2024" es la reforma pensional, NO de datos; la reforma a
  la Ley 1581 sigue siendo proyecto de ley. El modelo acordado con el operador: plataforma
  SIN venta de boletas por ahora (reduce DIAN/PCI/reembolsos; la Ley 1581 aplica igual) y
  blindaje de datos importados por declaración por importación + garantía contractual
  (`docs/LEGAL/03`).
- **Implementación Fase L** (todo incremental, tests 337/337 verdes):
  - Consentimiento con prueba: `public-register` valida `agreement` y registra en
    `consent_logs` (texto+hash de política, IP, UA); plus-ones con declaración obligatoria
    y email de aviso; signup exige T&C y registra evidencia (`PLATFORM`); export CSV de
    consentimientos por evento; `POST /compliance/consent` ya no público; `GET /api/me/export`.
  - Blindaje de importaciones: `POST /api/import/execute` exige `attestation` y audita
    `GUEST_IMPORTED` (tipo, archivo, conteos); checkboxes en ambos modales.
  - Exposición pública cerrada: kiosk search enmascara emails SIEMPRE; token de kiosco por
    evento (`POST/DELETE /api/events/:id/kiosk-token`, header `x-kiosk-token` o `?kt=`,
    modo estricto global `KIOSK_TOKEN_MODE=strict`); `/guests/qr/:id/token` exige kiosco;
    `/api/guests/by-id` reducido a campos mínimos.
  - Emails: pie legal "¿por qué recibes esto?" + opt-out por destinatario (Ley 1335),
    generación de `unsubscribe_token` bajo demanda.
  - Hardening: rate limit auth para `/api/verify-reset-code` y `/api/reset-password`;
    fix constante `USER_PROFILE_UPDATED`→`USER_UPDATED`.
  - Legal público: `/legal/terminos|privacidad|cookies` (PLANTILLAS — pendiente abogado).
- **Pendiente del operador (L-0)**: completar plantillas legales con razón social/NIT y
  validarlas con abogado; inscripción RNBD; rotar credenciales de `.env` de desarrollo
  (producción ya rechaza las semillas, ver 2026-09-07 parte 3).
- **Archivos tocados** (backend): `public.routes.js`, `compliance.routes.js`, `auth.routes.js`,
  `import.routes.js`, `email.routes.js`, `events.routes.js`, `guests.routes.js` (by-id),
  `server.js`, `schema.js`, `utils/privacy.js` (nuevo). (Frontend): `registro.html/js`,
  `kiosk.js`, `app-shell.html`, `app.js`, `app-import.js`, `index.html`, `legal-*.html` (nuevos),
  `legal.css` (nuevo). Tests: `tests/privacy.test.js` (nuevo), `setup.test.js`, `visual.test.js`.
- **Version bump**: 12.44.817 → 12.44.818 (102 referencias). Tag propuesto: v12.44.818.

---

## 2026-09-07 (parte 3) — Redeploy validado en producción VPS Contabo (v12.44.817)

- **Procedimiento**: backup previo (`/opt/check-backup-20260907-redeploy.tar.gz`) → rsync con
  excludes estrictos (incluido `docker-compose.yml` del VPS — lección del incidente del 05-09;
  md5 verificado intacto) → `docker compose build check-app` (53s) → `up -d`.
- **Validación**: health ok; `/api/app-version` = **12.44.817** interno (127.0.0.1:13000) y
  externo (https://chek.smarteventos.co); query strings `v=12.44.817` servidas; contenedor
  healthy sin errores de log; Nextcloud AIO y Dolibarr intactos.
- **Producción rechaza las credenciales semilla (401)** — matiza P1-5: el admin de producción
  usa otra contraseña; el riesgo de P1-5 queda acotado a los `.env` de desarrollo (rotar
  igualmente). Prueba autenticada de sugerencias/logout en producción pendiente de la
  contraseña real del operador (la lógica ya verificada E2E en local sirve el mismo bundle).

---

## 2026-09-07 (parte 2) — Verificación integral FE↔BE + hallazgos resueltos (v12.44.817)

### Verificación integral (petición: "¿todos los botones llaman a donde deben?")
- **Matriz FE↔BE** (`scripts/coverage-api.js`): 432 endpoints · **0 llamadas del frontend a
  endpoints inexistentes** · 17 sin UI (justificados/legado, listados en COBERTURA).
- **E2E por secciones** (navegador real, ~450 acciones validadas contra métodos reales de App):
  Dashboard (284 data-calls + toolbar + modales), Mis Eventos (117), Configuración (6 grupos /
  21 sub-pestañas), Sistema (6 grupos / 23 sub-pestañas), registro público — **0 métodos
  inexistentes, 0 errores JS, 0 HTTP≥400**. Detalle y evidencia en
  `docs/AUDITORIA_INTERACCIONES_2026-09-07.md` (fases 2 y 3).

### Hallazgos resueltos en v12.44.817
- **H-1/P3-10**: atributos duplicados en las 6 búsquedas eliminados; llamadas con `|`
  (filtrar + sugerencias al escribir — estaban muertas desde el origen; ✕ las oculta).
  E2E: sugerencias visibles con "Demo", ✕ restaura. `loadAnalytics` en el input de
  asistencia se deja sin activar (decisión documentada).
- **H-7**: `App.logout()` ahora revoca el token en servidor (`POST /api/logout`, blacklist +
  auditoría; fire-and-forget). E2E: 200 al cerrar sesión. `verify-reset-code` confirmado
  legado (el wizard usa `reset-password` en un paso). Cobertura 414→415 con UI.
- **H-8**: `coverage-api.js` lee la versión de package.json (ya no hardcodea v12.44.789).

### Pendiente del operador (recordatorio)
**Rotar credenciales del `.env` de producción (P1-5)** · rotar PAT de GitHub.

---

## 2026-09-07 — Búsqueda rota (CSS + voz) y auditoría de interacciones (v12.44.816)

### Resueltos (reporte directo del usuario + verificación en navegador real)
- **Barras de búsqueda pequeñas e ilegibles (6 vistas)**: causa raíz — el `<input>` usaba
  `.search-input` (diseñada para contenedor) sin la clase base `.input`, y los iconos
  (lupa/mic/✕) y `.search-box-container` no tenían CSS alguno (quedaban sueltos bajo el
  input). Fix incremental en `forms.css`: bloque "SEARCH BOX (v12.44.816)" con tema completo,
  560px, iconos posicionados, focus visible y móvil 44px/16px. Verificado en pantalla.
- **Voz "muteada" que no reconocía (Dashboard)**: dos causas — (1) icono `mic_off` durante la
  ESCUCHA (percibido como micro apagado; ahora `graphic_eq` rojo); (2) el dictado no llamaba a
  `filterAttendance`/`filterConfigStaff`, así que el texto se escribía pero la tabla nunca
  filtraba. Además `interimResults` activado para feedback en vivo. Verificado E2E:
  dictado simulado filtra la tabla (104→1).
- **Auditoría de interacciones vista por vista** documentada en
  `docs/AUDITORIA_INTERACCIONES_2026-09-07.md`: eventos (filtrar 48→47, ✕ restaura 48),
  asistencia, config (staff/usuarios/clientes/grupos con iconos y ✕ OK), Sistema navegable,
  login API 200, manejo de errores de voz correcto.
- **Guía de usuario nueva**: `docs/user/02-invitados/06-busqueda-y-voz.md`.

### Hallazgos nuevos documentados (AUDIT_REPORT §12)
- P2-6 (voz rota) y P3-9 (CSS búsquedas): **resueltos en 816**.
- P3-10 (abierto, P3): `data-act`/`data-call` duplicados en 5 inputs de búsqueda — limpieza futura.
- **P1-5 (abierto, solo operador)**: el `.env` de producción sigue con las credenciales
  semilla `admin@example.com`/`changeme123` y el login responde 200 con ellas → rotar YA
  (se suma al pendiente del operador de "cambiar contraseña del admin").

### Notas de sesión
- Versión estática del sidebar (`app-shell.html`) iba por v12.44.808 — corregida a 816.
- Para tests E2E: el reloj en vivo de `.stats-bar` reflowea cada segundo y desplaza los
  clics por coordenadas; usar selectores semánticos o clics programáticos.

---

## 2026-09-06 (parte 6) — Gobernanza IA + permisos en UI + AUDIT al día (v12.44.815)

### Resueltos (todo lo pendiente excepto Wallet Passes — bloqueado por certificados externos)
- **Gobernanza IA (SECURITY_IA)**: `getAiResponse()` ahora respeta el kill-switch `ai_enabled`
  (antes la setting existía pero NUNCA se consultaba — el chatbot público llamaba al modelo
  siempre). Instalaciones frescas nacen con `ai_enabled='0'` (opt-in); BDs existentes no se
  tocan (admin decide vía API ai-security). Verificado: con switch OFF el chat responde por
  reglas sin invocar el modelo ni dar error. Controles que ahora son efectivos: rate limiter,
  DLP/validación, auditoría.
- **P3-7 UX cerrado del todo**: el botón "APROBAR ACCESO" (ADMIN-only en backend) ahora solo
  se muestra a ADMIN (PRODUCTOR ve "Pendiente de aprobación por un administrador"); los 7
  botones "Asignar Empresa" de barras masivas (ADMIN-only en backend) se ocultan para
  no-ADMIN — lookup autónomo de rol en cada render.
- **AUDIT al día**: 5 filas obsoletas (P0-1..P1-3) anotadas como resueltas en F0 v12.44.784
  con evidencia. La tabla del AUDIT ahora refleja la realidad: TODO cerrado salvo diferidos
  por recursos externos (Wallet) y proyectos de feature (modularización como mantenibilidad,
  Portal v2, SDK).

### Pendiente exclusivo del operador
Rotar PAT de GitHub · cambiar contraseña del admin de producción · decidir activación del
auto-deploy · crear primer evento real para validar flujo completo · decidir si desactivar
ai_enabled en producción (no hay API key configurada; con switch ON y sin key el chat cae
al fallback sin errores).

Tests 330/331 · ESLint 0 errores.

---

## 2026-09-06 (parte 5) — Transitorio BI eliminado + deudas menores (v12.44.814)

### Transitorio de carga (causa raíz encontrada y fijada)
Muestreo temporal (50/150/300/600/1200ms) al cambiar de tab: el 100% de los desbordes
transitorios eran **canvas de gráficos del dashboard BI** dentro de `.card p-4` — se renderizan
con su ancho inherente (hasta 477px sobre vw=310) hasta que Chart.js re-escala. Los otros 3
tabs (account/activity/compliance) ya estaban limpios con el wrap del 813.
Fix: `.app-main-content canvas { max-width: 100%; height: auto }` — el canvas nace clavado al
contenedor desde el primer frame. Re-muestreo post-fix: **0 desbordes en las 5 muestras**.

### Otras deudas cerradas
- **P3-3 residual**: console.log del plugin-engine (Loaded/Seeded) → logger estructurado
  (los console.log dentro de los scripts de plugins demo son intencionales; los de boot de
  database.js se conservan por diseño documentado).
- **Drift documental**: footer de ARQUITECTURA_SISTEMA.md (v12.44.520/2026-03 → v12.44.814/2026-09).
- **scripts/visual-check.js**: BASE_URL apuntaba al puerto 3001 (3d-planner) → 3000.

Tests 330/331 · ESLint 0 errores.

---

## 2026-09-06 (parte 4) — Auditoría UI/UX integral móvil/tablet/desktop (v12.44.813)

### Metodología
Crawler automatizado en navegador real: recorre TODAS las vistas principales (my-events, admin,
groups, users, clients, system), los 14 tabs de configuración de evento, 18 sub-tabs de sistema
y modales clave — midiendo por vista: overflow horizontal, elementos recortados/que sobresalen,
touch targets <40px, y sanity de contenido renderizado. Ejecutado en 375×812, 768×1024 y 1440×900.

### Resultados
- **Móvil 375**: 46+ vistas/tabs medidos. Hallazgos: botones de acciones recortados a la derecha
  en config:email, config:settings, system:account, system:activity, system:bi (7), system:compliance.
  Fix: filas flex de config/system envuelven (flex-wrap) y selects/inputs con min-width:0 en móvil.
- **Tablet 768**: 12 vistas medidas — 0 problemas.
- **Desktop 1440**: 8 vistas medidas — 0 problemas. Verificación visual por captura (System→Actividad
  impecable: jerarquía, iconografía, fechas, paginación).
- Vista de asistentes móvil (corregida en v12.44.812): verificada con datos reales — 10/10 campos
  etiquetados, fechas formateadas, sin overflow.

### Estado UI/UX
- Diseño coherente en los 3 viewports; sin contenido recortado ni desbordes en estado final.
- Deuda menor conocida (transitoria, solo durante carga en 4 sub-tabs de sistema): botones visibles
  brevemente desplazados antes de que reflow final — no afecta uso.
- Tests 330/331 · ESLint 0 errores · deploy v12.44.813 validado en producción.

---

## 2026-09-06 (parte 3) — CSP TOTAL: cero unsafe-inline en todas las directivas (v12.44.811)

### Qué se hizo (la deuda estructural, cerrada sin esperar la modularización)
- **DelegatedEvents.js** (módulo nuevo): dispatcher global por delegación — data-act con
  allowlist (métodos App + funciones globales de páginas) y tokens SIN eval (@this.value,
  @app:_refs, @fn:, @float:, @check:), + acciones DOM integradas (hide/show/sidebar/modales/
  clearCall/submitForm/onEnter/goto…). Además aplica data-style vía CSSOM con MutationObserver.
- **~835 handlers convertidos** a data-act: 467 estáticos (app-shell 462, index 5, páginas
  públicas 81) + 368 generados en strings de app.js/pages JS. Incluye arreglar 5 handlers
  que YA ESTABAN ROTOS (comillas dobles dentro del atributo cortaban el onclick: SMS/WhatsApp
  con nombre de cliente, editGuest, selectClient, openEditor3D).
- **~950 atributos style= convertidos** a data-style (168 estáticos + 781 generados);
  ventanas de impresión de gafetes aplican estilos sincrónicamente tras document.write.
- **CSP resultante**: script-src-attr eliminado ('none' por defecto) y style-src sin
  directiva de atributos → NINGUNA directiva contiene unsafe-inline. Un XSS por inyección
  HTML ya no puede ejecutar handlers ni estilos inline.
- **Guardián anti-regresión**: 20 tests nuevos en visual.test.js prohíben on*= y style=.

### Verificación
- E2E navegador con CSP activa: login real (sesión creada), sidebar drawer, apertura real de
  evento ("Evento E2E Delegacion"), switchConfigTab, tabs de ruleta (switchTab), checks
  refreshP, registro público real (invitado creado por submit), portal 5 tabs, kiosk, landing,
  survey — 0 warnings del dispatcher, 82+ data-style aplicándose por CSSOM.
- Producción v12.44.811: headers verificados (script-src-attr 'none', style-src estricta),
  DelegatedEvents.js 200, login renderiza y responde a clicks con data-act.
- Tests 330/331 (17 suites, +20 guardián) · ESLint 0 errores.
- Incidentes de proceso (resueltos en la misma sesión): doble conversión data-data-style
  (reparada global) y 3 mangles de concatenación detectados por babel/eslint y corregidos.

---

## 2026-09-06 (parte 2) — Deuda CSS estructural resuelta: estilos externalizados + CSP styleSrc estricta (v12.44.810)

### Qué se hizo
- **11 bloques <style> inline extraídos** (9 páginas, ~31KB) a /css/pages/*.css byte-exact
  preservando el orden de cascada: login-page, shell-page, calendar/kiosk/landing/portal/
  registro/ticket/wheel-page + print-badge (impresión de gafetes). Ahora cacheables,
  versionados y auditables.
- **CSP styleSrc SIN 'unsafe-inline'** (elementos <style>): un atacante que logre inyección
  HTML ya no puede meter hojas de estilo arbitrarias. Queda styleSrcAttr documentado para
  atributos style="" (los genera app.js dinámicamente — ligado a su modularización).
- **Ventanas de impresión de gafetes** (3 document.write en app.js): CSS externo +
  @page dinámico por CSSOM (adoptedStyleSheets — no sujeto a CSP).
- **SweetAlert2**: su <style> inyectado quedaba BLOQUEADO por la CSP nueva (regresión
  detectada y corregida en verificación): CSS oficial 11.14.5 cargado por link desde
  jsdelivr en index/app-shell/portal; popups verificados estilizados (512px/radius 5px).
- **Guardián anti-regresión**: tests/visual.test.js ahora prohíbe <style> inline en todas
  las páginas (10 tests nuevos — misma lógica que ya existía para <script>).

### Verificación
Navegador: hojas /css/pages/ cargadas con reglas aplicándose en las 9 páginas, 0 estilos
inline vivos, Swal estilizado, sin overflow móvil (375px). Producción: style-src sin
unsafe-inline en headers, CSS servido (200), wheel.html sin <style> inline, render y
flujo de error de registro verificados en vivo. Suite 310/311.

---

## 2026-09-06 — Auditoría responsive móvil/tablet + fixes UI/UX (v12.44.809)

### Metodología
Matriz 9 páginas (login, shell/admin, registro, ticket, survey, kiosk, wheel, portal, landing) ×
2 viewports (375×812 móvil, 768×1024 tablet) en navegador real, midiendo overflow horizontal,
elementos desbordados, touch targets (<40px), viewport meta efectivo y layout real. Admin probado
con sesión ADMIN autenticada (sidebar, vistas).

### Hallazgos y fixes (todos verificados en navegador + producción)
1. **app-shell.html sin meta viewport** (fragmento sin <head>): el admin completo en móvil/tablet
   renderizaba layout de 980px escalado (texto ilegible). Fix: meta viewport en el fragmento.
   Verificado: layout 375 real, sidebar off-canvas funcional (hamburguesa abre drawer de 375px),
   sin overflow en móvil ni tablet.
2. **wheel: panel de config de 320px fijos desbordaba +26px** en móvil. Fix: media query ≤768px
   apila el panel sobre la ruleta, canvas acotado a min(92vw,--ws), botones de opciones 44px.
3. **survey: radios de valoración con targets de 13-20px** (imposible-tap): CSS estático a 44px +
   5 labels generados por JS parcheados. Verificado 44x44 en navegador.
4. **portal bloqueaba el zoom** (user-scalable=no — anti-patrón accesibilidad en el teléfono del
   invitado). Habilitado. Kiosk se mantiene sin zoom (tablet dedicada, deliberado).
5. **login: botón mostrar-contraseña** con área táctil 44px (antes ~28px).
6. **Cache-busting inconsistente**: 65 referencias ?v= mezclaban 6 versiones (496→808) — los
   invitados podían recibir CSS viejo de caché. Unificadas a 12.44.809.

### Análisis CSS (sano en general)
- Sistema modular css/modules/ con breakpoints 640/768/1024 coherentes; tablas admin con
  .table-scroll overflow-x:auto ✓; páginas públicas mayormente fluidas sin overflow.
- Deuda conocida: registro/ticket/survey usan CSS inline propio sin media queries (funcionan por
  diseño fluido, pero heredan frágil); styleSrc CSP aún con unsafe-inline (ligado a modularización).

Tests 300/301 · ESLint 0 errores · deploy v12.44.809 en VPS validado (versión, health, viewport,
fixes wheel/survey servidos).

---

## 2026-09-06 — Duplicados en App, CVEs a 0, tramo 4 ESLint, auto-deploy (v12.44.808)

### Completado
- **P3-8 (hallazgo nuevo, crítico para deuda)**: 6 métodos definidos dos veces en el objeto App
  (fetchAPI, deleteEvent, deleteSurveyQuestion, switchEventTab, _confirmAction, loadMailingData) —
  la segunda definición sombreaba a la primera. Verificado caso por caso que la tardía (la viva)
  es la evolucionada; eliminadas las tempranas (comportamiento preservado). El guard
  `typeof Swal === 'undefined'` del _confirmAction temprano se fusionó en la tardía.
- **CVEs: 0 vulnerabilidades** (antes 5 moderadas): override uuid ≥11.1.1 en package.json para
  forzar exceljs/gaxios/googleapis-common fuera de la versión vulnerable (todas usan solo uuid.v4).
- **Tramo 4 ESLint**: 504 → 455 warnings, 0 errores. 26 handlers backend de-async (Express 5
  captura throws síncronos), var→let en 18 líneas seguras, initializers muertos fuera. Se
  CONSERVAN con decisión documentada: require-await en frontend/SDK (contrato público async),
  no-await-in-loop (escrituras SQLite secuenciales intencionales), 16 var con hoisting real
  entre bloques (convertir a let rompería el flujo), no-unused-vars restantes (requires con
  efectos de carga por orden de inicialización).
- **C6-14 auto-deploy (código listo)**: /api/deploy/webhook ahora soporta modo script
  (DEPLOY_SCRIPT_PATH) para hosts sin Portainer, con logs en deploy_logs; script
  scripts/vps-redeploy.sh creado. ACTIVACIÓN PENDIENTE DEL OPERADOR: requiere dar al contenedor
  acceso al host (socket docker o servicio host) — decisión de seguridad, no montado por defecto.

### Estado de tests
300/301 (17 suites). ESLint 0 errores / 455 warnings. Deploy v12.44.808 en VPS validado
(versión servida, health, CSP, auth 401).

---

## 2026-09-05 (parte 3) — Tramo 3 ESLint + Wizard 2FA + decisiones arquitectónicas (v12.44.806)

### Completado
- **ESLint tramo 3**: warnings 538 → 504, 0 errores. 16 imports muertos puros eliminados/recortados
  (bcrypt, uuid, castId, AUDIT_ACTIONS, CACHE_KEYS/del, AuditLog, verifyToken…), 52 bindings muertos
  de riesgo cero retirados (calls await conservadas, comparaciones puras y getElementById sin uso),
  7 sentencias puras muertas eliminadas. Composición del resto documentada: require-await 95 (contrato
  de API async — convertir rompería .then() de terceros), no-await-in-loop 78 (patrón secuencial de
  escrituras SQLite intencional), no-unused-vars restantes (requires con efectos de carga conservados
  por orden de inicialización). CI: --max-warnings=520.
- **Wizard 2FA (diferido cerrado)**: paso 4 opcional de 2FA TOTP. Backend: POST /api/setup/admin
  devuelve token de sesión (solo posible con users=0, transacción atómica). Frontend: paso 3 ofrece
  "Proteger con 2FA", paso 4 muestra QR + secreto, verifica código y activa. **Verificado E2E real**:
  servidor local limpio + navegador → admin creado → QR renderizado → código TOTP calculado con
  speakeasy → verificación OK → login exige código (requires2FA) → login con totp_token entrega JWT.
  Test de regresión en tests/setup.test.js (16 tests).
- **Decisiones documentadas en ARQUITECTURA_SISTEMA**: logger único (utils/logger estándar,
  middleware/logger = request-logger HTTP), cache (NodeCache base + Redis opcional con fallback).

### Hallazgos nuevos (documentados, no auto-fijables)
- **P3-7 (producto)**: permisos canEdit/canRemove calculados y sin usar en render de usuarios,
  chips de eventos/staff construidos y nunca renderizados, usableH ignorado en seat-layouts
  (posible desborde de mapa de asientos) — requieren decisión de producto.
- **Restricción CSP**: scriptSrcAttr/styleSrc no se pueden retirar sin modularizar app.js —
  los handlers inline se generan dinámicamente en strings HTML (innerHTML) en todo el monolito.

### Resolución de P3-7 (adenda, v12.44.807)
Decisión del operador: aplicar lo recomendado. Chips de borrador y filtros muertos eliminados;
permisos de usuarios verificados server-side (no había agujero); **seat-layouts valida ahora que
las filas quepan en la sala** (400 con mensaje claro en vez de plano desbordado). Deploy y
validación en producción OK.

### Estado de tests
300/301 (17 suites; +1 test de 2FA wizard). ESLint 0 errores / 499 warnings.

---

## 2026-09-05 (parte 2) — Tramo 2 ESLint + P2-1 cerrado + Redeploy y validación en producción (v12.44.805)

**Commits:** `3b9c018` (v12.44.804, endurecimiento integral) · `b40cc99` (v12.44.805, tramo 2 + P2-1)

### Pendientes del roadmap cerrados
- **ESLint tramo 2**: warnings 2086 → **538** (CI `--max-warnings=550`). Base: `eslint --fix`
  (no-var→let mecánico, 922 líneas de formato en 8 archivos frontend) + `caughtErrors: 'none'`
  justificado (616 `catch(e)` sin uso intencionales, auditados por clasificación de mensajes);
  args/vars sin uso siguen señalados para el tramo 3 (require-await 95, no-await-in-loop 78,
  no-unused-vars 129 asignaciones muertas reales).
- **P2-1 RESUELTO**: retirado el fallback `req.query.token` de `src/middleware/auth.js`.
  Verificado que ningún consumidor usa `?token=`. Test de producción: descarga con token falso
  por query → 401 (ignorado).
- **P2-4 verificado no reproducible**: `routes/index.js` define `logger` (línea 7) antes de uso.

### Redeploy en VPS Contabo (185.234.69.61, /opt/check — NO git: rsync + compose build)
- Backup previo del código en `/opt/check-backup-20260905-1806.tar.gz`.
- rsync con excludes estrictos: `.env`, `data/`, `persistence/`, `node_modules/`, `.git` nunca
  sincronizados; sin `--delete` para preservar archivos propios del VPS.
- `docker compose build` + renovación del volumen `check_node_modules` + recreación del contenedor.
- **Incidente resuelto**: el rsync sobrescribió el `docker-compose.yml` adaptado del VPS
  (127.0.0.1:13000:3000, ALLOWED_ORIGINS=chek.smarteventos.co) por el local (puerto 3000, en uso)
  → el contenedor no arrancó. Restaurado desde el backup en <2 min. **Lección: excluir
  `docker-compose.yml` del rsync o parametrizarlo por env.** Corregido en el flujo documentado.
- Otros proyectos del VPS (Nextcloud AIO, Dolibarr, Cueflow) intactos.

### Validación en producción real (interna 127.0.0.1:13000 + externa https://chek.smarteventos.co)
| Verificación | Resultado |
|---|---|
| /api/health interno y externo | ✅ 200 |
| Versión servida (index.html) | ✅ `v=12.44.805` |
| CSP `script-src` | ✅ sin `unsafe-inline` |
| CORS: LAN ajeno | ✅ 500 (bloqueado) |
| CORS: dominio propio | ✅ 200 |
| registro.js en vivo | ✅ carga, parsea (20.449 bytes) y ejecuta: sin evento → "Evento no encontrado" (antes: loading eterno por el error de parseo) |
| Ruleta (wheel) en vivo | ✅ canvas, `toast()` y `closeModal()` definidas, confetti cargado |
| Login en navegador real | ✅ formulario completo; toggle de contraseña funciona (script externalizado ejecuta) |
| `window.App` en producción | ✅ cargado + `sessionManager/eventManager/guestManager: true` (módulos cableados vivos) |
| Login con credenciales erróneas | ✅ 401 limpio |
| Descarga con token por query | ✅ 401 (fallback retirado) |
| Headers de seguridad | ✅ nosniff, DENY, HSTS |

### Notas
- La tabla `events` de producción está vacía — no hay eventos reales para probar el flujo de
  registro con carrito E2E; el despliegue se validó hasta el borde (JS ejecuta + API responde).
- Las páginas standalone referencian sus JS con `?v=12.44.804` (versión en que ese archivo
  cambió por última vez) — cache-busting correcto por archivo.
- Pendiente exclusivo del operador: **rotar el PAT de GitHub** (solo posible desde la web de
  GitHub) y **cambiar la contraseña del admin** (el admin de producción se creó por wizard;
  las credenciales no están en ningún archivo).

---

## 2026-09-05 — Endurecimiento integral de 5 fases (v12.44.804)

**Plan aprobado por el usuario:** análisis integral del proyecto → plan de resolución por fases (secretos/despliegue, seguridad de red y tokens, cableado de módulos, calidad, documentación).

### Fase 1 — Secretos y despliegue
- **`portainer-stack-v2.yml`** (nuevo, junto a `portainer-stack.yml` que queda como respaldo hasta verificación): token GitHub vía variable de entorno `GITHUB_PAT` de Portainer — nada literal en el YAML; guardia que aborta con mensaje claro si falta; Node 22 unificado con Dockerfile; **sin `chmod -R 777`** en la persistencia.
- **`docker-compose.yml`**: `env_file` con `required: false`, sin `container_name` fijo.
- **Pendiente del operador: rotar el PAT de GitHub** si alguna vez se pegó literal.

### Fase 2 — Seguridad de red y tokens
- **CORS** (`server.js`): política compartida `corsOriginCheck` para Express y Socket.io, evaluada en caliente. El auto-accept de IPs LAN ahora depende de `CORS_TRUST_LAN` (default: activo solo fuera de producción). Smoke test: LAN ajeno → 500, origen del propio host → 200, sin origen → 200.
- **Socket.io**: ya no arranca con `origin: '*'` ni muta `io.engine.opts.cors.origin` (cierra P3-5).
- **JWT por query string** (P2-1): `downloadBadges`/`downloadReport` en `app.js` usan fetch + header Authorization + blob; el fallback por query se conserva en `auth.js` por compatibilidad.
- **CSP** (P2-3 parcial): `scriptSrc` sin `'unsafe-inline'` — 11 scripts inline externalizados a `public/js/pages/*.js` (index, calendar, kiosk, landing, portal, registro×2, survey×2, ticket, wheel), misma posición, cuerpos byte-exactos. Restante documentado: `scriptSrcAttr`/`styleSrc` (≈450 handlers/estilos inline en app-shell).
- `findAvailablePort` ya no reescribe `.env` en producción.
- Plantilla de importación: contraseña de ejemplo cumple política (`Ejemplo2024Aa`); eliminado archivo vacío `70`; `package.json` `main` → `server.js`; `jspdf` se queda (sí se usa en 5 rutas backend).

### Hallazgo crítico colateral (P2-5) — registro público muerto desde v12.44.712
El script inline de `registro.html` tenía una **llave de cierre sobrante** (entró en el commit del carrito, `5baf26b` v12.44.712): todo el bloque dejaba de parsear en el navegador → el formulario público de registro quedaba en "loading" para siempre en producción. Corregido y verificado con babel/acorn. También corregidos en páginas públicas: `escJs` inexistente en portal (álbum), `toast` inexistente en wheel (ruleta), Leaflet cargado de unpkg.com bloqueado por CSP (landing → movido a cdn.jsdelivr.net), `closeModal` duplicado en wheel.

### Fase 3 — Cableado de módulos
- `SessionManager`, `EventManager`, `GuestManager` exportados en el barrel `public/js/modules/index.js` e integrados en `App` (`App.sessionManager/eventManager/guestManager`) — incremental, nada sustitutivo. Tests de módulos verdes.
- `?v=12.44.516` obsoleto → `?v=12.44.804` en los 25 imports de `app.js`.
- `public/js/src/frontend/api.js|utils.js` se quedan: `app.js` los importa activamente (duplicado documentado como deuda, no eliminado).

### Fase 4 — Calidad
- **ESLint: 8 errores → 0** (override ESM para 3 tests de módulos en `eslint.config.js`, globals de páginas, fix de parseo de wheel.js). Baseline de warnings en CI ajustada a 2100 (tramo 1 de la campaña: 2100 → 1000 → 500 → 100 → 0).
- **visual.test.js real** (P2-2): 20 tests estáticos (guardián CSP: ningún `<script>` inline + refs locales existentes) + modo live Playwright opcional contra `VISUAL_BASE_URL` (screenshots + errores de consola; se omite con aviso si no hay navegador).
- **`test:coverage` + `coverageThreshold`**: ratchet en 37% statements / 18% branches / 26% functions / 37% lines (cobertura real medida).
- **CVEs: 21 → 5** (`npm audit fix` + `nodemailer@10`; quedan solo moderadas transitive de uuid vía exceljs/googleapis — diferido, requiere majors).
- `console.log` de runtime de `socket/index.js` → `logger`; los de boot/migraciones/seed se conservan deliberadamente (corren antes del logger, visibilidad en docker logs).

### Fase 5 — Documentación
- `AUDIT_REPORT.md`: P2-1 mitigado, P2-2/P3-4/P3-5 resueltos, P2-3/P3-1/P3-3 parciales con detalle; nuevos P1-4 (token en stack), P2-5 (registro muerto), P3-6 (bugs de páginas).
- `ACTION_PLAN.md`: fila "Endurecimiento integral 12.44.804" en el registro.
- `README.md` y `docs/ARQUITECTURA_SISTEMA.md`: drift corregido (BD maestra real `data/system/database.db`, estructura real de archivos).

### Estado de tests
**299/299** (21 suites; 279 previos + 20 visuales estáticos; 1 live omitido sin navegador). ESLint 0 errores. Smoke E2E local verificado (health/CSP/CORS en producción y desarrollo).

### Pendiente para la próxima sesión
1. Operador: **rotar PAT de GitHub** y **cambiar la contraseña admin** de 192.168.2.17:3000.
2. Redeploy del stack check con `portainer-stack-v2.yml` (configurar `GITHUB_PAT` como variable del stack) y retirar `portainer-stack.yml` cuando esté verificado.
3. Continuar campaña ESLint (tramo 2: warnings 2100 → 1000) y CSP resto (scriptSrcAttr/styleSrc de app-shell).
4. Retirar fallback de token por query en `src/middleware/auth.js` una vez confirmado que nadie externo lo usa.

---

## 2026-08-30/31 — Seguridad de primer arranque (v12.44.802) + hardening de credenciales (v12.44.803)

**Commits:** `f56ba30` (seguridad, tag `v12.44.802`) · `ba0b5f2` (respaldo sesión anterior + `.zcode/` al `.gitignore`) · v12.44.803 (wizard Chrome + cero credenciales literales, tag `v12.44.803`)

### Hecho y verificado

- **Fin de credenciales expuestas (P1-2 de `AUDIT_REPORT.md`)**: retirados los seeds con
  `admin@check.com`/`admin123` de `src/utils/schema.js`, `database.js` y `setup.js`;
  `.env.example` y `ci.yml` sin valores expuestos. El seeding de admin ahora SOLO procede
  si `ADMIN_EMAIL` **y** `ADMIN_PASSWORD` están ambas definidas en el entorno
  (`seedAdminIfConfigured()`), y se niega si la contraseña es una de las expuestas.
- **Wizard de primer arranque**: `GET /api/setup/status` + `POST /api/setup/admin`
  (`src/routes/setup.routes.js`, rate-limited como login, auditado `SETUP_ADMIN_CREATED/REJECTED`).
  El POST solo funciona con la tabla `users` vacía (transacción); con usuarios → 403 siempre.
  UI de 3 pasos en `index.html` + `app.js` (`initApp()` consulta el estado antes de restaurar
  sesión; `App.showSetupWizard()`, guard en `App.showView`). Guía: `docs/user/07-administracion/12-primer-arranque.md`.
- **Política de contraseñas** (`src/security/password-policy.js`): mínimo 10 caracteres con
  mayúscula, minúscula y número; contraseñas expuestas (`admin123`, `changeme123`) prohibidas
  como contraseña nueva en setup/signup/reset/cambio/alta de usuarios (validation.js usa el
  schema fuerte centralizado).
- **Signup endurecido**: `POST /api/signup` ignora el rol del cliente — siempre `PRODUCTOR`.
- **Instalación Docker verificada** desde clon fresco de GitHub (build OK, entrypoint genera
  secrets, wizard E2E OK en contenedor, persistencia OK tras restart del contenedor).
- **v12.44.803**: el wizard y el login usan `autocomplete="username"` + atributos `name`
  para que Chrome sugiera y guarde la contraseña asociada al usuario; tests/CI/scripts
  **sin credenciales literales** (fixtures con contraseña aleatoria en runtime; CI usa
  `ci-run-${{ github.run_id }}-Aa1`). Responde a alerta de GitGuardian por pares
  email+contraseña sintéticos introducidos en v12.44.802 (falso positivo, higiene corregida).
- **Tests**: 279/279 en 16 suites (incluye `tests/setup.test.js` nuevo con BD temporal limpia).
- **Docs**: README/INSTALL sin credenciales por defecto; `AUDIT_REPORT.md` cierra P1-2;
  `ACTION_PLAN.md` cierra ítem 0.5 + registro "Hardening P1-2".

### Decisiones de la sesión

1. Sin bloqueo retroactivo de logins con contraseñas viejas (no existen instalaciones de
   terceros; el operador local cambia su contraseña tras desplegar).
2. Se conserva el seeding por env explícito (automatización headless Docker/CI), sin defaults.
3. Wizard simple sin 2FA en el flujo (la 2FA se activa después desde Mi Cuenta, como hoy).

### Pendiente (próxima sesión)

- **Hardening `docker-compose.yml`** (detectado en la verificación Docker):
  1. `env_file: .env` es obligatorio y rompe `docker compose up --build` en clon fresco
     (el `.env` no viene en el repo). Fix: `required: false` (Compose 2.24+) o confiar en el
     entrypoint, que ya crea el `.env` dentro del contenedor.
  2. `container_name: check-app` duro → conflicto si ya existe un contenedor con ese nombre.
     Quitar la línea (compose namespacea por proyecto).
  Menores: `version: '3.8'` obsoleto en compose; README enlaza `DOCKER_INSTALL.md` que no existe.
- Opcional: paso de 2FA en el wizard; cablear en el barrel los módulos respaldados
  (`SessionManager`, `EventManager`, `GuestManager` — hoy sin importar; por eso `ba0b5f2` no llevó bump).
- **Operador local**: cambiar la contraseña del admin de la instancia `192.168.2.17:3000`
  tras el Redeploy (la actual es una de las expuestas; la nueva debe cumplir la política).
- Nota: durante la sesión se detectó un `git reset` externo (~00:38 local) que descartó los
  docs del cierre; fueron re-creados en el commit de docs correspondiente.

---

## 2026-11-13 (tarde) — v12.44.839 `cff7e44` / v12.44.840 `3a312db` — botón Juegos cerrado EN VIVO
- Reclamo del dueño: "botón Juegos resuelto" era falso. Verificación forense: deploy 838 fiel (checksums), pero el fix real estaba sin comprometer en el working tree.
- v12.44.839: 2ª ronda de auditoría aterrizada (email×3, GDPR sin auth fuera, switchConfigTab DOM, sugerencias, removeParent, propuestas) + VERSION interna 815→839 + AUDIT_DELTA-2026-10-05 al repo. Suite 455✓. Deploy backup+rsync+md5 verificado.
- Validación EN VIVO (cuenta QA creada en producción, limpieza verificada a 0 después): detectó regresión de la propia 839 — el prefijo de ids ocultaba al contenedor config-content-wrapper → hub invisible (alto 0) pese a checks programáticos verdes. Solo la captura de pantalla lo reveló.
- v12.44.840: derivar pestañas por CLASE .config-tab-content (28 exactos). Captura final en producción: hub con los 6 juegos visible. El dueño debe confirmar con su clic real (cabecera del evento en "Cargando…" por confirmar).
- Hallazgos nuevos: N1 PRODUCTOR sin group_users no ve eventos; N2 go-to-signup sin elemento; N3 sesión muere al reiniciar contenedor; N4 npm audit 10 vulns (1 crítica); escalada PRODUCTOR y compliance 404 SIGUEN abiertos (verificados hoy contra HEAD).
- Doc maestro actualizado con atribuciones corregidas: docs/AUDITORIA-2026-11-13-COMPLETA.md §9.

## 2026-11-13 (noche) — v12.44.841 `df29332` / v12.44.842 `c1c951f`+`5301a30` — ronda de seguridad
- v841: 34 imports internos de app.js desbloqueados (?v=818→841). Deploy verificado.
- v842: escalada PRODUCTOR cerrada (grupo obligatorio en PUT/DELETE/role, ADMIN intocable), compliance deja de dar 404 (getEventDb + hasEventAccess + event_id), 2FA exige contraseña (3 flujos UI + tests), npm audit 10→1 alta (zod@4 breaking documentado, dompurify crítico cerrado 3.4.17).
- Validación EN VIVO con 4 cuentas QA en producción: 403 en toda escalada, 200 en mismo grupo, 2FA 400/403, compliance 403 ajeno / consulta propia operativa. Captura del modal de contraseña. Limpieza verificada a 0 (recursiva por FK, usuarios reales intactos).
- Suite 455✓ tras cada paso. Guía de usuario 2FA actualizada (docs/user/10-seguridad/01).
- Nota: existe e2e-prod@test.local ADMIN en producción (previa) — recomendar baja.

## 2026-11-14 (madrugada) — v12.44.843/844/845 — login descuadrado + resto de seguridad alta + zod4
- v843: login descuadrado tras logout (flex en línea → fila) CORREGIDO y validado con captura; wipe por versión preserva sesión (N3 cerrado, validado en vivo); registro alcanzable (N2); PRODUCTOR ve sus propios eventos (N1, validado).
- v844: webhooks globales solo ADMIN (5 rutas+listado+POST), apikeys hash+scopes estrictos+orden de middlewares+columna scopes, plugins esquema unificado+ownership, undo/redo con roles, Pagos #1-#8 (cupón a Stripe, webhook atómico, metadata merge, triggerWebhooks orden real, firma ecommerce, api_key enmascarada), Mailing compositor/prueba/adjuntos/XSS-iframe/duplicate, Encuestas builder/CSV/agenda/polls/certificados, XSS álbum+admin, N5 cabecera. Validación en vivo con 4 cuentas QA + limpieza recursiva a 0 + 3 BD huérfanas fuera + e2e-prod@test.local a PENDING.
- v845: zod@4.6.7 — npm audit producción = 0 vulnerabilidades (mañana: 10/1 crítica). Suite 455✓. Smoke en vivo de validación.
- Tag v12.44.842 movido a ff08275 (precedente v828) y cuenta e2e desactivada por orden del dueño ("resuelve todo").

## 2026-11-26 — v12.44.846 — Fase 1 de la auditoría externa 2026-11-25 (parche de seguridad)
- Informe de otro agente verificado (77/107 confirmados, 29 con matices, 1 falso) y remediación por fases: `docs/AUDITORIA-2026-11-25-REMEDIACION.md`.
- Fase 0 (producción, solo lectura): llaves estables en el `.env` del host (el riesgo de llaves efímeras no aplica), sin Redis, contenedor como root, respaldos sin `data/events/*.db` (D2 confirmado en producción).
- Fase 1: S1 (la importación ya no deja hacerse ADMIN ni tocar grupos/eventos ajenos), S2, S3, S4 (borrado de archivos por el logo del gafete), S10, S12 (token de portal firmado), S7 (destinos de red interna), S9, H1-H5, H7-H9, H11, H13, D1, D8, N1, N3, S13, F1; S11 y G1 parciales (resto en Fases 3-4).
- Suite 483✓ (+28 tests nuevos). ESLint 0 errores. `scripts/bump-version.js`: una sola versión de `?v=` en los archivos principales.
- Commit `967645d`, tag `v12.44.846`. Deploy: 60 archivos con md5 idéntico; contenedor sano a los 18 s. Validación EN VIVO con cuenta PRODUCTOR de prueba (borrada, 0 restantes): 20/20 comprobaciones (escalada por importación rechazada, 403 en eventos/grupos ajenos, logo con `../` → 400, portal y networking sin token → 403, kiosco 200, BD del evento reparada con 978 invitados, captura de la pantalla de acceso). Detalle en `docs/AUDITORIA-2026-11-25-REMEDIACION.md`.
- Observado (preexistente, no regresión): el PRODUCTOR de producción no es dueño de ningún evento y los 2 eventos están sin grupo, por eso su listado da 0.

## 2026-11-26 — v12.44.847 — Fase 2 de la auditoría externa 2026-11-25 (respaldos y persistencia)
- Respaldos: además de la BD general se respaldan (cifrados) las BDs de evento —donde viven los invitados— y los archivos subidos. Antes un respaldo "correcto" no servía para recuperar a los asistentes.
- Contenedor sin root (usuario dedicado uid 10001), sin `chmod -R 777`, script de arranque a prueba de `.env` de solo lectura y con detección de puerto real; logos y fotos bajo `DATA_PATH`.
- Commit `10983ee`, tag `v12.44.847`. Producción corre SIN ROOT (uid 10001) desde `docker compose up -d`; datos con dueño 10001 y sin escritura para otros. Validación EN VIVO 8/8: respaldo del evento restorable (978 invitados, cifrado), `POST /api/system/backup` con el sistema nuevo, logs activos, salud 12.44.847, captura de la pantalla de acceso.
- `DEPLOY_WEBHOOK_SECRET` ya no se autogenera: definirlo en el entorno si se usa el auto-despliegue por webhook.
- Incidencia evitada: el compose del repo se copió sobre el de producción; se restauró desde el respaldo antes de recrear el contenedor. El compose de producción nunca se despliega desde el repo.

## 2026-11-26 — v12.44.848 — Fase 3 de la auditoría externa 2026-11-25 (funcionalidades rotas)
- Kiosco clicable; check-in de invitados importados/Stripe; certificados PDF; sesiones y ponentes; estadísticas sin doble conteo; al borrar un evento se borra su BD; el teclado ya no dispara acciones; gafetes sin XSS; webhook de pago; pagos (categorías, aforo, redirecciones, cupones); push; Google Sync; correo; juegos.
- Control de acceso por evento en 113 rutas más (32 routers) y `state` de Google firmado.
- Error real encontrado de paso: un premio con chance 0 salía ~1 de cada 100 jugadas en tragamonedas, rueda y raspa (era también la causa de un test intermitente).
- Commit `3e458af`, tag `v12.44.848`. Deploy: 79 archivos con md5 idéntico. Validación EN VIVO: check-in y deshacer de un invitado que solo está en la BD del evento, 403 para PRODUCTOR ajeno en 3 routers, certificados 404 (antes 500), sondeos públicos 404 (antes 401), control de quiz sin token 401, estadísticas 979 = 979, limpieza 0, captura de la pantalla de acceso. Suite 507✓ (+18). Pendiente detallado en `docs/AUDITORIA-2026-11-25-REMEDIACION.md` §6.

## 2026-11-26 — v12.44.849 — Fase 4 de la auditoría externa 2026-11-25 (CI y tests)
- Lint bajo el umbral del CI: 503 avisos, 0 errores (antes 631 y 2). `ci.yml` arreglado; el workflow sigue desactivado por orden del dueño y se verificó en local.
- Prueba de humo de routers: 52 cargan y 246 rutas GET sin ningún 500. Encontró 3 errores reales (Excel de invitados, evento por slug, estadísticas de encuesta), corregidos.
- Commit `21860c3`, tag `v12.44.849`. Deploy: 63 archivos con md5 idéntico. Validación EN VIVO: 488 llamadas a 245 rutas GET sin ningún 5xx; evento por enlace 200 (antes 500); Excel de invitados 200 con 53 KB reales (antes 500 siempre); estadísticas de encuesta 404; captura de la pantalla de acceso. Suite 511✓ (+4).
- **Plan de 4 fases de la auditoría externa CERRADO.** Avisos operativos y pendientes en `docs/AUDITORIA-2026-11-25-REMEDIACION.md` §8.

## 2026-11-27 — v12.44.850 — segunda remediación de la auditoría 2026-11-25 (pendientes de §6/§7)
- Páginas públicas reparadas: boleto digital, registro con pago, portal del asistente (incluye HTML balanceado y voto múltiple), calendario.
- BDs de evento: invitados visibles para listado, API v1, inteligencia, SMS, leaderboard, networking y certificados.
- Correo: campañas programadas ya llenan la cola; límite diario real con caché.
- Socket.io: JWT por conexión; salas de evento con sesión, quiz abierto a jugadores; identidad del editor inmune a suplantación.
- Lint 631→247 (0 errores) sin borrar nada vivo; prueba de humo de 299 escrituras que encontró y cerró 4 errores reales (entre ellos PUT de eventos, que fallaba con CUALQUIER actualización parcial).
- Suite 513✓ (+2 suites: escritura y routers con prefijos reales). Deploy y validación en vivo: se anotan al cerrar.

## 2026-11-27 — v12.44.851 — cierre de la segunda remediación (correcciones de la validación en vivo)
- by-id y búsqueda por qr_token también en BDs de evento; categorías públicas sin la columna inexistente; voto múltiple completo (frontend + backend + migración FK de poll_votes/leaderboard/point_history).
- Producción: 33 archivos md5 idéntico, migración "✓ 3 tabla(s) reconstruidas", validación en vivo 21/21.
- Suite 516✓ (+3: by-id, categorías, voto múltiple con una fila por opción y puntos una sola vez).

## 2026-11-27 — v12.44.852 — cierre total de los pendientes de la auditoría 2026-11-25
- CSP: 0 onclick/0 script inline verificado; F15/F16/F17 cerrados; socket.io cargado en la app (G3).
- Pooling de correo; chatbot/analytics/bi leen BDs de evento; smoke de socket con cliente real 5/5; P1-P11 accionables (incluye undo de cambios de evento real y LRU de conexiones); Swagger 15→435 paths (mapa generado de 557 endpoints) y SDK ampliado.
- Suite 30 suites, 521✓ en tres pasadas. Lint 0 errores / 247 avisos. Deploy y validación en vivo: se anotan al cerrar.

## 2026-11-27 — v12.44.852 (etiqueta movida a `04cd6dc`) — cierre total, validación 15/16→OK
- Validación en producción: analytics/bi ven 978 invitados; spec OpenAPI 435 paths cargado por el servidor (swagger-jsdoc/ui-express pasan a dependencies: estaban en dev y Swagger SIEMPRE estuvo silenciado en producción); handler de salida y unrefs verificados en el archivo desplegado.
- Etiqueta v12.44.852 movida dos veces durante el cierre de swagger (deps + anotación trivias).

## 2026-11-27 — v12.44.853 — residual honesto resuelto
- Logger async por lotes con flushSync en apagado/crash/exit (errores siempre sync); backup no bloqueante (gzip async + fs.promises, await faltante de uploads corregido por test).
- Auditor de funciones de páginas: 480/480 vivas con evidencia; 2 muertas demostradas en wheel.js eliminadas; test de bloqueo deadCount===0.
- Suite 32 suites, 527✓. Deploy y validación en vivo: se anotan al cerrar.

## 2026-11-27 (cierre) — v12.44.853 validada en producción 7/7
- Logger por lotes volcando cada ~500 ms (verificado con mtime del archivo); flushSync en apagado/crash/exit verificado en el código desplegado.
- Backup async por API: cifrado, restorable (integridad ok), BD del evento incluida.
- Auditor de funciones en producción: 480/480 vivas, 0 muertas; wheel.js sin las 2 eliminadas.
- Commits: `3630bcc` (fix residual) + `76ae026` (docs). Etiqueta v12.44.853.
