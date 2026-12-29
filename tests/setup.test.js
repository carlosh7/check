/**
 * Tests del Wizard de Primer Arranque (v12.44.802)
 *
 * Estrategia: este archivo corre en su propio worker de Jest, así que definir
 * DATA_PATH antes de require('../database') crea una BD temporal limpia y
 * vacía — exactamente el estado de una instalación nueva donde el wizard
 * debe actuar. Sin ADMIN_EMAIL/ADMIN_PASSWORD en el entorno, NINGÚN usuario
 * debe existir de antemano (fin de las credenciales expuestas, hallazgo P1-2).
 */
const path = require('path');
const os = require('os');
const fs = require('fs');

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'check-setup-test-'));
process.env.DATA_PATH = TMP_DATA;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jwt-test-secret-setup-wizard-000000';
// Garantizar que ningún seed cree usuarios: el wizard es el único camino
delete process.env.ADMIN_EMAIL;
delete process.env.ADMIN_PASSWORD;

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../database');

// v12.44.803: CERO contraseñas literales en el repo (alerta GitGuardian).
// Los datos de prueba se generan en runtime: cumplen la política fuerte
// (mayúscula+minúscula+número, 10+) pero nunca quedan escritos en el código.
const TEST_PASSWORD = 'Wz7' + uuidv4().replace(/-/g, '') + 'Qr';
const OTHER_PASSWORD = 'Pq8' + uuidv4().replace(/-/g, '') + 'Rn';

const ADMIN_PAYLOAD = {
    username: 'nuevo-admin@test.local',
    password: TEST_PASSWORD,
    display_name: 'Admin del Wizard'
};

afterAll(() => {
    try { db.close(); } catch { /* noop */ }
    try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch { /* noop */ }
});

