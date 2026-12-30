/**
 * Tests de deshacer/rehacer cambios (A1) — auditoría 2026-12-28 (v12.44.856)
 * Fija los arreglos: el undo/redo de la tabla events se ejecuta sobre la base MAESTRA
 * (antes iba a la conexión de la base del evento y fallaba con "no such table: events"),
 * la restauración es CAMPO A CAMPO con la foto ANTERIOR real (antes coalescía con || y un
 * valor antiguo vacío dejaba el nuevo), los invitados se restauran en SU base de evento,
 * undo/redo quedan anotados en la propia bitácora, y los códigos HTTP son 404 (cambio
 * inexistente o de otro evento), 409 (ya deshecho / no deshecho) y 403 (sin acceso).
 */
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');
const { logChange } = require('../src/utils/change-log');
const { createEventDatabase } = require('../src/utils/database-manager');
const { getEventDb } = require('../src/utils/event-db');

const changesRoutes = require('../src/routes/changes.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api', changesRoutes);
    return app;
}
const app = createTestApp();

const tag = Date.now();
// Admin y productor propios del test (en una BD fresca de test no hay admin sembrado)
const qaAdmin = { id: uuidv4(), username: `qa-undo-admin-${tag}@test.local` };
const qaProd = { id: uuidv4(), username: `qa-undo-prod-${tag}@test.local` };
let adminToken = null;
let prodToken = null;

// evA: evento del productor que vive en la maestra — undo/redo del propio evento
// (nace con ANTES.name: la foto ANTES del test 1 debe coincidir con la fila inicial)
const evA = { id: uuidv4() };
// evB: evento del ADMIN — el productor NO tiene acceso → 403
const evB = { id: uuidv4(), name: 'Evento B ajeno ' + tag };
// evDb: evento con base de datos propia — el undo de invitados debe restaurar ALLÍ
const evDb = { id: uuidv4(), name: 'Evento con BD propia ' + tag };
const gDb = { id: uuidv4(), email: `qa-undo-guest-${tag}@test.local` };

const ANTES = { name: 'Nombre Viejo', location: 'Lugar Viejo', description: null, status: 'DRAFT' };
const DESPUES = { name: 'Nombre Nuevo', location: 'Lugar Nuevo', description: 'Descripción nueva', status: 'ACTIVE' };

const fotoEvA = () => db.prepare('SELECT name, location, description, status FROM events WHERE id = ?').get(evA.id);

let cambioEvA = null;   // logChange con foto ANTES real (el contrato correcto para events.routes.js)
let cambioAjeno = null; // cambio del evento ajeno evB (para el 404 de "no es de este evento")
let cambioGuest = null; // status_changed de invitado en la base propia
let registroUndo = null;// la propia entrada 'undo' que el undo deja en la bitácora

beforeAll(function() {
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA Undo Admin', 'APPROVED', ?)").run(qaAdmin.id, qaAdmin.username, bcrypt.hashSync('QaUndo-Admin-' + tag + '!x', 10), new Date().toISOString());
    adminToken = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Undo Prod', 'APPROVED', ?)").run(qaProd.id, qaProd.username, bcrypt.hashSync('QaUndo-Prod-' + tag + '!x', 10), new Date().toISOString());
    prodToken = generateToken({ userId: qaProd.id, username: qaProd.username, role: 'PRODUCTOR' });

    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'DRAFT', ?)").run(evA.id, qaProd.id, ANTES.name, new Date().toISOString());
    db.prepare("UPDATE events SET location = ?, description = ? WHERE id = ?").run(ANTES.location, ANTES.description, evA.id);
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?)").run(evB.id, qaAdmin.id, evB.name, new Date().toISOString());
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?)").run(evDb.id, qaProd.id, evDb.name, new Date().toISOString());

    // Invitado en la BASE DEL EVENTO (evDb tiene base propia; en la maestra NO existe)
    createEventDatabase(evDb.id);
    db.prepare("UPDATE events SET has_own_db = 1 WHERE id = ?").run(evDb.id);
    const conEv = getEventDb(evDb.id);
    conEv.prepare("INSERT INTO guests (id, event_id, name, email, status, created_at) VALUES (?, ?, ?, ?, 'lead', ?)").run(gDb.id, evDb.id, 'QA Invitado BD', gDb.email, new Date().toISOString());

    // Contrato correcto: foto ANTES → UPDATE → logChange(before, after)
    const antes = fotoEvA();
    db.prepare("UPDATE events SET name = ?, location = ?, description = ?, status = ? WHERE id = ?")
        .run(DESPUES.name, DESPUES.location, DESPUES.description, DESPUES.status, evA.id);
    const despues = fotoEvA();
    cambioEvA = logChange(evA.id, 'event', evA.id, 'updated', null, JSON.stringify(antes), JSON.stringify(despues), qaProd.id);

    // Cambio loggeado del evento AJENO (dueño: admin)
    cambioAjeno = logChange(evB.id, 'event', evB.id, 'updated', null, JSON.stringify({ name: evB.name }), JSON.stringify({ name: evB.name + ' v2' }), qaAdmin.id);

    // Cambio de invitado en la base propia: status 'lead' → 'confirmed'
    cambioGuest = logChange(evDb.id, 'guest', gDb.id, 'status_changed', null, 'lead', 'confirmed', qaProd.id);
    conEv.prepare("UPDATE guests SET status = 'confirmed' WHERE id = ?").run(gDb.id);
});

