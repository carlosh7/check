/* eslint-disable no-undef -- las funciones pasadas a page.evaluate() se ejecutan dentro del navegador (App, Swal, document…) */
// validate-browser-fase3.js — validación con navegador REAL (Chrome del equipo vía Playwright) de la Fase 3 de la
// auditoría 2026-12-28 (v12.44.858): librerías de terceros AUTO-ALOJADAS (hallazgo M6).
//   A  pantalla de acceso: SweetAlert2 se carga desde /vendor (no de un CDN), con su hoja de estilos propia, y
//      ya NO aparece el aviso de la consola «Applying inline style violates» (lo provocaba la variante del CDN)
//   B  un aviso del panel se ve con su estilo (fondo blanco y esquinas redondeadas de sweetalert2)
//   C  panel: jsPDF y autoTable se cargan desde /vendor y una exportación REAL con tabla produce un PDF válido
//   D  portal del asistente (sin sesión): abre con su enlace, carga SweetAlert2 desde /vendor y nada pide sesión
//   D2 enlace del KIOSCO tal como lo pinta la tarjeta de Ajustes (A25): abre el kiosco del evento sin sesión
//   F  BILLETE digital (sin sesión), hallazgo A27: el código QR se dibuja con el generador propio (antes la librería
//      del CDN no existía y el código se pedía a un servicio de terceros), y ese código SE LEE con el lector
//   G  KIOSCO con cámara, hallazgo A27: la librería del lector carga (antes 404) y una credencial leída por cámara
//      registra la entrada de verdad (cámara fingida del navegador: un vídeo con el código)
//   H  panel: el generador de códigos propio está disponible (lo usan «Mostrar QR» y las credenciales)
//   I  página pública: mapa y generador de códigos desde /vendor, sin CDN
//   E  consola de toda la sesión: ningún error propio y ningún aviso de la política de contenido
// Uso: node scripts/qa/validate-browser-fase3.js <base> <archivo-seed>
//   seed: { adminEmail, adminPass, eventId } de un usuario y un evento de PRUEBA (con base propia).
// El guion da de alta un asistente en el evento del seed y lo borra al final.
// Token del portal: se genera DENTRO del contenedor (local: docker exec check-app; producción: ssh contabo).
// Topes que respeta: 2 accesos por dirección. Con los demás guiones, deja un minuto entre uno y otro.
// Requiere: playwright y Google Chrome instalado (se usa con channel: "chrome").
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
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
const externosVistos = []; // peticiones a OTRO servidor (host distinto de la aplicación): lo que sale del equipo
const hostBase = (() => { try { return new URL(BASE).host; } catch (e) { return ''; } })();
const EXTERNOS = /favicon|ERR_BLOCKED_BY_CLIENT|net::ERR_|sourcemap|Applying inline style violates|cloudflareinsights|Executing inline script violates|cdn-cgi|beacon/i;

function vigilar(p, esPortal) {
    p.on('console', m => { if (m.type() === 'error') { const l = m.location(); errors.push('[console] ' + m.text().slice(0, 110) + ' @ ' + String(l.url).replace(BASE, '') + ':' + l.line); } });
    p.on('pageerror', e => errors.push('[pageerror] ' + String(e.message).slice(0, 200)));
    p.on('response', r => {
        const u = r.url();
        if (u.indexOf('/vendor/') > -1) vendor[u.replace(BASE, '').split('?')[0]] = r.status();
        if (esPortal && r.status() === 401 && u.indexOf('/api/') > -1) sinSesion401.push(u.replace(BASE, '').slice(0, 80));
    });
    p.on('request', r => { const u = r.url(); if (/^https?:/.test(u)) { let h = ''; try { h = new URL(u).host; } catch (e) {} if (h && h !== hostBase) externosVistos.push(h); } });
}

