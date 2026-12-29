/**
 * Tests de pre-inscripciones con aprobación por evento — auditoría 2026-12-28 (A3, v12.44.856)
 * Fija el contrato: ajuste events.pre_registration_enabled APAGADO por defecto (el registro
 * público funciona exactamente como siempre); ENCENDIDO → la solicitud queda 'pending' sin
 * invitado ni QR; duplicado → 409; el organizador lista/alta/rechaza/borra; APROBAR crea el
 * invitado con su QR en la base que corresponda al evento; una pre-inscripción de OTRO evento
 * responde 404; sin acceso al evento → 403.
 *
 * Corre con base de datos PRIVADA: el runner define DATA_PATH (y NODE_ENV=test) antes de
 * arrancar; si no lo hizo, se crea un directorio temporal ANTES de require('../database')
 * (mismo patrón que tests/hardening-public-2026-12-28.test.js).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const fs = require('fs');
const os = require('os');
const path = require('path');
const createdTmpData = !process.env.DATA_PATH;
process.env.DATA_PATH = process.env.DATA_PATH || fs.mkdtempSync(path.join(os.tmpdir(), 'check-hardening-prereg-'));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-hardening-prereg-0123456789';
require('dotenv').config();

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db, getEventConnection, deleteEventDatabase } = require('../database');
const dm = require('../src/utils/database-manager');
const { generateToken } = require('../src/security/jwt');
const preregistrationsRoutes = require('../src/routes/preregistrations.routes');
const publicRoutes = require('../src/routes/public.routes');
const eventsRoutes = require('../src/routes/events.routes');

// App del paquete A3: router nuevo + rutas públicas (captcha y public-register).
const app = express();
app.use(express.json());
app.use('/api/events', preregistrationsRoutes);
app.use('/api', publicRoutes);

// App aparte para el contrato punto 1 (el ajuste se expone en GET /api/events/:id): aquí sí
// va el router oficial de eventos. Se usa SOLO para el detalle del evento, nunca para las
// rutas de pre-registraciones (la GET /:id/pre-registrations vieja de events.routes, que
// retira F1-events en paralelo, matchearía primero y taparía el router nuevo).
const appEvents = express();
appEvents.use(express.json());
appEvents.use('/api/events', eventsRoutes);

const tag = Date.now();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Usuarios propios del test (en una BD fresca no hay admin sembrado, así que no dependemos de él)
const qaAdmin = { id: uuidv4(), username: `qa-prereg-admin-${tag}@test.local` };
const prodDueno = { id: uuidv4(), username: `qa-prereg-dueno-${tag}@test.local` };
const qaOrganizer = { id: uuidv4(), username: `qa-prereg-org-${tag}@test.local` };
const prodAjeno = { id: uuidv4(), username: `qa-prereg-ajeno-${tag}@test.local` };
const qaLogistico = { id: uuidv4(), username: `qa-prereg-log-${tag}@test.local` };
const tokens = {};

// Eventos: eOff apagado (default), eOn encendido, eOwn encendido CON BD propia, eOtro encendido
// (para el 404 de pre-inscripción de otro evento), eClosedOn encendido pero INACTIVO.
const eOff = { id: uuidv4(), name: `QA-PREREG apagado ${tag}` };
const eOn = { id: uuidv4(), name: `QA-PREREG encendido ${tag}` };
const eOwn = { id: uuidv4(), name: `QA-PREREG bdpropia ${tag}` };
const eOtro = { id: uuidv4(), name: `QA-PREREG otro ${tag}` };
const eClosedOn = { id: uuidv4(), name: `QA-PREREG cerrado ${tag}` };
const catFreeId = uuidv4();
const eventIds = [eOff.id, eOn.id, eOwn.id, eOtro.id, eClosedOn.id];

const emails = {
    off: `qa-prereg-off-${tag}@test.local`,
    on: `qa-prereg-on-${tag}@test.local`,
    onDup: `qa-prereg-dup-${tag}@test.local`,
    rej: `qa-prereg-rej-${tag}@test.local`,
    del: `qa-prereg-del-${tag}@test.local`,
    otro: `qa-prereg-otro-${tag}@test.local`,
    own: `qa-prereg-own-${tag}@test.local`,
    manual: `qa-prereg-manual-${tag}@test.local`
};
// ids de pre-inscripciones que van quedando a lo largo de la secuencia
const pre = {};

beforeAll(function () {
    const now = new Date().toISOString();
    // Tabla de consentimientos (en producción la crea compliance.routes.js al cargar)
    db.exec(`CREATE TABLE IF NOT EXISTS consent_logs (
        id TEXT PRIMARY KEY,
        guest_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        consent_type TEXT NOT NULL,
        consent_given INTEGER NOT NULL DEFAULT 0,
        consent_text TEXT,
        ip_address TEXT,
        user_agent TEXT,
        created_at TEXT DEFAULT (datetime('now'))
    )`);
    // Usuarios (contraseñas solo para cumplir la columna; el test entra por JWT directo)
    const insUser = db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, ?, ?, 'APPROVED', ?)");
    insUser.run(qaAdmin.id, qaAdmin.username, bcrypt.hashSync('QaPrereg-Admin-' + tag + '!x', 10), 'ADMIN', 'QA Prereg Admin', now);
    insUser.run(prodDueno.id, prodDueno.username, bcrypt.hashSync('QaPrereg-ProD-' + tag + '!x', 10), 'PRODUCTOR', 'QA Prereg Dueno', now);
    insUser.run(qaOrganizer.id, qaOrganizer.username, bcrypt.hashSync('QaPrereg-Org-' + tag + '!x', 10), 'ORGANIZER', 'QA Prereg Organizer', now);
    insUser.run(prodAjeno.id, prodAjeno.username, bcrypt.hashSync('QaPrereg-ProA-' + tag + '!x', 10), 'PRODUCTOR', 'QA Prereg Ajeno', now);
    insUser.run(qaLogistico.id, qaLogistico.username, bcrypt.hashSync('QaPrereg-Log-' + tag + '!x', 10), 'LOGISTICO', 'QA Prereg Logistico', now);
    tokens.admin = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
    tokens.dueno = generateToken({ userId: prodDueno.id, username: prodDueno.username, role: 'PRODUCTOR' });
    tokens.organizer = generateToken({ userId: qaOrganizer.id, username: qaOrganizer.username, role: 'ORGANIZER' });
    tokens.ajeno = generateToken({ userId: prodAjeno.id, username: prodAjeno.username, role: 'PRODUCTOR' });
    tokens.logistico = generateToken({ userId: qaLogistico.id, username: qaLogistico.username, role: 'LOGISTICO' });

    // Eventos (dueño: prodDueno). pre_registration_enabled según cada caso; apagado = 0.
    const insEvent = db.prepare(`INSERT INTO events (id, user_id, name, date, status, reg_require_agreement, has_own_db, pre_registration_enabled, created_at)
                                 VALUES (?, ?, ?, '2026-12-31', ?, 0, ?, ?, ?)`);
    insEvent.run(eOff.id, prodDueno.id, eOff.name, 'ACTIVE', 0, 0, now);
    insEvent.run(eOn.id, prodDueno.id, eOn.name, 'ACTIVE', 0, 1, now);
    insEvent.run(eOwn.id, prodDueno.id, eOwn.name, 'ACTIVE', 1, 1, now);
    insEvent.run(eOtro.id, prodDueno.id, eOtro.name, 'ACTIVE', 0, 1, now);
    insEvent.run(eClosedOn.id, prodDueno.id, eClosedOn.name, 'INACTIVE', 0, 1, now);

    // El ORGANIZER está asignado a todos los eventos del test (user_events); el PRODUCTOR ajeno, a ninguno.
    const insUe = db.prepare('INSERT INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)');
    for (const eId of eventIds) insUe.run(uuidv4(), qaOrganizer.id, eId, now);

    // Categoría GRATIS en eOn (las de pago bloquean el registro público, igual que siempre)
    db.prepare('INSERT INTO guest_categories (id, event_id, name, price) VALUES (?, ?, ?, 0)').run(catFreeId, eOn.id, 'General QA');

    // BD propia para eOwn
    dm.createEventDatabase(eOwn.id);
});

afterAll(function () {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    const emailsAll = Object.values(emails);
    clean("DELETE FROM pre_registrations WHERE event_id IN (" + eventIds.map(() => '?').join(',') + ")", ...eventIds);
    clean("DELETE FROM guests WHERE event_id IN (" + eventIds.map(() => '?').join(',') + ")", ...eventIds);
    clean("DELETE FROM consent_logs WHERE event_id IN (" + eventIds.map(() => '?').join(',') + ")", ...eventIds);
    clean("DELETE FROM guest_categories WHERE id = ?", catFreeId);
    clean("DELETE FROM user_events WHERE event_id IN (" + eventIds.map(() => '?').join(',') + ")", ...eventIds);
    clean("DELETE FROM events WHERE id IN (" + eventIds.map(() => '?').join(',') + ")", ...eventIds);
    clean("DELETE FROM users WHERE id IN (?, ?, ?, ?, ?)", qaAdmin.id, prodDueno.id, qaOrganizer.id, prodAjeno.id, qaLogistico.id);
    clean("DELETE FROM audit_logs WHERE action LIKE 'pre_registration_%'");
    try { deleteEventDatabase(eOwn.id); } catch (e) {}
    try { fs.rmSync(path.join(process.env.DATA_PATH || '.', 'events', eOwn.id + '.db'), { force: true }); } catch (e) {}
    dm.closeAllConnections();
    if (createdTmpData) { try { fs.rmSync(process.env.DATA_PATH, { recursive: true, force: true }); } catch (e) {} }
    try { db.close(); } catch (e) { /* noop */ }
});

