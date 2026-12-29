/**
 * Tests v12.44.858 — hallazgo M4 (auditoría 2026-12-28): auto-puerto dentro del contenedor.
 *
 * El problema: el puerto se decidía DOS veces de forma automática (docker-entrypoint.sh y
 * server.js), así que dentro del contenedor la app podía "moverse" sola a un puerto que
 * Docker NO publica (127.0.0.1:13000->3000): la app quedaba caída sin ningún error claro
 * y además el .env quedaba reescrito con el puerto cambiado.
 *
 * Contrato nuevo que este archivo fija:
 *   1. En contenedor (o AUTO_PORT=0|false) el puerto es INAMOVIBLE: si está ocupado,
 *      findAvailablePort rechaza con un error claro; NUNCA devuelve otro puerto.
 *   2. Fuera de contenedor (o AUTO_PORT=1|true) se conserva la búsqueda del siguiente
 *      puerto libre (comodidad del desarrollo local).
 *   3. El .env del proyecto no se reescribe con otro puerto en contenedor, jamás
 *      (ni siquiera con la anulación explícita AUTO_PORT=1).
 *
 * Patrón de BD temporal: mismo enfoque de tests/setup.test.js (worker propio de Jest,
 * DATA_PATH antes de require('../server')). El servidor NO arranca al importar:
 * el arranque real quedó protegido con require.main === module (M4).
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'check-port-test-'));
process.env.DATA_PATH = TMP_DATA;
process.env.JWT_SECRET = process.env.JWT_SECRET || 'jwt-test-secret-port-000000000';

// Estado neutro para decidir la política: sin anulación explícita ni marcador de contenedor.
// (dotenv NO pisa variables ya definidas; si el .env local trajera AUTO_PORT, esto la limpia.)
delete process.env.AUTO_PORT;
delete process.env.DOCKER_CONTAINER;

const serverModule = require('../server');
const { isRunningInContainer, autoPortEnabled, findAvailablePort, isPortFree, findAvailablePortLegacy }
    = serverModule.__portPolicy;

// El .env del repo se lee antes y después de cada prueba que podría tocarlo:
// si un byte cambia, la política está reescribiendo lo que no debe.
const REPO_ENV = path.join(__dirname, '..', '.env');
function snapshotRepoEnv() {
    try { return fs.readFileSync(REPO_ENV, 'utf8'); } catch (_) { return null; }
}

// Ocupa un puerto REAL de la máquina con un listener (como haría otro proceso) y devuelve
// también una forma de liberarlo. Puerto efímero del SO: garantizado libre al agarrarlo.
function grabBusyPort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '0.0.0.0', () => { resolve({ port: srv.address().port, srv }); });
    });
}
function release(srv) {
    return new Promise((resolve) => { srv.close(() => { resolve(); }); });
}

afterAll(async () => {
    // Cerrar lo que el require de server.js dejó abierto (worker propio de Jest),
    // espejo del gracefulShutdown de server.js:
    //   - worker de sincronización de Google (se re-programa solo),
    //   - conexión Redis (en este equipo hay un 6379 real en localhost y el wrapper
    //     conecta por defecto; su socket sostiene el proceso),
    //   - la reperiódica de la caché en memoria y la BD temporal.
    // La espera inicial no es capricho: la conexión Redis puede seguir "en vuelo"
    // cuando terminan los tests (isRedisAvailable() aún falso con el socket ya abierto);
    // sin ella el cierre no la ve y Jest se queda colgado.
    await new Promise((r) => { setTimeout(r, 1500); });
    try { require('../src/routes/google.routes').stopSyncWorker(); } catch (_) { /* noop */ }
    try {
        const redis = require('../src/utils/redis-cache');
        if (redis.isRedisAvailable()) {
            redis.close();
            // close() hace el QUIT por dentro (asíncrono): darle un tick para que el
            // socket muera antes de que Jest decida si ya puede salir.
            await new Promise((r) => { setTimeout(r, 800); });
        }
    } catch (_) { /* noop */ }
    try { if (global.cache && typeof global.cache.close === 'function') global.cache.close(); } catch (_) { /* noop */ }
    try { const { db } = require('../database'); db.close(); } catch (_) { /* noop */ }
    try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch (_) { /* noop */ }
});

