/**
 * Rutas de eventos
 *
 * @openapi
 * tags:
 *   - name: Events
 *     description: CRUD de eventos y configuración
 *
 * /api/events:
 *   get:
 *     tags: [Events]
 *     summary: Listar eventos del usuario
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: Lista de eventos }
 *   post:
 *     tags: [Events]
 *     summary: Crear nuevo evento
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       201: { description: Evento creado }
 *
 * /api/events/{id}:
 *   get:
 *     tags: [Events]
 *     summary: Obtener evento por ID
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: Datos del evento }
 *   put:
 *     tags: [Events]
 *     summary: Actualizar evento
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: Evento actualizado }
 *   delete:
 *     tags: [Events]
 *     summary: Eliminar evento
 *     security: [{ BearerAuth: ['ADMIN'] }]
 *     responses:
 *       200: { description: Evento eliminado }
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
// v12.44.856 (auditoría 2026-12-28, A2): getEventDbPath se usa para limpiar los restos WAL (-wal/-shm)
// de la base del evento después del borrado transaccional.
const { db, createEventDatabase, deleteEventDatabase, getEventConnection, eventDatabaseExists, getEventDbPath } = require('../../database');
// v12.44.856 (auditoría 2026-12-28, M13/M1): getEventDb devuelve la conexión correcta del evento
// (su base propia si tiene, y si no la maestra). El clon y el calendario la necesitan.
const { getEventDb } = require('../utils/event-db');
const { getValidId, castId, getProducerGroups, hasEventAccess } = require('../utils/helpers');
const { authMiddleware } = require('../middleware/auth');
const { schemas, validate } = require('../security/validation');
const { logAction, AUDIT_ACTIONS } = require('../security/audit');
const { CACHE_KEYS, cacheOrFetch, del } = require('../utils/cache');
const { triggerWebhooks, WEBHOOK_EVENTS } = require('../utils/webhooks');
const { logChange } = require('../utils/change-log');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const logger = require("../utils/logger");

// Función helper para obtener la BD correcta según el evento (V12.44.345)
// v12.44.859 (auditoría 2026-12-28, M2): lo rutinario pasa a logger.debug (esta función corre en
// CADA petición de asistencia y antes escribía 13-14 líneas info por llamada); info/warn quedan
// solo para lo extraordinario (evento no encontrado, base propia que no abre o cuyo archivo falta).
// La declaración de logger se movió ENCIMA de la función (antes quedaba declarada después de usarla).
function getEventDbForAttendance(eventId) {
    logger.debug('[GET-EVENT-DB] inicio, eventId:', eventId);

    if (!eventId) {
        logger.debug('[GET-EVENT-DB] eventId es null, retorno DB sistema');
        return db;
    }

    // Consultar evento en DB sistema
    const event = db.prepare("SELECT id, has_own_db, name FROM events WHERE id = ?").get(eventId);

    if (!event) {
        // Extraordinario: un id que no existe en la maestra (datos inconsistentes) merece warn.
        logger.warn('[GET-EVENT-DB] Evento no encontrado en DB sistema, retorno DB sistema (eventId:', eventId + ')');
        return db;
    }

    // v12.44.859 (M2): una sola llamada a eventDatabaseExists (antes se llamaba dos veces por petición)
    const existeBase = eventDatabaseExists(eventId);

    if (event.has_own_db === 1 && existeBase) {
        const eventDb = getEventConnection(eventId);
        if (eventDb) {
            logger.debug('[GET-EVENT-DB] retorno DB del evento', eventId);
            return eventDb;
        }
        // Extraordinario: la base existe pero no abrió (base que no abre) → warn y caemos a la maestra.
        logger.warn('[GET-EVENT-DB] La base del evento', eventId, 'existe pero NO abrió; retorno DB sistema');
    } else if (event.has_own_db === 1) {
        // Extraordinario: el evento dice tener base propia pero el archivo no está (reparación pendiente).
        logger.warn('[GET-EVENT-DB] El evento', eventId, 'debería tener base propia pero el archivo no existe; retorno DB sistema');
    } else {
        // has_own_db = 0 (eventos históricos): camino normal, a debug.
        logger.debug('[GET-EVENT-DB] evento sin base propia (has_own_db=' + event.has_own_db + '), retorno DB sistema');
    }

    return db;
}
const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess: eventAccessMiddleware } = require('../middleware/event-access');
// v12.44.857 (A22): sesión para todo el router, salvo las rutas públicas que cuelgan de /api/events
const { authSalvoRutasPublicas } = require('../middleware/event-public-routes');
// v12.44.863 (A40): mes y día de hoy en la zona de la aplicación para la vista de calendario
const { diaDe } = require('../utils/fecha');

// v12.44.846 (auditoría 2026-11-25, S4/S11): acceso por evento. Antes solo 3 rutas de este archivo
// comprobaban hasEventAccess; un PRODUCTOR leía o modificaba eventos ajenos por id.
// ADMIN pasa siempre; el resto necesita ser dueño, estar asignado (user_events) o en el grupo.
function requireEventAccess(req, res) {
    if (req.userRole === 'ADMIN') return true;
    const eventId = castId('events', req.params.id);
    if (!eventId || !hasEventAccess(req.userId, eventId, req.userRole)) {
        res.status(403).json({ error: 'No tienes acceso a este evento' });
        return false;
    }
    return true;
}

// v12.44.846: id de evento con formato válido para todas las rutas con :id
function castEventIdParam(req, res, next, id) {
    if (!castId('events', id)) return res.status(400).json({ error: 'ID de evento inválido' });
    next();
}

// v12.44.847 (auditoría 2026-11-25, I4): los logos se guardaban en <repo>/uploads/logos, fuera del volumen persistente en Docker
// (se perdían al recrear el contenedor y un contenedor sin root no puede escribir ahí). Ahora van a
// DATA_PATH/uploads/logos; sin DATA_PATH se conserva la carpeta del repositorio.
function uploadsBase() {
    return process.env.DATA_PATH ? path.resolve(process.env.DATA_PATH, 'uploads') : path.resolve(__dirname, '../../uploads');
}

// v12.44.846: la ruta del logo del gafete solo puede ser un archivo dentro de uploads/logos
// (la URL /uploads/logos/x.png se resuelve dentro de <repo>/uploads, no dentro de public/)
function isSafeBadgeLogo(logo) {
    if (typeof logo !== 'string' || !/^\/uploads\/logos\/[A-Za-z0-9._-]+$/.test(logo)) return false;
    const path = require('path');
    const logosDir = path.join(uploadsBase(), 'logos') + path.sep;
    return path.resolve(uploadsBase(), logo.replace(/^\/uploads\//, '')).startsWith(logosDir);
}

// v12.44.848: se pide autenticación en todo el router (así req.userId/req.userRole ya están fijados
// cuando corre el control de acceso por evento; cada ruta mantiene además su authMiddleware).
// v12.44.857 (auditoría 2026-12-28, hallazgo A22 — encontrado al validar esta fase): ese guardia
// cortaba TAMBIÉN las rutas que nacieron públicas, porque este router se monta primero en /api/events
// y las de registro, encuestas, cupones y compra cuelgan del mismo prefijo. Desde la v12.44.848 la
// página pública respondía «Token requerido» al aplicar un cupón, cargar el formulario previo o
// iniciar el pago con tarjeta, y al ver o responder una encuesta. La lista de rutas públicas y el
// guardia viven en src/middleware/event-public-routes.js; todo lo demás sigue exigiendo sesión.
// (La línea anterior a este cambio era `router.use(authMiddleware())`, sin excepciones.)
router.use(authSalvoRutasPublicas());
router.param('id', castEventIdParam);


router.get('/', authMiddleware(), async (req, res) => {
    try {
        const cacheKey = req.userRole === 'ADMIN' 
            ? CACHE_KEYS.EVENT_LIST 
            : `events:list:user:${req.userId}`;
        
        const rows = await cacheOrFetch(cacheKey, () => {
            let events;
            if (req.userRole === 'ADMIN') {
                events = db.prepare("SELECT * FROM events ORDER BY created_at DESC").all();
            } else if (req.userRole === 'ORGANIZER') {
                events = db.prepare("SELECT e.* FROM events e INNER JOIN user_events ue ON e.id = ue.event_id WHERE ue.user_id = ? ORDER BY e.created_at DESC").all(req.userId);
            } else {
                // v12.44.843 (hallazgo N1): también los eventos que él mismo crea —
                // antes un PRODUCTOR sin grupos creaba eventos que quedaban invisibles para él
                events = db.prepare("SELECT * FROM events WHERE user_id = ? OR group_id IN (SELECT group_id FROM group_users WHERE user_id = ?) ORDER BY created_at DESC").all(req.userId, req.userId);
            }
            
            for (const e of events) {
                if (e.has_own_db === 1 && eventDatabaseExists(e.id)) {
                    const eventDb = getEventConnection(e.id);
                    if (eventDb) {
                        const guestCount = eventDb.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ?").get(e.id);
                        e.total_guests = guestCount.c;
                        const checkedCount = eventDb.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ? AND checked_in = 1").get(e.id);
                        e.attended_guests = checkedCount.c;
                    } else { e.total_guests = 0; e.attended_guests = 0; }
                } else {
                    const guestCount = db.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ?").get(e.id);
                    e.total_guests = guestCount.c;
                    const checkedCount = db.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ? AND checked_in = 1").get(e.id);
                    e.attended_guests = checkedCount.c;
                }
            }
            return events;
        }, 60);
        res.json(rows);
    } catch(err) { logger.error('[EVENTS] Error listing:', err.message); res.status(500).json({ error: 'Error al listar eventos' }); }
});

router.get('/:id', authMiddleware(), async (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const eventId = castId('events', req.params.id);
        const row = await cacheOrFetch(CACHE_KEYS.EVENT(eventId), () => {
            return db.prepare("SELECT * FROM events WHERE id = ?").get(eventId);
        }, 300);
        if (!row) return res.status(404).json({ error: 'Evento no encontrado' });
        res.json(row);
    } catch(err) { logger.error('[EVENTS] Error getting event:', err.message); res.status(500).json({ error: 'Error al obtener evento' }); }
});

router.post('/', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    const v = validate(schemas.createEvent, req.body);
    if (!v.valid) {
        logger.error('[EVENT CREATE VALIDATION ERROR]', v.errors);
        logger.error('[EVENT CREATE REQUEST BODY]', req.body);
        return res.status(400).json({ errors: v.errors });
    }

    const {
        name, date, location, description, group_id, end_date,
        reg_title, reg_welcome_text, reg_success_message, reg_policy,
        reg_show_phone, reg_show_org, reg_show_position, reg_show_vegan,
        reg_show_dietary, reg_show_gender, reg_require_agreement, reg_min_age,
        qr_color_dark, qr_color_light, qr_logo_url, ticket_bg_url, ticket_accent_color,
        reg_email_whitelist, reg_email_blacklist,
        venue_id
    } = v.data;

    // logo_url no viene del formulario, se maneja por separado
    const logo_url = '';

    const id = getValidId('events');
    const eventGroupId = group_id || (req.userRole === 'ADMIN' ? null : getProducerGroups(req.userId)[0]);
    // POLÍTICA V12.44.299: Base de datos propia por defecto para todos los eventos
    // BLOQUE RETIRADO (v12.44.859, M16): const hasOwnDb = (has_own_db !== undefined) ? (has_own_db ? 1 : 0) : 1;
    // v12.44.859 (M16): la base propia por evento es obligatoria (aislamiento y borrado limpio de datos);
    // la casilla del panel se retiró (el esquema createEvent nunca la aceptaba y la eliminaba).
    const hasOwnDb = 1;

    db.prepare(`
        INSERT INTO events (
            id, user_id, name, date, location, logo_url, description, status, created_at, group_id, end_date,
            reg_title, reg_welcome_text, reg_success_message, reg_policy,
            reg_show_phone, reg_show_org, reg_show_position, reg_show_vegan,
            reg_show_dietary, reg_show_gender, reg_require_agreement, reg_min_age,
            qr_color_dark, qr_color_light, qr_logo_url, ticket_bg_url, ticket_accent_color,
            reg_email_whitelist, reg_email_blacklist, has_own_db, venue_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        id, req.userId, name, date, location, logo_url || '', description || '', 'ACTIVE', new Date().toISOString(), eventGroupId, end_date || null,
        reg_title || '', reg_welcome_text || '', reg_success_message || '', reg_policy || '',
        reg_show_phone ? 1 : 0, reg_show_org ? 1 : 0, reg_show_position ? 1 : 0, reg_show_vegan ? 1 : 0,
        reg_show_dietary ? 1 : 0, reg_show_gender ? 1 : 0, reg_require_agreement ? 1 : 0, reg_min_age || 0,
        qr_color_dark || '#000000', qr_color_light || '#ffffff', qr_logo_url || '', ticket_bg_url || '', ticket_accent_color || '#7c3aed',
        reg_email_whitelist || '', reg_email_blacklist || '', hasOwnDb, venue_id || null
    );

    // v12.44.854 (auditoría 2026-12-28, C2b — decisión del dueño): todo evento nuevo nace con token de kiosco.
    // Antes el kiosco (búsqueda de asistentes y check-in por QR) quedaba abierto a cualquiera que conociera
    // el id del evento, que viaja en enlaces y QR. El token se presenta en el header x-kiosk-token o como ?kt=
    // (ver public.routes.js kioskTokenOk); se gestiona desde la tarjeta "Kiosco" de la configuración.
    const kioskToken = uuidv4();
    db.prepare("UPDATE events SET kiosk_token = ? WHERE id = ?").run(kioskToken, id);

    // Crear base de datos independiente si se solicita
    if (hasOwnDb) {
        try {
            const eventDb = createEventDatabase(id);
            if (eventDb) {
                logger.info('✓ Base de datos independiente creada para evento:', id);
            }
        } catch (error) {
            logger.error('✗ Error al crear base de datos del evento:', error.message);
        }
    }

    const userEventId = getValidId('user_events');
    db.prepare("INSERT OR IGNORE INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)")
      .run(userEventId, req.userId, id, new Date().toISOString());

    // Invalidate cache
    await del(CACHE_KEYS.EVENT_LIST);
    if (req.userRole !== 'ADMIN') {
        await del(`events:list:user:${req.userId}`);
    }

    logAction(req, AUDIT_ACTIONS.EVENT_CREATED, { eventId: id, name });
    try { triggerWebhooks(WEBHOOK_EVENTS.EVENT_CREATED, { eventId: id, name, date }, id).catch(() => {}); } catch(e) {}

    logger.debug('[EVENT CREATE SERVER] ID generado:', id, 'tipo:', typeof id); // v12.44.859 (M2): rutinario → debug
    // v12.44.854 (auditoría 2026-12-28, C2b): la respuesta entrega el token de kiosco recién creado y el
    // enlace listo para abrir el kiosco (antes ese dato solo existía llamando a POST /:id/kiosk-token).
    // v12.44.858 (auditoría 2026-12-28, A25): el enlace es el que sirve de verdad el kiosco. El anterior
    // («/kiosk.html?event=…») no existe desde que las páginas viven en public/html/pages/ y el servidor
    // responde con la pantalla de acceso; además la página del kiosco lee el evento en «eid».
    res.json({ success: true, eventId: id, kioskToken: kioskToken, kioskUrlHint: '/html/pages/kiosk.html?eid=' + id + '&kt=' + kioskToken });
});

// ── L-2.1 (v12.44.818): token de kiosco por evento ──
// Genera/rota el token que deben presentar los kioscos (header x-kiosk-token o ?kt=)
// en /api/kiosk/*/search, /api/kiosk/checkin y /api/guests/qr/:id/token.
// DELETE lo revoca (el kiosco vuelve al modo público/legacy salvo KIOSK_TOKEN_MODE=strict).
router.post('/:id/kiosk-token', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const eventId = castId('events', req.params.id);
        if (!eventId) return res.status(400).json({ error: 'ID de evento inválido' });
        const token = uuidv4();
        db.prepare("UPDATE events SET kiosk_token = ? WHERE id = ?").run(token, eventId);
        // v12.44.854 (auditoría 2026-12-28, C2b): el detalle del evento se sirve en caché 300 s — sin
        // invalidarla, la tarjeta de Kiosco seguía leyendo la clave ANTERIOR hasta 5 minutos después de renovar.
        await del(CACHE_KEYS.EVENT(eventId));
        logAction(req, AUDIT_ACTIONS.EVENT_UPDATED, { eventId, action: 'kiosk_token_generated' });
        // v12.44.858 (A25): misma corrección que al crear el evento: la dirección real del kiosco y «eid».
        res.json({ success: true, kioskToken: token, kioskUrlHint: '/html/pages/kiosk.html?eid=' + eventId + '&kt=' + token });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/:id/kiosk-token', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const eventId = castId('events', req.params.id);
        if (!eventId) return res.status(400).json({ error: 'ID de evento inválido' });
        db.prepare("UPDATE events SET kiosk_token = NULL WHERE id = ?").run(eventId);
        // v12.44.854 (auditoría 2026-12-28, C2b): misma invalidación de caché que al renovar
        await del(CACHE_KEYS.EVENT(eventId));
        logAction(req, AUDIT_ACTIONS.EVENT_UPDATED, { eventId, action: 'kiosk_token_revoked' });
        res.json({ success: true, message: 'Token de kiosco revocado' });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    const v = validate(schemas.updateEvent, req.body);
    if (!v.valid) return res.status(400).json({ errors: v.errors });

    const eventId = castId('events', req.params.id);
    // // v12.44.850 (auditoría 2026-11-25, I8): actualizar un evento inexistente respondía 200 (0 filas) y luego reventaba sin control
    // en el registro de cambios. Ahora responde 404 como debe.
    if (!eventId || !db.prepare('SELECT id FROM events WHERE id = ?').get(eventId)) return res.status(404).json({ error: 'Evento no encontrado' });
    const d = v.data;

    // v12.44.861 (auditoría 2026-12-28, A36): una fecha VACÍA en el cuerpo borraba la del evento sin más
    // (COALESCE('', date) es '') — y el registro de cambios la seguía anotando como si nada hubiera cambiado
    // (véase el logChange de abajo). Un evento no puede quedarse sin fecha: si viene vacía, se rechaza con un
    // mensaje claro. La fecha de fin sí se puede vaciar (end_date: "" la retira).
    if ('date' in d && !String(d.date == null ? '' : d.date).trim()) {
        return res.status(400).json({ error: 'La fecha del evento no puede quedar vacía' });
    }

    // v12.44.856 (auditoría 2026-12-28, A1): la foto previa para "deshacer" se lee ANTES del UPDATE.
    // Antes se leía DESPUÉS, así que old_value contenía los valores NUEVOS y deshacer re-aplicaba lo mismo.
    const eventBefore = db.prepare('SELECT name, date, location FROM events WHERE id = ?').get(eventId);

    // Handle group_id separately since COALESCE doesn't work with null
    const groupIdSql = 'group_id' in d ? '?' : 'group_id';
    const groupIdVal = 'group_id' in d ? d.group_id : undefined;

    db.prepare(`
        UPDATE events SET 
            name = COALESCE(?, name),
            date = COALESCE(?, date),
            location = COALESCE(?, location),
            logo_url = COALESCE(?, logo_url),
            description = COALESCE(?, description),
            end_date = COALESCE(?, end_date),
            status = COALESCE(?, status),
            group_id = ${groupIdSql},
            reg_title = COALESCE(?, reg_title),
            reg_welcome_text = COALESCE(?, reg_welcome_text),
            reg_policy = COALESCE(?, reg_policy),
            reg_success_message = COALESCE(?, reg_success_message),
            reg_logo_url = COALESCE(?, reg_logo_url),
            reg_show_phone = COALESCE(?, reg_show_phone),
            reg_show_org = COALESCE(?, reg_show_org),
            reg_show_position = COALESCE(?, reg_show_position),
            reg_show_vegan = COALESCE(?, reg_show_vegan),
            reg_show_dietary = COALESCE(?, reg_show_dietary),
            reg_show_gender = COALESCE(?, reg_show_gender),
            reg_require_agreement = COALESCE(?, reg_require_agreement),
            reg_min_age = COALESCE(?, reg_min_age),
            qr_color_dark = COALESCE(?, qr_color_dark),
            qr_color_light = COALESCE(?, qr_color_light),
            qr_logo_url = COALESCE(?, qr_logo_url),
            ticket_bg_url = COALESCE(?, ticket_bg_url),
            ticket_accent_color = COALESCE(?, ticket_accent_color),
            reg_email_whitelist = COALESCE(?, reg_email_whitelist),
            reg_email_blacklist = COALESCE(?, reg_email_blacklist),
            venue_id = COALESCE(?, venue_id),
            payment_required = COALESCE(?, payment_required),
            currency = COALESCE(?, currency),
            stripe_account = COALESCE(?, stripe_account),
            paypal_email = COALESCE(?, paypal_email),
            pre_registration_enabled = COALESCE(?, pre_registration_enabled)
        WHERE id = ?
    `).run(
        ...[
            d.name, d.date, d.location, d.logo_url, d.description, d.end_date, d.status,
            ...(groupIdVal !== undefined ? [groupIdVal] : []),
            d.reg_title, d.reg_welcome_text, d.reg_policy, d.reg_success_message, d.reg_logo_url,
            'reg_show_phone' in d ? (d.reg_show_phone ? 1 : 0) : null,
            'reg_show_org' in d ? (d.reg_show_org ? 1 : 0) : null,
            'reg_show_position' in d ? (d.reg_show_position ? 1 : 0) : null,
            'reg_show_vegan' in d ? (d.reg_show_vegan ? 1 : 0) : null,
            'reg_show_dietary' in d ? (d.reg_show_dietary ? 1 : 0) : null,
            'reg_show_gender' in d ? (d.reg_show_gender ? 1 : 0) : null,
            'reg_require_agreement' in d ? (d.reg_require_agreement ? 1 : 0) : null,
            d.reg_min_age != null ? d.reg_min_age : null,
            d.qr_color_dark || null, d.qr_color_light || null, d.qr_logo_url || null, d.ticket_bg_url || null, d.ticket_accent_color || null,
            d.reg_email_whitelist || null, d.reg_email_blacklist || null, d.venue_id || null,
            'payment_required' in d ? (d.payment_required ? 1 : 0) : null,
            d.currency || null, d.stripe_account || null, d.paypal_email || null,
            // v12.44.856 (auditoría 2026-12-28, A3): el panel envía el ajuste como booleano; el esquema
            // updateEvent también admite 1/0. Sin el ajuste en la petición se conserva el actual.
            'pre_registration_enabled' in d ? (d.pre_registration_enabled ? 1 : 0) : null,
        ].map(function(v) { return v === undefined ? null : v; }), eventId
    );

    // F4: cupo de acompañantes (plus-ones) por evento
    if ('plus_one_quota' in req.body) {
        const quotaVal = parseInt(req.body.plus_one_quota, 10);
        if (!isNaN(quotaVal) && quotaVal >= 0) {
            db.prepare("UPDATE events SET plus_one_quota = ? WHERE id = ?").run(quotaVal, eventId);
        }
    }

    // Invalidate cache
    await del(CACHE_KEYS.EVENT_LIST);
    await del(CACHE_KEYS.EVENT(eventId));
    if (req.userRole !== 'ADMIN') {
        await del(`events:list:user:${req.userId}`);
    }

    logAction(req, AUDIT_ACTIONS.EVENT_UPDATED, { eventId });
    try { triggerWebhooks(WEBHOOK_EVENTS.EVENT_UPDATED, { eventId, changes: Object.keys(d) }, eventId).catch(() => {}); } catch(e) {}

    // v12.44.856 (auditoría 2026-12-28, A1): logChange recibe la foto previa REAL (leída antes del UPDATE)
    // como old_value y los valores entrantes como new_value. Firma usada de src/utils/change-log.js:
    // logChange(eventId, entityType, entityId, action, fieldName, oldValue, newValue, userId)
    // — el 6º parámetro (oldValue) ya admitía el estado previo; solo faltaba leerlo a tiempo.
    // v12.44.861 (auditoría 2026-12-28, A36): el valor «nuevo» se anota como quedó DE VERDAD en la base (leído
    // DESPUÉS del UPDATE). Antes se calculaba con `d.date || anterior`: si la petición vaciaba un campo, el
    // registro decía que no había cambiado (así se ocultó en producción un evento que perdió su fecha).
    // BLOQUE RETIRADO (v12.44.861, A36):
    // logChange(eventId, 'event', eventId, 'updated', null, JSON.stringify(eventBefore || {}), JSON.stringify({ name: d.name || eventBefore?.name, date: d.date || eventBefore?.date, location: d.location || eventBefore?.location }), req.userId);
    const eventAfter = db.prepare('SELECT name, date, location FROM events WHERE id = ?').get(eventId);
    logChange(eventId, 'event', eventId, 'updated', null, JSON.stringify(eventBefore || {}), JSON.stringify(eventAfter || {}), req.userId);

    res.json({ success: true });
});

