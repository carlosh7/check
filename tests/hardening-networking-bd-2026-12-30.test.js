/**
 * Las conexiones de networking se guardan donde viven los asistentes (v12.44.859 — auditoría 2026-12-28).
 *
 * Hallado en el ensayo de la Fase 4 con navegador real: el portal leía el código, llamaba al servidor y
 * éste respondía 500 «Error interno». El registro decía «FOREIGN KEY constraint failed»: las conexiones se
 * insertaban en la BD GENERAL, cuya tabla exige que el asistente exista en la general, y los asistentes viven
 * en la BD de su evento (todos los eventos tienen base propia desde M16). Guardar una conexión fallaba siempre.
 * La prueba anterior (networking-qr-2026-12-30) metía los asistentes en la general, como en la disposición
 * antigua, y por eso pasaba.
 *
 * Escenario de ESTA prueba, igual que en la aplicación real: evento con base propia y asistentes SOLO en la
 * base del evento.
 *   1. conectar → 200 y las filas quedan en la BD DEL EVENTO (los dos sentidos), nada en la general
 *   2. repetir el escaneo no duplica
 *   3. el puntaje y la lista del asistente ven esa conexión, con el nombre del otro
 *   4. la tabla de líderes del evento la cuenta
 *   5. una conexión ANTIGUA que quedó en la general (de cuando los asistentes se duplicaban) se copia a la
 *      base del evento la primera vez que se usa ese evento; en la general no se borra nada
 *   6. un evento sin base propia sigue usando la general
 *
 * Carpeta de datos PRIVADA (mismo patrón que networking-qr-2026-12-30).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const fs = require('fs');
const os = require('os');
const path = require('path');
const createdTmpData = !process.env.DATA_PATH;
process.env.DATA_PATH = process.env.DATA_PATH || fs.mkdtempSync(path.join(os.tmpdir(), 'check-networking-bd-'));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-networking-bd-0123456789abcdef';

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');
const { portalTokenFor } = require('../src/security/portal-token');
const { createEventDatabase, deleteEventDatabase, closeAllConnections } = require('../src/utils/database-manager');
const { getEventDb } = require('../src/utils/event-db');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/networking', require('../src/routes/networking.routes')); // mismo montaje que src/routes/index.js
    return app;
}

const tag = Date.now();
const now = new Date().toISOString();
const admin = { id: uuidv4(), username: 'qa-net-bd-admin-' + tag + '@test.local' };
const nuevoInvitado = (nombre, sufijo) => ({ id: uuidv4(), name: nombre + ' ' + tag, qr: 'qr-bd-' + sufijo + '-' + tag });
const insertarInvitado = (conexion, g, evId) => conexion.prepare("INSERT INTO guests (id, event_id, name, email, qr_token, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(g.id, evId, g.name, g.id + '@test.local', g.qr, now);
const nuevoEvento = (evId, nombre, conBase) => db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at, has_own_db) VALUES (?, NULL, ?, '2027-05-01', 'ACTIVE', ?, ?)")
    .run(evId, nombre + ' ' + tag, now, conBase ? 1 : 0);

// Evento 1: la disposición de hoy (base propia; asistentes sólo allí)
const evento = uuidv4();
const A = nuevoInvitado('QA Conecta', 'a'), B = nuevoInvitado('QA Conectado', 'b');
// Evento 2: trae una conexión antigua en la general (época en que los asistentes se duplicaban)
const evento2 = uuidv4();
const P = nuevoInvitado('QA Antiguo conecta', 'p'), R = nuevoInvitado('QA Antiguo conectado', 'r');
const LEGADO = 'conexion-antigua-' + tag;

const enEvento = (evId, sql, ...p) => getEventDb(evId).prepare(sql).get(...p);
const enMaestra = (sql, ...p) => db.prepare(sql).get(...p);

beforeAll(function() {
    for (const evId of [evento, evento2]) { nuevoEvento(evId, 'QA networking ' + evId.slice(0, 6), true); expect(createEventDatabase(evId)).toBeTruthy(); }
    for (const g of [A, B]) insertarInvitado(getEventDb(evento), g, evento);
    for (const g of [P, R]) insertarInvitado(getEventDb(evento2), g, evento2);
    // época antigua del evento 2: copias en la general y allí su conexión
    for (const g of [P, R]) insertarInvitado(db, g, evento2);
    db.prepare("INSERT INTO networking_connections (id, event_id, from_guest_id, to_guest_id, connected_at, notes) VALUES (?, ?, ?, ?, ?, 'de la época antigua')")
        .run(LEGADO, evento2, P.id, R.id, now);
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA', 'APPROVED', ?)")
        .run(admin.id, admin.username, bcrypt.hashSync('Qa-Pass-' + tag, 10), now);
});

afterAll(function() {
    const evs = [evento, evento2];
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM networking_connections WHERE event_id IN (?, ?)", ...evs);
    clean("DELETE FROM guests WHERE event_id IN (?, ?)", ...evs);
    clean("DELETE FROM events WHERE id IN (?, ?)", ...evs);
    clean("DELETE FROM users WHERE id = ?", admin.id);
    try { closeAllConnections(); } catch (e) {}
    for (const evId of evs) { try { deleteEventDatabase(evId); } catch (e) {} }
    if (createdTmpData) { try { fs.rmSync(process.env.DATA_PATH, { recursive: true, force: true }); } catch (e) {} }
});

describe('Networking con base propia: las conexiones viven con los asistentes (v12.44.859)', () => {
    let app, tokAdmin;

    beforeAll(function() { app = createTestApp(); tokAdmin = generateToken({ userId: admin.id, username: admin.username, role: 'ADMIN' }); });

    test('1. conectar responde 200 y guarda la conexión en la BD DEL EVENTO, en los dos sentidos; nada en la general', async () => {
        expect(enEvento(evento, 'SELECT COUNT(*) AS c FROM guests WHERE event_id = ?', evento).c).toBe(2);
        expect(enMaestra('SELECT COUNT(*) AS c FROM guests WHERE event_id = ?', evento).c).toBe(0);
        const r = await request(app).post('/api/networking/connect')
            .send({ event_id: evento, from_guest_token: portalTokenFor(A.id), to_guest_token: B.qr });
        expect(r.status).toBe(200); // antes del arreglo: 500 «Error interno» (FOREIGN KEY constraint failed)
        expect(r.body.success).toBe(true);
        expect(r.body.guest && r.body.guest.name).toBe(B.name);
        expect(enEvento(evento, 'SELECT COUNT(*) AS c FROM networking_connections WHERE event_id = ?', evento).c).toBe(2);
        expect(enEvento(evento, 'SELECT COUNT(*) AS c FROM networking_connections WHERE event_id = ? AND from_guest_id = ? AND to_guest_id = ?', evento, A.id, B.id).c).toBe(1);
        expect(enEvento(evento, 'SELECT COUNT(*) AS c FROM networking_connections WHERE event_id = ? AND from_guest_id = ? AND to_guest_id = ?', evento, B.id, A.id).c).toBe(1);
        expect(enMaestra('SELECT COUNT(*) AS c FROM networking_connections WHERE event_id = ?', evento).c).toBe(0);
    });

    test('2. repetir el escaneo no duplica', async () => {
        const r = await request(app).post('/api/networking/connect')
            .send({ event_id: evento, from_guest_token: portalTokenFor(A.id), to_guest_token: B.qr });
        expect(r.status).toBe(200);
        expect(r.body.alreadyConnected).toBe(true);
        expect(enEvento(evento, 'SELECT COUNT(*) AS c FROM networking_connections WHERE event_id = ?', evento).c).toBe(2);
    });

    test('3. el puntaje y la lista del asistente ven la conexión, con el nombre del otro', async () => {
        const s = await request(app).get('/api/networking/' + evento + '/guest/' + A.id + '/score?t=' + portalTokenFor(A.id));
        expect(s.status).toBe(200);
        expect(s.body.totalConnections).toBe(1);
        expect(s.body.connections.map(c => c.name)).toEqual([B.name]);
        const l = await request(app).get('/api/networking/' + evento + '/guest/' + A.id + '?t=' + portalTokenFor(A.id));
        expect(l.status).toBe(200);
        expect(l.body.length).toBe(1);
        expect(l.body[0].connected_name).toBe(B.name);
    });

    test('4. la tabla de líderes del evento la cuenta', async () => {
        const r = await request(app).get('/api/networking/' + evento + '/leaderboard').set('Authorization', 'Bearer ' + tokAdmin);
        expect(r.status).toBe(200);
        const fila = r.body.find(x => x.id === A.id);
        expect(fila && fila.connections).toBe(1);
        expect(fila.name).toBe(A.name);
    });

    test('5. una conexión ANTIGUA de la general se copia a la base del evento la primera vez que se usa; en la general sigue', async () => {
        // el evento 2 aún no se ha tocado en este proceso: su primera petición dispara la adopción
        expect(enEvento(evento2, 'SELECT COUNT(*) AS c FROM networking_connections WHERE event_id = ?', evento2).c).toBe(0);
        const s = await request(app).get('/api/networking/' + evento2 + '/guest/' + P.id + '/score?t=' + portalTokenFor(P.id));
        expect(s.status).toBe(200);
        expect(s.body.totalConnections).toBe(1);
        expect(s.body.connections.map(c => c.name)).toEqual([R.name]);
        expect(enEvento(evento2, 'SELECT notes FROM networking_connections WHERE id = ?', LEGADO).notes).toBe('de la época antigua');
        expect(enMaestra('SELECT COUNT(*) AS c FROM networking_connections WHERE id = ?', LEGADO).c).toBe(1); // no se borró nada en la general
        // y una conexión nueva de ese evento se guarda ya en la base del evento
        const r = await request(app).post('/api/networking/connect')
            .send({ event_id: evento2, from_guest_token: portalTokenFor(R.id), to_guest_token: P.qr });
        expect(r.status).toBe(200);
        expect(enEvento(evento2, 'SELECT COUNT(*) AS c FROM networking_connections WHERE event_id = ?', evento2).c).toBe(2);
        expect(enMaestra('SELECT COUNT(*) AS c FROM networking_connections WHERE event_id = ?', evento2).c).toBe(1);
    });

    test('6. un evento sin base propia sigue usando la general', async () => {
        const sinBase = uuidv4();
        const X = nuevoInvitado('QA SinBase X', 'x'), Y = nuevoInvitado('QA SinBase Y', 'y');
        nuevoEvento(sinBase, 'QA networking sin base', false);
        try {
            for (const g of [X, Y]) insertarInvitado(db, g, sinBase);
            const r = await request(app).post('/api/networking/connect')
                .send({ event_id: sinBase, from_guest_token: portalTokenFor(X.id), to_guest_token: Y.qr });
            expect(r.status).toBe(200);
            expect(db.prepare('SELECT COUNT(*) AS c FROM networking_connections WHERE event_id = ?').get(sinBase).c).toBe(2);
        } finally {
            try { db.prepare("DELETE FROM networking_connections WHERE event_id = ?").run(sinBase); } catch (e) {}
            try { db.prepare("DELETE FROM guests WHERE event_id = ?").run(sinBase); } catch (e) {}
            try { db.prepare("DELETE FROM events WHERE id = ?").run(sinBase); } catch (e) {}
        }
    });
});
