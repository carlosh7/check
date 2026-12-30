/**
 * Promociones — Ruleta de la Fortuna (P1 — paridad AppSorteos — v12.44.833)
 *
 * Juego promocional con captura de leads: cada visitante deja su email, gira UNA vez
 * y recibe un premio/cupón por segmento. El anfitrión obtiene los leads y estadísticas.
 *
 * Seguridad configurable (paridad AppSorteos): máx. participaciones por email,
 * whitelist de emails, límite por dispositivo/IP.
 * Probabilidades: "limitar chances" (peso % por premio) y "limitar cantidades"
 * (stock por premio) — aquí SÍ aplica probabilidad porque NO es un sorteo entre
 * personas, es un juego individual (la ruleta de SORTEO sigue simétrica por orden
 * del dueño).
 *
 * Enlace compartido (política del dueño, igual que ruleta/quiz): los quizzes
 * publicados se EDITAN y controlan sin clave desde el enlace; auditado.
 *
 * @openapi
 * tags:
 *   - name: Fortunas
 *     description: Ruleta de la Fortuna promocional (leads + premios por segmento)
 *
 * /api/fortunas/events/{eventId}/fortunas:
 *   get:  { summary: Listar fortunas del evento, security: [{ BearerAuth: [] }] }
 *   post: { summary: Crear fortuna con plantilla por defecto, security: [{ BearerAuth: ['ADMIN','PRODUCTOR'] }] }
 * /api/fortunas/{id}:
 *   get:    { summary: Fortuna completa con premios, security: [{ BearerAuth: [] }] }
 *   put:    { summary: Actualizar (reemplaza premios si se envían), security: [{ BearerAuth: ['ADMIN','PRODUCTOR'] }] }
 *   delete: { summary: Eliminar, security: [{ BearerAuth: ['ADMIN','PRODUCTOR'] }] }
 * /api/fortunas/{id}/leads:      { summary: Participantes (leads), security: [{ BearerAuth: [] }] }
 * /api/fortunas/{id}/export-csv: { summary: Leads en CSV con BOM, security: [{ BearerAuth: [] }] }
 * /api/fortunas/{id}/qr:         { summary: QR del enlace de juego }
 * /api/fortunas/{id}/public-editor: { summary: Datos completos para el editor vía enlace (solo publicadas) }
 * /api/fortunas/{id}/public-config: { summary: Guardar desde el enlace (solo publicadas, auditado) }
 * /api/fortunas/{id}/public:    { summary: Datos de juego público (etiquetas de segmentos, sin valores) }
 * /api/fortunas/{id}/play:      { summary: Registrar lead + girar (devuelve el premio) }
 */
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../../database');
const { authMiddleware } = require('../middleware/auth');
const { logAction } = require('../security/audit');

const logger = require("../utils/logger");
const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');
// v12.44.854 (auditoría 2026-12-28, C3): enlace de edición con clave — las rutas de edición por
// enlace dejan de estar abiertas (cualquiera con el id reescribía premios): exigen sesión con
// acceso al evento o la clave de edición (header x-edit-key o query k, comparación tiempo constante).
const { hasEventAccess } = require('../utils/helpers');
const { verifyToken } = require('../security/jwt');
const crypto = require('crypto');
// v12.44.859 (auditoría 2026-12-28, M8): csvField neutraliza fórmulas CSV y entrecomilla
const { csvField } = require('../utils/csv-safe');

// ── helpers ──

function parseJsonSafe(str, fallback) {
    // JSON.parse(null) devuelve null (válido) — normalizar a fallback
    if (str == null) return fallback;
    try { const v = JSON.parse(str); return v || fallback; } catch (e) { return fallback; }
}

function getFortuna(id) {
    return db.prepare("SELECT * FROM fortunas WHERE id = ?").get(id);
}

function getPrizes(fortunaId) {
    return db.prepare("SELECT * FROM fortuna_prizes WHERE fortuna_id = ? ORDER BY order_index ASC").all(fortunaId);
}

