/**
 * Tests de endurecimiento del router de encuestas — auditoría 2026-12-28 (v12.44.857, R2-encuestas)
 * Fija:
 *   R2.1 — el CRUD/export/stats por id de plantilla o de pregunta exige acceso al evento dueño:
 *          un PRODUCTOR ajeno recibe 403 (antes podía leer/editar/borrar cambiando el id de la URL),
 *          un id inexistente responde 404 y uno con formato inválido 400.
 *   R2.2 — dueño y ADMIN conservan el acceso y la forma de respuesta de siempre (200).
 *   R2.3 — la respuesta pública se escribe en la BD del evento: en un evento con base propia el
 *          guest_id vive SOLO allí y la clave foránea de la maestra reventaba la inserción (500).
 *          Ahora responde 200 y el dueño la ve en stats y en el CSV exportado.
 *   R2.4 — regresión: en un evento SIN base propia la respuesta pública sigue funcionando en la
 *          maestra, y las páginas públicas (datos de encuesta) siguen abiertas.
 *
 * La base de datos es temporal (DATA_PATH de test); el test crea sus propios usuarios y eventos.
 */
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db, deleteEventDatabase, getEventConnection } = require('../database');
const { generateToken } = require('../src/security/jwt');
const { createEventDatabase, closeAllConnections } = require('../src/utils/database-manager');

const surveysRoutes = require('../src/routes/surveys.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/events', surveysRoutes);
    return app;
}
const app = createTestApp();

const tag = Date.now();
const qaAdmin = { id: uuidv4(), username: `qa-surveys-admin-${tag}@test.local` };
const qaOwner = { id: uuidv4(), username: `qa-surveys-owner-${tag}@test.local` }; // dueño de los eventos
const qaAlien = { id: uuidv4(), username: `qa-surveys-alien-${tag}@test.local` }; // PRODUCTOR ajeno
const tokens = {};
const eventIds = [];
const templateIds = [];

// Fixtures compartidos entre describes (se crean TODOS en beforeAll)
let evConDb = null;   // evento del dueño CON base propia
let evSinDb = null;   // evento del dueño SIN base propia
let tplConDb = null, tplSinDb = null, tplBorrar = null;
let q1ConDb = null, q2ConDb = null, q1SinDb = null, qBorrar = null;
let qNueva = null;

// Ruta del archivo de la base de un evento (DATA_PATH temporal del test)
function eventDbFile(id, suffix) {
    return path.join(process.env.DATA_PATH || '.', 'events', id + '.db' + (suffix || ''));
}

function insertEvent(id, name, ownerId, hasOwnDb) {
    db.prepare("INSERT INTO events (id, user_id, name, date, location, status, created_at, has_own_db) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)")
        .run(id, ownerId, name, '2026-12-31', 'Sala QA', new Date().toISOString(), hasOwnDb);
}

function insertTemplate(id, eventId, title) {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO survey_templates (id, event_id, title, description, status, total_responses, created_at, updated_at) VALUES (?, ?, ?, '', 'published', 0, ?, ?)")
        .run(id, eventId, title, now, now);
    templateIds.push(id);
}

function insertQuestion(id, templateId, title, orderIndex) {
    db.prepare("INSERT INTO survey_questions (id, template_id, type, title, required, order_index, created_at) VALUES (?, ?, 'rating', ?, 1, ?, ?)")
        .run(id, templateId, title, orderIndex, new Date().toISOString());
}

