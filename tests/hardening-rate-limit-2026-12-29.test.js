/**
 * Tests de los topes de acceso — auditoría 2026-12-28 (Fase 2 v12.44.857, M11 + Fase 4 v12.44.859, B5)
 *
 * M11 — el cubo del limitador de /api/v1 es la DIRECCIÓN del cliente y no la cabecera x-api-key:
 *       antes bastaba rotar la cabecera en cada petición para empezar un cubo nuevo, así que quien
 *       no tenía una clave válida no tenía límite (y la clave secreta quedaba guardada como cubo).
 * B5  — topes de la pantalla de acceso que no bloqueen a un equipo de oficina: el login admite
 *       10 intentos por minuto por dirección (antes 5), GET /api/signup/status sale del tope
 *       `auth` hacia uno propio y holgado (600/15 min), y el bloqueo por CUENTA (el de M10b en
 *       auth.routes.js, 8 fallos/15 min) responde su 429 con Retry-After y se reinicia al acertar.
 *       NO se crea un segundo bloqueo por cuenta: el de M10b es el mecanismo único.
 */
require('dotenv').config();
// El arranque global de la suite (tests/setup-env.js) exime 127.0.0.1 para que ninguna prueba tropiece
// con los límites. Este archivo trata precisamente de que el límite SÍ se cumple, así que aquí se
// quita la exención ANTES de cargar el limitador (que la lee al cargarse).
process.env.RATE_LIMIT_EXEMPT_CIDRS = '';
// B5: bloqueo por cuenta con los valores de producción (8 fallos, ventanas de 15 minutos).
// Se fijan ANTES de cargar auth.routes, que es quien los lee al cargarse.
process.env.AUTH_LOCKOUT_MAX_ATTEMPTS = process.env.AUTH_LOCKOUT_MAX_ATTEMPTS || '8';
process.env.AUTH_LOCKOUT_WINDOW_MS = process.env.AUTH_LOCKOUT_WINDOW_MS || (15 * 60 * 1000).toString();
process.env.AUTH_LOCKOUT_DURATION_MS = process.env.AUTH_LOCKOUT_DURATION_MS || (15 * 60 * 1000).toString();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-rate-limit-0123456789';
const request = require('supertest');
const express = require('express');
const bcrypt = require('bcryptjs');
const { createLimiter, getClientBucketKey, limiters, getRateLimitStatus } = require('../src/middleware/rate-limiter');
const { db } = require('../database');
const authRoutes = require('../src/routes/auth.routes');

// Copia del keyGenerator antiguo, para demostrar en el test el fallo que tenía (no se exporta del módulo)
function keyGeneratorAntiguo(req) {
    return req.headers['x-api-key'] || req.ip;
}

function appConLimitador(keyGenerator, max) {
    const app = express();
    app.set('trust proxy', 1); // como en el servidor: detrás de un proxy, req.ip es la del cliente
    app.use('/t', createLimiter({ max, windowMs: 60000, keyGenerator, message: { error: 'tope' } }));
    app.get('/t', (req, res) => res.json({ ok: true }));
    return app;
}

const CABECERAS_ROTADAS = Array.from({ length: 12 }, (_, i) => 'ck-inventada-' + i);