// GET /api/captcha → {question, token}; la pregunta es aritmética con signos + y ×
function solveCaptcha() {
    return request(app).get('/api/captcha').then(function (res) {
        if (!res.body || !res.body.question) throw new Error('captcha no disponible: ' + JSON.stringify(res.body));
        const expr = String(res.body.question).replace(/×/g, '*');
        const answer = Function('"use strict"; return (' + expr + ');')();
        return { captcha_token: res.body.token, captcha_answer: String(answer) };
    });
}
const register = (body) => request(app).post('/api/public-register').send(body);
const lista = (eId, token, qs) => request(app).get('/api/events/' + eId + '/pre-registrations' + (qs || '')).set('Authorization', 'Bearer ' + (token || tokens.organizer));

describe('A3 — registro público con el ajuste APAGADO (default): exactamente como hoy', () => {
    test('1. evento apagado → 200 con guestId y qrToken, invitado creado y CERO pre-inscripciones', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: eOff.id, name: 'QA Apagado', email: emails.off, phone: '3000000001', ...cap });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.guestId).toMatch(UUID_RE);
        expect(res.body.qrToken).toMatch(UUID_RE);
        expect(res.body.pending).toBeUndefined();
        const guest = db.prepare('SELECT id, is_new_registration FROM guests WHERE id = ?').get(res.body.guestId);
        expect(guest).toBeTruthy();
        const preCount = db.prepare('SELECT COUNT(*) as c FROM pre_registrations WHERE event_id = ?').get(eOff.id).c;
        expect(preCount).toBe(0);
    });
});

