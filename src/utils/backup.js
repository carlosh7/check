// backup.js - Sistema de Backups Automatizados
// Usa db.backup() de better-sqlite3 para copias seguras mientras la BD está en uso
// L-4b (v12.44.820): los backups se CIFRAN (gzip + AES-256-GCM) con BACKUP_ENCRYPTION_KEY
// (o ENCRYPTION_KEY como respaldo). Los .db en claro antiguos siguen listándose/limpiándose.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const logger = require('./logger');
const encryption = require('../security/encryption');

let db;
try {
    db = require('../../database').db;
} catch (e) {
    logger.error('[BACKUP] No se pudo cargar la BD: ' + e.message);
}

const BACKUP_DIR = process.env.DATA_PATH
    ? path.join(process.env.DATA_PATH, 'system', 'backups')
    : path.join(__dirname, '../../data/system/backups');

if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    logger.info('[BACKUP] Directorio de backups creado: ' + BACKUP_DIR);
}

async function createBackup() {
    if (!db) {
        logger.warn('[BACKUP] BD no disponible, omitiendo backup');
        return { success: false, error: 'BD no disponible' };
    }

    try {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFileName = `check_app_backup_${timestamp}.db`;
        const tmpPath = path.join(BACKUP_DIR, backupFileName);
        const encryptionAvailable = !!process.env.BACKUP_ENCRYPTION_KEY || !!process.env.ENCRYPTION_KEY;
        const finalPath = encryptionAvailable ? tmpPath + '.enc' : tmpPath;

        // Usar db.backup() — seguro mientras la BD está en uso (WAL mode)
        await db.backup(tmpPath);

        if (encryptionAvailable) {
            // Cifrar el volcado: gzip + AES-256-GCM (auth tag = cualquier alteración se detecta)
            // v12.44.853 (P8): todo ASÍNCRONO (gzip sync de varios MB bloqueaba el event loop)
            const raw = await fs.promises.readFile(tmpPath);
            const enc = await encryption.encryptBufferAsync(raw);
            await fs.promises.writeFile(finalPath, enc);
            await fs.promises.unlink(tmpPath); // el volcado en claro nunca permanece en disco
        } else {
            // Sin clave: se conserva el backup en claro (recuperación de desastres > cifrado)
            // pero queda avisado de forma ruidosa (el módulo encryption también lo audita).
            logger.error('[BACKUP] ⚠️ Backup guardado SIN CIFRAR: define BACKUP_ENCRYPTION_KEY o ENCRYPTION_KEY. Ruta: ' + finalPath);
        }

        const stats = fs.statSync(finalPath);
        const sizeMB = (stats.size / (1024 * 1024)).toFixed(2);

        logger.info('[BACKUP] Backup creado: ' + path.basename(finalPath) + ' (' + sizeMB + ' MB, ' + (encryptionAvailable ? 'cifrado' : 'SIN cifrar') + ')');

        // // v12.44.847 (auditoría 2026-11-25, D2): la BD maestra NO contiene los invitados de los eventos con BD propia (que son
        // todos los nuevos). Un respaldo "correcto" de solo la maestra no servía para recuperar a los
        // asistentes. Se respaldan también las BDs de evento y los archivos subidos, cifrados igual.
        const events = await backupEventDatabases(timestamp).catch(function(err) {
            logger.error('[BACKUP] Error respaldando BDs de evento: ' + err.message);
            return { count: 0, total: 0, error: err.message };
        });
        const uploads = await backupUploads(timestamp).catch(function(err) {
            logger.error('[BACKUP] Error respaldando archivos subidos: ' + err.message);
            return { ok: false, error: err.message };
        });

        // v12.44.862 (auditoría 2026-12-28, A10/Fase 5): manifiesto sha256 del juego recién creado,
        // justo antes de la limpieza; si falla queda registrado pero el respaldo sigue siendo válido.
        try {
            const nombresJuego = fs.readdirSync(BACKUP_DIR).filter(function (f) { return timestampDe(f) === timestamp; });
            await writeSetManifest(timestamp, nombresJuego);
        } catch (e) {
            logger.error('[BACKUP] No se pudo escribir el manifiesto del juego ' + timestamp + ': ' + e.message);
        }

        // BLOQUE RETIRADO (v12.44.862, A10): limpieza por antigüedad de cada archivo suelto, con 7 días fijos por
        // fecha de modificación. Corriendo junto a la política nueva dejaba sin efecto BACKUP_KEEP_DAYS (cualquier
        // valor por encima de 7, o 0 para apagarla). La regla 1 de applyRetentionPolicy() hace lo mismo por juego,
        // con la fecha del nombre y el plazo configurable. La función sigue exportada (pruebas y guiones).
        // cleanupOldBackups();

        // v12.44.862 (A10/Fase 5): retención por antigüedad, conteo y tamaño (incluye lo que hacía la limpieza vieja)
        applyRetentionPolicy();

        return { success: true, path: finalPath, size: sizeMB, encrypted: encryptionAvailable, events: events, uploads: uploads };
    } catch (error) {
        logger.error('[BACKUP] Error al crear backup: ' + error.message);
        return { success: false, error: error.message };
    }
}

