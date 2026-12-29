// mint.js — imprime un JWT de sesión para un usuario existente. Se ejecuta DENTRO del contenedor:
//   ssh contabo "sudo -n docker exec -i -e MINT_USER=<correo> check-app node -" < mint.js
// No revela secretos: usa el JWT_SECRET del propio contenedor y solo devuelve el token.
const u = (process.env.MINT_USER || '').trim().toLowerCase();
if (!u) { console.error('falta MINT_USER'); process.exit(1); }
const { db } = require('./database');
const row = db.prepare('SELECT id, username, role, status FROM users WHERE username = ?').get(u);
if (!row) { console.error('usuario no encontrado'); process.exit(1); }
if (row.status !== 'APPROVED') { console.error('usuario no aprobado: ' + row.status); process.exit(1); }
const { generateToken } = require('./src/security/jwt');
const { sha256Hex } = require('./src/utils/privacy');
console.log(JSON.stringify({ token: generateToken({ userId: row.id, username: row.username, role: row.role }), userId: row.id, role: row.role, huella: sha256Hex(row.id).slice(0, 12) }));
try { require('./src/utils/database-manager').closeAllConnections(); } catch (e) {}
db.close();
