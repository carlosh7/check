/**
 * Rutas de Encuestas (Builder + Dashboard + Pública)
 *
 * v12.44.857 (auditoría 2026-12-28, R2-encuestas): dos fallos de raíz corregidos en este archivo.
 *  1) El CRUD/export/stats por id de plantilla o de pregunta solo comprobaba el ROL: cualquier
 *     PRODUCTOR podía leer, editar o borrar las encuestas de un evento ajeno cambiando el id de la
 *     URL. Ahora cada id se liga a su evento (la plantilla directamente, la pregunta a través de su
 *     plantilla) y se exige hasEventAccess: 400 formato inválido · 404 inexistente · 403 sin acceso.
 *  2) La respuesta pública insertaba SIEMPRE en la MAESTRA, pero en un evento con base propia el
 *     guest_id vive SOLO en la BD del evento y la clave foránea de la maestra reventaba (500).
 *     Ahora la respuesta se escribe en la BD que corresponda (getEventDb) y las lecturas
 *     (stats/export) unen maestra + BD del evento para que lo escrito se pueda leer.
 * Por la regla del proyecto (nunca borrar funciones existentes), cada handler original se conserva
 * como función con sufijo Legacy, SIN montar ni exportar, justo al lado de su versión nueva.
 */
const express = require('express');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../../database');
// v12.44.857 (auditoría 2026-12-28, R2-encuestas): hasEventAccess añadido para el control por dueño
const { getValidId, castId, hasEventAccess } = require('../utils/helpers');
const { authMiddleware } = require('../middleware/auth');
const { getEventDb } = require('../utils/event-db');
// v12.44.859 (auditoría 2026-12-28, M8): csvRow neutraliza fórmulas CSV y entrecomilla cada celda
const { csvRow } = require('../utils/csv-safe');

const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');
// v12.44.863 (A40): «hoy» en la zona de la aplicación (antes: día UTC)
const { diaDe } = require('../utils/fecha');

// ── v12.44.857 (auditoría 2026-12-28, R2-encuestas): helpers de dueño y de base correcta ──

// castId solo acepta tablas de su lista blanca y survey_templates/survey_questions no están en ella
// (helpers.js no es archivo dueño de este paquete, no se puede ampliar la lista). La tabla legacy
// 'surveys' —permitida y con id TEXT/UUID igual que las dos tablas de encuestas— se usa SOLO como
// validador de formato del id: TEXT ⇒ valida UUID estándar y rechaza caracteres peligrosos.
function castSurveyId(id) {
    return castId('surveys', id);
}

// Resuelve una plantilla y su evento dueño; responde ella misma y devuelve null cuando no hay que
// seguir: 400 id con formato inválido · 404 plantilla inexistente · 403 sin acceso al evento
// (ADMIN pasa siempre; el resto debe ser dueño, asignado en user_events o del grupo del evento).
function resolveTemplateForAccess(req, res, rawId) {
    const id = castSurveyId(rawId);
    if (!id) { res.status(400).json({ error: 'ID de encuesta inválido' }); return null; }
    const template = db.prepare("SELECT * FROM survey_templates WHERE id = ?").get(id);
    if (!template) { res.status(404).json({ error: 'Encuesta no encontrada' }); return null; }
    if (!hasEventAccess(req.userId, template.event_id, req.userRole)) {
        res.status(403).json({ error: 'No tienes acceso a este evento' });
        return null;
    }
    return template;
}

// Igual para una pregunta: se liga a SU plantilla y de ahí a su evento (el id suelto de la pregunta
// no dice a qué evento pertenece, así que la cadena pregunta → plantilla → evento es obligatoria).
function resolveQuestionForAccess(req, res, rawId) {
    const id = castSurveyId(rawId);
    if (!id) { res.status(400).json({ error: 'ID de pregunta inválido' }); return null; }
    const question = db.prepare("SELECT * FROM survey_questions WHERE id = ?").get(id);
    if (!question) { res.status(404).json({ error: 'Pregunta no encontrada' }); return null; }
    const template = db.prepare("SELECT * FROM survey_templates WHERE id = ?").get(question.template_id);
    if (!template) { res.status(404).json({ error: 'Encuesta no encontrada' }); return null; }
    if (!hasEventAccess(req.userId, template.event_id, req.userRole)) {
        res.status(403).json({ error: 'No tienes acceso a este evento' });
        return null;
    }
    return question;
}

