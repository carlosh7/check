/**
 * Hardening de acceso por recurso — auditoría 2026-12-28 (v12.44.854)
 *
 * Fija los arreglos de la Fase 0 para invitados (guests.routes.js) e importación (import.routes.js):
 *   - G1: rutas que no pedían NADA (network, achievements) ahora exigen sesión + acceso al evento.
 *   - G2: rutas con sesión pero sin permiso por recurso ganan eventAccessMiddleware (403 al ajeno).
 *   - G3: OTP genera/verifica sobre la BD donde vive el invitado y exige acceso a su evento.
 *   - I1: la exportación /api/export/:type filtra por grupos del PRODUCTOR (ADMIN lo ve todo) y el
 *     PDF respeta el parámetro type igual que la rama de Excel.
 *   - I3: parseCsv (RFC 4180) para los CSV de asistencia.
 */
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const ExcelJS = require('exceljs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');
const dm = require('../src/utils/database-manager');
const { parseCsv } = require('../src/utils/csv');

const guestsRoutes = require('../src/routes/guests.routes');
const importRoutes = require('../src/routes/import.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/guests', guestsRoutes);
    app.use('/api/export', importRoutes);
    app.use('/api/import', importRoutes);
    return app;
}
const app = createTestApp();
const call = (method, url, token, body) => request(app)[method](url).set('Authorization', 'Bearer ' + token).send(body);

