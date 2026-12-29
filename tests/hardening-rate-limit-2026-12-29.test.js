/**
 * Tests del limitador de la API por clave — auditoría 2026-12-28, Fase 2 (v12.44.857, M11)
 *
 * Fija que el cubo del limitador de /api/v1 sea la DIRECCIÓN del cliente y no la cabecera x-api-key:
 * antes bastaba rotar la cabecera en cada petición para empezar un cubo nuevo, así que quien no tenía
 * una clave válida no tenía límite (y la clave secreta quedaba guardada como nombre del cubo).
 */
require('dotenv').config();
// El arranque global de la suite (tests/setup-env.js) exime 127.0.0.1 para que ninguna prueba tropiece
// con los límites. Este archivo trata precisamente de que el límite SÍ se cumple, así que aquí se
// quita la exención ANTES de cargar el limitador (que la lee al cargarse).
process.env.RATE_LIMIT_EXEMPT_CIDRS = '';
const request = require('supertest');
const express = require('express');
const { createLimiter, getClientBucketKey, limiters, getRateLimitStatus } = require('../src/middleware/rate-limiter');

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
