/* eslint-disable no-undef -- las funciones pasadas a page.evaluate() se ejecutan dentro del navegador (App, fetch, localStorage, document…) */
// validate-browser-fecha.js — validación con navegador REAL (Chrome del equipo vía Playwright) del
// hallazgo A39 de la auditoría 2026-12-28 (v12.44.863): la fecha de un evento SIN hora («2027-02-14»)
// se pintaba un día antes al oeste de Greenwich — en la cabecera de Configuración salía «13 de febrero
// de 2027» y la lista de eventos le añadía además una hora que nadie escribió («07:00 p. m.») — porque
// new Date() lee «AAAA-MM-DD» como medianoche en UTC. Recorre:
//   1    la fila del evento en la lista de eventos (día correcto y SIN hora inventada)
//   2    la cabecera de Configuración («14 de febrero de 2027»)
//   3    el formulario de datos del evento (2027-02-14T00:00)
//   4    el carrusel «Editar Evento» (2027-02-14T00:00)
//   5    la página pública de aterrizaje (día correcto, sin «00:00»)
//   6    el billete del invitado (día correcto; necesita crear un invitado de prueba por API)
// Uso: node scripts/qa/validate-browser-fecha.js <base> <archivo-seed>
//   seed: { adminEmail, adminPass, eventId } — el mismo de local-up.sh / validate-browser-fase1.js.
// El guion PONE la fecha del evento SIN hora («2027-02-14») para reproducir el caso del hallazgo y la
// devuelve a su valor original al terminar (pase lo que pase). Si no puede crear el invitado para el
// billete, lo salta con un mensaje claro (no cuenta como fallo).
// Requiere: npm i -D playwright y Google Chrome instalado (se usa con channel: "chrome").
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const QA_DIR = __dirname;
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const TAG = (BASE.indexOf('127.0.0.1') > -1 || BASE.indexOf('localhost') > -1) ? 'local' : 'prod';
const seed = JSON.parse(fs.readFileSync(process.argv[3] || path.join(QA_DIR, '.seed.json'), 'utf8'));
const SHOTS = path.join(QA_DIR, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const salto = (n, e = '') => { results.push('SKIP ' + n + (e ? ' — ' + e : '')); console.log('⏭️  ' + n + ' — SALTADO: ' + e); };
const check = (cond, n, e) => (cond ? ok(n, e) : ko(n, e));
const errors = [];
let page = null;
const stamp = Date.now();
const FECHA_SIN_HORA = '2027-02-14';

// Días esperados, calculados desde la fecha (NUNCA escritos a mano) con el juego de español.
// La zona horaria es la del proceso (y del Chrome que hereda su entorno): la prueba vale en
// cualquier zona — con el arreglo, «AAAA-MM-DD» es el mismo día de calendario en todas.
const ref = (() => { const [a, m, d] = FECHA_SIN_HORA.split('-').map(Number); return new Date(a, m - 1, d); })();
const diaLargo = ref.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });            // «14 de febrero de 2027»
const diaCorto = ref.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });          // «14 feb 2027»
const diaSemana = ref.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); // «domingo, 14 de febrero de 2027»
// Una hora pintada que nadie escribió: «07:00 p. m.», «19:00», «00:00»…
const HORA_INVENTADA = /\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(a\.\s*m\.|p\.\s*m\.)/i;

async function login(ctx, email, pass) {
    page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error') { const l = m.location(); errors.push('[console] ' + m.text().slice(0, 90) + ' @ ' + String(l.url).replace(BASE, '') + ':' + l.lineNumber); } })
    page.on('pageerror', e => errors.push('[pageerror] ' + String(e.message).slice(0, 200)));
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.App, null, { timeout: 40000 });
    await page.waitForTimeout(2500);
    await page.fill('#login-email', email);
    await page.fill('#login-password', pass);
    const respLogin = page.waitForResponse(r => r.url().includes('/api/login'), { timeout: 30000 });
    await page.click('#login-btn');
    const rl = await respLogin;
    if (rl.status() !== 200) throw new Error('el acceso respondió HTTP ' + rl.status());
    await page.waitForFunction(() => window.App && App.state && App.state.user, null, { timeout: 25000 });
    await page.waitForTimeout(2500);
}

