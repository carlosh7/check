/**
 * Utilidad compartida para obtener la conexión BD de un evento
 * Reemplaza las copias de getEventDb() en cada archivo de rutas
 * @version 12.44.767
 */

const { db, getEventConnection, eventDatabaseExists } = require('../../database');
const logger = require('./logger');

function getEventDb(eventId) {
    const event = db.prepare("SELECT id, has_own_db FROM events WHERE id = ?").get(eventId);
    if (event && event.has_own_db === 1 && eventDatabaseExists(eventId)) {
        return getEventConnection(eventId) || db;
    }
    return db;
}

// // v12.44.850 (auditoría 2026-11-25, D6)): mapa de invitados de un evento. Los invitados viven en la BD del evento (los eventos
// nuevos la traen por defecto); los módulos que consultaban solo la maestra no los veían.
function guestMap(eventId, cols) {
    const conn = getEventDb(eventId);
    const rows = conn.prepare('SELECT ' + (cols || 'id, name, email, organization, position, qr_token') + ' FROM guests WHERE event_id = ?').all(eventId);
    const map = new Map();
    for (const r of rows) map.set(r.id, r);
    return map;
}

// v12.44.854 (auditoría 2026-12-28, hallazgo de integración): búsqueda de un invitado por una columna en
// las bases de evento. Una base dañada, antigua o que no abre se SALTA con aviso en vez de tumbar la
// llamada: antes, la primera base sin la columna `unsubscribe_token` hacía que el enlace de baja por
// correo respondiera 500 para todos los invitados. `column` solo recibe literales de este archivo.
function scanEventDbs(column, value) {
    const events = db.prepare('SELECT id FROM events WHERE has_own_db = 1').all();
    for (const ev of events) {
        try {
            const conn = getEventDb(ev.id);
            if (!conn || conn === db) continue;
            const row = conn.prepare('SELECT * FROM guests WHERE ' + column + ' = ?').get(value);
            if (row) return { guest: row, conn: conn, eventId: ev.id };
        } catch (e) {
            logger.warn('[event-db] base de evento ' + String(ev.id).slice(0, 8) + '… omitida al buscar por ' + column + ': ' + e.message);
        }
    }
    return null;
}

// Busca un invitado por qr_token (maestra primero, luego BDs de evento). El portal vota encuestas y
// se conecta por networking con este token.
function findGuestByQrToken(qrToken) {
    const row = db.prepare('SELECT * FROM guests WHERE qr_token = ?').get(qrToken);
    if (row) return { guest: row, conn: db, eventId: row.event_id };
    return scanEventDbs('qr_token', qrToken);
}

// Busca un invitado por id en la BD de su evento (recorre las BDs de evento) y devuelve también la conexión
function findGuestAnywhere(guestId) {
    const inEvent = scanEventDbs('id', guestId);
    if (inEvent) return inEvent;
    const row = db.prepare('SELECT * FROM guests WHERE id = ?').get(guestId);
    return row ? { guest: row, conn: db, eventId: row.event_id } : null;
}

// v12.44.854 (auditoría 2026-12-28, A12): misma forma que findGuestByQrToken (maestra primero,
// luego cada BD de evento) pero por unsubscribe_token. La baja por correo solo miraba la maestra
// y no encontraba a los invitados que viven SOLO en la BD de su evento (altas manuales,
// importaciones, Stripe); devuelve {guest, conn, eventId} o null.
function findGuestByUnsubscribeToken(token) {
    const row = db.prepare('SELECT * FROM guests WHERE unsubscribe_token = ?').get(token);
    if (row) return { guest: row, conn: db, eventId: row.event_id };
    return scanEventDbs('unsubscribe_token', token);
}

// v12.44.854: versiones ORIGINALES de las dos búsquedas que ya existían, conservadas sin montar (la
// única diferencia con las de arriba es que una base de evento dañada ya no interrumpe la búsqueda).
// eslint-disable-next-line no-unused-vars
function findGuestByQrTokenLegacy(qrToken) {
    let row = db.prepare('SELECT * FROM guests WHERE qr_token = ?').get(qrToken);
    if (row) return { guest: row, conn: db, eventId: row.event_id };
    const events = db.prepare('SELECT id FROM events WHERE has_own_db = 1').all();
    for (const ev of events) {
        const conn = getEventDb(ev.id);
        row = conn.prepare('SELECT * FROM guests WHERE qr_token = ?').get(qrToken);
        if (row) return { guest: row, conn: conn, eventId: ev.id };
    }
    return null;
}
// eslint-disable-next-line no-unused-vars
function findGuestAnywhereLegacy(guestId) {
    const events = db.prepare('SELECT id FROM events WHERE has_own_db = 1').all();
    for (const ev of events) {
        const conn = getEventDb(ev.id);
        const row = conn.prepare('SELECT * FROM guests WHERE id = ?').get(guestId);
        if (row) return { guest: row, conn: conn, eventId: ev.id };
    }
    const row = db.prepare('SELECT * FROM guests WHERE id = ?').get(guestId);
    return row ? { guest: row, conn: db, eventId: row.event_id } : null;
}

module.exports = { getEventDb, guestMap, findGuestAnywhere, findGuestByQrToken, findGuestByUnsubscribeToken, findGuestAnywhereLegacy, findGuestByQrTokenLegacy };
