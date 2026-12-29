/**
 * Tests del paquete "acceso y registro de usuarios" — auditoría 2026-12-28 (v12.44.857)
 * Fija los arreglos M9 y M10:
 *   M9  — POST /api/signup exige captcha aritmético, limitador propio y interruptor
 *         signup_enabled (por defecto ENCENDIDO), con estado consultable sin sesión.
 *   M10 — login sin enumeración de cuentas (mensaje único), bloqueo por cuenta tras N
 *         fallos (429), código 2FA de un solo uso, sin "Password match" en los logs y
 *         logout auditado como LOGOUT.
 *
 * Las variables de entorno de bloqueo se fijan ANTES de require('../src/routes/auth.routes'),
 * que es quien las lee al cargarse; así el test no espera minutos reales. El limitador
 * authLimiter (5/min por IP) se neutraliza para poder repetir peticiones en las pruebas.
 * SIEMPRE se ejecuta con DATA_PATH apuntando a una carpeta temporal (nunca a data/ del repo).
 */
require('dotenv').config();

process.env.AUTH_LOCKOUT_MAX_ATTEMPTS = '3';          // fallos necesarios para bloquear (test)
process.env.AUTH_LOCKOUT_WINDOW_MS = '60000';         // ventana de conteo: 60 s (test)
process.env.AUTH_LOCKOUT_DURATION_MS = '30000';       // duración del bloqueo: 30 s (test)
process.env.SIGNUP_RATE_MAX = '1000';                 // techo alto: ninguna prueba debe tropezar con él
process.env.SIGNUP_RATE_WINDOW_MS = '3600000';

const request = require('supertest');
const express = require('express');
const bcrypt = require('bcryptjs');
const speakeasy = require('speakeasy');

// Se sustituye ANTES de cargar auth.routes: el router captura la referencia al definir
// la ruta, así que el stub debe estar colocado en ese momento.
const { limiters } = require('../src/middleware/rate-limiter');
limiters.authLimiter = function (req, res, next) { next(); };

const { db } = require('../database');
const authRoutes = require('../src/routes/auth.routes');
const { generateCaptcha } = require('../src/security/captcha');
const { generateToken } = require('../src/security/jwt');
const logger = require('../src/utils/logger');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api', authRoutes);
    return app;
}
const app = createTestApp();

const tag = Date.now();
const PASSWORD = 'Qa-Pass-' + tag + '!x'; // mayúscula + minúscula + número, >= 8 (política v12.44.823)

const userIds = []; // para limpiar users + consent_logs + audit_logs en afterAll

function crearUsuarioAprobado(username, extra) {
    const id = 'qa-' + require('crypto').randomBytes(12).toString('hex');
    const conTotp = !!(extra && extra.totp);
    const sql = "INSERT INTO users (id, username, password, role, status, display_name, created_at" + (conTotp ? ", totp_secret, totp_enabled" : "") + ") VALUES (?, ?, ?, 'PRODUCTOR', 'APPROVED', 'QA M10', ?" + (conTotp ? ", ?, 1" : "") + ")";
    const params = [id, username, bcrypt.hashSync(PASSWORD, 10), new Date().toISOString()];
    if (conTotp) params.push(extra.totpSecret);
    db.prepare(sql).run(...params);
    userIds.push(id);
    return id;
}

/**
 * Resuelve el captcha aritmético del servidor: la pregunta llega como texto
 * "a + b", "a × b" o "a × b + c"; se calcula y se devuelven token + respuesta.
 */
function resolverCaptcha(ip) {
    const c = generateCaptcha(ip);
    if (c.error) throw new Error('captcha no disponible: ' + c.error);
    const parts = String(c.question).split(/\s+/);
    let answer = parseInt(parts[0], 10);
    for (let i = 1; i < parts.length; i += 2) {
        const op = parts[i];
        const b = parseInt(parts[i + 1], 10);
        answer = op === '×' ? answer * b : answer + b;
    }
    return { token: c.token, answer: String(answer), question: c.question };
}

function signupBody(username, captcha) {
    const body = { username, password: PASSWORD, display_name: 'QA M9', role: 'PRODUCTOR', accepted_terms: true };
    if (captcha) { body.captcha_token = captcha.token; body.captcha_answer = captcha.answer; }
    return body;
}

