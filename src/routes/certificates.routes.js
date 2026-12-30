/**
 * Rutas de Certificados Automáticos (C11-08)
 */
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../../database');
const { authMiddleware } = require('../middleware/auth');
const { getEventDb } = require('../utils/event-db');
// v12.44.863 (auditoría 2026-12-28, A40): fecha del certificado con la zona de la aplicación
const { formatearFecha } = require('../utils/fecha');

const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');

// ─── CRUD Templates ───

router.get('/:eventId/templates', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        const templates = db.prepare("SELECT * FROM certificate_templates WHERE event_id = ? ORDER BY created_at DESC").all(req.params.eventId);
        res.json(templates.map(function(t) {
            if (t.config) { try { t.config = JSON.parse(t.config); } catch(e) { t.config = {}; } }
            return t;
        }));
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

router.post('/:eventId/templates', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const { name, config, title, subtitle } = req.body;
        if (!name || !name.trim()) return res.status(400).json({ error: 'Nombre requerido' });
        const id = uuidv4();
        const now = new Date().toISOString();
        // v12.44.844 (auditoría Encuestas #19): título/subtítulo AHORA se guardan (dentro
        // de config) — antes el backend solo leía name/config y los descartaba
        let cfgFinal = {};
        try { cfgFinal = typeof config === 'object' && config ? config : JSON.parse(config || '{}'); } catch(e) {}
        if (title) cfgFinal.title = String(title).slice(0, 200);
        if (subtitle) cfgFinal.subtitle = String(subtitle).slice(0, 300);
        db.prepare("INSERT INTO certificate_templates (id, event_id, name, config, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
            id, req.params.eventId, name.trim(), JSON.stringify(cfgFinal), now, now
        );
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

router.put('/:eventId/templates/:templateId', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const { name, config, title, subtitle } = req.body;
        // v12.44.844: merge de title/subtitle en config (como en POST)
        let cfgFinal = null;
        if (config || title || subtitle) {
            cfgFinal = {};
            try { cfgFinal = typeof config === 'object' && config ? config : JSON.parse(config || '{}'); } catch(e) {}
            if (title) cfgFinal.title = String(title).slice(0, 200);
            if (subtitle) cfgFinal.subtitle = String(subtitle).slice(0, 300);
        }
        db.prepare("UPDATE certificate_templates SET name = COALESCE(?, name), config = COALESCE(?, config), updated_at = ? WHERE id = ? AND event_id = ?").run(
            name || null, cfgFinal ? JSON.stringify(cfgFinal) : null, new Date().toISOString(), req.params.templateId, req.params.eventId
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

router.delete('/:eventId/templates/:templateId', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        db.prepare("DELETE FROM guest_certificates WHERE template_id = ?").run(req.params.templateId);
        db.prepare("DELETE FROM certificate_templates WHERE id = ? AND event_id = ?").run(req.params.templateId, req.params.eventId);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// ─── Generar certificados para un template ───

router.post('/:eventId/templates/:templateId/generate', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const template = db.prepare("SELECT * FROM certificate_templates WHERE id = ? AND event_id = ?").get(req.params.templateId, req.params.eventId);
        if (!template) return res.status(404).json({ error: 'Plantilla no encontrada' });
        // v12.44.850: cfg no se usaba en esta ruta (la config se lee al descargar el PDF)
        const targetDb = getEventDb(req.params.eventId);
        const guests = targetDb.prepare("SELECT id, name, email, organization, checked_in FROM guests WHERE event_id = ? AND checked_in = 1 ORDER BY name ASC").all(req.params.eventId);
        if (guests.length === 0) return res.status(400).json({ error: 'No hay invitados con check-in' });
        let count = 0;
        const insertCert = db.prepare("INSERT OR IGNORE INTO guest_certificates (id, template_id, event_id, guest_id) VALUES (?, ?, ?, ?)");
        const insertMany = db.transaction(function(guests) {
            guests.forEach(function(g) {
                const certId = uuidv4();
                insertCert.run(certId, req.params.templateId, req.params.eventId, g.id);
                count++;
            });
        });
        insertMany(guests);
        res.json({ success: true, generated: count, total: guests.length });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// ─── Listar certificados generados ───

router.get('/:eventId/templates/:templateId/certificates', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        // // v12.44.850 (auditoría 2026-11-25, D6): los nombres vienen de la BD del evento (los certificados viven en la maestra)
        const certRows = db.prepare(`
            SELECT gc.* FROM guest_certificates gc
            WHERE gc.template_id = ? AND gc.event_id = ?
        `).all(req.params.templateId, req.params.eventId);
        const cMap = require('../utils/event-db').guestMap(req.params.eventId, 'id, name, email');
        const certs = certRows.map(function(gc) {
            const g = cMap.get(gc.guest_id) || {};
            return Object.assign({}, gc, { guest_name: g.name || 'Invitado', guest_email: g.email || null });
        }).sort(function(a, b) { return String(a.guest_name).localeCompare(String(b.guest_name)); });
        res.json(certs);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// ─── Descargar PDF de un certificado ───

router.get('/download/:certId', (req, res) => {
    try {
        // // v12.44.850 (auditoría 2026-11-25, D6): certificado y evento en maestra; los datos del invitado desde la BD de su evento
        const certBase = db.prepare(`
            SELECT gc.*, t.name as template_name, t.config, gc.event_id,
                   e.name as event_name, e.date as event_date
            FROM guest_certificates gc
            JOIN certificate_templates t ON t.id = gc.template_id
            JOIN events e ON e.id = gc.event_id
            WHERE gc.id = ?
        `).get(req.params.certId);
        if (!certBase) return res.status(404).json({ error: 'Certificado no encontrado' });
        const gConn = require('../utils/event-db').getEventDb(certBase.event_id);
        const gRow = gConn.prepare('SELECT name, email, qr_token FROM guests WHERE id = ?').get(certBase.guest_id);
        const cert = Object.assign({}, certBase, { guest_name: gRow ? gRow.name : 'Invitado', guest_email: gRow ? gRow.email : null, qr_token: gRow ? gRow.qr_token : null });

        // Actualizar contador de descargas
        db.prepare("UPDATE guest_certificates SET download_count = download_count + 1 WHERE id = ?").run(req.params.certId);

        let cfg = {};
        try { cfg = JSON.parse(cert.config); } catch(e) {}
        const themeColor = cfg.primaryColor || '#7c3aed';

        const { jsPDF } = require('jspdf');
        const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

        // Fondo
        doc.setFillColor(15, 23, 42);
        doc.rect(0, 0, 297, 210, 'F');

        // Borde decorativo
        doc.setDrawColor(themeColor);
        doc.setLineWidth(2);
        doc.rect(10, 10, 277, 190);
        doc.setLineWidth(0.5);
        doc.rect(12, 12, 273, 186);

        // Título — v12.44.844: usa el título/subtítulo de la plantilla si existen
        doc.setFontSize(36);
        doc.setTextColor(255, 255, 255);
        doc.text(cfg.title || 'CERTIFICADO', 148.5, 50, { align: 'center' });
        if (cfg.subtitle) {
            doc.setFontSize(12);
            doc.setTextColor(200, 200, 200);
            doc.text(String(cfg.subtitle), 148.5, 64, { align: 'center' });
        }

        // Línea decorativa
        doc.setDrawColor(themeColor);
        doc.setLineWidth(0.5);
        doc.line(70, 58, 227, 58);

        // Otorgado a
        doc.setFontSize(14);
        doc.setTextColor(180, 180, 180);
        doc.text('Otorgado a', 148.5, 75, { align: 'center' });

        // Nombre del invitado
        doc.setFontSize(32);
        doc.setTextColor(255, 255, 255);
        doc.text(cert.guest_name || '', 148.5, 98, { align: 'center' });

        // Evento
        doc.setFontSize(16);
        doc.setTextColor(200, 200, 200);
        doc.text('Por su asistencia a ' + (cert.event_name || ''), 148.5, 120, { align: 'center' });

        // Fecha
        doc.setFontSize(12);
        doc.setTextColor(150, 150, 150);
        // BLOQUE RETIRADO (v12.44.863, A40): new Date(cert.event_date).toLocaleDateString(...) pintaba
        // con la zona del proceso (UTC en producción): el certificado mostraba el día cambiado. Ahora
        // usa la zona de la aplicación (APP_TIMEZONE).
        // const dateStr = cert.event_date ? new Date(cert.event_date).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
        const dateStr = cert.event_date ? formatearFecha(cert.event_date, { day: 'numeric', month: 'long', year: 'numeric' }) : '';
        doc.text(dateStr, 148.5, 135, { align: 'center' });

        // QR de verificación
        if (cert.qr_token) {
            try {
                const QRCode = require('qrcode');
                const verifyUrl = (req.headers['x-forwarded-proto'] || 'http') + '://' + req.get('host') + '/api/certificates/verify/' + req.params.certId;
                QRCode.toDataURL(verifyUrl, { width: 120, margin: 1, color: { dark: themeColor, light: '#0f172a' } }).then(function(qrDataUrl) {
                    doc.addImage(qrDataUrl, 'PNG', 148.5 - 18, 145, 36, 36);
                    doc.setFontSize(7);
                    doc.setTextColor(120, 120, 120);
                    doc.text('Escanea para verificar', 148.5, 188, { align: 'center' });
                    sendPdf(doc, res, cert);
                }).catch(function() { sendPdf(doc, res, cert); });
            } catch(e) { sendPdf(doc, res, cert); }
        } else {
            sendPdf(doc, res, cert);
        }
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

function sendPdf(doc, res, cert) {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename=Certificado_' + (cert.guest_name || '').replace(/\s+/g, '_') + '.pdf');
    res.send(Buffer.from(doc.output('arraybuffer')));
}

// ─── Verificar certificado (público) ───

router.get('/verify/:certId', (req, res) => {
    try {
        // // v12.44.850 (auditoría 2026-11-25, D6): nombre del invitado desde la BD de su evento
        const certBase = db.prepare(`
            SELECT gc.id, gc.generated_at, gc.guest_id, gc.event_id, e.name as event_name
            FROM guest_certificates gc
            JOIN events e ON e.id = gc.event_id
            WHERE gc.id = ?
        `).get(req.params.certId);
        if (!certBase) return res.status(404).json({ valid: false, error: 'Certificado no encontrado' });
        const gRow = require('../utils/event-db').getEventDb(certBase.event_id).prepare('SELECT name FROM guests WHERE id = ?').get(certBase.guest_id);
        const cert = Object.assign({}, certBase, { guest_name: gRow ? gRow.name : 'Invitado' });
        res.json({ valid: true, guest: cert.guest_name, event: cert.event_name, generatedAt: cert.generated_at });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// ─── Certificados de un guest (portal) ───

router.get('/guest/:guestId', (req, res) => {
    try {
        const certs = db.prepare(`
            SELECT gc.id, t.name as template_name, e.name as event_name, gc.generated_at
            FROM guest_certificates gc
            JOIN certificate_templates t ON t.id = gc.template_id
            JOIN events e ON e.id = gc.event_id
            WHERE gc.guest_id = ?
            ORDER BY gc.generated_at DESC
        `).all(req.params.guestId);
        res.json(certs);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

module.exports = router;
