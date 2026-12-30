/**
 * Tests integrales del backend de Check Pro
 * Cubre: auth, events, guests, public, webhooks, payments
 */
require('dotenv').config();
// v12.44.803: CERO credenciales literales en el repo (alerta GitGuardian).
// Si la BD no tiene admin, se inserta un fixture con contraseña aleatoria
// generada en runtime — los tests generan el JWT directamente, nunca
// necesitan conocer la contraseña.
const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');

(function ensureAdminFixture() {
    // Fase 6 (v12.44.820): OR IGNORE — suites paralelas sobre la misma BD podían sembrar
    // dos veces el mismo username (UNIQUE constraint → suite entera caída).
    const admin = db.prepare("SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1").get();
    if (admin) return;
    db.prepare("INSERT OR IGNORE INTO users (id, username, password, role, status, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(uuidv4(), 'ci-admin@check.local', bcrypt.hashSync(uuidv4(), 10), 'ADMIN', 'APPROVED', 'Admin de pruebas', new Date().toISOString());
})();

// ─── HELPERS ───

function createTestApp(routeModule, path = '/api') {
    const app = express();
    app.use(express.json());
    app.use(path, routeModule);
    return app;
}

function getAdminToken() {
    const admin = db.prepare("SELECT id, username, role FROM users WHERE role = 'ADMIN' LIMIT 1").get();
    if (!admin) return null;
    return generateToken({ userId: admin.id, username: admin.username, role: admin.role });
}

function getAdminUserId() {
    const admin = db.prepare("SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1").get();
    return admin ? admin.id : null;
}

// ─── AUTH ───

describe('Auth Middleware', () => {
    const { authMiddleware } = require('../src/middleware/auth');

    test('should reject requests without credentials', () => {
        const req = { headers: {}, query: {} };
        let statusCode;
        const res = { status: (c) => { statusCode = c; return res; }, json: () => {} };
        authMiddleware()(req, res, () => {});
        expect(statusCode).toBe(401);
    });

    test('should reject requests with invalid token', () => {
        const req = { headers: { authorization: 'Bearer invalid_token_xyz' }, query: {} };
        let statusCode;
        const res = { status: (c) => { statusCode = c; return res; }, json: () => {} };
        authMiddleware()(req, res, () => {});
        expect(statusCode).toBe(401);
    });

    test('should accept admin with valid JWT', () => {
        const token = getAdminToken();
        if (!token) return;
        const req = { headers: { authorization: 'Bearer ' + token } };
        let nextCalled = false;
        authMiddleware(['ADMIN'])(req, { status: () => ({ json: () => {} }) }, () => { nextCalled = true; });
        expect(nextCalled).toBe(true);
    });

    test('should reject non-admin for admin-only route', () => {
        const productor = db.prepare("SELECT id, username, role FROM users WHERE role = 'PRODUCTOR' LIMIT 1").get();
        if (!productor) return;
        const token = generateToken({ userId: productor.id, username: productor.username, role: productor.role });
        const req = { headers: { authorization: 'Bearer ' + token } };
        let statusCode;
        const res = { status: (c) => { statusCode = c; return res; }, json: () => {} };
        authMiddleware(['ADMIN'])(req, res, () => {});
        expect(statusCode).toBe(403);
    });
});

// ─── DATABASE ───

describe('Database', () => {
    test('should have required tables', () => {
        const tables = ['users', 'events', 'guests', 'groups', 'webhooks', 'transactions', 'guest_categories', 'settings'];
        tables.forEach(t => {
            const row = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(t);
            expect(row).toBeDefined();
        });
    });

    test('should have admin user', () => {
        const admin = db.prepare("SELECT * FROM users WHERE role = 'ADMIN' LIMIT 1").get();
        expect(admin).toBeDefined();
        expect(admin.status).toBe('APPROVED');
    });
});

// ─── PUBLIC ROUTES ───

describe('Public Routes', () => {
    const publicRoutes = require('../src/routes/public.routes');
    const app = createTestApp(publicRoutes);

    test('GET /api/event/:id returns 404 for invalid event', async () => {
        const res = await request(app).get('/api/event/invalid-id-12345');
        expect([400, 404]).toContain(res.status);
    });

    test('captcha module exports functions', () => {
        const captcha = require('../src/security/captcha');
        expect(typeof captcha.generateCaptcha).toBe('function');
        expect(typeof captcha.verifyCaptcha).toBe('function');
    });

    test('POST /api/public-register rejects without required fields', async () => {
        const res = await request(app).post('/api/public-register').send({});
        expect(res.status).toBe(400);
        expect(res.body).toHaveProperty('error');
    });

    test('POST /api/public-register rejects with invalid event', async () => {
        const res = await request(app).post('/api/public-register').send({
            event_id: 'nonexistent',
            name: 'Test User',
            email: 'test@example.com'
        });
        expect(res.status).toBe(400);
    });
});

// ─── EVENTS ROUTES ───

describe('Events Routes', () => {
    const eventsRoutes = require('../src/routes/events.routes');
    const app = createTestApp(eventsRoutes, '/api/events');

    test('GET /api/events returns 401 without auth', async () => {
        const res = await request(app).get('/api/events');
        expect(res.status).toBe(401);
    });

    test('GET /api/events returns list for admin', async () => {
        const adminToken = getAdminToken();
        if (!adminToken) return;
        const res = await request(app).get('/api/events').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
    });

    test('event has required fields', () => {
        const event = db.prepare("SELECT id, name, date, status FROM events LIMIT 1").get();
        if (!event) return;
        expect(event).toHaveProperty('id');
        expect(event).toHaveProperty('name');
        expect(event).toHaveProperty('status');
    });
});

// ─── GUESTS ROUTES ───

describe('Guests Routes', () => {
    const guestsRoutes = require('../src/routes/guests.routes');
    const app = createTestApp(guestsRoutes, '/api/guests');

    test('GET /api/guests/by-id/:id returns 404 for invalid guest', async () => {
        const res = await request(app).get('/api/guests/by-id/invalid-id');
        expect([400, 404]).toContain(res.status);
    });

    test('GET /api/guests/:eventId/categories returns 401 without auth', async () => {
        const res = await request(app).get('/api/guests/some-event/categories');
        expect(res.status).toBe(401);
    });

    test('guest has required fields', () => {
        const guest = db.prepare("SELECT id, event_id, name, email FROM guests LIMIT 1").get();
        if (!guest) return;
        expect(guest).toHaveProperty('id');
        expect(guest).toHaveProperty('event_id');
        expect(guest).toHaveProperty('name');
        expect(guest).toHaveProperty('email');
    });
});

// ─── WEBHOOKS ───

describe('Webhooks Routes', () => {
    const webhooksRoutes = require('../src/routes/webhooks.routes');
    const app = createTestApp(webhooksRoutes, '/api/webhooks');

    test('GET /api/webhooks returns 401 without auth', async () => {
        const res = await request(app).get('/api/webhooks');
        expect(res.status).toBe(401);
    });

    test('GET /api/webhooks/events/available returns events list', async () => {
        const adminToken = getAdminToken();
        if (!adminToken) return;
        const res = await request(app).get('/api/webhooks/events/available').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('events');
        expect(typeof res.body.events).toBe('object');
    });

    test('POST /api/webhooks validates required fields', async () => {
        const adminToken = getAdminToken();
        if (!adminToken) return;
        const res = await request(app).post('/api/webhooks').set('Authorization', 'Bearer ' + adminToken).send({ name: 'test' });
        expect(res.status).toBe(400);
    });

    test('full webhook CRUD flow', async () => {
        const adminToken = getAdminToken();
        if (!adminToken) return;

        // Create
        const createRes = await request(app).post('/api/webhooks').set('Authorization', 'Bearer ' + adminToken).send({
            name: 'Test Webhook',
            url: 'https://example.com/webhook',
            events: ['guest.created', 'guest.checked_in']
        });
        expect(createRes.status).toBe(201);
        expect(createRes.body).toHaveProperty('id');
        const webhookId = createRes.body.id;

        // Get by ID
        const getRes = await request(app).get('/api/webhooks/' + webhookId).set('Authorization', 'Bearer ' + adminToken);
        expect(getRes.status).toBe(200);
        expect(getRes.body.name).toBe('Test Webhook');

        // Update
        const putRes = await request(app).put('/api/webhooks/' + webhookId).set('Authorization', 'Bearer ' + adminToken).send({ name: 'Updated Webhook' });
        expect(putRes.status).toBe(200);
        expect(putRes.body.name).toBe('Updated Webhook');

        // List all
        const listRes = await request(app).get('/api/webhooks').set('Authorization', 'Bearer ' + adminToken);
        expect(listRes.status).toBe(200);
        expect(Array.isArray(listRes.body)).toBe(true);

        // Delete
        const delRes = await request(app).delete('/api/webhooks/' + webhookId).set('Authorization', 'Bearer ' + adminToken);
        expect(delRes.status).toBe(204);
    });
});

// ─── WEBHOOK LOGS ───

describe('Webhook Logs', () => {
    const { logWebhookDelivery, getWebhookLogs } = require('../src/utils/webhooks');

    test('logWebhookDelivery handles FK constraint gracefully', () => {
        const logId = logWebhookDelivery('test-webhook-id', 'guest.created', 'https://example.com', '{"test":true}', 200, '{"ok":true}', 150, true);
        // FK constraint fails because no webhooks table has test-webhook-id, returns null
        expect(logId).toBeNull();
    });
});

// ─── WEBHOOK UTILS ───

describe('Webhook Utils', () => {
    const { generateSecret, signPayload, WEBHOOK_EVENTS } = require('../src/utils/webhooks');

    test('generateSecret returns 64-char hex string', () => {
        const secret = generateSecret();
        expect(secret).toMatch(/^[a-f0-9]{64}$/);
    });

    test('signPayload creates HMAC signature', () => {
        const secret = generateSecret();
        const signature = signPayload({ test: true }, secret);
        expect(signature).toMatch(/^[a-f0-9]{64}$/);
        // Same payload should produce same signature
        const sig2 = signPayload({ test: true }, secret);
        expect(signature).toBe(sig2);
    });

    test('WEBHOOK_EVENTS defines all event types', () => {
        expect(WEBHOOK_EVENTS).toHaveProperty('GUEST_CREATED');
        expect(WEBHOOK_EVENTS).toHaveProperty('EVENT_CREATED');
        expect(WEBHOOK_EVENTS).toHaveProperty('PAYMENT_COMPLETED');
        expect(WEBHOOK_EVENTS).toHaveProperty('SURVEY_SUBMITTED');
        expect(Object.keys(WEBHOOK_EVENTS).length).toBeGreaterThanOrEqual(14);
    });
});

// ─── VALIDATION ───

describe('Validation Schemas', () => {
    const { schemas, validate } = require('../src/security/validation');

    test('schemas should have login schema', () => {
        expect(schemas).toHaveProperty('login');
    });

    test('validate rejects invalid login', () => {
        const result = validate(schemas.login, {});
        expect(result.valid).toBe(false);
    });

    test('validate accepts valid login', () => {
        const result = validate(schemas.login, { username: 'admin', password: '123456' });
        expect(result.valid).toBe(true);
    });
});

// ─── HELPERS ───

describe('Helpers', () => {
    const { getValidId, castId } = require('../src/utils/helpers');

    test('getValidId returns a UUID for a valid table', () => {
        const id = getValidId('events');
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
    });

    test('castId returns falsy for undefined', () => {
        expect(castId('events', undefined)).toBeFalsy();
        expect(castId('events', null)).toBeFalsy();
    });

    test('castId returns the ID if valid', () => {
        const id = getValidId('events');
        expect(castId('events', id)).toBe(id);
    });
});

// ─── PAYMENTS ───

describe('Payments Routes', () => {
    const { router: paymentsRoutes } = require('../src/routes/payments.routes');
    const app = createTestApp(paymentsRoutes);

    test('POST /api/events/:id/checkout returns 404 for invalid event', async () => {
        const res = await request(app).post('/api/events/nonexistent/checkout').send({
            name: 'Test', email: 'test@test.com', category_id: 'cat1'
        });
        expect(res.status).toBe(404);
    });

    test('GET /api/events/:id/transactions returns 401 without auth', async () => {
        const res = await request(app).get('/api/events/some-event/transactions');
        expect(res.status).toBe(401);
    });

    test('transactions table schema is correct', () => {
        const txn = db.prepare("PRAGMA table_info(transactions)").all();
        const colNames = txn.map(c => c.name);
        expect(colNames).toContain('id');
        expect(colNames).toContain('event_id');
        expect(colNames).toContain('amount');
        expect(colNames).toContain('status');
        expect(colNames).toContain('provider');
        expect(colNames).toContain('provider_txn_id');
    });
});

// ─── SESSIONS ───

describe('Sessions', () => {
    test('sessions table exists', () => {
        const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sessions'").get();
        expect(table).toBeDefined();
    });

    test('guest_categories table has price column', () => {
        const cols = db.prepare("PRAGMA table_info(guest_categories)").all();
        const colNames = cols.map(c => c.name);
        expect(colNames).toContain('price');
    });

    test('events table has payment_required column', () => {
        const cols = db.prepare("PRAGMA table_info(events)").all();
        const colNames = cols.map(c => c.name);
        expect(colNames).toContain('payment_required');
        expect(colNames).toContain('currency');
    });
});

// ─── RAFELES ───

describe('Raffles', () => {
    test('raffles table exists', () => {
        const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='raffles'").get();
        expect(table).toBeDefined();
    });

    test('raffle_spins table exists with lead_json column', () => {
        const cols = db.prepare("PRAGMA table_info(raffle_spins)").all();
        const colNames = cols.map(c => c.name);
        expect(colNames).toContain('lead_json');
    });
});

// ─── PUBLIC QR ENDPOINTS ───

describe('Public QR Endpoints', () => {
    const publicRoutes = require('../src/routes/public.routes');
    const app = createTestApp(publicRoutes);

    test('GET /api/event/:id/qr returns 400 for invalid event', async () => {
        const res = await request(app).get('/api/event/invalid-id/qr');
        expect([400, 404]).toContain(res.status);
    });

    test('GET /api/guests/qr/:id returns 404 for invalid guest', async () => {
        const res = await request(app).get('/api/guests/qr/nonexistent-guest');
        expect(res.status).toBe(404);
    });

    test('GET /api/portal/:id returns 400 for invalid guest', async () => {
        const res = await request(app).get('/api/portal/nonexistent-guest');
        expect([400, 404]).toContain(res.status);
    });
});

// ─── AUTH ROUTES ───

describe('Auth Routes', () => {
    const authRoutes = require('../src/routes/auth.routes');
    const app = createTestApp(authRoutes);

    test('POST /api/login rejects empty body', async () => {
        const res = await request(app).post('/api/login').send({});
        expect(res.status).toBe(400);
        expect(res.body).toHaveProperty('error');
    });

    test('POST /api/login rejects invalid credentials', async () => {
        const res = await request(app).post('/api/login').send({ username: 'nonexistent@test.com', password: 'wrong' });
        expect(res.status).toBe(401);
    });

    test('GET /api/me returns 401 without auth', async () => {
        const res = await request(app).get('/api/me');
        expect(res.status).toBe(401);
    });
});

// ─── USERS ROUTES ───

describe('Users Routes', () => {
    const usersRoutes = require('../src/routes/users.routes');
    const app = createTestApp(usersRoutes, '/api/users');

    test('GET /api/users returns 401 without auth', async () => {
        const res = await request(app).get('/api/users');
        expect(res.status).toBe(401);
    });

    test('GET /api/users/:id returns 401 without auth', async () => {
        const res = await request(app).get('/api/users/some-id');
        expect(res.status).toBe(401);
    });
});

// ─── VENUES ROUTES ───

describe('Venues Routes', () => {
    const venuesRoutes = require('../src/routes/venues.routes');
    const app = createTestApp(venuesRoutes, '/api/venues');

    test('GET /api/venues returns 401 without auth', async () => {
        const res = await request(app).get('/api/venues');
        expect(res.status).toBe(401);
    });
});

// ─── SESSIONS ROUTES ───

describe('Sessions Routes', () => {
    const sessionsRoutes = require('../src/routes/sessions.routes');
    const app = createTestApp(sessionsRoutes, '/api/sessions');

    test('GET /api/sessions/:eventId returns 401 without auth', async () => {
        const res = await request(app).get('/api/sessions/any-event');
        expect(res.status).toBe(401);
    });
});

// ─── GROUPS ROUTES ───

describe('Groups Routes', () => {
    const groupsRoutes = require('../src/routes/groups.routes');
    const app = createTestApp(groupsRoutes, '/api/groups');

    test('GET /api/groups returns 401 without auth', async () => {
        const res = await request(app).get('/api/groups');
        expect(res.status).toBe(401);
    });
});

// ─── VERSION ROUTES ───

describe('Version Routes', () => {
    const versionRoutes = require('../src/routes/version.routes');
    const app = createTestApp(versionRoutes);

    test('GET /api/app-version returns version object', async () => {
        const res = await request(app).get('/api/app-version');
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('version');
        expect(typeof res.body.version).toBe('string');
    });

    test('GET /api/health returns ok', async () => {
        const res = await request(app).get('/api/health');
        expect(res.status).toBe(200);
        expect(res.body.status).toBe('ok');
    });
});

// ─── SURVEYS ROUTES ───

describe('Surveys Routes', () => {
    const surveysRoutes = require('../src/routes/surveys.routes');
    const app = createTestApp(surveysRoutes, '/api/events');

    test('GET /api/events/:id/templates returns 401 without auth', async () => {
        const res = await request(app).get('/api/events/any-event/templates');
        expect(res.status).toBe(401);
    });
});

// ─── RAFELES ROUTES ───

describe('Raffles Routes', () => {
    const rafflesRoutes = require('../src/routes/raffles.routes');
    const app = createTestApp(rafflesRoutes, '/api/raffles');

    test('GET /api/raffles/events/:id/raffles returns 401 without auth', async () => {
        const res = await request(app).get('/api/raffles/events/any-event/raffles');
        expect(res.status).toBe(401);
    });

    test('GET /api/raffles/:id/public returns 404 for nonexistent', async () => {
        const res = await request(app).get('/api/raffles/nonexistent-id/public');
        expect(res.status).toBe(404);
    });
});

// ─── RULETAS: PESOS + QR + CSV (v12.44.821) ───

describe('Raffles QR/CSV Routes (v12.44.821)', () => {
    const rafflesRoutes = require('../src/routes/raffles.routes');
    const app = createTestApp(rafflesRoutes, '/api/raffles');
    let raffleId = null;
    let eventId = null;

    test('creates raffle and saves participants with weights', async () => {
        const token = getAdminToken();
        expect(token).toBeTruthy();
        // evento real (FK events.event_id → ON)
        eventId = uuidv4();
        db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, ?, 'ACTIVE', ?)")
          .run(eventId, getAdminUserId(), 'Evento Ruletas Test', new Date().toISOString().slice(0, 10), new Date().toISOString());

        const created = await request(app)
            .post(`/api/raffles/events/${eventId}/raffles`)
            .set('Authorization', `Bearer ${token}`)
            .send({ name: 'Ruleta Pesos Test' });
        expect(created.status).toBeLessThan(500);
        raffleId = created.body.id;
        expect(raffleId).toBeDefined();

        const batch = await request(app)
            .post(`/api/raffles/${raffleId}/participants/batch`)
            .set('Authorization', `Bearer ${token}`)
            .send({ participants: [
                { name: 'Ana' },
                { name: 'Beto' },
                { name: 'Cami' },
                { name: 'Dani' }
            ] });
        expect(batch.status).toBe(200);
        expect(batch.body.added).toBe(4);

        const parts = await request(app)
            .get(`/api/raffles/${raffleId}/participants`)
            .set('Authorization', `Bearer ${token}`);
        expect(parts.status).toBe(200);
        expect(parts.body.map(p => p.name)).toEqual(['Ana', 'Beto', 'Cami', 'Dani']);
    });

    test('public endpoint returns participants and event_id', async () => {
        const res = await request(app).get(`/api/raffles/${raffleId}/public`);
        expect(res.status).toBe(200);
        expect(res.body.participants).toEqual(['Ana', 'Beto', 'Cami', 'Dani']);
        expect(res.body.event_id).toBe(eventId);
    });

    test('QR endpoint returns PNG image', async () => {
        const res = await request(app).get(`/api/raffles/${raffleId}/qr?size=200`);
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('image/png');
        expect(res.body.length).toBeGreaterThan(100);
    });

    test('export-csv returns CSV with participants and records', async () => {
        // crear un lead primero para que el CSV lo incluya
        await request(app)
            .post(`/api/raffles/${raffleId}/spin-with-lead`)
            .send({ winnerName: '___lead___', name: 'Lead CSV', email: 'csv@test.com' });
        const res = await request(app)
            .get(`/api/raffles/${raffleId}/export-csv`)
            .set('Authorization', `Bearer ${getAdminToken()}`);
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/csv');
        expect(res.text).toContain('tipo,nombre,email,telefono,fuente,fecha');
        expect(res.text).toContain('participante,Ana');
        expect(res.text).toContain('registro,Lead CSV');
    });

    test('export-csv returns 401 without auth', async () => {
        const res = await request(app).get(`/api/raffles/${raffleId}/export-csv`);
        expect(res.status).toBe(401);
    });

    test('stats includes leads count', async () => {
        await request(app)
            .post(`/api/raffles/${raffleId}/spin-with-lead`)
            .send({ winnerName: '___lead___', name: 'Lead Test', email: 'lead@test.com' });
        const res = await request(app).get(`/api/raffles/${raffleId}/stats`);
        expect(res.status).toBe(200);
        expect(typeof res.body.leads).toBe('number');
        expect(res.body.leads).toBeGreaterThanOrEqual(1);
    });

    afterAll(async () => {
        if (raffleId) {
            const token = getAdminToken();
            await request(app).delete(`/api/raffles/${raffleId}`).set('Authorization', `Bearer ${token}`);
        }
        if (eventId) {
            db.prepare("DELETE FROM events WHERE id = ?").run(eventId);
        }
    });
});

