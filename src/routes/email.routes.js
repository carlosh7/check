/**
 * Módulo de Mailing - Rutas API
 * Gestiona cuentas SMTP/IMAP, plantillas, campañas y envío de emails
 */

const express = require('express');
const { z } = require('zod');
const logger = require("../utils/logger");
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const nodemailer = require('nodemailer');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { db } = require('../../database');
const { decryptPassword, encryptPassword } = require('../security/encryption');
const { authMiddleware } = require('../middleware/auth');
const { limiters } = require('../middleware/rate-limiter');
// v12.44.846 (auditoría 2026-11-25, S11): aislamiento multi-tenant del correo
const { hasEventAccess } = require('../utils/helpers');
// v12.44.854 (auditoría 2026-12-28, F1): los INVITADOS de un evento con BD propia viven SOLO en la BD
// del evento; las campañas consultaban la maestra (getEmailDb) y no encontraban a nadie.
const { getEventDb } = require('../utils/event-db');
// v12.44.854 (auditoría 2026-12-28, F7/M8): neutraliza fórmulas al exportar CSV
const { csvCell } = require('../utils/csv-safe');
const net = require('net');
const dns = require('dns');
// v12.44.863 (A40): el día del límite diario de envío en la zona de la aplicación (antes: día UTC)
const { diaDe } = require('../utils/fecha');

const createAccountSchema = z.object({
    event_id: z.string().optional().nullable(),
    name: z.string().min(1, 'Nombre requerido').max(200),
    smtp_host: z.string().max(200).optional(),
    smtp_port: z.number().int().min(1).max(65535).optional(),
    smtp_user: z.string().max(200).optional(),
    smtp_password: z.string().max(500).optional(),
    smtp_ssl: z.boolean().optional(),
    imap_host: z.string().max(200).optional(),
    imap_port: z.number().int().min(1).max(65535).optional(),
    imap_user: z.string().max(200).optional(),
    imap_password: z.string().max(500).optional(),
    imap_ssl: z.boolean().optional(),
    imap_folder: z.string().max(100).optional(),
    sender_name: z.string().max(200).optional(),
    sender_email: z.string().email('Email inválido').optional().or(z.literal('')),
    is_default: z.boolean().optional(),
    is_active: z.boolean().optional(),
    daily_limit: z.number().int().min(1).max(50000).optional()
});

const createCampaignSchema = z.object({
    event_id: z.string().optional().nullable(),
    account_id: z.string().min(1, 'account_id requerido'),
    name: z.string().min(1, 'Nombre requerido').max(200),
    subject: z.string().max(500).optional(),
    body_html: z.string().max(100000).optional(),
    recipient_type: z.enum(['all', 'confirmed', 'pending', 'group']).optional(),
    recipient_group_id: z.string().max(100).optional().nullable(),
    scheduled_at: z.string().optional().nullable()
});

// v12.44.854 (auditoría 2026-12-28, F8a): el envío individual validaba a mano (y respondía el
// error crudo del SMTP en el 500). Esquema con topes: to (email o lista), asunto ≤ 300,
// html ≤ 500000 y máximo 10 adjuntos {filename, content}.
const sendEmailSchema = z.object({
    account_id: z.string().min(1, 'account_id requerido'),
    to: z.union([
        z.string().email('Email inválido'),
        z.array(z.string().email('Email inválido')).min(1, 'Lista de destinatarios vacía').max(50, 'Máximo 50 destinatarios')
    ]),
    subject: z.string().min(1, 'Asunto requerido').max(300, 'Asunto demasiado largo (máx 300)'),
    body_html: z.string().max(500000, 'HTML demasiado largo (máx 500000)').optional(),
    body_text: z.string().max(500000).optional(),
    variables: z.record(z.string(), z.string()).optional(),
    attachments: z.array(z.object({
        filename: z.string().min(1, 'filename requerido').max(255),
        content: z.string().min(1, 'content requerido')
    })).max(10, 'Máximo 10 adjuntos').optional()
});

// ============================================================
// HELPERS
// ============================================================

function getEmailDb() {
    return db;
}

/**
 * Reemplaza variables en plantillas
 * {{guest_name}} -> "Juan Pérez"
 * {{event_name}} -> "Conferencia Anual"
 */
function replaceTemplateVariables(template, data) {
    if (!template) return '';
    let result = template;
    for (const [key, value] of Object.entries(data)) {
        result = result.replace(new RegExp(`{{${key}}}`, 'g'), value || '');
    }
    return result;
}

// v12.44.854 (auditoría 2026-12-28, F3): inyección HTML en correos — el nombre/organización del
// invitado (dato de tercero) se sustituía tal cual dentro del HTML del correo, así que un
// invitado "<b>Steve</b>" inyectaba marcado (o un <img> rastreador) en el envío masivo.
// Se crea la versión SEGURA al lado de la original (no se toca la original): escapa los valores
// con entidades HTML EXCEPTO las variables que son HTML por diseño.
// EXCEPCIONES (HTML por diseño): {{qr_code}} va en enlaces/código y su valor lo genera el
// sistema (token), nunca el invitado; {{boton_confirmar}}/{{boton_encuesta}} y toda variable
// terminada en _html/_link/_url/_btn/_button/_qr traen marcado o una URL intencionalmente.
const TEMPLATE_HTML_VARS = new Set([
    'qr_code',
    'boton_confirmar', 'botón_confirmar',
    'boton_encuesta', 'botón_encuesta'
]);
const TEMPLATE_HTML_SUFFIXES = ['_html', '_link', '_url', '_btn', '_button', '_qr'];

