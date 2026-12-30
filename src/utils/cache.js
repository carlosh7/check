/**
 * Unified Cache Utility
 * Supports Redis (primary) and NodeCache (fallback)
 */

const logger = require('./logger');
const { initRedis, get: redisGet, set: redisSet, del: redisDel, flush: redisFlush, keys: redisKeys, getStats: redisStats, isRedisAvailable } = require('./redis-cache');

let nodeCacheInstance = null;
let useRedis = false;

async function init(cache, opciones = {}) {
    nodeCacheInstance = cache;
    // v12.44.856: con { redis: false } se usa solo la caché en memoria, sin intentar conectar a Redis.
    // Lo usan las pruebas: sin Redis a la vista, initRedis() deja programada la reconexión automática
    // y el proceso de pruebas nunca termina.
    if (opciones.redis === false) {
        useRedis = false;
        return;
    }
    
    try {
        await initRedis();
        useRedis = isRedisAvailable();
        if (useRedis) {
            logger.info('Cache: Using Redis');
        } else {
            logger.info('Cache: Using NodeCache (fallback)');
        }
    } catch (err) {
        logger.info('Cache: Redis init failed, using NodeCache');
        useRedis = false;
    }
}

async function get(key) {
    if (useRedis) {
        const value = await redisGet(key);
        if (value !== undefined) return value;
    }
    
    if (nodeCacheInstance) {
        return nodeCacheInstance.get(key);
    }
    
    return undefined;
}

async function set(key, value, ttl = 300) {
    if (useRedis) {
        const success = await redisSet(key, value, ttl);
        if (success) return true;
    }
    
    if (nodeCacheInstance) {
        return nodeCacheInstance.set(key, value, ttl);
    }
    
    return false;
}

async function del(key) {
    // v12.44.852 (P6): borrar SIEMPRE ambas tiendas (antes si Redis borraba, NodeCache se quedaba
    // con el valor viejo: lecturas stale al caer a fallback)
    let success = false;
    if (useRedis) {
        success = (await redisDel(key)) || success;
    }
    if (nodeCacheInstance) {
        success = (nodeCacheInstance.del(key) > 0) || success;
    }

    // v12.44.859 (auditoría 2026-12-28, Fase 4): aquí se calculaba `success` y se devolvía `false`
    // fijo — un borrado correcto respondía que no. Nadie usa hoy el valor de retorno, así que no
    // había daño, pero mentía. Devuelve lo que de verdad pasó.
    return success;
}

async function flush() {
    if (useRedis) {
        const success = await redisFlush();
        if (success) return true;
    }
    
    if (nodeCacheInstance) {
        return nodeCacheInstance.flushAll();
    }
    
    return false;
}

async function keys(pattern = '*') {
    if (useRedis) {
        return await redisKeys(pattern);
    }
    
    if (nodeCacheInstance) {
        return nodeCacheInstance.keys();
    }
    
    return [];
}

async function getStats() {
    if (useRedis) {
        const stats = await redisStats();
        if (stats) return { ...stats, engine: 'redis' };
    }
    
    if (nodeCacheInstance) {
        const stats = nodeCacheInstance.getStats();
        return { ...stats, engine: 'node-cache' };
    }
    
    return null;
}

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

module.exports = { init, get, set, del, flush, keys, getStats, CACHE_KEYS, cacheOrFetch };
