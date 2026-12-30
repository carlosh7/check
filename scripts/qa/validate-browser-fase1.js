/* eslint-disable no-undef -- las funciones pasadas a page.evaluate() se ejecutan dentro del navegador (App, fetch, localStorage, document…) */
// validate-browser-fase1.js — validación con navegador REAL (Chrome del equipo vía Playwright) de la Fase 1
// de la auditoría 2026-12-28 (v12.44.856). Recorre lo que hace un organizador, clic a clic:
//   1-2  acceso por el formulario · aprobar un usuario pendiente desde la pantalla Staff (una sola confirmación)
//   3    cabecera de Configuración con el nombre y la fecha del evento (antes quedaba "Cargando…")
//   4    interruptor "Revisión de registros" en Ajustes → Guardar
//   5-6  el formulario público con revisión encendida: el visitante ve que queda pendiente (sin recarga)
//   7    pestaña Pre-inscripciones: listar, aprobar (crea el invitado con QR) y rechazar
//   8    el botón "Borrar DB" ya no existe
// Uso: EXPECT=12.44.856 node scripts/qa/validate-browser-fase1.js <base> <archivo-seed>
//   seed: { adminEmail, adminPass, eventId } de un usuario y evento de PRUEBA.
// El guion crea un usuario pendiente y dos pre-inscripciones en el evento del seed, y deja el ajuste
// como estaba. El usuario de prueba se elimina al final; las pre-inscripciones y el invitado aprobado
// se retiran borrando el evento de prueba (validate-api-fase1.js comprueba ese borrado).
// Requiere: npm i -D playwright y Google Chrome instalado (se usa con channel: "chrome").
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const QA_DIR = __dirname;
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const TAG = (BASE.indexOf('127.0.0.1') > -1 || BASE.indexOf('localhost') > -1) ? 'local' : 'prod';
const EXPECT = process.env.EXPECT || require('../../package.json').version;
const seed = JSON.parse(fs.readFileSync(process.argv[3] || path.join(QA_DIR, '.seed.json'), 'utf8'));
const SHOTS = path.join(QA_DIR, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const check = (cond, n, e) => (cond ? ok(n, e) : ko(n, e));
const errors = [];
let page = null;
const stamp = Date.now();
const qaUser = { email: `qa-f1-${stamp}@test.local`, pass: 'Qa-F1-' + stamp + '!x' };
const preMails = [`qa-f1-pre1-${stamp}@test.local`, `qa-f1-pre2-${stamp}@test.local`];

async function login(ctx, email, pass) {
    page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error') { const l = m.location(); errors.push('[console] ' + m.text().slice(0, 90) + ' @ ' + String(l.url).replace(BASE, '') + ':' + l.lineNumber); } })
    page.on('pageerror', e => errors.push('[pageerror] ' + String(e.message).slice(0, 200)));
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    // la app enlaza el formulario después de cargar sus módulos: se espera a que esté lista antes de tocarla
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
    return page;
}

// Llamada a la API con la sesión del panel
const api = (ruta, opciones) => page.evaluate(async ([p, o]) => {
    const r = await App.fetchAPI(p, o);
    return { ok: !(r && r.success === false), body: r };
}, [ruta, opciones || {}]);

const valorAjuste = (ev) => (ev.pre_registration_enabled != null ? Number(ev.pre_registration_enabled) : (ev.event?.pre_registration_enabled != null ? Number(ev.event.pre_registration_enabled) : NaN));
const etiquetaAjuste = (ev) => 'pre_registration_enabled=' + valorAjuste(ev);

// Espera a que se cumpla la condición dentro de la página. OJO: la función se ejecuta EN EL NAVEGADOR,
// así que no puede usar variables del guion; lo que necesite de aquí se le pasa como argumento.
// Sondea por tiempo (polling): el valor por defecto de Playwright pinta en cada fotograma, y el navegador
// deja de pintar una pestaña que acaba de volver a primer plano tras cerrarse otra.
const espera = (fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 20000, polling: 250 }).then(() => true).catch(() => false);
const textoTablaPre = () => page.evaluate(() => document.getElementById('config-pre-reg-tbody')?.innerText || '');
const contieneCorreo = (mail, ms) => espera((m) => (document.getElementById('config-pre-reg-tbody')?.innerText || '').indexOf(m) > -1, mail, ms || 20000);
const contadorPre = () => page.evaluate(() => (document.getElementById('pr-count-label')?.innerText || '').trim());
const contadorPreEs = (n, ms) => espera((num) => new RegExp('^' + num + '\\s').test((document.getElementById('pr-count-label')?.innerText || '').trim()), n, ms || 20000);
const interruptorListo = () => espera(() => { const i = document.getElementById('evs-pre-registration-enabled'); return i && i.offsetParent !== null; }, null, 15000);
const interruptorMarcado = (v, ms) => espera((val) => document.getElementById('evs-pre-registration-enabled')?.checked === val, v, ms || 15000);

