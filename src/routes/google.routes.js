const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db, getEventConnection } = require('../../database'); // // v12.44.849 (auditoría 2026-11-25, I5): importación sin uso
const { authMiddleware } = require('../middleware/auth');
const { logAction } = require('../security/audit');
const { getValidId, getProducerGroups, castId } = require('../utils/helpers');
const crypto = require('crypto');
const { google } = require('googleapis');

const logger = require("../utils/logger");
// v12.44.863 (auditoría 2026-12-28, A40/A41): fechas de calendario y sellos «Generado» con la zona
// de la aplicación (antes America/Mexico_City fija y hora local del proceso)
const { fechasDeCalendario, formatearFechaHora } = require('../utils/fecha');
const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');

// v12.44.857 (auditoría 2026-12-28, R2-google): las rutas de cuentas de Google por grupo
// (/groups/:groupId/accounts) no comprobaban NADA sobre el grupo: un PRODUCTOR podía listar,
// renombrar o eliminar cuentas de una empresa ajena pasando su groupId. Este helper replica la
// semántica del assertGroupAccess de groups.routes.js (no está exportado y ese archivo no es
// editable en este paquete, así que se implementa aquí al lado, sin tocar el original):
// ADMIN pasa siempre; el resto debe pertenecer al grupo (group_users). Lanza un error con
// statusCode para que el handler responda 403.
function assertGroupAccess(req, groupId) {
    if (req.userRole === 'ADMIN') return true;
    const member = db.prepare("SELECT 1 FROM group_users WHERE group_id = ? AND user_id = ?").get(groupId, req.userId);
    if (!member) throw Object.assign(new Error('No perteneces a este grupo'), { statusCode: 403 });
    return true;
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function getSetting(key) {
    try {
        const row = db.prepare("SELECT setting_value FROM settings WHERE setting_key = ?").get(key);
        return row ? row.setting_value : '';
    } catch (e) {
        logger.error('[GOOGLE] getSetting error:', e.message);
        return '';
    }
}

function getOAuth2Client() {
    const clientId = getSetting('google_client_id');
    const clientSecret = getSetting('google_client_secret');
    const redirectUri = getSetting('google_redirect_uri');
    if (!clientId || !clientSecret || !redirectUri) return null;
    return new google.auth.OAuth2(clientId, clientSecret, redirectUri);
}


// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): utilidad para futuras integraciones; sin llamadores hoy
function getUserRefreshToken(userId) {
    const row = db.prepare("SELECT refresh_token FROM user_google_accounts WHERE user_id = ?").get(userId);
    return row ? row.refresh_token : null;
}

function getOAuthWithToken(refreshToken) {
    const oauth2 = getOAuth2Client();
    if (!oauth2 || !refreshToken) return null;
    oauth2.setCredentials({ refresh_token: refreshToken });
    return oauth2;
}

function getAuthScope() {
    return [
        'https://www.googleapis.com/auth/spreadsheets',
        'https://www.googleapis.com/auth/drive.file',
        'https://www.googleapis.com/auth/calendar.events'
    ];
}

function findBestAccount(event, userId) {
    if (event.google_account_id) {
        const groupAcc = db.prepare("SELECT id, refresh_token FROM group_google_accounts WHERE id = ?").get(event.google_account_id);
        if (groupAcc && groupAcc.refresh_token) return { type: 'group', id: groupAcc.id, refreshToken: groupAcc.refresh_token };
    }
    const userAcc = db.prepare("SELECT id, refresh_token FROM user_google_accounts WHERE user_id = ?").get(userId);
    if (userAcc && userAcc.refresh_token) return { type: 'user', id: userAcc.id, refreshToken: userAcc.refresh_token };
    return null;
}

async function ensureEventFolder(drive, event, _accountLabel) {
    if (event.google_folder_id) {
        try {
            await drive.files.get({ fileId: event.google_folder_id, fields: 'id' });
            return event.google_folder_id;
        } catch(e) { }
    }

    let groupName = 'Sin Empresa';
    if (event.group_id) {
        const grp = db.prepare("SELECT name FROM groups WHERE id = ?").get(event.group_id);
        if (grp) groupName = grp.name;
    }

    const eventName = event.name || 'Evento';

    // Buscar o crear carpeta raíz "Check Pro"
    let rootFolder
    const rootQuery = await drive.files.list({
        q: "name='Check Pro' and mimeType='application/vnd.google-apps.folder' and trashed=false",
        fields: 'files(id, name)', pageSize: 1
    });
    if (rootQuery.data.files.length > 0) {
        rootFolder = rootQuery.data.files[0].id;
    } else {
        const rootRes = await drive.files.create({
            resource: { name: 'Check Pro', mimeType: 'application/vnd.google-apps.folder' },
            fields: 'id'
        });
        rootFolder = rootRes.data.id;
    }

    // Buscar o crear carpeta del grupo
    let groupFolder
    const groupQuery = await drive.files.list({
        q: "name='" + groupName.replace(/'/g, "\\'") + "' and '" + rootFolder + "' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false",
        fields: 'files(id, name)', pageSize: 1
    });
    if (groupQuery.data.files.length > 0) {
        groupFolder = groupQuery.data.files[0].id;
    } else {
        const grpRes = await drive.files.create({
            resource: { name: groupName, mimeType: 'application/vnd.google-apps.folder', parents: [rootFolder] },
            fields: 'id'
        });
        groupFolder = grpRes.data.id;
    }

    // Buscar o crear carpeta del evento
    let eventFolderId = event.google_folder_id;
    if (eventFolderId) {
        try {
            const existing = await drive.files.get({ fileId: eventFolderId, fields: 'id' });
            if (existing) return eventFolderId;
        } catch(e) { }
    }

    const evtQuery = await drive.files.list({
        q: "name='" + eventName.replace(/'/g, "\\'") + "' and '" + groupFolder + "' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false",
        fields: 'files(id, name)', pageSize: 1
    });
    if (evtQuery.data.files.length > 0) {
        eventFolderId = evtQuery.data.files[0].id;
    } else {
        const evtRes = await drive.files.create({
            resource: { name: eventName, mimeType: 'application/vnd.google-apps.folder', parents: [groupFolder] },
            fields: 'id'
        });
        eventFolderId = evtRes.data.id;
    }

    db.prepare("UPDATE events SET google_folder_id = ? WHERE id = ?").run(eventFolderId, event.id);
    return eventFolderId;
}

async function uploadPdfToDrive(drive, folderId, filename, pdfBuffer) {
    const query = await drive.files.list({
        q: "name='" + filename.replace(/'/g, "\\'") + "' and '" + folderId + "' in parents and trashed=false",
        fields: 'files(id)', pageSize: 1
    });
    if (query.data.files.length > 0) {
        await drive.files.update({
            fileId: query.data.files[0].id,
            media: { body: pdfBuffer, mimeType: 'application/pdf' }
        });
        return query.data.files[0].id;
    }
    const res = await drive.files.create({
        resource: { name: filename, parents: [folderId] },
        media: { body: pdfBuffer, mimeType: 'application/pdf' },
        fields: 'id'
    });
    return res.data.id;
}

// ── Estado de configuración ──

router.get('/', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const clientId = getSetting('google_client_id');
        res.json({ configured: !!clientId });
    } catch (err) {
        logger.error('[GOOGLE] Status error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── OAuth: Iniciar autenticación para grupo ──

// v12.44.848 (auditoría 2026-11-25, S8): el "state" de OAuth viajaba como JSON sin firma y el callback es público: se confiaba en el
// userId / groupId que vinieran ahí, así que un atacante podía iniciar el enlace con SU cuenta de
// Google y un state apuntando a la cuenta de la víctima. Ahora el state va firmado con HMAC
// (GOOGLE_OAUTH_STATE_SECRET o JWT_SECRET) y caduca a los 10 minutos.
function oauthStateSecret() { return process.env.GOOGLE_OAUTH_STATE_SECRET || process.env.JWT_SECRET || ''; }
function signOauthState(payload) {
    const body = Buffer.from(JSON.stringify(Object.assign({}, payload, { ts: Date.now() }))).toString('base64url');
    return body + '.' + crypto.createHmac('sha256', oauthStateSecret()).update(body).digest('base64url');
}
function verifyOauthState(raw) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4000) return null;
    const dot = raw.lastIndexOf('.');
    if (dot <= 0) return null;
    const body = raw.slice(0, dot);
    const given = Buffer.from(raw.slice(dot + 1));
    const expected = Buffer.from(crypto.createHmac('sha256', oauthStateSecret()).update(body).digest('base64url'));
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    try {
        const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        if (!payload || typeof payload.ts !== 'number' || Date.now() - payload.ts > 10 * 60 * 1000) return null;
        return payload;
    } catch (e) { return null; }
}

router.get('/auth', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const oauth2 = getOAuth2Client();
        if (!oauth2) return res.status(400).json({ error: 'Google OAuth no configurado.' });

        const groupId = req.query.group_id;
        const label = req.query.label || 'Mi cuenta Google';
        if (!groupId) return res.status(400).json({ error: 'group_id requerido' });
        // // v12.44.848 (auditoría 2026-11-25, S8): un PRODUCTOR solo enlaza Google a un grupo al que pertenece
        if (req.userRole !== 'ADMIN' && !getProducerGroups(req.userId).includes(groupId)) return res.status(403).json({ error: 'No perteneces a este grupo' });

        const state = signOauthState({ type: 'group', groupId: groupId, label: label, userId: req.userId });
        const authUrl = oauth2.generateAuthUrl({
            access_type: 'offline',
            scope: getAuthScope(),
            prompt: 'consent',
            state: state
        });
        res.json({ url: authUrl });
    } catch (err) {
        logger.error('[GOOGLE] Auth error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── OAuth: Iniciar autenticación para usuario personal ──

router.get('/user/auth', authMiddleware(), (req, res) => {
    try {
        const oauth2 = getOAuth2Client();
        if (!oauth2) return res.status(400).json({ error: 'Google OAuth no configurado.' });

        const state = signOauthState({ type: 'user', userId: req.userId });
        const authUrl = oauth2.generateAuthUrl({
            access_type: 'offline',
            scope: getAuthScope(),
            prompt: 'consent',
            state: state
        });
        res.json({ url: authUrl });
    } catch (err) {
        logger.error('[GOOGLE] User auth error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── OAuth: Estado de la cuenta personal ──

router.get('/user/status', authMiddleware(), (req, res) => {
    try {
        const acc = db.prepare("SELECT id, google_email, created_at FROM user_google_accounts WHERE user_id = ?").get(req.userId);
        if (acc) {
            res.json({ connected: true, email: acc.google_email, connectedAt: acc.created_at });
        } else {
            res.json({ connected: false });
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ── OAuth: Desconectar cuenta personal ──

router.delete('/user/disconnect', authMiddleware(), (req, res) => {
    try {
        const acc = db.prepare("SELECT * FROM user_google_accounts WHERE user_id = ?").get(req.userId);
        if (acc && acc.refresh_token) {
            try {
                const oauth2 = getOAuth2Client();
                if (oauth2) oauth2.revokeToken(acc.refresh_token).catch(function() {});
            } catch(e) {}
        }
        db.prepare("DELETE FROM user_google_accounts WHERE user_id = ?").run(req.userId);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ── OAuth: Callback unificado ──

router.get('/callback', async (req, res) => {
    try {
        const code = req.query.code;
        const state = verifyOauthState(req.query.state);
        if (!state) return res.status(400).send('Enlace de autorizacion invalido o caducado. Vuelve a intentarlo desde la aplicacion.');
        if (!code) return res.status(400).send('Código de autorización requerido');

        const oauth2 = getOAuth2Client();
        if (!oauth2) return res.status(400).send('OAuth no configurado');

        const token = await oauth2.getToken(code);
        const refreshToken = token.tokens.refresh_token;
        if (!refreshToken) return res.status(400).send('No se obtuvo refresh_token.');

        oauth2.setCredentials({ access_token: token.tokens.access_token });
        const oauth2Api = google.oauth2({ version: 'v2', auth: oauth2 });
        const userInfo = await oauth2Api.userinfo.get();
        const googleEmail = userInfo.data.email || '';

        if (state.type === 'user') {
            const existing = db.prepare("SELECT id FROM user_google_accounts WHERE user_id = ?").get(state.userId);
            if (existing) {
                db.prepare("UPDATE user_google_accounts SET google_email = ?, refresh_token = ?, updated_at = ? WHERE user_id = ?").run(googleEmail, refreshToken, new Date().toISOString(), state.userId);
            } else {
                db.prepare("INSERT INTO user_google_accounts (id, user_id, google_email, refresh_token) VALUES (?, ?, ?, ?)").run(uuidv4(), state.userId, googleEmail, refreshToken);
            }
            try { logAction(req, 'GOOGLE_USER_CONNECTED', { email: googleEmail }); } catch(e) {}
            res.send('<html><body style="background:#0f172a;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;font-family:sans-serif"><div style="text-align:center"><h2 style="color:#10b981">✅ Cuenta personal conectada</h2><p>' + escapeHtml(googleEmail) + '</p><p>Vinculada a tu perfil. Tus eventos se sincronizar&aacute;n autom&aacute;ticamente.</p><p>Puedes cerrar esta ventana.</p></div></body></html>');
        } else {
            const accountId = uuidv4();
            db.prepare("INSERT INTO group_google_accounts (id, group_id, label, google_email, refresh_token, created_by) VALUES (?, ?, ?, ?, ?, ?)").run(
                accountId, state.groupId, state.label, googleEmail, refreshToken, state.userId || null
            );
            try { logAction(req, 'GOOGLE_ACCOUNT_CONNECTED', { groupId: state.groupId, label: state.label, email: googleEmail }); } catch(e) {}
            res.send('<html><body style="background:#0f172a;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;font-family:sans-serif"><div style="text-align:center"><h2 style="color:#10b981">✅ Cuenta conectada</h2><p>Cuenta ' + escapeHtml(googleEmail) + ' vinculada al grupo.</p><p>Puedes cerrar esta ventana.</p></div></body></html>');
        }
    } catch (err) {
        logger.error('[GOOGLE] Callback error:', err.message);
        res.status(500).send('Error al conectar: ' + err.message);
    }
});

// ── CRUD: Listar cuentas de un grupo ──

// v12.44.857 (auditoría 2026-12-28, R2-google): antes listaba las cuentas de CUALQUIER groupId
// sin comprobar pertenencia. Ahora: id de grupo inválido → 400; PRODUCTOR sin pertenencia al
// grupo → 403 (assertGroupAccess); ADMIN sin cambios. El formato de la respuesta exitosa no varía.
router.get('/groups/:groupId/accounts', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const groupId = castId('groups', req.params.groupId);
        if (!groupId) return res.status(400).json({ error: 'ID de grupo inválido' });
        assertGroupAccess(req, groupId);
        const accounts = db.prepare("SELECT id, group_id, label, google_email, created_at, updated_at FROM group_google_accounts WHERE group_id = ? ORDER BY created_at DESC").all(groupId);
        res.json(accounts);
    } catch (err) {
        if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
        logger.error('[GOOGLE] Error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// v12.44.857 (auditoría 2026-12-28, R2-google): handler original de GET /groups/:groupId/accounts,
// sin comprobación de grupo ni de formato (un PRODUCTOR veía cuentas de empresas ajenas pasando
// su groupId). Se conserva sin montar (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function listGroupAccountsLegacy(req, res) {
    try {
        const accounts = db.prepare("SELECT id, group_id, label, google_email, created_at, updated_at FROM group_google_accounts WHERE group_id = ? ORDER BY created_at DESC").all(req.params.groupId);
        res.json(accounts);
    } catch (err) {
        logger.error('[GOOGLE] Error:', err.message);
        res.status(500).json({ error: err.message });
    }
}

// ── CRUD: Actualizar etiqueta ──

// v12.44.857 (auditoría 2026-12-28, R2-google): antes permitía renombrar cuentas de un grupo
// ajeno con solo conocer los ids. Ahora: id de grupo inválido → 400; PRODUCTOR sin pertenencia
// al grupo → 403; ADMIN sin cambios. La respuesta exitosa no varía.
router.put('/groups/:groupId/accounts/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const groupId = castId('groups', req.params.groupId);
        if (!groupId) return res.status(400).json({ error: 'ID de grupo inválido' });
        assertGroupAccess(req, groupId);
        const label = (req.body.label || '').trim();
        if (!label) return res.status(400).json({ error: 'Etiqueta requerida' });
        db.prepare("UPDATE group_google_accounts SET label = ?, updated_at = ? WHERE id = ? AND group_id = ?").run(label, new Date().toISOString(), req.params.id, groupId);
        res.json({ success: true });
    } catch (err) {
        if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
        res.status(500).json({ error: err.message });
    }
});

// v12.44.857 (auditoría 2026-12-28, R2-google): handler original de PUT /groups/:groupId/accounts/:id,
// sin comprobación de grupo (permitía renombrar cuentas de empresas ajenas). Se conserva sin
// montar (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function updateGroupAccountLegacy(req, res) {
    try {
        const label = (req.body.label || '').trim();
        if (!label) return res.status(400).json({ error: 'Etiqueta requerida' });
        db.prepare("UPDATE group_google_accounts SET label = ?, updated_at = ? WHERE id = ? AND group_id = ?").run(label, new Date().toISOString(), req.params.id, req.params.groupId);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
}

// ── CRUD: Eliminar cuenta (revocar token) ──

// v12.44.857 (auditoría 2026-12-28, R2-google): antes permitía ELIMINAR la cuenta Google de una
// empresa ajena (y desvincular sus eventos) con solo conocer los ids. Ahora: id de grupo
// inválido → 400; PRODUCTOR sin pertenencia al grupo → 403; ADMIN sin cambios. La lógica de
// revocación/borrado no varía.
router.delete('/groups/:groupId/accounts/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const groupId = castId('groups', req.params.groupId);
        if (!groupId) return res.status(400).json({ error: 'ID de grupo inválido' });
        assertGroupAccess(req, groupId);
        const account = db.prepare("SELECT * FROM group_google_accounts WHERE id = ? AND group_id = ?").get(req.params.id, groupId);
        if (!account) return res.status(404).json({ error: 'Cuenta no encontrada' });

        // Intentar revocar token en Google
        if (account.refresh_token) {
            try {
                const oauth2 = getOAuth2Client();
                if (oauth2) {
                    oauth2.revokeToken(account.refresh_token).catch(function() {});
                }
            } catch(e) {}
        }

        // Desvincular eventos que usan esta cuenta
        db.prepare("UPDATE events SET google_account_id = NULL, google_auto_sync_mode = 'manual' WHERE google_account_id = ?").run(req.params.id);
        db.prepare("DELETE FROM group_google_accounts WHERE id = ?").run(req.params.id);

        try { logAction(req, 'GOOGLE_ACCOUNT_DISCONNECTED', { groupId: groupId, email: account.google_email }); } catch(e) {}

        res.json({ success: true });
    } catch (err) {
        if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
        logger.error('[GOOGLE] Delete error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// v12.44.857 (auditoría 2026-12-28, R2-google): handler original de DELETE /groups/:groupId/accounts/:id,
// sin comprobación de grupo (permitía borrar cuentas de empresas ajenas). Se conserva sin montar
// (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function deleteGroupAccountLegacy(req, res) {
    try {
        const account = db.prepare("SELECT * FROM group_google_accounts WHERE id = ? AND group_id = ?").get(req.params.id, req.params.groupId);
        if (!account) return res.status(404).json({ error: 'Cuenta no encontrada' });

        // Intentar revocar token en Google
        if (account.refresh_token) {
            try {
                const oauth2 = getOAuth2Client();
                if (oauth2) {
                    oauth2.revokeToken(account.refresh_token).catch(function() {});
                }
            } catch(e) {}
        }

        // Desvincular eventos que usan esta cuenta
        db.prepare("UPDATE events SET google_account_id = NULL, google_auto_sync_mode = 'manual' WHERE google_account_id = ?").run(req.params.id);
        db.prepare("DELETE FROM group_google_accounts WHERE id = ?").run(req.params.id);

        try { logAction(req, 'GOOGLE_ACCOUNT_DISCONNECTED', { groupId: req.params.groupId, email: account.google_email }); } catch(e) {}

        res.json({ success: true });
    } catch (err) {
        logger.error('[GOOGLE] Delete error:', err.message);
        res.status(500).json({ error: err.message });
    }
}

// ── Exportar evento a Google Sheets + PDFs en carpeta Drive ──

router.post('/events/:eventId/export', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), async (req, res) => {
    try {
        const eId = req.params.eventId;
        const event = db.prepare("SELECT * FROM events WHERE id = ?").get(eId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });

        let accountId = event.google_account_id;

        // Auto-asignar cuenta personal del creador si el evento no tiene cuenta
        if (!accountId) {
            const creatorAcc = db.prepare("SELECT id, refresh_token FROM user_google_accounts WHERE user_id = ?").get(event.user_id || req.userId);
            if (creatorAcc && creatorAcc.refresh_token) {
                accountId = creatorAcc.id;
                db.prepare("UPDATE events SET google_account_id = ? WHERE id = ?").run(creatorAcc.id, eId);
                event.google_account_id = creatorAcc.id;
            }
        }

        if (!accountId) return res.status(400).json({ error: 'Este evento no tiene una cuenta Google asignada. Conecta una cuenta en tu Perfil o asigna una en la configuración del evento.' });

        let refreshToken = null;
        let accountLabel = 'Cuenta';
        // Buscar en cuentas de grupo primero
        const groupAcc = db.prepare("SELECT refresh_token, label FROM group_google_accounts WHERE id = ?").get(accountId);
        if (groupAcc && groupAcc.refresh_token) {
            refreshToken = groupAcc.refresh_token;
            accountLabel = groupAcc.label || 'Cuenta de grupo';
        } else {
            // Buscar en cuenta personal del usuario
            const userAcc = db.prepare("SELECT refresh_token, google_email FROM user_google_accounts WHERE id = ?").get(accountId);
            if (userAcc && userAcc.refresh_token) {
                refreshToken = userAcc.refresh_token;
                accountLabel = userAcc.google_email || 'Cuenta personal';
            }
        }

        if (!refreshToken) return res.status(400).json({ error: 'Cuenta Google no válida o token expirado' });

        const oauth2 = getOAuthWithToken(refreshToken);
        if (!oauth2) return res.status(400).json({ error: 'Error de autenticación Google' });

        const sheets = google.sheets({ version: 'v4', auth: oauth2 });
        const drive = google.drive({ version: 'v3', auth: oauth2 });
        const eventName = event.name || 'Evento sin nombre';
        const targetDb = getEventConnection(eId) || db;

        // Asegurar carpeta del evento en Drive
        const folderId = await ensureEventFolder(drive, event, accountLabel);

        // ── 1. Exportar invitados a Sheets ──
        const guests = targetDb.prepare("SELECT name, email, organization, phone, gender, status, checked_in, checkin_time, category_id FROM guests WHERE event_id = ? ORDER BY name ASC").all(eId);
        const categories = {};
        try {
            const cats = targetDb.prepare("SELECT id, name FROM guest_categories").all();
            cats.forEach(function(c) { categories[c.id] = c.name; });
        } catch(e) {}

        const spreadsheetTitle = eventName + ' - Invitados';
        let spreadsheetId = null;

        try {
            const existingSheets = await drive.files.list({
                q: "name='" + spreadsheetTitle.replace(/'/g, "\\'") + "' and '" + folderId + "' in parents and trashed=false",
                fields: 'files(id)', pageSize: 1
            });
            if (existingSheets.data.files.length > 0) {
                spreadsheetId = existingSheets.data.files[0].id;
            }
        } catch(e) {}

        if (!spreadsheetId) {
            const createRes = await sheets.spreadsheets.create({
                resource: {
                    properties: { title: spreadsheetTitle },
                    sheets: [{ properties: { title: 'Invitados' } }]
                }
            });
            spreadsheetId = createRes.data.spreadsheetId;
            // Mover a la carpeta del evento
            try {
                await drive.files.update({
                    fileId: spreadsheetId,
                    addParents: folderId,
                    removeParents: 'root',
                    fields: 'id'
                });
            } catch(e) {}
        }

        const headers = ['Nombre', 'Email', 'Organización', 'Teléfono', 'Género', 'Estado', 'Check-in', 'Hora Check-in', 'Categoría'];
        const rows = guests.map(function(g) {
            return [g.name || '', g.email || '', g.organization || '', g.phone || '', g.gender || '', g.status || 'lead', g.checked_in ? 'Sí' : 'No', g.checkin_time || '', categories[g.category_id] || ''];
        });

        await sheets.spreadsheets.values.clear({ spreadsheetId: spreadsheetId, range: 'Invitados!A:I' });
        await sheets.spreadsheets.values.update({
            spreadsheetId: spreadsheetId, range: 'Invitados!A1', valueInputOption: 'RAW',
            resource: { values: [headers].concat(rows) }
        });

        // ── 2. Exportar reporte PDF ──
        try {
            const { jsPDF } = require('jspdf');
            const autoTable = require('jspdf-autotable').default;
            const doc = new jsPDF();

            const total = guests.length;
            const checkedIn = guests.filter(function(g) { return g.checked_in; }).length;
            const conversionRate = total > 0 ? Math.round((checkedIn / total) * 100) : 0;

            doc.setFontSize(22); doc.setTextColor(124, 58, 237);
            doc.text('Reporte del Evento', 14, 30);
            doc.setFontSize(12); doc.setTextColor(60);
            doc.text(eventName, 14, 40);
            doc.setFontSize(10); doc.setTextColor(100);
            // BLOQUE RETIRADO (v12.44.863, A40): new Date().toLocaleString() pintaba con la zona del
            // proceso (UTC en producción): el sello iba 5 horas atrasado. Ahora usa la zona de la app.
            // doc.text('Generado: ' + new Date().toLocaleString(), 14, 48);
            doc.text('Generado: ' + formatearFechaHora(), 14, 48);

            doc.setFontSize(16); doc.setTextColor(0);
            doc.text('Resumen', 14, 68);
            autoTable(doc, {
                startY: 74, head: [['Métrica', 'Valor']],
                body: [['Total invitados', String(total)], ['Check-ins', String(checkedIn)], ['Pendientes', String(total - checkedIn)], ['Tasa de conversión', conversionRate + '%']],
                theme: 'grid', headStyles: { fillColor: [124, 58, 237] }
            });

            if (guests.length > 0) {
                if (doc.lastAutoTable.finalY + 20 > 250) doc.addPage();
                doc.setFontSize(16); doc.setTextColor(0);
                doc.text('Invitados', 14, (doc.lastAutoTable?.finalY || 74) + 20);
                autoTable(doc, {
                    startY: (doc.lastAutoTable?.finalY || 74) + 26,
                    head: [['Nombre', 'Email', 'Estado', 'Asistió']],
                    body: guests.map(function(g) { return [g.name || '-', g.email || '-', g.status || 'lead', g.checked_in ? 'Sí' : 'No']; }),
                    theme: 'striped', headStyles: { fillColor: [124, 58, 237] }, styles: { fontSize: 8 }
                });
            }

            await uploadPdfToDrive(drive, folderId, eventName + ' - Reporte.pdf', Buffer.from(doc.output('arraybuffer')));
        } catch(pdfErr) {
            logger.error('[GOOGLE] PDF report error:', pdfErr.message);
        }

        // ── 3. Exportar gafetes PDF ──
        try {
            const QRCode = require('qrcode');
            const { jsPDF: JsPDF2 } = require('jspdf');
            const doc2 = new JsPDF2({ orientation: 'portrait', unit: 'mm', format: 'a4' });
            const pageW = 210, margin = 10, cols = 2, rowsPerPage = 3;
            const cardW = (pageW - margin * 3) / cols, cardH = 85;

            const badgeGuests = targetDb.prepare("SELECT * FROM guests WHERE event_id = ? ORDER BY name ASC").all(eId);
            for (let i = 0; i < badgeGuests.length; i++) {
                const g = badgeGuests[i];
                if (i > 0 && i % (cols * rowsPerPage) === 0) doc2.addPage();
                const pos = i % (cols * rowsPerPage);
                const col = pos % cols;
                const row = Math.floor(pos / cols);
                const x = margin + col * (cardW + margin);
                const y = margin + row * (cardH + margin);
                doc2.setDrawColor(124, 58, 237); doc2.setLineWidth(0.5);
                doc2.rect(x, y, cardW, cardH);
                doc2.setFontSize(8); doc2.setTextColor(100);
                doc2.text(eventName, x + 3, y + 6);
                doc2.setFontSize(14); doc2.setTextColor(0);
                doc2.text(g.name || 'Sin nombre', x + 3, y + 18);
                doc2.setFontSize(9); doc2.setTextColor(80);
                if (g.organization) doc2.text(g.organization, x + 3, y + 26);
                if (g.qr_token) {
                    try {
                        const qrDataUrl = await QRCode.toDataURL(g.qr_token, { width: 80, margin: 1 });
                        doc2.addImage(qrDataUrl, 'PNG', x + cardW - 45, y + 25, 40, 40);
                    } catch(_) {}
                }
                doc2.setFontSize(7); doc2.setTextColor(150);
                doc2.text('Check Pro', x + 3, y + cardH - 3);
            }

            await uploadPdfToDrive(drive, folderId, eventName + ' - Gafetes.pdf', Buffer.from(doc2.output('arraybuffer')));
        } catch(badgeErr) {
            logger.error('[GOOGLE] Badges PDF error:', badgeErr.message);
        }

        // Actualizar sync
        db.prepare("UPDATE events SET google_last_sync_at = ? WHERE id = ?").run(new Date().toISOString(), eId);
        try { logAction(req, 'GOOGLE_SHEETS_EXPORT', { eventId: eId, eventName: eventName, guestCount: guests.length, folderId: folderId }); } catch(e) {}

        res.json({ success: true, folderUrl: 'https://drive.google.com/drive/folders/' + folderId, guestCount: guests.length });
    } catch (err) {
        logger.error('[GOOGLE] Export error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── Importar desde Google Sheets ──

// v12.44.857 (auditoría 2026-12-28, R2-google): dos arreglos sobre la ruta original:
//   1) castId del eventId (400 si el formato es inválido; antes se usaba el valor crudo).
//   2) CAUSA RAÍZ del catch "Token expirado": buscaba la cuenta con el ID DEL EVENTO
//      ("SELECT id FROM group_google_accounts WHERE id = req.params.eventId"), comparando un id
//      de evento con el id de una cuenta de grupo — nunca encontraba la cuenta correcta y el
//      token vencido quedaba sin invalidar. Ahora se lee events.google_account_id del evento y,
//      si esa cuenta es de grupo, se le anula el refresh_token. Si el evento no tiene cuenta
//      vinculada no se toca nada (la ruta ya responde antes de forma limpia con 400).
router.post('/events/:eventId/import', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), async (req, res) => {
    try {
        const eId = castId('events', req.params.eventId);
        if (!eId) return res.status(400).json({ error: 'ID de evento inválido' });
        const event = db.prepare("SELECT * FROM events WHERE id = ?").get(eId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });

        const accountId = event.google_account_id;
        if (!accountId) return res.status(400).json({ error: 'No hay cuenta asignada' });
        const account = db.prepare("SELECT * FROM group_google_accounts WHERE id = ?").get(accountId);
        if (!account || !account.refresh_token) return res.status(400).json({ error: 'Token expirado' });

        const oauth2 = getOAuth2Client();
        if (!oauth2) return res.status(400).json({ error: 'OAuth no configurado' });
        oauth2.setCredentials({ refresh_token: account.refresh_token });

        const sheets = google.sheets({ version: 'v4', auth: oauth2 });

        // Buscar el spreadsheet del evento
        (event.name || 'Evento') + ' - Check Pro';
        const spreadsheetId = req.body.spreadsheet_id || account.spreadsheet_id;
        if (!spreadsheetId) return res.status(400).json({ error: 'No hay spreadsheet vinculado. Exporta primero.' });

        const sheetRes = await sheets.spreadsheets.values.get({
            spreadsheetId: spreadsheetId,
            range: 'Invitados!A:I'
        }).catch(function(err) {
            if (err.message && err.message.includes('Token')) { throw new Error('Token expirado'); }
            throw err;
        });

        const rows = sheetRes.data.values || [];
        if (rows.length <= 1) return res.json({ imported: 0, message: 'No hay datos para importar' });

        const targetDb = getEventConnection(eId) || db;
        const headers = rows[0];
        const nameIdx = headers.indexOf('Nombre');
        const emailIdx = headers.indexOf('Email');
        const orgIdx = headers.indexOf('Organización');
        const phoneIdx = headers.indexOf('Teléfono');

        if (nameIdx === -1 && emailIdx === -1) return res.status(400).json({ error: 'La hoja debe tener al menos columnas Nombre o Email' });

        const statusMap = { 'lead': 'lead', 'contactado': 'contacted', 'confirmado': 'confirmed', 'asistió': 'attended', 'Asistió': 'attended', 'Sí': 'attended', 'no interesado': 'not_interested' };

        let imported = 0;
        const insertGuest = targetDb.prepare("INSERT OR IGNORE INTO guests (id, event_id, name, email, organization, phone, status, qr_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");

        const insertMany = targetDb.transaction(function(dataRows) {
            for (let i = 1; i < dataRows.length; i++) {
                const row = dataRows[i];
                const name = row[nameIdx] || '';
                const email = (row[emailIdx] || '').toLowerCase().trim();
                if (!name && !email) continue;
                const org = orgIdx >= 0 ? (row[orgIdx] || '') : '';
                const phone = phoneIdx >= 0 ? (row[phoneIdx] || '') : '';
                let statusRaw = '';
                for (let j = 0; j < headers.length; j++) {
                    if (headers[j].toLowerCase() === 'estado' || headers[j].toLowerCase() === 'status') { statusRaw = (row[j] || '').toLowerCase().trim(); break; }
                }
                const status = statusMap[statusRaw] || 'lead';

                    const guestId = getValidId('guests');
                const qrToken = uuidv4();
                try {
                    insertGuest.run(guestId, eId, name, email, org, phone, status, qrToken);
                    imported++;
                } catch(e) {}
            }
        });

        insertMany(rows);
        db.prepare("UPDATE events SET google_last_sync_at = ? WHERE id = ?").run(new Date().toISOString(), eId);

        try { logAction(req, 'GOOGLE_SHEETS_IMPORT', { eventId: eId, imported: imported }); } catch(e) {}

        res.json({ success: true, imported: imported });
    } catch (err) {
        if (err.message === 'Token expirado') {
            // v12.44.857 (R2-google): la cuenta del evento vive en events.google_account_id
            // (el original comparaba el id del evento con el id de la cuenta: bug de causa raíz).
            // Solo se anula el token si esa cuenta es de grupo; si el evento no tiene cuenta
            // vinculada no hay nada que invalidar y se responde limpio con 401.
            try {
                const ev = db.prepare("SELECT google_account_id FROM events WHERE id = ?").get(req.params.eventId);
                const accId = ev ? ev.google_account_id : null;
                if (accId) {
                    const acc = db.prepare("SELECT id FROM group_google_accounts WHERE id = ?").get(accId);
                    if (acc) db.prepare("UPDATE group_google_accounts SET refresh_token = NULL WHERE id = ?").run(acc.id);
                }
            } catch (invErr) {
                logger.error('[GOOGLE] No se pudo invalidar el token expirado:', invErr.message);
            }
            return res.status(401).json({ error: 'Token expirado. Reconecta la cuenta.' });
        }
        logger.error('[GOOGLE] Import error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// v12.44.857 (auditoría 2026-12-28, R2-google): handler original de POST /events/:eventId/import.
// Se conserva SIN montar (regla no-borrar) por contener el bug del catch "Token expirado"
// (buscaba la cuenta de grupo con el id del EVENTO) y no castear el eventId. La versión activa
// es la de arriba.
// eslint-disable-next-line no-unused-vars
async function importEventLegacy(req, res) {
    try {
        const eId = req.params.eventId;
        const event = db.prepare("SELECT * FROM events WHERE id = ?").get(eId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });

        const accountId = event.google_account_id;
        if (!accountId) return res.status(400).json({ error: 'No hay cuenta asignada' });
        const account = db.prepare("SELECT * FROM group_google_accounts WHERE id = ?").get(accountId);
        if (!account || !account.refresh_token) return res.status(400).json({ error: 'Token expirado' });

        const oauth2 = getOAuth2Client();
        if (!oauth2) return res.status(400).json({ error: 'OAuth no configurado' });
        oauth2.setCredentials({ refresh_token: account.refresh_token });

        const sheets = google.sheets({ version: 'v4', auth: oauth2 });

        // Buscar el spreadsheet del evento
        (event.name || 'Evento') + ' - Check Pro';
        const spreadsheetId = req.body.spreadsheet_id || account.spreadsheet_id;
        if (!spreadsheetId) return res.status(400).json({ error: 'No hay spreadsheet vinculado. Exporta primero.' });

        const sheetRes = await sheets.spreadsheets.values.get({
            spreadsheetId: spreadsheetId,
            range: 'Invitados!A:I'
        }).catch(function(err) {
            if (err.message && err.message.includes('Token')) { throw new Error('Token expirado'); }
            throw err;
        });

        const rows = sheetRes.data.values || [];
        if (rows.length <= 1) return res.json({ imported: 0, message: 'No hay datos para importar' });

        const targetDb = getEventConnection(eId) || db;
        const headers = rows[0];
        const nameIdx = headers.indexOf('Nombre');
        const emailIdx = headers.indexOf('Email');
        const orgIdx = headers.indexOf('Organización');
        const phoneIdx = headers.indexOf('Teléfono');

        if (nameIdx === -1 && emailIdx === -1) return res.status(400).json({ error: 'La hoja debe tener al menos columnas Nombre o Email' });

        const statusMap = { 'lead': 'lead', 'contactado': 'contacted', 'confirmado': 'confirmed', 'asistió': 'attended', 'Asistió': 'attended', 'Sí': 'attended', 'no interesado': 'not_interested' };

        let imported = 0;
        const insertGuest = targetDb.prepare("INSERT OR IGNORE INTO guests (id, event_id, name, email, organization, phone, status, qr_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");

        const insertMany = targetDb.transaction(function(dataRows) {
            for (let i = 1; i < dataRows.length; i++) {
                const row = dataRows[i];
                const name = row[nameIdx] || '';
                const email = (row[emailIdx] || '').toLowerCase().trim();
                if (!name && !email) continue;
                const org = orgIdx >= 0 ? (row[orgIdx] || '') : '';
                const phone = phoneIdx >= 0 ? (row[phoneIdx] || '') : '';
                let statusRaw = '';
                for (let j = 0; j < headers.length; j++) {
                    if (headers[j].toLowerCase() === 'estado' || headers[j].toLowerCase() === 'status') { statusRaw = (row[j] || '').toLowerCase().trim(); break; }
                }
                const status = statusMap[statusRaw] || 'lead';

                    const guestId = getValidId('guests');
                const qrToken = uuidv4();
                try {
                    insertGuest.run(guestId, eId, name, email, org, phone, status, qrToken);
                    imported++;
                } catch(e) {}
            }
        });

        insertMany(rows);
        db.prepare("UPDATE events SET google_last_sync_at = ? WHERE id = ?").run(new Date().toISOString(), eId);

        try { logAction(req, 'GOOGLE_SHEETS_IMPORT', { eventId: eId, imported: imported }); } catch(e) {}

        res.json({ success: true, imported: imported });
    } catch (err) {
        if (err.message === 'Token expirado') {
            const acc = db.prepare("SELECT id FROM group_google_accounts WHERE id = ?").get(req.params.eventId);
            if (acc) db.prepare("UPDATE group_google_accounts SET refresh_token = NULL WHERE id = ?").run(acc.id);
            return res.status(401).json({ error: 'Token expirado. Reconecta la cuenta.' });
        }
        logger.error('[GOOGLE] Import error:', err.message);
        res.status(500).json({ error: err.message });
    }
}

// ── Sincronizar eventos programados (worker interno) ──

function runSyncWorker() {
    try {
        const now = new Date().toISOString();
        const eventsToSync = db.prepare(`
            SELECT e.id, e.name, e.google_account_id, e.google_sync_interval, e.google_last_sync_at,
                   e.google_debounce_until, e.google_auto_sync_mode
            FROM events e
            WHERE e.google_account_id IS NOT NULL
              AND e.google_auto_sync_mode IN ('scheduled', 'checkin')
              AND (e.google_debounce_until IS NULL OR e.google_debounce_until <= ?)
        `).all(now);

        eventsToSync.forEach(function(event) {
            try {
                if (event.google_auto_sync_mode === 'scheduled' && event.google_sync_interval) {
                    const lastSync = event.google_last_sync_at ? new Date(event.google_last_sync_at).getTime() : 0;
                    const intervalMs = event.google_sync_interval * 60 * 1000;
                    if (Date.now() - lastSync < intervalMs) return;
                }

                // Trigger export via fetch internal
                triggerExport(event.id);
            } catch(e) {
                logger.error('[GOOGLE] Sync error for event ' + event.id + ':', e.message);
            }
        });
    } catch(e) {
        logger.error('[GOOGLE] Sync worker error:', e.message);
    }
}

function triggerExport(eventId) {
    const http = require('http');
    const url = require('url');

    // v12.44.848 (auditoría 2026-11-25, N12): la sincronización automática hacía una petición a su propia API sin token (401 perpetuo)
    // y contra APP_URL, que en producción es https. Ahora va al propio proceso por 127.0.0.1:PORT
    // con el token del dueño del evento.
    const baseUrl = 'http://127.0.0.1:' + (process.env.PORT || 3000);
    const parsedUrl = url.parse(baseUrl);

    const postData = JSON.stringify({});
    const internalHeaders = { 'Content-Type': 'application/json', 'x-internal-sync': 'true' };
    try {
        const owner = db.prepare("SELECT u.id, u.username, u.role FROM events e JOIN users u ON u.id = e.user_id WHERE e.id = ? AND u.status = 'APPROVED'").get(eventId)
            || db.prepare("SELECT id, username, role FROM users WHERE role = 'ADMIN' AND status = 'APPROVED' LIMIT 1").get();
        if (owner) internalHeaders['Authorization'] = 'Bearer ' + require('../security/jwt').generateToken({ userId: owner.id, username: owner.username, role: owner.role });
    } catch (e) { logger.error('[GOOGLE] No se pudo emitir el token interno de sincronización: ' + e.message); }
    const options = {
        hostname: parsedUrl.hostname || 'localhost',
        port: parsedUrl.port || 3000,
        path: '/api/google/events/' + eventId + '/export',
        method: 'POST',
        headers: internalHeaders
    };

    const req = http.request(options, function(res) {
        if (res.statusCode !== 200) {
            logger.error('[GOOGLE] Sync failed for event ' + eventId + ': HTTP ' + res.statusCode);
        }
    });
    req.on('error', function(e) {
        logger.error('[GOOGLE] Sync request error for event ' + eventId + ':', e.message);
    });
    req.write(postData);
    req.end();
}

let syncInterval = null;

function startSyncWorker() {
    if (syncInterval) clearInterval(syncInterval);
    syncInterval = setInterval(runSyncWorker, 60000).unref(); // v12.44.852 (P11)
    logger.info('[GOOGLE] Sync worker started (interval: 60s)');
}

function stopSyncWorker() {
    if (syncInterval) {
        clearInterval(syncInterval);
        syncInterval = null;
        logger.info('[GOOGLE] Sync worker stopped');
    }
}

// ── Configurar sync de evento ──

// v12.44.857 (auditoría 2026-12-28, R2-google): antes se guardaba CUALQUIER google_account_id
// sin comprobar a quién pertenece la cuenta (un PRODUCTOR podía apuntar su evento a la cuenta
// de una empresa ajena). Ahora, cuando el body trae una cuenta:
//   - cuenta de GRUPO → exige pertenecer al grupo (assertGroupAccess, 403 si ajeno);
//   - cuenta PERSONAL (user_google_accounts) → solo la del propio solicitante (403 si ajena);
//     el ADMIN puede usar cualquiera;
//   - id que no existe en ninguna de las dos tablas → 400 (dato inválido).
// Sin cuenta (null) el comportamiento no cambia: desvincula y el export auto-asigna la personal.
// El id del evento se castea (400 si el formato es inválido). La respuesta exitosa no varía.
router.put('/events/:eventId/sync-config', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const eId = castId('events', req.params.eventId);
        if (!eId) return res.status(400).json({ error: 'ID de evento inválido' });
        const accountId = req.body.google_account_id || null;
        const mode = req.body.google_auto_sync_mode || 'manual';
        const interval = parseInt(req.body.google_sync_interval) || 60;

        if (!['manual', 'checkin', 'scheduled'].includes(mode)) return res.status(400).json({ error: 'Modo inválido' });
        if (mode === 'scheduled' && (interval < 5 || interval > 1440)) return res.status(400).json({ error: 'Intervalo debe ser entre 5 y 1440 minutos' });

        if (accountId) {
            const groupAcc = db.prepare("SELECT group_id FROM group_google_accounts WHERE id = ?").get(accountId);
            if (groupAcc) {
                // Cuenta de grupo: el solicitante debe poder gestionar ese grupo
                assertGroupAccess(req, groupAcc.group_id);
            } else {
                const userAcc = db.prepare("SELECT user_id FROM user_google_accounts WHERE id = ?").get(accountId);
                if (!userAcc) return res.status(400).json({ error: 'Cuenta Google no encontrada' });
                if (req.userRole !== 'ADMIN' && userAcc.user_id !== req.userId) {
                    return res.status(403).json({ error: 'No puedes usar una cuenta Google que no es tuya' });
                }
            }
        }

        db.prepare("UPDATE events SET google_account_id = ?, google_auto_sync_mode = ?, google_sync_interval = ? WHERE id = ?").run(accountId, mode, interval, eId);
        res.json({ success: true });
    } catch (err) {
        if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
        res.status(500).json({ error: err.message });
    }
});

// v12.44.857 (auditoría 2026-12-28, R2-google): handler original de PUT /events/:eventId/sync-config,
// sin validar la propiedad de la cuenta indicada ni el formato del eventId. Se conserva sin
// montar (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function syncConfigLegacy(req, res) {
    try {
        const eId = req.params.eventId;
        const accountId = req.body.google_account_id || null;
        const mode = req.body.google_auto_sync_mode || 'manual';
        const interval = parseInt(req.body.google_sync_interval) || 60;

        if (!['manual', 'checkin', 'scheduled'].includes(mode)) return res.status(400).json({ error: 'Modo inválido' });
        if (mode === 'scheduled' && (interval < 5 || interval > 1440)) return res.status(400).json({ error: 'Intervalo debe ser entre 5 y 1440 minutos' });

        db.prepare("UPDATE events SET google_account_id = ?, google_auto_sync_mode = ?, google_sync_interval = ? WHERE id = ?").run(accountId, mode, interval, eId);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
}

// ── Trigger check-in sync ──

function notifyCheckin(eventId) {
    const event = db.prepare("SELECT google_auto_sync_mode, google_debounce_until, google_account_id FROM events WHERE id = ?").get(eventId);
    if (!event || event.google_auto_sync_mode !== 'checkin' || !event.google_account_id) return;

    const debounceUntil = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    db.prepare("UPDATE events SET google_debounce_until = ? WHERE id = ?").run(debounceUntil, eventId);

    try { triggerExport(eventId); } catch(e) {}
}

// ─── Google Calendar Sync (C3-02) ───

router.post('/events/:eventId/sync-calendar', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), async (req, res) => {
    try {
        const eventId = require('../utils/helpers').castId('events', req.params.eventId);
        const event = db.prepare("SELECT id, name, date, end_date, location, description FROM events WHERE id = ?").get(eventId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
        const acc = findBestAccount(event, req.userId);
        if (!acc || !acc.refreshToken) return res.status(400).json({ error: 'Google no conectado. Ve a Sistema > Perfil y conecta tu cuenta Google.' });
        const oauth2 = getOAuthWithToken(acc.refreshToken);
        if (!oauth2) return res.status(400).json({ error: 'Error al conectar con Google.' });
        const calendar = google.calendar({ version: 'v3', auth: oauth2 });
        // BLOQUE RETIRADO (v12.44.863, A40): timeZone fija America/Mexico_City (una hora distinta a la
        // de Colombia) y la fecha cruda: un día sin hora ni siquiera era evento de día completo. Ahora
        // fechasDeCalendario(event) arma el rango con la zona de la aplicación (APP_TIMEZONE): los
        // días sin hora van con { date } (fin exclusivo) y la hora sin zona se interpreta en esa zona.
        // const eventData = { summary: event.name, description: event.description || '', location: event.location || '', start: { dateTime: event.date || new Date().toISOString(), timeZone: 'America/Mexico_City' }, end: { dateTime: event.end_date || event.date || new Date().toISOString(), timeZone: 'America/Mexico_City' } };
        const rango = fechasDeCalendario(event);
        const eventData = { summary: event.name, description: event.description || '', location: event.location || '', start: rango.start, end: rango.end };
        const existingEventId = db.prepare("SELECT setting_value FROM settings WHERE setting_key = 'gcal_event_" + eventId + "'").get();
        let result;
        if (existingEventId) { result = await calendar.events.update({ calendarId: 'primary', eventId: existingEventId.setting_value, requestBody: eventData }); }
        else {
            result = await calendar.events.insert({ calendarId: 'primary', requestBody: eventData });
            const upsert = function(k, v) { const e = db.prepare("SELECT setting_key FROM settings WHERE setting_key = ?").get(k); if (e) db.prepare("UPDATE settings SET setting_value = ? WHERE setting_key = ?").run(v, k); else db.prepare("INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)").run(k, v); };
            upsert('gcal_event_' + eventId, result.data.id);
        }
        res.json({ success: true, calendarEventId: result.data.id, htmlLink: result.data.htmlLink });
    } catch(err) { logger.error('[GCAL] Error:', err.message); res.status(500).json({ error: err.message }); }
});

router.delete('/events/:eventId/sync-calendar', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), async (req, res) => {
    try {
        const eventId = require('../utils/helpers').castId('events', req.params.eventId);
        const event = db.prepare("SELECT id, google_account_id FROM events WHERE id = ?").get(eventId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
        const existingEventId = db.prepare("SELECT setting_value FROM settings WHERE setting_key = 'gcal_event_" + eventId + "'").get();
        if (!existingEventId) return res.json({ success: true, message: 'No estaba sincronizado' });
        const acc = findBestAccount(event, req.userId);
        if (!acc || !acc.refreshToken) return res.json({ success: true, message: 'Google no conectado' });
        const oauth2 = getOAuthWithToken(acc.refreshToken);
        if (!oauth2) return res.json({ success: true, message: 'Google no conectado' });
        const calendar = google.calendar({ version: 'v3', auth: oauth2 });
        await calendar.events.delete({ calendarId: 'primary', eventId: existingEventId.setting_value }).catch(function() {});
        db.prepare("DELETE FROM settings WHERE setting_key = 'gcal_event_" + eventId + "'").run();
        res.json({ success: true });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

module.exports = { router, startSyncWorker, stopSyncWorker, notifyCheckin };