// ══════════════════════════════════════════════════════════════════════════
// v12.44.856 (auditoría 2026-12-28, A2): borrado TRANSACCIONAL y limpio de eventos.
//
// MASTER_EVENT_ID_TABLES — lista FIJA de tablas de la MAESTRA que tienen columna `event_id`.
// CÓMO SE GENERÓ (no regenerar a mano): sobre una base maestra RECIÉN CREADA (DATA_PATH temporal,
// esquema de src/utils/schema.js) se ejecutó, para cada tabla de sqlite_master:
//     PRAGMA table_info(<tabla>)
// y se conservaron las que tienen una columna llamada `event_id`. Comando equivalente:
//     SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
//     -- y por cada nombre: PRAGMA table_info(name) -> ¿existe columna event_id?
// v12.44.856 (integración): esta lista quedó corta en la PRIMERA instalación real donde se miró —
// producción tiene consent_logs (el registro legal de consentimientos, con datos personales y
// columna event_id) y no aparece aquí porque esa tabla la crea otro archivo, no src/utils/schema.js.
// Por eso el borrado ya NO depende de esta lista: descubre las tablas en la base REAL en el momento
// de borrar (discoverMasterEventTables, más abajo). La lista se conserva solo como respaldo.
//
// El ORDEN de borrado (hijas antes que padres: guests y email_accounts son referenciados por otras
// tablas de la lista con FK NO ACTION) también lo calcula el descubrimiento; borrar un padre antes
// que sus hijas abortaba la transacción con "FOREIGN KEY constraint failed".
// ══════════════════════════════════════════════════════════════════════════
const MASTER_EVENT_ID_TABLES = [
    'automation_rules', 'badges', 'budgets', 'business_rules', 'certificate_templates',
    'change_log', 'client_events', 'coupons', 'email_accounts', 'email_campaigns',
    'email_templates', 'event_agenda', 'event_photos', 'fortunas', 'guest_achievements',
    'guest_categories', 'guest_certificates', 'guest_status_log', 'guest_suggestions',
    'guest_tags', 'guests', 'leaderboard', 'networking_connections', 'plugin_instances',
    'plugin_logs', 'point_history', 'polls', 'pre_registrations', 'proposals',
    'quiz_sessions', 'quizzes', 'raffles', 'raspas', 'registration_field_values',
    'registration_fields', 'scheduled_notifications', 'seat_layouts', 'session_guests',
    'sessions', 'slots', 'speakers', 'sponsor_leads', 'sponsors', 'survey_responses',
    'survey_templates', 'surveys', 'transactions', 'trivias', 'user_events', 'webhooks'
];