describe('M11 — el límite de la API por clave no se salta rotando la cabecera', () => {
    test('1. con la clave del cubo por dirección: rotar x-api-key desde la misma dirección acaba en 429', async () => {
        const app = appConLimitador(getClientBucketKey, 3);
        let denegadas = 0;
        for (const k of CABECERAS_ROTADAS) {
            const r = await request(app).get('/t').set('X-Forwarded-For', '203.0.113.5').set('x-api-key', k);
            if (r.status === 429) denegadas++;
        }
        expect(denegadas).toBe(CABECERAS_ROTADAS.length - 3); // las 3 primeras pasan; el resto, 429
    });

    test('2. el keyGenerator antiguo (el del fallo) dejaba pasar todas: por eso había que cambiarlo', async () => {
        const app = appConLimitador(keyGeneratorAntiguo, 3);
        let denegadas = 0;
        for (const k of CABECERAS_ROTADAS) {
            const r = await request(app).get('/t').set('X-Forwarded-For', '203.0.113.9').set('x-api-key', k);
            if (r.status === 429) denegadas++;
        }
        expect(denegadas).toBe(0); // cada cabecera inventada abría un cubo nuevo: sin límite
    });

    test('3. dos direcciones distintas no comparten cubo', async () => {
        const app = appConLimitador(getClientBucketKey, 2);
        for (const ip of ['198.51.100.1', '198.51.100.2']) {
            expect((await request(app).get('/t').set('X-Forwarded-For', ip)).status).toBe(200);
            expect((await request(app).get('/t').set('X-Forwarded-For', ip)).status).toBe(200);
        }
        expect((await request(app).get('/t').set('X-Forwarded-For', '198.51.100.1')).status).toBe(429);
        expect((await request(app).get('/t').set('X-Forwarded-For', '198.51.100.2')).status).toBe(429);
    });

    test('4. el cubo nunca contiene la clave que manda el cliente', () => {
        const req = { headers: { 'x-api-key': 'ck-secreto-123' }, ip: '203.0.113.5', socket: {} };
        const cubo = getClientBucketKey(req);
        expect(cubo).toBe('ip:203.0.113.5');
        expect(cubo.indexOf('ck-secreto')).toBe(-1);
        expect(cubo.indexOf('secreto')).toBe(-1);
    });

    test('5. el limitador real de la API por clave existe y su techo por defecto es 1000 cada 15 minutos', () => {
        expect(limiters.apiKeyLimit).toBeTruthy();
        const estado = getRateLimitStatus();
        expect(estado.limiters.find(l => l.name === 'apiKeyLimit')).toEqual({ name: 'apiKeyLimit', max: 1000, windowMs: 15 * 60 * 1000 });
    });
});

// ─── B5 (v12.44.859): topes de la pantalla de acceso ───
// Se replica el MONTAJE REAL de server.js (expreso.json → general → auth+login → signupStatus
// → signup → router). Los limitadores que en rojo aún no existen se omiten del montaje para
// que el fallo se vea en la aserción (comportamiento) y no en un error de arranque.

// Mismo espíritu que tests/hardening-auth: los accesos de prueba van contra una base temporal
// (DATA_PATH lo fija quien invoca jest) y con usuarios propios que luego se borran.
const tag = Date.now();
const PASSWORD_B5 = 'Qa-Pass-' + tag + '!x';
const userIdsB5 = [];

function crearAprobado(username) {
    const id = 'qa-b5-' + require('crypto').randomBytes(12).toString('hex');
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA B5', 'APPROVED', ?)")
        .run(id, username, bcrypt.hashSync(PASSWORD_B5, 10), new Date().toISOString());
    userIdsB5.push(id);
    return id;
}

afterAll(function () {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM audit_logs WHERE user_id IN (" + userIdsB5.map(() => '?').join(',') + ")", ...userIdsB5);
    clean("DELETE FROM users WHERE id IN (" + userIdsB5.map(() => '?').join(',') + ")", ...userIdsB5);
    try { require('../src/utils/database-manager').closeAllConnections(); } catch (e) {}
});

