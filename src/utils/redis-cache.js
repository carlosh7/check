/**
 * Redis Cache Utility (v12.44.777)
 * Redis client wrapper with auto-reconnect and same interface as node-cache
 */

const logger = require('./logger');
let createClient;
try {
    createClient = require('redis').createClient;
} catch (e) {
    createClient = null;
}

let redisClient = null;
let isConnected = false;
let reconnectTimer = null;
// v12.44.846 (auditoría 2026-11-25, D1): evita que el apagado reprograme reconexiones
let closing = false;
const RECONNECT_INTERVAL = 30000; // 30 segundos
// v12.44.859 (auditoría 2026-12-28): un solo aviso warn por EPISODIO de degradación (antes cada
// intento de conexión/reconexión volvía a avisar: 8 mensajes para el mismo episodio). La bandera
// se rearma al reconectar, así que una nueva caída vuelve a avisar una vez.
let degradacionAvisada = false;

function avisarDegradacion(mensaje) {
    if (degradacionAvisada) return;
    degradacionAvisada = true;
    logger.warn('[Redis] ' + mensaje + ' — se degrada a NodeCache en memoria (la app sigue funcionando sin caché)');
}

async function initRedis() {
    if (redisClient && isConnected) return redisClient;

    // v12.44.859: sin REDIS_HOST configurado NO se intenta conectar (antes caía a localhost:6379
    // y el proceso quedaba pegado a un Redis que nadie pidió). Sin cliente, sin aviso, sin reconexión.
    if (!String(process.env.REDIS_HOST || '').trim()) {
        redisClient = null;
        isConnected = false;
        return null;
    }

    const host = process.env.REDIS_HOST;
    const port = process.env.REDIS_PORT || 6379;
    const password = process.env.REDIS_PASSWORD || '';

    try {
        redisClient = createClient({
            url: `redis://${host}:${port}`,
            password: password || undefined,
            socket: {
                reconnectStrategy: (retries) => {
                    if (retries > 10) {
                        avisarDegradacion('máximo de intentos de reconexión alcanzado; usando NodeCache');
                        return false; // Stop reconnecting
                    }
                    return Math.min(retries * 200, 5000); // Exponential backoff
                }
            }
        });

        redisClient.on('error', (err) => {
            if (isConnected) {
                // Caída de una conexión que SÍ estaba activa: episodio nuevo, warn directo.
                logger.warn('[Redis] Connection lost:', err.message);
                degradacionAvisada = true;
            }
            isConnected = false;
            scheduleReconnect();
        });

        redisClient.on('connect', () => {
            logger.info('[Redis] Connected');
            isConnected = true;
            degradacionAvisada = false; // reconectó: un futuro fallo vuelve a avisar una vez
            if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        });

        redisClient.on('ready', () => {
            isConnected = true;
        });

        redisClient.on('end', () => {
            isConnected = false;
            scheduleReconnect();
        });

        await redisClient.connect();
        return redisClient;
    } catch (err) {
        avisarDegradacion('conexión fallida (' + err.message + '); usando NodeCache');
        redisClient = null;
        isConnected = false;
        scheduleReconnect();
        return null;
    }
}

function scheduleReconnect() {
    if (closing) return; // v12.44.846 (D1): cerrando, no reconectar
    if (reconnectTimer) return; // Ya hay un timer programado
    // v12.44.859: .unref() — un reintento de fondo NO debe mantener el proceso vivo (era lo que
    // dejaba colgado el cierre de Jest con Redis caído; en producción el servidor tiene otros
    // handles vivos, así que el comportamiento no cambia).
    reconnectTimer = setTimeout(async () => {
        reconnectTimer = null;
        if (isConnected) return; // Ya reconectó
        logger.debug('[Redis] Attempting reconnect...'); // v12.44.859: rutinario, a debug
        try {
            // v12.44.852 (P6): destruir el cliente viejo antes de descartarlo (fuga de sockets)
            try { if (redisClient) redisClient.destroy(); } catch (_) {}
            redisClient = null;
            await initRedis();
        } catch(e) {
            // Silenciar - el handler de error reprogramará
        }
    }, RECONNECT_INTERVAL);
    if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
}

