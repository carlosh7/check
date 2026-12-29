/**
 * Rutas de Clientes
 */

const express = require('express');
const { z } = require('zod');
const { db } = require('../../database');
const { getValidId, castId, getProducerGroups } = require('../utils/helpers');
const { authMiddleware } = require('../middleware/auth');

const logger = require("../utils/logger");
const router = express.Router();
// v12.44.848 (auditoría 2026-11-25, S11): control de acceso al evento en las rutas con :eventId
const { requireEventAccess } = require('../middleware/event-access');

// v12.44.857 (auditoría 2026-12-28, R2-clientes): las rutas por id (:id) devolvían o modificaban
// CUALQUIER cliente aunque el solicitante no pudiera verlo; solo el listado GET / filtraba.
// Este helper aplica EL MISMO filtro del listado (asignación directa vía client_users;
// ADMIN ve todo) para que el acceso por id no revele clientes ajenos. Es un helper NUEVO
// añadido al lado: no reemplaza ninguna función existente.
function puedeVerCliente(req, clientId) {
    if (req.userRole === 'ADMIN') return true;
    const asignado = db.prepare("SELECT 1 FROM client_users WHERE client_id = ? AND user_id = ?").get(clientId, req.userId);
    return !!asignado;
}

// ============================================================================
// RUTAS ESPECÍFICAS (sin parámetros dinámicos) - deben ir PRIMERO
// ============================================================================

// Obtener todos los clientes (filtrados por empresa para no-admin)
router.get('/', authMiddleware(), (req, res) => {
    let query = `
        SELECT c.*, g.name as company_name,
            (SELECT COUNT(*) FROM client_events WHERE client_id = c.id) as event_count
        FROM clients c
        LEFT JOIN groups g ON c.group_id = g.id
    `;
    
    const params = [];
    
    if (req.userRole !== 'ADMIN') {
        // Staff solo ve clientes asignados a través de client_users
        const assignedClients = db.prepare("SELECT client_id FROM client_users WHERE user_id = ?").all(req.userId).map(c => c.client_id);
        
        if (assignedClients.length === 0) {
            return res.json([]);
        }
        
        const placeholders = assignedClients.map(() => '?').join(',');
        query += ` WHERE c.id IN (${placeholders})`;
        params.push(...assignedClients);
    }
    
    query += " ORDER BY c.created_at DESC";
    
    const clients = db.prepare(query).all(...params);
    
    // Poblar events y staff para cada cliente
    const clientsWithDetails = clients.map(c => {
        const events = db.prepare(`
            SELECT e.* FROM events e
            JOIN client_events ce ON e.id = ce.event_id
            WHERE ce.client_id = ?
        `).all(c.id);
        
        const staff = db.prepare(`
            SELECT u.id, u.username, u.display_name, u.role, cu.created_at
            FROM users u
            JOIN client_users cu ON u.id = cu.user_id
            WHERE cu.client_id = ?
        `).all(c.id);
        
        return { ...c, events, staff };
    });
    
    res.json(clientsWithDetails);
});

// Schemas de validación
const createClientSchema = z.object({
    name: z.string().min(1, 'Nombre requerido').max(200),
    email: z.string().email('Email inválido').optional().or(z.literal('')),
    phone: z.string().max(30).optional(),
    group_id: z.string().min(1, 'Empresa requerida')
});

const updateClientSchema = z.object({
    name: z.string().min(1).max(200).optional(),
    email: z.string().email('Email inválido').optional().or(z.literal('')),
    phone: z.string().max(30).optional(),
    group_id: z.union([z.string(), z.number()]).optional().nullable(),
    status: z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED']).optional()
});

// Crear cliente
router.post('/', authMiddleware(['ADMIN', 'PRODUCTOR', 'LOGISTICO', 'STAFF']), (req, res) => {
    const result = createClientSchema.safeParse(req.body);
    if (!result.success) {
        return res.status(400).json({ errors: result.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) });
    }
    const { name, email, phone, group_id } = result.data;
    // v12.44.857 (auditoría 2026-12-28, R2-clientes): mismo criterio que la importación (canUseGroup):
    // un usuario que no es ADMIN no puede crear clientes dentro de una empresa a la que no pertenece.
    if (group_id && req.userRole !== 'ADMIN') {
        const grupos = getProducerGroups(req.userId).map(String);
        if (!grupos.includes(String(group_id))) {
            return res.status(403).json({ error: 'No puedes crear clientes en una empresa a la que no perteneces' });
        }
    }
    
    const id = getValidId('clients');
    db.prepare(`
        INSERT INTO clients (id, name, email, phone, group_id, status, created_at, created_by)
        VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
    `).run(id, name, email || '', phone || '', group_id, new Date().toISOString(), req.userId);
    // v12.44.857 (hallazgo al integrar R2-clientes): la lista y las rutas por id solo muestran los
    // clientes asignados en client_users, y al crear nadie asignaba al creador — un usuario que no
    // es ADMIN creaba un cliente que después no veía ni podía editar. Ahora el creador queda asignado.
    if (req.userRole !== 'ADMIN') {
        db.prepare("INSERT OR IGNORE INTO client_users (id, client_id, user_id, created_at) VALUES (?, ?, ?, ?)")
          .run(getValidId('client_users'), id, req.userId, new Date().toISOString());
    }
    
    res.json({ success: true, clientId: id });
});

