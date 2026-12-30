# Check-in

> **Versión:** v12.44.0+ | **Módulo:** Invitados

## ¿Para qué sirve?
Registrar la asistencia de los invitados al evento, ya sea manualmente o mediante código QR.

## Requisitos previos
- [ ] Evento creado con invitados registrados
- [ ] Cada invitado tiene un código QR único (se genera automáticamente al registrarse)

## Pasos — Check-in manual

### Desde la tabla de invitados
1. Ve a **Configuración del Evento** > pestaña **"Invitados"**
2. Busca al invitado en la tabla
3. Haz clic en el botón **"Check-in"** en la fila del invitado
4. Se marca como **asistió** con la hora actual

### Desde el escáner QR
1. En la misma pestaña, haz clic en **"Escanear QR"**
2. Apunta la cámara al código QR del invitado (puede ser desde su teléfono o ticket impreso)
3. El sistema detecta automáticamente al invitado y marca su asistencia
4. Verás un mensaje verde de confirmación

## Kiosco de auto-registro (tablet en la puerta)
Un asistente también puede registrarse él mismo desde una tablet:
1. Abre el evento → **Configuración del Evento** → **Ajustes** → tarjeta **"Kiosco de auto-registro"**
2. Pulsa **copiar** y pega ese enlace en el navegador de la tablet (lleva la clave del evento dentro)
   — desde la versión 12.44.858 el enlace abre el kiosco de verdad; si tienes uno copiado antes, vuelve a copiarlo
3. En el kiosco, el asistente se busca por nombre o escanea su código QR y queda marcado como presente
4. Para leer con la cámara, pulsa **"Escanear código QR"** y acepta el permiso de cámara que pide el navegador.
   Si la cámara no puede abrirse (sin cámara, sin permiso), el propio recuadro lo dice en letras.

El enlace solo funciona para ese evento. Si se filtra, pulsa **renovar clave** (↻) en la
misma tarjeta: las tablets con el enlace anterior dejarán de funcionar. Detalle completo en
[Kiosco y su clave](../13-cumplimiento-legal/README.md).

> **Novedad de la versión 12.44.858 — el lector de cámara del kiosco por fin funciona.** Hasta la versión
> 12.44.857 estaba roto por dos causas a la vez: la librería del lector se pedía a una dirección que no
> existía y el propio servidor prohibía usar la cámara en todas sus páginas. Si una tablet venía mostrando
> el recuadro vacío, basta con volver a cargar la página del kiosco.
>
> **Novedad de la versión 12.44.859 — el kiosco entiende TODOS los códigos de la aplicación.** Los tres
> que existen hoy:
>
> 1. **La credencial impresa** (y el código del **portal del asistente**): lleva por dentro la clave
>    secreta del invitado. Es el formato de siempre y el preferido.
> 2. **El billete digital** (el enlace que se envía por WhatsApp o correo): su código lleva el número del
>    invitado y del evento, y ahora el kiosco lo acepta sin problema.
> 3. **Códigos viejos del portal** ya abiertos en teléfonos (imágenes descargadas antes de esta versión):
>    también se aceptan, siempre que la tablet tenga la clave del evento.
>
> En todos los casos la tablet debe tener la clave del evento (viene en su enlace): sin esa clave, los
> códigos que identifican por número se rechazan y no se registra a nadie. Si el código escaneado es de
> **otro evento**, el kiosco lo dice en letras: *"Ese código no es de este evento"*. Y si el texto que
> llega no es un código de la aplicación, avisa *"Código no reconocido"* en vez de quedarse mudo.

## Historial de check-in
La tabla de invitados muestra:
- ✅ **Check-in realizado** — con fecha y hora exacta
- ⬜ **No ha llegado** — pendiente de asistencia
- Los filtros permiten ver solo los que asistieron o los pendientes

## Exportar asistencias
Puedes descargar el listado de asistentes desde el botón **"Exportar"** en la tabla de invitados. Formatos disponibles: Excel, CSV y PDF.

## Solución de problemas
- **El QR no se escanea** — el invitado puede mostrar el código desde su email de confirmación o desde el ticket impreso
- **"Ya registrado"** — el invitado ya hizo check-in previamente
- **Cámara no disponible** — usa el check-in manual desde la tabla
- **El lector del kiosco sale vacío o dice que no está disponible** — actualiza a la versión 12.44.858 o
  posterior y vuelve a cargar la página del kiosco (hasta la 12.44.857 el lector no podía funcionar)
- **"Código no reconocido"** — lo escaneado no es un código de la aplicación (una dirección web ajena, por
  ejemplo): prueba con la credencial impresa, el billete digital o el código del portal; si no, busca al
  invitado por nombre
- **"Ese código no es de este evento"** — el código escaneado pertenece a otro evento: no se registra
- **"Kiosco no autorizado para este evento"** — el enlace de esa tablet trae una clave que ya se renovó:
  vuelve a copiar el enlace de la tarjeta **"Kiosco de auto-registro"**

## Ver también
- [Importar invitados](01-importar.md)
- [Exportar invitados](04-exportar.md)