// v12.44.856 (auditoría 2026-12-28, A2): tablas de la maestra SIN event_id pero con clave foránea
// REAL (PRAGMA foreign_key_list, on_delete=NO ACTION) hacia una tabla con event_id. Si tienen filas
// y no se limpian ANTES, el DELETE del padre aborta la transacción con "FOREIGN KEY constraint failed".
// Generadas igual que la lista anterior pero con PRAGMA foreign_key_list(<tabla>).
const MASTER_CHILD_NO_EVENT_ID = [
    { table: 'email_logs', fkCol: 'campaign_id', parentTable: 'email_campaigns' },
    { table: 'email_queue', fkCol: 'campaign_id', parentTable: 'email_campaigns' },
    { table: 'guest_badges', fkCol: 'guest_id', parentTable: 'guests' },
    { table: 'raffle_spins', fkCol: 'raffle_id', parentTable: 'raffles' }
];

// v12.44.856 (integración): descubre en ESTA base (no en una teórica) qué hay que limpiar para borrar
// un evento. Devuelve:
//   tables   — todas las tablas de la maestra con columna event_id, ORDENADAS de hija a padre (las que
//              ninguna otra pendiente referencia con clave foránea van primero).
//   children — tablas SIN event_id cuya clave foránea apunta a una tabla con event_id (p. ej.
//              email_logs → email_campaigns): se limpian por subconsulta antes que su padre.
// Los nombres de tabla salen de sqlite_master (no del usuario), así que es seguro interpolarlos.
// Cobertura: hoy el esquema no tiene "nietas" (hijas de hijas sin event_id); el test
// tests/hardening-events-2026-12-28.test.js comprueba que sigue siendo así y obliga a ampliar esto
// si algún día aparece una.
function discoverMasterEventTables() {
    const nombres = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
    const withEventId = nombres.filter(t => db.prepare(`PRAGMA table_info("${t}")`).all().some(c => c.name === 'event_id'));
    for (const t of MASTER_EVENT_ID_TABLES) if (!withEventId.includes(t) && nombres.includes(t)) withEventId.push(t);

    const children = [];
    const dependsOn = new Map(); // tabla con event_id -> tablas con event_id a las que referencia
    for (const t of nombres) {
        const fks = db.prepare(`PRAGMA foreign_key_list("${t}")`).all();
        if (withEventId.includes(t)) {
            dependsOn.set(t, fks.map(f => f.table).filter(p => p !== t && withEventId.includes(p)));
        } else {
            for (const f of fks) {
                if (withEventId.includes(f.table)) children.push({ table: t, fkCol: f.from, parentTable: f.table, parentCol: f.to || 'id' });
            }
        }
    }

    const ordered = [];
    const done = new Set();
    while (ordered.length < withEventId.length) {
        let ready = withEventId.filter(t => !done.has(t) && !withEventId.some(h => !done.has(h) && dependsOn.get(h).includes(t)));
        if (!ready.length) ready = withEventId.filter(t => !done.has(t)); // referencia circular: se fuerza el resto
        for (const t of ready) { ordered.push(t); done.add(t); }
    }
    return { tables: ordered, children };
}

