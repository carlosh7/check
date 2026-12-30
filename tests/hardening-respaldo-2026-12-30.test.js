/**
 * Hardening de respaldos (v12.44.862 — auditoría 2026-12-28, A10/Fase 5).
 *
 * Fija el lado servidor de A10: retención por conteo y tamaño (además de la por antigüedad),
 * recogida de carpetas predeploy-v*, manifiesto sha256 por juego, verificación periódica de
 * restauración (verifyLatestSet + estado en check_verify_status.json), decryptBufferAsync y
 * la herramienta de recuperación scripts/backup/restore-backup.js. La visibilidad del estado
 * de verificación se prueba en /api/health/full con sesión de ADMIN (patrón C2c de
 * hardening-screens-2026-12-28).
 *
 * Suite autosuficiente: crea SIEMPRE su propia carpeta de datos temporal (mkdtempSync) y fija
 * process.env.DATA_PATH ANTES de requerir backup.js (con jest.resetModules para que la caché
 * de módulos de jest no traiga un backup.js cargado con otra carpeta). Nunca toca data/.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const qaDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'check-respaldo-a10-'));
const BACKUP_DIR = path.join(qaDataRoot, 'system', 'backups');

// Entorno que este archivo toca: se guarda aquí y se restaura en afterAll
const ENV_KEYS = [
    'DATA_PATH', 'ENCRYPTION_KEY', 'JWT_SECRET',
    'BACKUP_KEEP_DAYS', 'BACKUP_MAX_SETS', 'BACKUP_MAX_BYTES', 'BACKUP_MIN_SETS',
    'BACKUP_KEEP_PREDEPLOY', 'BACKUP_PREDEPLOY_KEEP_DAYS', 'BACKUP_VERIFY_HOURS', 'BACKUP_VERIFY_FIRST_MINUTES'
];
const envPrevio = {};
for (const k of ENV_KEYS) envPrevio[k] = process.env[k];

process.env.DATA_PATH = qaDataRoot;
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'respaldo-a10-test-0123456789abcdef';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'respaldo-a10-test-0123456789abcdef01234567';

// La caché de jest debe olvidar cualquier backup.js previo para que tome ESTA DATA_PATH
jest.resetModules();
const backup = require('../src/utils/backup');
const encryption = require('../src/security/encryption');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');

const eventId = '99999999-8888-4777-8666-555555555555';
const tag = Date.now();
const qaAdmin = { id: crypto.randomUUID(), username: 'qa-respaldo-admin-' + tag + '@test.local' };
let adminToken = null;

// ─── utilidades de andamiaje ───
function tsDeFecha(date) { return date.toISOString().replace(/[:.]/g, '-'); }

// Crea un juego falso con nombres reales: maestra + evento + subidas + manifiesto
function crearJuegoFalso(ts, bytesPorArchivo) {
    const nombres = [
        'check_app_backup_' + ts + '.db.enc',
        'check_event_backup_' + ts + '_' + eventId + '.db.enc',
        'check_uploads_backup_' + ts + '.tar.gz.enc',
        'check_manifest_' + ts + '.sha256'
    ];
    for (const n of nombres) fs.writeFileSync(path.join(BACKUP_DIR, n), Buffer.alloc(bytesPorArchivo, 7));
    return nombres;
}

function vaciarBackups() {
    for (const f of fs.readdirSync(BACKUP_DIR)) {
        const full = path.join(BACKUP_DIR, f);
        if (fs.statSync(full).isDirectory()) fs.rmSync(full, { recursive: true, force: true });
        else fs.unlinkSync(full);
    }
}

// Deja las 8 variables de retención/verificación sin definir (defectos del código)
function limpiarEnvRetencion() {
    for (const k of ENV_KEYS.slice(3)) delete process.env[k];
}

function crearCarpetaPredeploy(nombre, mtime) {
    const full = path.join(BACKUP_DIR, nombre);
    fs.mkdirSync(full, { recursive: true });
    fs.writeFileSync(path.join(full, 'master.db'), 'sqlite-falso');
    fs.utimesSync(full, mtime, mtime);
    return full;
}

function residuosDelVerificadorEnTmp() {
    return fs.readdirSync(os.tmpdir()).filter(function (f) { return f.startsWith('check-restore-verify-'); }).sort();
}

beforeAll(function () {
    // BD de evento y archivos subidos para que createBackup produzca un juego completo
    const Database = require('better-sqlite3');
    const evDir = path.join(qaDataRoot, 'events');
    const upDir = path.join(qaDataRoot, 'uploads', 'logos');
    fs.mkdirSync(evDir, { recursive: true });
    fs.mkdirSync(upDir, { recursive: true });
    const edb = new Database(path.join(evDir, eventId + '.db'));
    edb.exec('CREATE TABLE IF NOT EXISTS guests (id TEXT PRIMARY KEY, event_id TEXT, name TEXT, email TEXT)');
    edb.prepare('INSERT INTO guests (id, event_id, name, email) VALUES (?, ?, ?, ?)').run('g1', eventId, 'QA Invitado', 'qa@invitado.test');
    edb.close();
    fs.writeFileSync(path.join(upDir, 'logo-qa.png'), 'png-de-prueba');
});

afterEach(function () {
    // Ninguna variable de retención debe escaparse de su prueba
    limpiarEnvRetencion();
});

afterAll(function () {
    for (const k of ENV_KEYS) {
        if (envPrevio[k] === undefined) delete process.env[k]; else process.env[k] = envPrevio[k];
    }
    try { require('../src/utils/database-manager').closeAllConnections(); } catch (e) {}
    try { db.close(); } catch (e) {}
    try { fs.rmSync(qaDataRoot, { recursive: true, force: true }); } catch (e) {}
});

// ─── 1. decryptBufferAsync (A10) ───
describe('decryptBufferAsync — descifrado asíncrono de respaldos (A10)', () => {
    test('es simétrico con encryptBufferAsync (gzip + AES-256-GCM)', async () => {
        const original = Buffer.from('contenido del juego de respaldo: ñáéíóú 🔐 ' + tag);
        const enc = await encryption.encryptBufferAsync(original);
        expect(enc).not.toBeNull();
        expect(encryption.isBackupEncrypted(enc)).toBe(true);
        const dec = await encryption.decryptBufferAsync(enc);
        expect(dec.equals(original)).toBe(true);
    });

    test('devuelve null con clave incorrecta y con cabecera ausente', async () => {
        const enc = await encryption.encryptBufferAsync(Buffer.from('datos'));
        process.env.ENCRYPTION_KEY = 'otra-clave-equivocada-a10';
        const dec = await encryption.decryptBufferAsync(enc);
        process.env.ENCRYPTION_KEY = 'respaldo-a10-test-0123456789abcdef01234567';
        expect(dec).toBeNull();
        expect(await encryption.decryptBufferAsync(Buffer.from('sin-cabecera'))).toBeNull();
        expect(await encryption.decryptBufferAsync(null)).toBeNull();
    });
});

// ─── 2. retención por conteo y tamaño (A10) ───
describe('applyRetentionPolicy — retención por antigüedad, cantidad y tamaño (A10)', () => {
    beforeEach(function () {
        vaciarBackups();
        limpiarEnvRetencion();
    });

    test('timestampDe extrae el <ts> real de los nombres de respaldo', () => {
        expect(backup.timestampDe('check_app_backup_2026-12-30T10-20-30-123Z.db.enc')).toBe('2026-12-30T10-20-30-123Z');
        expect(backup.timestampDe('check_event_backup_2026-12-30T10-20-30-123Z_ev-1.db.enc')).toBe('2026-12-30T10-20-30-123Z');
        expect(backup.timestampDe('check_uploads_backup_2026-12-30T10-20-30-123Z.tar.gz.enc')).toBe('2026-12-30T10-20-30-123Z');
        expect(backup.timestampDe('predeploy-v12.44.100-x')).toBeNull();
        expect(backup.timestampDe('check_verify_status.json')).toBeNull();
        expect(backup.isManifestFile('check_manifest_2026-12-30T10-20-30-123Z.sha256')).toBe(true);
        expect(backup.isManifestFile('check_app_backup_2026-12-30T10-20-30-123Z.db.enc')).toBe(false);
    });

    test('listarJuegos agrupa por <ts> del más nuevo al más viejo y NO entra predeploy', () => {
        const viejo = tsDeFecha(new Date(Date.now() - 3 * 24 * 3600 * 1000));
        const nuevo = tsDeFecha(new Date(Date.now() - 1 * 24 * 3600 * 1000));
        crearJuegoFalso(viejo, 100);
        crearJuegoFalso(nuevo, 100);
        crearCarpetaPredeploy('predeploy-v12.44.100-x', new Date(Date.now() - 3600 * 1000));
        const juegos = backup.listarJuegos(BACKUP_DIR);
        expect(juegos.length).toBe(2);
        expect(juegos[0].ts).toBe(nuevo);
        expect(juegos[1].ts).toBe(viejo);
        expect(juegos[0].files.length).toBe(4); // 3 respaldos + manifiesto, por nombre
        expect(juegos[0].files).toEqual(juegos[0].files.slice().sort());
        expect(juegos[0].bytes).toBe(4 * 100);
    });

    test('por antigüedad: borra el juego viejo ENTERO (con manifiesto) y respeta el nuevo', () => {
        const viejo = tsDeFecha(new Date(Date.now() - 8 * 24 * 3600 * 1000));
        const nuevo = tsDeFecha(new Date(Date.now() - 1 * 24 * 3600 * 1000));
        const archivosViejos = crearJuegoFalso(viejo, 500);
        crearJuegoFalso(nuevo, 500);
        const res = backup.applyRetentionPolicy();
        expect(res.deletedSets).toBe(1);
        expect(res.sets).toBe(1);
        for (const f of archivosViejos) expect(fs.existsSync(path.join(BACKUP_DIR, f))).toBe(false);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_app_backup_' + nuevo + '.db.enc'))).toBe(true);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_manifest_' + nuevo + '.sha256'))).toBe(true);
        expect(res.overLimit).toBe(false);
    });

    test('NUNCA borra el juego más nuevo aunque todo lo demás deba morir por antigüedad', () => {
        const masViejo = tsDeFecha(new Date(Date.now() - 9 * 24 * 3600 * 1000));
        const nuevoPeroViejo = tsDeFecha(new Date(Date.now() - 8 * 24 * 3600 * 1000)); // también supera 7 días
        crearJuegoFalso(masViejo, 500);
        crearJuegoFalso(nuevoPeroViejo, 500);
        const res = backup.applyRetentionPolicy();
        expect(res.deletedSets).toBe(1); // solo el más viejo; el más nuevo se salva aunque esté viejo
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_app_backup_' + nuevoPeroViejo + '.db.enc'))).toBe(true);
    });

    test('por cantidad (BACKUP_MAX_SETS): borra el más viejo hasta entrar en el tope', () => {
        // Los <ts> se calculan UNA VEZ: recomputarlos con Date.now() daría otro milisegundo
        const ts1 = tsDeFecha(new Date(Date.now() - 3600 * 1000));
        const ts2 = tsDeFecha(new Date(Date.now() - 2 * 3600 * 1000));
        const ts3 = tsDeFecha(new Date(Date.now() - 3 * 3600 * 1000));
        crearJuegoFalso(ts3, 200);
        crearJuegoFalso(ts2, 200);
        crearJuegoFalso(ts1, 200);
        process.env.BACKUP_MAX_SETS = '2';
        const res = backup.applyRetentionPolicy();
        expect(res.deletedSets).toBe(1);
        expect(res.sets).toBe(2);
        // sobreviven los DOS más nuevos
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_manifest_' + ts1 + '.sha256'))).toBe(true);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_manifest_' + ts2 + '.sha256'))).toBe(true);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_manifest_' + ts3 + '.sha256'))).toBe(false);
    });

    test('por tamaño: minSets=3 impide bajar de 3 juegos y marca overLimit', () => {
        const ts1 = tsDeFecha(new Date(Date.now() - 3600 * 1000));
        const ts2 = tsDeFecha(new Date(Date.now() - 2 * 3600 * 1000));
        const ts3 = tsDeFecha(new Date(Date.now() - 3 * 3600 * 1000));
        const ts4 = tsDeFecha(new Date(Date.now() - 4 * 3600 * 1000));
        crearJuegoFalso(ts4, 2000);
        crearJuegoFalso(ts3, 2000);
        crearJuegoFalso(ts2, 2000);
        crearJuegoFalso(ts1, 2000); // 4 juegos × 8000 B = 32000 B
        process.env.BACKUP_MAX_BYTES = '5000';
        const res = backup.applyRetentionPolicy();
        expect(res.deletedSets).toBe(1); // 32000 → 24000 B; con 3 juegos (= minSets) se detiene
        expect(res.sets).toBe(3);
        expect(res.bytes).toBe(24000);
        expect(res.overLimit).toBe(true); // aún por encima del tope: queda avisado
        // sobrevive el más nuevo
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_app_backup_' + ts1 + '.db.enc'))).toBe(true);
    });

    test('por tamaño con BACKUP_MIN_SETS=1 puede seguir recortando hasta entrar en el tope', () => {
        const ts1 = tsDeFecha(new Date(Date.now() - 3600 * 1000));
        const ts2 = tsDeFecha(new Date(Date.now() - 2 * 3600 * 1000));
        const ts3 = tsDeFecha(new Date(Date.now() - 3 * 3600 * 1000));
        crearJuegoFalso(ts3, 2000);
        crearJuegoFalso(ts2, 2000);
        crearJuegoFalso(ts1, 2000); // 3 × 8000 B = 24000 B
        process.env.BACKUP_MAX_BYTES = '10000';
        process.env.BACKUP_MIN_SETS = '1';
        const res = backup.applyRetentionPolicy();
        expect(res.deletedSets).toBe(2); // 24000 → 16000 → 8000 B (≤ 10000): fuera los DOS más viejos
        expect(res.sets).toBe(1);        // queda el más nuevo (el piso minSets=1 lo permite)
        expect(res.bytes).toBe(8000);
        expect(res.overLimit).toBe(false);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_app_backup_' + ts1 + '.db.enc'))).toBe(true);
    });

    test('los topes en 0 desactivan cada límite (nada se borra)', () => {
        const viejo = tsDeFecha(new Date(Date.now() - 90 * 24 * 3600 * 1000));
        crearJuegoFalso(viejo, 2000);
        crearJuegoFalso(tsDeFecha(new Date(Date.now() - 3600 * 1000)), 2000);
        process.env.BACKUP_KEEP_DAYS = '0';
        process.env.BACKUP_MAX_SETS = '0';
        process.env.BACKUP_MAX_BYTES = '0';
        const res = backup.applyRetentionPolicy();
        expect(res.deletedSets).toBe(0);
        expect(res.deletedPredeploy).toBe(0);
        expect(res.sets).toBe(2);
        expect(res.overLimit).toBe(false);
    });

    test('un valor no numérico cae al defecto (7 días), pero "0" explícito sí desactiva', () => {
        const viejo = tsDeFecha(new Date(Date.now() - 8 * 24 * 3600 * 1000));
        const nuevo = tsDeFecha(new Date(Date.now() - 3600 * 1000)); // acompañante: el más nuevo nunca muere
        crearJuegoFalso(viejo, 100);
        crearJuegoFalso(nuevo, 100);
        process.env.BACKUP_KEEP_DAYS = 'veinte'; // no numérico → defecto 7 → el juego de 8 días muere
        let res = backup.applyRetentionPolicy();
        expect(res.deletedSets).toBe(1);
        crearJuegoFalso(viejo, 100);
        process.env.BACKUP_KEEP_DAYS = '0'; // cero válido → sin límite → vive
        res = backup.applyRetentionPolicy();
        expect(res.deletedSets).toBe(0);
    });
});

// ─── 3. carpetas predeploy-v* (A10) ───
describe('applyRetentionPolicy — recogida de carpetas predeploy-v* (A10)', () => {
    beforeEach(function () {
        vaciarBackups();
        limpiarEnvRetencion();
    });

    test('con 12 carpetas quedan 10 y la más nueva; listarJuegos no las cuenta como juegos', () => {
        for (let i = 1; i <= 12; i++) {
            crearCarpetaPredeploy('predeploy-v12.44.100-' + i, new Date(Date.now() - i * 3600 * 1000));
        }
        expect(backup.listarJuegos(BACKUP_DIR).length).toBe(0); // las carpetas NO son juegos
        const res = backup.applyRetentionPolicy();
        expect(res.deletedPredeploy).toBe(2);
        const restantes = fs.readdirSync(BACKUP_DIR).filter(function (n) { return n.startsWith('predeploy-v'); });
        expect(restantes.length).toBe(10);
        expect(restantes).toContain('predeploy-v12.44.100-1'); // la más nueva (mtime mayor) sobrevive
        expect(restantes).not.toContain('predeploy-v12.44.100-12'); // la más vieja muere
    });

    test('por antigüedad (BACKUP_PREDEPLOY_KEEP_DAYS): fuera las que superan 30 días, se salva la más nueva', () => {
        crearCarpetaPredeploy('predeploy-v12.44.100-a', new Date(Date.now() - 40 * 24 * 3600 * 1000));
        crearCarpetaPredeploy('predeploy-v12.44.100-b', new Date(Date.now() - 35 * 24 * 3600 * 1000));
        crearCarpetaPredeploy('predeploy-v12.44.100-c', new Date(Date.now() - 1 * 24 * 3600 * 1000));
        const res = backup.applyRetentionPolicy();
        expect(res.deletedPredeploy).toBe(2);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'predeploy-v12.44.100-c'))).toBe(true);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'predeploy-v12.44.100-a'))).toBe(false);
    });

    test('NUNCA borra la predeploy más nueva aunque supere la antigüedad', () => {
        crearCarpetaPredeploy('predeploy-v12.44.100-unica', new Date(Date.now() - 100 * 24 * 3600 * 1000));
        const res = backup.applyRetentionPolicy();
        expect(res.deletedPredeploy).toBe(0);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'predeploy-v12.44.100-unica'))).toBe(true);
    });

    test('testigo del comportamiento anterior: cleanupOldBackups() NO toca predeploy-*', () => {
        const carpeta = crearCarpetaPredeploy('predeploy-v12.44.100-antigua', new Date(Date.now() - 100 * 24 * 3600 * 1000));
        const viejo = path.join(BACKUP_DIR, 'check_app_backup_2000-01-01T00-00-00-000Z.db.enc');
        const fecha = new Date(Date.now() - 10 * 24 * 3600 * 1000);
        fs.writeFileSync(viejo, 'x');
        fs.utimesSync(viejo, fecha, fecha);
        backup.cleanupOldBackups(); // la limpieza VIEJA: solo archivos por mtime
        expect(fs.existsSync(viejo)).toBe(false);     // el respaldo viejo sí se va…
        expect(fs.existsSync(carpeta)).toBe(true);    // …y la carpeta predeploy queda intacta
    });
});

// ─── 4. manifiesto de integridad (A10) ───
describe('manifiesto sha256 del juego (A10)', () => {
    beforeEach(function () { vaciarBackups(); });

    test('createBackup deja check_manifest_<ts>.sha256 con los archivos del juego y hashes REALES', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        const juegos = backup.listarJuegos(BACKUP_DIR);
        expect(juegos.length).toBe(1);
        const juego = juegos[0];
        const manifestPath = path.join(BACKUP_DIR, 'check_manifest_' + juego.ts + '.sha256');
        expect(fs.existsSync(manifestPath)).toBe(true);
        const respaldos = juego.files.filter(function (f) { return backup.isManifestFile(f) === false; });
        expect(respaldos.length).toBe(3); // maestra + evento + subidas
        const contenido = fs.readFileSync(manifestPath, 'utf8');
        const lineas = contenido.split('\n');
        expect(lineas[lineas.length - 1]).toBe(''); // salto de línea final
        const entradas = lineas.slice(0, -1);
        expect(entradas.length).toBe(3);
        // ordenadas por NOMBRE (no por la línea entera, que empieza por el hash)
        const nombresEnManifest = entradas.map(function (l) { return l.split('  ')[1]; });
        expect(nombresEnManifest).toEqual(nombresEnManifest.slice().sort());
        // Formato exacto de sha256sum y hash REAL de cada archivo
        for (const linea of entradas) {
            expect(linea).toMatch(/^[0-9a-f]{64} {2}.+$/); // DOS espacios (formato sha256sum)
            const partes = linea.split('  ');
            const recalculado = crypto.createHash('sha256').update(fs.readFileSync(path.join(BACKUP_DIR, partes[1]))).digest('hex');
            expect(partes[1]).toMatch(/^check_(app|event|uploads)_backup_/);
            expect(recalculado).toBe(partes[0]);
        }
        // Los nombres listados son EXACTAMENTE los respaldos del juego
        expect(entradas.map(function (l) { return l.split('  ')[1]; }).sort()).toEqual(respaldos.slice().sort());
    });

    test('backfillManifests crea los que faltan y es idempotente', async () => {
        await backup.createBackup();
        const juego = backup.listarJuegos(BACKUP_DIR)[0];
        const manifestPath = path.join(BACKUP_DIR, 'check_manifest_' + juego.ts + '.sha256');
        const contenidoOriginal = fs.readFileSync(manifestPath, 'utf8');
        fs.unlinkSync(manifestPath);
        const creados = await backup.backfillManifests();
        expect(creados).toBe(1);
        expect(fs.existsSync(manifestPath)).toBe(true);
        expect(fs.readFileSync(manifestPath, 'utf8')).toBe(contenidoOriginal); // mismos archivos → mismo manifiesto
        const segunda = await backup.backfillManifests();
        expect(segunda).toBe(0); // idempotente
    });

    test('manifiesto y estado de verificación los puede leer cualquier usuario (el de sólo lectura de la copia externa)', async () => {
        await backup.createBackup();
        const juego = backup.listarJuegos(BACKUP_DIR)[0];
        await backup.verifyLatestSet();
        for (const f of ['check_manifest_' + juego.ts + '.sha256', 'check_verify_status.json']) {
            const modo = fs.statSync(path.join(BACKUP_DIR, f)).mode & 0o777;
            expect(modo & 0o004).toBe(0o004); // «otros» leen: sin esto el arrastre externo no pasa de la primera
            expect(modo & 0o022).toBe(0);     // y nadie fuera del dueño escribe
        }
    });

    test('createBackup ya no ejecuta la limpieza vieja: con BACKUP_KEEP_DAYS=0 sobrevive un juego de hace 10 días', async () => {
        // La limpieza vieja (7 días fijos por fecha de modificación del archivo) corría junto a la política
        // nueva y dejaba sin efecto BACKUP_KEEP_DAYS por encima de 7 (o en 0). Ahora sólo manda la política.
        const viejo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
        const tsViejo = tsDeFecha(viejo);
        crearJuegoFalso(tsViejo, 16);
        for (const f of fs.readdirSync(BACKUP_DIR)) fs.utimesSync(path.join(BACKUP_DIR, f), viejo, viejo);
        process.env.BACKUP_KEEP_DAYS = '0';
        await backup.createBackup();
        // Se comprueban los ARCHIVOS de datos del juego viejo: la limpieza vieja borraba éstos y dejaba
        // huérfano el manifiesto (que ella no reconocía), así que mirar sólo el nombre del juego no bastaba.
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_app_backup_' + tsViejo + '.db.enc'))).toBe(true);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_event_backup_' + tsViejo + '_' + eventId + '.db.enc'))).toBe(true);
        expect(fs.existsSync(path.join(BACKUP_DIR, 'check_uploads_backup_' + tsViejo + '.tar.gz.enc'))).toBe(true);
    });
});

// ─── 5. verificación periódica (A10) ───
describe('verifyLatestSet + estado de verificación (A10)', () => {
    beforeEach(function () { vaciarBackups(); limpiarEnvRetencion(); });

    test('readVerifyStatus devuelve null cuando no hay estado guardado', () => {
        expect(backup.readVerifyStatus()).toBeNull();
    });

    test('sin juegos → ok:false con error "Sin respaldos" y estado en disco', async () => {
        const res = await backup.verifyLatestSet();
        expect(res.ok).toBe(false);
        expect(res.error).toBe('Sin respaldos');
        expect(res.set).toBeNull();
        const enDisco = backup.readVerifyStatus();
        expect(enDisco).not.toBeNull();
        expect(enDisco.error).toBe('Sin respaldos');
    });

    test('sobre un juego real de createBackup → ok:true y JSON en disco con las claves exactas', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        const res = await backup.verifyLatestSet();
        expect(res.ok).toBe(true);
        expect(res.error).toBeNull();
        expect(res.files.length).toBe(3); // maestra + evento + subidas, todas restorables
        for (const f of res.files) expect(f.ok).toBe(true);
        expect(Object.keys(res).sort()).toEqual(['duration_ms', 'error', 'files', 'ok', 'ran_at', 'set', 'version']);
        expect(res.version).toBe(1);
        expect(typeof res.duration_ms).toBe('number');
        const juego = backup.listarJuegos(BACKUP_DIR)[0];
        expect(res.set).toBe(juego.ts);
        // El JSON en disco tiene las mismas claves; el permiso es 0o644 (legible por el usuario de sólo
        // lectura de la copia externa; no contiene secretos)
        const statusPath = path.join(BACKUP_DIR, 'check_verify_status.json');
        expect(fs.existsSync(statusPath)).toBe(true);
        expect(fs.statSync(statusPath).mode & 0o777).toBe(0o644);
        const enDisco = backup.readVerifyStatus();
        expect(Object.keys(enDisco).sort()).toEqual(['duration_ms', 'error', 'files', 'ok', 'ran_at', 'set', 'version']);
        expect(enDisco.ok).toBe(true);
    });

    test('un archivo corrupto (byte cambiado) → ok:false con el error del archivo', async () => {
        await backup.createBackup();
        const juego = backup.listarJuegos(BACKUP_DIR)[0];
        const victima = juego.files.find(function (f) { return f.startsWith('check_app_backup_'); });
        const victimaPath = path.join(BACKUP_DIR, victima);
        const buf = fs.readFileSync(victimaPath);
        buf[buf.length - 5] ^= 0xff; // corromper cerca del final (auth tag no coincidirá)
        fs.writeFileSync(victimaPath, buf);
        const res = await backup.verifyLatestSet();
        expect(res.ok).toBe(false);
        expect(res.error).toBeTruthy();
        const fallido = res.files.find(function (f) { return f.file === victima; });
        expect(fallido.ok).toBe(false);
        expect(fallido.error).toBeTruthy();
    });

    test('verificar el juego no deja restos -wal/-shm en la carpeta temporal del sistema', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        const antes = residuosDelVerificadorEnTmp();
        const res = await backup.verifyLatestSet();
        expect(res.ok).toBe(true);           // la verificación abrió las bases de verdad…
        expect(residuosDelVerificadorEnTmp()).toEqual(antes); // …y no dejó ni copias ni acompañantes
    });
});

// ─── 6. visibilidad en /api/health/full con sesión ADMIN (A10, patrón C2c) ───
describe('visibilidad de la verificación en /api/health/full (A10)', () => {
    const request = require('supertest');
    const express = require('express');
    const bcrypt = require('bcryptjs');
    const versionRoutes = require('../src/routes/version.routes');
    const app = express();
    app.use(express.json());
    app.use('/api', versionRoutes);

    beforeAll(function () {
        db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA Respaldo Admin', 'APPROVED', ?)")
            .run(qaAdmin.id, qaAdmin.username, bcrypt.hashSync('QaRespaldo-' + tag + '!x', 10), new Date().toISOString());
        adminToken = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
    });

    afterAll(function () {
        try { db.prepare('DELETE FROM users WHERE id = ?').run(qaAdmin.id); } catch (e) {}
    });

    test('con sesión ADMIN incluye backup_verification con el estado de la última verificación', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        const ver = await backup.verifyLatestSet();
        expect(ver.ok).toBe(true);
        const res = await request(app).get('/api/health/full').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200);
        expect(res.body.encryption).toBeTruthy();
        expect(res.body.encryption.backup_verification).not.toBeNull();
        expect(res.body.encryption.backup_verification.ok).toBe(true);
        expect(res.body.encryption.backup_verification.set).toBe(ver.set);
        expect(res.body.encryption.last_backup.total).toBe(backup.listBackups().length);
        expect(res.body.encryption.status).toBe('ok');
    });

    test('una verificación fallida pone encryption.status = "warning" sin tumbar la salud global', async () => {
        fs.writeFileSync(path.join(BACKUP_DIR, 'check_verify_status.json'), JSON.stringify({
            version: 1, ran_at: new Date().toISOString(), set: null, ok: false, files: [], error: 'prueba de fallo', duration_ms: 0
        }), { mode: 0o600 });
        const res = await request(app).get('/api/health/full').set('Authorization', 'Bearer ' + adminToken);
        expect(res.status).toBe(200); // allHealthy intacto: el fallo de verificación no degrada la salud global
        expect(res.body.encryption.status).toBe('warning');
        expect(res.body.encryption.backup_verification.ok).toBe(false);
    });
});

// ─── 7. herramienta de recuperación scripts/backup/restore-backup.js (A10) ───
describe('restore-backup.js — recuperación de un solo respaldo (A10)', () => {
    const { execFileSync } = require('child_process');
    const SCRIPT = path.join(__dirname, '..', 'scripts', 'backup', 'restore-backup.js');

    test('el script NO requiere src/utils/backup.js (no debe crear carpetas dentro de data/)', () => {
        const texto = fs.readFileSync(SCRIPT, 'utf8');
        // Ninguna llamada require() apunta al módulo de respaldos (los comentarios no cuentan)
        expect(texto).not.toMatch(/require\([^)]*utils\/backup/);
        expect(texto).toMatch(/#!\/usr\/bin\/env node/);
    });

    test('descifra un .enc de createBackup a un SQLite válido con modo 0o600', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        const salida = path.join(qaDataRoot, 'restaurado-master.db');
        const salidaAntes = fs.existsSync(salida);
        expect(salidaAntes).toBe(false);
        // jest entrega al test una COPIA de process.env: sin `env` explícito, el hijo no hereda
        // la clave de pruebas y cargaría el .env del repo (otra clave). Se pasa la del proceso.
        const stdout = execFileSync(process.execPath, [SCRIPT, created.path, salida], { encoding: 'utf8', env: process.env });
        expect(stdout).toContain('Restaurado');
        expect(fs.existsSync(salida)).toBe(true);
        expect(fs.statSync(salida).mode & 0o777).toBe(0o600);
        const Database = require('better-sqlite3');
        const rdb = new Database(salida, { readonly: true });
        expect(rdb.pragma('integrity_check', { simple: true })).toBe('ok');
        expect(typeof rdb.prepare('SELECT COUNT(*) AS c FROM users').get().c).toBe('number');
        rdb.close();
    });

    test('rehúsa sobrescribir un archivo existente (exit 1) y no lo toca', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        const salida = path.join(qaDataRoot, 'restaurado-no-sobrescribe.db');
        fs.writeFileSync(salida, 'contenido-previo-importante');
        let status = 0;
        try { execFileSync(process.execPath, [SCRIPT, created.path, salida], { encoding: 'utf8', env: process.env }); }
        catch (e) { status = e.status; }
        expect(status).toBe(1);
        expect(fs.readFileSync(salida, 'utf8')).toBe('contenido-previo-importante'); // intacto
    });

    test('un respaldo legado sin cifrar se copia tal cual avisando', () => {
        const plano = path.join(BACKUP_DIR, 'check_app_backup_2001-01-01T00-00-00-000Z.db');
        fs.writeFileSync(plano, 'contenido-legado-sin-cifrar');
        const salida = path.join(qaDataRoot, 'restaurado-legado.bin');
        const stdout = execFileSync(process.execPath, [SCRIPT, plano, salida], { encoding: 'utf8', env: process.env });
        expect(stdout).toContain('NO está cifrado');
        expect(fs.readFileSync(salida, 'utf8')).toBe('contenido-legado-sin-cifrar');
    });

    test('uso incorrecto (sin argumentos) → exit 2', () => {
        let status = 0;
        try { execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8' }); }
        catch (e) { status = e.status; }
        expect(status).toBe(2);
    });
});