// ─── CLIENTS ROUTES ───

describe('Clients Routes', () => {
    const clientsRoutes = require('../src/routes/clients.routes');
    const app = createTestApp(clientsRoutes, '/api/clients');

    test('GET /api/clients returns 401 without auth', async () => {
        const res = await request(app).get('/api/clients');
        expect(res.status).toBe(401);
    });
});

// ─── USERS ROUTES (more tests) ───

describe('Users Routes Extended', () => {
    const usersRoutes = require('../src/routes/users.routes');
    const app = createTestApp(usersRoutes, '/api/users');

    test('GET /api/users returns 401 without auth', async () => {
        const res = await request(app).get('/api/users');
        expect(res.status).toBe(401);
    });
});

// ─── GROUPS ROUTES ───

describe('Groups Routes', () => {
    const groupsRoutes = require('../src/routes/groups.routes');
    const app = createTestApp(groupsRoutes, '/api/groups');

    test('GET /api/groups returns 401 without auth', async () => {
        const res = await request(app).get('/api/groups');
        expect(res.status).toBe(401);
    });
});

// ─── TENANTS ROUTES ───

describe('Tenants Routes', () => {
    const tenantsRoutes = require('../src/routes/tenants.routes');
    const app = createTestApp(tenantsRoutes);

    test('GET /api/tenant/:slug returns 404 for nonexistent', async () => {
        const res = await request(app).get('/api/tenant/nonexistent-slug-xyz');
        expect(res.status).toBe(404);
    });
});

