# Solicitar acceso y abrir o cerrar el registro

## ¿Para qué sirve?
Para que una persona que todavía no tiene cuenta pueda **pedirla desde la pantalla de acceso**, y para que un administrador decida si esa opción se ofrece o no.

## Pedir una cuenta ( quien aún no tiene acceso )
1. En la pantalla de acceso pulsa **¿No tienes cuenta? Solicitar acceso**.
2. Rellena **Nombre completo**, tu **correo** (será tu usuario) y una **contraseña**.
3. Resuelve la **cuenta anti-robots** (por ejemplo «8 × 7 + 10»). Cada cuenta vale para **un solo intento** y caduca a los 5 minutos.
   - ¿No ves la cifra o se equivocó? Pulsa **No ves la pregunta? Renovar** y te sale otra.
4. Marca la casilla de **Términos del Servicio y Política de Tratamiento de Datos**.
5. Pulsa **Enviar Solicitud**.

Si algo falla (la cuenta mal, el desafío caducado…), el aviso te dice **exactamente qué pasó** y el formulario sigue en pantalla con una cuenta nueva; no hay que volver a empezar.

## ¿Y después?
La cuenta **no entra enseguida**: nace como **pendiente**. Un administrador tiene que aprobarla (mira [Usuarios y roles](01-usuarios-roles.md)). Hasta entonces, si intentas entrar con tu contraseña correcta, verás «Cuenta no aprobada».

Toda cuenta nueva nace con rol **PRODUCTOR**; el rol real lo asigna después un administrador.

## Abrir o cerrar el registro ( solo administradores )
1. Entra en **Sistema → Equipo** (la pantalla de usuarios).
2. En la fila de filtros hay una casilla: **Permitir solicitar cuenta**.
3. **Sin marcar**: la pantalla de acceso **ya no ofrece** «Solicitar acceso». Si alguien lo pide igual, verás el aviso «Registro desactivado».
4. **Marcada**: vuelve a ofrecerse (es el valor por defecto).

Cerrar el registro **no borra** cuentas ni solicitudes pendientes: solo impide que lleguen solicitudes nuevas.

## Bueno saber
- La pantalla muestra **una sola tarjeta**: al pedir cuenta desaparece la de acceso, y al terminar vuelve.
- Hay topes para evitar abusos: pocas solicitudes de cuenta por hora desde la misma red, y **10 intentos de acceso por minuto** desde cada conexión (mira [Seguridad de tu cuenta](../10-seguridad/01-dos-factores-y-recuperacion.md)).
- **Bloqueo por cuenta**: tras **8 intentos fallidos** con el mismo usuario en 15 minutos, esa cuenta queda bloqueada un rato aunque la contraseña sea correcta. Cada acceso correcto pone el contador a cero, así que quien solo se equivoca de vez en cuando no se bloquea. El aviso indica cuánto falta para reintentar.
- Si tu red comparte salida a internet (una oficina), diez personas entrando en el mismo minuto agotan el tope por conexión: espera un minuto y repite. Es raro que pase: el tope subió de 5 a 10 intentos por minuto justamente para que un equipo entero pueda entrar a la vez.

## Relacionado
- [Usuarios y roles](01-usuarios-roles.md)
- [Seguridad de tu cuenta](../10-seguridad/01-dos-factores-y-recuperacion.md)
