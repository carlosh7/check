/**
 * Tests de hardening del router de pagos — auditoría 2026-12-28 (v12.44.857, paquete R2-pagos)
 * Fija:
 *   R2.1 — el checkout ANTIGUO valida el aforo de la categoría (antes permitía sobreventa):
 *          agotada → rechaza (mismo código/mensaje que el checkout nuevo: 400) y NO crea
 *          transacción; con hueco → crea la pendiente como siempre.
 *   R2.2 — confirmación de pago (webhook Stripe) TODO-O-NADA entre la maestra y la base del
 *          evento: si falla la base del evento, la maestra NO queda «completed»; y dos
 *          confirmaciones para la misma transacción no duplican invitado ni reescriben nada.
 *   R2.3 — GET /transactions/:id exige acceso al evento (ajeno → 403; dueño y ADMIN → 200).
 *   R2.4 — coupons/validate pública con límite de tasa (429 al superar el tope de prueba);
 *          y el checkout reutiliza la «pending» reciente del mismo comprador (sin filas infinitas).
 *   R2.5 — id con formato inválido en /transactions/:id → 400.
 *
 * Stripe está MOCKEADO (jest.mock): NINGUNA llamada de red, NINGUNA credencial real.
 * La base de datos es temporal (DATA_PATH del entorno de ejecución); el test crea sus propios
 * usuarios (ADMIN y PRODUCTOR) y sus propios eventos con base propia.
 */
require('dotenv').config();

// v12.44.857: entorno fijado ANTES de require del router (el módulo lee las env al cargarse:
// claves para el mock de Stripe y límites de tasa configurables).
process.env.STRIPE_SECRET_KEY = 'sk_test_mock_no_real';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_mock_no_real';
process.env.PAYMENTS_COUPON_VALIDATE_MAX = '3';        // límite PEQUEÑO para probar el 429
process.env.PAYMENTS_COUPON_VALIDATE_WINDOW_MS = '60000';
process.env.PAYMENTS_CHECKOUT_MAX = '100';             // holgado: que no interfiera con los demás tests
process.env.PAYMENTS_CHECKOUT_WINDOW_MS = '60000';
process.env.PAYMENTS_PENDING_DEDUP_MINUTES = '10';
// El setup global de jest (tests/setup-env.js) exime a 127.0.0.1 de los limitadores; para poder
// probar el 429 en este archivo NADIE queda exento (se vacía antes de cargar rate-limiter).
process.env.RATE_LIMIT_EXEMPT_CIDRS = '';

// Mock de Stripe: la fábrica NO puede usar variables externas, así que el estado viaja como
// propiedades de la propia función mockeada (StripeMock.__estado / __instancia).
jest.mock('stripe', () => {
    const estado = { evento: null, n: 0 };
    const instancia = {
        webhooks: {
            constructEvent: jest.fn(function() {
                if (!estado.evento) throw new Error('No hay evento de prueba configurado');
                return estado.evento;
            })
        },
        checkout: {
            sessions: {
                create: jest.fn(function() {
                    return Promise.resolve({ id: 'cs_test_mock', url: 'https://checkout.stripe.test/pay/cs_test_mock' });
                })
            }
        },
        paymentIntents: {
            create: jest.fn(function() {
                estado.n += 1;
                return Promise.resolve({ id: 'pi_test_mock_' + estado.n, client_secret: 'cs_secret_mock_' + estado.n });
            })
        },
        coupons: {
            create: jest.fn(function() {
                return Promise.resolve({ id: 'coupon_test_mock' });
            })
        }
    };
    function Stripe() { return instancia; }
    Stripe.__estado = estado;
    Stripe.__instancia = instancia;
    return Stripe;
});

const request = require('supertest');
const express = require('express');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db, createEventDatabase, deleteEventDatabase, getEventConnection } = require('../database');
const { generateToken } = require('../src/security/jwt');
const StripeMock = require('stripe');
const { router: paymentsRoutes } = require('../src/routes/payments.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    // Igual que server.js: el webhook de Stripe necesita el cuerpo CRUDO antes del json
    app.use('/api/webhooks/stripe', express.raw({ type: 'application/json' }));
    app.use('/api', paymentsRoutes);
    return app;
}
const app = createTestApp();

