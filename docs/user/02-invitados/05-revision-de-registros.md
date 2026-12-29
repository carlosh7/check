# Revisión de registros (pre-inscripciones)

> **Versión:** v12.44.856+ | **Módulo:** Evento → Configuración → Pre-Reg (participantes)

## ¿Para qué sirve?
Cuando el organizador quiere **revisar quién se registra** antes de confirmar el acceso: cada registro público entra como *solicitud pendiente*, sin invitado ni código QR, hasta que alguien lo aprueba.

Sirve para eventos con aforo, con público invitado o donde simplemente no vale con que cualquiera se inscriba.

## Estado por defecto
**Apagado.** Si no lo enciendes, el registro público funciona como siempre: el visitante entra directo y recibe su QR en el acto.

## Encender la revisión en un evento
1. Abre el evento y entra en **Configuración → Ajustes**.
2. Busca la tarjeta **Revisión de registros** y marca el interruptor.
3. Pulsa **Guardar Cambios**.

## Lo que ve el visitante
Al registrarse, el formulario le muestra:

> Recibimos tu registro. El organizador debe aprobarlo.

No recibe QR todavía y **no se crea ningún invitado** en el evento.

## Revisar las solicitudes
1. En el evento, entra en **Configuración → Pre-Reg** (grupo *Participantes*).
2. Arriba a la derecha verás cuántas solicitudes hay: *"N solicitud(es) en pendientes"*.
3. Cada fila muestra el nombre, el correo y la fecha.

### Aprobar
1. Pulsa el botón verde con el ✓ de la fila.
2. Confirma.
3. **Se crea el invitado con su código QR**, listo para el check-in. La solicitud pasa a *Aprobadas*.

### Rechazar
1. Pulsa el botón rojo con la ✗ de la fila.
2. Confirma.
3. La solicitud pasa a *Rechazadas*. **No se crea ningún invitado.**

### Consultar por estado
Los botones **Pendientes / Aprobadas / Rechazadas** filtran la tabla.

## Bueno saber
- Si la misma persona intenta registrarse otra vez mientras está pendiente o aprobada, el formulario se lo impide (no se duplica).
- Aprobar dos veces la misma solicitud no duplica al invitado: el sistema responde que ya fue revisada.
- Solo pueden ver y revisar las solicitudes quienes tienen acceso al evento (su dueño, su equipo o un ADMIN).
- Las solicitudes aprobadas y rechazadas se conservan como registro; las pendientes y las rechazadas se pueden borrar a mano desde la API si hiciera falta.
- ¿Quieres que el registro vuelva a ser directo? Apaga el interruptor en **Ajustes** y guarda.

## Relacionado
- [Configurar evento](../01-eventos/02-configurar-evento.md)
- [Check-in](02-checkin.md)
- [Formulario de registro con campos condicionales](../11-crecimiento/02-formulario-registro.md)
