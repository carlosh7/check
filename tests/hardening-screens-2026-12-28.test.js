/**
 * Tests de hardening de pantallas públicas — auditoría 2026-12-28 (v12.44.854)
 * Fija los arreglos: C2a (el ranking público exige credencial de pantalla y acota top),
 * C2b (networking atado al evento del token de portal) y C2c (/api/health/full no expone
 * el interior sin credenciales).
 */
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');
const { portalTokenFor } = require('../src/security/portal-token');

const leaderboardRoutes = require('../src/routes/leaderboard.routes');
const networkingRoutes = require('../src/routes/networking.routes');
const versionRoutes = require('../src/routes/version.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/leaderboard', leaderboardRoutes);
    app.use('/api/networking', networkingRoutes);
    app.use('/api', versionRoutes);
    return app;
}
const app = createTestApp();

const tag = Date.now();
// Admin propio del test: en una BD fresca de test no hay admin sembrado (el .env de este equipo
// trae una ADMIN_PASSWORD que la política rechaza y el seed se ignora), así que no dependemos de él.
const qaAdmin = { id: uuidv4(), username: `qa-hard-admin-${tag}@test.local` };
let adminToken = null;
const prod = { id: uuidv4(), username: `qa-hard-${tag}@test.local` };
const evConToken = { id: uuidv4(), name: `QA-HARD con token ${tag}`, kiosk: 'qa-kiosk-' + tag };
const evSinToken = { id: uuidv4(), name: `QA-HARD sin token ${tag}` };
const evOtro = { id: uuidv4(), name: `QA-HARD otro evento ${tag}` };
const gCon = { id: uuidv4(), email: `qa-hard-con-${tag}@test.local` };
const gOtro = { id: uuidv4(), email: `qa-hard-otro-${tag}@test.local` };

beforeAll(function() {
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA Hardening Admin', 'APPROVED', ?)").run(qaAdmin.id, qaAdmin.username, bcrypt.hashSync('QaHard-Admin-' + tag + '!x', 10), new Date().toISOString());
    adminToken = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Hardening', 'APPROVED', ?)").run(prod.id, prod.username, bcrypt.hashSync('QaPass12345' + tag + '!x', 10), new Date().toISOString());
    // Evento CON kiosk_token (el acceso sin credencial debe bloquearse), evento SIN token
    // (compatibilidad) y un tercer evento para probar tokens de portal cruzados.
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at, kiosk_token) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?, ?)").run(evConToken.id, prod.id, evConToken.name, new Date().toISOString(), evConToken.kiosk);
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?)").run(evSinToken.id, prod.id, evSinToken.name, new Date().toISOString());
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?)").run(evOtro.id, qaAdmin.id, evOtro.name, new Date().toISOString());
    const insertGuest = (g, eventId) => db.prepare("INSERT INTO guests (id, event_id, name, email, qr_token, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(g.id, eventId, 'QA ' + g.email, g.email, 'qr-' + g.id, new Date().toISOString());
    insertGuest(gCon, evConToken.id);
    insertGuest(gOtro, evOtro.id);
    // 505 filas de ranking en el evento sin token: el tope de 500 debe recortar (test 4).
    const insertMany = db.prepare("INSERT INTO leaderboard (id, event_id, guest_id, points) VALUES (?, ?, ?, ?)");
    db.transaction(function() {
        for (let i = 0; i < 505; i++) insertMany.run(uuidv4(), evSinToken.id, 'qa-lb-' + tag + '-' + i, i);
    })();
});

afterAll(function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM leaderboard WHERE event_id = ?", evSinToken.id);
    clean("DELETE FROM guests WHERE id IN (?, ?)", gCon.id, gOtro.id);
    clean("DELETE FROM events WHERE id IN (?, ?, ?)", evConToken.id, evSinToken.id, evOtro.id);
    clean("DELETE FROM users WHERE id IN (?, ?)", prod.id, qaAdmin.id);
});

