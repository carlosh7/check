# Exportar a calendario

> **Versión:** v12.44.696+ | **Módulo:** Eventos

## ¿Para qué sirve?
Los invitados pueden agregar el evento a su calendario desde la página de invitación.

## Cómo funciona
En la landing page del evento, el botón **📅 Agregar** descarga un archivo `.ics` que se abre automáticamente en:
- Google Calendar
- Outlook
- Apple Calendar
- Cualquier app compatible con CalDAV

## Datos incluidos
- Nombre del evento
- Fecha y hora de inicio
- Fecha y hora de fin (si está configurada)
- Ubicación
- Descripción

## El día y la hora correctos (v12.44.863)
Hasta la v12.44.862 el archivo podía salir con el día o la hora equivocados: un evento con **fecha sin hora**
aparecía el día anterior en Colombia, y uno **con hora** caía cinco horas antes (el servidor trabajaba con la
hora del meridiano en vez de con la de Colombia). Ahora:
- **Evento con fecha sin hora** (por ejemplo «14 de febrero de 2027»): se exporta como **evento de todo el día**.
  Si le pusiste fecha de fin, abarca hasta ese día incluido.
- **Evento con fecha y hora**: sale a la hora que escribiste, entendida en la hora de Colombia (la instalación
  puede tener otra hora configurada; la variable se llama `APP_TIMEZONE`). El calendario de cada invitado la
  convierte a la suya, como cualquier invitación.
- La sincronización con **Google Calendar** sigue las mismas reglas; antes fijaba la hora de Ciudad de México.

## Ver también
- [Landing de invitación](02-landing-qr.md)