// Lista los backups vigentes (cifrados y legados en claro), el más nuevo primero
function listBackups() {
    try {
        return fs.readdirSync(BACKUP_DIR)
            .filter(isBackupFile)
            .map(f => {
                const full = path.join(BACKUP_DIR, f);
                return { file: f, path: full, size: fs.statSync(full).size, encrypted: f.endsWith('.enc') || encryption.isBackupEncrypted(full) };
            })
            .sort((a, b) => b.file.localeCompare(a.file));
    } catch (_) { return []; }
}

// Restaura un backup a BUFFER de BD: descifra (si .enc) y descomprime. Para el script
// scripts/verify-backup-restore.js y el test periódico de restauración (Fase 6).
function restoreBackupToBuffer(filePath) {
    const raw = fs.readFileSync(filePath);
    if (encryption.isBackupEncrypted(filePath)) {
        const plain = encryption.decryptBuffer(raw);
        if (!plain) throw new Error('No se pudo descifrar el backup (¿clave BACKUP_ENCRYPTION_KEY/ENCRYPTION_KEY incorrecta o archivo alterado?)');
        return plain;
    }
    return raw; // backup legado en claro
}

// F6 (v12.44.820): ciclo completo de verificación — descifra, abre la BD, comprueba
// integridad y tablas críticas. Usa un archivo temporal (better-sqlite3 de este proyecto
// no abre Buffers) que se BORRA inmediatamente tras la comprobación.
function verifyBackupRestorable(filePath) {
    const os = require('os');
    const tmp = path.join(os.tmpdir(), 'check-restore-verify-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.db');
    const result = { file: path.basename(filePath), encrypted: encryption.isBackupEncrypted(filePath), ok: false, tables: {}, error: null };
    try {
        // // v12.44.847 (auditoría 2026-11-25, D2): el respaldo de subidas es un tar.gz cifrado, no una base de datos
        if (path.basename(filePath).includes('check_uploads_backup_')) {
            const gz = restoreBackupToBuffer(filePath);
            result.ok = gz.length > 2 && gz[0] === 0x1f && gz[1] === 0x8b;
            if (!result.ok) result.error = 'El respaldo de subidas no descifra a un archivo gzip válido';
            return result;
        }
        fs.writeFileSync(tmp, restoreBackupToBuffer(filePath), { mode: 0o600 });
        const Database = require('better-sqlite3');
        const db = new Database(tmp, { readonly: true });
        result.integrity = db.pragma('integrity_check', { simple: true });
        // Críticas: deben existir SIEMPRE. consent_logs se crea lazy (compliance.routes)
        // y se reporta solo si está presente, sin fallar la verificación.
        // // v12.44.847 (auditoría 2026-11-25, D2): un respaldo de evento solo trae las tablas del evento (no users/settings/audit_logs)
        const isEventBackup = path.basename(filePath).includes('check_event_backup_');
        for (const table of (isEventBackup ? ['guests'] : ['users', 'events', 'guests', 'settings', 'audit_logs'])) {
            try { result.tables[table] = db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get().c; }
            catch (e) { result.tables[table] = 'ERROR: ' + e.message; }
        }
        try { result.tables.consent_logs = db.prepare("SELECT COUNT(*) as c FROM consent_logs").get().c; } catch (_) { result.tables.consent_logs = null; }
        db.close();
        const missing = Object.entries(result.tables).filter(([k, v]) => k !== 'consent_logs' && typeof v !== 'number');
        result.ok = result.integrity === 'ok' && missing.length === 0;
        if (missing.length > 0) result.error = 'Tablas faltantes: ' + missing.map(([k]) => k).join(', ');
    } catch (e) {
        result.error = e.message;
    } finally {
        // BLOQUE RETIRADO (v12.44.859, residuos del verificador): solo se borraba la copia; SQLite deja
        // junto a ella sus archivos de trabajo (-wal/-shm) al abrirla en solo lectura, y quedaban
        // huérfanos en la carpeta temporal del sistema: dos por cada respaldo verificado.
        // try { fs.unlinkSync(tmp); } catch (_) {}
        // La copia es privada de esta función (nadie más la abre): se van los tres archivos.
        for (const archivo of [tmp].concat(restosSQLite(tmp))) { try { fs.unlinkSync(archivo); } catch (_) {} }
    }
    return result;
}

