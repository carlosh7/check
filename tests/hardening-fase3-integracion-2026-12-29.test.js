/**
 * Tests de integración de la Fase 3 — auditoría 2026-12-28 (v12.44.858).
 *
 * A23: la tabla `sessions` de la BASE GENERAL creada desde cero no tenía `stream_url` (esa columna
 * solo la añadía el esquema de las bases de evento, en database-manager.js). Crear o editar una
 * sesión de un evento sin base propia respondía 500 («no such column: stream_url»). Producción no
 * lo veía porque su base general tiene la columna por historia; lo destapó la suite completa
 * corrida sobre una copia limpia del repositorio.
 *
 * La prueba no depende del estado de la base de pruebas: el esquema se comrpueba sobre una base
 * vacía nueva y las rutas se ejercitan en un proceso aparte con su propio DATA_PATH temporal.
 */
require('dotenv').config();

const request = require('supertest');
const express = require('express');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');
const { initSchema } = require('../src/utils/schema');
const { createEventDatabase, deleteEventDatabase, closeAllConnections } = require('../src/utils/database-manager');
const sessionsRoutes = require('../src/routes/sessions.routes');

function columnas(conn, tabla) {
    return conn.prepare('PRAGMA table_info(' + tabla + ')').all().map(function(c) { return c.name; });
}

// Proceso aparte con una base creada desde cero: crea un evento sin base propia y una sesión, la
// edita con enlace de transmisión y devuelve los códigos HTTP. Imprime una línea JSON al final.
const GUION_HIJO = `
process.env.NODE_ENV = 'test';
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('./database');
const { generateToken } = require('./src/security/jwt');
const sessionsRoutes = require('./src/routes/sessions.routes');
const admin = { id: uuidv4(), username: 'qa-f3-hijo-' + Date.now() + '@test.local' };
const E = uuidv4();
const out = { columnas: [] };
(async () => {
    out.columnas = db.prepare('PRAGMA table_info(sessions)').all().map(c => c.name);
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA', 'APPROVED', ?)")
        .run(admin.id, admin.username, bcrypt.hashSync('Qa-F3-' + Date.now() + '!x', 10), new Date().toISOString());
    db.prepare("INSERT INTO events (id, user_id, name, date, location, status, created_at, has_own_db) VALUES (?, ?, ?, '2027-06-01', 'QA', 'ACTIVE', ?, 0)")
        .run(E, admin.id, 'Evento F3 hijo', new Date().toISOString());
    const token = generateToken({ userId: admin.id, username: admin.username, role: 'ADMIN' });
    const app = express();
    app.use(express.json());
    app.use('/api/sessions', sessionsRoutes);
    const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const base = 'http://127.0.0.1:' + server.address().port + '/api/sessions/' + E;
    const h = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    let res = await fetch(base, { method: 'POST', headers: h, body: JSON.stringify({ title: 'Ponencia de prueba' }) });
    out.crear = res.status; out.crearCuerpo = await res.text();
    res = await fetch(base, { method: 'POST', headers: h, body: JSON.stringify({ title: 'Con enlace', stream_url: 'https://ejemplo.test/en-vivo' }) });
    out.crearConEnlace = res.status; out.crearConEnlaceCuerpo = await res.text();
    let id = '';
    try { id = JSON.parse(out.crearCuerpo).id; } catch (e) {}
    res = await fetch(base + '/' + id, { method: 'PUT', headers: h, body: JSON.stringify({ title: 'Renombrada', stream_url: 'https://ejemplo.test/directo' }) });
    out.editar = res.status; out.editarCuerpo = await res.text();
    res = await fetch(base, { method: 'GET', headers: h });
    out.listar = res.status;
    try { out.fila = (await res.json()).find(s => s.id === id) || null; } catch (e) { out.fila = null; }
    server.close();
    db.prepare('DELETE FROM sessions WHERE event_id = ?').run(E);
    db.prepare('DELETE FROM events WHERE id = ?').run(E);
    db.prepare('DELETE FROM users WHERE id = ?').run(admin.id);
    console.log('RESULTADO_HIJO ' + JSON.stringify(out));
    process.exit(0);
})().catch(e => { console.log('RESULTADO_HIJO ' + JSON.stringify({ error: String(e.message).slice(0, 200) })); process.exit(0); });
`;