// Los avisos del panel (SweetAlert2) se cierran solos a los 3 s y sin botones, y el diálogo de confirmación
// tarda unos ms en desaparecer de la pantalla; contarlos mirando el DOM da resultados falsos. En su lugar se
// registra cada aviso que el panel pide mostrar a partir de espiarAvisos(): título y si es confirmación.
async function espiarAvisos() {
    await page.evaluate(() => {
        if (window.__qaSwal) return;
        window.__qaSwal = [];
        const orig = Swal.fire.bind(Swal);
        Swal.fire = function(...args) {
            const o = (args && typeof args[0] === 'object' && args[0]) || {};
            window.__qaSwal.push({ titulo: String(o.title || '').trim(), confirmacion: !!o.showCancelButton });
            return orig(...args);
        };
    });
}
const avisosDesde = (n) => page.evaluate((desde) => window.__qaSwal.slice(desde), n);
const esperaSinPopups = (ms) => espera(() => !Array.from(document.querySelectorAll('.swal2-popup')).some(p => p.getBoundingClientRect().width > 0), null, ms || 8000);

// Espera un diálogo de confirmación (con botón Cancelar), lo captura y lo acepta
async function confirmarDialogo(nombre) {
    await page.locator('.swal2-popup .swal2-cancel').first().waitFor({ state: 'visible', timeout: 10000 });
    const titulo = String(await page.locator('.swal2-title').first().textContent() || '').trim();
    await page.screenshot({ path: SHOTS + '/' + TAG + '-f1-' + nombre + '.png' });
    await page.locator('.swal2-popup .swal2-confirm').first().click();
    await page.waitForTimeout(600);
    return titulo;
}

// Rellena y envía el formulario público de registro (captcha aritmético incluido)
async function enviarRegistro(ctx, email) {
    const rpage = await ctx.newPage();
    rpage.on('dialog', async d => { await d.dismiss().catch(() => {}); });
    await rpage.goto(BASE + '/registro.html?event=' + seed.eventId, { waitUntil: 'domcontentloaded' });
    await rpage.waitForSelector('#reg-name', { state: 'visible', timeout: 20000 });
    await rpage.waitForFunction(() => { const q = document.getElementById('reg-captcha-question'); return q && /\d/.test(q.textContent); }, null, { timeout: 15000 });
    await rpage.fill('#reg-name', 'Visitante de prueba');
    await rpage.fill('#reg-email', email);
    const acuerdo = await rpage.$('#reg-agreement');
    if (acuerdo) await acuerdo.check().catch(() => {});
    const pregunta = await rpage.textContent('#reg-captcha-question');
    const respuesta = Function('return (' + pregunta.replace(/[^\d+\-*/×x\s()]/g, '').replace(/×|x/g, '*') + ')')();
    await rpage.fill('#reg-captcha', String(respuesta));
    const urlAntes = rpage.url();
    const resp = rpage.waitForResponse(r => r.url().includes('/public-register'), { timeout: 20000 });
    await rpage.evaluate(() => { const f = document.querySelector('form'); if (f.requestSubmit) f.requestSubmit(); else f.submit(); });
    const rr = await resp;
    const texto = await rpage.waitForFunction(() => { const s = document.getElementById('success-message'); return s && !s.classList.contains('hidden') ? (document.getElementById('success-text')?.innerText || '') : false; }, null, { timeout: 12000 }).then(h => h.jsonValue()).catch(() => '');
    await rpage.waitForTimeout(5000); // si hubiera recarga programada (4 s), ya habría ocurrido
    const sinRecarga = rpage.url() === urlAntes;
    await rpage.screenshot({ path: SHOTS + '/' + TAG + '-f1-registro-pendiente-' + email.split('@')[0].slice(-5) + '.png' });
    await rpage.close();
    return { http: rr.status(), texto: String(texto), sinRecarga };
}

