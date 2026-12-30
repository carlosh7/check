// qa-backup.js — inspección de los respaldos DENTRO del contenedor (auditoría 2026-12-28, Fase 5 / A10, v12.44.862).
// Se ejecuta por stdin, sin dejar nada en disco:
//     docker exec -i [-e RESTORE=1] check-app node - < scripts/qa/qa-backup.js
// y contesta con UNA línea JSON (la última línea de la salida) que describe la carpeta de respaldos:
// juegos agrupados por marca de tiempo, manifiestos comprobados huella a huella, carpetas predeploy,
// el estado de la última verificación automática, los permisos de los archivos que lee la copia externa
// y —con RESTORE=1— una restauración REAL de los respaldos más nuevos (descifra con la herramienta del
// proyecto, abre la base, comprueba integridad y tablas, y borra la copia).
//
// NO carga ni database.js ni src/utils/backup.js a propósito: este proceso corre junto al servidor vivo y
// cargarlos abriría la base maestra una segunda vez (y sus migraciones) desde fuera. Sólo lee archivos y
// ejecuta scripts/backup/restore-backup.js como proceso aparte (que tampoco los carga).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const RESTORE = process.env.RESTORE === '1';
const root = '/usr/src/app';
const dir = path.join(process.env.DATA_PATH && path.isAbsolute(process.env.DATA_PATH) ? process.env.DATA_PATH : path.join(root, 'persistence'), 'system', 'backups');
const RE_RESPALDO = /^check_(?:app|event|uploads)_backup_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)/;
const RE_MANIFIESTO = /^check_manifest_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.sha256$/;
const DIA = 24 * 60 * 60 * 1000;

function entero(valor, defecto) {
    if (valor === undefined || !/^\d+$/.test(String(valor).trim())) return defecto;
    return parseInt(valor, 10);
}
const cfg = {
    keepDays: entero(process.env.BACKUP_KEEP_DAYS, 7),
    maxSets: entero(process.env.BACKUP_MAX_SETS, 60),
    maxBytes: entero(process.env.BACKUP_MAX_BYTES, 5368709120),
    keepPredeploy: entero(process.env.BACKUP_KEEP_PREDEPLOY, 10)
};

function fechaDeTs(ts) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(ts || '');
    return m ? Date.parse(m[1] + 'T' + m[2] + ':' + m[3] + ':' + m[4] + '.' + m[5] + 'Z') : NaN;
}

function sha256(archivo) {
    const h = crypto.createHash('sha256');
    const fd = fs.openSync(archivo, 'r');
    try {
        const buf = Buffer.allocUnsafe(1024 * 1024);
        for (; ;) {
            // fs.readSync sin posición avanza el cursor (versión de Node 22 sin advertencias)
            const n = fs.readSync(fd, buf, 0, buf.length, null);
            if (n <= 0) break;
            h.update(n === buf.length ? buf : buf.subarray(0, n));
        }
    } finally { fs.closeSync(fd); }
    return h.digest('hex');
}

const salida = { dir, existe: fs.existsSync(dir), ok: false, juegos: [], archivos: 0, bytes: 0, sinManifiesto: 0, masViejoQueElPlazo: 0,
    manifiestos: { archivos: 0, huellasOk: 0, huellasMal: 0, detalleMal: [] }, predeploy: 0,
    permisos: {}, estado: null, configuracion: cfg, restauracion: null };

