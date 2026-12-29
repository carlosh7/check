// qa-guest.js — utilidades de QA sobre un invitado de un evento (dentro del contenedor).
//   MODE=set-unsub TOKEN=<cadena> GUEST=<id>  → fija unsubscribe_token y devuelve el estado previo
//   MODE=get GUEST=<id>                      → devuelve {checked_in, unsubscribed, en_bd_evento}
//   MODE=list-orphans EVENT=<id>              → cuenta filas huérfanas en la maestra para ese evento
const { db, getEventConnection, eventDatabaseExists } = require('./database');
const mode = process.env.MODE || 'get';
const G = process.env.GUEST, E = process.env.EVENT;
function findGuest(id) {
    let row = db.prepare('SELECT id, event_id, checked_in, unsubscribed FROM guests WHERE id = ?').get(id);
    if (row) return { row, conn: db, donde: 'maestra' };
    for (const ev of db.prepare('SELECT id FROM events WHERE has_own_db = 1').all()) {
        if (!eventDatabaseExists(ev.id)) continue;
        const c = getEventConnection(ev.id);
        row = c && c.prepare('SELECT id, event_id, checked_in, unsubscribed FROM guests WHERE id = ?').get(id);
        if (row) return { row, conn: c, donde: 'bd-evento' };
    }
    return null;
}
if (mode === 'set-unsub') {
    const g = findGuest(G);
    if (!g) { console.log(JSON.stringify({ error: 'invitado no encontrado' })); }
    else {
        g.conn.prepare('UPDATE guests SET unsubscribed = 0, unsubscribe_token = ? WHERE id = ?').run(process.env.TOKEN, G);
        console.log(JSON.stringify({ ok: true, donde: g.donde }));
    }
} else if (mode === 'get') {
    const g = findGuest(G);
    console.log(JSON.stringify(g ? { donde: g.donde, checked_in: g.row.checked_in, unsubscribed: g.row.unsubscribed } : { error: 'no encontrado' }));
} else if (mode === 'list-orphans') {
    // v12.44.856: recorre TODAS las tablas de la maestra que tienen columna event_id, descubiertas aquí
    // mismo (sin lista fija), para que esta comprobación sea independiente de la lista que use el borrado.
    const out = { _tablas: 0 };
    const tablas = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
    for (const t of tablas) {
        const cols = db.prepare('PRAGMA table_info("' + t + '")').all().map(c => c.name);
        if (!cols.includes('event_id')) continue;
        out._tablas++;
        try { out[t] = db.prepare('SELECT COUNT(*) c FROM "' + t + '" WHERE event_id = ?').get(E).c; } catch (e) { out[t] = 'n/a'; }
    }
    out._conFilas = Object.keys(out).filter(k => k[0] !== '_' && typeof out[k] === 'number' && out[k] > 0).length;
    console.log(JSON.stringify(out));
}
try { require('./src/utils/database-manager').closeAllConnections(); } catch (e) {}
db.close();