function escapeHtmlValue(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function isTemplateHtmlByDesign(key) {
    const k = String(key);
    if (TEMPLATE_HTML_VARS.has(k)) return true;
    return TEMPLATE_HTML_SUFFIXES.some(suf => k.endsWith(suf));
}

function replaceTemplateVariablesSafe(template, data) {
    if (!template) return '';
    let result = template;
    for (const [key, value] of Object.entries(data || {})) {
        const replacement = isTemplateHtmlByDesign(key) ? (value || '') : escapeHtmlValue(value);
        result = result.replace(new RegExp(`{{${key}}}`, 'g'), replacement);
    }
    return result;
}

/**
 * Obtiene los headers SMTP de una cuenta
 * Compatible con esquema legacy (smtp_pass) y nuevo (smtp_password)
 */
function getSmtpConfig(account) {
    return {
        host: account.smtp_host,
        port: account.smtp_port || 587,
        secure: account.smtp_ssl === 1,
        auth: {
            user: account.smtp_user,
            pass: decryptPassword(account.smtp_password || account.smtp_pass)
        }
    };
}

/**
 * Obtiene la configuración IMAP de una cuenta
 * Compatible con esquema legacy (imap_pass) y nuevo (imap_password)
 */
function getImapConfig(account) {
    return {
        user: account.imap_user,
        password: decryptPassword(account.imap_password || account.imap_pass),
        host: account.imap_host,
        port: account.imap_port || 993,
        tls: account.imap_ssl === 1,
        tlsOptions: { rejectUnauthorized: false }
    };
}

// ============================================================
// CUENTAS DE EMAIL (SMTP/IMAP)
// ============================================================
router.use(authMiddleware(['ADMIN', 'PRODUCTOR']));

// v12.44.846 (auditoría 2026-11-25, S11): aislamiento multi-tenant del correo. Antes cualquier PRODUCTOR leía el webmail o
// enviaba correo con cuentas, plantillas y campañas de otros clientes. Regla única: un PRODUCTOR solo
// toca filas ligadas a eventos a los que tiene acceso; las globales (event_id NULL) son del ADMIN.
function canUseEventRow(req, eventId) {
    if (req.userRole === 'ADMIN') return true;
    return !!eventId && hasEventAccess(req.userId, eventId, req.userRole);
}

function assertMailAccount(req, res, accountId) {
    if (!accountId) return true; // el propio handler responde si falta la cuenta
    const acc = getEmailDb().prepare('SELECT event_id FROM email_accounts WHERE id = ?').get(accountId);
    if (!acc) return true;                       // el propio handler responde "no disponible"
    if (!canUseEventRow(req, acc.event_id)) {    // existe, pero no es del solicitante
        res.status(403).json({ error: 'No tienes acceso a esta cuenta' });
        return false;
    }
    return true;
}

// Rutas con :id de cuenta/plantilla/campaña: se comprueba antes de entrar al handler
const EMAIL_ENTITY_TABLES = { '/accounts': 'email_accounts', '/templates': 'email_templates', '/campaigns': 'email_campaigns' };
router.param('id', (req, res, next, id) => {
    const prefix = Object.keys(EMAIL_ENTITY_TABLES).find(function(p) { return req.path.indexOf(p) === 0; });
    if (!prefix) return next();
    const row = getEmailDb().prepare('SELECT event_id FROM ' + EMAIL_ENTITY_TABLES[prefix] + ' WHERE id = ?').get(id);
    if (!row) return res.status(404).json({ error: 'No encontrado' });
    if (!canUseEventRow(req, row.event_id)) return res.status(403).json({ error: 'No tienes acceso a este evento' });
    next();
});

// v12.44.846 (auditoría 2026-11-25, S7): el test de conexión con host/puerto libres servía para tantear puertos de la red interna.
// Solo hosts públicos (o los allowlistados) y puertos estándar de correo.
// MAIL_TEST_ALLOWED_HOSTS: hosts/IPs internas permitidas, separadas por coma (vacío = ninguna).
const MAIL_TEST_ALLOWED = (process.env.MAIL_TEST_ALLOWED_HOSTS || '').split(',').map(function(x) { return x.trim(); }).filter(Boolean);
const MAIL_TEST_PORTS = { smtp: [25, 465, 587, 2525], imap: [143, 993, 110, 995] };

function ipIsPrivateOrReserved(ip) {
    if (net.isIPv4(ip)) {
        const o = ip.split('.').map(Number);
        return o[0] === 0 || o[0] === 10 || o[0] === 127 || (o[0] === 169 && o[1] === 254) ||
            (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168) || o[0] >= 224;
    }
    const v6 = String(ip).toLowerCase();
    return v6 === '::' || v6 === '::1' || v6.startsWith('fe80:') || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('::ffff:');
}

async function assertSafeMailHost(host, port, proto) {
    if (typeof host !== 'string' || host.length > 253 || !/^([a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?)$/.test(host)) throw new Error('Host de correo inválido');
    if (!MAIL_TEST_PORTS[proto].includes(port)) throw new Error('Puerto no permitido para la prueba de conexión');
    const addrs = net.isIP(host) ? [{ address: host }] : await dns.promises.lookup(host, { all: true });
    if (!addrs.length) throw new Error('El host no resuelve');
    for (const a of addrs) {
        if (!ipIsPrivateOrReserved(a.address)) continue;
        if (!MAIL_TEST_ALLOWED.includes(a.address) && !MAIL_TEST_ALLOWED.includes(host.toLowerCase())) {
            throw new Error('No se permiten pruebas contra direcciones de red interna');
        }
    }
}


// GET /api/email/accounts - Listar cuentas
router.get('/accounts', (req, res) => {
    try {
        const { event_id } = req.query;
        let query = 'SELECT * FROM email_accounts WHERE 1=1';
        const params = [];
        
        if (event_id) {
            query += ' AND (event_id = ? OR event_id IS NULL)';
            params.push(event_id);
        }
        
        query += ' ORDER BY is_default DESC, name ASC';
        const accounts = getEmailDb().prepare(query).all(...params).filter(function(acc) { return canUseEventRow(req, acc.event_id); });
        
        // Ocultar contraseñas
        const safeAccounts = accounts.map(acc => ({
            ...acc,
            smtp_password: acc.smtp_password ? '***' : '',
            imap_password: acc.imap_password ? '***' : ''
        }));
        
        res.json(safeAccounts);
    } catch (error) {
        logger.error('Error listing accounts:', error);
        res.status(500).json({ error: 'Error al listar cuentas' });
    }
});

// GET /api/email/accounts/:id - Obtener cuenta
router.get('/accounts/:id', (req, res) => {
    try {
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ?').get(req.params.id);
        if (!account) {
            return res.status(404).json({ error: 'Cuenta no encontrada' });
        }
        
        // Ocultar contraseña
        account.smtp_password = account.smtp_password ? '***' : '';
        account.imap_password = account.imap_password ? '***' : '';
        
        res.json(account);
    } catch (error) {
        logger.error('Error getting account:', error);
        res.status(500).json({ error: 'Error al obtener cuenta' });
    }
});

// POST /api/email/accounts - Crear cuenta
router.post('/accounts', async (req, res) => {
    try {
        const parseResult = createAccountSchema.safeParse(req.body);
        // v12.44.846 (auditoría 2026-11-25, S11): la cuenta solo se puede ligar a un evento del solicitante
        if (!canUseEventRow(req, (req.body || {}).event_id)) return res.status(403).json({ error: 'No tienes acceso a este evento' });
        // v12.44.846 (auditoría 2026-11-25, S7): quien no es ADMIN no guarda cuentas hacia redes internas
        if (req.userRole !== 'ADMIN') {
            try {
                if (parseResult.data.smtp_host) await assertSafeMailHost(parseResult.data.smtp_host, parseInt(parseResult.data.smtp_port, 10) || 587, 'smtp');
                if (parseResult.data.imap_host) await assertSafeMailHost(parseResult.data.imap_host, parseInt(parseResult.data.imap_port, 10) || 993, 'imap');
            } catch (e) { return res.status(400).json({ error: e.message }); }
        }
        if (!parseResult.success) {
            return res.status(400).json({ errors: parseResult.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) });
        }

        const {
            event_id = null,
            name,
            smtp_host,
            smtp_port = 587,
            smtp_user,
            smtp_password,
            smtp_ssl = false,
            imap_host,
            imap_port = 993,
            imap_user,
            imap_password,
            imap_ssl = true,
            imap_folder = 'INBOX',
            sender_name,
            sender_email,
            is_default = false,
            is_active = true,
            daily_limit = 500
        } = parseResult.data;
        
        const id = uuidv4();
        const now = new Date().toISOString();
        
        // Si es cuenta por defecto, desmarcar las demás
        if (is_default) {
            getEmailDb().prepare('UPDATE email_accounts SET is_default = 0 WHERE event_id IS ?').run(event_id || null);
        }
        
        getEmailDb().prepare(`
            INSERT INTO email_accounts (
                id, event_id, name, smtp_host, smtp_port, smtp_user, smtp_password, smtp_ssl,
                imap_host, imap_port, imap_user, imap_password, imap_ssl, imap_folder,
                sender_name, sender_email, is_default, is_active, daily_limit, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            id, event_id, name, smtp_host || '', smtp_port, smtp_user || '', encryptPassword(smtp_password) || '', smtp_ssl ? 1 : 0,
            imap_host || '', imap_port, imap_user || '', encryptPassword(imap_password) || '', imap_ssl ? 1 : 0, imap_folder || 'INBOX',
            sender_name || '', sender_email || '', is_default ? 1 : 0, is_active ? 1 : 0, daily_limit, now, now
        );
        
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ?').get(id);
        account.smtp_password = '***';
        account.imap_password = '***';
        
        res.status(201).json(account);
    } catch (error) {
        logger.error('Error creating account:', error);
        res.status(500).json({ error: 'Error al crear cuenta' });
    }
});

// PUT /api/email/accounts/:id - Actualizar cuenta
router.put('/accounts/:id', (req, res) => {
    try {
        const existing = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ?').get(req.params.id);
        if (!existing) {
            return res.status(404).json({ error: 'Cuenta no encontrada' });
        }
        
        const {
            name,
            smtp_host,
            smtp_port,
            smtp_user,
            smtp_password,
            smtp_ssl,
            imap_host,
            imap_port,
            imap_user,
            imap_password,
            imap_ssl,
            imap_folder,
            sender_name,
            sender_email,
            is_default,
            is_active,
            daily_limit
        } = req.body;
        
        // Si es cuenta por defecto, desmarcar las demás
        if (is_default) {
            getEmailDb().prepare('UPDATE email_accounts SET is_default = 0 WHERE event_id IS ? AND id != ?')
                .run(existing.event_id || null, req.params.id);
        }
        
        const now = new Date().toISOString();

        // v12.44.854 (auditoría 2026-12-28, F6): actualización parcial rota — con un body parcial los
        // `undefined` se pasaban a better-sqlite3 (error → 500) y `smtp_ssl ? 1 : 0` reiniciaba a 0 un
        // booleano que no vino en el cuerpo. Lo no enviado → null (COALESCE conserva el valor) y los
        // booleanos SOLO se tocan si llegan.
        const val = (v) => (v === undefined ? null : v);
        const bool01 = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : null);

        getEmailDb().prepare(`
            UPDATE email_accounts SET
                name = COALESCE(?, name),
                smtp_host = COALESCE(?, smtp_host),
                smtp_port = COALESCE(?, smtp_port),
                smtp_user = COALESCE(?, smtp_user),
                smtp_password = CASE WHEN ? IS NULL OR ? = '***' THEN smtp_password ELSE ? END,
                smtp_ssl = COALESCE(?, smtp_ssl),
                imap_host = COALESCE(?, imap_host),
                imap_port = COALESCE(?, imap_port),
                imap_user = COALESCE(?, imap_user),
                imap_password = CASE WHEN ? IS NULL OR ? = '***' THEN imap_password ELSE ? END,
                imap_ssl = COALESCE(?, imap_ssl),
                imap_folder = COALESCE(?, imap_folder),
                sender_name = COALESCE(?, sender_name),
                sender_email = COALESCE(?, sender_email),
                is_default = COALESCE(?, is_default),
                is_active = COALESCE(?, is_active),
                daily_limit = COALESCE(?, daily_limit),
                updated_at = ?
            WHERE id = ?
        `).run(
            val(name), val(smtp_host), val(smtp_port), val(smtp_user),
            val(smtp_password), val(smtp_password), smtp_password !== undefined && smtp_password !== '***' ? encryptPassword(smtp_password) : null,
            bool01(smtp_ssl),
            val(imap_host), val(imap_port), val(imap_user),
            val(imap_password), val(imap_password), imap_password !== undefined && imap_password !== '***' ? encryptPassword(imap_password) : null,
            bool01(imap_ssl),
            val(imap_folder), val(sender_name), val(sender_email),
            bool01(is_default),
            bool01(is_active),
            val(daily_limit),
            now,
            req.params.id
        );
        
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ?').get(req.params.id);
        account.smtp_password = '***';
        account.imap_password = '***';
        
        res.json(account);
    } catch (error) {
        logger.error('Error updating account:', error);
        res.status(500).json({ error: 'Error al actualizar cuenta' });
    }
});

// DELETE /api/email/accounts/:id - Eliminar cuenta
router.delete('/accounts/:id', (req, res) => {
    try {
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ?').get(req.params.id);
        if (!account) {
            return res.status(404).json({ error: 'Cuenta no encontrada' });
        }
        
        getEmailDb().prepare('DELETE FROM email_accounts WHERE id = ?').run(req.params.id);
        res.json({ success: true });
    } catch (error) {
        logger.error('Error deleting account:', error);
        res.status(500).json({ error: 'Error al eliminar cuenta' });
    }
});

// POST /api/email/test-smtp - Probar SMTP con config SIN guardar (F1 2026-08)
// Compatibilidad: el panel llama a /email/test-smtp con la config del formulario.
router.post('/test-smtp', async (req, res) => {
    try {
        const b = req.body || {};
        if (!b.smtp_host || !b.smtp_user || !b.smtp_password) {
            return res.json({ success: false, error: 'Configuración SMTP incompleta' });
        }
        // v12.44.846 (auditoría 2026-11-25, S7): hosts públicos (o allowlist) y puertos estándar de correo
        try { await assertSafeMailHost(b.smtp_host, parseInt(b.smtp_port, 10) || 587, 'smtp'); } catch (e) { return res.json({ success: false, error: e.message }); }
        const transporter = nodemailer.createTransport({
            host: b.smtp_host,
            port: parseInt(b.smtp_port, 10) || 587,
            secure: !!b.smtp_ssl,
            auth: { user: b.smtp_user, pass: b.smtp_password },
            connectionTimeout: 10000,
            greetingTimeout: 10000
        });
        await transporter.verify();
        try { transporter.close(); } catch (_) {}
        res.json({ success: true, message: 'Conexión SMTP exitosa' });
    } catch (error) {
        logger.error('SMTP raw test error:', error.message);
        res.json({ success: false, error: error.message });
    }
});

// POST /api/email/test-imap - Probar IMAP con config SIN guardar (F1 2026-08)
router.post('/test-imap', async (req, res) => {
    try {
        const b = req.body || {};
        if (!b.imap_host || !b.imap_user || !b.imap_password) {
            return res.json({ success: false, error: 'Configuración IMAP incompleta' });
        }
        // v12.44.846 (auditoría 2026-11-25, S7): hosts públicos (o allowlist) y puertos estándar de correo
        try { await assertSafeMailHost(b.imap_host, parseInt(b.imap_port, 10) || 993, 'imap'); } catch (e) { return res.json({ success: false, error: e.message }); }
        const client = new ImapFlow({
            host: b.imap_host,
            port: parseInt(b.imap_port, 10) || 993,
            secure: !!b.imap_ssl,
            auth: { user: b.imap_user, pass: b.imap_password },
            logger: false,
            connectionTimeout: 10000,
            greetingTimeout: 10000
        });
        try {
            await client.connect();
            await client.logout();
            res.json({ success: true, message: 'Conexión IMAP exitosa' });
        } catch (err) {
            res.json({ success: false, error: err.message });
        }
    } catch (error) {
        logger.error('IMAP raw test error:', error.message);
        res.json({ success: false, error: error.message });
    }
});

// POST /api/email/accounts/:id/test-smtp - Probar conexión SMTP
router.post('/accounts/:id/test-smtp', async (req, res) => {
    try {
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ?').get(req.params.id);
        if (!account) {
            return res.status(404).json({ error: 'Cuenta no encontrada' });
        }
        
        if (!account.smtp_host || !account.smtp_user || !account.smtp_password) {
            return res.json({ success: false, error: 'Configuración SMTP incompleta' });
        }
        
        const transporter = nodemailer.createTransport(getSmtpConfig(account));
        
        // Intentar verificar conexión
        await transporter.verify();
        
        res.json({ success: true, message: 'Conexión SMTP exitosa' });
    } catch (error) {
        logger.error('SMTP test error:', error);
        res.json({ success: false, error: error.message });
    }
});

// POST /api/email/accounts/:id/test-imap - Probar conexión IMAP
router.post('/accounts/:id/test-imap', async (req, res) => {
    try {
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ?').get(req.params.id);
        if (!account) {
            return res.status(404).json({ error: 'Cuenta no encontrada' });
        }
        
        if (!account.imap_host || !account.imap_user || !account.imap_password) {
            return res.json({ success: false, error: 'Configuración IMAP incompleta' });
        }
        
        const cfg = getImapConfig(account);
        const client = new ImapFlow({
            host: cfg.host, port: cfg.port, secure: cfg.tls,
            auth: { user: cfg.user, pass: cfg.password },
            logger: false
        });
        
        try {
            await client.connect();
            await client.logout();
            res.json({ success: true, message: 'Conexión IMAP exitosa' });
        } catch (err) {
            res.json({ success: false, error: err.message });
        }
    } catch (error) {
        logger.error('IMAP test error:', error);
        res.json({ success: false, error: error.message });
    }
});

// ============================================================
// PLANTILLAS DE EMAIL
// ============================================================

// GET /api/email/templates - Listar plantillas
router.get('/templates', (req, res) => {
    try {
        const { event_id, category } = req.query;
        let query = 'SELECT * FROM email_templates WHERE 1=1';
        const params = [];
        
        if (event_id) {
            query += ' AND (event_id = ? OR event_id IS NULL)';
            params.push(event_id);
        }
        
        if (category) {
            query += ' AND category = ?';
            params.push(category);
        }
        
        query += ' ORDER BY is_system DESC, name ASC';
        // v12.44.854 (auditoría 2026-12-28, F2): igual que GET /accounts — un PRODUCTOR solo ve las
        // plantillas ligadas a eventos con acceso; las globales (event_id NULL) son del ADMIN.
        const templates = getEmailDb().prepare(query).all(...params).filter(function(t) { return canUseEventRow(req, t.event_id); });

        res.json(templates);
    } catch (error) {
        logger.error('Error listing templates:', error);
        res.status(500).json({ error: 'Error al listar plantillas' });
    }
});

// GET /api/email/templates/:id - Obtener plantilla
router.get('/templates/:id', (req, res) => {
    try {
        const template = getEmailDb().prepare('SELECT * FROM email_templates WHERE id = ?').get(req.params.id);
        if (!template) {
            return res.status(404).json({ error: 'Plantilla no encontrada' });
        }
        res.json(template);
    } catch (error) {
        logger.error('Error getting template:', error);
        res.status(500).json({ error: 'Error al obtener plantilla' });
    }
});

// POST /api/email/templates - Crear plantilla
router.post('/templates', (req, res) => {
    try {
        // v12.44.846 (auditoría 2026-11-25, S11): la plantilla solo se puede ligar a un evento del solicitante
        if (!canUseEventRow(req, (req.body || {}).event_id)) return res.status(403).json({ error: 'No tienes acceso a este evento' });
        const {
            event_id = null,
            name,
            subject,
            body_html,
            body_text,
            category = 'general',
            is_system = false
        } = req.body;
        
        if (!name) {
            return res.status(400).json({ error: 'El nombre es requerido' });
        }
        
        const id = uuidv4();
        const now = new Date().toISOString();
        
        getEmailDb().prepare(`
            INSERT INTO email_templates (id, event_id, name, subject, body_html, body_text, category, is_system, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, event_id, name, subject, body_html, body_text, category, is_system ? 1 : 0, now, now);
        
        const template = getEmailDb().prepare('SELECT * FROM email_templates WHERE id = ?').get(id);
        res.status(201).json(template);
    } catch (error) {
        logger.error('Error creating template:', error);
        res.status(500).json({ error: 'Error al crear plantilla' });
    }
});

// PUT /api/email/templates/:id - Actualizar plantilla
router.put('/templates/:id', (req, res) => {
    try {
        const existing = getEmailDb().prepare('SELECT * FROM email_templates WHERE id = ?').get(req.params.id);
        if (!existing) {
            return res.status(404).json({ error: 'Plantilla no encontrada' });
        }
        
        if (existing.is_system) {
            return res.status(403).json({ error: 'No se puede modificar una plantilla del sistema' });
        }
        
        const { name, subject, body_html, body_text, category } = req.body;
        const now = new Date().toISOString();
        
        getEmailDb().prepare(`
            UPDATE email_templates SET
                name = COALESCE(?, name),
                subject = COALESCE(?, subject),
                body_html = COALESCE(?, body_html),
                body_text = COALESCE(?, body_text),
                category = COALESCE(?, category),
                updated_at = ?
            WHERE id = ?
        `).run(name, subject, body_html, body_text, category, now, req.params.id);
        
        const template = getEmailDb().prepare('SELECT * FROM email_templates WHERE id = ?').get(req.params.id);
        res.json(template);
    } catch (error) {
        logger.error('Error updating template:', error);
        res.status(500).json({ error: 'Error al actualizar plantilla' });
    }
});

// DELETE /api/email/templates/:id - Eliminar plantilla
router.delete('/templates/:id', (req, res) => {
    try {
        const template = getEmailDb().prepare('SELECT * FROM email_templates WHERE id = ?').get(req.params.id);
        if (!template) {
            return res.status(404).json({ error: 'Plantilla no encontrada' });
        }
        
        if (template.is_system) {
            return res.status(403).json({ error: 'No se puede eliminar una plantilla del sistema' });
        }
        
        getEmailDb().prepare('DELETE FROM email_templates WHERE id = ?').run(req.params.id);
        res.json({ success: true });
    } catch (error) {
        logger.error('Error deleting template:', error);
        res.status(500).json({ error: 'Error al eliminar plantilla' });
    }
});

// POST /api/email/templates/seed - Crear plantillas base del sistema
router.post('/templates/seed', (req, res) => {
    try {
        const event_id = req.body.event_id || null;
        // v12.44.854 (auditoría 2026-12-28, F2): el seed creaba plantillas ligadas a CUALQUIER evento
        // sin comprobar dueño; se exige acceso al event_id del cuerpo (globales, solo ADMIN).
        if (!canUseEventRow(req, event_id)) return res.status(403).json({ error: 'No tienes acceso a este evento' });
        const now = new Date().toISOString();
        
        // Verificar si ya existen plantillas del sistema
        const existingSystem = getEmailDb().prepare(
            'SELECT COUNT(*) as count FROM email_templates WHERE is_system = 1'
        ).get();
        
        if (existingSystem.count > 0) {
            return res.json({ success: false, message: 'Las plantillas ya fueron creadas' });
        }
        
        const baseTemplates = [
            {
                id: uuidv4(),
                name: 'Invitación',
                subject: 'Estás invitado a {{event_name}}',
                category: 'invitacion',
                is_system: true,
                body_html: `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{{event_name}}</title>
</head>
<body style="margin: 0; padding: 0; font-family: 'DM Sans', Arial, sans-serif; background-color: #f5f5f5;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5;">
        <tr>
            <td align="center">
                <table width="600" cellpadding="0" cellspacing="0" style="max-width: 600px; background-color: #ffffff; margin: 20px auto; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
                    <tr>
                        <td style="background: linear-gradient(135deg, #8b5cf6 0%, #7c4dff 100%); padding: 30px; text-align: center;">
                            <h1 style="color: #ffffff; margin: 0; font-size: 24px;">{{company_name}}</h1>
                        </td>
                    </tr>
                    <tr>
                        <td style="padding: 40px 30px; color: #333333;">
                            <h2 style="color: #8b5cf6; margin-top: 0;">¡Hola {{guest_first_name}}!</h2>
                            <p style="font-size: 16px; line-height: 1.6;">Te encantará este evento.</p>
                            <div style="background-color: #f8f9fa; padding: 20px; border-radius: 8px; margin: 20px 0;">
                                <h3 style="margin: 0 0 10px; color: #333;">{{event_name}}</h3>
                                <p style="margin: 5px 0; font-size: 14px;">📅 {{event_date}}</p>
                                <p style="margin: 5px 0; font-size: 14px;">🕐 {{event_time}}</p>
                                <p style="margin: 5px 0; font-size: 14px;">📍 {{event_location}}</p>
                            </div>
                            <p style="font-size: 14px; line-height: 1.6;">{{event_description}}</p>
                            <div style="text-align: center; margin: 30px 0;">
                                <a href="{{boton_confirmar}}" style="background-color: #8b5cf6; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Confirmar Asistencia</a>
                            </div>
                            <p style="font-size: 14px; color: #666;">Si no puedes asistir, por favor háznoslo saber.</p>
                        </td>
                    </tr>
                    <tr>
                        <td style="background-color: #f8f9fa; padding: 25px; text-align: center; border-top: 1px solid #e0e0e0;">
                            <p style="margin: 0 0 10px; color: #666666; font-size: 13px;">{{company_name}} - {{company_address}}</p>
                            <p style="margin: 0; color: #999999; font-size: 12px;">© {{current_year}} Todos los derechos reservados</p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    </table>
</body>
</html>`
            },
            {
                id: uuidv4(),
                name: 'Recordatorio 7 días',
                subject: 'Recordatorio: {{event_name}} es en 7 días',
                category: 'recordatorio',
                is_system: true,
                body_html: `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Recordatorio</title>
</head>
<body style="margin: 0; padding: 0; font-family: 'DM Sans', Arial, sans-serif; background-color: #f5f5f5;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5;">
        <tr>
            <td align="center">
                <table width="600" cellpadding="0" cellspacing="0" style="max-width: 600px; background-color: #ffffff; margin: 20px auto; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
                    <tr>
                        <td style="background: linear-gradient(135deg, #8b5cf6 0%, #7c4dff 100%); padding: 30px; text-align: center;">
                            <h1 style="color: #ffffff; margin: 0; font-size: 24px;">{{company_name}}</h1>
                        </td>
                    </tr>
                    <tr>
                        <td style="padding: 40px 30px; color: #333333;">
                            <h2 style="color: #8b5cf6; margin-top: 0;">¡Hola {{guest_first_name}}!</h2>
                            <p style="font-size: 16px; line-height: 1.6;">Solo faltan <strong>7 días</strong> para {{event_name}}!</p>
                            <div style="background-color: #f8f9fa; padding: 20px; border-radius: 8px; margin: 20px 0;">
                                <p style="margin: 5px 0; font-size: 14px;">📅 {{event_date}}</p>
                                <p style="margin: 5px 0; font-size: 14px;">🕐 {{event_time}}</p>
                                <p style="margin: 5px 0; font-size: 14px;">📍 {{event_location}}</p>
                            </div>
                            <p style="font-size: 14px;">¿Te acompañamos?</p>
                            <div style="text-align: center; margin: 30px 0;">
                                <a href="{{boton_confirmar}}" style="background-color: #8b5cf6; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">Confirmar Asistencia</a>
                            </div>
                            <p style="font-size: 14px; color: #666;">¡Te esperamos con gusto!</p>
                        </td>
                    </tr>
                    <tr>
                        <td style="background-color: #f8f9fa; padding: 25px; text-align: center; border-top: 1px solid #e0e0e0;">
                            <p style="margin: 0 0 10px; color: #666666; font-size: 13px;">{{company_name}} - {{company_address}}</p>
                            <p style="margin: 0; color: #999999; font-size: 12px;">© {{current_year}} Todos los derechos reservados</p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    </table>
</body>
</html>`
            },
            {
                id: uuidv4(),
                name: 'Confirmación de Asistencia',
                subject: 'Confirmación - {{event_name}}',
                category: 'confirmacion',
                is_system: true,
                body_html: `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Confirmación</title>
</head>
<body style="margin: 0; padding: 0; font-family: 'DM Sans', Arial, sans-serif; background-color: #f5f5f5;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f5f5f5;">
        <tr>
            <td align="center">
                <table width="600" cellpadding="0" cellspacing="0" style="max-width: 600px; background-color: #ffffff; margin: 20px auto; border-radius: 12px; overflow: hidden; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
                    <tr>
                        <td style="background: linear-gradient(135deg, #8b5cf6 0%, #7c4dff 100%); padding: 30px; text-align: center;">
                            <h1 style="color: #ffffff; margin: 0; font-size: 24px;">{{company_name}}</h1>
                        </td>
                    </tr>
                    <tr>
                        <td style="padding: 40px 30px; color: #333333;">
                            <h2 style="color: #8b5cf6; margin-top: 0;">¡Gracias por confirmar, {{guest_first_name}}!</h2>
                            <p style="font-size: 16px; line-height: 1.6;">Tu asistencia a <strong>{{event_name}}</strong> ha sido confirmada.</p>
                            <div style="background-color: #f8f9fa; padding: 20px; border-radius: 8px; margin: 20px 0;">
                                <p style="margin: 5px 0; font-size: 14px;">📅 {{event_date}}</p>
                                <p style="margin: 5px 0; font-size: 14px;">🕐 {{event_time}}</p>
                                <p style="margin: 5px 0; font-size: 14px;">📍 {{event_location}}</p>
                            </div>
                            <p style="font-size: 14px;">Tu código QR de acceso:</p>
                            <div style="text-align: center; margin: 20px 0;">{{qr_code}}</div>
                            <p style="font-size: 14px; color: #666;">Guarda este email para el día del evento.</p>
                        </td>
                    </tr>
                    <tr>
                        <td style="background-color: #f8f9fa; padding: 25px; text-align: center; border-top: 1px solid #e0e0e0;">
                            <p style="margin: 0 0 10px; color: #666666; font-size: 13px;">{{company_name}} - {{company_address}}</p>
                            <p style="margin: 0; color: #999999; font-size: 12px;">© {{current_year}} Todos los derechos reservados</p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    </table>
</body>
</html>`
            }
        ];
        
        const insert = getEmailDb().prepare(`
            INSERT INTO email_templates (id, event_id, name, subject, body_html, category, is_system, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        
        for (const t of baseTemplates) {
            insert.run(t.id, event_id, t.name, t.subject, t.body_html, t.category, 1, now, now);
        }
        
        res.json({ success: true, count: baseTemplates.length });
    } catch (error) {
        logger.error('Error seeding templates:', error);
        res.status(500).json({ error: 'Error al crear plantillas base' });
    }
});

// ============================================================
// CAMPAÑAS DE EMAIL
// ============================================================

// GET /api/email/campaigns - Listar campañas
router.get('/campaigns', (req, res) => {
    try {
        const { event_id, status } = req.query;
        let query = 'SELECT * FROM email_campaigns WHERE 1=1';
        const params = [];
        
        if (event_id) {
            query += ' AND event_id = ?';
            params.push(event_id);
        }
        
        if (status) {
            query += ' AND status = ?';
            params.push(status);
        }
        
        query += ' ORDER BY created_at DESC';
        // v12.44.854 (auditoría 2026-12-28, F2): igual que GET /accounts — filtrar por eventos con acceso;
        // sin esto cualquier PRODUCTOR veía las campañas de todos los clientes por id o listado.
        const campaigns = getEmailDb().prepare(query).all(...params).filter(function(c) { return canUseEventRow(req, c.event_id); });

        res.json(campaigns);
    } catch (error) {
        logger.error('Error listing campaigns:', error);
        res.status(500).json({ error: 'Error al listar campañas' });
    }
});

// GET /api/email/campaigns/:id - Obtener campaña
router.get('/campaigns/:id', (req, res) => {
    try {
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!campaign) {
            return res.status(404).json({ error: 'Campaña no encontrada' });
        }
        res.json(campaign);
    } catch (error) {
        logger.error('Error getting campaign:', error);
        res.status(500).json({ error: 'Error al obtener campaña' });
    }
});

// POST /api/email/campaigns - Crear campaña
router.post('/campaigns', (req, res) => {
    try {
        // v12.44.854 (auditoría 2026-12-28, F8b): recipient_type 'custom' depende de la columna
        // recipient_list, que NO existe en email_campaigns; crear tal campaña fallaba en silencio
        // en el planificador. Se rechaza al crear con un 400 explícito.
        if ((req.body || {}).recipient_type === 'custom') {
            return res.status(400).json({ error: 'tipo de destinatario no soportado' });
        }
        const parseResult = createCampaignSchema.safeParse(req.body);
        // v12.44.846 (auditoría 2026-11-25, S11): la campaña solo se puede ligar a un evento del solicitante
        if (!canUseEventRow(req, (req.body || {}).event_id)) return res.status(403).json({ error: 'No tienes acceso a este evento' });
        if (!parseResult.success) {
            return res.status(400).json({ errors: parseResult.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) });
        }

        const {
            event_id,
            account_id,
            name,
            subject,
            body_html,
            recipient_type = 'all',
            recipient_group_id = null,
            scheduled_at = null
        } = parseResult.data;

        // v12.44.854 (auditoría 2026-12-28, F2): la cuenta con la que la campaña va a enviar debe ser
        // de un evento que el solicitante pueda usar (las globales con event_id NULL son de todos).
        if (account_id) {
            const acc = getEmailDb().prepare('SELECT event_id FROM email_accounts WHERE id = ?').get(account_id);
            if (acc && !canUseEventRow(req, acc.event_id)) {
                return res.status(403).json({ error: 'No tienes acceso a esta cuenta de envío' });
            }
        }

        const id = uuidv4();
        const now = new Date().toISOString();
        const status = scheduled_at ? 'SCHEDULED' : 'DRAFT';
        
        getEmailDb().prepare(`
            INSERT INTO email_campaigns (
                id, event_id, account_id, name, subject, body_html, status,
                recipient_type, recipient_group_id, scheduled_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, event_id, account_id, name, subject, body_html, status, recipient_type, recipient_group_id, scheduled_at, now, now);
        
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(id);
        res.status(201).json(campaign);
    } catch (error) {
        logger.error('Error creating campaign:', error);
        res.status(500).json({ error: 'Error al crear campaña' });
    }
});

// PUT /api/email/campaigns/:id - Actualizar campaña
router.put('/campaigns/:id', (req, res) => {
    try {
        const existing = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!existing) {
            return res.status(404).json({ error: 'Campaña no encontrada' });
        }
        
        if (existing.status === 'SENDING') {
            return res.status(400).json({ error: 'No se puede modificar una campaña en envío' });
        }

        // v12.44.854 (auditoría 2026-12-28, F8b): mismo rechazo que en POST — recipient_type 'custom'
        // usa una columna inexistente; el PUT era la puerta trasera para colarlo.
        if ((req.body || {}).recipient_type === 'custom') {
            return res.status(400).json({ error: 'tipo de destinatario no soportado' });
        }

        const { name, subject, body_html, recipient_type, recipient_group_id, scheduled_at } = req.body;
        const now = new Date().toISOString();
        
        getEmailDb().prepare(`
            UPDATE email_campaigns SET
                name = COALESCE(?, name),
                subject = COALESCE(?, subject),
                body_html = COALESCE(?, body_html),
                recipient_type = COALESCE(?, recipient_type),
                recipient_group_id = COALESCE(?, recipient_group_id),
                scheduled_at = COALESCE(?, scheduled_at),
                updated_at = ?
            WHERE id = ?
        `).run(name, subject, body_html, recipient_type, recipient_group_id, scheduled_at, now, req.params.id);
        
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        res.json(campaign);
    } catch (error) {
        logger.error('Error updating campaign:', error);
        res.status(500).json({ error: 'Error al actualizar campaña' });
    }
});

// DELETE /api/email/campaigns/:id - Eliminar campaña
router.delete('/campaigns/:id', (req, res) => {
    try {
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!campaign) {
            return res.status(404).json({ error: 'Campaña no encontrada' });
        }
        
        if (campaign.status === 'SENDING') {
            return res.status(400).json({ error: 'No se puede eliminar una campaña en envío' });
        }
        
        // Eliminar logs y queue relacionados
        getEmailDb().prepare('DELETE FROM email_logs WHERE campaign_id = ?').run(req.params.id);
        getEmailDb().prepare('DELETE FROM email_queue WHERE campaign_id = ?').run(req.params.id);
        getEmailDb().prepare('DELETE FROM email_campaigns WHERE id = ?').run(req.params.id);
        
        res.json({ success: true });
    } catch (error) {
        logger.error('Error deleting campaign:', error);
        res.status(500).json({ error: 'Error al eliminar campaña' });
    }
});

// POST /api/email/campaigns/:id/send - Iniciar envío
router.post('/campaigns/:id/send', (req, res) => {
    try {
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!campaign) {
            return res.status(404).json({ error: 'Campaña no encontrada' });
        }
        
        if (campaign.status !== 'DRAFT' && campaign.status !== 'PAUSED') {
            return res.status(400).json({ error: `No se puede iniciar envío. Estado actual: ${campaign.status}` });
        }
        
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ?').get(campaign.account_id);
        if (!account || !account.is_active) {
            return res.status(400).json({ error: 'Cuenta de email no disponible o inactiva' });
        }

        // v12.44.854 (auditoría 2026-12-28, F2): además de la campaña (guarda por :id), la CUENTA con la
        // que se envía debe ser de un evento usable por el solicitante; si no, 403.
        if (account.event_id && !canUseEventRow(req, account.event_id)) {
            return res.status(403).json({ error: 'No tienes acceso a esta cuenta de envío' });
        }

        // Obtener destinatarios según tipo
        let recipients = [];

        if (campaign.event_id) {
            // v12.44.854 (auditoría 2026-12-28, F1): los invitados viven SOLO en la BD del evento
            // (has_own_db=1); la consulta contra la maestra devolvía 0 filas y "No hay destinatarios".
            const guestConn = getEventDb(campaign.event_id);
            let query = `SELECT id, name, email, organization AS group_name, checked_in, unsubscribe_token, qr_token FROM guests WHERE event_id = ? AND unsubscribed = 0 AND email IS NOT NULL AND email != ''`;
            const params = [campaign.event_id];

            if (campaign.recipient_type === 'confirmed') {
                query += ' AND checked_in = 1';
            } else if (campaign.recipient_type === 'pending') {
                query += ' AND checked_in = 0';
            } else if (campaign.recipient_type === 'group' && campaign.recipient_group_id) {
                query += ' AND organization = ?';
                params.push(campaign.recipient_group_id);
            }

            // v12.44.854 (auditoría 2026-12-28, F1): el SELECT de invitados también sobre la BD del evento
            const guests = guestConn.prepare(query).all(...params);
            recipients = guests;
        }

        // L-1B.2 (v12.44.818): bloque "¿por qué recibes esto?" + opt-out (Ley 1335 de 2009).
        // Toda comunicación debe informar la FUENTE de los datos y dar salida fácil.
        // Se inyecta en la cola salvo que la plantilla ya traiga enlace de baja.
        let legalFooterBase = '';
        let legalEventName = '';
        // v12.44.854 (auditoría 2026-12-28, F4): la URL del pie legal se armaba con la cabecera Host y
        // x-forwarded-proto del que pide (inyección de enlaces en correos masivos). Primero APP_URL
        // (como ya hace el planificador) y solo si falta, el método anterior.
        legalFooterBase = process.env.APP_URL || ((req.headers['x-forwarded-proto'] || 'http') + '://' + req.get('host'));
        try {
            if (campaign.event_id) {
                const evRow = db.prepare("SELECT name FROM events WHERE id = ?").get(campaign.event_id);
                legalEventName = evRow ? evRow.name : '';
            }
        } catch (_) {}
        const needsLegalFooter = !/unsubscribe|darse de baja|no quiero recibir|dar de baja/i.test(String(campaign.body_html || ''));
        // v12.44.854 (auditoría 2026-12-28, F1): los invitados viven en la BD de SU evento; el token de
        // baja se guarda donde vive el invitado, no en la maestra.
        const guestConnForToken = campaign.event_id ? getEventDb(campaign.event_id) : getEmailDb();
        const buildLegalFooter = (guestRow) => {
            if (!needsLegalFooter || !guestRow) return '';
            let token = guestRow.unsubscribe_token;
            if (!token) {
                token = uuidv4();
                try {
                    guestConnForToken.prepare("UPDATE guests SET unsubscribe_token = ? WHERE id = ?").run(token, guestRow.id);
                } catch (_) { return ''; }
            }
            return '<div style="margin-top:24px;padding-top:12px;border-top:1px solid #e2e8f0;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#64748b;line-height:1.5">'
                + '<p>¿Por qué recibes este mensaje? Tus datos fueron registrados para la gestión del evento'
                + (legalEventName ? ' <b>' + String(legalEventName).replace(/</g, '&lt;') + '</b>' : '')
                + '. Conforme a la Ley 1581 de 2012 puedes solicitar acceso, actualización, rectificación o supresión de tus datos.</p>'
                + '<p><a href="' + legalFooterBase + '/api/unsubscribe/' + token + '" style="color:#64748b">No quiero recibir más mensajes</a></p></div>';
        };
        
        if (recipients.length === 0) {
            return res.status(400).json({ error: 'No hay destinatarios para esta campaña' });
        }
        
        // Crear queue items
        const queueInsert = getEmailDb().prepare(`
            INSERT INTO email_queue (id, campaign_id, account_id, recipient_email, recipient_data, subject, body_html, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
        `);
        
        // v12.44.848 (auditoría 2026-11-25, N10): las plantillas usan {{guest_first_name}}, {{event_name}} y {{qr_code}}, que nunca
        // llegaban al destinatario y salían literales en el correo.
        const campaignEvent = campaign.event_id ? getEmailDb().prepare('SELECT name FROM events WHERE id = ?').get(campaign.event_id) : null;
        for (const r of recipients) {
            const recipientData = JSON.stringify({
                name: r.name, email: r.email,
                guest_first_name: String(r.name || '').trim().split(/\s+/)[0] || '',
                guest_name: r.name, guest_email: r.email,
                event_name: (campaignEvent && campaignEvent.name) || '',
                qr_code: r.qr_token || ''
            });
            // L-1B.2: cada correo sale con fuente de datos + opt-out (Ley 1335)
            const htmlWithFooter = campaign.body_html + buildLegalFooter(r);
            queueInsert.run(uuidv4(), campaign.id, account.id, r.email, recipientData, campaign.subject, htmlWithFooter, new Date().toISOString());
        }
        
        // Actualizar campaña
        const now = new Date().toISOString();
        getEmailDb().prepare(`
            UPDATE email_campaigns SET 
                status = 'SENDING', 
                started_at = ?,
                total_recipients = ?,
                updated_at = ?
            WHERE id = ?
        `).run(now, recipients.length, now, campaign.id);
        
        // Iniciar procesamiento asíncrono
        processEmailQueue(campaign.id, account);
        
        res.json({ success: true, message: `Envío iniciado a ${recipients.length} destinatarios` });
    } catch (error) {
        logger.error('Error starting campaign:', error);
        res.status(500).json({ error: 'Error al iniciar envío' });
    }
});