// v12.44.856 (auditoría 2026-12-28, A2): DELETE /:id transaccional. Antes hacía muchos DELETE sueltos
// "por descubrimiento de claves foráneas" sin transacción: dejaba huérfanos en tablas con event_id sin
// FK (leaderboard, point_history, polls, fortunas, raspas, slots, trivias, quizzes…) y, si un paso
// fallaba a mitad, el evento quedaba medio borrado. Ahora: UNA transacción en la maestra que limpia
// TODAS las tablas con event_id (descubiertas en la base real, hijas antes que padres) + las hijas sin
// event_id con FK real + la fila de events al final. Cualquier fallo → rollback completo y 500 (nunca
// medio borrado).
router.delete('/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    const targetId = castId('events', req.params.id);

    // Verificar permisos: PRODUCTOR solo puede borrar sus propios eventos
    if (req.userRole === 'PRODUCTOR') {
        const event = db.prepare("SELECT user_id FROM events WHERE id = ?").get(targetId);
        if (!event) {
            return res.status(404).json({ success: false, error: 'Evento no encontrado' });
        }
        if (event.user_id !== req.userId) {
            return res.status(403).json({ success: false, error: 'Acceso denegado' });
        }
    }

    try {
        // Fase 6 (v12.44.820): algunas tablas pueden no existir según la antigüedad de la
        // instalación — se borra solo de las que existan para no abortar el borrado.
        const tableExists = (t) => !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(t);

        // Se descubre FUERA de la transacción: son solo lecturas de esquema y así la transacción queda
        // únicamente con los DELETE.
        const { tables: eventTables, children: childTables } = discoverMasterEventTables();
        logger.info(`[DELETE EVENT] Limpieza de ${eventTables.length} tablas con event_id y ${childTables.length} hijas con clave foránea`);

        const borraEvento = db.transaction((eventId) => {
            // 1) Hijas sin event_id con FK real: si quedaran filas, el DELETE del padre abortaría la
            //    transacción ("FOREIGN KEY constraint failed") en las que no tienen borrado en cascada.
            for (const { table, fkCol, parentTable, parentCol } of childTables) {
                if (tableExists(table) && tableExists(parentTable)) {
                    db.prepare(`DELETE FROM ${table} WHERE ${fkCol} IN (SELECT ${parentCol} FROM ${parentTable} WHERE event_id = ?)`).run(eventId);
                }
            }
            // (Respaldo: las hijas de la lista fija, por si el descubrimiento dejara alguna fuera)
            for (const { table, fkCol, parentTable } of MASTER_CHILD_NO_EVENT_ID) {
                if (!childTables.some(c => c.table === table && c.fkCol === fkCol) && tableExists(table) && tableExists(parentTable)) {
                    db.prepare(`DELETE FROM ${table} WHERE ${fkCol} IN (SELECT id FROM ${parentTable} WHERE event_id = ?)`).run(eventId);
                }
            }

            // 2) Ruletas de instalaciones antiguas (event_wheels ya no existe en el esquema actual):
            //    sus hijas (wheel_participants/results/spins/leads) se borran por wheel_id y luego event_wheels.
            if (tableExists('event_wheels')) {
                const wheelIds = db.prepare("SELECT id FROM event_wheels WHERE event_id = ?").all(eventId).map(w => w.id);
                for (const wheelId of wheelIds) {
                    for (const wt of ['wheel_participants', 'wheel_results', 'wheel_spins', 'wheel_leads']) {
                        if (tableExists(wt)) db.prepare(`DELETE FROM ${wt} WHERE wheel_id = ?`).run(wheelId);
                    }
                }
                db.prepare("DELETE FROM event_wheels WHERE event_id = ?").run(eventId);
            }

            // 3) TODAS las tablas de la maestra con columna event_id — descubiertas en esta base y
            //    ordenadas de hija a padre (guests, email_campaigns y raffles quedan al final, cuando ya
            //    no queda ninguna fila que las referencie con FK sin cascada).
            for (const t of eventTables) {
                if (tableExists(t)) db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).run(eventId);
            }

            // 4) La fila del evento, SIEMPRE al final (ninguna FK puede fallar ya)
            db.prepare("DELETE FROM events WHERE id = ?").run(eventId);
        });

        // Si cualquier paso falla, better-sqlite3 hace rollback y relanza: caemos al catch de abajo.
        borraEvento(targetId);

        // v12.44.848 (auditoría 2026-11-25, D5): la BD del evento (con los datos personales de sus invitados)
        // se elimina junto con el evento (los respaldos la conservan 7 días).
        try { deleteEventDatabase(targetId); } catch (e) { logger.error('[DELETE EVENT] No se pudo eliminar la BD del evento ' + targetId + ': ' + e.message); }
        // v12.44.856 (auditoría 2026-12-28, A2): restos del modo WAL (sqlite dejó <id>.db-wal/.db-shm)
        // y el archivo principal si por cualquier motivo siguiera en disco.
        try {
            const baseFile = getEventDbPath(targetId);
            for (const suffix of ['-wal', '-shm']) {
                const restFile = baseFile + suffix;
                if (fs.existsSync(restFile)) fs.unlinkSync(restFile);
            }
            if (fs.existsSync(baseFile)) fs.unlinkSync(baseFile);
        } catch (e) { logger.warn('[DELETE EVENT] Restos de BD del evento ' + targetId + ': ' + e.message); }

        // INVALIDAR CACHÉ cuando se elimina un evento
        await del(CACHE_KEYS.EVENT_LIST);
        await del(`events:list:user:${req.userId}`);
        await del(CACHE_KEYS.EVENT(targetId));

        logAction(req, AUDIT_ACTIONS.EVENT_DELETED, { eventId: targetId });
        res.json({ success: true });
    } catch (err) {
        // v12.44.856 (auditoría 2026-12-28, A2): la transacción hizo rollback — el evento y todas sus
        // filas quedan EXACTAMENTE como antes del intento (nunca medio borrado).
        logger.error('[DELETE EVENT] Error:', err.message);
        res.status(500).json({ success: false, error: 'Error al eliminar el evento: ' + err.message });
    }
});

// ── v12.44.856 (auditoría 2026-12-28, A2): handler ORIGINALES del borrado, conservado SIN montar
// (regla del proyecto: no borrar funciones existentes). Hacía DELETE sueltos sin transacción y dejaba
// huérfanos y eventos medio borrados. El nuevo está montado justo arriba.
// eslint-disable-next-line no-unused-vars
async function deleteEventLegacy(req, res) {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    const targetId = castId('events', req.params.id);

    // Verificar permisos: PRODUCTOR solo puede borrar sus propios eventos
    if (req.userRole === 'PRODUCTOR') {
        const event = db.prepare("SELECT user_id FROM events WHERE id = ?").get(targetId);
        if (!event) {
            return res.status(404).json({ success: false, error: 'Evento no encontrado' });
        }
        if (event.user_id !== req.userId) {
            return res.status(403).json({ success: false, error: 'Acceso denegado' });
        }
    }

    // Eliminar en cascada todos los registros relacionados con el evento
    try {
        // Fase 6 (v12.44.820): algunas tablas del cascada pueden no existir según la
        // antigüedad/ramas de la instalación (p. ej. BD recién inicializada sin
        // event_wheels) — se borra solo de las que existan para no abortar el borrado.
        const tableExists = (t) => !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(t);
        // Obtener IDs de ruletas primero
        if (tableExists('event_wheels')) {
            const wheelRows = db.prepare("SELECT id FROM event_wheels WHERE event_id = ?").all(targetId);
            const wheelIds = wheelRows.map(w => w.id);

            // Eliminar participantes de ruletas primero
            if (wheelIds.length > 0) {
                for (const wheelId of wheelIds) {
                    for (const wt of ['wheel_participants', 'wheel_results', 'wheel_spins', 'wheel_leads']) {
                        if (tableExists(wt)) db.prepare(`DELETE FROM ${wt} WHERE wheel_id = ?`).run(wheelId);
                    }
                }
            }
        }

        // Eliminar registros relacionados en orden inverso a las dependencias
        for (const t of ['surveys', 'survey_responses', 'event_wheels', 'event_agenda', 'pre_registrations', 'guest_suggestions', 'guests', 'user_events']) {
            if (tableExists(t)) db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).run(targetId);
        }

        // Fase 6 (v12.44.820): FK entrantes — cualquier tabla con `event_id` que referencie
        // events(id) y que NO esté en el cascada de arriba abortaría el borrado con
        // "FOREIGN KEY constraint failed" (fallo intermitente según qué tablas existan).
        // Se detectan dinámicamente del esquema (patrón de database-manager) y se limpian.
        const fkTables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE '%REFERENCES events(%'").all();
        for (const { name } of fkTables) {
            try {
                const cols = db.prepare(`PRAGMA table_info(${name})`).all().map(c => c.name);
                if (cols.includes('event_id')) db.prepare(`DELETE FROM ${name} WHERE event_id = ?`).run(targetId);
            } catch (_) {}
        }

        // Eliminar el evento
        db.prepare("DELETE FROM events WHERE id = ?").run(targetId);
        // v12.44.848 (auditoría 2026-11-25, D5): la BD del evento (con los datos personales de sus invitados) quedaba
        // huérfana en disco para siempre. Se elimina junto con el evento (los respaldos la conservan 7 días).
        try { deleteEventDatabase(targetId); } catch (e) { logger.error('[DELETE EVENT] No se pudo eliminar la BD del evento ' + targetId + ': ' + e.message); }

        // INVALIDAR CACHÉ cuando se elimina un evento
        await del(CACHE_KEYS.EVENT_LIST);
        await del(`events:list:user:${req.userId}`);
        await del(CACHE_KEYS.EVENT(targetId));

        logAction(req, AUDIT_ACTIONS.EVENT_DELETED, { eventId: targetId });
        res.json({ success: true });
    } catch (err) {
        logger.error('[DELETE EVENT] Error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
}

// Obtener invitados de evento (con paginación)
router.get('/:id/guests', authMiddleware(), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const eId = castId('events', req.params.id);
        if (!eId) return res.status(400).json({ error: 'ID inválido' });
        const limit = Math.min(parseInt(req.query.limit) || 100, 500);
        const offset = parseInt(req.query.offset) || 0;
        // // v12.44.850 (auditoría 2026-11-25, D6): los invitados del evento viven en su BD propia
        const guestConn = getEventConnection(eId) || db;
        const { total } = guestConn.prepare("SELECT COUNT(*) as total FROM guests WHERE event_id = ?").get(eId);
        const rows = guestConn.prepare("SELECT id, name, email, phone, organization, position, gender, checked_in, checkin_time, qr_token, dietary_notes, created_at FROM guests WHERE event_id = ? ORDER BY name ASC LIMIT ? OFFSET ?").all(eId, limit, offset);
        res.json({ guests: rows, total, limit, offset });
    } catch(err) { logger.error('[EVENTS] Error listing guests:', err.message); res.status(500).json({ error: 'Error al listar invitados' }); }
});

// v12.44.856 (auditoría 2026-12-28, A3): las rutas de pre-registros de este archivo estaban rotas y
// capturaban las peticiones ANTES del router nuevo src/routes/preregistrations.routes.js (que se monta
// también en /api/events). Se DESMONTAN aquí: los handlers ORIGINALES quedan conservados como funciones
// con nombre (listPreRegistrationsLegacy / updatePreRegistrationStatusLegacy) SIN montar, para que el
// router nuevo reciba GET /:id/pre-registrations y PUT /pre-registrations/:id/status.

// ── handler ORIGINALES, conservados SIN montar (regla del proyecto: no borrar funciones existentes)
// eslint-disable-next-line no-unused-vars
function listPreRegistrationsLegacy(req, res) {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const eId = castId('events', req.params.id);
        const rows = db.prepare("SELECT id, name, email, phone, organization, position, gender, status, registered_at FROM pre_registrations WHERE event_id = ? AND status = 'PENDING' ORDER BY registered_at DESC").all(eId);
        res.json(rows);
    } catch(err) { logger.error('[EVENTS] Error listing pre-regs:', err.message); res.status(500).json({ error: 'Error al listar pre-registros' }); }
}

// eslint-disable-next-line no-unused-vars
function updatePreRegistrationStatusLegacy(req, res) {
    try {
        const preId = req.params.id;
        const { status } = req.body;
        if (!['APPROVED', 'REJECTED'].includes(status)) return res.status(400).json({ error: 'Estado inválido' });
        const pre = db.prepare("SELECT * FROM pre_registrations WHERE id = ?").get(preId);
        if (!pre) return res.status(404).json({ error: 'Pre-registro no encontrado' });
        if (status === 'APPROVED') {
            // Guest creation already handled above; nothing extra needed here
        }
        db.prepare("UPDATE pre_registrations SET status = ? WHERE id = ?").run(status, preId);
        res.json({ success: true });
    } catch(err) { logger.error('[EVENTS] Error updating pre-reg:', err.message); res.status(500).json({ error: 'Error al actualizar pre-registro' }); }
}

