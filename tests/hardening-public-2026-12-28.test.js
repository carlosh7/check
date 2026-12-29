/**
 * Tests de hardening de rutas públicas — auditoría 2026-12-28 (v12.44.854)
 * Fija los arreglos: C1 (evasión de pago en el registro público), A11 (validación de entrada,
 * email normalizado y estado del evento), A12 (rutas públicas que solo miraban la maestra),
 * A13 (baja por correo con confirmación) y A7 (IP real en el consentimiento, no la
 * X-Forwarded-For falseable que envía el cliente).
 *
 * Corre con base de datos PRIVADA: el runner define DATA_PATH (y NODE_ENV=test) antes de
 * arrancar; si no lo hizo, se crea un directorio temporal ANTES de require('../database')
 * (mismo patrón que tests/launch-hardening.test.js).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const fs = require('fs');
const os = require('os');
const path = require('path');
const createdTmpData = !process.env.DATA_PATH;
process.env.DATA_PATH = process.env.DATA_PATH || fs.mkdtempSync(path.join(os.tmpdir(), 'check-hardening-public-'));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-hardening-public-0123456789';

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db, getEventConnection } = require('../database');
const dm = require('../src/utils/database-manager');
const publicRoutes = require('../src/routes/public.routes');

const app = express();
app.use(express.json());
app.use('/api', publicRoutes);

const tag = Date.now();
const freeEvent = { id: uuidv4(), name: `QA-HARD gratis ${tag}` };
const paidEvent = { id: uuidv4(), name: `QA-HARD pago ${tag}` };
const catEvent = { id: uuidv4(), name: `QA-HARD categorias ${tag}` };
const closedEvent = { id: uuidv4(), name: `QA-HARD cerrado ${tag}` };
const ownDbEvent = { id: uuidv4(), name: `QA-HARD bdpropia ${tag}` };
const paidCatId = uuidv4();
const ghostCatId = uuidv4(); // categoría que NO se inserta: "inexistente"

const gFree = { id: uuidv4(), email: `qa-harden-gratis-${tag}@test.local` };
const gConsent = { id: uuidv4(), email: `qa-harden-consent-${tag}@test.local` };
const gOwnDb = { id: uuidv4(), email: `qa-harden-owndb-${tag}@test.local`, qr: 'qr-owndb-' + tag };
const gUnsub = { id: uuidv4(), email: `qa-harden-baja-${tag}@test.local`, unsubToken: 'unsub-' + tag + '-Abc_-X1' };
// ids REALES con los que la ruta insertó los invitados (los devuelve la respuesta)
const createdGuestIds = [];

const insertGuest = (conn, g, eventId) => conn.prepare(
    'INSERT INTO guests (id, event_id, name, email, qr_token, unsubscribe_token, unsubscribed, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)'
).run(g.id, eventId, 'QA ' + g.email, g.email, g.qr || ('qr-' + g.id), g.unsubToken || null, new Date().toISOString());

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
    const insEvent = db.prepare("INSERT INTO events (id, user_id, name, date, status, reg_require_agreement, has_own_db, created_at) VALUES (?, NULL, ?, '2026-12-31', 'ACTIVE', 0, ?, ?)");
    insEvent.run(freeEvent.id, freeEvent.name, 0, now);
    insEvent.run(catEvent.id, catEvent.name, 0, now);
    insEvent.run(ownDbEvent.id, ownDbEvent.name, 1, now);
    db.prepare("INSERT INTO events (id, user_id, name, date, status, reg_require_agreement, payment_required, created_at) VALUES (?, NULL, ?, '2026-12-31', 'ACTIVE', 0, 1, ?)").run(paidEvent.id, paidEvent.name, now);
    db.prepare("INSERT INTO events (id, user_id, name, date, status, reg_require_agreement, created_at) VALUES (?, NULL, ?, '2026-12-31', 'INACTIVE', 0, ?)").run(closedEvent.id, closedEvent.name, now);
    db.prepare("INSERT INTO guest_categories (id, event_id, name, price) VALUES (?, ?, 'VIP de pago', 50)").run(paidCatId, catEvent.id);
    dm.createEventDatabase(ownDbEvent.id);
    // invitado que SOLO existe en la BD de su evento (altas manuales/importaciones/Stripe)
    insertGuest(getEventConnection(ownDbEvent.id), gOwnDb, ownDbEvent.id);
    // invitado en la maestra con token de baja (para A13)
    insertGuest(db, gUnsub, freeEvent.id);
});

afterAll(function () {
    const clean = (conn, sql, ...p) => { try { conn.prepare(sql).run(...p); } catch (e) {} };
    clean(db, "DELETE FROM consent_logs WHERE guest_id IN (?, ?)", createdGuestIds[0] || gFree.id, createdGuestIds[1] || gConsent.id);
    clean(db, "DELETE FROM guests WHERE email IN (?, ?)", gFree.email, gConsent.email);
    clean(db, "DELETE FROM guests WHERE id = ?", gUnsub.id);
    clean(db, "DELETE FROM guests WHERE event_id = ?", ownDbEvent.id);
    clean(db, "DELETE FROM guest_categories WHERE id = ?", paidCatId);
    clean(db, "DELETE FROM events WHERE id IN (?, ?, ?, ?, ?)", freeEvent.id, paidEvent.id, catEvent.id, closedEvent.id, ownDbEvent.id);
    dm.closeAllConnections();
    for (const suffix of ['.db', '.db-wal', '.db-shm']) {
        try { fs.unlinkSync(path.join(process.env.DATA_PATH, 'events', ownDbEvent.id + suffix)); } catch (e) {}
    }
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

describe('C1 — evasión de pago en POST /public-register', () => {
    test('evento con payment_required=1 → 400 payment_required:true y NO crea invitado', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: paidEvent.id, name: 'QA Pago', email: `qa-harden-pago-${tag}@test.local`, ...cap });
        expect(res.status).toBe(400);
        expect(res.body.payment_required).toBe(true);
        expect(res.body.success).toBe(false);
        const inMaster = db.prepare('SELECT id FROM guests WHERE event_id = ?').get(paidEvent.id);
        expect(inMaster).toBeUndefined();
    });

    test('categoría con price > 0 → mismo bloqueo de pago', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: catEvent.id, name: 'QA Cat Pago', email: `qa-harden-catpago-${tag}@test.local`, category_id: paidCatId, ...cap });
        expect(res.status).toBe(400);
        expect(res.body.payment_required).toBe(true);
    });

    test('categoría inexistente → 400', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: catEvent.id, name: 'QA Cat Fantasma', email: `qa-harden-catghost-${tag}@test.local`, category_id: ghostCatId, ...cap });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/categoría/i);
    });
});

describe('A11 — validación de entrada y estado del evento', () => {
    test('evento gratis → 200 success:true y email normalizado a minúsculas', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: freeEvent.id, name: 'QA Gratis', email: gFree.email.toUpperCase(), age: 35, ...cap });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        createdGuestIds.push(res.body.guestId);
        const row = db.prepare('SELECT id, email FROM guests WHERE id = ?').get(res.body.guestId || gFree.id);
        expect(row).toBeTruthy();
        expect(row.email).toBe(gFree.email.toLowerCase());
    });

    test('email duplicado con OTRAS mayúsculas → "Ya estás registrado en este evento"', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: freeEvent.id, name: 'QA Duplicado', email: gFree.email.replace('test.local', 'Test.Local'), ...cap });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('Ya estás registrado en este evento');
    });

    test('email con formato inválido → 400 por el esquema Zod', async () => {
        const res = await register({ event_id: freeEvent.id, name: 'QA Mal Email', email: 'no-es-un-correo' });
        expect(res.status).toBe(400);
        expect(res.body.errors.join(' ')).toMatch(/email/i);
    });

    test('evento con status INACTIVE → 400 "El registro para este evento no está abierto"', async () => {
        const cap = await solveCaptcha();
        const res = await register({ event_id: closedEvent.id, name: 'QA Cerrado', email: `qa-harden-cerrado-${tag}@test.local`, ...cap });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('El registro para este evento no está abierto');
    });
});

describe('A12 — rutas públicas que buscaban solo en la maestra', () => {
    test('GET /guests/qr/:id/token encuentra al invitado que vive SOLO en la BD del evento', async () => {
        // confirmación previa: NO está en la maestra
        expect(db.prepare('SELECT id FROM guests WHERE id = ?').get(gOwnDb.id)).toBeUndefined();
        const res = await request(app).get(`/api/guests/qr/${gOwnDb.id}/token`);
        expect(res.status).toBe(200);
        expect(res.body.token).toBe(gOwnDb.qr);
    });

    test('POST /kiosk/checkin hace check-in en la BD del evento (checked_in=1)', async () => {
        const res = await request(app).post('/api/kiosk/checkin').send({ guest_token: gOwnDb.qr });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        const edb = getEventConnection(ownDbEvent.id);
        expect(edb.prepare('SELECT checked_in FROM guests WHERE id = ?').get(gOwnDb.id).checked_in).toBe(1);
    });
});

describe('A13 — baja por correo con confirmación (GET ya no da de baja)', () => {
    test('GET /unsubscribe/:token muestra el formulario y NO marca unsubscribed', async () => {
        const res = await request(app).get(`/api/unsubscribe/${gUnsub.unsubToken}`);
        expect(res.status).toBe(200);
        expect(res.text).toContain(`<form method="POST" action="/api/unsubscribe/${gUnsub.unsubToken}">`);
        expect(res.text).toContain('Confirmar baja');
        const row = db.prepare('SELECT unsubscribed FROM guests WHERE id = ?').get(gUnsub.id);
        expect(row.unsubscribed).toBe(0);
    });

    test('POST /unsubscribe/:token SÍ marca unsubscribed y muestra la página de éxito', async () => {
        const res = await request(app).post(`/api/unsubscribe/${gUnsub.unsubToken}`).send({});
        expect(res.status).toBe(200);
        expect(res.text).toContain('Desuscripción Exitosa');
        expect(db.prepare('SELECT unsubscribed FROM guests WHERE id = ?').get(gUnsub.id).unsubscribed).toBe(1);
    });

    test('token con formato inválido (inyección HTML) → página "Enlace no válido" con 404', async () => {
        const res = await request(app).get('/api/unsubscribe/' + encodeURIComponent('<script>alert(1)</script>'));
        expect(res.status).toBe(404);
        expect(res.text).toContain('Enlace no válido');
    });
});

describe('A7 — la IP del consentimiento es la real de la conexión', () => {
    test('consent_logs ignora la X-Forwarded-For falseada por el cliente', async () => {
        const cap = await solveCaptcha();
        const res = await request(app)
            .post('/api/public-register')
            .set('X-Forwarded-For', '1.2.3.4')
            .set('X-Real-IP', '5.6.7.8')
            .send({ event_id: freeEvent.id, name: 'QA Consent', email: gConsent.email, ...cap });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        createdGuestIds.push(res.body.guestId);
        const consents = db.prepare("SELECT ip_address FROM consent_logs WHERE guest_id = ? AND consent_type = 'data_treatment'").all(res.body.guestId);
        expect(consents.length).toBeGreaterThan(0);
        for (const c of consents) {
            expect(c.ip_address).not.toBe('1.2.3.4');
            expect(c.ip_address).not.toBe('5.6.7.8');
            expect(String(c.ip_address)).toContain('127.0.0.1'); // IP real del socket de supertest
        }
    });
});
