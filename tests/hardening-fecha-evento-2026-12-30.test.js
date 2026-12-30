/**
 * La fecha de un evento no se pierde al guardar sus datos (v12.44.861 — auditoría 2026-12-28, hallazgo A36).
 *
 * Visto en la validación en vivo: casi todos los eventos tienen la fecha SIN hora («2027-05-01»). El campo de
 * fecha y hora de los formularios del panel no acepta ese valor, se mostraba VACÍO y, al guardar en
 * Configuración, se enviaba `date: ""`. El servidor la aplicaba (vacío no es nulo) y el evento perdía su fecha;
 * y como el registro de cambios calculaba el valor «nuevo» con `d.date || anterior`, anotaba la fecha vieja:
 * el historial decía que no había cambiado nada.
 */
require('dotenv').config();
const request = require('supertest');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const bcrypt = require('bcryptjs');
const { db } = require('../database');
const { generateToken } = require('../src/security/jwt');

const APP_JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
const DIR_RUTAS = path.join(__dirname, '..', 'src', 'routes');

describe('A36: el formulario de fecha y hora muestra la fecha de un evento sin hora', () => {
    // Carga la función REAL de app.js (vive fuera de la clase App)
    const m = /^function valorFechaHora\(d\) \{[\s\S]*?^\}/m.exec(APP_JS);
    const valorFechaHora = m ? new Function('return (' + m[0].replace(/^function valorFechaHora/, 'function') + ')')() : null;

    test('1. existe en app.js', () => { expect(typeof valorFechaHora).toBe('function'); });

    test('1b. y está en PRIMER NIVEL del módulo (no anidada dentro de otra función)', () => {
        // La primera versión quedó dentro de initApp(): la sintaxis era válida, node --check pasaba, y en el
        // navegador saltaba «valorFechaHora is not defined» desde Configuración.
        const lineas = APP_JS.split('\n');
        const def = lineas.findIndex(l => l.startsWith('function valorFechaHora(d) {'));
        expect(def).toBeGreaterThan(-1);
        const cierre = lineas.findIndex((l, i) => i > def && l === '}');
        expect(cierre).toBeGreaterThan(def);
        const siguiente = lineas.slice(cierre + 1).find(l => l.trim() !== '');
        expect(siguiente.startsWith(' ')).toBe(false);   // dentro de una función, lo que sigue iría sangrado
    });

    test('2. una fecha sin hora toma medianoche; con hora, se recorta a minutos; vacía, vacía', () => {
        expect(valorFechaHora('2027-05-01')).toBe('2027-05-01T00:00');
        expect(valorFechaHora('2027-03-01T19:00')).toBe('2027-03-01T19:00');
        expect(valorFechaHora('2027-03-01T19:00:00.000Z')).toBe('2027-03-01T19:00');
        expect(valorFechaHora('2027-03-01T19:00:30')).toBe('2027-03-01T19:00');
        expect(valorFechaHora('')).toBe('');
        expect(valorFechaHora(null)).toBe('');
        expect(valorFechaHora(undefined)).toBe('');
    });

    test('3. el valor cabe en un campo de fecha y hora del navegador (AAAA-MM-DDTHH:mm)', () => {
        for (const v of ['2027-05-01', '2027-05-01T00:30', '2026-12-31T23:59:59.999Z']) {
            expect(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(valorFechaHora(v))).toBe(true);
        }
    });

    test('4. los cuatro campos de fecha de los formularios de evento se rellenan con el ayudante', () => {
        const activas = APP_JS.split('\n').filter(l => !/^\s*\/\//.test(l));
        const rellenos = activas.filter(l => /setValue\('evf-(date|end-date)'|getElementById\('evs-(date|end-date)'\)\)?\.value = /.test(l));
        expect(rellenos).toHaveLength(4);
        for (const l of rellenos) expect(l).toMatch(/valorFechaHora\(ev\.(date|end_date)\)/);
        // el corte a mano («.slice(0, 16)» sobre la fecha del evento) ya no queda en ninguna línea activa
        expect(activas.filter(l => /ev\.(date|end_date)\?* ?\.slice\(0, 16\)/.test(l))).toHaveLength(0);
    });
});

describe('A36: el servidor no deja vaciar la fecha de un evento y anota lo que queda de verdad', () => {
    const eventsRoutes = require('../src/routes/events.routes');
    const tag = Date.now();
    const qaAdmin = { id: uuidv4(), username: `qa-fecha-admin-${tag}@test.local` };
    const ev = { id: uuidv4(), name: 'QA fecha sin hora ' + tag };
    let token = null;

    function app() { const a = express(); a.use(express.json()); a.use('/api/events', eventsRoutes); return a; }
    const fila = () => db.prepare('SELECT name, date, end_date, location FROM events WHERE id = ?').get(ev.id);
    const ultimoCambio = () => db.prepare("SELECT old_value, new_value FROM change_log WHERE entity_type = 'event' AND entity_id = ? AND action = 'updated' ORDER BY created_at DESC LIMIT 1").get(ev.id);

    beforeAll(function() {
        db.prepare("INSERT INTO users (id, username, password, role, display_name, status, created_at) VALUES (?, ?, ?, 'ADMIN', 'QA Fecha Admin', 'APPROVED', ?)").run(qaAdmin.id, qaAdmin.username, bcrypt.hashSync('Clave-de-pruebas-1', 10), new Date().toISOString());
        token = generateToken({ userId: qaAdmin.id, username: qaAdmin.username, role: 'ADMIN' });
        db.prepare("INSERT INTO events (id, user_id, name, date, location, status, created_at) VALUES (?, ?, ?, '2027-05-01', 'Sala QA', 'ACTIVE', ?)").run(ev.id, qaAdmin.id, ev.name, new Date().toISOString());
    });
    afterAll(function() {
        try { db.prepare('DELETE FROM change_log WHERE entity_id = ?').run(ev.id); } catch (e) {}
        try { db.prepare('DELETE FROM events WHERE id = ?').run(ev.id); } catch (e) {}
        try { db.prepare('DELETE FROM users WHERE id = ?').run(qaAdmin.id); } catch (e) {}
    });

    test('5. una fecha VACÍA se rechaza con 400 y el evento conserva la suya', async () => {
        const r = await request(app()).put('/api/events/' + ev.id).set('Authorization', 'Bearer ' + token).send({ name: ev.name, date: '', end_date: '' });
        expect(r.status).toBe(400);
        expect(String(r.body.error)).toMatch(/fecha/i);
        expect(fila().date).toBe('2027-05-01');
    });

    test('6. el cuerpo sin fecha (sólo otros campos) no la toca', async () => {
        const r = await request(app()).put('/api/events/' + ev.id).set('Authorization', 'Bearer ' + token).send({ name: ev.name + ' (2)', location: 'Otra sala' });
        expect(r.status).toBe(200);
        expect(fila()).toMatchObject({ date: '2027-05-01', location: 'Otra sala' });
    });

    test('7. la fecha de fin SÍ se puede retirar (end_date vacía)', async () => {
        db.prepare("UPDATE events SET end_date = '2027-05-02' WHERE id = ?").run(ev.id);
        const r = await request(app()).put('/api/events/' + ev.id).set('Authorization', 'Bearer ' + token).send({ end_date: '' });
        expect(r.status).toBe(200);
        expect(fila().end_date).toBe('');
    });

    test('8. el registro de cambios anota el valor que quedó en la base (un campo vaciado consta como vaciado)', async () => {
        const r = await request(app()).put('/api/events/' + ev.id).set('Authorization', 'Bearer ' + token).send({ location: '' });
        expect(r.status).toBe(200);
        expect(fila().location).toBe('');
        const c = ultimoCambio();
        expect(JSON.parse(c.old_value).location).toBe('Otra sala');
        expect(JSON.parse(c.new_value).location).toBe('');   // antes anotaba «Otra sala» (d.location || anterior)
    });

    test('9. un cambio de fecha normal queda anotado con la fecha nueva', async () => {
        const r = await request(app()).put('/api/events/' + ev.id).set('Authorization', 'Bearer ' + token).send({ date: '2027-06-15T18:30' });
        expect(r.status).toBe(200);
        expect(fila().date).toBe('2027-06-15T18:30');
        const c = ultimoCambio();
        expect([JSON.parse(c.old_value).date, JSON.parse(c.new_value).date]).toEqual(['2027-05-01', '2027-06-15T18:30']);
    });
});

// ═════════════════════════════════════════════════════════════════════════════════════
// v12.44.863 (auditoría 2026-12-28, hallazgo A39): la fecha SIN hora de un evento se pintaba
// un día antes al oeste de Greenwich. «2027-02-14» es un día de calendario, pero new Date()
// la lee como medianoche en UTC y en Colombia (UTC−5) toLocaleDateString daba «13 de febrero
// de 2027» (comprobado en producción); la lista de eventos le añadía además una hora que
// nadie escribió («07:00 p. m.»). El ayudante fechaDeEvento (en /js/src/frontend/utils.js)
// interpreta «AAAA-MM-DD» como medianoche LOCAL.
// ═════════════════════════════════════════════════════════════════════════════════════
describe('A39: la fecha de un evento sin hora se interpreta como medianoche LOCAL (no UTC)', () => {
    const { execFileSync } = require('child_process');
    const UTILS_JS = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'src', 'frontend', 'utils.js'), 'utf8');
    const RAIZ = path.join(__dirname, '..');
    const SEIS = [
        'public/js/app.js',
        'public/js/pages/landing.js',
        'public/js/pages/portal.js',
        'public/js/pages/ticket.js',
        'public/js/modules/services/EventService.js',
        'public/js/modules/utils/Constants.js',
    ];

    // Extrae el texto REAL de una función canónica de utils.js (o de una copia local de página),
    // igual que el bloque A36 de arriba hace con valorFechaHora en app.js.
    const extraer = (texto, nombre) => {
        const m = new RegExp('(?:export )?function ' + nombre + '\\(valor\\) \\{[\\s\\S]*?^\\}', 'm').exec(texto);
        return m ? m[0].replace(/^export /, '') : null;
    };
    const ayudantes = () => ['fechaDeEvento', 'esFechaSoloDia'].map(n => extraer(UTILS_JS, n)).join('\n');
    // Ejecuta código en un proceso hijo con la zona horaria del dueño (Colombia, UTC−5)
    const enZona = (codigo, zona) => String(execFileSync(process.execPath, ['-e', codigo], { env: { ...process.env, TZ: zona } })).trim();

    test('10. reproducción del fallo: SIN el ayudante, «2027-02-14» en Colombia es día 13', () => {
        expect(enZona('console.log(new Date("2027-02-14").getDate())', 'America/Bogota')).toBe('13');
    });

    test('11. CON el ayudante (texto real de utils.js), el mismo valor es día 14', () => {
        const codigo = ayudantes() + '\nconsole.log(fechaDeEvento("2027-02-14").getDate());';
        expect(enZona(codigo, 'America/Bogota')).toBe('14');
    });

    test('12. esFechaSoloDia sólo es true para «AAAA-MM-DD»', () => {
        const codigo = ayudantes() + `
            const r = [
                esFechaSoloDia('2027-02-14'),
                esFechaSoloDia('2027-02-14T00:00'),
                esFechaSoloDia('2027-02-14T19:00:00.000Z'),
                esFechaSoloDia('14/02/2027'),
                esFechaSoloDia(''),
                esFechaSoloDia(null),
                esFechaSoloDia(undefined),
                esFechaSoloDia(20270214)
            ];
            console.log(JSON.stringify(r));`;
        expect(JSON.parse(enZona(codigo, 'America/Bogota'))).toEqual([true, false, false, false, false, false, false, false]);
    });

    test('13. una fecha sin hora se construye como medianoche LOCAL (new Date(año, mes-1, día))', () => {
        const codigo = ayudantes() + `
            const f = fechaDeEvento('2027-02-14');
            const ref = new Date(2027, 1, 14);
            console.log(JSON.stringify([f.getTime() === ref.getTime(), f.getDate(), f.getMonth()]));`;
        expect(JSON.parse(enZona(codigo, 'America/Bogota'))).toEqual([true, 14, 1]);
    });

    test('14. una fecha CON hora se comporta igual que new Date de siempre', () => {
        const codigo = ayudantes() + `
            const valores = ['2027-03-01T19:00', '2027-03-01T19:00:30', '2027-03-01T19:00:00.000Z', '2026-12-31T23:59'];
            console.log(JSON.stringify(valores.map(v => fechaDeEvento(v).getTime() === new Date(v).getTime())));`;
        expect(JSON.parse(enZona(codigo, 'America/Bogota'))).toEqual([true, true, true, true]);
    });

    test('15. vacío y undefined dan Fecha inválida, igual que new Date de siempre (y null sigue dando época 0, como new Date(null) de toda la vida)', () => {
        const codigo = ayudantes() + `
            console.log(JSON.stringify([
                isNaN(fechaDeEvento('').getTime()),
                isNaN(fechaDeEvento(undefined).getTime()),
                fechaDeEvento(null).getTime(),
                fechaDeEvento(null).getTime() === new Date(null).getTime()
            ]));`;
        expect(JSON.parse(enZona(codigo, 'America/Bogota'))).toEqual([true, true, 0, true]);
    });

    test('16. barrido estático: ninguna línea activa de los 6 archivos construye new Date( desde la fecha de un evento', () => {
        // Excepciones justificadas: m.date y msg.date son la bandeja de CORREO del sistema (instantes
        // de mensajes con fecha y hora completa que entrega el servidor), no días de calendario de un
        // evento; la semántica del ayudante (medianoche local para «AAAA-MM-DD») no les aplica.
        const EXCEPCIONES = [/new Date\(m\.date\)/, /new Date\(msg\.date\)/];
        const PATRON = /new Date\([^()]*?\.(?:date|end_date|eventDate)\b/;
        const restos = [];
        for (const rel of SEIS) {
            fs.readFileSync(path.join(RAIZ, rel), 'utf8').split('\n').forEach((l, i) => {
                if (/^\s*(\/\/|\*|\/\*)/.test(l)) return;   // comentarios (incluye los «BLOQUE RETIRADO»)
                if (PATRON.test(l) && !EXCEPCIONES.some(re => re.test(l))) restos.push(rel + ':' + (i + 1) + ' ' + l.trim().slice(0, 100));
            });
        }
        expect(restos).toEqual([]);
    });

    test('17. las copias locales del ayudante (landing/portal/ticket) son idénticas en cuerpo a la canónica', () => {
        const copia = (rel, nombre) => {
            const texto = fs.readFileSync(path.join(RAIZ, rel), 'utf8');
            const m = new RegExp('^function ' + nombre + '\\(valor\\) \\{[\\s\\S]*?^\\}', 'm').exec(texto);
            return m ? m[0] : null;
        };
        for (const rel of SEIS.slice(1, 4)) {
            for (const nombre of ['fechaDeEvento', 'esFechaSoloDia']) {
                expect(extraer(UTILS_JS, nombre)).not.toBeNull();   // la canónica debe existir en utils.js
                expect([rel, copia(rel, nombre)]).toEqual([rel, extraer(UTILS_JS, nombre)]);
            }
        }
    });

    test('18. el formatDate del carrusel «Editar Evento» usa valorFechaHora (el cálculo con offset sólo queda comentado)', () => {
        const m = /const formatDate = \(d\) => \{[\s\S]*?\n                \};/.exec(APP_JS);
        expect(m).not.toBeNull();
        const activas = m[0].split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
        expect(activas).toContain('return valorFechaHora(d);');
        expect(activas).not.toMatch(/getTimezoneOffset|toISOString/);
    });

    test('19. el diálogo de aplazar evento usa valorFechaHora (new Date(ev.date).toISOString ya no queda activo)', () => {
        const activas = APP_JS.split('\n').filter(l => !/^\s*\/\//.test(l));
        const linea = activas.find(l => l.indexOf('new-event-date') > -1);
        expect(linea).toContain('valorFechaHora(ev.date)');
        expect(activas.filter(l => /new Date\((ev|event)\.date\)\.toISOString/.test(l))).toEqual([]);
    });
});