const tag = Date.now();
// Fixture de ADMIN igual que backend.test.js (contraseña aleatoria; el JWT se genera directo)
(function ensureAdminFixture() {
    const existing = db.prepare("SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1").get();
    if (existing) return;
    db.prepare("INSERT OR IGNORE INTO users (id, username, password, role, status, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(uuidv4(), `qa-hard-admin-${tag}@check.local`, bcrypt.hashSync(uuidv4(), 10), 'ADMIN', 'APPROVED', 'Admin de pruebas', new Date().toISOString());
})();
const admin = db.prepare("SELECT id, username, role FROM users WHERE role = 'ADMIN' AND status = 'APPROVED' LIMIT 1").get();
const adminToken = generateToken({ userId: admin.id, username: admin.username, role: admin.role });

// PRODUCTOR "dueño": dueño de E1 y asignado por user_events
const owner = { id: uuidv4(), username: `qa-owner-${tag}@test.local` };
// PRODUCTOR "ajeno": sin ninguna relación con E1 ni con los grupos de prueba
const outsider = { id: uuidv4(), username: `qa-outside-${tag}@test.local` };

const E1 = { id: uuidv4(), name: `QA-HARD evento ${tag}` };
const G = { id: uuidv4(), email: `qa-hard-guest-${tag}@test.local` };   // vive SOLO en la BD del evento
const otherGroup = { id: uuidv4(), name: `QA-HARD Grupo Ajeno ${tag}` };
const otherGroup2 = { id: uuidv4(), name: `QA-HARD Grupo Ajeno B ${tag}` };
const ownGroup = { id: uuidv4(), name: `QA-HARD Grupo Propio ${tag}` };
const otherClient = { id: uuidv4(), name: `QA-HARD Cliente Ajeno ${tag}`, email: `qa-hard-ajeno-${tag}@c.local` };
const ownClient = { id: uuidv4(), name: `QA-HARD Cliente Propio ${tag}`, email: `qa-hard-propio-${tag}@c.local` };

let ownerToken = null;
let outsiderToken = null;
const eventDbFile = (id) => path.join(process.env.DATA_PATH ? path.resolve(process.env.DATA_PATH, 'events') : path.join(__dirname, '..', 'data', 'events'), id + '.db');

beforeAll(function() {
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Owner', 'APPROVED', ?)").run(owner.id, owner.username, bcrypt.hashSync('QaPass12345', 10), new Date().toISOString());
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Outsider', 'APPROVED', ?)").run(outsider.id, outsider.username, bcrypt.hashSync('QaPass12345', 10), new Date().toISOString());
    ownerToken = generateToken({ userId: owner.id, username: owner.username, role: 'PRODUCTOR' });
    outsiderToken = generateToken({ userId: outsider.id, username: outsider.username, role: 'PRODUCTOR' });

    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at, has_own_db) VALUES (?, ?, ?, '2026-12-31', 'ACTIVE', ?, 1)").run(E1.id, owner.id, E1.name, new Date().toISOString());
    db.prepare("INSERT OR IGNORE INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), owner.id, E1.id, new Date().toISOString());

    // Invitado SOLO en la BD del evento (los eventos con BD propia guardan allí a sus invitados)
    dm.createEventDatabase(E1.id);
    const edb = dm.getEventConnection(E1.id);
    edb.prepare("INSERT INTO guests (id, event_id, name, email, qr_token, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(G.id, E1.id, 'QA Hardening Guest', G.email, 'qr-' + G.id, new Date().toISOString());

    // Grupos y clientes: uno ajeno (de un grupo sin relación) y uno propio del dueño
    for (const g of [otherGroup, otherGroup2, ownGroup]) {
        db.prepare("INSERT INTO groups (id, name, email, status, created_at) VALUES (?, ?, ?, 'ACTIVE', ?)").run(g.id, g.name, `qa-${g.id}@g.local`, new Date().toISOString());
    }
    db.prepare("INSERT INTO group_users (user_id, group_id) VALUES (?, ?)").run(owner.id, ownGroup.id);
    db.prepare("INSERT INTO clients (id, name, email, group_id, status, created_at) VALUES (?, ?, ?, ?, 'ACTIVE', ?)").run(otherClient.id, otherClient.name, otherClient.email, otherGroup.id, new Date().toISOString());
    db.prepare("INSERT INTO clients (id, name, email, group_id, status, created_at) VALUES (?, ?, ?, ?, 'ACTIVE', ?)").run(ownClient.id, ownClient.name, ownClient.email, ownGroup.id, new Date().toISOString());
});

afterAll(function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM clients WHERE id IN (?, ?)", otherClient.id, ownClient.id);
    clean("DELETE FROM group_users WHERE user_id = ? AND group_id = ?", owner.id, ownGroup.id);
    clean("DELETE FROM groups WHERE id IN (?, ?, ?)", otherGroup.id, otherGroup2.id, ownGroup.id);
    clean("DELETE FROM user_events WHERE user_id = ? AND event_id = ?", owner.id, E1.id);
    clean("DELETE FROM events WHERE id = ?", E1.id);
    clean("DELETE FROM users WHERE id IN (?, ?)", owner.id, outsider.id);
    dm.closeAllConnections();
    try { fs.unlinkSync(eventDbFile(E1.id)); } catch (e) {}
});

// ─── G1/G2: control de acceso por recurso en guests.routes.js ───
describe('G1 — rutas que no pedían nada (network)', () => {
    test('sin sesión responde 401', async () => {
        const res = await request(app).get(`/api/guests/${E1.id}/network`);
        expect(res.status).toBe(401);
    });
    test('el PRODUCTOR ajeno recibe 403', async () => {
        const res = await call('get', `/api/guests/${E1.id}/network`, outsiderToken);
        expect(res.status).toBe(403);
    });
    test('el dueño recibe 200 (y la consulta va a la BD del evento)', async () => {
        const res = await call('get', `/api/guests/${E1.id}/network`, ownerToken);
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
    });
});

describe('G1 — achievements era pública', () => {
    test('sin sesión responde 401', async () => {
        const res = await request(app).get(`/api/guests/${E1.id}/achievements/${G.id}`);
        expect(res.status).toBe(401);
    });
    test('el PRODUCTOR ajeno recibe 403', async () => {
        const res = await call('get', `/api/guests/${E1.id}/achievements/${G.id}`, outsiderToken);
        expect(res.status).toBe(403);
    });
});

describe('G2 — rutas con sesión pero sin acceso al evento', () => {
    test('listado de invitados: ajeno 403', async () => {
        const res = await call('get', `/api/guests/${E1.id}`, outsiderToken);
        expect(res.status).toBe(403);
    });
    test('export-excel: ajeno 403', async () => {
        const res = await call('get', `/api/guests/export-excel/${E1.id}`, outsiderToken);
        expect(res.status).toBe(403);
    });
    test('guest-status: ajeno 403', async () => {
        const res = await call('patch', `/api/guests/${E1.id}/guest-status/${G.id}`, outsiderToken, { status: 'contacted' });
        expect(res.status).toBe(403);
    });
    test('badges: ajeno 403', async () => {
        const res = await call('get', `/api/guests/${E1.id}/badges`, outsiderToken);
        expect(res.status).toBe(403);
    });
});

// ─── G3: OTP contra la BD del evento y con permiso por recurso ───
describe('G3 — OTP generate/verify', () => {
    test('el PRODUCTOR ajeno recibe 403 aunque el id de invitado exista', async () => {
        const res = await call('post', `/api/guests/otp/generate/${G.id}`, outsiderToken, {});
        expect(res.status).toBe(403);
    });
    test('el dueño genera el código y queda en la BD del evento; verify lo acepta', async () => {
        const res = await call('post', `/api/guests/otp/generate/${G.id}`, ownerToken, {});
        expect(res.status).toBe(200);
        expect(res.body.code).toMatch(/^\d{6}$/);
        const edb = dm.getEventConnection(E1.id);
        const saved = edb.prepare('SELECT otp_code, checked_in FROM guests WHERE id = ?').get(G.id);
        expect(saved.otp_code).toBe(res.body.code);
        const ver = await request(app).post('/api/guests/otp/verify').send({ code: res.body.code });
        expect(ver.status).toBe(200);
        expect(ver.body.valid).toBe(true);
        // deshacer el check-in para dejar el invitado como estaba
        edb.prepare('UPDATE guests SET checked_in = 0, checkin_time = NULL WHERE id = ?').run(G.id);
    });
});

// ─── I1: exportación filtrada por grupos y PDF que respeta type ───
describe('I1 — /api/export/:type filtra por grupos del PRODUCTOR', () => {
    const clientNamesFrom = async (token) => {
        const res = await request(app).get('/api/export/clients').set('Authorization', 'Bearer ' + token).responseType('blob');
        expect(res.status).toBe(200);
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body));
        const sheet = wb.getWorksheet('Clientes');
        const names = [];
        sheet.eachRow({ skip: 1 }, (row) => names.push(String(row.getCell(1).text || '')));
        return names;
    };

    test('el PRODUCTOR ajeno NO ve clientes de grupos que no son suyos', async () => {
        const names = await clientNamesFrom(outsiderToken);
        expect(names).not.toContain(otherClient.name);
        expect(names).not.toContain(ownClient.name);
    });
    test('el PRODUCTOR dueño ve los de su grupo y no los ajenos', async () => {
        const names = await clientNamesFrom(ownerToken);
        expect(names).toContain(ownClient.name);
        expect(names).not.toContain(otherClient.name);
    });
    test('el ADMIN sí ve el cliente ajeno', async () => {
        const names = await clientNamesFrom(adminToken);
        expect(names).toContain(otherClient.name);
        expect(names).toContain(ownClient.name);
    });

    test('el PDF respeta type: clients no arrastra Empresas/Eventos/Staff', async () => {
        const res = await call('get', '/api/export/clients?format=pdf', adminToken);
        expect(res.status).toBe(200);
        const buf = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body);
        expect(buf.slice(0, 4).toString('latin1')).toBe('%PDF');
        const pdfParse = require('pdf-parse');
        const text = (await pdfParse(buf)).text;
        expect(text).toContain('Clientes');
        expect(text).not.toContain('Empresas');
        expect(text).not.toContain('Staff');
    });
});

