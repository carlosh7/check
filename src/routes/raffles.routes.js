/**
 * @openapi
 * tags:
 *   - name: Raffles
 *     description: Ruletas y sorteos
 *
 * /api/raffles/events/{eventId}/raffles:
 *   get:
 *     tags: [Raffles]
 *     summary: Listar sorteos del evento
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: eventId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Lista de sorteos }
 *   post:
 *     tags: [Raffles]
 *     summary: Crear sorteo
 *     security: [{ BearerAuth: ['ADMIN','PRODUCTOR'] }]
 *     responses:
 *       201: { description: Sorteo creado }
 *
 * /api/raffles/{id}:
 *   get:
 *     tags: [Raffles]
 *     summary: Obtener sorteo
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: Datos del sorteo }
 *   put:
 *     tags: [Raffles]
 *     summary: Actualizar sorteo
 *     security: [{ BearerAuth: ['ADMIN','PRODUCTOR'] }]
 *     responses:
 *       200: { description: Sorteo actualizado }
 *   delete:
 *     tags: [Raffles]
 *     summary: Eliminar sorteo
 *     security: [{ BearerAuth: ['ADMIN','PRODUCTOR'] }]
 *     responses:
 *       200: { description: Sorteo eliminado }
 *
 * /api/raffles/{id}/draw:
 *   post:
 *     tags: [Raffles]
 *     summary: Realizar sorteo
 *     security: [{ BearerAuth: ['ADMIN','PRODUCTOR'] }]
 *     responses:
 *       200: { description: Ganadores seleccionados }
 *
 * /api/raffles/{id}/public:
 *   get:
 *     tags: [Raffles]
 *     summary: Obtener datos públicos del sorteo
 *     responses:
 *       200: { description: Datos para la ruleta pública }
 */
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db, getEventConnection, eventDatabaseExists } = require('../../database');
const { authMiddleware } = require('../middleware/auth');
const { logAction } = require('../security/audit');

const logger = require("../utils/logger");
const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');
// v12.44.859 (auditoría 2026-12-28, M8): csvField neutraliza fórmulas CSV y entrecomilla
const { csvField } = require('../utils/csv-safe');
// v12.44.863 (auditoría 2026-12-28, A40): sello «Generado» con la zona de la aplicación
const { formatearFechaHora } = require('../utils/fecha');

function getEventGuestDb(eventId) {
    const event = db.prepare("SELECT has_own_db FROM events WHERE id = ?").get(eventId);
    if (event && event.has_own_db === 1 && eventDatabaseExists(eventId)) {
        const eventDb = getEventConnection(eventId);
        if (eventDb) return eventDb;
    }
    return db;
}

// ── CRUD ──