afterAll(function () {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM settings WHERE setting_key = 'signup_enabled'");
    if (userIds.length) {
        const ph = userIds.map(() => '?').join(',');
        clean(`DELETE FROM consent_logs WHERE guest_id IN (${ph})`, ...userIds);
        clean(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, ...userIds);
        clean(`DELETE FROM users WHERE id IN (${ph})`, ...userIds);
    }
    try { require('../src/utils/database-manager').closeAllConnections(); } catch (e) {}
});

describe('M9 — registro de cuentas protegido (captcha + interruptor + estado público)', () => {

    test('1. POST /api/signup sin captcha → 400 y no crea el usuario', async () => {
        const username = `qa-m9-sin-captcha-${tag}@test.local`;
        const res = await request(app).post('/api/signup').send(signupBody(username, null));
        expect(res.status).toBe(400);
        expect(res.body.captcha_failed).toBe(true);
        expect(typeof res.body.error).toBe('string');
        expect(db.prepare('SELECT id FROM users WHERE username = ?').get(username)).toBeUndefined();
    });

    test('2. captcha erróneo → 400 y el token queda consumido (un solo uso)', async () => {
        const username = `qa-m9-captcha-malo-${tag}@test.local`;
        const captcha = resolverCaptcha('qa-m9-ip-mala');
        const mal = await request(app).post('/api/signup').send(signupBody(username, { token: captcha.token, answer: '999999' }));
        expect(mal.status).toBe(400);
        expect(mal.body.captcha_failed).toBe(true);
        // El mismo token YA no sirve ni con la respuesta correcta: el token se invalida al fallar
        const reintento = await request(app).post('/api/signup').send(signupBody(username, captcha));
        expect(reintento.status).toBe(400);
        expect(reintento.body.captcha_failed).toBe(true);
        expect(db.prepare('SELECT id FROM users WHERE username = ?').get(username)).toBeUndefined();
    });

    test('3. signup con captcha correcto → 200 y el usuario nace PENDING/PRODUCTOR', async () => {
        const username = `qa-m9-ok-${tag}@test.local`;
        const res = await request(app).post('/api/signup').send(signupBody(username, resolverCaptcha('qa-m9-ip-ok')));
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        const row = db.prepare('SELECT id, role, status FROM users WHERE username = ?').get(username);
        expect(row).toBeDefined();
        expect(row.role).toBe('PRODUCTOR');
        expect(row.status).toBe('PENDING'); // un usuario nuevo que no es ADMIN nace PENDING
        userIds.push(row.id);
    });

    test('4. signup_enabled = false → 403, no crea usuario y /signup/status lo refleja', async () => {
        db.prepare("INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('signup_enabled', 'false')").run();
        const username = `qa-m9-apagado-${tag}@test.local`;
        const estado = await request(app).get('/api/signup/status');
        expect(estado.status).toBe(200);
        expect(estado.body.enabled).toBe(false);
        const res = await request(app).post('/api/signup').send(signupBody(username, resolverCaptcha('qa-m9-ip-off')));
        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
        expect(String(res.body.error)).toContain('desactivado');
        expect(db.prepare('SELECT id FROM users WHERE username = ?').get(username)).toBeUndefined();
    });

    test('5. sin el ajuste el registro funciona (por defecto encendido) y /signup/status da true', async () => {
        db.prepare("DELETE FROM settings WHERE setting_key = 'signup_enabled'").run();
        const estado = await request(app).get('/api/signup/status');
        expect(estado.status).toBe(200);
        expect(estado.body.enabled).toBe(true);
        expect(estado.body.captcha_required).toBe(true);
        const username = `qa-m9-por-defecto-${tag}@test.local`;
        const res = await request(app).post('/api/signup').send(signupBody(username, resolverCaptcha('qa-m9-ip-defecto')));
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });

    test('6. GET /api/signup/status sin sesión → booleano (y el captcha exigido aparece)', async () => {
        const res = await request(app).get('/api/signup/status');
        expect(res.status).toBe(200);
        expect(typeof res.body.enabled).toBe('boolean');
        expect(res.body.captcha_required).toBe(true);
    });
});