describe('A3 — registro público con el ajuste ENCENDIDO: pendiente de aprobación', () => {
    test('2. → 201 pending:true, mensaje al usuario, CERO invitados y UNA pre-inscripción pending', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: eOn.id, name: 'QA Encendido', email: emails.on, phone: '3000000002', organization: 'QA Org', position: 'QA Cargo', gender: 'M', dietary_notes: 'Sin gluten', category_id: catFreeId, ...cap });
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.pending).toBe(true);
        expect(res.body.message).toBe('Recibimos tu registro. El organizador debe aprobarlo.');
        expect(res.body.guestId).toBeUndefined();
        expect(res.body.qrToken).toBeUndefined();
        // Cero invitados creados por el registro pendiente (solo el que insertó el test 5 vendrá después)
        const guests = db.prepare('SELECT COUNT(*) as c FROM guests WHERE event_id = ?').get(eOn.id).c;
        expect(guests).toBe(0);
        // Una pre-inscripción con los datos del formulario
        const row = db.prepare("SELECT * FROM pre_registrations WHERE event_id = ? AND email = ?").get(eOn.id, emails.on);
        expect(row).toBeTruthy();
        expect(row.status).toBe('pending');
        expect(row.name).toBe('QA Encendido');
        expect(row.category_id).toBe(catFreeId);
        expect(row.reviewed_at).toBeNull();
        expect(row.reviewed_by).toBeNull();
        pre.on = row.id;
    });

    test('3. el mismo email otra vez → 409 "Ya tenemos un registro con ese correo"', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: eOn.id, name: 'QA Duplicado', email: emails.on, ...cap });
        expect(res.status).toBe(409);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toBe('Ya tenemos un registro con ese correo');
    });

    test('4. el mismo email con OTRAS mayúsculas → 409 también', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: eOn.id, name: 'QA Duplicado 2', email: emails.on.toUpperCase().replace('@TEST.LOCAL', '@Test.Local'), ...cap });
        expect(res.status).toBe(409);
        expect(res.body.error).toBe('Ya tenemos un registro con ese correo');
    });

    test('5. quien YA es invitado del evento → sigue el 400 de siempre aunque el ajuste esté encendido', async () => {
        // invitado directo (alta manual del panel), luego intenta pre-inscribirse
        const gid = uuidv4();
        db.prepare("INSERT INTO guests (id, event_id, name, email, created_at) VALUES (?, ?, ?, ?, ?)").run(gid, eOn.id, 'QA Ya Invitado', emails.onDup, new Date().toISOString());
        const cap = await solveCaptcha();
        const res = await register({ event_id: eOn.id, name: 'QA Ya Invitado', email: emails.onDup, ...cap });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('Ya estás registrado en este evento');
    });

    test('6. evento cerrado (INACTIVE) sigue bloqueando aunque el ajuste esté encendido', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: eClosedOn.id, name: 'QA Cerrado', email: emails.onDup, ...cap });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('El registro para este evento no está abierto');
    });

    test('7. captcha inválido sigue bloqueando aunque el ajuste esté encendido', async () => {
        const res = await register({ event_id: eOn.id, name: 'QA Bot', email: emails.onDup, captcha_token: 'x', captcha_answer: '99999' });
        expect(res.status).toBe(400);
        expect(res.body.captcha_failed).toBe(true);
    });
});

