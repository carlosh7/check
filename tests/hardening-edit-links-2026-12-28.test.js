/**
 * Tests de endurecimiento — auditoría 2026-12-28 (C3): enlaces de edición con clave
 * v12.44.854. Fija la regla nueva para las promociones (fortuna, raspa, slot, trivia)
 * y el quiz: GET /:id/public-editor y PUT /:id/public-config exigen sesión con acceso
 * al evento (también en borrador) o la clave de edición (header x-edit-key o query k,
 * solo publicados). GET /:id/edit-link entrega la clave con JWT de ADMIN/PRODUCTOR.
 * La ruta de juego GET /:id/public queda pública. La ruleta de sorteos NO se toca.
 *
 * Nota: los routers se montan con sus prefijos reales (/api/fortunas, /api/quizzes...).
 */
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');

const fortunasRoutes = require('../src/routes/fortunas.routes');
const raspasRoutes = require('../src/routes/raspas.routes');
const slotsRoutes = require('../src/routes/slots.routes');
const triviasRoutes = require('../src/routes/trivias.routes');
const quizzesRoutes = require('../src/routes/quizzes.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/fortunas', fortunasRoutes);
    app.use('/api/raspas', raspasRoutes);
    app.use('/api/slots', slotsRoutes);
    app.use('/api/trivias', triviasRoutes);
    app.use('/api/quizzes', quizzesRoutes);
    return app;
}

function getAdminToken() {
    const admin = db.prepare("SELECT id, username, role FROM users WHERE role = 'ADMIN' LIMIT 1").get();
    if (!admin) return null;
    return generateToken({ userId: admin.id, username: admin.username, role: admin.role });
}

const eventId = uuidv4();
const adminToken = getAdminToken();
const auth = () => ({ Authorization: 'Bearer ' + adminToken });

// helper: crea y publica una promoción/quiz y devuelve su id
async function crearPublicado(router, listPath, extraBody) {
    const app = createTestApp();
    const cr = await request(app)
        .post('/api/' + router + '/events/' + eventId + '/' + listPath)
        .set(auth())
        .send(Object.assign({ name: 'Hardening C3 ' + Date.now() }, extraBody || {}));
    expect(cr.status).toBe(200);
    return cr.body.id;
}

beforeAll(function() {
    db.prepare("INSERT OR IGNORE INTO events (id, user_id, name, date, status, created_at) VALUES (?, (SELECT id FROM users WHERE role='ADMIN' LIMIT 1), ?, ?, 'ACTIVE', ?)")
      .run(eventId, 'Evento Hardening C3 ' + Date.now(), '2026-12-28', new Date().toISOString());
});

afterAll(function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM fortuna_prizes WHERE fortuna_id IN (SELECT id FROM fortunas WHERE event_id = ?)", eventId);
    clean("DELETE FROM fortuna_plays WHERE fortuna_id IN (SELECT id FROM fortunas WHERE event_id = ?)", eventId);
    clean("DELETE FROM fortunas WHERE event_id = ?", eventId);
    clean("DELETE FROM raspa_prizes WHERE raspa_id IN (SELECT id FROM raspas WHERE event_id = ?)", eventId);
    clean("DELETE FROM raspa_plays WHERE raspa_id IN (SELECT id FROM raspas WHERE event_id = ?)", eventId);
    clean("DELETE FROM raspas WHERE event_id = ?", eventId);
    clean("DELETE FROM slot_prizes WHERE slot_id IN (SELECT id FROM slots WHERE event_id = ?)", eventId);
    clean("DELETE FROM slot_plays WHERE slot_id IN (SELECT id FROM slots WHERE event_id = ?)", eventId);
    clean("DELETE FROM slots WHERE event_id = ?", eventId);
    clean("DELETE FROM trivia_questions WHERE trivia_id IN (SELECT id FROM trivias WHERE event_id = ?)", eventId);
    clean("DELETE FROM trivia_plays WHERE trivia_id IN (SELECT id FROM trivias WHERE event_id = ?)", eventId);
    clean("DELETE FROM trivias WHERE event_id = ?", eventId);
    clean("DELETE FROM quiz_questions WHERE quiz_id IN (SELECT id FROM quizzes WHERE event_id = ?)", eventId);
    clean("DELETE FROM quizzes WHERE event_id = ?", eventId);
    clean("DELETE FROM events WHERE id = ?", eventId);
});

