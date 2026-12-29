/**
 * Tests de hardening de acceso por dueño — auditoría 2026-12-28 (v12.44.857)
 * Paquete R2: clientes y cuentas de Google.
 *
 *   R2-clientes — GET/PUT/POST/DELETE /api/clients/:id(+/events|/staff) aplican el MISMO filtro
 *   de dueño del listado GET / (asignación vía client_users; ADMIN ve todo) y validan el formato
 *   del id (400). Si el cliente no es visible para el solicitante responden 404 para no revelar
 *   que existe.
 *
 *   R2-google —
 *     a) /api/google/groups/:groupId/accounts (GET/PUT/DELETE) exigen pertenecer al grupo
 *        (403) o ser ADMIN; id de grupo inválido → 400.
 *     b) PUT /api/google/events/:eventId/sync-config valida que la cuenta indicada sea de un
 *        grupo propio (o cuenta personal propia); cuenta ajena → 403; cuenta inexistente → 400.
 *     c) POST /api/google/events/:eventId/import — el catch "Token expirado" ya no busca la
 *        cuenta con el id del EVENTO (bug de causa raíz): lee events.google_account_id y
 *        invalida ESA cuenta de grupo. Un evento sin cuenta responde limpio (400), no 500.
 *
 * La base de datos es temporal (DATA_PATH de test); el test crea sus propios usuarios y datos.
 * googleapis se mockea: NINGUNA llamada real a las API de Google.
 */
require('dotenv').config();

// Mock de googleapis ANTES de cargar el router (jest lo eleva automáticamente).
// El OAuth2 stub hace que getOAuth2Client() funcione cuando hay settings; la hoja
// stub lanza "Token expirado" para provocar el camino del catch corregido.
jest.mock('googleapis', () => {
    const sheetsStub = {
        spreadsheets: {
            values: {
                get: async function() { throw new Error('Token expirado'); }
            }
        }
    };
    return {
        google: {
            auth: {
                OAuth2: function() {
                    this.setCredentials = function() {};
                    this.getToken = async function() { return { tokens: {} }; };
                    this.generateAuthUrl = function() { return 'https://stub.local/auth'; };
                    this.revokeToken = function() { return Promise.resolve(); };
                }
            },
            sheets: function() { return sheetsStub; },
            drive: function() { return {}; },
            oauth2: function() { return { userinfo: { get: async function() { return { data: { email: 'stub@test.local' } }; } } }; },
            calendar: function() { return { events: {} }; }
        }
    };
});

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');

const clientsRoutes = require('../src/routes/clients.routes');
const googleRoutes = require('../src/routes/google.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/clients', clientsRoutes);
    app.use('/api/google', googleRoutes.router);
    return app;
}
const app = createTestApp();

const tag = Date.now();
const now = new Date().toISOString();

// ── usuarios de prueba ──
const admin = { id: uuidv4(), username: `qa-r2-admin-${tag}@test.local` };
const dueno = { id: uuidv4(), username: `qa-r2-dueno-${tag}@test.local` };   // PRODUCTOR dueño de C1/E1 y del grupo G1
const ajeno = { id: uuidv4(), username: `qa-r2-ajeno-${tag}@test.local` };   // PRODUCTOR ajeno a C1/G1, dueño de E2 y del grupo G2
const tokens = {};

// ── datos de prueba ──
const G1 = uuidv4(); // grupo del dueño
const G2 = uuidv4(); // grupo del ajeno
const C1 = uuidv4(); // cliente del dueño (client_users → dueno)
const C2 = uuidv4(); // cliente del ajeno (client_users → ajeno)
const E1 = uuidv4(); // evento del dueño, vinculado a C1
const E2 = uuidv4(); // evento del ajeno, vinculado TAMBIÉN a C1 (para probar el filtro del cliente con acceso al evento)
const E3 = uuidv4(); // evento sin cuenta Google vinculada
const E4 = uuidv4(); // evento con cuenta de grupo vinculada (para el catch del import)
const ACC1 = uuidv4(); // cuenta Google del grupo G1 (intacta)
const ACC2 = uuidv4(); // cuenta Google del grupo G1 vinculada a E4 (su token se invalida en el import)
const ACC3 = uuidv4(); // cuenta Google del grupo G2 (ajena para el dueño)
const ACC4 = uuidv4(); // cuenta Google del grupo G1 que se borra en el test de DELETE
const UACC_DUENO = uuidv4(); // cuenta personal del dueño
const UACC_AJENO = uuidv4(); // cuenta personal del ajeno
const STAFF_X = uuidv4(); // usuario staff usado en asignaciones