// POST /api/email/campaigns/:id/pause - Pausar envío
router.post('/campaigns/:id/pause', (req, res) => {
    try {
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!campaign) {
            return res.status(404).json({ error: 'Campaña no encontrada' });
        }
        
        if (campaign.status !== 'SENDING') {
            return res.status(400).json({ error: 'Solo se pueden pausar campañas en envío' });
        }
        
        getEmailDb().prepare(`
            UPDATE email_campaigns SET status = 'PAUSED', updated_at = ? WHERE id = ?
        `).run(new Date().toISOString(), req.params.id);

        // v12.44.854 (auditoría 2026-12-28, F5): pausar solo marcaba PROCESSING como PAUSED, pero el
        // procesador solo toma PENDING → esas filas quedaban huérfanas y la campaña acababa "SENT"
        // con faltantes. Pausa afecta a las filas PENDING/PROCESSING (nunca a SENT/FAILED/CANCELLED).
        getEmailDb().prepare(`
            UPDATE email_queue SET status = 'PAUSED' WHERE campaign_id = ? AND status IN ('PENDING', 'PROCESSING')
        `).run(req.params.id);
        
        res.json({ success: true });
    } catch (error) {
        logger.error('Error pausing campaign:', error);
        res.status(500).json({ error: 'Error al pausar campaña' });
    }
});

