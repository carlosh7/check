const express = require('express');
const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');
const { db } = require('../../database');
const { authMiddleware } = require('../middleware/auth');
const { getChanges, undoChange, redoChange } = require('../utils/change-log');
const { hasEventAccess } = require('../utils/helpers');
// v12.44.856 (integración): el detalle del evento (GET /events/:id) se sirve desde caché. Deshacer o
// rehacer cambiaba la base de datos pero la caché seguía entregando el valor anterior: la validación en
// vivo por API vio "deshacer → 200" y el nombre viejo de vuelta en la siguiente petición.
const { CACHE_KEYS, del } = require('../utils/cache');

async function invalidarCacheEvento(eventId, userId) {
    await del(CACHE_KEYS.EVENT(eventId));
    await del(CACHE_KEYS.EVENT_LIST);
    await del(CACHE_KEYS.GUEST_STATS(eventId)); // el cambio deshecho puede ser de un invitado (check-in, estado…)
    if (userId) await del(`events:list:user:${userId}`);
}

router.get('/events/:eventId/changes', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        // v12.44.844 (seguridad): el historial de cambios exige acceso al evento
        if (req.userRole !== 'ADMIN' && !hasEventAccess(req.userId, req.params.eventId, req.userRole)) {
            return res.status(403).json({ error: 'No tienes acceso a este evento' });
        }
        const limit = Math.min(Math.max(1, parseInt(req.query.limit) || 100), 500);
        const changes = getChanges(req.params.eventId, limit);
        res.json(changes);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/events/:eventId/changes/:changeId/undo', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), async (req, res) => {
    try {
        // v12.44.844 (auditoría Pagos #6): antes CUALQUIER rol aprobado deshacía cambios
        // de invitados de CUALQUIER evento — ahora exige acceso al evento del cambio.
        const _cambio = db.prepare("SELECT event_id FROM change_log WHERE id = ?").get(req.params.changeId);
        if (!_cambio) return res.status(404).json({ error: 'Cambio no encontrado' });
        // v12.44.856 (auditoría 2026-12-28, A1): antes solo se comprobaba que el cambio EXISTIERA,
        // pero no que perteneciera al evento de la ruta — un cambio de otro evento se podía
        // deshacer pasando cualquier :eventId. Ahora es 404 (no filtra existencia por evento).
        if (String(_cambio.event_id) !== String(req.params.eventId)) {
            return res.status(404).json({ error: 'Cambio no encontrado para este evento' });
        }
        if (req.userRole !== 'ADMIN' && !hasEventAccess(req.userId, _cambio.event_id, req.userRole)) {
            return res.status(403).json({ error: 'No tienes acceso a este evento' });
        }
        // v12.44.856 (A1): se pasa req.userId para registrar quién deshizo en la bitácora, y el
        // estado del cambio se mapea a su código (409 ya deshecho / 400 resto) en vez de 400 fijo.
        const result = undoChange(req.params.changeId, req.userId);
        if (result.error) return res.status(result.status || 400).json({ error: result.error });
        await invalidarCacheEvento(_cambio.event_id, req.userId);
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/events/:eventId/changes/:changeId/redo', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), async (req, res) => {
    try {
        // v12.44.844 (auditoría Pagos #6): roles y acceso al evento del cambio
        const _cambio = db.prepare("SELECT event_id FROM change_log WHERE id = ?").get(req.params.changeId);
        if (!_cambio) return res.status(404).json({ error: 'Cambio no encontrado' });
        // v12.44.856 (auditoría 2026-12-28, A1): el cambio debe pertenecer al evento de la ruta (404).
        if (String(_cambio.event_id) !== String(req.params.eventId)) {
            return res.status(404).json({ error: 'Cambio no encontrado para este evento' });
        }
        if (req.userRole !== 'ADMIN' && !hasEventAccess(req.userId, _cambio.event_id, req.userRole)) {
            return res.status(403).json({ error: 'No tienes acceso a este evento' });
        }
        // v12.44.856 (A1): igual que en undo — userId para la bitácora y mapeo de estado a código.
        const result = redoChange(req.params.changeId, req.userId);
        if (result.error) return res.status(result.status || 400).json({ error: result.error });
        await invalidarCacheEvento(_cambio.event_id, req.userId);
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
