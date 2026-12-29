# Seguridad de tu cuenta

## Activar verificación en dos pasos (2FA)
1. Ve a **Perfil** (sidebar → tu nombre) → tarjeta **Seguridad**.
2. Click en **Activar 2FA** → el sistema te pide **confirmar tu contraseña actual** (desde v12.44.842: así nadie puede cambiar tu 2FA con una sesión abierta ajena).
3. Escanea el QR con Google Authenticator, Authy o similar.
4. Ingresa el código de 6 dígitos de la app → **Verificar y Activar**.
5. Desde ahora, al iniciar sesión te pedirá el código TOTP después de la contraseña.

> Para desactivarla: mismo lugar → **Desactivar 2FA** → confirma con tu **contraseña actual**.
> Si la contraseña no coincide, la 2FA no se toca.

## Recuperar contraseña olvidada
1. En la pantalla de login, click en **¿Olvidaste tu contraseña?**
2. Ingresa tu email → recibirás un **código de 6 dígitos** (válido 30 min).
3. Ingresa el código + tu nueva contraseña (mínimo 8 caracteres).
4. Vuelve al login e ingresa con la nueva clave.

> Requiere SMTP configurado por el administrador (Sistema → Email).

## Qué pasa si los datos no son correctos
- Tanto si el usuario no existe como si la contraseña está mal, la respuesta es la misma: **«Usuario o contraseña incorrectos»**. Así nadie puede averiguar qué correos tienen cuenta.
- «Cuenta no aprobada» solo aparece cuando el usuario y la contraseña **sí** son correctos: falta que un administrador apruebe el acceso.
- Tras **8 intentos fallidos** con la misma cuenta, esa cuenta queda **bloqueada 15 minutos** (aviso «Demasiados intentos fallidos de acceso»). Se desbloquea sola; no hay que llamar a nadie.
- Si pides el correo de recuperación y ese correo **no** tiene cuenta, la pantalla responde igual que si lo tuviera: **«Si el email existe, recibirás un código de recuperación»**.

## El código de dos pasos vale para una sola vez
Cada código de 6 dígitos del aplicativo (2FA) sirve para **un solo acceso**. Si alguien lo copiara y tratara de usarlo otra vez en los segundos siguientes, se rechaza con «Código 2FA inválido» y queda anotado en la auditoría. Para volver a entrar, espera el siguiente código.

## Cerrar sesión de verdad
Al pulsar **Cerrar sesión**, la llave de esa sesión queda anulada: aunque alguien la copiara, ya no sirve.
