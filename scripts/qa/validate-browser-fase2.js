/* eslint-disable no-undef -- las funciones pasadas a page.evaluate() se ejecutan dentro del navegador (App, fetch, Swal, document…) */
// validate-browser-fase2.js — validación con navegador REAL (Chrome del equipo vía Playwright) de la Fase 2 de la
// auditoría 2026-12-28 (v12.44.857). Recorre, clic a clic, lo que hacen un visitante y un administrador:
//   A  pantalla de acceso: "¿No tienes cuenta? Solicitar acceso" pide el desafío anti-robots; vacío y malo se rechazan
//      sin cerrar el formulario y renovan la pregunta; bien resuelto envía la solicitud (nace pendiente de aprobación)
//   B  panel → Usuarios: casilla "Permitir solicitar cuenta" (solo administrador) apaga y enciende el registro;
//      con el registro apagado la pantalla de acceso ya no ofrece "Solicitar acceso"
//   C  páginas públicas SIN sesión: el registro público carga su formulario y la encuesta pública carga sus
//      preguntas (hallazgo A22: en producción respondían «Token requerido» desde la v12.44.848)
// Uso: EXPECT=12.44.857 node scripts/qa/validate-browser-fase2.js <base> <archivo-seed>
//   seed: { adminEmail, adminPass, prodEmail, prodPass, eventId } de usuarios y evento de PRUEBA.
// El guion crea un usuario por la solicitud de acceso y lo borra al final; deja el registro encendido.
// Topes que respeta (todos por dirección de origen): registro 10 por hora (aquí 3); y el tope GENERAL de 50 cada
// 15 minutos que comparten entrar, registrarse y consultar el estado del registro (aquí unas 15). Junto con
// validate-api-fase2.js (unas 20) cabe una pasada de cada uno, y solo una, cada 15 minutos.
// Requiere: playwright y Google Chrome instalado (se usa con channel: "chrome").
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
const stamp = Date.now();
const qaMail = 'qa-f2-signup-' + stamp + '@test.local';
const qaPass = 'Qa-F2-' + stamp + '!x';
let page = null;

async function nuevaPagina(ctx) {
    const p = await ctx.newPage();
    p.on('console', m => { if (m.type() === 'error') { const l = m.location(); errors.push('[console] ' + m.text().slice(0, 90) + ' @ ' + String(l.url).replace(BASE, '') + ':' + l.line); } });
    p.on('pageerror', e => errors.push('[pageerror] ' + String(e.message).slice(0, 200)));
    return p;
}
async function abrirAcceso(ctx) {
    page = await nuevaPagina(ctx);
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.App, null, { timeout: 40000 });
    await page.waitForTimeout(2500);
    await page.evaluate(() => {
        if (window.__qaSwal) return;
        window.__qaSwal = [];
        const orig = Swal.fire.bind(Swal);
        Swal.fire = function(...args) { const o = (args && typeof args[0] === 'object' && args[0]) || {}; window.__qaSwal.push({ titulo: String(o.title || '').trim() }); return orig(...args); };
    });
    return page;
}
const espera = (fn, arg, ms) => page.waitForFunction(fn, arg, { timeout: ms || 20000, polling: 250 }).then(() => true).catch(() => false);
const avisosDesde = (n) => page.evaluate((desde) => window.__qaSwal.slice(desde).map(a => a.titulo), n);
const nAvisos = () => page.evaluate(() => window.__qaSwal.length);
const estadoRegistro = () => page.evaluate(async () => { const r = await fetch('/api/signup/status'); return r.json(); });
// Calcula la respuesta del desafío a partir de la pregunta pintada ("a + b", "a × b", "a × b + c")
const resolver = (pregunta) => Function('return (' + String(pregunta).replace(/[^\d+\-*/×x\s()]/g, '').replace(/×|x/g, '*') + ')')();
const preguntaPintada = () => page.textContent('#signup-captcha-question');
const tokenCaptcha = () => page.evaluate(() => (App._signupCaptcha && App._signupCaptcha.token) || null);