describe('A3 — listado con el contrato del panel', () => {
    test('8. GET lista con todas las columnas del contrato; ?status filtra; estado inválido → 400', async () => {
        const res = await lista(eOn.id);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.count).toBe(1);
        const item = res.body.items[0];
        expect(item.id).toBe(pre.on);
        for (const col of ['id', 'name', 'email', 'phone', 'organization', 'position', 'gender', 'dietary_notes', 'category_id', 'status', 'created_at', 'reviewed_at', 'reviewed_by']) {
            expect(item).toHaveProperty(col);
        }
        expect(item.status).toBe('pending');
        expect(item.email).toBe(emails.on);
        expect(item.dietary_notes).toBe('Sin gluten');
        expect(item.reviewed_at).toBeNull();
        expect(item.reviewed_by).toBeNull();
        const aprobadas = await lista(eOn.id, tokens.organizer, '?status=approved');
        expect(aprobadas.body.count).toBe(0);
        const pendientesMayus = await lista(eOn.id, tokens.organizer, '?status=PENDING');
        expect(pendientesMayus.status).toBe(200);
        expect(pendientesMayus.body.count).toBe(1);
        const bogas = await lista(eOn.id, tokens.organizer, '?status=bogus');
        expect(bogas.status).toBe(400);
    });
});

