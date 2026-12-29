// Solo lectura: foto del estado de producción (versión, eventos, usuarios, filas de prueba). No imprime datos personales.
const { db } = require('./database');
const version = require('./package.json').version;
const ev = db.prepare('SELECT id, name, status, has_own_db, (kiosk_token IS NOT NULL) AS kt FROM events ORDER BY created_at').all();
const us = db.prepare("SELECT role, status, COUNT(*) AS n FROM users GROUP BY role, status ORDER BY role, status").all();
const qa = db.prepare("SELECT username, role, status FROM users WHERE username LIKE 'qa-%@test.local' ORDER BY username").all();
const pendientes = db.prepare("SELECT COUNT(*) AS n FROM users WHERE status = 'PENDING'").get().n;
const out = {
    version: version,
    eventos: ev.map(e => ({ id: e.id.slice(0, 8), nombre: e.name, estado: e.status, base_propia: e.has_own_db, kiosco: !!e.kt })),
    usuarios: us.map(u => `${u.role}:${u.status}=${u.n}`),
    usuarios_pendientes: pendientes,
    usuarios_qa: qa.map(u => `${u.username} (${u.role}, ${u.status})`)
};
console.log('JSON>>' + JSON.stringify(out));
try { require('./src/utils/database-manager').closeAllConnections(); } catch (e) {}
process.exit(0);
