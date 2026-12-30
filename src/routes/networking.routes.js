/**
 * Networking Routes (v12.44.778)
 * QR connect, enriched profiles, mutual connections, suggested connections
 */
const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../../database');
const { authMiddleware } = require('../middleware/auth');
const logger = require('../utils/logger');
// v12.44.846 (auditoría 2026-11-25, S12): identidad pública del portal sin exponer qr_token
const { portalTokenFor, verifyPortalToken } = require('../security/portal-token');

const router = express.Router();
// // v12.44.850 (auditoría 2026-11-25, D6): los invitados viven en la BD del evento; esta conexión los ve (cae a la maestra)
function guestConn(eventId) {
    try { const { getEventDb } = require('../utils/event-db'); return getEventDb(eventId) || db; } catch (e) { return db; }
}
// v12.44.859 (auditoría 2026-12-28, hallado en el ensayo de la Fase 4 con navegador real): las CONEXIONES de
// networking se guardaban y leían en la BD GENERAL, cuya tabla exige que el asistente exista en la general.
// Desde que todos los eventos tienen base propia (M16) los asistentes viven en la BD del evento: guardar una
// conexión fallaba siempre («FOREIGN KEY constraint failed» → 500 en el portal), y las listas salían vacías.
// La BD de cada evento ya trae su tabla de conexiones junto a sus asistentes: se escribe y se lee allí.
// BLOQUE RETIRADO (v12.44.859): las quince sentencias de este archivo sobre networking_connections usaban
//   db.prepare(…) — la BD general — con los asistentes viviendo en la del evento.
// Las filas antiguas de la general (de cuando los asistentes se duplicaban en las dos bases) se copian a la
// del evento la primera vez que se toca el evento en cada arranque; en la general no se borra nada.
const conexionesAdoptadas = new Set();
function conexionesDb(eventId) {
    try {
        const eDb = guestConn(eventId);
        if (!eDb || eDb === db) return db; // evento sin base propia (o sin base): la general
        eDb.exec(`CREATE TABLE IF NOT EXISTS networking_connections (
            id TEXT PRIMARY KEY, event_id TEXT NOT NULL, from_guest_id TEXT NOT NULL, to_guest_id TEXT NOT NULL,
            connected_at TEXT DEFAULT (datetime('now')), notes TEXT,
            FOREIGN KEY (from_guest_id) REFERENCES guests(id), FOREIGN KEY (to_guest_id) REFERENCES guests(id),
            UNIQUE(event_id, from_guest_id, to_guest_id))`);
        if (!conexionesAdoptadas.has(String(eventId))) {
            conexionesAdoptadas.add(String(eventId));
            const antiguas = db.prepare("SELECT id, from_guest_id, to_guest_id, connected_at, notes FROM networking_connections WHERE event_id = ?").all(eventId);
            if (antiguas.length) {
                const existe = eDb.prepare("SELECT 1 FROM guests WHERE id = ? AND event_id = ?");
                const insertar = eDb.prepare("INSERT OR IGNORE INTO networking_connections (id, event_id, from_guest_id, to_guest_id, connected_at, notes) VALUES (?, ?, ?, ?, ?, ?)");
                eDb.transaction(function(filas) {
                    for (const f of filas) {
                        if (existe.get(f.from_guest_id, eventId) && existe.get(f.to_guest_id, eventId)) insertar.run(f.id, eventId, f.from_guest_id, f.to_guest_id, f.connected_at, f.notes);
                    }
                })(antiguas);
            }
        }
        return eDb;
    } catch (e) {
        logger.warn('[NETWORKING] No se pudo usar la BD del evento para las conexiones; se usa la general: ' + e.message);
        return db;
    }
}
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');
// v12.44.854 (auditoría 2026-12-28, C2b): para atar el token de portal a un invitado DE ese evento
// v12.44.859 (networking por QR): findGuestByQrToken resuelve el qr_token crudo que llega al escanear
const { findGuestAnywhere, findGuestByQrToken } = require('../utils/event-db');

// v12.44.854 (auditoría 2026-12-28, C2b): sustituida por portalSelfOk de abajo (además exige que el
// token pertenezca a un invitado DE ese evento); se conserva sin montar.
function portalSelfOkLegacy(req, res) {
    if (!verifyPortalToken(req.query.t, req.params.guestId)) {
        res.status(403).json({ error: 'Token de portal inválido' });
        return false;
    }
    return true;
}

