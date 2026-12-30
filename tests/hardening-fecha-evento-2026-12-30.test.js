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
