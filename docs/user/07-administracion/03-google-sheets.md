# Conectar Google (cuenta, Sheets y Calendar)

> **Versión:** v12.44.863 | **Módulo:** Sistema → Integraciones → Google Sheets

> **⚠️ Aviso honesto:** el flujo completo con Google (la ventana de autorización, la creación
> de la hoja y la carpeta en Drive) fue corregido y probado por código y con simuladores durante
> la auditoría de diciembre de 2026, pero **no fue verificado con una cuenta real de Google**.
> Si algo de lo descrito aquí no cuadra con lo que ves en pantalla, mándalo al equipo como
> hallazgo.

## ¿Para qué sirve?

Conectar una cuenta de Google a Check Pro para que la aplicación trabaje con tu Drive y tus
hojas de cálculo: al exportar un evento crea (o actualiza) una **hoja de Google Sheets** con la
lista de invitados y deja en tu **carpeta de Drive** dos PDF (un reporte del evento y los
gafetes con código QR). También puede crear el evento en tu **Google Calendar**. Para la
sincronización automática (cada cuánto se exporta, exportar al registrar entradas), ve a
[Google Sheets sincronización](04-google-sheets.md).

## Requisitos previos

- [ ] Un proyecto en **Google Cloud Console** con la API de **Google Sheets** habilitada y
  credenciales de tipo OAuth (un *Client ID* y su *Client Secret*; son, respectivamente, el
  «nombre de usuario» y la «contraseña» con la que Check Pro se presenta ante Google).
- [ ] En esas credenciales de Google, agregar como **URI de redirección autorizada** la
  dirección `https://tu-dominio/api/google/callback` (con el dominio real de tu Check Pro).
  La pantalla te lo recuerda con un texto de ejemplo.
- [ ] Que un administrador haya guardado esas tres piezas (Client ID, Client Secret y
  Redirect URI) en **Sistema → Integraciones → Google Sheets** (paso 1, abajo). Sin ellas,
  todo lo demás responde «Google OAuth no configurado».

> **Bueno saber:** esas credenciales se guardan **en la configuración de la aplicación** (la
> tabla de ajustes internos), no en variables de entorno del servidor. La única variable de
> entorno relacionada es opcional: `GOOGLE_OAUTH_STATE_SECRET` (una clave extra con la que el
> servidor firma los enlaces de autorización para que nadie pueda suplantarlos; si no se
> define, se usa la clave general de sesión del sistema).

## Quién puede qué

| Acción | Quién puede |
|--------|-------------|
| Configurar el OAuth global (Client ID, Secret, Redirect URI) | ADMIN o PRODUCTOR |
| Conectar cuentas de Google a una empresa | ADMIN o PRODUCTOR (para su empresa; el ADMIN para cualquiera) |
| Ver, renombrar o quitar cuentas de una empresa | Miembros de esa empresa y ADMIN |
| Conectar/desconectar tu cuenta Google personal | Cualquier persona con sesión |
| Elegir la cuenta y el modo de sincronización del evento | ADMIN o PRODUCTOR con acceso al evento |
| **Exportar** el evento a Sheets | ADMIN, PRODUCTOR u ORGANIZER con acceso al evento |
| **Importar** desde Sheets | ADMIN o PRODUCTOR con acceso al evento |
| Enviar/quitar el evento de Google Calendar | ADMIN o PRODUCTOR con acceso al evento |

## Paso 1 · Configurar el OAuth global (una sola vez)

1. Menú lateral → **Sistema** → grupo **Integraciones** → pestaña **Google Sheets**.
2. En la tarjeta **Configuración OAuth Global** rellena:
   - **Client ID** (termina en `apps.googleusercontent.com`).
   - **Client Secret** (empieza por `GOCSPX-…`; se escribe oculto).
   - **Redirect URI**: `https://tu-dominio/api/google/callback`.
3. Pulsa **Guardar configuración OAuth**.

