/**
 * Tests de integridad de datos en el router de eventos — auditoría 2026-12-28 (v12.44.856)
 * Fija:
 *   A2 — DELETE /:id es UNA transacción en la maestra que limpia TODAS las tablas con event_id
 *        (lista fija generada con PRAGMA table_info), borra la base del evento y, si un paso
 *        falla a mitad, hace rollback y deja TODO intacto (nunca evento medio borrado).
 *   A5 — POST/DELETE /:id/database están retirados (410); los handlers Legacy quedan sin montar.
 *   M13 — POST /:id/clone copia categorías (ids nuevos), agenda/sesiones (sessions,
 *         session_guests, seat_layouts) y encuestas (survey_templates + survey_questions),
 *         con los invitados apuntando a las categorías NUEVAS de la copia.
 *   M1 — GET /calendar/data cuenta invitados en la base de cada evento (getEventDb).
 *   A1 — PUT /:id guarda en change_log la foto PREVIA del evento (leída antes del UPDATE).
 *   A3 — las rutas de pre-registros ya no se montan en este router (router nuevo F1-prereg).
 *
 * La base de datos es temporal (DATA_PATH de test); el test crea sus propios usuarios.
 */
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db, deleteEventDatabase, getEventConnection } = require('../database');
const { generateToken } = require('../src/security/jwt');

const eventsRoutes = require('../src/routes/events.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/events', eventsRoutes);
    return app;
}
const app = createTestApp();

const tag = Date.now();
const qaAdmin = { id: uuidv4(), username: `qa-events-admin-${tag}@test.local` };
const tokens = {};
const eventIds = []; // todos los eventos creados por este test (para limpieza final)

function nuevoEvento(nombre) {
    return request(app).post('/api/events')
        .set('Authorization', 'Bearer ' + tokens.admin)
        .send({ name: nombre || ('QA eventos ' + tag), date: '2026-12-01', location: 'Sala QA', description: 'Evento de prueba de integridad' });
}

// Ruta del archivo de la base de un evento (DATA_PATH temporal del test)
function eventDbFile(id, suffix) {
    return path.join(process.env.DATA_PATH || '.', 'events', id + '.db' + (suffix || ''));
}

// Recorre DINÁMICAMENTE todas las tablas de la maestra con columna event_id y devuelve
// cuántas filas quedan con ese event_id (por tabla). No usa la lista fija del router:
// así se verifica que la lista fija del borrado cubre TODO el esquema real.
function filasHuerfanas(eventId) {
    const tablas = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
    const restos = {};
    for (const t of tablas) {
        const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
        if (!cols.includes('event_id')) continue;
        const n = db.prepare(`SELECT COUNT(*) as c FROM ${t} WHERE event_id = ?`).get(eventId).c;
        if (n > 0) restos[t] = n;
    }
    return restos;
}

beforeAll(function() {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA Events Admin', 'APPROVED', ?)")
        .run(qaAdmin.id, qaAdmin.username, bcrypt.hashSync('QaEvents-Admin-' + tag + '!x', 10), now);
    tokens.admin = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
});

afterAll(function() {
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    for (const id of eventIds) {
        try { deleteEventDatabase(id); } catch (e) {}
        for (const suffix of ['', '-wal', '-shm']) {
            try { fs.rmSync(eventDbFile(id, suffix), { force: true }); } catch (e) {}
        }
        clean("DELETE FROM user_events WHERE event_id = ?", id);
        clean("DELETE FROM events WHERE id = ?", id);
    }
    clean("DELETE FROM users WHERE id = ?", qaAdmin.id);
});

