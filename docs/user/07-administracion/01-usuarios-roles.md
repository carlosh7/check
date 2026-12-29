# Usuarios, roles y aprobación de acceso

> **Versión:** v12.44.856+ | **Módulo:** Sistema → Equipo (Staff)

## ¿Para qué sirve?
Dar de alta a las personas que trabajan en la plataforma, decidir qué pueden hacer (su rol) y aprobar el acceso de quienes se registran por su cuenta.

## Dónde está
Menú lateral → **Sistema** → pestaña **Equipo**.

## Roles
| Rol | Qué es |
|-----|--------|
| **ADMIN** | Administrador. Ve todos los eventos y usuarios; es el único que puede aprobar, suspender o cambiar el rol de alguien. |
| **PRODUCTOR** | Organizador. Crea y gestiona sus eventos y su equipo. |
| **ORGANIZER / LOGISTICO / STAFF** | Equipo de apoyo del evento (operación, acreditación, logística). |
| **CLIENTE** | Empresa cliente vinculada; consulta lo suyo, no administra. |

## Crear un usuario
1. En **Sistema → Equipo**, pulsa **+ Staff**.
2. Rellena nombre, correo (será su usuario), contraseña y rol.
3. Guarda.

El usuario nuevo **no entra directamente**: nace como *pendiente de aprobación*, salvo que sea ADMIN.

## Aprobar el acceso de un usuario pendiente
Cuando hay gente esperando, arriba de la tabla de Staff aparece la franja **"Solicitudes de acceso pendientes"** con el nombre y el correo de cada uno.

1. Entra en **Sistema → Equipo**.
2. Localiza la franja **Solicitudes de acceso pendientes**.
3. Pulsa **APROBAR ACCESO** en la fila de la persona.
4. Confirma. Aparece el aviso "✓ Listo — El usuario ya puede iniciar sesión" y la persona desaparece de la franja.

Solo hay **una** confirmación. Mientras haya pendientes, la franja se mantiene; cuando no queda ninguno, desaparece.

## Otras operaciones (selecciónando en la tabla)
1. Marca la casilla de una o varias personas en la tabla.
2. Pulsa **Edición**.
3. Elige **Activar**, **Suspender** o **Eliminar**.

## Bueno saber
- **Suspender** impide iniciar sesión, pero no borra nada: se puede volver a activar.
- Un usuario **PRODUCTOR** ve únicamente a las personas de su(s) empresa(s), nunca a los ADMIN.
- Las claves cumplen un mínimo de longitud; si una no vale, el formulario lo dice antes de enviar.
- ¿Nadie espera aprobación y aun así alguien no puede entrar? Comprueba en la columna **Estado** de la tabla si figura como *Suspendido*.

## Abrir o cerrar el registro de nuevas cuentas
En la fila de filtros de esta pantalla hay una casilla: **Permitir solicitar cuenta**.

- **Sin marcar**: la pantalla de acceso deja de ofrecer «Solicitar acceso».
- **Marcada**: vuelve a ofrecerse (es el valor por defecto).

Solo la ven y la cambian los administradores. Cada solicitud que llegue sigue necesitando tu aprobación. Detalle en [Solicitar acceso y abrir o cerrar el registro](13-solicitar-acceso-y-registro.md).

## Quién ve a quién
- Un usuario solo ve los **clientes** a los que está asignado. Al crear o importar un cliente, el autor queda asignado a él.
- Nadie puede meter un cliente en una empresa a la que no pertenece.

## Relacionado
- [Historial de cambios](10-historial-cambios.md)
- [Primer arranque (wizard)](12-primer-arranque.md)
- [Solicitar acceso y abrir o cerrar el registro](13-solicitar-acceso-y-registro.md)