// Envía el formulario "Solicitar acceso" con la respuesta de captcha indicada y devuelve lo que respondió el servidor.
// Con la respuesta vacía el navegador no llega a enviar (el campo es obligatorio): se devuelve http 0.
async function enviarSolicitud(respuestaCaptcha) {
    await page.fill('#signup-name', 'QA Solicitante');
    await page.fill('#signup-user', qaMail);
    await page.fill('#signup-pass', qaPass);
    await page.check('#signup-terms');
    await page.fill('#signup-captcha-answer', respuestaCaptcha);
    const n0 = await nAvisos();
    let peticiones = 0;
    const contar = (rq) => { if (rq.url().includes('/api/signup') && rq.method() === 'POST') peticiones++; };
    page.on('request', contar);
    const resp = respuestaCaptcha === '' ? null : page.waitForResponse(r => r.url().includes('/api/signup') && r.request().method() === 'POST', { timeout: 30000 });
    const validez = await page.evaluate(() => { const f = document.getElementById('form-signup'); if (f.requestSubmit) f.requestSubmit(); else f.submit(); return { valida: f.checkValidity(), avisoCampo: document.getElementById('signup-captcha-answer').validationMessage }; });
    const r = resp ? await resp : null;
    await page.waitForTimeout(resp ? 1500 : 2500);
    page.off('request', contar);
    let body = null; try { body = r ? await r.json() : null; } catch (e) {}
    const estado = await page.evaluate(([desde]) => ({
        formularioVisible: !document.getElementById('signup-form').classList.contains('hidden'),
        loginVisible: !document.getElementById('form-login').classList.contains('hidden') && !!document.getElementById('form-login').closest('.login-card') && !document.getElementById('form-login').closest('.login-card').classList.contains('hidden'),
        avisos: window.__qaSwal.slice(desde).map(a => a.titulo),
        titulos: Array.from(document.querySelectorAll('.login-title')).filter(t => t.offsetParent !== null).map(t => t.textContent.trim()),
        enlaceSolicitud: !!(document.getElementById('go-to-signup') && document.getElementById('go-to-signup').offsetParent)
    }), [n0]);
    return { http: r ? r.status() : 0, body, peticiones, ...validez, ...estado };
}

// Entra por el formulario. El acceso admite 5 intentos por minuto y dirección: si el guion se repite
// enseguida, ese tope responde 429 y se espera un minuto antes de volver a intentarlo (hasta 3 veces).
async function login(ctx, email, pass) {
    page = await abrirAcceso(ctx);
    await page.fill('#login-email', email);
    await page.fill('#login-password', pass);
    for (let intento = 1; intento <= 3; intento++) {
        const respLogin = page.waitForResponse(r => r.url().includes('/api/login'), { timeout: 30000 });
        await page.click('#login-btn');
        const rl = await respLogin;
        if (rl.status() === 200) {
            await page.waitForFunction(() => window.App && App.state && App.state.user, null, { timeout: 25000 });
            await page.waitForTimeout(2500);
            return page;
        }
        if (rl.status() !== 429 || intento === 3) throw new Error('el acceso respondió HTTP ' + rl.status());
        await page.waitForTimeout(62000);
    }
}
const api = (ruta, opciones) => page.evaluate(async ([p, o]) => { const r = await App.fetchAPI(p, o); return { ok: !(r && r.success === false), body: r }; }, [ruta, opciones || {}]);
// Va a Sistema → Equipo. Se espera a que la pantalla se asiente y a que la pestaña sea visible; si el clic
// no entra en 10 s (en producción la fila de pestañas entra con una animación), se llama a lo mismo que hace el botón.
async function irAUsuarios() {
    await page.evaluate(() => { App.showView('system'); });
    await page.waitForTimeout(2500);
    const hay = await espera(() => { const b = document.querySelector('#view-system [data-tab="users"]'); const r = b && b.getBoundingClientRect(); return !!(r && r.width > 10 && r.height > 10); }, null, 20000);
    if (!hay) throw new Error('la pestaña Equipo no aparece en Sistema');
    try { await page.locator('#view-system [data-tab="users"]').first().click({ timeout: 10000 }); }
    catch (_) { await page.evaluate(() => { App.switchSystemTab('users'); }); }
    await espera(() => { const c = document.getElementById('sys-content-users'); return !!(c && !c.classList.contains('hidden')); }, null, 20000);
    await page.waitForTimeout(1500);
}