function cleanupOldBackups() {
    try {
        const files = fs.readdirSync(BACKUP_DIR);
        const now = Date.now();
        const maxAge = 7 * 24 * 60 * 60 * 1000;

        let deletedCount = 0;
        files.forEach(file => {
            if (isBackupFile(file)) {
                const filePath = path.join(BACKUP_DIR, file);
                const stats = fs.statSync(filePath);

                if (now - stats.mtimeMs > maxAge) {
                    fs.unlinkSync(filePath);
                    deletedCount++;
                }
            }
        });

        if (deletedCount > 0) {
            logger.info('[BACKUP] Limpieza: ' + deletedCount + ' backup(s) antiguo(s) eliminado(s)');
        }
    } catch (error) {
        logger.error('[BACKUP] Error en limpieza: ' + error.message);
    }
}

// ─── // v12.44.847 (auditoría 2026-11-25, D2): respaldos de BDs de evento y de archivos subidos ───
// Prefijos: check_app_backup_ (BD maestra), check_event_backup_ (cada BD de evento),
// check_uploads_backup_ (archivos subidos, en un tar.gz).
function isBackupFile(name) {
    return /^check_(app|event|uploads)_backup_/.test(name) && /\.(db(\.enc)?|tar\.gz(\.enc)?)$/.test(name);
}

// ─── v12.44.862 (auditoría 2026-12-28, A10/Fase 5): retención por conteo y tamaño ───
// Hasta hoy solo había limpieza por antigüedad de archivo suelto (cleanupOldBackups) y nadie
// recogía las carpetas predeploy-v* que deja el script de despliegue: el directorio crecía sin
// tope. La unidad de trabajo ahora es el «juego»: todos los archivos que comparten el mismo
// <ts> (maestra + eventos + subidas) más su manifiesto sha256.

// El <ts> (YYYY-MM-DDTHH-MM-SS-mmmZ) de un nombre de respaldo, o null si no es de respaldo
function timestampDe(name) {
    const m = /^check_(?:app|event|uploads)_backup_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)/.exec(name);
    return m ? m[1] : null;
}

// Los manifiestos NO son respaldos: isBackupFile se queda como está y listBackups() no los lista
function isManifestFile(name) {
    return /^check_manifest_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.sha256$/.test(name);
}

// El <ts> de un nombre de manifiesto (espejo de isManifestFile, con captura)
function tsDeManifest(name) {
    const m = /^check_manifest_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.sha256$/.exec(name);
    return m ? m[1] : null;
}

// Entero >= 0 desde el entorno: si falta o no es numérico, el defecto
function enteroDeEntorno(valor, defecto) {
    if (valor === undefined || valor === null || !/^\d+$/.test(String(valor).trim())) return defecto;
    const n = parseInt(valor, 10);
    return Number.isFinite(n) && n >= 0 ? n : defecto;
}

// Configuración de retención y verificación (variables BACKUP_* con defectos sensatos)
function retentionConfig() {
    return {
        keepDays: enteroDeEntorno(process.env.BACKUP_KEEP_DAYS, 7),                      // 0 = sin límite de antigüedad
        maxSets: enteroDeEntorno(process.env.BACKUP_MAX_SETS, 60),                       // 0 = sin límite de juegos
        maxBytes: enteroDeEntorno(process.env.BACKUP_MAX_BYTES, 5368709120),             // 5 GiB; 0 = sin límite
        minSets: enteroDeEntorno(process.env.BACKUP_MIN_SETS, 3),                        // piso de juegos al recortar por tamaño
        keepPredeploy: enteroDeEntorno(process.env.BACKUP_KEEP_PREDEPLOY, 10),           // 0 = sin límite de carpetas predeploy
        predeployKeepDays: enteroDeEntorno(process.env.BACKUP_PREDEPLOY_KEEP_DAYS, 30),  // 0 = sin límite de antigüedad
        verifyHours: enteroDeEntorno(process.env.BACKUP_VERIFY_HOURS, 24),               // 0 = verificador apagado
        verifyFirstMinutes: enteroDeEntorno(process.env.BACKUP_VERIFY_FIRST_MINUTES, 15) // primera pasada tras arrancar
    };
}

// Fecha (epoch ms) de un <ts> del nombre: 2026-12-30T10-20-30-123Z → ms; NaN si no parsea
function fechaDeTs(ts) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(ts);
    if (!m) return NaN;
    return Date.parse(m[1] + 'T' + m[2] + ':' + m[3] + ':' + m[4] + '.' + m[5] + 'Z');
}

// Juegos del directorio agrupados por <ts>, del más nuevo al más viejo (archivos por nombre).
// Entran los respaldos y sus manifiestos; NO entran las carpetas predeploy-* ni los sueltos
// sin <ts> reconocible.
function listarJuegos(dir) {
    const juegos = new Map();
    let entradas;
    try { entradas = fs.readdirSync(dir); } catch (e) { return []; }
    for (const f of entradas) {
        let ts = null;
        if (isBackupFile(f)) ts = timestampDe(f);
        else if (isManifestFile(f)) ts = tsDeManifest(f);
        if (!ts) continue;
        if (!juegos.has(ts)) juegos.set(ts, { ts: ts, files: [], bytes: 0 });
        const juego = juegos.get(ts);
        juego.files.push(f);
        try { juego.bytes += fs.statSync(path.join(dir, f)).size; } catch (e) { /* desapareció de paso */ }
    }
    const lista = Array.from(juegos.values());
    for (const juego of lista) juego.files.sort();
    lista.sort(function (a, b) { return b.ts.localeCompare(a.ts); });
    return lista;
}