describe('Setup Wizard: flujo de primer arranque', () => {
    let app;
    let setupAdminToken; // v12.44.806: token que devuelve la creación del primer admin
    let setupAdminTotpSecret;

    beforeAll(() => {
        app = express();
        app.use(express.json());
        app.use('/api/setup', require('../src/routes/setup.routes'));
        app.use('/api', require('../src/routes/auth.routes'));
    });

    test('BD limpia y sin seeds: no existe ningún usuario', () => {
        const count = db.prepare("SELECT COUNT(*) as count FROM users").get().count;
        expect(count).toBe(0);
    });

    test('GET /api/setup/status → needsSetup true', async () => {
        const res = await request(app).get('/api/setup/status');
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.needsSetup).toBe(true);
    });

    test('POST /api/setup/admin rechaza contraseña débil', async () => {
        const res = await request(app).post('/api/setup/admin').send({ ...ADMIN_PAYLOAD, password: 'corta123' });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        const count = db.prepare("SELECT COUNT(*) as count FROM users").get().count;
        expect(count).toBe(0);
    });

    test('POST /api/setup/admin rechaza email inválido', async () => {
        const res = await request(app).post('/api/setup/admin').send({ ...ADMIN_PAYLOAD, username: 'no-es-un-email' });
        expect(res.status).toBe(400);
    });

    test('POST /api/setup/admin crea el primer admin APPROVED', async () => {
        const res = await request(app).post('/api/setup/admin').send(ADMIN_PAYLOAD);
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        // v12.44.806: la creación devuelve token de sesión (única vez posible)
        // para el paso opcional de 2FA del wizard
        expect(res.body.token).toBeDefined();
        expect(res.body.username).toBe(ADMIN_PAYLOAD.username.toLowerCase());
        setupAdminToken = res.body.token;

        const row = db.prepare("SELECT * FROM users WHERE username = ?").get(ADMIN_PAYLOAD.username.toLowerCase());
        expect(row).toBeDefined();
        expect(row.role).toBe('ADMIN');
        expect(row.status).toBe('APPROVED');
    });

    test('v12.44.806: flujo 2FA del wizard con el token del setup (setup→verify→login exige código)', async () => {
        const speakeasy = require('speakeasy');
        // 1. Generar QR+secreto con el token del wizard
        // v12.44.842: setup y disable exigen confirmar la contraseña (auditoría Sistema #5)
        const sinClave = await request(app).post('/api/me/2fa/setup')
            .set('Authorization', 'Bearer ' + setupAdminToken);
        expect(sinClave.status).toBe(400);
        const claveMala = await request(app).post('/api/me/2fa/setup')
            .set('Authorization', 'Bearer ' + setupAdminToken)
            .send({ password: 'Incorrecta-999-xX' });
        expect(claveMala.status).toBe(403);
        const disableSinClave = await request(app).post('/api/me/2fa/disable')
            .set('Authorization', 'Bearer ' + setupAdminToken);
        expect(disableSinClave.status).toBe(400);
        const disableClaveMala = await request(app).post('/api/me/2fa/disable')
            .set('Authorization', 'Bearer ' + setupAdminToken)
            .send({ password: 'Incorrecta-999-xX' });
        expect(disableClaveMala.status).toBe(403);

        const setup = await request(app).post('/api/me/2fa/setup')
            .set('Authorization', 'Bearer ' + setupAdminToken)
            .send({ password: ADMIN_PAYLOAD.password });
        expect(setup.status).toBe(200);
        expect(setup.body.success).toBe(true);
        expect(setup.body.qrCode).toMatch(/^data:image/);
        expect(setup.body.secret).toBeDefined();
        setupAdminTotpSecret = setup.body.secret;

        // 2. Verificar con un código TOTP válido del secreto
        const code = speakeasy.totp({ secret: setup.body.secret, encoding: 'base32' });
        const verify = await request(app).post('/api/me/2fa/verify')
            .set('Authorization', 'Bearer ' + setupAdminToken)
            .send({ token: code });
        expect(verify.status).toBe(200);
        expect(verify.body.success).toBe(true);

        // 3. El login sin código ahora exige 2FA
        const loginSin = await request(app).post('/api/login').send({
            username: ADMIN_PAYLOAD.username, password: ADMIN_PAYLOAD.password
        });
        expect(loginSin.status).toBe(401);
        expect(loginSin.body.requires2FA).toBe(true);

        // 4. El login con código válido entrega el JWT
        const code2 = speakeasy.totp({ secret: setup.body.secret, encoding: 'base32' });
        const loginCon = await request(app).post('/api/login').send({
            username: ADMIN_PAYLOAD.username, password: ADMIN_PAYLOAD.password, totp_token: code2
        });
        expect(loginCon.status).toBe(200);
        expect(loginCon.body.success).toBe(true);
        expect(loginCon.body.token).toBeDefined();
    });

    test('Tras crear el admin: GET status → needsSetup false', async () => {
        const res = await request(app).get('/api/setup/status');
        expect(res.status).toBe(200);
        expect(res.body.needsSetup).toBe(false);
    });

    test('Segundo POST /api/setup/admin → 403 (wizard cerrado para siempre)', async () => {
        const res = await request(app).post('/api/setup/admin').send({
            username: 'intruso@test.local', password: OTHER_PASSWORD, display_name: 'Intruso'
        });
        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
        const count = db.prepare("SELECT COUNT(*) as count FROM users").get().count;
        expect(count).toBe(1);
    });

    test('Login funciona con el admin creado por el wizard (con 2FA activado por el test anterior)', async () => {
        // v12.44.806: el test de 2FA activó TOTP en este admin → hay que
        // entregar un código válido junto con la contraseña
        const speakeasy = require('speakeasy');
        // v12.44.857 (auditoría 2026-12-28, M10c): un código 2FA vale UNA sola vez, y el test de
        // 2FA de arriba ya gastó el de la ventana actual. El acceso sigue aceptando la ventana
        // siguiente (±1), así que se genera el código de la ventana que viene.
        // v12.44.858: «ahora + 31 s» caía en la ventana de DOS pasos (fuera de lo admitido) siempre que
        // la prueba corría en el último segundo de una ventana — 1 de cada 30 segundos fallaba sin motivo.
        // Ahora se pide el código del primer segundo de la ventana siguiente, pase lo que pase con el reloj.
        const ahora = Math.floor(Date.now() / 1000);
        const code = speakeasy.totp({ secret: setupAdminTotpSecret, encoding: 'base32', time: ahora - (ahora % 30) + 30 });
        const res = await request(app).post('/api/login').send({
            username: ADMIN_PAYLOAD.username, password: ADMIN_PAYLOAD.password, totp_token: code
        });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.token).toBeDefined();
        expect(res.body.role).toBe('ADMIN');
    });

    test('Signup ignora el role del cliente → siempre PRODUCTOR/PENDING', async () => {
        // v12.44.857 (auditoría 2026-12-28, M9): solicitar cuenta exige el desafío anti-robots.
        // Se genera uno (misma función que sirve GET /api/captcha) y se resuelve la cuenta.
        const { generateCaptcha } = require('../src/security/captcha');
        const c = generateCaptcha('127.0.0.1');
        const parts = String(c.question).split(/\s+/);
        let answer = parseInt(parts[0], 10);
        for (let i = 1; i < parts.length; i += 2) {
            answer = parts[i] === '×' ? answer * parseInt(parts[i + 1], 10) : answer + parseInt(parts[i + 1], 10);
        }
        const res = await request(app).post('/api/signup').send({
            username: 'colado@test.local', password: TEST_PASSWORD, display_name: 'Colado', role: 'ADMIN',
            accepted_terms: true, // v12.44.818 (Fase L): aceptación de T&C ahora obligatoria
            captcha_token: c.token, captcha_answer: String(answer)
        });
        expect(res.status).toBe(200);
        const row = db.prepare("SELECT * FROM users WHERE username = 'colado@test.local'").get();
        expect(row).toBeDefined();
        expect(row.role).toBe('PRODUCTOR');
        expect(row.status).toBe('PENDING');
    });

    test('Signup sin aceptación de T&C → 400 (v12.44.818, Ley 1581)', async () => {
        const res = await request(app).post('/api/signup').send({
            username: 'sin-terminos@test.local', password: TEST_PASSWORD, display_name: 'Sin Terminos'
        });
        expect(res.status).toBe(400);
    });
});