// Obtener usuarios asignados a un evento
router.get('/:eventId/users', authMiddleware(['ADMIN', 'PRODUCTOR']), eventAccessMiddleware(), (req, res) => {
    const eventId = castId('events', req.params.eventId);
    
    if (req.userRole === 'PRODUCTOR') {
        if (!hasEventAccess(req.userId, eventId, req.userRole)) {
            return res.status(403).json({ error: 'No tienes acceso a este evento' });
        }
    }
    
    const users = db.prepare(`
        SELECT u.id, u.username, u.display_name, u.role, u.status, ue.created_at as assigned_at
        FROM users u
        INNER JOIN user_events ue ON u.id = ue.user_id
        WHERE ue.event_id = ?
        ORDER BY u.display_name || u.username
    `).all(eventId);
    
    res.json(users);
});

// Asignar usuario a evento
router.post('/:eventId/users', authMiddleware(['ADMIN', 'PRODUCTOR']), eventAccessMiddleware(), (req, res) => {
    const { user_id } = req.body;
    const eventId = castId('events', req.params.eventId);
    
    logger.debug('[DEBUG EVENT POST] user_id:', user_id, 'eventId:', eventId, 'castEventId:', eventId); // v12.44.859 (M2): rutinario → debug
    
    if (!user_id) {
        return res.status(400).json({ error: 'user_id es requerido' });
    }
    
    if (!hasEventAccess(req.userId, eventId, req.userRole)) {
        return res.status(403).json({ error: 'No tienes acceso a este evento' });
    }
    
    const id = getValidId('user_events');
    logger.debug('[DEBUG EVENT POST] Insert id:', id, 'user_id:', user_id, 'event_id:', eventId); // v12.44.859 (M2)
    const result = db.prepare("INSERT OR IGNORE INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)")
      .run(id, user_id, eventId, new Date().toISOString());
    logger.debug('[DEBUG EVENT POST] Insert result:', result); // v12.44.859 (M2)
    
    // Verificar inserción
    const check = db.prepare("SELECT * FROM user_events WHERE event_id = ? AND user_id = ?").get(eventId, user_id);
    logger.debug('[DEBUG EVENT POST] Check after insert:', check); // v12.44.859 (M2)
    
    res.json({ success: true });
});

// Eliminar usuario de evento
router.delete('/:eventId/users/:userId', authMiddleware(['ADMIN', 'PRODUCTOR']), eventAccessMiddleware(), (req, res) => {
    const eventId = castId('events', req.params.eventId);
    const userId = castId('users', req.params.userId);
    
    if (!hasEventAccess(req.userId, eventId, req.userRole)) {
        return res.status(403).json({ error: 'No tienes acceso a este evento' });
    }
    
    db.prepare("DELETE FROM user_events WHERE event_id = ? AND user_id = ?").run(eventId, userId);
    res.json({ success: true });
});

// ═══ GESTIÓN DE BASE DE DATOS POR EVENTO ═══

// v12.44.856 (auditoría 2026-12-28, A5 — decisión del dueño: DESMONTAR): POST /:id/database creaba una
// base VACÍA para un evento que ya tenía invitados (los invitados "desaparecían" del panel) y
// DELETE /:id/database borraba la base del evento con TODOS sus invitados. Ambas dejan de funcionar:
// responden 410 ( Gone ) a cualquier usuario autenticado. Los handlers ORIGINALES quedan conservados
// como funciones con nombre (createEventDatabaseLegacy / deleteEventDatabaseLegacy) SIN montar.
// Nota F1-front: el botón "🗑 Borrar DB" del panel llamaba a DELETE /:id/database — lo retira ese agente.

// POST /api/events/:id/database - RETIRADO (410): crear/cambiar la base de un evento en marcha destruía el acceso a sus datos
router.post('/:id/database', authMiddleware(), (req, res) => {
    res.status(410).json({
        success: false,
        error: 'Retirado por seguridad: crear o cambiar la base de datos de un evento en marcha hacía desaparecer a sus invitados. Los eventos nuevos ya nacen con su propia base; si necesitas otro evento, créalo nuevo desde el panel.'
    });
});

// DELETE /api/events/:id/database - RETIRADO (410): esta acción borraba la base del evento con todos sus invitados
router.delete('/:id/database', authMiddleware(), (req, res) => {
    res.status(410).json({
        success: false,
        error: 'Retirado por seguridad: esta acción borraba la base de datos del evento con TODOS sus invitados. Para eliminar el evento completo usa "Borrar evento"; los invitados no se borran solos.'
    });
});