// Aplica la política de retención, en este orden y NUNCA borra el juego más nuevo:
//   1) juegos con más de keepDays de antigüedad (por el <ts> del NOMBRE, no por la fecha del
//      archivo, que una copia o restauración puede dejar fresca);
//   2) mientras haya más juegos que maxSets, fuera el más viejo;
//   3) mientras los bytes superen maxBytes Y queden más de minSets juegos, fuera el más viejo;
//   4) si aun así se pasa del tope, overLimit=true y UN aviso con juegos, bytes y tope.
// Después recoge las carpetas predeploy-v* por cantidad (keepPredeploy) y antigüedad
// (predeployKeepDays), por fecha de modificación y nunca la más nueva. Devuelve un resumen.
function applyRetentionPolicy() {
    const cfg = retentionConfig();
    const res = { deletedSets: 0, deletedFiles: 0, deletedBytes: 0, deletedPredeploy: 0, sets: 0, bytes: 0, overLimit: false };
    try {
        let juegos = listarJuegos(BACKUP_DIR);
        const borrarJuego = function (juego, motivo) {
            for (const f of juego.files) {
                const full = path.join(BACKUP_DIR, f);
                try { res.deletedBytes += fs.statSync(full).size; } catch (e) { /* se borra igual */ }
                try { fs.unlinkSync(full); res.deletedFiles++; }
                catch (e) { logger.error('[BACKUP] No se pudo borrar ' + f + ': ' + e.message); }
            }
            res.deletedSets++;
            logger.info('[BACKUP] Retención: juego ' + juego.ts + ' eliminado (' + motivo + ')');
        };
        const bytesTotales = function (lista) { return lista.reduce(function (s, j) { return s + j.bytes; }, 0); };

        // 1) Antigüedad por el <ts> del nombre. Un <ts> que no parsea no se considera viejo.
        if (cfg.keepDays > 0 && juegos.length > 1) {
            const corte = Date.now() - cfg.keepDays * 24 * 60 * 60 * 1000;
            for (const juego of juegos.slice(1)) { // juegos[0] (el más nuevo) jamás entra aquí
                const fecha = fechaDeTs(juego.ts);
                if (Number.isFinite(fecha) && fecha < corte) borrarJuego(juego, 'más de ' + cfg.keepDays + ' días de antigüedad');
            }
            juegos = listarJuegos(BACKUP_DIR);
        }

        // 2) Tope de cantidad: mientras haya más juegos que maxSets, fuera el más viejo
        if (cfg.maxSets > 0) {
            while (juegos.length > 1 && juegos.length > cfg.maxSets) {
                borrarJuego(juegos[juegos.length - 1], 'tope de ' + cfg.maxSets + ' juegos (BACKUP_MAX_SETS)');
                juegos = listarJuegos(BACKUP_DIR);
            }
        }

        // 3) Tope de tamaño: solo se sigue recortando mientras queden más de minSets juegos
        //    (y nunca por debajo del juego más nuevo, único superviviente garantizado)
        if (cfg.maxBytes > 0) {
            let bytes = bytesTotales(juegos);
            while (bytes > cfg.maxBytes && juegos.length > Math.max(1, cfg.minSets)) {
                borrarJuego(juegos[juegos.length - 1], 'tope de ' + cfg.maxBytes + ' bytes (BACKUP_MAX_BYTES)');
                juegos = listarJuegos(BACKUP_DIR);
                bytes = bytesTotales(juegos);
            }
            // 4) Si aun así se pasa del tope, queda avisado una sola vez (los mínimos lo impiden)
            if (juegos.length > 0 && bytes > cfg.maxBytes) {
                res.overLimit = true;
                logger.error('[BACKUP] ⚠️ Los respaldos (' + juegos.length + ' juegos, ' + bytes + ' bytes) siguen por encima del tope de ' + cfg.maxBytes + ' bytes: BACKUP_MIN_SETS=' + cfg.minSets + ' impide recortar más. Revisa BACKUP_MAX_BYTES o libera espacio.');
            }
        }

        res.sets = juegos.length;
        res.bytes = bytesTotales(juegos);

        // ── Carpetas predeploy-v* del script de despliegue (nadie las recogía) ──
        // Ordenadas de más nueva a más vieja por fecha de modificación de la carpeta (los
        // nombres antiguos no traen fecha); se recortan por cantidad y antigüedad, nunca la más nueva.
        let carpetas = [];
        try {
            carpetas = fs.readdirSync(BACKUP_DIR, { withFileTypes: true })
                .filter(function (d) { return d.isDirectory() && d.name.indexOf('predeploy-v') === 0; })
                .map(function (d) {
                    const full = path.join(BACKUP_DIR, d.name);
                    let mtime = 0;
                    try { mtime = fs.statSync(full).mtimeMs; } catch (e) { /* sin fecha se va como la más vieja */ }
                    return { name: d.name, path: full, mtime: mtime };
                })
                .sort(function (a, b) { return b.mtime - a.mtime; });
        } catch (e) { /* sin carpeta de respaldos no hay nada que recoger */ }

        if (carpetas.length > 1) {
            const aBorrar = [];
            if (cfg.keepPredeploy > 0 && carpetas.length > cfg.keepPredeploy) {
                for (const c of carpetas.slice(cfg.keepPredeploy)) aBorrar.push(c);
            }
            if (cfg.predeployKeepDays > 0) {
                const corte = Date.now() - cfg.predeployKeepDays * 24 * 60 * 60 * 1000;
                for (const c of carpetas.slice(1)) { // la más nueva jamás entra aquí
                    if (c.mtime < corte && aBorrar.indexOf(c) === -1) aBorrar.push(c);
                }
            }
            for (const c of aBorrar) {
                if (c.name === carpetas[0].name) continue; // nunca la más nueva
                try {
                    fs.rmSync(c.path, { recursive: true, force: true });
                    res.deletedPredeploy++;
                    logger.info('[BACKUP] Retención: carpeta predeploy ' + c.name + ' eliminada');
                } catch (e) {
                    logger.error('[BACKUP] No se pudo borrar la carpeta predeploy ' + c.name + ': ' + e.message);
                }
            }
        }
    } catch (e) {
        logger.error('[BACKUP] Error en la política de retención: ' + e.message);
    }
    return res;
}

