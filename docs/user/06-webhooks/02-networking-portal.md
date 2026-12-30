# Networking para asistentes (portal)

El asistente, desde su portal:
- Ve su **QR personal** y su **puntaje de networking** (conexiones únicas).
- **Escanea** el QR de otro asistente para conectar (o acepta una **sugerencia** con 1 click — prioriza conexiones en común).
- Ve su lista de conexiones con nombre, email y organización.

Los organizadores ven los leads/conexiones en el tab Networking del evento.

## Un solo código para todo (v12.44.859)

El QR que muestra cada asistente sirve tanto para **registrar su entrada en el kiosco** como
para **conectarse por networking**: al escanearlo, el servidor reconoce al otro asistente solo
si es del **mismo evento**. Nadie se puede conectar consigo mismo, y escanear dos veces al
mismo asistente no duplica la conexión.

Mensajes que puede ver al escanear:
- «✅ ¡Conexión realizada con …!» — conectados.
- «Ya estás conectado con …» — ese QR ya lo tenía registrado.
- «¡Este es tu propio código!» — escaneó su propio QR.
- «Ese código no es de este evento» — el QR pertenece a otro evento.
- «No se reconoce ese código» — el QR no identifica a ningún asistente.