// ── v12.44.856 (auditoría 2026-12-28, A5): handler ORIGINALES del conmutador de base de datos,
// conservados SIN montar (regla del proyecto: no borrar funciones existentes).
// eslint-disable-next-line no-unused-vars
async function createEventDatabaseLegacy(req, res) {
    const eventId = castId('events', req.params.id);
    if (!eventId) {
        return res.status(400).json({ success: false, error: 'ID de evento no válido' });
    }

    const event = db.prepare("SELECT * FROM events WHERE id = ?").get(eventId);
    if (!event) {
        return res.status(404).json({ success: false, error: 'Evento no encontrado' });
    }

    if (event.has_own_db === 1) {
        return res.json({ success: true, message: 'El evento ya tiene base de datos independiente' });
    }

    try {
        const eventDb = createEventDatabase(eventId);
        if (eventDb) {
            // Actualizar campo en la tabla events
            db.prepare("UPDATE events SET has_own_db = 1 WHERE id = ?").run(eventId);

            // Invalidar cache
            await del(CACHE_KEYS.EVENT(eventId));

            return res.json({ success: true, message: 'Base de datos independiente creada' });
        } else {
            return res.status(500).json({ success: false, error: 'Error al crear base de datos' });
        }
    } catch (error) {
        logger.error('Error creando base de datos del evento:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
}

// eslint-disable-next-line no-unused-vars
async function deleteEventDatabaseLegacy(req, res) {
    const eventId = castId('events', req.params.id);
    if (!eventId) {
        return res.status(400).json({ success: false, error: 'ID de evento no válido' });
    }

    const event = db.prepare("SELECT * FROM events WHERE id = ?").get(eventId);
    if (!event) {
        return res.status(404).json({ success: false, error: 'Evento no encontrado' });
    }

    if (event.has_own_db !== 1) {
        return res.json({ success: true, message: 'El evento no tiene base de datos independiente' });
    }

    try {
        const deleted = deleteEventDatabase(eventId);
        if (deleted) {
            // Actualizar campo en la tabla events
            db.prepare("UPDATE events SET has_own_db = 0 WHERE id = ?").run(eventId);

            // Invalidar cache
            await del(CACHE_KEYS.EVENT(eventId));

            return res.json({ success: true, message: 'Base de datos independiente eliminada' });
        } else {
            return res.status(500).json({ success: false, error: 'Error al eliminar base de datos' });
        }
    } catch (error) {
        logger.error('Error eliminando base de datos del evento:', error);
        return res.status(500).json({ success: false, error: error.message });
    }
}

// GET /api/events/:id/database - Verificar estado de base de datos del evento
router.get('/:id/database', authMiddleware(), (req, res) => {
    const eventId = castId('events', req.params.id);
    if (!eventId) {
        return res.status(400).json({ error: 'ID de evento no válido' });
    }
    
    const event = db.prepare("SELECT id, name, has_own_db FROM events WHERE id = ?").get(eventId);
    if (!event) {
        return res.status(404).json({ error: 'Evento no encontrado' });
    }
    
    const hasDb = eventDatabaseExists(eventId);
    
    res.json({
        eventId: event.id,
        eventName: event.name,
        has_own_db: event.has_own_db,
        database_exists: hasDb,
        status: event.has_own_db === 1 && hasDb ? 'active' : 'inactive'
    });
});

// ═════════════════════════════════════════════════════════════
// GESTIÓN DE ASISTENCIA (DASHBOARD UNIFICADO V12.44.299)
// ═════════════════════════════════════════════════════════════

// GET /api/events/:id/attendance - Obtener lista de asistencia (vía tabla guests)
router.get('/:id/attendance', authMiddleware(), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    const eventId = castId('events', req.params.id);
    if (!eventId) return res.status(400).json({ error: 'ID de evento no válido' });
    
    try {
        // V12.44.342: Usar getEventDbForAttendance para consistency con guests.routes
        const targetDb = getEventDbForAttendance(eventId);
        
        logger.debug('[ATTENDANCE DEBUG] eventId:', eventId); // v12.44.859 (M2): rutinario → debug
        logger.debug('[ATTENDANCE DEBUG] targetDb es DB sistema?:', targetDb === db);
        
        const attendance = targetDb.prepare(`
            SELECT 
                g.id as client_id, 
                g.name as client_name, 
                g.email as client_email, 
                g.phone as client_phone, 
                g.organization, 
                g.qr_token,
                COALESCE(g.cargo, g.position) as cargo, 
                g.vegano, 
                g.status,
                g.category_id,
                c.name as category_name,
                c.color as category_color,
                COALESCE(g.restricciones, g.dietary_notes) as restricciones, 
                g.checked_in as validated, g.checkin_time as validated_at
            FROM guests g
            LEFT JOIN guest_categories c ON g.category_id = c.id
            WHERE g.event_id = ?
            ORDER BY g.name ASC
        `).all(eventId);
        
        logger.debug('[ATTENDANCE DEBUG] Registros encontrados:', attendance.length); // v12.44.859 (M2)
        
        res.json(attendance);
    } catch (e) {
        logger.error('[ATTENDANCE] Error obteniendo asistencia:', e.message);
        res.status(500).json({ error: 'Error obteniendo asistencia desde guests' });
    }
});

// POST /api/events/:id/attendance - Agregar asistente manual
router.post('/:id/attendance', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    const eventId = castId('events', req.params.id);
    const { name, email, phone, organization, cargo, vegano, restricciones, category_id } = req.body;
    
    if (!eventId || !name) return res.status(400).json({ error: 'ID de evento y nombre requeridos' });
    
    try {
        const targetDb = getEventDbForAttendance(eventId);
        const { v4: uuidv4 } = require('uuid');
        const id = uuidv4();
        const now = new Date().toISOString();
        
        // Verificar cupo por categoria para waitlist
        let isWaitlisted = false;
        let waitlistPosition = null;
        if (category_id) {
            const cat = targetDb.prepare("SELECT capacity FROM guest_categories WHERE id = ? AND event_id = ?").get(category_id, eventId);
            if (cat && cat.capacity > 0) {
                const activeCount = targetDb.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ? AND category_id = ? AND (status IS NULL OR status != 'waitlisted')").get(eventId, category_id);
                if (activeCount.c >= cat.capacity) {
                    isWaitlisted = true;
                    const maxPos = targetDb.prepare("SELECT MAX(waitlist_position) as m FROM guests WHERE event_id = ? AND category_id = ? AND status = 'waitlisted'").get(eventId, category_id);
                    waitlistPosition = (maxPos.m || 0) + 1;
                }
            }
        }
        
        // v12.44.854 (auditoría 2026-12-28, hallazgo de la validación en vivo): el asistente añadido a mano
        // nacía SIN qr_token — no tenía código para su ticket y el kiosco no podía registrar su entrada
        // (el enlace de su token devolvía {token:null}). Todo invitado nace ahora con su QR, como en el
        // registro público y en la importación.
        const qrToken = uuidv4();
        targetDb.prepare(`
            INSERT INTO guests (
                id, event_id, name, email, phone, organization, position, cargo, 
                vegano, dietary_notes, restricciones, category_id, status, waitlist_position, waitlisted_at, qr_token, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            id, eventId, name, email || null, phone || null, organization || null, 
            cargo || null, cargo || null, vegano || 'NO', 
            restricciones || null, restricciones || null, category_id || null,
            isWaitlisted ? 'waitlisted' : null,
            isWaitlisted ? waitlistPosition : null,
            isWaitlisted ? now : null,
            qrToken,
            now
        );
        
        res.json({ success: true, id, qrToken: qrToken, waitlisted: isWaitlisted, waitlistPosition });
    } catch (e) {
        if (e.message.includes('UNIQUE constraint failed')) {
            return res.status(400).json({ error: 'El email ya está registrado para este evento' });
        }
        logger.error('[ATTENDANCE] Error al agregar:', e.message);
        res.status(500).json({ error: 'Error agregando invitado' });
    }
});

// PUT /api/events/:id/attendance/:id - Actualizar asistente (Dashboard)
router.put('/:id/attendance/:attendanceId', authMiddleware(), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    const eventId = castId('events', req.params.id);
    const attendanceId = req.params.attendanceId;
    const { validated, organization, cargo, vegano, restricciones, category_id } = req.body;
    
    if (!eventId) return res.status(400).json({ error: 'ID de evento no válido' });
    
    try {
        const targetDb = getEventDbForAttendance(eventId);
        const now = new Date().toISOString();
        
        targetDb.prepare(`
            UPDATE guests 
            SET checked_in = ?, checkin_time = ?,
                status = CASE WHEN ? = 1 THEN 'attended' ELSE status END,
                organization = COALESCE(?, organization),
                cargo = COALESCE(?, cargo),
                position = COALESCE(?, position),
                vegano = COALESCE(?, vegano),
                restricciones = COALESCE(?, restricciones),
                dietary_notes = COALESCE(?, dietary_notes),
                category_id = ?
            WHERE event_id = ? AND id = ?
        `).run(
            validated || 0, validated === 1 ? now : null,
            validated,
            organization, cargo, cargo, vegano, restricciones, restricciones,
            category_id || null, eventId, attendanceId
        );
        
        // Si se valido, registrar en guest_status_log si no estaba ya en attended
        if (validated === 1) {
            const guest = targetDb.prepare("SELECT status FROM guests WHERE id = ? AND event_id = ?").get(attendanceId, eventId);
            if (guest && guest.status !== 'attended') {
                targetDb.prepare("INSERT INTO guest_status_log (guest_id, event_id, from_status, to_status, changed_by) VALUES (?, ?, ?, ?, ?)").run(
                    attendanceId, eventId, guest.status || 'lead', 'attended', req.userId || 'system'
                );
            }
        }
        
        res.json({ success: true });
    } catch (e) {
        logger.error('[ATTENDANCE] Error actualizando:', e.message);
        res.status(500).json({ error: 'Error actualizando datos de invitado' });
    }
});

// DELETE /api/events/:id/attendance/:attendanceId - Eliminar asistente
router.delete('/:id/attendance/:attendanceId', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    const eventId = castId('events', req.params.id);
    const attendanceId = req.params.attendanceId;
    
    if (!eventId || !attendanceId) return res.status(400).json({ error: 'IDs requeridos' });
    
    try {
        const targetDb = getEventDbForAttendance(eventId);
        
        // Obtener datos del invitado antes de eliminar
        const deleted = targetDb.prepare("SELECT id, name, email, category_id, status, waitlist_position FROM guests WHERE id = ? AND event_id = ?").get(attendanceId, eventId);
        
        targetDb.prepare('DELETE FROM guests WHERE event_id = ? AND id = ?').run(eventId, attendanceId);
        
        // Si se elimino un invitado activo (no waitlisted), promover al primero en waitlist de esa categoria
        if (deleted && deleted.status !== 'waitlisted') {
            const catId = deleted.category_id;
            const next = targetDb.prepare("SELECT id, name, email, category_id FROM guests WHERE event_id = ? AND category_id = ? AND status = 'waitlisted' ORDER BY waitlist_position ASC LIMIT 1").get(eventId, catId);
            if (next) {
                const now = new Date().toISOString();
                targetDb.prepare("UPDATE guests SET status = 'lead', waitlist_position = NULL, promoted_at = ? WHERE id = ?").run(now, next.id);
                // Re-numerar los waitlisted restantes
                const remaining = targetDb.prepare("SELECT id FROM guests WHERE event_id = ? AND category_id = ? AND status = 'waitlisted' ORDER BY waitlist_position ASC").all(eventId, catId);
                remaining.forEach(function(g, idx) {
                    targetDb.prepare("UPDATE guests SET waitlist_position = ? WHERE id = ?").run(idx + 1, g.id);
                });
                // Registrar en auditoria
                logAction(req, AUDIT_ACTIONS.WAITLIST_PROMOTED, { guestId: next.id, name: next.name, email: next.email, categoryId: catId, eventId });
            }
        }
        
        res.json({ success: true });
    } catch (e) {
        logger.error('[ATTENDANCE] Error eliminando:', e.message);
        res.status(500).json({ error: 'Error eliminando invitado' });
    }
});

// ══════════════════════════════════════════════════════════════
// CLONAR EVENTO
// ══════════════════════════════════════════════════════════════
// v12.44.856 (auditoría 2026-12-28, M13): el clon a medias. Antes solo copiaba la configuración y
// (opcionalmente) invitados; no copiaba categorías, agenda (sesiones) ni encuestas, y los invitados
// copiados conservaban un category_id de categorías que NO existían en la copia. Ahora copia también:
//   - guest_categories (ids NUEVOS, remapeando el category_id de los invitados copiados)
//   - agenda/sesiones: event_agenda (maestra), sessions + seat_layouts + session_guests (base del clon)
//   - encuestas: survey_templates + survey_questions (maestra, ids NUEVOS)
// Cada cosa en la base que le corresponde: invitados/categorías/sesiones se leen con getEventDb(eventId)
// (su base propia si tiene, y si no la maestra) y se escriben en la base propia de la copia. Las
// encuestas y la agenda viven en la MAESTRA (así trabaja src/routes/surveys.routes.js), con event_id nuevo.
// La copia SIEMPRE nace con base propia (política V12.44.299), incluso si el original no la tenía.
router.post('/:id/clone', authMiddleware(['ADMIN', 'PRODUCTOR']), async (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const eventId = castId('events', req.params.id);
        if (!eventId) return res.status(400).json({ error: 'ID de evento inválido' });

        const original = db.prepare("SELECT * FROM events WHERE id = ?").get(eventId);
        if (!original) return res.status(404).json({ error: 'Evento no encontrado' });

        const newId = getValidId('events');
        const now = new Date().toISOString();
        const newName = `${original.name} (copia)`;
        // (req.body puede ser undefined en un POST sin cuerpo)
        const copyGuests = !!(req.body || {}).copyGuests;

        db.prepare(`
            INSERT INTO events (
                id, user_id, name, date, location, logo_url, description, status, created_at, group_id, end_date,
                reg_title, reg_welcome_text, reg_success_message, reg_policy,
                reg_show_phone, reg_show_org, reg_show_position, reg_show_vegan,
                reg_show_dietary, reg_show_gender, reg_require_agreement, reg_min_age,
                qr_color_dark, qr_color_light, qr_logo_url, ticket_bg_url, ticket_accent_color,
                reg_email_whitelist, reg_email_blacklist, has_own_db, has_wheel
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            newId, req.userId, newName, original.date, original.location, original.logo_url, original.description, now, original.group_id, original.end_date,
            original.reg_title, original.reg_welcome_text, original.reg_success_message, original.reg_policy,
            original.reg_show_phone, original.reg_show_org, original.reg_show_position, original.reg_show_vegan,
            original.reg_show_dietary, original.reg_show_gender, original.reg_require_agreement, original.reg_min_age || 0,
            original.qr_color_dark, original.qr_color_light, original.qr_logo_url, original.ticket_bg_url, original.ticket_accent_color,
            original.reg_email_whitelist, original.reg_email_blacklist, 1, 0
        );

        // v12.44.854 (auditoría 2026-12-28, C2b): la copia recibe su PROPIO token de kiosco (nunca se hereda el del original)
        const cloneKioskToken = uuidv4();
        db.prepare("UPDATE events SET kiosk_token = ? WHERE id = ?").run(cloneKioskToken, newId);

        // v12.44.856 (integración, M13): la copia también hereda la CONFIGURACIÓN que el INSERT de arriba
        // dejaba fuera — logo del formulario, diseño de la página pública y de los gafetes, textos y
        // color de marca, CSS propio, mapa, enlaces de música y video, cupo de acompañantes y el ajuste
        // de pre-inscripción. Sin esto, un "evento del año siguiente" nacía sin su marca y su página.
        // NO se heredan: la vinculación con Google (es de la cuenta externa y arrastra su estado de
        // sincronización), la clave del kiosco (propia, arriba) y la ruleta.
        // El cobro (pasarela y cuentas) solo lo hereda una copia hecha por el MISMO dueño del original;
        // un clon hecho por otra persona nace sin pago activado, para no arrastrar cuentas ajenas.
        const eventColumns = new Set(db.prepare('PRAGMA table_info(events)').all().map(c => c.name));
        const inherited = ['reg_logo_url', 'badge_config', 'landing_config', 'brand_header_html', 'brand_footer_html',
            'brand_primary_color', 'brand_logo_url', 'custom_css', 'latitude', 'longitude', 'map_zoom',
            'music_url', 'video_conference_url', 'plus_one_quota', 'pre_registration_enabled'];
        if (req.userId === original.user_id) inherited.push('payment_required', 'currency', 'stripe_account', 'paypal_email');
        const inheritCols = inherited.filter(c => eventColumns.has(c));
        if (inheritCols.length) {
            db.prepare(`UPDATE events SET ${inheritCols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`)
                .run(...inheritCols.map(c => original[c] === undefined ? null : original[c]), newId);
        }

        // v12.44.856 (M13): la copia SIEMPRE crea su base propia (antes solo si el original la tenía;
        // quedaba has_own_db=1 sin archivo cuando el original era 0)
        createEventDatabase(newId);

        try {
            // Fuente de datos de evento: la base del original si tiene (getEventDb), si no la maestra.
            const sourceDb = getEventDb(eventId);
            // Destino: la base propia del clon. Si no se pudo crear, no escribimos en la maestra por error.
            const cloneDb = getEventDb(newId);
            const cloneHasOwnDb = cloneDb && cloneDb !== db && eventDatabaseExists(newId);

            // ── 1) Categorías de invitados: ids NUEVOS en la base del clon ──
            const catMap = new Map(); // id viejo -> id nuevo
            if (cloneHasOwnDb) {
                const cats = sourceDb.prepare("SELECT * FROM guest_categories WHERE event_id = ?").all(eventId);
                for (const c of cats) {
                    const newCatId = uuidv4();
                    catMap.set(c.id, newCatId);
                    cloneDb.prepare("INSERT INTO guest_categories (id, event_id, name, color, capacity, sort_order, created_at, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
                        .run(newCatId, newId, c.name, c.color, c.capacity, c.sort_order, c.created_at || now, c.price);
                }
                if (cats.length) logger.info(`[CLONE] ${cats.length} categorías copiadas al evento ${newId}`);
            }

            // ── 2) Invitados (si copyGuests): category_id remapeado a las categorías NUEVAS ──
            const guestMap = new Map(); // id viejo -> id nuevo
            if (copyGuests && cloneHasOwnDb) {
                const guests = sourceDb.prepare("SELECT * FROM guests WHERE event_id = ?").all(eventId);
                if (guests.length > 0) {
                    let copied = 0;
                    // v12.44.848 (auditoría 2026-11-25, N16): el INSERT se arma con las columnas reales
                    // de la tabla de destino (PRAGMA table_info), no con una lista fija.
                    const guestCols = cloneDb.prepare("PRAGMA table_info(guests)").all().map(function(c) { return c.name; });
                    for (const g of guests) {
                        const newGuestId = getValidId('guests');
                        guestMap.set(g.id, newGuestId);
                        const newQrToken = uuidv4();
                        const guestRow = Object.assign({}, g, {
                            id: newGuestId,
                            event_id: newId,
                            category_id: catMap.get(g.category_id) || null, // M13: categoría NUEVA de la copia
                            qr_token: newQrToken,
                            checked_in: 0, checkin_time: null, validated: 0
                        });
                        const useCols = guestCols.filter(function(c) { return c in guestRow; });
                        cloneDb.prepare('INSERT INTO guests (' + useCols.join(', ') + ') VALUES (' + useCols.map(function() { return '?'; }).join(', ') + ')')
                            .run(...useCols.map(function(c) { return guestRow[c] === undefined ? null : guestRow[c]; }));
                        copied++;
                    }
                    logger.info(`[CLONE] ${copied} invitados copiados al evento ${newId}`);
                }
            }

            // ── 3) Sesiones/agenda: seat_layouts -> sessions -> session_guests (en ese orden, por las referencias) ──
            if (cloneHasOwnDb) {
                const layoutMap = new Map();
                const layouts = sourceDb.prepare("SELECT * FROM seat_layouts WHERE event_id = ?").all(eventId);
                for (const l of layouts) {
                    const newLayoutId = uuidv4();
                    layoutMap.set(l.id, newLayoutId);
                    cloneDb.prepare("INSERT INTO seat_layouts (id, event_id, name, config, created_at) VALUES (?, ?, ?, ?, ?)")
                        .run(newLayoutId, newId, l.name, l.config, l.created_at || now);
                }

                const sessionMap = new Map();
                const sessions = sourceDb.prepare("SELECT * FROM sessions WHERE event_id = ?").all(eventId);
                for (const s of sessions) {
                    const newSessionId = uuidv4();
                    sessionMap.set(s.id, newSessionId);
                    cloneDb.prepare("INSERT INTO sessions (id, event_id, title, description, date, start_time, end_time, capacity, location, sort_order, created_at, layout_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
                        .run(newSessionId, newId, s.title, s.description, s.date, s.start_time, s.end_time, s.capacity, s.location, s.sort_order, s.created_at || now, layoutMap.get(s.layout_id) || null);
                }

                // Asignaciones invitado-sesión: solo tienen sentido si se copiaron los invitados
                if (copyGuests && guestMap.size > 0) {
                    const assigns = sourceDb.prepare("SELECT * FROM session_guests WHERE event_id = ?").all(eventId);
                    if (assigns.length > 0) {
                        // v12.44.856 (M13): el INSERT se arma con las columnas REALES de la base destino
                        // (patrón N16) — las bases de evento recién creadas pueden carecer de columnas
                        // tardías como session_guests.seat_id y un INSERT con columnas fijas abortaría.
                        const sgCols = cloneDb.prepare("PRAGMA table_info(session_guests)").all().map(function(c) { return c.name; });
                        for (const a of assigns) {
                            const newGuestId2 = guestMap.get(a.guest_id);
                            const newSessionId2 = sessionMap.get(a.session_id);
                            if (!newGuestId2 || !newSessionId2) continue;
                            const sgRow = Object.assign({}, a, {
                                id: uuidv4(), session_id: newSessionId2, guest_id: newGuestId2,
                                event_id: newId, checked_in: 0, checkin_time: null
                            });
                            const useSgCols = sgCols.filter(function(c) { return c in sgRow; });
                            cloneDb.prepare('INSERT OR IGNORE INTO session_guests (' + useSgCols.join(', ') + ') VALUES (' + useSgCols.map(function() { return '?'; }).join(', ') + ')')
                                .run(...useSgCols.map(function(c) { return sgRow[c] === undefined ? null : sgRow[c]; }));
                        }
                    }
                }
                if (sessions.length) logger.info(`[CLONE] ${sessions.length} sesiones copiadas al evento ${newId}`);
            }

            // ── 4) Agenda del evento (tabla event_agenda, vive en la MAESTRA) ──
            const agendaRows = db.prepare("SELECT * FROM event_agenda WHERE event_id = ?").all(eventId);
            for (const a of agendaRows) {
                const agendaId = getValidId('event_agenda') || uuidv4();
                db.prepare("INSERT INTO event_agenda (id, event_id, title, description, start_time, end_time, speaker, location, sort_order, duration, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
                    .run(agendaId, newId, a.title, a.description, a.start_time, a.end_time, a.speaker, a.location, a.sort_order, a.duration, a.created_at || now);
            }

            // ── 5) Encuestas del evento (viven en la MAESTRA, igual que en surveys.routes.js) ──
            const templates = db.prepare("SELECT * FROM survey_templates WHERE event_id = ?").all(eventId);
            for (const t of templates) {
                const newTemplateId = uuidv4();
                db.prepare("INSERT INTO survey_templates (id, event_id, title, description, status, total_responses, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
                    .run(newTemplateId, newId, t.title, t.description, t.status, 0, now, now);
                const questions = db.prepare("SELECT * FROM survey_questions WHERE template_id = ?").all(t.id);
                for (const q of questions) {
                    db.prepare("INSERT INTO survey_questions (id, template_id, type, title, description, options_json, required, order_index, section, image_url, has_other, conditional_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
                        .run(uuidv4(), newTemplateId, q.type, q.title, q.description, q.options_json, q.required, q.order_index, q.section, q.image_url, q.has_other, q.conditional_json, now);
                }
                if (questions.length) logger.info(`[CLONE] encuesta "${t.title}" copiada con ${questions.length} preguntas al evento ${newId}`);
            }
        } catch (dataErr) {
            // Un fallo copiando datos no invalida el evento clonado (igual que antes con los invitados),
            // pero se deja registrado para diagnosticarlo.
            logger.error('[CLONE] Error copiando datos al evento clonado:', dataErr.message);
        }

        const userEventId = getValidId('user_events');
        db.prepare("INSERT OR IGNORE INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)")
            .run(userEventId, req.userId, newId, now);

        await del(CACHE_KEYS.EVENT_LIST);
        logAction(req, AUDIT_ACTIONS.EVENT_CREATED, { eventId: newId, name: newName, clonedFrom: eventId });

        res.json({ success: true, eventId: newId, name: newName });
    } catch (e) {
        logger.error('[CLONE] Error clonando evento:', e);
        res.status(500).json({ error: 'Error al clonar el evento: ' + e.message });
    }
});

// ── v12.44.856 (auditoría 2026-12-28, M13): handler ORIGINALES del clon, conservado SIN montar
// (regla del proyecto: no borrar funciones existentes). Copiaba solo config e invitados, sin
// categorías/sesiones/encuestas, y dejaba category_id rotos en la copia.
// eslint-disable-next-line no-unused-vars
async function cloneEventLegacy(req, res) {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const eventId = castId('events', req.params.id);
        if (!eventId) return res.status(400).json({ error: 'ID de evento inválido' });

        const original = db.prepare("SELECT * FROM events WHERE id = ?").get(eventId);
        if (!original) return res.status(404).json({ error: 'Evento no encontrado' });

        const newId = getValidId('events');
        const now = new Date().toISOString();
        const newName = `${original.name} (copia)`;

        db.prepare(`
            INSERT INTO events (
                id, user_id, name, date, location, logo_url, description, status, created_at, group_id, end_date,
                reg_title, reg_welcome_text, reg_success_message, reg_policy,
                reg_show_phone, reg_show_org, reg_show_position, reg_show_vegan,
                reg_show_dietary, reg_show_gender, reg_require_agreement, reg_min_age,
                qr_color_dark, qr_color_light, qr_logo_url, ticket_bg_url, ticket_accent_color,
                reg_email_whitelist, reg_email_blacklist, has_own_db, has_wheel
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            newId, req.userId, newName, original.date, original.location, original.logo_url, original.description, now, original.group_id, original.end_date,
            original.reg_title, original.reg_welcome_text, original.reg_success_message, original.reg_policy,
            original.reg_show_phone, original.reg_show_org, original.reg_show_position, original.reg_show_vegan,
            original.reg_show_dietary, original.reg_show_gender, original.reg_require_agreement, original.reg_min_age || 0,
            original.qr_color_dark, original.qr_color_light, original.qr_logo_url, original.ticket_bg_url, original.ticket_accent_color,
            original.reg_email_whitelist, original.reg_email_blacklist, original.has_own_db || 1, 0
        );

        // v12.44.854 (auditoría 2026-12-28, C2b): la copia recibe su PROPIO token de kiosco (nunca se hereda el del original)
        const cloneKioskToken = uuidv4();
        db.prepare("UPDATE events SET kiosk_token = ? WHERE id = ?").run(cloneKioskToken, newId);

        if (original.has_own_db) {
            createEventDatabase(newId);
        }

        // Copiar invitados si se solicita. (req.body puede ser undefined en un POST sin
        // cuerpo: el cliente que no envía opciones no debe romper el clon)
        if ((req.body || {}).copyGuests && original.has_own_db) {
            try {
                const sourceDb = getEventConnection(eventId);
                if (sourceDb) {
                    const guests = sourceDb.prepare("SELECT * FROM guests WHERE event_id = ?").all(eventId);
                    const targetDb = getEventConnection(newId);
                    if (targetDb && guests.length > 0) {
                        let copied = 0;
                        for (const g of guests) {
                            const newGuestId = getValidId('guests');
                            const newQrToken = uuidv4();
                            // v12.44.848 (auditoría 2026-11-25, N16): la lista fija usaba columnas que no existen en la BD de evento
                            // (group_id, client_id) y siempre fallaba: los invitados no se copiaban. Se arma con
                            // las columnas reales de la tabla de destino.
                            const guestCols = targetDb.prepare("PRAGMA table_info(guests)").all().map(function(c) { return c.name; });
                            const guestRow = Object.assign({}, g, { id: newGuestId, event_id: newId, qr_token: newQrToken, checked_in: 0, checkin_time: null, validated: 0 });
                            const useCols = guestCols.filter(function(c) { return c in guestRow; });
                            targetDb.prepare('INSERT INTO guests (' + useCols.join(', ') + ') VALUES (' + useCols.map(function() { return '?'; }).join(', ') + ')')
                                .run(...useCols.map(function(c) { return guestRow[c] === undefined ? null : guestRow[c]; }));
                            copied++;
                        }
                        logger.info(`[CLONE] ${copied} invitados copiados al evento ${newId}`);
                    }
                }
            } catch (guestErr) {
                logger.error('[CLONE] Error copiando invitados:', guestErr.message);
            }
        }

        const userEventId = getValidId('user_events');
        db.prepare("INSERT OR IGNORE INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)")
            .run(userEventId, req.userId, newId, now);

        await del(CACHE_KEYS.EVENT_LIST);
        logAction(req, AUDIT_ACTIONS.EVENT_CREATED, { eventId: newId, name: newName, clonedFrom: eventId });

        res.json({ success: true, eventId: newId, name: newName });
    } catch (e) {
        logger.error('[CLONE] Error clonando evento:', e);
        res.status(500).json({ error: 'Error al clonar el evento: ' + e.message });
    }
}

// ── Badge Config (diseno de gafetes) ──

const badgeStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        const dir = path.join(uploadsBase(), 'logos');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname);
        cb(null, `badge_${req.params.id}_${Date.now()}${ext}`);
    }
});
const uploadLogo = multer({ storage: badgeStorage, limits: { fileSize: 2 * 1024 * 1024 }, fileFilter: (req, file, cb) => {
    const allowed = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];
    cb(null, allowed.includes(path.extname(file.originalname).toLowerCase()));
} });

// GET /api/events/:id/badge-config
router.get('/:id/badge-config', authMiddleware(), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const event = db.prepare("SELECT badge_config FROM events WHERE id = ?").get(req.params.id);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
        let badgeCfg = null;
        if (event.badge_config) { try { badgeCfg = JSON.parse(event.badge_config); } catch(e) { badgeCfg = {}; } }
        res.json({ badgeConfig: badgeCfg });
    } catch (err) {
        logger.error('[BADGE_CONFIG] Error:', err.message);
        res.status(500).json({ error: 'Error al obtener config' });
    }
});

// PUT /api/events/:id/badge-config
router.put('/:id/badge-config', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        // v12.44.846 (auditoría 2026-11-25, S4): la ruta del logo se valida al guardar (antes se
        // aceptaba cualquier texto y luego se borraba del disco tal cual)
        const cfg = req.body.config || {};
        if (cfg.logo !== undefined && !isSafeBadgeLogo(cfg.logo)) {
            return res.status(400).json({ error: 'Logo de gafete inválido' });
        }
        const config = JSON.stringify(cfg);
        db.prepare("UPDATE events SET badge_config = ? WHERE id = ?").run(config, req.params.id);
        res.json({ success: true });
    } catch (err) {
        logger.error('[BADGE_CONFIG] Error:', err.message);
        res.status(500).json({ error: 'Error al guardar config' });
    }
});

// POST /api/events/:id/badge-logo
router.post('/:id/badge-logo', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    uploadLogo.single('logo')(req, res, (err) => {
        if (err) return res.status(400).json({ error: 'Error al subir: ' + (err.message || 'archivo invalido') });
        if (!req.file) return res.status(400).json({ error: 'No se envio archivo' });
        const url = `/uploads/logos/${req.file.filename}`;
        res.json({ success: true, url });
    });
});

// DELETE /api/events/:id/badge-logo
router.delete('/:id/badge-logo', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const event = db.prepare("SELECT badge_config FROM events WHERE id = ?").get(req.params.id);
        if (event && event.badge_config) {
            let config = {};
            try { config = JSON.parse(event.badge_config); } catch(e) { config = {}; }
            if (config.logo) {
                // v12.44.846 (auditoría 2026-11-25, S4): antes se borraba la ruta que viniera en la
                // config (../../.env borraba archivos del servidor) y, por un directorio base
                // equivocado, nunca borraba el logo real. Ahora solo se borra un logo válido que
                // ningún otro evento use.
                try {
                    const fs = require('fs'), path = require('path');
                    if (isSafeBadgeLogo(config.logo)) {
                        const others = db.prepare("SELECT COUNT(*) AS c FROM events WHERE id != ? AND badge_config LIKE ?").get(req.params.id, '%' + config.logo + '%');
                        if (others.c === 0) {
                            const logoPath = path.resolve(uploadsBase(), config.logo.replace(/^\/uploads\//, ''));
                            if (fs.existsSync(logoPath)) fs.unlinkSync(logoPath);
                        }
                    } else {
                        logger.warn('[BADGE_CONFIG] Intento de borrar un logo con ruta inválida; se ignora');
                    }
                } catch(e) {}
            }
            delete config.logo;
            db.prepare("UPDATE events SET badge_config = ? WHERE id = ?").run(JSON.stringify(config), req.params.id);
        }
        res.json({ success: true });
    } catch (err) {
        logger.error('[BADGE_CONFIG] Error:', err.message);
        res.status(500).json({ error: 'Error al eliminar logo' });
    }
});

// ─── Branding (BL-16) ───

router.get('/:id/branding', authMiddleware(), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const event = db.prepare("SELECT custom_css, brand_header_html, brand_footer_html, brand_primary_color, brand_logo_url, logo_url, reg_logo_url, ticket_bg_url, ticket_accent_color, qr_color_dark, qr_color_light FROM events WHERE id = ?").get(req.params.id);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });
        res.json(event);
    } catch(err) { res.status(500).json({ error: err.message }); }
});

router.put('/:id/branding', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    // v12.44.846 (auditoría 2026-11-25, S11): control de acceso al evento
    if (!requireEventAccess(req, res)) return;
    try {
        const d = req.body;
        // v12.44.859 (auditoría 2026-12-28, Fase 4): cada campo solo se toca si viene en la petición, y
        // una cadena vacía SÍ vacía el campo. Antes `d.x || null` trataba '' como «no enviado», así que
        // un color, una cabecera o una hoja propios no se podían quitar nunca. Además se recortan al
        // guardar a los mismos topes que aplica el registro público al servirlos (src/routes/brand.routes.js).
        const TOPE_HTML_MARCA = 5000, TOPE_CSS_MARCA = 50 * 1024;
        const guardar = (valor, tope) => (d === undefined || valor === undefined) ? null : String(valor).slice(0, tope);
        // BLOQUE RETIRADO (v12.44.859): los cinco campos con `d.x || null` (una cadena vacía no vaciaba)
        // db.prepare("UPDATE events SET … COALESCE(?, …) …").run(
        //     d.custom_css || null, d.brand_header_html || null, d.brand_footer_html || null,
        //     d.brand_primary_color || null, d.brand_logo_url || null, req.params.id
        // );
        db.prepare("UPDATE events SET custom_css = COALESCE(?, custom_css), brand_header_html = COALESCE(?, brand_header_html), brand_footer_html = COALESCE(?, brand_footer_html), brand_primary_color = COALESCE(?, brand_primary_color), brand_logo_url = COALESCE(?, brand_logo_url) WHERE id = ?").run(
            guardar(d.custom_css, TOPE_CSS_MARCA), guardar(d.brand_header_html, TOPE_HTML_MARCA), guardar(d.brand_footer_html, TOPE_HTML_MARCA),
            guardar(d.brand_primary_color, 32), guardar(d.brand_logo_url, 2048), req.params.id
        );
        res.json({ success: true });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// ─── Calendar view (C8-02) ───
router.get('/calendar/data', authMiddleware(), (req, res) => {
    try {
        // v12.44.863 (A40): el mes por defecto es el de HOY en la zona de la aplicación, y el último día
        // del mes se calcula sin pasar por la zona del proceso (antes: constructores locales + toISOString).
        // BLOQUE RETIRADO (v12.44.863, A40): const year = parseInt(req.query.year) || new Date().getFullYear(); y const month = parseInt(req.query.month) || new Date().getMonth() + 1; — zona del proceso (UTC).
        const hoy = diaDe(new Date());
        const year = parseInt(req.query.year) || parseInt(hoy.slice(0, 4), 10);
        const month = parseInt(req.query.month) || parseInt(hoy.slice(5, 7), 10);
        const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
        // BLOQUE RETIRADO (v12.44.863, A40): const endDate = new Date(year, month, 0).toISOString().split('T')[0]; — constructor local.
        const endDate = new Date(Date.UTC(year, month, 0)).toISOString().split('T')[0];

        // v12.44.856 (auditoría 2026-12-28, M1): el calendario contaba invitados SOLO en la maestra y
        // mostraba cero para los eventos con base propia (los invitados viven en la base de su evento).
        // Ahora cuenta en la base que corresponda a cada evento con getEventDb. El formato de la
        // respuesta no cambia ({ year, month, events:[{...campos, guest_count, checked_in_count}] }) —
        // el frontend public/js/pages/calendar.js lo consume tal cual.
        const events = db.prepare(`
            SELECT e.id, e.name, e.date, e.end_date, e.location, e.status
            FROM events e
            WHERE (e.date BETWEEN ? AND ?) OR (e.end_date BETWEEN ? AND ?)
            ORDER BY e.date ASC
        `).all(startDate, endDate, startDate, endDate);

        for (const e of events) {
            const evDb = getEventDb(e.id);
            const guestCount = evDb.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ?").get(e.id);
            e.guest_count = guestCount.c;
            const checkedCount = evDb.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ? AND checked_in = 1").get(e.id);
            e.checked_in_count = checkedCount.c;
        }

        res.json({ year, month, events });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
// v12.44.856: se exporta para que los tests fijen el orden (hijas antes que padres) del borrado
module.exports.discoverMasterEventTables = discoverMasterEventTables;
