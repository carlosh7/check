const rateLimit = require('express-rate-limit');
const net = require('net');
const { db } = require('../../database');

// LEGACY — sustituida en v12.44.846 por skipExempt(). Se conserva sin cambios y SIN conectar
// (regla de no borrado). Eximía a rangos privados según req.ip, que se falsifica con
// X-Forwarded-For cuando se llega directo al puerto (trust proxy = 1 salto).

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): LEGACY: sustituida por skipExempt en v12.44.846; se conserva sin conectar
function skipLocal(req) {
    const ip = req.ip || '';
    return ip === '::1' || ip === '127.0.0.1' || ip === '::ffff:127.0.0.1' ||
        ip.startsWith('172.') || ip.startsWith('192.168.') || ip.startsWith('10.') || !ip;
}

// LEGACY — sustituida en v12.44.846 por getClientBucketKey(). Se conserva sin cambios y SIN
// conectar (regla de no borrado). Mezclaba el User-Agent en la clave anónima: bastaba rotarlo
// para reiniciar el contador.

// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): LEGACY: sustituida por getClientBucketKey en v12.44.846; se conserva sin conectar
function getClientKey(req) {
    // Use user ID if authenticated, fallback to IP + user-agent
    const userId = req.userId || (req.user && req.user.id) || (req.auth && req.auth.userId);
    if (userId) return 'user:' + userId;
    const ip = req.ip || req.connection.remoteAddress || 'unknown';
    const ua = req.headers['user-agent'] || '';
    return 'ip:' + ip + '|' + ua.substring(0, 30);
}

// v12.44.846 (auditoría 2026-11-25, S10a): exenciones configurables y a prueba de cabeceras.
// RATE_LIMIT_EXEMPT_CIDRS = lista de CIDRs separada por comas (también vale una IP suelta).
//   - Vacía por defecto: NADIE queda exento (antes 127.0.0.1, ::1 y todo lo privado se saltaba el límite).
//   - Se compara contra la dirección del socket (req.socket.remoteAddress), nunca contra req.ip:
//     el cliente no puede cambiarla con X-Forwarded-For.
//   - NO añadir la dirección del proxy inverso (p. ej. la red de Docker): detrás de él TODAS las
//     peticiones llegan desde esa dirección y quedarían todas exentas.
//   - Una entrada mal escrita se ignora con aviso: eximir de menos es la dirección segura.
function loadExemptCidrs(raw) {
    const list = new net.BlockList();
    const entries = [];
    const invalid = [];
    String(raw || '').split(',').map((s) => s.trim()).filter(Boolean).forEach((entry) => {
        const parts = entry.split('/');
        const ip = parts[0];
        const family = net.isIP(ip);
        const maxBits = family === 6 ? 128 : 32;
        const bits = parts.length === 2 ? Number(parts[1]) : maxBits;
        const wellFormed = (family === 4 || family === 6) && parts.length <= 2 &&
            Number.isInteger(bits) && bits >= 0 && bits <= maxBits;
        if (wellFormed) {
            try {
                list.addSubnet(ip, bits, family === 6 ? 'ipv6' : 'ipv4');
                entries.push(ip + '/' + bits);
                return;
            } catch (_) { /* cae abajo como inválida */ }
        }
        invalid.push(entry);
    });
    if (invalid.length > 0) {
        console.error('[RATE-LIMIT] RATE_LIMIT_EXEMPT_CIDRS: entradas inválidas IGNORADAS (no eximen a nadie): ' + invalid.join(', '));
    }
    if (entries.some((c) => c.endsWith('/0'))) {
        console.warn('🟠 [RATE-LIMIT] RATE_LIMIT_EXEMPT_CIDRS contiene una red /0: TODO el tráfico de esa familia queda exento y el límite deja de aplicar.');
    }
    return { list, entries };
}
const EXEMPT = loadExemptCidrs(process.env.RATE_LIMIT_EXEMPT_CIDRS);

function getSocketIp(req) {
    return (req.socket && req.socket.remoteAddress) || '';
}

function isExemptIp(ip) {
    const family = net.isIP(String(ip || ''));
    if (family === 4) return EXEMPT.list.check(ip, 'ipv4');
    if (family === 6) {
        if (EXEMPT.list.check(ip, 'ipv6')) return true;
        // ::ffff:a.b.c.d (IPv4 mapeada, lo habitual en un listener dual) se prueba también como IPv4
        const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
        return !!mapped && EXEMPT.list.check(mapped[1], 'ipv4');
    }
    return false;
}

