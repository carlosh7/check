/* eslint-disable no-undef -- las funciones pasadas a page.evaluate() se ejecutan dentro del navegador (App, fetch, localStorage, document…) */
// validate-browser.js — validación con navegador REAL (Chrome del equipo vía Playwright).
// Uso: EXPECT=12.44.856 node scripts/qa/validate-browser.js <base> <archivo-seed>
//   local:      scripts/qa/local-up.sh  →  node scripts/qa/validate-browser.js http://127.0.0.1:3999
//   producción: el seed trae { adminEmail, adminPass, eventId, kioskToken } de un usuario y evento de PRUEBA.
// Requiere: npm i -D playwright y Google Chrome instalado (se usa con channel: "chrome").
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const QA_DIR = __dirname;
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const TAG = (BASE.indexOf('127.0.0.1') > -1 || BASE.indexOf('localhost') > -1) ? 'local' : 'prod';
const EXPECT = process.env.EXPECT || require('../../package.json').version; // la del package.json salvo que se indique otra
const seed = JSON.parse(fs.readFileSync(process.argv[3] || path.join(QA_DIR, '.seed.json'), 'utf8'));
const SHOTS = path.join(QA_DIR, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const errors = [];
let page = null;

async function login(ctx, email, pass) {
    page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error') { const l = m.location(); errors.push('[console] ' + m.text().slice(0, 90) + ' @ ' + String(l.url).replace(BASE, '') + ':' + l.lineNumber); } });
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

// Rellena y envía el formulario público de registro; devuelve los diálogos que aparecieron.
async function enviarRegistro(ctx, email, extras) {
    const rpage = await ctx.newPage();
    const dialogs = [];
    rpage.on('dialog', async d => { dialogs.push(d.message()); await d.dismiss().catch(() => {}); });
    await rpage.goto(BASE + '/registro.html?event=' + seed.eventId, { waitUntil: 'domcontentloaded' });
    await rpage.waitForSelector('#reg-name', { state: 'visible', timeout: 20000 });
    await rpage.waitForFunction(() => { const q = document.getElementById('reg-captcha-question'); return q && /\d/.test(q.textContent); }, null, { timeout: 15000 });
    await rpage.fill('#reg-name', 'Prueba Registro');
    await rpage.fill('#reg-email', email);
    const acuerdo = await rpage.$('#reg-agreement');
    if (acuerdo) await acuerdo.check().catch(() => {});
    if (extras && extras.edad) await rpage.fill('#reg-age', String(extras.edad));
    const pregunta = await rpage.textContent('#reg-captcha-question');
    const respuesta = Function('return (' + pregunta.replace(/[^\d+\-*/×x\s()]/g, '').replace(/×|x/g, '*') + ')')();
    await rpage.fill('#reg-captcha', String(respuesta));
    const estadoEdad = await rpage.evaluate(() => { const f = document.getElementById('field-age'); return { visible: getComputedStyle(f).display !== 'none', obligatoria: f.querySelector('input').required }; });
    await rpage.evaluate(() => { const f = document.querySelector('form'); if (f.requestSubmit) f.requestSubmit(); else f.submit(); });
    const exito = await rpage.waitForFunction(() => { const s = document.getElementById('success-message'); return s && !s.classList.contains('hidden') ? true : false; }, null, { timeout: 12000 }).then(() => true).catch(() => false);
    await rpage.close();
    return { dialogs, exito, estadoEdad };
}

(async () => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
    try {
        // ── 1. acceso real por el formulario
        await login(ctx, seed.adminEmail, seed.adminPass);
        const ver = await page.evaluate(() => { const m = document.body.innerText.match(/V?12\.44\.\d+/); return m ? m[0] : ''; });
        ver.includes(EXPECT) ? ok('1. acceso por el formulario; el panel muestra la versión', ver) : ko('1. el panel no muestra la versión esperada', ver);

        // ── 2. tarjeta de Kiosco en Ajustes (como haría el organizador: menú Configuración → Ajustes)
        await page.evaluate(id => App.openEventConfig(id), seed.eventId);
        await page.waitForTimeout(2500);
        await page.locator('aside, nav, #sidebar').first().getByText('Configuración', { exact: true }).first().click();
        await page.waitForTimeout(2000);
        await page.evaluate(() => App.switchConfigTab('settings'));
        await page.waitForFunction(() => { const i = document.getElementById('evs-kiosk-link'); return i && i.value && i.value.indexOf('kt=') > -1; }, null, { timeout: 20000 });
        const link1 = await page.inputValue('#evs-kiosk-link');
        // v12.44.858 (A25): el enlace de la tarjeta es la dirección que sirve de verdad el kiosco (con «eid»).
        // Antes aquí se esperaba «/kiosk.html?event=…», que abría la pantalla de acceso.
        // La clave se compara con la que el servidor tiene AHORA (el propio guion la renueva en el paso 4, así que
        // la del seed puede ser la de hace varias pasadas: pasó en producción y no era fallo de la aplicación).
        const claveVigente = await page.evaluate(async id => { const r = await App.fetchAPI('/events/' + id); return r.kiosk_token; }, seed.eventId);
        (link1 === BASE + '/html/pages/kiosk.html?eid=' + seed.eventId + '&kt=' + claveVigente) ? ok('2. la tarjeta de Kiosco muestra el enlace con la clave del evento (dirección real del kiosco)') : ko('2. enlace de kiosco inesperado', link1.replace(/kt=.*/, 'kt=…') + ' · clave del servidor: ' + String(claveVigente).slice(0, 8) + '…');
        const warnHidden = await page.evaluate(() => document.getElementById('kiosk-warning').classList.contains('hidden'));
        warnHidden ? ok('2b. sin aviso ámbar (el evento tiene clave)') : ko('2b. aviso ámbar visible con clave presente');
        const card = page.locator('#evs-kiosk-link').locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');
        await card.scrollIntoViewIfNeeded();
        const cardVisible = await card.isVisible();
        cardVisible ? ok('2c. la tarjeta se ve en la pantalla de Ajustes') : ko('2c. la tarjeta no es visible en Ajustes');
        await card.screenshot({ path: SHOTS + '/' + TAG + '-01-kiosk-card.png' });
        await page.screenshot({ path: SHOTS + '/' + TAG + '-01b-ajustes.png' });

        // ── 3. copiar
        await page.click('#btn-copy-kiosk-link');
        await page.waitForTimeout(700);
        const clip = await page.evaluate(() => navigator.clipboard.readText());
        clip === link1 ? ok('3. copiar deja el enlace del kiosco en el portapapeles') : ko('3. el portapapeles no trae el enlace', String(clip).slice(0, 80));

        // ── 4. renovar clave
        await page.click('#btn-rotate-kiosk-token');
        await page.waitForSelector('.swal2-confirm', { timeout: 8000 });
        await page.locator('.swal2-popup').screenshot({ path: SHOTS + '/' + TAG + '-02-kiosk-renovar.png' });
        await page.click('.swal2-confirm');
        await page.waitForFunction(v => { const i = document.getElementById('evs-kiosk-link'); return i && i.value && i.value !== v; }, link1, { timeout: 20000 });
        const link2 = await page.inputValue('#evs-kiosk-link');
        const nuevo = (link2.match(/kt=([^&]+)/) || [])[1];
        (nuevo && nuevo !== claveVigente) ? ok('4. renovar clave cambia el enlace en la tarjeta') : ko('4. el enlace no cambió tras renovar', link2.replace(/kt=.*/, 'kt=…'));
        const det = await page.evaluate(async id => { const r = await App.fetchAPI('/events/' + id); return r.kiosk_token; }, seed.eventId);
        det === nuevo ? ok('4b. el detalle del evento entrega la clave nueva al instante') : ko('4b. el detalle no refleja la clave nueva', String(det).slice(0, 8));
        const rVieja = await page.evaluate(async ([id, t]) => (await fetch('/api/kiosk/' + id + '/search?q=ana&kt=' + t)).status, [seed.eventId, claveVigente]);
        const rNueva = await page.evaluate(async ([id, t]) => (await fetch('/api/kiosk/' + id + '/search?q=ana&kt=' + t)).status, [seed.eventId, nuevo]);
        (rVieja === 403 && rNueva === 200) ? ok('4c. la clave anterior ya no abre el kiosco y la nueva sí', rVieja + ' / ' + rNueva) : ko('4c. kiosco: vieja ' + rVieja + ', nueva ' + rNueva);

        // ── 5. el kiosco abre con el enlace nuevo y busca
        // v12.44.858 (A25): se abre EL ENLACE DE LA TARJETA (no una dirección escrita a mano aquí, que era la
        // vieja y llevaba a la pantalla de acceso) y se comprueba que la página es el kiosco, no solo que una
        // llamada a la API responda 200 (eso también pasa desde la pantalla de acceso).
        const kpage = await ctx.newPage();
        await kpage.goto(link2, { waitUntil: 'domcontentloaded' });
        await kpage.waitForFunction(() => { const n = (document.getElementById('event-name') || {}).textContent || ''; return /^Kiosko \| .+/.test(document.title) && n.trim().length > 0 && !/Cargando|Error|encontrado/i.test(n); }, null, { timeout: 20000, polling: 250 }).catch(() => {});
        // («Cargando evento…» es el texto con el que nace la página: si vale como «cargado», la espera se cumple antes de tiempo.)
        const kPagina = await kpage.evaluate(() => ({ titulo: document.title, nombre: ((document.getElementById('event-name') || {}).textContent || '').trim(), esLogin: !!document.getElementById('login-btn') }));
        const kBusca = await kpage.evaluate(async id => (await fetch('/api/kiosk/' + id + '/search?q=ana', { headers: { 'x-kiosk-token': new URLSearchParams(location.search).get('kt') } })).status, seed.eventId);
        (!kPagina.esLogin && /^Kiosko \| .+/.test(kPagina.titulo) && !/Cargando|Error|encontrado/i.test(kPagina.nombre) && kBusca === 200) ? ok('5. el kiosco abre con el enlace de la tarjeta y la búsqueda responde', '«' + kPagina.titulo.slice(0, 40) + '» · búsqueda ' + kBusca) : ko('5. el kiosco no abre con el enlace de la tarjeta', (kPagina.esLogin ? 'salió la pantalla de acceso' : 'título «' + kPagina.titulo + '» · nombre «' + kPagina.nombre + '»') + ' · búsqueda ' + kBusca);
        await kpage.screenshot({ path: SHOTS + '/' + TAG + '-03-kiosk.png' });
        await kpage.close();

        // ── 6-7. botón 🔑 en Promociones y en Quiz
        const fort = await page.evaluate(async id => { const r = await App.fetchAPI('/fortunas/events/' + id + '/fortunas', { method: 'POST', body: JSON.stringify({ name: 'QA UI promo' }) }); await App.fetchAPI('/fortunas/' + r.id, { method: 'PUT', body: JSON.stringify({ status: 'published' }) }); return r.id; }, seed.eventId);
        await page.evaluate(() => App.switchConfigTab('promos'));
        await page.waitForTimeout(1200);
        await page.evaluate(() => App.loadPromosList());
        await page.waitForSelector('[data-call="copyEditLink"][data-a1="fortuna"][data-a2="' + fort + '"]', { timeout: 15000 });
        await page.screenshot({ path: SHOTS + '/' + TAG + '-04-promos.png' });
        await page.locator('[data-call="copyEditLink"][data-a1="fortuna"][data-a2="' + fort + '"]').first().click();
        await page.waitForTimeout(1200);
        const clipFort = await page.evaluate(() => navigator.clipboard.readText());
        (/[?&]k=[A-Za-z0-9_-]{8,}/.test(clipFort) && clipFort.includes('/' + seed.eventId + '/fortuna/' + fort)) ? ok('6. Promociones: el botón 🔑 copia el enlace de edición con clave') : ko('6. el enlace de edición de la promoción no llegó al portapapeles', String(clipFort).slice(0, 120));

        const quiz = await page.evaluate(async id => { const r = await App.fetchAPI('/quizzes/events/' + id + '/quizzes', { method: 'POST', body: JSON.stringify({ name: 'QA UI quiz' }) }); await App.fetchAPI('/quizzes/' + r.id, { method: 'PUT', body: JSON.stringify({ status: 'published', questions: [{ type: 'multiple', title: '¿2+2?', answers: [{ text: '4', correct: true }, { text: '5', correct: false }] }] }) }); return r.id; }, seed.eventId);
        await page.evaluate(() => App.switchConfigTab('quiz'));
        await page.waitForTimeout(1200);
        await page.evaluate(() => App.loadQuizList());
        await page.waitForSelector('[data-call="copyEditLink"][data-a1="quiz"][data-a2="' + quiz + '"]', { timeout: 15000 });
        await page.screenshot({ path: SHOTS + '/' + TAG + '-05-quiz-lista.png' });
        await page.locator('[data-call="copyEditLink"][data-a1="quiz"][data-a2="' + quiz + '"]').first().click();
        await page.waitForTimeout(1200);
        const clipQuiz = await page.evaluate(() => navigator.clipboard.readText());
        (/[?&]k=[A-Za-z0-9_-]{8,}/.test(clipQuiz) && clipQuiz.includes('/' + seed.eventId + '/quiz/' + quiz)) ? ok('7. Quiz: el botón 🔑 copia el enlace de edición con clave') : ko('7. el enlace de edición del quiz no llegó al portapapeles', String(clipQuiz).slice(0, 120));

        // ── 8-9. la página del quiz sin clave queda bloqueada; con clave edita
        const qpage = await ctx.newPage();
        await qpage.goto(BASE + '/' + seed.eventId + '/quiz/' + quiz, { waitUntil: 'domcontentloaded' });
        await qpage.waitForTimeout(1800);
        const sinClave = await qpage.evaluate(() => document.body.innerText.indexOf('Este enlace no permite editar') > -1);
        sinClave ? ok('8. el quiz abierto SIN clave muestra "este enlace no permite editar"') : ko('8. el quiz sin clave no muestra el aviso');
        await qpage.screenshot({ path: SHOTS + '/' + TAG + '-06-quiz-sin-clave.png' });
        await qpage.goto(clipQuiz, { waitUntil: 'domcontentloaded' });
        await qpage.waitForTimeout(2000);
        const conClave = await qpage.evaluate(() => ({ aviso: document.body.innerText.indexOf('Este enlace no permite editar') > -1, nombre: (document.getElementById('quiz-name') || {}).value || '' }));
        (!conClave.aviso && conClave.nombre === 'QA UI quiz') ? ok('9. el quiz abierto CON clave carga el editor', 'nombre="' + conClave.nombre + '"') : ko('9. el editor no cargó con la clave', JSON.stringify(conClave));
        const respuestas = await qpage.evaluate(async id => { const r = await fetch('/api/quizzes/' + id + '/public-editor', { headers: { 'x-edit-key': new URLSearchParams(location.search).get('k') } }); const j = await r.json(); return j.questions && j.questions[0].answers.map(function(a) { return a.text + ':' + !!a.correct; }).join(','); }, quiz);
        respuestas === '4:true,5:false' ? ok('9b. el editor por enlace recibe cuál es la respuesta correcta', respuestas) : ko('9b. el editor por enlace no recibe la respuesta correcta', respuestas);
        await qpage.screenshot({ path: SHOTS + '/' + TAG + '-07-quiz-con-clave.png' });
        await qpage.close();

        // ── 10. registro público: completo sin edad mínima; con edad mínima la exige; con pago avisa
        await page.evaluate(async id => { await App.fetchAPI('/events/' + id, { method: 'PUT', body: JSON.stringify({ payment_required: false, reg_min_age: 0 }) }); }, seed.eventId);
        const r10 = await enviarRegistro(ctx, 'registro.ui.' + Date.now() + '@qa.test', {});
        (r10.exito && !r10.estadoEdad.visible) ? ok('10. registro público COMPLETO en evento sin edad mínima (antes pedía una edad invisible)', 'diálogos: ' + JSON.stringify(r10.dialogs)) : ko('10. el registro público sin edad mínima falla', 'éxito=' + r10.exito + ' diálogos=' + JSON.stringify(r10.dialogs).slice(0, 200));
        await page.evaluate(async id => { await App.fetchAPI('/events/' + id, { method: 'PUT', body: JSON.stringify({ reg_min_age: 18 }) }); }, seed.eventId);
        const r10b = await enviarRegistro(ctx, 'registro.ui2.' + Date.now() + '@qa.test', {});
        (r10b.estadoEdad.visible && r10b.estadoEdad.obligatoria && !r10b.exito) ? ok('10b. con edad mínima el campo aparece, es obligatorio y sin él no se registra', 'diálogos: ' + JSON.stringify(r10b.dialogs)) : ko('10b. edad mínima no se exige', JSON.stringify(r10b));
        const r10c = await enviarRegistro(ctx, 'registro.ui3.' + Date.now() + '@qa.test', { edad: 20 });
        r10c.exito ? ok('10c. con edad mínima, declarando la edad el registro pasa') : ko('10c. registro con edad declarada falla', JSON.stringify(r10c).slice(0, 200));
        await page.evaluate(async id => { await App.fetchAPI('/events/' + id, { method: 'PUT', body: JSON.stringify({ reg_min_age: 0, payment_required: true, currency: 'USD' }) }); }, seed.eventId);
        const r10d = await enviarRegistro(ctx, 'registro.ui4.' + Date.now() + '@qa.test', {});
        (r10d.dialogs.some(d => d.indexOf('Este evento requiere pago') > -1) && !r10d.exito) ? ok('10d. evento de pago: el formulario avisa y no envía sin entradas', r10d.dialogs[0]) : ko('10d. el formulario no avisó del pago', JSON.stringify(r10d).slice(0, 200));
        await page.evaluate(async id => { await App.fetchAPI('/events/' + id, { method: 'PUT', body: JSON.stringify({ payment_required: false }) }); }, seed.eventId);

        // ── 11. baja por correo: token inválido no es un 500
        const b404 = await page.evaluate(async () => (await fetch('/api/unsubscribe/00000000-0000-4000-8000-000000000000')).status);
        b404 === 404 ? ok('11. enlace de baja con token inválido → 404 (antes 500)', String(b404)) : ko('11. enlace de baja con token inválido → ' + b404);
    } catch (err) {
        ko('validación interrumpida', err.message);
        if (page) await page.screenshot({ path: SHOTS + '/' + TAG + '-99-error.png' }).catch(() => {});
    } finally {
        await browser.close();
        // Avisos que NO vienen de esta versión y se declaran en el acta:
        //  - sweetalert2 (CDN) aplica estilos en línea que la CSP bloquea: existe desde antes de esta versión
        //  - el contador de Cloudflare Insights (lo inyecta Cloudflare al servir; no está en el repo) y su
        //    script en línea, que la CSP del sitio también bloquea
        const externos = /favicon|ERR_BLOCKED_BY_CLIENT|net::ERR_|sourcemap|Applying inline style violates/i;
        const propios = /status of 403 .*\/api\/kiosk\/.*kt=|status of 404 .*\/api\/unsubscribe\/0000/i; // acepta '403 (Forbidden)' y '403 ()' // las dos peticiones rechazadas las hace a propósito esta validación
        const relevantes = errors.filter(e => !externos.test(e) && !propios.test(e) && !/cloudflareinsights|Executing inline script violates/i.test(e));
        relevantes.length === 0 ? ok('12. consola del navegador sin errores de la aplicación (quedan fuera los avisos de estilo de sweetalert2, el contador de Cloudflare y las dos peticiones rechazadas a propósito)', errors.length ? errors.length + ' avisos externos vistos' : '') : ko('12. errores en la consola del navegador (' + relevantes.length + ')', relevantes.slice(0, 4).join(' | ').slice(0, 500));
        const pass = results.filter(x => x.startsWith('PASS')).length, fail = results.filter(x => x.startsWith('FAIL')).length;
        console.log('\n━━ NAVEGADOR (' + TAG + '): ' + pass + ' PASS · ' + fail + ' FAIL ━━');
        fs.writeFileSync(path.join(QA_DIR, 'results-ui-' + TAG + '-' + EXPECT + '.txt'), results.join('\n') + '\n' + (errors.length ? '\nconsola:\n' + errors.join('\n') : ''));
        process.exit(fail ? 1 : 0);
    }
})();
