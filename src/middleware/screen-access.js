/**
 * Acceso a pantallas públicas de un evento (v12.44.854 — auditoría 2026-12-28, hallazgo C2a).
 *
 * El ranking público (/api/leaderboard) respondía a cualquiera que conociera la URL: entregaba la
 * lista de asistentes (nombre y organización) de cualquier evento. Esta regla define quién puede
 * ver una "pantalla pública" de un evento; basta con CUALQUIERA de estas credenciales:
 *   (a) sesión válida (Bearer verificado) con acceso al evento — la misma regla hasEventAccess
 *       que el resto de routers (ADMIN pasa siempre; el resto, dueño / asignado / grupo);
 *   (b) el evento tiene kiosk_token y la petición lo trae correcto (header x-kiosk-token o ?kt=);
 *   (c) ?t= es un token de portal válido de un invitado DE ese evento (el portal del asistente ya
 *       lleva su token en la URL);
 *   (d) el evento NO tiene kiosk_token y KIOSK_TOKEN_MODE no es 'strict' (compatibilidad con
 *       eventos antiguos: la misma regla que ya aplican las pantallas de kiosco de public.routes.js).
 */
const crypto = require('crypto');
const { db } = require('../../database');
const { verifyToken } = require('../security/jwt');
const { verifyPortalToken } = require('../security/portal-token');
const { hasEventAccess } = require('../utils/helpers');
const { findGuestAnywhere } = require('../utils/event-db');

// v12.44.854 (auditoría 2026-12-28, C2a): copia local de secretEquals de public.routes.js (se replica
// en vez de importarlo para no acoplar un middleware a un router): comparación en tiempo constante;
// longitudes distintas → false sin comparar.
function secretEquals(provided, expected) {
    const a = Buffer.from(String(provided), 'utf8');
    const b = Buffer.from(String(expected), 'utf8');
    if (a.length === 0 || b.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

// v12.44.854 (auditoría 2026-12-28, C2a): copia local de kioskTokenOk de public.routes.js. Cubre las
// reglas (b) y (d): con token configurado es obligatorio; sin token se permite salvo modo 'strict'.
// Lectura de BD fallida → denegar (fail-closed, igual que public.routes.js desde H7).
function kioskTokenOk(eventId, req) {
    let configured = null;
    try {
        const ev = db.prepare("SELECT kiosk_token FROM events WHERE id = ?").get(eventId);
        configured = ev ? ev.kiosk_token : null;
    } catch (_) {
        return false;
    }
    if (!configured) {
        return String(process.env.KIOSK_TOKEN_MODE || 'optional') !== 'strict';
    }
    const provided = String(req.get('x-kiosk-token') || req.query.kt || '');
    return secretEquals(provided, configured);
}

/**
 * ¿La petición puede ver una pantalla pública del evento `eventId`?
 * Devuelve true con cualquiera de las reglas (a)-(d) de la cabecera del archivo.
 */
function screenAccessOk(req, eventId) {
    const eId = String(eventId);
    // (a) sesión válida con acceso al evento
    try {
        const auth = req.headers.authorization || '';
        if (auth.startsWith('Bearer ')) {
            const payload = verifyToken(auth.substring(7));
            if (payload && payload.userId && hasEventAccess(payload.userId, eId, payload.role)) return true;
        }
    } catch (_) { /* seguimos con las demás reglas */ }
    // (b) kiosk_token del evento — incluye (d): sin token y modo no estricto
    if (kioskTokenOk(eId, req)) return true;
    // (c) token de portal de un invitado DE ese evento
    try {
        const guestId = verifyPortalToken(req.query.t);
        if (guestId) {
            const found = findGuestAnywhere(guestId);
            if (found && String(found.guest.event_id) === eId) return true;
        }
    } catch (_) { /* denegar */ }
    return false;
}

/**
 * Middleware para routers con :eventId en la ruta. 401 cuando no hay credencial válida.
 */
function requireScreenAccess(req, res, next) {
    if (screenAccessOk(req, req.params.eventId)) return next();
    return res.status(401).json({ error: 'Se requiere autorización para ver esta pantalla' });
}

module.exports = { screenAccessOk, requireScreenAccess };