function skipExempt(req) {
    try {
        return isExemptIp(getSocketIp(req));
    } catch (_) {
        return false; // si falla la evaluación, NO se salta el límite
    }
}

// v12.44.846 (auditoría 2026-11-25, S10a): clave del cubo sin datos que el cliente pueda rotar.
//   - Con sesión: user:<id> — req.userId solo lo fija authMiddleware tras verificar el JWT.
//   - Sin sesión: SOLO la IP (req.ip, la que resuelve Express según `trust proxy`; detrás del
//     proxy inverso la dirección del socket es la del proxy y todos compartirían un solo cubo).
function getClientBucketKey(req) {
    const userId = req.userId || (req.user && req.user.id) || (req.auth && req.auth.userId);
    if (userId) return 'user:' + userId;
    return 'ip:' + (req.ip || (req.socket && req.socket.remoteAddress) || 'unknown');
}

// LEGACY — sustituida en v12.44.857 por getClientBucketKey() en el limitador de la API por clave.
// Se conserva sin cambios y SIN conectar (regla de no borrado). Usaba la cabecera x-api-key tal cual
// la manda el cliente como clave del cubo: bastaba cambiarla en cada petición para empezar un cubo
// nuevo (el límite no existía) y, además, el limitador guardaba la clave secreta en su almacén.
// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): LEGACY: sustituida en v12.44.857; se conserva sin conectar
function legacyApiKeyBucketKey(req) {
    return req.headers['x-api-key'] || req.ip;
}

// v12.44.857 (auditoría 2026-12-28, M11): techo del limitador de la API por clave, configurable.
// Es un techo ANTIABUSO por dirección de cliente, no el límite de cada cliente: el límite por clave
// (60 peticiones por minuto) lo aplica apiKeyAuth() en src/routes/apikeys.routes.js una vez
// comprobada la clave.
function apiLimitMax() {
    const n = parseInt(process.env.API_RATE_LIMIT_MAX, 10);
    return Number.isInteger(n) && n > 0 ? n : 1000;
}
function apiLimitWindowMs() {
    const n = parseInt(process.env.API_RATE_LIMIT_WINDOW_MS, 10);
    return Number.isInteger(n) && n > 0 ? n : 15 * 60 * 1000;
}

// v12.44.859 (auditoría 2026-12-28, B5): topes del acceso configurables por entorno. El del
// login por DIRECCIÓN sube de 5 a 10 por minuto (el de siempre bloqueaba a la sexta persona
// de una misma red que entrara a la vez); el de la pantalla de estado de registro se separa
// del tope `auth` (es una consulta de solo lectura que hace todo el mundo al abrir el acceso).
// La fuerza bruta contra la CUENTA la corta el bloqueo de auth.routes.js (8 fallos/15 min,
// reiniciado al acertar): no se duplica aquí con otro limitador por cuenta.
function loginLimitMax() {
    const n = parseInt(process.env.LOGIN_RATE_MAX, 10);
    return Number.isInteger(n) && n > 0 ? n : 10;
}
function loginLimitWindowMs() {
    const n = parseInt(process.env.LOGIN_RATE_WINDOW_MS, 10);
    return Number.isInteger(n) && n > 0 ? n : 60 * 1000;
}
function signupStatusLimitMax() {
    const n = parseInt(process.env.SIGNUP_STATUS_RATE_MAX, 10);
    return Number.isInteger(n) && n > 0 ? n : 600;
}
function signupStatusLimitWindowMs() {
    const n = parseInt(process.env.SIGNUP_STATUS_RATE_WINDOW_MS, 10);
    return Number.isInteger(n) && n > 0 ? n : 15 * 60 * 1000;
}