// POST /api/email/campaigns/:id/resume - Reanudar envío
router.post('/campaigns/:id/resume', (req, res) => {
    try {
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!campaign) {
            return res.status(404).json({ error: 'Campaña no encontrada' });
        }
        
        // v12.44.854 (auditoría 2026-12-28, F2): reanudar exige campaña activa — las finalizadas o
        // canceladas responden 409 en vez del 400 genérico.
        if (campaign.status === 'CANCELLED' || campaign.status === 'COMPLETED' || campaign.status === 'SENT') {
            return res.status(409).json({ error: `La campaña ya finalizó (estado: ${campaign.status})` });
        }

        if (campaign.status !== 'PAUSED') {
            return res.status(400).json({ error: 'Solo se pueden reanudar campañas pausadas' });
        }

        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ?').get(campaign.account_id);

        // v12.44.854 (auditoría 2026-12-28, F2): además de la campaña, la cuenta con la que se envía
        // debe ser de un evento usable por el solicitante; si no, 403.
        if (account && account.event_id && !canUseEventRow(req, account.event_id)) {
            return res.status(403).json({ error: 'No tienes acceso a esta cuenta de envío' });
        }

        getEmailDb().prepare(`
            UPDATE email_campaigns SET status = 'SENDING', updated_at = ? WHERE id = ?
        `).run(new Date().toISOString(), req.params.id);

        // v12.44.854 (auditoría 2026-12-28, F5): al reanudar, las filas PAUSED vuelven a PENDING —
        // antes el procesador solo tomaba PENDING y las pausadas nunca se reenviaban.
        getEmailDb().prepare(`
            UPDATE email_queue SET status = 'PENDING' WHERE campaign_id = ? AND status = 'PAUSED'
        `).run(req.params.id);

        // Reanudar procesamiento
        processEmailQueue(campaign.id, account);
        
        res.json({ success: true });
    } catch (error) {
        logger.error('Error resuming campaign:', error);
        res.status(500).json({ error: 'Error al reanudar campaña' });
    }
});