// Columnas mínimas (mismas que usan los demás tests de hardening, válidas en maestra y en BD de evento)
function seedGuest(conn, eventId, guestId, name) {
    conn.prepare("INSERT INTO guests (id, event_id, name, qr_token, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(guestId, eventId, name, 'qr-' + guestId, new Date().toISOString());
}

beforeAll(function() {
    const now = new Date().toISOString();
    const mkUser = (u, role) => db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, ?, 'QA Surveys', 'APPROVED', ?)")
        .run(u.id, u.username, bcrypt.hashSync('QaSurveys-' + tag + '!x', 10), role, now);
    mkUser(qaAdmin, 'ADMIN');
    mkUser(qaOwner, 'PRODUCTOR');
    mkUser(qaAlien, 'PRODUCTOR');
    tokens.admin = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
    tokens.owner = generateToken({ userId: qaOwner.id, username: qaOwner.username, role: 'PRODUCTOR' });
    tokens.alien = generateToken({ userId: qaAlien.id, username: qaAlien.username, role: 'PRODUCTOR' });

    // Evento del dueño CON base propia (los invitados viven en SU base)
    evConDb = uuidv4();
    insertEvent(evConDb, 'QA encuestas con BD ' + tag, qaOwner.id, 1);
    eventIds.push(evConDb);
    expect(createEventDatabase(evConDb)).not.toBeNull();

    // Evento del dueño SIN base propia (invitados y respuestas en la maestra, política antigua)
    evSinDb = uuidv4();
    insertEvent(evSinDb, 'QA encuestas sin BD ' + tag, qaOwner.id, 0);
    eventIds.push(evSinDb);

    // Plantillas y preguntas (viven en la MAESTRA, así trabaja hoy el router)
    tplConDb = uuidv4(); insertTemplate(tplConDb, evConDb, 'Encuesta con BD');
    tplSinDb = uuidv4(); insertTemplate(tplSinDb, evSinDb, 'Encuesta sin BD');
    tplBorrar = uuidv4(); insertTemplate(tplBorrar, evConDb, 'Encuesta para borrar');

    q1ConDb = uuidv4(); insertQuestion(q1ConDb, tplConDb, '¿Cómo nos conociste?', 0);
    q2ConDb = uuidv4(); insertQuestion(q2ConDb, tplConDb, 'Puntúa el evento', 1);
    q1SinDb = uuidv4(); insertQuestion(q1SinDb, tplSinDb, '¿Recomendarías?', 0);
    qBorrar = uuidv4(); insertQuestion(qBorrar, tplBorrar, 'Pregunta desechable', 0);
});

afterAll(async function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    // Respuestas/preguntas/plantillas de la maestra (incluidas las creadas por API durante los tests)
    for (const id of templateIds) {
        clean("DELETE FROM survey_responses WHERE template_id = ?", id);
        clean("DELETE FROM survey_questions WHERE template_id = ?", id);
        clean("DELETE FROM survey_templates WHERE id = ?", id);
    }
    for (const id of eventIds) {
        try { deleteEventDatabase(id); } catch (e) {}
        for (const suffix of ['', '-wal', '-shm']) {
            try { fs.rmSync(eventDbFile(id, suffix), { force: true }); } catch (e) {}
        }
        clean("DELETE FROM guests WHERE event_id = ?", id);
        clean("DELETE FROM events WHERE id = ?", id);
    }
    clean("DELETE FROM users WHERE id = ?", qaAdmin.id);
    clean("DELETE FROM users WHERE id = ?", qaOwner.id);
    clean("DELETE FROM users WHERE id = ?", qaAlien.id);
    // Cerrar las conexiones de bases de evento para que Jest termine limpio
    closeAllConnections();
    // El logger (src/utils/logger.js, archivo que NO es dueño de este paquete) agenda al require un
    // setTimeout de limpieza de logs a los 2000 ms. Esta suite termina en ~1.7 s y ese temporizador
    // pendiente dejaba a Jest esperando un segundo de más ("did not exit"). Esperamos a que dispare
    // para terminar limpio sin tocar logger.js.
    await new Promise(function(resolve) { setTimeout(resolve, 2200); });
}, 10000);