describe('A3 — aprobar crea el invitado con su QR', () => {
    test('9. approve → guest { id, name, email, qr_token }, invitado real y fila approved', async () => {
        const res = await request(app).post('/api/events/' + eOn.id + '/pre-registrations/' + pre.on + '/approve')
            .set('Authorization', 'Bearer ' + tokens.organizer).send({});
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.guest.id).toMatch(UUID_RE);
        expect(res.body.guest.name).toBe('QA Encendido');
        expect(res.body.guest.email).toBe(emails.on);
        expect(res.body.guest.qr_token).toMatch(UUID_RE);
        // El invitado quedó creado "misma forma que el registro público"
        const guest = db.prepare('SELECT * FROM guests WHERE id = ?').get(res.body.guest.id);
        expect(guest).toBeTruthy();
        expect(guest.event_id).toBe(eOn.id);
        expect(guest.qr_token).toBe(res.body.guest.qr_token);
        expect(guest.is_new_registration).toBe(1);
        expect(guest.checked_in).toBe(0);
        expect(guest.category_id).toBe(catFreeId);
        // La fila quedó aprobada, con quién y cuándo
        const row = db.prepare('SELECT * FROM pre_registrations WHERE id = ?').get(pre.on);
        expect(row.status).toBe('approved');
        expect(row.reviewed_by).toBe(qaOrganizer.id);
        expect(row.reviewed_at).toBeTruthy();
    });

    test('10. aprobar dos veces → 409', async () => {
        const res = await request(app).post('/api/events/' + eOn.id + '/pre-registrations/' + pre.on + '/approve')
            .set('Authorization', 'Bearer ' + tokens.organizer).send({});
        expect(res.status).toBe(409);
        expect(res.body.success).toBe(false);
    });

    test('11. la aprobación dejó evidencia de consentimiento (Ley 1581)', async () => {
        const consents = db.prepare("SELECT consent_type FROM consent_logs WHERE event_id = ? AND consent_type = 'data_treatment'").all(eOn.id);
        expect(consents.length).toBeGreaterThan(0);
    });
});

describe('A3 — rechazar y eliminar', () => {
    test('12. reject → status rejected con revisor; rechazar otra vez → 409', async () => {
        const cap = await solveCaptcha();
        const reg = await register({ event_id: eOn.id, name: 'QA Rechazo', email: emails.rej, ...cap });
        expect(reg.status).toBe(201);
        pre.rej = db.prepare('SELECT id FROM pre_registrations WHERE event_id = ? AND email = ?').get(eOn.id, emails.rej).id;
        const res = await request(app).post('/api/events/' + eOn.id + '/pre-registrations/' + pre.rej + '/reject')
            .set('Authorization', 'Bearer ' + tokens.organizer).send({});
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        const row = db.prepare('SELECT * FROM pre_registrations WHERE id = ?').get(pre.rej);
        expect(row.status).toBe('rejected');
        expect(row.reviewed_by).toBe(qaOrganizer.id);
        expect(row.reviewed_at).toBeTruthy();
        const deNuevo = await request(app).post('/api/events/' + eOn.id + '/pre-registrations/' + pre.rej + '/reject')
            .set('Authorization', 'Bearer ' + tokens.organizer).send({});
        expect(deNuevo.status).toBe(409);
    });

    test('13. DELETE de una pending → 200 y la fila desaparece', async () => {
        const cap = await solveCaptcha();
        const reg = await register({ event_id: eOn.id, name: 'QA Borrar', email: emails.del, ...cap });
        expect(reg.status).toBe(201);
        pre.del = db.prepare('SELECT id FROM pre_registrations WHERE event_id = ? AND email = ?').get(eOn.id, emails.del).id;
        const res = await request(app).delete('/api/events/' + eOn.id + '/pre-registrations/' + pre.del)
            .set('Authorization', 'Bearer ' + tokens.organizer);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(db.prepare('SELECT id FROM pre_registrations WHERE id = ?').get(pre.del)).toBeUndefined();
    });

    test('14. DELETE de una rejected → 200 (la rechazada sí se puede depurar)', async () => {
        const res = await request(app).delete('/api/events/' + eOn.id + '/pre-registrations/' + pre.rej)
            .set('Authorization', 'Bearer ' + tokens.organizer);
        expect(res.status).toBe(200);
        expect(db.prepare('SELECT id FROM pre_registrations WHERE id = ?').get(pre.rej)).toBeUndefined();
    });

    test('15. DELETE de una approved → 409 (ya produjo un invitado)', async () => {
        const res = await request(app).delete('/api/events/' + eOn.id + '/pre-registrations/' + pre.on)
            .set('Authorization', 'Bearer ' + tokens.organizer);
        expect(res.status).toBe(409);
        expect(db.prepare('SELECT id FROM pre_registrations WHERE id = ?').get(pre.on)).toBeTruthy();
    });
});