// v12.44.860 (auditoría 2026-12-28, A34): topes por dirección calibrados para la dirección REAL del visitante.
// Hasta ahora (véase src/middleware/trust-proxy.js) el cubo era el nodo de Cloudflare por el que entraba la
// petición, repartido entre unos cinco nodos: estos topes quedaban, sin que nadie lo supiera, varias veces más
// holgados y la gente de un mismo evento cabía de sobra. Al corregir la dirección se cumplen de verdad, así que
// se vuelven a dimensionar para una multitud detrás de una misma dirección (el kiosco y su red, los asistentes
// en el Wi‑Fi del recinto, los jugadores del cuestionario):
//   RATE_LIMIT_GENERAL_MAX — tope de toda la API por dirección: 10 000 → 60 000 por cuarto de hora
//   RATE_LIMIT_PUBLIC_MAX  — invitados, sorteos, encuestas y votaciones: 500/200 → 2 500 por cuarto de hora
//   OTP_RATE_MAX           — verificación de códigos de acreditación: 20 → 200 por cuarto de hora (el código
//                           tiene 6 cifras: a 200 intentos por cuarto de hora y dirección, adivinar uno lleva años)
function generalLimitMax() {
    const n = parseInt(process.env.RATE_LIMIT_GENERAL_MAX, 10);
    return Number.isInteger(n) && n > 0 ? n : 60000;
}
function publicLimitMax() {
    const n = parseInt(process.env.RATE_LIMIT_PUBLIC_MAX, 10);
    return Number.isInteger(n) && n > 0 ? n : 2500;
}
function otpLimitMax() {
    const n = parseInt(process.env.OTP_RATE_MAX, 10);
    return Number.isInteger(n) && n > 0 ? n : 200;
}

// v12.44.857 (auditoría 2026-12-28, hallazgo al probar M11): express-rate-limit 7 ya no expone
// `.max` ni `.windowMs` en el middleware, así que el estado de los límites (getRateLimitStatus, que
// sirve la pantalla de seguridad) los devolvía vacíos. Se guardan aquí las opciones reales de cada uno.
const LIMITER_OPTS = new Map();

function createLimiter(opts) {
    const config = {
        windowMs: opts.windowMs || 15 * 60 * 1000,
        max: opts.max || 100,
        // v12.44.846 (auditoría 2026-11-25, S10a): era `skip: skipLocal` (rangos privados según req.ip,
        // falsificable con X-Forwarded-For). Ahora solo exime los CIDRs de RATE_LIMIT_EXEMPT_CIDRS,
        // comparados contra la dirección del socket.
        skip: skipExempt,
        message: opts.message || { error: 'Demasiadas peticiones. Espera unos segundos.' },
        standardHeaders: true,
        legacyHeaders: false,
        // v12.44.846 (auditoría 2026-11-25, S10a): era `getClientKey`, que sumaba el User-Agent a la
        // clave anónima (rotarlo reiniciaba el contador).
        keyGenerator: opts.keyGenerator || getClientBucketKey,
        ...opts.extra
    };
    const limiter = rateLimit(config);
    LIMITER_OPTS.set(limiter, { max: config.max, windowMs: config.windowMs });
    return limiter;
}

