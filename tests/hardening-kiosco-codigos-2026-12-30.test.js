/**
 * Hallazgo A28 — el kiosco solo entendía UNO de los tres códigos QR de la aplicación
 * (auditoría 2026-12-28, Fase 4, v12.44.859).
 *
 * Los tres formatos que la app pone en circulación:
 *   1. credencial impresa / QR del portal → el qr_token del invitado (un secreto);
 *   2. billete digital (ticket.js) → JSON {"g": <id invitado>, "e": <id evento>} (un id, no secreto);
 *   3. imagen /api/guests/qr/:id (portal y networking) → URL …/api/guests/by-id/<id> (un id).
 *
 * Lo que fijan estas pruebas:
 *   A28-1  el token crudo registra la entrada (ya funcionaba; se queda igual);
 *   A28-2  el JSON del billete registra la entrada SOLO con la clave de kiosco válida para el evento;
 *   A28-3  el enlace by-id (o un guest_id explícito) registra la entrada bajo la misma regla;
 *   A28-4  la respuesta del check-in por id es la MISMA que la de siempre (solo el nombre: ni crea ni
 *          filtra qr_token);
 *   A28-5  la ruta pública que abre el billete (GET /api/guests/by-id/:id) NO entrega el qr_token
 *          (por eso el billete sigue llevando el JSON de ids y no el secreto);
 *   A28-6  la imagen del QR del invitado pasa a codificar su qr_token y exige el token de portal del
 *          propio invitado (quien tiene el enlace del portal ya lo ve; sin él, nada).
 *
 * Corre con base de datos PRIVADA: el runner define DATA_PATH (y NODE_ENV=test) antes de arrancar;
 * si no lo hizo, se crea un directorio temporal ANTES de require('../database') (mismo patrón que
 * tests/hardening-public-2026-12-28.test.js). Sin token de usuario: solo claves de kiosco y de portal.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const fs = require('fs');
const os = require('os');
const path = require('path');
const createdTmpData = !process.env.DATA_PATH;
process.env.DATA_PATH = process.env.DATA_PATH || fs.mkdtempSync(path.join(os.tmpdir(), 'check-hardening-kiosco-codigos-'));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-hardening-kiosco-codigos-0123456789';

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../database');
const publicRoutes = require('../src/routes/public.routes');
const guestsRoutes = require('../src/routes/guests.routes');
const { portalTokenFor } = require('../src/security/portal-token');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api', publicRoutes);        // kiosk/checkin, guests/qr/:id (imagen), guests/qr/:id/token
    app.use('/api/guests', guestsRoutes); // guests/by-id/:id (la ruta que abre ticket.html)
    return app;
}
const app = createTestApp();

const tag = Date.now();
// Dos eventos con clave de kiosco propia (los eventos nuevos ya nacen con ella).
const eventoA = { id: uuidv4(), kt: 'kt-A-' + tag, name: 'QA kiosco codigos A ' + tag };
const eventoB = { id: uuidv4(), kt: 'kt-B-' + tag, name: 'QA kiosco codigos B ' + tag };

// Invitados del evento A (cada prueba que marca entrada usa el suyo para no pisarse)
const gToken   = { id: uuidv4(), name: 'QA Token ' + tag,   qr: 'qr-token-' + tag };
const gBillete = { id: uuidv4(), name: 'QA Billete ' + tag, qr: 'qr-billete-' + tag };
const gById    = { id: uuidv4(), name: 'QA ById ' + tag,    qr: 'qr-byid-' + tag };
const gResp    = { id: uuidv4(), name: 'QA Resp ' + tag,    qr: 'qr-resp-' + tag };
const g403     = { id: uuidv4(), name: 'QA SinClave ' + tag, qr: 'qr-403-' + tag };
// Invitado del evento B (código de otro evento escaneado en el kiosco A)
const gOtroEvento = { id: uuidv4(), name: 'QA OtroEvento ' + tag, qr: 'qr-otro-' + tag };
// Invitado del portal sin qr_token (la imagen debe crearle el suyo)
const gSinQr = { id: uuidv4(), name: 'QA SinQr ' + tag, qr: null };

const K_A = { 'x-kiosk-token': eventoA.kt };
const K_B = { 'x-kiosk-token': eventoB.kt };
const jsonBillete = (g, e) => JSON.stringify({ g: g, e: e });
const urlById = (id) => 'http://localhost/api/guests/by-id/' + id;
const checkin = (body, headers) => request(app).post('/api/kiosk/checkin').set(headers || {}).send(body);

beforeAll(function () {
    const now = new Date().toISOString();
    const insEvent = db.prepare("INSERT INTO events (id, user_id, name, date, status, reg_require_agreement, has_own_db, kiosk_token, created_at) VALUES (?, NULL, ?, '2026-12-31', 'ACTIVE', 0, 0, ?, ?)");
    insEvent.run(eventoA.id, eventoA.name, eventoA.kt, now);
    insEvent.run(eventoB.id, eventoB.name, eventoB.kt, now);
    const insGuest = db.prepare('INSERT INTO guests (id, event_id, name, email, qr_token, checked_in, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)');
    for (const g of [gToken, gBillete, gById, gResp, g403]) insGuest.run(g.id, eventoA.id, g.name, g.name.toLowerCase() + '@test.local', g.qr, now);
    insGuest.run(gOtroEvento.id, eventoB.id, gOtroEvento.name, gOtroEvento.name.toLowerCase() + '@test.local', gOtroEvento.qr, now);
    insGuest.run(gSinQr.id, eventoA.id, gSinQr.name, gSinQr.name.toLowerCase() + '@test.local', null, now);
});

afterAll(function () {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    const todos = [gToken, gBillete, gById, gResp, g403, gOtroEvento, gSinQr].map(g => g.id);
    clean('DELETE FROM guests WHERE id IN (' + todos.map(() => '?').join(',') + ')', ...todos);
    clean('DELETE FROM events WHERE id IN (?, ?)', eventoA.id, eventoB.id);
    if (createdTmpData) { try { fs.rmSync(process.env.DATA_PATH, { recursive: true, force: true }); } catch (e) {} }
    try { db.close(); } catch (e) { /* noop */ }
});

