# API Keys (integraciones externas)

**Sistema → Integraciones → API Keys → ➕ Generar key**
1. Nombre (ej: "Zapier") y scopes (permisos: events:read, guests:read…).
2. **Copia la key inmediatamente** (solo se muestra una vez, formato `ck_…`).
3. El sistema externo consume la API v1 con header `X-API-Key`:
   - `GET /api/v1/events` · `GET /api/v1/events/:id` · `GET /api/v1/events/:id/guests`
4. Puedes **activar/desactivar** o **revocar** keys cuando quieras (iconos en la fila).

> Límite de uso por key incluido (rate limiting por hora).

## Novedades de la versión 12.44.857
- El tope de la API por clave es de **1000 peticiones cada 15 minutos por dirección de origen** (configurable por el administrador del servidor con `API_RATE_LIMIT_MAX` y `API_RATE_LIMIT_WINDOW_MS`). Es un techo contra abusos, aparte del límite propio de cada clave.
- Cambiar la clave en cada petición **no** reinicia el contador: el cubo es la dirección, no la clave.
- Las claves solo las crea un **administrador**; quien tiene una clave trabaja dentro de los permisos de esa clave.
- La pantalla de seguridad del panel vuelve a mostrar el techo real de cada límite (lo mostraba vacío).
