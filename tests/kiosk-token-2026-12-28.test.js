/**
 * Tests de la tarjeta de Kiosco — auditoría 2026-12-28 (v12.44.854, C2b, decisión del dueño)
 * Fija: todo evento nuevo (creado o clonado) nace con token de kiosco; el detalle del evento
 * devuelve siempre la clave vigente (la caché se invalida al renovar/revocar); el kiosco
 * rechaza la clave anterior tras renovar; y quien no es dueño del evento no puede tocarla.
 */
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db, deleteEventDatabase } = require('../database');
const { generateToken } = require('../src/security/jwt');

const eventsRoutes = require('../src/routes/events.routes');
const publicRoutes = require('../src/routes/public.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/events', eventsRoutes);
    app.use('/api', publicRoutes);
    return app;
}
const app = createTestApp();

const tag = Date.now();
// Usuarios propios del test: en una BD fresca de test no hay admin sembrado, así que no dependemos de él.
const qaAdmin = { id: uuidv4(), username: `qa-kiosk-admin-${tag}@test.local` };
const prodDueno = { id: uuidv4(), username: `qa-kiosk-prod-${tag}@test.local` };
const prodAjeno = { id: uuidv4(), username: `qa-kiosk-ajeno-${tag}@test.local` };
const tokens = {};
const eventIds = [];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function nuevoEvento(token) {
    return request(app).post('/api/events')
        .set('Authorization', 'Bearer ' + token)
        .send({ name: `QA kiosco ${tag}`, date: '2026-12-01', location: 'Sala QA', description: 'Evento de prueba del kiosco' });
}

beforeAll(function() {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA Kiosk Admin', 'APPROVED', ?)").run(qaAdmin.id, qaAdmin.username, bcrypt.hashSync('QaKiosk-Admin-' + tag + '!x', 10), now);
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Kiosk Dueno', 'APPROVED', ?)").run(prodDueno.id, prodDueno.username, bcrypt.hashSync('QaKiosk-ProD-' + tag + '!x', 10), now);
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Kiosk Ajeno', 'APPROVED', ?)").run(prodAjeno.id, prodAjeno.username, bcrypt.hashSync('QaKiosk-ProA-' + tag + '!x', 10), now);
    tokens.admin = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
    tokens.dueno = generateToken({ userId: prodDueno.id, username: prodDueno.username, role: 'PRODUCTOR' });
    tokens.ajeno = generateToken({ userId: prodAjeno.id, username: prodAjeno.username, role: 'PRODUCTOR' });
});

afterAll(function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    for (const id of eventIds) {
        try { deleteEventDatabase(id); } catch (e) {}
        try { fs.rmSync(path.join(process.env.DATA_PATH || '.', 'events', id + '.db'), { force: true }); } catch (e) {}
        clean("DELETE FROM user_events WHERE event_id = ?", id);
    }
    clean("DELETE FROM events WHERE id IN (" + eventIds.map(() => '?').join(',') + ")", ...eventIds);
    clean("DELETE FROM users WHERE id IN (?, ?, ?)", prodDueno.id, prodAjeno.id, qaAdmin.id);
});

describe('C2b — todo evento nuevo nace con clave de kiosco', () => {
    test('1. POST /api/events devuelve la clave y el detalle del evento la trae', async () => {
        const res = await nuevoEvento(tokens.dueno);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        eventIds.push(res.body.eventId);
        expect(res.body.kioskToken).toMatch(UUID_RE);
        // v12.44.858 (A25): la pista de enlace es la dirección que sirve de verdad el kiosco (con «eid»)
        expect(res.body.kioskUrlHint).toBe('/html/pages/kiosk.html?eid=' + res.body.eventId + '&kt=' + res.body.kioskToken);
        const det = await request(app).get('/api/events/' + res.body.eventId).set('Authorization', 'Bearer ' + tokens.dueno);
        expect(det.status).toBe(200);
        expect(det.body.kiosk_token).toBe(res.body.kioskToken);
    });

    test('2. el kiosco sin clave → 403; con la clave del enlace → 200', async () => {
        const id = eventIds[0];
        const token = (await request(app).get('/api/events/' + id).set('Authorization', 'Bearer ' + tokens.dueno)).body.kiosk_token;
        const sin = await request(app).get('/api/kiosk/' + id + '/search?q=ana');
        expect(sin.status).toBe(403);
        expect(sin.body.error).toBe('Kiosco no autorizado para este evento');
        const con = await request(app).get('/api/kiosk/' + id + '/search?q=ana&kt=' + token);
        expect(con.status).toBe(200);
    });
});