// v12.44.846 (auditoría 2026-11-25, S12): las rutas del portal ya no usan qr_token (la credencial
// del check-in) como identidad. Exigen el token de portal del propio asistente.
// v12.44.854 (auditoría 2026-12-28, C2b): además, el token debe pertenecer a un invitado DE ese
// evento (antes valía un token válido de cualquier evento para ver datos de este).
function portalSelfOk(req, res) {
    const guestId = verifyPortalToken(req.query.t, req.params.guestId);
    if (!guestId) {
        res.status(403).json({ error: 'Token de portal inválido' });
        return false;
    }
    const found = findGuestAnywhere(guestId);
    if (!found || String(found.guest.event_id) !== String(req.params.eventId)) {
        res.status(403).json({ error: 'Token de portal inválido' });
        return false;
    }
    return true;
}

// Devuelve el invitado al que apunta un token de portal (el "to" al escanear un QR ajeno)
function guestByPortalToken(token, eventId) {
    const guestId = verifyPortalToken(token);
    if (!guestId) return null;
    return guestConn(eventId).prepare("SELECT id, name FROM guests WHERE id = ? AND event_id = ?").get(guestId, eventId) || null;
}

// v12.44.859 (networking por QR): el código escaneado puede llevar el qr_token CRUDO del otro
// asistente (la misma imagen sirve para entrar por kiosco, hallazgo A28) o su token de portal
// firmado (así lo mandan las sugerencias del portal). Resuelve a { guest: {id, name} } o a
// { status, error } con mensaje claro; jamás acepta un invitado de otro evento.
function resolverDestino(toToken, eventId) {
    const viaPortal = guestByPortalToken(toToken, eventId);
    if (viaPortal) return { guest: viaPortal };
    const found = (typeof toToken === 'string' && toToken) ? findGuestByQrToken(toToken) : null;
    if (!found) return { status: 404, error: 'No se reconoce ese código' };
    if (String(found.eventId) !== String(eventId)) return { status: 403, error: 'Ese código no es de este evento' };
    return { guest: { id: found.guest.id, name: found.guest.name } };
}

// Las sugerencias llevan el token de portal del otro asistente, nunca su qr_token
function withPortalToken(rows) {
    return rows.map(function(r) {
        const row = Object.assign({}, r);
        row.portal_token = portalTokenFor(row.id);
        delete row.qr_token;
        return row;
    });
}

const connectSchema = z.object({
    event_id: z.string().min(1, 'event_id requerido'),
    from_guest_token: z.string().min(1, 'from_guest_token requerido'),
    to_guest_token: z.string().min(1, 'to_guest_token requerido'),
    notes: z.string().max(500).optional()
});