(async () => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    let usuarioCreado = null;
    let ajusteInicial = 0;
    try {
        // ── 1. acceso real por el formulario
        await login(ctx, seed.adminEmail, seed.adminPass);
        // v12.44.863: el panel pinta la versión al terminar de cargar; leída justo al entrar salió vacía una vez (ronda de la v12.44.862).
        // Se espera hasta 15 s a que el texto de la versión aparezca; si no aparece, sigue el resto y el paso falla con «» como antes.
        // BLOQUE RETIRADO (v12.44.863): const ver = await page.evaluate(() => { const m = document.body.innerText.match(/V?12\.44\.\d+/); return m ? m[0] : ''; }); — carrera: leía antes de que la versión se pintara.
        const ver = await page.waitForFunction(() => { const m = document.body.innerText.match(/V?12\.44\.\d+/); return m ? m[0] : false; }, null, { timeout: 15000 }).then(h => h.jsonValue()).catch(() => '');
        check(ver.includes(EXPECT), '1. acceso por el formulario; el panel muestra la versión', ver + ' (esperaba ' + EXPECT + ')');

        const evento = (await api('/events/' + seed.eventId)).body;
        const nombreEvento = evento.name || evento.event?.name || '';
        ajusteInicial = valorAjuste(evento);

        // ── 2. aprobar un usuario pendiente desde Staff
        // OJO (lección de la primera pasada en producción): en la franja puede haber OTROS pendientes que
        // no son de esta prueba. El botón se localiza SIEMPRE por el id del usuario de prueba, nunca "el
        // primero", y al final se comprueba que ningún otro usuario cambió de estado.
        const creado = await api('/users', { method: 'POST', body: JSON.stringify({ username: qaUser.email, password: qaUser.pass, display_name: 'QA F1 Pendiente', role: 'PRODUCTOR' }) });
        usuarioCreado = creado.body.userId || null;
        if (!usuarioCreado) throw new Error('no se pudo crear el usuario de prueba: ' + JSON.stringify(creado.body).slice(0, 120));
        check(creado.ok && creado.body.status === 'PENDING', '2a. un usuario nuevo nace pendiente de aprobación', 'estado ' + creado.body.status);
        const estadosDe = (res) => { const lista = Array.isArray(res.body) ? res.body : (res.body.data || []); return Object.fromEntries(lista.map(u => [String(u.id), u.status])); };
        const estadosAntes = estadosDe(await api('/users'));
        const otrosPendientesAntes = Object.entries(estadosAntes).filter(([id, st]) => st === 'PENDING' && id !== String(usuarioCreado)).length;
        await page.evaluate(() => { App.showView('system'); });
        await page.waitForTimeout(1500);
        await page.locator('#view-system [data-tab="users"]').first().click();
        const franjaVisible = await espera(() => { const s = document.getElementById('pending-requests-section'); return s && !s.classList.contains('hidden'); }, null, 20000);
        const franja = await page.evaluate(([mail, uid]) => {
            const s = document.getElementById('pending-requests-section');
            const b = s.querySelector('button[data-action="approveUser"][data-user-id="' + uid + '"]');
            const r = b ? b.getBoundingClientRect() : null;
            return { texto: s.innerText, boton: b ? b.innerText.trim() : '', visible: !!(r && r.width > 40 && r.height > 20), hayUsuario: s.innerText.indexOf(mail) > -1, botones: s.querySelectorAll('button[data-action="approveUser"]').length };
        }, [qaUser.email, String(usuarioCreado)]);
        check(franjaVisible && franja.hayUsuario && /APROBAR ACCESO/i.test(franja.boton), '2b. Staff muestra la franja "Solicitudes de acceso pendientes" con el usuario de prueba y su botón', franja.boton.replace(/\s+/g, ' ') + ' · sección visible=' + franjaVisible + ' · pendientes en la franja: ' + franja.botones + (otrosPendientesAntes ? ' (' + otrosPendientesAntes + ' ya estaban antes de la prueba y no se tocan)' : ''));
        check(franja.visible, '2c. el botón "Aprobar acceso" se ve en pantalla', franja.boton.replace(/\s+/g, ' '));
        await page.locator('#pending-requests-section').scrollIntoViewIfNeeded();
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f1-staff-pendientes.png' });
        await espiarAvisos();
        const avisosAntes = (await page.evaluate(() => window.__qaSwal.length));
        const respAprobar = page.waitForResponse(r => r.url().indexOf('/api/users/' + usuarioCreado + '/status') > -1, { timeout: 30000 });
        await page.locator('#pending-requests-section button[data-action="approveUser"][data-user-id="' + usuarioCreado + '"]').click();
        const tituloConf = await confirmarDialogo('confirmar-aprobar');
        const respStat = await respAprobar;
        await esperaSinPopups(8000);
        const avisos = await avisosDesde(avisosAntes);
        const confirmaciones = avisos.filter(a => a.confirmacion);
        // la franja se oculta si no quedaba nadie más pendiente; si sí quedaba, el usuario de prueba ya no debe aparecer
        const franjaTras = await espera((uid) => { const s = document.getElementById('pending-requests-section'); return s.classList.contains('hidden') || !s.querySelector('button[data-action="approveUser"][data-user-id="' + uid + '"]'); }, String(usuarioCreado), 20000);
        const despues = await api('/users');
        const estadosDespues = estadosDe(despues);
        const fila = (Array.isArray(despues.body) ? despues.body : (despues.body.data || [])).find(u => String(u.id) === String(usuarioCreado));
        check(/confirmar/i.test(tituloConf) && respStat.status() === 200, '2d. "Aprobar acceso" pide UNA confirmación y actualiza el estado', 'HTTP ' + respStat.status() + ' · diálogo "' + tituloConf + '"');
        check(confirmaciones.length === 1 && avisos.some(a => /listo/i.test(a.titulo)), '2e. en total se pide UNA sola confirmación y luego un aviso de cierre (sin segundas confirmaciones)', avisos.map(a => (a.confirmacion ? 'confirmación' : 'aviso') + ' "' + a.titulo + '"').join(' · '));
        check(fila && fila.status === 'APPROVED', '2f. el usuario quedó aprobado en el servidor', 'estado ' + (fila ? fila.status : 'no está en la lista'));
        check(franjaTras, '2g. el usuario de prueba desaparece de la franja de pendientes', otrosPendientesAntes ? ('quedan ' + otrosPendientesAntes + ' pendientes que ya estaban; la franja sigue visible, como corresponde') : 'franja oculta');
        const cambiaron = Object.keys(estadosAntes).filter(id => id !== String(usuarioCreado) && estadosDespues[id] !== estadosAntes[id]);
        check(cambiaron.length === 0, '2h. ningún OTRO usuario cambió de estado durante la prueba', cambiaron.length ? ('cambiaron: ' + cambiaron.length) : (Object.keys(estadosAntes).length - 1) + ' usuarios comparados');

        // ── 3. cabecera de Configuración
        await page.evaluate(id => App.openEventConfig(id), seed.eventId);
        await page.waitForTimeout(2500);
        await page.locator('aside, nav, #sidebar').first().getByText('Configuración', { exact: true }).first().click();
        await page.waitForTimeout(2000);
        const cab = await page.evaluate(() => ({ titulo: (document.getElementById('config-event-title')?.textContent || '').trim(), fecha: (document.getElementById('config-event-date')?.textContent || '').trim() }));
        // v12.44.863 (auditoría 2026-12-28, A39): el día mostrado debe ser el EXACTO del evento. Si la fecha
        // es sólo un día de calendario («AAAA-MM-DD»), el día de esa fecha (medianoche LOCAL; antes new Date()
        // la leía como medianoche UTC y en Colombia la cabecera decía «13 de febrero» para el 14 y este paso
        // lo daba por bueno); si lleva hora, el día local de ese instante.
        // BLOQUE RETIRADO (v12.44.863, A39): check(cab.titulo === nombreEvento && cab.fecha.length > 0 && !/cargando/i.test(cab.titulo + ' ' + cab.fecha), '3. la cabecera de Configuración muestra el nombre y la fecha del evento', cab.titulo + ' · ' + cab.fecha); — bastaba con CUALQUIER fecha no vacía.
        const fechaEventoSeed = String((evento && evento.date != null ? evento.date : (evento && evento.event && evento.event.date != null ? evento.event.date : '')) || '');
        const diaEsperadoCabecera = (() => {
            if (/^\d{4}-\d{2}-\d{2}$/.test(fechaEventoSeed)) {
                const [a, m, d] = fechaEventoSeed.split('-').map(Number);
                return new Date(a, m - 1, d).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
            }
            if (fechaEventoSeed) {
                const d0 = new Date(fechaEventoSeed);
                return isNaN(d0.getTime()) ? '' : d0.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
            }
            return '';
        })();
        check(cab.titulo === nombreEvento && diaEsperadoCabecera !== '' && cab.fecha === diaEsperadoCabecera, '3. la cabecera de Configuración muestra el nombre y el día EXACTO del evento', cab.titulo + ' · ' + cab.fecha + ' (esperaba «' + (diaEsperadoCabecera || '(sin fecha en el seed)') + '»)');
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f1-config-cabecera.png' });

        // v12.44.861 (auditoría 2026-12-28, A36): el formulario de datos de Ajustes muestra la fecha del evento
        // aunque venga SIN hora («2027-02-14»): antes el campo quedaba vacío y, al guardar, se enviaba date: ""
        // y el evento perdía su fecha en silencio (y el historial decía que no había cambiado). Se guarda SIN
        // cambiar nada y la fecha debe seguir ahí.
        await page.evaluate(() => App.switchConfigTab('settings'));
        await page.waitForFunction(() => { const i = document.getElementById('evs-date'); return i && i.value; }, null, { timeout: 15000 }).catch(() => {});
        const fechaFormulario = await page.inputValue('#evs-date');
        check(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(fechaFormulario), '3b. el formulario de datos muestra la fecha del evento (aunque no tenga hora)', fechaFormulario || 'campo vacío');
        if (fechaFormulario) {
            const rpGuardar = page.waitForResponse(r => r.url().includes('/api/events/' + seed.eventId) && r.request().method() === 'PUT', { timeout: 20000 });
            await page.evaluate(() => App.saveConfigSettings());
            const rGuardado = await rpGuardar;
            await page.waitForTimeout(1500);
            await page.evaluate(() => { try { if (window.Swal && Swal.close) Swal.close(); } catch (e) {} });
            const evDespues = await page.evaluate(async id => { const r = await App.fetchAPI('/events/' + id); return r; }, seed.eventId);
            check(rGuardado.status() === 200 && !!evDespues.date, '3c. guardar los datos del evento SIN cambiar nada conserva su fecha (antes la borraba)', 'HTTP ' + rGuardado.status() + ' · fecha ' + (evDespues.date || 'VACÍA'));
        }

        // ── 4. interruptor de revisión en Ajustes
        await page.evaluate(() => App.switchConfigTab('settings'));
        const listo = await interruptorListo();
        const marcado = await page.evaluate(() => document.getElementById('evs-pre-registration-enabled')?.checked);
        check(listo && marcado === (ajusteInicial === 1), '4a. Ajustes trae el interruptor "Revisión de registros" y refleja el valor guardado', 'visible=' + listo + ' marcado=' + marcado + ' · ' + etiquetaAjuste(evento));
        if (marcado !== true) await page.locator('#evs-pre-registration-enabled').check();
        const respGuardar = page.waitForResponse(r => r.url().indexOf('/api/events/' + seed.eventId) > -1 && r.request().method() === 'PUT', { timeout: 20000 });
        await page.locator('#btn-config-save-settings').scrollIntoViewIfNeeded();
        await page.locator('#btn-config-save-settings').click();
        const rg = await respGuardar;
        await esperaSinPopups(8000);
        const avisoG = (await avisosDesde(avisosAntes)).pop() || { titulo: '(sin aviso)' };
        const ev1 = (await api('/events/' + seed.eventId)).body;
        check(rg.status() === 200 && valorAjuste(ev1) === 1 && /guardado/i.test(avisoG.titulo), '4b. encender y Guardar persiste el ajuste en el servidor y avisa "Guardado"', 'HTTP ' + rg.status() + ' · ' + etiquetaAjuste(ev1) + ' · aviso: ' + avisoG.titulo);
        await page.evaluate(() => App.loadConfigSettings());
        const sigue = await interruptorMarcado(true);
        check(sigue, '4c. al volver a cargar Ajustes, el interruptor sigue encendido');
        await page.locator('#evs-pre-registration-enabled').scrollIntoViewIfNeeded();
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f1-ajustes-revision.png' });

        // ── 5-6. el formulario público con revisión encendida
        const r1 = await enviarRegistro(ctx, preMails[0]);
        check(r1.http === 201 && /recibimos tu registro/i.test(r1.texto) && r1.sinRecarga, '5. el visitante ve "Recibimos tu registro…" y la página no se recarga', 'HTTP ' + r1.http + ' · "' + r1.texto.slice(0, 70) + '"');
        await page.evaluate(() => App.switchConfigTab('pre-registrations'));
        const listoLista = await espera(() => /solicitud\(es\)/.test(document.getElementById('pr-count-label')?.innerText || '') && (document.getElementById('config-pre-reg-tbody')?.innerText || '').indexOf('Cargando') === -1, null, 20000);
        const lista1 = await page.evaluate(() => ({ contador: document.getElementById('pr-count-label').innerText, filas: document.querySelectorAll('#config-pre-reg-tbody tr').length, correos: document.getElementById('config-pre-reg-tbody').innerText, pestañaVisible: !document.getElementById('config-content-pre-registrations').classList.contains('hidden') }));
        check(listoLista && parseInt(lista1.contador, 10) >= 1 && lista1.correos.indexOf(preMails[0]) > -1, '6. la pestaña Pre-inscripciones lista la solicitud pendiente', lista1.contador + ' · filas ' + lista1.filas + (lista1.correos.indexOf(preMails[0]) > -1 ? '' : ' · espera=' + listoLista + ' · tabla: ' + lista1.correos.replace(/\s+/g, ' ').slice(0, 120)));
        const r2 = await enviarRegistro(ctx, preMails[1]);
        check(r2.http === 201, '6b. entra una segunda solicitud pendiente', 'HTTP ' + r2.http);
        await page.evaluate(() => App.loadPreRegistrationsList());
        const dos = await contadorPreEs(2);
        check(dos, '6c. el contador marca 2 solicitudes pendientes', await contadorPre());
        await page.locator('#config-pre-reg-tbody').scrollIntoViewIfNeeded();
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f1-preinscripciones.png' });

        // ── 7. aprobar y rechazar desde la pestaña
        const pend = (await api('/events/' + seed.eventId + '/pre-registrations?status=pending')).body.items || [];
        const objetivo = pend.find(p => p.email === preMails[0]);
        const rechazo = pend.find(p => p.email === preMails[1]);
        await page.locator('#config-pre-reg-tbody button[data-action="approvePreRegistration"][data-pr-id="' + objetivo.id + '"]').first().click();
        const titA = await confirmarDialogo('confirmar-aprobar-preinscripcion');
        await esperaSinPopups(8000);
        const queda1 = await contadorPreEs(1);
        check(queda1, '7a. aprobar retira la solicitud de pendientes (queda 1)', 'confirmación "' + titA + '" · ' + await contadorPre());
        await page.locator('#config-pre-reg-tbody button[data-action="rejectPreRegistration"][data-pr-id="' + rechazo.id + '"]').first().click();
        const titR = await confirmarDialogo('confirmar-rechazar-preinscripcion');
        await esperaSinPopups(8000);
        const queda0 = await contadorPreEs(0);
        check(queda0, '7b. rechazar retira la solicitud de pendientes (queda 0)', 'confirmación "' + titR + '" · ' + await contadorPre());
        await page.locator('#config-content-pre-registrations .pr-filter-btn[data-status="approved"]').click();
        const verAprobada = await contieneCorreo(preMails[0]);
        check(verAprobada, '7c. el filtro "Aprobadas" muestra la solicitud aprobada', await contadorPre());
        await page.locator('#config-content-pre-registrations .pr-filter-btn[data-status="rejected"]').click();
        const verRechazada = await contieneCorreo(preMails[1]);
        check(verRechazada, '7d. el filtro "Rechazadas" muestra la solicitud rechazada', await contadorPre());
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f1-preinscripciones-rechazadas.png' });
        const respInv = await api('/guests/' + seed.eventId + '?search=' + encodeURIComponent(preMails[0]) + '&limit=50');
        const listaInv = Array.isArray(respInv.body) ? respInv.body : (respInv.body.guests || respInv.body.data || []);
        const nuevo = listaInv.find(g => g.email === preMails[0]);
        check(nuevo && !!nuevo.qr_token, '7e. la solicitud aprobada se convirtió en invitado con QR', nuevo ? ('invitado "' + nuevo.name + '" · QR ' + String(nuevo.qr_token).slice(0, 8) + '…') : JSON.stringify(respInv.body).slice(0, 140));

        // ── 8. "Borrar DB" ya no existe
        const sinBorrar = await page.evaluate(() => {
            const botones = Array.from(document.querySelectorAll('button, a, [data-call]')).filter(b => /borrar\s+db|base de datos independiente/i.test((b.innerText || '') + ' ' + (b.getAttribute('data-call') || '')));
            return { coincidencias: botones.length, enTexto: /borrar\s+db/i.test(document.body.innerText) };
        });
        check(sinBorrar.coincidencias === 0 && !sinBorrar.enTexto, '8. el botón "Borrar DB" ya no existe en el panel', JSON.stringify(sinBorrar));
    } catch (e) {
        ko('X. el guion se interrumpió', String((e && e.message) || e).slice(0, 300));
        if (page) { try { await page.screenshot({ path: SHOTS + '/' + TAG + '-f1-ERROR.png' }); } catch (_) {} }
    } finally {
        // ── 9-10. dejar todo como estaba (aunque el guion falle a mitad)
        try {
            if (page && usuarioCreado) {
                const borra = await api('/users/' + usuarioCreado, { method: 'DELETE' });
                check(borra.ok, '10. el usuario de prueba se eliminó', 'DELETE /users/' + String(usuarioCreado).slice(0, 8) + '…');
            }
            const evFin = (await api('/events/' + seed.eventId)).body;
            if (valorAjuste(evFin) !== ajusteInicial) {
                await page.evaluate(() => { App.switchConfigTab('settings'); });
                await interruptorListo();
                if ((await page.evaluate(() => document.getElementById('evs-pre-registration-enabled')?.checked)) !== (ajusteInicial === 1)) {
                    if (ajusteInicial === 1) await page.locator('#evs-pre-registration-enabled').check(); else await page.locator('#evs-pre-registration-enabled').uncheck();
                    const respG2 = page.waitForResponse(r => r.url().indexOf('/api/events/' + seed.eventId) > -1 && r.request().method() === 'PUT', { timeout: 20000 });
                    await page.locator('#btn-config-save-settings').click();
                    await respG2;
                    await esperaSinPopups(6000);
                }
            }
            const evFin2 = (await api('/events/' + seed.eventId)).body;
            check(valorAjuste(evFin2) === ajusteInicial, '9. el ajuste "Revisión de registros" vuelve a su valor original', etiquetaAjuste(evFin2) + ' (original ' + ajusteInicial + ')');
        } catch (e) { ko('9/10. no se pudo dejar todo como estaba', String((e && e.message) || e).slice(0, 200)); }
        await browser.close();
    }

    // Errores de consola. Quedan fuera, igual que en el acta de la Fase 0, los avisos que NO vienen de esta versión:
    //  - sweetalert2 (CDN) aplica estilos en línea que la CSP bloquea (se resuelve en la Fase 3, al alojar la librería)
    //  - el contador de Cloudflare Insights y su script en línea (lo inyecta Cloudflare al servir; no está en el repo)
    const externos = /favicon|ERR_BLOCKED_BY_CLIENT|net::ERR_|sourcemap|Applying inline style violates|cloudflareinsights|Executing inline script violates|cdn-cgi|beacon/i;
    const propios = errors.filter(x => !externos.test(x));
    check(propios.length === 0, '11. consola del navegador sin errores de la aplicación (quedan fuera los avisos de estilo de sweetalert2 y el contador de Cloudflare)', errors.length ? '(' + (errors.length - propios.length) + ' avisos externos)' : '');

    const total = results.filter(r => r.indexOf('PASS') === 0).length;
    const fallos = results.length - total;
    console.log('\n==== RESULTADO navegador Fase 1 [' + TAG + '] ' + EXPECT + ': ' + total + ' bien, ' + fallos + ' mal ====');
    const out = process.env.OUT_FILE;
    if (out) fs.writeFileSync(out, results.join('\n') + '\n\n==== RESULTADO navegador Fase 1 [' + TAG + '] ' + EXPECT + ': ' + total + ' bien, ' + fallos + ' mal ====\nErrores de consola: ' + errors.length + ' (de la aplicación: ' + propios.length + '; externos ya declarados: ' + (errors.length - propios.length) + ')\n' + propios.slice(0, 20).map(x => '  ' + x).join('\n') + '\n', 'utf8');
    process.exit(fallos ? 1 : 0);
})();
