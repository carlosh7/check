# Check Pro SDK (cliente de ejemplo)

Cliente mínimo para integrar sistemas externos con la **API pública v1** de Check Pro.
Vive en este repositorio (`sdk/`): se usa en local, **no está publicado en npm**
*(hasta 2026-12-30 este README decía `npm install check-pro-sdk`: esa publicación no
existe)*.

## Uso básico

```javascript
const { CheckClient } = require('./sdk');          // desde la raíz del repo
// o copia la carpeta sdk/ a tu proyecto y: require('./sdk')

const client = new CheckClient({
    apiKey: 'ck_tu_api_key_aqui',
    baseUrl: 'https://tudominio.com'               // SIEMPRE tu servidor; el default es una instalación local (127.0.0.1:13000)
});

// Listar eventos
const events = await client.getEvents();
console.log(events.data, events.total);

// Obtener un evento
const event = await client.getEvent('event-id');
console.log(event.data);

// Listar invitados de un evento (viven en la base del propio evento)
const guests = await client.getEventGuests('event-id');
console.log(guests.data, guests.total);

// Métricas globales de la plataforma (v12.44.852)
const analytics = await client.getAnalytics();
console.log(analytics.data);                        // { totalEvents, totalGuests, totalChecked, conversionRate }
```

Requisito: Node 18+ (usa `fetch` nativo).

## API

### `new CheckClient(options)`

| Opción | Tipo | Default | Descripción |
|--------|------|---------|-------------|
| `apiKey` | string | **requerida** | API key creada en Check Pro (empieza con `ck_`) |
| `baseUrl` | string | `'http://127.0.0.1:13000'` | URL base de TU servidor. La plantilla de despliegue publica el puerto solo en `127.0.0.1`; para producción pon tu dominio |
| `timeout` | number | `15000` | Timeout en ms (aborta la petición) |

### Métodos

| Método | Ruta | Scope | Retorno |
|--------|------|-------|---------|
| `getEvents()` | `GET /api/v1/events` | `events:read` | `{ data: Event[], total }` |
| `getEvent(id)` | `GET /api/v1/events/:id` | `events:read` | `{ data: Event }` (404 si no existe) |
| `getEventGuests(eventId)` | `GET /api/v1/events/:id/guests` | `guests:read` | `{ data: Guest[], total }` |
| `getAnalytics()` | `GET /api/v1/analytics` | `analytics:read` | `{ data: { totalEvents, totalGuests, totalChecked, conversionRate }, parcial? }` — `parcial: true` si alguna base de evento se omitió |

Las peticiones viajan con la cabecera `x-api-key` y `Accept: application/json`. El resto de
la API (todo lo que usa sesión) NO está cubierto por este cliente.

### Errores

El cliente lanza `Error` con el mensaje que devuelve el servidor:

| HTTP | Cuándo | Mensaje (ejemplos) |
|------|--------|--------------------|
| `401` | Falta la cabecera, o la clave es inválida/expirada/desactivada | «API key requerida», «API key inválida o expirada» |
| `403` | La clave no tiene el **scope** que la ruta exige | «Scope 'events:read' requerido» |
| `404` | Recurso inexistente | «Evento no encontrado» |
| `429` | Tope de peticiones por clave superado (60/min por clave) | «Rate limit exceeded» (`retry_after: 60` s) |
| `500` | Fallo del servidor | el texto del error interno |

## TypeScript

Tipos en `sdk/index.d.ts`:

```typescript
import { CheckClient, CheckEvent, CheckAnalytics } from './sdk';

const client = new CheckClient({ apiKey: 'ck_…', baseUrl: 'https://tudominio.com' });
const { data: events } = await client.getEvents();          // CheckEvent[]
const metrics = await client.getAnalytics();                // SingleResponse<CheckAnalytics>
```

## Obtener una API Key

1. Inicia sesión en Check Pro como **ADMIN**.
2. Ve a **Sistema → API Keys**.
3. Crea la clave con los scopes de lectura que necesite (`events:read`, `guests:read`,
   `analytics:read`); la base guarda solo el hash de la clave.
4. Copia la clave en el momento de crearla (después no se vuelve a mostrar).

## Versión

- 1.1.0 (2026-12-30): default `baseUrl` real (127.0.0.1:13000, antes un marcador que no
  existía), `getAnalytics()` documentada y tipada, errores 401/403/404/429 documentados.
- 1.0.0 (2026-08): cliente inicial de la API v1.