try {
    if (salida.existe) {
        const entradas = fs.readdirSync(dir, { withFileTypes: true });
        const juegos = new Map();
        let archivos = 0;
        for (const e of entradas) {
            if (!e.isFile()) {
                if (e.isDirectory() && e.name.indexOf('predeploy-v') === 0) salida.predeploy++;
                continue;
            }
            let ts = RE_RESPALDO.exec(e.name);
            if (ts) ts = ts[1];
            else if (RE_MANIFIESTO.test(e.name)) ts = RE_MANIFIESTO.exec(e.name)[1];
            else continue;
            if (!juegos.has(ts)) juegos.set(ts, { ts, respaldos: [], manifiesto: null, bytes: 0 });
            const j = juegos.get(ts);
            const full = path.join(dir, e.name);
            if (RE_MANIFIESTO.test(e.name)) j.manifiesto = full;
            else { j.respaldos.push(e.name); archivos++; }
            j.bytes += fs.statSync(full).size;
            if (RE_MANIFIESTO.test(e.name)) salida.permisos.manifiesto = fs.statSync(full).mode & 0o777;
        }
        const lista = Array.from(juegos.values()).sort(function (a, b) { return b.ts.localeCompare(a.ts); });
        const corte = Date.now() - cfg.keepDays * DIA;
        lista.forEach(function (j, i) {
            if (!j.manifiesto) salida.sinManifiesto++;
            // el más nuevo nunca se borra por antigüedad: no cuenta como infracción
            if (i > 0 && fechaDeTs(j.ts) < corte) salida.masViejoQueElPlazo++;
            salida.juegos.push({ ts: j.ts, respaldos: j.respaldos.length, manifiesto: !!j.manifiesto, kb: Math.round(j.bytes / 1024) });
            if (!j.manifiesto) return;
            const lineas = fs.readFileSync(j.manifiesto, 'utf8').split('\n').filter(Boolean);
            for (const linea of lineas) {
                const sep = linea.indexOf('  ');
                if (sep !== 64) { salida.manifiestos.huellasMal++; salida.manifiestos.detalleMal.push(j.ts + ': línea mal formada'); continue; }
                const objetivo = path.join(dir, linea.slice(sep + 2));
                if (!fs.existsSync(objetivo)) { salida.manifiestos.huellasMal++; salida.manifiestos.detalleMal.push(j.ts + ': falta ' + linea.slice(sep + 2)); continue; }
                try {
                    if (sha256(objetivo) === linea.slice(0, 64)) salida.manifiestos.huellasOk++;
                    else { salida.manifiestos.huellasMal++; salida.manifiestos.detalleMal.push(j.ts + ': ' + linea.slice(sep + 2)); }
                } catch (err) { salida.manifiestos.huellasMal++; salida.manifiestos.detalleMal.push(j.ts + ': ' + err.message); }
            }
            salida.manifiestos.archivos++;
        });
        salida.archivos = archivos;
        salida.bytes = lista.reduce(function (s, j) { return s + j.bytes; }, 0);

        const statusPath = path.join(dir, 'check_verify_status.json');
        if (fs.existsSync(statusPath)) {
            try {
                const s = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
                salida.permisos.estado = fs.statSync(statusPath).mode & 0o777;
                salida.estado = { ok: s.ok === true, ran_at: s.ran_at, set: s.set, archivos: Array.isArray(s.files) ? s.files.length : 0,
                    archivosOk: Array.isArray(s.files) ? s.files.filter(function (f) { return f.ok === true; }).length : 0,
                    antiguedadMin: s.ran_at ? Math.round((Date.now() - Date.parse(s.ran_at)) / 60000) : null, error: s.error || null };
            } catch (err) { salida.estado = { ok: false, error: 'estado ilegible: ' + err.message }; }
        }

        if (RESTORE && lista.length > 0) {
            const nuevo = lista[0];
            const Database = require('better-sqlite3');
            const probar = function (nombre) {
                const dst = path.join(os.tmpdir(), 'qa-restore-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.db');
                const r = { archivo: nombre.replace(/[0-9a-f]{8}-(?:[0-9a-f-]{27})/, '<id>'), ok: false };
                try {
                    const out = execFileSync(process.execPath, [path.join(root, 'scripts/backup/restore-backup.js'), path.join(dir, nombre), dst], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
                    const cabecera = fs.readFileSync(dst).subarray(0, 15).toString('latin1');
                    r.sqlite = cabecera === 'SQLite format 3';
                    r.bytes = fs.statSync(dst).size;
                    const b = new Database(dst, { readonly: true });
                    try {
                        r.integridad = b.pragma('integrity_check', { simple: true });
                        r.filas = {};
                        for (const t of (nombre.indexOf('check_event_backup_') === 0 ? ['guests'] : ['users', 'events', 'guests', 'settings', 'audit_logs'])) {
                            try { r.filas[t] = b.prepare('SELECT COUNT(*) AS c FROM ' + t).get().c; } catch (e) { r.filas[t] = 'ERROR'; }
                        }
                    } finally { b.close(); }
                    r.ok = r.sqlite && r.integridad === 'ok' && Object.values(r.filas).every(function (v) { return typeof v === 'number'; });
                    r.salidaHerramienta = out.trim().split('\n').slice(-1)[0];
                } catch (err) { r.error = (err.stderr || err.message || '').toString().trim().split('\n').slice(-1)[0]; }
                finally { for (const resto of [dst, dst + '-wal', dst + '-shm']) { try { fs.unlinkSync(resto); } catch (e) { /* no existía */ } } }
                return r;
            };
            const maestra = nuevo.respaldos.find(function (f) { return f.indexOf('check_app_backup_') === 0; });
            const evento = nuevo.respaldos.find(function (f) { return f.indexOf('check_event_backup_') === 0; });
            salida.restauracion = { juego: nuevo.ts, maestra: maestra ? probar(maestra) : null, evento: evento ? probar(evento) : null };
        }

        salida.ok = salida.juegos.length > 0 && salida.sinManifiesto === 0 && salida.masViejoQueElPlazo === 0
            && salida.manifiestos.huellasMal === 0 && salida.manifiestos.huellasOk >= salida.archivos
            && salida.juegos.length <= (cfg.maxSets || Infinity) && salida.bytes <= (cfg.maxBytes || Infinity)
            && salida.predeploy <= (cfg.keepPredeploy || Infinity);
    }
} catch (err) {
    salida.error = err.message;
}
console.log(JSON.stringify(salida));