// ─── Registrar conexión (escaneo de QR) ───
// v12.44.854 (auditoría 2026-12-28, C2b): revisado — exige tokens de portal válidos y de invitados
// DE ese evento (WHERE event_id = ?); from_guest_token es la credencial del que escanea. Sin ?t=.
// v12.44.859 (networking por QR): to_guest_token acepta además el qr_token crudo del otro asistente
// (la misma imagen sirve para el kiosco); el que escanea sigue identificándose SOLO con su token de
// portal. Idempotente (UNIQUE event_id+from+to) y mutua (se inserta la fila en ambos sentidos).
router.post('/connect', (req, res) => {
    try {
        const parsed = connectSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ errors: parsed.error.issues.map(function(e) { return e.path.join('.') + ': ' + e.message; }) });
        }
        const { event_id, from_guest_token, to_guest_token, notes } = parsed.data;
        // BLOQUE RETIRADO (v12.44.859, networking por QR): exigía que el código escaneado fuera un
        // token de portal firmado, pero la imagen que comparte cada asistente (A28) codifica su
        // qr_token crudo: todo escaneo respondía 404 «Invitado no encontrado» y la función quedaba rota.
        // const fromGuest = guestByPortalToken(from_guest_token, event_id);
        // const toGuest = guestByPortalToken(to_guest_token, event_id);
        // if (!fromGuest || !toGuest) return res.status(404).json({ error: 'Invitado no encontrado' });
        // v12.44.859 (networking por QR): quien escanea se identifica con SU token de portal; su
        // qr_token no vale como credencial (es la llave del check-in).
        const fromGuest = guestByPortalToken(from_guest_token, event_id);
        if (!fromGuest) return res.status(403).json({ error: 'Token de portal inválido' });
        const destino = resolverDestino(to_guest_token, event_id);
        if (!destino.guest) return res.status(destino.status).json({ error: destino.error });
        const toGuest = destino.guest;
        if (fromGuest.id === toGuest.id) return res.status(400).json({ error: 'No puedes conectarte contigo mismo' });
        const existing = conexionesDb(event_id).prepare("SELECT id FROM networking_connections WHERE event_id = ? AND from_guest_id = ? AND to_guest_id = ?").get(event_id, fromGuest.id, toGuest.id);
        if (existing) return res.json({ success: true, alreadyConnected: true, guest: { name: toGuest.name } });
        const id = uuidv4();
        conexionesDb(event_id).prepare("INSERT INTO networking_connections (id, event_id, from_guest_id, to_guest_id, notes) VALUES (?, ?, ?, ?, ?)").run(id, event_id, fromGuest.id, toGuest.id, notes || null);
        const revExisting = conexionesDb(event_id).prepare("SELECT id FROM networking_connections WHERE event_id = ? AND from_guest_id = ? AND to_guest_id = ?").get(event_id, toGuest.id, fromGuest.id);
        if (!revExisting) {
            conexionesDb(event_id).prepare("INSERT INTO networking_connections (id, event_id, from_guest_id, to_guest_id) VALUES (?, ?, ?, ?)").run(uuidv4(), event_id, toGuest.id, fromGuest.id);
        }
        res.json({ success: true, alreadyConnected: false, guest: { name: toGuest.name } });
    } catch (err) { logger.error('[NETWORKING] Connect error:', err.message); res.status(500).json({ error: 'Error interno' }); }
});

// ─── Conexiones de un guest (enriquecido) ───
router.get('/:eventId/guest/:guestId', (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S12): el portal exige el token de portal del propio asistente
    if (!portalSelfOk(req, res)) return;
    try {
        // // v12.44.850 (auditoría 2026-11-25, D6): hidratación en dos pasos (conexiones en maestra, invitados en BD del evento)
        const gMap = require('../utils/event-db').guestMap(req.params.eventId, 'id, name, email, organization, position');
        const connections = conexionesDb(req.params.eventId).prepare(`
            SELECT nc.* FROM networking_connections nc
            WHERE nc.event_id = ? AND nc.from_guest_id = ?
            ORDER BY nc.connected_at DESC
        `).all(req.params.eventId, req.params.guestId).map(function(nc) {
            const g = gMap.get(nc.to_guest_id) || {};
            return Object.assign({}, nc, { connected_name: g.name || null, connected_email: g.email || null, connected_org: g.organization || null, connected_position: g.position || null });
        });
        res.json(connections);
    } catch (err) { logger.error('[NETWORKING] Error:', err.message); res.status(500).json({ error: 'Error interno' }); }
});

// ─── Conexiones mutuas ───
router.get('/:eventId/guest/:guestId/mutual', (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S12): el portal exige el token de portal del propio asistente
    if (!portalSelfOk(req, res)) return;
    try {
        // // v12.44.850 (auditoría 2026-11-25, D6): conteos en maestra + nombres desde la BD del evento
        const mRows = conexionesDb(req.params.eventId).prepare(`
            SELECT nc1.to_guest_id as gid, COUNT(DISTINCT nc2.to_guest_id) as mutual_count
            FROM networking_connections nc1
            JOIN networking_connections nc2 ON nc1.to_guest_id = nc2.from_guest_id AND nc2.to_guest_id = nc1.from_guest_id
            WHERE nc1.event_id = ? AND nc1.from_guest_id = ?
            GROUP BY nc1.to_guest_id
            ORDER BY mutual_count DESC
        `).all(req.params.eventId, req.params.guestId);
        const mMap = require('../utils/event-db').guestMap(req.params.eventId, 'id, name, email, organization, position');
        const mutual = mRows.map(function(r) {
            const g = mMap.get(r.gid) || {};
            return { id: r.gid, name: g.name || 'Invitado', email: g.email || null, organization: g.organization || null, position: g.position || null, mutual_count: r.mutual_count };
        });
        res.json(mutual);
    } catch (err) { logger.error('[NETWORKING] Mutual error:', err.message); res.status(500).json({ error: 'Error interno' }); }
});