// v12.44.854 (auditoría 2026-12-28, C3): filas antiguas sin edit_key — se genera y guarda la
// primera vez que se necesita (al pedir el enlace de edición o al validar una clave).
function ensureEditKey(row, table) {
    if (row.edit_key) return row.edit_key;
    const key = uuidv4();
    db.prepare("UPDATE " + table + " SET edit_key = ? WHERE id = ?").run(key, row.id);
    row.edit_key = key;
    return key;
}

// v12.44.854 (auditoría 2026-12-28, C3): comparación en tiempo constante de la clave de edición;
// longitudes distintas (en bytes) se rechazan sin comparar — timingSafeEqual exige buffers iguales.
function editKeyMatches(row, provided) {
    if (!row.edit_key || !provided) return false;
    const a = Buffer.from(String(row.edit_key), 'utf8');
    const b = Buffer.from(String(provided), 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

// v12.44.854 (auditoría 2026-12-28, C3): gate del enlace de edición. (a) sesión válida (Bearer
// verificado) con acceso al evento: vale aunque esté en borrador; (b) clave correcta (x-edit-key
// o ?k=): solo si está publicada (regla anterior). Sin ninguna de las dos → 403.
function canEditViaLink(req, row) {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
        const payload = verifyToken(auth.substring(7));
        if (payload && payload.userId && hasEventAccess(payload.userId, row.event_id, payload.role)) {
            return { ok: true, via: 'session' };
        }
    }
    const provided = (req.headers && req.headers['x-edit-key']) || req.query.k;
    if (provided && editKeyMatches(row, String(provided))) {
        return { ok: row.status === 'published', via: 'key' };
    }
    return { ok: false, via: null };
}

// plantilla por defecto (paridad AppSorteos: trae premios de ejemplo)
function defaultConfig() {
    return {
        language: 'es',
        texts: {
            title: '¡Gira la ruleta y gana!',
            description: '- Ingresa tu email para jugar.\n- Puedes girar la ruleta una vez.\n- ¡Buena suerte!',
            button: 'Probar Suerte',
            winTitle: 'Felicitaciones, ¡has ganado!',
            winDesc: 'Te contactaremos por email con instrucciones para entregarte tu premio. ¡Gracias por participar!',
            loseTitle: '¡Oh! Parece que has perdido',
            loseDesc: 'Lo sentimos, la ruleta de la suerte te ha fallado. ¡Gracias por participar!'
        },
        design: {
            bg_color: '#9d174d',
            text_color: '#ffffff',
            button_color: '#ec4899',
            pointer_color: '#22d3ee',
            border_color: '#ffffff',
            wheel_text_color: '#ffffff',
            segment_colors: ['#ec4899', '#f9a8d4', '#be185d', '#f472b6', '#9d174d', '#fbcfe8'],
            lines: 2,
            duration: 6,
            center_logo: null
        },
        form: { email: true, name: false, apellido: false, phone: false, consent_text: '' },
        security: { max_per_email: 1, allowed_emails: [], device_limit: 'off', device_max: 1 },
        limit_chances: false,
        limit_quantities: false,
        play_sounds: true,
        share_buttons: true,
        certificate: false,
        play_again_mode: 'auto',
        play_again_every: 3
    };
}

function defaultPrizes() {
    return [
        { type: 'cupon', label: '20% de descuento', value: 'SAVE20' },
        { type: 'sin_premio', label: '¡Sigue intentando!', value: '' },
        { type: 'premio', label: 'Premio sorpresa', value: '' },
        { type: 'sin_premio', label: '¡Casi casi!', value: '' },
        { type: 'cupon', label: 'Envío gratis', value: 'ENVIOGRATIS' },
        { type: 'sin_premio', label: '¡Suerte la próxima!', value: '' }
    ];
}

function sanitizePrizes(prizes) {
    if (!Array.isArray(prizes) || prizes.length < 2) return 'La ruleta necesita al menos 2 segmentos';
    if (prizes.length > 30) return 'Máximo 30 premios';
    for (const p of prizes) {
        if (!['sin_premio', 'premio', 'cupon', 'enlace'].includes(p.type)) return 'Tipo de premio inválido';
        if (!p.label || !String(p.label).trim()) return 'Toda sección necesita un texto';
        if (String(p.label).length > 60) return 'Los textos de sección no pueden superar 60 caracteres';
        if ((p.type === 'cupon' || p.type === 'enlace') && !String(p.value || '').trim()) {
            return 'Los cupones y enlaces necesitan su valor';
        }
        if (p.quantity != null && (isNaN(parseInt(p.quantity)) || parseInt(p.quantity) < 0)) return 'Cantidad inválida';
        if (p.chance != null && (isNaN(parseFloat(p.chance)) || parseFloat(p.chance) < 0 || parseFloat(p.chance) > 100)) return 'Chance inválida (0-100)';
    }
    return null;
}

function notifyViews(id) {
    db.prepare("UPDATE fortunas SET views = views + 1 WHERE id = ?").run(id);
    return db.prepare("SELECT views FROM fortunas WHERE id = ?").get(id).views;
}

// selección ponderada de premio (paridad AppSorteos: chances + cantidades)
function pickPrize(prizes, config) {
    const pool = prizes.filter(function(p) {
        if (config.limit_quantities && p.quantity != null && parseInt(p.quantity) <= 0) return false;
        return true;
    });
    if (!pool.length) return null;
    const weights = pool.map(function(p) {
        // v12.44.848 (auditoría 2026-11-25, N8): un premio con chance 0 (pensado para no salir nunca) caía en el caso por defecto
        // y recibía peso 1: con «100 %» frente a «0 %», el 0 % salía ~1 de cada 100 jugadas.
        if (config.limit_chances && p.chance != null) return Math.max(0, parseFloat(p.chance) || 0);
        return 1;
    });
    // Si todos los pesos son 0 (todo en 0 %), se reparte a partes iguales para no bloquear el juego
    if (weights.every(function(w) { return w === 0; })) return { prize: pool[Math.floor(Math.random() * pool.length)], indexInPool: 0 };
    const total = weights.reduce(function(a, b) { return a + b; }, 0);
    let r = Math.random() * total;
    for (let i = 0; i < pool.length; i++) {
        r -= weights[i];
        if (r <= 0) return { prize: pool[i], indexInPool: i };
    }
    return { prize: pool[pool.length - 1], indexInPool: pool.length - 1 };
}

// ── CRUD (anfitrión, JWT) ──

router.get('/events/:eventId/fortunas', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        const list = db.prepare("SELECT * FROM fortunas WHERE event_id = ? ORDER BY created_at DESC").all(req.params.eventId);
        list.forEach(function(f) {
            if (f.config_json) try { f.config = JSON.parse(f.config_json); } catch (e) {}
            f.prizeCount = db.prepare("SELECT COUNT(*) as c FROM fortuna_prizes WHERE fortuna_id = ?").get(f.id).c;
            const plays = db.prepare("SELECT COUNT(*) as c FROM fortuna_plays WHERE fortuna_id = ?").get(f.id);
            f.stats = { plays: plays ? plays.c : 0, views: f.views || 0 };
        });
        res.json(list);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/events/:eventId/fortunas', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const { name } = req.body || {};
        if (!name || !String(name).trim()) return res.status(400).json({ error: 'Nombre requerido' });
        if (String(name).length > 200) return res.status(400).json({ error: 'Nombre demasiado largo' });
        const id = uuidv4();
        const now = new Date().toISOString();
        // v12.44.854 (auditoría 2026-12-28, C3): toda fortuna nueva nace con su clave de edición
        db.prepare("INSERT INTO fortunas (id, event_id, name, config_json, status, edit_key, views, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, 0, ?, ?)").run(
            id, req.params.eventId, String(name).trim(), JSON.stringify(defaultConfig()), uuidv4(), now, now
        );
        const insert = db.prepare("INSERT INTO fortuna_prizes (id, fortuna_id, type, label, value, quantity, chance, order_index, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)");
        defaultPrizes().forEach(function(p, i) {
            insert.run(uuidv4(), id, p.type, p.label, p.value || null, i, now);
        });
        try { logAction(req, 'FORTUNA_CREATE', { fortunaId: id, name: String(name).trim() }); } catch (e) {}
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        if (f.config_json) try { f.config = JSON.parse(f.config_json); } catch (e) {}
        f.prizes = getPrizes(f.id).map(function(p, i) {
            return { id: p.id, type: p.type, label: p.label, value: p.value, quantity: p.quantity, chance: p.chance, orderIndex: i };
        });
        res.json(f);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        const { name, config, status, prizes } = req.body || {};
        if (name !== undefined && (!String(name).trim() || String(name).length > 200)) {
            return res.status(400).json({ error: 'Nombre inválido' });
        }
        if (status !== undefined && !['draft', 'published'].includes(status)) {
            return res.status(400).json({ error: 'Estado inválido' });
        }
        db.prepare("UPDATE fortunas SET name = COALESCE(?, name), config_json = COALESCE(?, config_json), status = COALESCE(?, status), updated_at = ? WHERE id = ?").run(
            name ? String(name).trim() : null,
            config ? JSON.stringify(config) : null,
            status || null,
            new Date().toISOString(), f.id
        );
        let err = null;
        if (Array.isArray(prizes)) {
            err = sanitizePrizes(prizes);
            if (!err) {
                const tx = db.transaction(function() {
                    db.prepare("DELETE FROM fortuna_prizes WHERE fortuna_id = ?").run(f.id);
                    const insert = db.prepare("INSERT INTO fortuna_prizes (id, fortuna_id, type, label, value, quantity, chance, order_index, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
                    prizes.forEach(function(p, i) {
                        insert.run(uuidv4(), f.id, p.type, String(p.label).trim(), p.value ? String(p.value).trim() : null,
                            p.quantity != null ? parseInt(p.quantity) : null,
                            p.chance != null ? parseFloat(p.chance) : null,
                            i, new Date().toISOString());
                    });
                });
                tx();
            }
        }
        if (err) return res.status(400).json({ error: err });
        try { logAction(req, 'FORTUNA_UPDATE', { fortunaId: f.id, prizes: Array.isArray(prizes) ? prizes.length : undefined }); } catch (e) {}
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        const tx = db.transaction(function() {
            db.prepare("DELETE FROM fortuna_plays WHERE fortuna_id = ?").run(f.id);
            db.prepare("DELETE FROM fortuna_prizes WHERE fortuna_id = ?").run(f.id);
            db.prepare("DELETE FROM fortunas WHERE id = ?").run(f.id);
        });
        tx();
        try { logAction(req, 'FORTUNA_DELETE', { fortunaId: f.id }); } catch (e) {}
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Leads y CSV ──

router.get('/:id/leads', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        const plays = db.prepare("SELECT id, email, name, apellido, phone, prize_label, prize_type, prize_value, created_at FROM fortuna_plays WHERE fortuna_id = ? ORDER BY created_at DESC").all(f.id);
        res.json(plays);
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:id/export-csv', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        const plays = db.prepare("SELECT email, name, apellido, phone, prize_label, prize_type, prize_value, created_at FROM fortuna_plays WHERE fortuna_id = ? ORDER BY created_at ASC").all(f.id);
        // BLOQUE RETIRADO (v12.44.859, M8): esc solo entrecomillaba y NO neutralizaba fórmulas
        // (= + - @ al inicio de la celda se ejecutan en Excel). Se usa csvField
        // (src/utils/csv-safe.js), que neutraliza y entrecomilla. Original conservado:
        // const esc = function(v) { const s = v == null ? '' : String(v); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
        let csv = '\uFEFFemail,nombre,apellido,telefono,premio,tipo,valor,fecha\n';
        plays.forEach(function(p) {
            csv += csvField(p.email) + ',' + csvField(p.name) + ',' + csvField(p.apellido) + ',' + csvField(p.phone) + ',' + csvField(p.prize_label) + ',' + csvField(p.prize_type) + ',' + csvField(p.prize_value) + ',' + csvField(p.created_at) + '\n';
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=fortuna_leads.csv');
        res.send(csv);
    } catch (err) {
        logger.error('[FORTUNA] CSV error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── QR del enlace de juego (self-hosted, paridad ruleta) ──

router.get('/:id/qr', async (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        const event = db.prepare("SELECT name FROM events WHERE id = ?").get(f.event_id);
        const slug = ((event && event.name) || 'evento').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
        const host = req.headers['x-forwarded-host'] || req.get('host') || '';
        const url = proto + '://' + host + '/' + slug + '/fortuna/' + f.id + '/jugar';
        const size = Math.min(Math.max(parseInt(req.query.size) || 300, 120), 800);
        const buf = await require('qrcode').toBuffer(url, { width: size, margin: 2, color: { dark: '#1a1a1a', light: '#ffffff' } });
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.send(buf);
    } catch (err) {
        logger.error('[FORTUNA] QR error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Enlace compartido ──
// v12.44.854 (auditoría 2026-12-28, C3): edición por enlace con clave. Se permite solo si (a) la
// petición trae sesión válida con acceso al evento (también en borrador) o (b) trae la clave de
// edición correcta (header x-edit-key o query k) y la promoción está publicada. Sin nada → 403.

// v12.44.854 (auditoría 2026-12-28, C3): enlace de edición del anfitrión — entrega la clave y la
// URL absoluta del editor (misma construcción que el QR de este archivo; slug = id del evento).
router.get('/:id/edit-link', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        if (!hasEventAccess(req.userId, f.event_id, req.userRole)) {
            return res.status(403).json({ error: 'No tienes acceso a este evento' });
        }
        const editKey = ensureEditKey(f, 'fortunas');
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
        const host = req.headers['x-forwarded-host'] || req.get('host') || '';
        const url = proto + '://' + host + '/' + f.event_id + '/fortuna/' + f.id + '?k=' + editKey;
        res.json({ success: true, editKey: editKey, url: url });
    } catch (err) {
        logger.error('[FORTUNA] Edit link error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

router.get('/:id/public-editor', (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        const edit = canEditViaLink(req, f);
        if (!edit.ok) {
            if (!edit.via) return res.status(403).json({ error: 'Se necesita la clave de edición de este enlace' });
            return res.status(403).json({ error: 'Solo las fortunas publicadas se abren desde el enlace' });
        }
        const event = db.prepare("SELECT id, name FROM events WHERE id = ?").get(f.event_id);
        res.json({
            id: f.id, event_id: f.event_id, event_name: event ? event.name : 'Evento',
            name: f.name, status: f.status, config: parseJsonSafe(f.config_json, {}),
            prizes: getPrizes(f.id).map(function(p, i) {
                return { id: p.id, type: p.type, label: p.label, value: p.value, quantity: p.quantity, chance: p.chance, orderIndex: i };
            }),
            views: f.views || 0
        });
    } catch (err) {
        logger.error('[FORTUNA] Public editor error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

router.put('/:id/public-config', (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        const edit = canEditViaLink(req, f);
        if (!edit.ok) {
            if (!edit.via) return res.status(403).json({ error: 'Se necesita la clave de edición de este enlace' });
            return res.status(403).json({ error: 'Solo las fortunas publicadas aceptan cambios desde el enlace' });
        }
        const { config, prizes } = req.body || {};
        if (config !== undefined) {
            if (typeof config !== 'object' || config === null || Array.isArray(config)) {
                return res.status(400).json({ error: 'config inválida' });
            }
            const json = JSON.stringify(config);
            if (json.length > 100000) return res.status(400).json({ error: 'Configuración demasiado grande' });
            db.prepare("UPDATE fortunas SET config_json = ?, updated_at = ? WHERE id = ?").run(json, new Date().toISOString(), f.id);
        }
        if (prizes !== undefined) {
            const err = sanitizePrizes(prizes);
            if (err) return res.status(400).json({ error: err });
            const tx = db.transaction(function() {
                db.prepare("DELETE FROM fortuna_prizes WHERE fortuna_id = ?").run(f.id);
                const insert = db.prepare("INSERT INTO fortuna_prizes (id, fortuna_id, type, label, value, quantity, chance, order_index, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
                prizes.forEach(function(p, i) {
                    insert.run(uuidv4(), f.id, p.type, String(p.label).trim(), p.value ? String(p.value).trim() : null,
                        p.quantity != null ? parseInt(p.quantity) : null,
                        p.chance != null ? parseFloat(p.chance) : null,
                        i, new Date().toISOString());
                });
            });
            tx();
        }
        try { logAction(req, 'FORTUNA_PUBLIC_SAVE', { fortunaId: f.id, prizes: Array.isArray(prizes) ? prizes.length : undefined }); } catch (e) {}
        res.json({ success: true });
    } catch (err) {
        logger.error('[FORTUNA] Public save error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// v12.44.854 (auditoría 2026-12-28, C3): sustituida por la versión con clave de edición (arriba); se conserva sin montar
// eslint-disable-next-line no-unused-vars
const legacyFortunaPublicEditorSinClave = (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        if (f.status !== 'published') return res.status(403).json({ error: 'Solo las fortunas publicadas se abren desde el enlace' });
        const event = db.prepare("SELECT id, name FROM events WHERE id = ?").get(f.event_id);
        res.json({
            id: f.id, event_id: f.event_id, event_name: event ? event.name : 'Evento',
            name: f.name, status: f.status, config: parseJsonSafe(f.config_json, {}),
            prizes: getPrizes(f.id).map(function(p, i) {
                return { id: p.id, type: p.type, label: p.label, value: p.value, quantity: p.quantity, chance: p.chance, orderIndex: i };
            }),
            views: f.views || 0
        });
    } catch (err) {
        logger.error('[FORTUNA] Public editor error:', err.message);
        res.status(500).json({ error: err.message });
    }
};

// v12.44.854 (auditoría 2026-12-28, C3): sustituida por la versión con clave de edición (arriba); se conserva sin montar
// eslint-disable-next-line no-unused-vars
const legacyFortunaPublicConfigSinClave = (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        if (f.status !== 'published') {
            return res.status(403).json({ error: 'Solo las fortunas publicadas aceptan cambios desde el enlace' });
        }
        const { config, prizes } = req.body || {};
        if (config !== undefined) {
            if (typeof config !== 'object' || config === null || Array.isArray(config)) {
                return res.status(400).json({ error: 'config inválida' });
            }
            const json = JSON.stringify(config);
            if (json.length > 100000) return res.status(400).json({ error: 'Configuración demasiado grande' });
            db.prepare("UPDATE fortunas SET config_json = ?, updated_at = ? WHERE id = ?").run(json, new Date().toISOString(), f.id);
        }
        if (prizes !== undefined) {
            const err = sanitizePrizes(prizes);
            if (err) return res.status(400).json({ error: err });
            const tx = db.transaction(function() {
                db.prepare("DELETE FROM fortuna_prizes WHERE fortuna_id = ?").run(f.id);
                const insert = db.prepare("INSERT INTO fortuna_prizes (id, fortuna_id, type, label, value, quantity, chance, order_index, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
                prizes.forEach(function(p, i) {
                    insert.run(uuidv4(), f.id, p.type, String(p.label).trim(), p.value ? String(p.value).trim() : null,
                        p.quantity != null ? parseInt(p.quantity) : null,
                        p.chance != null ? parseFloat(p.chance) : null,
                        i, new Date().toISOString());
                });
            });
            tx();
        }
        try { logAction(req, 'FORTUNA_PUBLIC_SAVE', { fortunaId: f.id, prizes: Array.isArray(prizes) ? prizes.length : undefined }); } catch (e) {}
        res.json({ success: true });
    } catch (err) {
        logger.error('[FORTUNA] Public save error:', err.message);
        res.status(500).json({ error: err.message });
    }
};

// ── Público: datos de juego (etiquetas de segmentos, NUNCA los valores/premios ocultos) ──

router.get('/:id/public', (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        if (f.status !== 'published') return res.status(403).json({ error: 'Esta promoción no está activa' });
        const views = notifyViews(f.id);
        const config = parseJsonSafe(f.config_json, {});
        const prizes = getPrizes(f.id);
        res.json({
            id: f.id,
            name: f.name,
            views: views,
            texts: config.texts || {},
            design: config.design || {},
            form: Object.assign({ email: true }, config.form || {}),
            security: { max_per_email: (config.security && config.security.max_per_email != null) ? config.security.max_per_email : 1 },
            play_sounds: config.play_sounds !== false,
            share_buttons: config.share_buttons === true,
            certificate: config.certificate === true,
            play_again: { mode: config.play_again_mode || 'auto', every: config.play_again_every || 3 },
            segments: prizes.map(function(p, i) { return { index: i, label: p.label }; })
        });
    } catch (err) {
        logger.error('[FORTUNA] Public error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Público: registrar lead + girar (una llamada atómica) ──

router.post('/:id/play', (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        if (f.status !== 'published') return res.status(403).json({ error: 'Esta promoción no está activa' });
        const config = parseJsonSafe(f.config_json, {});
        const sec = config.security || {};
        const email = String((req.body && req.body.email) || '').trim().toLowerCase();
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Ingresa un email válido' });
        // whitelist (paridad AppSorteos "Emails permitidos")
        const whitelist = (sec.allowed_emails || []).map(function(e) { return String(e).trim().toLowerCase(); }).filter(Boolean);
        if (whitelist.length && whitelist.indexOf(email) === -1) return res.status(403).json({ error: 'Este email no está en la lista de permitidos' });
        // máx. participaciones por email
        const maxEmail = sec.max_per_email != null ? parseInt(sec.max_per_email) : 1;
        const yaEmail = db.prepare("SELECT COUNT(*) as c FROM fortuna_plays WHERE fortuna_id = ? AND lower(email) = ?").get(f.id, email).c;
        if (yaEmail >= maxEmail) return res.status(403).json({ error: 'Ya participaste con este email' });
        // límite por dispositivo / IP
        const deviceId = String((req.body && req.body.deviceId) || '').slice(0, 64);
        const ip = req.ip || '';
        const dLimit = sec.device_limit || 'off';
        if (dLimit === 'browser' || dLimit === 'ip') {
            const dMax = sec.device_max != null ? parseInt(sec.device_max) : 1;
            const keyCol = dLimit === 'ip' ? 'ip' : 'device_id';
            const keyValue = dLimit === 'ip' ? ip : deviceId;
            if (keyValue) {
                const yaDev = db.prepare("SELECT COUNT(*) as c FROM fortuna_plays WHERE fortuna_id = ? AND " + keyCol + " = ?").get(f.id, keyValue).c;
                if (yaDev >= dMax) return res.status(403).json({ error: 'Ya participaste desde este dispositivo' });
            }
        }
        const prizes = getPrizes(f.id);
        if (!prizes.length) return res.status(400).json({ error: 'La ruleta no tiene secciones' });
        const picked = pickPrize(prizes, config);
        if (!picked) return res.status(400).json({ error: 'No quedan premios disponibles' });
        const prize = picked.prize;
        const playId = uuidv4();
        const now = new Date().toISOString();
        const tx = db.transaction(function() {
            db.prepare("INSERT INTO fortuna_plays (id, fortuna_id, email, name, apellido, phone, custom_json, prize_label, prize_type, prize_value, ip, device_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
                playId, f.id, email,
                String((req.body && req.body.name) || '').slice(0, 120) || null,
                String((req.body && req.body.apellido) || '').slice(0, 120) || null,
                String((req.body && req.body.phone) || '').slice(0, 40) || null,
                (req.body && req.body.consent) ? JSON.stringify({ consent: true }) : null,
                prize.label, prize.type,
                prize.type === 'cupon' || prize.type === 'enlace' ? (prize.value || null) : null,
                ip, deviceId || null, now
            );
            // limitar cantidades: descontar stock del premio ganado
            if (config.limit_quantities && prize.quantity != null) {
                db.prepare("UPDATE fortuna_prizes SET quantity = quantity - 1 WHERE id = ? AND quantity > 0").run(prize.id);
            }
        });
        tx();
        // índice del segmento ganador para la animación (posición entre TODAS las secciones)
        const segmentIndex = prizes.findIndex(function(p) { return p.id === prize.id; });
        const win = prize.type !== 'sin_premio';
        res.json({
            success: true,
            playId: playId,
            segmentIndex: segmentIndex,
            prize: {
                label: prize.label,
                type: prize.type,
                win: win,
                value: (prize.type === 'cupon' || prize.type === 'enlace') ? (prize.value || null) : null
            }
        });
    } catch (err) {
        logger.error('[FORTUNA] Play error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Público: comprobante PDF de una jugada ──

router.get('/:id/certificate', (req, res) => {
    try {
        const f = getFortuna(req.params.id);
        if (!f) return res.status(404).json({ error: 'Fortuna no encontrada' });
        const playId = String(req.query.play || '').trim();
        const play = db.prepare("SELECT * FROM fortuna_plays WHERE fortuna_id = ? AND id = ?").get(f.id, playId);
        if (!play) return res.status(404).json({ error: 'Jugada no encontrada' });
        const evento = db.prepare("SELECT name FROM events WHERE id = ?").get(f.event_id);
        const { jsPDF } = require('jspdf');
        const doc = new jsPDF();
        doc.setFontSize(20); doc.setTextColor(157, 23, 77);
        doc.text('Comprobante de Participacion', 14, 28);
        doc.setFontSize(12); doc.setTextColor(60);
        doc.text('Promocion: ' + f.name, 14, 40);
        doc.text('Evento: ' + (evento ? evento.name : 'N/A'), 14, 48);
        doc.setFontSize(11); doc.setTextColor(80);
        doc.text('Participante: ' + play.email, 14, 60);
        if (play.name) doc.text('Nombre: ' + play.name + (play.apellido ? ' ' + play.apellido : ''), 14, 68);
        doc.text('Resultado: ' + play.prize_label + ' (' + play.prize_type + ')', 14, play.name ? 76 : 68);
        const yCod = play.name ? 84 : 76;
        doc.setFontSize(13); doc.setTextColor(157, 23, 77);
        doc.text('Codigo: ' + play.id.slice(0, 8).toUpperCase(), 14, yCod);
        doc.setFontSize(9); doc.setTextColor(150);
        doc.text('Fecha: ' + (play.created_at || '').replace('T', ' ').slice(0, 19), 14, yCod + 10);
        doc.text('Powered by Check Pro', 14, 290);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename=comprobante_' + play.id.slice(0, 8) + '.pdf');
        res.send(Buffer.from(doc.output('arraybuffer')));
    } catch (err) {
        logger.error('[FORTUNA] Certificate error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
