/**
 * Hardening BI/estadísticas (v12.44.859 — auditoría 2026-12-28, Fase 4 / 10-bi)
 *
 * Qué mide: TODOS los eventos llevan base de datos propia (data/events/<id>.db) y los
 * invitados + check-ins viven ahí. Las rutas de BI que solo miraban la BD maestra no
 * veían a nadie. Esta prueba monta el escenario completo en una carpeta de datos
 * temporal y comprueba lo que DEBE responder cada ruta:
 *
 *   Escenario: 1 evento con BD propia y 5 invitados en su BD (2 con check-in), una copia
 *   vieja del primer invitado en la maestra (era pre-v12.44.848: el registro público
 *   guardaba en las dos) y una clave de API con scope analytics:read. Cada persona se
 *   cuenta UNA vez: 5 invitados, 2 check-ins.
 *
 *   Rutas medidas: /api/bi/trends, /api/bi/dashboard (panel BI), /api/bi/export/json,
 *   /api/bi/export/csv, /api/analytics y /api/v1/analytics (clave de API).
 *
 * Ejecutar (siempre con carpeta de datos temporal, NUNCA con data/ del repo):
 *   D=$(mktemp -d) && DATA_PATH=$D NODE_ENV=test npx jest tests/hardening-bi-2026-12-30.test.js --runInBand; rm -rf "$D"
 */
// v12.44.859 (integración, suite autosuficiente): esta prueba crea SIEMPRE su propia carpeta de datos y la
// fija ANTES de los require que la leen. Antes compartía la de toda la suite: como sus cifras suman todas
// las bases de evento de la carpeta, en la pasada completa contaban los datos que dejan otras pruebas
// (pasaba sola y fallaba en la suite). Mismo patrón que tests/backup-restore.test.js.
const path = require('path');
const fs = require('fs');
const os = require('os');
const qaDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'check-bi-'));
const prevDataPath = process.env.DATA_PATH;
process.env.DATA_PATH = qaDataRoot;
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3'); // para crear a mano la base «rota» del último caso

// NOTA (v12.44.859): al escribir esta prueba, initSchema llamaba a addColumnIfMissing('guests', …) ANTES
// del CREATE TABLE guests y el arranque en BD virgen reventaba; por eso se pre-creaba aquí una tabla
// `guests` incompleta como defensa. El arreglo raíz ya está en schema.js (M3), así que esa pre-creación
// se retira: era peligrosa (el esquema respeta una tabla existente y la dejaba a medias).
// BLOQUE RETIRADO (v12.44.859, integración): const preDb = new Database(…); preDb.exec(`CREATE TABLE IF NOT EXISTS guests (…)`); preDb.close();

const { db, createEventDatabase } = require('../database');
const { generateToken } = require('../src/security/jwt');
const statsRoutes = require('../src/routes/stats.routes');
const apikeysRoutes = require('../src/routes/apikeys.routes');

const N_GUESTS = 5;   // invitados del evento con BD propia
const N_CHECKED = 2;  // de ellos, con check-in
const NOW = new Date().toISOString();

// Lo que DEBE devolver cada ruta (se anota aquí para que el test sea su propio documento):
//   invitados totales = N_GUESTS (la copia vieja de la maestra NO suma de más)
//   check-ins totales = N_CHECKED

let adminId, adminToken, apiKeyRaw, eventId, eventName, masterRowsForEvent;
let brokenEventId = null; // evento con BD rota del último test (se limpia en afterAll)

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api', statsRoutes);
    app.use('/', apikeysRoutes);
    return app;
}

