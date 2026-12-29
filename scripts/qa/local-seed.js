// Siembra un ADMIN y un evento de prueba en una base de datos temporal (instancia local de validación).
// Uso: lo llama scripts/qa/local-up.sh
const path = require('path');
const root = path.join(__dirname, '..', '..');
const bcrypt = require(root + '/node_modules/bcryptjs');
const { v4: uuidv4 } = require(root + '/node_modules/uuid');
const { db } = require(root + '/database');
const now = new Date().toISOString();
const admin = { id: uuidv4(), email: 'qa-local-admin@test.local', pass: 'Qa-Local-2026!x' };
const prod = { id: uuidv4(), email: 'qa-local-prod@test.local', pass: 'Qa-Local-2026!p' };
db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA Local Admin', 'APPROVED', ?)").run(admin.id, admin.email, bcrypt.hashSync(admin.pass, 10), now);
db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'PRODUCTOR', 'QA Local Productor ajeno', 'APPROVED', ?)").run(prod.id, prod.email, bcrypt.hashSync(prod.pass, 10), now);
const ev = uuidv4();
const kt = uuidv4();
db.prepare("INSERT INTO events (id, user_id, name, date, location, status, created_at, has_own_db, kiosk_token) VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, 1, ?)").run(ev, admin.id, 'QA local 854', '2027-03-01T19:00:00.000Z', 'Sala QA', now, kt);
db.prepare("INSERT INTO user_events (id, user_id, event_id, created_at) VALUES (?, ?, ?, ?)").run(uuidv4(), admin.id, ev, now);
require(root + '/src/utils/database-manager').createEventDatabase(ev);
console.log('SEED>>' + JSON.stringify({ adminEmail: admin.email, adminPass: admin.pass, prodEmail: prod.email, prodPass: prod.pass, eventId: ev, kioskToken: kt }));
process.exit(0);
