/**
 * Rutas de Gamificación — Leaderboard e Insignias
 */
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../../database');
const { authMiddleware } = require('../middleware/auth');

const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');
// v12.44.854 (auditoría 2026-12-28, C2a): el ranking público respondía a cualquiera que conociera la
// URL (entregaba asistentes de cualquier evento). Las 5 rutas de pantalla exigen ahora una credencial
// válida: sesión con acceso al evento, kiosk_token o token de portal de un invitado del evento.
const { requireScreenAccess } = require('../middleware/screen-access');

// ─── Leaderboard público ───

// v12.44.854 (auditoría 2026-12-28, C2a): requireScreenAccess en las 5 rutas públicas del ranking
router.get('/:eventId', requireScreenAccess, (req, res) => {
    try {
        let top = parseInt(req.query.top) || 50;
        // v12.44.854 (auditoría 2026-12-28, C2a): top fuera de 1..500 se ajusta (no error) para que
        // un valor gigante no convierta la consulta en un volcado completo del ranking.
        if (top < 1) top = 1;
        if (top > 500) top = 500;
        // // v12.44.850 (auditoría 2026-11-25, D6): los nombres de los invitados vienen de la BD del evento (JOIN imposible entre archivos)
        const rows = db.prepare(`
            SELECT lb.guest_id, lb.points,
                   (SELECT COUNT(*) FROM guest_badges gb WHERE gb.guest_id = lb.guest_id) as badges_count
            FROM leaderboard lb
            WHERE lb.event_id = ?
            ORDER BY lb.points DESC
            LIMIT ?
        `).all(req.params.eventId, top);
        const { guestMap } = require('../utils/event-db');
        const guests = guestMap(req.params.eventId, 'id, name, organization');
        const leaderboard = rows.map(function(r) {
            const g = guests.get(r.guest_id);
            return { guest_id: r.guest_id, guest_name: g ? g.name : 'Invitado', organization: g ? g.organization : null, points: r.points, badges_count: r.badges_count };
        });
        res.json(leaderboard);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// ─── Posición de un asistente específico ───

// v12.44.854 (auditoría 2026-12-28, C2a): exige credencial de pantalla (el SELECT * solo arrastra
// columnas de leaderboard, sin email/teléfono/qr_token, verificado en esta auditoría)
router.get('/:eventId/guest/:guestId', requireScreenAccess, (req, res) => {
    try {
        const entry = db.prepare("SELECT *, (SELECT COUNT(DISTINCT points) + 1 FROM leaderboard WHERE event_id = ? AND points > lb.points) as rank FROM leaderboard lb WHERE event_id = ? AND guest_id = ?").get(req.params.eventId, req.params.eventId, req.params.guestId);
        if (!entry) return res.json({ points: 0, rank: null, badgesCount: 0 });
        const badgesCount = db.prepare("SELECT COUNT(*) as c FROM guest_badges gb JOIN badges b ON b.id = gb.badge_id WHERE b.event_id = ? AND gb.guest_id = ?").get(req.params.eventId, req.params.guestId).c;
        entry.badgesCount = badgesCount;
        res.json(entry);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// ─── Historial de puntos de un asistente ───

// v12.44.854 (auditoría 2026-12-28, C2a): exige credencial de pantalla (point_history no arrastra PII)
router.get('/:eventId/guest/:guestId/history', requireScreenAccess, (req, res) => {
    try {
        const history = db.prepare("SELECT * FROM point_history WHERE event_id = ? AND guest_id = ? ORDER BY created_at DESC LIMIT 100").all(req.params.eventId, req.params.guestId);
        res.json(history);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// ─── Insignias — CRUD Admin ───

// v12.44.854 (auditoría 2026-12-28, C2a): exige credencial de pantalla (badges no arrastra PII)
router.get('/:eventId/badges', requireScreenAccess, (req, res) => {
    try {
        const badges = db.prepare("SELECT *, (SELECT COUNT(*) FROM guest_badges gb WHERE gb.badge_id = b.id) as earned_count FROM badges b WHERE b.event_id = ? ORDER BY b.name ASC").all(req.params.eventId);
        res.json(badges);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

router.post('/:eventId/badges', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const { name, description, icon, criteria, points_reward } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'Nombre requerido' });
        const id = uuidv4();
        db.prepare("INSERT INTO badges (id, event_id, name, description, icon, criteria, points_reward) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
            id, req.params.eventId, name.trim(), description || '', icon || '🏆',
            criteria ? JSON.stringify(criteria) : null, points_reward || 0
        );
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

router.delete('/:eventId/badges/:badgeId', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        db.prepare("DELETE FROM guest_badges WHERE badge_id = ?").run(req.params.badgeId);
        db.prepare("DELETE FROM badges WHERE id = ? AND event_id = ?").run(req.params.badgeId, req.params.eventId);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// ─── Insignias de un asistente (público) ───

// v12.44.854 (auditoría 2026-12-28, C2a): exige credencial de pantalla (solo columnas de badges)
router.get('/:eventId/guest/:guestId/badges', requireScreenAccess, (req, res) => {
    try {
        const badges = db.prepare("SELECT b.*, gb.earned_at FROM guest_badges gb JOIN badges b ON b.id = gb.badge_id WHERE b.event_id = ? AND gb.guest_id = ? ORDER BY gb.earned_at DESC").all(req.params.eventId, req.params.guestId);
        res.json(badges);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

module.exports = router;
