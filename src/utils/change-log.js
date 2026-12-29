const { db } = require('../../database');
const { v4: uuidv4 } = require('uuid');
// v12.44.856 (auditoría 2026-12-28, A1): el undo/redo escribía en la base DEL EVENTO (tdb) incluso
// para la tabla events, que vive en la MAESTRA → "no such table: events". Las funciones nuevas usan
// getEventDb() (de event-db) para las tablas que viven en la base del evento (guests, …) y la
// conexión maestra para events.
const { getEventDb } = require('./event-db');

// ─────────────────────────────────────────────────────────────────────────────
// v12.44.856 (auditoría 2026-12-28, A1) — CONTRATO de logChange (firma SIN cambios):
//
//   logChange(eventId, entityType, entityId, action, fieldName, oldValue, newValue, userId)
//
//   eventId     — id del evento al que pertenece el cambio (change_log.event_id).
//   entityType  — 'event' | 'guest' (dónde vive el dato: 'event' → tabla events de la MAESTRA;
//                 'guest' → tabla guests de la base del evento, o de la maestra si el evento no
//                 tiene base propia).
//   entityId    — id de la fila afectada (eventId para 'event').
//   action      — 'updated' (evento editado); 'checked_in' | 'unchecked_in' | 'status_changed' |
//                 'category_changed' | 'profile_updated' (invitados).
//   fieldName   — solo para 'profile_updated': nombre de la columna del invitado; en el resto, null.
//   oldValue    — estado ANTES del cambio; newValue — estado DESPUÉS. Para 'event'+'updated' ambos
//                 son JSON.stringify de la foto de columnas del evento (p.ej. {name, date, location,
//                 …}); la foto ANTES debe tomarse ANTES de ejecutar el UPDATE en events.routes.js.
//                 Para invitados son el valor escalar anterior/nuevo (status, category_id, campo de
//                 profile, o la hora de check-in en checked_in/unchecked_in).
//   Importante: undo/redo de eventos restaura CAMPO A CAMPO cada clave del JSON que sea columna real
//   de la tabla events (whitelist por PRAGMA), así que cuantas más columnas traiga la foto, mejor.
// ─────────────────────────────────────────────────────────────────────────────
function logChange(eventId, entityType, entityId, action, fieldName, oldValue, newValue, userId) {
    const id = uuidv4();
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO change_log (id, event_id, entity_type, entity_id, action, field_name, old_value, new_value, user_id, undone, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`).run(id, eventId, entityType, entityId, action, fieldName,
            oldValue != null ? String(oldValue) : null,
            newValue != null ? String(newValue) : null,
            userId || null, now);
    return id;
}

function getChanges(eventId, limit = 100) {
    const rows = db.prepare(`SELECT cl.*, u.display_name AS user_name
        FROM change_log cl
        LEFT JOIN users u ON u.id = cl.user_id
        WHERE cl.event_id = ?
        ORDER BY cl.created_at DESC
        LIMIT ?`).all(eventId, Math.min(limit, 500));
    return rows;
}

function getChange(changeId) {
    return db.prepare(`SELECT * FROM change_log WHERE id = ?`).get(changeId);
}

// v12.44.856 (auditoría 2026-12-28, A1): sustituida por undoChange de abajo, que escribe events en la
// base MAESTRA (antes usaba la conexión de la base del evento y fallaba con "no such table: events").
// Se conserva SIN montar, tal como estaba.
// eslint-disable-next-line no-unused-vars
function undoChangeLegacy(changeId) {
    const change = getChange(changeId);
    if (!change) return { error: 'Cambio no encontrado' };
    if (change.undone) return { error: 'El cambio ya fue deshecho' };
    if (!change.old_value) return { error: 'No hay datos anteriores para restaurar' };
    const targetDb = require('./database-manager').getEventConnection || (() => db);
    const tdb = change.event_id ? (targetDb(change.event_id) || db) : db;
    try {
        if (change.entity_type === 'guest') {
            if (change.action === 'checked_in') {
                tdb.prepare("UPDATE guests SET checked_in = 0, checkin_time = NULL WHERE id = ?").run(change.entity_id);
            } else if (change.action === 'unchecked_in') {
                tdb.prepare("UPDATE guests SET checked_in = 1, checkin_time = ? WHERE id = ?").run(change.old_value, change.entity_id);
            } else if (change.action === 'status_changed') {
                tdb.prepare("UPDATE guests SET status = ? WHERE id = ?").run(change.old_value, change.entity_id);
            } else if (change.action === 'category_changed') {
                tdb.prepare("UPDATE guests SET category_id = ? WHERE id = ? AND event_id = ?").run(change.old_value || null, change.entity_id, change.event_id);
            } else if (change.action === 'profile_updated' && change.field_name) {
                // v12.44.852 (P9): el nombre de columna se interpola — solo nombres seguros
                if (!/^[a-z][a-z0-9_]{0,39}$/i.test(change.field_name)) { return { error: 'Nombre de campo inválido: ' + change.field_name }; }
                tdb.prepare(`UPDATE guests SET ${change.field_name} = ? WHERE id = ?`).run(change.old_value, change.entity_id);
            }
        } else if (change.entity_type === 'event' && change.action === 'updated') {
            // v12.44.852 (P9): events vive en la MAESTRA (en la BD de evento no existe: error seguro)
            const event = db.prepare("SELECT * FROM events WHERE id = ?").get(change.entity_id);
            if (event) {
                const oldData = JSON.parse(change.old_value);
                tdb.prepare("UPDATE events SET name = ?, date = ?, location = ? WHERE id = ?").run(
                    oldData.name || event.name, oldData.date || event.date, oldData.location || event.location, change.entity_id
                );
            }
        }
        db.prepare("UPDATE change_log SET undone = 1 WHERE id = ?").run(changeId);
        return { success: true, action: 'undone' };
    } catch (err) {
        return { error: err.message };
    }
}

// v12.44.856 (auditoría 2026-12-28, A1): sustituida por redoChange de abajo (mismo motivo que
// undoChangeLegacy: la tabla events vive en la MAESTRA y el redo la actualizaba en tdb).
// Se conserva SIN montar, tal como estaba.
// eslint-disable-next-line no-unused-vars
function redoChangeLegacy(changeId) {
    const change = getChange(changeId);
    if (!change) return { error: 'Cambio no encontrado' };
    if (!change.undone) return { error: 'El cambio no ha sido deshecho' };
    if (!change.new_value) return { error: 'No hay datos nuevos para restaurar' };
    const targetDb = require('./database-manager').getEventConnection || (() => db);
    const tdb = change.event_id ? (targetDb(change.event_id) || db) : db;
    try {
        if (change.entity_type === 'guest') {
            if (change.action === 'checked_in') {
                tdb.prepare("UPDATE guests SET checked_in = 1, checkin_time = ? WHERE id = ?").run(change.new_value, change.entity_id);
            } else if (change.action === 'unchecked_in') {
                tdb.prepare("UPDATE guests SET checked_in = 0, checkin_time = NULL WHERE id = ?").run(change.entity_id);
            } else if (change.action === 'status_changed') {
                tdb.prepare("UPDATE guests SET status = ? WHERE id = ?").run(change.new_value, change.entity_id);
            } else if (change.action === 'category_changed') {
                tdb.prepare("UPDATE guests SET category_id = ? WHERE id = ? AND event_id = ?").run(change.new_value || null, change.entity_id, change.event_id);
            } else if (change.action === 'profile_updated' && change.field_name) {
                // v12.44.852 (P9): whitelist también en redo
                if (!/^[a-z][a-z0-9_]{0,39}$/i.test(change.field_name)) { return { error: 'Nombre de campo inválido: ' + change.field_name }; }
                tdb.prepare(`UPDATE guests SET ${change.field_name} = ? WHERE id = ?`).run(change.new_value, change.entity_id);
            }
        } else if (change.entity_type === 'event' && change.action === 'updated') {
            // v12.44.852 (P9): maestra, mismo motivo que en undo
            const newData = JSON.parse(change.new_value);
            tdb.prepare("UPDATE events SET name = ?, date = ?, location = ? WHERE id = ?").run(
                newData.name, newData.date, newData.location, change.entity_id
            );
        }
        db.prepare("UPDATE change_log SET undone = 0 WHERE id = ?").run(changeId);
        return { success: true, action: 'redone' };
    } catch (err) {
        return { error: err.message };
    }
}

// ─────────────────────────── v12.44.856 (auditoría 2026-12-28, A1) ───────────────────────────
// Funciones nuevas de undo/redo. Qué fallaba: el undo/redo de la tabla events se ejecutaba sobre la
// conexión de la BASE DEL EVENTO (tdb), donde no existe la tabla events (vive en la maestra) →
// "no such table: events"; además el undo aplicaba "oldData.X || event.X", con lo que un valor
// antiguo vacío dejaba el valor NUEVO en vez de restaurarlo, y la ruta respondía 400 para estados
// que son 409/404.

// Convierte un valor de la foto JSON en valor seguro para better-sqlite3 (no acepta booleanos ni objetos).
function toSqlValue(v) {
    if (v === undefined || v === null) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'object') return JSON.stringify(v);
    return v;
}

// Columnas reales de la tabla events (maestra) — whitelist para el UPDATE dinámico campo a campo.
let eventsColumnsCache = null;
function eventsColumns() {
    if (!eventsColumnsCache) {
        eventsColumnsCache = new Set(db.prepare("PRAGMA table_info(events)").all().map(c => c.name));
    }
    return eventsColumnsCache;
}

// v12.44.856 (auditoría 2026-12-28, A1, integración): columnas de `events` que un deshacer NUNCA toca, aunque
// vengan en la foto. Son las que deciden quién es el dueño, cómo se guarda el evento y cómo se entra al kiosco:
// restaurarlas "por error" al deshacer un nombre cambiaría al propietario o reabriría un kiosco cerrado.
const EVENT_COLUMNS_PROTECTED = new Set(['id', 'user_id', 'group_id', 'has_own_db', 'kiosk_token', 'created_at']);

// Aplica una foto (JSON de columnas → valores) sobre la fila de events en la MAESTRA, campo a campo.
// Solo toca claves que sean columnas reales de la tabla (nunca la clave primaria 'id').
function applyEventSnapshot(entityId, snapshotJson) {
    let foto;
    try { foto = JSON.parse(snapshotJson); } catch (e) {
        return { error: 'La foto guardada del evento no es un JSON válido', status: 500 };
    }
    if (!foto || typeof foto !== 'object' || Array.isArray(foto)) {
        return { error: 'La foto guardada del evento no es válida', status: 500 };
    }
    const cols = eventsColumns();
    const campos = [], valores = [];
    for (const clave of Object.keys(foto)) {
        if (clave === 'id' || !cols.has(clave)) continue; // campo a campo, solo columnas reales
        if (EVENT_COLUMNS_PROTECTED.has(clave)) continue; // v12.44.856: dueño, grupo, base propia y kiosco no se restauran
        campos.push(`${clave} = ?`);
        valores.push(toSqlValue(foto[clave]));
    }
    if (!campos.length) return { error: 'La foto no contiene columnas restaurables', status: 400 };
    valores.push(entityId);
    const info = db.prepare(`UPDATE events SET ${campos.join(', ')} WHERE id = ?`).run(...valores);
    if (info.changes === 0) return { error: 'El evento ya no existe', status: 404 };
    return { ok: true };
}

// Undo de invitados (los guests viven en la base del evento; getEventDb resuelve la correcta)
function applyGuestUndo(tdb, change) {
    if (change.action === 'checked_in') {
        tdb.prepare("UPDATE guests SET checked_in = 0, checkin_time = NULL WHERE id = ?").run(change.entity_id);
    } else if (change.action === 'unchecked_in') {
        tdb.prepare("UPDATE guests SET checked_in = 1, checkin_time = ? WHERE id = ?").run(change.old_value, change.entity_id);
    } else if (change.action === 'status_changed') {
        tdb.prepare("UPDATE guests SET status = ? WHERE id = ?").run(change.old_value, change.entity_id);
    } else if (change.action === 'category_changed') {
        tdb.prepare("UPDATE guests SET category_id = ? WHERE id = ? AND event_id = ?").run(change.old_value || null, change.entity_id, change.event_id);
    } else if (change.action === 'profile_updated' && change.field_name) {
        // v12.44.852 (P9): el nombre de columna se interpola — solo nombres seguros
        if (!/^[a-z][a-z0-9_]{0,39}$/i.test(change.field_name)) return { error: 'Nombre de campo inválido: ' + change.field_name, status: 400 };
        tdb.prepare(`UPDATE guests SET ${change.field_name} = ? WHERE id = ?`).run(change.old_value, change.entity_id);
    } else {
        return { error: 'Este tipo de cambio no se puede deshacer', status: 400 };
    }
    return { ok: true };
}

// Redo de invitados
function applyGuestRedo(tdb, change) {
    if (change.action === 'checked_in') {
        tdb.prepare("UPDATE guests SET checked_in = 1, checkin_time = ? WHERE id = ?").run(change.new_value, change.entity_id);
    } else if (change.action === 'unchecked_in') {
        tdb.prepare("UPDATE guests SET checked_in = 0, checkin_time = NULL WHERE id = ?").run(change.entity_id);
    } else if (change.action === 'status_changed') {
        tdb.prepare("UPDATE guests SET status = ? WHERE id = ?").run(change.new_value, change.entity_id);
    } else if (change.action === 'category_changed') {
        tdb.prepare("UPDATE guests SET category_id = ? WHERE id = ? AND event_id = ?").run(change.new_value || null, change.entity_id, change.event_id);
    } else if (change.action === 'profile_updated' && change.field_name) {
        // v12.44.852 (P9): whitelist también en redo
        if (!/^[a-z][a-z0-9_]{0,39}$/i.test(change.field_name)) return { error: 'Nombre de campo inválido: ' + change.field_name, status: 400 };
        tdb.prepare(`UPDATE guests SET ${change.field_name} = ? WHERE id = ?`).run(change.new_value, change.entity_id);
    } else {
        return { error: 'Este tipo de cambio no se puede rehacer', status: 400 };
    }
    return { ok: true };
}

function undoChange(changeId, userId) {
    const change = getChange(changeId);
    if (!change) return { error: 'Cambio no encontrado', status: 404 };
    if (change.undone) return { error: 'El cambio ya fue deshecho', status: 409 };
    if (!change.old_value) return { error: 'No hay datos anteriores para restaurar', status: 400 };
    // v12.44.856: la base destino depende de DÓNDE vive la tabla — maestra para events,
    // base del evento (o maestra si no tiene) para guests y demás tablas por evento.
    const tdb = change.entity_type === 'event' ? db : getEventDb(change.event_id);
    try {
        let res;
        if (change.entity_type === 'event' && change.action === 'updated') {
            res = applyEventSnapshot(change.entity_id, change.old_value);
            if (res.error) return res;
        } else if (change.entity_type === 'guest') {
            res = applyGuestUndo(tdb, change);
            if (res.error) return res;
            const g = tdb.prepare("SELECT id FROM guests WHERE id = ?").get(change.entity_id);
            if (!g) return { error: 'El invitado ya no existe', status: 404 };
        } else {
            return { error: 'Este tipo de cambio no se puede deshacer', status: 400 };
        }
        db.prepare("UPDATE change_log SET undone = 1 WHERE id = ?").run(changeId);
        // v12.44.856: el propio undo queda registrado en la bitácora de cambios (antes no se anotaba).
        logChange(change.event_id, change.entity_type, change.entity_id, 'undo', change.field_name, change.new_value, change.old_value, userId);
        return { success: true, action: 'undone' };
    } catch (err) {
        return { error: err.message, status: 500 };
    }
}

function redoChange(changeId, userId) {
    const change = getChange(changeId);
    if (!change) return { error: 'Cambio no encontrado', status: 404 };
    if (!change.undone) return { error: 'El cambio no ha sido deshecho', status: 409 };
    if (!change.new_value) return { error: 'No hay datos nuevos para restaurar', status: 400 };
    const tdb = change.entity_type === 'event' ? db : getEventDb(change.event_id);
    try {
        let res;
        if (change.entity_type === 'event' && change.action === 'updated') {
            res = applyEventSnapshot(change.entity_id, change.new_value);
            if (res.error) return res;
        } else if (change.entity_type === 'guest') {
            res = applyGuestRedo(tdb, change);
            if (res.error) return res;
            const g = tdb.prepare("SELECT id FROM guests WHERE id = ?").get(change.entity_id);
            if (!g) return { error: 'El invitado ya no existe', status: 404 };
        } else {
            return { error: 'Este tipo de cambio no se puede rehacer', status: 400 };
        }
        db.prepare("UPDATE change_log SET undone = 0 WHERE id = ?").run(changeId);
        // v12.44.856: el propio redo queda registrado en la bitácora de cambios.
        logChange(change.event_id, change.entity_type, change.entity_id, 'redo', change.field_name, change.old_value, change.new_value, userId);
        return { success: true, action: 'redone' };
    } catch (err) {
        return { error: err.message, status: 500 };
    }
}
// ─────────────────────────── fin bloque v12.44.856 (A1) ───────────────────────────

// v12.44.856 (A1): undoChangeLegacy y redoChangeLegacy se conservan SIN montar (no se exportan).
module.exports = { logChange, getChanges, getChange, undoChange, redoChange };
