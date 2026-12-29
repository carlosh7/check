/**
 * Pre-inscripciones con aprobación por evento — auditoría 2026-12-28 (A3, v12.44.856)
 *
 * Qué fallaba: la "aprobación de registros" era una carcasa vacía. Nadie escribía en
 * pre_registrations (el registro público creaba SIEMPRE el invitado, sin filtro) y la vieja
 * PUT /api/events/pre-registrations/:id/status marcaba "APPROVED" sin crear invitado alguno;
 * el panel además leía columnas que no existían. El dueño decidió: pre-inscripción con
 * aprobación como AJUSTE POR EVENTO (events.pre_registration_enabled), APAGADO por defecto.
 * El registro público (POST /api/public-register) crea las filas 'pending' cuando el ajuste
 * está encendido; el organizador las gestiona aquí.
 *
 * Montaje: /api/events DESPUÉS del router de eventos (src/routes/index.js). Todas las rutas
 * exigen sesión (ADMIN/PRODUCTOR/ORGANIZER) y acceso al evento (requireEventAccess).
 * Una pre-inscripción que existe pero pertenece a OTRO evento responde 404 (no 403: no se
 * revela que existe). Los status se guardan en minúsculas ('pending' | 'approved' |
 * 'rejected'); las filas legadas con 'PENDING' se comparan siempre con LOWER(status).
 *
 * @openapi
 * tags:
 *   - name: PreRegistrations
 *     description: Pre-inscripción con aprobación por evento (A3)
 *
 * /api/events/{eventId}/pre-registrations:
 *   get:
 *     tags: [PreRegistrations]
 *     summary: Listar pre-inscripciones del evento (?status=pending|approved|rejected)
 *     responses:
 *       200: { description: "{ success, count, items: [...] }" }
 *   post:
 *     tags: [PreRegistrations]
 *     summary: Alta manual por el organizador (mismos campos del formulario público)
 *     responses:
 *       201: { description: "{ success, id, item }" }
 *
 * /api/events/{eventId}/pre-registrations/{id}/approve:
 *   post:
 *     tags: [PreRegistrations]
 *     summary: Aprobar — crea el invitado con su QR en la base del evento
 *     responses:
 *       200: { description: "{ success, guest: { id, name, email, qr_token } }" }
 *       409: { description: Ya aprobada o el email ya existe como invitado }
 *
 * /api/events/{eventId}/pre-registrations/{id}/reject:
 *   post:
 *     tags: [PreRegistrations]
 *     summary: Rechazar (una ya revisada → 409)
 *     responses:
 *       200: { description: "{ success: true }" }
 *
 * /api/events/{eventId}/pre-registrations/{id}:
 *   delete:
 *     tags: [PreRegistrations]
 *     summary: Eliminar (solo si está pending o rejected)
 *     responses:
 *       200: { description: "{ success: true }" }
 *       409: { description: Está aprobada }
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const { db } = require('../../database');
const { getEventDb } = require('../utils/event-db');
const { authMiddleware } = require('../middleware/auth');
const { requireEventAccess } = require('../middleware/event-access');
// v12.44.857 (A22): sesión + rol para las rutas de este router, salvo las públicas de /api/events
const { authSalvoRutasPublicas } = require('../middleware/event-public-routes');
const { castId, getValidId } = require('../utils/helpers');
const { schemas, validate } = require('../security/validation');
const { sha256Hex } = require('../utils/privacy');
const { clientIp } = require('../utils/client-ip');
const { triggerWebhooks, WEBHOOK_EVENTS } = require('../utils/webhooks');
const { ensureEventPreRegistrations } = require('../utils/schema');
const { logAction, AUDIT_ACTIONS } = require('../security/audit');

const router = express.Router();

// v12.44.856 (A3): roles que pueden gestionar pre-inscripciones (el mismo trío de la alta
// manual de asistentes, POST /api/events/:id/attendance).
const REVIEWER_ROLES = ['ADMIN', 'PRODUCTOR', 'ORGANIZER'];

// Todas las rutas de este router van tras sesión (router.use) y control de acceso al evento.
// OJO: requireEventAccess() va por RUTA (no en router.use): los req.params solo se poblan al
// matchear la ruta específica; en un router.use el eventId llegaría undefined → 400 siempre.
// v12.44.857 (auditoría 2026-12-28, A22): este router también se monta bajo /api/events, por delante
// de las encuestas y del formulario de registro; con `authMiddleware(REVIEWER_ROLES)` a secas cortaba
// con «Token requerido» las rutas públicas de esos routers. El guardia compartido deja pasar solo
// las rutas públicas y mantiene sesión + rol para las de este router.
// (La línea anterior a este cambio era `router.use(authMiddleware(REVIEWER_ROLES));`, sin excepciones.)
router.use(authSalvoRutasPublicas(REVIEWER_ROLES));

// Resuelve y sanea el eventId de la ruta; responde 400 si el formato no es válido.
function resolveEventId(req, res) {
    const eId = castId('events', req.params.eventId);
    if (!eId) {
        res.status(400).json({ success: false, error: 'ID de evento no válido' });
        return null;
    }
    return eId;
}

// El evento debe existir (ADMIN pasa requireEventAccess sin tocar la BD, así que aquí se
// comprueba la existencia para todos los roles).
function eventExists(eId) {
    return !!db.prepare('SELECT id FROM events WHERE id = ?').get(eId);
}

// Fila de pre-inscripción DENTRO del evento. Si el id existe pero es de otro evento (o no
// existe) devuelve null → la ruta responde 404 para no revelar su existencia.
function findPreregInEvent(conn, eId, preregId) {
    return conn.prepare('SELECT * FROM pre_registrations WHERE id = ? AND event_id = ?').get(preregId, eId) || null;
}

// v12.44.856 (A3): evidencia del consentimiento (Ley 1581 arts. 8-9) al crear el invitado por
// aprobación, igual que hace el registro público: qué texto (hash de versión), cuándo y desde dónde.
function logApprovalConsent(eventRow, guestId, dietaryNotes, req) {
    try {
        const { v4: uuidv4 } = require('uuid');
        const policyText = (eventRow.reg_policy && String(eventRow.reg_policy).trim())
            || 'Al registrarse, acepta que sus datos sean utilizados únicamente para la gestión del evento.';
        const policyHash = sha256Hex(policyText);
        const ip = clientIp(req);
        const ua = req.get('User-Agent') || null;
        db.prepare(`INSERT INTO consent_logs (id, guest_id, event_id, consent_type, consent_given, consent_text, ip_address, user_agent)
                    VALUES (?, ?, ?, 'data_treatment', 1, ?, ?, ?)`)
          .run(uuidv4(), guestId, eventRow.id, `[sha256:${policyHash}] ${policyText}`.slice(0, 4000), ip, ua);
        // C-4 (v12.44.820): las notas alimentarias son dato sensible (Ley 1581 art. 6) → autorización específica.
        if (dietaryNotes && String(dietaryNotes).trim()) {
            const sensitiveText = `[sha256:${policyHash}] Autorización específica para datos sensibles: el titular declaró información de salud/alimentaria ("${String(dietaryNotes).slice(0, 200)}") para la logística del evento. Base: autorización previa y expresa (Ley 1581 art. 6).`;
            db.prepare(`INSERT INTO consent_logs (id, guest_id, event_id, consent_type, consent_given, consent_text, ip_address, user_agent)
                        VALUES (?, ?, ?, 'sensitive_data', 1, ?, ?, ?)`)
              .run(uuidv4(), guestId, eventRow.id, sensitiveText.slice(0, 4000), ip, ua);
        }
    } catch (cErr) {
        logger.warn('[pre-registrations] No se pudo registrar el consentimiento de la aprobación:', cErr.message);
    }
}

// ── GET /api/events/:eventId/pre-registrations ──
// Lista las pre-inscripciones del evento. Admite ?status=pending|approved|rejected.
// v12.44.856 (A3): el panel anterior leía columnas que no existían (registered_at, sin revisor)
// y solo veía 'PENDING'; aquí se devuelve el contrato completo con created_at y la revisión.
router.get('/:eventId/pre-registrations', requireEventAccess(), (req, res) => {
    try {
        const eId = resolveEventId(req, res);
        if (!eId) return;
        if (!eventExists(eId)) return res.status(404).json({ success: false, error: 'Evento no encontrado' });

        const conn = getEventDb(eId);
        ensureEventPreRegistrations(conn);

        let statusFilter = null;
        if (req.query.status !== undefined && String(req.query.status).trim() !== '') {
            statusFilter = String(req.query.status).trim().toLowerCase();
            if (!['pending', 'approved', 'rejected'].includes(statusFilter)) {
                return res.status(400).json({ success: false, error: 'Estado inválido. Usa pending, approved o rejected.' });
            }
        }

        const where = statusFilter
            ? 'WHERE event_id = ? AND LOWER(COALESCE(status, \'pending\')) = ?'
            : 'WHERE event_id = ?';
        const params = statusFilter ? [eId, statusFilter] : [eId];
        // COALESCE con registered_at: las filas legadas de la maestra nacieron sin created_at.
        const items = conn.prepare(`SELECT id, name, email, phone, organization, position, gender, dietary_notes, category_id, status,
                                            COALESCE(created_at, registered_at) AS created_at, reviewed_at, reviewed_by
                                     FROM pre_registrations ${where}
                                     ORDER BY COALESCE(created_at, registered_at) DESC, email ASC`).all(...params);

        res.json({ success: true, count: items.length, items });
    } catch (err) {
        logger.error('[pre-registrations] Error al listar:', err.message);
        res.status(500).json({ success: false, error: 'Error al listar pre-inscripciones' });
    }
});

// ── POST /api/events/:eventId/pre-registrations ──
// Alta manual por el organizador: misma forma del registro público (sin captcha — endpoint
// autenticado del panel; el evento viene en la URL). La fila nace 'pending'.
// v12.44.856 (A3): antes no existía forma de pre-inscribir a mano a quien no puede pasar por
// el formulario (teléfono, mesa de registro física…).
router.post('/:eventId/pre-registrations', requireEventAccess(), (req, res) => {
    try {
        const eId = resolveEventId(req, res);
        if (!eId) return;
        if (!eventExists(eId)) return res.status(404).json({ success: false, error: 'Evento no encontrado' });

        const v = validate(schemas.preRegistrationCreate, req.body);
        if (!v.valid) {
            return res.status(400).json({ success: false, error: 'Datos inválidos', errors: v.errors });
        }
        const d = v.data;

        const conn = getEventDb(eId);
        ensureEventPreRegistrations(conn);

        // Deduplicación: el email ya es invitado del evento → 409; ya tiene pre-inscripción
        // pendiente o aprobada → 409 (la fila rechazada NO bloquea un nuevo intento, igual que
        // el registro público permite reintentar tras un rechazo).
        const dupGuest = conn.prepare('SELECT id FROM guests WHERE event_id = ? AND LOWER(email) = LOWER(?)').get(eId, d.email);
        if (dupGuest) {
            return res.status(409).json({ success: false, error: 'Ya existe un invitado con ese correo en este evento' });
        }
        const dupPre = conn.prepare("SELECT id FROM pre_registrations WHERE event_id = ? AND LOWER(email) = LOWER(?) AND LOWER(COALESCE(status,'pending')) IN ('pending','approved')").get(eId, d.email);
        if (dupPre) {
            return res.status(409).json({ success: false, error: 'Ya tenemos un registro con ese correo' });
        }

        const id = uuidv4();
        const now = new Date().toISOString();
        conn.prepare(`INSERT INTO pre_registrations (id, event_id, name, email, phone, organization, position, gender, dietary_notes, category_id, status, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
          .run(id, eId, d.name, d.email, d.phone || '', d.organization || '', d.position || '', d.gender || 'O', d.dietary_notes || '', d.category_id || null, now);

        try { triggerWebhooks(WEBHOOK_EVENTS.PRE_REGISTRATION_CREATED, { pending: true, manual: true, event_id: eId, name: d.name, email: d.email }, eId).catch(() => {}); } catch(_) {}
        logAction(req, AUDIT_ACTIONS.EVENT_UPDATED, { eventId: eId, action: 'pre_registration_created', preregId: id });

        const item = conn.prepare("SELECT id, name, email, phone, organization, position, gender, dietary_notes, category_id, status, created_at, reviewed_at, reviewed_by FROM pre_registrations WHERE id = ?").get(id);
        res.status(201).json({ success: true, id, item });
    } catch (err) {
        logger.error('[pre-registrations] Error en alta manual:', err.message);
        res.status(500).json({ success: false, error: 'Error al crear la pre-inscripción' });
    }
});

// ── POST /api/events/:eventId/pre-registrations/:id/approve ──
// Aprobar: crea el INVITADO en la base que corresponda al evento (misma forma que el registro
// público: id nuevo, qr_token con uuid, is_new_registration, status), marca la pre-inscripción
// 'approved' (con quién y cuándo) y responde el invitado con su QR. Aprobar dos veces → 409.
// v12.44.856 (A3): antes "aprobar" solo cambiaba una etiqueta — el invitado NUNCA se creaba.
router.post('/:eventId/pre-registrations/:id/approve', requireEventAccess(), (req, res) => {
    try {
        const eId = resolveEventId(req, res);
        if (!eId) return;
        if (!eventExists(eId)) return res.status(404).json({ success: false, error: 'Evento no encontrado' });

        const pId = castId('pre_registrations', req.params.id);
        if (!pId) return res.status(400).json({ success: false, error: 'ID de pre-inscripción no válido' });

        const conn = getEventDb(eId);
        ensureEventPreRegistrations(conn);

        const pre = findPreregInEvent(conn, eId, pId);
        if (!pre) return res.status(404).json({ success: false, error: 'Pre-inscripción no encontrada' });
        if (String(pre.status || 'pending').toLowerCase() === 'approved') {
            return res.status(409).json({ success: false, error: 'Esta pre-inscripción ya fue aprobada' });
        }

        // Defensivo: si mientras tanto alguien creó un invitado con ese email, no duplicar.
        const dupGuest = conn.prepare('SELECT id FROM guests WHERE event_id = ? AND LOWER(email) = LOWER(?)').get(eId, pre.email);
        if (dupGuest) {
            return res.status(409).json({ success: false, error: 'Ya existe un invitado con ese correo en este evento' });
        }

        const eventRow = db.prepare('SELECT * FROM events WHERE id = ?').get(eId);
        const guestId = getValidId('guests');
        const qrToken = uuidv4();
        const now = new Date().toISOString();

        // Transacción: el guard del UPDATE evita la doble aprobación (dos clics en paralelo →
        // el segundo cambia 0 filas y revierte todo → 409). El INSERT del invitado y el cambio
        // de estado quedan todo-o-nada.
        const approveTx = conn.transaction(function () {
            const upd = conn.prepare("UPDATE pre_registrations SET status = 'approved', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND LOWER(COALESCE(status,'pending')) != 'approved'")
                .run(now, req.userId, pId);
            if (upd.changes !== 1) throw new Error('PREREG_ALREADY_APPROVED');
            conn.prepare(`INSERT INTO guests (id, event_id, name, email, phone, organization, position, gender, dietary_notes, qr_token, category_id, status, is_new_registration, checked_in, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 0, ?)`)
              .run(guestId, eId, pre.name, pre.email, pre.phone || '', pre.organization || '', pre.position || '', pre.gender || 'O', pre.dietary_notes || '', qrToken, pre.category_id || null, now);
        });
        try {
            approveTx();
        } catch (txErr) {
            if (txErr && String(txErr.message).includes('PREREG_ALREADY_APPROVED')) {
                return res.status(409).json({ success: false, error: 'Esta pre-inscripción ya fue aprobada' });
            }
            if (txErr && String(txErr.message).includes('UNIQUE constraint failed')) {
                return res.status(409).json({ success: false, error: 'Ya existe un invitado con ese correo en este evento' });
            }
            throw txErr;
        }

        logApprovalConsent(eventRow, guestId, pre.dietary_notes, req);
        try { triggerWebhooks(WEBHOOK_EVENTS.PRE_REGISTRATION_CONFIRMED, { guestId, preregId: pId, event_id: eId, name: pre.name, email: pre.email }, eId).catch(() => {}); } catch(_) {}
        logAction(req, AUDIT_ACTIONS.EVENT_UPDATED, { eventId: eId, action: 'pre_registration_approved', preregId: pId, guestId });

        res.json({ success: true, guest: { id: guestId, name: pre.name, email: pre.email, qr_token: qrToken } });
    } catch (err) {
        logger.error('[pre-registrations] Error al aprobar:', err.message);
        res.status(500).json({ success: false, error: 'Error al aprobar la pre-inscripción' });
    }
});

// ── POST /api/events/:eventId/pre-registrations/:id/reject ──
// Rechazar: status='rejected' (con quién y cuándo). Una ya revisada (aprobada O rechazada) → 409.
// v12.44.856 (A3): el rechazo real no existía — la ruta vieja cambiaba la etiqueta sin registro
// de revisor ni protección contra re-revisión.
router.post('/:eventId/pre-registrations/:id/reject', requireEventAccess(), (req, res) => {
    try {
        const eId = resolveEventId(req, res);
        if (!eId) return;
        if (!eventExists(eId)) return res.status(404).json({ success: false, error: 'Evento no encontrado' });

        const pId = castId('pre_registrations', req.params.id);
        if (!pId) return res.status(400).json({ success: false, error: 'ID de pre-inscripción no válido' });

        const conn = getEventDb(eId);
        ensureEventPreRegistrations(conn);

        const pre = findPreregInEvent(conn, eId, pId);
        if (!pre) return res.status(404).json({ success: false, error: 'Pre-inscripción no encontrada' });
        const st = String(pre.status || 'pending').toLowerCase();
        if (st === 'approved' || st === 'rejected') {
            return res.status(409).json({ success: false, error: 'Esta pre-inscripción ya fue revisada' });
        }

        const now = new Date().toISOString();
        // Guard: solo pendiente pasa a rechazada (evita la carrera de dos rechazos en paralelo).
        const upd = conn.prepare("UPDATE pre_registrations SET status = 'rejected', reviewed_at = ?, reviewed_by = ? WHERE id = ? AND LOWER(COALESCE(status,'pending')) = 'pending'")
            .run(now, req.userId, pId);
        if (upd.changes !== 1) {
            return res.status(409).json({ success: false, error: 'Esta pre-inscripción ya fue revisada' });
        }

        logAction(req, AUDIT_ACTIONS.EVENT_UPDATED, { eventId: eId, action: 'pre_registration_rejected', preregId: pId });
        res.json({ success: true });
    } catch (err) {
        logger.error('[pre-registrations] Error al rechazar:', err.message);
        res.status(500).json({ success: false, error: 'Error al rechazar la pre-inscripción' });
    }
});

// ── DELETE /api/events/:eventId/pre-registrations/:id ──
// Eliminar: solo si está 'pending' o 'rejected' (una aprobada ya produjo un invitado → 409).
// v12.44.856 (A3): antes no había forma de depurar solicitudes erróneas o spam del formulario.
router.delete('/:eventId/pre-registrations/:id', requireEventAccess(), (req, res) => {
    try {
        const eId = resolveEventId(req, res);
        if (!eId) return;
        if (!eventExists(eId)) return res.status(404).json({ success: false, error: 'Evento no encontrado' });

        const pId = castId('pre_registrations', req.params.id);
        if (!pId) return res.status(400).json({ success: false, error: 'ID de pre-inscripción no válido' });

        const conn = getEventDb(eId);
        ensureEventPreRegistrations(conn);

        const pre = findPreregInEvent(conn, eId, pId);
        if (!pre) return res.status(404).json({ success: false, error: 'Pre-inscripción no encontrada' });
        if (String(pre.status || 'pending').toLowerCase() === 'approved') {
            return res.status(409).json({ success: false, error: 'No se puede eliminar una pre-inscripción aprobada' });
        }

        // Guard: una aprobación en paralelo deja changes=0 → 409 en vez de borrarla.
        const del = conn.prepare("DELETE FROM pre_registrations WHERE id = ? AND LOWER(COALESCE(status,'pending')) != 'approved'").run(pId);
        if (del.changes !== 1) {
            return res.status(409).json({ success: false, error: 'No se puede eliminar una pre-inscripción aprobada' });
        }

        logAction(req, AUDIT_ACTIONS.EVENT_UPDATED, { eventId: eId, action: 'pre_registration_deleted', preregId: pId });
        res.json({ success: true });
    } catch (err) {
        logger.error('[pre-registrations] Error al eliminar:', err.message);
        res.status(500).json({ success: false, error: 'Error al eliminar la pre-inscripción' });
    }
});

module.exports = router;