describe('C2b — renovar y revocar la clave', () => {
    const authDueno = { Authorization: 'Bearer ' };
    test('3. renovar: la clave cambia, el detalle NO sirve la anterior (caché) y el kiosco rechaza la vieja', async () => {
        const id = eventIds[0];
        const H = { Authorization: 'Bearer ' + tokens.dueno };
        const antes = await request(app).get('/api/events/' + id).set(H);   // llena la caché del detalle (300 s)
        const rot = await request(app).post('/api/events/' + id + '/kiosk-token').set(H);
        expect(rot.status).toBe(200);
        expect(rot.body.kioskToken).toMatch(UUID_RE);
        expect(rot.body.kioskToken).not.toBe(antes.body.kiosk_token);
        const despues = await request(app).get('/api/events/' + id).set(H);
        expect(despues.body.kiosk_token).toBe(rot.body.kioskToken);
        const vieja = await request(app).get('/api/kiosk/' + id + '/search?q=ana&kt=' + antes.body.kiosk_token);
        expect(vieja.status).toBe(403);
        const nueva = await request(app).get('/api/kiosk/' + id + '/search?q=ana&kt=' + rot.body.kioskToken);
        expect(nueva.status).toBe(200);
    });

    test('4. revocar: el detalle devuelve kiosk_token null y el kiosco vuelve a abrirse (modo opcional)', async () => {
        const id = eventIds[0];
        const H = { Authorization: 'Bearer ' + tokens.dueno };
        const rev = await request(app).delete('/api/events/' + id + '/kiosk-token').set(H);
        expect(rev.status).toBe(200);
        const det = await request(app).get('/api/events/' + id).set(H);
        expect(det.body.kiosk_token).toBeNull();
        const sin = await request(app).get('/api/kiosk/' + id + '/search?q=ana');
        expect(sin.status).toBe(200);
    });

    test('5. quien no es dueño del evento no puede renovar ni revocar → 403', async () => {
        const id = eventIds[0];
        const rot = await request(app).post('/api/events/' + id + '/kiosk-token').set('Authorization', 'Bearer ' + tokens.ajeno);
        expect(rot.status).toBe(403);
        const rev = await request(app).delete('/api/events/' + id + '/kiosk-token').set('Authorization', 'Bearer ' + tokens.ajeno);
        expect(rev.status).toBe(403);
        const rotAnon = await request(app).post('/api/events/' + id + '/kiosk-token');
        expect(rotAnon.status).toBe(401);
    });
});

describe('C2b — la copia de un evento recibe su propia clave', () => {
    test('6. POST /:id/clone → la copia tiene clave distinta a la del original', async () => {
        const H = { Authorization: 'Bearer ' + tokens.dueno };
        const orig = await nuevoEvento(tokens.dueno);
        expect(orig.status).toBe(200);
        eventIds.push(orig.body.eventId);
        const clo = await request(app).post('/api/events/' + orig.body.eventId + '/clone').set(H).send({});
        expect(clo.status).toBe(200);
        eventIds.push(clo.body.eventId);
        const copia = await request(app).get('/api/events/' + clo.body.eventId).set(H);
        expect(copia.body.kiosk_token).toMatch(UUID_RE);
        expect(copia.body.kiosk_token).not.toBe(orig.body.kioskToken);
    });
});

