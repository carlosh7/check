/* eslint-disable no-undef -- las funciones pasadas a page.evaluate() se ejecutan dentro del navegador (App, Swal, document…) */
// validate-browser-fase3.js — validación con navegador REAL (Chrome del equipo vía Playwright) de la Fase 3 de la
// auditoría 2026-12-28 (v12.44.858): librerías de terceros AUTO-ALOJADAS (hallazgo M6).
//   A  pantalla de acceso: SweetAlert2 se carga desde /vendor (no de un CDN), con su hoja de estilos propia, y
//      ya NO aparece el aviso de la consola «Applying inline style violates» (lo provocaba la variante del CDN)
//   B  un aviso del panel se ve con su estilo (fondo blanco y esquinas redondeadas de sweetalert2)
//   C  panel: jsPDF y autoTable se cargan desde /vendor y una exportación REAL con tabla produce un PDF válido
//   D  portal del asistente (sin sesión): abre con su enlace, carga SweetAlert2 desde /vendor y nada pide sesión
//   D2 enlace del KIOSCO tal como lo pinta la tarjeta de Ajustes (A25): abre el kiosco del evento sin sesión
//   E  consola de toda la sesión: ningún error propio y ningún aviso de la política de contenido
// Uso: node scripts/qa/validate-browser-fase3.js <base> <archivo-seed>
//   seed: { adminEmail, adminPass, eventId } de un usuario y un evento de PRUEBA (con base propia).
// El guion da de alta un asistente en el evento del seed y lo borra al final.
// Token del portal: se genera DENTRO del contenedor (local: docker exec check-app; producción: ssh contabo).
// Topes que respeta: 2 accesos por dirección. Con los demás guiones, deja un minuto entre uno y otro.
// Requiere: playwright y Google Chrome instalado (se usa con channel: "chrome").
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const QA_DIR = __dirname;
const BASE = process.argv[2] || 'http://127.0.0.1:3999';
const EXPECT = process.env.EXPECT || require('../../package.json').version;
const seed = JSON.parse(fs.readFileSync(process.argv[3] || path.join(QA_DIR, '.seed.json'), 'utf8'));
const SHOTS = path.join(QA_DIR, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const esLocal = /^https?:\/\/(127\.0\.0\.1|localhost)/.test(BASE);
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const check = (cond, n, e) => (cond ? ok(n, e) : ko(n, e));
const errors = [];       // errores de consola y de página, de todas las pestañas
const vendor = {};       // respuestas de /vendor/… vistas por el navegador: ruta → código
const sinSesion401 = []; // peticiones de /api/ que respondieron 401 en el portal (contexto sin sesión)
const EXTERNOS = /favicon|ERR_BLOCKED_BY_CLIENT|net::ERR_|sourcemap|Applying inline style violates|cloudflareinsights|Executing inline script violates|cdn-cgi|beacon/i;

function vigilar(p, esPortal) {
    p.on('console', m => { if (m.type() === 'error') { const l = m.location(); errors.push('[console] ' + m.text().slice(0, 110) + ' @ ' + String(l.url).replace(BASE, '') + ':' + l.line); } });
    p.on('pageerror', e => errors.push('[pageerror] ' + String(e.message).slice(0, 200)));
    p.on('response', r => {
        const u = r.url();
        if (u.indexOf('/vendor/') > -1) vendor[u.replace(BASE, '').split('?')[0]] = r.status();
        if (esPortal && r.status() === 401 && u.indexOf('/api/') > -1) sinSesion401.push(u.replace(BASE, '').slice(0, 80));
    });
}

async function login(ctx) {
    const p = await ctx.newPage(); vigilar(p, false);
    await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => !!window.App, null, { timeout: 40000 }); await p.waitForTimeout(2500);
    return p;
}