const limiters = {
    // v12.44.860 (auditoría 2026-12-28, A34): general, guests, raffles, surveys y polls admiten peticiones
    // SIN sesión (el público de un evento), así que su cubo es por dirección; sus topes pasan a configurables
    // y se suben para una multitud tras una misma dirección (generalLimitMax / publicLimitMax, arriba).
    // BLOQUE RETIRADO (v12.44.860, A34): general de 10 000; guests de 500; raffles, surveys y polls de 200.
    // general: createLimiter({ max: 10000, message: { error: 'Demasiadas peticiones' } }),
    general: createLimiter({ max: generalLimitMax(), message: { error: 'Demasiadas peticiones' } }),
    auth: createLimiter({ max: 50, message: { error: 'Demasiados intentos de login' } }),
    // guests: createLimiter({ max: 500, message: { error: 'Demasiadas consultas de invitados' } }),
    guests: createLimiter({ max: publicLimitMax(), message: { error: 'Demasiadas consultas de invitados' } }),
    uploads: createLimiter({ max: 30, message: { error: 'Demasiadas cargas de archivos' } }),
    email: createLimiter({ max: 100, message: { error: 'Demasiadas peticiones de email' } }),
    webhooks_out: createLimiter({ max: 200, message: { error: 'Demasiadas peticiones de webhooks' } }),
    stats: createLimiter({ max: 300, message: { error: 'Demasiadas consultas de estadisticas' } }),
    deploy: createLimiter({ max: 20, message: { error: 'Demasiadas peticiones de deploy' } }),
    compliance: createLimiter({ max: 100, message: { error: 'Demasiadas peticiones de compliance' } }),
    // raffles: createLimiter({ max: 200, message: { error: 'Demasiadas peticiones de sorteos' } }),
    raffles: createLimiter({ max: publicLimitMax(), message: { error: 'Demasiadas peticiones de sorteos' } }),
    proposals: createLimiter({ max: 100, message: { error: 'Demasiadas peticiones de propuestas' } }),
    automation: createLimiter({ max: 100, message: { error: 'Demasiadas peticiones de automatizacion' } }),
    settings: createLimiter({ max: 100, message: { error: 'Demasiadas peticiones de configuracion' } }),
    // surveys: createLimiter({ max: 200, message: { error: 'Demasiadas peticiones de encuestas' } }),
    surveys: createLimiter({ max: publicLimitMax(), message: { error: 'Demasiadas peticiones de encuestas' } }),
    // polls: createLimiter({ max: 200, message: { error: 'Demasiadas peticiones de gamificación' } }),
    polls: createLimiter({ max: publicLimitMax(), message: { error: 'Demasiadas peticiones de gamificación' } }),
    sessions: createLimiter({ max: 200, message: { error: 'Demasiadas peticiones de sesiones' } }),
    venues: createLimiter({ max: 100, message: { error: 'Demasiadas peticiones de sedes' } }),
    chatbot: createLimiter({ max: 50, message: { error: 'Demasiadas peticiones al chatbot' } }),
    apikeys: createLimiter({ max: 50, message: { error: 'Demasiadas peticiones de API keys' } }),

    // v12.44.857 (auditoría 2026-12-28, M11): antes la clave del cubo era la cabecera x-api-key (véase
    // legacyApiKeyBucketKey), así que rotarla dejaba sin límite a quien no tiene una clave válida.
    // Ahora el cubo es la dirección del cliente: rotar la cabecera no abre cubos nuevos.
    apiKeyLimit: createLimiter({
        max: apiLimitMax(),
        windowMs: apiLimitWindowMs(),
        message: { error: 'Demasiadas peticiones via API key' }
    }),

    // Granular limiters for specific endpoints
    authLimiter: createLimiter({
        windowMs: 60 * 1000,
        max: 5,
        message: { error: 'Demasiados intentos de autenticación. Espera 1 minuto.' }
    }),
    // v12.44.859 (auditoría 2026-12-28, B5): tope del ACCESO por dirección: 10 intentos por minuto
    // (antes compartía el authLimiter de 5/min con signup, setup y delete-account, que siguen
    // estrictos en 5). La fuerza bruta por cuenta la corta el bloqueo de auth.routes.js.
    login: createLimiter({
        windowMs: loginLimitWindowMs(),
        max: loginLimitMax(),
        message: { error: 'Demasiados intentos de acceso desde esta conexión. Espera un minuto y vuelve a intentarlo.' }
    }),
    // v12.44.859 (B5): estado del registro (GET /api/signup/status): consulta pública de solo
    // lectura que pide la pantalla de acceso de todo el mundo; tope propio y holgado.
    signupStatus: createLimiter({
        windowMs: signupStatusLimitWindowMs(),
        max: signupStatusLimitMax(),
        message: { error: 'Demasiadas consultas del estado de registro. Espera unos minutos.' }
    }),
    importLimiter: createLimiter({
        windowMs: 60 * 1000,
        max: 3,
        message: { error: 'Demasiadas operaciones de importación. Espera 1 minuto.' }
    }),
    emailLimiter: createLimiter({
        windowMs: 60 * 1000,
        max: 10,
        message: { error: 'Demasiados envíos de email. Espera 1 minuto.' }
    }),
    webhookLimiter: createLimiter({
        windowMs: 60 * 1000,
        max: 20,
        message: { error: 'Demasiadas peticiones de webhooks. Espera 1 minuto.' }
    })
};

function getRateLimitStatus() {
    const entries = Object.entries(limiters).map(([name, limiter]) => ({
        name,
        // v12.44.857: techo y ventana tomados de las opciones con las que se creó (LIMITER_OPTS); el
        // middleware ya no expone esas propiedades. Se conserva la lectura directa por si vuelven.
        max: (LIMITER_OPTS.get(limiter) || {}).max != null ? LIMITER_OPTS.get(limiter).max : limiter.max,
        windowMs: (LIMITER_OPTS.get(limiter) || {}).windowMs != null ? LIMITER_OPTS.get(limiter).windowMs : limiter.windowMs
    }));
    // v12.44.846 (auditoría 2026-11-25, S10a): el informe decía `skipLocal: true` en duro, lo cual
    // ya no es cierto. Ahora refleja la realidad: la exención local está apagada y se listan los
    // CIDRs exentos configurados (vacío = nadie).
    return { limiters: entries, skipLocal: false, exemptCidrs: EXEMPT.entries.slice() };
}

module.exports = { limiters, getRateLimitStatus, createLimiter, getClientBucketKey, otpLimitMax };
