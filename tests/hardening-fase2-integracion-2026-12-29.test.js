/**
 * Tests de los remates de integración de la Fase 2 — auditoría 2026-12-28 (v12.44.857)
 *
 * Son los huecos que aparecieron al CRUZAR el trabajo de los paquetes con el resto de la aplicación:
 *
 *   1. La lista de clientes y las rutas por id solo muestran los clientes asignados en client_users
 *      (así era ya el listado antes de la Fase 2) y al crear o importar un cliente nadie asignaba al
 *      creador: un usuario que no es ADMIN creaba o importaba clientes que después no veía (y desde
 *      esta fase, tampoco podía editar). Ahora el creador/importador queda asignado.
 *   2. POST /api/clients aceptaba el group_id de cualquier empresa: un usuario metía un cliente en
 *      los datos de otra empresa. Ahora exige pertenecer a esa empresa (como ya hacía la importación).
 *   3. Las respuestas nuevas de encuesta de un evento con base propia se guardan en la BD del evento
 *      (R2-encuestas), pero el sorteo "poblar desde encuesta" seguía leyendo solo la maestra y se
 *      quedaba sin participantes. Ahora lee las dos bases.
 *
 * La base de datos es temporal (DATA_PATH de test); el test crea sus propios usuarios y datos.
 */
require('dotenv').config();

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');
const { createEventDatabase, closeAllConnections } = require('../src/utils/database-manager');
const { getEventDb } = require('../src/utils/event-db');

const clientsRoutes = require('../src/routes/clients.routes');
const importRoutes = require('../src/routes/import.routes');
const surveysRoutes = require('../src/routes/surveys.routes');
const rafflesRoutes = require('../src/routes/raffles.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/clients', clientsRoutes);
    app.use('/api/import', importRoutes);
    app.use('/api/events', surveysRoutes);
    app.use('/api/raffles', rafflesRoutes);
    return app;
}
const app = createTestApp();

const tag = Date.now();
const now = new Date().toISOString();
const admin = { id: uuidv4(), username: `qa-f2i-admin-${tag}@test.local` };
const dueno = { id: uuidv4(), username: `qa-f2i-dueno-${tag}@test.local` }; // PRODUCTOR de la empresa G1
const ajeno = { id: uuidv4(), username: `qa-f2i-ajeno-${tag}@test.local` }; // PRODUCTOR de la empresa G2
const G1 = uuidv4();
const G2 = uuidv4();
const tokens = {};
const clientesCreados = [];
const EV = uuidv4(); // evento con base propia

function insertUser(id, username, role) {
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, ?, ?, 'APPROVED', ?)")
        .run(id, username, bcrypt.hashSync('Qa-F2i-' + tag + '!x', 10), role, 'QA ' + role, now);
}
function idsDe(lista) { return (Array.isArray(lista) ? lista : []).map(c => String(c.id)); }
function asignadoA(clientId, userId) {
    return !!db.prepare("SELECT 1 FROM client_users WHERE client_id = ? AND user_id = ?").get(clientId, userId);
}