describe('A3 — alta manual por el organizador', () => {
    test('16. POST manual con el mismo cuerpo del formulario → 201 y fila pending (sin captcha: endpoint autenticado)', async () => {
        const res = await request(app).post('/api/events/' + eOn.id + '/pre-registrations')
            .set('Authorization', 'Bearer ' + tokens.organizer)
            .send({ name: 'QA Manual', email: emails.manual, phone: '3000000003', organization: 'QA Org 2' });
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(res.body.id).toMatch(UUID_RE);
        expect(res.body.item.status).toBe('pending');
        expect(res.body.item.email).toBe(emails.manual);
    });

    test('17. manual repetida con el mismo email → 409', async () => {
        const res = await request(app).post('/api/events/' + eOn.id + '/pre-registrations')
            .set('Authorization', 'Bearer ' + tokens.organizer)
            .send({ name: 'QA Manual 2', email: emails.manual });
        expect(res.status).toBe(409);
        expect(res.body.error).toBe('Ya tenemos un registro con ese correo');
    });

    test('18. manual con el email de un invitado existente → 409', async () => {
        const res = await request(app).post('/api/events/' + eOn.id + '/pre-registrations')
            .set('Authorization', 'Bearer ' + tokens.organizer)
            .send({ name: 'QA Manual 3', email: emails.on });
        expect(res.status).toBe(409);
        expect(res.body.error).toBe('Ya existe un invitado con ese correo en este evento');
    });

    test('19. manual con email inválido → 400 por el esquema', async () => {
        const res = await request(app).post('/api/events/' + eOn.id + '/pre-registrations')
            .set('Authorization', 'Bearer ' + tokens.organizer)
            .send({ name: 'QA Manual 4', email: 'no-es-un-correo' });
        expect(res.status).toBe(400);
    });
});

