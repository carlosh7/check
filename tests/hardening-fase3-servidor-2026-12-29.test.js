/**
 * Fase 3 — servidor REAL en un proceso aparte (auditoría 2026-12-28, v12.44.858): librerías
 * auto-alojadas (M6) y política de contenido ajustada.
 *
 * server.js no exporta la app; aquí se arranca tal como corre en producción (`node server.js`) con
 * una base temporal y se le hacen peticiones HTTP de verdad. Así se comprueba el montaje de
 * /vendor y las cabeceras que emite, no una reconstrucción del servidor.
 */
// Las esperas de este archivo son secuenciales a propósito (se sondea al servidor hasta que responde)
// y `salio` cambia desde el evento 'exit' del proceso hijo.
/* eslint-disable no-await-in-loop, no-unmodified-loop-condition */
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');

function puertoLibre() {
    return new Promise(function(res, rej) {
        const s = net.createServer();
        s.once('error', rej);
        s.listen(0, '127.0.0.1', function() { const p = s.address().port; s.close(function() { res(p); }); });
    });
}

describe('Fase 3 — servidor real: librerías auto-alojadas y política de contenido', function() {
    let hijo = null;
    let dir = '';
    let base = '';
    let salio = null;
    let salida = '';

    beforeAll(async function() {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-f3-srv-'));
        const puerto = await puertoLibre();
        const env = Object.assign({}, process.env, {
            NODE_ENV: 'test',
            DATA_PATH: dir,
            PORT: String(puerto),
            JWT_SECRET: crypto.randomBytes(32).toString('hex'),
            ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex')
        });
        delete env.REDIS_URL;
        hijo = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
        salida = '';
        hijo.stdout.on('data', function(d) { salida += String(d); });
        hijo.stderr.on('data', function(d) { salida += String(d); });
        hijo.on('exit', function(code) { salio = code; });
        // Sin REDIS_HOST el servidor NO debe conectarse a ningún Redis (A24): se le quita por si el
        // entorno del equipo la tuviera. (En este equipo hay un Redis de otro proyecto en localhost.)
        delete env.REDIS_HOST;
        delete env.REDIS_URL;
        // El servidor dice en su registro la URL real donde escuchó (el puerto puede cambiar fuera de un contenedor).
        const t0 = Date.now();
        while (Date.now() - t0 < 60000) {
            const m = salida.match(/URL: http:\/\/localhost:(\d+)/);
            if (m) { base = 'http://127.0.0.1:' + m[1]; break; }
            if (salio !== null) break;
            await new Promise(function(r) { setTimeout(r, 250); });
        }
        if (!base) throw new Error('el servidor no llegó a arrancar. Salida:\n' + salida.slice(-1200));
        // y espera a que responda
        for (let i = 0; i < 60; i++) {
            try { const r = await fetch(base + '/api/health', { signal: AbortSignal.timeout(3000) }); if (r.ok) return; } catch (e) {}
            await new Promise(function(r) { setTimeout(r, 500); });
        }
        throw new Error('el servidor no respondió /api/health a tiempo. Salida:\n' + salida.slice(-1200));
    }, 90000);

    afterAll(async function() {
        if (hijo && salio === null) {
            hijo.kill('SIGTERM');
            const t0 = Date.now();
            while (salio === null && Date.now() - t0 < 15000) await new Promise(function(r) { setTimeout(r, 200); });
            if (salio === null) hijo.kill('SIGKILL');
        }
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
    });

    function csp() {
        const reglas = {};
        return fetch(base + '/', { signal: AbortSignal.timeout(8000) }).then(function(r) {
            const c = r.headers.get('content-security-policy') || '';
            c.split(';').forEach(function(d) {
                const p = d.trim().split(/\s+/);
                if (p[0]) reglas[p[0]] = p.slice(1);
            });
            return reglas;
        });
    }

    // v12.44.858 (A27): a las tres de siempre se suman las de las páginas públicas y el lector de códigos
    const VENDOR = ['sweetalert2/11.14.5/sweetalert2.min.js', 'sweetalert2/11.14.5/sweetalert2.min.css',
                    'jspdf/2.5.2/jspdf.umd.min.js', 'jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js',
                    'html5-qrcode/2.3.8/html5-qrcode.min.js', 'qrcode-generator/1.4.4/qrcode.js', 'qrcodejs/1.0.0/qrcode.min.js',
                    'html2canvas/1.4.1/html2canvas.min.js', 'quill/2.0.2/quill.js', 'quill/2.0.2/quill.snow.css',
                    'leaflet/1.9.4/leaflet.js', 'leaflet/1.9.4/leaflet.css', 'leaflet/1.9.4/images/marker-icon.png',
                    // v12.44.859 (Fase 4, integración): generador de Excel del panel, cargado bajo demanda
                    'exceljs/4.4.0/exceljs.min.js'];
    const LICENCIAS = ['sweetalert2/11.14.5/LICENSE.md', 'jspdf/2.5.2/LICENSE', 'jspdf-autotable/3.8.2/LICENSE.txt',
                       'html5-qrcode/2.3.8/LICENSE', 'qrcode-generator/1.4.4/LICENSE.md', 'qrcodejs/1.0.0/LICENSE',
                       'html2canvas/1.4.1/LICENSE', 'quill/2.0.2/LICENSE', 'leaflet/1.9.4/LICENSE',
                       'exceljs/4.4.0/LICENSE',
                       // v12.44.859 (Fase 4): licencias de las fuentes auto-alojadas (los woff2 en sí no van
                       // en VENDOR porque el content-type esperado de M6-1 solo admite js/css/png — ver
                       // tests/hardening-fuentes-2026-12-30.test.js, que fija sus huellas md5)
                       'fonts/inter/LICENSE', 'fonts/plus-jakarta-sans/LICENSE', 'fonts/manrope/LICENSE',
                       'fonts/material-symbols/LICENSE'];

    test('M6-1 el servidor real sirve todas las librerías auto-alojadas desde /vendor', async function() {
        for (const f of VENDOR) {
            const r = await fetch(base + '/vendor/' + f + '?v=12.44.857', { signal: AbortSignal.timeout(8000) });
            expect([f, r.status]).toEqual([f, 200]);
            expect([f, r.headers.get('content-type') || '']).toEqual([f, expect.stringMatching(/(java|ecma)script|text\/css|image\/png/)]);
            expect(r.headers.get('cache-control') || '').toMatch(/max-age/);
        }
    });

    test('M6-2 las licencias de esas librerías viajan con ellas', async function() {
        for (const f of LICENCIAS) {
            const r = await fetch(base + '/vendor/' + f, { signal: AbortSignal.timeout(8000) });
            expect([f, r.status]).toEqual([f, 200]);
            expect([f, await r.text()]).toEqual([f, expect.stringMatching(/MIT|Permission is hereby granted|Apache License|Redistribution/i)]);
        }
    });

    // v12.44.859 (integración): el generador de Excel es una copia exacta de npm exceljs@4.4.0 (misma huella
    // que el que usa el servidor) y el panel lo carga bajo demanda la primera vez que se exporta a XLSX.
    test('el generador de Excel del panel es la copia exacta de exceljs 4.4.0 y se pide desde /vendor al exportar', async function() {
        const r = await fetch(base + '/vendor/exceljs/4.4.0/exceljs.min.js', { signal: AbortSignal.timeout(8000) });
        const md5 = require('crypto').createHash('md5').update(Buffer.from(await r.arrayBuffer())).digest('hex');
        expect(r.status).toBe(200);
        expect(md5).toBe('cf7ea9b91df5c696fbaa98317aabdf46');
        const app = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
        // v12.44.860: la versión de la consulta se lee de package.json (aquí estaba escrita a mano la 12.44.859
        // y la prueba fallaba en cuanto el proyecto subía de versión, sin que nada estuviera roto)
        const version = require('../package.json').version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        expect(app).toMatch(new RegExp("lazy\\.loadScript\\('/vendor/exceljs/4\\.4\\.0/exceljs\\.min\\.js\\?v=" + version + "'\\)"));
        // y ninguna página lo arrastra al abrir: solo se pide al exportar
        const index = require('fs').readFileSync(require('path').join(__dirname, '..', 'index.html'), 'utf8');
        expect(index).not.toMatch(/vendor\/exceljs/);
    });

    test('M6-3 /vendor no lista su contenido, no sirve archivos ocultos y los que no existen dan 404', async function() {
        for (const u of ['/vendor/noexiste.min.js', '/vendor/sweetalert2/11.14.5/noexiste.js', '/vendor/.env', '/vendor/.git/config']) {
            const r = await fetch(base + u, { signal: AbortSignal.timeout(8000), redirect: 'manual' });
            expect([u, r.status]).toEqual([u, 404]);
        }
        // Un directorio sin nombre de archivo nunca es un listado: el servidor responde con la página
        // principal (igual que en cualquier otra ruta de página, y sin caché) o con 404. Un listado de
        // directorio se reconoce por su cabecera «Index of» o por enlaces directos a los archivos.
        for (const u of ['/vendor/', '/vendor/sweetalert2/', '/vendor/sweetalert2/11.14.5/']) {
            const r = await fetch(base + u, { signal: AbortSignal.timeout(8000), redirect: 'manual' });
            expect([u, [200, 404].includes(r.status)]).toEqual([u, true]);
            const cuerpo = await r.text();
            expect(cuerpo).not.toMatch(/Index of|<a href="[^"]*(LICENSE|sweetalert2\.min\.css)/);
            if (r.status === 200) {
                expect(r.headers.get('content-type') || '').toMatch(/text\/html/);
                expect(r.headers.get('cache-control') || '').toMatch(/no-store/);
            }
        }
    });

    test('M6-4 la política de contenido no ofrece orígenes que ya no se usan', async function() {
        const r = await csp();
        expect(r['font-src'] || []).not.toContain('https://cdn.jsdelivr.net');
        expect(r['script-src'] || []).not.toContain('https://fonts.googleapis.com');
        expect(r['script-src'] || []).toContain("'self'");
        // A27 (misma versión): ya nada se carga de jsdelivr — las páginas públicas usan /vendor también.
        // La política se cierra en seco; tests/hardening-qr-2026-12-29.test.js vigila que ninguna página
        // vuelva a pedir una librería fuera del propio servidor (salvo las fuentes de Google).
        expect(r['script-src'] || []).not.toContain('https://cdn.jsdelivr.net');
        expect(r['style-src'] || []).not.toContain('https://cdn.jsdelivr.net');
        // v12.44.859 (Fase 4 de la auditoría 2026-12-28): las fuentes de Google también se retiraron
        // (Inter, Plus Jakarta Sans, Manrope y Material Symbols en public/vendor/fonts). Hojas y
        // fuentes: solo el propio servidor — la aplicación ya no carga nada de fuera.
        expect(r['style-src'] || []).toEqual(["'self'"]);
        expect(r['font-src'] || []).toEqual(["'self'"]);
        expect(r['style-src'] || []).not.toContain('https://fonts.googleapis.com');
        expect(r['font-src'] || []).not.toContain('https://fonts.gstatic.com');
    });

    test('A27 la cámara solo se permite en el kiosco y en el portal (helmet la prohibía en todas las páginas)', async function() {
        const politica = async u => (await fetch(base + u, { signal: AbortSignal.timeout(8000) })).headers.get('permissions-policy') || '';
        for (const u of ['/html/pages/kiosk.html', '/html/pages/portal.html', '/qa/kiosko', '/qa/portal']) {
            expect([u, await politica(u)]).toEqual([u, expect.stringMatching(/\bcamera=\(self\)/)]);
        }
        for (const u of ['/', '/index.html', '/html/pages/ticket.html', '/html/pages/landing.html', '/registro.html', '/kiosk.html', '/qa/landing']) {
            expect([u, await politica(u)]).toEqual([u, expect.stringMatching(/\bcamera=\(\)/)]);
        }
        // de la política de helmet solo cambia esa cláusula
        expect(await politica('/html/pages/kiosk.html')).toMatch(/geolocation=\(\)/);
        expect(await politica('/html/pages/kiosk.html')).toMatch(/microphone=\(self\)/);
    });

    test('M6-5 salud y versión del servidor real', async function() {
        const h = await (await fetch(base + '/api/health', { signal: AbortSignal.timeout(8000) })).json();
        expect(h.status).toBe('ok');
        const v = await (await fetch(base + '/api/app-version', { signal: AbortSignal.timeout(8000) })).json();
        expect(v.version).toBe(require(path.join(ROOT, 'package.json')).version);
    });

    test('A24 sin REDIS_HOST configurado el servidor no se conecta a ningún Redis (ni aunque haya uno en localhost)', function() {
        // .env.example promete «si no se configura, usa NodeCache en memoria». Antes se intentaba
        // localhost:6379 por si acaso y en un equipo con Redis de otro proyecto la app lo usaba de caché.
        expect(salida).not.toMatch(/\[Redis\] Connected|Cache: Using Redis/);
        expect(salida).toMatch(/sin REDIS_HOST, se usa la caché en memoria/);
    });

    test('A24-b el servidor arrancado de verdad sí enciende el planificador de respaldos automáticos', function() {
        // Se movió dentro del bloque de arranque (cargar el archivo ya no crea respaldos). Aquí el
        // servidor corre de verdad, así que el planificador debe estar encendido igual que siempre.
        expect(salida).toMatch(/Backup Scheduler inicializado/);
    });

    test('A25-1 el kiosco y el registro público se sirven en sus direcciones reales', async function() {
        const h = { Accept: 'text/html,application/xhtml+xml' };
        const kiosco = await fetch(base + '/html/pages/kiosk.html?eid=x&kt=y', { headers: h, signal: AbortSignal.timeout(8000) });
        expect(kiosco.status).toBe(200);
        expect(await kiosco.text()).toMatch(/<title>Kiosko/i);
        const registro = await fetch(base + '/registro.html?event=x', { headers: h, signal: AbortSignal.timeout(8000) });
        expect(registro.status).toBe(200);
        expect(await registro.text()).toMatch(/<title>Registro/i);
    });

    test('A25-2 ningún enlace que el panel construye lleva a la pantalla de acceso', async function() {
        // El servidor responde la pantalla de acceso a cualquier dirección de página que no existe.
        // El enlace del kiosco (`/kiosk.html?event=…`) y el del QR de registro (`/register.html?…`)
        // apuntaban a direcciones que no existen desde que las páginas viven en public/html/pages/.
        // Se toman TODOS los enlaces que app.js arma con window.location.origin y se piden al servidor real.
        // (QA_APPJS permite repetir la prueba contra otra copia del archivo, p. ej. la anterior.)
        const fuente = fs.readFileSync(process.env.QA_APPJS || path.join(ROOT, 'public/js/app.js'), 'utf8');
        const enlaces = Array.from(fuente.matchAll(/\$\{window\.location\.origin\}([^\s`"']*?)(?=[`"'\s])/g)).map(function(m) { return m[1]; });
        expect(enlaces.length).toBeGreaterThanOrEqual(4);
        const h = { Accept: 'text/html,application/xhtml+xml' };
        const rotos = [];
        for (const e of enlaces) {
            const url = e.replace(/\$\{[^}]*\}/g, 'x').split('?')[0];
            if (url === '/' || url === '/index.html') continue;
            const r = await fetch(base + url, { headers: h, signal: AbortSignal.timeout(8000) });
            const cuerpo = await r.text();
            // La pantalla de acceso es la única que trae el botón «Ingresar»
            if (r.status !== 200 || /id="login-btn"/.test(cuerpo)) rotos.push(url + ' → ' + r.status);
        }
        expect(rotos).toEqual([]);
    });

    test('A25-3 el enlace del kiosco usa la dirección real y el parámetro que lee la página (eid)', function() {
        // Se miran los enlaces completos (con el origen delante), no cualquier mención: los comentarios
        // del código explican cómo era el enlace viejo y también lo nombran.
        const fuente = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
        const enlaces = Array.from(fuente.matchAll(/\$\{window\.location\.origin\}([^\s`"']*?)(?=[`"'\s])/g)).map(function(m) { return m[1]; });
        expect(enlaces).toContain('/html/pages/kiosk.html?eid=${eventId}&kt=${token}');
        expect(enlaces).toContain('/registro.html?event=${this.state.event.id}');
        expect(enlaces.filter(function(e) { return /^\/(kiosk|register)\.html/.test(e); })).toEqual([]);
    });
}, 120000);