/** Pinta una página con las solicitudes que hace a otros servidores, para leerlo en la evidencia. */
function resumenExternos() {
    const n = {}; externosVistos.forEach(h => { n[h] = (n[h] || 0) + 1; });
    return Object.keys(n).sort().map(h => h + ' ×' + n[h]).join(', ') || 'ninguna';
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
    let browserCam = null;   // segundo navegador, solo para la prueba de la cámara fingida del kiosco
    let tmpCam = '';         // su vídeo temporal (código + fichero de cámara)
    try {
        // ── 0. versión servida
        const v = await (await fetch(BASE + '/api/app-version')).json();
        check(String(v.version).replace(/^v/, '') === EXPECT, '0. versión servida', v.version + ' (esperada ' + EXPECT + ')');

        // ── A. pantalla de acceso
        page = await login(ctx);
        // (A27) ¿el panel cargó su generador de códigos? Se mira AHORA, antes de abrir otras páginas, porque el
        // registro de /vendor es común a todas: así se sabe que lo trae index.html y no el billete.
        const genEnPanel = vendor['/vendor/qrcode-generator/1.4.4/qrcode.js'] === 200;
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
            // «Cargando evento…» es el texto con el que nace la página y el título fijo ya cumple el patrón: si no se
            // excluye, la espera se da por satisfecha ANTES de que llegue el evento (pasaba en local por milisegundos).
            const tituloK = await pk.waitForFunction(() => { const t = document.title; const n = (document.getElementById('event-name') || {}).textContent || ''; return /^Kiosko \| .+/.test(t) && n.trim().length > 0 && !/Cargando|Error|encontrado/i.test(n) ? t + ' · ' + n.trim() : ''; }, null, { timeout: 30000, polling: 250 }).then(h => h.jsonValue()).catch(() => '');
            const esLogin = await pk.evaluate(() => !!document.getElementById('login-btn'));
            await pk.screenshot({ path: path.join(SHOTS, 'f3-kiosco-' + (esLocal ? 'local' : 'prod') + '.png') }).catch(() => {});
            check(!esLogin && !!tituloK && tituloK.indexOf(nombreEvento) > -1, '13. ese enlace, abierto SIN sesión, levanta el kiosco de ese evento (antes abría la pantalla de acceso)', esLogin ? 'salió la pantalla de acceso' : '«' + tituloK + '»');
            await sk.close();
        } else { ko('13. ese enlace, abierto SIN sesión, levanta el kiosco de ese evento'); }

        // ── F. BILLETE digital, SIN sesión (hallazgo A27)
        // Antes: ticket.html pedía a jsDelivr una librería que no existe (404) y, sin ella, el código del billete se
        // pedía a api.qrserver.com —un servicio de terceros— con el identificador del asistente. Ahora se genera en la página.
        if (creado) {
            const sb = await browser.newContext();
            try {
                const pb = await sb.newPage(); vigilar(pb, true);
                externosVistos.length = 0; sinSesion401.length = 0;
                await pb.goto(BASE + '/ticket.html?g=' + creado + '&e=' + seed.eventId, { waitUntil: 'load' });
                const dibujado = await pb.waitForFunction(() => { const c = document.getElementById('ticket-qr-canvas'); return !!(c && c.width > 100 && c.height > 100); }, null, { timeout: 20000, polling: 250 }).then(() => true).catch(() => false);
                const gen = await pb.evaluate(() => ({ qrcode: typeof window.qrcode, tercero: Array.from(document.images).some(i => /qrserver/.test(i.src)) }));
                await pb.screenshot({ path: path.join(SHOTS, 'f3-boleto-' + (esLocal ? 'local' : 'prod') + '.png') }).catch(() => {});
                const vistos = Object.keys(vendor).filter(k => /qrcode-generator|html2canvas/.test(k)).map(k => k.replace('/vendor/', '') + '=' + vendor[k]);
                check(gen.qrcode === 'object' && vistos.length === 2 && vistos.every(v => v.endsWith('=200')),
                    '16. el billete carga el generador de códigos y la captura de imagen desde /vendor (la librería que pedía al CDN no existía)', 'typeof qrcode = ' + gen.qrcode + ' · ' + vistos.join(' · '));
                check(dibujado && !gen.tercero, '17. el código QR del billete se dibuja en la página, sin pedirlo a un tercero', dibujado ? 'lienzo dibujado' + (gen.tercero ? ' · PERO hay una imagen del servicio de terceros' : ' · ninguna imagen de terceros') : 'el lienzo del código quedó sin dibujar');
                // …y SE LEE: el lector auto-alojado (el del kiosco) decodifica la imagen del lienzo
                // (scanFile es de instancia en esta versión: hace falta un hueco en la página donde mirar)
                const leido = await pb.evaluate(async (u) => {
                    try {
                        await new Promise((res, rej) => { const s = document.createElement('script'); s.src = u; s.onload = res; s.onerror = () => rej(new Error('el lector no cargó')); document.head.appendChild(s); });
                        const hueco = document.createElement('div'); hueco.id = 'qa-lector'; hueco.style.display = 'none'; document.body.appendChild(hueco);
                        const lector = new window.Html5Qrcode('qa-lector');
                        // v12.44.859: el lector de imágenes falla de vez en cuando en el primer intento («No MultiFormat
                        // Readers were able to detect the code», intermitente, con el mismo código bien dibujado). Se
                        // reintenta unas veces con una pausa antes de darlo por malo; el intento en que salió queda anotado.
                        let ultimo = '';
                        for (let i = 0; i < 5; i++) {
                            const c = document.getElementById('ticket-qr-canvas');
                            const blob = await new Promise(r => c.toBlob(r, 'image/png'));
                            try { return { ok: true, texto: String(await lector.scanFile(new File([blob], 'boleto.png', { type: 'image/png' }), true)), intentos: i + 1 }; }
                            catch (e) { ultimo = String((e && e.message) || e); await new Promise(r => setTimeout(r, 400)); }
                        }
                        return { ok: false, error: ultimo };
                    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
                }, BASE + '/vendor/html5-qrcode/2.3.8/html5-qrcode.min.js');
                let dec = null; try { dec = JSON.parse(leido.texto || ''); } catch (e) {}
                check(leido.ok && !!dec && dec.g === creado && dec.e === seed.eventId, '18. ese código SE LEE con el lector del kiosco y dice quién es (asistente y evento)', leido.ok ? leido.texto.slice(0, 140) + (leido.intentos > 1 ? ' (al intento ' + leido.intentos + ')' : '') : leido.error);
                const fuera = externosVistos.filter(h => !/fonts\.googleapis\.com|fonts\.gstatic\.com|cloudflareinsights\.com/.test(h));
                check(fuera.length === 0, '19. el billete no habla con ningún otro servidor (ni el de códigos de terceros, ni un CDN)', fuera.length ? fuera.join(', ') : resumenExternos());
                check(sinSesion401.length === 0, '20. nada pide sesión en el billete', sinSesion401.join(' | ') || '0 respuestas 401');
            } finally { await sb.close().catch(() => {}); }
        } else { for (const n of ['16. el billete carga el generador de códigos', '17. el código QR del billete se dibuja', '18. ese código SE LEE', '19. el billete no habla con ningún otro servidor', '20. nada pide sesión en el billete']) ko(n + ' (sin asistente de prueba)'); }

        // ── G. KIOSCO con cámara (hallazgo A27): el lector carga y una credencial leída por cámara registra la entrada
        // Antes kiosk.html pedía html5-qrcode@2.3.8/dist/… (404): la librería nunca cargaba y el lector se abría mudo.
        // La cámara es la fingida del navegador: un vídeo con el código de la credencial del asistente de prueba,
        // generado por el generador propio del panel (la misma cadena que usan las credenciales).
        if (enlaceKiosco && creado && alta.body && alta.body.qrToken) {
            try {
                const png = await page.evaluate(t => window.qrcode.toDataURL(t, { width: 400, margin: 2, color: { dark: '#000000', light: '#ffffff' } }), alta.body.qrToken);
                tmpCam = fs.mkdtempSync(path.join(os.tmpdir(), 'check-f3-cam-'));
                fs.writeFileSync(path.join(tmpCam, 'qr.png'), Buffer.from(String(png).split(',')[1], 'base64'));
                // El código va pequeño (220 px) y centrado en un encuadre blanco de 480: la ventana de lectura del kiosco
                // solo ve un cuadrado de 250 px en el centro del vídeo, así que un código que ocupara todo el encuadre
                // quedaba cortado y no se podía descifrar.
                execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-framerate', '10', '-t', '10', '-i', path.join(tmpCam, 'qr.png'),
                    '-vf', 'scale=220:220,pad=480:480:(ow-iw)/2:(oh-ih)/2:white,format=yuv420p', '-pix_fmt', 'yuv420p', path.join(tmpCam, 'camara.y4m')]);
                browserCam = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + path.join(tmpCam, 'camara.y4m')] });
                const sc = await browserCam.newContext(); const pc = await sc.newPage(); vigilar(pc, false);
                const redCam = []; // qué pasa cuando el lector descifra el código: la llamada al servidor y su respuesta
                pc.on('request', r => { if (/\/api\/kiosk\/checkin/.test(r.url())) redCam.push('petición ' + String((r.postData() || '').replace(/guest_token":"[^"]{8}[^"]*/, 'guest_token":"********').slice(0, 60))); });
                pc.on('response', async r => { if (/\/api\/kiosk\/checkin/.test(r.url())) { let t = ''; try { t = (await r.text()).slice(0, 100); } catch (e) {} redCam.push('respuesta ' + r.status() + ' ' + t); } });
                await pc.goto(enlaceKiosco, { waitUntil: 'domcontentloaded' });
                // (A27) helmet prohibía la cámara en todas las páginas («camera=()»): el kiosco debe permitir su propio origen
                const ppKiosco = ((await fetch(enlaceKiosco, { method: 'HEAD' })).headers.get('permissions-policy') || '');
                const listo = await pc.waitForFunction(() => typeof window.Html5Qrcode === 'function' && !/Cargando/.test((document.getElementById('event-name') || {}).textContent || ''), null, { timeout: 30000, polling: 250 }).then(() => true).catch(() => false);
                check(listo && vendor['/vendor/html5-qrcode/2.3.8/html5-qrcode.min.js'] === 200 && /\bcamera=\(self\)/.test(ppKiosco),
                    '21. el kiosco carga la librería del lector desde /vendor y el servidor le permite usar la cámara (antes: librería en 404 y cámara prohibida)',
                    'Html5Qrcode = ' + (await pc.evaluate(() => typeof window.Html5Qrcode)) + ' · /vendor/html5-qrcode = ' + vendor['/vendor/html5-qrcode/2.3.8/html5-qrcode.min.js'] + ' · política: ' + (ppKiosco || 'sin cabecera'));
                // El lector es rapidísimo: lee el código, registra la entrada y recoge el vídeo en un abrir y cerrar de ojos, y
                // la pantalla de bienvenida dura 5 s. En vez de ir a mirar después (llegábamos tarde), un observador dentro de la
                // página anota cada hecho EN CUANTO ocurre: vídeo en marcha, bienvenida, aviso de error.
                // v12.44.859: con la cámara fingida el lector a veces no descifra nada en todo un intento (intermitente, 2 de
                // cada 5 pasadas en el ensayo: el vídeo arranca, no hay aviso ni error y el lector no llama al servidor; el guion
                // de la Fase 4 hace lo mismo dos veces y pasa siempre). Un intento SIN resultado no es un fallo de la aplicación:
                // se recarga la página y se repite hasta 3 veces antes de juzgar. Si el kiosco muestra algo (bienvenida, aviso,
                // error), eso sí es un resultado y no se repite.
                let hechos = { video: false, exito: '', error: '', aviso: '' };
                let intento = 0;
                for (intento = 1; intento <= 3; intento++) {
                    if (intento > 1) {
                        await pc.reload({ waitUntil: 'domcontentloaded' });
                        await pc.waitForFunction(() => typeof window.Html5Qrcode === 'function' && !/Cargando/.test((document.getElementById('event-name') || {}).textContent || ''), null, { timeout: 30000, polling: 250 }).catch(() => {});
                    }
                    await pc.evaluate(() => {
                        window.__qaKiosco = { video: false, exito: '', error: '', aviso: '' };
                        const mirar = () => {
                            const e = window.__qaKiosco;
                            const v = document.querySelector('#reader video'); if (v && v.videoWidth > 0) e.video = true;
                            const s = document.getElementById('success-screen'); const n = (document.getElementById('success-name') || {}).textContent || '';
                            if (s && s.style.display === 'block' && n) e.exito = n;
                            const em = document.getElementById('error-msg'); if (em && (em.textContent || '').trim()) e.error = em.textContent.trim().slice(0, 120);
                            const a = document.querySelector('#reader [data-aviso-kiosco]'); if (a) e.aviso = a.textContent.trim().slice(0, 120);
                        };
                        new MutationObserver(mirar).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
                        mirar();
                    });
                    await pc.click('#qr-btn');
                    await pc.waitForFunction(() => { const e = window.__qaKiosco; return !!(e.exito || e.error || e.aviso); }, null, { timeout: 20000, polling: 100 }).catch(() => {});
                    hechos = await pc.evaluate(() => window.__qaKiosco);
                    if (hechos.exito || hechos.error || hechos.aviso) break;
                }
                if (hechos.exito) await pc.screenshot({ path: path.join(SHOTS, 'f3-kiosco-camara-' + (esLocal ? 'local' : 'prod') + '.png') }).catch(() => {});
                check(hechos.video, '22. al pulsar el lector, la cámara arranca', hechos.video ? 'vídeo en marcha' : (hechos.aviso || 'el vídeo no llegó a arrancar'));
                const respuestas = redCam.filter(x => /^respuesta/.test(x)).join(' · ');
                check(hechos.exito.indexOf('QA F3 Portal') > -1 && /^respuesta 200/.test(respuestas), '23. lee la credencial por cámara y registra la entrada de verdad',
                    (hechos.exito ? '«' + hechos.exito + '»' : (hechos.error ? 'el kiosco mostró: ' + hechos.error : 'no llegó la pantalla de bienvenida')) + ' · servidor: ' + (respuestas || 'el lector no llamó al servidor') + (intento > 1 ? ' · intento ' + intento + ' de 3' : ''));
            } catch (e) { ko('23. lee la credencia por cámara y registra la entrada de verdad', String(e.message).slice(0, 160)); }
            finally { if (browserCam) { await browserCam.close().catch(() => {}); browserCam = null; } }
        } else { for (const n of ['21. el kiosco carga la librería del lector', '22. al pulsar el lector, la cámara arranca', '23. lee la credencia por cámara y registra la entrada']) ko(n + ' (sin enlace de kiosco o sin asistente)'); }

        // ── H. panel: generador de códigos propio (A27: el panel no cargaba ninguno y «Mostrar QR» pedía el código a un tercero)
        const genPanel = await page.evaluate(async () => {
            if (!(window.CheckQR && typeof window.CheckQR.toDataURL === 'function')) return { hay: false };
            const url = await window.QRCode.toDataURL('https://ejemplo.test/registro.html?event=qa', { width: 400, margin: 2, color: { dark: '#123456', light: '#ffffff' } });
            return { hay: true, qrcode: typeof window.qrcode.toDataURL, QRCode: typeof window.QRCode.toDataURL, png: /^data:image\/png;base64,/.test(url), caracteres: url.length };
        });
        const scriptsPanel = await page.evaluate(() => Array.from(document.scripts).map(s => s.src.replace(location.origin, '').split('?')[0]).filter(s => /qrcode-generator|check-qr/.test(s)));
        check(genPanel.hay && genPanel.png && genEnPanel && scriptsPanel.length === 2, '24. el panel tiene el generador de códigos propio (cargado desde /vendor al abrir; antes el código se pedía a un servicio de terceros)',
            JSON.stringify(scriptsPanel) + ' · qrcode.toDataURL = ' + genPanel.qrcode + ' · QRCode.toDataURL = ' + genPanel.QRCode + ' · PNG ' + (genPanel.png ? 'sí' : 'no') + ' (' + (genPanel.caracteres || 0) + ' caracteres)');

        // ── I. página pública: mapa y generador de códigos desde /vendor, sin CDN
        {
            const sl = await browser.newContext();
            try {
                const pl = await sl.newPage(); vigilar(pl, false);
                externosVistos.length = 0;
                await pl.goto(BASE + "/" + seed.eventId + "/landing", { waitUntil: "load" });   // la dirección real: /<id del evento>/landing
                await pl.waitForTimeout(1500);
                const libs = await pl.evaluate(() => ({ mapa: typeof (window.L && window.L.map), qr: typeof window.QRCode, etiq: Array.from(document.querySelectorAll('script[src], link[href]')).map(e => e.src || e.href).filter(u => /^https?:/.test(u)).map(u => { try { return new URL(u).host; } catch (e) { return u; } }) }));
                const extLanding = externosVistos.slice();
                const vistos = ['leaflet/1.9.4/leaflet.js', 'leaflet/1.9.4/leaflet.css', 'qrcodejs/1.0.0/qrcode.min.js'].map(k => k + '=' + vendor['/vendor/' + k]);
                check(libs.mapa === 'function' && libs.qr === 'function' && vistos.every(v => v.endsWith('=200')), '25. la página pública carga el mapa y su generador de códigos desde /vendor', 'L.map = ' + libs.mapa + ' · QRCode = ' + libs.qr + ' · ' + vistos.join(' · '));
                const fueraL = extLanding.filter(h => !/fonts\.googleapis\.com|fonts\.gstatic\.com|cloudflareinsights\.com|tile\.openstreetmap\.org/.test(h));
                check(fueraL.length === 0, '26. la página pública no pide librerías a ningún CDN (solo fuentes y, si hay ubicación, las casillas del mapa de OpenStreetMap)', fueraL.length ? fueraL.join(', ') : resumenExternos());
            } finally { await sl.close().catch(() => {}); }
        }

        // ── E. consola de toda la sesión
        // «Executing inline script violates» en producción lo provoca Cloudflare, que inyecta un script en línea
        // (su plataforma de detección, «cdn-cgi/challenge-platform») en cualquier página que sirve. Solo se deja
        // fuera si la página que el servidor entrega trae de verdad esa inyección; si no, cuenta como propio.
        const htmlServido = await (await fetch(BASE + '/', { headers: { Accept: 'text/html' } })).text();
        const cloudflareInyecta = /cdn-cgi\/challenge-platform|cloudflare-static|cdn-cgi\/scripts\/7d0b10n\/cloudflare-static\/email-decode/.test(htmlServido);
        const esDeCloudflare = x => cloudflareInyecta && /Executing inline script violates/.test(x);
        const propios = errors.filter(x => !EXTERNOS.test(x) && !esDeCloudflare(x));
        const csp = errors.filter(x => /Applying inline style violates|Executing inline script violates|Refused to/.test(x) && !esDeCloudflare(x));
        const estilos = errors.filter(x => /Applying inline style violates/.test(x)).length;
        check(propios.length === 0, '14. consola sin errores de la aplicación', propios.length ? propios.slice(0, 5).join(' | ') : '(' + errors.length + ' avisos en total, 0 propios' + (cloudflareInyecta ? '; ' + errors.filter(esDeCloudflare).length + ' son el script que inyecta Cloudflare' : '') + ')');
        check(csp.length === 0 && estilos === 0, '15. ningún aviso de la política de contenido de la aplicación (el de estilos en línea desapareció con la librería auto-alojada)', csp.length ? csp.slice(0, 3).join(' | ') : ('0' + (cloudflareInyecta ? ' · ' + errors.filter(esDeCloudflare).length + ' del script que inyecta Cloudflare (fuera de la aplicación)' : '')));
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
        if (browserCam) { await browserCam.close().catch(() => {}); browserCam = null; }
        if (tmpCam) { try { fs.rmSync(tmpCam, { recursive: true, force: true }); } catch (e) {} tmpCam = ''; }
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