beforeAll(function() {
    insertUser(admin.id, admin.username, 'ADMIN');
    insertUser(dueno.id, dueno.username, 'PRODUCTOR');
    insertUser(ajeno.id, ajeno.username, 'PRODUCTOR');
    tokens.admin = generateToken({ userId: admin.id, username: admin.username, role: 'ADMIN' });
    tokens.dueno = generateToken({ userId: dueno.id, username: dueno.username, role: 'PRODUCTOR' });
    tokens.ajeno = generateToken({ userId: ajeno.id, username: ajeno.username, role: 'PRODUCTOR' });
    db.prepare("INSERT INTO groups (id, name, created_at) VALUES (?, ?, ?)").run(G1, 'Empresa F2i uno ' + tag, now);
    db.prepare("INSERT INTO groups (id, name, created_at) VALUES (?, ?, ?)").run(G2, 'Empresa F2i dos ' + tag, now);
    db.prepare("INSERT INTO group_users (id, group_id, user_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), G1, dueno.id, now);
    db.prepare("INSERT INTO group_users (id, group_id, user_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), G2, ajeno.id, now);
});

afterAll(async function() {
    for (const id of clientesCreados) {
        try { db.prepare("DELETE FROM client_users WHERE client_id = ?").run(id); } catch (e) {}
        try { db.prepare("DELETE FROM client_events WHERE client_id = ?").run(id); } catch (e) {}
        try { db.prepare("DELETE FROM clients WHERE id = ?").run(id); } catch (e) {}
    }
    for (const t of ['raffle_participants', 'raffles']) { try { db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).run(EV); } catch (e) {} }
    for (const t of ['survey_responses', 'survey_questions', 'survey_templates']) { try { db.prepare(`DELETE FROM ${t} WHERE event_id = ?`).run(EV); } catch (e) {} }
    try { db.prepare("DELETE FROM events WHERE id = ?").run(EV); } catch (e) {}
    for (const u of [admin, dueno, ajeno]) {
        try { db.prepare("DELETE FROM group_users WHERE user_id = ?").run(u.id); } catch (e) {}
        try { db.prepare("DELETE FROM users WHERE id = ?").run(u.id); } catch (e) {}
    }
    for (const g of [G1, G2]) { try { db.prepare("DELETE FROM groups WHERE id = ?").run(g); } catch (e) {} }
    await closeAllConnections();
    // v12.44.859 (Fase 4, suite autosuficiente): el evento de prueba tiene base propia; su ARCHIVO
    // quedaba huérfano en <DATA_PATH>/events. Se borra tras cerrar las conexiones.
    const fs = require('fs'), path = require('path');
    const carpetaEventos = process.env.DATA_PATH ? path.join(process.env.DATA_PATH, 'events') : path.join(__dirname, '..', 'data', 'events');
    for (const sufijo of ['', '-wal', '-shm']) { try { fs.rmSync(path.join(carpetaEventos, EV + '.db' + sufijo), { force: true }); } catch (e) {} }
});

describe('Integración Fase 2 — el creador de un cliente lo ve y lo puede editar', function() {
    test('1. un PRODUCTOR crea un cliente: aparece en SU lista y puede editarlo por id', async function() {
        const r = await request(app).post('/api/clients').set('Authorization', 'Bearer ' + tokens.dueno)
            .send({ name: 'Cliente creado por productor ' + tag, email: `creado-${tag}@test.local`, group_id: G1 }); // la empresa es obligatoria al crear
        expect(r.status).toBe(200);
        expect(r.body.clientId).toBeTruthy();
        const id = r.body.clientId; clientesCreados.push(id);
        expect(asignadoA(id, dueno.id)).toBe(true); // antes: nadie quedaba asignado
        const lista = await request(app).get('/api/clients').set('Authorization', 'Bearer ' + tokens.dueno);
        expect(idsDe(lista.body)).toContain(String(id));
        const ed = await request(app).put('/api/clients/' + id).set('Authorization', 'Bearer ' + tokens.dueno).send({ phone: '3100000000' });
        expect(ed.status).toBe(200); // antes del remate: 404 (no estaba asignado a su propio cliente)
        const aj = await request(app).put('/api/clients/' + id).set('Authorization', 'Bearer ' + tokens.ajeno).send({ phone: '3111111111' });
        expect(aj.status).toBe(404); // y un productor ajeno sigue sin poder tocarlo
    });

    test('2. crear un cliente en una empresa ajena → 403; en la propia → 200; el ADMIN en cualquiera → 200', async function() {
        const ajeno = await request(app).post('/api/clients').set('Authorization', 'Bearer ' + tokens.dueno)
            .send({ name: 'Colado ' + tag, group_id: G2 });
        expect(ajeno.status).toBe(403); // antes: 200 y el cliente quedaba dentro de los datos de la otra empresa
        expect(db.prepare("SELECT COUNT(*) as n FROM clients WHERE LOWER(name) = LOWER(?)").get('Colado ' + tag).n).toBe(0);
        const propio = await request(app).post('/api/clients').set('Authorization', 'Bearer ' + tokens.dueno)
            .send({ name: 'En mi empresa ' + tag, group_id: G1 });
        expect(propio.status).toBe(200);
        clientesCreados.push(propio.body.clientId);
        const comoAdmin = await request(app).post('/api/clients').set('Authorization', 'Bearer ' + tokens.admin)
            .send({ name: 'Creado por admin ' + tag, group_id: G2 });
        expect(comoAdmin.status).toBe(200);
        clientesCreados.push(comoAdmin.body.clientId);
        // el ADMIN no necesita fila de asignación (ve todo)
        expect(asignadoA(comoAdmin.body.clientId, admin.id)).toBe(false);
    });

    test('3. un PRODUCTOR importa clientes: quedan asignados a él y aparecen en SU lista', async function() {
        const nombre = 'Importado F2i ' + tag;
        const r = await request(app).post('/api/import/execute').set('Authorization', 'Bearer ' + tokens.dueno)
            .send({ type: 'clients', attestation: true, data: { clients: [{ name: nombre, email: `importado-${tag}@test.local`, company_name: 'Empresa F2i uno ' + tag }] } });
        expect(r.status).toBe(200);
        const fila = db.prepare("SELECT id FROM clients WHERE LOWER(name) = LOWER(?)").get(nombre);
        expect(fila).toBeTruthy(); // la importación creó el cliente…
        clientesCreados.push(fila.id);
        expect(asignadoA(fila.id, dueno.id)).toBe(true); // …y ahora queda asignado al importador (antes no)
        const lista = await request(app).get('/api/clients').set('Authorization', 'Bearer ' + tokens.dueno);
        expect(idsDe(lista.body)).toContain(String(fila.id));
    });
});

describe('Integración Fase 2 — sorteo "poblar desde encuesta" en evento con base propia', function() {
    const tpl = uuidv4();
    const guest = uuidv4();

    beforeAll(function() {
        db.prepare("INSERT INTO events (id, user_id, name, date, location, status, created_at, has_own_db) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, 1)")
            .run(EV, admin.id, 'Evento F2i con base ' + tag, '2027-04-01', 'QA', now);
        expect(createEventDatabase(EV)).not.toBeNull();
        db.prepare("INSERT INTO survey_templates (id, event_id, title, description, status, total_responses, created_at, updated_at) VALUES (?, ?, ?, '', 'published', 0, ?, ?)")
            .run(tpl, EV, 'Encuesta F2i', now, now);
        db.prepare("INSERT INTO survey_questions (id, template_id, type, title, required, order_index, created_at) VALUES (?, ?, 'rating', ?, 1, 0, ?)")
            .run(uuidv4(), tpl, '¿Te gustó?', now);
        // el invitado vive SOLO en la base del evento (así funciona un evento con base propia)
        getEventDb(EV).prepare("INSERT INTO guests (id, event_id, name, email, qr_token, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(guest, EV, 'Invitado F2i', `invitado-${tag}@test.local`, uuidv4(), now);
    });

    test('4. quien respondió la encuesta (respuesta guardada en la base del evento) entra en el sorteo', async function() {
        const resp = await request(app).post('/api/events/public/' + tpl + '/response').send({ guest_id: guest, answers: { q1: 5 } });
        expect(resp.status).toBe(200);
        // la respuesta quedó en la base del evento, no en la maestra
        expect(db.prepare("SELECT COUNT(*) as n FROM survey_responses WHERE template_id = ?").get(tpl).n).toBe(0);
        expect(getEventDb(EV).prepare("SELECT COUNT(*) as n FROM survey_responses WHERE template_id = ?").get(tpl).n).toBe(1);

        const sor = await request(app).post('/api/raffles/events/' + EV + '/raffles').set('Authorization', 'Bearer ' + tokens.admin)
            .send({ name: 'Sorteo F2i', data_source: 'survey', source_template_id: tpl });
        expect(sor.status).toBe(200);
        expect(sor.body.id).toBeTruthy();
        const pop = await request(app).post('/api/raffles/' + sor.body.id + '/populate').set('Authorization', 'Bearer ' + tokens.admin).send({});
        expect(pop.status).toBe(200);
        // antes del remate: added 0 ("No hay invitados que respondieron la encuesta"), porque solo miraba la maestra
        expect(pop.body.added).toBe(1);
        expect(Array.isArray(pop.body.participants) ? pop.body.participants.length : 1).toBe(1);
    });
});