// ─── v12.44.862 (A10/Fase 5): manifiesto de integridad del juego ───
// Una línea por archivo en formato sha256sum («<hex>␣␣<nombre>», DOS espacios), ordenada por
// nombre y con salto final, para que la copia externa se audite con `sha256sum -c`. Hash en
// streaming (los respaldos pueden pesar varios MB) y escritura atómica (temporal + rename).

function nombreManifest(ts) { return 'check_manifest_' + ts + '.sha256'; }

// Hash sha256 de un archivo leído en streaming (sin cargarlo entero en memoria)
async function hashSha256DeArchivo(fullPath) {
    const hash = crypto.createHash('sha256');
    await new Promise(function (resolve, reject) {
        const stream = fs.createReadStream(fullPath);
        stream.on('data', function (chunk) { hash.update(chunk); });
        stream.on('end', resolve);
        stream.on('error', reject);
    });
    return hash.digest('hex');
}

// Escribe el manifiesto del juego `ts` con los archivos `files`. Si falla queda registrado
// pero NO invalida el respaldo (devuelve false).
async function writeSetManifest(ts, files) {
    // El manifiesto no puede listarse a sí mismo (su hash cambiaría al escribirse)
    const nombres = Array.from(files).filter(function (f) { return f !== nombreManifest(ts); }).sort();
    try {
        const lineas = [];
        for (const f of nombres) {
            lineas.push(await hashSha256DeArchivo(path.join(BACKUP_DIR, f)) + '  ' + f);
        }
        const contenido = lineas.length > 0 ? lineas.join('\n') + '\n' : '';
        const finalPath = path.join(BACKUP_DIR, nombreManifest(ts));
        const tmpPath = finalPath + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
        // v12.44.862: mismo permiso que los respaldos (legible por el usuario de sólo lectura que traerá la copia
        // externa). No contiene secretos: sólo huellas y nombres de archivo.
        await fs.promises.writeFile(tmpPath, contenido, { mode: 0o644 });
        await fs.promises.rename(tmpPath, finalPath);
        return true;
    } catch (e) {
        logger.error('[BACKUP] ⚠️ No se pudo escribir el manifiesto ' + nombreManifest(ts) + ': ' + e.message);
        return false;
    }
}

// Rellena los manifiestos que falten en juegos anteriores (los creados antes de v12.44.862).
// Idempotente: quien ya tiene manifiesto se salta. Devuelve cuántos creó.
async function backfillManifests() {
    let creados = 0;
    try {
        for (const juego of listarJuegos(BACKUP_DIR)) {
            if (juego.files.indexOf(nombreManifest(juego.ts)) !== -1) continue;
            const respaldos = juego.files.filter(isBackupFile);
            if (respaldos.length === 0) continue; // sin respaldos no hay nada que auditar
            const ok = await writeSetManifest(juego.ts, respaldos);
            if (ok) creados++;
        }
    } catch (e) {
        logger.error('[BACKUP] backfillManifests: ' + e.message);
    }
    if (creados > 0) logger.info('[BACKUP] Manifiestos creados para juegos anteriores: ' + creados);
    return creados;
}

// ─── v12.44.862 (A10/Fase 5): verificación periódica de restauración ───