// Asignar clientes a una empresa (cambiar group_id) - ruta ESPECÍFICA
router.put('/assign-to-company', authMiddleware(['ADMIN']), (req, res) => {
    const { client_ids, group_id } = req.body;
    
    if (!client_ids || !Array.isArray(client_ids) || client_ids.length === 0) {
        return res.status(400).json({ error: 'Se requiere un array de client_ids' });
    }
    
    if (!group_id) {
        return res.status(400).json({ error: 'Se requiere group_id' });
    }
    
    const stmt = db.prepare("UPDATE clients SET group_id = ? WHERE id = ?");
    for (const clientId of client_ids) {
        stmt.run(group_id, castId('clients', clientId));
    }
    
    res.json({ success: true });
});

// Desasignar cliente de empresa (group_id = '') - ruta ESPECÍFICA
router.put('/unassign-from-company', authMiddleware(['ADMIN']), (req, res) => {
    try {
        const { client_ids } = req.body;
        
        if (!client_ids || !Array.isArray(client_ids) || client_ids.length === 0) {
            return res.status(400).json({ error: 'Se requiere un array de client_ids' });
        }
        
        const stmt = db.prepare("UPDATE clients SET group_id = NULL WHERE id = ?");
        for (const clientId of client_ids) {
            stmt.run(castId('clients', clientId));
        }
        
        res.json({ success: true });
    } catch (err) {
        logger.error('[ERROR] unassign-from-company:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ============================================================================
// RUTAS CON PARÁMETROS DINÁMICOS (:id) - van DESPUÉS de las específicas
// ============================================================================

// Obtener un cliente específico con sus eventos
// v12.44.857 (auditoría 2026-12-28, R2-clientes): ahora valida el formato del id (400) y aplica
// el mismo filtro de dueño del listado GET / (client_users): si el cliente no es visible para el
// solicitante responde 404 (no 403) para no revelar que el cliente existe. ADMIN sin cambios.
router.get('/:id', authMiddleware(), (req, res) => {
    const clientId = castId('clients', req.params.id);
    if (!clientId) return res.status(400).json({ error: 'ID de cliente inválido' });
    if (!puedeVerCliente(req, clientId)) return res.status(404).json({ error: 'Cliente no encontrado' });

    const client = db.prepare(`
        SELECT c.*, g.name as group_name
        FROM clients c
        LEFT JOIN groups g ON c.group_id = g.id
        WHERE c.id = ?
    `).get(clientId);

    if (!client) {
        return res.status(404).json({ error: 'Cliente no encontrado' });
    }

    // Obtener eventos del cliente
    const events = db.prepare(`
        SELECT e.* FROM events e
        JOIN client_events ce ON e.id = ce.event_id
        WHERE ce.client_id = ?
    `).all(clientId);

    // Obtener staff asignado al cliente
    const staff = db.prepare(`
        SELECT u.id, u.username, u.display_name, u.role, cu.created_at
        FROM users u
        JOIN client_users cu ON u.id = cu.user_id
        WHERE cu.client_id = ?
    `).all(clientId);

    res.json({ ...client, events, staff });
});

// v12.44.857 (auditoría 2026-12-28, R2-clientes): handler original de GET /:id, SIN filtro de
// dueño ni validación de formato (permitía leer cualquier cliente con solo conocer su id).
// Se conserva sin montar (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function getClientLegacy(req, res) {
    const clientId = castId('clients', req.params.id);

    const client = db.prepare(`
        SELECT c.*, g.name as group_name
        FROM clients c
        LEFT JOIN groups g ON c.group_id = g.id
        WHERE c.id = ?
    `).get(clientId);

    if (!client) {
        return res.status(404).json({ error: 'Cliente no encontrado' });
    }

    // Obtener eventos del cliente
    const events = db.prepare(`
        SELECT e.* FROM events e
        JOIN client_events ce ON e.id = ce.event_id
        WHERE ce.client_id = ?
    `).all(clientId);

    // Obtener staff asignado al cliente
    const staff = db.prepare(`
        SELECT u.id, u.username, u.display_name, u.role, cu.created_at
        FROM users u
        JOIN client_users cu ON u.id = cu.user_id
        WHERE cu.client_id = ?
    `).all(clientId);

    res.json({ ...client, events, staff });
}

// Actualizar cliente
// v12.44.857 (auditoría 2026-12-28, R2-clientes): valida formato del id (400) y exige que el
// solicitante pueda ver el cliente (mismo filtro del listado); en caso contrario 404 para no
// revelar su existencia. ADMIN sin cambios.
router.put('/:id', authMiddleware(['ADMIN', 'PRODUCTOR', 'LOGISTICO', 'STAFF']), (req, res) => {
    const result = updateClientSchema.safeParse(req.body);
    if (!result.success) {
        return res.status(400).json({ errors: result.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) });
    }
    const clientId = castId('clients', req.params.id);
    if (!clientId) return res.status(400).json({ error: 'ID de cliente inválido' });
    if (!puedeVerCliente(req, clientId)) return res.status(404).json({ error: 'Cliente no encontrado' });
    const { name, email, phone, group_id, status } = result.data;

    const updates = [];
    const values = [];
    if (name !== undefined) { updates.push('name = ?'); values.push(name); }
    if (email !== undefined) { updates.push('email = ?'); values.push(email); }
    if (phone !== undefined) { updates.push('phone = ?'); values.push(phone); }
    if (group_id !== undefined) { updates.push('group_id = ?'); values.push(group_id); }
    if (status !== undefined) { updates.push('status = ?'); values.push(status); }

    if (updates.length > 0) {
        values.push(clientId);
        db.prepare(`UPDATE clients SET ${updates.join(', ')} WHERE id = ?`).run(...values);
    }

    res.json({ success: true });
});

// v12.44.857 (auditoría 2026-12-28, R2-clientes): handler original de PUT /:id, SIN filtro de
// dueño (cualquier PRODUCTOR/LOGISTICO/STAFF autenticado podía modificar cualquier cliente).
// Se conserva sin montar (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function updateClientLegacy(req, res) {
    const result = updateClientSchema.safeParse(req.body);
    if (!result.success) {
        return res.status(400).json({ errors: result.error.issues.map(e => `${e.path.join('.')}: ${e.message}`) });
    }
    const clientId = castId('clients', req.params.id);
    const { name, email, phone, group_id, status } = result.data;

    const updates = [];
    const values = [];
    if (name !== undefined) { updates.push('name = ?'); values.push(name); }
    if (email !== undefined) { updates.push('email = ?'); values.push(email); }
    if (phone !== undefined) { updates.push('phone = ?'); values.push(phone); }
    if (group_id !== undefined) { updates.push('group_id = ?'); values.push(group_id); }
    if (status !== undefined) { updates.push('status = ?'); values.push(status); }

    if (updates.length > 0) {
        values.push(clientId);
        db.prepare(`UPDATE clients SET ${updates.join(', ')} WHERE id = ?`).run(...values);
    }

    res.json({ success: true });
}

// Eliminar cliente
router.delete('/:id', authMiddleware(['ADMIN']), (req, res) => {
    const clientId = castId('clients', req.params.id);
    
    // Eliminar relaciones
    db.prepare("DELETE FROM client_events WHERE client_id = ?").run(clientId);
    db.prepare("DELETE FROM client_users WHERE client_id = ?").run(clientId);
    db.prepare("DELETE FROM clients WHERE id = ?").run(clientId);
    
    res.json({ success: true });
});

// Asignar eventos a cliente (reemplazar todos)
// v12.44.857 (auditoría 2026-12-28, R2-clientes): valida formato del id (400) y aplica el filtro
// de dueño del listado (404 si el cliente no es visible para el solicitante). ADMIN sin cambios.
router.put('/:id/events', authMiddleware(['ADMIN', 'PRODUCTOR', 'LOGISTICO']), (req, res) => {
    const clientId = castId('clients', req.params.id);
    if (!clientId) return res.status(400).json({ error: 'ID de cliente inválido' });
    if (!puedeVerCliente(req, clientId)) return res.status(404).json({ error: 'Cliente no encontrado' });
    const { events } = req.body;

    // Eliminar eventos actuales del cliente
    db.prepare("DELETE FROM client_events WHERE client_id = ?").run(clientId);

    // Asignar nuevos eventos
    if (events && Array.isArray(events)) {
        const stmt = db.prepare("INSERT INTO client_events (id, client_id, event_id, created_at) VALUES (?, ?, ?, ?)");
        for (const eventId of events) {
            stmt.run(getValidId('client_events'), clientId, eventId, new Date().toISOString());
        }
    }

    res.json({ success: true });
});

// v12.44.857 (auditoría 2026-12-28, R2-clientes): handler original de PUT /:id/events, SIN filtro
// de dueño (permitía reemplazar los eventos de cualquier cliente). Se conserva sin montar
// (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function assignClientEventsLegacy(req, res) {
    const clientId = castId('clients', req.params.id);
    const { events } = req.body;

    // Eliminar eventos actuales del cliente
    db.prepare("DELETE FROM client_events WHERE client_id = ?").run(clientId);

    // Asignar nuevos eventos
    if (events && Array.isArray(events)) {
        const stmt = db.prepare("INSERT INTO client_events (id, client_id, event_id, created_at) VALUES (?, ?, ?, ?)");
        for (const eventId of events) {
            stmt.run(getValidId('client_events'), clientId, eventId, new Date().toISOString());
        }
    }

    res.json({ success: true });
}