describe('M10 — endurecimiento del acceso', () => {

    test('7. usuario inexistente y contraseña errónea: mismo mensaje y mismo código', async () => {
        const inexistente = await request(app).post('/api/login').send({ username: `qa-m10-nadie-${tag}@test.local`, password: PASSWORD });
        expect(inexistente.status).toBe(401);
        const username = `qa-m10-mensaje-${tag}@test.local`;
        crearUsuarioAprobado(username);
        const mala = await request(app).post('/api/login').send({ username, password: 'Mala-' + tag + '!x' });
        expect(mala.status).toBe(401);
        expect(mala.body.message).toBe(inexistente.body.message); // no se delata si la cuenta existe
        expect(mala.body.message).toBe('Usuario o contraseña incorrectos');
    });

    test('8. bloqueo por cuenta: tras N fallos responde 429 aunque la contraseña sea correcta', async () => {
        const username = `qa-m10-lock-${tag}@test.local`;
        crearUsuarioAprobado(username);
        // AUTH_LOCKOUT_MAX_ATTEMPTS=3 en este test: tres fallos (401, mensaje genérico).
        // El bucle es intencional: los intentos deben ser SECUENCIALES para acumular el contador.
        for (let i = 0; i < 3; i++) {
            // eslint-disable-next-line no-await-in-loop
            const fallo = await request(app).post('/api/login').send({ username, password: 'Clave-Mala-' + i + '!' });
            expect(fallo.status).toBe(401);
        }
        // El cuarto intento, con la contraseña CORRECTA, queda bloqueado: 429 sin revelar nada
        const bloqueado = await request(app).post('/api/login').send({ username, password: PASSWORD });
        expect(bloqueado.status).toBe(429);
        expect(typeof bloqueado.body.message).toBe('string');
        expect(/contrase/i.test(bloqueado.body.message)).toBe(false); // no dice si la clave era correcta
    });

    test('9. 2FA: el mismo código verificado con éxito NO vale dos veces', async () => {
        const username = `qa-m10-totp-${tag}@test.local`;
        const secret = speakeasy.generateSecret({ length: 20 }).base32;
        crearUsuarioAprobado(username, { totp: true, totpSecret: secret });
        // Código para la ventana SIGUIENTE (aceptada por window:1, igual que siempre):
        // fija el contador y hace la prueba determinista (sin carreras con el reloj).
        const counter = Math.floor(Date.now() / 1000 / 30) + 1;
        const token = speakeasy.totp({ secret, encoding: 'base32', counter });
        const primero = await request(app).post('/api/login').send({ username, password: PASSWORD, totp_token: token });
        expect(primero.status).toBe(200);
        expect(primero.body.success).toBe(true);
        // El MISMO código, segundos después (misma ventana de 30 s): rechazado
        const repetido = await request(app).post('/api/login').send({ username, password: PASSWORD, totp_token: token });
        expect(repetido.status).toBe(401);
        expect(repetido.body.requires2FA).toBe(true);
        expect(repetido.body.message).toBe('Código 2FA inválido');
    });

    test('10. los logs de acceso no contienen "Password match"', async () => {
        const espiaInfo = jest.spyOn(logger, 'info').mockImplementation(() => {});
        const espiaWarn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
        try {
            const username = `qa-m10-logs-${tag}@test.local`;
            crearUsuarioAprobado(username);
            await request(app).post('/api/login').send({ username, password: 'Clave-Mala-XYZ!' }); // antes registraba "Password match: false"
            await request(app).post('/api/login').send({ username, password: PASSWORD });          // y con éxito "Password match: true"
            const todas = [...espiaInfo.mock.calls, ...espiaWarn.mock.calls];
            const filtrado = todas.filter((args) => args.some((a) => String(a).includes('Password match')));
            expect(filtrado).toEqual([]);
        } finally {
            espiaInfo.mockRestore();
            espiaWarn.mockRestore();
        }
    });

    test('11. el cierre de sesión se audita como LOGOUT (no como LOGIN)', async () => {
        const username = `qa-m10-logout-${tag}@test.local`;
        const id = crearUsuarioAprobado(username);
        const token = generateToken({ userId: id, username, role: 'PRODUCTOR' });
        const res = await request(app).post('/api/logout').set('Authorization', 'Bearer ' + token);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        const ultimo = db.prepare('SELECT action FROM audit_logs WHERE user_id = ? ORDER BY rowid DESC LIMIT 1').get(id);
        expect(ultimo).toBeDefined();
        expect(ultimo.action).toBe('LOGOUT');
    });
});
