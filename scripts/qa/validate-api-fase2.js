// validate-api-fase2.js — validación EN VIVO por la API de lo cerrado en la Fase 2 de la auditoría 2026-12-28
// (correo y cuentas): registro con captcha e interruptor, acceso sin delatar cuentas y con bloqueo,
// límite de la API por clave, y permisos por dueño en encuestas, clientes, Google y pagos.
// Uso: BASE=https://chek.smarteventos.co EXPECT=12.44.857 ADMIN_TOKEN=… PROD_TOKEN=… node scripts/qa/validate-api-fase2.js
// Crea un evento "QA auditoria F2 (borrar)", una empresa, un cliente y un usuario de prueba; los usa y los
// borra al final. No imprime tokens ni contraseñas.
//
// Topes que respeta el guion (de ahí el número bajo de intentos): el registro admite 10 peticiones por
// hora y dirección (aquí 3), el acceso 10 por minuto (aquí 3, más la tanda de bloqueo en su propio minuto;
// hasta la v12.44.858 eran 5) y el checkout 10 por minuto (aquí 1).
// La prueba del límite de la API por clave (M11) solo se hace en una instancia LOCAL arrancada con el techo
// bajado: QA_API_MAX=6 node … (en producción el techo es 1000 y no se carga a propósito).
const BASE = process.env.BASE || 'https://chek.smarteventos.co';
const EXPECT = (process.env.EXPECT || require('../../package.json').version).replace(/^v/, '');
const A = process.env.ADMIN_TOKEN, P = process.env.PROD_TOKEN;
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const QA_DIR = __dirname;
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const esLocal = /^https?:\/\/(127\.0\.0\.1|localhost)/.test(BASE);
const creados = { evento: null, cliente: null, grupo: null, usuario: null };
const ts = Date.now();
const USER_SIGNUP = 'qa-f2-signup-' + ts + '@test.local';
const PASS_SIGNUP = 'Qa' + crypto.randomBytes(9).toString('hex') + '!x';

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
    return { token: c.data.token, ans: String(ans) };
}
function ultimaJson(texto) {
    // eslint-disable-next-line no-control-regex -- quita los colores de la bitácora del contenedor
    const lineas = String(texto).split('\n').map(l => l.replace(/\x1b\[[0-9;]*m/, '').trim()).filter(Boolean).reverse();
    for (const l of lineas) { try { return JSON.parse(l); } catch (e) {} }
    throw new Error('sin JSON en la salida: ' + String(texto).slice(-160));
}
// Filas que quedan con el event_id en TODAS las tablas de la maestra (en producción, dentro del contenedor).
function huérfanos(eventId) {
    const { execFileSync } = require('child_process');
    const guion = fs.readFileSync(path.join(QA_DIR, 'qa-guest.js'));
    if (esLocal) {
        const env = Object.assign({}, process.env, { DATA_PATH: process.env.QA_DATA_DIR || '/tmp/check-local-qa', NODE_ENV: 'production', MODE: 'list-orphans', EVENT: eventId });
        return ultimaJson(execFileSync('node', ['-'], { cwd: path.join(QA_DIR, '..', '..'), env, input: guion, encoding: 'utf8' }));
    }
    return ultimaJson(execFileSync('ssh', ['-o', 'BatchMode=yes', 'contabo', 'sudo -n docker exec -i -e MODE=list-orphans -e EVENT=' + eventId + ' check-app node -'], { input: guion, encoding: 'utf8' }));
}
async function limpiar() {
    if (creados.evento) await req('DELETE', '/api/events/' + creados.evento, { token: A });
    if (creados.cliente) await req('DELETE', '/api/clients/' + creados.cliente, { token: A });
    if (creados.grupo) await req('DELETE', '/api/groups/' + creados.grupo, { token: A });
    if (creados.usuario) {
        const us = await req('GET', '/api/users', { token: A });
        const lista = Array.isArray(us.data) ? us.data : (us.data.users || us.data.items || []);
        const u = lista.find(x => String(x.username || '').toLowerCase() === USER_SIGNUP);
        if (u && u.id) await req('DELETE', '/api/users/' + u.id, { token: A });
    }
    // el interruptor del registro vuelve a su valor por defecto (encendido)
    await req('PUT', '/api/settings', { token: A, body: { key: 'signup_enabled', value: 'true' } });
}

(async () => {
    try {
        // ── 0. versión servida
        const v = await req('GET', '/api/app-version');
        String(v.data.version).replace(/^v/, '') === EXPECT ? ok('0. versión servida', v.data.version) : ko('0. versión servida', JSON.stringify(v.data));

        // ── 1. registro (M9): captcha obligatorio, estado público, interruptor
        const st0 = await req('GET', '/api/signup/status');
        (st0.status === 200 && st0.data.enabled === true && st0.data.captcha_required === true) ? ok('1. el estado del registro es público: encendido y con captcha', JSON.stringify(st0.data)) : ko('1. estado del registro', st0.status + ' ' + JSON.stringify(st0.data).slice(0, 120));
        (Object.keys(st0.data).sort().join(',') === 'captcha_required,enabled') ? ok('1b. ese estado no suelta ningún otro ajuste') : ko('1b. el estado público expone más de la cuenta', Object.keys(st0.data).join(','));
        const s1 = await req('POST', '/api/signup', { body: { username: USER_SIGNUP, password: PASS_SIGNUP, display_name: 'QA F2', role: 'ADMIN', accepted_terms: true } });
        (s1.status === 400 && s1.data.captcha_failed === true) ? ok('1c. registrar sin el desafío anti-robots → 400 y no se crea la cuenta') : ko('1c. registrar sin captcha', s1.status + ' ' + JSON.stringify(s1.data).slice(0, 120));
        const c = await captcha();
        const s2 = await req('POST', '/api/signup', { body: { username: USER_SIGNUP, password: PASS_SIGNUP, display_name: 'QA F2', role: 'ADMIN', accepted_terms: true, captcha_token: c.token, captcha_answer: c.ans } });
        (s2.status === 200 && s2.data.success === true) ? ok('1d. registrar con el desafío resuelto → solicitud enviada') : ko('1d. registrar con captcha', s2.status + ' ' + JSON.stringify(s2.data).slice(0, 140));
        creados.usuario = true;
        const lPend = await req('POST', '/api/login', { body: { username: USER_SIGNUP, password: PASS_SIGNUP } });
        (lPend.status === 401 && /no aprobada/i.test(String(lPend.data.message))) ? ok('1e. la cuenta nace pendiente: entra con su contraseña y se le dice que falta aprobación') : ko('1e. cuenta pendiente', lPend.status + ' ' + JSON.stringify(lPend.data).slice(0, 120));
        const off = await req('PUT', '/api/settings', { token: A, body: { key: 'signup_enabled', value: 'false' } });
        const stOff = await req('GET', '/api/signup/status');
        const c3 = await captcha();
        const s3 = await req('POST', '/api/signup', { body: { username: 'qa-f2-cerrado-' + ts + '@test.local', password: PASS_SIGNUP, display_name: 'QA F2', accepted_terms: true, captcha_token: c3.token, captcha_answer: c3.ans } });
        (off.status === 200 && stOff.data.enabled === false && s3.status === 403) ? ok('1f. con el registro apagado: el estado lo dice y registrar → 403') : ko('1f. interruptor apagado', off.status + ' / estado ' + JSON.stringify(stOff.data) + ' / registrar ' + s3.status);
        const offAjeno = await req('PUT', '/api/settings', { token: P, body: { key: 'signup_enabled', value: 'true' } });
        [401, 403].includes(offAjeno.status) ? ok('1g. quien no es administrador no puede tocar el interruptor', offAjeno.status) : ko('1g. un productor cambió el interruptor', offAjeno.status);
        const on = await req('PUT', '/api/settings', { token: A, body: { key: 'signup_enabled', value: 'true' } });
        const stOn = await req('GET', '/api/signup/status');
        (on.status === 200 && stOn.data.enabled === true) ? ok('1h. al encenderlo el registro vuelve a estar abierto') : ko('1h. interruptor encendido', on.status + ' ' + JSON.stringify(stOn.data));

        // ── 2. acceso (M10): mismo mensaje con y sin cuenta, sin delatar
        // v12.44.859 (Fase 4, B5): el acceso tiene su propio tope de 10 por minuto y ya no comparte
        // contador con el registro, así que ya no hace falta esperar un minuto limpio aquí (antes el
        // tope era de 5 por minuto y compartido). Los dos accesos de abajo no llegan al tope.
        const lNo = await req('POST', '/api/login', { body: { username: 'qa-f2-inexistente-' + ts, password: 'Clave-inventada-' + ts } });
        const lMal = await req('POST', '/api/login', { body: { username: USER_SIGNUP, password: 'Clave-erronea-' + ts } }); // la cuenta SÍ existe
        (lNo.status === lMal.status && lNo.status === 401 && JSON.stringify(lNo.data) === JSON.stringify(lMal.data))
            ? ok('2. cuenta inexistente y contraseña errónea responden exactamente igual', lNo.status + ' «' + lNo.data.message + '»') : ko('2. las respuestas del acceso delatan cuentas', lNo.status + ' «' + JSON.stringify(lNo.data) + '» vs ' + lMal.status + ' «' + JSON.stringify(lMal.data) + '»');
        // 2b. bloqueo por cuenta: tras N fallos con la misma cuenta, el acceso se cierra un rato. Se usa una
        // cuenta inventada (no bloquea a nadie real). N es 8 en producción. v12.44.859 (B5): el tope por
        // dirección es de 10 por minuto, así que la tanda entera (8 fallos + el acceso que ve el bloqueo)
        // cabe en un solo minuto; solo se espera un minuto al empezar para no sumarse a los 3 accesos de arriba.
        {
            const max = parseInt(process.env.QA_LOCK_MAX || '8', 10);
            const usuario = 'qa-f2-bloqueo-' + ts;
            const estados = [];
            await new Promise(r => setTimeout(r, 62000));
            for (let i = 0; i < max; i++) {
                estados.push((await req('POST', '/api/login', { body: { username: usuario, password: 'Clave-erronea-' + ts } })).status);
            }
            const bloqueo = await req('POST', '/api/login', { body: { username: usuario, password: 'Clave-erronea-' + ts } });
            (estados.every(s => s === 401) && bloqueo.status === 429 && /bloqueada/i.test(String(bloqueo.data.message)))
                ? ok('2b. tras ' + max + ' fallos la cuenta queda bloqueada temporalmente (429) y el aviso no habla de contraseñas', '«' + String(bloqueo.data.message).slice(0, 62) + '…»')
                : ko('2b. bloqueo por cuenta', 'fallos ' + estados.join(',') + ' / siguiente ' + bloqueo.status + ' ' + JSON.stringify(bloqueo.data).slice(0, 100));
        }

        // ── 3. límites (M11): estado real de los topes
        const rl = await req('GET', '/api/deploy/rate-limit-status', { token: A });
        const lista = Array.isArray(rl.data.limiters) ? rl.data.limiters : [];
        const api = lista.find(x => x.name === 'apiKeyLimit');
        const vacios = lista.filter(x => typeof x.max !== 'number' || typeof x.windowMs !== 'number');
        const techoEsperado = process.env.QA_API_MAX ? parseInt(process.env.QA_API_MAX, 10) : 1000;
        (rl.status === 200 && api && api.max === techoEsperado && api.windowMs === 900000 && vacios.length === 0 && rl.data.skipLocal === false)
            ? ok('3. el estado de los límites trae el techo de la API por clave (' + techoEsperado + ' cada 15 min' + (process.env.QA_API_MAX ? ' en esta instancia local' : '') + ') y ninguno vacío', lista.length + ' limitadores') : ko('3. estado de los límites', rl.status + ' ' + JSON.stringify(rl.data).slice(0, 200));
        // La API por clave rechaza claves inventadas; rotar la cabecera no cambia nada mientras no se pase el techo.
        // Se rota la cabecera x-api-key en cada petición, como haría quien intenta saltarse el tope.
        const techoLocal = esLocal && process.env.QA_API_MAX ? parseInt(process.env.QA_API_MAX, 10) : 0;
        const total = techoLocal ? techoLocal + 3 : 4; // en producción solo 4: allí el techo es 1000 y no se carga a propósito
        const rotadas = [];
        for (let i = 0; i < total; i++) rotadas.push((await req('GET', '/api/v1/events', { headers: { 'x-api-key': 'ck-inventada-' + i } })).status);
        const primeras = rotadas.slice(0, techoLocal || total).every(s => s === 401);
        const resto = rotadas.slice(techoLocal || total).every(s => s === 429);
        primeras ? ok('3b. la API por clave rechaza claves inventadas') : ko('3b. la API por clave', rotadas.join(','));
        (techoLocal && resto) ? ok('3c. LOCAL: rotando la cabecera ' + total + ' veces, desde la petición ' + (techoLocal + 1) + ' responde 429 (el cubo es la dirección, no la clave)', rotadas.join(','))
            : (!techoLocal ? ok('3c. el 429 rotando la cabecera se prueba solo en instancia local con el techo bajado (en producción no se carga a propósito)') : ko('3c. LOCAL: el límite no se cumple rotando la cabecera', rotadas.join(',')));

        // ── 3z. A22: lo público de un evento responde a un visitante SIN sesión (en producción llevaba desde el 25-nov respondiendo «Token requerido»)
        const sinSesion = await Promise.all([
            req('GET', '/api/events/' + crypto.randomUUID() + '/surveys'), req('GET', '/api/events/' + crypto.randomUUID() + '/public/registration-form')
        ]);
        (sinSesion.every(r => r.status !== 401)) ? ok('3z. encuestas y formulario de registro previo no piden sesión a un visitante', sinSesion.map(r => r.status).join(',')) : ko('3z. lo público pide sesión', sinSesion.map(r => r.status + ' ' + JSON.stringify(r.data).slice(0, 60)).join(' | '));

        // ── 4. material de prueba: evento, encuesta, empresa y cliente del administrador
        const e = await req('POST', '/api/events', { token: A, body: { name: 'QA auditoria F2 (borrar)', date: '2027-05-01T19:00:00.000Z', location: 'QA', description: 'evento de prueba Fase 2' } });
        if (!e.data.eventId) { ko('4. crear evento de prueba', JSON.stringify(e.data)); throw new Error('stop'); }
        const E = e.data.eventId; creados.evento = E;
        const tpl = await req('POST', '/api/events/' + E + '/templates', { token: A, body: { title: 'Encuesta QA F2' } });
        const q = await req('POST', '/api/events/templates/' + tpl.data.id + '/questions', { token: A, body: { title: '¿Qué tal?', type: 'short_text', order_index: 0 } });
        const g = await req('POST', '/api/groups', { token: A, body: { name: 'QA F2 empresa (borrar) ' + ts } });
        const cl = await req('POST', '/api/clients', { token: A, body: { name: 'QA F2 cliente (borrar)', email: 'qa-f2-cliente-' + ts + '@test.local', group_id: g.data.groupId } });
        creados.grupo = g.data.groupId; creados.cliente = cl.data.clientId;
        (tpl.data.id && [200, 201].includes(q.status) && creados.grupo && creados.cliente) ? ok('4. evento de prueba con encuesta, empresa y cliente') : ko('4. material de prueba', 'plantilla ' + tpl.status + ' pregunta ' + q.status + ' empresa ' + g.status + ' cliente ' + cl.status + ' ' + JSON.stringify(cl.data).slice(0, 120));
        const T = tpl.data.id, G = creados.grupo, C = creados.cliente;

        // ── 5. encuestas (R2): solo quien tiene acceso al evento
        const enc = [
            ['ver la plantilla', 'GET', '/api/events/templates/' + T],
            ['editarla', 'PUT', '/api/events/templates/' + T, { title: 'X' }],
            ['añadir una pregunta', 'POST', '/api/events/templates/' + T + '/questions', { title: 'x', type: 'short_text', order_index: 5 }],
            ['borrar una pregunta', 'DELETE', '/api/events/questions/' + q.data.id],
            ['ver sus estadísticas', 'GET', '/api/events/templates/' + T + '/stats'],
            ['exportar sus respuestas', 'GET', '/api/events/templates/' + T + '/export/csv']
        ];
        const denegadas = [];
        for (const [, m, p, b] of enc) { const r = await req(m, p, { token: P, body: b }); if (r.status !== 403) denegadas.push(m + ' ' + p + ' → ' + r.status); }
        denegadas.length === 0 ? ok('5. un productor ajeno recibe 403 en las 6 operaciones de encuestas del evento') : ko('5. un productor ajeno pasó en encuestas', denegadas.join(' | '));
        const stA = await req('GET', '/api/events/templates/' + T + '/stats', { token: A });
        (stA.status === 200 && stA.data.kpis && typeof stA.data.kpis.total === 'number') ? ok('5b. el dueño sigue viendo las estadísticas con la misma forma') : ko('5b. estadísticas del dueño', stA.status + ' ' + JSON.stringify(stA.data).slice(0, 120));
        const fantasma = crypto.randomUUID();
        const f404 = await req('GET', '/api/events/templates/' + fantasma, { token: A });
        const f400 = await req('GET', '/api/events/templates/no-es-una-id', { token: A });
        (f404.status === 404 && f400.status === 400) ? ok('5c. una encuesta que no existe → 404; una id mal formada → 400') : ko('5c. ids de encuesta', f404.status + ' / ' + f400.status);
        // respuesta pública en un evento con base propia (antes: error 500)
        const alta = await req('POST', '/api/events/' + E + '/attendance', { token: A, body: { name: 'Invitado F2', organization: 'QA' } });
        const gid = alta.data && alta.data.id; // el alta devuelve el identificador del asistente
        const rp = await req('POST', '/api/events/public/' + T + '/response', { body: { guest_id: gid, answers: { p1: 'muy bien' } } });
        (rp.status === 200 && rp.data.success === true && rp.data.id) ? ok('5d. responder la encuesta desde la página pública funciona (evento con base propia)') : ko('5d. respuesta pública', rp.status + ' ' + JSON.stringify(rp.data).slice(0, 140));
        const st2 = await req('GET', '/api/events/templates/' + T + '/stats', { token: A });
        (st2.data.kpis && st2.data.kpis.total === 1) ? ok('5e. la respuesta queda contada en las estadísticas del dueño') : ko('5e. la respuesta no aparece en estadísticas', JSON.stringify(st2.data.kpis || st2.data).slice(0, 120));
        // y el sorteo "poblar desde encuesta" la encuentra
        const sor = await req('POST', '/api/raffles/events/' + E + '/raffles', { token: A, body: { name: 'QA F2 sorteo', data_source: 'survey', source_template_id: T } });
        const pop = sor.data.id ? await req('POST', '/api/raffles/' + sor.data.id + '/populate', { token: A, body: {} }) : { status: 0, data: {} };
        (pop.status === 200 && pop.data.added === 1) ? ok('5f. el sorteo «poblar desde encuesta» encuentra a quien respondió') : ko('5f. poblar sorteo desde encuesta', sor.status + ' / ' + pop.status + ' ' + JSON.stringify(pop.data).slice(0, 120));

        // ── 6. clientes (R2): quien no está asignado no ve ni toca el cliente
        const clAj = [
            ['verlo', 'GET', '/api/clients/' + C], ['editarlo', 'PUT', '/api/clients/' + C, { phone: '3000000000' }],
            ['asignarse a él', 'POST', '/api/clients/' + C + '/staff', { user_id: 'x' }], ['cambiar sus eventos', 'PUT', '/api/clients/' + C + '/events', { events: [] }]
        ];
        const pasaron = [];
        for (const [, m, p, b] of clAj) { const r = await req(m, p, { token: P, body: b }); if (r.status !== 404) pasaron.push(m + ' ' + p + ' → ' + r.status); }
        pasaron.length === 0 ? ok('6. un productor ajeno recibe 404 (como si no existiera) en las 4 operaciones sobre el cliente') : ko('6. un productor ajeno pasó en clientes', pasaron.join(' | '));
        const listaP = await req('GET', '/api/clients', { token: P });
        (Array.isArray(listaP.data) && !listaP.data.some(x => String(x.id) === String(C))) ? ok('6b. el cliente tampoco aparece en la lista del productor ajeno') : ko('6b. el cliente ajeno aparece en su lista');
        const clAjeno = await req('POST', '/api/clients', { token: P, body: { name: 'QA F2 colado (borrar)', email: 'qa-f2-colado-' + ts + '@test.local', group_id: G } });
        const listaA = await req('GET', '/api/clients', { token: A });
        const colado = Array.isArray(listaA.data) && listaA.data.some(x => String(x.email || '').toLowerCase() === ('qa-f2-colado-' + ts + '@test.local'));
        (clAjeno.status === 403 && !colado) ? ok('6c. crear un cliente dentro de una empresa ajena → 403 y no se crea') : ko('6c. cliente en empresa ajena', clAjeno.status + ' creado=' + colado);
        const cl400 = await req('GET', '/api/clients/no-es-una-id', { token: A });
        cl400.status === 400 ? ok('6d. una id de cliente mal formada → 400') : ko('6d. id de cliente mal formada', String(cl400.status));
        const clA = await req('GET', '/api/clients/' + C, { token: A });
        (clA.status === 200 && String(clA.data.id) === String(C)) ? ok('6e. el administrador sigue viendo el cliente completo') : ko('6e. ver cliente como administrador', clA.status);

        // ── 7. Google (R2): cuentas de la empresa y cuenta vinculada al evento
        const gAj = await req('GET', '/api/google/groups/' + G + '/accounts', { token: P });
        const gAd = await req('GET', '/api/google/groups/' + G + '/accounts', { token: A });
        (gAj.status === 403 && gAd.status === 200 && Array.isArray(gAd.data)) ? ok('7. las cuentas de Google de una empresa: ajeno → 403; el administrador las ve') : ko('7. cuentas de Google por empresa', 'ajeno ' + gAj.status + ' / admin ' + gAd.status);
        const g400 = await req('GET', '/api/google/groups/no-es-una-id/accounts', { token: A });
        const scNo = await req('PUT', '/api/google/events/' + E + '/sync-config', { token: A, body: { google_account_id: 'cuenta-que-no-existe', google_auto_sync_mode: 'manual' } });
        const scNull = await req('PUT', '/api/google/events/' + E + '/sync-config', { token: A, body: { google_account_id: null, google_auto_sync_mode: 'manual' } });
        (g400.status === 400 && scNo.status === 400 && scNull.status === 200) ? ok('7b. vincular el evento a una cuenta que no existe → 400; desvincular → 200; id mal formada → 400', scNo.status + ' ' + JSON.stringify(scNo.data).slice(0, 80)) : ko('7b. cuenta del evento', g400.status + ' / ' + scNo.status + ' / ' + scNull.status);
        const scAj = await req('PUT', '/api/google/events/' + E + '/sync-config', { token: P, body: { google_account_id: null, google_auto_sync_mode: 'manual' } });
        [401, 403].includes(scAj.status) ? ok('7c. un productor ajeno no cambia la configuración de Google del evento', scAj.status) : ko('7c. un ajeno cambió la configuración de Google', scAj.status);

        // ── 8. pagos (R2): respuestas limpias y acceso a transacciones por evento
        const ck = await req('POST', '/api/events/' + E + '/checkout', { token: A, body: { category_id: null, guest_name: 'QA', guest_email: 'qa-f2-' + ts + '@test.local' } });
        ([400, 503].includes(ck.status)) ? ok('8. el checkout de un evento sin pago responde limpio', ck.status + ' «' + (ck.data.error || '') + '»') : ko('8. el checkout respondió raro', ck.status + ' ' + JSON.stringify(ck.data).slice(0, 120));
        const tid = crypto.randomUUID();
        const t404 = await req('GET', '/api/transactions/' + tid, { token: A });
        const t400 = await req('GET', '/api/transactions/abc', { token: A });
        const tAj = await req('GET', '/api/transactions/' + tid + '/receipt', { token: P });
        (t404.status === 404 && t400.status === 400 && tAj.status === 404) ? ok('8b. una transacción que no existe → 404 (también en el recibo); una id mal formada → 400') : ko('8b. transacciones', t404.status + ' / ' + t400.status + ' / ' + tAj.status);
        const wh = await req('POST', '/api/webhooks/stripe', { body: { id: 'evt_inventado', type: 'checkout.session.completed', data: { object: { metadata: {} } } } });
        (wh.status === 400) ? ok('8c. el aviso de Stripe sin firma válida → 400 (y no toca nada)') : ko('8c. aviso de Stripe sin firma', wh.status + ' ' + JSON.stringify(wh.data).slice(0, 100));
        const cup = await req('POST', '/api/events/' + E + '/coupons/validate', { body: { code: 'NOEXISTE', items: [] } });
        (cup.status === 200 && cup.data.valid === false) ? ok('8d. validar un cupón que no existe → «no válido» sin error') : ko('8d. validar cupón', cup.status + ' ' + JSON.stringify(cup.data).slice(0, 100));

        // ── 9. limpieza: evento, empresa, cliente y usuario de prueba; el interruptor vuelve a su sitio
        try {
            await limpiar();
            const chk = await req('GET', '/api/events/' + E, { token: A });
            creados.evento = null; creados.cliente = null; creados.grupo = null; creados.usuario = null;
            chk.status === 404 ? ok('9. evento, empresa, cliente y usuario de prueba borrados; registro vuelto a encendido', E.slice(0, 8) + '…') : ko('9. el evento de prueba NO se borró', E.slice(0, 8) + '… GET ' + chk.status);
        } catch (err) { ko('9. limpieza', err.message); }

        // ── 10. salida auditada (al final: cerrar sesión invalida este token)
        const lo = await req('POST', '/api/logout', { token: A });
        (lo.status === 200 && lo.data.success === true) ? ok('10. cerrar sesión responde 200') : ko('10. cerrar sesión', lo.status + ' ' + JSON.stringify(lo.data).slice(0, 100));
        const despues = await req('GET', '/api/settings', { token: A });
        [401, 403].includes(despues.status) ? ok('10b. tras cerrar sesión el token ya no sirve') : ko('10b. el token sigue valiendo tras cerrar sesión', String(despues.status));

        // ── 11. conteo de filas del evento en la maestra
        const o = (() => { try { return huérfanos(E); } catch (err) { return { error: err.message }; } })();
        if (o.error) ko('11. no se pudo contar las filas del evento en la maestra', o.error);
        else {
            const conFilas = Object.entries(o).filter(([k, n]) => k[0] !== '_' && typeof n === 'number' && n > 0);
            conFilas.length === 0 ? ok('11. sin filas del evento en ninguna de las tablas de la maestra', o._tablas + ' tablas revisadas') : ko('11. quedaron filas del evento en la maestra', JSON.stringify(conFilas).slice(0, 160));
        }
    } catch (err) {
        ko('validación interrumpida', err.message);
    } finally {
        if (creados.evento || creados.cliente || creados.grupo || creados.usuario) {
            try { await limpiar(); } catch (e) { console.log('   (limpieza pendiente no posible: ' + e.message + ')'); }
        }
        // el estado final del registro se deja dicho: encendido
        const fin = await req('GET', '/api/signup/status').catch(() => ({ data: {} }));
        console.log('   registro al terminar: ' + JSON.stringify(fin.data));
        const pass = results.filter(x => x.startsWith('PASS')).length, fail = results.filter(x => x.startsWith('FAIL')).length;
        console.log('\n━━ RESULTADO FASE 2: ' + pass + ' PASS · ' + fail + ' FAIL ━━');
        fs.writeFileSync(path.join(QA_DIR, 'results-api-fase2-' + EXPECT + '-' + Date.now() + '.txt'), results.join('\n') + '\n');
        process.exit(fail ? 1 : 0);
    }
})();