beforeAll(() => {
    // Usuario ADMIN de prueba
    adminId = uuidv4();
    db.prepare("INSERT INTO users (id, username, password, role, status, display_name, created_at) VALUES (?, ?, ?, 'ADMIN', 'APPROVED', ?, ?)")
      .run(adminId, 'bi-hardening-' + adminId.slice(0, 8) + '@check.local', bcrypt.hashSync(uuidv4(), 10), 'Admin BI', NOW);
    const admin = db.prepare("SELECT id, username, role FROM users WHERE id = ?").get(adminId);
    adminToken = generateToken({ userId: admin.id, username: admin.username, role: admin.role });

    // Evento con BD propia (así viven hoy los eventos: guests.routes escribe con getEventDb)
    eventId = uuidv4();
    eventName = 'Evento BI Hardening ' + adminId.slice(0, 6);
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at, has_own_db) VALUES (?, ?, ?, ?, 'ACTIVE', ?, 1)")
      .run(eventId, adminId, eventName, NOW.slice(0, 10), NOW);
    const eventDb = createEventDatabase(eventId);
    expect(eventDb).toBeTruthy();

    // N invitados en la BD DEL EVENTO; los dos primeros con check-in ahora mismo
    const ins = eventDb.prepare("INSERT INTO guests (id, event_id, name, email, checked_in, checkin_time, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (let i = 1; i <= N_GUESTS; i++) {
        const checked = i <= N_CHECKED ? 1 : 0;
        ins.run(uuidv4(), eventId, i === N_GUESTS ? '=HYPERLINK("http://mal")' : 'Invitado ' + i, 'inv' + i + '@bi.local', checked, checked ? NOW : null, NOW);
    }
    // Copia vieja en la MAESTRA (era pre-v12.44.848): el mismo primer invitado con estado rancio.
    // El dedupe debe excluirla para no contar a esa persona dos veces.
    const first = eventDb.prepare("SELECT id, event_id, name, email FROM guests WHERE event_id = ? AND name LIKE 'Invitado %' ORDER BY name LIMIT 1").get(eventId);
    db.prepare("INSERT INTO guests (id, event_id, name, email, checked_in, created_at) VALUES (?, ?, ?, ?, 0, ?)")
      .run(first.id, first.event_id, first.name, first.email, NOW);

    // Encargo: ¿la base general también guarda filas de esos eventos? Se comprueba aquí,
    // sobre la carpeta temporal (no sobre data/ del repo).
    masterRowsForEvent = db.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ?").get(eventId).c;

    // Clave de API con scope analytics:read (la cruda se devuelve UNA vez, como hace el router)
    const app = buildApp();
    return request(app)
        .post('/api/api-keys')
        .set('Authorization', 'Bearer ' + adminToken)
        .send({ name: 'bi-hardening', scopes: ['analytics:read'] })
        .expect(200)
        .then(res => { apiKeyRaw = res.body.key; expect(apiKeyRaw).toBeTruthy(); });
});

afterAll(() => {
    // Limpieza de la carpeta temporal: las suites que corren después (routers-smoke) deben
    // encontrar un sistema limpio, sin el evento con la BD rota.
    const events = [eventId, brokenEventId].filter(Boolean);
    for (const id of events) {
        try { db.prepare("DELETE FROM guests WHERE event_id = ?").run(id); } catch (e) {}
        try { db.prepare("DELETE FROM events WHERE id = ?").run(id); } catch (e) {}
        for (const suffix of ['', '-wal', '-shm']) {
            try { fs.unlinkSync(path.join(process.env.DATA_PATH, 'events', id + '.db' + suffix)); } catch (e) {}
        }
    }
    try { db.prepare("DELETE FROM api_keys WHERE name = 'bi-hardening'").run(); } catch (e) {}
    try { db.prepare("DELETE FROM users WHERE id = ?").run(adminId); } catch (e) {}
    // v12.44.859: la carpeta es propia de esta prueba → se borra entera, y la variable vuelve a su valor
    try { require('../src/utils/database-manager').closeAllConnections(); } catch (e) {}
    try { fs.rmSync(qaDataRoot, { recursive: true, force: true }); } catch (e) {}
    if (prevDataPath === undefined) delete process.env.DATA_PATH; else process.env.DATA_PATH = prevDataPath;
});