// ─── AUTOMATION ROUTES ───

describe('Automation Routes', () => {
    const automationRoutes = require('../src/routes/automation.routes');
    const app = createTestApp(automationRoutes, '/api');

    test('GET /api/events/:eventId/automation returns 401 without auth', async () => {
        const res = await request(app).get('/api/events/any-event/automation');
        expect(res.status).toBe(401);
    });

    test('GET /api/automation/options returns available triggers', async () => {
        const adminToken = getAdminToken();
        if (!adminToken) return;
        const res = await request(app).get('/api/automation/options').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('triggers');
        expect(res.body).toHaveProperty('actions');
    });
});

// ─── PROPOSALS ROUTES ───

describe('Proposals Routes', () => {
    const proposalsRoutes = require('../src/routes/proposals.routes');
    const app = createTestApp(proposalsRoutes, '/api');

    test('GET /api/events/:id/proposals returns array', async () => {
        const res = await request(app).get('/api/events/any-event/proposals');
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
    });

    test('POST /api/events/:id/proposals rejects empty body', async () => {
        const res = await request(app).post('/api/events/any-event/proposals').send({});
        expect(res.status).toBe(400);
    });
});

// ─── DATABASE TABLES SCHEMA ───

describe('Database Schema - Recent Tables', () => {
    test('tenants table exists', () => {
        const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tenants'").get();
        expect(t).toBeDefined();
    });

    test('automation_rules table exists', () => {
        const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='automation_rules'").get();
        expect(t).toBeDefined();
    });

    test('proposals table exists', () => {
        const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='proposals'").get();
        expect(t).toBeDefined();
    });

    test('budgets table exists', () => {
        const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='budgets'").get();
        expect(t).toBeDefined();
    });

    test('speakers table exists', () => {
        const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='speakers'").get();
        expect(t).toBeDefined();
    });

    test('guests has otp_code column', () => {
        const cols = db.prepare("PRAGMA table_info(guests)").all();
        const names = cols.map(c => c.name);
        expect(names).toContain('otp_code');
    });

    test('events has video_conference_url column', () => {
        const cols = db.prepare("PRAGMA table_info(events)").all();
        const names = cols.map(c => c.name);
        expect(names).toContain('video_conference_url');
    });
});