describe('Fase 3 — integración: A23, sessions.stream_url en la base general creada desde cero', function() {
    const tag = Date.now();
    const now = new Date().toISOString();
    const admin = { id: uuidv4(), username: 'qa-f3-admin-' + tag + '@test.local' };
    const E = uuidv4();           // evento SIN base propia: sus sesiones viven en la base general
    const E_PROPIA = uuidv4();    // evento CON base propia
    const app = express();
    let tokAdmin = '';
    let dirTemporal = '';
    let hijo = null;

    beforeAll(function() {
        app.use(express.json());
        app.use('/api/sessions', sessionsRoutes);
        dirTemporal = fs.mkdtempSync(path.join(os.tmpdir(), 'check-f3-'));
        db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA', 'APPROVED', ?)")
            .run(admin.id, admin.username, bcrypt.hashSync('Qa-F3-' + tag + '!x', 10), now);
        tokAdmin = generateToken({ userId: admin.id, username: admin.username, role: 'ADMIN' });
        db.prepare("INSERT INTO events (id, user_id, name, date, location, status, created_at, has_own_db) VALUES (?, ?, ?, '2027-06-01', 'QA', 'ACTIVE', ?, 0)")
            .run(E, admin.id, 'Evento F3 sin base propia ' + tag, now);
        db.prepare("INSERT INTO events (id, user_id, name, date, location, status, created_at, has_own_db) VALUES (?, ?, ?, '2027-06-01', 'QA', 'ACTIVE', ?, 1)")
            .run(E_PROPIA, admin.id, 'Evento F3 con base propia ' + tag, now);

        const r = spawnSync(process.execPath, ['-e', GUION_HIJO], {
            cwd: path.join(__dirname, '..'),
            env: Object.assign({}, process.env, { DATA_PATH: path.join(dirTemporal, 'datos'), NODE_ENV: 'test' }),
            encoding: 'utf8', timeout: 90000
        });
        const linea = String(r.stdout || '').split('\n').find(function(l) { return l.indexOf('RESULTADO_HIJO ') === 0; });
        hijo = linea ? JSON.parse(linea.slice('RESULTADO_HIJO '.length)) : { error: 'el proceso aparte no devolvió resultado: ' + String(r.stderr || '').slice(-300) };
    }, 120000);

    afterAll(function() {
        try { db.prepare('DELETE FROM sessions WHERE event_id IN (?, ?)').run(E, E_PROPIA); } catch (e) {}
        try { deleteEventDatabase(E_PROPIA); } catch (e) {}
        try { db.prepare('DELETE FROM events WHERE id IN (?, ?)').run(E, E_PROPIA); } catch (e) {}
        try { db.prepare('DELETE FROM users WHERE id = ?').run(admin.id); } catch (e) {}
        closeAllConnections();
        try { fs.rmSync(dirTemporal, { recursive: true, force: true }); } catch (e) {}
    });

    test('A23-1 el esquema, sobre una base vacía nueva, crea sessions con layout_id y stream_url', function() {
        const nueva = new Database(':memory:');
        initSchema(nueva);
        const cols = columnas(nueva, 'sessions');
        expect(cols).toEqual(expect.arrayContaining(['layout_id', 'stream_url']));
        nueva.close();
    });

    test('A23-2 repetir la inicialización del esquema no falla y la columna sigue ahí', function() {
        const nueva = new Database(':memory:');
        initSchema(nueva);
        expect(function() { initSchema(nueva); initSchema(nueva); }).not.toThrow();
        expect(columnas(nueva, 'sessions')).toEqual(expect.arrayContaining(['stream_url']));
        nueva.close();
    });

    test('A23-3 en un proceso con base creada desde cero, crear una sesión de un evento sin base propia responde 200', function() {
        expect(hijo.error).toBeUndefined();
        expect(hijo.columnas).toEqual(expect.arrayContaining(['stream_url']));
        expect(hijo.crear).toBe(200);
        expect(JSON.parse(hijo.crearCuerpo).success).toBe(true);
    });

    test('A23-4 crear una sesión con enlace de transmisión guarda el enlace', function() {
        expect(hijo.crearConEnlace).toBe(200);
    });

    test('A23-5 editar la sesión (título y enlace) responde 200 y los dos valores quedan guardados', function() {
        expect(hijo.editar).toBe(200);
        expect(JSON.parse(hijo.editarCuerpo).success).toBe(true);
        expect(hijo.fila).toMatchObject({ title: 'Renombrada', stream_url: 'https://ejemplo.test/directo' });
    });

    test('A23-6 la base de este entorno también tiene la columna y las rutas responden 200 sobre ella', async function() {
        expect(columnas(db, 'sessions')).toEqual(expect.arrayContaining(['stream_url']));
        const id = uuidv4();
        const alta = await request(app).post('/api/sessions/' + E).set('Authorization', 'Bearer ' + tokAdmin)
            .send({ title: 'Sesión F3', stream_url: 'https://ejemplo.test/a' });
        expect(alta.status).toBe(200);
        const edicion = await request(app).put('/api/sessions/' + E + '/' + id).set('Authorization', 'Bearer ' + tokAdmin)
            .send({ title: 'Editada F3', stream_url: 'https://ejemplo.test/b' });
        expect(edicion.status).toBe(200);
        expect(db.prepare('SELECT title, stream_url FROM sessions WHERE id = ?').get(JSON.parse(alta.text).id))
            .toMatchObject({ title: 'Sesión F3', stream_url: 'https://ejemplo.test/a' });
    });

    test('A23-7 una base de evento nueva sigue trayendo la columna', function() {
        expect(createEventDatabase(E_PROPIA)).not.toBeNull();
        const { getEventConnection } = require('../src/utils/database-manager');
        const conn = getEventConnection(E_PROPIA);
        expect(columnas(conn, 'sessions')).toEqual(expect.arrayContaining(['stream_url']));
    });
});