describe('C2b — la búsqueda del kiosco no revienta si la base del evento no abre', () => {
    test('7. evento marcado con base propia pero sin archivo → la búsqueda responde 200 con lista vacía (antes 500)', async () => {
        // Hallazgo de la validación con navegador (v12.44.854): la ruta asignaba el MÓDULO de base de datos
        // donde va la conexión y respondía 500 "targetDb.prepare is not a function".
        const id = uuidv4();
        eventIds.push(id);
        db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at, has_own_db, kiosk_token) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?, 1, ?)")
            .run(id, qaAdmin.id, 'QA kiosco sin archivo ' + tag, new Date().toISOString(), 'qa-kt-' + tag);
        const res = await request(app).get('/api/kiosk/' + id + '/search?q=ana&kt=qa-kt-' + tag);
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(res.body.length).toBe(0);
    });
});

describe('Asistente añadido a mano desde el panel: nace con QR y el kiosco lo registra', () => {
    test('8. POST /events/:id/attendance devuelve qrToken; /guests/qr/:id/token lo entrega; el kiosco hace check-in', async () => {
        const id = eventIds[0];
        const H = { Authorization: 'Bearer ' + tokens.dueno };
        const tokenEvento = (await request(app).get('/api/events/' + id).set(H)).body.kiosk_token || 'qa-kt-recuperado-' + tag;
        const g = await request(app).post('/api/events/' + id + '/attendance').set(H).send({ name: 'A mano ' + tag, organization: 'QA' });
        expect(g.status).toBe(200);
        expect(g.body.qrToken).toMatch(UUID_RE);
        const K = { 'x-kiosk-token': tokenEvento };
        const t = await request(app).get('/api/guests/qr/' + g.body.id + '/token').set(K);
        expect(t.status).toBe(200);
        expect(t.body.token).toBe(g.body.qrToken);
        const c = await request(app).post('/api/kiosk/checkin').set(K).send({ guest_token: t.body.token });
        expect(c.status).toBe(200);
        expect(c.body.success).toBe(true);
    });

    test('9. un invitado anterior SIN qr_token recibe el suyo la primera vez que se pide (con autorización de kiosco)', async () => {
        const nuevo = await nuevoEvento(tokens.dueno);          // evento CON clave de kiosco (nace con ella)
        const id = nuevo.body.eventId;
        eventIds.push(id);
        const tokenEvento = nuevo.body.kioskToken;
        const { getEventConnection } = require('../database');
        const conn = getEventConnection(id) || db;
        const gid = uuidv4();
        conn.prepare("INSERT INTO guests (id, event_id, name, created_at) VALUES (?, ?, ?, ?)").run(gid, id, 'Sin QR ' + tag, new Date().toISOString());
        try {
            const sinClave = await request(app).get('/api/guests/qr/' + gid + '/token');
            expect(sinClave.status).toBe(403); // sin autorización de kiosco no se entrega ni se genera
            expect(conn.prepare('SELECT qr_token FROM guests WHERE id = ?').get(gid).qr_token).toBeNull();
            const K = { 'x-kiosk-token': tokenEvento };
            const t1 = await request(app).get('/api/guests/qr/' + gid + '/token').set(K);
            expect(t1.status).toBe(200);
            expect(t1.body.token).toMatch(UUID_RE);
            const guardado = conn.prepare('SELECT qr_token FROM guests WHERE id = ?').get(gid).qr_token;
            expect(guardado).toBe(t1.body.token); // queda guardado: la segunda vez devuelve el mismo
            const t2 = await request(app).get('/api/guests/qr/' + gid + '/token').set(K);
            expect(t2.body.token).toBe(t1.body.token);
        } finally {
            try { conn.prepare('DELETE FROM guests WHERE id = ?').run(gid); } catch (e) {}
        }
    });
});