async function get(key) {
    if (!redisClient || !isConnected) return undefined;
    try {
        const value = await redisClient.get(key);
        if (value) {
            return JSON.parse(value);
        }
        return undefined;
    } catch (err) {
        console.error('Redis get error:', err.message);
        return undefined;
    }
}

async function set(key, value, ttl = 300) {
    if (!redisClient || !isConnected) return false;
    try {
        const stringValue = JSON.stringify(value);
        if (ttl > 0) {
            await redisClient.setEx(key, ttl, stringValue);
        } else {
            await redisClient.set(key, stringValue);
        }
        return true;
    } catch (err) {
        console.error('Redis set error:', err.message);
        return false;
    }
}

async function del(key) {
    if (!redisClient || !isConnected) return false;
    try {
        await redisClient.del(key);
        return true;
    } catch (err) {
        console.error('Redis del error:', err.message);
        return false;
    }
}

async function flush() {
    if (!redisClient || !isConnected) return false;
    try {
        await redisClient.flushAll();
        return true;
    } catch (err) {
        console.error('Redis flush error:', err.message);
        return false;
    }
}

// v12.44.846 (auditoría 2026-11-25, D1): cierra la conexión al apagar. Antes el apagado llamaba a
// flush() → FLUSHALL de TODA la instancia de Redis (compartida o no con otros servicios).
async function close() {
    // v12.44.859: cerrar el estado ANTES del early-return — con cliente nulo (p. ej. tras un
    // fallo de conexión) el early-return dejaba el reconnectTimer de 30 s armado y el proceso
    // de pruebas vivo otros 30 s (causa del «Jest did not exit» medido en esta fase).
    closing = true;
    isConnected = false;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (!redisClient) return false;
    // v12.44.859: un cliente que nunca llegó a conectar puede dejar quit() colgado para siempre
    // (colgaba el cierre de pruebas). Carrera con tope de 1 s y destroy como seguro. El tope va
    // con .unref(): si quit() termina antes, el timer no mantiene el proceso vivo.
    const salida = redisClient.quit().catch(function() {});
    const tope = new Promise(function(res) {
        const t = setTimeout(res, 1000);
        if (typeof t.unref === 'function') t.unref();
    });
    await Promise.race([salida, tope]);
    try { redisClient.destroy(); } catch (_) {}
    redisClient = null;
    return true;
}

async function keys(pattern = '*') {
    if (!redisClient || !isConnected) return [];
    try {
        return await redisClient.keys(pattern);
    } catch (err) {
        console.error('Redis keys error:', err.message);
        return [];
    }
}

async function getStats() {
    if (!redisClient || !isConnected) return null;
    try {
        const info = await redisClient.info();
        const lines = info.split('\r\n');
        const stats = {};
        lines.forEach(line => {
            const [key, value] = line.split(':');
            if (key && value) {
                stats[key] = value;
            }
        });
        return stats;
    } catch (err) {
        console.error('Redis stats error:', err.message);
        return null;
    }
}

// Same cache keys as node-cache wrapper
const CACHE_KEYS = {
    EVENT: (id) => `event:${id}`,
    EVENT_LIST: 'events:list',
    USER: (id) => `user:${id}`,
    SETTINGS: 'settings:all',
    GUEST_STATS: (eventId) => `guests:stats:${eventId}`,
    EMAIL_LOGS: (page) => `email:logs:${page}`,
};

async function cacheOrFetch(key, fetchFn, ttl = 300) {
    const cached = await get(key);
    if (cached !== undefined) return cached;
    const data = await fetchFn();
    await set(key, data, ttl);
    return data;
}

module.exports = { 
    initRedis, 
    get, 
    set, 
    del, 
    flush, 
    close,
    keys, 
    getStats, 
    CACHE_KEYS, 
    cacheOrFetch,
    isRedisAvailable: () => redisClient && isConnected
};