// ═══════════════════════════════════════════════════════════════════
// A2 — borrado transaccional y limpio
// ═══════════════════════════════════════════════════════════════════
describe('A2 — DELETE /:id transaccional: borra TODO o NADA', () => {
    let ev = null;

    function sembrarFilas(eventId) {
        const now = new Date().toISOString();
        // Invitados en la BASE PROPIA del evento (los invitados de eventos con base propia viven ahí)
        const evDb = getEventConnection(eventId);
        const g1 = uuidv4(), g2 = uuidv4();
        evDb.prepare("INSERT INTO guests (id, event_id, name, email, qr_token, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(g1, eventId, 'Invitado BD evento 1', 'g1@test.local', 'qr-' + g1, now);
        evDb.prepare("INSERT INTO guests (id, event_id, name, email, qr_token, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(g2, eventId, 'Invitado BD evento 2', 'g2@test.local', 'qr-' + g2, now);

        // Filas en la MAESTRA — con FK real hacia events (sin cascada)…
        const maestroGuest = uuidv4(); // invitado sembrado en la maestra (evento sin base propia queda así)
        db.prepare("INSERT INTO guests (id, event_id, name, qr_token, created_at) VALUES (?, ?, ?, ?, ?)")
            .run(maestroGuest, eventId, 'Invitado maestra', 'qrm-' + maestroGuest, now);
        db.prepare("INSERT OR IGNORE INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)")
            .run(uuidv4(), qaAdmin.id, eventId, now); // FK real NO ACTION -> events (el POST ya creó la del creador: UNIQUE(user_id, event_id))
        db.prepare("INSERT INTO change_log (id, event_id, entity_type, entity_id, action, user_id, created_at) VALUES (?, ?, 'event', ?, 'updated', ?, ?)")
            .run(uuidv4(), eventId, eventId, qaAdmin.id, now); // FK real NO ACTION
        db.prepare("INSERT INTO event_agenda (id, event_id, title, start_time, created_at) VALUES (?, ?, ?, ?, ?)")
            .run(uuidv4(), eventId, 'Sesión de apertura', '09:00', now); // FK real NO ACTION
        db.prepare("INSERT INTO pre_registrations (id, event_id, name, email, status, registered_at) VALUES (?, ?, ?, ?, 'PENDING', ?)")
            .run(uuidv4(), eventId, 'Pre registro QA', 'pre@test.local', now); // FK real NO ACTION
        db.prepare("INSERT INTO survey_templates (id, event_id, title, status, created_at) VALUES (?, ?, ?, 'draft', ?)")
            .run(uuidv4(), eventId, 'Encuesta satisfacción', now); // FK real NO ACTION
        const campId = uuidv4();
        // v12.44.856 (integración): una cuenta de correo del evento y la campaña VINCULADA a ella
        // (email_campaigns.account_id → email_accounts.id, FK NO ACTION): obliga a borrar la campaña
        // antes que la cuenta, o el borrado revienta con "FOREIGN KEY constraint failed".
        const cuentaId = uuidv4();
        db.prepare("INSERT INTO email_accounts (id, event_id, name, sender_email) VALUES (?, ?, 'Cuenta QA', 'cuenta@test.local')").run(cuentaId, eventId);
        db.prepare("INSERT INTO email_campaigns (id, event_id, name, status, account_id) VALUES (?, ?, ?, 'draft', ?)").run(campId, eventId, 'Campaña QA', cuentaId); // FK real NO ACTION
        db.prepare("INSERT INTO email_logs (id, campaign_id, recipient_email, status) VALUES (?, ?, ?, 'sent')").run(uuidv4(), campId, 'x@test.local'); // hija sin event_id, FK NO ACTION -> campaigns
        db.prepare("INSERT INTO email_queue (id, campaign_id, recipient_email, status) VALUES (?, ?, ?, 'pending')").run(uuidv4(), campId, 'y@test.local'); // idem
        const raffleId = uuidv4();
        db.prepare("INSERT INTO raffles (id, event_id, name, created_at) VALUES (?, ?, ?, ?)").run(raffleId, eventId, 'Sorteo QA', now); // FK real NO ACTION
        db.prepare("INSERT INTO raffle_spins (id, raffle_id, winner_name) VALUES (?, ?, 'Ganador QA')").run(uuidv4(), raffleId); // hija sin event_id, FK NO ACTION -> raffles
        const badgeId = uuidv4();
        db.prepare("INSERT INTO badges (id, event_id, name) VALUES (?, ?, 'Badge QA')").run(badgeId, eventId);
        db.prepare("INSERT INTO guest_badges (id, badge_id, guest_id) VALUES (?, ?, ?)").run(uuidv4(), badgeId, maestroGuest); // hija sin event_id, FK NO ACTION -> guests

        // … y SIN FK (las que hoy quedaban huérfanas):
        db.prepare("INSERT INTO leaderboard (id, event_id, guest_id, points) VALUES (?, ?, ?, 10)").run(uuidv4(), eventId, maestroGuest);
        db.prepare("INSERT INTO point_history (id, event_id, guest_id, points, created_at) VALUES (?, ?, ?, 5, ?)").run(uuidv4(), eventId, maestroGuest, now);
        db.prepare("INSERT INTO networking_connections (id, event_id, from_guest_id, to_guest_id) VALUES (?, ?, ?, ?)").run(uuidv4(), eventId, maestroGuest, maestroGuest);
        db.prepare("INSERT INTO polls (id, event_id, title, created_at) VALUES (?, ?, 'Encuesta rápida QA', ?)").run(uuidv4(), eventId, now);
        db.prepare("INSERT INTO guest_categories (id, event_id, name) VALUES (?, ?, 'VIP maestra')").run(uuidv4(), eventId);
        db.prepare("INSERT INTO guest_status_log (guest_id, event_id, from_status, to_status, changed_by) VALUES (?, ?, 'lead', 'attended', ?)").run(maestroGuest, eventId, qaAdmin.id);
        for (const tabla of ['fortunas', 'raspas', 'slots', 'trivias']) {
            db.prepare(`INSERT INTO ${tabla} (id, event_id, name, created_at) VALUES (?, ?, ?, ?)`).run(uuidv4(), eventId, tabla + ' QA', now);
        }
        db.prepare("INSERT INTO quizzes (id, event_id, name, description, created_at) VALUES (?, ?, 'Quiz QA', 'desc', ?)").run(uuidv4(), eventId, now);
        db.prepare("INSERT INTO sessions (id, event_id, title, created_at) VALUES (?, ?, 'Sesión maestra QA', ?)").run(uuidv4(), eventId, now);
        db.prepare("INSERT INTO webhooks (id, event_id, name, url, events, created_at) VALUES (?, ?, 'Hook QA', 'https://ejemplo.local/hook', 'event.deleted', ?)").run(uuidv4(), eventId, now);
        return { maestroGuest, g1, g2 };
    }

    test('1. el evento nace con base propia (política por defecto)', async () => {
        const res = await nuevoEvento('QA borrado transaccional ' + tag);
        expect(res.status).toBe(200);
        ev = res.body.eventId;
        eventIds.push(ev);
        expect(fs.existsSync(eventDbFile(ev))).toBe(true);
    });

    test('2. el borrado limpia la maestra completa, la base del evento y su archivo', async () => {
        const sembrado = sembrarFilas(ev);
        // Antes de borrar: hay filas con ese event_id (si el sembrado falló, que se note aquí)
        const antes = filasHuerfanas(ev);
        expect(Object.keys(antes).length).toBeGreaterThan(5);
        expect(antes['leaderboard']).toBeGreaterThan(0);
        expect(db.prepare('SELECT COUNT(*) as c FROM events WHERE id = ?').get(ev).c).toBe(1);
        expect(db.prepare('SELECT COUNT(*) as c FROM email_campaigns WHERE event_id = ?').get(ev).c).toBe(1);

        const del = await request(app).delete('/api/events/' + ev).set('Authorization', 'Bearer ' + tokens.admin);
        expect(del.status).toBe(200);
        expect(del.body.success).toBe(true);

        // El evento ya no existe
        const get = await request(app).get('/api/events/' + ev).set('Authorization', 'Bearer ' + tokens.admin);
        expect(get.status).toBe(404);

        // CERO filas con ese event_id en TODAS las tablas de la maestra con event_id
        expect(filasHuerfanas(ev)).toEqual({});

        // Las hijas sin event_id también quedaron limpias (por sus padres)
        expect(db.prepare('SELECT COUNT(*) as c FROM email_logs WHERE campaign_id IN (SELECT id FROM email_campaigns WHERE event_id = ?)').get(ev).c).toBe(0);
        expect(db.prepare('SELECT COUNT(*) as c FROM guest_badges WHERE guest_id = ?').get(sembrado.maestroGuest).c).toBe(0);
        expect(db.prepare('SELECT COUNT(*) as c FROM raffle_spins WHERE raffle_id IN (SELECT id FROM raffles WHERE event_id = ?)').get(ev).c).toBe(0);

        // La base del evento y sus restos WAL ya no existen
        expect(fs.existsSync(eventDbFile(ev))).toBe(false);
        expect(fs.existsSync(eventDbFile(ev, '-wal'))).toBe(false);
        expect(fs.existsSync(eventDbFile(ev, '-shm'))).toBe(false);
    });

    test('3. fallo forzado a MITAD del borrado: rollback completo, todo queda intacto', async () => {
        const res = await nuevoEvento('QA rollback borrado ' + tag);
        expect(res.status).toBe(200);
        const ev2 = res.body.eventId;
        eventIds.push(ev2);
        const sembrado = sembrarFilas(ev2);
        const ev2Db = getEventConnection(ev2);
        expect(ev2Db.prepare('SELECT COUNT(*) as c FROM guests WHERE event_id = ?').get(ev2).c).toBe(2);
        expect(db.prepare('SELECT COUNT(*) as c FROM leaderboard WHERE event_id = ?').get(ev2).c).toBe(1);

        // Espía: el DELETE final de la fila events falla a propósito (está al final de la transacción,
        // así el resto de borrados ya se habrá ejecutado y el rollback debe deshacerlos TODOS)
        const origPrepare = db.prepare.bind(db);
        const spy = jest.spyOn(db, 'prepare').mockImplementation(function(sql) {
            if (sql === 'DELETE FROM events WHERE id = ?') throw new Error('FALLO FORZADO A MITAD (test)');
            return origPrepare(sql);
        });
        let del;
        try {
            del = await request(app).delete('/api/events/' + ev2).set('Authorization', 'Bearer ' + tokens.admin);
        } finally {
            spy.mockRestore();
        }
        expect(del.status).toBe(500);
        expect(del.body.success).toBe(false);
        expect(del.body.error).toMatch(/Error al eliminar el evento/);

        // TODO intacto: evento, filas de la maestra, invitados en su base y archivo en disco
        expect(db.prepare('SELECT COUNT(*) as c FROM events WHERE id = ?').get(ev2).c).toBe(1);
        expect(db.prepare('SELECT COUNT(*) as c FROM leaderboard WHERE event_id = ?').get(ev2).c).toBe(1);
        expect(ev2Db.prepare('SELECT COUNT(*) as c FROM guests WHERE event_id = ?').get(ev2).c).toBe(2);
        expect(fs.existsSync(eventDbFile(ev2))).toBe(true);

        // El borrado REAL (sin el fallo) ahora sí funciona y limpia todo
        const del2 = await request(app).delete('/api/events/' + ev2).set('Authorization', 'Bearer ' + tokens.admin);
        expect(del2.status).toBe(200);
        expect(filasHuerfanas(ev2)).toEqual({});
        expect(fs.existsSync(eventDbFile(ev2))).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════════
// A5 — conmutador de base de datos retirado (410)
// ═══════════════════════════════════════════════════════════════════
describe('A5 — POST/DELETE /:id/database responden 410 y no tocan nada', () => {
    let ev = null;

    test('prepara: evento con base propia e invitados', async () => {
        const res = await nuevoEvento('QA conmutador BD ' + tag);
        expect(res.status).toBe(200);
        ev = res.body.eventId;
        eventIds.push(ev);
        const evDb = getEventConnection(ev);
        evDb.prepare("INSERT INTO guests (id, event_id, name, qr_token, created_at) VALUES (?, ?, ?, ?, ?)")
            .run(uuidv4(), ev, 'Invitado conmutador', 'qr-' + uuidv4(), new Date().toISOString());
        expect(evDb.prepare('SELECT COUNT(*) as c FROM guests WHERE event_id = ?').get(ev).c).toBe(1);
    });

    test('POST /:id/database → 410 Retirado por seguridad; los invitados siguen', async () => {
        const res = await request(app).post('/api/events/' + ev + '/database')
            .set('Authorization', 'Bearer ' + tokens.admin).send({});
        expect(res.status).toBe(410);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toMatch(/^Retirado por seguridad/);
        const evDb = getEventConnection(ev);
        expect(evDb.prepare('SELECT COUNT(*) as c FROM guests WHERE event_id = ?').get(ev).c).toBe(1);
        expect(fs.existsSync(eventDbFile(ev))).toBe(true);
    });

    test('DELETE /:id/database → 410 Retirado por seguridad; NO borra la base ni los invitados', async () => {
        const res = await request(app).delete('/api/events/' + ev + '/database')
            .set('Authorization', 'Bearer ' + tokens.admin);
        expect(res.status).toBe(410);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toMatch(/^Retirado por seguridad/);
        const evDb = getEventConnection(ev);
        expect(evDb.prepare('SELECT COUNT(*) as c FROM guests WHERE event_id = ?').get(ev).c).toBe(1);
        expect(fs.existsSync(eventDbFile(ev))).toBe(true);
        // el flag has_own_db NO cambia (el handler retirado lo habría puesto a 0)
        expect(db.prepare('SELECT has_own_db FROM events WHERE id = ?').get(ev).has_own_db).toBe(1);
    });

    test('GET /:id/database sigue vivo y solo informa', async () => {
        const res = await request(app).get('/api/events/' + ev + '/database')
            .set('Authorization', 'Bearer ' + tokens.admin);
        expect(res.status).toBe(200);
        expect(res.body.eventId).toBe(ev);
        expect(res.body.status).toBe('active');
    });
});

// ═══════════════════════════════════════════════════════════════════
// M13 — clon completo (categorías, agenda/sesiones, encuestas)
// ═══════════════════════════════════════════════════════════════════
describe('M13 — POST /:id/clone copia categorías, sesiones y encuestas con ids nuevos', () => {
    let orig = null, clon = null;
    let catA, catB, g1, g2, g3, ses1, ses2;

    test('prepara: original con 2 categorías, 3 invitados, 2 sesiones, agenda y 1 encuesta con 2 preguntas', async () => {
        const res = await nuevoEvento('QA clon original ' + tag);
        expect(res.status).toBe(200);
        orig = res.body.eventId;
        eventIds.push(orig);
        const now = new Date().toISOString();
        const evDb = getEventConnection(orig);

        catA = uuidv4(); catB = uuidv4();
        evDb.prepare("INSERT INTO guest_categories (id, event_id, name, color, capacity, sort_order, created_at) VALUES (?, ?, 'Prensa', '#ff0000', 0, 1, ?)").run(catA, orig, now);
        evDb.prepare("INSERT INTO guest_categories (id, event_id, name, color, capacity, sort_order, created_at) VALUES (?, ?, 'Invitados', '#00ff00', 0, 2, ?)").run(catB, orig, now);

        g1 = uuidv4(); g2 = uuidv4(); g3 = uuidv4();
        evDb.prepare("INSERT INTO guests (id, event_id, name, email, category_id, qr_token, created_at) VALUES (?, ?, 'Ana Prensa', 'ana@test.local', ?, ?, ?)").run(g1, orig, catA, 'qr-' + g1, now);
        evDb.prepare("INSERT INTO guests (id, event_id, name, email, category_id, qr_token, created_at) VALUES (?, ?, 'Beto Prensa', 'beto@test.local', ?, ?, ?)").run(g2, orig, catA, 'qr-' + g2, now);
        evDb.prepare("INSERT INTO guests (id, event_id, name, email, category_id, qr_token, created_at) VALUES (?, ?, 'Caro Invitada', 'caro@test.local', ?, ?, ?)").run(g3, orig, catB, 'qr-' + g3, now);

        ses1 = uuidv4(); ses2 = uuidv4();
        evDb.prepare("INSERT INTO sessions (id, event_id, title, start_time, sort_order, created_at) VALUES (?, ?, 'Sesión mañana', '09:00', 1, ?)").run(ses1, orig, now);
        evDb.prepare("INSERT INTO sessions (id, event_id, title, start_time, sort_order, created_at) VALUES (?, ?, 'Sesión tarde', '16:00', 2, ?)").run(ses2, orig, now);
        evDb.prepare("INSERT INTO session_guests (id, session_id, guest_id, event_id, created_at) VALUES (?, ?, ?, ?, ?)").run(uuidv4(), ses1, g1, orig, now);

        db.prepare("INSERT INTO event_agenda (id, event_id, title, start_time, created_at) VALUES (?, ?, 'Registro y café', '08:00', ?)").run(uuidv4(), orig, now);
        db.prepare("INSERT INTO event_agenda (id, event_id, title, start_time, created_at) VALUES (?, ?, 'Cierre', '18:00', ?)").run(uuidv4(), orig, now);

        const t1 = uuidv4();
        db.prepare("INSERT INTO survey_templates (id, event_id, title, status, created_at) VALUES (?, ?, 'Encuesta post evento', 'published', ?)").run(t1, orig, now);
        db.prepare("INSERT INTO survey_questions (id, template_id, type, title, required, order_index, created_at) VALUES (?, ?, 'short_text', '¿Cómo nos conociste?', 1, 0, ?)").run(uuidv4(), t1, now);
        db.prepare("INSERT INTO survey_questions (id, template_id, type, title, required, order_index, created_at) VALUES (?, ?, 'rating', 'Puntúa el evento', 1, 1, ?)").run(uuidv4(), t1, now);

        // comprobación del sembrado
        expect(evDb.prepare('SELECT COUNT(*) as c FROM guests WHERE event_id = ?').get(orig).c).toBe(3);
    });

    test('el clon trae TODO con ids propios y los invitados apuntan a las categorías NUEVAS', async () => {
        const res = await request(app).post('/api/events/' + orig + '/clone')
            .set('Authorization', 'Bearer ' + tokens.admin)
            .send({ copyGuests: true });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        clon = res.body.eventId;
        eventIds.push(clon);

        // la copia nace con base propia SIEMPRE
        const fila = db.prepare('SELECT name, has_own_db, kiosk_token FROM events WHERE id = ?').get(clon);
        expect(fila.has_own_db).toBe(1);
        expect(fila.name).toMatch(/\(copia\)$/);
        const origKiosk = db.prepare('SELECT kiosk_token FROM events WHERE id = ?').get(orig).kiosk_token;
        expect(fila.kiosk_token).toBeTruthy();
        expect(fila.kiosk_token).not.toBe(origKiosk);
        expect(fs.existsSync(eventDbFile(clon))).toBe(true);

        const cloneDb = getEventConnection(clon);

        // ── categorías: 2, con ids DISTINTOS a las del original ──
        const catsClon = cloneDb.prepare('SELECT * FROM guest_categories WHERE event_id = ? ORDER BY sort_order').all(clon);
        expect(catsClon.length).toBe(2);
        expect(catsClon.map(c => c.id).sort()).not.toContain(catA);
        expect(catsClon.map(c => c.id).sort()).not.toContain(catB);
        const mapaCats = {}; // nombre nuevo -> id nuevo
        for (const c of catsClon) mapaCats[c.name] = c.id;
        expect(mapaCats['Prensa']).toBeTruthy();
        expect(mapaCats['Invitados']).toBeTruthy();

        // ── invitados: 3, cada uno apuntando a la categoría NUEVA equivalente (por nombre) ──
        const guestsClon = cloneDb.prepare('SELECT * FROM guests WHERE event_id = ?').all(clon);
        expect(guestsClon.length).toBe(3);
        const porNombre = {};
        for (const g of guestsClon) porNombre[g.name] = g;
        expect(porNombre['Ana Prensa'].category_id).toBe(mapaCats['Prensa']);
        expect(porNombre['Beto Prensa'].category_id).toBe(mapaCats['Prensa']);
        expect(porNombre['Caro Invitada'].category_id).toBe(mapaCats['Invitados']);
        // ningún invitado de la copia conserva un category_id del ORIGINAL
        for (const g of guestsClon) expect([catA, catB]).not.toContain(g.category_id);
        // cada invitado copiado tiene qr_token propio
        const tokensClon = guestsClon.map(g => g.qr_token);
        expect(new Set(tokensClon).size).toBe(3);

        // ── sesiones: 2 con ids nuevos ──
        const sesClon = cloneDb.prepare('SELECT * FROM sessions WHERE event_id = ? ORDER BY sort_order').all(clon);
        expect(sesClon.length).toBe(2);
        expect(sesClon.map(s => s.id)).not.toContain(ses1);
        expect(sesClon.map(s => s.id)).not.toContain(ses2);
        expect(sesClon.map(s => s.title)).toEqual(['Sesión mañana', 'Sesión tarde']);

        // ── asignación invitado-sesión remapeada ──
        const sg = cloneDb.prepare('SELECT * FROM session_guests WHERE event_id = ?').all(clon);
        expect(sg.length).toBe(1);
        expect(sg[0].session_id).toBe(sesClon[0].id);
        expect(sg[0].guest_id).toBe(porNombre['Ana Prensa'].id);

        // ── agenda (event_agenda, en la maestra): misma cantidad, ids nuevos ──
        const agendaOrig = db.prepare('SELECT title FROM event_agenda WHERE event_id = ? ORDER BY start_time').all(orig);
        const agendaClon = db.prepare('SELECT title FROM event_agenda WHERE event_id = ? ORDER BY start_time').all(clon);
        expect(agendaClon.length).toBe(agendaOrig.length);
        expect(agendaClon.map(a => a.title)).toEqual(agendaOrig.map(a => a.title));

        // ── encuestas (maestra): 1 con 2 preguntas, event_id del clon, template nuevo ──
        const tplOrig = db.prepare('SELECT * FROM survey_templates WHERE event_id = ?').all(orig);
        const tplClon = db.prepare('SELECT * FROM survey_templates WHERE event_id = ?').all(clon);
        expect(tplClon.length).toBe(1);
        expect(tplClon[0].title).toBe(tplOrig[0].title);
        expect(tplClon[0].id).not.toBe(tplOrig[0].id);
        expect(tplClon[0].total_responses).toBe(0);
        const qClon = db.prepare('SELECT title FROM survey_questions WHERE template_id = ? ORDER BY order_index').all(tplClon[0].id);
        expect(qClon.length).toBe(2);
        expect(qClon[0].title).toBe('¿Cómo nos conociste?');
        expect(qClon[1].title).toBe('Puntúa el evento');

        // el original quedó INTACTO
        const evDb = getEventConnection(orig);
        expect(evDb.prepare('SELECT COUNT(*) as c FROM guests WHERE event_id = ?').get(orig).c).toBe(3);
        expect(evDb.prepare('SELECT COUNT(*) as c FROM guest_categories WHERE event_id = ?').get(orig).c).toBe(2);
        expect(db.prepare('SELECT COUNT(*) as c FROM survey_questions WHERE template_id IN (SELECT id FROM survey_templates WHERE event_id = ?)').get(orig).c).toBe(2);
    });
});

// ═══════════════════════════════════════════════════════════════════
// M1 — calendario con conteos de la base correcta
// ═══════════════════════════════════════════════════════════════════
describe('M1 — GET /calendar/data cuenta invitados en la base de cada evento', () => {
    let ev = null;

    test('evento con base propia y 3 invitados (1 check-in) → el calendario los cuenta (no cero)', async () => {
        const res = await nuevoEvento('QA calendario ' + tag);
        expect(res.status).toBe(200);
        ev = res.body.eventId;
        eventIds.push(ev);
        const now = new Date().toISOString();
        const evDb = getEventConnection(ev);
        const g1 = uuidv4(), g2 = uuidv4(), g3 = uuidv4();
        evDb.prepare("INSERT INTO guests (id, event_id, name, qr_token, created_at) VALUES (?, ?, 'Cal 1', ?, ?)").run(g1, ev, 'qr-' + g1, now);
        evDb.prepare("INSERT INTO guests (id, event_id, name, qr_token, created_at) VALUES (?, ?, 'Cal 2', ?, ?)").run(g2, ev, 'qr-' + g2, now);
        evDb.prepare("INSERT INTO guests (id, event_id, name, qr_token, created_at) VALUES (?, ?, 'Cal 3', ?, ?)").run(g3, ev, 'qr-' + g3, now);
        evDb.prepare("UPDATE guests SET checked_in = 1, checkin_time = ? WHERE id = ?").run(now, g1);

        const cal = await request(app).get('/api/events/calendar/data?year=2026&month=12')
            .set('Authorization', 'Bearer ' + tokens.admin);
        expect(cal.status).toBe(200);
        expect(cal.body.year).toBe(2026);
        expect(cal.body.month).toBe(12);
        expect(Array.isArray(cal.body.events)).toBe(true);
        const mio = cal.body.events.find(e => e.id === ev);
        expect(mio).toBeTruthy();
        expect(mio.guest_count).toBe(3);      // antes: 0 (solo miraba la maestra)
        expect(mio.checked_in_count).toBe(1); // antes: 0
        expect(Object.keys(mio)).toEqual(expect.arrayContaining(['id', 'name', 'date', 'end_date', 'location', 'status', 'guest_count', 'checked_in_count']));
    });
});

// ═══════════════════════════════════════════════════════════════════
// A1 — PUT /:id guarda la foto PREVIA en change_log
// ═══════════════════════════════════════════════════════════════════
describe('A1 — PUT /:id registra old_value con el estado ANTERIOR (deshacer re-aplica lo viejo)', () => {
    let ev = null;
    const nombreOriginal = 'QA foto previa ' + tag;

    test('prepara evento con nombre conocido', async () => {
        const res = await nuevoEvento(nombreOriginal);
        expect(res.status).toBe(200);
        ev = res.body.eventId;
        eventIds.push(ev);
    });

    test('tras el UPDATE, change_log tiene old=nombre previo y new=nombre nuevo', async () => {
        const nombreNuevo = nombreOriginal + ' EDITADO';
        const put = await request(app).put('/api/events/' + ev)
            .set('Authorization', 'Bearer ' + tokens.admin)
            .send({ name: nombreNuevo });
        expect(put.status).toBe(200);

        const log = db.prepare("SELECT old_value, new_value FROM change_log WHERE event_id = ? AND entity_type = 'event' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(ev);
        expect(log).toBeTruthy();
        const oldData = JSON.parse(log.old_value);
        const newData = JSON.parse(log.new_value);
        expect(oldData.name).toBe(nombreOriginal); // ANTES del cambio (no el nuevo, como pasaba en A1)
        expect(newData.name).toBe(nombreNuevo);
        expect(db.prepare('SELECT name FROM events WHERE id = ?').get(ev).name).toBe(nombreNuevo);
    });
});

// ═══════════════════════════════════════════════════════════════════
// A3 — las rutas de pre-registros ya no se montan en este router
// ═══════════════════════════════════════════════════════════════════
describe('A3 — pre-registros desmontadas (el router nuevo de F1-prereg las atiende)', () => {
    let ev = null;

    test('prepara evento y un pre-registro PENDING', async () => {
        const res = await nuevoEvento('QA prereg desmontado ' + tag);
        expect(res.status).toBe(200);
        ev = res.body.eventId;
        eventIds.push(ev);
        db.prepare("INSERT INTO pre_registrations (id, event_id, name, email, status, registered_at) VALUES (?, ?, 'Pendiente QA', 'pend@test.local', 'PENDING', ?)")
            .run(uuidv4(), ev, new Date().toISOString());
    });

    test('GET /:id/pre-registrations ya NO responde el handler viejo de este router', async () => {
        // El handler viejo respondía 200 con el array de pre-registros. Desmontado, la petición
        // no matchea aquí (en la app real la atenderá src/routes/preregistrations.routes.js).
        const res = await request(app).get('/api/events/' + ev + '/pre-registrations')
            .set('Authorization', 'Bearer ' + tokens.admin);
        expect(res.status).toBe(404);
    });

    test('PUT /pre-registrations/:id/status ya NO responde el handler viejo de este router', async () => {
        const res = await request(app).put('/api/events/pre-registrations/no-existe/status')
            .set('Authorization', 'Bearer ' + tokens.admin)
            .send({ status: 'APPROVED' });
        expect(res.status).toBe(404);
    });
});

// ═══════════════════════════════════════════════════════════════════
// Integración (v12.44.856): lo que apareció al cruzar el borrado y el clonado con una instalación real.
// En producción existe consent_logs (registro legal de consentimientos, con event_id) y NINGUNA de las
// listas fijas la contenía, porque esa tabla la crea otro archivo que no es src/utils/schema.js.
// ═══════════════════════════════════════════════════════════════════
describe('Integración — el borrado descubre las tablas en la base REAL, no en una lista fija', () => {
    const tablaOculta = 'qa_tabla_fuera_de_lista_' + tag;

    test('1. una tabla con event_id creada por OTRO archivo (ausente de la lista fija) también se limpia', async () => {
        const res = await nuevoEvento('QA tabla fuera de lista ' + tag);
        expect(res.status).toBe(200);
        const ev = res.body.eventId;
        eventIds.push(ev);
        // Simula consent_logs: misma forma (id, event_id, datos personales), creada fuera de schema.js
        db.exec(`CREATE TABLE IF NOT EXISTS ${tablaOculta} (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, email TEXT, consent_type TEXT, created_at TEXT)`);
        try {
            db.prepare(`INSERT INTO ${tablaOculta} (id, event_id, email, consent_type, created_at) VALUES (?, ?, 'persona@test.local', 'registration', ?)`)
                .run(uuidv4(), ev, new Date().toISOString());
            expect(db.prepare(`SELECT COUNT(*) as c FROM ${tablaOculta} WHERE event_id = ?`).get(ev).c).toBe(1);

            const del = await request(app).delete('/api/events/' + ev).set('Authorization', 'Bearer ' + tokens.admin);
            expect(del.status).toBe(200);
            expect(db.prepare(`SELECT COUNT(*) as c FROM ${tablaOculta} WHERE event_id = ?`).get(ev).c).toBe(0);
        } finally {
            db.exec(`DROP TABLE IF EXISTS ${tablaOculta}`);
        }
    });

    test('2. el orden calculado borra las hijas antes que los padres de las claves foráneas', () => {
        const { tables, children } = eventsRoutes.discoverMasterEventTables();
        // Toda tabla de la maestra con event_id está en la lista descubierta
        const reales = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name)
            .filter(t => db.prepare(`PRAGMA table_info("${t}")`).all().some(c => c.name === 'event_id'));
        expect(tables.slice().sort()).toEqual(reales.slice().sort());
        // Hijas antes que padres: guests y email_accounts son referenciados por otras tablas con event_id
        for (const padre of ['guests', 'email_accounts']) {
            const posPadre = tables.indexOf(padre);
            const hijas = reales.filter(t => t !== padre && db.prepare(`PRAGMA foreign_key_list("${t}")`).all().some(f => f.table === padre));
            for (const h of hijas) expect(tables.indexOf(h)).toBeLessThan(posPadre);
        }
        // Las hijas sin event_id con clave foránea real están todas (email_logs, guest_badges, raffle_spins…)
        const pares = children.map(c => `${c.table}.${c.fkCol}->${c.parentTable}.${c.parentCol}`);
        expect(pares).toEqual(expect.arrayContaining([
            'email_logs.campaign_id->email_campaigns.id',
            'email_queue.campaign_id->email_campaigns.id',
            'guest_badges.guest_id->guests.id',
            'raffle_spins.raffle_id->raffles.id'
        ]));
    });

    test('3. red de alarma: el esquema sigue sin "nietas" (hijas de hijas sin event_id)', () => {
        // El borrado limpia las hijas directas por subconsulta al padre. Si algún día aparece una nieta,
        // este test falla a propósito: hay que ampliar discoverMasterEventTables antes de publicar.
        const tablas = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
        const conEventId = new Set(tablas.filter(t => db.prepare(`PRAGMA table_info("${t}")`).all().some(c => c.name === 'event_id')));
        const hijas1 = new Set(tablas.filter(t => !conEventId.has(t) && db.prepare(`PRAGMA foreign_key_list("${t}")`).all().some(f => conEventId.has(f.table))));
        const nietas = [];
        for (const t of tablas) {
            if (conEventId.has(t) || hijas1.has(t)) continue;
            for (const f of db.prepare(`PRAGMA foreign_key_list("${t}")`).all()) {
                if (hijas1.has(f.table)) nietas.push(`${t}.${f.from}->${f.table}`);
            }
        }
        expect(nietas).toEqual([]);
    });
});

// ═══════════════════════════════════════════════════════════════════
// Integración (v12.44.856): el ajuste "Revisión de registros" se guarda desde Ajustes
// ═══════════════════════════════════════════════════════════════════
describe('Integración — PUT /:id guarda pre_registration_enabled (interruptor de Ajustes)', () => {
    let ev = null;
    const lee = () => db.prepare('SELECT pre_registration_enabled AS v FROM events WHERE id = ?').get(ev).v;
    const guardar = (cuerpo) => request(app).put('/api/events/' + ev)
        .set('Authorization', 'Bearer ' + tokens.admin).send(cuerpo);

    test('true lo enciende; un guardado que no lo incluye lo conserva; false lo apaga; 1/0 también valen', async () => {
        const res = await nuevoEvento('QA ajuste preinscripción ' + tag);
        ev = res.body.eventId;
        eventIds.push(ev);
        expect(lee()).toBe(0); // apagado por defecto

        expect((await guardar({ pre_registration_enabled: true })).status).toBe(200);
        expect(lee()).toBe(1);

        expect((await guardar({ reg_title: 'Otro título del formulario' })).status).toBe(200);
        expect(lee()).toBe(1); // conservado: el campo no venía en la petición

        expect((await guardar({ pre_registration_enabled: false })).status).toBe(200);
        expect(lee()).toBe(0);

        expect((await guardar({ pre_registration_enabled: 1 })).status).toBe(200);
        expect(lee()).toBe(1);
        expect((await guardar({ pre_registration_enabled: 0 })).status).toBe(200);
        expect(lee()).toBe(0);

        // y un valor que no es booleano ni número se rechaza (no se cuela un "sí" textual)
        const mal = await guardar({ pre_registration_enabled: 'sí' });
        expect(mal.status).toBe(400);
    });
});

// ═══════════════════════════════════════════════════════════════════
// Integración (v12.44.856): el clon hereda la configuración de diseño, página, mapa y pre-inscripción
// ═══════════════════════════════════════════════════════════════════
describe('Integración — POST /:id/clone hereda la configuración (antes nacía sin marca, página, gafetes ni cobro)', () => {
    let orig = null, clonMio = null, clonAjeno = null;
    const otro = { id: uuidv4(), username: `qa-events-otro-${tag}@test.local` };
    let tokenOtro = null;
    const ajustes = {
        reg_logo_url: '/uploads/logos/form.png', badge_config: '{"layout":"2x1"}', landing_config: '{"hero":"h.jpg"}',
        brand_primary_color: '#123456', brand_logo_url: '/uploads/logos/marca.png', custom_css: 'body{color:red}',
        latitude: '4.5', longitude: '-75.6', map_zoom: 12, music_url: 'https://musica.local/x',
        video_conference_url: 'https://reunion.local/x', plus_one_quota: 2, pre_registration_enabled: 1,
        payment_required: 1, currency: 'COP', stripe_account: 'acct_prueba', paypal_email: 'cobros@test.local',
        google_account_id: 'google-acct-prueba'
    };

    test('prepara: evento con marca, página, gafetes, mapa, cobro, pre-inscripción y Google vinculado', async () => {
        const res = await nuevoEvento('QA clon con configuración ' + tag);
        orig = res.body.eventId;
        eventIds.push(orig);
        const claves = Object.keys(ajustes);
        db.prepare(`UPDATE events SET ${claves.map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...claves.map(c => ajustes[c]), orig);

        // Un productor asignado al evento (puede clonarlo, pero NO es su dueño)
        db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Events Otro', 'APPROVED', ?)")
            .run(otro.id, otro.username, bcrypt.hashSync('QaEvents-Otro-' + tag + '!x', 10), new Date().toISOString());
        tokenOtro = generateToken({ userId: otro.id, username: otro.username, role: 'PRODUCTOR' });
        db.prepare("INSERT OR IGNORE INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)")
            .run(uuidv4(), otro.id, orig, new Date().toISOString());
    });

    test('clon hecho por el MISMO dueño: hereda TODO el diseño y el cobro; kiosco propio; sin la cuenta de Google', async () => {
        const res = await request(app).post('/api/events/' + orig + '/clone')
            .set('Authorization', 'Bearer ' + tokens.admin).send({ copyGuests: false });
        expect(res.status).toBe(200);
        clonMio = res.body.eventId;
        eventIds.push(clonMio);

        const fila = db.prepare('SELECT * FROM events WHERE id = ?').get(clonMio);
        for (const c of Object.keys(ajustes)) {
            if (c === 'google_account_id') continue;
            expect(`${c}=${fila[c]}`).toBe(`${c}=${ajustes[c]}`);
        }
        expect(fila.google_account_id).toBeNull();  // la vinculación con Google no se arrastra a la copia
        expect(fila.kiosk_token).toBeTruthy();
        expect(fila.kiosk_token).not.toBe(db.prepare('SELECT kiosk_token FROM events WHERE id = ?').get(orig).kiosk_token);
        expect(fila.status).toBe('DRAFT');
    });

    test('clon hecho por OTRA persona: hereda el diseño, pero NO el cobro (cuentas que no son suyas)', async () => {
        const res = await request(app).post('/api/events/' + orig + '/clone')
            .set('Authorization', 'Bearer ' + tokenOtro).send({ copyGuests: false });
        expect(res.status).toBe(200);
        clonAjeno = res.body.eventId;
        eventIds.push(clonAjeno);

        const fila = db.prepare('SELECT * FROM events WHERE id = ?').get(clonAjeno);
        expect(fila.user_id).toBe(otro.id);
        expect(fila.brand_primary_color).toBe(ajustes.brand_primary_color);
        expect(fila.landing_config).toBe(ajustes.landing_config);
        expect(fila.pre_registration_enabled).toBe(1);
        expect(fila.payment_required).toBe(0);          // sin cobro activado…
        expect(fila.stripe_account).toBeNull();         // …ni cuentas ajenas
        expect(fila.paypal_email).toBeNull();
        expect(fila.google_account_id).toBeNull();
    });

    afterAll(function() {
        try { db.prepare('DELETE FROM users WHERE id = ?').run(otro.id); } catch (e) {}
    });
});
