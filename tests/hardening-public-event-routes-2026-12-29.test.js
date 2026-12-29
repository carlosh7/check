/**
 * Tests del hallazgo A22 — auditoría 2026-12-28, Fase 2 (v12.44.857): las rutas PÚBLICAS de eventos
 * deben funcionar SIN sesión en el montaje real del servidor.
 *
 * Qué pasaba: src/routes/events.routes.js se monta el primero en /api/events y desde la v12.44.848
 * pide autenticación para TODO lo que llega a ese prefijo. Pero bajo /api/events viven también rutas que
 * nacieron públicas (están declaradas sin authMiddleware en su propio archivo): el formulario de
 * registro previo, las encuestas y sus respuestas, las sugerencias, el cupón del registro público y el
 * inicio de la compra con tarjeta. En producción respondían «Token requerido» a los visitantes.
 *
 * Este archivo monta los routers EN EL MISMO ORDEN que src/routes/index.js, que es lo que ningún test
 * anterior hacía (cada router se probaba solo, sin el guardia delante).
 */
require('dotenv').config();

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');

const eventsRoutes = require('../src/routes/events.routes');
const preregistrationsRoutes = require('../src/routes/preregistrations.routes');
const surveysRoutes = require('../src/routes/surveys.routes');
const f4Routes = require('../src/routes/f4.routes');
const paymentsRoutes = require('../src/routes/payments.routes').router;

// Orden real de src/routes/index.js: events → preregistrations → surveys → f4 (todos en /api/events) → pagos (en /api)
function appComoElServidor() {
    const app = express();
    app.use(express.json());
    app.use('/api/events', eventsRoutes);
    app.use('/api/events', preregistrationsRoutes);
    app.use('/api/events', surveysRoutes);
    app.use('/api/events', f4Routes);
    app.use('/api', paymentsRoutes);
    return app;
}
const app = appComoElServidor();

const tag = Date.now();
const now = new Date().toISOString();
const admin = { id: uuidv4(), username: `qa-a22-admin-${tag}@test.local` };
const E = uuidv4();
const T = uuidv4();
let tokAdmin = '';

beforeAll(function() {
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA', 'APPROVED', ?)")
        .run(admin.id, admin.username, bcrypt.hashSync('Qa-A22-' + tag + '!x', 10), now);
    tokAdmin = generateToken({ userId: admin.id, username: admin.username, role: 'ADMIN' });
    db.prepare("INSERT INTO events (id, user_id, name, date, location, status, created_at) VALUES (?, ?, ?, '2027-06-01', 'QA', 'ACTIVE', ?)")
        .run(E, admin.id, 'Evento A22 ' + tag, now);
    db.prepare("INSERT INTO survey_templates (id, event_id, title, description, status, total_responses, created_at, updated_at) VALUES (?, ?, ?, '', 'published', 0, ?, ?)")
        .run(T, E, 'Encuesta A22', now, now);
});

afterAll(function() {
    for (const t of ['survey_responses', 'guest_suggestions', 'survey_questions', 'survey_templates']) {
        try { db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).run(E); } catch (e) {}
    }
    try { db.prepare("DELETE FROM events WHERE id = ?").run(E); } catch (e) {}
    try { db.prepare("DELETE FROM users WHERE id = ?").run(admin.id); } catch (e) {}
});

describe('A22 — las rutas públicas de un evento funcionan sin sesión (montaje real del servidor)', function() {
    const publicas = [
        ['ver las encuestas del evento', 'get', '/api/events/' + E + '/surveys', undefined, [200]],
        ['ver una encuesta por su id', 'get', '/api/events/public/' + T, undefined, [200]],
        ['responder la encuesta', 'post', '/api/events/public/' + T + '/response', { answers: { p: 'bien' } }, [200]],
        ['responder la encuesta (ruta compatible)', 'post', '/api/events/' + E + '/surveys/responses', { template_id: T, answers: { p: 'bien' } }, [200]],
        ['enviar una sugerencia', 'post', '/api/events/' + E + '/suggestions', { suggestion: 'Más música' }, [200]],
        ['cargar el formulario de registro previo', 'get', '/api/events/' + E + '/public/registration-form', undefined, [200]],
        ['validar un cupón', 'post', '/api/events/' + E + '/coupons/validate', { code: 'NOEXISTE' }, [200]],
        ['iniciar la compra (ruta actual)', 'post', '/api/events/' + E + '/checkout-session', {}, [400, 503]],
        ['iniciar la compra (ruta anterior)', 'post', '/api/events/' + E + '/checkout', {}, [400, 503]]
    ];
    test.each(publicas)('sin sesión: %s', async function(_n, metodo, ruta, cuerpo, esperados) {
        const r = await request(app)[metodo](ruta).send(cuerpo);
        expect(esperados).toContain(r.status); // antes del arreglo: 401 «Token requerido» en las nueve
    });

    const protegidas = [
        ['listar eventos', 'get', '/api/events'], ['ver el evento', 'get', '/api/events/' + E],
        ['ver sus asistentes', 'get', '/api/events/' + E + '/attendance'], ['ver sus plantillas de encuesta', 'get', '/api/events/' + E + '/templates'],
        ['ver la agenda', 'get', '/api/events/' + E + '/agenda'], ['ver pre-inscripciones', 'get', '/api/events/' + E + '/pre-registrations'],
        ['ver la marca', 'get', '/api/events/' + E + '/branding'], ['editar el evento', 'put', '/api/events/' + E],
        ['clonar el evento', 'post', '/api/events/' + E + '/clone'], ['borrar el evento', 'delete', '/api/events/' + E]
    ];
    test.each(protegidas)('sin sesión sigue rechazando: %s', async function(_n, metodo, ruta) {
        const r = await request(app)[metodo](ruta).send({});
        expect(r.status).toBe(401);
    });

    test('las excepciones no abren nada más: variantes que NO están en la lista siguen pidiendo sesión', async function() {
        for (const [metodo, ruta] of [['get', '/api/events/' + E + '/surveys/extra'], ['delete', '/api/events/' + E + '/surveys'], ['get', '/api/events/' + E + '/checkout'], ['put', '/api/events/' + E + '/checkout'], ['get', '/api/events/' + E + '/coupons/validate'], ['get', '/api/events/' + E + '/public/registration-form/otro'], ['get', '/api/events/public/' + T + '/otro'], ['get', '/api/events/public']]) {
            const r = await request(app)[metodo](ruta).send({});
            expect([r.status, metodo + ' ' + ruta]).toEqual([401, metodo + ' ' + ruta]);
        }
    });

    test('con sesión de administrador las rutas protegidas siguen funcionando', async function() {
        expect((await request(app).get('/api/events/' + E).set('Authorization', 'Bearer ' + tokAdmin)).status).toBe(200);
        expect((await request(app).get('/api/events/' + E + '/templates').set('Authorization', 'Bearer ' + tokAdmin)).status).toBe(200);
    });
});