// ═══ Fortuna: batería completa ═══
describe('C3 — Fortuna: edición por enlace con clave', () => {
    let fortunaId = null;

    test('prepara: crea y publica fortuna con premios conocidos', async () => {
        if (!adminToken) return;
        const app = createTestApp();
        fortunaId = await crearPublicado('fortunas', 'fortunas');
        const pub = await request(app).put('/api/fortunas/' + fortunaId).set(auth()).send({
            status: 'published',
            prizes: [
                { type: 'cupon', label: 'ORIGINAL', value: 'KEEP1' },
                { type: 'sin_premio', label: 'Sin suerte', value: '' }
            ]
        });
        expect(pub.status).toBe(200);
    });

    test('edit-link sin token → 401', async () => {
        if (!fortunaId) return;
        const res = await request(createTestApp()).get('/api/fortunas/' + fortunaId + '/edit-link');
        expect(res.status).toBe(401);
    });

    test('edit-link con ADMIN → 200 con editKey y url con ?k=', async () => {
        if (!fortunaId) return;
        const res = await request(createTestApp())
            .get('/api/fortunas/' + fortunaId + '/edit-link')
            .set(auth());
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.editKey).toBeTruthy();
        expect(res.body.url).toContain('?k=' + res.body.editKey);
        expect(res.body.url).toContain('/fortuna/' + fortunaId);
    });

    test('public-config sin clave ni sesión → 403 y los premios NO cambian', async () => {
        if (!fortunaId) return;
        const app = createTestApp();
        const res = await request(app)
            .put('/api/fortunas/' + fortunaId + '/public-config')
            .send({
                prizes: [
                    { type: 'cupon', label: 'HACKEADO', value: 'STOLEN' },
                    { type: 'sin_premio', label: 'x', value: '' }
                ]
            });
        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/clave de edición/);
        const get = await request(app).get('/api/fortunas/' + fortunaId).set(auth());
        const labels = get.body.prizes.map(p => p.label);
        expect(labels).toContain('ORIGINAL');
        expect(labels).not.toContain('HACKEADO');
    });

    test('public-config con la clave correcta (?k=) → 200 y premios actualizados', async () => {
        if (!fortunaId) return;
        const app = createTestApp();
        const link = await request(app).get('/api/fortunas/' + fortunaId + '/edit-link').set(auth());
        const res = await request(app)
            .put('/api/fortunas/' + fortunaId + '/public-config?k=' + link.body.editKey)
            .send({
                prizes: [
                    { type: 'cupon', label: 'NUEVO PREMIO', value: 'NEW10' },
                    { type: 'sin_premio', label: 'Sin suerte', value: '' }
                ]
            });
        expect(res.status).toBe(200);
        const get = await request(app).get('/api/fortunas/' + fortunaId).set(auth());
        expect(get.body.prizes.map(p => p.label)).toContain('NUEVO PREMIO');
    });

    test('public-config con clave en header x-edit-key → 200 (contrato de cabecera)', async () => {
        if (!fortunaId) return;
        const app = createTestApp();
        const link = await request(app).get('/api/fortunas/' + fortunaId + '/edit-link').set(auth());
        const res = await request(app)
            .put('/api/fortunas/' + fortunaId + '/public-config')
            .set('x-edit-key', link.body.editKey)
            .send({ config: { texts: { title: 'Editada con cabecera' } } });
        expect(res.status).toBe(200);
    });

    test('public-editor sin clave ni sesión → 403', async () => {
        if (!fortunaId) return;
        const res = await request(createTestApp()).get('/api/fortunas/' + fortunaId + '/public-editor');
        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/clave de edición/);
    });

    test('clave incorrecta → 403 (query y cabecera)', async () => {
        if (!fortunaId) return;
        const app = createTestApp();
        const r1 = await request(app).get('/api/fortunas/' + fortunaId + '/public-editor?k=clave-inventada-larga');
        expect(r1.status).toBe(403);
        // longitud distinta en bytes → rechazo sin comparar (timingSafeEqual)
        const r2 = await request(app).get('/api/fortunas/' + fortunaId + '/public-editor').set('x-edit-key', 'corta');
        expect(r2.status).toBe(403);
    });

    test('sesión con acceso al evento edita incluso en borrador; la clave NO (solo publicados)', async () => {
        if (!adminToken) return;
        const app = createTestApp();
        const cr = await request(app).post('/api/fortunas/events/' + eventId + '/fortunas').set(auth()).send({ name: 'Borrador C3' });
        const draftId = cr.body.id;
        // sin nada → 403
        expect((await request(app).get('/api/fortunas/' + draftId + '/public-editor')).status).toBe(403);
        // sesión con acceso → 200 aunque esté en borrador
        const withSession = await request(app).get('/api/fortunas/' + draftId + '/public-editor').set(auth());
        expect(withSession.status).toBe(200);
        // clave correcta en borrador → sigue la regla anterior: 403 (solo publicados)
        const link = await request(app).get('/api/fortunas/' + draftId + '/edit-link').set(auth());
        const withKey = await request(app).get('/api/fortunas/' + draftId + '/public-editor?k=' + link.body.editKey);
        expect(withKey.status).toBe(403);
    });
});

