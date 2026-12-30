/* eslint-disable no-undef -- las funciones pasadas a page.evaluate() se ejecutan dentro del navegador (App, Swal, document…) */
// validate-browser-fase4.js — validación con navegador REAL (Chrome del equipo vía Playwright) de la Fase 4 de la
// auditoría 2026-12-28 (v12.44.859).
//   A  panel y pantalla de acceso: nada se pide a servidores de fuera (ni las fuentes de Google) y los iconos
//      y letras se ven con las fuentes propias
//   B  textos legales: se editan, se guardan y SIGUEN ahí tras recargar (los botones de guardar tenían el id roto)
//   C  «Ver código QR» en la configuración del evento: abre su ventana y el código dice la dirección del registro
//   D  un clic = una ejecución: la casilla de «permitir solicitar cuenta» manda UNA petición por clic; «Crear encuesta»
//      abre UNA sola cosa
//   E  nombres escritos por usuarios se pintan como TEXTO en las listas (asistencia, eventos)
//   F  exportaciones hechas desde el navegador: celdas-fórmula neutralizadas
//   G  KIOSCO con cámara: lee el código del BILLETE digital y el del PORTAL (antes: «Invitado no encontrado»)
//   H  NETWORKING por código en el portal: un asistente escanea el código de otro y quedan conectados
//   I  registro público con la MARCA del evento: color, logo, cabecera y pie se ven, y lo peligroso se retira
//   J  /<algo>/registro abre (antes 404) · K consola sin errores propios
// Uso: node scripts/qa/validate-browser-fase4.js <base> <archivo-seed>
//   seed: { adminEmail, adminPass, eventId } de un usuario y un evento de PRUEBA (con base propia).
// El guion da de alta asistentes en el evento del seed, cambia textos legales, nombre y marca del evento, y lo
// deja todo como estaba al terminar.
// Token del portal: se genera DENTRO del contenedor (local: docker exec check-app; producción: ssh contabo).
// Topes que respeta: 1 acceso por dirección. Con los demás guiones, deja un minuto entre uno y otro.
// Requiere: playwright, Google Chrome (channel: "chrome") y ffmpeg (vídeo de la cámara fingida).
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
const SUF = (esLocal ? 'local' : 'prod');
const results = [];
const ok = (n, e = '') => { results.push('PASS ' + n + (e ? ' — ' + e : '')); console.log('✅ ' + n + (e ? ' — ' + e : '')); };
const ko = (n, e = '') => { results.push('FAIL ' + n + (e ? ' — ' + e : '')); console.log('❌ ' + n + (e ? ' — ' + e : '')); };
const check = (cond, n, e) => (cond ? ok(n, e) : ko(n, e));
const errors = [];          // errores de consola y de página, de todas las pestañas
const externosVistos = [];  // peticiones a OTRO servidor (host distinto de la aplicación): lo que sale del equipo
const hostBase = (() => { try { return new URL(BASE).host; } catch (e) { return ''; } })();
// «__xss» en la dirección: son los nombres-trampa que planta la propia prueba (pasos 11–12 y 18–22). El paso 22
// le pone al evento un logo con comillas en la dirección; el formulario lo pide al servidor como texto, y ese
// archivo con nombre raro, claro, no existe (404). Es la prueba provocándolo, no un error de la aplicación.
const AJENOS = /favicon|ERR_BLOCKED_BY_CLIENT|net::ERR_|sourcemap|Applying inline style violates|cloudflareinsights|Executing inline script violates|cdn-cgi|beacon|__xss/i;

function vigilar(p) {
    p.on('console', m => { if (m.type() === 'error') { const l = m.location(); errors.push('[console] ' + m.text().slice(0, 110) + ' @ ' + String(l.url).replace(BASE, '') + ':' + l.line); } });
    p.on('pageerror', e => errors.push('[pageerror] ' + String(e.message).slice(0, 200)));
    p.on('request', r => { const u = r.url(); if (/^https?:/.test(u)) { let h = ''; try { h = new URL(u).host; } catch (e) {} if (h && h !== hostBase) externosVistos.push(h); } });
}
function externos() { const n = {}; externosVistos.forEach(h => { n[h] = (n[h] || 0) + 1; }); return Object.keys(n).sort().map(h => h + ' ×' + n[h]).join(', ') || 'ninguna'; }
async function login(ctx) {
    const p = await ctx.newPage(); vigilar(p);
    await p.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => !!window.App, null, { timeout: 40000 }); await p.waitForTimeout(2500);
    return p;
}
// Abre la CONFIGURACIÓN del evento del seed como lo haría el usuario: App.openEventConfig abre el evento
// (su pantalla de trabajo); a la configuración se llega pulsando «Configuración» en el menú. Con el salto
// directo de pestaña que hacía el guion, la pantalla seguía oculta y sus botones medían 0×0.
async function abrirConfiguracion(page) {
    await page.evaluate(id => App.openEventConfig(id), seed.eventId);
    await page.waitForTimeout(2500);
    await page.locator('aside, nav, #sidebar').first().getByText('Configuración', { exact: true }).first().click();
    await page.waitForFunction(() => {
        const v = document.getElementById('view-event-config');
        return !!(v && !v.classList.contains('hidden') && getComputedStyle(v).display !== 'none');
    }, null, { timeout: 20000 });
    await page.waitForTimeout(1500);
}
// Token del enlace del portal, generado dentro del contenedor con el secreto del servidor.
function tokenDePortal(guestId) {
    const guion = "console.log(require('./src/security/portal-token').portalTokenFor(process.env.G))";
    const ultima = t => { for (const l of String(t).split('\n').reverse()) if (l.trim()) return l.trim(); return ''; };
    if (esLocal) return ultima(execFileSync('docker', ['exec', '-i', '-e', 'G=' + guestId, 'check-app', 'node', '-'], { input: guion, encoding: 'utf8' }));
    return ultima(execFileSync('ssh', ['-o', 'BatchMode=yes', 'contabo', 'sudo -n docker exec -i -e G=' + guestId + ' check-app node -'], { input: guion, encoding: 'utf8' }));
}
// Vídeo de cámara fingida con un código QR (220 px, centrado en un encuadre blanco de 480): devuelve el directorio temporal.
async function videoConCodigo(textoQr, page, tmp) {
    const png = await page.evaluate(t => window.qrcode.toDataURL(t, { width: 400, margin: 2, color: { dark: '#000000', light: '#ffffff' } }), textoQr);
    fs.writeFileSync(path.join(tmp, 'qr.png'), Buffer.from(String(png).split(',')[1], 'base64'));
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-framerate', '10', '-t', '10', '-i', path.join(tmp, 'qr.png'),
        '-vf', 'scale=220:220,pad=480:480:(ow-iw)/2:(oh-ih)/2:white,format=yuv420p', '-pix_fmt', 'yuv420p', path.join(tmp, 'camara.y4m')]);
}
// Navegador con cámara fingida; el llamador lo cierra.
async function navegadorConCamara(tmp) {
    return chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-video-capture=' + path.join(tmp, 'camara.y4m')] });
}