const tag = Date.now();
const qaAdmin = { id: uuidv4(), username: `qa-pay-admin-${tag}@test.local` };      // ADMIN: pasa siempre
const qaDueno = { id: uuidv4(), username: `qa-pay-dueno-${tag}@test.local` };      // PRODUCTOR dueño
const qaAjeno = { id: uuidv4(), username: `qa-pay-ajeno-${tag}@test.local` };      // PRODUCTOR ajeno
const tokens = {};
const eventIds = [];
const userIds = [qaAdmin.id, qaDueno.id, qaAjeno.id];

// ─── helpers de siembra ───

function crearUsuario(u, role) {
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, ?, ?, 'APPROVED', ?)")
        .run(u.id, u.username, bcrypt.hashSync('QaPagos-' + tag + '!x', 10), role, role + ' QA pagos', new Date().toISOString());
}

function crearEvento(nombre, userId) {
    const id = uuidv4();
    db.prepare("INSERT INTO events (id, user_id, name, date, location, status, has_own_db, payment_required, currency, created_at) VALUES (?, ?, ?, '2027-01-15', 'Sala QA pagos', 'ACTIVE', 1, 1, 'USD', ?)")
        .run(id, userId, nombre, new Date().toISOString());
    createEventDatabase(id);
    eventIds.push(id);
    return id;
}

function crearCategoria(eventId, nombre, capacity, price) {
    const id = uuidv4();
    getEventConnection(eventId).prepare("INSERT INTO guest_categories (id, event_id, name, color, capacity, sort_order, price, created_at) VALUES (?, ?, ?, '#00ff00', ?, 1, ?, ?)")
        .run(id, eventId, nombre, capacity, price, new Date().toISOString());
    return id;
}

function sembrarGuest(eventId, catId, nombre) {
    const id = uuidv4();
    getEventConnection(eventId).prepare("INSERT INTO guests (id, event_id, name, email, category_id, qr_token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, eventId, nombre, nombre.toLowerCase().replace(/ /g, '.') + '@test.local', catId, 'qr-' + id, new Date().toISOString());
    return id;
}

function checkoutAntiguo(evId, catId, email, nombre) {
    return request(app).post('/api/events/' + evId + '/checkout')
        .send({ name: nombre || 'Comprador QA', email: email, category_id: catId });
}

function checkoutSession(evId, catId, email, qty) {
    return request(app).post('/api/events/' + evId + '/checkout-session')
        .send({ name: 'Comprador Session', email: email, items: [{ category_id: catId, quantity: qty || 1 }] });
}

// Configura el evento Stripe simulado y dispara el webhook (firma falsa: constructEvent está mockeado)
function webhookPago(txnId, tipo) {
    StripeMock.__estado.evento = {
        id: 'evt_test_' + (++StripeMock.__estado.n),
        type: tipo || 'payment_intent.succeeded',
        data: { object: { metadata: { transaction_id: txnId } } }
    };
    return request(app).post('/api/webhooks/stripe')
        .set('stripe-signature', 'firma-de-prueba')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ simulado: true }));
}

function txnDe(id) {
    return db.prepare("SELECT * FROM transactions WHERE id = ?").get(id);
}

function guestsDeEvento(eventId) {
    return getEventConnection(eventId).prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ?").get(eventId).c;
}

function limpiarEventos() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    for (const id of eventIds) {
        try { deleteEventDatabase(id); } catch (e) {}
        for (const suffix of ['', '-wal', '-shm']) {
            try { fs.rmSync(path.join(process.env.DATA_PATH || '.', 'events', id + '.db' + suffix), { force: true }); } catch (e) {}
        }
        clean("DELETE FROM transactions WHERE event_id = ?", id);
        clean("DELETE FROM coupons WHERE event_id = ?", id);
        clean("DELETE FROM user_events WHERE event_id = ?", id);
        clean("DELETE FROM events WHERE id = ?", id);
    }
    for (const id of userIds) clean("DELETE FROM users WHERE id = ?", id);
}

beforeAll(function() {
    crearUsuario(qaAdmin, 'ADMIN');
    crearUsuario(qaDueno, 'PRODUCTOR');
    crearUsuario(qaAjeno, 'PRODUCTOR');
    tokens.admin = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
    tokens.dueno = generateToken({ userId: qaDueno.id, username: qaDueno.username, role: 'PRODUCTOR' });
    tokens.ajeno = generateToken({ userId: qaAjeno.id, username: qaAjeno.username, role: 'PRODUCTOR' });
});

