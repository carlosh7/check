/**
 * Socket.io Module
 * Manejo centralizado de conexiones y eventos realtime
 * Soporta: check-in en vivo, edición colaborativa (C6-05), presencia (C6-07)
 */

const { Server } = require('socket.io');
const logger = require('../utils/logger');
// v12.44.850 (auditoría 2026-11-25, S6): autenticación opcional por conexión. Un token válido identifica el socket; uno
// inválido RECHAZA la conexión (no se acepta identificación falsa). Los sockets anónimos solo pueden
// entrar a salas de quiz (quiz:<id>): las salas de evento real (PII de check-in, presencia) exigen sesión.
const { verifyToken } = require('../security/jwt');
// v12.44.854 (auditoría 2026-12-28, A6): acceso POR EVENTO. La v850 exigía "sesión sí/no" pero
// cualquier usuario con sesión entraba a la sala de CUALQUIER evento (check-ins en vivo con nombres).
// Ahora toda sala de evento real exige además hasEventAccess (dueño, asignación o grupo — la misma
// regla que el REST); las salas de quiz (quiz:<id>) siguen abiertas a los jugadores.
const { hasEventAccess } = require('../utils/helpers');
function socketIsAuthenticated(socket) {
    const token = (socket.handshake && socket.handshake.auth && socket.handshake.auth.token)
        || (socket.handshake && socket.handshake.headers && String(socket.handshake.headers.authorization || '').replace(/^Bearer /i, ''))
        || (socket.handshake && socket.handshake.query && socket.handshake.query.token);
    if (!token) return null;
    // v12.44.854 (auditoría 2026-12-28, A6): ahora devuelve el payload completo (userId + role);
    // el middleware de conexión guarda ambos en el socket.
    const decoded = verifyToken(token);
    return decoded || false; // false = token presentado pero inválido
}

// v12.44.854 (auditoría 2026-12-28, A6, punto b): ¿este socket puede actuar sobre este evento?
// true SOLO si el socket trae sesión válida y hasEventAccess la concede para ese evento.
function canAccessEvent(socket, eventId) {
    if (!socket || !socket.userId || !eventId) return false;
    try {
        // v12.44.854 (auditoría 2026-12-28, A6, remate): el rol se lee de la BD en cada comprobación,
        // no del JWT (socket.userRole). Un ADMIN degradado conservaría el rol viejo en su token hasta
        // 24 h y seguiría entrando a todas las salas. Es una consulta por clave primaria: barata.
        let role = null;
        const row = require('../../database').db.prepare("SELECT role, status FROM users WHERE id = ?").get(String(socket.userId));
        if (!row || row.status !== 'APPROVED') return false;
        role = row.role;
        return hasEventAccess(String(socket.userId), String(eventId), role) === true;
    } catch (e) { return false; }
}

// v12.44.854 (auditoría 2026-12-28, A6, punto f): la identidad del editor ya NO se toma del
// payload del cliente (userName/guestName que envía se ignoran para ella): se lee display_name /
// username del usuario de la sesión en la tabla users de la BD maestra y se cachea en el socket.
function getUserDisplayName(socket) {
    if (socket.userDisplayName) return socket.userDisplayName;
    let name = 'Alguien';
    try {
        const row = require('../../database').db.prepare("SELECT display_name, username FROM users WHERE id = ?").get(String(socket.userId));
        if (row) name = row.display_name || row.username || name;
    } catch (e) { /* usuario inexistente o BD no disponible: fallback 'Alguien' */ }
    socket.userDisplayName = name;
    return name;
}

// v12.44.854 (auditoría 2026-12-28, A6, punto h): el eventId que manda el cliente se convierte a
// String y se recorta a 80 caracteres ANTES de usarlo como sala.
function roomOf(eventId) {
    return String(eventId).slice(0, 80);
}

let io = null;
const activeEditors = new Map(); // eventId -> [{ userId, userName, guestId, guestName, joinedAt }]

