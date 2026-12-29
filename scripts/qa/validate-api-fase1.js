// validate-api-fase1.js — validación EN VIVO por la API de lo cerrado en la Fase 1 de la auditoría 2026-12-28
// (integridad de datos): conmutador de base retirado, calendario con conteos reales, deshacer/rehacer, clonado
// completo, pre-inscripciones con aprobación y borrado de evento limpio.
// Uso: BASE=https://chek.smarteventos.co EXPECT=12.44.856 ADMIN_TOKEN=… PROD_TOKEN=… node scripts/qa/validate-api-fase1.js
// Crea eventos de prueba "QA auditoria F1 (borrar)", los usa todo y los borra al final. No imprime tokens.
const BASE = process.env.BASE || 'https://chek.smarteventos.co';
const EXPECT = (process.env.EXPECT || require('../../package.json').version).replace(/^v/, '');
const A = process.env.ADMIN_TOKEN, P = process.env.PROD_TOKEN;
const path = require('path');
const fs = require('fs');
const QA_DIR = __dirname;
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const events = [];

async function req(method, path, { token, body, headers = {} } = {}) {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (token) h['Authorization'] = 'Bearer ' + token;
    const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(25000) });
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch (e) { data = text; }
    return { status: res.status, data };
}
async function captcha() {
    const c = await req('GET', '/api/captcha');
    const ans = Function('return (' + String(c.data.question).replace(/×/g, '*') + ')')();
    return { token: c.data.token, ans };
}
async function registrar(payload) {
    const c = await captcha();
    return req('POST', '/api/public-register', { body: Object.assign({ event_id: payload.event_id, agreement: true, captcha_token: c.token, captcha_answer: String(c.ans) }, payload) });
}
function ultimaJson(texto) {
    // eslint-disable-next-line no-control-regex -- quita los colores de la bitácora del contenedor
    const lineas = String(texto).split('\n').map(l => l.replace(/\x1b\[[0-9;]*m/, '').trim()).filter(Boolean).reverse();
    for (const l of lineas) { try { return JSON.parse(l); } catch (e) {} }
    throw new Error('sin JSON en la salida: ' + String(texto).slice(-160));
}
const esLocal = /^https?:\/\/(127\.0\.0\.1|localhost)/.test(BASE);
// Cuenta, en la maestra, las filas que quedan con el event_id en TODAS las tablas con esa columna.
// En producción corre dentro del contenedor por ssh; en local, contra la base de la instancia de prueba.
function huérfanos(eventId) {
    const { execFileSync } = require('child_process');
    const guion = fs.readFileSync(path.join(QA_DIR, 'qa-guest.js'));
    if (esLocal) {
        const env = Object.assign({}, process.env, { DATA_PATH: process.env.QA_DATA_DIR || '/tmp/check-local-qa', NODE_ENV: 'production', MODE: 'list-orphans', EVENT: eventId });
        return ultimaJson(execFileSync('node', ['-'], { cwd: path.join(QA_DIR, '..', '..'), env, input: guion, encoding: 'utf8' }));
    }
    return ultimaJson(execFileSync('ssh', ['-o', 'BatchMode=yes', 'contabo', 'sudo -n docker exec -i -e MODE=list-orphans -e EVENT=' + eventId + ' check-app node -'], { input: guion, encoding: 'utf8' }));
}

(async () => {
    try {
        // ── 0. versión servida
        const v = await req('GET', '/api/app-version');
        String(v.data.version).replace(/^v/, '') === EXPECT ? ok('0. versión servida', v.data.version) : ko('0. versión servida', JSON.stringify(v.data));

        // ── 1. evento de prueba con base propia: 2 categorías, 3 asistentes, 2 sesiones, 1 encuesta con 2 preguntas
        const e = await req('POST', '/api/events', { token: A, body: { name: 'QA auditoria F1 (borrar)', date: '2027-03-01T19:00:00.000Z', location: 'QA', description: 'evento de prueba Fase 1' } });
        if (!e.data.eventId) { ko('1. crear evento de prueba', JSON.stringify(e.data)); throw new Error('stop'); }
        const paso1 = []; // lo que fue fallando al preparar el evento
        const E = e.data.eventId; events.push(E);
        const cats = [];
        for (const nombre of ['General', 'VIP']) { const c = await req('POST', '/api/guests/' + E + '/categories', { token: A, body: { name: nombre, price: 0, capacity: 100 } }); if (!c.data.id) paso1.push('categoría ' + c.status + ' ' + JSON.stringify(c.data).slice(0, 80)); cats.push(c.data.id); }
        for (let i = 0; i < 3; i++) await req('POST', '/api/events/' + E + '/attendance', { token: A, body: { name: 'Asistente ' + (i + 1), organization: 'QA', category_id: cats[i % 2] } });
        for (let i = 0; i < 2; i++) { const r = await req('POST', '/api/sessions/' + E, { token: A, body: { title: 'Sesión ' + (i + 1), date: '2027-03-01', start_time: (10 + i * 2) + ':00:00', end_time: (11 + i * 2) + ':00:00' } }); if (![200, 201].includes(r.status)) paso1.push('sesión ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 80)); }
        const tpl = await req('POST', '/api/events/' + E + '/templates', { token: A, body: { title: 'Encuesta QA' } });
        if (!tpl.data.id) paso1.push('encuesta ' + tpl.status + ' ' + JSON.stringify(tpl.data).slice(0, 80));
        for (let i = 0; i < 2; i++) { const r = await req('POST', '/api/events/templates/' + tpl.data.id + '/questions', { token: A, body: { title: 'Pregunta ' + (i + 1), type: 'short_text', order_index: i } }); if (![200, 201].includes(r.status)) paso1.push('pregunta ' + r.status + ' ' + JSON.stringify(r.data).slice(0, 80)); }
        const lista0 = await req('GET', '/api/events/' + E + '/attendance', { token: A });
        (Array.isArray(lista0.data) && lista0.data.length === 3 && paso1.length === 0) ? ok('1. evento de prueba con 3 asistentes, 2 categorías, 2 sesiones y 1 encuesta') : ko('1. evento de prueba', 'asistentes=' + (Array.isArray(lista0.data) ? lista0.data.length : JSON.stringify(lista0.data).slice(0, 80)) + ' · fallos al preparar: ' + (paso1.join(' | ') || 'ninguno'));

        // ── 2. conmutador de base RETIRADO (decisión del dueño)
        const cPost = await req('POST', '/api/events/' + E + '/database', { token: A });
        const cDel = await req('DELETE', '/api/events/' + E + '/database', { token: A });
        (cPost.status === 410 && cDel.status === 410) ? ok('2. crear/borrar la base del evento responde 410 (retirado)') : ko('2. el conmutador sigue vivo', 'POST ' + cPost.status + ' / DELETE ' + cDel.status);
        const listaTras = await req('GET', '/api/events/' + E + '/attendance', { token: A });
        (Array.isArray(listaTras.data) && listaTras.data.length === 3) ? ok('2b. los asistentes siguen intactos tras el intento') : ko('2b. los asistentes cambiaron tras el intento');

        // ── 3. calendario con conteos reales (evento con base propia)
        const cal = await req('GET', '/api/events/calendar/data?year=2027&month=3', { token: A });
        const fila = Array.isArray(cal.data.events) ? cal.data.events.find(x => String(x.id) === String(E)) : null;
        (fila && fila.guest_count === 3) ? ok('3. el calendario cuenta los asistentes de la base del evento', 'guest_count=' + (fila && fila.guest_count)) : ko('3. el calendario no cuenta bien', JSON.stringify(fila || cal.data).slice(0, 140));

        // ── 4. deshacer / rehacer un cambio del evento
        const nombre0 = 'QA auditoria F1 (borrar)';
        const put = await req('PUT', '/api/events/' + E, { token: A, body: { name: nombre0 + ' RENOMBRADO' } });
        const det1 = await req('GET', '/api/events/' + E, { token: A });
        const hist = await req('GET', '/api/events/' + E + '/changes', { token: A });
        const items = Array.isArray(hist.data) ? hist.data : (hist.data.items || hist.data.changes || hist.data.data || []);
        const cambio = Array.isArray(items) ? items[0] : null;
        const idCambio = cambio && (cambio.id || cambio.changeId);
        if (!(put.status === 200 && det1.data.name === nombre0 + ' RENOMBRADO')) { ko('4. renombrar el evento', put.status + ' ' + JSON.stringify(put.data).slice(0, 100)); }
        else if (!idCambio) { ko('4. el historial de cambios no trae el cambio', JSON.stringify(hist.data).slice(0, 160)); }
        else {
            ok('4. renombrar el evento deja constancia en el historial', 'cambios=' + items.length);
            const sinAcceso = await req('POST', '/api/events/' + E + '/changes/' + idCambio + '/undo', { token: P });
            [401, 403].includes(sinAcceso.status) ? ok('4b. quien no es dueño no puede deshacer', sinAcceso.status) : ko('4b. un usuario ajeno deshizo', sinAcceso.status);
            const undo = await req('POST', '/api/events/' + E + '/changes/' + idCambio + '/undo', { token: A });
            const det2 = await req('GET', '/api/events/' + E, { token: A });
            (undo.status === 200 && det2.data.name === nombre0) ? ok('4c. deshacer restaura el nombre anterior') : ko('4c. deshacer no restaura', undo.status + ' ' + JSON.stringify(undo.data).slice(0, 120) + ' nombre=' + det2.data.name);
            const undo2 = await req('POST', '/api/events/' + E + '/changes/' + idCambio + '/undo', { token: A });
            undo2.status === 409 ? ok('4d. no se puede deshacer dos veces lo mismo', String(undo2.status)) : ko('4d. el segundo deshacer no se rechazó', undo2.status + ' nombre=' + (await req('GET', '/api/events/' + E, { token: A })).data.name);
            const redo = await req('POST', '/api/events/' + E + '/changes/' + idCambio + '/redo', { token: A });
            const det3 = await req('GET', '/api/events/' + E, { token: A });
            (redo.status === 200 && det3.data.name === nombre0 + ' RENOMBRADO') ? ok('4e. rehacer vuelve al nombre nuevo') : ko('4e. rehacer no restaura', redo.status + ' nombre=' + det3.data.name);
        }

        // ── 5. clonado completo
        const clo = await req('POST', '/api/events/' + E + '/clone', { token: A, body: { copy_guests: true, copyGuests: true, include_guests: true } });
        if (!clo.data || !clo.data.eventId) { ko('5. clonar el evento', clo.status + ' ' + JSON.stringify(clo.data).slice(0, 140)); }
        else {
            const C = clo.data.eventId; events.push(C);
            const catsC = await req('GET', '/api/guests/' + C + '/categories', { token: A });
            const listaC = await req('GET', '/api/events/' + C + '/attendance', { token: A });
            const sesC = await req('GET', '/api/sessions/' + C, { token: A });
            const idsCats = new Set((Array.isArray(catsC.data) ? catsC.data : []).map(x => String(x.id)));
            const huéspedesOk = Array.isArray(listaC.data) && listaC.data.length === 3 && listaC.data.every(g => !g.category_id || idsCats.has(String(g.category_id)));
            const idsOrig = new Set(cats.map(String));
            const idsNuevos = Array.from(idsCats).every(id => !idsOrig.has(id));
            (idsCats.size === 2 && idsNuevos) ? ok('5. la copia trae sus 2 categorías con ids propios') : ko('5. categorías de la copia', 'n=' + idsCats.size + ' propias=' + idsNuevos);
            (listaC.data.length === 3 && huéspedesOk) ? ok('5b. los 3 asistentes copiados apuntan a categorías de la copia') : ko('5b. asistentes copiados con categoría huérfana', JSON.stringify((listaC.data || []).map(g => g.category_id)).slice(0, 160));
            (Array.isArray(sesC.data) ? sesC.data.length : 0) === 2 ? ok('5c. la copia trae las 2 sesiones de la agenda') : ko('5c. sesiones de la copia', sesC.status + ' n=' + (Array.isArray(sesC.data) ? sesC.data.length : 'no es lista') + ' ' + JSON.stringify(sesC.data).slice(0, 120));
            const encC = await req('GET', '/api/events/' + C + '/templates', { token: A });
            const encs = Array.isArray(encC.data) ? encC.data : (encC.data.items || encC.data.templates || []);
            (encs.length === 1) ? ok('5d. la copia trae la encuesta') : ko('5d. encuestas de la copia', encC.status + ' ' + JSON.stringify(encC.data).slice(0, 120));
            if (encs.length === 1) {
                const pigs = await req('GET', '/api/events/templates/' + encs[0].id + '/questions', { token: A });
                const listaP = Array.isArray(pigs.data) ? pigs.data : (pigs.data.items || pigs.data.questions || []);
                listaP.length === 2 ? ok('5e. la encuesta copiada trae sus 2 preguntas') : ko('5e. preguntas de la encuesta copiada', pigs.status + ' ' + JSON.stringify(pigs.data).slice(0, 120));
            }
        }

        // ── 6. pre-inscripciones (ajuste por evento, apagado por defecto)
        const det = await req('GET', '/api/events/' + E, { token: A });
        (!det.data.pre_registration_enabled) ? ok('6. el ajuste de pre-inscripción viene apagado') : ko('6. el ajuste viene encendido', String(det.data.pre_registration_enabled));
        const rNormal = await registrar({ event_id: E, name: 'Directo', email: 'directo.f1@qa.test' });
        (rNormal.status === 200 || rNormal.status === 201) && !rNormal.data.pending ? ok('6b. apagado: el registro entra directo como hoy') : ko('6b. apagado: el registro no entra directo', rNormal.status + ' ' + JSON.stringify(rNormal.data).slice(0, 120));
        const sw = await req('PUT', '/api/events/' + E, { token: A, body: { pre_registration_enabled: true } });
        const det2 = await req('GET', '/api/events/' + E, { token: A });
        ((sw.status === 200) && (det2.data.pre_registration_enabled === 1 || det2.data.pre_registration_enabled === true)) ? ok('6c. encender el ajuste se guarda') : ko('6c. el ajuste no se guardó', sw.status + ' ' + JSON.stringify(sw.data).slice(0, 120) + ' valor=' + det2.data.pre_registration_enabled);
        const rPend = await registrar({ event_id: E, name: 'Pendiente Uno', email: 'pendiente.f1@qa.test' });
        (rPend.status === 201 && rPend.data.pending === true) ? ok('6d. encendido: el registro queda pendiente de aprobación', rPend.status) : ko('6d. encendido: el registro no quedó pendiente', rPend.status + ' ' + JSON.stringify(rPend.data).slice(0, 140));
        const listaP = await req('GET', '/api/events/' + E + '/attendance', { token: A });
        (Array.isArray(listaP.data) && listaP.data.filter(g => String(g.client_email || '').toLowerCase() === 'pendiente.f1@qa.test').length === 0) ? ok('6e. el pendiente NO aparece como asistente') : ko('6e. el pendiente se coló en la lista de asistentes');
        const rDup = await registrar({ event_id: E, name: 'Pendiente Uno', email: 'pendiente.f1@qa.test' });
        rDup.status === 409 ? ok('6f. repetir el correo pendiente → 409') : ko('6f. el duplicado no se rechazó', rDup.status);
        const preAjeno = await req('GET', '/api/events/' + E + '/pre-registrations', { token: P });
        [401, 403].includes(preAjeno.status) ? ok('6g. quien no es dueño no ve las pre-inscripciones', preAjeno.status) : ko('6g. un usuario ajeno vio las pre-inscripciones', preAjeno.status);
        const pre = await req('GET', '/api/events/' + E + '/pre-registrations?status=pending', { token: A });
        const itemsPre = Array.isArray(pre.data) ? pre.data : (pre.data.items || []);
        if (!(itemsPre.length === 1 && itemsPre[0].id)) { ko('6h. listar pendientes', pre.status + ' ' + JSON.stringify(pre.data).slice(0, 160)); }
        else {
            ok('6h. listar pendientes', 'pendientes=' + itemsPre.length);
            const apr = await req('POST', '/api/events/' + E + '/pre-registrations/' + itemsPre[0].id + '/approve', { token: A });
            (apr.status === 200 && apr.data.guest && apr.data.guest.qr_token) ? ok('6i. aprobar crea el asistente con su código QR') : ko('6i. aprobar no creó el asistente', apr.status + ' ' + JSON.stringify(apr.data).slice(0, 140));
            const apr2 = await req('POST', '/api/events/' + E + '/pre-registrations/' + itemsPre[0].id + '/approve', { token: A });
            apr2.status === 409 ? ok('6j. aprobar dos veces → 409') : ko('6j. el segundo aprobar no se rechazó', apr2.status);
            const r2 = await registrar({ event_id: E, name: 'Pendiente Dos', email: 'pendiente2.f1@qa.test' });
            const pre2 = await req('GET', '/api/events/' + E + '/pre-registrations?status=pending', { token: A });
            const it2 = Array.isArray(pre2.data) ? pre2.data : (pre2.data.items || []);
            const id2 = it2.length ? it2[0].id : null;
            const rej = id2 ? await req('POST', '/api/events/' + E + '/pre-registrations/' + id2 + '/reject', { token: A }) : { status: 0 };
            const preRej = await req('GET', '/api/events/' + E + '/pre-registrations?status=rejected', { token: A });
            const itRej = Array.isArray(preRej.data) ? preRej.data : (preRej.data.items || []);
            (r2.status === 201 && rej.status === 200 && itRej.length === 1) ? ok('6k. rechazar deja la pre-inscripción en rechazadas') : ko('6k. rechazar', r2.status + ' / ' + rej.status + ' rechazadas=' + itRej.length);
        }
        // ── 6z. una copia hecha con el ajuste encendido lo hereda (el clon copia también la configuración)
        const clo2 = await req('POST', '/api/events/' + E + '/clone', { token: A, body: {} });
        if (!clo2.data || !clo2.data.eventId) { ko('6z. clonar con el ajuste encendido', clo2.status + ' ' + JSON.stringify(clo2.data).slice(0, 140)); }
        else {
            events.push(clo2.data.eventId);
            const detC = await req('GET', '/api/events/' + clo2.data.eventId, { token: A });
            const heredado = detC.data.pre_registration_enabled === 1 || detC.data.pre_registration_enabled === true;
            const kioscoPropio = !!detC.data.kiosk_token && detC.data.kiosk_token !== det2.data.kiosk_token;
            (heredado && kioscoPropio) ? ok('6z. la copia hereda el ajuste de pre-inscripción y recibe clave de kiosco propia') : ko('6z. la copia no heredó la configuración', 'ajuste=' + detC.data.pre_registration_enabled + ' kiosco propio=' + kioscoPropio);
        }
        await req('PUT', '/api/events/' + E, { token: A, body: { pre_registration_enabled: false } });

        // ── 7. borrado limpio y transaccional (todos los eventos de prueba, con sus filas en la maestra)
        for (const id of events) {
            const d = await req('DELETE', '/api/events/' + id, { token: A });
            const chk = await req('GET', '/api/events/' + id, { token: A });
            chk.status === 404 ? ok('7. evento de prueba borrado', id.slice(0, 8) + '… DELETE ' + d.status) : ko('7. el evento de prueba NO se borró', id.slice(0, 8) + '… GET ' + chk.status);
        }
        for (const id of events) {
            const o = (() => { try { return huérfanos(id); } catch (e) { return { error: e.message }; } })();
            if (o.error) { ko('7b. no se pudo contar las filas del evento en la maestra', id.slice(0, 8) + '… ' + o.error); continue; }
            // Consentimientos incluidos: en producción consent_logs vive fuera de la lista fija del borrado
            const conFilas = Object.entries(o).filter(([k, n]) => k[0] !== '_' && typeof n === 'number' && n > 0);
            conFilas.length === 0 ? ok('7b. sin filas del evento en ninguna de las tablas de la maestra', id.slice(0, 8) + '… ' + o._tablas + ' tablas revisadas') : ko('7b. quedaron filas del evento en la maestra', id.slice(0, 8) + '… ' + JSON.stringify(Object.fromEntries(conFilas)));
        }
    } catch (err) {
        ko('validación interrumpida', err.message);
        for (const id of events) { try { await req('DELETE', '/api/events/' + id, { token: A }); } catch (e) {} }
    } finally {
        const pass = results.filter(x => x.startsWith('PASS')).length, fail = results.filter(x => x.startsWith('FAIL')).length;
        console.log('\n━━ RESULTADO FASE 1: ' + pass + ' PASS · ' + fail + ' FAIL ━━');
        fs.writeFileSync(path.join(QA_DIR, 'results-api-fase1-' + EXPECT + '-' + Date.now() + '.txt'), results.join('\n') + '\n');
        process.exit(fail ? 1 : 0);
    }
})();