function insertUser(id, username, role) {
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, ?, ?, 'APPROVED', ?)")
        .run(id, username, bcrypt.hashSync('Qa-R2-' + tag + '!x', 10), role, 'QA ' + role, now);
}

beforeAll(function() {
    insertUser(admin.id, admin.username, 'ADMIN');
    insertUser(dueno.id, dueno.username, 'PRODUCTOR');
    insertUser(ajeno.id, ajeno.username, 'PRODUCTOR');
    insertUser(STAFF_X, `qa-r2-staff-${tag}@test.local`, 'STAFF');
    tokens.admin = generateToken({ userId: admin.id, username: admin.username, role: 'ADMIN' });
    tokens.dueno = generateToken({ userId: dueno.id, username: dueno.username, role: 'PRODUCTOR' });
    tokens.ajeno = generateToken({ userId: ajeno.id, username: ajeno.username, role: 'PRODUCTOR' });

    // grupos y miembros
    db.prepare("INSERT INTO groups (id, name, created_at) VALUES (?, ?, ?)").run(G1, 'Empresa Dueño R2 ' + tag, now);
    db.prepare("INSERT INTO groups (id, name, created_at) VALUES (?, ?, ?)").run(G2, 'Empresa Ajena R2 ' + tag, now);
    db.prepare("INSERT INTO group_users (id, group_id, user_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), G1, dueno.id, now);
    db.prepare("INSERT INTO group_users (id, group_id, user_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), G2, ajeno.id, now);

    // clientes: C1 asignado al dueño, C2 asignado al ajeno (mismo criterio del listado GET /)
    db.prepare("INSERT INTO clients (id, name, group_id, status, created_at, created_by) VALUES (?, ?, ?, 'ACTIVE', ?, ?)")
        .run(C1, 'Cliente R2 del dueño', G1, now, admin.id);
    db.prepare("INSERT INTO clients (id, name, group_id, status, created_at, created_by) VALUES (?, ?, ?, 'ACTIVE', ?, ?)")
        .run(C2, 'Cliente R2 del ajeno', G2, now, admin.id);
    db.prepare("INSERT INTO client_users (id, client_id, user_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), C1, dueno.id, now);
    db.prepare("INSERT INTO client_users (id, client_id, user_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), C2, ajeno.id, now);

    // eventos (insert directo: sin base propia → getEventConnection devuelve null y el import usa la maestra)
    const insertEvent = db.prepare("INSERT INTO events (id, name, date, user_id, group_id, status, created_at) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)");
    insertEvent.run(E1, 'Evento R1 dueño ' + tag, '2026-12-01', dueno.id, G1, now);
    insertEvent.run(E2, 'Evento R2 ajeno ' + tag, '2026-12-02', ajeno.id, G2, now);
    insertEvent.run(E3, 'Evento R2 sin cuenta ' + tag, '2026-12-03', admin.id, null, now);
    insertEvent.run(E4, 'Evento R2 con cuenta ' + tag, '2026-12-04', admin.id, null, now);
    // E2 del ajeno está vinculado TAMBIÉN al cliente ajeno C1 (sembrado a propósito):
    db.prepare("INSERT INTO client_events (id, client_id, event_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), C1, E1, now);
    db.prepare("INSERT INTO client_events (id, client_id, event_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), C1, E2, now);

    // cuentas Google de grupo y personales (con token para que el import llegue a la hoja stub)
    const insertAcc = db.prepare("INSERT INTO group_google_accounts (id, group_id, label, google_email, refresh_token, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
    insertAcc.run(ACC1, G1, 'Cuenta G1-A', 'g1a@test.local', 'rt-acc1', admin.id, now);
    insertAcc.run(ACC2, G1, 'Cuenta G1-B', 'g1b@test.local', 'rt-acc2', admin.id, now);
    insertAcc.run(ACC3, G2, 'Cuenta G2', 'g2@test.local', 'rt-acc3', admin.id, now);
    insertAcc.run(ACC4, G1, 'Cuenta G1 borrar', 'g1c@test.local', 'rt-acc4', admin.id, now);
    db.prepare("INSERT INTO user_google_accounts (id, user_id, google_email, refresh_token, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(UACC_DUENO, dueno.id, 'personal-dueno@test.local', 'rt-ud', now);
    db.prepare("INSERT INTO user_google_accounts (id, user_id, google_email, refresh_token, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(UACC_AJENO, ajeno.id, 'personal-ajeno@test.local', 'rt-ua', now);
    // E4 apunta a la cuenta ACC2 de grupo
    db.prepare("UPDATE events SET google_account_id = ? WHERE id = ?").run(ACC2, E4);

    // Settings de OAuth (la app real los guarda en la maestra): hacen que getOAuth2Client()
    // devuelva el cliente stub del mock. Son valores falsos, nunca credenciales reales.
    const upsertSetting = db.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES (?, ?)");
    upsertSetting.run('google_client_id', 'qa-stub-client-id');
    upsertSetting.run('google_client_secret', 'qa-stub-client-secret');
    upsertSetting.run('google_redirect_uri', 'https://stub.local/callback');
});

afterAll(function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    for (const ev of [E1, E2, E3, E4]) {
        clean("DELETE FROM events WHERE id = ?", ev);
        clean("DELETE FROM client_events WHERE event_id = ?", ev);
    }
    for (const c of [C1, C2]) {
        clean("DELETE FROM clients WHERE id = ?", c);
        clean("DELETE FROM client_events WHERE client_id = ?", c);
        clean("DELETE FROM client_users WHERE client_id = ?", c);
    }
    for (const g of [G1, G2]) {
        clean("DELETE FROM groups WHERE id = ?", g);
        clean("DELETE FROM group_users WHERE group_id = ?", g);
        clean("DELETE FROM group_google_accounts WHERE group_id = ?", g);
    }
    clean("DELETE FROM user_google_accounts WHERE id IN (?, ?)", UACC_DUENO, UACC_AJENO);
    for (const u of [admin.id, dueno.id, ajeno.id, STAFF_X]) clean("DELETE FROM users WHERE id = ?", u);
    for (const k of ['google_client_id', 'google_client_secret', 'google_redirect_uri']) {
        clean("DELETE FROM settings WHERE setting_key = ?", k);
    }
});

// ═══════════════════════════════════════════════════════════════════
// R2-clientes — las rutas por id respetan el dueño del cliente
// ═══════════════════════════════════════════════════════════════════
describe('R2-clientes — rutas por id con filtro de dueño', () => {

    test('1. PRODUCTOR ajeno: NO puede leer, modificar ni gestionar un cliente que no es suyo (404)', async () => {
        // leer
        expect((await request(app).get('/api/clients/' + C1).set('Authorization', 'Bearer ' + tokens.ajeno)).status).toBe(404);
        // modificar
        expect((await request(app).put('/api/clients/' + C1).set('Authorization', 'Bearer ' + tokens.ajeno).send({ name: 'Hackeado' })).status).toBe(404);
        // reemplazar eventos y staff
        expect((await request(app).put('/api/clients/' + C1 + '/events').set('Authorization', 'Bearer ' + tokens.ajeno).send({ events: [] })).status).toBe(404);
        expect((await request(app).put('/api/clients/' + C1 + '/staff').set('Authorization', 'Bearer ' + tokens.ajeno).send({ users: [] })).status).toBe(404);
        // agregar/quitar staff y eventos puntuales
        expect((await request(app).post('/api/clients/' + C1 + '/staff').set('Authorization', 'Bearer ' + tokens.ajeno).send({ user_id: ajeno.id })).status).toBe(404);
        expect((await request(app).delete('/api/clients/' + C1 + '/staff/' + STAFF_X).set('Authorization', 'Bearer ' + tokens.ajeno)).status).toBe(404);
        expect((await request(app).post('/api/clients/' + C1 + '/events').set('Authorization', 'Bearer ' + tokens.ajeno).send({ event_id: E2 })).status).toBe(404);
        // el cliente ajeno sigue intacto
        expect(db.prepare("SELECT name FROM clients WHERE id = ?").get(C1).name).toBe('Cliente R2 del dueño');
        expect(db.prepare("SELECT COUNT(*) c FROM client_users WHERE client_id = ? AND user_id = ?").get(C1, ajeno.id).c).toBe(0);
    });

    test('2. PRODUCTOR ajeno con acceso al EVENTO pero no al CLIENTE: 404 al quitar la vinculación cliente-evento', async () => {
        // el ajeno es dueño de E2 y E2 está vinculado a C1: requireEventAccess pasa,
        // pero el filtro del CLIENTE debe bloquear (antes borraía la vinculación de C1).
        const res = await request(app).delete('/api/clients/' + C1 + '/events/' + E2)
            .set('Authorization', 'Bearer ' + tokens.ajeno);
        expect(res.status).toBe(404);
        expect(db.prepare("SELECT COUNT(*) c FROM client_events WHERE client_id = ? AND event_id = ?").get(C1, E2).c).toBe(1);
    });

    test('3. PRODUCTOR dueño: SÍ ve y gestiona su cliente (200) y el listado solo trae los suyos', async () => {
        const get = await request(app).get('/api/clients/' + C1).set('Authorization', 'Bearer ' + tokens.dueno);
        expect(get.status).toBe(200);
        expect(get.body.id).toBe(C1);
        expect(get.body.events.map(e => e.id).sort()).toEqual([E1, E2].sort());
        expect(Array.isArray(get.body.staff)).toBe(true);

        const put = await request(app).put('/api/clients/' + C1).set('Authorization', 'Bearer ' + tokens.dueno).send({ name: 'Cliente R2 del dueño EDITADO' });
        expect(put.status).toBe(200);
        expect(db.prepare("SELECT name FROM clients WHERE id = ?").get(C1).name).toBe('Cliente R2 del dueño EDITADO');

        const lista = await request(app).get('/api/clients').set('Authorization', 'Bearer ' + tokens.dueno);
        expect(lista.status).toBe(200);
        expect(lista.body.map(c => c.id)).toContain(C1);
        expect(lista.body.map(c => c.id)).not.toContain(C2);
    });

    test('4. ADMIN: sigue viendo y modificando cualquier cliente (200)', async () => {
        expect((await request(app).get('/api/clients/' + C1).set('Authorization', 'Bearer ' + tokens.admin)).status).toBe(200);
        expect((await request(app).get('/api/clients/' + C2).set('Authorization', 'Bearer ' + tokens.admin)).status).toBe(200);
        const put = await request(app).put('/api/clients/' + C2).set('Authorization', 'Bearer ' + tokens.admin).send({ status: 'INACTIVE' });
        expect(put.status).toBe(200);
        expect(db.prepare("SELECT status FROM clients WHERE id = ?").get(C2).status).toBe('INACTIVE');
    });

    test('5. id con formato inválido → 400 (no 404 ni 500)', async () => {
        const res = await request(app).get('/api/clients/no-es-un-uuid').set('Authorization', 'Bearer ' + tokens.admin);
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/inválido/i);
        expect((await request(app).put('/api/clients/no-es-un-uuid').set('Authorization', 'Bearer ' + tokens.admin).send({ name: 'x' })).status).toBe(400);
        expect((await request(app).put('/api/clients/no-es-un-uuid/staff').set('Authorization', 'Bearer ' + tokens.admin).send({ users: [] })).status).toBe(400);
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2-google — cuentas de Google por grupo requieren pertenecer al grupo
// ═══════════════════════════════════════════════════════════════════
describe('R2-google — gestión de cuentas por grupo con control de acceso', () => {

    test('1. PRODUCTOR ajeno al grupo: 403 al listar, renombrar o borrar sus cuentas', async () => {
        expect((await request(app).get('/api/google/groups/' + G1 + '/accounts').set('Authorization', 'Bearer ' + tokens.ajeno)).status).toBe(403);
        expect((await request(app).put('/api/google/groups/' + G1 + '/accounts/' + ACC1).set('Authorization', 'Bearer ' + tokens.ajeno).send({ label: 'Hackeada' })).status).toBe(403);
        expect((await request(app).delete('/api/google/groups/' + G1 + '/accounts/' + ACC1).set('Authorization', 'Bearer ' + tokens.ajeno)).status).toBe(403);
        // la cuenta ajena queda intacta
        expect(db.prepare("SELECT label FROM group_google_accounts WHERE id = ?").get(ACC1).label).toBe('Cuenta G1-A');
    });

    test('2. PRODUCTOR del grupo: lista (200), renombra (200) y borra (200) sus cuentas', async () => {
        const lista = await request(app).get('/api/google/groups/' + G1 + '/accounts').set('Authorization', 'Bearer ' + tokens.dueno);
        expect(lista.status).toBe(200);
        expect(lista.body.map(a => a.id)).toEqual(expect.arrayContaining([ACC1, ACC2, ACC4]));
        expect(lista.body[0]).not.toHaveProperty('refresh_token'); // el formato de la respuesta no cambia

        const put = await request(app).put('/api/google/groups/' + G1 + '/accounts/' + ACC1)
            .set('Authorization', 'Bearer ' + tokens.dueno).send({ label: 'Cuenta G1-A renombrada' });
        expect(put.status).toBe(200);
        expect(db.prepare("SELECT label FROM group_google_accounts WHERE id = ?").get(ACC1).label).toBe('Cuenta G1-A renombrada');

        const del = await request(app).delete('/api/google/groups/' + G1 + '/accounts/' + ACC4)
            .set('Authorization', 'Bearer ' + tokens.dueno);
        expect(del.status).toBe(200);
        expect(db.prepare("SELECT COUNT(*) c FROM group_google_accounts WHERE id = ?").get(ACC4).c).toBe(0);
    });

    test('3. ADMIN: acceso a cualquier grupo (200)', async () => {
        const res = await request(app).get('/api/google/groups/' + G2 + '/accounts').set('Authorization', 'Bearer ' + tokens.admin);
        expect(res.status).toBe(200);
        expect(res.body.map(a => a.id)).toContain(ACC3);
    });

    test('4. groupId con formato inválido → 400', async () => {
        const res = await request(app).get('/api/google/groups/no-es-un-uuid/accounts').set('Authorization', 'Bearer ' + tokens.admin);
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/inválido/i);
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2-google — sync-config: la cuenta indicada debe ser del solicitante
// ═══════════════════════════════════════════════════════════════════
describe('R2-google — PUT /events/:eventId/sync-config valida la propiedad de la cuenta', () => {

    test('1. PRODUCTOR con cuenta de GRUPO ajeno → 403; la cuenta de su propio grupo → 200', async () => {
        // el ajeno es dueño de E2 (requireEventAccess pasa) pero G1 no es suyo
        const malo = await request(app).put('/api/google/events/' + E2 + '/sync-config')
            .set('Authorization', 'Bearer ' + tokens.ajeno)
            .send({ google_account_id: ACC1, google_auto_sync_mode: 'manual' });
        expect(malo.status).toBe(403);
        expect(db.prepare("SELECT google_account_id FROM events WHERE id = ?").get(E2).google_account_id).not.toBe(ACC1);

        const bueno = await request(app).put('/api/google/events/' + E2 + '/sync-config')
            .set('Authorization', 'Bearer ' + tokens.ajeno)
            .send({ google_account_id: ACC3, google_auto_sync_mode: 'scheduled', google_sync_interval: 30 });
        expect(bueno.status).toBe(200);
        expect(db.prepare("SELECT google_account_id, google_auto_sync_mode, google_sync_interval FROM events WHERE id = ?").get(E2))
            .toEqual({ google_account_id: ACC3, google_auto_sync_mode: 'scheduled', google_sync_interval: 30 });
    });

    test('2. PRODUCTOR con cuenta PERSONAL de otro → 403; con la propia → 200', async () => {
        const malo = await request(app).put('/api/google/events/' + E2 + '/sync-config')
            .set('Authorization', 'Bearer ' + tokens.ajeno)
            .send({ google_account_id: UACC_DUENO, google_auto_sync_mode: 'manual' });
        expect(malo.status).toBe(403);

        const bueno = await request(app).put('/api/google/events/' + E2 + '/sync-config')
            .set('Authorization', 'Bearer ' + tokens.ajeno)
            .send({ google_account_id: UACC_AJENO, google_auto_sync_mode: 'manual' });
        expect(bueno.status).toBe(200);
        expect(db.prepare("SELECT google_account_id FROM events WHERE id = ?").get(E2).google_account_id).toBe(UACC_AJENO);
    });

    test('3. cuenta inexistente → 400; sin cuenta (null) → 200 y desvincula', async () => {
        const inexistente = await request(app).put('/api/google/events/' + E2 + '/sync-config')
            .set('Authorization', 'Bearer ' + tokens.ajeno)
            .send({ google_account_id: uuidv4(), google_auto_sync_mode: 'manual' });
        expect(inexistente.status).toBe(400);

        const nullOk = await request(app).put('/api/google/events/' + E2 + '/sync-config')
            .set('Authorization', 'Bearer ' + tokens.ajeno)
            .send({ google_account_id: null, google_auto_sync_mode: 'manual' });
        expect(nullOk.status).toBe(200);
        expect(db.prepare("SELECT google_account_id FROM events WHERE id = ?").get(E2).google_account_id).toBeNull();
    });

    test('4. ADMIN sigue configurando cualquier evento/cuenta (200)', async () => {
        const res = await request(app).put('/api/google/events/' + E1 + '/sync-config')
            .set('Authorization', 'Bearer ' + tokens.admin)
            .send({ google_account_id: ACC2, google_auto_sync_mode: 'checkin' });
        expect(res.status).toBe(200);
        expect(db.prepare("SELECT google_account_id, google_auto_sync_mode FROM events WHERE id = ?").get(E1))
            .toEqual({ google_account_id: ACC2, google_auto_sync_mode: 'checkin' });
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2-google — import: la cuenta del evento se resuelve por events.google_account_id
// ═══════════════════════════════════════════════════════════════════
describe('R2-google — POST /events/:eventId/import (causa raíz del catch "Token expirado")', () => {

    test('1. evento SIN cuenta vinculada responde limpio (400 "No hay cuenta asignada"), no 500', async () => {
        const res = await request(app).post('/api/google/events/' + E3 + '/import')
            .set('Authorization', 'Bearer ' + tokens.admin)
            .send({ spreadsheet_id: 'ss-inexistente' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/No hay cuenta asignada/);
    });

    test('2. evento inexistente responde limpio (404)', async () => {
        const res = await request(app).post('/api/google/events/' + uuidv4() + '/import')
            .set('Authorization', 'Bearer ' + tokens.admin)
            .send({});
        expect(res.status).toBe(404);
    });

    test('3. token expirado invalida EXACTAMENTE la cuenta de events.google_account_id (no otra)', async () => {
        // La hoja stub lanza "Token expirado": el catch corregido debe invalidar ACC2 (la cuenta
        // de E4) y dejar intacta ACC1 (otra cuenta del mismo grupo). El bug original buscaba la
        // cuenta con el id del EVENTO (E4), así que nunca invalidaba nada.
        const res = await request(app).post('/api/google/events/' + E4 + '/import')
            .set('Authorization', 'Bearer ' + tokens.admin)
            .send({ spreadsheet_id: 'ss-de-prueba' });
        expect(res.status).toBe(401);
        expect(res.body.error).toMatch(/Token expirado/);
        expect(db.prepare("SELECT refresh_token FROM group_google_accounts WHERE id = ?").get(ACC2).refresh_token).toBeNull();
        expect(db.prepare("SELECT refresh_token FROM group_google_accounts WHERE id = ?").get(ACC1).refresh_token).toBe('rt-acc1');
    });

    test('4. eventId con formato inválido → 400', async () => {
        const res = await request(app).post('/api/google/events/no-es-un-uuid/import')
            .set('Authorization', 'Bearer ' + tokens.admin)
            .send({});
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/inválido/i);
    });
});