describe('C2a — el ranking público exige credencial de pantalla', () => {
    test('1. evento CON kiosk_token y petición sin nada → 401', async () => {
        const res = await request(app).get('/api/leaderboard/' + evConToken.id);
        expect(res.status).toBe(401);
        expect(res.body.error).toBe('Se requiere autorización para ver esta pantalla');
    });

    test('2. el mismo evento con ?kt=<token correcto> → 200', async () => {
        const res = await request(app).get('/api/leaderboard/' + evConToken.id + '?kt=' + evConToken.kiosk);
        expect(res.status).toBe(200);
    });

    test('2b. el portal entra con ?t= (token de portal de un invitado del evento) y sin fugas', async () => {
        const res = await request(app).get('/api/leaderboard/' + evConToken.id + '?t=' + portalTokenFor(gCon.id));
        expect(res.status).toBe(200);
        // Ninguna respuesta del ranking debe llevar email, teléfono o qr_token
        const txt = JSON.stringify(res.body);
        expect(txt).not.toContain('@');
        expect(txt).not.toContain('qr_token');
    });

    test('2c. un token de portal de OTRO evento no entra → 401', async () => {
        const res = await request(app).get('/api/leaderboard/' + evConToken.id + '?t=' + portalTokenFor(gOtro.id));
        expect(res.status).toBe(401);
    });

    test('3. evento SIN kiosk_token → 200 (compatibilidad, modo no estricto)', async () => {
        const res = await request(app).get('/api/leaderboard/' + evSinToken.id);
        expect(res.status).toBe(200);
    });

    test('4. top=999999999 no revienta y devuelve a lo sumo 500 filas', async () => {
        const res = await request(app).get('/api/leaderboard/' + evSinToken.id + '?top=999999999');
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(res.body.length).toBe(500); // hay 505 filas; el tope recorta
    });
});

describe('C2c — /api/health/full no expone el interior sin credenciales', () => {
    test('5. sin credenciales → solo { status, timestamp }; con ADMIN → detalle completo', async () => {
        const anon = await request(app).get('/api/health/full');
        expect(anon.status).toBe(200);
        expect(Object.keys(anon.body).sort()).toEqual(['status', 'timestamp']);
        expect(anon.body).not.toHaveProperty('disk');
        expect(anon.body).not.toHaveProperty('memory');
        expect(anon.body).not.toHaveProperty('encryption');
        expect(anon.body).not.toHaveProperty('database');
        const auth = await request(app).get('/api/health/full').set('Authorization', 'Bearer ' + adminToken);
        expect(auth.status).toBe(200);
        expect(auth.body).toHaveProperty('database');
        expect(auth.body).toHaveProperty('disk');
    });
});

describe('C2b — networking atado al evento del token de portal', () => {
    test('6. /profile con token de portal de OTRO evento → 403', async () => {
        const res = await request(app).get('/api/networking/profile/' + gOtro.id + '?event_id=' + evConToken.id + '&t=' + portalTokenFor(gOtro.id));
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Token de portal inválido');
    });

    test('6b. /profile con token del MISMO evento → 200', async () => {
        const res = await request(app).get('/api/networking/profile/' + gOtro.id + '?event_id=' + evOtro.id + '&t=' + portalTokenFor(gOtro.id));
        expect(res.status).toBe(200);
    });

    test('6c. /profile sin token → 403 (se mantiene)', async () => {
        const res = await request(app).get('/api/networking/profile/' + gCon.id + '?event_id=' + evConToken.id);
        expect(res.status).toBe(403);
    });

    test('6d. sugerencias con token válido pero de otro evento → 403', async () => {
        const res = await request(app).get('/api/networking/' + evOtro.id + '/guest/' + gCon.id + '/suggestions?t=' + portalTokenFor(gCon.id));
        expect(res.status).toBe(403);
    });

    test('6e. sugerencias con el token propio de ese evento → 200', async () => {
        const res = await request(app).get('/api/networking/' + evConToken.id + '/guest/' + gCon.id + '/suggestions?t=' + portalTokenFor(gCon.id));
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
    });
});
