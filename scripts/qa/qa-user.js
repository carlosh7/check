// qa-user.js — crea o borra un usuario de QA en producción (los datos de producción son de prueba, orden del dueño).
// Dentro del contenedor: MODE=create|delete QA_USER=<correo> check-app node -  (QA_ROLE=ADMIN|PRODUCTOR, por defecto PRODUCTOR)
const mode = process.env.MODE || 'create';
const u = String(process.env.QA_USER || '').trim().toLowerCase();
if (!/^qa-[a-z0-9-]+@test\.local$/.test(u)) { console.error('QA_USER debe ser qa-<algo>@test.local'); process.exit(1); }
const { db } = require('./database');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');

function purge(username) {
    const row = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (!row) return 0;
    for (const t of ['user_events', 'group_users', 'user_google_accounts', 'push_subscriptions', 'password_resets']) {
        try { db.prepare('DELETE FROM ' + t + ' WHERE user_id = ?').run(row.id); } catch (e) {}
    }
    return db.prepare('DELETE FROM users WHERE id = ?').run(row.id).changes;
}

if (mode === 'create') {
    purge(u);
    const role = process.env.QA_ROLE === 'ADMIN' ? 'ADMIN' : 'PRODUCTOR';
    const pass = 'Qa' + require('crypto').randomBytes(9).toString('hex') + '9';
    const id = uuidv4();
    db.prepare("INSERT INTO users (id, username, password, role, status, display_name, created_at) VALUES (?, ?, ?, ?, 'APPROVED', ?, ?)")
        .run(id, u, bcrypt.hashSync(pass, 10), role, 'QA auditoria 2026-12-28', new Date().toISOString());
    console.log(JSON.stringify({ created: true, userId: id, role }));
} else {
    console.log(JSON.stringify({ deleted: purge(u) }));
}
try { require('./src/utils/database-manager').closeAllConnections(); } catch (e) {}
db.close();