describe('M4: detección de "estoy en un contenedor"', () => {
    const SAVED = {
        DOCKER_CONTAINER: process.env.DOCKER_CONTAINER,
        AUTO_PORT: process.env.AUTO_PORT
    };
    afterEach(() => {
        for (const [k, v] of Object.entries(SAVED)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    });

    test('DOCKER_CONTAINER=1 marca contenedor (simulación sin root)', () => {
        process.env.DOCKER_CONTAINER = '1';
        expect(isRunningInContainer()).toBe(true);
    });

    test('DOCKER_CONTAINER=true también marca contenedor', () => {
        process.env.DOCKER_CONTAINER = 'true';
        expect(isRunningInContainer()).toBe(true);
    });

    test('sin marcadores ni /.dockerenv → NO es contenedor (portátil del dueño)', () => {
        // En esta máquina de desarrollo no existe el marcador de Docker; si algún día
        // el repo se usa DENTRO de un contenedor, esta aserción cambiaría de signo.
        expect(fs.existsSync('/.dockerenv')).toBe(false);
        delete process.env.DOCKER_CONTAINER;
        expect(isRunningInContainer()).toBe(false);
    });
});

describe('M4: valor por defecto de la política (AUTO_PORT)', () => {
    const SAVED = {
        DOCKER_CONTAINER: process.env.DOCKER_CONTAINER,
        AUTO_PORT: process.env.AUTO_PORT
    };
    afterEach(() => {
        for (const [k, v] of Object.entries(SAVED)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    });

    test('por defecto FUERA del contenedor: auto-puerto ACTIVADO (comodidad en dev)', () => {
        delete process.env.DOCKER_CONTAINER;
        delete process.env.AUTO_PORT;
        expect(isRunningInContainer()).toBe(false);
        expect(autoPortEnabled()).toBe(true);
    });

    test('por defecto EN CONTENEDOR: auto-puerto DESACTIVADO (puerto publicado fijo)', () => {
        process.env.DOCKER_CONTAINER = '1';
        delete process.env.AUTO_PORT;
        expect(autoPortEnabled()).toBe(false);
    });

    test('AUTO_PORT=1 fuerza búsqueda incluso en contenedor (anulación explícita)', () => {
        process.env.DOCKER_CONTAINER = '1';
        process.env.AUTO_PORT = '1';
        expect(autoPortEnabled()).toBe(true);
    });

    test('AUTO_PORT=0 fuerza puerto fijo incluso fuera del contenedor', () => {
        delete process.env.DOCKER_CONTAINER;
        process.env.AUTO_PORT = '0';
        expect(autoPortEnabled()).toBe(false);
    });

    test('AUTO_PORT=false también fuerza puerto fijo', () => {
        process.env.AUTO_PORT = 'false';
        expect(autoPortEnabled()).toBe(false);
    });
});

describe('M4: puerto fijo en contenedor — ocupado → error claro, NUNCA cambia de puerto', () => {
    const SAVED = {
        DOCKER_CONTAINER: process.env.DOCKER_CONTAINER,
        AUTO_PORT: process.env.AUTO_PORT,
        NODE_ENV: process.env.NODE_ENV
    };
    afterEach(() => {
        for (const [k, v] of Object.entries(SAVED)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    });

    test('AUTO_PORT=0 + puerto ocupado → rechaza mencionando el puerto', async () => {
        process.env.AUTO_PORT = '0';
        const { port, srv } = await grabBusyPort();
        try {
            // El error debe ser CLARO: nombre del puerto y motivo legible.
            await expect(findAvailablePort(port)).rejects.toThrow(new RegExp(`Puerto ${port} ocupado`));
        } finally {
            await release(srv);
        }
    });

    test('DOCKER_CONTAINER=1 (sin AUTO_PORT) + ocupado → rechaza: el puerto publicado es fijo', async () => {
        process.env.DOCKER_CONTAINER = '1';
        delete process.env.AUTO_PORT;
        const { port, srv } = await grabBusyPort();
        try {
            await expect(findAvailablePort(port)).rejects.toThrow(new RegExp(`Puerto ${port} ocupado`));
        } finally {
            await release(srv);
        }
    });

    test('puerto fijo LIBRE → devuelve exactamente ese puerto (sin buscar vecinos)', async () => {
        process.env.AUTO_PORT = '0';
        const { port, srv } = await grabBusyPort();
        await release(srv); // ahora está libre (era efímero del SO)
        expect(await isPortFree(port)).toBe(true);
        const chosen = await findAvailablePort(port);
        expect(chosen).toBe(port);
    });
});

describe('M4: auto-puerto fuera del contenedor — se conserva el comportamiento histórico', () => {
    const SAVED = {
        DOCKER_CONTAINER: process.env.DOCKER_CONTAINER,
        AUTO_PORT: process.env.AUTO_PORT,
        NODE_ENV: process.env.NODE_ENV
    };
    afterEach(() => {
        for (const [k, v] of Object.entries(SAVED)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    });

    test('AUTO_PORT=1 + ocupado → toma el siguiente puerto libre', async () => {
        process.env.AUTO_PORT = '1';
        delete process.env.DOCKER_CONTAINER;
        // En producción la búsqueda histórica no reescribe .env (comportamiento previo);
        // así el test mide SOLO la búsqueda y el repo queda intacto.
        process.env.NODE_ENV = 'production';
        const envBefore = snapshotRepoEnv();

        const { port, srv } = await grabBusyPort();
        let chosen;
        try {
            chosen = await findAvailablePort(port);
        } finally {
            await release(srv);
        }
        expect(chosen).not.toBe(port);
        expect(chosen).toBeGreaterThan(port);
        expect(chosen).toBeLessThanOrEqual(port + 20);
        // El .env del repo no cambió ni un byte.
        expect(snapshotRepoEnv()).toBe(envBefore);
    });

    test('la función histórica de búsqueda se conserva (regla no-borrar)', () => {
        expect(typeof findAvailablePortLegacy).toBe('function');
    });
});

describe('M4: contenedor con AUTO_PORT=1 (anulación explícita) — busca libre pero JAMÁS reescribe .env', () => {
    const SAVED = {
        DOCKER_CONTAINER: process.env.DOCKER_CONTAINER,
        AUTO_PORT: process.env.AUTO_PORT,
        NODE_ENV: process.env.NODE_ENV
    };
    afterEach(() => {
        for (const [k, v] of Object.entries(SAVED)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    });

    test('DOCKER_CONTAINER=1 + AUTO_PORT=1 + ocupado → otro puerto, .env intacto aunque NODE_ENV no sea producción', async () => {
        process.env.DOCKER_CONTAINER = '1';
        process.env.AUTO_PORT = '1';
        // Fuerza el caso peligroso: fuera de producción la búsqueda histórica reescribía
        // .env; en contenedor eso está PROHIBIDO (la plantilla Docker publica un puerto fijo).
        delete process.env.NODE_ENV;
        const envBefore = snapshotRepoEnv();

        const { port, srv } = await grabBusyPort();
        let chosen;
        try {
            chosen = await findAvailablePort(port);
        } finally {
            await release(srv);
        }
        expect(chosen).not.toBe(port);
        expect(chosen).toBeGreaterThan(port);
        expect(snapshotRepoEnv()).toBe(envBefore);
    });
});