// Token del enlace del portal, generado dentro del contenedor con el secreto del servidor.
function tokenDePortal(guestId) {
    const guion = "console.log(require('./src/security/portal-token').portalTokenFor(process.env.G))";
    const ultima = t => { for (const l of String(t).split('\n').reverse()) if (l.trim()) return l.trim(); return ''; };
    if (esLocal) return ultima(execFileSync('docker', ['exec', '-i', '-e', 'G=' + guestId, 'check-app', 'node', '-'], { input: guion, encoding: 'utf8' }));
    return ultima(execFileSync('ssh', ['-o', 'BatchMode=yes', 'contabo', 'sudo -n docker exec -i -e G=' + guestId + ' check-app node -'], { input: guion, encoding: 'utf8' }));
}

(async () => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const ctx = await browser.newContext();
    let page = null;
    let creado = '';
    let tokSesion = '';
    try {
        // ── 0. versión servida
        const v = await (await fetch(BASE + '/api/app-version')).json();
        check(String(v.version).replace(/^v/, '') === EXPECT, '0. versión servida', v.version + ' (esperada ' + EXPECT + ')');

        // ── A. pantalla de acceso
        page = await login(ctx);
        const swal = await page.evaluate(() => typeof window.Swal);
        check(vendor['/vendor/sweetalert2/11.14.5/sweetalert2.min.js'] === 200 && vendor['/vendor/sweetalert2/11.14.5/sweetalert2.min.css'] === 200,
            '1. SweetAlert2 se carga desde /vendor (script y hoja de estilos), no de un CDN', JSON.stringify(vendor));
        check(swal === 'function', '2. el objeto de los avisos (Swal) está disponible en la pantalla de acceso', 'typeof Swal = ' + swal);
        const cdnSwal = await page.evaluate(() => Array.from(document.scripts).map(s => s.src).filter(s => /sweetalert2|jspdf/.test(s)).map(s => s.replace(location.origin, '')));
        check(cdnSwal.length > 0 && cdnSwal.every(s => s.indexOf('/vendor/') === 0), '3. ninguna de estas librerías se pide a un servidor externo', JSON.stringify(cdnSwal));

        // ── B. un aviso se ve con su estilo
        await page.evaluate(() => { window.Swal.fire({ title: 'QA F3', text: 'Aviso de prueba', timer: 4000 }); });
        const popup = page.locator('.swal2-popup').first();
        await popup.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
        const estilo = await popup.evaluate(el => { const c = getComputedStyle(el); return { bg: c.backgroundColor, radio: c.borderRadius, ancho: el.getBoundingClientRect().width }; }).catch(() => null);
        await page.screenshot({ path: path.join(SHOTS, 'f3-aviso-' + (esLocal ? 'local' : 'prod') + '.png') }).catch(() => {});
        check(!!estilo && estilo.bg === 'rgb(255, 255, 255)' && parseFloat(estilo.radio) >= 4 && estilo.ancho > 200,
            '4. un aviso se dibuja con su estilo (fondo blanco, esquinas redondeadas, centrado)', estilo ? 'fondo ' + estilo.bg + ' · radio ' + estilo.radio + ' · ancho ' + Math.round(estilo.ancho) + ' px' : 'no apareció');
        await page.waitForTimeout(4500);

        // ── C. panel: jsPDF + autoTable desde /vendor y un PDF real con tabla
        await page.fill('#login-email', seed.adminEmail); await page.fill('#login-password', seed.adminPass);
        const resp = page.waitForResponse(r => r.url().includes('/api/login'), { timeout: 30000 });
        await page.click('#login-btn'); const rl = await resp;
        if (rl.status() !== 200) throw new Error('acceso del administrador HTTP ' + rl.status());
        await page.waitForFunction(() => window.App && App.state && App.state.user, null, { timeout: 30000 }); await page.waitForTimeout(3000);
        await page.evaluate(() => App.loadJsPDF());
        const pdfLib = await page.evaluate(() => ({ jspdf: typeof (window.jspdf && window.jspdf.jsPDF), autotable: typeof (window.jspdf && window.jspdf.jsPDF.API && window.jspdf.jsPDF.API.autoTable) }));
        check(vendor['/vendor/jspdf/2.5.2/jspdf.umd.min.js'] === 200 && vendor['/vendor/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js'] === 200,
            '5. jsPDF y autoTable se cargan desde /vendor', JSON.stringify(Object.keys(vendor).filter(k => k.indexOf('jspdf') > -1).map(k => k + '=' + vendor[k])));
        check(pdfLib.jspdf === 'function' && pdfLib.autotable === 'function', '6. el generador de PDF y su tabla quedan listos', JSON.stringify(pdfLib));
        const pdf = await page.evaluate(() => {
            const doc = new window.jspdf.jsPDF();
            doc.text('Check Pro QA F3', 14, 14);
            doc.autoTable({ head: [['Nombre', 'Correo']], body: [['Ana', 'ana@ejemplo.test'], ['Luis', 'luis@ejemplo.test']], startY: 20 });
            const b = new Uint8Array(doc.output('arraybuffer'));
            return { n: b.length, cabecera: String.fromCharCode(b[0], b[1], b[2], b[3]), paginas: doc.getNumberOfPages() };
        });
        check(pdf.cabecera === '%PDF' && pdf.n > 1000 && pdf.paginas >= 1, '7. una exportación real con tabla produce un PDF válido', pdf.cabecera + ' · ' + pdf.n + ' bytes · ' + pdf.paginas + ' página(s)');

        // ── D. portal del asistente, SIN sesión
        // El token es el de la sesión que acaba de abrir el formulario (un segundo acceso por API
        // gastaría el tope de 5 accesos por minuto, compartido con los demás guiones).
        const tok = (await rl.json().catch(() => ({}))).token || '';
        tokSesion = tok;
        const alta = await page.evaluate(async ([t, ev]) => {
            const r = await fetch('/api/events/' + ev + '/attendance', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify({ name: 'QA F3 Portal', organization: 'QA' }) });
            return { status: r.status, body: await r.json() };
        }, [tok, seed.eventId]);
        creado = alta.body && alta.body.id ? alta.body.id : '';
        check(alta.status < 300 && !!creado, '8. asistente de prueba dado de alta por la API', 'HTTP ' + alta.status + ' id ' + String(creado).slice(0, 8) + '…');
        if (creado) {
            const tp = tokenDePortal(creado);
            const sin = await browser.newContext(); const pp = await sin.newPage(); vigilar(pp, true);
            // La página del portal se sirve en /<algo>/portal (rutas públicas de src/routes/index.js);
            // /portal.html no existe y el servidor respondería con la pantalla de acceso.
            await pp.goto(BASE + '/check/portal?g=' + creado + '&t=' + encodeURIComponent(tp), { waitUntil: 'domcontentloaded' });
            const nombre = await pp.waitForFunction(() => { const e = document.getElementById('event-name-header'); return e && e.textContent.trim().length > 0 ? e.textContent.trim() : ''; }, null, { timeout: 30000, polling: 250 }).then(h => h.jsonValue()).catch(() => '');
            const swalPortal = await pp.evaluate(() => typeof window.Swal);
            await pp.screenshot({ path: path.join(SHOTS, 'f3-portal-' + (esLocal ? 'local' : 'prod') + '.png') }).catch(() => {});
            check(!!nombre && nombre.length > 0, '9. el portal del asistente abre con su enlace (sin sesión) y muestra el evento', '«' + nombre + '»');
            check(swalPortal === 'function' && vendor['/vendor/sweetalert2/11.14.5/sweetalert2.min.js'] === 200, '10. el portal también carga los avisos desde /vendor', 'typeof Swal = ' + swalPortal);
            check(sinSesion401.length === 0, '11. nada pide sesión en el portal', sinSesion401.join(' | ') || '0 respuestas 401');
            await sin.close();
        } else { ko('9. el portal del asistente abre con su enlace'); ko('10. el portal también carga los avisos desde /vendor'); ko('11. nada pide sesión en el portal'); }

        // ── D2. enlace del KIOSCO tal como lo muestra la tarjeta de Ajustes (hallazgo A25)
        await page.evaluate(id => App.openEventConfig(id), seed.eventId);
        await page.waitForTimeout(2500);
        await page.evaluate(() => App.switchConfigTab('settings'));
        await page.waitForTimeout(2500);
        const enlaceKiosco = await page.evaluate(() => (document.getElementById('evs-kiosk-link') || {}).value || '');
        const nombreEvento = await page.evaluate(() => ((document.getElementById('config-event-title') || {}).textContent || '').trim());
        await page.screenshot({ path: path.join(SHOTS, 'f3-ajustes-kiosco-' + (esLocal ? 'local' : 'prod') + '.png') }).catch(() => {});
        check(/^https?:\/\/[^/]+\/html\/pages\/kiosk\.html\?eid=[^&]+&kt=.+$/.test(enlaceKiosco), '12. la tarjeta "Kiosco de auto-registro" muestra un enlace servible (dirección real del kiosco, evento y clave)', enlaceKiosco ? enlaceKiosco.replace(/([?&])kt=[^&]+/, '$1kt=<clave>') : 'vacío (el evento no tiene clave de kiosco)');
        if (enlaceKiosco) {
            const sk = await browser.newContext(); const pk = await sk.newPage(); vigilar(pk, true);
            sinSesion401.length = 0;
            await pk.goto(enlaceKiosco, { waitUntil: 'domcontentloaded' });
            const tituloK = await pk.waitForFunction(() => { const t = document.title; const n = (document.getElementById('event-name') || {}).textContent || ''; return /^Kiosko \| .+/.test(t) && n.trim().length > 0 && !/Error|encontrado/i.test(n) ? t + ' · ' + n.trim() : ''; }, null, { timeout: 30000, polling: 250 }).then(h => h.jsonValue()).catch(() => '');
            const esLogin = await pk.evaluate(() => !!document.getElementById('login-btn'));
            await pk.screenshot({ path: path.join(SHOTS, 'f3-kiosco-' + (esLocal ? 'local' : 'prod') + '.png') }).catch(() => {});
            check(!esLogin && !!tituloK && tituloK.indexOf(nombreEvento) > -1, '13. ese enlace, abierto SIN sesión, levanta el kiosco de ese evento (antes abría la pantalla de acceso)', esLogin ? 'salió la pantalla de acceso' : '«' + tituloK + '»');
            await sk.close();
        } else { ko('13. ese enlace, abierto SIN sesión, levanta el kiosco de ese evento'); }

        // ── E. consola de toda la sesión
        const propios = errors.filter(x => !EXTERNOS.test(x));
        const csp = errors.filter(x => /Applying inline style violates|Executing inline script violates|Refused to/.test(x));
        check(propios.length === 0, '14. consola sin errores de la aplicación', propios.length ? propios.slice(0, 5).join(' | ') : '(' + errors.length + ' avisos en total, 0 propios)');
        check(csp.length === 0, '15. ningún aviso de la política de contenido (el de estilos en línea desapareció con la librería auto-alojada)', csp.length ? csp.slice(0, 3).join(' | ') : '0');
    } catch (e) {
        ko('interrumpido', String(e.message).slice(0, 200));
    } finally {
        // Limpieza: el asistente de prueba se borra del evento del seed (con la sesión abierta).
        if (creado) {
            try {
                await page.evaluate(async ([t, ev, id]) => {
                    await fetch('/api/events/' + ev + '/attendance/' + id, { method: 'DELETE', headers: { Authorization: 'Bearer ' + t } });
                }, [tokSesion, seed.eventId, creado]);
            } catch (e) {}
        }
        await browser.close().catch(() => {});
    }
    const bien = results.filter(r => r.indexOf('PASS') === 0).length, mal = results.length - bien;
    const fallos = results.filter(r => r.indexOf('FAIL') === 0);
    console.log('==== navegador Fase 3: ' + bien + ' bien · ' + mal + ' mal ====');
    if (fallos.length) { console.log('--- fallos de esta corrida ---'); fallos.forEach(f => console.log(f)); }
    const out = path.join(QA_DIR, 'results-browser-fase3-' + (esLocal ? 'local' : 'prod') + '-' + EXPECT + '-' + Date.now() + '.txt');
    fs.writeFileSync(out, results.join('\n') + '\n==== ' + bien + ' bien · ' + mal + ' mal ====\n' + (fallos.length ? '--- fallos ---\n' + fallos.join('\n') + '\n' : ''));
    console.log('(' + path.basename(out) + ')');
    process.exit(mal ? 1 : 0);
})();