// ─── Sugerencias de conexión (gustos compartidos) ───
router.get('/:eventId/guest/:guestId/suggestions', (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S12): el portal exige el token de portal del propio asistente
    if (!portalSelfOk(req, res)) return;
    try {
        // Get connected guest IDs
        const connected = conexionesDb(req.params.eventId).prepare("SELECT to_guest_id FROM networking_connections WHERE event_id = ? AND from_guest_id = ?").all(req.params.eventId, req.params.guestId).map(r => r.to_guest_id);
        connected.push(req.params.guestId); // exclude self
        
        if (connected.length > 0) {
            // // v12.44.850 (auditoría 2026-11-25, D6): conteos en maestra + candidatos desde la BD del evento
            const placeholders = connected.map(() => '?').join(',');
            const sharedRows = conexionesDb(req.params.eventId).prepare(`
                SELECT nc.to_guest_id as gid, COUNT(DISTINCT nc.from_guest_id) as shared_connections
                FROM networking_connections nc
                WHERE nc.event_id = ? AND nc.from_guest_id IN (${placeholders})
                GROUP BY nc.to_guest_id
                ORDER BY shared_connections DESC
            `).all(req.params.eventId, ...connected);
            const gMap = require('../utils/event-db').guestMap(req.params.eventId, 'id, name, organization, position');
            const suggestions = [];
            for (const r of sharedRows) {
                if (connected.includes(r.gid)) continue; // ya conectados o uno mismo
                const g = gMap.get(r.gid);
                if (!g) continue;
                suggestions.push({ id: g.id, name: g.name, organization: g.organization, position: g.position, shared_connections: r.shared_connections });
                if (suggestions.length >= 10) break;
            }
            return res.json(withPortalToken(suggestions));
        }
        
        // If no connections yet, suggest random guests from same event
        const suggestions = guestConn(req.params.eventId).prepare(`
            SELECT id, name, organization, position FROM guests 
            WHERE event_id = ? AND id != ? AND name IS NOT NULL
            ORDER BY RANDOM() LIMIT 10
        `).all(req.params.eventId, req.params.guestId);
        res.json(withPortalToken(suggestions));
    } catch (err) { logger.error('[NETWORKING] Suggestions error:', err.message); res.status(500).json({ error: 'Error interno' }); }
});

// ─── Score de networking ───
router.get('/:eventId/guest/:guestId/score', (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S12): el portal exige el token de portal del propio asistente
    if (!portalSelfOk(req, res)) return;
    try {
        const total = conexionesDb(req.params.eventId).prepare("SELECT COUNT(*) as c FROM networking_connections WHERE event_id = ? AND from_guest_id = ?").get(req.params.eventId, req.params.guestId).c;
        const uniqueTo = conexionesDb(req.params.eventId).prepare("SELECT COUNT(DISTINCT to_guest_id) as c FROM networking_connections WHERE event_id = ? AND from_guest_id = ?").get(req.params.eventId, req.params.guestId).c;
        const mutualCount = conexionesDb(req.params.eventId).prepare(`
            SELECT COUNT(DISTINCT nc2.from_guest_id) as c
            FROM networking_connections nc1
            JOIN networking_connections nc2 ON nc1.to_guest_id = nc2.from_guest_id AND nc2.to_guest_id = nc1.from_guest_id
            WHERE nc1.event_id = ? AND nc1.from_guest_id = ?
        `).get(req.params.eventId, req.params.guestId).c;
        // // v12.44.850 (auditoría 2026-11-25, D6): hidratación en dos pasos
        const sMap = require('../utils/event-db').guestMap(req.params.eventId, 'id, name, email, organization, position');
        const connections = conexionesDb(req.params.eventId).prepare("SELECT nc.to_guest_id as id, nc.connected_at FROM networking_connections nc WHERE nc.event_id = ? AND nc.from_guest_id = ? ORDER BY nc.connected_at DESC").all(req.params.eventId, req.params.guestId).map(function(nc) {
            const g = sMap.get(nc.id) || {};
            return { id: nc.id, name: g.name || 'Invitado', email: g.email || null, organization: g.organization || null, position: g.position || null };
        });
        res.json({ 
            totalConnections: total, 
            uniqueConnections: uniqueTo, 
            mutualConnections: mutualCount,
            score: uniqueTo * 10 + mutualCount * 5, 
            connections: connections 
        });
    } catch (err) { logger.error('[NETWORKING] Score error:', err.message); res.status(500).json({ error: 'Error interno' }); }
});

