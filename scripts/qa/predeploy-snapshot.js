// predeploy-snapshot.js — respaldo de las bases de datos ANTES de un despliegue.
// Se ejecuta DENTRO del contenedor: ssh contabo "sudo -n docker exec -i -e VER=vX -e TS=<ts> check-app node -" < scripts/qa/predeploy-snapshot.js
// Deja copias en <DATA_PATH>/system/backups/predeploy-v<VER>-<TS>/ (mismo formato que los predeploy anteriores).
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const VER = process.env.VER || 'sin-version';
const TS = process.env.TS || new Date().toISOString().replace(/[:.]/g, '-');
const dataRoot = path.resolve(process.env.DATA_PATH || './data');
const outDir = path.join(dataRoot, 'system', 'backups', 'predeploy-v' + VER + '-' + TS);
fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });

(async () => {
    const { db, getEventDatabases } = require('./database');
    const Database = require('better-sqlite3');
    await db.backup(path.join(outDir, 'master.db'));
    let events = 0;
    for (const ev of getEventDatabases()) {
        const file = path.join(dataRoot, 'events', ev + '.db');
        if (!fs.existsSync(file)) continue;
        const src = new Database(file, { readonly: true });
        try { await src.backup(path.join(outDir, 'event-' + ev.slice(0, 8) + '.db')); events++; }
        finally { src.close(); }
    }
    for (const f of fs.readdirSync(outDir)) fs.chmodSync(path.join(outDir, f), 0o600);
    console.log('respaldo pre-despliegue v' + VER + ' → ' + outDir + ' (maestra + ' + events + ' BDs de evento)');
    try { require('./src/utils/database-manager').closeAllConnections(); } catch (e) {}
    db.close();
})().catch((e) => { console.error('FALLO el respaldo: ' + e.message); process.exit(1); });