describe('Política de contraseñas (password-policy)', () => {
    const {
        validatePasswordStrength, isExposedPassword, MIN_LENGTH, getPasswordRules
    } = require('../src/security/password-policy');

    test(`exige mínimo ${MIN_LENGTH} caracteres`, () => {
        expect(validatePasswordStrength('Ab1x').valid).toBe(false);
        expect(validatePasswordStrength('Ab1'.padEnd(MIN_LENGTH - 1, 'x')).valid).toBe(false);
    });

    test('rechaza sin mayúscula / sin minúscula / sin número', () => {
        expect(validatePasswordStrength('clave-segura-123').valid).toBe(false);
        expect(validatePasswordStrength('CLAVE-SEGURA-123').valid).toBe(false);
        expect(validatePasswordStrength('Clave-Segura-XYZ').valid).toBe(false);
    });

    test('acepta una contraseña que cumple todo', () => {
        expect(validatePasswordStrength(TEST_PASSWORD).valid).toBe(true);
    });

    test('detecta las contraseñas expuestas del repo', () => {
        expect(isExposedPassword('admin123')).toBe(true);
        expect(isExposedPassword('changeme123')).toBe(true);
        expect(isExposedPassword(TEST_PASSWORD)).toBe(false);
    });

    test('rechaza las contraseñas expuestas como contraseña nueva', () => {
        expect(validatePasswordStrength('admin123').valid).toBe(false);
        expect(validatePasswordStrength('changeme123').valid).toBe(false);
    });

    test('getPasswordRules devuelve reglas legibles', () => {
        const rules = getPasswordRules();
        expect(Array.isArray(rules)).toBe(true);
        expect(rules.length).toBeGreaterThanOrEqual(3);
    });
});