## Paso 2 · Conectar una cuenta de Google a una empresa

Cada empresa (*grupo*) puede tener varias cuentas conectadas, cada una con una etiqueta para
reconocerla (por ejemplo «Cuenta del cliente Hotel X»).

1. En la misma pestaña, tarjeta **Cuentas conectadas por empresa**, elige la **empresa** en el
   selector.
2. Aparece el formulario para añadir: escribe la **Etiqueta para la cuenta**.
3. Pulsa **Conectar cuenta Google**. Se abre una **ventana emergente** con la pantalla de
   Google: inicia sesión con la cuenta que quieres enlazar y acepta los permisos.
4. Al terminar, la ventana muestra «✅ Cuenta conectada» con el correo enlazado. Al volver a la
   pestaña, la cuenta aparece en la lista con su etiqueta y su correo.

Los permisos que se piden a Google son: **Sheets** (leer y escribir hojas), **Drive** (solo
archivos que la propia aplicación crea) y **Calendar** (crear y editar eventos del calendario).

En la misma lista puedes **renombrar** la cuenta (icono del lápiz) o **quitarla** (icono de la
papelera; pide confirmación y avisa de que los eventos que la usan se desvinculan). Al quitarla,
el permiso se revoca también del lado de Google y los eventos que la tenían pasan a modo manual
sin cuenta.

## Paso 2b · Alternativa: conectar tu cuenta personal

Si prefieres no crear cuentas por empresa, cada persona puede enlazar **su propia cuenta**:

1. **Sistema** → grupo **Equipo y Acceso** → pestaña **Perfil**.
2. Tarjeta **Mi cuenta Google**: pulsa **Conectar Google** y completa la ventana de Google.
3. La tarjeta pasa a mostrar «✅ Conectada: tu-correo» con la fecha desde la que está enlazada.
4. Para deshacerlo, pulsa **Desconectar** (avisa de que los eventos sin cuenta asignada dejan de
   sincronizarse).

## Paso 3 · Elegir la cuenta del evento y su modo de sincronización

1. Abre el evento → **Configuración del evento** → grupo **Negocio** → pestaña **Google Sheets**.
2. En **Cuenta Google**, elige una opción de la lista:
   - **-- Sin conexión --**: el evento no exporta nada.
   - **🙋 Mi cuenta (tu-correo)**: usa tu cuenta personal (solo aparece si la conectaste en el
     paso 2b; al guardarla, el evento queda «sin cuenta fija» y el sistema usa la cuenta
     personal de quien creó el evento cuando toca exportar).
   - Las **cuentas de la empresa** del evento, con su etiqueta y correo.
3. Elige el **Modo de sincronización**: *Manual*, *Por check-in* o *Programado*. En
   *Programado* aparece el campo **Intervalo (minutos)**, que admite de 5 a 1440 (un día).
4. Pulsa **Guardar configuración**. Debajo queda anotada la última sincronización.

Detalle del import y el modo *Por check-in* en [Google Sheets sincronización](04-google-sheets.md).

## Paso 4 · Exportar el evento a Sheets (manual)

1. En la misma pestaña, pulsa **Exportar ahora**.
2. Al terminar ves «Exportado correctamente» con el número de invitados sincronizados y el botón
   **Abrir carpeta en Drive**.
3. Lo que se crea en tu Drive:
   - Carpeta **Check Pro** → subcarpeta con el nombre de la **empresa** (o «Sin Empresa») →
     subcarpeta con el nombre del **evento**.
   - Dentro, la hoja «**Nombre del evento - Invitados**» (si ya existía, se reescribe) con las
     columnas: Nombre, Email, Organización, Teléfono, Género, Estado, Check-in, Hora Check-in y
     Categoría.
   - Los PDF «**Nombre del evento - Reporte.pdf**» (totales, check-ins y tasa de conversión) y
     «**Nombre del evento - Gafetes.pdf**» (los gafetes con el código QR de cada invitado).

