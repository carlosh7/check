# Historial de Cambios (Undo/Redo)

## ¿Qué es?

Sistema que registra automaticamente cada cambio importante que hagas en invitados
(check-in, estado, categoria) y eventos (edicion). Puedes ver el historial completo
y deshacer o rehacer cambios individuales.

## ¿Para qué sirve?

- Recuperar un check-in accidentaly revertido
- Deshacer un cambio de estado incorrecto en un invitado
- Restaurar la categoria anterior de un invitado
- Auditar quien hizo cada cambio y cuando

## ¿Que cambios se registran?

- Check-in / Uncheck-in de invitados
- Cambio de estado en el pipeline (lead, contacted, confirmed, attended...)
- Cambio de categoria de un invitado
- Actualizacion del perfil networking (bio, intereses, redes sociales)
- Edicion de datos del evento (nombre, fecha, ubicacion...)

## Endpoints

### Ver historial de un evento

```http
GET /api/events/{eventId}/changes?limit=100
```

Devuelve los ultimos cambios ordenados del mas reciente al mas antiguo.
Cada cambio incluye:

| Campo | Descripcion |
|-------|-------------|
| `id` | Identificador unico del cambio |
| `entity_type` | Tipo: `guest` o `event` |
| `entity_id` | ID del registro modificado |
| `action` | Accion realizada (`checked_in`, `status_changed`, `updated`, etc.) |
| `field_name` | Campo especifico que cambio |
| `old_value` | Valor anterior |
| `new_value` | Valor nuevo |
| `user_name` | Nombre del usuario que hizo el cambio |
| `undone` | `0` = activo, `1` = deshecho |
| `created_at` | Fecha y hora del cambio |

### Deshacer un cambio

```http
POST /api/events/{eventId}/changes/{changeId}/undo
```

Restaura el valor anterior del cambio. Por ejemplo:
- Deshacer un check-in → marca al invitado como no presente
- Deshacer un cambio de estado → restaura el estado anterior
- Deshacer un cambio de categoria → restaura la categoria anterior

### Rehacer un cambio

```http
POST /api/events/{eventId}/changes/{changeId}/redo
```

Vuelve a aplicar el cambio despues de haberlo deshecho.

## Qué restaura de verdad (desde v12.44.856)

Hasta esta versión, "deshacer" solo marcaba el cambio como deshecho y los datos no volvían a su estado
anterior (o volvían mal). Ahora:

- **Cambios del evento** (nombre, fecha, lugar): se restauran **los valores anteriores de verdad**, en la
  base donde vive el evento. Un valor que antes estaba vacío vuelve a estar vacío.
- **Cambios de invitados** (check-in, estado, categoría): se restauran en **la base del evento** al que
  pertenece el invitado, que es donde viven sus datos.
- Al deshacer o rehacer, **la pantalla refleja el cambio al instante** (antes el servidor seguía
  entregando el valor antiguo un rato).
- Cada "deshacer" y "rehacer" queda **anotado en el propio historial**, con quién lo hizo.

### Lo que deshacer nunca toca

Aunque una foto anterior del evento trajera estos datos, **no se restauran**: el dueño del evento, su
empresa, si tiene base propia y la **clave del kiosco**. Así un "deshacer" no puede regalarle el evento
a otra persona ni cambiar quién se acredita en la puerta.

### Respuestas del servidor

| Situación | Respuesta |
|-----------|-----------|
| Deshacer correcto | 200 — "undone" |
| Rehacer correcto | 200 — "redone" |
| El cambio no existe o es de otro evento | 404 |
| Ya estaba deshecho (o no estaba deshecho, al rehacer) | 409 |
| Sin acceso al evento | 403 |
| El invitado ya no existe (nada que restaurar) | 404 |

## Notas

- No se puede deshacer un cambio que ya fue deshecho
- No se puede rehacer un cambio que no ha sido deshecho
- El historial se conserva permanentemente (no se purga automaticamente)