afterAll(function() {
    StripeMock.__estado.evento = null;
    limpiarEventos();
});

// ═══════════════════════════════════════════════════════════════════
// R2.1 — el checkout ANTIGUO valida el aforo de la categoría
// ═══════════════════════════════════════════════════════════════════
describe('R2.1 — checkout antiguo valida aforo (agotada → rechaza sin crear transacción)', () => {
    let ev = null;
    let catLlena = null, catConHueco = null;

    test('prepara: evento con base propia, categoría agotada (2/2) y otra con hueco (1/3)', () => {
        ev = crearEvento('QA aforo checkout ' + tag, qaDueno.id);
        catLlena = crearCategoria(ev, 'VIP Llena', 2, 50);
        catConHueco = crearCategoria(ev, 'General con hueco', 3, 20);
        sembrarGuest(ev, catLlena, 'Ocupante Uno');
        sembrarGuest(ev, catLlena, 'Ocupante Dos');
        sembrarGuest(ev, catConHueco, 'Reservado Uno');
        expect(guestsDeEvento(ev)).toBe(3);
    });

    test('categoría AGOTADA → rechaza con el código/mensaje del checkout nuevo y NO crea transacción', async () => {
        const nAntes = db.prepare("SELECT COUNT(*) as c FROM transactions WHERE event_id = ?").get(ev).c;
        const res = await checkoutAntiguo(ev, catLlena, 'agotada-' + tag + '@test.local');
        // El checkout nuevo (checkout-session) responde 400 con este mismo mensaje:
        // el antiguo replica la MISMA comprobación (400 es el código equivalente al 409 sugerido).
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/No hay disponibilidad suficiente para/);
        // y NO queda transacción nueva
        const nDespues = db.prepare("SELECT COUNT(*) as c FROM transactions WHERE event_id = ?").get(ev).c;
        expect(nDespues).toBe(nAntes);
    });

    test('categoría CON HUECO → crea la transacción pendiente como siempre', async () => {
        const res = await checkoutAntiguo(ev, catConHueco, 'conhueco-' + tag + '@test.local');
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.provider).toBe('stripe');
        expect(res.body.clientSecret).toBeTruthy();
        const txn = txnDe(res.body.transactionId);
        expect(txn).toBeTruthy();
        expect(txn.status).toBe('pending');
        expect(txn.event_id).toBe(ev);
        expect(txn.guest_email).toBe('conhueco-' + tag + '@test.local');
        expect(txn.amount).toBe(20); // el precio lo fija el SERVIDOR desde la categoría
        expect(txn.provider_txn_id).toBeTruthy();
    });

    test('el checkout-session (nuevo) SIGUE rechazando el aforo igual que antes (no se cambió su comportamiento)', async () => {
        const res = await checkoutSession(ev, catLlena, 'session-agotada-' + tag + '@test.local', 1);
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/No hay disponibilidad suficiente para/);
        const resOk = await checkoutSession(ev, catConHueco, 'session-hueco-' + tag + '@test.local', 2);
        expect(resOk.status).toBe(200);
        expect(resOk.body.url).toBeTruthy();
        expect(resOk.body.transactionId).toBeTruthy();
        expect(txnDe(resOk.body.transactionId).status).toBe('pending');
    });

    test('R2.4b: el mismo comprador reutiliza su pendiente reciente (no se crean filas infinitas)', async () => {
        const email = 'dedup-' + tag + '@test.local';
        const r1 = await checkoutAntiguo(ev, catConHueco, email);
        expect(r1.status).toBe(200);
        const r2 = await checkoutAntiguo(ev, catConHueco, email);
        expect(r2.status).toBe(200);
        // misma fila: la segunda llamada NO insertó otra transacción
        expect(r2.body.transactionId).toBe(r1.body.transactionId);
        const filas = db.prepare("SELECT COUNT(*) as c FROM transactions WHERE event_id = ? AND guest_email = ?").get(ev, email).c;
        expect(filas).toBe(1);
        // y un comprador DISTINTO sí recibe su propia fila
        const r3 = await checkoutAntiguo(ev, catConHueco, 'otro-' + email);
        expect(r3.status).toBe(200);
        expect(r3.body.transactionId).not.toBe(r1.body.transactionId);
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2.3 — GET /transactions/:id con control de acceso al evento
// ═══════════════════════════════════════════════════════════════════
describe('R2.3 — GET /transactions/:id: 403 ajeno, 200 dueño, 200 ADMIN, 400 id inválido', () => {
    let ev = null, cat = null, txnId = null;

    test('prepara: transacción del evento del dueño', async () => {
        ev = crearEvento('QA acceso txn ' + tag, qaDueno.id);
        cat = crearCategoria(ev, 'Entrada', 0, 30);
        const res = await checkoutAntiguo(ev, cat, 'acceso-' + tag + '@test.local');
        expect(res.status).toBe(200);
        txnId = res.body.transactionId;
        expect(txnId).toBeTruthy();
    });

    test('PRODUCTOR ajeno al evento → 403', async () => {
        const res = await request(app).get('/api/transactions/' + txnId).set('Authorization', 'Bearer ' + tokens.ajeno);
        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/No tienes acceso a este evento/);
    });

    test('PRODUCTOR dueño del evento → 200 con la transacción', async () => {
        const res = await request(app).get('/api/transactions/' + txnId).set('Authorization', 'Bearer ' + tokens.dueno);
        expect(res.status).toBe(200);
        expect(res.body.id).toBe(txnId);
        expect(res.body.guest_email).toBe('acceso-' + tag + '@test.local');
    });

    test('ADMIN pasa siempre → 200', async () => {
        const res = await request(app).get('/api/transactions/' + txnId).set('Authorization', 'Bearer ' + tokens.admin);
        expect(res.status).toBe(200);
        expect(res.body.id).toBe(txnId);
    });

    test('R2.5 — id con formato inválido → 400 (también en el recibo)', async () => {
        const res = await request(app).get('/api/transactions/no-es-un-uuid').set('Authorization', 'Bearer ' + tokens.admin);
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/ID de transacción inválido/);
        const res2 = await request(app).get('/api/transactions/no-es-un-uuid/receipt').set('Authorization', 'Bearer ' + tokens.admin);
        expect(res2.status).toBe(400);
    });

    test('id con formato de UUID válido pero inexistente → 404', async () => {
        const fantasma = uuidv4();
        const res = await request(app).get('/api/transactions/' + fantasma).set('Authorization', 'Bearer ' + tokens.admin);
        expect(res.status).toBe(404);
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2.2 — confirmación de pago TODO-O-NADA entre maestra y base del evento
// ═══════════════════════════════════════════════════════════════════
describe('R2.2 — webhook: fallo en la base del evento y confirmaciones simultáneas', () => {
    let ev = null, cat = null, txnId = null;

    test('prepara: transacción pendiente real (checkout) en evento con base propia', async () => {
        ev = crearEvento('QA confirmacion ' + tag, qaDueno.id);
        cat = crearCategoria(ev, 'Entrada Confirmacion', 0, 40);
        const res = await checkoutAntiguo(ev, cat, 'confirm-' + tag + '@test.local');
        expect(res.status).toBe(200);
        txnId = res.body.transactionId;
        expect(txnDe(txnId).status).toBe('pending');
        expect(guestsDeEvento(ev)).toBe(0);
    });

    test('fallo en la base del EVENTO → 500 y en la MAESTRA no queda pagado (todo o nada)', async () => {
        const evConn = getEventConnection(ev);
        const origPrepare = evConn.prepare.bind(evConn);
        const spy = jest.spyOn(evConn, 'prepare').mockImplementation(function(sql) {
            if (String(sql).indexOf('INSERT INTO guests') === 0) throw new Error('FALLO FORZADO BD EVENTO (test)');
            return origPrepare(sql);
        });
        let res;
        try {
            res = await webhookPago(txnId, 'payment_intent.succeeded');
        } finally {
            spy.mockRestore();
        }
        expect(res.status).toBe(500);

        // La maestra NO marca el pago como completado y la reserva quedó devuelta a pending
        const txn = txnDe(txnId);
        expect(txn.status).toBe('pending');
        expect(txn.completed_at).toBeFalsy();
        expect(txn.guest_id).toBeFalsy();
        expect(txn.processing_started_at).toBeFalsy();

        // La base del evento quedó SIN invitados nuevos (nada a medias)
        expect(guestsDeEvento(ev)).toBe(0);
    });

    test('REINTENTO sin el fallo → se completa (la reserva devuelta permite reprocesar)', async () => {
        const res = await webhookPago(txnId, 'payment_intent.succeeded');
        expect(res.status).toBe(200);
        expect(res.body.received).toBe(true);
        const txn = txnDe(txnId);
        expect(txn.status).toBe('completed');
        expect(txn.guest_id).toBeTruthy();
        expect(guestsDeEvento(ev)).toBe(1);
    });

    test('SEGUNDA confirmación para la misma transacción → no duplica invitado ni cambia nada', async () => {
        const antes = txnDe(txnId);
        const res = await webhookPago(txnId, 'payment_intent.succeeded');
        expect(res.status).toBe(200);
        expect(res.body.received).toBe(true);
        const despues = txnDe(txnId);
        // mismo invitado, mismo completed_at, nada reescrito
        expect(despues.guest_id).toBe(antes.guest_id);
        expect(despues.completed_at).toBe(antes.completed_at);
        expect(despues.status).toBe('completed');
        expect(guestsDeEvento(ev)).toBe(1);
    });

    test('la misma confirmación por checkout.session.completed también respeta el guard', async () => {
        // transacción nueva ya completada: el webhook del otro tipo de evento no debe re-procesarla
        const res = await webhookPago(txnId, 'checkout.session.completed');
        expect(res.status).toBe(200);
        const despues = txnDe(txnId);
        expect(despues.status).toBe('completed');
        expect(guestsDeEvento(ev)).toBe(1); // ni un invitado más
    });

    test('transacción completada de una categoría con aforo: el cupón NO se consume dos veces', async () => {
        // prepara un cupón con max_uses=1 para el evento y una transacción pendiente con cupón aplicado
        const couponId = uuidv4();
        db.prepare("INSERT INTO coupons (id, event_id, code, discount_type, discount_value, max_uses, current_uses, is_active, created_at) VALUES (?, ?, UPPER(?), 'percentage', 10, 1, 0, 1, ?)")
            .run(couponId, ev, 'QAUSE' + tag, new Date().toISOString());
        const catOtra = crearCategoria(ev, 'Entrada Cupon', 0, 10);
        const res = await checkoutAntiguo(ev, catOtra, 'cupon-' + tag + '@test.local');
        expect(res.status).toBe(200);
        const txnIdCupon = res.body.transactionId;
        db.prepare("UPDATE transactions SET metadata_json = ? WHERE id = ?").run(JSON.stringify({ applied_coupon_id: couponId }), txnIdCupon);

        // dos confirmaciones seguidas con cupón en el metadata
        await webhookPago(txnIdCupon, 'payment_intent.succeeded');
        await webhookPago(txnIdCupon, 'payment_intent.succeeded');
        const usos = db.prepare("SELECT current_uses FROM coupons WHERE id = ?").get(couponId).current_uses;
        expect(usos).toBe(1); // consumido UNA sola vez
    });
});

// ═══════════════════════════════════════════════════════════════════
// R2.4 — coupons/validate pública con límite de tasa (429)
// ═══════════════════════════════════════════════════════════════════
describe('R2.4 — coupons/validate: 429 al superar el límite configurado (3 en la prueba)', () => {
    let ev = null;

    test('prepara: evento con pago', () => {
        ev = crearEvento('QA limite cupones ' + tag, qaDueno.id);
    });

    test('las 3 primeras validaciones responden 200 y la 4ª → 429', async () => {
        const validar = () => request(app).post('/api/events/' + ev + '/coupons/validate').send({ code: 'NOEXISTE' });
        expect((await validar()).status).toBe(200); // 1
        expect((await validar()).status).toBe(200); // 2
        expect((await validar()).status).toBe(200); // 3
        const res = await validar(); // 4 → supera PAYMENTS_COUPON_VALIDATE_MAX=3
        expect(res.status).toBe(429);
        expect(res.body.error).toMatch(/Demasiadas validaciones de cupón/);
    });
});