describe('B5 — el acceso no bloquea a un equipo de oficina, pero sí a la fuerza bruta', () => {
    // Montaje réplica del de server.js (los límites nuevos se añaden solo si el módulo los trae:
    // en rojo no existen todavía y se prueba el comportamiento, no el arranque).
    function appAcceso() {
        const app = express();
        app.set('trust proxy', 1); // como en el servidor: detrás de proxy, req.ip viene de X-Forwarded-For
        app.use(express.json());
        app.use('/api/', limiters.general);
        const montajeLogin = [limiters.auth].concat(limiters.login ? [limiters.login] : []);
        app.use('/api/login', ...montajeLogin);
        app.use('/api/signup/status', limiters.signupStatus || limiters.auth);
        // (réplica de server.js: el tope auth de 50/15 se retiró del prefijo /api/signup entero
        // porque también contaba las consultas de /api/signup/status — hallazgo B5)
        app.use('/api', authRoutes);
        return app;
    }

    test('1. el 11.º intento de acceso en un minuto desde la misma dirección → 429 (los 10 primeros no)', async () => {
        const app = appAcceso();
        const ip = '203.0.113.88';
        const estados = [];
        for (let i = 0; i < 11; i++) {
            // eslint-disable-next-line no-await-in-loop
            const r = await request(app).post('/api/login')
                .set('X-Forwarded-For', ip)
                .send({ username: 'qa-b5-nadie-' + i + '-' + tag + '@test.local', password: PASSWORD_B5 });
            estados.push(r.status);
        }
        expect(estados.slice(0, 10)).toEqual(new Array(10).fill(401)); // un equipo entrando a la vez: nadie bloqueado
        expect(estados[10]).toBe(429);                                 // el 11.º en el minuto, ya no
        const r11 = await request(app).post('/api/login')
            .set('X-Forwarded-For', ip)
            .send({ username: 'otro-' + tag + '@test.local', password: PASSWORD_B5 });
        expect(r11.status).toBe(429);
        expect(String(r11.headers['retry-after'])).toMatch(/^\d+$/);   // Retry-After en segundos
        expect(String(r11.body.error)).toMatch(/acceso|Demasiados/i);  // mensaje claro en español
    });

    test('2. el bloqueo por cuenta (M10b): 8 fallos en 15 minutos cierran la cuenta y el 429 lleva Retry-After', async () => {
        const app = appAcceso();
        const usuario = 'qa-b5-bloqueo-' + tag + '@test.local';
        crearAprobado(usuario);
        // cada intento desde una dirección distinta: así solo cuenta el bloqueo POR CUENTA
        const estados = [];
        for (let i = 0; i < 8; i++) {
            // eslint-disable-next-line no-await-in-loop
            const r = await request(app).post('/api/login')
                .set('X-Forwarded-For', '203.0.113.' + (100 + i))
                .send({ username: usuario, password: PASSWORD_B5 + 'mal' });
            estados.push(r.status);
        }
        expect(estados).toEqual(new Array(8).fill(401));
        const bloqueado = await request(app).post('/api/login')
            .set('X-Forwarded-For', '203.0.113.200')
            .send({ username: usuario, password: PASSWORD_B5 }); // contraseña CORRECTA: igual bloqueada
        expect(bloqueado.status).toBe(429);
        expect(String(bloqueado.body.message)).toMatch(/bloqueada/i);
        expect(/contrase/i.test(String(bloqueado.body.message))).toBe(false); // no delata que la clave era buena
        expect(String(bloqueado.headers['retry-after'])).toMatch(/^\d+$/);    // B5: Retry-After en segundos
        expect(parseInt(bloqueado.headers['retry-after'], 10)).toBeGreaterThan(0);
    });

    test('3. un acceso correcto reinicia el contador de fallos de la cuenta', async () => {
        const app = appAcceso();
        const usuario = 'qa-b5-reset-' + tag + '@test.local';
        crearAprobado(usuario);
        for (let i = 0; i < 7; i++) {
            // eslint-disable-next-line no-await-in-loop
            await request(app).post('/api/login')
                .set('X-Forwarded-For', '198.51.100.' + (10 + i))
                .send({ username: usuario, password: PASSWORD_B5 + 'mal' });
        }
        const acierto = await request(app).post('/api/login')
            .set('X-Forwarded-For', '198.51.100.90')
            .send({ username: usuario, password: PASSWORD_B5 });
        expect(acierto.status).toBe(200);
        expect(acierto.body.success).toBe(true);
        // sin reinicio, estos fallos arrancarían con contador 7 y el primero cerraría la cuenta
        for (let i = 0; i < 7; i++) {
            // eslint-disable-next-line no-await-in-loop
            const r = await request(app).post('/api/login')
                .set('X-Forwarded-For', '198.51.100.' + (100 + i))
                .send({ username: usuario, password: PASSWORD_B5 + 'mal' });
            expect(r.status).toBe(401); // sigue abierta: el acierto limpió el historial
        }
    });

    test('4. 60 consultas seguidas de GET /api/signup/status desde la misma dirección: nunca 429', async () => {
        const app = appAcceso();
        const ip = '203.0.113.77';
        const estados = [];
        for (let i = 0; i < 60; i++) {
            // eslint-disable-next-line no-await-in-loop
            estados.push((await request(app).get('/api/signup/status').set('X-Forwarded-For', ip)).status);
        }
        expect(estados.every((s) => s === 200)).toBe(true);
    });

    test('5. los topes nuevos existen y están configurados como se pidió', () => {
        const estado = getRateLimitStatus();
        expect(estado.limiters.find((l) => l.name === 'login')).toEqual({ name: 'login', max: 10, windowMs: 60 * 1000 });
        expect(estado.limiters.find((l) => l.name === 'signupStatus')).toEqual({ name: 'signupStatus', max: 600, windowMs: 15 * 60 * 1000 });
    });
});