// ─── I1/I3: /validate attendance exige acceso al evento; /execute acepta CSV ───
describe('I1/I3 — validate y execute de asistencia', () => {
    test('el PRODUCTOR ajeno no puede validar asistencia de un evento ajeno (403)', async () => {
        const res = await call('post', '/api/import/validate', outsiderToken, {
            file: Buffer.from('nombre,email\nX,x@x.local').toString('base64'),
            filename: 'lista.csv',
            type: 'attendance',
            eventId: E1.id
        });
        expect(res.status).toBe(403);
    });
    test('execute acepta un CSV de asistencia (antes solo .xlsx → 500)', async () => {
        const csv = 'nombre,email\nQA CSV Guest,qa-csv-' + tag + '@test.local';
        const res = await call('post', '/api/import/execute', ownerToken, {
            type: 'attendance',
            file: Buffer.from(csv).toString('base64'),
            filename: 'lista.csv',
            mapping: { name: 0, email: 1 },
            eventId: E1.id,
            attestation: true
        });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.imported).toBeGreaterThanOrEqual(1);
        const edb = dm.getEventConnection(E1.id);
        const row = edb.prepare('SELECT id FROM guests WHERE email = ?').get('qa-csv-' + tag + '@test.local');
        expect(row).toBeDefined();
        // limpieza del invitado creado por este test
        try { edb.prepare('DELETE FROM guests WHERE email = ?').run('qa-csv-' + tag + '@test.local'); } catch (e) {}
    });
});

// ─── I3: parseCsv RFC 4180 ───
describe('I3 — parseCsv (src/utils/csv.js)', () => {
    test('campos con comas entre comillas no parten la fila', () => {
        const rows = parseCsv('nombre,empresa\n"García, Ana","ACME, S.A."');
        expect(rows).toEqual([['nombre', 'empresa'], ['García, Ana', 'ACME, S.A.']]);
    });
    test('comillas dobles embebidas ("") se decodifican', () => {
        const rows = parseCsv('a,"dijo ""hola""",c');
        expect(rows[0]).toEqual(['a', 'dijo "hola"', 'c']);
    });
    test('saltos de línea embebidos y delimitador punto y coma autodetectado', () => {
        const rows = parseCsv('x;y\n"multi\nline";2');
        expect(rows).toEqual([['x', 'y'], ['multi\nline', '2']]);
    });
});