## Paso 5 · Importar desde Sheets

1. En la misma pestaña, pulsa **Importar desde Sheets**.
2. Confirma el aviso («Se importarán los invitados desde la hoja vinculada. Los duplicados se
   omitirán.»).
3. Aparece «Importados N invitados» con el número de filas nuevas.

Qué se importa: la hoja del evento («Nombre del evento - Invitados», la que crea la
exportación), primera pestaña «Invitados». Las columnas que se leen son **Nombre**, **Email**,
**Organización** y **Teléfono** (basta con que exista al menos *Nombre* o *Email*) y una columna
**Estado**/Status opcional, que admite en texto: lead, contactado, confirmado, asistió (o «Sí»),
no interesado. Las filas sin nombre y sin correo se saltan, y los correos que ya existen en el
evento no se duplican; cada invitado nuevo sale con su código QR.

> **Bueno saber:** la importación trabaja con la **cuenta de empresa** asignada al evento. Si el
> evento usa tu cuenta personal (opción «Mi cuenta»), la importación responde «No hay cuenta
> asignada» — en ese caso exporta primero con una cuenta de empresa asignada, o importa los
> invitados desde el propio panel (ver [Importar invitados](../02-invitados/01-importar.md)).

## Paso 6 (opcional) · Google Calendar

1. En la pestaña **Google Sheets** del evento, bloque **Google Calendar**:
   - **📅 Sincronizar con Calendar**: crea (o actualiza, si ya se había enviado) el evento en el
     calendario principal de la cuenta conectada y muestra el enlace «Ver en Google Calendar».
   - **🗑 Quitar de Calendar**: lo elimina del calendario.
2. La sincronización usa el nombre, la descripción, el lugar y las fechas del evento. La hora se
   envía con la zona horaria *America/Mexico_City* (fijo en esta versión).

## Solución de problemas

| Problema | Causa probable | Qué hacer |
|----------|----------------|-----------|
| «Google OAuth no configurado» al conectar | El paso 1 no se hizo (o quedó a medias) | Que un ADMIN/PRODUCTOR guarde Client ID, Secret y Redirect URI |
| La ventana de Google no se abre | El navegador bloqueó la ventana emergente | Permite las ventanas emergentes del sitio y reintenta |
| «Enlace de autorizacion invalido o caducado» | El enlace de autorización vale 10 minutos | Cierra la ventana y vuelve a pulsar «Conectar cuenta Google» |
| «No perteneces a este grupo» al ver cuentas de una empresa | No eres miembro de esa empresa | Pide a un miembro o al administrador que gestione esas cuentas |
| «Este evento no tiene una cuenta Google asignada…» al exportar | El evento quedó sin cuenta | Asigna una cuenta en la pestaña **Google Sheets** del evento, o conecta tu cuenta personal |
| «Token expirado. Reconecta la cuenta.» | El permiso de la cuenta venció en Google | Vuelve a conectar esa cuenta (paso 2 o 2b); el sistema anula el permiso vencido de la cuenta del evento |
| «No hay spreadsheet vinculado. Exporta primero.» al importar | Todavía no existe la hoja del evento | Pulsa **Exportar ahora** una vez y luego importa |
| «La hoja debe tener al menos columnas Nombre o Email» | La primera fila de la hoja no tiene esos títulos | Pon los títulos «Nombre» y «Email» en la primera fila de la pestaña «Invitados» |
| Importó menos filas de las esperadas | Correos ya existentes se omiten; filas sin nombre y sin correo se saltan | Es el comportamiento esperado; revisa la hoja |
| El evento no aparece en Calendar con la hora correcta | La zona horaria enviada es fija (*America/Mexico_City*) | Ajusta la hora del evento o mueve la cita en Calendar |

## Relacionado

- [Google Sheets sincronización](04-google-sheets.md)
- [Importar invitados](../02-invitados/01-importar.md)
- [Exportar](../02-invitados/04-exportar.md)