describe('Hardening BI v12.44.859 — escenario', () => {
    test('la BD del evento tiene los invitados reales y la maestra solo la copia vieja', () => {
        const eventDb = createEventDatabase(eventId);
        expect(eventDb.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ?").get(eventId).c).toBe(N_GUESTS);
        expect(eventDb.prepare("SELECT COUNT(*) as c FROM guests WHERE event_id = ? AND checked_in = 1").get(eventId).c).toBe(N_CHECKED);
        // Hallazgo medido: la maestra NO escribe los registros nuevos de eventos con BD propia
        // (solo queda la copia vieja que insertó esta prueba). Con la maestra sola, las rutas BI ven 1 invitado y 0 check-ins.
        expect(masterRowsForEvent).toBe(1);
    });

    test('/bi/trends: 5 invitados y 2 check-ins del evento, cada persona una vez', async () => {
        const res = await request(buildApp()).get('/api/bi/trends').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body.current.guests).toBe(N_GUESTS);
        expect(res.body.current.checkedIn).toBe(N_CHECKED);
        expect(res.body.parcial).toBeUndefined(); // sin BDs rotas no hay marca de parcial
    });

    test('panel /bi/dashboard: totalGuests=5, totalChecked=2, topEvents con el evento', async () => {
        const res = await request(buildApp()).get('/api/bi/dashboard').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body.system.totalGuests).toBe(N_GUESTS);
        expect(res.body.system.totalChecked).toBe(N_CHECKED);
        const mine = res.body.topEvents.find(e => e.id === eventId);
        expect(mine).toBeTruthy();
        expect(mine.guests).toBe(N_GUESTS);
        expect(mine.checked).toBe(N_CHECKED);
        const sumRegs = (res.body.trends.dailyRegistrations || []).reduce((a, r) => a + r.c, 0);
        expect(sumRegs).toBe(N_GUESTS);
        const sumHours = (res.body.hourlyDistribution || []).reduce((a, r) => a + r.c, 0);
        expect(sumHours).toBe(N_CHECKED);
    });

    test('/bi/export/json: system.guests=5, system.checkedIn=2, topEvents con el evento', async () => {
        const res = await request(buildApp()).get('/api/bi/export/json').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body.system.guests).toBe(N_GUESTS);
        expect(res.body.system.checkedIn).toBe(N_CHECKED);
        const mine = res.body.topEvents.find(e => e.name === eventName);
        expect(mine).toBeTruthy();
        expect(mine.guests).toBe(N_GUESTS);
        const sumTrends = (res.body.trends || []).reduce((a, r) => a + r.count, 0);
        expect(sumTrends).toBe(N_GUESTS);
    });

    test('/bi/export/csv: métricas correctas, sin datos personales y la celda-fórmula del evento sale neutralizada', async () => {
        // v12.44.859 (integración): el export lleva CIFRAS — el nombre de los invitados no va.
        // Para ver la neutralización se nombra el evento como una fórmula (sección «Evento,Invitados»).
        const maliciousEvent = '=HYPERLINK("http://mal")';
        db.prepare('UPDATE events SET name = ? WHERE id = ?').run(maliciousEvent, eventId);
        let res;
        try {
            res = await request(buildApp()).get('/api/bi/export/csv').set('Authorization', 'Bearer ' + adminToken);
        } finally {
            db.prepare('UPDATE events SET name = ? WHERE id = ?').run(eventName, eventId);
        }
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/text\/csv/);
        // evento con nombre '=HYPERLINK("http://mal")' → apóstrofo delante (csvCell/csvField)
        expect(res.text).toContain("'=HYPERLINK");
        expect(res.text).toContain('Invitados,' + N_GUESTS);
        expect(res.text).toContain('Check-in,' + N_CHECKED);
        // ningún dato personal de asistentes: ni la sección ni los nombres
        expect(res.text).not.toContain('Nombre,Evento');
        expect(res.text).not.toContain('Invitado 1');
    });

    test('/api/v1/analytics (clave de API, scope analytics:read): 5 invitados, 2 check-ins', async () => {
        const res = await request(buildApp()).get('/api/v1/analytics').set('x-api-key', apiKeyRaw);
        expect(res.status).toBe(200);
        expect(res.body.data.totalGuests).toBe(N_GUESTS);
        expect(res.body.data.totalChecked).toBe(N_CHECKED);
    });

    test('/api/analytics (panel de administración): 5 invitados, 2 check-ins, tendencia sumada', async () => {
        const res = await request(buildApp()).get('/api/analytics?period=30').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body.totalGuests).toBe(N_GUESTS);
        expect(res.body.totalChecked).toBe(N_CHECKED);
        const sumTrend = (res.body.trend || []).reduce((a, r) => a + r.c, 0);
        expect(sumTrend).toBe(N_GUESTS);
    });

    test('un evento con la BD rota no tumba la estadística: se salta, se avisa y la respuesta marca parcial', async () => {
        // Evento con BD propia corrupta a mano: tabla guests sin created_at ni checkin_time
        const brokenId = uuidv4();
        db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at, has_own_db) VALUES (?, ?, ?, ?, 'ACTIVE', ?, 1)")
          .run(brokenId, adminId, 'Evento BD rota ' + brokenId.slice(0, 6), NOW.slice(0, 10), NOW);
        const brokenPath = path.join(process.env.DATA_PATH, 'events', brokenId + '.db');
        const broken = new Database(brokenPath);
        broken.exec("CREATE TABLE guests (id TEXT PRIMARY KEY)"); // sin created_at/checkin_time: toda consulta que las use falla
        broken.close();
        brokenEventId = brokenId;

        // La estadística sigue en pie con los datos de las BDs sanas...
        const res = await request(buildApp()).get('/api/bi/trends').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body.current.guests).toBe(N_GUESTS);
        expect(res.body.current.checkedIn).toBe(N_CHECKED);
        // ...y la respuesta avisa de que hubo una BD omitida.
        expect(res.body.parcial).toBe(true);
    });
});