afterAll(function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM change_log WHERE event_id IN (?, ?, ?)", evA.id, evB.id, evDb.id);
    clean("DELETE FROM events WHERE id IN (?, ?, ?)", evA.id, evB.id, evDb.id);
    clean("DELETE FROM users WHERE id IN (?, ?)", qaProd.id, qaAdmin.id);
    // Cerrar las conexiones de bases de evento (la de evDb) para que Jest salga limpio
    try { require('../src/utils/database-manager').closeAllConnections(); } catch (e) {}
    // v12.44.859 (Fase 4, suite autosuficiente): tras cerrar, borrar el ARCHIVO de la BD del evento
    // (y sus -wal/-shm) — antes quedaba huérfano en <DATA_PATH>/events ensuciando otras pruebas.
    const evFile = path.join(process.env.DATA_PATH ? path.resolve(process.env.DATA_PATH, 'events') : path.resolve(__dirname, '..', 'data', 'events'), evDb.id + '.db');
    for (const f of [evFile, evFile + '-wal', evFile + '-shm']) { try { fs.rmSync(f, { force: true }); } catch (e) {} }
});

describe('A1 — undo/redo del evento se aplica en la base MAESTRA, campo a campo', () => {
    test('1. undo restaura la fila ANTERIOR campo a campo (incl. null y status)', async () => {
        const res = await request(app).post(`/api/events/${evA.id}/changes/${cambioEvA}/undo`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, action: 'undone' });
        expect(fotoEvA()).toEqual(ANTES); // el valor viejo description:null NO se coalesce con el nuevo
    });

    test('2. segundo undo del mismo cambio → 409', async () => {
        const res = await request(app).post(`/api/events/${evA.id}/changes/${cambioEvA}/undo`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(409);
        expect(res.body.error).toBe('El cambio ya fue deshecho');
    });

    test('3. redo restaura la fila SIGUIENTE (los valores nuevos)', async () => {
        const res = await request(app).post(`/api/events/${evA.id}/changes/${cambioEvA}/redo`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, action: 'redone' });
        expect(fotoEvA()).toEqual(DESPUES);
    });

    test('4. redo repetido (sin deshacer antes) → 409', async () => {
        const res = await request(app).post(`/api/events/${evA.id}/changes/${cambioEvA}/redo`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(409);
        expect(res.body.error).toBe('El cambio no ha sido deshecho');
    });

    test('5. cambio inexistente → 404', async () => {
        const res = await request(app).post(`/api/events/${evA.id}/changes/${uuidv4()}/undo`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(404);
        const redo = await request(app).post(`/api/events/${evA.id}/changes/${uuidv4()}/redo`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(redo.status).toBe(404);
    });

    test('6. cambio de OTRO evento bajo este :eventId → 404', async () => {
        // El productor es dueño de evDb (pasa el access check) pero cambioAjeno pertenece a evB
        const res = await request(app).post(`/api/events/${evDb.id}/changes/${cambioAjeno}/undo`)
            .set('Authorization', 'Bearer ' + prodToken);
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('Cambio no encontrado para este evento');
    });

    test('7. productor sin acceso al evento del cambio → 403', async () => {
        const res = await request(app).post(`/api/events/${evB.id}/changes/${cambioAjeno}/undo`)
            .set('Authorization', 'Bearer ' + prodToken);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('No tienes acceso a este evento');
    });

    test('8. la propia entrada undo/redo queda en la bitácora con usuario, y GET la lista', async () => {
        registroUndo = db.prepare("SELECT * FROM change_log WHERE event_id = ? AND action = 'undo'").get(evA.id);
        expect(registroUndo).toBeTruthy();
        expect(registroUndo.user_id).toBe(qaAdmin.id);
        const registroRedo = db.prepare("SELECT * FROM change_log WHERE event_id = ? AND action = 'redo'").get(evA.id);
        expect(registroRedo).toBeTruthy();
        const res = await request(app).get(`/api/events/${evA.id}/changes`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        const acciones = res.body.map(c => c.action);
        expect(acciones).toContain('undo');
        expect(acciones).toContain('redo');
        const undoEnLista = res.body.find(c => c.action === 'undo');
        expect(undoEnLista.user_name).toBe('QA Undo Admin');
    });

    test('9. una entrada tipo undo/redo no se puede deshacer a su vez → 400', async () => {
        const res = await request(app).post(`/api/events/${evA.id}/changes/${registroUndo.id}/undo`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('Este tipo de cambio no se puede deshacer');
    });
});

describe('A1 — invitados se restauran en SU base de evento (no en la maestra)', () => {
    test('10. undo de status_changed restaura el estado ANTERIOR en la BD del evento', async () => {
        expect(db.prepare('SELECT id FROM guests WHERE id = ?').get(gDb.id)).toBeUndefined(); // no está en la maestra
        const res = await request(app).post(`/api/events/${evDb.id}/changes/${cambioGuest}/undo`)
            .set('Authorization', 'Bearer ' + prodToken);
        expect(res.status).toBe(200);
        const fila = getEventDb(evDb.id).prepare('SELECT status FROM guests WHERE id = ?').get(gDb.id);
        expect(fila.status).toBe('lead');
    });

    test('11. redo devuelve el estado NUEVO en la BD del evento', async () => {
        const res = await request(app).post(`/api/events/${evDb.id}/changes/${cambioGuest}/redo`)
            .set('Authorization', 'Bearer ' + prodToken);
        expect(res.status).toBe(200);
        const fila = getEventDb(evDb.id).prepare('SELECT status FROM guests WHERE id = ?').get(gDb.id);
        expect(fila.status).toBe('confirmed');
    });
});

describe('A1 — un deshacer nunca cambia al dueño, el grupo, la base propia ni la clave del kiosco', () => {
    // v12.44.856 (integración): la foto del evento puede traer cualquier columna; las que deciden la
    // propiedad y el acceso se saltan aunque vengan, para que restaurar un nombre no "regale" el evento.
    let cambioProtegido = null;
    const filaProtegida = () => db.prepare('SELECT user_id, group_id, has_own_db, kiosk_token, name FROM events WHERE id = ?').get(evB.id);

    test('12. la foto trae user_id de otro, kiosk_token nuevo y has_own_db=1 → solo se restaura el nombre', async () => {
        const antes = filaProtegida();
        const foto = { name: evB.name, user_id: qaProd.id, group_id: 'grupo-ajeno', has_own_db: 1, kiosk_token: 'clave-falsa', created_at: '2000-01-01' };
        db.prepare('UPDATE events SET name = ? WHERE id = ?').run(evB.name + ' renombrado', evB.id);
        cambioProtegido = logChange(evB.id, 'event', evB.id, 'updated', null, JSON.stringify(foto), JSON.stringify({ name: evB.name + ' renombrado' }), qaAdmin.id);
        const res = await request(app).post(`/api/events/${evB.id}/changes/${cambioProtegido}/undo`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        const despues = filaProtegida();
        expect(despues.name).toBe(evB.name);                 // lo editable sí se restaura
        expect(despues.user_id).toBe(antes.user_id);         // el dueño NO
        expect(despues.group_id).toBe(antes.group_id);
        expect(despues.has_own_db).toBe(antes.has_own_db);
        expect(despues.kiosk_token).toBe(antes.kiosk_token);
    });
});

describe('A1 — después de deshacer, la API entrega el valor deshecho (el detalle del evento sale de caché)', () => {
    // v12.44.856 (integración): la validación en vivo por API vio "deshacer → 200" y, en la petición
    // siguiente, el nombre ANTIGUO de vuelta: GET /events/:id se sirve de caché y ni undo ni redo la
    // limpiaban. Los tests de arriba miraban la base de datos directamente, así que no lo detectaban.
    let ev = null;
    const nombreOriginal = 'QA undo por API ' + tag;

    beforeAll(function() {
        db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?)")
            .run(ev = uuidv4(), qaAdmin.id, nombreOriginal, new Date().toISOString());
    });
    afterAll(function() {
        const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
        clean("DELETE FROM change_log WHERE event_id = ?", ev);
        clean("DELETE FROM events WHERE id = ?", ev);
    });

    test('13. renombrar → leer → deshacer → leer devuelve el nombre anterior (y rehacer, el nuevo)', async () => {
        // Se montan los DOS routers como en el servidor real: eventos en /api/events (el detalle del
        // evento sale de caché) y cambios en /api (sus rutas ya traen /events/…)
        const appApi = express();
        appApi.use(express.json());
        const eventsRoutes = require('../src/routes/events.routes');
        appApi.use('/api/events', eventsRoutes);
        appApi.use('/api', changesRoutes);
        const auth = { Authorization: 'Bearer ' + adminToken };

        // La caché solo guarda si se ha inicializado (en el servidor lo hace server.js; en jest no).
        // Sin este arranque la prueba pasaba siempre, incluso con el fallo presente.
        const cache = require('../src/utils/cache');
        const NodeCache = require('node-cache');
        const cachetest = new NodeCache({ stdTTL: 300 });
        await cache.init(cachetest, { redis: false });
        try {
            const put = await request(appApi).put('/api/events/' + ev).set(auth).send({ name: nombreOriginal + ' EDITADO' });
            if (put.status !== 200) throw new Error('renombrar respondió ' + put.status + ' ' + JSON.stringify(put.body));
            const leido1 = await request(appApi).get('/api/events/' + ev).set(auth);
            if (leido1.body.name !== nombreOriginal + ' EDITADO') throw new Error('la caché no guardó el nombre nuevo: ' + JSON.stringify(leido1.body).slice(0, 120));

            const cambio = db.prepare("SELECT id FROM change_log WHERE event_id = ? AND entity_type = 'event' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(ev);
            const undo = await request(appApi).post('/api/events/' + ev + '/changes/' + cambio.id + '/undo').set(auth);
            if (undo.status !== 200) throw new Error('deshacer respondió ' + undo.status + ' ' + JSON.stringify(undo.body));
            const trasUndo = await request(appApi).get('/api/events/' + ev).set(auth);
            expect(trasUndo.body.name).toBe(nombreOriginal); // antes: seguía "… EDITADO" por la caché

            const redo = await request(appApi).post('/api/events/' + ev + '/changes/' + cambio.id + '/redo').set(auth);
            if (redo.status !== 200) throw new Error('rehacer respondió ' + redo.status + ' ' + JSON.stringify(redo.body));
            expect((await request(appApi).get('/api/events/' + ev).set(auth)).body.name).toBe(nombreOriginal + ' EDITADO');
        } finally {
            // v12.44.859 (auditoría 2026-12-28): cerrar la instancia ANTES de soltarla — el temporizador
            // interno de NodeCache (600 s) mantenía el proceso de Jest vivo («Jest did not exit»).
            try { cachetest.close(); } catch (e) {}
            await cache.init(null, { redis: false }); // se apaga la caché para el resto de la suite
        }
    });
});