(async () => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    let admin = null;
    try {
        // ══════ A. pantalla de acceso ══════
        const visitante = await browser.newContext();
        await abrirAcceso(visitante);
        check(await espera(() => { const a = document.getElementById('go-to-signup'); const r = a && a.getBoundingClientRect(); return !!(r && r.width > 20); }), 'A1. la pantalla de acceso ofrece «¿No tienes cuenta? Solicitar acceso»');
        await page.click('#go-to-signup');
        const captchaListo = await espera(() => /\d/.test(document.getElementById('signup-captcha-question')?.textContent || '') && !!(App._signupCaptcha && App._signupCaptcha.token), null, 20000);
        const p1 = captchaListo ? await preguntaPintada() : '';
        check(captchaListo && /[+×]/.test(p1), 'A2. el formulario de solicitud trae el desafío anti-robots', '«' + p1 + '»');
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f2-solicitar-acceso.png' });
        const pantallas = await page.evaluate(() => ({
            solicitudVisible: !document.getElementById('signup-form').classList.contains('hidden'),
            tarjetaAccesoOculta: document.getElementById('form-login').closest('.login-card').classList.contains('hidden'),
            pieAccesoOculto: document.querySelector('#go-to-signup').closest('.login-footer').classList.contains('hidden'),
            tituloVisible: Array.from(document.querySelectorAll('.login-title')).filter(t => t.offsetParent !== null).map(t => t.textContent.trim())
        }));
        check(pantallas.solicitudVisible && pantallas.tarjetaAccesoOculta && pantallas.pieAccesoOculto && pantallas.tituloVisible.length === 1 && /solicitar cuenta/i.test(pantallas.tituloVisible[0]), 'A3. al pedir una cuenta se muestra SOLO la tarjeta «Solicitar Cuenta» (antes quedaban las dos tarjetas apiladas)', 'títulos visibles: ' + pantallas.tituloVisible.join(' | '));

        const vacio = await enviarSolicitud('');
        check(vacio.peticiones === 0 && vacio.valida === false && /completa|fill/i.test(vacio.avisoCampo) && vacio.formularioVisible && !vacio.loginVisible, 'A4. sin resolver el desafío el navegador no deja enviar (campo obligatorio) y el formulario sigue en pantalla', 'aviso del navegador: «' + vacio.avisoCampo + '»');
        // (no hubo intento, así que la pregunta NO cambia: cada desafío vale un solo intento y este no se gastó)
        // desafazo mal resuelto → el servidor lo rechaza, el formulario se queda y la pregunta se renueva
        const antes = await preguntaPintada();
        const malo = await enviarSolicitud('999999');
        check(malo.peticiones === 1 && malo.http === 400 && !!(malo.body && malo.body.captcha_failed === true) && malo.formularioVisible && !malo.loginVisible, 'A5. con el desafío mal resuelto: el servidor rechaza (400), avisa y el formulario sigue ahí', 'HTTP ' + malo.http + ' ' + JSON.stringify(malo.body).slice(0, 90) + ' · avisos: ' + malo.avisos.join(' / '));
        const renueva = await espera((prev) => { const q = document.getElementById('signup-captcha-question'); const a = document.getElementById('signup-captcha-answer'); return !!(q && /\d/.test(q.textContent) && q.textContent.trim() !== prev && a && a.value === ''); }, antes.trim(), 15000);
        const despues = await preguntaPintada();
        check(renueva, 'A6. tras el fallo la pregunta se renueva y el campo de respuesta se vacía', '«' + antes + '» → «' + despues + '»');
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f2-solicitud-captcha-error.png' });
        const tA = await tokenCaptcha();
        const bueno = await enviarSolicitud(String(resolver(despues)));
        const tB = await tokenCaptcha();
        check(bueno.peticiones === 1 && bueno.http === 200 && !!(bueno.body && bueno.body.success === true) && bueno.loginVisible && !bueno.formularioVisible && bueno.titulos.length === 1 && /bienvenido/i.test(bueno.titulos[0]) && bueno.enlaceSolicitud, 'A7. con el desafío bien resuelto: «Solicitud enviada» y vuelve la tarjeta de acceso', 'HTTP ' + bueno.http + ' ' + JSON.stringify(bueno.body).slice(0, 90) + ' · avisos: ' + bueno.avisos.join(' / '));
        void tA; void tB;
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f2-solicitud-enviada.png' });
        await visitante.close();

        // ══════ B. panel: casilla del registro ══════
        const ctxAdmin = await browser.newContext();
        await login(ctxAdmin, seed.adminEmail, seed.adminPass);
        admin = page;
        // el usuario creado por la solicitud existe y nació pendiente
        const listaU = await api('/users');
        const usuarios = Array.isArray(listaU.body) ? listaU.body : (listaU.body.data || []);
        const nuevo = usuarios.find(u => String(u.username || '').toLowerCase() === qaMail);
        check(!!nuevo && nuevo.status === 'PENDING' && nuevo.role === 'PRODUCTOR', 'B1. la solicitud creó un usuario pendiente de aprobación (y nace como productor, nunca administrador)', nuevo ? 'estado ' + nuevo.status + ' · rol ' + nuevo.role + ' · nombre ' + (nuevo.display_name || '') : 'no aparece en la lista');
        await irAUsuarios();
        const casillaVisible = await espera(() => { const w = document.getElementById('sys-signup-toggle-wrap'); const c = document.getElementById('sys-signup-enabled'); return !!(w && !w.classList.contains('hidden') && c && c.offsetParent !== null && typeof c.checked === 'boolean'); }, null, 20000);
        const marcadaAlAbrir = casillaVisible ? await page.isChecked('#sys-signup-enabled') : null;
        check(casillaVisible && marcadaAlAbrir === true, 'B2. Usuarios muestra la casilla «Permitir solicitar cuenta», encendida por defecto', 'marcada=' + marcadaAlAbrir);
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f2-casilla-registro.png' });
        const n0 = await nAvisos();
        await page.click('#sys-signup-enabled');
        const apagado = await espera(async () => { await new Promise(w => setTimeout(w, 900)); const r = await fetch('/api/signup/status'); const d = await r.json(); return d.enabled === false; }, null, 20000).catch(() => false);
        const avisosOff = await avisosDesde(n0);
        check(apagado && !(await page.isChecked('#sys-signup-enabled')) && avisosOff.length === 1 && /registro cerrado/i.test(avisosOff[0]), 'B3. al quitar la casilla el registro queda apagado y el panel lo avisa UNA vez', avisosOff.length + ' aviso(s): ' + avisosOff.join(' / '));
        await page.click('#sys-signup-enabled');
        const encendido = await espera(async () => { await new Promise(w => setTimeout(w, 900)); const r = await fetch('/api/signup/status'); const d = await r.json(); return d.enabled === true; }, null, 20000).catch(() => false);
        check(encendido && (await page.isChecked('#sys-signup-enabled')), 'B4. al marcarla de nuevo el registro vuelve a quedar abierto');

        // con el registro APAGADO, la pantalla de acceso no ofrece la solicitud
        await api('/settings', { method: 'PUT', body: JSON.stringify({ key: 'signup_enabled', value: 'false' }) });
        const ctxApagado = await browser.newContext();
        await abrirAcceso(ctxApagado);
        const n1 = await nAvisos();
        await page.click('#go-to-signup');
        const oculto = await espera(() => document.getElementById('go-to-signup').classList.contains('hidden') && document.getElementById('signup-form').classList.contains('hidden'), null, 10000);
        const avisosCerrado = await avisosDesde(n1);
        const tarjetaSigue = await page.evaluate(() => !document.getElementById('form-login').closest('.login-card').classList.contains('hidden'));
        check(oculto && tarjetaSigue && avisosCerrado.some(t => /registro desactivado/i.test(t)), 'B5. con el registro apagado, al pedir «Solicitar acceso» se oculta la opción y se explica por qué', avisosCerrado.join(' / '));
        await ctxApagado.close();
        page = admin;
        await api('/settings', { method: 'PUT', body: JSON.stringify({ key: 'signup_enabled', value: 'true' }) });

        // ══════ C. páginas públicas sin sesión (A22) ══════
        const no401 = [];
        const ctxPublico = await browser.newContext();
        page = await nuevaPagina(ctxPublico);
        page.on('response', r => { if (r.status() === 401 && r.url().indexOf('/api/events/') > -1) no401.push(r.url().replace(BASE, '')); });
        const respForm = page.waitForResponse(r => r.url().indexOf('/public/registration-form') > -1, { timeout: 30000 });
        await page.goto(BASE + '/registro.html?event=' + seed.eventId, { waitUntil: 'domcontentloaded' });
        const rf = await respForm;
        await page.waitForTimeout(2500);
        check(rf.status() === 200, 'C1. el registro público carga su formulario previo sin sesión (antes: «Token requerido»)', 'HTTP ' + rf.status());
        await page.screenshot({ path: SHOTS + '/' + TAG + '-f2-registro-publico.png' });
        const respEnc = page.waitForResponse(r => /\/api\/events\/[^/]+\/surveys$/.test(r.url()), { timeout: 30000 });
        await page.goto(BASE + '/survey.html?eventId=' + seed.eventId, { waitUntil: 'domcontentloaded' });
        const re = await respEnc;
        await page.waitForTimeout(1500);
        check(re.status() === 200, 'C2. la encuesta pública carga sus preguntas sin sesión', 'HTTP ' + re.status());
        check(no401.length === 0, 'C3. ninguna petición de las páginas públicas recibió «Token requerido»', no401.length ? no401.join(', ') : '');
        await ctxPublico.close();

        // ══════ producto ajeno: no ve la casilla ══════
        const ctxProd = await browser.newContext();
        await login(ctxProd, seed.prodEmail, seed.prodPass);
        await irAUsuarios();
        const casillaProd = await page.evaluate(() => { const w = document.getElementById('sys-signup-toggle-wrap'); return w ? w.classList.contains('hidden') : null; });
        check(casillaProd === true, 'B6. un productor no ve la casilla del registro', 'oculta=' + casillaProd);
        await ctxProd.close();

        // Errores de consola. Quedan fuera los ajenos a esta versión (estilos en línea de sweetalert2 desde CDN y el
        // contador de Cloudflare): se resuelven en la Fase 3, al alojar la librería.
        // También queda fuera el 400 de /api/signup que el propio guion provoca en A5 (desafío mal resuelto a propósito).
        // v12.44.858: en producción la URL del aviso es absoluta (https://…/api/signup) y el texto cambia; el patrón
        // acepta ambas formas. El aviso de estilos en línea de sweetalert2 YA NO queda fuera: con la librería
        // auto-alojada no debe aparecer, y si reaparece es un error propio.
        const externos = /favicon|ERR_BLOCKED_BY_CLIENT|net::ERR_|sourcemap|cloudflareinsights|Executing inline script violates|cdn-cgi|beacon|status of 400 \([^)]*\)[^|]*\/api\/signup[:?]/i;
        const propios = errors.filter(x => !externos.test(x));
        check(propios.length === 0, 'D1. consola del navegador sin errores de la aplicación (queda fuera el 400 de /api/signup que la propia prueba provoca y el contador de Cloudflare)', errors.length ? '(' + errors.length + ' avisos en total, ' + propios.length + ' propios)' : '');
        if (propios.length) console.log(propios.slice(0, 8).join('\n'));
    } catch (e) {
        ko('guion interrumpido', String((e && e.message) || e).slice(0, 300));
        if (page) { try { await page.screenshot({ path: SHOTS + '/' + TAG + '-f2-error.png' }); } catch (x) {} }
    } finally {
        // limpieza: el usuario de la solicitud se borra y el registro queda encendido
        try {
            if (admin) {
                page = admin;
                const listaU = await api('/users');
                const usuarios = Array.isArray(listaU.body) ? listaU.body : (listaU.body.data || []);
                const u = usuarios.find(x => String(x.username || '').toLowerCase() === qaMail);
                if (u && u.id) await api('/users/' + u.id, { method: 'DELETE' });
                await api('/settings', { method: 'PUT', body: JSON.stringify({ key: 'signup_enabled', value: 'true' }) });
                const st = await page.evaluate(async () => (await fetch('/api/signup/status')).json());
                const lista2 = await api('/users');
                const quedan = (Array.isArray(lista2.body) ? lista2.body : (lista2.body.data || [])).filter(x => String(x.username || '').toLowerCase() === qaMail).length;
                check(st.enabled === true && quedan === 0, 'E1. limpieza: usuario de prueba borrado y registro encendido', 'enabled=' + st.enabled + ' · quedan=' + quedan);
            }
        } catch (e) { ko('E1. no se pudo dejar todo como estaba', String((e && e.message) || e).slice(0, 200)); }
        await browser.close();
    }

    const total = results.filter(r => r.indexOf('PASS') === 0).length;
    const fallos = results.length - total;
    console.log('\n==== RESULTADO navegador Fase 2 [' + TAG + '] ' + EXPECT + ': ' + total + ' bien, ' + fallos + ' mal ====');
    const out = process.env.OUT_FILE;
    if (out) fs.writeFileSync(out, results.join('\n') + '\n\n==== RESULTADO navegador Fase 2 [' + TAG + '] ' + EXPECT + ': ' + total + ' bien, ' + fallos + ' mal ====\nErrores de consola: ' + errors.length + '\n');
    process.exit(fallos ? 1 : 0);
})();