// ═══ Quiz: batería completa ═══
describe('C3 — Quiz: edición por enlace con clave', () => {
    let quizId = null;

    test('prepara: crea y publica quiz con preguntas', async () => {
        if (!adminToken) return;
        const app = createTestApp();
        quizId = await crearPublicado('quizzes', 'quizzes');
        const pub = await request(app).put('/api/quizzes/' + quizId).set(auth()).send({
            status: 'published',
            config: { title: 'QUIZ ORIGINAL' },
            questions: [
                { type: 'quiz', title: '¿Pregunta original?', timeLimit: 20, pointsMode: 'standard',
                  answers: [{ text: 'Sí', correct: true }, { text: 'No', correct: false }] }
            ]
        });
        expect(pub.status).toBe(200);
    });

    test('edit-link sin token → 401; con ADMIN → 200 con editKey y url con ?k=', async () => {
        if (!quizId) return;
        const app = createTestApp();
        const noAuth = await request(app).get('/api/quizzes/' + quizId + '/edit-link');
        expect(noAuth.status).toBe(401);
        const res = await request(app).get('/api/quizzes/' + quizId + '/edit-link').set(auth());
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.editKey).toBeTruthy();
        expect(res.body.url).toContain('?k=' + res.body.editKey);
        expect(res.body.url).toContain('/quiz/' + quizId);
    });

    test('public-config sin clave ni sesión → 403 y la config NO cambia', async () => {
        if (!quizId) return;
        const app = createTestApp();
        const res = await request(app)
            .put('/api/quizzes/' + quizId + '/public-config')
            .send({ config: { title: 'HACKEADO' } });
        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/clave de edición/);
        const get = await request(app).get('/api/quizzes/' + quizId).set(auth());
        expect(get.body.config.title).toBe('QUIZ ORIGINAL');
    });

    test('public-config con la clave correcta (?k=) → 200 y config actualizada', async () => {
        if (!quizId) return;
        const app = createTestApp();
        const link = await request(app).get('/api/quizzes/' + quizId + '/edit-link').set(auth());
        const res = await request(app)
            .put('/api/quizzes/' + quizId + '/public-config?k=' + link.body.editKey)
            .send({ config: { title: 'QUIZ EDITADO CON CLAVE' } });
        expect(res.status).toBe(200);
        const get = await request(app).get('/api/quizzes/' + quizId).set(auth());
        expect(get.body.config.title).toBe('QUIZ EDITADO CON CLAVE');
    });

    test('public-editor sin clave ni sesión → 403; clave incorrecta → 403', async () => {
        if (!quizId) return;
        const app = createTestApp();
        const r1 = await request(app).get('/api/quizzes/' + quizId + '/public-editor');
        expect(r1.status).toBe(403);
        expect(r1.body.error).toMatch(/clave de edición/);
        const r2 = await request(app).get('/api/quizzes/' + quizId + '/public-editor?k=clave-mala-larga');
        expect(r2.status).toBe(403);
    });

    test('public-editor con clave → 200 y trae las respuestas correctas (es el editor)', async () => {
        if (!quizId) return;
        const app = createTestApp();
        const link = await request(app).get('/api/quizzes/' + quizId + '/edit-link').set(auth());
        const res = await request(app).get('/api/quizzes/' + quizId + '/public-editor?k=' + link.body.editKey);
        expect(res.status).toBe(200);
        expect(res.body.questions.length).toBe(1);
        expect(res.body.questions[0].answers.some(a => a.correct === true)).toBe(true);
    });

    test('GET /public (juego) sigue público sin clave en publicado', async () => {
        if (!quizId) return;
        const res = await request(createTestApp()).get('/api/quizzes/' + quizId + '/public');
        expect(res.status).toBe(200);
        expect(res.body.questions[0].answers.every(a => a.correct === undefined)).toBe(true);
    });
});