// Igual que verifyBackupRestorable pero ASÍNCRONA (lectura con fs.promises y descifrado con
// decryptBufferAsync): la pasada programada de un juego grande no congela el event loop.
// Misma salida y mismo criterio de tablas críticas que la versión síncrona.
async function verifyBackupRestorableAsync(filePath) {
    const os = require('os');
    const tmp = path.join(os.tmpdir(), 'check-restore-verify-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.db');
    const result = { file: path.basename(filePath), encrypted: encryption.isBackupEncrypted(filePath), ok: false, tables: {}, error: null };
    try {
        const raw = await fs.promises.readFile(filePath);
        let plain = raw;
        if (result.encrypted) {
            plain = await encryption.decryptBufferAsync(raw);
            if (!plain) throw new Error('No se pudo descifrar el backup (¿clave BACKUP_ENCRYPTION_KEY/ENCRYPTION_KEY incorrecta o archivo alterado?)');
        }
        // El respaldo de subidas es un tar.gz (cifrado), no una base de datos: basta validar el gzip
        if (path.basename(filePath).includes('check_uploads_backup_')) {
            result.ok = plain.length > 2 && plain[0] === 0x1f && plain[1] === 0x8b;
            if (!result.ok) result.error = 'El respaldo de subidas no descifra a un archivo gzip válido';
            return result;
        }
        await fs.promises.writeFile(tmp, plain, { mode: 0o600 });
        const Database = require('better-sqlite3');
        const dbTmp = new Database(tmp, { readonly: true });
        result.integrity = dbTmp.pragma('integrity_check', { simple: true });
        // Críticas: deben existir SIEMPRE (evento → solo guests; resto → las 5). consent_logs es
        // informativa y no falla la verificación. Mismo criterio que verifyBackupRestorable.
        const isEventBackup = path.basename(filePath).includes('check_event_backup_');
        for (const table of (isEventBackup ? ['guests'] : ['users', 'events', 'guests', 'settings', 'audit_logs'])) {
            try { result.tables[table] = dbTmp.prepare(`SELECT COUNT(*) as c FROM ${table}`).get().c; }
            catch (e) { result.tables[table] = 'ERROR: ' + e.message; }
        }
        try { result.tables.consent_logs = dbTmp.prepare("SELECT COUNT(*) as c FROM consent_logs").get().c; } catch (_) { result.tables.consent_logs = null; }
        dbTmp.close();
        const missing = Object.entries(result.tables).filter(([k, v]) => k !== 'consent_logs' && typeof v !== 'number');
        result.ok = result.integrity === 'ok' && missing.length === 0;
        if (missing.length > 0) result.error = 'Tablas faltantes: ' + missing.map(([k]) => k).join(', ');
    } catch (e) {
        result.error = e.message;
    } finally {
        // La copia temporal y sus restos -wal/-shm se van SIEMPRE, también ante error
        for (const archivo of [tmp].concat(restosSQLite(tmp))) { try { fs.unlinkSync(archivo); } catch (_) {} }
    }
    return result;
}

const VERIFY_STATUS_FILE = 'check_verify_status.json';

// Escritura ATÓMICA (temporal + rename) del estado de la última verificación. v12.44.862: mismo
// permiso que los respaldos (la copia externa lo lee para avisar si el servidor se considera mal).
// No contiene secretos: nombres de archivo, conteos de filas y un sí/no.
async function escribirEstadoVerificacion(status) {
    const finalPath = path.join(BACKUP_DIR, VERIFY_STATUS_FILE);
    const tmpPath = finalPath + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2);
    await fs.promises.writeFile(tmpPath, JSON.stringify(status, null, 2), { mode: 0o644 });
    await fs.promises.rename(tmpPath, finalPath);
}

// Lee el estado de la última verificación (check_verify_status.json) o null si no existe
function readVerifyStatus() {
    try { return JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, VERIFY_STATUS_FILE), 'utf8')); }
    catch (_) { return null; }
}

// Verifica el juego más nuevo completo y deja el resultado en check_verify_status.json.
// Sin juegos → ok:false con error 'Sin respaldos'. Un archivo dañado → ok:false con SU error.
async function verifyLatestSet() {
    const inicio = Date.now();
    const status = { version: 1, ran_at: new Date().toISOString(), set: null, ok: false, files: [], error: null, duration_ms: 0 };
    try {
        const juegos = listarJuegos(BACKUP_DIR);
        const respaldos = juegos.length > 0 ? juegos[0].files.filter(isBackupFile) : [];
        if (respaldos.length === 0) {
            status.error = 'Sin respaldos';
        } else {
            status.set = juegos[0].ts;
            for (const f of respaldos) {
                const r = await verifyBackupRestorableAsync(path.join(BACKUP_DIR, f));
                status.files.push(r);
                if (!r.ok) status.error = r.error || ('Verificación fallida para ' + f);
            }
            status.ok = status.files.every(function (r) { return r.ok; });
        }
    } catch (e) {
        status.ok = false;
        status.error = e.message;
    }
    status.duration_ms = Date.now() - inicio;
    try { await escribirEstadoVerificacion(status); }
    catch (e) { logger.error('[BACKUP] No se pudo escribir ' + VERIFY_STATUS_FILE + ': ' + e.message); }
    return status;
}