// ─── DEPLOY WEBHOOK (C6-14) ───

describe('Deploy Webhook', () => {
    const deployRoutes = require('../src/routes/deploy.routes');
    const crypto = require('crypto');

    function createDeployApp() {
        const app = express();
        app.use('/api/deploy/webhook', express.raw({ type: 'application/json' }));
        app.use('/api', deployRoutes);
        return app;
    }

    function signPayload(payload, secret) {
        return 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');
    }

    test('deploy_logs table exists', () => {
        const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='deploy_logs'").get();
        expect(t).toBeDefined();
    });

    // v12.44.859 (Fase 4): sin DEPLOY_WEBHOOK_SECRET el webhook está desactivado en el servidor y responde
    // 503 (no 401: un 401 hacía creer a quien llama que su secreto estaba mal).
    test('POST /api/deploy/webhook responde 503 cuando el webhook está desactivado en este servidor', async () => {
        const oldSecret = process.env.DEPLOY_WEBHOOK_SECRET;
        delete process.env.DEPLOY_WEBHOOK_SECRET;
        try {
            const app = createDeployApp();
            const res = await request(app)
                .post('/api/deploy/webhook')
                .set('content-type', 'application/json')
                .send(JSON.stringify({ ref: 'refs/heads/main' }));
            expect(res.status).toBe(503);
        } finally {
            if (oldSecret !== undefined) process.env.DEPLOY_WEBHOOK_SECRET = oldSecret;
        }
    });

    test('POST /api/deploy/webhook returns 401 without valid signature', async () => {
        // v12.44.859: con el webhook ACTIVADO (secreto configurado), una firma que no vale sigue dando 401
        const oldSecret = process.env.DEPLOY_WEBHOOK_SECRET;
        process.env.DEPLOY_WEBHOOK_SECRET = 'test-secret-firma-invalida';
        try {
            const app = createDeployApp();
            const res = await request(app)
                .post('/api/deploy/webhook')
                .set('content-type', 'application/json')
                .send(JSON.stringify({ ref: 'refs/heads/main' }));
            expect(res.status).toBe(401);
        } finally {
            if (oldSecret === undefined) delete process.env.DEPLOY_WEBHOOK_SECRET; else process.env.DEPLOY_WEBHOOK_SECRET = oldSecret;
        }
    });

    test('POST /api/deploy/webhook logs deploy and returns ok', async () => {
        const secret = 'test-secret-123';
        const oldSecret = process.env.DEPLOY_WEBHOOK_SECRET;
        process.env.DEPLOY_WEBHOOK_SECRET = secret;

        const app = createDeployApp();
        const payload = JSON.stringify({
            ref: 'refs/heads/main',
            repository: { full_name: 'carlosh7/check' },
            head_commit: { id: 'abc123', committer: { name: 'Test User' } }
        });
        const signature = signPayload(payload, secret);

        const res = await request(app)
            .post('/api/deploy/webhook')
            .set('content-type', 'application/json')
            .set('x-hub-signature-256', signature)
            .set('x-github-event', 'push')
            .send(payload);

        expect(res.status).toBe(200);
        expect(res.body.ok).toBe(true);

        // Verify log was created
        const log = db.prepare("SELECT * FROM deploy_logs ORDER BY created_at DESC LIMIT 1").get();
        expect(log).toBeDefined();
        expect(log.repository).toBe('carlosh7/check');
        expect(log.ref).toBe('refs/heads/main');

        process.env.DEPLOY_WEBHOOK_SECRET = oldSecret;
    });

    test('POST /api/deploy/webhook skips non-main branch', async () => {
        const secret = 'test-secret-456';
        const oldSecret = process.env.DEPLOY_WEBHOOK_SECRET;
        process.env.DEPLOY_WEBHOOK_SECRET = secret;

        const app = createDeployApp();
        const payload = JSON.stringify({
            ref: 'refs/heads/develop',
            repository: { full_name: 'carlosh7/check' },
            head_commit: { id: 'def456', committer: { name: 'Dev User' } }
        });
        const signature = signPayload(payload, secret);

        const res = await request(app)
            .post('/api/deploy/webhook')
            .set('content-type', 'application/json')
            .set('x-hub-signature-256', signature)
            .send(payload);

        expect(res.status).toBe(200);
        expect(res.body.status).toBe('skipped');

        process.env.DEPLOY_WEBHOOK_SECRET = oldSecret;
    });
});

