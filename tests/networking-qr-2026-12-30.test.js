/**
 * Networking por QR en el portal del asistente — el código escaneado no servía para conectar
 * (auditoría 2026-12-28, Fase 4, v12.44.859).
 *
 * El defecto: POST /api/networking/connect espera DOS tokens de portal firmados
 * (<guestId>.<hmac>), pero desde el hallazgo A28 la imagen QR que comparte cada asistente
 * (GET /api/guests/qr/:id) codifica su qr_token CRUDO (un UUID, la credencial de check-in).
 * Al escanear, el portal mandaba ese texto como to_guest_token y el servidor respondía
 * 404 «Invitado no encontrado»: la función estaba rota.
 *
 * Lo que fijan estas pruebas (la misma imagen sirve para entrar por kiosco y para conectar):
 *   NET-1  A escanea el qr_token crudo de B → 200 y la conexión queda creada EN AMBOS sentidos;
 *   NET-2  repetir el escaneo NO duplica filas (idempotente);
 *   NET-3  A no puede conectarse consigo mismo (su propio qr_token → 400);
 *   NET-4  el qr_token de un asistente de OTRO evento → 403 claro («Ese código no es de este evento»);
 *   NET-5  sin el token de portal válido del que escanea → 403 (la credencial del que pide sigue
 *          siendo su token de portal, nunca su qr_token);
 *   NET-6  un texto que no identifica a nadie → 404 claro;
 *   NET-7  el camino ANTIGUO (to_guest_token = token de portal firmado, que usan las sugerencias
 *          del portal) sigue funcionando igual que antes;
 *   NET-8  la respuesta solo expone el nombre del otro asistente (nada de email ni qr_token).
 *
 * Corre con base de datos PRIVADA: el runner define DATA_PATH (y NODE_ENV=test) antes de arrancar;
 * si no lo hizo, se crea un directorio temporal ANTES de require('../database') (mismo patrón que
 * tests/hardening-kiosco-codigos-2026-12-30.test.js). Sin token de usuario: solo tokens de portal.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const fs = require('fs');
const os = require('os');
const path = require('path');
const createdTmpData = !process.env.DATA_PATH;
process.env.DATA_PATH = process.env.DATA_PATH || fs.mkdtempSync(path.join(os.tmpdir(), 'check-networking-qr-'));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-networking-qr-0123456789abcdef';

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../database');
const networkingRoutes = require('../src/routes/networking.routes');
const { portalTokenFor } = require('../src/security/portal-token');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/networking', networkingRoutes); // mismo montaje que src/routes/index.js
    return app;
}
const app = createTestApp();

const tag = Date.now();
const eventoA = { id: uuidv4(), name: 'QA networking A ' + tag };
const eventoB = { id: uuidv4(), name: 'QA networking B ' + tag };
// Evento A: A escanea, B es escaneado; D existe solo para el camino antiguo (token de portal)
const gA = { id: uuidv4(), name: 'QA Escanea ' + tag, qr: 'qr-net-a-' + tag };
const gB = { id: uuidv4(), name: 'QA Escaneado ' + tag, qr: 'qr-net-b-' + tag };
const gD = { id: uuidv4(), name: 'QA Sugerido ' + tag, qr: 'qr-net-d-' + tag };
// Evento B: su qr_token NO sirve dentro del evento A
const gC = { id: uuidv4(), name: 'QA OtroEvento ' + tag, qr: 'qr-net-c-' + tag };

const connect = (body) => request(app).post('/api/networking/connect').send(body);
const conexiones = (...pares) => {
    let total = 0;
    for (const [de, a] of pares) {
        total += db.prepare('SELECT COUNT(*) c FROM networking_connections WHERE event_id = ? AND from_guest_id = ? AND to_guest_id = ?').get(eventoA.id, de, a).c;
    }
    return total;
};

beforeAll(function () {
    const now = new Date().toISOString();
    const insEvent = db.prepare("INSERT INTO events (id, user_id, name, date, status, reg_require_agreement, has_own_db, created_at) VALUES (?, NULL, ?, '2026-12-31', 'ACTIVE', 0, 0, ?)");
    insEvent.run(eventoA.id, eventoA.name, now);
    insEvent.run(eventoB.id, eventoB.name, now);
    const insGuest = db.prepare('INSERT INTO guests (id, event_id, name, email, qr_token, checked_in, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)');
    for (const g of [gA, gB, gD]) insGuest.run(g.id, eventoA.id, g.name, g.name.toLowerCase() + '@test.local', g.qr, now);
    insGuest.run(gC.id, eventoB.id, gC.name, gC.name.toLowerCase() + '@test.local', gC.qr, now);
});

afterAll(function () {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    const todos = [gA, gB, gD, gC].map(g => g.id);
    clean('DELETE FROM networking_connections WHERE event_id IN (?, ?)', eventoA.id, eventoB.id);
    clean('DELETE FROM guests WHERE id IN (' + todos.map(() => '?').join(',') + ')', ...todos);
    clean('DELETE FROM events WHERE id IN (?, ?)', eventoA.id, eventoB.id);
    if (createdTmpData) { try { fs.rmSync(process.env.DATA_PATH, { recursive: true, force: true }); } catch (e) {} }
    try { db.close(); } catch (e) { /* noop */ }
});