function init(server, opts = {}) {
    const cors = opts.cors || { origin: '*', methods: ['GET', 'POST'] };
    io = new Server(server, { cors });

    io.use((socket, next) => {
        const decoded = socketIsAuthenticated(socket);
        if (decoded === false) return next(new Error('Token inválido'));
        socket.userId = decoded ? decoded.userId : null; // null para anónimos (jugadores de quiz)
        socket.userRole = decoded ? (decoded.role || null) : null; // v12.44.854 (auditoría 2026-12-28, A6): rol para canAccessEvent
        next();
    });

    io.on('connection', (socket) => {
        logger.info('[Socket.io] Cliente conectado: ' + socket.id + (socket.userId ? ' (autenticado)' : ' (anónimo)'));

        // v12.44.854 (auditoría 2026-12-28, A6, punto g): límite por conexión — más de 40 eventos de
        // socket en 1 segundo → aviso y desconexión (evita bombardear broadcasts desde una sola conexión).
        let burstCount = 0;
        let burstStart = Date.now();
        socket.use(function(packet, next) {
            const now = Date.now();
            if (now - burstStart >= 1000) { burstStart = now; burstCount = 0; }
            burstCount++;
            if (burstCount > 40) {
                logger.warn('[Socket.io] Límite de eventos superado (>40/s), desconectando: ' + socket.id);
                try { socket.disconnect(true); } catch (e) {}
                return; // no se procesan más paquetes de esta conexión
            }
            next();
        });

        socket.on('join_event', (eventId, ack) => {
            // // v12.44.850 (auditoría 2026-11-25, S6): salas de evento real exigen sesión; las salas de quiz quedan abiertas a jugadores
            const isQuizRoom = typeof eventId === 'string' && eventId.indexOf('quiz:') === 0;
            const room = roomOf(eventId); // v12.44.854 (auditoría 2026-12-28, A6, h): normalizado antes de usarlo como sala
            if (!socket.userId && !isQuizRoom) {
                logger.warn('[Socket.io] join_event sin sesión rechazado: ' + socket.id + ' sala=' + room.slice(0, 12));
                if (typeof ack === 'function') ack({ error: 'Se requiere iniciar sesión' });
                return;
            }
            // v12.44.854 (auditoría 2026-12-28, A6, punto c): la sesión NO basta — el usuario debe
            // tener acceso a ESTE evento; si no, no entra a la sala.
            if (socket.userId && !isQuizRoom && !canAccessEvent(socket, room)) {
                logger.warn('[Socket.io] join_event sin acceso al evento rechazado: ' + socket.id + ' sala=' + room.slice(0, 12) + ' usuario=' + socket.userId);
                if (typeof ack === 'function') ack({ error: 'No tienes acceso a este evento' });
                return;
            }
            socket.join(room);
            if (!activeEditors.has(room)) activeEditors.set(room, []);
            logger.debug('[Socket.io] ' + socket.id + ' joined event ' + room);
            io.to(room).emit('presence_update', { editors: activeEditors.get(room) || [] });
            if (typeof ack === 'function') ack({ ok: true }); // v12.44.852: confirmación al cliente
        });

        socket.on('leave_event', (eventId) => {
            const room = roomOf(eventId); // v12.44.854 (auditoría 2026-12-28, A6, h)
            socket.leave(room);
            removeEditor(socket, room);
        });

        socket.on('editing_guest', (data) => {
            if (!socket.userId) return; // // v12.44.850 (auditoría 2026-11-25, S6: presencia solo para sockets autenticados
            const eventId = data && data.eventId ? roomOf(data.eventId) : null; // v12.44.854 (auditoría 2026-12-28, A6, h)
            const guestId = data && data.guestId;
            if (!eventId || !guestId) return;
            // v12.44.854 (auditoría 2026-12-28, A6, punto d): además de sesión, acceso al evento; si
            // no, el evento se ignora. La identidad del editor (userName) se lee de la BD maestra
            // (punto f); el guestName del cliente solo describe al invitado editado, no al editor.
            if (!canAccessEvent(socket, eventId)) return;
            if (!activeEditors.has(eventId)) activeEditors.set(eventId, []);
            const editors = activeEditors.get(eventId);
            const displayName = getUserDisplayName(socket);
            const existing = editors.find(e => e.userId === socket.userId);
            if (existing) {
                existing.guestId = guestId;
                existing.guestName = data.guestName;
                existing.joinedAt = Date.now();
            } else {
                editors.push({ userId: socket.userId, userName: displayName, guestId, guestName: data.guestName, joinedAt: Date.now() });
            }
            socket.editingData = { eventId, userId: socket.userId };
            io.to(eventId).emit('presence_update', { editors });
        });

        socket.on('stop_editing', (data) => {
            const eventId = data && data.eventId ? roomOf(data.eventId) : null; // v12.44.854 (auditoría 2026-12-28, A6, h)
            // v12.44.854 (auditoría 2026-12-28, A6, punto d): sin acceso al evento se ignora
            if (eventId && canAccessEvent(socket, eventId)) removeEditor(socket, eventId);
        });

        socket.on('collab_update', (data) => {
            if (!socket.userId) return; // v12.44.850 (S6): sin sesión no se pueden suplantar ediciones ajenas
            const eventId = data && data.eventId ? roomOf(data.eventId) : null; // v12.44.854 (auditoría 2026-12-28, A6, h)
            const { guestId, guestName, field } = data || {};
            if (!eventId) return;
            // v12.44.854 (auditoría 2026-12-28, A6, punto d): exigir acceso al evento; y updatedBy
            // sale de la BD maestra (punto f), no del userName que manda el cliente.
            if (!canAccessEvent(socket, eventId)) return;
            socket.to(eventId).emit('guest_updated', {
                guestId, guestName, field,
                updatedBy: getUserDisplayName(socket),
                timestamp: new Date().toISOString()
            });
        });

        // Poll vote notification (C11-01)
        socket.on('poll_vote', (data) => {
            const eventId = data && data.eventId ? roomOf(data.eventId) : null; // v12.44.854 (auditoría 2026-12-28, A6, h)
            const pollId = data && data.pollId;
            if (!eventId || !pollId) return;
            // v12.44.854 (auditoría 2026-12-28, A6, punto e): este evento lo emitía CUALQUIERA sin
            // sesión; ahora solo se retransmite desde sockets con acceso al evento. El aviso
            // canónico lo emite el SERVIDOR al guardar el voto (POST /api/polls/public/:pollId/vote).
            if (!canAccessEvent(socket, eventId)) return;
            socket.to(eventId).emit('poll_updated', { pollId, pollTitle: data.pollTitle, timestamp: new Date().toISOString() });
        });

        socket.on('presence_heartbeat', (data) => {
            if (!socket.userId) return; // // v12.44.850 (auditoría 2026-11-25, S6
            const eventId = data && data.eventId ? roomOf(data.eventId) : null; // v12.44.854 (auditoría 2026-12-28, A6, h)
            if (!eventId) return;
            // v12.44.854 (auditoría 2026-12-28, A6, punto d): exigir acceso al evento; identidad
            // del editor desde la BD maestra (punto f).
            if (!canAccessEvent(socket, eventId)) return;
            if (!activeEditors.has(eventId)) activeEditors.set(eventId, []);
            const editors = activeEditors.get(eventId);
            const existing = editors.find(e => e.userId === socket.userId);
            if (existing) {
                existing.joinedAt = Date.now();
            } else {
                editors.push({ userId: socket.userId, userName: getUserDisplayName(socket), guestId: null, guestName: null, joinedAt: Date.now() });
            }
            socket.editingData = { eventId, userId: socket.userId };
            io.to(eventId).emit('presence_update', { editors });
        });

        socket.on('disconnect', () => {
            logger.info('[Socket.io] Cliente desconectado: ' + socket.id);
            if (socket.editingData) {
                removeEditor(socket, socket.editingData.eventId);
            }
        });
    });

    logger.info('Socket.io inicializado con soporte colaborativo');
    return io;
}