// v12.44.857: respuestas de una plantilla leídas de la(s) base(s) donde puedan vivir. Las NUEVAS se
// escriben en la BD del evento (getEventDb) porque ahí viven sus invitados; las HISTÓRICAS (previas
// a esta corrección) están en la maestra. Unión sin duplicados por id y orden submitted_at DESC,
// el mismo que devolvían las lecturas antes del cambio, para no alterar el formato de salida.
function getResponsesForTemplate(template) {
    const evConn = getEventDb(template.event_id);
    const seen = new Set();
    const rows = [];
    const collect = function(conn) {
        conn.prepare("SELECT * FROM survey_responses WHERE template_id = ?").all(template.id).forEach(function(r) {
            if (!seen.has(r.id)) { seen.add(r.id); rows.push(r); }
        });
    };
    collect(evConn);
    if (evConn !== db) collect(db); // evento con base propia: también puede tener históricas en la maestra
    rows.sort(function(a, b) { return String(b.submitted_at || '').localeCompare(String(a.submitted_at || '')); });
    return rows;
}

function getQuestionsWithType(templateId) {
    const eDb = db;
    const rows = eDb.prepare("SELECT * FROM survey_questions WHERE template_id = ? ORDER BY order_index ASC").all(templateId);
    rows.forEach(function(r) {
        if (r.options_json) { try { r.options = JSON.parse(r.options_json); } catch(e) { r.options = []; } }
        if (r.conditional_json) { try { r.conditional = JSON.parse(r.conditional_json); } catch(e) { r.conditional = null; } }
    });
    return rows;
}

// ── CRUD Survey Templates ──

