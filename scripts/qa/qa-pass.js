// Fija una contraseña temporal conocida a un usuario de QA (solo correos qa-*@test.local).
// Dentro del contenedor: QA_USER=<correo> QA_PASS=<clave> check-app node -
const u = String(process.env.QA_USER || '').trim().toLowerCase();
const pass = String(process.env.QA_PASS || '');
if (!/^qa-[a-z0-9-]+@test\.local$/.test(u)) { console.error('QA_USER debe ser qa-<algo>@test.local'); process.exit(1); }
if (pass.length < 12) { console.error('QA_PASS demasiado corta'); process.exit(1); }
const { db } = require('./database');
const bcrypt = require('bcryptjs');
const r = db.prepare('UPDATE users SET password = ? WHERE username = ?').run(bcrypt.hashSync(pass, 10), u);
console.log(JSON.stringify({ actualizado: r.changes === 1 }));
try { require('./src/utils/database-manager').closeAllConnections(); } catch (e) {}
db.close();
