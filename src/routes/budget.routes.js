/**
 * Budget Routes (v12.44.777)
 * CRUD + Charts data + Export CSV + Category summaries
 */
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../../database');
const { authMiddleware } = require('../middleware/auth');
// v12.44.859 (auditoría 2026-12-28, M8): csvField neutraliza fórmulas CSV y entrecomilla
const { csvField } = require('../utils/csv-safe');

const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');

// GET /api/events/:eventId/budget — List items with summary
router.get('/events/:eventId/budget', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        const items = db.prepare("SELECT * FROM budgets WHERE event_id = ? ORDER BY category ASC, created_at DESC").all(req.params.eventId);
        const total = items.reduce(function(sum, i) { return sum + (parseFloat(i.amount) || 0); }, 0);
        
        // Category breakdown
        const categories = {};
        items.forEach(function(i) {
            const cat = i.category || 'general';
            if (!categories[cat]) categories[cat] = { total: 0, count: 0, items: [] };
            categories[cat].total += parseFloat(i.amount) || 0;
            categories[cat].count++;
        });
        
        res.json({ 
            items: items, 
            total: total, 
            count: items.length,
            categories: categories,
            currency: req.query.currency || 'USD'
        });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// GET /api/events/:eventId/budget/stats — Chart data
// B3 (v12.44.793): P&L — ingresos reales (transacciones) + gastos presupuestados
router.get('/events/:eventId/budget/summary', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        const eId = req.params.eventId;
        let income = 0, txCount = 0;
        try {
            const row = db.prepare("SELECT COALESCE(SUM(amount),0) as total, COUNT(*) as c FROM transactions WHERE event_id = ? AND status IN ('completed','succeeded')").get(eId);
            income = row.total || 0; txCount = row.c || 0;
        } catch (_) {}
        const expenses = db.prepare("SELECT COALESCE(SUM(amount),0) as total FROM budgets WHERE event_id = ?").get(eId).total || 0;
        res.json({
            income: Math.round(income * 100) / 100,
            expenses: Math.round(expenses * 100) / 100,
            balance: Math.round((income - expenses) * 100) / 100,
            transactions: txCount
        });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/events/:eventId/budget/stats', authMiddleware(['ADMIN', 'PRODUCTOR', 'ORGANIZER']), requireEventAccess(), (req, res) => {
    try {
        const items = db.prepare("SELECT * FROM budgets WHERE event_id = ?").all(req.params.eventId);
        const total = items.reduce(function(sum, i) { return sum + (parseFloat(i.amount) || 0); }, 0);
        
        // Category breakdown for pie chart
        const categoryMap = {};
        items.forEach(function(i) {
            const cat = i.category || 'general';
            categoryMap[cat] = (categoryMap[cat] || 0) + (parseFloat(i.amount) || 0);
        });
        const categoryData = Object.entries(categoryMap).map(function(e) { 
            return { category: e[0], amount: e[1], percentage: total > 0 ? Math.round((e[1] / total) * 100) : 0 }; 
        }).sort(function(a, b) { return b.amount - a.amount; });
        
        // Monthly trend
        const monthlyMap = {};
        items.forEach(function(i) {
            const month = (i.created_at || '').substring(0, 7);
            if (month) {
                monthlyMap[month] = (monthlyMap[month] || 0) + (parseFloat(i.amount) || 0);
            }
        });
        const monthlyTrend = Object.entries(monthlyMap).map(function(e) { return { month: e[0], amount: e[1] }; });
        
        // Top 5 items
        const topItems = items.slice().sort(function(a, b) { return (parseFloat(b.amount) || 0) - (parseFloat(a.amount) || 0); }).slice(0, 5);
        
        res.json({
            total: total,
            count: items.length,
            average: items.length > 0 ? Math.round(total / items.length) : 0,
            categoryBreakdown: categoryData,
            monthlyTrend: monthlyTrend,
            topItems: topItems
        });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// GET /api/events/:eventId/budget/export — Export as CSV
router.get('/events/:eventId/budget/export', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const items = db.prepare("SELECT * FROM budgets WHERE event_id = ? ORDER BY category ASC, created_at DESC").all(req.params.eventId);
        const total = items.reduce(function(sum, i) { return sum + (parseFloat(i.amount) || 0); }, 0);
        
        // CSV format
        // BLOQUE RETIRADO (v12.44.859, M8): el entrecomillado casero `"…"` con `""` interno NO
        // neutralizaba fórmulas (un concepto o nota que empieza por "= + - @" se ejecutaba en
        // Excel). Cada celda pasa por csvField (src/utils/csv-safe.js). Original conservado:
        // let csv = 'Concept,Amount,Category,Notes,Created\n';
        // items.forEach(function(i) {
        //     csv += '"' + (i.concept || '').replace(/"/g, '""') + '",' +
        //            (parseFloat(i.amount) || 0) + ',' +
        //            '"' + (i.category || 'general') + '",' +
        //            '"' + (i.notes || '').replace(/"/g, '""') + '",' +
        //            '"' + (i.created_at || '') + '"\n';
        // });
        let csv = 'Concept,Amount,Category,Notes,Created\n';
        items.forEach(function(i) {
            csv += csvField(i.concept || '') + ',' +
                   csvField(parseFloat(i.amount) || 0) + ',' +
                   csvField(i.category || 'general') + ',' +
                   csvField(i.notes || '') + ',' +
                   csvField(i.created_at || '') + '\n';
        });
        csv += '\nTOTAL,' + total + ',,,""\n';
        
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename=budget-' + req.params.eventId + '.csv');
        res.send(csv);
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// POST /api/events/:eventId/budget — Create item
router.post('/events/:eventId/budget', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const { concept, amount, category, notes } = req.body;
        if (!concept || amount === undefined) return res.status(400).json({ error: 'Concepto y monto requeridos' });
        const id = uuidv4();
        db.prepare("INSERT INTO budgets (id, event_id, concept, amount, category, notes) VALUES (?, ?, ?, ?, ?, ?)").run(id, req.params.eventId, concept, parseFloat(amount) || 0, category || 'general', notes || '');
        res.json({ success: true, id: id });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// PUT /api/events/:eventId/budget/:itemId — Update item
router.put('/events/:eventId/budget/:itemId', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        const { concept, amount, category, notes } = req.body;
        db.prepare("UPDATE budgets SET concept = COALESCE(?, concept), amount = COALESCE(?, amount), category = COALESCE(?, category), notes = COALESCE(?, notes) WHERE id = ? AND event_id = ?").run(
            concept || null, amount !== undefined ? parseFloat(amount) : null, category || null, notes !== undefined ? notes : null, req.params.itemId, req.params.eventId
        );
        res.json({ success: true });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

// DELETE /api/events/:eventId/budget/:itemId — Delete item
router.delete('/events/:eventId/budget/:itemId', authMiddleware(['ADMIN', 'PRODUCTOR']), requireEventAccess(), (req, res) => {
    try {
        db.prepare("DELETE FROM budgets WHERE id = ? AND event_id = ?").run(req.params.itemId, req.params.eventId);
        res.json({ success: true });
    } catch(err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
