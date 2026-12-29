# Clonar y borrar eventos

> **Versión:** v12.44.856+ | **Módulo:** Eventos

## Clonar (duplicar) un evento

### ¿Para qué sirve?
Duplicar un evento existente para usarlo como plantilla: la edición del año siguiente, una repetición en otra sede, una prueba sin tocar el original.

### Requisitos previos
- [ ] Tener al menos un evento creado
- [ ] Rol **ADMIN** o **PRODUCTOR** con acceso al evento

### Pasos
1. En **Mis Eventos**, marca el evento que quieres duplicar (o usa su botón **Duplicar**).
2. Se abre la ventana **"Duplicar evento"**. Marca **"Copiar lista de invitados"** solo si quieres llevarte también a la gente.
3. Pulsa **Duplicar**.

### Resultado
Se crea un evento nuevo llamado **"[nombre original] (copia)"**, en estado **borrador**, con su propia base de datos y su **propia clave de kiosco**.

### Qué se copia siempre
- **Datos y textos del evento:** fecha, lugar, descripción, logo, formulario de registro (título, textos, campos visibles, edad mínima, listas de correos).
- **Diseño:** colores del QR y de la entrada, textos y color de marca, CSS propio, diseño de los gafetes y de la página pública.
- **Mapa y enlaces:** ubicación en el mapa, música y video.
- **Ajustes:** cupo de acompañantes y **Revisión de registros**.
- **Categorías** de invitados (con sus precios y cupos), con identificadores nuevos.
- **Agenda:** sesiones y su distribución de asientos.
- **Encuestas** con sus preguntas (sin respuestas: la copia arranca en cero).

### Qué se copia solo si marcas "Copiar lista de invitados"
- Los invitados, **sin check-in** (todos vuelven a estar pendientes) y con **código QR nuevo** para cada uno.
- La asignación de invitados a sesiones.

### Qué NO se copia
- **La clave del kiosco** (la copia recibe la suya).
- **La vinculación con Google** (cuenta, carpeta y estado de sincronización): se enlaza de nuevo en la copia si hace falta.
- **El cobro**, cuando duplica alguien que no es el dueño del original. Si lo duplica su dueño, sí se heredan el ajuste de pago, la moneda y las cuentas de Stripe/PayPal.
- Registros, respuestas, envíos de correo, estadísticas y el historial de cambios.

### Bueno saber
- La copia nace en **borrador**: no es pública hasta que la publiques.
- Cada copia es completamente independiente: borrarla no afecta al original.
- El original no cambia en nada.

---

## Borrar un evento

### ¿Qué pasa al borrarlo?
El evento desaparece **entero y de una sola pieza**:
- Su ficha y su configuración.
- Todos sus invitados, categorías, sesiones y agenda.
- Encuestas y respuestas, promociones y juegos, campañas de correo y sus envíos.
- El registro de consentimientos de ese evento.
- Su historial de cambios.
- Su base de datos propia (el archivo).

Si algo falla a mitad de camino, **no se borra nada**: el evento queda exactamente como estaba. Nunca queda a medias.

### Pasos
1. En **Mis Eventos**, marca el evento.
2. Pulsa **Borrar** y confirma.

### Bueno saber
- Es **definitivo**. Los respaldos automáticos conservan una copia durante unos días; si te equivocas, pide una restauración cuanto antes.
- Solo puede borrar un evento su dueño o un **ADMIN**.
- Ya no existe la opción de "crear" o "borrar" a mano la base de datos de un evento: todos los eventos nacen con la suya, y esa acción anterior hacía desaparecer invitados. Si necesitas otro evento, duplícalo o créalo nuevo.

## Relacionado
- [Crear evento](01-crear-evento.md)
- [Configurar evento](02-configurar-evento.md)
- [Revisión de registros](../02-invitados/05-revision-de-registros.md)
