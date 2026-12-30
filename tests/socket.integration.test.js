/**
 * Prueba de integración de Socket.io (v12.44.852 — auditoría 2026-11-25, S6).
 *
 * Levanta un servidor HTTP efímero con el motor real de socket (src/socket) y comprueba la puerta
 * de autenticación con un cliente real (socket.io-client):
 *   - anónimo + sala de evento real → RECHAZADO (ack con error, no queda en la sala)
 *   - anónimo + sala de quiz (quiz:<id>) → PERMITIDO (los jugadores no inician sesión)
 *   - token inválido → la CONEXIÓN se rechaza
 *   - JWT válido + sala de evento → PERMITIDO
 *   - editing_guest sin sesión → ignorado (no genera presencia)
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'secreto-de-test-socket-0123456789';
process.env.RATE_LIMIT_EXEMPT_CIDRS = process.env.RATE_LIMIT_EXEMPT_CIDRS || '127.0.0.1/32,::1/128';

const http = require('http');
const { io: Client } = require('socket.io-client');
const { generateToken } = require('../src/security/jwt');

describe('Socket.io — puerta de autenticación (v12.44.852)', () => {
    let server, port, socketMod;

    beforeAll(function(done) {
        server = http.createServer(function() {});
        socketMod = require('../src/socket');
        socketMod.init(server, { cors: { origin: '*', methods: ['GET', 'POST'] } });
        // v12.44.854 (auditoría 2026-12-28, A6): join_event exige acceso AL EVENTO (hasEventAccess).
        // El test 'JWT válido SÍ entra a la sala de evento' usa el PRODUCTOR user-test-1 con el
        // evento 'evento-real-123': para que siga pasando, ese usuario es ahora propietario de ese
        // evento en la BD de pruebas (antes el evento no existía y la sala era libre).
        try {
            const db = require('../database').db;
            const nowIso = new Date().toISOString();
            db.prepare("INSERT OR IGNORE INTO users (id, username, password, role, display_name, status, created_at) VALUES ('user-test-1', 'qa-socket-user-1', 'sin-acceso-directo', 'PRODUCTOR', 'QA Socket 1', 'APPROVED', ?)").run(nowIso);
            db.prepare("INSERT OR IGNORE INTO events (id, user_id, name, date, status, created_at) VALUES ('evento-real-123', 'user-test-1', 'QA Socket evento real 123', '2026-12-01', 'ACTIVE', ?)").run(nowIso);
        } catch (e) { /* si la BD no está disponible el test 4 fallará con el motivo real */ }
        server.listen(0, function() {
            port = server.address().port;
            done();
        });
    });

    afterAll(function(done) {
        // v12.44.854 (auditoría 2026-12-28, A6): limpieza de los datos sembrados arriba
        try {
            const db = require('../database').db;
            db.prepare("DELETE FROM events WHERE id = 'evento-real-123' AND user_id = 'user-test-1'").run();
            db.prepare("DELETE FROM users WHERE id = 'user-test-1'").run();
        } catch (e) {}
        try { socketMod.getIO().close(); } catch (e) {}
        try { server.close(); } catch (e) {}
        setTimeout(done, 200);
    });

    const connect = function(opts) {
        return Client('http://127.0.0.1:' + port, Object.assign({ transports: ['websocket'], timeout: 3000, reconnection: false }, opts || {}));
    };

    test('anónimo NO entra a una sala de evento real (ack con error)', function(done) {
        const s = connect();
        s.on('connect', function() {
            s.emit('join_event', 'evento-real-123', function(resp) {
                expect(resp).toBeTruthy();
                expect(resp.error).toMatch(/iniciar sesión/i);
                s.disconnect();
                done();
            });
        });
        s.on('connect_error', function(e) { throw new Error('la conexión anónima no debía rechazarse: ' + e.message); });
    });

    test('anónimo SÍ entra a una sala de quiz (jugadores sin sesión)', function(done) {
        const s = connect();
        let settledQ = false;
        let guardaQ = null; // v12.44.859: la guarda se cancela al terminar (no colgar Jest)
        const finQ = function(err) {
            if (settledQ) return; settledQ = true;
            if (guardaQ) { clearTimeout(guardaQ); guardaQ = null; }
            try { s.disconnect(); } catch (e) {}
            if (err) return done(err); done();
        };
        s.on('connect', function() {
            s.on('presence_update', function(msg) {
                // el motor emite presence_update al unirse: prueba de que quedó en la sala
                expect(Array.isArray(msg.editors)).toBe(true);
                finQ();
            });
            s.emit('join_event', 'quiz:session-456');
        });
        s.on('connect_error', function(e) { finQ(new Error('la sala de quiz debía aceptar anónimos: ' + e.message)); });
        guardaQ = setTimeout(function() { finQ(new Error('timeout esperando presence_update')); }, 4000);
    });

    test('token inválido → la conexión se rechaza', function(done) {
        const s = connect({ auth: { token: 'esto-no-es-un-jwt' } });
        s.on('connect', function(e) { throw new Error('un token inválido no debía conectar'); });
        s.on('connect_error', function(e) {
            expect(String(e.message)).toMatch(/Token inválido|jwt|token/i);
            s.disconnect();
            done();
        });
    });

    test('JWT válido SÍ entra a la sala de evento', function(done) {
        const token = generateToken({ userId: 'user-test-1', username: 'qa', role: 'PRODUCTOR' });
        const s = connect({ auth: { token: token } });
        let settledJ = false;
        let guardaJ = null; // v12.44.859: la guarda se cancela al terminar (no colgar Jest)
        const finJ = function(err) {
            if (settledJ) return; settledJ = true;
            if (guardaJ) { clearTimeout(guardaJ); guardaJ = null; }
            try { s.disconnect(); } catch (e) {}
            if (err) return done(err); done();
        };
        s.on('connect', function() {
            s.emit('join_event', 'evento-real-123', function(resp) {
                expect(resp === undefined || resp === null || !resp.error).toBe(true);
                finJ();
            });
        });
        s.on('connect_error', function(e) { finJ(new Error('JWT válido rechazado: ' + e.message)); });
        guardaJ = setTimeout(function() { finJ(new Error('timeout esperando ack')); }, 4000);
    });

    test('editing_guest anónimo se ignora (sin suplantación de presencia)', function(done) {
        const s = connect();
        let sawForeignEditor = false;
        const target = connect({ auth: { token: generateToken({ userId: 'user-test-2', username: 'qa2', role: 'ADMIN' }) } });
        target.on('connect', function() {
            target.emit('join_event', 'evento-presencia-789');
            target.on('presence_update', function(msg) {
                for (const e of (msg.editors || [])) { if (e.userId && e.userId !== 'user-test-2') sawForeignEditor = true; }
            });
            // el anónimo intenta colarse como editor
            setTimeout(function() {
                s.emit('editing_guest', { eventId: 'evento-presencia-789', guestId: 'g1', guestName: 'Intruso', userName: 'Intruso', userId: 'intruso' });
            }, 150);
            setTimeout(function() {
                expect(sawForeignEditor).toBe(false);
                s.disconnect(); target.disconnect();
                done();
            }, 900);
        });
        target.on('connect_error', function(e) { throw new Error('JWT válido rechazado: ' + e.message); });
    });

    // v12.44.854 (auditoría 2026-12-28, A6): tests nuevos — acceso POR EVENTO. La sesión ya no basta:
    // join_event y la retransmisión de poll_vote exigen hasEventAccess sobre el evento concreto.
    describe('Socket.io — acceso por evento y retransmisión (v12.44.854, A6)', () => {
        const { v4: uuidv4 } = require('uuid');
        const db = require('../database').db;

        const tag = Date.now();
        const owner = { id: uuidv4(), username: 'qa-sock-owner-' + tag + '@test.local' };
        const outsider = { id: uuidv4(), username: 'qa-sock-out-' + tag + '@test.local' };
        const ajenoEvent = { id: uuidv4(), name: 'QA Socket ajeno ' + tag };
        // v12.44.854 (auditoría 2026-12-28, A6, remate): el socket ya no se fía del rol que trae el
        // token — lee usuario, rol y estado de la tabla users en cada comprobación —, así que los
        // ADMIN de estas pruebas tienen que existir de verdad (antes eran tokens "de papel").
        const admins = ['qa-sock-admin-broadcast', 'qa-sock-admin-ok', 'qa-sock-admin-listener'].map(function(id) {
            return { id: id, username: id + '-' + tag + '@test.local' };
        });
        const borrado = { id: uuidv4(), username: 'qa-sock-borrado-' + tag + '@test.local' };

        beforeAll(function() {
            const nowIso = new Date().toISOString();
            db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, 'sin-pass-test', 'PRODUCTOR', 'QA Owner Socket', 'APPROVED', ?)").run(owner.id, owner.username, nowIso);
            db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, 'sin-pass-test', 'PRODUCTOR', 'QA Outsider Socket', 'APPROVED', ?)").run(outsider.id, outsider.username, nowIso);
            const insAdmin = db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, 'sin-pass-test', 'ADMIN', 'QA Admin Socket', 'APPROVED', ?)");
            admins.forEach(function(a) { insAdmin.run(a.id, a.username, nowIso); });
            db.prepare("INSERT INTO events (id, user_id, name, date, status, created_at) VALUES (?, ?, ?, '2026-12-01', 'ACTIVE', ?)").run(ajenoEvent.id, owner.id, ajenoEvent.name, nowIso);
        });

        afterAll(function() {
            try { db.prepare("DELETE FROM events WHERE id = ?").run(ajenoEvent.id); } catch (e) {}
            try { db.prepare("DELETE FROM users WHERE id IN (?, ?)").run(owner.id, outsider.id); } catch (e) {}
            try { db.prepare("DELETE FROM users WHERE id IN (?, ?, ?, ?)").run(admins[0].id, admins[1].id, admins[2].id, borrado.id); } catch (e) {}
        });

        test('usuario SIN acceso al evento: join_event da error y no recibe emisiones de esa sala', function(done) {
            const token = generateToken({ userId: outsider.id, username: outsider.username, role: 'PRODUCTOR' });
            const s = connect({ auth: { token: token } });
            let settled = false;
            let guarda = null; // v12.44.859: la guarda se cancela al terminar (no colgar Jest)
            const finish = function(err) {
                if (settled) return; settled = true;
                if (guarda) { clearTimeout(guarda); guarda = null; }
                try { s.disconnect(); } catch (e) {}
                if (err) return done(err); done();
            };
            s.on('connect', function() {
                s.on('presence_update', function() { finish(new Error('recibió presence_update de una sala a la que no tiene acceso')); });
                s.on('room_broadcast', function() { finish(new Error('recibió una emisión de una sala a la que no tiene acceso')); });
                s.emit('join_event', ajenoEvent.id, function(resp) {
                    if (settled) return;
                    try {
                        expect(resp).toBeTruthy();
                        expect(String(resp.error || '')).toMatch(/No tienes acceso a este evento/);
                    } catch (e) { return finish(e); }
                    // aunque el ack rechace, probamos que la sala tampoco le emite después: un ADMIN
                    // autenticado difunde a la sala con el helper real emitToRoom
                    const admin = connect({ auth: { token: generateToken({ userId: 'qa-sock-admin-broadcast', username: 'qa-admin-broadcast', role: 'ADMIN' }) } });
                    admin.on('connect', function() {
                        try { socketMod.emitToRoom(ajenoEvent.id, 'room_broadcast', { mark: 'v12.44.854' }); } catch (e) { return finish(e); }
                        setTimeout(function() { try { admin.disconnect(); } catch (e) {} finish(); }, 700);
                    });
                    admin.on('connect_error', function(e) { finish(new Error('el ADMIN debía conectar: ' + e.message)); });
                });
            });
            s.on('connect_error', function(e) { finish(new Error('la conexión con JWT válido debía aceptarse: ' + e.message)); });
            guarda = setTimeout(function() { finish(new Error('timeout esperando el ack de join_event')); }, 4000);
        });

        test('usuario con acceso (ADMIN): join_event acepta y recibe una emisión de la sala', function(done) {
            const token = generateToken({ userId: 'qa-sock-admin-ok', username: 'qa-admin-ok', role: 'ADMIN' });
            const s = connect({ auth: { token: token } });
            let settled = false;
            let guarda = null; // v12.44.859: la guarda se cancela al terminar (no colgar Jest)
            const finish = function(err) {
                if (settled) return; settled = true;
                if (guarda) { clearTimeout(guarda); guarda = null; }
                try { s.disconnect(); } catch (e) {}
                if (err) return done(err); done();
            };
            s.on('connect', function() {
                // el motor emite presence_update a la sala al unirse: prueba de que quedó dentro
                s.on('presence_update', function(msg) {
                    try { expect(Array.isArray(msg.editors)).toBe(true); } catch (e) { return finish(e); }
                    finish();
                });
                s.emit('join_event', ajenoEvent.id, function(resp) {
                    if (settled) return;
                    if (resp && resp.error) return finish(new Error('join_event debía aceptar al ADMIN: ' + JSON.stringify(resp)));
                });
            });
            s.on('connect_error', function(e) { finish(new Error('el ADMIN debía conectar: ' + e.message)); });
            guarda = setTimeout(function() { finish(new Error('timeout esperando presence_update')); }, 4000);
        });

        test('socket anónimo: poll_vote NO se retransmite a la sala', function(done) {
            const sala = 'qa-sock-poll-' + tag;
            const listener = connect({ auth: { token: generateToken({ userId: 'qa-sock-admin-listener', username: 'qa-admin-listener', role: 'ADMIN' }) } });
            const anon = connect();
            let settled = false;
            let guarda = null; // v12.44.859: la guarda se cancela al terminar (no colgar Jest)
            const finish = function(err) {
                if (settled) return; settled = true;
                if (guarda) { clearTimeout(guarda); guarda = null; }
                try { listener.disconnect(); anon.disconnect(); } catch (e) {}
                if (err) return done(err); done();
            };
            listener.on('connect', function() {
                listener.on('poll_updated', function() { finish(new Error('el poll_vote de un anónimo se retransmitió a la sala')); });
                listener.emit('join_event', sala, function(resp) {
                    if (settled) return;
                    if (resp && resp.error) return finish(new Error('el oyente ADMIN debía entrar a la sala: ' + JSON.stringify(resp)));
                    // oyente confirmado en la sala; el anónimo intenta hacerse pasar por votante
                    setTimeout(function() {
                        anon.emit('poll_vote', { eventId: sala, pollId: 'qa-poll-x', pollTitle: 'QA Poll' });
                        setTimeout(function() { finish(); }, 800); // silencio esperado
                    }, 150);
                });
            });
            listener.on('connect_error', function(e) { finish(new Error('el oyente debía conectar: ' + e.message)); });
            guarda = setTimeout(function() { finish(new Error('timeout del test de poll_vote anónimo')); }, 5000);
        });

        // v12.44.854 (auditoría 2026-12-28, A6, remate): el rol NO sale del token. Un token firmado
        // cuyo usuario ya no existe (borrado después del login) no entra a ninguna sala de evento.
        test('remate: token válido de un usuario borrado → join_event rechazado', function(done) {
            db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, 'sin-pass-test', 'ADMIN', 'QA Borrado', 'APPROVED', ?)").run(borrado.id, borrado.username, new Date().toISOString());
            const token = generateToken({ userId: borrado.id, username: borrado.username, role: 'ADMIN' });
            db.prepare("DELETE FROM users WHERE id = ?").run(borrado.id);
            const s = connect({ auth: { token: token } });
            let settled = false;
            let guarda = null; // v12.44.859: la guarda se cancela al terminar (no colgar Jest)
            const finish = function(err) {
                if (settled) return; settled = true;
                if (guarda) { clearTimeout(guarda); guarda = null; }
                try { s.disconnect(); } catch (e) {}
                if (err) return done(err); done();
            };
            s.on('connect', function() {
                s.emit('join_event', ajenoEvent.id, function(resp) {
                    if (settled) return;
                    try {
                        expect(resp).toBeTruthy();
                        expect(String(resp.error || '')).toMatch(/No tienes acceso a este evento/);
                    } catch (e) { return finish(e); }
                    finish();
                });
            });
            s.on('connect_error', function(e) { finish(new Error('la conexión debía abrirse y el join rechazarse: ' + e.message)); });
            guarda = setTimeout(function() { finish(new Error('timeout esperando el ack de join_event')); }, 4000);
        });
    });
});