// ─── Perfil público de guest (para escanear QR) ───
router.get('/profile/:guestId', (req, res) => {
    try {
        // v12.44.846 (auditoría 2026-11-25, S12): hace falta un token de portal válido; y la respuesta
        // ya no entrega el email ni el qr_token (credencial de check-in) de otro asistente.
        // v12.44.854 (auditoría 2026-12-28, C2b): el token debe ser además de un invitado DE ese
        // evento (antes aceptaba un token de portal de cualquier evento). Sin event_id no se puede
        // atar el token al evento y se deniega; el portal del asistente siempre lo envía.
        const tGuestId = verifyPortalToken(req.query.t);
        const tGuest = tGuestId ? findGuestAnywhere(tGuestId) : null;
        if (!tGuestId || !tGuest || !req.query.event_id || String(tGuest.guest.event_id) !== String(req.query.event_id)) {
            return res.status(403).json({ error: 'Token de portal inválido' });
        }
        // // v12.44.850 (auditoría 2026-11-25, D6): el invitado vive en la BD de su evento (cae a la maestra si no tiene)
        let guest = null;
        try { guest = guestConn(req.query.event_id).prepare("SELECT id, name, organization, position FROM guests WHERE id = ?").get(req.params.guestId) || null; } catch (e) {}
        if (!guest) guest = db.prepare("SELECT id, name, organization, position FROM guests WHERE id = ?").get(req.params.guestId) || null;
        if (!guest) return res.status(404).json({ error: 'Invitado no encontrado' });
        const eventId = req.query.event_id;
        if (eventId) {
            const connections = conexionesDb(eventId).prepare("SELECT COUNT(*) as c FROM networking_connections WHERE event_id = ? AND (from_guest_id = ? OR to_guest_id = ?)").get(eventId, guest.id, guest.id);
            guest.connections = connections ? connections.c : 0;
            const sessions = db.prepare(`
                SELECT s.title, s.start_time, s.location FROM session_guests sg
                JOIN sessions s ON sg.session_id = s.id
                WHERE sg.guest_id = ? AND s.event_id = ?
                ORDER BY s.start_time ASC
            `).all(guest.id, eventId);
            guest.sessions = sessions;
        }
        guest.portal_token = portalTokenFor(guest.id);
        res.json(guest);
    } catch (err) { logger.error('[NETWORKING] Profile error:', err.message); res.status(500).json({ error: 'Error interno' }); }
});

// ─── Leaderboard de networking ───
router.get('/:eventId/leaderboard', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        // // v12.44.850 (auditoría 2026-11-25, D6): conteos en maestra + nombres desde la BD del evento
        const lRows = conexionesDb(req.params.eventId).prepare(`
            SELECT nc.from_guest_id as gid, COUNT(DISTINCT nc.to_guest_id) as connections
            FROM networking_connections nc
            WHERE nc.event_id = ?
            GROUP BY nc.from_guest_id
            ORDER BY connections DESC
            LIMIT 20
        `).all(req.params.eventId);
        const lMap = require('../utils/event-db').guestMap(req.params.eventId, 'id, name, organization, position');
        const leaders = lRows.map(function(r) {
            const g = lMap.get(r.gid) || {};
            return { id: r.gid, name: g.name || 'Invitado', organization: g.organization || null, position: g.position || null, connections: r.connections };
        });
        res.json(leaders);
    } catch (err) { logger.error('[NETWORKING] Leaderboard error:', err.message); res.status(500).json({ error: 'Error interno' }); }
});

module.exports = router;