// Asignar staff a cliente (reemplazar todos)
// v12.44.857 (auditoría 2026-12-28, R2-clientes): valida formato del id (400) y aplica el filtro
// de dueño del listado (404 si el cliente no es visible para el solicitante). ADMIN sin cambios.
router.put('/:id/staff', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    const clientId = castId('clients', req.params.id);
    if (!clientId) return res.status(400).json({ error: 'ID de cliente inválido' });
    if (!puedeVerCliente(req, clientId)) return res.status(404).json({ error: 'Cliente no encontrado' });
    const { users } = req.body;

    // Eliminar staff actual del cliente
    db.prepare("DELETE FROM client_users WHERE client_id = ?").run(clientId);

    // Asignar nuevo staff
    if (users && Array.isArray(users)) {
        const stmt = db.prepare("INSERT INTO client_users (id, client_id, user_id, created_at) VALUES (?, ?, ?, ?)");
        for (const userId of users) {
            stmt.run(getValidId('client_users'), clientId, userId, new Date().toISOString());
        }
    }

    res.json({ success: true });
});

// v12.44.857 (auditoría 2026-12-28, R2-clientes): handler original de PUT /:id/staff, SIN filtro
// de dueño (permitía vaciar o reasignar el staff de cualquier cliente). Se conserva sin montar
// (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function assignClientStaffLegacy(req, res) {
    const clientId = castId('clients', req.params.id);
    const { users } = req.body;

    // Eliminar staff actual del cliente
    db.prepare("DELETE FROM client_users WHERE client_id = ?").run(clientId);

    // Asignar nuevo staff
    if (users && Array.isArray(users)) {
        const stmt = db.prepare("INSERT INTO client_users (id, client_id, user_id, created_at) VALUES (?, ?, ?, ?)");
        for (const userId of users) {
            stmt.run(getValidId('client_users'), clientId, userId, new Date().toISOString());
        }
    }

    res.json({ success: true });
}