// POST /api/email/campaigns/:id/cancel - Cancelar envío
router.post('/campaigns/:id/cancel', (req, res) => {
    try {
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!campaign) {
            return res.status(404).json({ error: 'Campaña no encontrada' });
        }
        
        if (campaign.status !== 'SENDING' && campaign.status !== 'PAUSED') {
            return res.status(400).json({ error: 'Solo se pueden cancelar campañas en envío o pausadas' });
        }
        
        const now = new Date().toISOString();
        getEmailDb().prepare(`
            UPDATE email_campaigns SET status = 'CANCELLED', completed_at = ?, updated_at = ? WHERE id = ?
        `).run(now, now, req.params.id);
        
        // Marcar items pendientes como cancelled
        getEmailDb().prepare(`
            UPDATE email_queue SET status = 'CANCELLED' WHERE campaign_id = ? AND status IN ('PENDING', 'PROCESSING')
        `).run(req.params.id);
        
        res.json({ success: true });
    } catch (error) {
        logger.error('Error cancelling campaign:', error);
        res.status(500).json({ error: 'Error al cancelar campaña' });
    }
});

// GET /api/email/campaigns/:id/logs - Obtener logs de campaña
router.get('/campaigns/:id/logs', (req, res) => {
    try {
        const { status, limit = 100 } = req.query;
        let query = 'SELECT * FROM email_logs WHERE campaign_id = ?';
        const params = [req.params.id];
        
        if (status) {
            query += ' AND status = ?';
            params.push(status);
        }
        
        query += ' ORDER BY created_at DESC LIMIT ?';
        params.push(parseInt(limit));
        
        const logs = getEmailDb().prepare(query).all(...params);
        res.json(logs);
    } catch (error) {
        logger.error('Error getting campaign logs:', error);
        res.status(500).json({ error: 'Error al obtener logs' });
    }
});

// GET /api/email/campaigns/:id/stats - Obtener estadísticas de campaña
router.get('/campaigns/:id/stats', (req, res) => {
    try {
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!campaign) {
            return res.status(404).json({ error: 'Campaña no encontrada' });
        }
        
        const stats = {
            total: campaign.total_recipients,
            sent: campaign.sent_count,
            failed: campaign.failed_count,
            pending: getEmailDb().prepare('SELECT COUNT(*) as count FROM email_queue WHERE campaign_id = ? AND status IN (\'PENDING\', \'PROCESSING\')').get(req.params.id).count,
            status: campaign.status
        };
        
        res.json(stats);
    } catch (error) {
        logger.error('Error getting campaign stats:', error);
        res.status(500).json({ error: 'Error al obtener estadísticas' });
    }
});

// ============================================================
// ENVÍO DE EMAIL INDIVIDUAL
// ============================================================

// ============================================================
// SCHEDULER AUTOMÁTICO - Ejecuta campañas programadas
// ============================================================

let schedulerInterval = null;