// ─── ENCRYPTION (C6-17) ───

describe('Encryption', () => {
    const { encrypt, decrypt, encryptPassword, decryptPassword, isEncrypted, getStatus } = require('../src/security/encryption');

    beforeAll(() => {
        process.env.ENCRYPTION_KEY = 'test-encryption-key-32bytes!';
    });

    afterAll(() => {
        delete process.env.ENCRYPTION_KEY;
    });

    test('encrypt and decrypt roundtrip', () => {
        const plaintext = 'my-smtp-password-123';
        const encrypted = encrypt(plaintext);
        expect(encrypted).not.toBe(plaintext);
        expect(encrypted.startsWith('$aes-gcm$')).toBe(true);
        const decrypted = decrypt(encrypted);
        expect(decrypted).toBe(plaintext);
    });

    test('decrypt returns plaintext if not encrypted', () => {
        expect(decrypt('plain-password')).toBe('plain-password');
    });

    test('decrypt returns null/undefined as-is', () => {
        expect(decrypt(null)).toBeNull();
        expect(decrypt(undefined)).toBeUndefined();
    });

    test('encryptPassword skips empty and ***', () => {
        expect(encryptPassword('')).toBe('');
        expect(encryptPassword('***')).toBe('***');
    });

    test('encryptPassword falls back to plaintext when no key', () => {
        delete process.env.ENCRYPTION_KEY;
        expect(encryptPassword('test')).toBe('test');
        process.env.ENCRYPTION_KEY = 'test-encryption-key-32bytes!';
    });

    test('isEncrypted detects prefix', () => {
        expect(isEncrypted('$aes-gcm$abc.def.ghi')).toBe(true);
        expect(isEncrypted('plain')).toBe(false);
        expect(isEncrypted(null)).toBe(false);
    });

    test('getStatus returns correct state', () => {
        const status = getStatus();
        expect(status.enabled).toBe(true);
        expect(status.algorithm).toBe('aes-256-gcm');
    });

    test('encryptPassword integration with email routes', () => {
        const original = 'my-real-smtp-pass';
        const encrypted = encryptPassword(original);
        expect(isEncrypted(encrypted)).toBe(true);
        const decrypted = decryptPassword(encrypted);
        expect(decrypted).toBe(original);
    });
});