function removeEditor(socket, eventId) {
    eventId = roomOf(eventId); // v12.44.854 (auditoría 2026-12-28, A6, h): sala siempre normalizada
    if (!activeEditors.has(eventId)) return;
    const editors = activeEditors.get(eventId);
    const userId = socket.editingData && socket.editingData.userId;
    if (userId) {
        const idx = editors.findIndex(e => e.userId === userId);
        if (idx !== -1) editors.splice(idx, 1);
    }
    if (editors.length === 0) activeEditors.delete(eventId);
    if (io) io.to(eventId).emit('presence_update', { editors });
}

// Purge stale editors every 5 minutes
setInterval(() => {
    const now = Date.now();
    for (const [eventId, editors] of activeEditors.entries()) {
        const before = editors.length;
        const filtered = editors.filter(e => now - e.joinedAt < 300000);
        if (filtered.length !== before) {
            if (filtered.length === 0) activeEditors.delete(eventId);
            else activeEditors.set(eventId, filtered);
            if (io) io.to(eventId).emit('presence_update', { editors: filtered });
        }
    }
}, 300000).unref();

function getActiveEditors(eventId) {
    return activeEditors.get(eventId) || [];
}

function getIO() {
    return io;
}

function emit(event, data) {
    if (io) io.emit(event, data);
}

function emitToRoom(room, event, data) {
    if (io) io.to(room).emit(event, data);
}

module.exports = { init, getIO, emit, emitToRoom, getActiveEditors };