// Llamada a la API con la sesión del panel
const api = (ruta, opciones) => page.evaluate(async ([p, o]) => {
    const r = await App.fetchAPI(p, o);
    return { ok: !(r && r.success === false), status: r && r.status, body: r };
}, [ruta, opciones || {}]);

// Sondeo por tiempo (ver la nota de validate-browser-fase1.js sobre polling)
const espera = (fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 20000, polling: 250 }).then(() => true).catch(() => false);

(async () => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    let fechaOriginal = null;
    let invitadoId = null;
    try {
        await login(ctx, seed.adminEmail, seed.adminPass);

        // ── 0. dejar el evento con fecha SIN hora (el caso del hallazgo) y guardar la original
        const evAntes = (await api('/events/' + seed.eventId)).body;
        fechaOriginal = (evAntes && evAntes.date != null) ? evAntes.date : (evAntes && evAntes.event && evAntes.event.date != null ? evAntes.event.date : null);
        const puesto = await api('/events/' + seed.eventId, { method: 'PUT', body: JSON.stringify({ date: FECHA_SIN_HORA }) });
        const evPuesto = (await api('/events/' + seed.eventId)).body;
        const fechaPuesta = evPuesto.date != null ? evPuesto.date : (evPuesto.event && evPuesto.event.date);
        check(puesto.ok && fechaPuesta === FECHA_SIN_HORA, '0. el evento de la semilla queda con fecha SIN hora («' + FECHA_SIN_HORA + '»)', 'fecha ' + fechaPuesta + ' · original ' + fechaOriginal);
        if (!(puesto.ok && fechaPuesta === FECHA_SIN_HORA)) throw new Error('no se pudo fijar la fecha sin hora del evento de la semilla');

        // ── 1. la fila del evento en la lista (render de renderEventsTable/sortEventsTable)
        // OJO: loadEvents() sin fuerza sirve una caché de 30 s (v12.44.859); tras el PUT hace falta force=true.
        await page.evaluate(() => App.showView('my-events'));
        await page.waitForTimeout(2000);
        await page.evaluate(async () => { try { if (App.loadEvents) await App.loadEvents(true); } catch (e) {} try { if (App.renderEventsTable) App.renderEventsTable(); } catch (e) {} });
        // OJO: la función de espera se ejecuta DENTRO del navegador — el id va como argumento,
        // nunca cerrando sobre variables del guion (ver la nota de validate-browser-fase1.js).
        const filaLista = await espera((id) => { const tr = document.querySelector('#events-tbody tr[data-event-id="' + id + '"]'); return tr && (tr.innerText || '').trim().length > 10; }, seed.eventId, 15000);
        const textoFila = await page.evaluate(id => { const tr = document.querySelector('#events-tbody tr[data-event-id="' + id + '"]'); return tr ? (tr.innerText || '').replace(/\s+/g, ' ').trim() : ''; }, seed.eventId);
        check(filaLista && textoFila.indexOf(diaCorto) > -1 && !HORA_INVENTADA.test(textoFila), '1. la fila del evento en la lista muestra el día correcto SIN hora inventada', (textoFila.slice(0, 110) || '(fila no encontrada, espera=' + filaLista + ')') + ' · esperaba «' + diaCorto + '» sin hora');

        // ── 2. cabecera de Configuración (openEvent lee state.events: ya refrescado con force arriba)
        await page.evaluate(id => App.openEventConfig(id), seed.eventId);
        await page.waitForTimeout(2000);
        await page.locator('aside, nav, #sidebar').first().getByText('Configuración', { exact: true }).first().click().catch(() => {});
        await page.waitForTimeout(2000);
        await espera(() => { const el = document.getElementById('config-event-date'); return el && (el.textContent || '').trim().length > 0 && !/cargando/i.test(el.textContent); }, null, 15000);
        const fechaCabecera = await page.evaluate(() => (document.getElementById('config-event-date')?.textContent || '').trim());
        check(fechaCabecera === diaLargo, '2. la cabecera de Configuración dice «' + diaLargo + '»', 'muestra «' + fechaCabecera + '»');

        // ── 3. formulario de datos del evento (campo datetime-local)
        await page.evaluate(() => App.switchConfigTab('settings'));
        await espera(() => { const i = document.getElementById('evs-date'); return i && i.value; }, null, 15000);
        const fechaFormulario = await page.inputValue('#evs-date').catch(() => '');
        check(fechaFormulario === FECHA_SIN_HORA + 'T00:00', '3. el formulario de datos muestra ' + FECHA_SIN_HORA + 'T00:00 (medianoche local, no UTC)', 'muestra «' + (fechaFormulario || 'campo vacío') + '»');

        // ── 4. carrusel «Editar Evento»
        await page.evaluate(id => App.openEventEditCarousel([id]), seed.eventId);
        await page.waitForTimeout(3000);
        const fechaCarrusel = await page.inputValue('#ev-edit-date-' + seed.eventId).catch(() => '');
        check(fechaCarrusel === FECHA_SIN_HORA + 'T00:00', '4. el carrusel «Editar Evento» muestra ' + FECHA_SIN_HORA + 'T00:00', 'muestra «' + (fechaCarrusel || 'campo no encontrado') + '»');
        await page.screenshot({ path: SHOTS + '/' + TAG + '-fecha-carrusel.png' });
        await page.evaluate(() => { try { if (window.Swal && Swal.close) Swal.close(); } catch (e) {} });
        await page.waitForTimeout(800);

        // ── 5. página pública de aterrizaje — la ruta canónica es /<eventoId>/landing (src/routes/index.js);
        // landing.js saca el id del segmento ANTERIOR a «landing» en el camino (y de ?event= como reserva).
        const pLanding = await ctx.newPage();
        await pLanding.goto(BASE + '/' + seed.eventId + '/landing', { waitUntil: 'domcontentloaded' });
        await pLanding.waitForFunction(() => { const el = document.getElementById('event-date'); return el && (el.textContent || '').trim().length > 0; }, null, { timeout: 15000, polling: 250 }).catch(() => {});
        const textoLanding = await pLanding.evaluate(() => (document.getElementById('event-date')?.textContent || '').trim());
        check(textoLanding.indexOf(diaLargo) > -1 && !HORA_INVENTADA.test(textoLanding), '5. la página de aterrizaje muestra el día correcto y sin «00:00»', 'muestra «' + (textoLanding || '(vacío)') + '» · esperaba que contuviera «' + diaSemana + '»');
        await pLanding.screenshot({ path: SHOTS + '/' + TAG + '-fecha-landing.png' });
        await pLanding.close();

        // ── 6. billete del invitado (ticket.html?g=<invitado>&e=<evento>; /api/guests/by-id es pública)
        const correoInv = 'qa-fecha-invitado-' + stamp + '@test.local';
        const pre = await api('/events/' + seed.eventId + '/pre-registrations', { method: 'POST', body: JSON.stringify({ name: 'QA Fecha Invitado', email: correoInv }) });
        let gid = null;
        if (pre.ok && pre.body && pre.body.id) {
            const apro = await api('/events/' + seed.eventId + '/pre-registrations/' + pre.body.id + '/approve', { method: 'POST', body: '{}' });
            gid = (apro.body && (apro.body.id || (apro.body.guest && apro.body.guest.id) || (apro.body.item && apro.body.item.id))) || null;
            if (!gid) {
                const lista = (await api('/guests/' + seed.eventId + '?search=' + encodeURIComponent(correoInv) + '&limit=10')).body;
                const items = Array.isArray(lista) ? lista : (lista.guests || lista.data || []);
                gid = (items.find(g => g.email === correoInv) || {}).id || null;
            }
        }
        if (!gid) {
            salto('6. el billete muestra el día correcto', 'no se pudo crear un invitado de prueba por API (pre-registro + aprobar); ticket.html necesita un invitado existente');
        } else {
            invitadoId = gid;
            const pTicket = await ctx.newPage();
            await pTicket.goto(BASE + '/ticket.html?g=' + gid + '&e=' + seed.eventId, { waitUntil: 'domcontentloaded' });
            await pTicket.waitForFunction(() => { const el = document.getElementById('ticket-date'); return el && (el.textContent || '').trim().length > 0; }, null, { timeout: 15000, polling: 250 }).catch(() => {});
            const textoTicket = await pTicket.evaluate(() => (document.getElementById('ticket-date')?.textContent || '').trim());
            check(textoTicket.indexOf(diaLargo) > -1 && !HORA_INVENTADA.test(textoTicket), '6. el billete muestra el día correcto y sin hora inventada', 'muestra «' + (textoTicket || '(vacío)') + '» · esperaba que contuviera «' + diaSemana + '»');
            await pTicket.screenshot({ path: SHOTS + '/' + TAG + '-fecha-ticket.png' });
            await pTicket.close();
        }
    } catch (e) {
        ko('X. el guion se interrumpió', String((e && e.message) || e).slice(0, 300));
        if (page) { try { await page.screenshot({ path: SHOTS + '/' + TAG + '-fecha-ERROR.png' }); } catch (_) {} }
    } finally {
        // ── dejar el evento como estaba (aunque el guion falle a mitad)
        try {
            if (page && fechaOriginal != null) {
                const devuelto = await api('/events/' + seed.eventId, { method: 'PUT', body: JSON.stringify({ date: fechaOriginal }) });
                const evFin = (await api('/events/' + seed.eventId)).body;
                const fechaFin = evFin.date != null ? evFin.date : (evFin.event && evFin.event.date);
                check(devuelto.ok && fechaFin === fechaOriginal, '7. la fecha original del evento queda restaurada', 'fecha ' + fechaFin + ' (original ' + fechaOriginal + ')');
            }
            if (page && invitadoId) {
                const borrado = await api('/guests/' + seed.eventId + '/guests/' + invitadoId + '/erase', { method: 'DELETE' });
                if (!borrado.ok) console.log('⏭️  limpieza: el invitado de prueba ' + invitadoId + ' no se pudo borrar (instancia local temporal; no afecta)');
            }
        } catch (e) { ko('7. no se pudo dejar el evento como estaba', String((e && e.message) || e).slice(0, 200)); }
        await browser.close();
    }

    // Errores de consola: mismo criterio que validate-browser-fase1.js (quedan fuera los avisos
    // externos declarados allí: estilos de sweetalert2 por CSP y el contador de Cloudflare)
    const externos = /favicon|ERR_BLOCKED_BY_CLIENT|net::ERR_|sourcemap|Applying inline style violates|cloudflareinsights|Executing inline script violates|cdn-cgi|beacon/i;
    const propios = errors.filter(x => !externos.test(x));
    if (propios.length) console.log('Errores propios de la consola:\n' + propios.slice(0, 6).map(x => '  ' + x).join('\n'));
    check(propios.length === 0, '8. consola del navegador sin errores de la aplicación', errors.length ? '(' + (errors.length - propios.length) + ' avisos externos)' : '');

    const saltados = results.filter(r => r.indexOf('SKIP') === 0).length;
    const evaluables = results.length - saltados;
    const total = results.filter(r => r.indexOf('PASS') === 0).length;
    const fallos = evaluables - total;
    const resumen = '\n==== RESULTADO navegador fecha [' + TAG + ']: ✅ ' + total + '/' + evaluables + (saltados ? ' (' + saltados + ' saltado(s))' : '') + ' ====';;
    console.log(resumen);
    process.exit(fallos ? 1 : 0);
})();