// ═══════════════════════════════════════════════════════════════════
// R2.1 — PRODUCTOR ajeno: 403 en todo el CRUD/export/stats de encuestas ajenas
// ═══════════════════════════════════════════════════════════════════
describe('R2.1 — PRODUCTOR ajeno no puede leer, modificar ni borrar encuestas de un evento ajeno', () => {
    test('plantilla, preguntas, stats y exportación por id → 403 en todas', async () => {
        const casos = [
            ['get', `/api/events/templates/${tplConDb}`],
            ['put', `/api/events/templates/${tplConDb}`],
            ['delete', `/api/events/templates/${tplConDb}`],
            ['get', `/api/events/templates/${tplConDb}/questions`],
            ['post', `/api/events/templates/${tplConDb}/questions`],
            ['put', `/api/events/questions/${q1ConDb}`],
            ['delete', `/api/events/questions/${q1ConDb}`],
            ['get', `/api/events/templates/${tplConDb}/stats`],
            ['get', `/api/events/templates/${tplConDb}/export/csv`]
        ];
        // Etiqueta por caso dentro del propio aserto: si uno falla, el mensaje dice cuál fue
        const resultados = await Promise.all(casos.map(function([metodo, url]) {
            return request(app)[metodo](url).set('Authorization', 'Bearer ' + tokens.alien).send({})
                .then(res => `${metodo} ${url} -> ${res.status}`);
        }));
        for (const r of resultados) expect(r).toBe(r.split(' -> ')[0] + ' -> 403');
    });

    test('no puede reordenar preguntas mandando el template_id en el cuerpo → 403', async () => {
        const res = await request(app).put('/api/events/questions/reorder')
            .set('Authorization', 'Bearer ' + tokens.alien)
            .send({ template_id: tplConDb, question_ids: [q1ConDb, q2ConDb] });
        expect(res.status).toBe(403);
    });

    test('no puede crear plantillas ni preguntas en el evento ajeno → 403', async () => {
        const t = await request(app).post(`/api/events/${evConDb}/templates`)
            .set('Authorization', 'Bearer ' + tokens.alien)
            .send({ title: 'Plantilla intrusa' });
        expect(t.status).toBe(403);
        const q = await request(app).post(`/api/events/templates/${tplConDb}/questions`)
            .set('Authorization', 'Bearer ' + tokens.alien)
            .send({ title: 'Pregunta intrusa' });
        expect(q.status).toBe(403);
    });

    test('nada cambió: la encuesta ajena queda intacta tras todos los intentos', () => {
        expect(db.prepare('SELECT title FROM survey_templates WHERE id = ?').get(tplConDb).title).toBe('Encuesta con BD');
        expect(db.prepare('SELECT COUNT(*) as c FROM survey_questions WHERE template_id = ?').get(tplConDb).c).toBe(2);
        expect(db.prepare('SELECT COUNT(*) as c FROM survey_templates WHERE event_id = ?').get(evConDb).c).toBe(2);
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2.2 — dueño y ADMIN: mismo acceso y misma forma de respuesta que hoy
// ═══════════════════════════════════════════════════════════════════
describe('R2.2 — el dueño del evento y un ADMIN sí pueden operar (200, forma intacta)', () => {
    test('el dueño lee su plantilla y sus preguntas', async () => {
        const t = await request(app).get(`/api/events/templates/${tplConDb}`).set('Authorization', 'Bearer ' + tokens.owner);
        expect(t.status).toBe(200);
        expect(t.body.id).toBe(tplConDb);
        expect(t.body.title).toBe('Encuesta con BD');
        const qs = await request(app).get(`/api/events/templates/${tplConDb}/questions`).set('Authorization', 'Bearer ' + tokens.owner);
        expect(qs.status).toBe(200);
        expect(Array.isArray(qs.body)).toBe(true);
        expect(qs.body.length).toBe(2);
    });

    test('el dueño crea, edita y reordena preguntas (200) y los cambios quedan', async () => {
        const crea = await request(app).post(`/api/events/templates/${tplConDb}/questions`)
            .set('Authorization', 'Bearer ' + tokens.owner)
            .send({ type: 'short_text', title: 'Nueva del dueño' });
        expect(crea.status).toBe(200);
        expect(crea.body.success).toBe(true);
        expect(crea.body.id).toBeTruthy();
        qNueva = crea.body.id;

        const edita = await request(app).put(`/api/events/questions/${qNueva}`)
            .set('Authorization', 'Bearer ' + tokens.owner)
            .send({ title: 'Nueva del dueño editada' });
        expect(edita.status).toBe(200);
        expect(edita.body.success).toBe(true);
        expect(db.prepare('SELECT title FROM survey_questions WHERE id = ?').get(qNueva).title).toBe('Nueva del dueño editada');

        const reordena = await request(app).put('/api/events/questions/reorder')
            .set('Authorization', 'Bearer ' + tokens.owner)
            .send({ template_id: tplConDb, question_ids: [q2ConDb, q1ConDb, qNueva] });
        expect(reordena.status).toBe(200);
        expect(db.prepare('SELECT order_index FROM survey_questions WHERE id = ?').get(q2ConDb).order_index).toBe(0);
        expect(db.prepare('SELECT order_index FROM survey_questions WHERE id = ?').get(qNueva).order_index).toBe(2);
    });

    test('el dueño edita su plantilla (200) y el título queda', async () => {
        const put = await request(app).put(`/api/events/templates/${tplConDb}`)
            .set('Authorization', 'Bearer ' + tokens.owner)
            .send({ title: 'Encuesta con BD editada' });
        expect(put.status).toBe(200);
        expect(put.body.success).toBe(true);
        expect(db.prepare('SELECT title FROM survey_templates WHERE id = ?').get(tplConDb).title).toBe('Encuesta con BD editada');
    });

    test('el dueño ve stats y exporta CSV (200, misma forma que hoy)', async () => {
        const s = await request(app).get(`/api/events/templates/${tplConDb}/stats`).set('Authorization', 'Bearer ' + tokens.owner);
        expect(s.status).toBe(200);
        expect(s.body.template.id).toBe(tplConDb);
        expect(s.body.kpis).toHaveProperty('total');
        expect(Array.isArray(s.body.questionStats)).toBe(true);
        const e = await request(app).get(`/api/events/templates/${tplConDb}/export/csv`).set('Authorization', 'Bearer ' + tokens.owner);
        expect(e.status).toBe(200);
        expect(e.headers['content-type']).toMatch(/text\/csv/);
        expect(e.text.charCodeAt(0)).toBe(0xFEFF); // BOM intacto
        expect(e.text).toContain('Fecha');
    });

    test('el dueño crea plantillas por API en SU evento (200, misma respuesta { success, id })', async () => {
        const t = await request(app).post(`/api/events/${evConDb}/templates`)
            .set('Authorization', 'Bearer ' + tokens.owner)
            .send({ title: 'Plantilla del dueño' });
        expect(t.status).toBe(200);
        expect(t.body.success).toBe(true);
        expect(t.body.id).toBeTruthy();
        templateIds.push(t.body.id);
    });

    test('ADMIN: lee, ve stats, exporta, borra una pregunta y borra una plantilla completa', async () => {
        const g = await request(app).get(`/api/events/templates/${tplBorrar}`).set('Authorization', 'Bearer ' + tokens.admin);
        expect(g.status).toBe(200);
        const s = await request(app).get(`/api/events/templates/${tplBorrar}/stats`).set('Authorization', 'Bearer ' + tokens.admin);
        expect(s.status).toBe(200);
        const e = await request(app).get(`/api/events/templates/${tplBorrar}/export/csv`).set('Authorization', 'Bearer ' + tokens.admin);
        expect(e.status).toBe(200);

        const dq = await request(app).delete(`/api/events/questions/${qBorrar}`).set('Authorization', 'Bearer ' + tokens.admin);
        expect(dq.status).toBe(200);
        expect(db.prepare('SELECT COUNT(*) as c FROM survey_questions WHERE id = ?').get(qBorrar).c).toBe(0);

        const dt = await request(app).delete(`/api/events/templates/${tplBorrar}`).set('Authorization', 'Bearer ' + tokens.admin);
        expect(dt.status).toBe(200);
        expect(db.prepare('SELECT COUNT(*) as c FROM survey_templates WHERE id = ?').get(tplBorrar).c).toBe(0);
        expect(db.prepare('SELECT COUNT(*) as c FROM survey_questions WHERE template_id = ?').get(tplBorrar).c).toBe(0);
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2.3 (parte 1) — ids inexistentes → 404, formato inválido → 400
// ═══════════════════════════════════════════════════════════════════
describe('R2.3 — id de plantilla o pregunta inexistente → 404; formato inválido → 400', () => {
    const fantasma = uuidv4(); // formato válido, no existe

    test.each([
        ['get', `/api/events/templates/${fantasma}`],
        ['put', `/api/events/templates/${fantasma}`],
        ['delete', `/api/events/templates/${fantasma}`],
        ['get', `/api/events/templates/${fantasma}/questions`],
        ['post', `/api/events/templates/${fantasma}/questions`],
        ['get', `/api/events/templates/${fantasma}/stats`],
        ['get', `/api/events/templates/${fantasma}/export/csv`],
        ['put', `/api/events/questions/${fantasma}`],
        ['delete', `/api/events/questions/${fantasma}`]
    ])('inexistente: %s %s → 404', async (metodo, url) => {
        const res = await request(app)[metodo](url).set('Authorization', 'Bearer ' + tokens.owner).send({});
        expect(res.status).toBe(404);
    });

    test('reorder con plantilla inexistente → 404', async () => {
        const res = await request(app).put('/api/events/questions/reorder')
            .set('Authorization', 'Bearer ' + tokens.owner)
            .send({ template_id: fantasma, question_ids: [q1ConDb] });
        expect(res.status).toBe(404);
    });

    test.each([
        ['get', '/api/events/templates/no-es-uuid'],
        ['put', '/api/events/templates/no-es-uuid'],
        ['delete', '/api/events/templates/no-es-uuid'],
        ['get', '/api/events/templates/no-es-uuid/questions'],
        ['post', '/api/events/templates/no-es-uuid/questions'],
        ['get', '/api/events/templates/no-es-uuid/stats'],
        ['get', '/api/events/templates/no-es-uuid/export/csv'],
        ['put', '/api/events/questions/no-es-uuid'],
        ['delete', '/api/events/questions/no-es-uuid']
    ])('formato inválido: %s %s → 400', async (metodo, url) => {
        const res = await request(app)[metodo](url).set('Authorization', 'Bearer ' + tokens.owner).send({});
        expect(res.status).toBe(400);
    });

    test('reorder con template_id inválido → 400; con id de pregunta inválido → 400', async () => {
        const malTpl = await request(app).put('/api/events/questions/reorder')
            .set('Authorization', 'Bearer ' + tokens.owner)
            .send({ template_id: 'no-es-uuid', question_ids: [q1ConDb] });
        expect(malTpl.status).toBe(400);
        const malQ = await request(app).put('/api/events/questions/reorder')
            .set('Authorization', 'Bearer ' + tokens.owner)
            .send({ template_id: tplConDb, question_ids: [q1ConDb, 'no-es-uuid'] });
        expect(malQ.status).toBe(400);
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2.3 (parte 2) — respuesta pública en evento CON base propia (antes 500)
// ═══════════════════════════════════════════════════════════════════
describe('R2.3 — respuesta pública con invitado de la BD del evento → 200 (antes 500)', () => {
    test('prepara: invitado en la BD PROPIA del evento', () => {
        const gConDb = uuidv4();
        seedGuest(getEventConnection(evConDb), evConDb, gConDb, 'Invitado BD propia');
        expect(getEventConnection(evConDb).prepare('SELECT COUNT(*) as c FROM guests WHERE event_id = ?').get(evConDb).c).toBe(1);
    });

    test('POST /public/:templateId/response → 200; la fila queda en la BD del evento y NO en la maestra', async () => {
        const gConDb = getEventConnection(evConDb).prepare('SELECT id FROM guests WHERE event_id = ?').get(evConDb).id;
        const res = await request(app).post(`/api/events/public/${tplConDb}/response`)
            .send({ guest_id: gConDb, answers: { [q1ConDb]: 'Google' }, time_spent: 42 });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.id).toBeTruthy();

        const fila = getEventConnection(evConDb).prepare('SELECT * FROM survey_responses WHERE id = ?').get(res.body.id);
        expect(fila).toBeTruthy();
        expect(fila.guest_id).toBe(gConDb);
        expect(fila.template_id).toBe(tplConDb);
        // la maestra NO debe tener la fila (aquí vivía el fallo: intentar insertarla allí reventaba)
        expect(db.prepare('SELECT COUNT(*) as c FROM survey_responses WHERE id = ?').get(res.body.id).c).toBe(0);
    });

    test('el dueño ve la respuesta en stats (kpis y distribución) y en el CSV', async () => {
        const s = await request(app).get(`/api/events/templates/${tplConDb}/stats`).set('Authorization', 'Bearer ' + tokens.owner);
        expect(s.status).toBe(200);
        expect(s.body.kpis.total).toBeGreaterThanOrEqual(1);
        const pregunta = s.body.questionStats.find(q => q.questionId === q1ConDb);
        expect(pregunta).toBeTruthy();
        expect(pregunta.distribution.map(d => d.label)).toContain('Google');

        const csv = await request(app).get(`/api/events/templates/${tplConDb}/export/csv`).set('Authorization', 'Bearer ' + tokens.owner);
        expect(csv.status).toBe(200);
        expect(csv.text).toContain('Google');
    });

    test('el contador total_responses de la plantilla (en la maestra) se incrementó', () => {
        expect(db.prepare('SELECT total_responses FROM survey_templates WHERE id = ?').get(tplConDb).total_responses).toBeGreaterThanOrEqual(1);
    });

    test('ruta compat POST /:eventId/surveys/responses → 200 con invitado de la BD del evento', async () => {
        const g2 = uuidv4();
        seedGuest(getEventConnection(evConDb), evConDb, g2, 'Invitado compat');
        const res = await request(app).post(`/api/events/${evConDb}/surveys/responses`)
            .send({ guest_id: g2, responses: { [q2ConDb]: '5' }, comment: 'Muy bueno' });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(getEventConnection(evConDb).prepare('SELECT COUNT(*) as c FROM survey_responses WHERE guest_id = ?').get(g2).c).toBe(1);
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2.4 — regresión: evento SIN base propia y páginas públicas
// ═══════════════════════════════════════════════════════════════════
describe('R2.4 — evento SIN base propia: la respuesta pública sigue funcionando (maestra)', () => {
    test('POST /public/:templateId/response → 200 y la fila queda en la maestra, legible por el dueño', async () => {
        const gSin = uuidv4();
        seedGuest(db, evSinDb, gSin, 'Invitado maestra');
        const res = await request(app).post(`/api/events/public/${tplSinDb}/response`)
            .send({ guest_id: gSin, answers: { [q1SinDb]: 'Sí' } });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);

        const fila = db.prepare('SELECT * FROM survey_responses WHERE id = ?').get(res.body.id);
        expect(fila).toBeTruthy();
        expect(fila.guest_id).toBe(gSin);

        const s = await request(app).get(`/api/events/templates/${tplSinDb}/stats`).set('Authorization', 'Bearer ' + tokens.owner);
        expect(s.status).toBe(200);
        expect(s.body.kpis.total).toBe(1);
        expect(s.body.questionStats.find(q => q.questionId === q1SinDb).distribution[0].label).toBe('Sí');
    });

    test('las páginas públicas de encuesta siguen abiertas (sin sesión)', async () => {
        const pub = await request(app).get(`/api/events/public/${tplSinDb}`);
        expect(pub.status).toBe(200);
        expect(pub.body.template.id).toBe(tplSinDb);
        expect(pub.body.questions.length).toBe(1);
        const compat = await request(app).get(`/api/events/${evSinDb}/surveys`);
        expect(compat.status).toBe(200);
        expect(compat.body.templateId).toBe(tplSinDb);
    });
});