// Solo una pasada en marcha: si la siguiente toca antes de que acabe, no se solapan
let verificacionEnMarcha = false;

async function pasadaDeVerificacion() {
    if (verificacionEnMarcha) return;
    verificacionEnMarcha = true;
    try {
        const res = await verifyLatestSet();
        if (res.ok) {
            logger.info('[BACKUP] Verificación periódica OK: juego ' + res.set + ', ' + res.files.length + ' archivo(s) restorable(s) en ' + res.duration_ms + ' ms');
        } else {
            logger.error('[BACKUP] ⚠️ Verificación periódica FALLÓ: ' + (res.error || 'sin detalle') + ' (juego ' + res.set + ')');
        }
    } catch (e) {
        logger.error('[BACKUP] ⚠️ Verificación periódica FALLÓ: ' + e.message);
    } finally {
        verificacionEnMarcha = false;
    }
}

// Primera pasada a los verifyFirstMinutes minutos de arrancar y luego cada verifyHours horas
// (BACKUP_VERIFY_HOURS=0 la apaga). Temporizadores con .unref(), como el scheduler de respaldos.
function startBackupVerification() {
    const cfg = retentionConfig();
    if (cfg.verifyHours === 0) {
        logger.info('[BACKUP] Verificación periódica de respaldos desactivada (BACKUP_VERIFY_HOURS=0)');
        return;
    }
    logger.info('[BACKUP] Verificador periódico de respaldos iniciado: primera pasada en ' + cfg.verifyFirstMinutes + ' min, luego cada ' + cfg.verifyHours + ' h');
    setTimeout(function () { pasadaDeVerificacion(); }, cfg.verifyFirstMinutes * 60 * 1000).unref();
    setInterval(function () { pasadaDeVerificacion(); }, cfg.verifyHours * 60 * 60 * 1000).unref();
}

function dataRoot() {
    return process.env.DATA_PATH || path.join(__dirname, '../../data');
}

// Cifra un volcado temporal (o lo deja en claro avisando, si no hay clave) y devuelve { path, size }
async function finalizeBackupFile(tmpPath, outName) {
    if (!process.env.BACKUP_ENCRYPTION_KEY && !process.env.ENCRYPTION_KEY) {
        const plainPath = path.join(BACKUP_DIR, outName);
        await fs.promises.rename(tmpPath, plainPath);
        logger.error('[BACKUP] ⚠️ Backup guardado SIN CIFRAR: define BACKUP_ENCRYPTION_KEY o ENCRYPTION_KEY. Ruta: ' + plainPath);
        return { path: plainPath, size: fs.statSync(plainPath).size };
    }
    // v12.44.853 (P8): lectura, cifrado y escritura asíncronos (gzip sync bloqueaba el event loop)
    const raw = await fs.promises.readFile(tmpPath);
    const enc = await encryption.encryptBufferAsync(raw);
    const encPath = path.join(BACKUP_DIR, outName + '.enc');
    await fs.promises.writeFile(encPath, enc);
    await fs.promises.unlink(tmpPath); // el volcado en claro nunca permanece en disco
    return { path: encPath, size: fs.statSync(encPath).size };
}

// ─── v12.44.859: archivos de trabajo de SQLite tras abrir una BD en solo lectura ───
// Al abrir una BD en modo WAL, SQLite crea a su lado <nombre>-wal (borrador de escritura) y
// <nombre>-shm (índice compartido), y los recoge al cerrar la última conexión… salvo que esa
// conexión sea de solo lectura: entonces no puede hacer el cierre limpio y los deja. El respaldo
// abría en solo lectura y los archivos quedaban huérfanos: junto a cada BD de evento respaldada y,
// en la carpeta temporal del sistema, dos por cada respaldo que revisa el verificador.
function restosSQLite(archivo) {
    return ['-wal', '-shm'].map(function (sufijo) { return archivo + sufijo; });
}

function recogerRestosDeSoloLectura(dbFile, eventId, restos, existian) {
    try {
        // Una BD que la aplicación tiene abierta se deja como está: quitarle sus archivos de trabajo a
        // una conexión viva podría perder lo escrito desde el último volcado al archivo principal.
        // Comprobar y borrar va en el mismo paso síncrono: ninguna petición puede abrir la BD entre
        // medias (el servidor es un solo proceso).
        if (eventId && require('./database-manager').hasEventConnection(eventId)) return;
        restos.forEach(function (resto, i) {
            if (!existian[i] && fs.existsSync(resto)) fs.unlinkSync(resto);
        });
    } catch (e) {
        logger.warn('[BACKUP] No se pudieron recoger los archivos de trabajo de ' + path.basename(dbFile) + ': ' + e.message);
    }
}