describe('A28-1 — el token crudo (credencial impresa) registra la entrada: ya funcionaba, se fija', () => {
    test('qr_token + clave del evento → 200', async () => {
        const res = await checkin({ guest_token: gToken.qr }, K_A);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.guest.name).toBe(gToken.name);
        expect(db.prepare('SELECT checked_in FROM guests WHERE id = ?').get(gToken.id).checked_in).toBe(1);
    });

    test('el mismo token con la clave del OTRO evento → 403', async () => {
        const res = await checkin({ guest_token: g403.qr }, K_B);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Kiosco no autorizado para este evento');
    });
});

describe('A28-2 — el JSON del billete digital {"g","e"} registra la entrada solo con clave válida', () => {
    test('JSON completo + clave del evento → 200 y checked_in=1 (ANTES daba 404)', async () => {
        const res = await checkin({ guest_token: jsonBillete(gBillete.id, eventoA.id) }, K_A);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.guest.name).toBe(gBillete.name);
        expect(db.prepare('SELECT checked_in FROM guests WHERE id = ?').get(gBillete.id).checked_in).toBe(1);
    });

    test('sin clave de kiosco → 403', async () => {
        const res = await checkin({ guest_token: jsonBillete(g403.id, eventoA.id) }, {});
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Kiosco no autorizado para este evento');
    });

    test('con la clave del OTRO evento → 403', async () => {
        const res = await checkin({ guest_token: jsonBillete(g403.id, eventoA.id) }, K_B);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Kiosco no autorizado para este evento');
    });

    test('código de un evento distinto al del kiosco (g de B, e=B, clave de A) → 403 claro, no 500', async () => {
        const res = await checkin({ guest_token: jsonBillete(gOtroEvento.id, eventoB.id) }, K_A);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Kiosco no autorizado para este evento');
    });

    test('JSON con un e que NO coincide con el evento del invitado → 400 claro, no 500', async () => {
        const res = await checkin({ guest_token: jsonBillete(g403.id, eventoB.id) }, K_A);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('Ese código no es de este evento');
    });

    test('JSON roto o sin g → 400 claro, no 500', async () => {
        const roto = await checkin({ guest_token: '{"g":' }, K_A);
        expect(roto.status).toBe(400);
        expect(roto.body.error).toBe('Código no reconocido');
        const sinG = await checkin({ guest_token: '{"e":"' + eventoA.id + '"}' }, K_A);
        expect(sinG.status).toBe(400);
        expect(sinG.body.error).toBe('Código no reconocido');
    });

    test('URL que no es del sistema → 400 claro, no 500', async () => {
        const res = await checkin({ guest_token: 'https://ejemplo-ajeno.test/xyz/12345' }, K_A);
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('Código no reconocido');
    });
});

