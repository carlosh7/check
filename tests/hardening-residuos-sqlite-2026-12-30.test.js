/**
 * Residuos de SQLite al abrir una base en solo lectura (v12.44.859 — auditoría 2026-12-28, Fase 4).
 *
 * Al abrir una base en modo WAL, SQLite crea a su lado dos archivos de trabajo: <nombre>-wal
 * (borrador de escritura) y <nombre>-shm (índice compartido), y los recoge al cerrar la última
 * conexión… salvo que esa conexión sea de solo lectura: entonces no puede hacer el cierre limpio
 * y los deja. El sistema de respaldos abría en solo lectura y los archivos quedaban huérfanos:
 *
 *   - en la carpeta temporal del sistema, dos por cada respaldo que revisa el verificador
 *     (verifyBackupRestorable): la copia privada se borraba, sus dos acompañantes no;
 *   - junto a cada base de evento respaldada (backupSqliteFile), dos archivos que nadie recogía
 *     hasta que la aplicación abría y cerraba esa base.
 *
 * El arreglo nunca le quita los archivos de trabajo a una base que la aplicación tiene abierta:
 * hacerlo a una conexión viva podría perder lo escrito desde el último volcado.
 *
 * Esta prueba crea SIEMPRE su propia carpeta de datos temporal y restaura el entorno al terminar.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const qaDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'check-residuos-'));
const prevDataPath = process.env.DATA_PATH;
process.env.DATA_PATH = qaDataRoot;
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'residuos-test-0123456789abcdef';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'residuos-test-0123456789abcdef01234567';

const { v4: uuidv4 } = require('uuid');
const backup = require('../src/utils/backup');
const dm = require('../src/utils/database-manager');

function restos(eventId) {
    return ['-wal', '-shm'].map(function (sufijo) { return fs.existsSync(dm.getEventDbPath(eventId) + sufijo); });
}
function residuosDelVerificadorEnTmp() {
    return fs.readdirSync(os.tmpdir()).filter(function (f) { return f.startsWith('check-restore-verify-'); }).sort();
}

afterAll(function () {
    try { dm.closeAllConnections(); } catch (e) {}
    try { fs.rmSync(qaDataRoot, { recursive: true, force: true }); } catch (e) {}
    if (prevDataPath === undefined) delete process.env.DATA_PATH; else process.env.DATA_PATH = prevDataPath;
});

describe('El verificador de respaldos recoge los archivos de trabajo de su copia privada', () => {
    test('verificar un respaldo no deja nada suelto en la carpeta temporal', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        const respaldoMaestro = backup.listBackups().map(function (b) { return b.path; })
            .find(function (p) { return path.basename(p).startsWith('check_app_backup_'); });
        expect(respaldoMaestro).toBeTruthy();

        const antes = residuosDelVerificadorEnTmp();
        const res = backup.verifyBackupRestorable(respaldoMaestro);
        expect(res.ok).toBe(true);           // la copia se abrió y se revisó de verdad…
        expect(residuosDelVerificadorEnTmp()).toEqual(antes); // …y no dejó ni su copia ni sus acompañantes
    });
});

describe('El respaldo de bases de evento no deja archivos de trabajo junto a bases cerradas', () => {
    const cerrada = uuidv4(); // nadie la tiene abierta
    const abierta = uuidv4(); // la aplicación la tiene abierta (conexión en caché)

    beforeAll(function () {
        expect(dm.createEventDatabase(cerrada)).toBeTruthy();
        expect(dm.createEventDatabase(abierta)).toBeTruthy();
        dm.closeAllConnections();                 // cierre limpio: SQLite recoge los archivos de trabajo
        expect(restos(cerrada)).toEqual([false, false]);
        expect(dm.getEventConnection(abierta)).toBeTruthy(); // ésta vuelve a quedar abierta
        expect(restos(abierta)).toEqual([true, true]);
    });

    test('1. una base cerrada sigue sin archivos de trabajo después del respaldo', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        expect(created.events.count).toBeGreaterThanOrEqual(2); // las dos se respaldaron…
        expect(created.events.total).toBeGreaterThanOrEqual(2);
        expect(restos(cerrada)).toEqual([false, false]);       // …y la cerrada no recibió ninguno
    });

    test('2. una base que la aplicación tiene abierta conserva sus archivos y sigue usable', async () => {
        const created = await backup.createBackup();
        expect(created.success).toBe(true);
        expect(restos(abierta)).toEqual([true, true]); // no se los quitó a la conexión viva
        const conexion = dm.getEventConnection(abierta);
        conexion.prepare("INSERT INTO guests (id, event_id, name, created_at) VALUES (?, ?, 'Invitado de prueba', ?)")
            .run(uuidv4(), abierta, new Date().toISOString());
        expect(conexion.prepare('SELECT COUNT(*) AS n FROM guests').get().n).toBe(1);
    });

    test('3. el respaldo de la base abierta se verifica bien (copia íntegra de una base en uso)', async () => {
        const respaldoEvento = backup.listBackups().map(function (b) { return b.path; })
            .find(function (p) { return path.basename(p).includes(abierta); });
        expect(respaldoEvento).toBeTruthy();
        const res = backup.verifyBackupRestorable(respaldoEvento);
        expect(res.ok).toBe(true);
        expect(res.integrity).toBe('ok');
        expect(typeof res.tables.guests).toBe('number');
    });
});
