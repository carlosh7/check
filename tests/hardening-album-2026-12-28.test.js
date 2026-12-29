/**
 * Hardening del álbum de fotos — auditoría 2026-12-28 (v12.44.854, hallazgo A8).
 *
 * Fija los tres arreglos del paquete W-D sobre src/routes/album.routes.js:
 *   1. POST /upload con JWT exige acceso al evento del cuerpo (rol leído de users) → 403 sin él,
 *      borrando el archivo ya guardado en disco.
 *   2. PATCH /:eventId/:photoId/approve añade requireEventAccess() → 403 sin acceso al evento.
 *   3. Las fotos de asistentes (guest_token) se guardan en photos-pending (NO servida estáticamente)
 *      y NO aparecen en el listado público hasta aprobarse.
 */
require('dotenv').config();
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-album-0123456789';

const request = require('supertest');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');

const albumRoutes = require('../src/routes/album.routes');

function createTestApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/album', albumRoutes);
    return app;
}
const app = createTestApp();

// Misma base que UPLOAD_DIR/PENDING_DIR en album.routes.js
const UPLOAD_DIR = process.env.DATA_PATH ? path.join(process.env.DATA_PATH, 'photos') : path.join(__dirname, '..', 'uploads/photos');
const PENDING_DIR = process.env.DATA_PATH ? path.join(process.env.DATA_PATH, 'photos-pending') : path.join(__dirname, '..', 'uploads/photos-pending');

const tag = Date.now();
const owner = { id: uuidv4(), username: 'qa-album-owner-' + tag + '@test.local' };
const outsider = { id: uuidv4(), username: 'qa-album-out-' + tag + '@test.local' };
const ajenoEvent = { id: uuidv4(), name: 'QA Album ajeno ' + tag };   // ajeno al outsider
const myEvent = { id: uuidv4(), name: 'QA Album propio ' + tag };     // propio del owner
const guest = { id: uuidv4(), email: 'qa-album-guest-' + tag + '@test.local', qrToken: 'qr-album-' + uuidv4() };

// JPEG mínimo válido (cabecera FFD8 + segmento APP0 + EOI)
const jpegBytes = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9]);

let ownerToken = null;
let outsiderToken = null;

beforeAll(function() {
    const nowIso = new Date().toISOString();
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Album Owner', 'APPROVED', ?)").run(owner.id, owner.username, bcrypt.hashSync('QaPass12345', 10), nowIso);
    db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Album Outsider', 'APPROVED', ?)").run(outsider.id, outsider.username, bcrypt.hashSync('QaPass12345', 10), nowIso);
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?)").run(ajenoEvent.id, owner.id, ajenoEvent.name, nowIso);
    db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?)").run(myEvent.id, owner.id, myEvent.name, nowIso);
    db.prepare("INSERT INTO guests (id, event_id, name, email, qr_token, created_at) VALUES (?, ?, 'QA Album Guest', ?, ?, ?)").run(guest.id, myEvent.id, guest.email, guest.qrToken, nowIso);
    ownerToken = generateToken({ userId: owner.id, username: owner.username, role: 'PRODUCTOR' });
    outsiderToken = generateToken({ userId: outsider.id, username: outsider.username, role: 'PRODUCTOR' });
});

afterAll(function() {
    // borrar archivos que hayan quedado (pendientes o publicados)
    try {
        const rows = db.prepare("SELECT filename FROM event_photos WHERE event_id IN (?, ?)").all(ajenoEvent.id, myEvent.id);
        for (const r of rows) {
            for (const dir of [PENDING_DIR, UPLOAD_DIR]) { try { fs.unlinkSync(path.join(dir, r.filename)); } catch (e) {} }
        }
    } catch (e) {}
    const clean = (sql, ...p) => { try { db.prepare(sql).run(...p); } catch (e) {} };
    clean("DELETE FROM event_photos WHERE event_id IN (?, ?)", ajenoEvent.id, myEvent.id);
    clean("DELETE FROM guests WHERE id = ?", guest.id);
    clean("DELETE FROM events WHERE id IN (?, ?)", ajenoEvent.id, myEvent.id);
    clean("DELETE FROM users WHERE id IN (?, ?)", owner.id, outsider.id);
});

describe('A8 — álbum de fotos endurecido (v12.44.854)', () => {
    test('1. subir con JWT de usuario SIN acceso al evento → 403 y ninguna fila en event_photos', async () => {
        const res = await request(app).post('/api/album/upload')
            .set('Authorization', 'Bearer ' + outsiderToken)
            .field('event_id', ajenoEvent.id)
            .attach('photo', jpegBytes, 'x.jpg');
        expect(res.status).toBe(403);
        const count = db.prepare("SELECT COUNT(*) as c FROM event_photos WHERE event_id = ?").get(ajenoEvent.id).c;
        expect(count).toBe(0);
    });

    test('2. aprobar foto de un evento ajeno → 403', async () => {
        const res = await request(app).patch(`/api/album/${ajenoEvent.id}/${uuidv4()}/approve`)
            .set('Authorization', 'Bearer ' + outsiderToken);
        expect(res.status).toBe(403);
    });

    test('3. foto de invitado queda pendiente: no sale en el listado público y vive en photos-pending', async () => {
        const up = await request(app).post('/api/album/upload')
            .field('event_id', myEvent.id)
            .field('guest_token', guest.qrToken)
            .attach('photo', jpegBytes, 'invitada.jpg');
        expect(up.status).toBe(200);
        expect(up.body.success).toBe(true);
        const filename = up.body.filename;
        expect(filename).toBeTruthy();

        // el listado público solo muestra aprobadas → la pendiente NO aparece
        const list = await request(app).get(`/api/album/${myEvent.id}`);
        expect(list.status).toBe(200);
        const visible = (list.body || []).filter(p => p.filename === filename);
        expect(visible.length).toBe(0);

        // y el archivo quedó en photos-pending (carpeta NO servida estáticamente)
        expect(fs.existsSync(path.join(PENDING_DIR, filename))).toBe(true);
        expect(fs.existsSync(path.join(UPLOAD_DIR, filename))).toBe(false);
    });
});