// Agregar un usuario específico al cliente
// v12.44.857 (auditoría 2026-12-28, R2-clientes): valida formato del id (400) y aplica el filtro
// de dueño del listado (404 si el cliente no es visible para el solicitante). ADMIN sin cambios.
router.post('/:id/staff', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    const clientId = castId('clients', req.params.id);
    if (!clientId) return res.status(400).json({ error: 'ID de cliente inválido' });
    if (!puedeVerCliente(req, clientId)) return res.status(404).json({ error: 'Cliente no encontrado' });
    const { user_id } = req.body;

    const id = getValidId('client_users');
    db.prepare("INSERT OR IGNORE INTO client_users (id, client_id, user_id, created_at) VALUES (?, ?, ?, ?)")
      .run(id, clientId, user_id, new Date().toISOString());

    res.json({ success: true });
});

// v12.44.857 (auditoría 2026-12-28, R2-clientes): handler original de POST /:id/staff, SIN filtro
// de dueño (permitía agregarse usuarios a clientes ajenos). Se conserva sin montar (regla
// no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function addClientStaffLegacy(req, res) {
    const clientId = castId('clients', req.params.id);
    const { user_id } = req.body;

    const id = getValidId('client_users');
    db.prepare("INSERT OR IGNORE INTO client_users (id, client_id, user_id, created_at) VALUES (?, ?, ?, ?)")
      .run(id, clientId, user_id, new Date().toISOString());

    res.json({ success: true });
}

