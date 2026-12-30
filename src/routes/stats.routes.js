/**
 * Rutas de Estadísticas
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const { db, getEventConnection } = require('../../database');
const { castId } = require('../utils/helpers');
const { authMiddleware } = require('../middleware/auth');
const { logPerformance } = require('../utils/webhooks');

// ─── Request Counter (para métricas) ───
let totalRequests = 0;
let activeConnections = 0;
const requestTimestamps = [];

function requestCounterMiddleware(req, res, next) {
    totalRequests++;
    activeConnections++;
    const now = Date.now();
    requestTimestamps.push(now);
    // Limpiar timestamps viejos (>60s)
    while (requestTimestamps.length > 0 && requestTimestamps[0] < now - 60000) {
        requestTimestamps.shift();
    }
    res.on('finish', () => { activeConnections = Math.max(0, activeConnections - 1); });
    next();
}

const logger = require("../utils/logger");
const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');
const statsCache = new Map();
const CACHE_TTL = 30000; // 30 segundos


// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): caché en memoria preparada; sin uso aún (los conteos van directo a BD)
function getCached(key, ttl) {
    const entry = statsCache.get(key);
    if (entry && Date.now() - entry.ts < (ttl || CACHE_TTL)) return entry.data;
    return null;
}


// eslint-disable-next-line no-unused-vars -- se conserva a propósito (regla no-borrar): ídem
function setCache(key, data, _ttl) {
    statsCache.set(key, { data, ts: Date.now() });
    if (statsCache.size > 100) {
        const oldest = [...statsCache.entries()].sort((a, b) => a[1].ts - b[1].ts)[0];
        if (oldest) statsCache.delete(oldest[0]);
    }
}

function getDbsForEvent(eventId) {
    const dbs = [db];
    try {
        const event = db.prepare("SELECT id, has_own_db FROM events WHERE id = ?").get(eventId);
        if (event && event.has_own_db) {
            const eventDb = getEventConnection(eventId);
            if (eventDb && eventDb !== db) dbs.push(eventDb);
        }
    } catch (e) {}
    return dbs;
}

// v12.44.859 (auditoría 2026-12-28, Fase 4/10-bi): los errores de SQL ya no se tragan en silencio
// (antes un catch vacío respondía cifras a medias sin dejar rastro). Cada fallo se registra con la
// sentencia recortada y el mensaje, y queda apuntado en `report` para que el handler decida:
// fallo en la maestra → la respuesta quedaría incompleta → 500; fallo en una BD de evento →
// se salta (la estadística no se tumba) y la respuesta sale con parcial: true.
function logSqlError(sql, e) {
    logger.error('[STATS] SQL falló (' + e.message + '): ' + String(sql).replace(/\s+/g, ' ').trim().slice(0, 160));
}

// v12.44.848 (auditoría 2026-11-25, D7): cada registro público se guarda en la BD maestra Y en la del evento, y las estadísticas
// sumaban las dos (el total salía casi duplicado). En la BD maestra se ignoran los invitados que
// también existen en la BD del evento, que es la que tiene su estado al día.
function dedupeForMaster(sql, dbs, index) {
    // Devuelve { sql, ids }: la consulta para la BD maestra con los invitados duplicados excluidos
    if (index !== 0 || dbs.length < 2 || !/\bFROM\s+guests\b/i.test(sql)) return { sql: sql, ids: [] };
    // v12.44.859 (10-bi): los ids duplicados se buscan en TODAS las BDs de evento (antes solo en
    // dbs[1]: con varios eventos con BD propia, las copias en maestra de los demás eventos se
    // contaban dos veces). El cálculo se memoriza en el propio array de conexiones para no repetir
    // el recorrido en cada consulta del mismo handler.
    if (!dbs.__dupIds) {
        const ids = [];
        for (let i = 1; i < dbs.length; i++) {
            try { for (const r of dbs[i].prepare('SELECT id FROM guests').all()) ids.push(r.id); }
            catch (e) { logSqlError('SELECT id FROM guests (dedupe, BD #' + i + ')', e); }
        }
        dbs.__dupIds = (ids.length > 0 && ids.length <= 30000) ? ids : [];
    }
    const dupIds = dbs.__dupIds;
    if (dupIds.length === 0) return { sql: sql, ids: [] };
    const placeholders = dupIds.map(function() { return '?'; }).join(',');
    const m = /^(SELECT\s[\s\S]*?\sFROM\s+guests\s+WHERE\s+)([\s\S]*?)(\s+(?:GROUP\s+BY|ORDER\s+BY|LIMIT)\s[\s\S]*)?$/i.exec(sql);
    if (m) return { ids: dupIds, sql: m[1] + 'id NOT IN (' + placeholders + ') AND (' + m[2] + ')' + (m[3] || '') };
    // v12.44.859 (10-bi): sin WHERE (COUNT totales, GROUP BY simple) también se deduplican: se
    // inyecta el filtro de exclusión. Las consultas con alias/joins quedan sin tocar (no casan).
    const m2 = /^(SELECT\s[\s\S]*?\sFROM\s+guests)(\s+(?:GROUP\s+BY|ORDER\s+BY|LIMIT)\s[\s\S]*)?$/i.exec(sql);
    if (m2) return { ids: dupIds, sql: m2[1] + ' WHERE id NOT IN (' + placeholders + ')' + (m2[2] || '') };
    return { sql: sql, ids: [] };
}

function queryAll(dbs, sql, params, report) {
    const all = [];
    for (let i = 0; i < dbs.length; i++) {
        const targetDb = dbs[i];
        let useSql = sql, useParams = params;
        try {
            if (i === 0 && dbs.length > 1) { const deduped = dedupeForMaster(sql, dbs, i); useSql = deduped.sql; useParams = deduped.ids.concat(params || []); }
            const rows = targetDb.prepare(useSql).all(...useParams);
            all.push(...rows);
        } catch (e) {
            logSqlError(useSql, e);
            if (report) { report.errors.push(e.message); if (i === 0) report.masterFailed = true; }
        }
    }
    return all;
}

// v12.44.852 (auditoría 2026-11-25, D6): todas las conexiones con invitados (maestra + BDs de evento)
function guestConns() {
    const out = [db];
    try {
        for (const ev of db.prepare("SELECT id FROM events WHERE has_own_db = 1").all()) {
            const c = getEventConnection(ev.id);
            if (c && c !== db) out.push(c);
        }
    } catch (e) {}
    return out;
}

function querySum(dbs, sql, params, report) {
    let total = 0;
    for (let i = 0; i < dbs.length; i++) {
        const targetDb = dbs[i];
        let useSql = sql, useParams = params;
        try {
            if (i === 0 && dbs.length > 1) { const deduped = dedupeForMaster(sql, dbs, i); useSql = deduped.sql; useParams = deduped.ids.concat(params || []); }
            const row = targetDb.prepare(useSql).get(...useParams);
            if (row) total += Number(Object.values(row)[0]) || 0;
        } catch (e) {
            logSqlError(useSql, e);
            if (report) { report.errors.push(e.message); if (i === 0) report.masterFailed = true; }
        }
    }
    return total;
}

// ─── Dashboard global (C2-08) ───

router.get('/analytics', authMiddleware(['ADMIN']), (req, res) => {
    try {
        const period = parseInt(req.query.period) || 30;
        const since = new Date(Date.now() - period * 24 * 60 * 60 * 1000).toISOString();

        const totalEvents = db.prepare("SELECT COUNT(*) as c FROM events").get().c;
        const totalUsers = db.prepare("SELECT COUNT(*) as c FROM users WHERE status = 'APPROVED'").get().c;
        // v12.44.852 (D6): los agregados de invitados se calculan sobre maestra + BDs de evento
        // v12.44.859 (10-bi): vía querySum/queryAll con dedupe — el bucle anterior sumaba la maestra
        // entera y encima cada BD de evento sin excluir copias (quien estaba en las dos salía doble),
        // y un evento con la BD rota dejaba de contar su contribución en silencio.
        // BLOQUE RETIRADO (v12.44.859, 10-bi): bucle por conexión sin dedupe ni registro de errores.
        //   let totalGuests = 0, totalChecked = 0;
        //   const trendMap = new Map(), topMap = new Map(), monthlyMap = new Map();
        //   for (const conn of conns) {
        //       try {
        //           totalGuests += conn.prepare("SELECT COUNT(*) as c FROM guests").get().c;
        //           totalChecked += conn.prepare("SELECT COUNT(*) as c FROM guests WHERE checked_in = 1").get().c;
        //           for (const r of conn.prepare("SELECT date(created_at) as day, COUNT(*) as c FROM guests WHERE created_at >= ? GROUP BY day").all(since)) trendMap.set(r.day, (trendMap.get(r.day) || 0) + r.c);
        //           for (const r of conn.prepare("SELECT strftime('%Y-%m', created_at) as month, COUNT(*) as c FROM guests GROUP BY month").all()) monthlyMap.set(r.month, (monthlyMap.get(r.month) || 0) + r.c);
        //           for (const r of conn.prepare("SELECT event_id, COUNT(*) as c FROM guests GROUP BY event_id").all()) topMap.set(r.event_id, (topMap.get(r.event_id) || 0) + r.c);
        //       } catch (e) {}
        //   }
        const report = { errors: [], masterFailed: false };
        const conns = guestConns();
        const totalGuests = querySum(conns, "SELECT COUNT(*) as c FROM guests", [], report);
        const totalChecked = querySum(conns, "SELECT COUNT(*) as c FROM guests WHERE checked_in = 1", [], report);
        const trendMap = new Map(), topMap = new Map(), monthlyMap = new Map();
        for (const r of queryAll(conns, "SELECT date(created_at) as day, COUNT(*) as c FROM guests WHERE created_at >= ? GROUP BY day ORDER BY day", [since], report)) trendMap.set(r.day, (trendMap.get(r.day) || 0) + r.c);
        for (const r of queryAll(conns, "SELECT strftime('%Y-%m', created_at) as month, COUNT(*) as c FROM guests GROUP BY month ORDER BY month", [], report)) monthlyMap.set(r.month, (monthlyMap.get(r.month) || 0) + r.c);
        for (const r of queryAll(conns, "SELECT event_id, COUNT(*) as c FROM guests GROUP BY event_id", [], report)) topMap.set(r.event_id, (topMap.get(r.event_id) || 0) + r.c);
        // v12.44.859 (10-bi): si la maestra falló, la respuesta sería inventada → 500 con mensaje claro.
        // (El panel no se cuelga: fetchAPI lanza y loadGlobalAnalytics lo captura en consola.)
        if (report.masterFailed) return res.status(500).json({ error: 'Estadísticas incompletas: falló la consulta a la base principal' });
        const trend = Array.from(trendMap).sort(function(a, b) { return a[0] < b[0] ? -1 : 1; }).map(function(p) { return { day: p[0], c: p[1] }; });
        const monthly = Array.from(monthlyMap).sort(function(a, b) { return a[0] < b[0] ? -1 : 1; }).slice(0, 12).map(function(p) { return { month: p[0], c: p[1] }; });
        const evNames = new Map(db.prepare("SELECT id, name FROM events").all().map(function(e) { return [e.id, e]; }));
        const topEvents = Array.from(topMap).sort(function(a, b) { return b[1] - a[1]; }).slice(0, 10).map(function(p) { const e = evNames.get(p[0]) || {}; return { id: p[0], name: e.name || 'Evento', c: p[1] }; });

        const payload = {
            totalEvents, totalGuests, totalChecked, totalUsers,
            conversionRate: totalGuests > 0 ? Math.round((totalChecked / totalGuests) * 100) : 0,
            trend, topEvents, monthly
        };
        // v12.44.859 (10-bi): una BD de evento omitida no tumba la estadística, pero se avisa.
        if (report.errors.length) payload.parcial = true;
        res.json(payload);
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// v12.44.854 (auditoría 2026-12-28, R2/stats): esta ruta pedía "cualquier sesión" y devolvía la lista de
// asistentes con restricciones alimentarias (nombre, email, teléfono y un dato de salud) de CUALQUIER evento.
// Ahora exige además acceso a ese evento (dueño, asignado o del grupo; ADMIN pasa siempre).
router.get('/stats/:eventId', authMiddleware(), requireEventAccess(), (req, res) => {
    try {
        const eId = castId('events', req.params.eventId);
        if (!eId) return res.status(400).json({ error: 'ID inválido' });

        const org = (req.query.org || '').trim();
        const cargo = (req.query.cargo || '').trim();
        const vegano = (req.query.vegano || '').trim();
        const status = (req.query.status || '').trim();
        const q = (req.query.q || '').trim();

        const wheres = ['event_id = ?'];
        const params = [eId];
        if (org) { wheres.push('organization = ?'); params.push(org); }
        if (cargo) { wheres.push('cargo = ?'); params.push(cargo); }
        if (vegano) { wheres.push('vegano = ?'); params.push(vegano); }
        if (status) { wheres.push('status = ?'); params.push(status); }
        if (q) {
            wheres.push("(name LIKE ? OR email LIKE ? OR phone LIKE ? OR organization LIKE ? OR cargo LIKE ?)");
            const like = '%' + q + '%';
            params.push(like, like, like, like, like);
        }
        const where = wheres.join(' AND ');

        const dbs = getDbsForEvent(eId);
        // v12.44.859 (10-bi): los errores de SQL se registran y quedan visibles (parcial/500)
        const report = { errors: [], masterFailed: false };

        const total = querySum(dbs, "SELECT COUNT(*) as c FROM guests WHERE " + where, params, report);
        const checkedIn = querySum(dbs, "SELECT COUNT(*) as c FROM guests WHERE " + where + " AND checked_in = 1", params, report);
        const pending = total - checkedIn;
        const orgsCount = querySum(dbs, "SELECT COUNT(DISTINCT organization) as c FROM guests WHERE " + where + " AND organization IS NOT NULL AND organization != ''", params, report);
        const onsite = querySum(dbs, "SELECT COUNT(*) as c FROM guests WHERE " + where + " AND is_new_registration = 1", params, report);

        const health = querySum(dbs, "SELECT COUNT(*) as c FROM guests WHERE " + where + " AND (dietary_notes IS NOT NULL AND dietary_notes != '' AND LOWER(dietary_notes) != 'ninguna' AND LOWER(dietary_notes) != 'sin restricciones')", params, report);

        const flowData = queryAll(dbs, "SELECT strftime('%H', checkin_time) as hour, COUNT(*) as count FROM guests WHERE " + where + " AND checked_in = 1 AND checkin_time IS NOT NULL GROUP BY hour ORDER BY hour", params, report);
        const flowMap = {};
        flowData.forEach(f => { flowMap[f.hour] = (flowMap[f.hour] || 0) + f.count; });
        const mergedFlow = Object.entries(flowMap).sort().map(([hour, count]) => ({ hour, count }));

        const orgsRaw = queryAll(dbs, "SELECT organization, COUNT(*) as count FROM guests WHERE " + where + " AND organization IS NOT NULL AND organization != '' GROUP BY organization ORDER BY count DESC", params, report);
        const orgMap = {};
        orgsRaw.forEach(o => { orgMap[o.organization] = (orgMap[o.organization] || 0) + o.count; });
        const mergedOrgs = Object.entries(orgMap).sort((a, b) => b[1] - a[1]).map(([organization, count]) => ({ organization, count }));
        const orgDistribution = mergedOrgs.slice(0, 5);
        if (mergedOrgs.length > 5) {
            const othersCount = mergedOrgs.slice(5).reduce((a, c) => a + c.count, 0);
            orgDistribution.push({ organization: 'Otros', count: othersCount });
        }

        const genderRaw = queryAll(dbs, "SELECT gender, COUNT(*) as count FROM guests WHERE " + where + " AND gender IS NOT NULL GROUP BY gender", params, report);
        const genderMap = {};
        genderRaw.forEach(g => { genderMap[g.gender] = (genderMap[g.gender] || 0) + g.count; });
        const genderDistribution = Object.entries(genderMap).map(([gender, count]) => ({ gender, count }));

        const dietRaw = queryAll(dbs, `SELECT CASE WHEN dietary_notes LIKE '%vegano%' OR dietary_notes LIKE '%vegetariano%' THEN 'Vegano/Vegetariano' WHEN dietary_notes IS NOT NULL AND dietary_notes != '' THEN 'Otras dietas' ELSE 'Sin restricciones' END as diet_type, COUNT(*) as count FROM guests WHERE ` + where + ` GROUP BY diet_type`, params, report);
        const dietMap = {};
        dietRaw.forEach(d => { dietMap[d.diet_type] = (dietMap[d.diet_type] || 0) + d.count; });
        const dietaryDistribution = Object.entries(dietMap).map(([diet_type, count]) => ({ diet_type, count }));

        const headerNames = ['nombre', 'name', 'asistente', 'email', 'telefono', 'teléfono', 'phone', 'organizaci', 'organization', 'cargo', 'vegano', 'restricci', 'restricciones', 'dietary_notes', 'observaciones', 'comentarios'];
        const restrictedRaw = queryAll(dbs, `SELECT name, email, phone, organization, vegano, COALESCE(NULLIF(restricciones,''), dietary_notes) as restriccion FROM guests WHERE ` + where + ` AND (COALESCE(NULLIF(restricciones,''), dietary_notes) IS NOT NULL AND COALESCE(NULLIF(restricciones,''), dietary_notes) != '' AND LOWER(COALESCE(NULLIF(restricciones,''), dietary_notes)) NOT IN ('ninguna','sin restricciones','no','n/a')) ORDER BY name ASC`, params, report);
        const restrictedGuests = restrictedRaw.filter(g => {
            const n = (g.name || '').toLowerCase().trim();
            return n && !headerNames.some(h => n.startsWith(h));
        });

        // v12.44.859 (10-bi): cifras a medias no se presentan como completas — si la maestra falló
        // la respuesta sería inventada → 500; si falló una BD de evento, se salta y se marca parcial.
        if (report.masterFailed) return res.status(500).json({ error: 'Estadísticas incompletas: falló la consulta a la base principal' });
        const payload = {
            total, checkedIn, pending,
            conversionRate: total > 0 ? Math.round((checkedIn / total) * 100) : 0,
            orgs: orgsCount, onsite,
            healthAlerts: health,
            flowData: mergedFlow,
            orgDistribution, genderDistribution, dietaryDistribution,
            restrictedGuests
        };
        if (report.errors.length) payload.parcial = true;
        res.json(payload);
        logPerformance('stats_event', 0, undefined, { eventId: eId });
    } catch (err) {
        logger.error('[STATS] Error:', err.message);
        res.status(500).json({ error: 'Error al obtener estadísticas' });
    }
});

// ─── DB Maintenance (C2-09) ───

router.post('/db/maintenance', authMiddleware(['ADMIN']), (req, res) => {
    try {
        const action = req.body.action || 'analyze';
        const result = {};
        if (action === 'analyze' || action === 'all') {
            db.exec("ANALYZE");
            result.analyze = 'OK';
        }
        if (action === 'integrity_check' || action === 'all') {
            const check = db.prepare("PRAGMA integrity_check").get();
            result.integrity = check ? check['integrity_check'] : 'unknown';
        }
        if (action === 'quick_optimize' || action === 'all') {
            db.exec("PRAGMA optimize");
            result.optimize = 'OK';
        }
        if (action === 'stats') {
            const pageCount = db.prepare("PRAGMA page_count").get();
            const pageSize = db.prepare("PRAGMA page_size").get();
            const tableCount = db.prepare("SELECT COUNT(*) as c FROM sqlite_master WHERE type='table'").get();
            const indexCount = db.prepare("SELECT COUNT(*) as c FROM sqlite_master WHERE type='index'").get();
            result.stats = {
                page_count: pageCount?.page_count || 0,
                page_size: pageSize?.page_size || 0,
                db_size_kb: Math.round((pageCount?.page_count || 0) * (pageSize?.page_size || 0) / 1024),
                tables: tableCount?.c || 0,
                indexes: indexCount?.c || 0
            };
        }
        if (action === 'quick_optimize' || action === 'all') {
            // Limpiar webhook logs viejos (>30 días)
            const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
            const deleted = db.prepare("DELETE FROM webhook_logs WHERE created_at < ?").run(old);
            result.clean_logs = deleted.changes + ' logs eliminados';
        }
        res.json({ success: true, action: action, result: result });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// ─── AI Reports / Insights (C4-09) ───

router.get('/reports/:eventId', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const eId = require('../utils/helpers').castId('events', req.params.eventId);
        if (!eId) return res.status(400).json({ error: 'ID inválido' });

        const event = db.prepare("SELECT name, date, location FROM events WHERE id = ?").get(eId);
        if (!event) return res.status(404).json({ error: 'Evento no encontrado' });

        const dbs = getDbsForEvent(eId);
        // v12.44.859 (10-bi): los errores de SQL se registran y quedan visibles (parcial/500)
        const report = { errors: [], masterFailed: false };
        const total = querySum(dbs, "SELECT COUNT(*) as c FROM guests WHERE event_id = ?", [eId], report);
        const checked = querySum(dbs, "SELECT COUNT(*) as c FROM guests WHERE event_id = ? AND checked_in = 1", [eId], report);
        const pending = total - checked;

        const byOrg = queryAll(dbs, "SELECT organization, COUNT(*) as c FROM guests WHERE event_id = ? AND organization IS NOT NULL AND organization != '' GROUP BY organization ORDER BY c DESC LIMIT 5", [eId], report);
        const byHour = queryAll(dbs, "SELECT strftime('%H', checkin_time) as h, COUNT(*) as c FROM guests WHERE event_id = ? AND checked_in = 1 AND checkin_time IS NOT NULL GROUP BY h ORDER BY c DESC LIMIT 3", [eId], report);
        const byDay = queryAll(dbs, "SELECT date(created_at) as d, COUNT(*) as c FROM guests WHERE event_id = ? GROUP BY d ORDER BY d ASC", [eId], report);

        const peakHour = byHour.length > 0 ? byHour[0].h + ':00' : 'N/A';
        const topOrg = byOrg.length > 0 ? byOrg[0].organization : 'N/A';
        const conversionRate = total > 0 ? Math.round((checked / total) * 100) : 0;

        const insights = [];
        if (conversionRate > 80) insights.push('✅ Excelente tasa de asistencia: ' + conversionRate + '%');
        else if (conversionRate > 60) insights.push('📊 Buena tasa de asistencia: ' + conversionRate + '%');
        else insights.push('⚠️ Baja tasa de asistencia: ' + conversionRate + '%');

        if (total > 0) insights.push('👥 Total de invitados: ' + total + ' (' + checked + ' asistieron)');
        if (peakHour !== 'N/A') insights.push('⏰ Hora pico de check-in: ' + peakHour);
        if (topOrg !== 'N/A') insights.push('🏢 Organización con más invitados: ' + topOrg);

        if (checked > 0) {
            const attendeesPerOrg = byOrg.length;
            insights.push('📋 ' + attendeesPerOrg + ' organizaciones representadas');
            if (attendeesPerOrg > 10) insights.push('🌐 Alta diversidad de organizaciones: ' + attendeesPerOrg);
        }

        if (byDay.length > 0) {
            const daysActive = byDay.length;
            insights.push('📅 Registros durante ' + daysActive + ' días');
            if (daysActive <= 1) insights.push('⚡ La mayoría se registró el mismo día');
            else if (daysActive > 7) insights.push('📆 Registros distribuidos en más de una semana');
        }

        if (pending > 0 && pending > total * 0.5) {
            insights.push('📢 ' + pending + ' invitados pendientes — considera enviar recordatorio');
        }

        // v12.44.859 (10-bi): cifras a medias no se presentan como completas (maestra → 500, BD de evento → parcial)
        if (report.masterFailed) return res.status(500).json({ error: 'Reporte incompleto: falló la consulta a la base principal' });
        const payload = {
            event: { name: event.name, date: event.date, location: event.location },
            stats: { total: total, checkedIn: checked, pending: pending, conversionRate: conversionRate },
            topOrganizations: byOrg,
            peakCheckinHour: peakHour,
            insights: insights,
            generatedAt: new Date().toISOString()
        };
        if (report.errors.length) payload.parcial = true;
        res.json(payload);
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// ─── BI Dashboard (C5-01) ───

router.get('/bi/dashboard', authMiddleware(['ADMIN']), (req, res) => {
    try {
        const period = parseInt(req.query.period) || 30;
        const since = new Date(Date.now() - period * 24 * 60 * 60 * 1000).toISOString();

        // System-wide KPIs
        const totalEvents = db.prepare("SELECT COUNT(*) as c FROM events").get().c;
        const totalUsers = db.prepare("SELECT COUNT(*) as c FROM users WHERE status = 'APPROVED'").get().c;
        // v12.44.852 (D6): los agregados de invitados se calculan sobre maestra + BDs de evento
        // v12.44.859 (10-bi): vía querySum/queryAll con dedupe — el bucle anterior contaba la maestra
        // entera y encima cada BD de evento (quien estuviera en las dos salía doble) y una BD de
        // evento rota interrumpía en silencio. Mismos campos de respuesta para el panel.
        // BLOQUE RETIRADO (v12.44.859, 10-bi): bucle por conexión sin dedupe ni registro de errores.
        //   let totalGuests = 0, totalChecked = 0;
        //   const dR = new Map(), dC = new Map(), tE = new Map(), mM = new Map(), cD = new Map(), hD = new Map();
        //   for (const conn of guestConns()) {
        //       try {
        //           totalGuests += conn.prepare("SELECT COUNT(*) as c FROM guests").get().c;
        //           totalChecked += conn.prepare("SELECT COUNT(*) as c FROM guests WHERE checked_in = 1").get().c;
        //           for (const r of conn.prepare("SELECT date(created_at) as d, COUNT(*) as c FROM guests WHERE created_at >= ? GROUP BY d").all(since)) dR.set(r.d, (dR.get(r.d) || 0) + r.c);
        //           for (const r of conn.prepare("SELECT date(checkin_time) as d, COUNT(*) as c FROM guests WHERE checked_in = 1 AND checkin_time >= ? GROUP BY d").all(since)) dC.set(r.d, (dC.get(r.d) || 0) + r.c);
        //           for (const r of conn.prepare("SELECT event_id, COUNT(*) as guests, SUM(CASE WHEN checked_in = 1 THEN 1 ELSE 0 END) as checked FROM guests GROUP BY event_id").all()) { ... tE.set ... }
        //           for (const r of conn.prepare("SELECT strftime('%Y-%m', created_at) as m, COUNT(*) as c FROM guests GROUP BY m").all()) mM.set(r.m, (mM.get(r.m) || 0) + r.c);
        //           for (const r of conn.prepare("SELECT category_id, COUNT(*) as c FROM guests WHERE category_id IS NOT NULL GROUP BY category_id").all()) cD.set(r.category_id, (cD.get(r.category_id) || 0) + r.c);
        //           for (const r of conn.prepare("SELECT strftime('%H', checkin_time) as h, COUNT(*) as c FROM guests WHERE checked_in = 1 AND checkin_time IS NOT NULL GROUP BY h").all()) hD.set(r.h, (hD.get(r.h) || 0) + r.c);
        //       } catch (e) {}
        //   }
        const report = { errors: [], masterFailed: false };
        const conns = guestConns();
        const totalGuests = querySum(conns, "SELECT COUNT(*) as c FROM guests", [], report);
        const totalChecked = querySum(conns, "SELECT COUNT(*) as c FROM guests WHERE checked_in = 1", [], report);
        const dR = new Map(), dC = new Map(), tE = new Map(), mM = new Map(), cD = new Map(), hD = new Map();
        for (const r of queryAll(conns, "SELECT date(created_at) as d, COUNT(*) as c FROM guests WHERE created_at >= ? GROUP BY d ORDER BY d", [since], report)) dR.set(r.d, (dR.get(r.d) || 0) + r.c);
        for (const r of queryAll(conns, "SELECT date(checkin_time) as d, COUNT(*) as c FROM guests WHERE checked_in = 1 AND checkin_time >= ? GROUP BY d ORDER BY d", [since], report)) dC.set(r.d, (dC.get(r.d) || 0) + r.c);
        for (const r of queryAll(conns, "SELECT event_id, COUNT(*) as guests, SUM(CASE WHEN checked_in = 1 THEN 1 ELSE 0 END) as checked FROM guests GROUP BY event_id", [], report)) {
            const prev = tE.get(r.event_id) || { guests: 0, checked: 0 };
            tE.set(r.event_id, { guests: prev.guests + r.guests, checked: prev.checked + (r.checked || 0) });
        }
        for (const r of queryAll(conns, "SELECT strftime('%Y-%m', created_at) as m, COUNT(*) as c FROM guests GROUP BY m ORDER BY m", [], report)) mM.set(r.m, (mM.get(r.m) || 0) + r.c);
        for (const r of queryAll(conns, "SELECT category_id, COUNT(*) as c FROM guests WHERE category_id IS NOT NULL GROUP BY category_id", [], report)) cD.set(r.category_id, (cD.get(r.category_id) || 0) + r.c);
        for (const r of queryAll(conns, "SELECT strftime('%H', checkin_time) as h, COUNT(*) as c FROM guests WHERE checked_in = 1 AND checkin_time IS NOT NULL GROUP BY h ORDER BY h", [], report)) hD.set(r.h, (hD.get(r.h) || 0) + r.c);
        // v12.44.859 (10-bi): si la maestra falló, las tarjetas del panel serían inventadas → 500.
        // (El panel no se cuelga: fetchAPI lanza y loadBiDashboard lo captura en consola.)
        if (report.masterFailed) return res.status(500).json({ error: 'Dashboard BI incompleto: falló la consulta a la base principal' });
        const conversionRate = totalGuests > 0 ? Math.round((totalChecked / totalGuests) * 100) : 0;
        const dailyRegs = Array.from(dR).sort(function(x, y) { return x[0] < y[0] ? -1 : 1; }).map(function(pr) { return { d: pr[0], c: pr[1] }; });
        const dailyCheckins = Array.from(dC).sort(function(x, y) { return x[0] < y[0] ? -1 : 1; }).map(function(pr) { return { d: pr[0], c: pr[1] }; });
        const evInfo = new Map(db.prepare("SELECT id, name, date FROM events").all().map(function(e) { return [e.id, e]; }));
        const topEvents = Array.from(tE).sort(function(x, y) { return y[1].guests - x[1].guests; }).slice(0, 10).map(function(pr) { const e = evInfo.get(pr[0]) || {}; return { id: pr[0], name: e.name || 'Evento', date: e.date || null, guests: pr[1].guests, checked: pr[1].checked }; });
        const monthly = Array.from(mM).sort(function(x, y) { return x[0] < y[0] ? -1 : 1; }).slice(0, 12).map(function(pr) { return { m: pr[0], c: pr[1] }; });
        const catNames = new Map(db.prepare("SELECT id, name FROM guest_categories").all().map(function(c) { return [c.id, c]; }));
        const catDist = Array.from(cD).sort(function(x, y) { return y[1] - x[1]; }).slice(0, 10).map(function(pr) { const c = catNames.get(pr[0]); return { name: c ? c.name : 'Sin categoría', count: pr[1] }; });
        const hourlyDist = Array.from(hD).sort(function(x, y) { return x[0] < y[0] ? -1 : 1; }).map(function(pr) { return { h: pr[0], c: pr[1] }; });

        // Category distribution

        // Revenue stats (completed transactions)
        const revenue = db.prepare("SELECT SUM(amount) as total, COUNT(*) as txns, AVG(amount) as avg FROM transactions WHERE status = 'completed'").get();
        const revenueByMonth = db.prepare("SELECT strftime('%Y-%m', completed_at) as m, SUM(amount) as total, COUNT(*) as txns FROM transactions WHERE status = 'completed' AND completed_at >= ? GROUP BY m ORDER BY m ASC").all(since);

        // Hourly check-in distribution

        // Polls stats (C11-01)
        const totalPolls = db.prepare("SELECT COUNT(*) as c FROM polls").get().c;
        const totalVotes = db.prepare("SELECT COUNT(*) as c FROM poll_votes").get().c;
        // Networking stats (C11-04)
        const totalConnections = db.prepare("SELECT COUNT(*) as c FROM networking_connections").get().c;
        // Certificates stats (C11-08)
        const totalCerts = db.prepare("SELECT COUNT(*) as c FROM guest_certificates").get().c;

        const biPayload = {
            system: { totalEvents, totalGuests, totalChecked, totalUsers, conversionRate },
            gamification: { totalPolls, totalVotes, totalConnections, totalCerts },
            trends: { dailyRegistrations: dailyRegs, dailyCheckins: dailyCheckins },
            topEvents,
            monthly,
            categoryDistribution: catDist,
            revenue: { total: revenue?.total || 0, count: revenue?.txns || 0, average: revenue?.avg || 0 },
            revenueByMonth,
            hourlyDistribution: hourlyDist,
            period,
            generatedAt: new Date().toISOString()
        };
        // v12.44.859 (10-bi): una BD de evento omitida no tumba el panel, pero se avisa.
        if (report.errors.length) biPayload.parcial = true;
        res.json(biPayload);
    } catch(err) { logger.error('[BI] Error:', err.message); res.status(500).json({ error: err.message }); }
});

// ─── Export BI (C5-02) ───
// v12.44.859 (10-bi): suma maestra + BDs de evento sin contar dos veces (antes solo miraba la
// maestra: los invitados de eventos con BD propia no existían para el export). El CSV neutraliza
// las celdas con datos del usuario (nombres de evento) vía csvField de
// src/utils/csv-safe.js (M8: Excel ejecuta como fórmula lo que empieza por =, +, -, @, tab o salto).
// Solo cifras: no lleva datos personales de asistentes.

router.get('/bi/export/:format', authMiddleware(['ADMIN']), (req, res) => {
    try {
        const format = req.params.format || 'json';
        const period = parseInt(req.query.period) || 30;
        const since = new Date(Date.now() - period * 24 * 60 * 60 * 1000).toISOString();

        // BLOQUE RETIRADO (v12.44.859, 10-bi): consultas solo contra la maestra y CSV sin csvField.
        //   const data = {
        //       generatedAt: new Date().toISOString(),
        //       period: period + 'd',
        //       system: {
        //           events: db.prepare("SELECT COUNT(*) as c FROM events").get().c,
        //           guests: db.prepare("SELECT COUNT(*) as c FROM guests").get().c,
        //           checkedIn: db.prepare("SELECT COUNT(*) as c FROM guests WHERE checked_in = 1").get().c,
        //           users: db.prepare("SELECT COUNT(*) as c FROM users WHERE status = 'APPROVED'").get().c
        //       },
        //       trends: db.prepare("SELECT date(created_at) as date, COUNT(*) as count FROM guests WHERE created_at >= ? GROUP BY date ORDER BY date").all(since),
        //       topEvents: db.prepare("SELECT e.name, COUNT(g.id) as guests FROM events e LEFT JOIN guests g ON g.event_id = e.id GROUP BY e.id ORDER BY guests DESC LIMIT 10").all(),
        //       monthly: db.prepare("SELECT strftime('%Y-%m', created_at) as month, COUNT(*) as count FROM guests GROUP BY month ORDER BY month LIMIT 12").all()
        //   };
        const report = { errors: [], masterFailed: false };
        const conns = guestConns();

        const trendsMap = new Map();
        for (const r of queryAll(conns, "SELECT date(created_at) as date, COUNT(*) as count FROM guests WHERE created_at >= ? GROUP BY date ORDER BY date", [since], report)) trendsMap.set(r.date, (trendsMap.get(r.date) || 0) + r.count);
        const trends = Array.from(trendsMap).sort(function(a, b) { return a[0] < b[0] ? -1 : 1; }).map(function(p) { return { date: p[0], count: p[1] }; });

        const evCountMap = new Map();
        for (const r of queryAll(conns, "SELECT event_id, COUNT(*) as guests FROM guests GROUP BY event_id", [], report)) evCountMap.set(r.event_id, (evCountMap.get(r.event_id) || 0) + r.guests);
        const evNames = new Map(db.prepare("SELECT id, name FROM events").all().map(function(e) { return [e.id, e]; }));
        const topEvents = Array.from(evCountMap).sort(function(a, b) { return b[1] - a[1]; }).slice(0, 10).map(function(p) { const e = evNames.get(p[0]) || {}; return { name: e.name || 'Evento', guests: p[1] }; });

        const monthMap = new Map();
        for (const r of queryAll(conns, "SELECT strftime('%Y-%m', created_at) as month, COUNT(*) as count FROM guests GROUP BY month ORDER BY month", [], report)) monthMap.set(r.month, (monthMap.get(r.month) || 0) + r.count);
        const monthly = Array.from(monthMap).sort(function(a, b) { return a[0] < b[0] ? -1 : 1; }).slice(0, 12).map(function(p) { return { month: p[0], count: p[1] }; });

        // v12.44.859 (integración, minimización de datos): este export lleva CIFRAS. La sección de
        // «registros del periodo» (nombre de cada invitado) la añadió el paquete 10-bi y se retira:
        // un export de métricas no es el sitio para soltar datos personales, y antes no los llevaba.
        // BLOQUE RETIRADO (v12.44.859, integración): lista de invitados del periodo en el CSV
        // const CSV_GUESTS_MAX = 200;
        // const recentGuests = queryAll(conns, "SELECT name, event_id, checked_in FROM guests WHERE created_at >= ? ORDER BY created_at LIMIT ?", [since, CSV_GUESTS_MAX], report);

        // v12.44.859 (10-bi): si la maestra falló, el export sería mentira → 500 con mensaje claro.
        if (report.masterFailed) return res.status(500).json({ error: 'Export BI incompleto: falló la consulta a la base principal' });

        const data = {
            generatedAt: new Date().toISOString(),
            period: period + 'd',
            system: {
                events: db.prepare("SELECT COUNT(*) as c FROM events").get().c,
                guests: querySum(conns, "SELECT COUNT(*) as c FROM guests", [], report),
                checkedIn: querySum(conns, "SELECT COUNT(*) as c FROM guests WHERE checked_in = 1", [], report),
                users: db.prepare("SELECT COUNT(*) as c FROM users WHERE status = 'APPROVED'").get().c
            },
            trends: trends,
            topEvents: topEvents,
            monthly: monthly
        };
        // v12.44.859 (10-bi): una BD de evento omitida no tumba el export, pero se avisa.
        if (report.errors.length) data.parcial = true;

        if (format === 'csv') {
            const { csvField } = require('../utils/csv-safe');
            let csv = 'Metrica,Valor\n';
            csv += 'Eventos,' + data.system.events + '\nInvitados,' + data.system.guests + '\nCheck-in,' + data.system.checkedIn + '\nUsuarios,' + data.system.users + '\n\nFecha,Registros\n';
            data.trends.forEach(function(t) { csv += csvField(t.date) + ',' + csvField(t.count) + '\n'; });
            csv += '\nEvento,Invitados\n';
            data.topEvents.forEach(function(t) { csv += csvField(t.name) + ',' + csvField(t.guests) + '\n'; });
            // BLOQUE RETIRADO (v12.44.859, integración): sección con los nombres de los invitados
            // csv += '\nNombre,Evento,Check-in\n';
            // recentGuests.forEach(function(g) { const e = evNames.get(g.event_id) || {}; csv += csvField(g.name) + ',' + csvField(e.name || '') + ',' + csvField(g.checked_in) + '\n'; });
            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', 'attachment; filename=bi_export.csv');
            res.send(csv);
        } else {
            res.json(data);
        }
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// ─── Trends comparison (C5-03) ───
router.get('/bi/trends', authMiddleware(['ADMIN']), (req, res) => {
    try {
        const compare = req.query.compare ? parseInt(req.query.compare) : 30;
        const current = req.query.period ? parseInt(req.query.period) : 30;
        const now = Date.now();

        const currentPeriod = new Date(now - current * 86400000).toISOString();
        const prevPeriod = new Date(now - (current + compare) * 86400000).toISOString();

        // BLOQUE RETIRADO (v12.44.859, 10-bi): solo miraba la maestra — los invitados de eventos con
        // BD propia (todos, según el montaje actual) no existían para esta ruta.
        //   const currentGuests = db.prepare("SELECT COUNT(*) as c FROM guests WHERE created_at >= ?").get(currentPeriod).c;
        //   const prevGuests = db.prepare("SELECT COUNT(*) as c FROM guests WHERE created_at >= ? AND created_at < ?").get(prevPeriod, currentPeriod).c;
        //   const currentChecked = db.prepare("SELECT COUNT(*) as c FROM guests WHERE checked_in = 1 AND checkin_time >= ?").get(currentPeriod).c;
        //   const prevChecked = db.prepare("SELECT COUNT(*) as c FROM guests WHERE checked_in = 1 AND checkin_time >= ? AND checkin_time < ?").get(prevPeriod, currentPeriod).c;
        // v12.44.859 (10-bi): maestra + BDs de evento sin contar dos veces (dedupe), con errores
        // registrados y marca parcial si una BD de evento se omite.
        const report = { errors: [], masterFailed: false };
        const conns = guestConns();
        const currentGuests = querySum(conns, "SELECT COUNT(*) as c FROM guests WHERE created_at >= ?", [currentPeriod], report);
        const prevGuests = querySum(conns, "SELECT COUNT(*) as c FROM guests WHERE created_at >= ? AND created_at < ?", [prevPeriod, currentPeriod], report);
        const currentChecked = querySum(conns, "SELECT COUNT(*) as c FROM guests WHERE checked_in = 1 AND checkin_time >= ?", [currentPeriod], report);
        const prevChecked = querySum(conns, "SELECT COUNT(*) as c FROM guests WHERE checked_in = 1 AND checkin_time >= ? AND checkin_time < ?", [prevPeriod, currentPeriod], report);
        // v12.44.859 (10-bi): si la maestra falló, el comparativo sería inventado → 500 con mensaje
        // claro. (El panel no se cuelga: la llamada a /bi/trends está en su propio try/catch.)
        if (report.masterFailed) return res.status(500).json({ error: 'Tendencias incompletas: falló la consulta a la base principal' });

        const calcGrowth = function(curr, prev) { return prev > 0 ? Math.round(((curr - prev) / prev) * 100) : curr > 0 ? 100 : 0; };

        const payload = {
            current: { guests: currentGuests, checkedIn: currentChecked },
            previous: { guests: prevGuests, checkedIn: prevChecked },
            growth: { guests: calcGrowth(currentGuests, prevGuests), checkedIn: calcGrowth(currentChecked, prevChecked) },
            currentPeriod: current + 'd',
            comparePeriod: compare + 'd'
        };
        // v12.44.859 (10-bi): una BD de evento omitida no tumba la estadística, pero se avisa.
        if (report.errors.length) payload.parcial = true;
        res.json(payload);
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// ─── Health dashboard (C5-10) ───
router.get('/health/system', authMiddleware(['ADMIN']), (req, res) => {
    try {
        let dbSize = 0;
        try { const size = db.prepare("PRAGMA page_count").get(); const page = db.prepare("PRAGMA page_size").get(); dbSize = (size?.page_count || 0) * (page?.page_size || 0); } catch(e) {}
        const uptime = process.uptime();
        const mem = process.memoryUsage();
        const eventCount = db.prepare("SELECT COUNT(*) as c FROM events").get().c;
        const guestCount = db.prepare("SELECT COUNT(*) as c FROM guests").get().c;
        const userCount = db.prepare("SELECT COUNT(*) as c FROM users").get().c;

        res.json({
            status: 'ok',
            uptime: Math.floor(uptime / 3600) + 'h ' + Math.floor((uptime % 3600) / 60) + 'm',
            uptimeSeconds: uptime,
            database: { sizeBytes: dbSize, sizeMB: Math.round(dbSize / (1024 * 1024) * 100) / 100, events: eventCount, guests: guestCount, users: userCount },
            memory: { rss: Math.round(mem.rss / 1024 / 1024) + 'MB', heap: Math.round(mem.heapUsed / 1024 / 1024) + 'MB' },
            node: process.version,
            platform: process.platform,
            timestamp: new Date().toISOString()
        });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// ─── Real-time Metrics (Monitoring) ───
router.get('/metrics', authMiddleware(['ADMIN']), requestCounterMiddleware, (req, res) => {
    try {
        // Uptime
        const uptimeSeconds = Math.floor(process.uptime());

        // Memory
        const mem = process.memoryUsage();

        // CPU
        const cpu = process.cpuUsage();

        // Requests per minute (from timestamps in last 60s)
        const now = Date.now();
        while (requestTimestamps.length > 0 && requestTimestamps[0] < now - 60000) {
            requestTimestamps.shift();
        }
        const requestsPerMinute = requestTimestamps.length;

        // DB size via PRAGMA
        let dbSize = '0KB';
        try {
            const pageCount = db.prepare('PRAGMA page_count').get();
            const pageSize = db.prepare('PRAGMA page_size').get();
            const sizeBytes = (pageCount?.page_count || 0) * (pageSize?.page_size || 0);
            if (sizeBytes >= 1048576) {
                dbSize = (sizeBytes / 1048576).toFixed(1) + 'MB';
            } else if (sizeBytes >= 1024) {
                dbSize = Math.round(sizeBytes / 1024) + 'KB';
            } else {
                dbSize = sizeBytes + 'B';
            }
        } catch (e) {}

        // Backup info
        const BACKUP_DIR = process.env.DATA_PATH
            ? path.join(process.env.DATA_PATH, 'system', 'backups')
            : path.join(__dirname, '../../data/system/backups');

        let backupCount = 0;
        let lastBackup = null;
        try {
            if (fs.existsSync(BACKUP_DIR)) {
                const files = fs.readdirSync(BACKUP_DIR)
                    .filter(f => f.startsWith('check_app_backup_') && f.endsWith('.db'));
                backupCount = files.length;
                if (files.length > 0) {
                    const sorted = files.sort().reverse();
                    const latestPath = path.join(BACKUP_DIR, sorted[0]);
                    const stat = fs.statSync(latestPath);
                    lastBackup = stat.mtime.toISOString();
                }
            }
        } catch (e) {}

        res.json({
            uptime: uptimeSeconds,
            memory: {
                rss: mem.rss,
                heapUsed: mem.heapUsed,
                heapTotal: mem.heapTotal
            },
            cpu: {
                user: cpu.user,
                system: cpu.system
            },
            activeConnections,
            totalRequests,
            requestsPerMinute,
            dbSize,
            backupCount,
            lastBackup
        });
    } catch (err) {
        logger.error('[METRICS] Error:', err.message);
        res.status(500).json({ error: 'Error al obtener métricas' });
    }
});

// ─── Performance logs (C7-01) ───
router.get('/performance/logs', authMiddleware(['ADMIN']), (req, res) => {
    try {
        const limit = Math.min(parseInt(req.query.limit) || 100, 500);
        const logs = db.prepare("SELECT * FROM performance_logs ORDER BY created_at DESC LIMIT ?").all(limit);
        res.json(logs);
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// ─── Backup (C5-11) ───
router.post('/system/backup', authMiddleware(['ADMIN']), async (req, res) => {
    try {
        const { createBackup } = require('../utils/webhooks');
        const result = await createBackup();
        if (result.success) res.json({ success: true, file: result.file, size: result.size });
        else res.status(500).json({ error: result.error });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
module.exports.requestCounterMiddleware = requestCounterMiddleware;
// v12.44.859 (auditoría 2026-12-28, 10-bi): exportados para reuso — /api/v1/analytics en
// apikeys.routes.js suma con los mismos ayudantes (una sola implementación del recorrido de bases)
// y la prueba tests/hardening-bi-2026-12-30.test.js los cubre a nivel de unidad.
module.exports.guestConns = guestConns;
module.exports.queryAll = queryAll;
module.exports.querySum = querySum;