router.get('/:eventId/templates', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        const templates = db.prepare("SELECT * FROM survey_templates WHERE event_id = ? ORDER BY created_at DESC").all(req.params.eventId);
        res.json(templates);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

const createSurveyTemplateSchema = z.object({
    title: z.string().min(1, 'Título requerido').max(200),
    description: z.string().max(2000).optional()
});

const createSuggestionSchema = z.object({
    guest_id: z.string().max(100).optional(),
    suggestion: z.string().min(1, 'Sugerencia requerida').max(2000)
});

router.post('/:eventId/templates', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const result = createSurveyTemplateSchema.safeParse(req.body);
        if (!result.success) {
            return res.status(400).json({ errors: result.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) });
        }
        const { title, description } = result.data;
        const id = uuidv4();
        db.prepare("INSERT INTO survey_templates (id, event_id, title, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, ?)").run(
            id, req.params.eventId, title.trim(), description || '', new Date().toISOString(), new Date().toISOString()
        );
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): el id de la URL se liga a su evento y se exige
// acceso. Antes bastaba el rol y cualquier PRODUCTOR leía la encuesta de un evento ajeno.
router.get('/templates/:id', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        const template = resolveTemplateForAccess(req, res, req.params.id);
        if (!template) return; // 400/403/404 ya respondidos por el resolver
        res.json(template);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de GET /templates/:id conservada sin montar (regla: nunca borrar funciones):
// solo comprobaba el rol y aceptaba cualquier id, de cualquier evento.
// eslint-disable-next-line no-unused-vars
function getTemplateByIdLegacy(req, res) {
    try {
        const template = db.prepare("SELECT * FROM survey_templates WHERE id = ?").get(req.params.id);
        if (!template) return res.status(404).json({ error: 'Encuesta no encontrada' });
        res.json(template);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): edición solo para quien tiene acceso al evento
// de la plantilla. Además, un id inexistente ahora responde 404 (antes devolvía success aunque el
// UPDATE no tocara ninguna fila).
router.put('/templates/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const template = resolveTemplateForAccess(req, res, req.params.id);
        if (!template) return;
        const { title, description, status } = req.body;
        db.prepare("UPDATE survey_templates SET title = COALESCE(?, title), description = COALESCE(?, description), status = COALESCE(?, status), updated_at = ? WHERE id = ?").run(
            title || null, description || null, status || null, new Date().toISOString(), template.id
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de PUT /templates/:id conservada sin montar: sin comprobación de dueño y
// success:true incluso cuando la plantilla no existía.
// eslint-disable-next-line no-unused-vars
function updateTemplateByIdLegacy(req, res) {
    try {
        const { title, description, status } = req.body;
        db.prepare("UPDATE survey_templates SET title = COALESCE(?, title), description = COALESCE(?, description), status = COALESCE(?, status), updated_at = ? WHERE id = ?").run(
            title || null, description || null, status || null, new Date().toISOString(), req.params.id
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): el borrado de una encuesta (y sus preguntas)
// exige acceso a su evento; 404 si la plantilla no existe. Mismas dos sentencias de borrado.
router.delete('/templates/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const template = resolveTemplateForAccess(req, res, req.params.id);
        if (!template) return;
        db.prepare("DELETE FROM survey_questions WHERE template_id = ?").run(template.id);
        db.prepare("DELETE FROM survey_templates WHERE id = ?").run(template.id);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de DELETE /templates/:id conservada sin montar: borraba por cualquier id.
// eslint-disable-next-line no-unused-vars
function deleteTemplateByIdLegacy(req, res) {
    try {
        db.prepare("DELETE FROM survey_questions WHERE template_id = ?").run(req.params.id);
        db.prepare("DELETE FROM survey_templates WHERE id = ?").run(req.params.id);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// ── CRUD Survey Questions ──

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): las preguntas de una plantilla también quedan
// tras el control de dueño (403 a ajenos, 404 si la plantilla no existe).
router.get('/templates/:templateId/questions', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        const template = resolveTemplateForAccess(req, res, req.params.templateId);
        if (!template) return;
        const questions = getQuestionsWithType(template.id);
        res.json(questions);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de GET /templates/:templateId/questions conservada sin montar: devolvía []
// (200) para ids ajenos o inexistentes.
// eslint-disable-next-line no-unused-vars
function getTemplateQuestionsLegacy(req, res) {
    try {
        const questions = getQuestionsWithType(req.params.templateId);
        res.json(questions);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): crear preguntas solo en plantillas propias.
// Misma validación zod y misma forma de respuesta { success, id }.
router.post('/templates/:templateId/questions', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const template = resolveTemplateForAccess(req, res, req.params.templateId);
        if (!template) return;
        const questionSchema = z.object({
            type: z.enum(['short_text', 'long_text', 'single_choice', 'multiple_choice', 'rating', 'dropdown', 'date', 'email', 'time']).optional(), // v12.44.844: 'time' del builder
            title: z.string().min(1, 'Título requerido').max(500),
            description: z.string().max(1000).optional(),
            options: z.array(z.object({ label: z.string().min(1) })).optional(),
            required: z.boolean().optional(),
            order_index: z.number().int().optional(),
            section: z.string().max(200).optional(),
            image_url: z.string().url().optional().or(z.literal('')),
            has_other: z.boolean().optional(),
            conditional: z.record(z.any()).optional()
        });
        const parsed = questionSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ errors: parsed.error.issues.map(function(e) { return e.path.join('.') + ': ' + e.message; }) });
        }
        const { type, title, description, options, required, order_index, section, image_url, has_other, conditional } = parsed.data;
        const id = uuidv4();
        const maxOrder = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 as next FROM survey_questions WHERE template_id = ?").get(template.id);
        db.prepare("INSERT INTO survey_questions (id, template_id, type, title, description, options_json, required, order_index, section, image_url, has_other, conditional_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
            id, template.id, type || 'short_text', title, description || '',
            options ? JSON.stringify(options) : null, required !== false ? 1 : 0, order_index != null ? order_index : maxOrder.next,
            section || null, image_url || null, has_other ? 1 : 0, conditional ? JSON.stringify(conditional) : null, new Date().toISOString()
        );
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de POST /templates/:templateId/questions conservada sin montar: insertaba en
// cualquier plantilla con solo el rol.
// eslint-disable-next-line no-unused-vars
function createTemplateQuestionLegacy(req, res) {
    try {
        const questionSchema = z.object({
            type: z.enum(['short_text', 'long_text', 'single_choice', 'multiple_choice', 'rating', 'dropdown', 'date', 'email', 'time']).optional(), // v12.44.844: 'time' del builder
            title: z.string().min(1, 'Título requerido').max(500),
            description: z.string().max(1000).optional(),
            options: z.array(z.object({ label: z.string().min(1) })).optional(),
            required: z.boolean().optional(),
            order_index: z.number().int().optional(),
            section: z.string().max(200).optional(),
            image_url: z.string().url().optional().or(z.literal('')),
            has_other: z.boolean().optional(),
            conditional: z.record(z.any()).optional()
        });
        const parsed = questionSchema.safeParse(req.body);
        if (!parsed.success) {
            return res.status(400).json({ errors: parsed.error.issues.map(function(e) { return e.path.join('.') + ': ' + e.message; }) });
        }
        const { type, title, description, options, required, order_index, section, image_url, has_other, conditional } = parsed.data;
        const id = uuidv4();
        const maxOrder = db.prepare("SELECT COALESCE(MAX(order_index), -1) + 1 as next FROM survey_questions WHERE template_id = ?").get(req.params.templateId);
        db.prepare("INSERT INTO survey_questions (id, template_id, type, title, description, options_json, required, order_index, section, image_url, has_other, conditional_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
            id, req.params.templateId, type || 'short_text', title, description || '',
            options ? JSON.stringify(options) : null, required !== false ? 1 : 0, order_index != null ? order_index : maxOrder.next,
            section || null, image_url || null, has_other ? 1 : 0, conditional ? JSON.stringify(conditional) : null, new Date().toISOString()
        );
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): la pregunta se liga a su plantilla y al evento
// de esta; 404 si no existe, 400 si el id tiene formato inválido. Se conserva el paso cedido a
// /questions/reorder (N5, v12.44.848), que sigue montada después de esta ruta.
router.put('/questions/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res, next) => {
    // v12.44.848 (auditoría 2026-11-25, N5): /questions/reorder caía aquí como id='reorder' y nunca reordenaba. Se cede el paso.
    if (req.params.id === 'reorder') return next();
    try {
        const question = resolveQuestionForAccess(req, res, req.params.id);
        if (!question) return;
        const { type, title, description, options, required, order_index, section, image_url, has_other, conditional } = req.body;
        db.prepare("UPDATE survey_questions SET type = COALESCE(?, type), title = COALESCE(?, title), description = COALESCE(?, description), options_json = COALESCE(?, options_json), required = COALESCE(?, required), order_index = COALESCE(?, order_index), section = COALESCE(?, section), image_url = COALESCE(?, image_url), has_other = COALESCE(?, has_other), conditional_json = COALESCE(?, conditional_json) WHERE id = ?").run(
            type || null, title || null, description || null, options ? JSON.stringify(options) : null,
            required != null ? (required ? 1 : 0) : null, order_index != null ? order_index : null,
            section || null, image_url || null, has_other != null ? (has_other ? 1 : 0) : null,
            conditional ? JSON.stringify(conditional) : null, question.id
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de PUT /questions/:id conservada sin montar: editaba cualquier pregunta por id.
// eslint-disable-next-line no-unused-vars
function updateQuestionByIdLegacy(req, res, next) {
    // v12.44.848 (auditoría 2026-11-25, N5): /questions/reorder caía aquí como id='reorder' y nunca reordenaba. Se cede el paso.
    if (req.params.id === 'reorder') return next();
    try {
        const { type, title, description, options, required, order_index, section, image_url, has_other, conditional } = req.body;
        db.prepare("UPDATE survey_questions SET type = COALESCE(?, type), title = COALESCE(?, title), description = COALESCE(?, description), options_json = COALESCE(?, options_json), required = COALESCE(?, required), order_index = COALESCE(?, order_index), section = COALESCE(?, section), image_url = COALESCE(?, image_url), has_other = COALESCE(?, has_other), conditional_json = COALESCE(?, conditional_json) WHERE id = ?").run(
            type || null, title || null, description || null, options ? JSON.stringify(options) : null,
            required != null ? (required ? 1 : 0) : null, order_index != null ? order_index : null,
            section || null, image_url || null, has_other != null ? (has_other ? 1 : 0) : null,
            conditional ? JSON.stringify(conditional) : null, req.params.id
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): borrar una pregunta exige acceso al evento de su
// plantilla; 404 si la pregunta no existe (antes success aunque no borrara nada).
router.delete('/questions/:id', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const question = resolveQuestionForAccess(req, res, req.params.id);
        if (!question) return;
        db.prepare("DELETE FROM survey_questions WHERE id = ?").run(question.id);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de DELETE /questions/:id conservada sin montar: borraba por cualquier id.
// eslint-disable-next-line no-unused-vars
function deleteQuestionByIdLegacy(req, res) {
    try {
        db.prepare("DELETE FROM survey_questions WHERE id = ?").run(req.params.id);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): el reorden llega por BODY (template_id), así que
// el control de dueño no puede venir del middleware (que mira la URL): se valida aquí. Antes,
// cualquier PRODUCTOR reordenaba las preguntas de un evento ajeno mandando su template_id.
// Además se valida el formato de cada id de pregunta (400) y la plantilla (404 si no existe).
router.put('/questions/reorder', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const { template_id, question_ids } = req.body;
        if (!template_id || !question_ids || !Array.isArray(question_ids)) return res.status(400).json({ error: 'template_id y question_ids requeridos' });
        const template = resolveTemplateForAccess(req, res, template_id);
        if (!template) return;
        const idsValidos = [];
        for (const qId of question_ids) {
            const qIdCast = castSurveyId(qId);
            if (!qIdCast) return res.status(400).json({ error: 'ID de pregunta inválido' });
            idsValidos.push(qIdCast);
        }
        idsValidos.forEach(function(qId, idx) {
            db.prepare("UPDATE survey_questions SET order_index = ? WHERE id = ? AND template_id = ?").run(idx, qId, template.id);
        });
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de PUT /questions/reorder conservada sin montar: confiaba ciegamente en el
// template_id y los ids del cuerpo.
// eslint-disable-next-line no-unused-vars
function reorderQuestionsLegacy(req, res) {
    try {
        const { template_id, question_ids } = req.body;
        if (!template_id || !question_ids) return res.status(400).json({ error: 'template_id y question_ids requeridos' });
        question_ids.forEach(function(qId, idx) {
            db.prepare("UPDATE survey_questions SET order_index = ? WHERE id = ? AND template_id = ?").run(idx, qId, template_id);
        });
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// ── Página pública: datos de la encuesta ──

// Nota v12.44.857: esta ruta es PÚBLICA a propósito (el invitado responde sin sesión) y las
// plantillas/preguntas viven en la MAESTRA, así que no cambia.
router.get('/public/:templateId', (req, res) => {
    try {
        const template = db.prepare("SELECT st.*, e.name as event_name FROM survey_templates st LEFT JOIN events e ON e.id = st.event_id WHERE st.id = ?").get(req.params.templateId);
        if (!template) return res.status(404).json({ error: 'Encuesta no encontrada' });
        const questions = getQuestionsWithType(req.params.templateId);
        res.json({ template: template, questions: questions });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// ── Compatibilidad página pública POR EVENTO (F1 2026-08) ──
// survey.html y el panel legacy llaman a /api/events/:eventId/surveys —
// antes estas rutas no existían (404). Resuelven al PRIMER template del evento.

function getFirstEventTemplate(eventId) {
    return db.prepare("SELECT * FROM survey_templates WHERE event_id = ? ORDER BY created_at ASC LIMIT 1").get(eventId);
}

router.get('/:eventId/surveys', (req, res) => {
    try {
        const tpl = getFirstEventTemplate(req.params.eventId);
        if (!tpl) return res.json([]);
        const questions = getQuestionsWithType(tpl.id);
        res.json({ templateId: tpl.id, title: tpl.title, questions: questions });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): la respuesta se escribe en la BD del evento
// (getEventDb devuelve la BD propia si el evento la tiene y la maestra si no). En un evento con
// base propia el guest_id vive SOLO allí y la clave foránea guest_id → guests(id) de la MAESTRA
// reventaba la inserción con 500. El contador total_responses vive con la plantilla, que está en
// la maestra, así que ese UPDATE no cambia.
router.post('/:eventId/surveys/responses', (req, res) => {
    try {
        const tpl = getFirstEventTemplate(req.params.eventId);
        if (!tpl) return res.status(404).json({ error: 'El evento no tiene encuesta configurada' });
        const body = req.body || {};
        const responses = body.responses || body.answers || {};
        if (body.comment) responses._comment = body.comment;
        if (!responses || Object.keys(responses).length === 0) {
            return res.status(400).json({ error: 'Respuestas requeridas' });
        }
        const targetDb = getEventDb(tpl.event_id);
        const id = uuidv4();
        targetDb.prepare("INSERT INTO survey_responses (id, template_id, event_id, guest_id, answers_json, time_spent_seconds, device, ip_address, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
            id, tpl.id, tpl.event_id, body.guest_id || null, JSON.stringify(responses),
            body.time_spent || null, req.headers['user-agent'] || null, req.ip || null, new Date().toISOString()
        );
        db.prepare("UPDATE survey_templates SET total_responses = total_responses + 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), tpl.id);
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de POST /:eventId/surveys/responses conservada sin montar: insertaba siempre en
// la maestra (500 por clave foránea en eventos con base propia).
// eslint-disable-next-line no-unused-vars
function createEventSurveyResponseLegacy(req, res) {
    try {
        const tpl = getFirstEventTemplate(req.params.eventId);
        if (!tpl) return res.status(404).json({ error: 'El evento no tiene encuesta configurada' });
        const body = req.body || {};
        const responses = body.responses || body.answers || {};
        if (body.comment) responses._comment = body.comment;
        if (!responses || Object.keys(responses).length === 0) {
            return res.status(400).json({ error: 'Respuestas requeridas' });
        }
        const id = uuidv4();
        db.prepare("INSERT INTO survey_responses (id, template_id, event_id, guest_id, answers_json, time_spent_seconds, device, ip_address, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
            id, tpl.id, tpl.event_id, body.guest_id || null, JSON.stringify(responses),
            body.time_spent || null, req.headers['user-agent'] || null, req.ip || null, new Date().toISOString()
        );
        db.prepare("UPDATE survey_templates SET total_responses = total_responses + 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), tpl.id);
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// ── Enviar respuesta ──

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): mismo arreglo que /:eventId/surveys/responses —
// la respuesta se guarda en la BD del evento, donde vive su invitado; antes 500 en eventos con
// base propia. Formato de respuesta exitosa intacto ({ success, id }).
router.post('/public/:templateId/response', (req, res) => {
    try {
        const template = db.prepare("SELECT * FROM survey_templates WHERE id = ?").get(req.params.templateId);
        if (!template) return res.status(404).json({ error: 'Encuesta no encontrada' });
        const { guest_id, answers, time_spent } = req.body;
        if (!answers) return res.status(400).json({ error: 'Respuestas requeridas' });
        const targetDb = getEventDb(template.event_id);
        const id = uuidv4();
        targetDb.prepare("INSERT INTO survey_responses (id, template_id, event_id, guest_id, answers_json, time_spent_seconds, device, ip_address, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
            id, req.params.templateId, template.event_id, guest_id || null, JSON.stringify(answers),
            time_spent || null, req.headers['user-agent'] || null, req.ip || null, new Date().toISOString()
        );
        db.prepare("UPDATE survey_templates SET total_responses = total_responses + 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), req.params.templateId);
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de POST /public/:templateId/response conservada sin montar: insertaba siempre
// en la maestra (500 por clave foránea en eventos con base propia).
// eslint-disable-next-line no-unused-vars
function createPublicSurveyResponseLegacy(req, res) {
    try {
        const template = db.prepare("SELECT * FROM survey_templates WHERE id = ?").get(req.params.templateId);
        if (!template) return res.status(404).json({ error: 'Encuesta no encontrada' });
        const { guest_id, answers, time_spent } = req.body;
        if (!answers) return res.status(400).json({ error: 'Respuestas requeridas' });
        const id = uuidv4();
        db.prepare("INSERT INTO survey_responses (id, template_id, event_id, guest_id, answers_json, time_spent_seconds, device, ip_address, submitted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
            id, req.params.templateId, template.event_id, guest_id || null, JSON.stringify(answers),
            time_spent || null, req.headers['user-agent'] || null, req.ip || null, new Date().toISOString()
        );
        db.prepare("UPDATE survey_templates SET total_responses = total_responses + 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), req.params.templateId);
        res.json({ success: true, id: id });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// ── Dashboard / Stats ──

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): estadísticas solo para quien tiene acceso al
// evento de la plantilla, y respuestas leídas de la base correcta (unión maestra + BD del evento).
// El cálculo y la forma del JSON no cambian.
router.get('/templates/:templateId/stats', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), (req, res) => {
    try {
        const template = resolveTemplateForAccess(req, res, req.params.templateId);
        if (!template) return;
        const questions = getQuestionsWithType(template.id);
        const responses = getResponsesForTemplate(template);
        // // v12.44.849 (auditoría 2026-11-25, I8): sin encuesta se respondía 500 en vez de 404

        const total = responses.length;
        const completed = responses.filter(function(r) {
            try { const a = JSON.parse(r.answers_json); return Object.keys(a).length > 0; } catch(e) { return false; }
        }).length;

        // v12.44.863 (A40): «hoy» y el día de cada respuesta se cuentan en la zona de la aplicación. Antes
        // era el día UTC, que cambia a las 7 p.m. en Colombia: el contador de hoy se ponía a cero en pleno evento.
        // BLOQUE RETIRADO (v12.44.863, A40): const today = new Date().toISOString().slice(0, 10); y (r.submitted_at || '').slice(0, 10) === today — día UTC.
        const today = diaDe(new Date());
        const todayCount = responses.filter(function(r) { return r.submitted_at && diaDe(r.submitted_at) === today; }).length;

        // Tendencia diaria (30 días)
        const dailyTrend = {};
        const past30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        responses.forEach(function(r) {
            if (r.submitted_at >= past30) {
                const day = r.submitted_at.slice(0, 10);
                dailyTrend[day] = (dailyTrend[day] || 0) + 1;
                }
        });
        const trendData = Object.keys(dailyTrend).sort().map(function(d) { return { date: d, count: dailyTrend[d] }; });

        // Heatmap hora/día
        const heatmap = {};
        const dias = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
        for (let h = 0; h < 24; h++) { heatmap[h] = {}; dias.forEach(function(d) { heatmap[h][d] = 0; }); }
        responses.forEach(function(r) {
            if (r.submitted_at) {
                const d = new Date(r.submitted_at);
                const hour = d.getHours();
                const dayIdx = d.getDay();
                if (heatmap[hour]) heatmap[hour][dias[dayIdx]]++;
            }
        });

        // Análisis por pregunta
        const questionStats = questions.map(function(q) {
            const counts = {};
            let totalResp = 0;
            responses.forEach(function(r) {
                try {
                    const answers = JSON.parse(r.answers_json);
                    const val = answers[q.id];
                    if (val != null && val !== '') {
                        const key = String(val);
                        counts[key] = (counts[key] || 0) + 1;
                            totalResp++;
                    }
                } catch(e) {}
            });
            return {
                questionId: q.id,
                title: q.title,
                type: q.type,
                totalAnswers: totalResp,
                distribution: Object.keys(counts).map(function(k) { return { label: k, count: counts[k] }; })
            };
        });

        res.json({
            template: { id: template.id, title: template.title, totalResponses: template.total_responses },
            kpis: { total: total, completed: completed, completionRate: total > 0 ? Math.round((completed / total) * 100) : 0, today: todayCount },
            dailyTrend: trendData,
            heatmap: heatmap,
            questionStats: questionStats
        });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de GET /templates/:templateId/stats conservada sin montar: sin control de dueño
// y respuestas leídas solo de la maestra.
// eslint-disable-next-line no-unused-vars
function getTemplateStatsLegacy(req, res) {
    try {
        const questions = getQuestionsWithType(req.params.templateId);
        const responses = db.prepare("SELECT * FROM survey_responses WHERE template_id = ? ORDER BY submitted_at DESC").all(req.params.templateId);
        const template = db.prepare("SELECT * FROM survey_templates WHERE id = ?").get(req.params.templateId);
        // // v12.44.849 (auditoría 2026-11-25, I8): sin encuesta se respondía 500 en vez de 404
        if (!template) return res.status(404).json({ error: 'Encuesta no encontrada' });

        const total = responses.length;
        const completed = responses.filter(function(r) {
            try { const a = JSON.parse(r.answers_json); return Object.keys(a).length > 0; } catch(e) { return false; }
        }).length;

        // v12.44.863 (A40): «hoy» y el día de cada respuesta se cuentan en la zona de la aplicación. Antes
        // era el día UTC, que cambia a las 7 p.m. en Colombia: el contador de hoy se ponía a cero en pleno evento.
        // BLOQUE RETIRADO (v12.44.863, A40): const today = new Date().toISOString().slice(0, 10); y (r.submitted_at || '').slice(0, 10) === today — día UTC.
        const today = diaDe(new Date());
        const todayCount = responses.filter(function(r) { return r.submitted_at && diaDe(r.submitted_at) === today; }).length;

        // Tendencia diaria (30 días)
        const dailyTrend = {};
        const past30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
        responses.forEach(function(r) {
            if (r.submitted_at >= past30) {
                const day = r.submitted_at.slice(0, 10);
                dailyTrend[day] = (dailyTrend[day] || 0) + 1;
                }
        });
        const trendData = Object.keys(dailyTrend).sort().map(function(d) { return { date: d, count: dailyTrend[d] }; });

        // Heatmap hora/día
        const heatmap = {};
        const dias = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
        for (let h = 0; h < 24; h++) { heatmap[h] = {}; dias.forEach(function(d) { heatmap[h][d] = 0; }); }
        responses.forEach(function(r) {
            if (r.submitted_at) {
                const d = new Date(r.submitted_at);
                const hour = d.getHours();
                const dayIdx = d.getDay();
                if (heatmap[hour]) heatmap[hour][dias[dayIdx]]++;
            }
        });

        // Análisis por pregunta
        const questionStats = questions.map(function(q) {
            const counts = {};
            let totalResp = 0;
            responses.forEach(function(r) {
                try {
                    const answers = JSON.parse(r.answers_json);
                    const val = answers[q.id];
                    if (val != null && val !== '') {
                        const key = String(val);
                        counts[key] = (counts[key] || 0) + 1;
                            totalResp++;
                    }
                } catch(e) {}
            });
            return {
                questionId: q.id,
                title: q.title,
                type: q.type,
                totalAnswers: totalResp,
                distribution: Object.keys(counts).map(function(k) { return { label: k, count: counts[k] }; })
            };
        });

        res.json({
            template: { id: template.id, title: template.title, totalResponses: template.total_responses },
            kpis: { total: total, completed: completed, completionRate: total > 0 ? Math.round((completed / total) * 100) : 0, today: todayCount },
            dailyTrend: trendData,
            heatmap: heatmap,
            questionStats: questionStats
        });
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// ── Export CSV ──

// v12.44.857 (auditoría 2026-12-28, R2-encuestas): exportar respuestas exige acceso al evento y
// lee de la base correcta (unión maestra + BD del evento). Mismo formato CSV con BOM.
router.get('/templates/:templateId/export/csv', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    try {
        const template = resolveTemplateForAccess(req, res, req.params.templateId);
        if (!template) return;
        const questions = getQuestionsWithType(template.id);
        const responses = getResponsesForTemplate(template);
        const headers = ['Fecha', 'Invitado'].concat(questions.map(function(q) { return q.title; }));
        const rows = responses.map(function(r) {
            let answers = {};
            try { answers = JSON.parse(r.answers_json); } catch(e) {}
            const row = [r.submitted_at || '', r.guest_id || ''];
            questions.forEach(function(q) { row.push(answers[q.id] || ''); });
            return row;
        });
        // BLOQUE RETIRADO (v12.44.859, M8): el entrecomillado casero `"…"` con `""` interno NO
        // neutralizaba fórmulas (una respuesta `=HYPERLINK(...)` se ejecutaba en Excel). Ahora la
        // cabecera (títulos de pregunta) y cada fila pasan por csv-safe. Original conservado:
        // const csv = '\ufeff' + headers.join(',') + '\n' + rows.map(function(r) { return r.map(function(v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(','); }).join('\n');
        const csv = '\ufeff' + csvRow(headers) + '\n' + rows.map(function(r) { return csvRow(r); }).join('\n');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=encuesta_' + template.id.slice(0, 8) + '.csv');
        res.send(csv);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
});

// Versión ORIGINAL de GET /templates/:templateId/export/csv conservada sin montar: exportaba las
// respuestas de cualquier plantilla y solo miraba la maestra.
// eslint-disable-next-line no-unused-vars
function exportTemplateCsvLegacy(req, res) {
    try {
        const questions = getQuestionsWithType(req.params.templateId);
        const responses = db.prepare("SELECT * FROM survey_responses WHERE template_id = ? ORDER BY submitted_at DESC").all(req.params.templateId);
        const headers = ['Fecha', 'Invitado'].concat(questions.map(function(q) { return q.title; }));
        const rows = responses.map(function(r) {
            let answers = {};
            try { answers = JSON.parse(r.answers_json); } catch(e) {}
            const row = [r.submitted_at || '', r.guest_id || ''];
            questions.forEach(function(q) { row.push(answers[q.id] || ''); });
            return row;
        });
        const csv = '\ufeff' + headers.join(',') + '\n' + rows.map(function(r) { return r.map(function(v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(','); }).join('\n');
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=encuesta_' + req.params.templateId.slice(0, 8) + '.csv');
        res.send(csv);
    } catch (err) { res.status(500).json({ error: 'Error interno' }); }
}

// ── Sugerencias + Agenda (legacy, mantener compatibilidad) ──

router.get('/:eventId/suggestions', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    const eventId = castId('events', req.params.eventId);
    const targetDb = getEventDb(eventId);
    const suggestions = targetDb.prepare("SELECT gs.*, g.name as guest_name FROM guest_suggestions gs LEFT JOIN guests g ON gs.guest_id = g.id WHERE gs.event_id = ? ORDER BY gs.submitted_at DESC").all(eventId);
    res.json(suggestions);
});

router.post('/:eventId/suggestions', (req, res) => {
    const eventId = castId('events', req.params.eventId);
    const result = createSuggestionSchema.safeParse(req.body);
    if (!result.success) {
        return res.status(400).json({ errors: result.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) });
    }
    const { guest_id, suggestion } = result.data;
    const targetDb = getEventDb(eventId);
    const id = getValidId('guest_suggestions');
    targetDb.prepare("INSERT INTO guest_suggestions (id, event_id, guest_id, suggestion, submitted_at) VALUES (?, ?, ?, ?, ?)").run(id, eventId, guest_id || null, suggestion, new Date().toISOString());
    res.json({ success: true });
});

router.get('/:eventId/agenda', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    const eventId = castId('events', req.params.eventId);
    const targetDb = getEventDb(eventId);
    const agenda = targetDb.prepare("SELECT * FROM event_agenda WHERE event_id = ? ORDER BY start_time").all(eventId);
    res.json(agenda);
});

router.put('/:eventId/agenda', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    const eventId = castId('events', req.params.eventId);
    const { items } = req.body;
    const targetDb = getEventDb(eventId);
    if (items && Array.isArray(items)) {
        targetDb.prepare("DELETE FROM event_agenda WHERE event_id = ?").run(eventId);
        const insert = targetDb.prepare("INSERT INTO event_agenda (id, event_id, title, description, start_time, end_time, speaker, location, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            insert.run(getValidId('event_agenda'), eventId, item.title, item.description || '', item.start_time, item.end_time, item.speaker || '', item.location || '', i);
        }
    }
    res.json({ success: true });
});

module.exports = router;
