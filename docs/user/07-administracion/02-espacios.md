# Espacios físicos (venues)

> **Versión:** v12.44.863 | **Módulo:** Sistema → Integraciones → Espacios

## ¿Para qué sirve?

Un **espacio** (*venue*, en inglés) es el **sitio físico donde ocurre el evento**: un hotel, un
salón de fiestas, un centro de convenciones, la sede de tu empresa… En Check Pro guardas cada
sitio una sola vez — con su nombre, dirección, para cuánta gente alcanza y qué recursos ofrece
(proyector, sonido, estacionamiento…) — y luego lo asignas a los eventos que se celebran ahí.
Así no tienes que reescribir la dirección en cada evento, y la cabecera del evento siempre
muestra dónde se hace.

## Dónde está

Menú lateral → **Sistema** → grupo **Integraciones** → pestaña **Espacios**.

En esa pantalla verás una tabla con las columnas **Nombre**, **Dirección**, **Capacidad**,
**Recursos** y **Acciones**, y el botón **+ Espacio** arriba a la derecha.

## Quién puede qué

| Acción | Quién puede |
|--------|-------------|
| Ver la lista de espacios y su detalle | Cualquier persona con sesión iniciada |
| Crear un espacio | ADMIN o PRODUCTOR |
| Editar un espacio | ADMIN o PRODUCTOR |
| Asignar un espacio a un evento | ADMIN o PRODUCTOR (con acceso al evento) |
| Borrar un espacio | Solo ADMIN |

(*ADMIN* es el administrador del sistema; *PRODUCTOR* es quien organiza los eventos de su
empresa.)

## Crear un espacio

1. Entra en **Sistema → Integraciones → Espacios**.
2. Pulsa **+ Espacio**.
3. Rellena la ventana que se abre:
   - **Nombre** (obligatorio): por ejemplo «Hotel Real — Salón Emperador». Si lo dejas vacío,
     la ventana avisa «El nombre es requerido» y no guarda.
   - **Dirección**: calle, ciudad, cómo llegar.
   - **Capacidad**: cuántas personas caben (número; si no pones nada queda en 0).
   - **Recursos**: marca las casillas que correspondan. Las opciones son: *Proyector*,
     *Sonido*, *WiFi*, *Aire acondicionado*, *Catering*, *Estacionamiento*, *Escenario* y
     *Pantalla*.
   - **Descripción**: notas libres sobre el sitio.
4. Pulsa **Guardar**. Aparece el aviso «Guardado» y el espacio entra en la tabla.

## Editar un espacio

1. En la tabla de **Espacios**, pulsa el icono del **lápiz** en la fila del espacio.
2. Se abre la misma ventana ya rellena con sus datos. Cambia lo que necesites.
3. Pulsa **Guardar**.

## Asignar un espacio a un evento

1. Abre el evento y entra en **Configuración del evento** → grupo **Avanzado** → pestaña
   **Ajustes**.
2. Busca el campo **Espacio (Venue)**. Es una lista desplegable que se llena con los espacios
   que hay registrados; cada opción muestra el nombre y, si lo tiene, la dirección.
3. Elige el espacio (o deja «-- Sin espacio asignado --»).
4. Pulsa el botón **Guardar cambios** de esa pestaña.

Desde ese momento, la **cabecera del evento** (encima de las cifras de invitados) muestra el
espacio asignado con su nombre precedido por un pin (📍).

> **Bueno saber:** la lista de espacios del selector se recarga cada vez que abres los
> ajustes del evento; si acabas de crear un espacio y no aparece, vuelve a abrir la pestaña.

## Borrar un espacio

1. En la tabla de **Espacios**, pulsa el icono de la **papelera** en la fila del espacio.
   Si no ves el icono, es que tu rol no es ADMIN: borrar es exclusivo del administrador.
2. Confirma en el aviso «Eliminar espacio? — Esta acción no se puede deshacer».
3. Aparece «Eliminado» y la fila desaparece de la tabla.

Los eventos que tenían ese espacio asignado **no se borran**: simplemente dejan de mostrar el
espacio en su cabecera y el selector de «Espacio (Venue)» queda sin selección hasta que
asignes otro.

## Solución de problemas

| Problema | Causa probable | Qué hacer |
|----------|----------------|-----------|
| No veo el botón **+ Espacio** ni los iconos de editar/borrar | Tu rol no es ADMIN ni PRODUCTOR | Pide a un administrador que dé de alta o cambie el espacio |
| «Error al cargar espacios» en la tabla | El servidor no respondió bien en ese momento | Recarga la página; si sigue, revisa con el administrador |
| No puedo guardar un espacio nuevo | Falta el nombre | Escribe al menos el nombre (el único campo obligatorio) |
| El espacio no aparece en el selector del evento | El selector se llena al abrir los ajustes | Cierra y vuelve a abrir **Configuración → Ajustes** |
| El evento no muestra el espacio en su cabecera | No hay espacio asignado, o el espacio fue borrado | Asigna uno desde **Configuración → Ajustes → Espacio (Venue)** |
| Borré un espacio por error | El borrado no se puede deshacer | Vuelve a crearlo con los mismos datos (no se restaura desde el historial de cambios) |

## Relacionado

- [Configurar evento](../01-eventos/02-configurar-evento.md)
- [Crear evento](../01-eventos/01-crear-evento.md)
