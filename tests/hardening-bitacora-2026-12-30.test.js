/**
 * Prueba de endurecimiento Fase 4 — bitácora y operaciones (v12.44.859, auditoría 2026-12-28).
 *
 * Fija los hallazgos:
 *   A (M2):  una petición normal que pasa por getEventDbForAttendance escribe ≤ 1 línea de
 *            nivel info o superior (lo rutinario baja a debug; la declaración de logger
 *            precede a su uso en src/routes/events.routes.js).
 *   B (M16): la base de datos propia por evento es OBLIGATORIA: crear evento sin
 *            has_own_db y con has_own_db: 0 produce base propia en ambos casos, y el
 *            servidor ya no conserva el condicional muerto de la casilla retirada.
 *   C:       photos-pending (fotos del álbum pendientes de moderación) entra en el
 *            respaldo de subidas y se restaura con las demás carpetas; si la carpeta no
 *            existe, el respaldo no falla.
 *   D:       sin REDIS_HOST no se intenta conectar a Redis ni se avisa; con Redis
 *            configurado y caído hay UN solo aviso de degradación y la app sigue
 *            funcionando con la caché en memoria (NodeCache).
 *   F:       el webhook de despliegue sin DEPLOY_WEBHOOK_SECRET responde 503
 *            («desactivado en este servidor») y no 401; con secreto y firma inválida
 *            sigue siendo 401.
 *
 * Esta prueba crea SIEMPRE su propia carpeta de datos temporal y restaura el entorno al
 * terminar (jest reutiliza workers; ver tests/backup-restore.test.js v12.44.859).
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'bitacora-test-0123456789abcdef';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'bitacora-test-0123456789abcdef01234567';

const fs = require('fs');
const os = require('os');
const path = require('path');
const prevDataPath = process.env.DATA_PATH;
const prevEncryptionKey = process.env.ENCRYPTION_KEY;
const prevRedisHost = process.env.REDIS_HOST;
const prevRedisPort = process.env.REDIS_PORT;
const prevDeploySecret = process.env.DEPLOY_WEBHOOK_SECRET;
const qaDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'check-bitacora-'));
process.env.DATA_PATH = qaDataRoot;
delete process.env.REDIS_HOST;
delete process.env.REDIS_PORT;
delete process.env.DEPLOY_WEBHOOK_SECRET;

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db, eventDatabaseExists, deleteEventDatabase } = require('../database');
const { generateToken } = require('../src/security/jwt');
const logger = require('../src/utils/logger');
const eventsRoutes = require('../src/routes/events.routes');
const deployRoutes = require('../src/routes/deploy.routes');
const backup = require('../src/utils/backup');
const { createEventDatabase } = require('../src/utils/database-manager');

const app = (function() {
    const a = express();
    a.use(express.json());
    a.use('/api/events', eventsRoutes);
    return a;
})();

const deployApp = (function() {
    const a = express();
    a.use('/api/deploy/webhook', express.raw({ type: 'application/json' }));
    a.use('/api', deployRoutes);
    return a;
})();

const tag = Date.now();
const qaAdmin = { id: uuidv4(), username: `qa-bitacora-admin-${tag}@test.local` };
let adminToken = null;
const creados = []; // ids de eventos creados (para limpiar bases y filas)

// Espía de consola que cuenta las líneas de nivel info o superior que el logger
// imprime por consola (los prefijos llevan '] INFO ', '] WARN ', '] ERROR ').
function espiarNivelInfo() {
    const capturadas = [];
    const originales = { log: console.log, warn: console.warn, error: console.error };
    const filtro = (a) => { const t = String(a[0] || ''); if (/\] (INFO|WARN|ERROR)\b/.test(t)) capturadas.push(t); };
    console.log = function(...a) { filtro(a); originales.log.apply(console, a); };
    console.warn = function(...a) { filtro(a); originales.warn.apply(console, a); };
    console.error = function(...a) { filtro(a); originales.error.apply(console, a); };
    return function terminar() {
        console.log = originales.log; console.warn = originales.warn; console.error = originales.error;
        return capturadas;
    };
}

beforeAll(function() {
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA Bitácora Admin', 'APPROVED', ?)")
        .run(qaAdmin.id, qaAdmin.username, bcrypt.hashSync('QaBitacora-Admin-' + tag + '!x', 10), new Date().toISOString());
    adminToken = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
});

afterAll(function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    for (const id of creados) {
        try { deleteEventDatabase(id); } catch (e) {}
        clean("DELETE FROM user_events WHERE event_id = ?", id);
        clean("DELETE FROM events WHERE id = ?", id);
    }
    clean("DELETE FROM users WHERE id = ?", qaAdmin.id);
    try { logger.flushSync(); } catch (e) {}
    try { fs.rmSync(qaDataRoot, { recursive: true, force: true }); } catch (e) {}
    if (prevDataPath === undefined) delete process.env.DATA_PATH; else process.env.DATA_PATH = prevDataPath;
    if (prevEncryptionKey === undefined) delete process.env.ENCRYPTION_KEY; else process.env.ENCRYPTION_KEY = prevEncryptionKey;
    if (prevRedisHost === undefined) delete process.env.REDIS_HOST; else process.env.REDIS_HOST = prevRedisHost;
    if (prevRedisPort === undefined) delete process.env.REDIS_PORT; else process.env.REDIS_PORT = prevRedisPort;
    if (prevDeploySecret === undefined) delete process.env.DEPLOY_WEBHOOK_SECRET; else process.env.DEPLOY_WEBHOOK_SECRET = prevDeploySecret;
});

// ─── A (M2): el ruido de bitácora en la ruta de asistencia ───
describe('A (M2): bitácora silenciosa en peticiones normales', () => {
    let evento = null;

    beforeAll(function() {
        // Evento con base propia REAL (la ruta normal de asistencia la usa)
        evento = uuidv4();
        creados.push(evento);
        db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at, has_own_db) VALUES (?, ?, 'QA bitácora M2', '2026-12-01', 'ACTIVE', ?, 1)")
            .run(evento, qaAdmin.id, new Date().toISOString());
        createEventDatabase(evento);
    });

    test('una petición normal de asistencia escribe ≤ 1 línea de nivel info o superior', async () => {
        const terminar = espiarNivelInfo();
        let res;
        try {
            res = await request(app).get('/api/events/' + evento + '/attendance').set('Authorization', 'Bearer ' + adminToken);
        } finally {
            const capturadas = terminar();
            // v12.44.859 (M2): lo rutinario va a debug. Hoy la función escribe ~16 líneas INFO.
            expect(res.status).toBe(200);
            expect(capturadas.length).toBeLessThanOrEqual(1);
        }
    });

    test('la declaración de logger precede a su uso (getEventDbForAttendance la usa)', () => {
        const src = fs.readFileSync(path.join(__dirname, '../src/routes/events.routes.js'), 'utf8');
        const declara = src.indexOf('const logger = require');
        const usa = src.indexOf('function getEventDbForAttendance');
        expect(declara).toBeGreaterThanOrEqual(0);
        expect(usa).toBeGreaterThan(declara);
    });
});

// ─── B (M16): la base propia por evento es obligatoria ───
describe('B (M16): base de datos propia obligatoria', () => {
    test('crear evento SIN has_own_db → base propia', async () => {
        const res = await request(app).post('/api/events')
            .set('Authorization', 'Bearer ' + adminToken)
            .send({ name: 'QA M16 sin campo ' + tag, date: '2026-12-01' });
        expect(res.status).toBe(200);
        const id = res.body.eventId;
        creados.push(id);
        expect(db.prepare('SELECT has_own_db FROM events WHERE id = ?').get(id).has_own_db).toBe(1);
        expect(eventDatabaseExists(id)).toBe(true);
    });

    test('crear evento CON has_own_db: 0 → base propia igualmente (casilla retirada)', async () => {
        const res = await request(app).post('/api/events')
            .set('Authorization', 'Bearer ' + adminToken)
            .send({ name: 'QA M16 con cero ' + tag, date: '2026-12-01', has_own_db: 0 });
        expect(res.status).toBe(200);
        const id = res.body.eventId;
        creados.push(id);
        expect(db.prepare('SELECT has_own_db FROM events WHERE id = ?').get(id).has_own_db).toBe(1);
        expect(eventDatabaseExists(id)).toBe(true);
    });

    test('el servidor ya no conserva el condicional muerto de la casilla retirada', () => {
        const src = fs.readFileSync(path.join(__dirname, '../src/routes/events.routes.js'), 'utf8');
        // La línea jubilada DEBE seguir en el archivo, pero solo como comentario (regla del dueño):
        // se comprueba el código VIVO, sin las líneas de comentario.
        const vivo = src.split('\n').filter(l => { const t = l.trim(); return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); }).join('\n');
        expect(vivo).not.toMatch(/has_own_db\s*!==\s*undefined/); // ROJO hoy; VERDE tras v12.44.859
        expect(src).toMatch(/M16/); // y la retirada queda documentada con su motivo
    });
});

// ─── C: photos-pending en el respaldo ───
describe('C: photos-pending entra en el respaldo y se restaura', () => {
    const pendiente = 'pendiente-qa-' + tag + '.jpg';

    beforeAll(function() {
        // Un archivo en cada carpeta respaldable
        fs.mkdirSync(path.join(qaDataRoot, 'uploads', 'logos'), { recursive: true });
        fs.mkdirSync(path.join(qaDataRoot, 'photos'), { recursive: true });
        fs.mkdirSync(path.join(qaDataRoot, 'photos-pending'), { recursive: true });
        fs.writeFileSync(path.join(qaDataRoot, 'uploads', 'logos', 'logo-qa.png'), 'png-de-prueba');
        fs.writeFileSync(path.join(qaDataRoot, 'photos', 'foto-qa.png'), 'foto-aprobada');
        fs.writeFileSync(path.join(qaDataRoot, 'photos-pending', pendiente), 'foto-pendiente-de-moderar');
    });

    test('el respaldo de subidas incluye las tres carpetas', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        expect(created.uploads.ok).toBe(true);
        expect(created.uploads.dirs).toEqual(expect.arrayContaining(['uploads', 'photos', 'photos-pending']));
    });

    test('restaurar el respaldo en una carpeta vacía produce las tres carpetas', async () => {
        const upBackup = backup.listBackups().map(b => b.file).find(f => f.startsWith('check_uploads_backup_'));
        expect(upBackup).toBeTruthy();
        const gz = backup.restoreBackupToBuffer(path.join(qaDataRoot, 'system', 'backups', upBackup));
        const destino = fs.mkdtempSync(path.join(os.tmpdir(), 'check-restore-pending-'));
        try {
            const tarFile = path.join(destino, 'respaldo.tar.gz');
            fs.writeFileSync(tarFile, gz);
            require('child_process').execFileSync('tar', ['-xzf', tarFile, '-C', destino]);
            expect(fs.existsSync(path.join(destino, 'uploads', 'logos', 'logo-qa.png'))).toBe(true);
            expect(fs.existsSync(path.join(destino, 'photos', 'foto-qa.png'))).toBe(true);
            expect(fs.existsSync(path.join(destino, 'photos-pending', pendiente))).toBe(true);
        } finally {
            fs.rmSync(destino, { recursive: true, force: true });
        }
    });

    test('si photos-pending no existe, el respaldo no falla', async () => {
        fs.rmSync(path.join(qaDataRoot, 'photos-pending'), { recursive: true, force: true });
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        expect(created.uploads.ok).toBe(true);
    });
});

// ─── D: Redis — sin host no conecta; caído, un solo aviso y la app sigue ───
describe('D: Redis se degrada con un solo aviso; sin REDIS_HOST no intenta conectar', () => {
    afterEach(async function() {
        // v12.44.859: cierre con tope de tiempo — un cliente que nunca conectó no debe colgar Jest.
        try {
            const redis = require('../src/utils/redis-cache');
            await Promise.race([redis.close(), new Promise(r => {
                // v12.44.859: el tope de la carrera con .unref() — si close() gana, este timer no
                // debe mantener vivo el proceso de Jest (era el handle abierto del aviso de salida).
                const t = setTimeout(r, 1500);
                if (typeof t.unref === 'function') t.unref();
            })]);
        } catch (e) {}
        jest.resetModules();
        delete process.env.REDIS_HOST;
        delete process.env.REDIS_PORT;
    }, 5000);

    test('sin REDIS_HOST: initRedis no crea cliente y no emite ningún aviso', async () => {
        jest.resetModules();
        const redis = require('../src/utils/redis-cache');
        const avisos = [];
        const originales = { warn: console.warn, error: console.error, log: console.log };
        console.warn = (...a) => avisos.push('WARN ' + a.join(' '));
        console.error = (...a) => avisos.push('ERROR ' + a.join(' '));
        console.log = (...a) => { if (String(a[0]).includes('[Redis]')) avisos.push('LOG ' + a.join(' ')); };
        let cliente;
        try {
            cliente = await redis.initRedis();
        } finally {
            console.warn = originales.warn; console.error = originales.error; console.log = originales.log;
        }
        // ROJO hoy: initRedis conectaba a localhost:6379 por defecto (cliente creado).
        expect(cliente).toBeNull();
        expect(redis.isRedisAvailable()).toBeFalsy(); // null && false → null (sin cliente no hay Redis)
        expect(avisos.length).toBe(0);
    });

    test('Redis configurado y caído: UN aviso de degradación y la app sigue funcionando sin caché', async () => {
        process.env.REDIS_HOST = '127.0.0.1';
        process.env.REDIS_PORT = '49999'; // puerto cerrado a propósito
        jest.resetModules();
        const redis = require('../src/utils/redis-cache');
        const avisos = [];
        const originales = { warn: console.warn, error: console.error, log: console.log };
        console.warn = (...a) => avisos.push('WARN ' + a.join(' '));
        console.error = (...a) => avisos.push('ERROR ' + a.join(' '));
        console.log = (...a) => { if (String(a[0]).includes('[Redis]')) avisos.push('LOG ' + a.join(' ')); };
        try {
            await redis.initRedis();          // fallo inicial → aviso de degradación
            await redis.get('qa-degradada');  // operación sobre Redis caído: SIN aviso nuevo
            await redis.set('qa-degradada', 1, 5);
            // ROJO hoy: 2 avisos por intento ("Max reconnect attempts" + "Connection failed").
            expect(avisos.length).toBe(1);
            expect(avisos[0]).toMatch(/warn/i);
        } finally {
            console.warn = originales.warn; console.error = originales.error; console.log = originales.log;
        }
        // La app sigue funcionando sin Redis: la caché en memoria responde.
        const NodeCache = require('node-cache');
        const cache = require('../src/utils/cache');
        const ncD = new NodeCache({ stdTTL: 60 });
        await cache.init(ncD, {});
        const { cacheOrFetch } = cache;
        await expect(cacheOrFetch('qa-sin-redis', () => 'DATO-FETCH')).resolves.toBe('DATO-FETCH');
        try { ncD.close(); } catch (e) {} // v12.44.859: no dejar el temporizador interno de NodeCache vivo
        await cache.init(null, { redis: false });
    }, 30000);
});

// ─── F: webhook de despliegue desactivado → 503 ───
describe('F: webhook de despliegue sin secreto configurado', () => {
    const payload = JSON.stringify({ ref: 'refs/heads/main', repository: { full_name: 'carlosh7/check' } });

    test('sin DEPLOY_WEBHOOK_SECRET responde 503 «desactivado en este servidor» (no 401)', async () => {
        delete process.env.DEPLOY_WEBHOOK_SECRET;
        const res = await request(deployApp)
            .post('/api/deploy/webhook')
            .set('content-type', 'application/json')
            .send(payload);
        // ROJO hoy: respondía 401 (parece que el secreto de quien llama está mal).
        expect(res.status).toBe(503);
        expect(res.body.error).toBe('Webhook de despliegue desactivado en este servidor');
    });

    test('con secreto configurado y firma inválida sigue respondiendo 401', async () => {
        process.env.DEPLOY_WEBHOOK_SECRET = 'qa-secreto-webhook-0123456789abcdef';
        const res = await request(deployApp)
            .post('/api/deploy/webhook')
            .set('content-type', 'application/json')
            .send(payload);
        expect(res.status).toBe(401);
    });
});