describe('A3 — permisos', () => {
    test('20. sin token (o token inválido) → 401', async () => {
        const sinNada = await request(app).get('/api/events/' + eOn.id + '/pre-registrations');
        expect(sinNada.status).toBe(401);
        const basura = await request(app).get('/api/events/' + eOn.id + '/pre-registrations').set('Authorization', 'Bearer token-que-no-existe');
        expect(basura.status).toBe(401);
    });

    test('21. PRODUCTOR ajeno al evento → 403 en listar, aprobar, rechazar y borrar', async () => {
        const A = { Authorization: 'Bearer ' + tokens.ajeno };
        expect((await lista(eOn.id, tokens.ajeno)).status).toBe(403);
        expect((await request(app).post('/api/events/' + eOn.id + '/pre-registrations/' + pre.on + '/approve').set(A).send({})).status).toBe(403);
        expect((await request(app).post('/api/events/' + eOn.id + '/pre-registrations/' + pre.on + '/reject').set(A).send({})).status).toBe(403);
        expect((await request(app).delete('/api/events/' + eOn.id + '/pre-registrations/' + pre.on).set(A)).status).toBe(403);
    });

    test('22. rol fuera del trío (LOGISTICO) → 403 aunque tenga el evento asignado', async () => {
        const res = await lista(eOn.id, tokens.logistico);
        expect(res.status).toBe(403);
    });

    test('23. pre-inscripción de OTRO evento → 404 (no revela que existe), en approve/reject/delete y no aparece en el listado', async () => {
        const cap = await solveCaptcha();
        const reg = await register({ event_id: eOtro.id, name: 'QA Otro Evento', email: emails.otro, ...cap });
        expect(reg.status).toBe(201);
        const filaOtro = db.prepare('SELECT id FROM pre_registrations WHERE event_id = ? AND email = ?').get(eOtro.id, emails.otro);
        expect(filaOtro).toBeTruthy();
        const A = { Authorization: 'Bearer ' + tokens.organizer };
        // eOn SÍ es accesible para el organizer, pero la fila pertenece a eOtro → 404
        expect((await request(app).post('/api/events/' + eOn.id + '/pre-registrations/' + filaOtro.id + '/approve').set(A).send({})).status).toBe(404);
        expect((await request(app).post('/api/events/' + eOn.id + '/pre-registrations/' + filaOtro.id + '/reject').set(A).send({})).status).toBe(404);
        expect((await request(app).delete('/api/events/' + eOn.id + '/pre-registrations/' + filaOtro.id).set(A)).status).toBe(404);
        const listado = await lista(eOn.id);
        expect(listado.body.items.some(i => i.id === filaOtro.id)).toBe(false);
    });

    test('24. ADMIN pasa siempre; PRODUCTOR dueño del evento también', async () => {
        expect((await lista(eOn.id, tokens.admin)).status).toBe(200);
        expect((await lista(eOn.id, tokens.dueno)).status).toBe(200);
    });
});

describe('A3 — evento con base de datos propia', () => {
    test('25. registro pendiente cae en la BD DEL EVENTO (no en la maestra)', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: eOwn.id, name: 'QA BD Propia', email: emails.own, ...cap });
        expect(res.status).toBe(201);
        const conn = getEventConnection(eOwn.id);
        expect(conn).toBeTruthy();
        const enEvento = conn.prepare('SELECT id, status FROM pre_registrations WHERE event_id = ? AND email = ?').get(eOwn.id, emails.own);
        expect(enEvento).toBeTruthy();
        expect(enEvento.status).toBe('pending');
        pre.own = enEvento.id;
        // En la maestra NO está (la tabla de pre-inscripciones es por evento)
        const enMaestra = db.prepare('SELECT id FROM pre_registrations WHERE event_id = ? AND email = ?').get(eOwn.id, emails.own);
        expect(enMaestra).toBeUndefined();
    });

    test('26. aprobar crea el invitado en la BD del evento', async () => {
        const res = await request(app).post('/api/events/' + eOwn.id + '/pre-registrations/' + pre.own + '/approve')
            .set('Authorization', 'Bearer ' + tokens.organizer).send({});
        expect(res.status).toBe(200);
        expect(res.body.guest.qr_token).toMatch(UUID_RE);
        const conn = getEventConnection(eOwn.id);
        const guest = conn.prepare('SELECT id, is_new_registration, checked_in FROM guests WHERE email = ? AND event_id = ?').get(emails.own, eOwn.id);
        expect(guest).toBeTruthy();
        expect(guest.is_new_registration).toBe(1);
        expect(guest.checked_in).toBe(0);
        const row = conn.prepare('SELECT status FROM pre_registrations WHERE id = ?').get(pre.own);
        expect(row.status).toBe('approved');
    });
});

describe('A3 — el ajuste se expone en la API de eventos (contrato punto 1)', () => {
    test('27. GET /api/events/:id devuelve pre_registration_enabled (1 encendido, 0 apagado)', async () => {
        const A = { Authorization: 'Bearer ' + tokens.dueno };
        const on = await request(appEvents).get('/api/events/' + eOn.id).set(A);
        expect(on.status).toBe(200);
        expect(on.body.pre_registration_enabled).toBe(1);
        const off = await request(appEvents).get('/api/events/' + eOff.id).set(A);
        expect(off.status).toBe(200);
        expect(off.body.pre_registration_enabled).toBe(0);
    });
});