// Quitar un usuario del cliente
// v12.44.857 (auditoría 2026-12-28, R2-clientes): valida formato del id (400) y aplica el filtro
// de dueño del listado (404 si el cliente no es visible para el solicitante). ADMIN sin cambios.
router.delete('/:id/staff/:userId', authMiddleware(['ADMIN', 'PRODUCTOR']), (req, res) => {
    const clientId = castId('clients', req.params.id);
    if (!clientId) return res.status(400).json({ error: 'ID de cliente inválido' });
    if (!puedeVerCliente(req, clientId)) return res.status(404).json({ error: 'Cliente no encontrado' });
    const userId = castId('users', req.params.userId);

    db.prepare("DELETE FROM client_users WHERE client_id = ? AND user_id = ?").run(clientId, userId);
    res.json({ success: true });
});

// v12.44.857 (auditoría 2026-12-28, R2-clientes): handler original de DELETE /:id/staff/:userId,
// SIN filtro de dueño (permitía quitar staff de clientes ajenos). Se conserva sin montar
// (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function removeClientStaffLegacy(req, res) {
    const clientId = castId('clients', req.params.id);
    const userId = castId('users', req.params.userId);

    db.prepare("DELETE FROM client_users WHERE client_id = ? AND user_id = ?").run(clientId, userId);
    res.json({ success: true });
}

// Agregar un evento específico al cliente
// v12.44.857 (auditoría 2026-12-28, R2-clientes): valida formato del id (400) y aplica el filtro
// de dueño del listado (404 si el cliente no es visible para el solicitante). ADMIN sin cambios.
router.post('/:id/events', authMiddleware(['ADMIN', 'PRODUCTOR', 'LOGISTICO']), (req, res) => {
    const clientId = castId('clients', req.params.id);
    if (!clientId) return res.status(400).json({ error: 'ID de cliente inválido' });
    if (!puedeVerCliente(req, clientId)) return res.status(404).json({ error: 'Cliente no encontrado' });
    const { event_id } = req.body;

    const id = getValidId('client_events');
    db.prepare("INSERT OR IGNORE INTO client_events (id, client_id, event_id, created_at) VALUES (?, ?, ?, ?)")
      .run(id, clientId, event_id, new Date().toISOString());

    res.json({ success: true });
});

// v12.44.857 (auditoría 2026-12-28, R2-clientes): handler original de POST /:id/events, SIN
// filtro de dueño (permitía vincular eventos a clientes ajenos). Se conserva sin montar
// (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function addClientEventLegacy(req, res) {
    const clientId = castId('clients', req.params.id);
    const { event_id } = req.body;

    const id = getValidId('client_events');
    db.prepare("INSERT OR IGNORE INTO client_events (id, client_id, event_id, created_at) VALUES (?, ?, ?, ?)")
      .run(id, clientId, event_id, new Date().toISOString());

    res.json({ success: true });
}

// Quitar un evento del cliente
// v12.44.857 (auditoría 2026-12-28, R2-clientes): además del acceso al evento que ya exigía
// requireEventAccess, ahora valida formato del id (400) y aplica el filtro de dueño del listado
// (404 si el cliente no es visible para el solicitante). ADMIN sin cambios.
router.delete('/:id/events/:eventId', authMiddleware(['ADMIN', 'PRODUCTOR', 'LOGISTICO']), requireEventAccess(), (req, res) => {
    const clientId = castId('clients', req.params.id);
    if (!clientId) return res.status(400).json({ error: 'ID de cliente inválido' });
    if (!puedeVerCliente(req, clientId)) return res.status(404).json({ error: 'Cliente no encontrado' });
    const eventId = castId('events', req.params.eventId);

    db.prepare("DELETE FROM client_events WHERE client_id = ? AND event_id = ?").run(clientId, eventId);
    res.json({ success: true });
});

// v12.44.857 (auditoría 2026-12-28, R2-clientes): handler original de DELETE /:id/events/:eventId,
// SIN filtro de dueño sobre el CLIENTE (solo comprobaba el evento). Se conserva sin montar
// (regla no-borrar); la versión activa es la de arriba.
// eslint-disable-next-line no-unused-vars
function removeClientEventLegacy(req, res) {
    const clientId = castId('clients', req.params.id);
    const eventId = castId('events', req.params.eventId);

    db.prepare("DELETE FROM client_events WHERE client_id = ? AND event_id = ?").run(clientId, eventId);
    res.json({ success: true });
}

module.exports = router;
