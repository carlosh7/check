/* global FormData */
// validate-api.js — validación EN VIVO por la API de lo cerrado en la auditoría 2026-12-28 (Fase 0).
// Uso: BASE=https://chek.smarteventos.co EXPECT=12.44.856 ADMIN_TOKEN=… PROD_TOKEN=… node scripts/qa/validate-api.js
// Crea un evento de prueba "QA auditoría F0 (borrar)", lo usa todo y lo borra al final.
const BASE = process.env.BASE || 'https://chek.smarteventos.co';
const EXPECT = (process.env.EXPECT || require('../../package.json').version).replace(/^v/, ''); // la del package.json salvo que se indique otra
const A = process.env.ADMIN_TOKEN, P = process.env.PROD_TOKEN;
const path = require('path');
const QA_DIR = __dirname; // scripts/qa
const { io } = require('socket.io-client');
const fs = require('fs');
const results = [];
let EVENT = null, FORT = null, GUEST = null, KT = null, QUIZ = null;
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };

async function req(method, path, { token, body, headers = {} } = {}) {
    const h = { ...headers };
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (token) h['Authorization'] = 'Bearer ' + token;
    // v12.44.860: UN reintento sólo si no llega respuesta (error de red), nunca ante un 4xx/5xx, que es un
    // resultado. Pasa tras subir al álbum un archivo que el servidor rechaza enseguida sin leerlo entero:
    // esa conexión queda a medias y la petición siguiente que la reutiliza se cae («fetch failed»). Los
    // navegadores reintentan solos en ese caso; aquí se imita.
    let res;
    for (let intento = 0; ; intento++) {
        try {
            res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(25000) });
            break;
        } catch (e) {
            if (intento >= 1 || e.name === 'TimeoutError' || e.name === 'AbortError') throw e;
            await new Promise(r => setTimeout(r, 300));
        }
    }
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch (e) { data = text; }
    return { status: res.status, data };
}
async function captcha() {
    const c = await req('GET', '/api/captcha');
    const ans = Function('return (' + String(c.data.question).replace(/×/g, '*') + ')')();
    return { token: c.data.token, ans };
}
// La salida del contenedor mezcla la bitácora de la aplicación y el JSON del script: se toma la última línea que sea JSON.
function ultimaJson(texto) {
    // eslint-disable-next-line no-control-regex -- quita los colores de la bitácora del contenedor
    const lineas = String(texto).split('\n').map(function(l) { return l.replace(/\x1b\[[0-9;]*m/, '').trim(); }).filter(Boolean).reverse();
    for (const l of lineas) { try { return JSON.parse(l); } catch (e) {} }
    throw new Error('sin JSON en la salida: ' + String(texto).slice(-160));
}
function connect(token) {
    return new Promise((resolve) => {
        const s = io(BASE, { transports: ['websocket'], reconnection: false, auth: token ? { token } : {} });
        s.on('connect', () => resolve(s));
        s.on('connect_error', () => resolve(s));
        setTimeout(() => resolve(s), 6000);
    });
}
function joinAck(s, room) {
    return new Promise((resolve) => {
        const t = setTimeout(() => resolve('sin-respuesta'), 5000);
        s.emit('join_event', room, (a) => { clearTimeout(t); resolve(a); });
    });
}
function waitFor(s, ev, ms) {
    return new Promise((resolve) => { const t = setTimeout(() => resolve(null), ms); s.once(ev, (d) => { clearTimeout(t); resolve(d); }); });
}

(async () => {
    try {
        // ── 0. versión servida
        const v = await req('GET', '/api/app-version');
        String(v.data.version).replace(/^v/, '') === EXPECT ? ok('0. versión servida', v.data.version) : ko('0. versión servida', JSON.stringify(v.data));
        const idx = await (await fetch(BASE + '/', { signal: AbortSignal.timeout(20000) })).text();
        idx.includes('?v=' + EXPECT) ? ok('0b. index.html carga ?v=' + EXPECT) : ko('0b. index.html no trae ?v=' + EXPECT + ' (la página trae ' + ((idx.match(/\?v=(\d+\.\d+\.\d+)/) || [])[1] || 'sin ?v=') + ')');

        // ── 1-2. estado de salud
        const h1 = await req('GET', '/api/health/full');
        const k1 = Object.keys(h1.data || {});
        ['disk', 'memory', 'encryption', 'database', 'version'].every(k => !k1.includes(k)) ? ok('1. health/full anónimo sin detalle (' + h1.status + ')', 'campos: ' + k1.join(',')) : ko('1. health/full anónimo EXPONE', k1.join(','));
        const h2 = await req('GET', '/api/health/full', { token: A });
        (h2.data.database && h2.data.encryption) ? ok('2. health/full ADMIN con detalle', 'bd=' + h2.data.database.status + ' cifrado=' + h2.data.encryption.status) : ko('2. health/full ADMIN sin detalle', JSON.stringify(h2.data).slice(0, 140));

        // ── 3. evento nuevo con token de kiosco
        const e = await req('POST', '/api/events', { token: A, body: { name: 'QA auditoria F0 (borrar)', date: '2027-03-01T19:00:00.000Z', location: 'QA', description: 'evento de prueba de la auditoria 2026-12-28' } });
        EVENT = e.data.eventId;
        if (!EVENT) { ko('3. crear evento de prueba', JSON.stringify(e.data)); throw new Error('stop'); }
        const row = await req('GET', '/api/events/' + EVENT, { token: A });
        KT = row.data.kiosk_token;
        KT ? ok('3. evento nuevo trae token de kiosco', String(KT).slice(0, 8) + '…') : ko('3. evento nuevo SIN token de kiosco');
        // 3b. renovar la clave: el detalle debe entregar la NUEVA al instante (antes seguía 5 min en caché)
        const rot = await req('POST', '/api/events/' + EVENT + '/kiosk-token', { token: A });
        const row2 = await req('GET', '/api/events/' + EVENT, { token: A });
        if (rot.status === 200 && row2.data.kiosk_token && row2.data.kiosk_token === rot.data.kioskToken && row2.data.kiosk_token !== KT) {
            ok('3b. renovar clave → el detalle entrega la nueva al instante');
            const vieja = await req('GET', '/api/kiosk/' + EVENT + '/search?q=ana&kt=' + KT);
            vieja.status === 403 ? ok('3c. la clave anterior ya no abre el kiosco', String(vieja.status)) : ko('3c. la clave anterior sigue abriendo el kiosco', String(vieja.status));
            KT = rot.data.kioskToken;
        } else { ko('3b. renovar clave no se refleja en el detalle', rot.status + ' rot=' + String(rot.data.kioskToken).slice(0, 8) + ' det=' + String(row2.data.kiosk_token).slice(0, 8)); }
        const rotAj = await req('POST', '/api/events/' + EVENT + '/kiosk-token', { token: P });
        [401, 403].includes(rotAj.status) ? ok('3d. usuario ajeno no renueva la clave', String(rotAj.status)) : ko('3d. usuario ajeno renovó la clave', String(rotAj.status));
        const kSin = await req('GET', '/api/kiosk/' + EVENT + '/search?q=ana');
        kSin.status === 403 ? ok('3e. kiosco sin clave rechazado', String(kSin.status)) : ko('3e. kiosco sin clave sigue abierto', String(kSin.status));
        await req('PUT', '/api/events/' + EVENT, { token: A, body: { payment_required: true, currency: 'USD' } });

        // ── 4. pago obligatorio
        const cat = await req('POST', '/api/guests/' + EVENT + '/categories', { token: A, body: { name: 'VIP', price: 500, capacity: 100 } });
        let c = await captcha();
        const r4 = await req('POST', '/api/public-register', { body: { event_id: EVENT, name: 'Colado', email: 'colado@qa.test', category_id: cat.data.id, agreement: true, captcha_token: c.token, captcha_answer: String(c.ans) } });
        (r4.status === 400 && r4.data.payment_required === true) ? ok('4. registro SIN pagar rechazado en evento de pago', r4.status + ' ' + JSON.stringify(r4.data)) : ko('4. evasión de pago sigue posible', r4.status + ' ' + JSON.stringify(r4.data));
        c = await captcha();
        const r4b = await req('POST', '/api/public-register', { body: { event_id: EVENT, name: 'Colado', email: 'colado2@qa.test', agreement: true, captcha_token: c.token, captcha_answer: String(c.ans) } });
        (r4b.status === 400 && r4b.data.payment_required === true) ? ok('4b. sin categoría tampoco entra') : ko('4b. entró sin categoría en evento de pago', r4b.status + ' ' + JSON.stringify(r4b.data));

        // ── 5. validación del registro
        c = await captcha();
        const r5 = await req('POST', '/api/public-register', { body: { event_id: EVENT, name: 'X', email: 'no-es-correo', agreement: true, captcha_token: c.token, captcha_answer: String(c.ans) } });
        r5.status === 400 ? ok('5. email inválido rechazado', JSON.stringify(r5.data).slice(0, 100)) : ko('5. email inválido aceptado', r5.status);
        await req('PUT', '/api/events/' + EVENT, { token: A, body: { payment_required: false } });
        await req('PUT', '/api/events/' + EVENT, { token: A, body: { status: 'INACTIVE' } });
        c = await captcha();
        const r5b = await req('POST', '/api/public-register', { body: { event_id: EVENT, name: 'Y', email: 'y@qa.test', agreement: true, captcha_token: c.token, captcha_answer: String(c.ans) } });
        r5b.status === 400 ? ok('5b. evento INACTIVE no acepta registros', JSON.stringify(r5b.data).slice(0, 80)) : ko('5b. evento INACTIVE aceptó un registro', r5b.status + ' ' + JSON.stringify(r5b.data).slice(0, 100));
        await req('PUT', '/api/events/' + EVENT, { token: A, body: { status: 'ACTIVE' } });

        // ── 6. ranking con control
        const l1 = await req('GET', '/api/leaderboard/' + EVENT);
        [401, 403].includes(l1.status) ? ok('6. ranking anónimo rechazado (evento con token)', l1.status) : ko('6. ranking anónimo sigue abierto', l1.status + ' ' + JSON.stringify(l1.data).slice(0, 100));
        const l2 = await req('GET', '/api/leaderboard/' + EVENT + '?kt=' + KT);
        l2.status === 200 ? ok('6b. ranking con token de kiosco → 200') : ko('6b. ranking con token de kiosco falla', l2.status + ' ' + JSON.stringify(l2.data).slice(0, 100));

        // ── 7. asistente que vive solo en la BD del evento
        const g = await req('POST', '/api/events/' + EVENT + '/attendance', { token: A, body: { name: 'Asistente Solo Evento', organization: 'QA S.A.' } });
        GUEST = g.data.id;
        const t7 = await req('GET', '/api/guests/qr/' + GUEST + '/token', { headers: { 'x-kiosk-token': KT } });
        t7.status === 200 && t7.data.token ? ok('7. token QR de asistente solo en BD de evento', t7.status) : ko('7. no encuentra el asistente en la BD del evento', t7.status + ' ' + JSON.stringify(t7.data).slice(0, 100));
        const c7 = await req('POST', '/api/kiosk/checkin', { headers: { 'x-kiosk-token': KT }, body: { guest_token: t7.data.token } });
        c7.status === 200 && c7.data.success ? ok('7b. check-in de kiosco sobre asistente de la BD del evento') : ko('7b. check-in de kiosco falla', c7.status + ' ' + JSON.stringify(c7.data).slice(0, 100));

        // ── 8. promoción: enlace de edición con clave
        const f = await req('POST', '/api/fortunas/events/' + EVENT + '/fortunas', { token: A, body: { name: 'QA Promo (borrar)' } });
        FORT = f.data.id;
        await req('PUT', '/api/fortunas/' + FORT, { token: A, body: { status: 'published' } });
        const prize = [{ type: 'cupon', label: '100% GRATIS', value: 'TODOGRATIS', quantity: 9999, chance: 99 }, { type: 'sin_premio', label: 'Nada', chance: 1 }];
        const p1 = await req('PUT', '/api/fortunas/' + FORT + '/public-config', { body: { prizes: prize } });
        p1.status === 403 ? ok('8. premios SIN clave rechazados', p1.status + ' ' + JSON.stringify(p1.data)) : ko('8. cualquiera sigue reescribiendo premios', p1.status + ' ' + JSON.stringify(p1.data).slice(0, 100));
        const link = await req('GET', '/api/fortunas/' + FORT + '/edit-link', { token: A });
        (link.status === 200 && link.data.editKey && String(link.data.url).includes('?k=')) ? ok('8b. enlace de edición para quien tiene sesión', String(link.data.url).replace(/k=.*/, 'k=…')) : ko('8b. edit-link falla', link.status + ' ' + JSON.stringify(link.data).slice(0, 120));
        const p2 = await req('PUT', '/api/fortunas/' + FORT + '/public-config?k=' + link.data.editKey, { body: { prizes: prize } });
        p2.status === 200 ? ok('8c. con la clave sí se guardan los premios') : ko('8c. con la clave falla', p2.status + ' ' + JSON.stringify(p2.data).slice(0, 100));
        const p3 = await req('PUT', '/api/fortunas/' + FORT + '/public-config', { token: P, body: { prizes: prize } });
        [401, 403].includes(p3.status) ? ok('8d. PRODUCTOR ajeno al evento no edita', p3.status) : ko('8d. PRODUCTOR ajeno editó premios', p3.status + ' ' + JSON.stringify(p3.data).slice(0, 100));
        const l3 = await req('GET', '/api/fortunas/' + FORT + '/edit-link', { token: P });
        [401, 403].includes(l3.status) ? ok('8e. PRODUCTOR ajeno no obtiene el enlace', l3.status) : ko('8e. PRODUCTOR ajeno obtuvo el enlace', l3.status);

        // ── 8f-8i. el editor del QUIZ por enlace: carga con las respuestas correctas y guardar no las borra
        // (hallazgo de integración: el editor cargaba por la ruta pública, que no trae "correct" desde la v12.44.848)
        const qz = await req('POST', '/api/quizzes/events/' + EVENT + '/quizzes', { token: A, body: { name: 'QA Quiz (borrar)' } });
        QUIZ = qz.data && qz.data.id;
        const qs = [{ type: 'multiple', title: '¿2+2?', answers: [{ text: '4', correct: true }, { text: '5', correct: false }] }];
        const qput = await req('PUT', '/api/quizzes/' + QUIZ, { token: A, body: { status: 'published', questions: qs } });
        if (qput.status === 200 && QUIZ) {
            const ql = await req('GET', '/api/quizzes/' + QUIZ + '/edit-link', { token: A });
            const qpub = await req('GET', '/api/quizzes/' + QUIZ + '/public');
            !String(JSON.stringify(qpub.data)).includes('"correct"') ? ok('8f. la ruta pública del quiz NO entrega la respuesta correcta') : ko('8f. la ruta pública del quiz entrega la respuesta correcta', JSON.stringify(qpub.data).slice(0, 160));
            const qnokey = await req('GET', '/api/quizzes/' + QUIZ + '/public-editor');
            qnokey.status === 403 ? ok('8g. editor del quiz sin clave → 403', String(qnokey.status)) : ko('8g. editor del quiz sin clave abierto', qnokey.status + ' ' + JSON.stringify(qnokey.data).slice(0, 120));
            const qkey = await req('GET', '/api/quizzes/' + QUIZ + '/public-editor', { headers: { 'x-edit-key': ql.data.editKey } });
            const firstCorrect = qkey.data && qkey.data.questions && qkey.data.questions[0] && qkey.data.questions[0].answers && qkey.data.questions[0].answers[0] && qkey.data.questions[0].answers[0].correct === true;
            (qkey.status === 200 && firstCorrect) ? ok('8h. editor del quiz con clave (cabecera x-edit-key) carga la respuesta correcta') : ko('8h. el editor con clave no trae la respuesta correcta', qkey.status + ' ' + JSON.stringify(qkey.data).slice(0, 160));
            const qsave = await req('PUT', '/api/quizzes/' + QUIZ + '/public-config?k=' + ql.data.editKey, { body: { name: 'QA Quiz (borrar) editado', questions: qs } });
            const qafter = await req('GET', '/api/quizzes/' + QUIZ + '/public-editor', { headers: { 'x-edit-key': ql.data.editKey } });
            const stillCorrect = qafter.data && qafter.data.questions && qafter.data.questions[0] && qafter.data.questions[0].answers && qafter.data.questions[0].answers[0] && qafter.data.questions[0].answers[0].correct === true;
            (qsave.status === 200 && stillCorrect) ? ok('8i. guardar desde el enlace con la clave conserva la respuesta correcta') : ko('8i. guardar desde el enlace perdió la respuesta correcta', qsave.status + ' ' + JSON.stringify(qafter.data).slice(0, 160));
        } else { ko('8f. crear/publicar quiz de prueba', qput.status + ' ' + JSON.stringify(qput.data).slice(0, 120)); }

        // ── 9. álbum: subir a un evento ajeno
        const fd = new FormData();
        fd.append('event_id', EVENT);
        fd.append('photo', new Blob([Buffer.from('no-es-imagen')], { type: 'image/jpeg' }), 'x.jpg');
        const up = await fetch(BASE + '/api/album/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + P }, body: fd, signal: AbortSignal.timeout(25000) });
        up.status === 403 ? ok('9. subir foto a evento ajeno rechazado', String(up.status)) : ko('9. usuario ajeno subió foto', String(up.status) + ' ' + (await up.text()).slice(0, 100));

        // ── 10. baja con confirmación
        const unsubTok = 'qa-unsub-' + Date.now();
        const { execFileSync } = require('child_process');
        // v12.44.860: QA_CONTAINER=<nombre> ejecuta el guion dentro del contenedor del ENSAYO local (la misma
        // forma que validate-api-fase4.js). Antes este ayudante sólo apuntaba a producción por SSH, así que los
        // pasos 10 y 10b no se podían probar en el ensayo (el invitado de prueba vive en el ensayo).
        // BLOQUE RETIRADO (v12.44.860): const ssh = (script, env) => execFileSync('ssh', ['-o', 'BatchMode=yes', 'contabo', 'sudo -n docker exec -i ' + env + ' check-app node -'], { input: fs.readFileSync(script), encoding: 'utf8' });
        const contenedor = process.env.QA_CONTAINER || '';
        const ssh = (script, env) => contenedor
            ? execFileSync('docker', ['exec', '-i'].concat(env.split(' ').filter(Boolean), [contenedor, 'node', '-']), { input: fs.readFileSync(script), encoding: 'utf8' })
            : execFileSync('ssh', ['-o', 'BatchMode=yes', 'contabo', 'sudo -n docker exec -i ' + env + ' check-app node -'], { input: fs.readFileSync(script), encoding: 'utf8' });
        const set = ssh(path.join(QA_DIR, 'qa-guest.js'), '-e MODE=set-unsub -e TOKEN=' + unsubTok + ' -e GUEST=' + GUEST);
        const u1 = await req('GET', '/api/unsubscribe/' + unsubTok);
        const after1 = ultimaJson(ssh(path.join(QA_DIR, 'qa-guest.js'), '-e MODE=get -e GUEST=' + GUEST));
        (u1.status === 200 && String(u1.data).includes('<form') && after1.unsubscribed === 0) ? ok('10. GET de baja solo muestra confirmación', 'unsubscribed=' + after1.unsubscribed + ' (' + after1.donde + ')') : ko('10. GET de baja da de baja o falla', u1.status + ' unsubscribed=' + after1.unsubscribed + ' ' + String(set).slice(-120));
        const u2 = await req('POST', '/api/unsubscribe/' + unsubTok);
        const after2 = ultimaJson(ssh(path.join(QA_DIR, 'qa-guest.js'), '-e MODE=get -e GUEST=' + GUEST));
        (u2.status === 200 && after2.unsubscribed === 1) ? ok('10b. POST de baja sí da de baja', 'unsubscribed=' + after2.unsubscribed) : ko('10b. POST de baja no funciona', u2.status + ' unsubscribed=' + after2.unsubscribed);
    } catch (err) {
        ko('validación interrumpida', err.message);
    } finally {
        // ── 11. sockets (después del resto para no interferir)
        try {
            const anon = await connect(null);
            const a1 = await joinAck(anon, EVENT || 'sala-x');
            (a1 && a1.error) ? ok('11. socket anónimo no entra a sala de evento', JSON.stringify(a1)) : ko('11. socket anónimo entró', JSON.stringify(a1));
            anon.close();
            if (P) {
                const prod = await connect(P);
                const a2 = await joinAck(prod, EVENT);
                (a2 && a2.error) ? ok('11b. socket de usuario ajeno no entra a la sala', JSON.stringify(a2)) : ko('11b. usuario ajeno entró a la sala', JSON.stringify(a2));
                prod.close();
            }
            const adm = await connect(A);
            const a3 = await joinAck(adm, EVENT);
            const got = waitFor(adm, 'live_checkin', 6000);
            await new Promise(r => setTimeout(r, 400));
            // un check-in por REST debe llegar al socket del ADMIN con acceso
            const t = await req('GET', '/api/guests/qr/' + GUEST + '/token', { headers: { 'x-kiosk-token': KT } });
            await req('POST', '/api/kiosk/checkin', { headers: { 'x-kiosk-token': KT }, body: { guest_token: t.data.token } });
            const live = await got;
            (a3 && a3.ok) ? ok('11c. ADMIN con acceso entra a la sala' + (live ? ' y recibe el check-in en vivo' : ' (sin emisión en vivo: ya estaba marcado)')) : ko('11c. ADMIN no entra a la sala', JSON.stringify(a3));
            adm.close();
        } catch (e) { ko('11. prueba de sockets', e.message); }

        // ── 12. limpieza
        try {
            if (EVENT) {
                if (QUIZ) await req('DELETE', '/api/quizzes/' + QUIZ, { token: A });
                if (FORT) await req('DELETE', '/api/fortunas/' + FORT, { token: A });
                const d = await req('DELETE', '/api/events/' + EVENT, { token: A });
                const chk = await req('GET', '/api/events/' + EVENT, { token: A });
                chk.status === 404 ? ok('12. evento de prueba borrado', 'DELETE ' + d.status) : ko('12. el evento de prueba NO se borró', chk.status);
                const { execFileSync } = require('child_process');
                const o = ultimaJson(execFileSync('ssh', ['-o', 'BatchMode=yes', 'contabo', 'sudo -n docker exec -i -e MODE=list-orphans -e EVENT=' + EVENT + ' check-app node -'], { input: fs.readFileSync(path.join(QA_DIR, 'qa-guest.js')), encoding: 'utf8' })); const left = Object.entries(o).filter(([k, n]) => k[0] !== '_' && typeof n === 'number' && n > 0); // v12.44.856: consent_logs incluido (el borrado ya lo limpia); las claves _ son contadores del propio listado
                left.length === 0 ? ok('12b. sin filas huérfanas del evento en la maestra') : ko('12b. filas huérfanas en la maestra', JSON.stringify(Object.fromEntries(left)));
            }
        } catch (e) { ko('12. limpieza', e.message); }
        const pass = results.filter(x => x.startsWith('PASS')).length, fail = results.filter(x => x.startsWith('FAIL')).length;
        console.log('\n━━ RESULTADO: ' + pass + ' PASS · ' + fail + ' FAIL ━━');
        fs.writeFileSync(path.join(QA_DIR, 'results-api-' + EXPECT + '-' + Date.now() + '.txt'), results.join('\n') + '\n');
        process.exit(fail ? 1 : 0);
    }
})();