// ═══ Raspa / Slot / Trivia: compuerta mínima (403 sin clave, 200 con clave) ═══
describe('C3 — Raspa, Slot y Trivia: la compuerta existe', () => {
    test('raspa: public-editor y public-config sin clave → 403; con clave → 200', async () => {
        if (!adminToken) return;
        const app = createTestApp();
        const id = await crearPublicado('raspas', 'raspas');
        const pub = await request(app).put('/api/raspas/' + id).set(auth()).send({ status: 'published' });
        expect(pub.status).toBe(200);
        expect((await request(app).get('/api/raspas/' + id + '/public-editor')).status).toBe(403);
        expect((await request(app).put('/api/raspas/' + id + '/public-config').send({})).status).toBe(403);
        const link = await request(app).get('/api/raspas/' + id + '/edit-link').set(auth());
        expect(link.status).toBe(200);
        expect((await request(app).get('/api/raspas/' + id + '/public-editor?k=' + link.body.editKey)).status).toBe(200);
    });

    test('slot: public-editor y public-config sin clave → 403; con clave → 200', async () => {
        if (!adminToken) return;
        const app = createTestApp();
        const id = await crearPublicado('slots', 'slots');
        const pub = await request(app).put('/api/slots/' + id).set(auth()).send({ status: 'published' });
        expect(pub.status).toBe(200);
        expect((await request(app).get('/api/slots/' + id + '/public-editor')).status).toBe(403);
        expect((await request(app).put('/api/slots/' + id + '/public-config').send({})).status).toBe(403);
        const link = await request(app).get('/api/slots/' + id + '/edit-link').set(auth());
        expect(link.status).toBe(200);
        expect((await request(app).get('/api/slots/' + id + '/public-editor?k=' + link.body.editKey)).status).toBe(200);
    });

    test('trivia: public-editor y public-config sin clave → 403; con clave → 200', async () => {
        if (!adminToken) return;
        const app = createTestApp();
        const id = await crearPublicado('trivias', 'trivias');
        const pub = await request(app).put('/api/trivias/' + id).set(auth()).send({ status: 'published' });
        expect(pub.status).toBe(200);
        expect((await request(app).get('/api/trivias/' + id + '/public-editor')).status).toBe(403);
        expect((await request(app).put('/api/trivias/' + id + '/public-config').send({})).status).toBe(403);
        const link = await request(app).get('/api/trivias/' + id + '/edit-link').set(auth());
        expect(link.status).toBe(200);
        expect((await request(app).get('/api/trivias/' + id + '/public-editor?k=' + link.body.editKey)).status).toBe(200);
    });
});