describe('A28-3 — el enlace by-id (o un guest_id explícito) registra la entrada solo con clave válida', () => {
    test('URL …/api/guests/by-id/<id> completa + clave del evento → 200 (ANTES daba 404)', async () => {
        const res = await checkin({ guest_token: urlById(gById.id) }, K_A);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.guest.name).toBe(gById.name);
    });

    test('guest_id explícito (+ event_id del kiosco) + clave del evento → 200', async () => {
        const res = await checkin({ guest_id: g403.id, event_id: eventoA.id }, K_A);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });

    test('guest_id sin event_id declarado + clave del evento → 200 (la clave se exige igual)', async () => {
        const g = { id: uuidv4(), name: 'QA GuestIdSolo ' + tag, qr: 'qr-solo-' + tag };
        db.prepare('INSERT INTO guests (id, event_id, name, email, qr_token, checked_in, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
            .run(g.id, eventoA.id, g.name, g.name.toLowerCase() + '@test.local', g.qr, new Date().toISOString());
        try {
            const res = await checkin({ guest_id: g.id }, K_A);
            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
        } finally {
            db.prepare('DELETE FROM guests WHERE id = ?').run(g.id);
        }
    });

    test('URL by-id sin clave de kiosco → 403', async () => {
        const res = await checkin({ guest_token: urlById(g403.id) }, {});
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Kiosco no autorizado para este evento');
    });

    test('guest_id sin clave de kiosco → 403', async () => {
        const res = await checkin({ guest_id: g403.id, event_id: eventoA.id }, {});
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Kiosco no autorizado para este evento');
    });

    test('URL by-id con la clave del OTRO evento → 403', async () => {
        const res = await checkin({ guest_token: urlById(g403.id) }, K_B);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Kiosco no autorizado para este evento');
    });

    test('guest_id con la clave del OTRO evento → 403', async () => {
        const res = await checkin({ guest_id: g403.id, event_id: eventoA.id }, K_B);
        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Kiosco no autorizado para este evento');
    });

    test('invitado inexistente por id (con clave válida) → 404, no 500', async () => {
        const res = await checkin({ guest_id: uuidv4(), event_id: eventoA.id }, K_A);
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('Invitado no encontrado');
    });
});

describe('A28-4 — la respuesta del check-in por id es la de siempre: solo el nombre, sin credenciales', () => {
    test('no devuelve qr_token (ni del marcado ni de nadie), y la segunda vez ya estaba marcado', async () => {
        const res = await checkin({ guest_id: gResp.id, event_id: eventoA.id }, K_A);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.guest).toEqual({ name: gResp.name }); // exactamente eso: nada de qr_token
        const deOtro = db.prepare('SELECT qr_token FROM guests WHERE id = ?').get(gToken.id).qr_token;
        expect(JSON.stringify(res.body)).not.toContain(deOtro); // no filtra credenciales de otros
        const segunda = await checkin({ guest_id: gResp.id, event_id: eventoA.id }, K_A);
        expect(segunda.status).toBe(200);
        expect(segunda.body.success).toBe(true);
        expect(segunda.body.alreadyCheckedIn).toBe(true);
    });
});

describe('A28-5 — la ruta pública que abre ticket.html NO entrega la credencial (por eso el billete lleva ids)', () => {
    test('GET /api/guests/by-id/:id → 200 con el nombre y SIN qr_token', async () => {
        const res = await request(app).get('/api/guests/by-id/' + gSinQr.id);
        expect(res.status).toBe(200);
        expect(res.body.name).toBe(gSinQr.name);
        expect(res.body.qr_token).toBeUndefined();
    });
});

describe('A28-6 — la imagen del QR del invitado: secreto solo con el enlace del portal', () => {
    test('sin token de portal → 403 (ANTES devolvía la imagen con el id)', async () => {
        const res = await request(app).get('/api/guests/qr/' + gSinQr.id);
        expect(res.status).toBe(403);
    });

    test('con el token de portal de OTRO invitado → 403', async () => {
        const ajeno = portalTokenFor(gToken.id);
        const res = await request(app).get('/api/guests/qr/' + gSinQr.id + '?t=' + encodeURIComponent(ajeno));
        expect(res.status).toBe(403);
    });

    test('con el token de portal del propio invitado → PNG que codifica EXACTAMENTE su qr_token', async () => {
        const t = portalTokenFor(gSinQr.id);
        const res = await request(app).get('/api/guests/qr/' + gSinQr.id + '?t=' + encodeURIComponent(t));
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('image/png');
        // el invitado no tenía qr_token: la imagen se le creó (misma regla que /guests/qr/:id/token)
        const guardado = db.prepare('SELECT qr_token FROM guests WHERE id = ?').get(gSinQr.id).qr_token;
        expect(guardado).toMatch(/^[0-9a-f-]{36}$/);
        const esperado = await require('qrcode').toBuffer(guardado, { width: 300, margin: 1, color: { dark: '#1e293b', light: '#ffffff' } });
        expect(Buffer.compare(res.body, esperado)).toBe(0);
    });

    test('invitado inexistente → 404 (igual que antes)', async () => {
        const res = await request(app).get('/api/guests/qr/' + uuidv4());
        expect(res.status).toBe(404);
    });
});