describe('Encryption Status Endpoint', () => {
    const deployRoutes = require('../src/routes/deploy.routes');

    function createApp() {
        const app = express();
        app.use(express.json());
        app.use('/api', deployRoutes);
        return app;
    }

    test('GET /api/deploy/encryption-status returns status', async () => {
        process.env.ENCRYPTION_KEY = 'test-encryption-key-32bytes!';
        const adminToken = getAdminToken();
        if (!adminToken) return;
        const app = createApp();
        const res = await request(app).get('/api/deploy/encryption-status').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body.enabled).toBe(true);
        expect(res.body.algorithm).toBe('aes-256-gcm');
        delete process.env.ENCRYPTION_KEY;
    });
});

// ─── CHANGE LOG (C6-06) ───

describe('Change Log / Undo-Redo', () => {
    const { logChange, getChanges, undoChange, redoChange } = require('../src/utils/change-log');
    const { getEventDb } = require('../src/utils/event-db');
    let changeId;
    // v12.44.856 (auditoría 2026-12-28, A1): el deshacer ya no solo mueve un indicador — restaura el dato
    // de verdad, así que el cambio tiene que ser de un invitado REAL. Antes esta prueba deshacía el
    // check-in de un id inventado y pasaba porque el deshacer antiguo no tocaba nada.
    const ctx = { eventId: null, guestId: null };

    afterAll(() => {
        const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
        if (changeId) clean("DELETE FROM change_log WHERE id = ?", changeId);
        if (ctx.eventId && ctx.guestId) {
            clean("DELETE FROM change_log WHERE event_id = ? AND entity_id = ?", ctx.eventId, ctx.guestId); // las entradas undo/redo
            try { getEventDb(ctx.eventId).prepare("DELETE FROM guests WHERE id = ?").run(ctx.guestId); } catch (e) {}
        }
    });

    test('change_log table exists', () => {
        const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='change_log'").get();
        expect(t).toBeDefined();
    });

    test('logChange creates a change entry', () => {
        const event = db.prepare("SELECT id FROM events LIMIT 1").get();
        if (!event) return;
        const conn = getEventDb(event.id);
        ctx.eventId = event.id;
        ctx.guestId = require('uuid').v4();
        conn.prepare("INSERT INTO guests (id, event_id, name, qr_token, checked_in, created_at) VALUES (?, ?, 'QA undo backend', ?, 1, ?)")
            .run(ctx.guestId, event.id, 'qr-' + ctx.guestId, new Date().toISOString());
        changeId = logChange(event.id, 'guest', ctx.guestId, 'checked_in', 'checked_in', '0', '1', 'test-user');
        expect(changeId).toBeDefined();
        const saved = db.prepare("SELECT * FROM change_log WHERE id = ?").get(changeId);
        expect(saved).toBeDefined();
        expect(saved.action).toBe('checked_in');
        expect(saved.undone).toBe(0);
    });

    test('getChanges returns changes for event', () => {
        const event = db.prepare("SELECT id FROM events LIMIT 1").get();
        if (!event) return;
        const changes = getChanges(event.id);
        expect(Array.isArray(changes)).toBe(true);
        expect(changes.length).toBeGreaterThan(0);
    });

    test('undoChange marks as undone', () => {
        if (!changeId) return;
        const result = undoChange(changeId);
        expect(result.success).toBe(true);
        const saved = db.prepare("SELECT * FROM change_log WHERE id = ?").get(changeId);
        expect(saved.undone).toBe(1);
        // y la entrada del invitado quedó deshecha de verdad
        expect(getEventDb(ctx.eventId).prepare("SELECT checked_in FROM guests WHERE id = ?").get(ctx.guestId).checked_in).toBe(0);
    });

    test('redoChange restores undone status', () => {
        if (!changeId) return;
        const result = redoChange(changeId);
        expect(result.success).toBe(true);
        const saved = db.prepare("SELECT * FROM change_log WHERE id = ?").get(changeId);
        expect(saved.undone).toBe(0);
        expect(getEventDb(ctx.eventId).prepare("SELECT checked_in FROM guests WHERE id = ?").get(ctx.guestId).checked_in).toBe(1);
    });

    test('undoChange of a guest that no longer exists answers 404 (nothing to restore)', () => {
        const event = db.prepare("SELECT id FROM events LIMIT 1").get();
        if (!event) return;
        const id = logChange(event.id, 'guest', 'test-guest-id', 'checked_in', 'checked_in', '0', '1', 'test-user');
        try {
            const result = undoChange(id);
            expect(result.error).toBeDefined();
            expect(result.status).toBe(404);
            expect(db.prepare("SELECT undone FROM change_log WHERE id = ?").get(id).undone).toBe(0); // no se marca como deshecho
        } finally {
            try { db.prepare("DELETE FROM change_log WHERE id = ?", id); } catch (e) {}
        }
    });

    test('undoChange returns error for non-existent change', () => {
        const result = undoChange('non-existent-id');
        expect(result.error).toBeDefined();
    });
});