// // v12.44.850 (auditoría 2026-11-25, N10): llena la cola de una campaña. La ruta de envío inmediato lo hacía inline, pero el
// planificador activaba campañas SCHEDULED con la cola VACÍA: processEmailQueue no encontraba
// pendientes y las marcaba SENT con 0 envíos. Se replica la misma selección de destinatarios,
// pie legal (Ley 1335/1581) y variables de plantilla.
function populateQueueForCampaign(campaign, baseUrl) {
    const now = new Date().toISOString();
    const already = getEmailDb().prepare('SELECT COUNT(*) AS c FROM email_queue WHERE campaign_id = ?').get(campaign.id).c;
    if (already > 0) return { skipped: true, existing: already }; // no duplicar (reintentos)

    let recipients = [];
    // v12.44.854 (auditoría 2026-12-28, F1): los invitados viven SOLO en la BD del evento
    // (has_own_db=1); el planificador consultaba la maestra y encolaba 0 destinatarios.
    const guestConn = getEventDb(campaign.event_id);
    if (campaign.recipient_type === 'custom' && campaign.recipient_list) {
        try { recipients = JSON.parse(campaign.recipient_list); } catch (e) { recipients = []; }
    } else {
        let query = 'SELECT id, name, email, organization AS group_name, checked_in, unsubscribe_token, qr_token FROM guests WHERE event_id = ? AND unsubscribed = 0 AND email IS NOT NULL AND email != \'\' ';
        const params = [campaign.event_id];
        if (campaign.recipient_type === 'confirmed') query += ' AND checked_in = 1';
        else if (campaign.recipient_type === 'pending') query += ' AND checked_in = 0';
        else if (campaign.recipient_type === 'group' && campaign.recipient_group_id) { query += ' AND organization = ?'; params.push(campaign.recipient_group_id); }
        recipients = guestConn.prepare(query).all(...params);
    }

    // Pie legal (L-1B.2): fuente de los datos + opt-out, salvo que la plantilla ya traiga baja
    const needsLegalFooter = !/unsubscribe|darse de baja|no quiero recibir|dar de baja/i.test(String(campaign.body_html || ''));
    let legalEventName = '';
    try {
        if (campaign.event_id) {
            const evRow = db.prepare('SELECT name FROM events WHERE id = ?').get(campaign.event_id);
            legalEventName = evRow ? evRow.name : '';
        }
    } catch (_) {}
    const buildLegalFooter = function(guestRow) {
        if (!needsLegalFooter || !guestRow) return '';
        let token = guestRow.unsubscribe_token;
        if (!token) {
            token = uuidv4();
            // v12.44.854 (auditoría 2026-12-28, F1): el token de baja se escribe en la BD donde vive el
            // invitado (BD de su evento), no en la maestra.
            try { guestConn.prepare('UPDATE guests SET unsubscribe_token = ? WHERE id = ?').run(token, guestRow.id); } catch (_) { return ''; }
        }
        return '<div style="margin-top:24px;padding-top:12px;border-top:1px solid #e2e8f0;font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#64748b;line-height:1.5">'
            + '<p>¿Por qué recibes este mensaje? Tus datos fueron registrados para la gestión del evento'
            + (legalEventName ? ' <b>' + String(legalEventName).replace(/</g, '&lt;') + '</b>' : '')
            + '. Conforme a la Ley 1581 de 2012 puedes solicitar acceso, actualización, rectificación o supresión de tus datos.</p>'
            + '<p><a href="' + baseUrl + '/api/unsubscribe/' + token + '" style="color:#64748b">No quiero recibir más mensajes</a></p></div>';
    };

    if (recipients.length === 0) return { queued: 0 };
    const campaignEvent = campaign.event_id ? getEmailDb().prepare('SELECT name FROM events WHERE id = ?').get(campaign.event_id) : null;
    const queueInsert = getEmailDb().prepare(`
        INSERT INTO email_queue (id, campaign_id, account_id, recipient_email, recipient_data, subject, body_html, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)
    `);
    let queued = 0;
    for (const r of recipients) {
        if (!r.email) continue;
        const recipientData = {
            name: r.name, email: r.email,
            guest_first_name: String(r.name || '').trim().split(/\s+/)[0] || '',
            guest_name: r.name, guest_email: r.email,
            event_name: (campaignEvent && campaignEvent.name) || '',
            qr_code: r.qr_token || ''
        };
        const htmlWithFooter = campaign.body_html + buildLegalFooter(r);
        queueInsert.run(uuidv4(), campaign.id, campaign.account_id, r.email, JSON.stringify(recipientData), campaign.subject, htmlWithFooter, now);
        queued++;
    }
    logger.info('[SCHEDULER] Cola poblada para campaña ' + campaign.id + ': ' + queued + ' destinatarios');
    return { queued: queued };
}

function startCampaignScheduler() {
    if (schedulerInterval) return; // Ya está corriendo
    
    logger.info('[SCHEDULER] Campaign scheduler started (checking every 30s)');
    
    schedulerInterval = setInterval(() => {
        try {
            const now = new Date().toISOString();
            // v12.44.852 (P11): el intervalo se marca .unref() al final del bloque
            // v12.44.838 (auditoría): el JOIN con c.*, a.* colisionaba el id (devolvía el de
            // la cuenta) → el UPDATE filtraba por id de cuenta (no-op) y la cola nunca
            // arrancaba: las campañas SCHEDULED quedaban así para siempre
            const scheduledCampaigns = getEmailDb().prepare(
                "SELECT c.id AS campaign_id, c.*, a.* FROM email_campaigns c JOIN email_accounts a ON c.account_id = a.id WHERE c.status = 'SCHEDULED' AND c.scheduled_at <= ?"
            ).all(now);
            
            for (const campaign of scheduledCampaigns) {
                logger.info(`[SCHEDULER] Auto-starting campaign: ${campaign.name} (${campaign.campaign_id})`);
                // // v12.44.850 (auditoría 2026-11-25, N10): poblar la cola ANTES de procesar (antes quedaba vacía y la campaña
                // se marcaba SENT con 0 envíos)
                const baseUrl = process.env.APP_URL || 'http://localhost:' + (process.env.PORT || 3000);
                populateQueueForCampaign(Object.assign({}, campaign, { id: campaign.campaign_id }), baseUrl);
                getEmailDb().prepare("UPDATE email_campaigns SET status = 'SENDING', updated_at = ? WHERE id = ?").run(now, campaign.campaign_id);
                processEmailQueue(campaign.campaign_id, campaign);
            }
        } catch (err) {
            logger.error('[SCHEDULER] Error:', err.message);
        }
    }, 30000).unref(); // v12.44.852 (P11) // Cada 30 segundos
}

// Iniciar scheduler al cargar el módulo (no en tests)
if (process.env.NODE_ENV !== 'test') {
    startCampaignScheduler();
}

// POST /api/email/send - Enviar email individual
router.post('/send', limiters.emailLimiter, async (req, res) => {
    try {
        // v12.44.846 (auditoría 2026-11-25, S11): solo cuentas de eventos del solicitante
        if (!assertMailAccount(req, res, (req.body || {}).account_id)) return;
        // v12.44.854 (auditoría 2026-12-28, F8a): validación con zod (to email o lista, asunto ≤ 300,
        // html ≤ 500000, máx 10 adjuntos) y errores sin volcar error.message crudo.
        const parseResult = sendEmailSchema.safeParse(req.body || {});
        if (!parseResult.success) {
            return res.status(400).json({
                error: 'Datos de envío inválidos',
                errors: parseResult.error.issues.map(e => `${e.path.join('.')}: ${e.message}`)
            });
        }
        const { account_id, to, subject, body_html, body_text, variables = {}, attachments } = parseResult.data;
        // v12.44.854 (auditoría 2026-12-28, F8a): `to` admite lista; el log se registra por destinatario
        // (antes un array rompía to.split() y el INSERT con un array como parámetro).
        const toList = Array.isArray(to) ? to : [to];

        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ? AND is_active = 1').get(account_id);
        if (!account) {
            return res.status(400).json({ error: 'Cuenta de email no disponible' });
        }
        
        // Verificar límite diario
        // BLOQUE RETIRADO (v12.44.863, A40): const today = new Date().toISOString().split('T')[0]; — día UTC: el contador se reiniciaba a las 7 p.m. de Colombia.
        const today = diaDe(new Date());
        if (account.last_sent_date !== today) {
            getEmailDb().prepare('UPDATE email_accounts SET emails_sent_today = 0, last_sent_date = ? WHERE id = ?').run(today, account_id);
            account.emails_sent_today = 0;
        }
        
        if (account.emails_sent_today >= account.daily_limit) {
            return res.status(400).json({ error: 'Límite diario de emails alcanzado' });
        }
        
        // Reemplazar variables
        const processedSubject = replaceTemplateVariables(subject, variables);
        const processedHtml = replaceTemplateVariables(body_html, variables);
        const processedText = replaceTemplateVariables(body_text, variables);
        
        // Enviar email (envío único: transport simple) — v12.44.852
        const transporter = nodemailer.createTransport(getSmtpConfig(account));
        
        const mailOptions = {
            from: `"${account.sender_name || account.name}" <${account.sender_email || account.smtp_user}>`,
            to,
            subject: processedSubject,
            html: processedHtml,
            text: processedText
        };
        
        // Handle attachments if provided
        // v12.44.854 (auditoría 2026-12-28, F8a): los adjuntos llegan validados por zod (≤ 10, filename+content)
        if (attachments && Array.isArray(attachments)) {
            mailOptions.attachments = attachments.map(att => ({
                filename: att.filename,
                content: att.content,
                encoding: 'base64'
            }));
        }

        const result = await transporter.sendMail(mailOptions);

        // Actualizar contador
        getEmailDb().prepare('UPDATE email_accounts SET emails_sent_today = emails_sent_today + 1 WHERE id = ?').run(account_id);

        // Registrar log — v12.44.854 (auditoría 2026-12-28, F8a): un log por destinatario
        const insertLog = getEmailDb().prepare(`
            INSERT INTO email_logs (id, account_id, recipient_email, recipient_name, subject, status, sent_at, created_at)
            VALUES (?, ?, ?, ?, ?, 'SENT', ?, ?)
        `);
        for (const addr of toList) {
            insertLog.run(uuidv4(), account_id, addr, variables.guest_name || addr.split('@')[0], processedSubject, new Date().toISOString(), new Date().toISOString());
        }

        res.json({ success: true, messageId: result.messageId });
    } catch (error) {
        logger.error('Error sending email:', error);
        // v12.44.854 (auditoría 2026-12-28, F8a): mensaje genérico al cliente (antes se volcaba
        // error.message crudo del SMTP al frontend); el detalle queda en el log del servidor.
        res.status(500).json({ error: 'Error al enviar el email' });
    }
});

// ============================================================
// MAILBOX (IMAP)
// ============================================================