router.get('/events/:eventId/raffles', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        const raffles = db.prepare("SELECT * FROM raffles WHERE event_id = ? ORDER BY created_at DESC").all(req.params.eventId);
        raffles.forEach(function(r) {
            if (r.config_json) try { r.config = JSON.parse(r.config_json); } catch(e) {}
            const spins = db.prepare("SELECT COUNT(*) as c FROM raffle_spins WHERE raffle_id = ?").get(r.id);
            r.stats = { spins: spins ? spins.c : 0 };
        });
        res.json(raffles);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/events/:eventId/raffles', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const { name, data_source, source_template_id, config } = req.body;
        if (!name) return res.status(400).json({ error: 'Nombre requerido' });
        const id = uuidv4();
        db.prepare("INSERT INTO raffles (id, event_id, type, name, config_json, data_source, source_template_id, winner_count, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)").run(
            id, req.params.eventId, 'wheel', name, config ? JSON.stringify(config) : null,
            data_source || 'guests', source_template_id || null, 1,
            new Date().toISOString(), new Date().toISOString()
        );
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        if (raffle.config_json) try { raffle.config = JSON.parse(raffle.config_json); } catch(e) {}
        res.json(raffle);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const { name, data_source, source_template_id, config, status, winner_count } = req.body;
        db.prepare("UPDATE raffles SET name = COALESCE(?, name), winner_count = COALESCE(?, winner_count), data_source = COALESCE(?, data_source), source_template_id = COALESCE(?, source_template_id), config_json = COALESCE(?, config_json), status = COALESCE(?, status), updated_at = ? WHERE id = ?").run(
            name || null, winner_count != null ? parseInt(winner_count) : null, data_source || null,
            source_template_id || null, config ? JSON.stringify(config) : null, status || null,
            new Date().toISOString(), req.params.id
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        db.prepare("DELETE FROM raffle_spins WHERE raffle_id = ?").run(req.params.id);
        db.prepare("DELETE FROM raffle_results WHERE raffle_id = ?").run(req.params.id);
        db.prepare("DELETE FROM raffle_participants WHERE raffle_id = ?").run(req.params.id);
        db.prepare("DELETE FROM raffles WHERE id = ?").run(req.params.id);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Poblar participantes desde fuente ──

router.post('/:id/populate', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });

        const eventDb = getEventGuestDb(raffle.event_id);
        let sourceSql = '';
        if (raffle.data_source === 'guests') {
            sourceSql = "SELECT id as guest_id, name, email, phone FROM guests WHERE event_id = ?";
        } else if (raffle.data_source === 'checked_in') {
            sourceSql = "SELECT id as guest_id, name, email, phone FROM guests WHERE event_id = ? AND checked_in = 1";
        } else if (raffle.data_source === 'pre_registered') {
            sourceSql = "SELECT id as guest_id, name, email, phone FROM pre_registrations WHERE event_id = ?";
        } else if (raffle.data_source === 'survey' && raffle.source_template_id) {
            const sTemplate = db.prepare("SELECT * FROM survey_templates WHERE id = ?").get(raffle.source_template_id);
            if (!sTemplate) return res.status(400).json({ error: 'Template de encuesta no encontrado' });
            // v12.44.857 (auditoría 2026-12-28, al integrar R2-encuestas): las respuestas nuevas de un
            // evento con base propia se guardan en la BD del evento (donde vive el invitado); las
            // anteriores a ese cambio siguen en la maestra. Se leen las dos, sin repetir ids.
            const respondents = [];
            const vistos = new Set();
            for (const conn of (eventDb === db ? [db] : [eventDb, db])) {
                let filas = [];
                try { filas = conn.prepare("SELECT id, guest_id, answers_json FROM survey_responses WHERE template_id = ? AND guest_id IS NOT NULL").all(raffle.source_template_id); } catch (e) { filas = []; }
                filas.forEach(function(r) { if (!vistos.has(r.id)) { vistos.add(r.id); respondents.push(r); } });
            }
            const guestIds = respondents.map(function(r) { return r.guest_id; }).filter(Boolean);
            if (guestIds.length === 0) return res.json({ added: 0, participants: [], message: 'No hay invitados que respondieron la encuesta' });
            const placeholders = guestIds.map(function() { return '?'; }).join(',');
            // v12.44.836 (auditoría): .apply(null, ...) perdía el this del statement
            // (Illegal invocation SIEMPRE) — poblar desde encuesta estaba roto.
            // El IN (?, ?, ...) necesita N valores: conservar this con apply(stmt, args)
            const stmtGuests = eventDb.prepare("SELECT id as guest_id, name, email, phone FROM guests WHERE event_id = ? AND id IN (" + placeholders + ")");
            var guests = stmtGuests.all.apply(stmtGuests, [raffle.event_id].concat(guestIds));
            sourceSql = null;
            db.prepare("DELETE FROM raffle_participants WHERE raffle_id = ?").run(raffle.id);
            var insert = db.prepare("INSERT INTO raffle_participants (id, raffle_id, guest_id, name, email, phone, source) VALUES (?, ?, ?, ?, ?, ?, ?)");
            var count = 0;
            var names = [];
            var insertMany = db.transaction(function(guests) {
                guests.forEach(function(g) {
                    insert.run(uuidv4(), raffle.id, g.guest_id, g.name, g.email, g.phone, 'survey');
                    count++;
                    names.push(g.name || g.email);
                });
            });
            insertMany(guests);
            db.prepare("UPDATE raffles SET total_participants = ?, updated_at = ? WHERE id = ?").run(count, new Date().toISOString(), raffle.id);
            return res.json({ added: count, participants: names });
        }

        if (sourceSql) {
            var guests = eventDb.prepare(sourceSql).all(raffle.event_id);
            db.prepare("DELETE FROM raffle_participants WHERE raffle_id = ?").run(raffle.id);
            insert = db.prepare("INSERT INTO raffle_participants (id, raffle_id, guest_id, name, email, phone, source) VALUES (?, ?, ?, ?, ?, ?, ?)");
            count = 0;
            names = [];
            insertMany = db.transaction(function(guests) {
                guests.forEach(function(g) {
                    insert.run(uuidv4(), raffle.id, g.guest_id, g.name || '', g.email || '', g.phone || '', raffle.data_source);
                    count++;
                    names.push(g.name || g.email);
                });
            });
            insertMany(guests);
            db.prepare("UPDATE raffles SET total_participants = ?, updated_at = ? WHERE id = ?").run(count, new Date().toISOString(), raffle.id);
            res.json({ added: count, participants: names });
        }
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Registrar giro (público) ──

router.post('/:id/spin', (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        const { winnerName } = req.body;
        const spinId = uuidv4();
        db.prepare("INSERT INTO raffle_spins (id, raffle_id, winner_name, ip_address, created_at) VALUES (?, ?, ?, ?, ?)").run(
            spinId, raffle.id, winnerName || 'Anónimo', req.ip || '', new Date().toISOString()
        );
        // v12.44.832: código del giro para el comprobante descargable
        res.json({ success: true, codigo: spinId.slice(0, 8).toUpperCase() });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Registrar giro con captura de lead ──

router.post('/:id/spin-with-lead', (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        const { winnerName, name, email, phone } = req.body;
        if (!name || !email) return res.status(400).json({ error: 'Nombre y email requeridos' });
        const leadInfo = JSON.stringify({ name: name, email: email, phone: phone || '' });
        const spinId = uuidv4();
        db.prepare("INSERT INTO raffle_spins (id, raffle_id, winner_name, ip_address, lead_json, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
            spinId, raffle.id, winnerName || 'Anónimo', req.ip || '', leadInfo, new Date().toISOString()
        );
        // v12.44.832: código del giro para el comprobante descargable
        res.json({ success: true, codigo: spinId.slice(0, 8).toUpperCase() });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Comprobante de participación (público, PDF con jsPDF) ──
// v12.44.832: paridad AppSorteos "Descargar Comprobante". El jugador pide su
// comprobante con el código que le devolvió el giro; el PDF se arma con los datos
// REALES guardados en raffle_spins (no con los parámetros de la URL).

router.get('/:id/certificate', (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        const codigo = String(req.query.codigo || '').trim().toUpperCase();
        if (!/^[A-F0-9]{8}$/.test(codigo)) return res.status(400).json({ error: 'Código inválido' });
        const spins = db.prepare("SELECT * FROM raffle_spins WHERE raffle_id = ?").all(raffle.id);
        const spin = spins.find(function(s) { return s.id.slice(0, 8).toUpperCase() === codigo; });
        if (!spin) return res.status(404).json({ error: 'Giro no encontrado para ese código' });
        let lead = {};
        try { lead = spin.lead_json ? JSON.parse(spin.lead_json) : {}; } catch (e) {}
        const esLead = spin.winner_name === '___lead___';
        const evento = db.prepare("SELECT name FROM events WHERE id = ?").get(raffle.event_id);

        const { jsPDF } = require('jspdf');
        const doc = new jsPDF();
        doc.setFontSize(20); doc.setTextColor(124, 58, 237);
        doc.text('Comprobante de Participacion', 14, 28);
        doc.setFontSize(12); doc.setTextColor(60);
        doc.text('Ruleta: ' + raffle.name, 14, 40);
        doc.text('Evento: ' + (evento ? evento.name : 'N/A'), 14, 48);
        doc.setFontSize(11); doc.setTextColor(80);
        if (esLead) {
            doc.text('Participante: ' + (lead.name || '-') + ' <' + (lead.email || '-') + '>', 14, 60);
        } else {
            doc.text('Resultado: ' + spin.winner_name, 14, 60);
        }
        doc.text('Fecha: ' + (spin.created_at || '').replace('T', ' ').slice(0, 19), 14, 68);
        doc.setFontSize(13); doc.setTextColor(124, 58, 237);
        doc.text('Codigo: ' + codigo, 14, 80);
        doc.setFontSize(9); doc.setTextColor(150);
        doc.text('Powered by Check Pro', 14, 290);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename=comprobante_' + codigo + '.pdf');
        res.send(Buffer.from(doc.output('arraybuffer')));
    } catch (err) {
        logger.error('[RAFFLE] Certificate error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Track visita (público) ──

router.post('/:id/track-visit', (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        db.prepare("INSERT INTO raffle_spins (id, raffle_id, winner_name, ip_address, created_at) VALUES (?, ?, '___visit___', ?, ?)").run(
            uuidv4(), raffle.id, req.ip || '', new Date().toISOString()
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Estadísticas ──

router.get('/:id/stats', (req, res) => {
    try {
        const totalSpins = db.prepare("SELECT COUNT(*) as c FROM raffle_spins WHERE raffle_id = ?").get(req.params.id).c;
        const visits = db.prepare("SELECT COUNT(*) as c FROM raffle_spins WHERE raffle_id = ? AND winner_name = '___visit___'").get(req.params.id).c;
        const realSpins = totalSpins - visits;
        const participants = db.prepare("SELECT COUNT(*) as c FROM raffle_participants WHERE raffle_id = ?").get(req.params.id).c;
        // v12.44.821: leads registrados (giros con lead_json, excluye las visitas)
        const leads = db.prepare("SELECT COUNT(*) as c FROM raffle_spins WHERE raffle_id = ? AND lead_json IS NOT NULL AND winner_name != '___visit___'").get(req.params.id).c;
        res.json({ spins: realSpins, visits: visits, participants: participants, leads: leads });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Sortear ──

router.post('/:id/draw', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });

        const participants = db.prepare("SELECT * FROM raffle_participants WHERE raffle_id = ?").all(raffle.id);
        if (participants.length === 0) return res.status(400).json({ error: 'No hay participantes. Pobla la lista primero.' });

        const winnerCount = raffle.winner_count || 1;
        const shuffled = participants.slice().sort(function() { return Math.random() - 0.5; });
        const winners = shuffled.slice(0, Math.min(winnerCount, shuffled.length));

        const winnersData = winners.map(function(w) { return { id: w.id, name: w.name, email: w.email, phone: w.phone }; });

        let round = 1;
        const lastRound = db.prepare("SELECT COALESCE(MAX(round), 0) as r FROM raffle_results WHERE raffle_id = ?").get(raffle.id);
        if (lastRound) round = lastRound.r + 1;

        const resultId = uuidv4();
        db.prepare("INSERT INTO raffle_results (id, raffle_id, round, winners_json, total_participants) VALUES (?, ?, ?, ?, ?)").run(resultId, raffle.id, round, JSON.stringify(winnersData), participants.length);

        try { logAction(req, 'RAFFLE_DRAW', { raffleId: raffle.id, name: raffle.name, winners: winnersData.length }); } catch(e) {}

        res.json({ success: true, round: round, winners: winnersData, totalParticipants: participants.length });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Participantes ──

router.get('/:id/participants', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        // v12.44.821: rowid (orden de inserción) en vez de name ASC — así la ruleta
        // conserva el orden que configuró el organizador, igual que AppSorteos
        const participants = db.prepare("SELECT * FROM raffle_participants WHERE raffle_id = ? ORDER BY rowid ASC").all(req.params.id);
        res.json(participants);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/:id/participants', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const { name, email, phone, guest_id } = req.body;
        // // v12.44.850 (auditoría 2026-11-25, I8): sin sorteo o sin nombre se respondía 500 con el error de clave foránea crudo
        if (!name || !String(name).trim()) return res.status(400).json({ error: 'El nombre del participante es requerido' });
        if (!db.prepare('SELECT id FROM raffles WHERE id = ?').get(req.params.id)) return res.status(404).json({ error: 'Sorteo no encontrado' });
        const id = uuidv4();
        db.prepare("INSERT INTO raffle_participants (id, raffle_id, guest_id, name, email, phone, source) VALUES (?, ?, ?, ?, ?, ?, 'manual')").run(id, req.params.id, guest_id || null || null, name, email || '', phone || '');
        const count = db.prepare("SELECT COUNT(*) as c FROM raffle_participants WHERE raffle_id = ?").get(req.params.id).c;
        db.prepare("UPDATE raffles SET total_participants = ? WHERE id = ?").run(count, req.params.id);
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/:id/participants/batch', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const { participants } = req.body;
        if (!Array.isArray(participants)) return res.status(400).json({ error: 'participants debe ser un array' });
        db.prepare("DELETE FROM raffle_participants WHERE raffle_id = ?").run(req.params.id);
        const insert = db.prepare("INSERT INTO raffle_participants (id, raffle_id, guest_id, name, email, phone, source) VALUES (?, ?, ?, ?, ?, ?, 'manual')");
        let count = 0;
        participants.forEach(function(p) {
            try { insert.run(uuidv4(), req.params.id, null, p.name || '', p.email || '', p.phone || ''); count++; } catch(e) {}
        });
        db.prepare("UPDATE raffles SET total_participants = ? WHERE id = ?").run(count, req.params.id);
        res.json({ success: true, added: count });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id/participants/:participantId', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        db.prepare("DELETE FROM raffle_participants WHERE id = ? AND raffle_id = ?").run(req.params.participantId, req.params.id);
        const count = db.prepare("SELECT COUNT(*) as c FROM raffle_participants WHERE raffle_id = ?").get(req.params.id).c;
        db.prepare("UPDATE raffles SET total_participants = ? WHERE id = ?").run(count, req.params.id);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Resultados ──

router.get('/:id/results', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        const results = db.prepare("SELECT * FROM raffle_results WHERE raffle_id = ? ORDER BY round DESC").all(req.params.id);
        results.forEach(function(r) {
            try { r.winners = JSON.parse(r.winners_json); } catch(e) { r.winners = []; }
        });
        res.json(results);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id/results/:resultId', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        db.prepare("DELETE FROM raffle_results WHERE id = ? AND raffle_id = ?").run(req.params.resultId, req.params.id);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id/results', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        db.prepare("DELETE FROM raffle_results WHERE raffle_id = ?").run(req.params.id);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Reporte PDF ──

router.get('/:id/report', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        const event = db.prepare("SELECT * FROM events WHERE id = ?").get(raffle.event_id);
        const participants = db.prepare("SELECT * FROM raffle_participants WHERE raffle_id = ? ORDER BY name ASC").all(req.params.id);
        const results = db.prepare("SELECT * FROM raffle_results WHERE raffle_id = ? ORDER BY round DESC").all(req.params.id);
        results.forEach(function(r) { try { r.winners = JSON.parse(r.winners_json); } catch(e) { r.winners = []; } });

        const { jsPDF } = require('jspdf');
        const autoTable = require('jspdf-autotable').default;
        const doc = new jsPDF();

        doc.setFontSize(22); doc.setTextColor(124, 58, 237);
        doc.text('Reporte de Ruleta', 14, 30);
        doc.setFontSize(14); doc.setTextColor(60);
        doc.text(raffle.name, 14, 40);
        doc.setFontSize(10); doc.setTextColor(100);
        doc.text('Evento: ' + (event ? event.name : 'N/A'), 14, 48);
        doc.text('Fuente: ' + raffle.data_source, 14, 55);
        // BLOQUE RETIRADO (v12.44.863, A40): new Date().toLocaleString() iba 5 horas atrasado
        // (zona del proceso UTC en producción). Ahora, con la zona de la aplicación.
        // doc.text('Generado: ' + new Date().toLocaleString(), 14, 62);
        doc.text('Generado: ' + formatearFechaHora(), 14, 62);

        doc.setFontSize(16); doc.setTextColor(0);
        doc.text('Participantes (' + participants.length + ')', 14, 75);
        autoTable(doc, {
            startY: 80, head: [['Nombre', 'Email', 'Teléfono']],
            body: participants.map(function(p) { return [p.name || '-', p.email || '-', p.phone || '-']; }),
            theme: 'striped', headStyles: { fillColor: [124, 58, 237] }, styles: { fontSize: 8 }
        });

        if (results.length > 0) {
            let y = (doc.lastAutoTable.finalY || 80) + 15;
            if (y > 250) { doc.addPage(); y = 20; }
            doc.setFontSize(16); doc.setTextColor(0);
            doc.text('Resultados', 14, y);
            results.forEach(function(r) {
                y += 10;
                doc.setFontSize(11); doc.setTextColor(124, 58, 237);
                doc.text('Ronda ' + r.round + ' (' + r.total_participants + ' participantes)', 14, y);
                y += 5;
                (r.winners || []).forEach(function(w, i) {
                    doc.setFontSize(10); doc.setTextColor(0);
                    doc.text((i + 1) + '. ' + (w.name || '-') + ' — ' + (w.email || '-'), 20, y + 5);
                    y += 6;
                });
            });
        }

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename=' + raffle.name.replace(/\s+/g, '_') + '_reporte.pdf');
        res.send(Buffer.from(doc.output('arraybuffer')));
    } catch (err) {
        logger.error('[RAFFLE] Report error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Endpoint público ──

router.get('/:id/public', (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        const event = db.prepare("SELECT id, name, date, location FROM events WHERE id = ?").get(raffle.event_id);
        const participants = db.prepare("SELECT id, name, email FROM raffle_participants WHERE raffle_id = ?").all(raffle.id);
        const results = db.prepare("SELECT * FROM raffle_results WHERE raffle_id = ? ORDER BY round DESC").all(raffle.id);
        results.forEach(function(r) {
            try { r.winners = JSON.parse(r.winners_json); } catch(e) { r.winners = []; }
        });
        let config = {};
        if (raffle.config_json) try { config = JSON.parse(raffle.config_json); } catch(e) {}
        const participantNames = participants.map(function(p) { return p.name || p.email || 'Participante'; });
        // v12.44.848 (auditoría 2026-11-25, N9): los resultados públicos incluían email y teléfono de los ganadores
        results.forEach(function(r) { r.winners = (r.winners || []).map(function(w) { return { name: (w && w.name) || 'Ganador' }; }); delete r.winners_json; });
        res.json({
            id: raffle.id,
            name: raffle.name,
            config: config,
            is_active: raffle.status === 'published' || raffle.status === 'active',
            // v12.44.821: event_id público — la página lo necesita para "Mis Ruletas"
            event_id: raffle.event_id,
            event_name: event ? event.name : 'Evento',
            participants: participantNames,
            participantCount: participants.length,
            results: results
        });
    } catch (err) {
        logger.error('[RAFFLE] Public error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Configuración visual para wheel.html ──

router.get('/:id/wheel-config', (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        let config = {};
        if (raffle.config_json) try { config = JSON.parse(raffle.config_json); } catch(e) {}
        const defaultConfig = {
            wheel_colors: config.wheel_colors || ['#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7', '#DDA0DD', '#98D8C8', '#F7DC6F'],
            wheel_text_color: config.wheel_text_color || '#FFFFFF',
            pointer_color: config.pointer_color || '#FF0000',
            sound_enabled: config.sound_enabled !== false,
            confetti_on_win: config.confetti_on_win !== false,
            wheel_border_color: config.wheel_border_color || '#333333',
            wheel_lines_size: config.wheel_lines_size || 2,
            page_background_color: config.page_background_color || '#FFFFFF',
            main_color: config.main_color || '#333333',
            logo: config.logo || null,
            show_title: config.show_title !== false,
            title: config.title || '',
            show_desc: config.show_desc !== false,
            description: config.description || '',
            show_start_button: config.show_start_button !== false,
            start_button: config.start_button || 'Girar',
            wheel_spin_duration: config.wheel_spin_duration || 6,
            capture_leads: config.capture_leads === true,
            wheel_auto_remove: config.wheel_auto_remove === true
        };
        res.json(defaultConfig);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ── QR del enlace público (v12.44.821 — paridad AppSorteos, self-hosted con qrcode npm) ──

router.get('/:id/qr', async (req, res) => {
    try {
        const raffle = db.prepare("SELECT id, event_id FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        const event = db.prepare("SELECT name FROM events WHERE id = ?").get(raffle.event_id);
        // mismo algoritmo de slug que usa el frontend al abrir la ruleta (playWheel)
        const slug = ((event && event.name) || 'evento').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
        const host = req.headers['x-forwarded-host'] || req.get('host') || '';
        const url = proto + '://' + host + '/' + slug + '/raffle/' + raffle.id;
        const size = Math.min(Math.max(parseInt(req.query.size) || 300, 120), 800);
        const buf = await require('qrcode').toBuffer(url, { width: size, margin: 2, color: { dark: '#1a1a1a', light: '#ffffff' } });
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.send(buf);
    } catch (err) {
        logger.error('[RAFFLE] QR error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Exportar participantes + registros (leads) a CSV (v12.44.821) ──

router.get('/:id/export-csv', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        const participants = db.prepare("SELECT name, email, phone, source, created_at FROM raffle_participants WHERE raffle_id = ? ORDER BY rowid ASC").all(raffle.id);
        const leads = db.prepare("SELECT lead_json, created_at FROM raffle_spins WHERE raffle_id = ? AND lead_json IS NOT NULL AND winner_name != '___visit___' ORDER BY created_at ASC").all(raffle.id);
        // BLOQUE RETIRADO (v12.44.859, M8): esc solo entrecomillaba y NO neutralizaba fórmulas
        // (una celda que empieza por = + - @ se ejecuta en Excel/LibreOffice). En su lugar se usa
        // csvField (src/utils/csv-safe.js), que neutraliza y entrecomilla. Original conservado:
        // const esc = function(v) { const s = v == null ? '' : String(v); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
        // BOM UTF-8 para que Excel respete los acentos
        let csv = '\uFEFFtipo,nombre,email,telefono,fuente,fecha\n';
        participants.forEach(function(p) {
            csv += 'participante,' + csvField(p.name) + ',' + csvField(p.email) + ',' + csvField(p.phone) + ',' + csvField(p.source) + ',' + csvField(p.created_at) + '\n';
        });
        leads.forEach(function(l) {
            let lead = {};
            try { lead = JSON.parse(l.lead_json); } catch (e) {}
            csv += 'registro,' + csvField(lead.name) + ',' + csvField(lead.email) + ',' + csvField(lead.phone) + ',lead,' + csvField(l.created_at) + '\n';
        });
        const fname = (raffle.name || 'ruleta').replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_-]/g, '');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=' + fname + '_participantes.csv');
        res.send(csv);
    } catch (err) {
        logger.error('[RAFFLE] CSV error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Guardado público desde el ENLACE COMPARTIDO (v12.44.821) ──
// El productor comparte el link para proyectar/editar sin clave (p. ej. el master
// ajusta colores o entradas de último momento desde otro PC). Acepta SOLO config y
// participantes, SOLO para ruletas publicadas/activas, con límites defensivos y
// auditoría con IP. No permite renombrar, borrar ni cambiar estado.
router.put('/:id/public-config', (req, res) => {
    try {
        const raffle = db.prepare("SELECT * FROM raffles WHERE id = ?").get(req.params.id);
        if (!raffle) return res.status(404).json({ error: 'Ruleta no encontrada' });
        if (raffle.status !== 'published' && raffle.status !== 'active') {
            return res.status(403).json({ error: 'Solo las ruletas publicadas aceptan cambios desde el enlace' });
        }
        const { config, participants } = req.body || {};
        if (config !== undefined) {
            if (typeof config !== 'object' || config === null || Array.isArray(config)) {
                return res.status(400).json({ error: 'config inválida' });
            }
            const json = JSON.stringify(config);
            if (json.length > 3000000) return res.status(400).json({ error: 'Configuración demasiado grande' });
            db.prepare("UPDATE raffles SET config_json = ?, updated_at = ? WHERE id = ?").run(json, new Date().toISOString(), raffle.id);
        }
        if (participants !== undefined) {
            if (!Array.isArray(participants)) return res.status(400).json({ error: 'participants debe ser un array' });
            if (participants.length > 2000) return res.status(400).json({ error: 'Máximo 2000 participantes' });
            db.prepare("DELETE FROM raffle_participants WHERE raffle_id = ?").run(raffle.id);
            const insert = db.prepare("INSERT INTO raffle_participants (id, raffle_id, guest_id, name, email, phone, source) VALUES (?, ?, ?, ?, ?, ?, 'manual')");
            let count = 0;
            participants.forEach(function(p) {
                if (!p || !p.name) return;
                insert.run(uuidv4(), raffle.id, null, String(p.name).slice(0, 200), p.email || '', p.phone || '');
                count++;
            });
            db.prepare("UPDATE raffles SET total_participants = ? WHERE id = ?").run(count, raffle.id);
        }
        try { logAction(req, 'RAFFLE_PUBLIC_SAVE', { raffleId: raffle.id, name: raffle.name, config: !!config, participants: Array.isArray(participants) ? participants.length : 0 }); } catch (e) {}
        res.json({ success: true });
    } catch (err) {
        logger.error('[RAFFLE] Public save error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