describe('NET-1 — el qr_token crudo del otro asistente (lo que lleva hoy su QR) conecta', () => {
    test('A escanea el código de B → 200, conexión mutua y solo el nombre en la respuesta', async () => {
        const res = await connect({ event_id: eventoA.id, from_guest_token: portalTokenFor(gA.id), to_guest_token: gB.qr });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.alreadyConnected).toBe(false);
        expect(res.body.guest).toEqual({ name: gB.name }); // NET-8: nada más que el nombre
        // La conexión es mutua: una fila por cada sentido
        expect(conexiones([gA.id, gB.id], [gB.id, gA.id])).toBe(2);
    });
});

describe('NET-2 — idempotente: repetir el escaneo no duplica', () => {
    test('escanear de nuevo → alreadyConnected y siguen habiendo 2 filas', async () => {
        const res = await connect({ event_id: eventoA.id, from_guest_token: portalTokenFor(gA.id), to_guest_token: gB.qr });
        expect(res.status).toBe(200);
        expect(res.body.alreadyConnected).toBe(true);
        expect(conexiones([gA.id, gB.id], [gB.id, gA.id])).toBe(2);
    });
});

describe('NET-3 — nadie se conecta consigo mismo', () => {
    test('A escanea su propio qr_token → 400', async () => {
        const res = await connect({ event_id: eventoA.id, from_guest_token: portalTokenFor(gA.id), to_guest_token: gA.qr });
        expect(res.status).toBe(400);
        expect(conexiones([gA.id, gA.id])).toBe(0);
    });
});

describe('NET-4 — el código de otro evento no conecta aquí', () => {
    test('qr_token de C (evento B) con event_id A → 403 claro', async () => {
        const res = await connect({ event_id: eventoA.id, from_guest_token: portalTokenFor(gA.id), to_guest_token: gC.qr });
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Ese código no es de este evento');
        expect(conexiones([gA.id, gC.id])).toBe(0);
    });
});

describe('NET-5 — quien escanea se identifica con SU token de portal', () => {
    test('from_guest_token basura → 403 (antes 404 genérico)', async () => {
        const res = await connect({ event_id: eventoA.id, from_guest_token: 'no-es-un-token', to_guest_token: gB.qr });
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Token de portal inválido');
    });
    test('el qr_token del PROPIO escaneador no vale como credencial de from', async () => {
        const res = await connect({ event_id: eventoA.id, from_guest_token: gA.qr, to_guest_token: gB.qr });
        expect(res.status).toBe(403);
        expect(conexiones([gA.id, gB.id], [gB.id, gA.id])).toBe(2); // siguen solo las de NET-1 (no suma)
    });
});

describe('NET-6 — texto que no identifica a nadie', () => {
    test('código desconocido → 404 claro', async () => {
        const res = await connect({ event_id: eventoA.id, from_guest_token: portalTokenFor(gA.id), to_guest_token: 'texto-de-nadie-' + tag });
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('No se reconoce ese código');
    });
});

describe('NET-7 — el camino antiguo (token de portal firmado, sugerencias) sigue funcionando', () => {
    test('A conecta con D vía su token de portal → 200', async () => {
        const res = await connect({ event_id: eventoA.id, from_guest_token: portalTokenFor(gA.id), to_guest_token: portalTokenFor(gD.id) });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(conexiones([gA.id, gD.id], [gD.id, gA.id])).toBe(2);
    });
    test('token de portal de un invitado de otro evento → 404 claro', async () => {
        const res = await connect({ event_id: eventoA.id, from_guest_token: portalTokenFor(gA.id), to_guest_token: portalTokenFor(gC.id) });
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('No se reconoce ese código');
    });
});