// GET /api/email/mailbox/folders - Obtener carpetas IMAP
router.get('/mailbox/folders', async (req, res) => {
    try {
        // v12.44.846 (auditoría 2026-11-25, S11): solo cuentas de eventos del solicitante
        if (!assertMailAccount(req, res, req.query.account_id)) return;
        const { account_id } = req.query;
        
        if (!account_id) {
            return res.status(400).json({ error: 'account_id es requerido' });
        }
        
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ? AND is_active = 1').get(account_id);
        if (!account) {
            return res.status(400).json({ error: 'Cuenta no disponible' });
        }
        
        const cfg = getImapConfig(account);
        const client = new ImapFlow({
            host: cfg.host, port: cfg.port, secure: cfg.tls,
            auth: { user: cfg.user, pass: cfg.password },
            logger: false
        });
        
        try {
            await client.connect();
            const mailboxList = await client.list();
            await client.logout();
            const folderNames = mailboxList.map(function(m) { return m.path; });
            const standardFolders = ['INBOX', 'Sent', 'Drafts', 'Trash', 'Spam', 'Junk'];
            for (const sf of standardFolders) {
                if (!folderNames.includes(sf) && !folderNames.some(function(f) { return f.toLowerCase() === sf.toLowerCase(); })) {
                    folderNames.push(sf);
                }
            }
            res.json({ success: true, folders: folderNames.sort() });
        } catch (err) {
            try { await client.logout(); } catch(e) {}
            res.json({ success: false, error: err.message });
        }
    } catch (error) {
        logger.error('Error getting mailbox folders:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/email/mailbox/messages - Obtener mensajes de una carpeta
router.get('/mailbox/messages', async (req, res) => {
    try {
        // v12.44.846 (auditoría 2026-11-25, S11): solo cuentas de eventos del solicitante
        if (!assertMailAccount(req, res, req.query.account_id)) return;
        const { account_id, folder = 'INBOX', limit = 50, offset = 0 } = req.query;
        
        if (!account_id) {
            return res.status(400).json({ error: 'account_id es requerido' });
        }
        
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ? AND is_active = 1').get(account_id);
        if (!account) {
            return res.status(400).json({ error: 'Cuenta no disponible' });
        }
        
        const cfg = getImapConfig(account);
        const client = new ImapFlow({
            host: cfg.host, port: cfg.port, secure: cfg.tls,
            auth: { user: cfg.user, pass: cfg.password },
            logger: false
        });
        
        try {
            await client.connect();
            let folderName = folder;
            if (folder !== 'INBOX' && !folder.startsWith('INBOX.')) {
                folderName = 'INBOX.' + folder;
            }
            const lock = await client.getMailboxLock(folderName);
            try {
                const total = await client.mailboxOpen(folderName);
                let messages = [];
                let count = 0;
                for await (const msg of client.fetch('1:*', { uid: true, headers: true })) {
                    if (count >= total - parseInt(limit) - parseInt(offset)) {
                        const h = msg.headers;
                        const msgData = {
                            uid: msg.uid,
                            from: h.get('from') || '',
                            from_name: '',
                            to: h.get('to') || '',
                            subject: h.get('subject') || '',
                            date: h.get('date') || '',
                            seen: msg.flags.includes('\\Seen')
                        };
                        const fromMatch = (msgData.from || '').match(/^(.*?)\s*<(.+?)>/);
                        if (fromMatch) {
                            msgData.from_name = fromMatch[1].replace(/"/g, '').trim();
                            msgData.from = fromMatch[2].trim();
                        }
                        messages.push(msgData);
                    }
                    count++;
                }
                // Take only the last `limit` messages
                messages = messages.slice(-parseInt(limit));
                res.json({ success: true, messages: messages, total: total });
            } finally {
                lock.release();
                await client.logout();
            }
        } catch (err) {
            try { await client.logout(); } catch(e) {}
            res.json({ success: false, error: err.message });
        }
    } catch (error) {
        logger.error('Error getting mailbox messages:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/email/mailbox/message/:uid - Obtener mensaje completo
router.get('/mailbox/message/:uid', async (req, res) => {
    try {
        // v12.44.846 (auditoría 2026-11-25, S11): solo cuentas de eventos del solicitante
        if (!assertMailAccount(req, res, req.query.account_id)) return;
        const { account_id, folder = 'INBOX' } = req.query;
        const { uid } = req.params;
        
        if (!account_id) {
            return res.status(400).json({ error: 'account_id es requerido' });
        }
        
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ? AND is_active = 1').get(account_id);
        if (!account) {
            return res.status(400).json({ error: 'Cuenta no disponible' });
        }
        
        const cfg = getImapConfig(account);
        const client = new ImapFlow({
            host: cfg.host, port: cfg.port, secure: cfg.tls,
            auth: { user: cfg.user, pass: cfg.password },
            logger: false
        });
        
        try {
            await client.connect();
            let folderName = folder;
            if (folder !== 'INBOX' && !folder.startsWith('INBOX.')) {
                folderName = 'INBOX.' + folder;
            }
            const lock = await client.getMailboxLock(folderName);
            try {
                var rawEmail = null;
                for await (const msg of client.fetch(uid, { uid: true, source: true })) {
                    rawEmail = msg.source;
                }
                if (!rawEmail) throw new Error('Mensaje no encontrado');
            } finally {
                lock.release();
                await client.logout();
            }
            
            // Parsear con mailparser usando async/await
            const parsed = await simpleParser(rawEmail);
            
            const msgData = {
                id: uid,
                from: parsed.from?.value?.[0]?.address || '',
                from_name: parsed.from?.text || '',
                to: parsed.to?.text || '',
                subject: parsed.subject || '(Sin asunto)',
                date: parsed.date?.toISOString() || '',
                html: parsed.html || '',
                text: parsed.text || '',
                attachments: (parsed.attachments || []).map(a => ({
                    filename: a.filename || 'attachment',
                    contentType: a.contentType,
                    size: a.size
                }))
            };
            
            res.json({ success: true, message: msgData });
        } catch (err) {
            logger.error('[MAILBOX] Error:', err.message);
            res.json({ success: false, error: err.message });
        }
    } catch (error) {
        logger.error('Error getting mailbox message:', error);
        res.status(500).json({ error: error.message });
    }
});

// ============================================================
// PROCESAMIENTO DE COLA (ASYNC)
// ============================================================

function processEmailQueue(campaignId, account) {
    // v12.44.852 (P8): UN transport con pool por campaña (antes uno nuevo por correo y sin close:
    // fuga de sockets). Se crea perezosamente y se cierra al terminar.
    let transporter = null;
    const getTransporter = function() {
        if (!transporter) transporter = nodemailer.createTransport(Object.assign(
            { pool: true, maxConnections: 3, maxMessages: 200 },
            getSmtpConfig(account)
        ));
        return transporter;
    };
    const closeTransporter = function() { try { if (transporter) transporter.close(); } catch (_) {} transporter = null; };
    const processNext = async () => {
        // Verificar si la campaña sigue en envío
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(campaignId);
        if (!campaign || campaign.status !== 'SENDING') {
            logger.info(`[EMAIL] Campaign ${campaignId} stopped`);
            closeTransporter();
            return;
        }
        
        // Obtener siguiente email pendiente
        const item = getEmailDb().prepare(`
            SELECT * FROM email_queue 
            WHERE campaign_id = ? AND status = 'PENDING' 
            ORDER BY created_at ASC LIMIT 1
        `).get(campaignId);
        
        if (!item) {
            // No hay más emails pendientes, marcar como completado
            closeTransporter();
            const now = new Date().toISOString();
            getEmailDb().prepare(`
                UPDATE email_campaigns SET status = 'SENT', completed_at = ?, updated_at = ? WHERE id = ?
            `).run(now, now, campaignId);
            logger.info(`[EMAIL] Campaign ${campaignId} completed`);
            return;
        }
        
        // Marcar como procesando
        getEmailDb().prepare('UPDATE email_queue SET status = ? WHERE id = ?').run('PROCESSING', item.id);
        
        try {
            // Parsear datos del destinatario
            const recipientData = JSON.parse(item.recipient_data || '{}');
            
            // Reemplazar variables en contenido
            const processedSubject = replaceTemplateVariables(item.subject, recipientData);
            // v12.44.854 (auditoría 2026-12-28, F3): versión segura — escapa los valores del invitado
            // (nombre, organización...) con entidades HTML salvo las variables HTML por diseño
            // (qr_code, botones, enlaces; ver TEMPLATE_HTML_VARS). El asunto es texto plano y
            // conserva el reemplazo original.
            const processedHtml = replaceTemplateVariablesSafe(item.body_html, recipientData);
            
            // Enviar email
            const transporter = getTransporter(); // v12.44.852 (P8): pool por campaña
            
            const mailOptions = {
                from: `"${account.sender_name || account.name}" <${account.sender_email || account.smtp_user}>`,
                to: item.recipient_email,
                subject: processedSubject,
                html: processedHtml
            };
            
            await transporter.sendMail(mailOptions);
            
            // Marcar como enviado
            getEmailDb().prepare(`
                UPDATE email_queue SET status = 'SENT', processed_at = ? WHERE id = ?
            `).run(new Date().toISOString(), item.id);
            
            // Actualizar contadores
            getEmailDb().prepare(`
                UPDATE email_campaigns SET sent_count = sent_count + 1 WHERE id = ?
            `).run(campaignId);
            
            // Registrar log
            getEmailDb().prepare(`
                INSERT INTO email_logs (id, campaign_id, account_id, recipient_email, recipient_name, subject, status, sent_at, created_at)
                VALUES (?, ?, ?, ?, ?, ?, 'SENT', ?, ?)
            `).run(uuidv4(), campaignId, account.id, item.recipient_email, recipientData.name || '', processedSubject, new Date().toISOString(), new Date().toISOString());
            
            // Actualizar contador de la cuenta
            getEmailDb().prepare('UPDATE email_accounts SET emails_sent_today = emails_sent_today + 1 WHERE id = ?').run(account.id);
            
            // Continuar con el siguiente (rate limiting: 1 email por segundo)
            setTimeout(processNext, 1000);
            
        } catch (error) {
            logger.error(`[EMAIL] Error sending to ${item.recipient_email}:`, error.message);
            
            // Incrementar intentos
            const newAttempts = item.attempts + 1;
            
            if (newAttempts >= item.max_attempts) {
                // Marcar como fallido
                getEmailDb().prepare(`
                    UPDATE email_queue SET status = 'FAILED', attempts = ?, error_message = ?, processed_at = ? WHERE id = ?
                `).run(newAttempts, error.message, new Date().toISOString(), item.id);
                
                getEmailDb().prepare(`
                    UPDATE email_campaigns SET failed_count = failed_count + 1 WHERE id = ?
                `).run(campaignId);
                
                // Registrar log de fallo
                getEmailDb().prepare(`
                    INSERT INTO email_logs (id, campaign_id, account_id, recipient_email, subject, status, error_message, created_at)
                    VALUES (?, ?, ?, ?, ?, 'FAILED', ?, ?)
                `).run(uuidv4(), campaignId, account.id, item.recipient_email, item.subject, error.message, new Date().toISOString());
            } else {
                // Programar reintento
                const nextRetry = new Date(Date.now() + 60000 * Math.pow(2, newAttempts)).toISOString();
                getEmailDb().prepare(`
                    UPDATE email_queue SET status = 'PENDING', attempts = ?, next_retry = ? WHERE id = ?
                `).run(newAttempts, nextRetry, item.id);
            }
            
            // Continuar con el siguiente
            setTimeout(processNext, 1000);
        }
    };
    
    // Iniciar procesamiento
    processNext();
}

// ============================================================
// ENDPOINTS ADICIONALES (v12.44.49)
// ============================================================

// GET /email/mailbox/attachment/:uid - Descargar adjunto de mensaje
router.get('/mailbox/attachment/:uid', async (req, res) => {
    try {
        // v12.44.846 (auditoría 2026-11-25, S11): solo cuentas de eventos del solicitante
        if (!assertMailAccount(req, res, req.query.account_id)) return;
        const { account_id, folder = 'INBOX', attachmentIndex } = req.query;
        const { uid } = req.params;
        
        if (!account_id) return res.status(400).json({ error: 'account_id requerido' });
        
        const account = getEmailDb().prepare('SELECT * FROM email_accounts WHERE id = ? AND is_active = 1').get(account_id);
        if (!account) return res.status(400).json({ error: 'Cuenta no disponible' });
        
        const cfg = getImapConfig(account);
        const client = new ImapFlow({
            host: cfg.host, port: cfg.port, secure: cfg.tls,
            auth: { user: cfg.user, pass: cfg.password },
            logger: false
        });
        
        try {
            await client.connect();
            let folderName = folder;
            if (folder !== 'INBOX' && !folder.startsWith('INBOX.')) folderName = 'INBOX.' + folder;
            const lock = await client.getMailboxLock(folderName);
            try {
                let rawEmail = null;
                for await (const msg of client.fetch(uid, { uid: true, source: true })) {
                    rawEmail = msg.source;
                }
                if (!rawEmail) throw new Error('Mensaje no encontrado');
                const parsed = await simpleParser(rawEmail);
                const attachments = parsed.attachments || [];
                const idx = parseInt(attachmentIndex) || 0;
                if (idx >= attachments.length) { res.json({ success: false, error: 'Adjunto no encontrado' }); return; }
                const att = attachments[idx];
                res.setHeader('Content-Disposition', 'attachment; filename="' + (att.filename || 'attachment') + '"');
                res.setHeader('Content-Type', att.contentType || 'application/octet-stream');
                res.send(att.content);
            } finally {
                lock.release();
                await client.logout();
            }
        } catch (err) {
            try { await client.logout(); } catch(e) {}
            res.json({ success: false, error: err.message });
        }
    } catch (error) {
        logger.error('Error downloading attachment:', error);
        res.status(500).json({ error: error.message });
    }
});

// POST /email/campaigns/:id/duplicate - Duplicar campaña
router.post('/campaigns/:id/duplicate', (req, res) => {
    try {
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!campaign) return res.status(404).json({ error: 'Campaña no encontrada' });
        
        const now = new Date().toISOString();
        const newId = uuidv4();
        const newName = `${campaign.name} (copia)`;
        
        getEmailDb().prepare(`
            INSERT INTO email_campaigns (id, event_id, account_id, name, subject, body_html, recipient_type, recipient_group_id, 
                status, scheduled_at, total_recipients, sent_count, failed_count, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, 0, 0, 0, ?, ?)
        `).run(newId, campaign.event_id, campaign.account_id, newName, campaign.subject, campaign.body_html, 
            campaign.recipient_type, campaign.recipient_group_id, campaign.scheduled_at, now, now);
        // v12.44.844 (auditoría Mailing): columnas REALES — group_id/send_type/total_count
        // no existen (son recipient_group_id/total_recipients): duplicar daba 500 SIEMPRE
        
        res.json({ success: true, id: newId, name: newName });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// POST /email/campaigns/:id/retry-failed - Reintentar emails fallidos
router.post('/campaigns/:id/retry-failed', (req, res) => {
    try {
        const campaign = getEmailDb().prepare('SELECT * FROM email_campaigns WHERE id = ?').get(req.params.id);
        if (!campaign) return res.status(404).json({ error: 'Campaña no encontrada' });
        
        const result = getEmailDb().prepare(`
            UPDATE email_queue SET status = 'PENDING', attempts = 0, error_message = NULL, next_retry = NULL 
            WHERE campaign_id = ? AND status = 'FAILED'
        `).run(req.params.id);
        
        if (result.changes > 0) {
            getEmailDb().prepare('UPDATE email_campaigns SET failed_count = failed_count - ? WHERE id = ?').run(result.changes, req.params.id);
        }
        
        res.json({ success: true, retried: result.changes });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// GET /email/campaigns/:id/export-logs - Exportar logs a CSV
router.get('/campaigns/:id/export-logs', (req, res) => {
    try {
        const logs = getEmailDb().prepare('SELECT * FROM email_logs WHERE campaign_id = ? ORDER BY created_at DESC').all(req.params.id);
        
        let csv = 'Email,Nombre,Asunto,Estado,Fecha,Error\n';
        // v12.44.854 (auditoría 2026-12-28, F7/M8): csvCell neutraliza fórmulas (= + - @, tab/salto tras
        // espacios) al abrir en Excel; se conserva además el escape de comillas existente.
        logs.forEach(log => {
            csv += `"${csvCell(log.recipient_email).replace(/"/g, '""')}","${csvCell(log.recipient_name || '').replace(/"/g, '""')}","${csvCell(log.subject || '').replace(/"/g, '""')}","${csvCell(log.status).replace(/"/g, '""')}","${csvCell(log.created_at).replace(/"/g, '""')}","${csvCell(log.error_message || '').replace(/"/g, '""')}"\n`;
        });
        
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="campaign-${req.params.id}-logs.csv"`);
        res.send('\ufeff' + csv); // BOM for Excel
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// POST /email/templates/seed-all - Crear las 12 plantillas de la guía
router.post('/templates/seed-all', (req, res) => {
    try {
        // v12.44.854 (auditoría 2026-12-28, F2): crear las plantillas del sistema es operación global
        // (filas con event_id NULL): solo ADMIN.
        if (req.userRole !== 'ADMIN') {
            return res.status(403).json({ error: 'Solo el administrador puede crear las plantillas del sistema' });
        }
        const templates = [
            { id: uuidv4(), name: 'Invitación', subject: 'Estás invitado a {{event_name}}', category: 'invitacion', is_system: 1 },
            { id: uuidv4(), name: 'Recordatorio 7 días', subject: 'Recordatorio: {{event_name}} es en 7 días', category: 'recordatorio', is_system: 1 },
            { id: uuidv4(), name: 'Recordatorio 3 días', subject: '{{event_name}} - Recordatorio en 3 días', category: 'recordatorio', is_system: 1 },
            { id: uuidv4(), name: 'Recordatorio 1 día', subject: 'Mañana es {{event_name}} - No olvides confirmar', category: 'recordatorio', is_system: 1 },
            { id: uuidv4(), name: 'Recordatorio Horas', subject: '{{event_name}} - Hoy a las {{event_time}}', category: 'recordatorio', is_system: 1 },
            { id: uuidv4(), name: 'Confirmación Asistencia', subject: 'Confirmación - {{event_name}}', category: 'confirmacion', is_system: 1 },
            { id: uuidv4(), name: 'Rechazo Asistencia', subject: 'Entendido - {{event_name}}', category: 'general', is_system: 1 },
            { id: uuidv4(), name: 'Cambio de Fecha', subject: 'Actualización: {{event_name}} ha cambiado de fecha', category: 'general', is_system: 1 },
            { id: uuidv4(), name: 'Cambio de Ubicación', subject: 'Actualización: {{event_name}} - Nuevo lugar', category: 'general', is_system: 1 },
            { id: uuidv4(), name: 'Cancelación Evento', subject: 'Cancelación: {{event_name}}', category: 'general', is_system: 1 },
            { id: uuidv4(), name: 'Agradecimiento Post-Evento', subject: 'Gracias por asistir a {{event_name}}', category: 'general', is_system: 1 },
            { id: uuidv4(), name: 'Encuesta Post-Evento', subject: 'Cuéntanos tu experiencia - {{event_name}}', category: 'general', is_system: 1 }
        ];
        
        let created = 0;
        const now = new Date().toISOString();
        const baseHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>{{event_name}}</title></head><body style="margin:0;padding:0;font-family:'DM Sans',Arial,sans-serif;background-color:#f5f5f5;"><table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f5f5f5;"><tr><td align="center"><table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background-color:#ffffff;margin:20px auto;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.1);"><tr><td style="background:linear-gradient(135deg,#8b5cf6 0%,#7c4dff 100%);padding:30px;text-align:center;"><h1 style="color:#ffffff;margin:0;font-size:24px;">{{event_name}}</h1></td></tr><tr><td style="padding:40px 30px;color:#333333;"><p>{{content}}</p></td></tr><tr><td style="background-color:#f8f9fa;padding:25px;text-align:center;border-top:1px solid #e0e0e0;"><p style="margin:0 0 10px;color:#666666;font-size:13px;">{{event_name}}</p><p style="margin:0;color:#999999;font-size:12px;">© {{current_year}} Todos los derechos reservados</p></td></tr></table></td></tr></table></body></html>`;
        
        const contents = [
            '¡Hola {{guest_first_name}}!<br><br>Te encantará este evento.<br><br>📅 {{event_date}}<br>🕐 {{event_time}}<br>📍 {{event_location}}<br><br>{{event_description}}<br><br>¡Te esperamos!',
            '¡Hola {{guest_first_name}}!<br><br>Solo faltan 7 días para {{event_name}}!<br><br>📅 {{event_date}}<br>🕐 {{event_time}}<br>📍 {{event_location}}<br><br>¡Te esperamos con gusto!',
            '¡Hola {{guest_first_name}}!<br><br>Faltan solo 3 días para {{event_name}} 🎉<br><br>📅 {{event_date}}<br>🕐 {{event_time}}<br>📍 {{event_location}}<br><br>¡Nos vemos pronto!',
            '¡Hola {{guest_first_name}}!<br><br>¡Mañana es el gran día! {{event_name}}<br><br>📅 {{event_date}}<br>🕐 {{event_time}}<br>📍 {{event_location}}<br><br>¡Te esperamos mañana!',
            '¡Hola {{guest_first_name}}!<br><br>¡Hoy te vemos en {{event_name}}!<br><br>📍 {{event_location}}<br>🕐 {{event_time}}<br><br>Tu código QR de acceso: {{qr_code}}<br><br>¡Te esperamos!',
            '¡Hola {{guest_first_name}}!<br><br>¡Gracias por confirmar tu asistencia a {{event_name}}!<br><br>📅 {{event_date}}<br>🕐 {{event_time}}<br>📍 {{event_location}}<br><br>Tu código QR: {{qr_code}}<br><br>¡Hasta luego!',
            'Hola {{guest_first_name}},<br><br>Lamentamos que no puedas asistir a {{event_name}}.<br><br>Te informaremos sobre futuros eventos.<br><br>¡Gracias por tu respuesta!',
            'Hola {{guest_first_name}},<br><br>{{event_name}} ha cambiado de fecha.<br><br>📅 Nueva fecha: {{event_date}}<br>🕐 Nueva hora: {{event_time}}<br>📍 {{event_location}}<br><br>Por favor confirma con la nueva fecha.',
            'Hola {{guest_first_name}},<br><br>La ubicación de {{event_name}} ha cambiado.<br><br>📍 Nuevo lugar: {{event_location}}<br><br>Mantenemos la hora: {{event_time}}',
            'Hola {{guest_first_name}},<br><br>Lamentamos informarte que {{event_name}} ha sido cancelado.<br><br>Te reembolsaremos según las políticas del evento.<br><br>Disculpa las inconveniencias.',
            '¡Hola {{guest_first_name}}!<br><br>Gracias por acompañarnos en {{event_name}}.<br><br>Fue un placer compartir este momento contigo.<br><br>¡Nos vemos en el próximo evento!',
            '¡Hola {{guest_first_name}}!<br><br>Gracias por asistir a {{event_name}}.<br><br>Tu opinión es muy importante. Ayúdanos con tu retroalimentación.<br><br>{{botón_encuesta}}<br><br>¡Gracias por tu tiempo!'
        ];
        
        templates.forEach((t, i) => {
            const existing = getEmailDb().prepare('SELECT id FROM email_templates WHERE name = ?').get(t.name);
            if (!existing) {
                const html = baseHtml.replace('{{content}}', contents[i]);
                getEmailDb().prepare(`
                    INSERT INTO email_templates (id, name, subject, body_html, body_text, category, is_system, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
                `).run(t.id, t.name, t.subject, html, contents[i].replace(/<br>/g, '\n').replace(/<[^>]*>/g, ''), t.category, now, now);
                created++;
            }
        });
        
        res.json({ success: true, created, message: `${created} plantillas creadas` });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

module.exports = router;

// v12.44.854 (auditoría 2026-12-28, F9): se exponen funciones internas para las pruebas de
// hardening (tests/hardening-email-2026-12-28.test.js) sin montar rutas nuevas; el router
// sigue siendo el export principal, así que nada de lo que consume este módulo cambia.
module.exports.__emailInternals = {
    populateQueueForCampaign,
    replaceTemplateVariablesSafe,
    replaceTemplateVariables
};