// Copia consistente de una BD aunque la app la tenga abierta (misma API que la BD maestra)
// v12.44.859: `eventId` (solo para BDs de evento) sirve para no tocarle los archivos de trabajo a
// una BD que la aplicación tenga abierta — ver recogerRestosDeSoloLectura.
async function backupSqliteFile(dbFile, outName, eventId) {
    const Database = require('better-sqlite3');
    const tmpPath = path.join(BACKUP_DIR, outName + '.tmp');
    // BLOQUE RETIRADO (v12.44.859, residuos del respaldo): abría en solo lectura, copiaba y cerraba;
    // los -wal/-shm que SQLite crea al abrir quedaban junto a cada BD de evento respaldada.
    // const src = new Database(dbFile, { readonly: true });
    // try {
    //     await src.backup(tmpPath);
    // } finally {
    //     src.close();
    // }
    const restos = restosSQLite(dbFile);
    const existian = restos.map(function (resto) { return fs.existsSync(resto); });
    const src = new Database(dbFile, { readonly: true });
    try {
        await src.backup(tmpPath);
    } finally {
        src.close();
    }
    recogerRestosDeSoloLectura(dbFile, eventId, restos, existian);
    return await finalizeBackupFile(tmpPath, outName);
}

async function backupEventDatabases(timestamp) {
    const dir = path.join(dataRoot(), 'events');
    if (!fs.existsSync(dir)) return { count: 0, total: 0 };
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.db'));
    let count = 0;
    for (const f of files) {
        const eventId = f.slice(0, -3);
        try {
            await backupSqliteFile(path.join(dir, f), 'check_event_backup_' + timestamp + '_' + eventId + '.db', eventId);
            count++;
        } catch (err) {
            logger.error('[BACKUP] No se pudo respaldar la BD del evento ' + eventId + ': ' + err.message);
        }
    }
    logger.info('[BACKUP] BDs de evento respaldadas: ' + count + ' de ' + files.length);
    return { count, total: files.length };
}

async function backupUploads(timestamp) {
    const root = dataRoot();
    // v12.44.859 (auditoría 2026-12-28): photos-pending guarda las fotos del álbum PENDIENTES de
    // moderación (src/routes/album.routes.js PENDING_DIR). Sin esa carpeta en el respaldo, un
    // desastre perdía las fotos que aún nadie aprobó. El filtro ya ignora las que no existan.
    const names = ['uploads', 'photos', 'photos-pending'].filter(function(d) {
        const full = path.join(root, d);
        try { return fs.existsSync(full) && fs.readdirSync(full).length > 0; } catch (e) { return false; }
    });
    if (names.length === 0) return { ok: true, size: 0 };
    const { execFileSync } = require('child_process');
    const tmpPath = path.join(BACKUP_DIR, 'check_uploads_backup_' + timestamp + '.tar.gz.tmp');
    // rutas relativas al directorio de datos: al restaurar se descomprime con -C <DATA_PATH>
    execFileSync('tar', ['-czf', tmpPath, '-C', root].concat(names));
    const out = await finalizeBackupFile(tmpPath, 'check_uploads_backup_' + timestamp + '.tar.gz'); // v12.44.853: async
    return { ok: true, size: out.size, dirs: names };
}

function startBackupScheduler() {
    logger.info('[BACKUP] Scheduler iniciado: Backup cada 6 horas' +
        ((process.env.BACKUP_ENCRYPTION_KEY || process.env.ENCRYPTION_KEY) ? ' (cifrados)' : ' ⚠️ SIN cifrado: define BACKUP_ENCRYPTION_KEY'));
    setTimeout(() => createBackup(), 5000);
    setInterval(createBackup, 6 * 60 * 60 * 1000).unref(); // v12.44.852 (P11)
    // v12.44.862 (auditoría 2026-12-28, A10/Fase 5): al arrancar, manifiestos para los juegos
    // anteriores que no lo tengan y primera pasada de la retención por conteo/tamaño.
    backfillManifests().catch(function (e) { logger.error('[BACKUP] Backfill de manifiestos al arrancar falló: ' + e.message); });
    try { applyRetentionPolicy(); } catch (e) { logger.error('[BACKUP] Retención al arrancar falló: ' + e.message); }
}

module.exports = { createBackup, cleanupOldBackups, startBackupScheduler, listBackups, restoreBackupToBuffer, verifyBackupRestorable,
    // v12.44.862 (auditoría 2026-12-28, A10/Fase 5): retención, manifiestos y verificación periódica
    timestampDe, isManifestFile, retentionConfig, listarJuegos, applyRetentionPolicy, writeSetManifest, backfillManifests,
    verifyBackupRestorableAsync, verifyLatestSet, readVerifyStatus, startBackupVerification };