(async () => {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    let page = null;
    const creados = [];            // asistentes dados de alta (se borran al final)
    let tokSesion = '', evt = null, enlaceKiosco = '';
    let legales0 = null, nombre0 = '', marca0 = null, registro0 = null, signup0 = null;
    let tmpCam = '';
    try {
        // ── 0. versión servida
        const v = await (await fetch(BASE + '/api/app-version')).json();
        check(String(v.version).replace(/^v/, '') === EXPECT, '0. versión servida', v.version + ' (esperada ' + EXPECT + ')');

        // ── A. pantalla de acceso: nada de fuera, fuentes propias
        page = await login(ctx);
        const fuera = externosVistos.filter(h => !/cloudflareinsights\.com/.test(h));
        check(fuera.length === 0, '1. la pantalla de acceso no pide nada a servidores de fuera (antes: las fuentes de Google)', fuera.length ? fuera.join(', ') : externos());
        // En la pantalla de acceso todavía no hay iconos: el navegador no carga una fuente hasta que algo la
        // usa, así que preguntar aquí por la de iconos daba «no cargada» sin que nada estuviera mal. Aquí se
        // comprueban las dos hojas y la letra; los iconos se miden en el panel, en el paso 3b.
        const fuentes = await page.evaluate(async () => { try { await document.fonts.ready; } catch (e) {} return { inter: document.fonts.check('14px Inter'), hojas: Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map(l => l.getAttribute('href')).filter(h => /fonts/.test(h || '')) }; });
        check(fuentes.inter && fuentes.hojas.length === 2, '2. la letra se ve con la fuente propia (Inter en /css/fonts*.css) y cargan las dos hojas de fuentes', JSON.stringify(fuentes));
        // acceso con el usuario de prueba
        await page.fill('#login-email', seed.adminEmail);
        await page.fill('#login-password', seed.adminPass);
        const rl = page.waitForResponse(r => r.url().includes('/api/login'), { timeout: 30000 });
        await page.click('#login-btn');
        const respLogin = await rl;
        if (respLogin.status() !== 200) throw new Error('acceso HTTP ' + respLogin.status());
        tokSesion = ((await respLogin.json().catch(() => ({}))) || {}).token || await page.evaluate(() => App.state.token || '');
        await page.waitForFunction(() => window.App && App.state && App.state.user, null, { timeout: 25000 });
        await page.waitForTimeout(2500);
        const api = (metodo, ruta, cuerpo) => page.evaluate(async ([m, r, b, t]) => { const x = await fetch(r, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: b === undefined ? undefined : JSON.stringify(b) }); let d = null; try { d = await x.json(); } catch (e) {} return { status: x.status, data: d }; }, [metodo, ruta, cuerpo, tokSesion]);
        evt = (await api('GET', '/api/events/' + seed.eventId)).data || {};
        nombre0 = evt.name; marca0 = (await api('GET', '/api/events/' + seed.eventId + '/branding')).data || {};
        legales0 = (await api('GET', '/api/settings/legal')).data || null;
        check(!!evt.id && !!tokSesion, '3. sesión abierta con el usuario de prueba y evento del seed cargado', 'evento «' + String(nombre0).slice(0, 40) + '»');
        // ── 3b. iconos del panel con la fuente propia. Con la fuente, cada icono ocupa UN cuadro del tamaño de su
        // letra; sin ella —o si el nombre del icono no viene en el subconjunto— se ve la palabra entera.
        const iconos = await page.evaluate(async () => {
            try { await document.fonts.ready; } catch (e) {}
            await new Promise(r => setTimeout(r, 800));
            const visibles = Array.from(document.querySelectorAll('.material-symbols-outlined')).filter(e => e.offsetParent !== null && e.textContent.trim());
            const medidas = visibles.map(e => ({ ancho: e.getBoundingClientRect().width, letra: parseFloat(getComputedStyle(e).fontSize) || 24, nombre: e.textContent.trim() }));
            const descargadas = Array.from(new Set(performance.getEntriesByType('resource').map(e => e.name).filter(n => /\/vendor\/fonts\/material-symbols\//.test(n)).map(n => n.replace(/^https?:\/\/[^/]+/, '').split('?')[0])));
            return { total: medidas.length, descargadas, malos: medidas.filter(m => m.ancho === 0 || m.ancho > m.letra * 1.6).map(m => m.nombre + '→' + Math.round(m.ancho) + 'px').slice(0, 8) };
        });
        // document.fonts.check no sirve para esta familia: está declarada dos veces (subconjunto de las páginas y
        // del panel) y la declaración pisada no se carga nunca, así que esa función contesta «no» aunque los iconos
        // se vean. Lo que dice la verdad es la medida (un cuadro por icono) y que el archivo se pidió al servidor.
        check(iconos.total > 0 && iconos.malos.length === 0 && iconos.descargadas.length > 0, '3b. los iconos del panel se ven con la fuente propia (cada uno ocupa un cuadro; ninguno sale como palabra)', iconos.total + ' iconos visibles · fuente pedida: ' + iconos.descargadas.join(', ') + (iconos.malos.length ? ' · malos: ' + iconos.malos.join(', ') : ''));
        // estado previo del interruptor de registro (para dejarlo como estaba)
        signup0 = (await api('GET', '/api/settings')).data;

        // ── B. textos legales: guardar y sobrevivir a la recarga
        await page.evaluate(() => App.navigate('system'));
        await page.waitForTimeout(2000);
        await page.evaluate(() => App.switchSystemTab('legal'));
        await page.waitForTimeout(2500); // Quill se monta al cargar los textos
        const tieneQuill = await page.evaluate(() => !!document.querySelector('#editor-policy .ql-editor'));
        if (!tieneQuill) ko('4. el editor de textos legales se monta');
        else {
            const MARCA = '<h2>QA Fase 4</h2><p>Texto de prueba ' + Date.now() + ' — se restaura al terminar.</p>';
            await page.evaluate(m => { App.quillPolicy.clipboard.dangerouslyPasteHTML(m); }, MARCA);
            page.on('dialog', d => d.accept().catch(() => {}));
            await page.click('#btn-save-policy');
            await page.waitForTimeout(2500); // guarda y recarga la vista
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(() => !!window.App && App.state && App.state.user, null, { timeout: 40000 });
            await page.waitForTimeout(2000);
            await page.evaluate(() => App.switchSystemTab('legal'));
            await page.waitForTimeout(2500);
            const trasRecarga = await page.evaluate(() => (document.querySelector('#editor-policy .ql-editor') || {}).innerHTML || '');
            check(trasRecarga.indexOf('QA Fase 4') > -1, '4. un texto legal editado y guardado SIGUE ahí tras recargar la página (antes los botones no guardaban)', trasRecarga.slice(0, 70));
            await page.screenshot({ path: path.join(SHOTS, 'f4-legales-' + SUF + '.png') }).catch(() => {});
        }

        // ── D (primero la mitad de un clic). interruptor «permitir solicitar cuenta»
        // Se llega como en el guion de la Fase 2: la casilla sólo aparece (ADMIN) cuando la pantalla de
        // Usuarios ha terminado de pintarse; con un cambio de pestaña directo y una espera fija, aún estaba oculta.
        await page.evaluate(() => { App.showView('system'); });
        await page.waitForTimeout(2500);
        await page.evaluate(() => App.switchSystemTab('users'));
        await page.waitForFunction(() => {
            const w = document.getElementById('sys-signup-toggle-wrap');
            const c = document.getElementById('sys-content-users');
            return !!(c && !c.classList.contains('hidden') && w && !w.classList.contains('hidden'));
        }, null, { timeout: 20000 });
        await page.waitForTimeout(1000);
        {
            const peticiones = [];
            const contar = r => { if (/\/api\/settings/.test(r.url()) && r.method() === 'PUT') peticiones.push(r.method() + ' ' + r.url().replace(BASE, '')); };
            page.on('request', contar);
            const antes = await page.evaluate(() => { const c = document.getElementById('sys-signup-enabled'); return c ? c.checked : null; });
            await page.click('#sys-signup-enabled', { timeout: 10000 });
            await page.waitForTimeout(2500);
            const despues = await page.evaluate(() => document.getElementById('sys-signup-enabled').checked);
            check(antes !== null && peticiones.length === 1 && despues !== antes, '5. la casilla «Permitir solicitar cuenta»: un clic = UNA petición y el valor cambia', 'peticiones ' + peticiones.length + ' (' + peticiones.join(', ') + ') · ' + antes + ' → ' + despues);
            await page.click('#sys-signup-enabled'); // vuelve a su valor
            await page.waitForTimeout(2000);
            page.off('request', contar);
        }
        // «Crear encuesta» abre una sola cosa (en la configuración del evento, abierta como la abre el usuario)
        await abrirConfiguracion(page);
        await page.evaluate(() => App.switchConfigTab('surveys'));
        await page.waitForTimeout(1200);
        await page.evaluate(() => { const b = document.getElementById('survey-builder'); if (b) b.classList.add('hidden'); const m = document.getElementById('modal-survey-editor'); if (m) m.classList.add('hidden'); });
        await page.click('#btn-create-survey');
        await page.waitForTimeout(1500);
        const trasClic = await page.evaluate(() => ({ builder: (() => { const b = document.getElementById('survey-builder'); return !!b && !b.classList.contains('hidden'); })(), modalPregunta: (() => { const m = document.getElementById('modal-survey-editor'); return !!m && !m.classList.contains('hidden'); })() }));
        check(trasClic.builder && !trasClic.modalPregunta, '6. «Nueva encuesta» abre UNA sola cosa (el constructor; antes también el diálogo de una pregunta)', JSON.stringify(trasClic));
        await page.evaluate(() => { const m = document.getElementById('modal-survey-editor'); if (m) m.classList.add('hidden'); });

        // ── C. «Ver código QR»
        await page.evaluate(() => App.switchConfigTab('settings'));
        await page.waitForFunction(() => { const i = document.getElementById('evs-registration-link'); return i && i.value; }, null, { timeout: 20000 }).catch(() => {});
        await page.waitForTimeout(1000);
        {
            const btnQr = await page.$('#btn-config-show-qr');
            if (!btnQr) ko('7. el botón «Ver código QR» está en la configuración del evento');
            else {
                await btnQr.click({ timeout: 15000 });
                await page.waitForTimeout(2000);
                const estado = await page.evaluate(() => { const m = document.getElementById('modal-qr'); const i = document.getElementById('qr-display'); return { abierto: !!m && !m.classList.contains('hidden'), png: !!i && /^data:image\/png;base64,/.test(i.src || ''), url: ((document.getElementById('qr-url-text') || {}).textContent || '').trim() }; });
                await page.screenshot({ path: path.join(SHOTS, 'f4-codigo-qr-' + SUF + '.png') }).catch(() => {});
                check(estado.abierto && estado.png && estado.url.indexOf('/registro.html?event=' + seed.eventId) > -1, '7. «Ver código QR» abre su ventana con el código y la dirección del registro del evento', estado.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 70));
                // el código SE LEE y dice esa dirección (lector auto-alojado, como en el billete)
                const leido = await page.evaluate(async (u) => {
                    try {
                        await new Promise((res, rej) => { const s = document.createElement('script'); s.src = u; s.onload = res; s.onerror = () => rej(new Error('el lector no cargó')); document.head.appendChild(s); });
                        const hueco = document.createElement('div'); hueco.id = 'qa-lector'; hueco.style.display = 'none'; document.body.appendChild(hueco);
                        const img = document.getElementById('qr-display');
                        // la imagen va incrustada (data:): se decodifica sin pedir nada por red. La política de
                        // contenido del servidor prohíbe fetch() sobre data: (y con razón), así que el fetch
                        // que hacía el guion fallaba y encima ensuciaba la consola que el paso 25 revisa.
                        const bin = atob(String(img.src).split(',')[1] || ''); const bytes = new Uint8Array(bin.length);
                        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                        const blob = new Blob([bytes], { type: 'image/png' });
                        return { ok: true, texto: String(await new window.Html5Qrcode('qa-lector').scanFile(new File([blob], 'codigo.png', { type: 'image/png' }), true)) };
                    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
                }, BASE + '/vendor/html5-qrcode/2.3.8/html5-qrcode.min.js');
                check(leido.ok && leido.texto.indexOf('/registro.html?event=' + seed.eventId) > -1, '8. ese código SE LEE y dice la dirección del registro del evento', leido.ok ? leido.texto.replace(/^https?:\/\/[^/]+/, '').slice(0, 70) : leido.error);
                await page.keyboard.press('Escape');
                await page.waitForTimeout(600);
                check(await page.evaluate(() => { const m = document.getElementById('modal-qr'); return !!m && m.classList.contains('hidden'); }), '9. la ventana del código se cierra con Escape');
            }
        }

        // ── material: asistentes de prueba
        const alta = async (nombre) => { const r = await api('POST', '/api/events/' + seed.eventId + '/attendance', { name: nombre, organization: 'QA F4' }); if (r.data && r.data.id) creados.push(r.data.id); return r.data || {}; };
        const gMalo = await alta('<img src=x onerror="window.__xss=1">');
        const gFormula = await alta('=HYPERLINK("http://mal")');
        const gBillete = await alta('QA F4 Billete');
        const gPortal = await alta('QA F4 Portal');
        const gNetA = await alta('QA F4 Net A');
        const gNetB = await alta('QA F4 Net B');
        check(creados.length === 6, '10. seis asistentes de prueba dados de alta (uno con etiquetas en el nombre, otro con nombre-fórmula)', creados.length + ' dados de alta');

        // ── E. nombres como texto
        await page.evaluate(async id => { await App.loadAttendance(id); }, seed.eventId);
        await page.waitForTimeout(2500);
        const asis = await page.evaluate(() => { const t = document.getElementById('attendance-tbody'); return { xss: window.__xss, imgMala: !!t && !!t.querySelector('img[src="x"]'), texto: t ? t.textContent : '' }; });
        check(asis.xss === undefined && !asis.imgMala && asis.texto.indexOf('<img src=x onerror="window.__xss=1">') > -1, '11. en Asistencia, un nombre con etiquetas se pinta como TEXTO (no se crea la imagen ni se ejecuta nada)', asis.xss !== undefined ? 'SE EJECUTÓ window.__xss' : (asis.imgMala ? 'hay una <img src=x> en la tabla' : (asis.texto.indexOf('<img') > -1 ? 'nombre visible como texto' : 'el nombre no aparece en la tabla')));
        await page.screenshot({ path: path.join(SHOTS, 'f4-asistencia-' + SUF + '.png') }).catch(() => {});
        // la lista de eventos, con el evento renombrado como ataque (se restaura). Se comprueba que el cambio
        // de nombre se aceptó y se espera a que la lista tenga filas: con esperas fijas fallaba sin decir por qué.
        const ren12 = await api('PUT', '/api/events/' + seed.eventId, { name: '<img src=x onerror="window.__xss=2"> QA F4' });
        await page.evaluate(() => App.navigate('my-events'));
        await page.waitForTimeout(3000);
        await page.evaluate(() => App.loadEvents(true));
        await page.waitForFunction(() => (App.state.events || []).length > 0 && document.querySelectorAll('#events-tbody tr').length > 0, null, { timeout: 20000, polling: 250 }).catch(() => {});
        await page.waitForTimeout(1000);
        const lista = await page.evaluate(() => { const t = document.getElementById('events-tbody'); return { xss: window.__xss, imgMala: !!t && !!t.querySelector('img[src="x"]'), texto: t ? t.textContent : '', n: (App.state.events || []).length, conToken: !!App.state.token }; });
        check(ren12.status === 200 && lista.xss === undefined && !lista.imgMala && lista.texto.indexOf('<img src=x onerror="window.__xss=2">') > -1, '12. en la lista de eventos, un nombre con etiquetas se pinta como TEXTO', 'nombre cambiado HTTP ' + ren12.status + ' · ' + lista.n + ' eventos' + (lista.imgMala ? ' · hay una <img src=x> en la tabla' : (lista.texto.indexOf('<img') > -1 ? ' · nombre visible como texto' : ' · el evento no aparece en la lista')));

        // ── F. exportaciones desde el navegador
        {
            const ren13 = await api('PUT', '/api/events/' + seed.eventId, { name: '=HYPERLINK("http://mal") QA F4' });
            await page.evaluate(() => App.loadEvents(true));
            await page.waitForFunction(() => (App.state.events || []).length > 0, null, { timeout: 20000, polling: 250 }).catch(() => {});
            await page.waitForTimeout(1500);
            let csvEventos = '';
            try { const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.click('#btn-export-events')]); const p = path.join(os.tmpdir(), 'f4-eventos-' + Date.now() + '.csv'); await dl.saveAs(p); csvEventos = fs.readFileSync(p, 'utf8'); fs.unlinkSync(p); } catch (e) { csvEventos = 'ERROR ' + e.message; }
            const bienEventos = ren13.status === 200 && /'=HYPERLINK/.test(csvEventos) && !csvEventos.startsWith('ERROR');
            check(bienEventos, '13. «Exportar» en la lista de eventos: la celda-fórmula sale con apóstrofo delante', bienEventos ? JSON.stringify((csvEventos.match(/'=HYPERLINK[^,]*/) || [''])[0]).slice(0, 46) : ('nombre cambiado HTTP ' + ren13.status + ' · ' + csvEventos.slice(0, 80).replace(/\n/g, ' ⏎ ')));
            await page.evaluate(async ([t, id]) => { App.state.token = t; if (!App.state.event || !App.state.event.id) { App.state.event = { id: id }; } }, [tokSesion, seed.eventId]);
            let csvAsis = '';
            try { const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.evaluate(() => App.exportAttendanceCSV(App.state.attendance || []))]); const p = path.join(os.tmpdir(), 'f4-asistencia-' + Date.now() + '.csv'); await dl.saveAs(p); csvAsis = fs.readFileSync(p, 'utf8'); fs.unlinkSync(p); } catch (e) { csvAsis = 'ERROR ' + e.message; }
            const bienAsis = /'=HYPERLINK/.test(csvAsis) && !csvAsis.startsWith('ERROR');
            check(bienAsis, '14. la exportación de asistencia desde el panel: la celda-fórmula sale con apóstrofo delante', bienAsis ? 'encontrada «\'=HYPERLINK»' : csvAsis.slice(0, 80));
            // y en Excel de verdad: la librería se carga bajo demanda desde /vendor y el archivo abre como XLSX
            const hojasVistas = [];
            page.on('response', r => { if (/\/vendor\/exceljs\//.test(r.url())) hojasVistas.push(r.status()); });
            let xlsxOk = false, xlsxDetalle = '';
            try {
                const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.evaluate(() => App.exportAttendanceExcel(App.state.attendance || []))]);
                const p = path.join(os.tmpdir(), 'f4-asistencia-' + Date.now() + '.xlsx'); await dl.saveAs(p);
                const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(p);
                const ws = wb.getWorksheet('Asistentes');
                const nombres = []; if (ws) ws.eachRow((row, i) => { if (i > 1) nombres.push(String(row.getCell(1).value || '')); });
                xlsxOk = !!ws && /asistentes_evento_.*\.xlsx$/.test(dl.suggestedFilename()) && nombres.some(n => n.indexOf("'=HYPERLINK") === 0);
                xlsxDetalle = dl.suggestedFilename() + ' · ' + (ws ? ws.rowCount : 0) + ' filas · librería: HTTP ' + (hojasVistas.join(',') || 'no se pidió');
                fs.unlinkSync(p);
            } catch (e) { xlsxDetalle = 'ERROR ' + e.message; }
            check(xlsxOk, '14b. la exportación en EXCEL de la asistencia se descarga y abre como XLSX de verdad (antes nunca funcionaba: faltaba la librería)', xlsxDetalle);
        }

        // ── G. KIOSCO con cámara: billete digital y código del portal
        enlaceKiosco = BASE + '/html/pages/kiosk.html?eid=' + seed.eventId + '&kt=' + (evt.kiosk_token || '');
        if (evt.kiosk_token && gBillete.qrToken && gPortal.qrToken) {
            const leerEnKiosco = async (textoQr) => {
                tmpCam = fs.mkdtempSync(path.join(os.tmpdir(), 'check-f4-cam-'));
                await videoConCodigo(textoQr, page, tmpCam);
                const bc = await navegadorConCamara(tmpCam);
                try {
                    const sc = await bc.newContext(); const pc = await sc.newPage(); vigilar(pc);
                    const red = [];
                    pc.on('request', r => { if (/\/api\/kiosk\/checkin/.test(r.url())) { let b = ''; try { b = String(r.postData() || '').replace(/"(guest_token|qr_token)":"[^"]*"/g, '"$1":"***"').slice(0, 70); } catch (e) {} red.push('petición ' + b); } });
                    pc.on('response', async r => { if (/\/api\/kiosk\/checkin/.test(r.url())) { let t = ''; try { t = (await r.text()).slice(0, 90); } catch (e) {} red.push('respuesta ' + r.status() + ' ' + t); } });
                    await pc.goto(enlaceKiosco, { waitUntil: 'domcontentloaded' });
                    await pc.waitForFunction(() => typeof window.Html5Qrcode === 'function' && !/Cargando/.test((document.getElementById('event-name') || {}).textContent || ''), null, { timeout: 30000, polling: 250 }).catch(() => {});
                    await pc.evaluate(() => {
                        window.__qaKiosco = { exito: '', error: '', aviso: '' };
                        const mirar = () => {
                            const e = window.__qaKiosco;
                            const s = document.getElementById('success-screen'); const n = (document.getElementById('success-name') || {}).textContent || '';
                            if (s && s.style.display === 'block' && n) e.exito = n;
                            const em = document.getElementById('error-msg'); if (em && (em.textContent || '').trim()) e.error = em.textContent.trim().slice(0, 120);
                            const a = document.querySelector('#reader [data-aviso-kiosco]'); if (a) e.aviso = a.textContent.trim().slice(0, 120);
                        };
                        new MutationObserver(mirar).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
                        mirar();
                    });
                    await pc.click('#qr-btn');
                    await pc.waitForFunction(() => { const e = window.__qaKiosco; return !!(e.exito || e.error || e.aviso); }, null, { timeout: 30000, polling: 100 }).catch(() => {});
                    return Object.assign(await pc.evaluate(() => window.__qaKiosco), { red: red });
                } finally { await bc.close().catch(() => {}); fs.rmSync(tmpCam, { recursive: true, force: true }); tmpCam = ''; }
            };
            const r1 = await leerEnKiosco(JSON.stringify({ g: gBillete.id, e: seed.eventId }));   // el texto exacto que codifica el billete digital
            check(r1.exito.indexOf('QA F4 Billete') > -1 && /^respuesta 200/m.test(r1.red.join('\n')), '15. el kiosco lee por cámara el código del BILLETE digital y registra la entrada (antes: «Invitado no encontrado»)', (r1.exito ? '«' + r1.exito + '»' : (r1.error || r1.aviso || 'sin pantalla de bienvenida')) + ' · ' + r1.red.join(' · ').slice(0, 90));
            const r2 = await leerEnKiosco(gPortal.qrToken);                                         // el código del portal es hoy el de la credencial
            check(r2.exito.indexOf('QA F4 Portal') > -1 && /^respuesta 200/m.test(r2.red.join('\n')), '16. el kiosco lee por cámara el código que muestra el PORTAL del asistente y registra la entrada', (r2.exito ? '«' + r2.exito + '»' : (r2.error || r2.aviso || 'sin pantalla de bienvenida')) + ' · ' + r2.red.join(' · ').slice(0, 90));
        } else for (const n of ['15. el kiosco lee por cámara el código del BILLETE digital y registra la entrada (antes: «Invitado no encontrado»)', '16. el kiosco lee por cámara el código que muestra el PORTAL del asistente y registra la entrada']) ko(n + ' (sin clave de kiosco o sin asistentes)');

        // ── H. NETWORKING por código en el portal
        if (gNetA.id && gNetB.id) {
            try {
                const tpA = tokenDePortal(gNetA.id);
                tmpCam = fs.mkdtempSync(path.join(os.tmpdir(), 'check-f4-cam-'));
                await videoConCodigo(gNetB.qrToken, page, tmpCam);        // el código que B enseña a A
                const bc = await navegadorConCamara(tmpCam);
                try {
                    // El portal se usa en el teléfono: con el ancho de un escritorio el vídeo del lector se estira a más de
                    // 1200 px y su ventana de lectura (250 px) no cubre el código de la cámara fingida.
                    const sc = await bc.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const pa = await sc.newPage(); vigilar(pa);
                    const red = []; const dialogos = [];
                    pa.on('dialog', async d => { dialogos.push(d.message().slice(0, 90)); await d.accept().catch(() => {}); });
                    pa.on('response', async r => { if (/\/api\/networking\/connect/.test(r.url())) { let t = ''; try { t = (await r.text()).slice(0, 80); } catch (e) {} red.push('respuesta ' + r.status() + ' ' + t); } });
                    await pa.goto(BASE + '/check/portal?g=' + gNetA.id + '&t=' + encodeURIComponent(tpA), { waitUntil: 'domcontentloaded' });
                    await pa.waitForFunction(() => typeof window.Html5Qrcode === 'function' && typeof switchTab === 'function', null, { timeout: 30000, polling: 250 });
                    await pa.evaluate(() => switchTab('networking'));
                    await pa.waitForTimeout(800);
                    await pa.click('#net-qr-btn');
                    // El portal avisa con un cuadro de diálogo DESPUÉS de responder el servidor. La espera anterior
                    // se cumplía al instante con un texto que ya estaba en pantalla, y a los 1,5 s aún no había
                    // decodificado la cámara fingida: se espera la respuesta del servidor, o el aviso, o 30 s.
                    const t0net = Date.now();
                    while (Date.now() - t0net < 30000 && red.length === 0 && dialogos.length === 0) { await pa.waitForTimeout(250); }
                    await pa.waitForTimeout(1200);
                    const texto = await pa.evaluate(() => Array.from(document.querySelectorAll('.swal2-title, .swal2-html-container, #net-status, #networking-section')).map(e => e.textContent).join(' ').replace(/\s+/g, ' ').slice(0, 400));
                    const conectado = dialogos.some(m => /Conexión realizada con QA F4 Net B/.test(m)) || /Conexión realizada con QA F4 Net B/.test(texto);
                    check(conectado && /^respuesta 200/m.test(red.join('\n')), '17. en el portal, un asistente escanea con la cámara el código de otro y quedan conectados (antes nunca funcionaba)', (dialogos[0] ? '«' + dialogos[0] + '»' : texto.slice(0, 90)) + ' · ' + (red.join(' · ') || 'sin llamada al servidor'));
                    await pa.screenshot({ path: path.join(SHOTS, 'f4-networking-' + SUF + '.png') }).catch(() => {});
                } finally { await bc.close().catch(() => {}); fs.rmSync(tmpCam, { recursive: true, force: true }); tmpCam = ''; }
            } catch (e) { ko('17. en el portal, un asistente escanea con la cámara el código de otro y quedan conectados (antes nunca funcionaba)', String(e.message).slice(0, 160)); }
        } else ko('17. networking por código (sin asistentes de prueba)');

        // ── I. registro público con la marca del evento (y textos del organizador)
        {
            const bm = await api('PUT', '/api/events/' + seed.eventId + '/branding', { brand_primary_color: '#E11D48', brand_logo_url: '/icon-192.png', custom_css: 'body { --qa-f4: 1; } .registro-card { border-radius: 31px; }', brand_header_html: '<h3>Hola desde la marca QA</h3><img src=x onerror="window.__xss=3"><script>window.__xss=4</script><p style="color: rgb(1, 2, 3); position: fixed; top: 0">Texto de cabecera</p>', brand_footer_html: '<p>Pie de marca QA</p>' });
            // política del registro (la escribe el organizador): con un ataque dentro
            registro0 = { reg_policy: evt.reg_policy, reg_logo_url: evt.reg_logo_url };
            const rp = await api('PUT', '/api/events/' + seed.eventId, { reg_policy: '<p>Acepto las condiciones QA</p><img src=x onerror="window.__xss=5">', reg_logo_url: '/icon-192.png" onerror="window.__xss=6' });
            const sl = await browser.newContext();
            try {
                const pl = await sl.newPage(); vigilar(pl);
                externosVistos.length = 0;
                await pl.goto(BASE + '/registro.html?event=' + seed.eventId, { waitUntil: 'load' });
                await pl.waitForFunction(() => !/Cargando/i.test((document.getElementById('loading') || {}).textContent || '') || (document.getElementById('main-content') || {}).classList.contains('hidden') === false, null, { timeout: 30000, polling: 250 }).catch(() => {});
                await pl.waitForTimeout(2500);
                const r = await pl.evaluate(() => {
                    const cs = getComputedStyle(document.documentElement);
                    const cab = document.getElementById('brand-header'), pie = document.getElementById('brand-footer');
                    const pol = document.getElementById('policy-text'), logo = document.getElementById('event-logo');
                    return {
                        color: cs.getPropertyValue('--brand-primary').trim(),
                        cabecera: cab ? cab.textContent.replace(/\s+/g, ' ').trim() : '(sin contenedor)',
                        scriptEnCabecera: !!cab && !!cab.querySelector('script'), imgXEnCabecera: !!cab && !!cab.querySelector('img[src="x"]'),
                        estiloCabecera: cab ? Array.from(cab.querySelectorAll('p')).map(p => p.style.position + '|' + p.style.color).join(';') : '',
                        pie: pie ? pie.textContent.trim() : '(sin contenedor)',
                        hoja: !!document.querySelector('link[href*="/api/brand/"][rel="stylesheet"]'),
                        radio: (() => { const c = document.querySelector('.registro-card'); return c ? getComputedStyle(c).borderRadius : ''; })(),
                        politica: pol ? pol.textContent.replace(/\s+/g, ' ').trim() : '(sin política)',
                        scriptEnPolitica: !!pol && !!pol.querySelector('script'), imgXEnPolitica: !!pol && !!pol.querySelector('img[src="x"]'),
                        logoSrc: logo ? (logo.querySelector('img') || {}).src || '' : '',
                        xss: window.__xss
                    };
                });
                const extRegistro = externosVistos.filter(h => !/cloudflareinsights\.com/.test(h));
                check(r.xss === undefined, '18. con una cabecera, una política y un logo maliciosos, en el registro público NO se ejecuta nada', r.xss !== undefined ? 'SE EJECUTÓ window.__xss=' + r.xss : 'nada se ejecutó');
                check(/e11d48/i.test(r.color) && r.cabecera.indexOf('Hola desde la marca QA') > -1 && r.pie.indexOf('Pie de marca QA') === 0 && r.hoja && r.radio === '31px', '19. la marca del evento se ve en su registro público: color, cabecera, pie y hoja de estilos propias (antes ninguna página las pintaba)', JSON.stringify({ color: r.color, hoja: r.hoja, radio: r.radio, cabecera: r.cabecera.slice(0, 60) }));
                check(!r.scriptEnCabecera && !r.imgXEnCabecera && r.estiloCabecera === '|rgb(1, 2, 3)', '20. de la cabecera se retiran los scripts, las imágenes con trampa y el estilo que fija elementos en pantalla (se queda el color)', 'script ' + r.scriptEnCabecera + ' · img ' + r.imgXEnCabecera + ' · estilo ' + (r.estiloCabecera || 'nada'));
                check(r.politica.indexOf('Acepto las condiciones QA') > -1 && !r.scriptEnPolitica && !r.imgXEnPolitica, '21. la política del registro se pinta saneada (texto sí, trampas no)', r.politica.slice(0, 60));
                check(/\/icon-192\.png$/.test(r.logoSrc), '22. el logo del formulario se carga del propio servidor aunque su dirección viniera con comillas de trampa', r.logoSrc.replace(/^https?:\/\/[^/]+/, '').slice(0, 60));
                check(extRegistro.length === 0, '23. el registro público no pide nada a servidores de fuera', extRegistro.length ? extRegistro.join(', ') : externos());
                await pl.screenshot({ path: path.join(SHOTS, 'f4-registro-marca-' + SUF + '.png') }).catch(() => {});
                // J. el registro por alias abre
                const resp = await fetch(BASE + '/mi-evento/registro', { headers: { Accept: 'text/html' } });
                const cuerpo = await resp.text();
                check(resp.status === 200 && /<title>Registro/i.test(cuerpo), '24. la dirección /<algo>/registro abre el formulario (antes daba 404)', 'HTTP ' + resp.status);
            } finally { await sl.close().catch(() => {}); }
        }

        // ── K. consola de toda la sesión
        const htmlServido = await (await fetch(BASE + '/', { headers: { Accept: 'text/html' } })).text();
        const cloudflareInyecta = /cdn-cgi\/challenge-platform|cloudflare-static|cdn-cgi\/scripts\/7d0b10n\/cloudflare-static\/email-decode/.test(htmlServido);
        const esDeCloudflare = x => cloudflareInyecta && /Executing inline script violates/.test(x);
        const propios = errors.filter(x => !AJENOS.test(x) && !esDeCloudflare(x));
        const csp = errors.filter(x => /Applying inline style violates|Executing inline script violates|Refused to/.test(x) && !esDeCloudflare(x));
        check(propios.length === 0, '25. consola sin errores de la aplicación', propios.length ? propios.slice(0, 5).join(' | ') : '(' + errors.length + ' avisos en total, 0 propios' + (cloudflareInyecta ? '; ' + errors.filter(esDeCloudflare).length + ' son el script que inyecta Cloudflare' : '') + ')');
        check(csp.length === 0, '26. ningún aviso de la política de contenido de la aplicación', csp.length ? csp.slice(0, 3).join(' | ') : '0');
    } catch (e) {
        ko('interrumpido', String(e.message).slice(0, 200));
    } finally {
        // Limpieza: todo vuelve a como estaba (con la sesión abierta, por la API)
        if (page && tokSesion) {
            try {
                const api = (metodo, ruta, cuerpo) => page.evaluate(async ([m, r, b, t]) => { const x = await fetch(r, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: b === undefined ? undefined : JSON.stringify(b) }); return x.status; }, [metodo, ruta, cuerpo, tokSesion]);
                for (const id of creados) await api('DELETE', '/api/events/' + seed.eventId + '/attendance/' + id);
                if (nombre0) await api('PUT', '/api/events/' + seed.eventId, { name: nombre0 });
                if (marca0) await api('PUT', '/api/events/' + seed.eventId + '/branding', { brand_primary_color: marca0.brand_primary_color || '', brand_logo_url: marca0.brand_logo_url || '', custom_css: marca0.custom_css || '', brand_header_html: marca0.brand_header_html || '', brand_footer_html: marca0.brand_footer_html || '' });
                if (registro0) await api('PUT', '/api/events/' + seed.eventId, { reg_policy: registro0.reg_policy || '', reg_logo_url: registro0.reg_logo_url || '' });
                if (legales0) {
                    // los dos textos legales vuelven exactamente a como estaban
                    await page.evaluate(async ([t, l0]) => {
                        for (const par of [['policy', 'legal_policy'], ['terms', 'legal_terms']]) {
                            const previo = l0[par[1]];
                            if (previo !== undefined) await fetch('/api/settings/legal', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify({ type: par[0], content: previo }) });
                        }
                    }, [tokSesion, legales0]);
                }
                console.log('   limpieza: asistentes ' + creados.length + ' borrados · nombre, marca, registro y textos legales restaurados');
            } catch (e) { console.log('   (limpieza pendiente no posible: ' + e.message + ')'); }
        }
        await browser.close().catch(() => {});
        if (tmpCam) { try { fs.rmSync(tmpCam, { recursive: true, force: true }); } catch (e) {} tmpCam = ''; }
    }
    const bien = results.filter(r => r.indexOf('PASS') === 0).length, mal = results.length - bien;
    const fallos = results.filter(r => r.indexOf('FAIL') === 0);
    console.log('==== navegador Fase 4: ' + bien + ' bien · ' + mal + ' mal ====');
    if (fallos.length) { console.log('--- fallos de esta corrida ---'); fallos.forEach(f => console.log(f)); }
    const out = path.join(QA_DIR, 'results-browser-fase4-' + SUF + '-' + EXPECT + '-' + Date.now() + '.txt');
    fs.writeFileSync(out, results.join('\n') + '\n==== ' + bien + ' bien · ' + mal + ' mal ====\n' + (fallos.length ? '--- fallos ---\n' + fallos.join('\n') + '\n' : ''));
    console.log('(' + path.basename(out) + ')');
    process.exit(mal ? 1 : 0);
})();
