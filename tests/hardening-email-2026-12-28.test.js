/**
 * Tests de hardening del módulo de correo — auditoría 2026-12-28 (v12.44.854)
 * Fija los arreglos: F1 (campañas que no encontraban destinatarios porque los invitados viven
 * SOLO en la BD de su evento), F2 (permisos por dueño en listados, creación y envío), F3
 * (escape HTML de las variables de plantilla), F5 (pausa/reanudar de la cola), F6 (actualización
 * parcial de cuentas), F7 (csvCell contra fórmulas) y F8 (validación del envío individual).
 *
 * Corre con base de datos PRIVADA: el runner define DATA_PATH (y NODE_ENV=test) antes de arrancar;
 * si no lo hizo, se crea un directorio temporal ANTES de require('../database') (mismo patrón que
 * tests/hardening-public-2026-12-28.test.js). El SMTP se simula con un mock de nodemailer:
 * nada sale a la red y se captura lo que el procesador de cola enviaría.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const fs = require('fs');
const os = require('os');
const path = require('path');
const createdTmpData = !process.env.DATA_PATH;
process.env.DATA_PATH = process.env.DATA_PATH || fs.mkdtempSync(path.join(os.tmpdir(), 'check-hardening-email-'));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-hardening-email-0123456789';

const request = require('supertest');
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const { db } = require('../database');
const dm = require('../src/utils/database-manager');
const emailRoutes = require('../src/routes/email.routes');
const { csvCell } = require('../src/utils/csv-safe');

const app = express();
app.use(express.json());
app.use('/api/email', emailRoutes);
const call = (method, url, token, body) => request(app)[method](url).set('Authorization', 'Bearer ' + token).send(body);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// SMTP simulado: el procesador de cola y los envíos individuales caen aquí, sin red.
const sentMails = [];
beforeAll(() => {
    jest.spyOn(nodemailer, 'createTransport').mockImplementation(() => ({
        sendMail: async (opts) => { sentMails.push(opts); return { messageId: 'mock-' + sentMails.length }; },
        close: function () {}
    }));
});

const tag = Date.now();
const password = 'QaPass12345';
const admin = { id: uuidv4(), username: `qa-email-admin-${tag}@test.local` };
const prod = { id: uuidv4(), username: `qa-email-prod-${tag}@test.local` };
const otherProd = { id: uuidv4(), username: `qa-email-ajeno-${tag}@test.local` };
let adminToken = null;
let prodToken = null;
let otherProdToken = null;

const ownEvent = { id: uuidv4(), name: `QA-EMAIL propio ${tag}` };   // has_own_db=1, dueño: prod
const otherEvent = { id: uuidv4(), name: `QA-EMAIL ajeno ${tag}` };  // dueño: admin
// Invitados que viven SOLO en la BD del evento. El nombre de g1 trae HTML y su qr_token trae
// marcado para distinguir escape de valor crudo en el correo.
const g1 = { id: uuidv4(), email: `qa-email-g1-${tag}@test.local`, name: '<b>Eve Inyectada</b>', qr: `qr-${tag}<x>` };
const g2 = { id: uuidv4(), email: `qa-email-g2-${tag}@test.local`, name: 'Lola Plana', qr: `qr-${tag}-plana` };

const accOwn = { id: uuidv4() };    // cuenta del evento propio (prod)
const accOther = { id: uuidv4() };  // cuenta del evento ajeno (admin)
const eventDbFile = (id) => path.join(process.env.DATA_PATH, 'events', id + '.db');

const eventConn = () => dm.getEventConnection(ownEvent.id);

beforeAll(async function () {
    const now = new Date().toISOString();
    const hash = bcrypt.hashSync(password, 10);
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA Email Admin', 'APPROVED', ?)").run(admin.id, admin.username, hash, now);
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Email Prod', 'APPROVED', ?)").run(prod.id, prod.username, hash, now);
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Email Ajeno', 'APPROVED', ?)").run(otherProd.id, otherProd.username, hash, now);
    adminToken = require('../src/security/jwt').generateToken({ userId: admin.id, username: admin.username, role: 'ADMIN' });
    prodToken = require('../src/security/jwt').generateToken({ userId: prod.id, username: prod.username, role: 'PRODUCTOR' });
    otherProdToken = require('../src/security/jwt').generateToken({ userId: otherProd.id, username: otherProd.username, role: 'PRODUCTOR' });

    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at, has_own_db) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?, 1)").run(ownEvent.id, prod.id, ownEvent.name, now);
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at, has_own_db) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?, 1)").run(otherEvent.id, admin.id, otherEvent.name, now);
    dm.createEventDatabase(ownEvent.id);
    dm.createEventDatabase(otherEvent.id);
    // SOLO en la BD del evento: antes de F1 el envío los miraba en la maestra y no los veía
    const insGuest = eventConn().prepare("INSERT INTO guests (id, event_id, name, email, qr_token, unsubscribed, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)");
    insGuest.run(g1.id, ownEvent.id, g1.name, g1.email, g1.qr, now);
    insGuest.run(g2.id, ownEvent.id, g2.name, g2.email, g2.qr, now);

    // Cuentas SMTP falsas (el envío real es un mock; nada sale por red)
    const resOwn = await call('post', '/api/email/accounts', prodToken, {
        event_id: ownEvent.id, name: `Cuenta propia ${tag}`, smtp_host: 'smtp.test.local',
        smtp_port: 2525, smtp_user: 'qa@test.local', smtp_password: 'QaSmtpPass123', smtp_ssl: true, is_active: true
    });
    accOwn.id = resOwn.body.id;
    const resOther = await call('post', '/api/email/accounts', adminToken, {
        event_id: otherEvent.id, name: `Cuenta ajena ${tag}`, smtp_host: 'smtp.test.local',
        smtp_port: 2525, smtp_user: 'qa@test.local', smtp_password: 'QaSmtpPass123', smtp_ssl: true, is_active: true
    });
    accOther.id = resOther.body.id;
});

afterAll(async function () {
    // Esperar a que el procesador de fondo drene su cola (evita timers colgados en jest)
    const t0 = Date.now();
    while (Date.now() - t0 < 10000) {
        const pend = db.prepare("SELECT COUNT(*) AS c FROM email_queue WHERE status IN ('PENDING', 'PROCESSING', 'PAUSED')").get().c;
        if (pend === 0) break;
        await sleep(250);
    }
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM email_queue WHERE campaign_id IN (SELECT id FROM email_campaigns WHERE event_id IN (?, ?))", ownEvent.id, otherEvent.id);
    clean("DELETE FROM email_logs WHERE account_id IN (?, ?)", accOwn.id, accOther.id);
    clean("DELETE FROM email_campaigns WHERE event_id IN (?, ?)", ownEvent.id, otherEvent.id);
    clean("DELETE FROM email_accounts WHERE id IN (?, ?)", accOwn.id, accOther.id);
    clean("DELETE FROM email_templates WHERE name = ?", `QA-EMAIL plantilla ${tag}`);
    clean("DELETE FROM guests WHERE event_id IN (?, ?)", ownEvent.id, otherEvent.id);
    clean("DELETE FROM events WHERE id IN (?, ?)", ownEvent.id, otherEvent.id);
    clean("DELETE FROM users WHERE id IN (?, ?, ?)", admin.id, prod.id, otherProd.id);
    dm.closeAllConnections();
    for (const suffix of ['', '-wal', '-shm']) {
        try { fs.unlinkSync(eventDbFile(ownEvent.id) + suffix); } catch (e) {}
        try { fs.unlinkSync(eventDbFile(otherEvent.id) + suffix); } catch (e) {}
    }
    if (createdTmpData) { try { fs.rmSync(process.env.DATA_PATH, { recursive: true, force: true }); } catch (e) {} }
}, 30000); // v12.44.854: el drenaje de la cola de fondo (envíos a 1/seg) puede tardar más del timeout por defecto

// ------------------------------------------------------------
// F1 — campaña de un evento con BD propia encuentra a sus destinatarios
// ------------------------------------------------------------
describe('F1 — destinatarios desde la BD del evento', () => {
    test('POST /campaigns/:id/send encola los 2 invitados que viven SOLO en la BD del evento', async () => {
        const created = await call('post', '/api/email/campaigns', prodToken, {
            event_id: ownEvent.id, account_id: accOwn.id,
            name: `QA-EMAIL campaña send ${tag}`,
            subject: 'Hola {{guest_name}}',
            body_html: '<p>Hola {{guest_name}} tu QR: <a href="https://x.test/{{qr_code}}">ver</a></p>'
        });
        expect(created.status).toBe(201);
        const campaignId = created.body.id;

        const res = await call('post', `/api/email/campaigns/${campaignId}/send`, prodToken, {});
        expect(res.status).toBe(200);
        expect(res.body.message).toContain('2 destinatarios');

        const queued = db.prepare('SELECT recipient_email FROM email_queue WHERE campaign_id = ? ORDER BY created_at').all(campaignId);
        expect(queued.length).toBe(2);
        expect(queued.map(q => q.recipient_email).sort()).toEqual([g1.email, g2.email].sort());
        const camp = db.prepare('SELECT total_recipients, status FROM email_campaigns WHERE id = ?').get(campaignId);
        expect(camp.total_recipients).toBe(2);
        expect(camp.status).toBe('SENDING');
    });

    test('el planificador (populateQueueForCampaign) también lee la BD del evento y guarda el token de baja ahí', async () => {
        const created = await call('post', '/api/email/campaigns', prodToken, {
            event_id: ownEvent.id, account_id: accOwn.id,
            name: `QA-EMAIL campaña sched ${tag}`,
            subject: 'Hola {{guest_first_name}}',
            body_html: '<p>Hola {{guest_first_name}}</p>'
        });
        expect(created.status).toBe(201);
        const camp = db.prepare('SELECT * FROM email_campaigns WHERE id = ?').get(created.body.id);
        const internals = emailRoutes.__emailInternals;
        const result = internals.populateQueueForCampaign(camp, 'http://localhost:3000');
        expect(result.queued).toBe(2);
        const rows = db.prepare('SELECT recipient_email FROM email_queue WHERE campaign_id = ?').all(camp.id);
        expect(rows.length).toBe(2);
        // El token de baja se escribe donde VIVE el invitado (BD del evento), no en la maestra
        const tokenRow = eventConn().prepare('SELECT unsubscribe_token FROM guests WHERE id = ?').get(g2.id);
        expect(tokenRow.unsubscribe_token).toBeTruthy();
        expect(db.prepare('SELECT unsubscribe_token FROM guests WHERE id = ?').get(g2.id)).toBeUndefined();
    });
});

// ------------------------------------------------------------
// F3 — escape de variables de plantilla en el HTML del correo
// ------------------------------------------------------------
describe('F3 — variables de plantilla escapadas', () => {
    test('el nombre con <b> sale escapado y {{qr_code}} queda crudo (HTML por diseño)', async () => {
        const t0 = Date.now();
        while (sentMails.length < 2 && Date.now() - t0 < 8000) await sleep(100);
        expect(sentMails.length).toBeGreaterThanOrEqual(2);
        const mail = sentMails.find(m => m.to === g1.email);
        expect(mail).toBeTruthy();
        expect(mail.html).toContain('&lt;b&gt;Eve Inyectada&lt;/b&gt;');
        expect(mail.html).not.toContain('<b>Eve Inyectada');
        // qr_code es HTML por diseño (ver TEMPLATE_HTML_VARS): valor generado por el sistema, sin escape
        expect(mail.html).toContain(`https://x.test/${g1.qr}`);
    });
});

// ------------------------------------------------------------
// F2 — permisos por dueño
// ------------------------------------------------------------
describe('F2 — aislamiento por dueño', () => {
    test('un PRODUCTOR ajeno no ve campañas ni plantillas de otro evento', async () => {
        const tpl = await call('post', '/api/email/templates', prodToken, {
            event_id: ownEvent.id, name: `QA-EMAIL plantilla ${tag}`, subject: 'S', body_html: '<p/>'
        });
        expect(tpl.status).toBe(201);

        const camps = await call('get', '/api/email/campaigns', otherProdToken);
        expect(camps.status).toBe(200);
        expect(camps.body.some(c => c.event_id === ownEvent.id)).toBe(false);
        const tplList = await call('get', '/api/email/templates', otherProdToken);
        expect(tplList.status).toBe(200);
        expect(tplList.body.some(t => t.name === `QA-EMAIL plantilla ${tag}`)).toBe(false);
        // el dueño y el ADMIN sí las ven
        const campsOwn = await call('get', '/api/email/campaigns', prodToken);
        expect(campsOwn.body.some(c => c.event_id === ownEvent.id)).toBe(true);
        const campsAdmin = await call('get', '/api/email/campaigns', adminToken);
        expect(campsAdmin.body.some(c => c.event_id === ownEvent.id)).toBe(true);
    });

    test('POST /campaigns con la cuenta de otro evento → 403', async () => {
        const res = await call('post', '/api/email/campaigns', prodToken, {
            event_id: ownEvent.id, account_id: accOther.id, name: `QA-EMAIL intrusa ${tag}`
        });
        expect(res.status).toBe(403);
    });

    test('POST /campaigns/:id/send con la cuenta de otro evento → 403', async () => {
        // campaña creada por el ADMIN con su cuenta; el PRODUCTOR no puede dispararla con esa cuenta
        const created = await call('post', '/api/email/campaigns', adminToken, {
            event_id: otherEvent.id, account_id: accOther.id, name: `QA-EMAIL camp ajena ${tag}`
        });
        expect(created.status).toBe(201);
        // el guard por :id ya la rechaza por evento (403); probamos el caso de cuenta ajena
        // creando la campaña del evento ajeno con cuenta del evento propio vía el ADMIN no aplica:
        // cubrimos la regla creando campaña propia y luego moviendo la cuenta a la ajena.
        const own = await call('post', '/api/email/campaigns', prodToken, {
            event_id: ownEvent.id, account_id: accOwn.id, name: `QA-EMAIL camp mixta ${tag}`
        });
        expect(own.status).toBe(201);
        // intercambiamos la cuenta de la campaña por la ajena directamente en BD (simula cuenta ajena)
        db.prepare('UPDATE email_campaigns SET account_id = ? WHERE id = ?').run(accOther.id, own.body.id);
        const res = await call('post', `/api/email/campaigns/${own.body.id}/send`, prodToken, {});
        expect(res.status).toBe(403);
        expect(res.body.error).toContain('cuenta');
        // restaurar para la limpieza
        db.prepare('UPDATE email_campaigns SET account_id = ? WHERE id = ?').run(accOwn.id, own.body.id);
    });

    test('POST /templates/seed de un evento ajeno → 403 y seed-all solo ADMIN', async () => {
        const seed = await call('post', '/api/email/templates/seed', otherProdToken, { event_id: ownEvent.id });
        expect(seed.status).toBe(403);
        const seedAll = await call('post', '/api/email/templates/seed-all', prodToken, {});
        expect(seedAll.status).toBe(403);
        const seedAllAdmin = await call('post', '/api/email/templates/seed-all', adminToken, {});
        expect(seedAllAdmin.status).toBe(200);
    });
});

// ------------------------------------------------------------
// F8b — recipient_type 'custom' se rechaza al crear
// ------------------------------------------------------------
describe('F8b — recipient_type custom', () => {
    test('POST /campaigns con custom → 400 "tipo de destinatario no soportado"', async () => {
        const res = await call('post', '/api/email/campaigns', prodToken, {
            event_id: ownEvent.id, account_id: accOwn.id, name: `QA-EMAIL custom ${tag}`, recipient_type: 'custom'
        });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain('no soportado');
    });
});

// ------------------------------------------------------------
// F6 — actualización parcial de cuentas
// ------------------------------------------------------------
describe('F6 — PUT /accounts/:id parcial', () => {
    test('solo el nombre cambia: smtp_host, smtp_ssl y el resto quedan intactos', async () => {
        const res = await call('put', `/api/email/accounts/${accOwn.id}`, prodToken, { name: `Renombrada ${tag}` });
        expect(res.status).toBe(200);
        expect(res.body.name).toBe(`Renombrada ${tag}`);
        expect(res.body.smtp_host).toBe('smtp.test.local');
        expect(res.body.smtp_port).toBe(2525);
        expect(res.body.smtp_user).toBe('qa@test.local');
        expect(res.body.smtp_ssl).toBe(1);
        expect(res.body.is_active).toBe(1);
    });
});

// ------------------------------------------------------------
// F5 — pausa / reanudar de la cola
// ------------------------------------------------------------
describe('F5 — pausa y reanudar', () => {
    test('pausar marca PAUSED lo PENDING/PROCESSING y reanudar los devuelve a PENDING', async () => {
        const created = await call('post', '/api/email/campaigns', prodToken, {
            event_id: ownEvent.id, account_id: accOwn.id, name: `QA-EMAIL campaña pausa ${tag}`, body_html: '<p>x</p>'
        });
        expect(created.status).toBe(201);
        const campId = created.body.id;
        // campaña "en envío" con una fila en pleno vuelo y otra esperando
        db.prepare("UPDATE email_campaigns SET status = 'SENDING' WHERE id = ?").run(campId);
        const now = new Date().toISOString();
        db.prepare("INSERT INTO email_queue (id, campaign_id, account_id, recipient_email, recipient_data, subject, body_html, status, created_at) VALUES (?, ?, ?, ?, '{}', 's', '<p/>', 'PROCESSING', ?)")
            .run(uuidv4(), campId, accOwn.id, `inflight-${tag}@test.local`, now);
        db.prepare("INSERT INTO email_queue (id, campaign_id, account_id, recipient_email, recipient_data, subject, body_html, status, created_at) VALUES (?, ?, ?, ?, '{}', 's', '<p/>', 'PENDING', ?)")
            .run(uuidv4(), campId, accOwn.id, `waiting-${tag}@test.local`, now);

        const pause = await call('post', `/api/email/campaigns/${campId}/pause`, prodToken, {});
        expect(pause.status).toBe(200);
        expect(db.prepare('SELECT status FROM email_campaigns WHERE id = ?').get(campId).status).toBe('PAUSED');
        const pausedRows = db.prepare('SELECT status FROM email_queue WHERE campaign_id = ?').all(campId);
        expect(pausedRows.every(r => r.status === 'PAUSED')).toBe(true);

        const resume = await call('post', `/api/email/campaigns/${campId}/resume`, prodToken, {});
        expect(resume.status).toBe(200);
        expect(db.prepare('SELECT status FROM email_campaigns WHERE id = ?').get(campId).status).toBe('SENDING');
        const resumedRows = db.prepare('SELECT status FROM email_queue WHERE campaign_id = ?').all(campId);
        // la regresión fijada: tras reanudar NINGUNA fila queda PAUSED (antes se quedaban para siempre)
        expect(resumedRows.some(r => r.status === 'PAUSED')).toBe(false);
        expect(resumedRows.some(r => r.status === 'PENDING')).toBe(true);
    });

    test('reanudar una campaña finalizada → 409', async () => {
        const created = await call('post', '/api/email/campaigns', prodToken, {
            event_id: ownEvent.id, account_id: accOwn.id, name: `QA-EMAIL camp fin ${tag}`
        });
        db.prepare("UPDATE email_campaigns SET status = 'CANCELLED' WHERE id = ?").run(created.body.id);
        const res = await call('post', `/api/email/campaigns/${created.body.id}/resume`, prodToken, {});
        expect(res.status).toBe(409);
    });
});

// ------------------------------------------------------------
// F8a — validación del envío individual
// ------------------------------------------------------------
describe('F8a — POST /send validado', () => {
    test('email inválido → 400 con errores legibles (sin volcar el error crudo)', async () => {
        const res = await call('post', '/api/email/send', prodToken, {
            account_id: accOwn.id, to: 'no-es-un-email', subject: 'Asunto'
        });
        expect(res.status).toBe(400);
        expect(res.body.error).toContain('inválidos');
        expect(JSON.stringify(res.body.errors)).toContain('Email inválido');
    });

    test('más de 10 adjuntos → 400', async () => {
        const atts = Array.from({ length: 11 }, (_, i) => ({ filename: `f${i}.txt`, content: 'aG9sYQ==' }));
        const res = await call('post', '/api/email/send', prodToken, {
            account_id: accOwn.id, to: `ok-${tag}@test.local`, subject: 'Asunto', attachments: atts
        });
        expect(res.status).toBe(400);
        expect(JSON.stringify(res.body.errors)).toContain('Máximo 10 adjuntos');
    });
});

// ------------------------------------------------------------
// F7 — csvCell
// ------------------------------------------------------------
describe('F7 — csvCell neutraliza fórmulas', () => {
    test('valores peligrosos llevan apóstrofo inicial; el texto normal queda igual', () => {
        expect(csvCell('=HYPERLINK("x")').startsWith("'")).toBe(true);
        expect(csvCell('=1+1')).toBe("'=1+1");
        expect(csvCell('+150')).toBe("'+150");
        expect(csvCell('-2')).toBe("'-2");
        expect(csvCell('@cmd')).toBe("'@cmd");
        expect(csvCell('  =CMD')).toBe("'  =CMD");
        expect(csvCell('Juan')).toBe('Juan');
        expect(csvCell('juan@pueblo.test')).toBe('juan@pueblo.test');
        expect(csvCell(null)).toBe('');
        expect(csvCell(42)).toBe('42');
    });
});