// ─── INTEGRATION TESTS (C7-02) ───

describe('Integration: Full Event Flow', () => {
    const eventsRoutes = require('../src/routes/events.routes');
    const guestsRoutes = require('../src/routes/guests.routes');

    function createApp(module, path) {
        const app = express();
        app.use(express.json());
        app.use(path || '/api', module);
        return app;
    }

    test('create event then add guest then check-in', async () => {
        const adminToken = getAdminToken();
        if (!adminToken) return;

        // Create event
        const evApp = createApp(eventsRoutes, '/api/events');
        const evRes = await request(evApp)
            .post('/api/events')
            .set('Authorization', 'Bearer ' + adminToken)
            .send({ name: 'Integration Test Event', date: '2026-12-31', location: 'Test Location' });
        expect([200, 201]).toContain(evRes.status);
        const eventId = evRes.body.eventId || evRes.body.id;
        expect(eventId).toBeDefined();

        // Add guest via attendance endpoint
        const attRes = await request(evApp)
            .post(`/api/events/${eventId}/attendance`)
            .set('Authorization', 'Bearer ' + adminToken)
            .send({ name: 'Integration Guest', email: 'integration@test.com' });
        expect([200, 201]).toContain(attRes.status);

        // List guests to verify
        const listRes = await request(evApp)
            .get(`/api/events/${eventId}/attendance`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(listRes.status).toBe(200);
        expect(Array.isArray(listRes.body)).toBe(true);

        // Find our guest
        const guest = listRes.body.find(g => g.client_email === 'integration@test.com');
        expect(guest).toBeDefined();
        expect(guest.client_name).toBe('Integration Guest');

        // v12.44.859 (Fase 4, suite autosuficiente): el evento nace con base propia y su archivo quedaba
        // huérfano en <DATA_PATH>/events. Se borra por la API real (retira la fila y el archivo).
        const borrado = await request(evApp)
            .delete(`/api/events/${eventId}`)
            .set('Authorization', 'Bearer ' + adminToken);
        expect([200, 204]).toContain(borrado.status);
    });
});

describe('Integration: API Key Flow', () => {
    const apikeysRoutes = require('../src/routes/apikeys.routes');

    function createApp() {
        const app = express();
        app.use(express.json());
        app.use('/', apikeysRoutes);
        return app;
    }

    test('create API key then use it to access public API', async () => {
        const adminToken = getAdminToken();
        if (!adminToken) return;

        // Create API key
        const app = createApp();
        const createRes = await request(app)
            .post('/api/api-keys')
            .set('Authorization', 'Bearer ' + adminToken)
            .send({ name: 'Integration Test Key', scopes: ['events:read'] });
        expect(createRes.status).toBe(200);
        expect(createRes.body.key).toMatch(/^ck_/);
        const apiKey = createRes.body.key;

        // v12.44.844: una clave SIN scopes no pasa endpoints con scope requerido
        const noScopeRes = await request(app)
            .post('/api/api-keys')
            .set('Authorization', 'Bearer ' + adminToken)
            .send({ name: 'Key sin scopes', scopes: [] });
        expect(noScopeRes.status).toBe(200);
        const deniedRes = await request(app)
            .get('/api/v1/events')
            .set('x-api-key', noScopeRes.body.key);
        expect(deniedRes.status).toBe(403);
        await request(app)
            .delete('/api/api-keys/' + noScopeRes.body.id)
            .set('Authorization', 'Bearer ' + adminToken);

        // Use key to list events
        const listRes = await request(app)
            .get('/api/v1/events')
            .set('x-api-key', apiKey);
        expect(listRes.status).toBe(200);
        expect(listRes.body.data).toBeDefined();
        expect(typeof listRes.body.total).toBe('number');

        // Cleanup: delete key
        const delRes = await request(app)
            .delete('/api/api-keys/' + createRes.body.id)
            .set('Authorization', 'Bearer ' + adminToken);
        expect(delRes.status).toBe(200);
    });
});

describe('Integration: Encryption Roundtrip', () => {
    const { encryptPassword, decryptPassword, isEncrypted } = require('../src/security/encryption');

    beforeAll(() => {
        process.env.ENCRYPTION_KEY = 'test-integration-key-32bytes!!!!';
    });

    afterAll(() => {
        delete process.env.ENCRYPTION_KEY;
    });

    test('encrypt store verify decrypt cycle', () => {
        const passwords = ['my-smtp-pass', 'my-imap-pass', '', '***'];
        for (const original of passwords) {
            const encrypted = encryptPassword(original);
            if (!original || original === '***') {
                expect(encrypted).toBe(original);
            } else {
                expect(isEncrypted(encrypted)).toBe(true);
                const decrypted = decryptPassword(encrypted);
                expect(decrypted).toBe(original);
            }
        }
    });
});
