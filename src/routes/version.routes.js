/**
 * Rutas públicas - versión y salud
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db } = require('../../database');
const { getStats } = require('../utils/cache');

const logger = require("../utils/logger");
// v12.44.854 (auditoría 2026-12-28, C2c): /health/full exponía el interior del servidor (BD, disco,
// memoria, cifrado, backups) sin credenciales. El detalle sale solo con sesión ADMIN válida (Bearer
// verificado y rol ADMIN leído de la tabla users) o con x-health-token igual a HEALTH_TOKEN
// (comparación en tiempo constante). Sin credenciales solo responde { status, timestamp }.
const { verifyToken } = require('../security/jwt');
const router = express.Router();

router.get('/app-version', (req, res) => {
    try {
        const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8'));
        res.json({ version: pkg.version });
    } catch (err) {
        logger.error('[VERSION] Error:', err.message);
        res.status(500).json({ error: 'Version no disponible' });
    }
});

router.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// v12.44.854 (auditoría 2026-12-28, C2c): comparación de secrets en tiempo constante (misma técnica
// que secretEquals de public.routes.js, replicada aquí para no acoplar routers): longitudes
// distintas → false sin comparar.
function secretEquals(provided, expected) {
    const a = Buffer.from(String(provided), 'utf8');
    const b = Buffer.from(String(expected), 'utf8');
    if (a.length === 0 || b.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

// v12.44.854 (auditoría 2026-12-28, C2c): ¿sesión de ADMIN válida? Bearer verificado con
// verifyToken Y rol ADMIN leído de la tabla users (no se confía en el rol del payload solo).
function isAdminSession(req) {
    try {
        const auth = req.headers.authorization || '';
        if (!auth.startsWith('Bearer ')) return false;
        const payload = verifyToken(auth.substring(7));
        if (!payload || !payload.userId) return false;
        const user = db.prepare("SELECT role FROM users WHERE id = ?").get(String(payload.userId));
        return !!(user && user.role === 'ADMIN');
    } catch (_) {
        return false;
    }
}

// v12.44.854 (auditoría 2026-12-28, C2c): ¿x-health-token correcto? Si HEALTH_TOKEN no está
// definida en el entorno esta vía no existe (devuelve false siempre).
function healthTokenOk(req) {
    const expected = process.env.HEALTH_TOKEN;
    if (!expected) return false;
    return secretEquals(req.get('x-health-token') || '', expected);
}

// v12.44.854 (auditoría 2026-12-28, C2c): ¿credencial válida para ver el detalle de salud?
function healthDetailAllowed(req) {
    return isAdminSession(req) || healthTokenOk(req);
}

// v12.44.854 (auditoría 2026-12-28, C2c): cálculo de salud separado de la respuesta, reutilizable
// por /health/full (detalle completo) y por /health/redis (solo estado del cache). Es el mismo
// cálculo que hacía inline el handler antiguo de /health/full (conservado abajo sin montar).
async function computeHealthChecks() {
    let appVersion = 'unknown';
    try { const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8')); appVersion = pkg.version; } catch(e) {}
    const startTime = Date.now();
    const checks = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        version: appVersion,
        responseTimeMs: 0,
        database: { status: 'unknown' },
        cache: { status: 'unknown' },
        disk: { status: 'unknown' },
        memory: { status: 'unknown' }
    };

    let allHealthy = true;

    // Check Database
    try {
        const result = db.prepare('SELECT 1 as test').get();
        // Check event DB accessibility (sample)
        const eventCount = db.prepare('SELECT COUNT(*) as c FROM events').get().c;
        checks.database = {
            status: result ? 'connected' : 'error',
            engine: 'sqlite',
            totalEvents: eventCount
        };
    } catch (err) {
        checks.database = { status: 'error', message: err.message };
        allHealthy = false;
    }

    // Check Cache
    try {
        const stats = await getStats();
        checks.cache = {
            status: stats ? 'connected' : 'error',
            engine: stats?.engine || 'unknown',
            keys: stats?.keys || 0
        };
    } catch (err) {
        checks.cache = { status: 'error', message: err.message };
        allHealthy = false;
    }

    // Check Disk
    try {
        const dataPath = process.env.DATA_PATH || path.join(__dirname, '../../data');
        if (fs.existsSync(dataPath)) {
            let diskStats = {};
            try {
                const st = fs.statfsSync(dataPath);
                diskStats = { availableBytes: st.bfree * st.bsize, totalBytes: st.blocks * st.bsize, availablePercent: Math.round((st.bfree / st.blocks) * 100) };
            } catch(e) {
                // statfs not available on all platforms
                diskStats = { availableBytes: 'N/A', totalBytes: 'N/A' };
            }
            checks.disk = { status: 'available', path: dataPath, ...diskStats };
        } else {
            checks.disk = { status: 'unavailable', path: dataPath };
            allHealthy = false;
        }
    } catch (err) {
        checks.disk = { status: 'error', message: err.message };
    }

    // Check Memory
    try {
        const mem = process.memoryUsage();
        checks.memory = {
            status: 'ok',
            rss: Math.round(mem.rss / 1024 / 1024) + 'MB',
            heapTotal: Math.round(mem.heapTotal / 1024 / 1024) + 'MB',
            heapUsed: Math.round(mem.heapUsed / 1024 / 1024) + 'MB',
            heapPercent: Math.round((mem.heapUsed / mem.heapTotal) * 100) + '%'
        };
        if (mem.heapUsed / mem.heapTotal > 0.95) {
            checks.memory.status = 'critical';
            allHealthy = false;
        } else if (mem.heapUsed / mem.heapTotal > 0.85) {
            checks.memory.status = 'warning';
        }
    } catch (err) {
        checks.memory = { status: 'error', message: err.message };
    }

    // L-4b (v12.44.820): visibilidad del cifrado en reposo y del estado de los backups
    try {
        const { getStatus } = require('../security/encryption');
        const encStatus = getStatus();
        let lastBackup = null;
        try {
            const { listBackups } = require('../utils/backup');
            const backups = listBackups();
            lastBackup = backups[0] ? { file: backups[0].file, encrypted: backups[0].encrypted, total: backups.length } : { total: 0 };
        } catch (_) {}
        const backupEncrypted = lastBackup ? (lastBackup.total === 0 || lastBackup.encrypted === true) : null;
        // v12.44.862 (auditoría 2026-12-28, A10/Fase 5): se expone el resultado de la última
        // verificación periódica de restauración; si falló, este bloque queda en 'warning'
        // SIN tocar allHealthy (un fallo de verificación no degrada la salud global).
        let verificacionBackup = null;
        try { verificacionBackup = require('../utils/backup').readVerifyStatus(); } catch (_) {}
        const verificacionFallida = !!(verificacionBackup && verificacionBackup.ok === false);
        checks.encryption = {
            status: encStatus.enabled && backupEncrypted !== false && !verificacionFallida ? 'ok' : 'warning',
            data_at_rest: encStatus.enabled ? 'encrypted' : 'PLAINTEXT (falta ENCRYPTION_KEY)',
            backup_encrypted: backupEncrypted,
            backup_verification: verificacionBackup,
            last_backup: lastBackup
        };
        if (!encStatus.enabled || backupEncrypted === false) allHealthy = false;
    } catch (err) {
        checks.encryption = { status: 'error', message: err.message };
    }

    checks.responseTimeMs = Date.now() - startTime;

    if (!allHealthy) {
        checks.status = 'degraded';
    }

    return { checks: checks, allHealthy: allHealthy };
}

// v12.44.854 (auditoría 2026-12-28, C2c): sustituida por router.get('/health/redis') de abajo
// (sin credenciales solo responde { status, timestamp }); se conserva sin montar.
async function healthRedisLegacyHandler(req, res) {
    try {
        const stats = await getStats();
        if (stats && stats.engine === 'redis') {
            res.json({
                status: 'connected',
                engine: 'redis',
                timestamp: new Date().toISOString()
            });
        } else {
            res.json({
                status: 'fallback',
                engine: stats ? stats.engine : 'none',
                timestamp: new Date().toISOString()
            });
        }
    } catch (err) {
        res.status(500).json({
            status: 'error',
            message: err.message,
            timestamp: new Date().toISOString()
        });
    }
}

// v12.44.854 (auditoría 2026-12-28, C2c): sustituida por computeHealthChecks + el
// router.get('/health/full') de abajo (exponía el interior sin credenciales); se conserva sin montar.
async function healthFullLegacyHandler(req, res) {
    let appVersion = 'unknown';
    try { const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8')); appVersion = pkg.version; } catch(e) {}
    const startTime = Date.now();
    const checks = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        version: appVersion,
        responseTimeMs: 0,
        database: { status: 'unknown' },
        cache: { status: 'unknown' },
        disk: { status: 'unknown' },
        memory: { status: 'unknown' }
    };

    let allHealthy = true;

    // Check Database
    try {
        const result = db.prepare('SELECT 1 as test').get();
        // Check event DB accessibility (sample)
        const eventCount = db.prepare('SELECT COUNT(*) as c FROM events').get().c;
        checks.database = {
            status: result ? 'connected' : 'error',
            engine: 'sqlite',
            totalEvents: eventCount
        };
    } catch (err) {
        checks.database = { status: 'error', message: err.message };
        allHealthy = false;
    }

    // Check Cache
    try {
        const stats = await getStats();
        checks.cache = {
            status: stats ? 'connected' : 'error',
            engine: stats?.engine || 'unknown',
            keys: stats?.keys || 0
        };
    } catch (err) {
        checks.cache = { status: 'error', message: err.message };
        allHealthy = false;
    }

    // Check Disk
    try {
        const dataPath = process.env.DATA_PATH || path.join(__dirname, '../../data');
        if (fs.existsSync(dataPath)) {
            let diskStats = {};
            try {
                const st = fs.statfsSync(dataPath);
                diskStats = { availableBytes: st.bfree * st.bsize, totalBytes: st.blocks * st.bsize, availablePercent: Math.round((st.bfree / st.blocks) * 100) };
            } catch(e) {
                // statfs not available on all platforms
                diskStats = { availableBytes: 'N/A', totalBytes: 'N/A' };
            }
            checks.disk = { status: 'available', path: dataPath, ...diskStats };
        } else {
            checks.disk = { status: 'unavailable', path: dataPath };
            allHealthy = false;
        }
    } catch (err) {
        checks.disk = { status: 'error', message: err.message };
    }

    // Check Memory
    try {
        const mem = process.memoryUsage();
        checks.memory = {
            status: 'ok',
            rss: Math.round(mem.rss / 1024 / 1024) + 'MB',
            heapTotal: Math.round(mem.heapTotal / 1024 / 1024) + 'MB',
            heapUsed: Math.round(mem.heapUsed / 1024 / 1024) + 'MB',
            heapPercent: Math.round((mem.heapUsed / mem.heapTotal) * 100) + '%'
        };
        if (mem.heapUsed / mem.heapTotal > 0.95) {
            checks.memory.status = 'critical';
            allHealthy = false;
        } else if (mem.heapUsed / mem.heapTotal > 0.85) {
            checks.memory.status = 'warning';
        }
    } catch (err) {
        checks.memory = { status: 'error', message: err.message };
    }

    // L-4b (v12.44.820): visibilidad del cifrado en reposo y del estado de los backups
    try {
        const { getStatus } = require('../security/encryption');
        const encStatus = getStatus();
        let lastBackup = null;
        try {
            const { listBackups } = require('../utils/backup');
            const backups = listBackups();
            lastBackup = backups[0] ? { file: backups[0].file, encrypted: backups[0].encrypted, total: backups.length } : { total: 0 };
        } catch (_) {}
        const backupEncrypted = lastBackup ? (lastBackup.total === 0 || lastBackup.encrypted === true) : null;
        // v12.44.862 (auditoría 2026-12-28, A10/Fase 5): se expone el resultado de la última
        // verificación periódica de restauración; si falló, este bloque queda en 'warning'
        // SIN tocar allHealthy (un fallo de verificación no degrada la salud global).
        let verificacionBackup = null;
        try { verificacionBackup = require('../utils/backup').readVerifyStatus(); } catch (_) {}
        const verificacionFallida = !!(verificacionBackup && verificacionBackup.ok === false);
        checks.encryption = {
            status: encStatus.enabled && backupEncrypted !== false && !verificacionFallida ? 'ok' : 'warning',
            data_at_rest: encStatus.enabled ? 'encrypted' : 'PLAINTEXT (falta ENCRYPTION_KEY)',
            backup_encrypted: backupEncrypted,
            backup_verification: verificacionBackup,
            last_backup: lastBackup
        };
        if (!encStatus.enabled || backupEncrypted === false) allHealthy = false;
    } catch (err) {
        checks.encryption = { status: 'error', message: err.message };
    }

    checks.responseTimeMs = Date.now() - startTime;

    if (!allHealthy) {
        checks.status = 'degraded';
    }

    res.status(allHealthy ? 200 : 503).json(checks);
}

// v12.44.854 (auditoría 2026-12-28, C2c): sin credenciales solo { status, timestamp }; el detalle
// (engine, mensaje de error) queda para una sesión ADMIN o el x-health-token correcto.
router.get('/health/redis', async (req, res) => {
    const timestamp = new Date().toISOString();
    try {
        const stats = await getStats();
        const status = stats && stats.engine === 'redis' ? 'connected' : 'fallback';
        if (healthDetailAllowed(req)) {
            return res.json({ status: status, engine: stats ? stats.engine : 'none', timestamp: timestamp });
        }
        return res.json({ status: status, timestamp: timestamp });
    } catch (err) {
        if (healthDetailAllowed(req)) {
            return res.status(500).json({ status: 'error', message: err.message, timestamp: timestamp });
        }
        return res.status(500).json({ status: 'error', timestamp: timestamp });
    }
});

/**
 * Health check completo - SEC-029 / C2c (auditoría 2026-12-28)
 * El cálculo vive en computeHealthChecks(); el detalle solo con sesión ADMIN o x-health-token.
 */
router.get('/health/full', async (req, res) => {
    const { checks, allHealthy } = await computeHealthChecks();
    // v12.44.854 (auditoría 2026-12-28, C2c): sin credenciales, solo estado y hora; nada del interior.
    if (!healthDetailAllowed(req)) {
        return res.status(allHealthy ? 200 : 503).json({ status: checks.status, timestamp: checks.timestamp });
    }
    res.status(allHealthy ? 200 : 503).json(checks);
});

module.exports = router;
