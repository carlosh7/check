/**
 * Fase 4 — rutas y archivos estáticos del servidor REAL (auditoría 2026-12-28, v12.44.859).
 *
 * Fija los hallazgos B2/B3/B4 con el servidor arrancado tal como corre en producción
 * (`node server.js`, base temporal), igual que tests/hardening-fase3-servidor-2026-12-29.test.js:
 *   B2 — /toolbar_v16.html (página jubilada) no debe pasar por el manejador de errores: 404 limpio.
 *   B3 — GET /:evento/registro sirve el registro.html real (vive en public/html/pages/) y ninguna
 *        ruta con '..' deja leer archivos fuera de public/.
 *   B4 — existe UN SOLO registro de '/' y UN SOLO montaje de /uploads: mismas cabeceras de siempre
 *        (la anti-caché de la pantalla de acceso y la caché de un día de las subidas), sin listado
 *        de directorios y con 404 limpio para lo inexistente.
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
const http = require('http');

const ROOT = path.join(__dirname, '..');

function puertoLibre() {
    return new Promise(function(res, rej) {
        const s = net.createServer();
        s.once('error', rej);
        s.listen(0, '127.0.0.1', function() { const p = s.address().port; s.close(function() { res(p); }); });
    });
}

// Petición HTTP cruda con el camino EXACTO (sin normalizar '..' como hace fetch): la única forma
// de comprobar que el servidor no atiende recorridos de ruta disfrazados en la propia URL.
function getCrudo(puerto, camino, accept) {
    return new Promise(function(res, rej) {
        const r = http.request({ host: '127.0.0.1', port: puerto, path: camino, method: 'GET',
            headers: { Accept: accept || 'text/html,application/xhtml+xml' } }, function(resp) {
            const trozos = [];
            resp.on('data', function(d) { trozos.push(d); });
            resp.on('end', function() { res({ status: resp.statusCode, headers: resp.headers, cuerpo: Buffer.concat(trozos).toString('utf8') }); });
        });
        r.on('error', rej);
        r.end();
    });
}

describe('Fase 4 — rutas del servidor real: toolbar jubilada, registro por alias y montajes únicos', function() {
    let hijo = null;
    let dir = '';
    let base = '';
    let puerto = 0;
    let salio = null;
    let salida = '';

    beforeAll(async function() {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-f4-rutas-'));
        fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
        // foto de muestra en la carpeta de datos: /uploads/foto-muestra.jpg debe servirse (B4)
        const sharp = require('sharp');
        await sharp({ create: { width: 48, height: 48, channels: 3, background: { r: 90, g: 120, b: 150 } } })
            .jpeg().toFile(path.join(dir, 'uploads', 'foto-muestra.jpg'));
        // foto del ÁLBUM: la API del álbum la guarda en <datos>/photos y da la dirección
        // /uploads/photos/<archivo> (src/routes/album.routes.js, p.url). Debe servirse por esa
        // dirección EXACTA (v12.44.859: al unificar los montajes de /uploads se colgó la carpeta
        // sin el tramo «photos/» y todas las fotos del álbum habrían dado 404 en producción).
        fs.mkdirSync(path.join(dir, 'photos'), { recursive: true });
        await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 150, g: 90, b: 120 } } })
            .jpeg().toFile(path.join(dir, 'photos', 'foto-album.jpg'));
        const puertoElegido = await puertoLibre();
        const env = Object.assign({}, process.env, {
            NODE_ENV: 'production', // como en el contenedor: sin auto-puerto y con errores genéricos
            DATA_PATH: dir,
            PORT: String(puertoElegido),
            AUTO_PORT: '0',
            JWT_SECRET: crypto.randomBytes(32).toString('hex'),
            ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex')
        });
        hijo = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
        salida = '';
        hijo.stdout.on('data', function(d) { salida += String(d); });
        hijo.stderr.on('data', function(d) { salida += String(d); });
        hijo.on('exit', function(code) { salio = code; });
        // El servidor dice en su registro la URL real donde escuchó.
        const t0 = Date.now();
        while (Date.now() - t0 < 60000) {
            const m = salida.match(/URL: http:\/\/localhost:(\d+)/);
            if (m) { base = 'http://127.0.0.1:' + m[1]; puerto = parseInt(m[1], 10); break; }
            if (salio !== null) break;
            await new Promise(function(r) { setTimeout(r, 250); });
        }
        if (!base) throw new Error('el servidor no llegó a arrancar. Salida:\n' + salida.slice(-1200));
        // espera a que responda, sondeando la raíz (sin tocar contadores de /api)
        for (let i = 0; i < 60; i++) {
            try { const r = await fetch(base + '/', { signal: AbortSignal.timeout(3000) }); if (r.ok) return; } catch (e) {}
            await new Promise(function(r) { setTimeout(r, 500); });
        }
        throw new Error('el servidor no respondió / a tiempo. Salida:\n' + salida.slice(-1200));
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

    test('B2 la página jubilada toolbar_v16.html da un 404 limpio (no un error interno)', async function() {
        const r = await fetch(base + '/toolbar_v16.html', { headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(8000) });
        expect(r.status).toBe(404);
        const cuerpo = await r.json();
        // el 404 limpio del servidor, no el mensaje de error interno que dejaba la línea retirada
        expect(cuerpo.error).toBe('Recurso no encontrado');
    });

    test('B3 GET /mi-evento/registro sirve el registro.html real (public/html/pages/)', async function() {
        const r = await fetch(base + '/mi-evento/registro', { headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(8000) });
        expect(r.status).toBe(200);
        expect(r.headers.get('content-type') || '').toMatch(/text\/html/);
        const cuerpo = await r.text();
        expect(cuerpo).toMatch(/<title>Registro/i);
        // y el alias que ya funcionaba sigue igual
        const kiosko = await fetch(base + '/mi-evento/kiosko', { headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(8000) });
        expect(kiosko.status).toBe(200);
        expect(await kiosko.text()).toMatch(/<title>Kiosko/i);
        // /registro.html directo tampoco se rompió
        const directo = await fetch(base + '/registro.html', { headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(8000) });
        expect(directo.status).toBe(200);
        expect(await directo.text()).toMatch(/<title>Registro/i);
    });

    test('B3 ninguna ruta con ".." deja leer archivos fuera de public/ (404 o 403, nunca el contenido)', async function() {
        const secretos = [process.env.JWT_SECRET, process.env.ENCRYPTION_KEY, 'ADMIN_PASSWORD', 'ENCRYPTION_KEY='];
        for (const camino of ['/mi-evento/../.env', '/uploads/../.env', '/mi-evento/registro/../../../.env']) {
            const r = await getCrudo(puerto, camino);
            expect([camino, [404, 403].includes(r.status)]).toEqual([camino, true]);
            for (const s of secretos) {
                if (!s) continue;
                expect([camino, r.cuerpo.indexOf(s) === -1]).toEqual([camino, true]);
            }
        }
    });

    test('B3 recorridos de ruta en /uploads siguen bloqueados (403, nunca el archivo pedido)', async function() {
        for (const camino of ['/uploads/../server.js', '/uploads/..%2fserver.js', '/uploads/..%2f..%2f.env']) {
            const r = await getCrudo(puerto, camino, '*/*');
            expect([camino, r.status]).toEqual([camino, 403]);
            expect([camino, r.cuerpo.indexOf('module.exports') === -1 && r.cuerpo.indexOf('JWT_SECRET') === -1]).toEqual([camino, true]);
        }
    });

    test('B4 la pantalla de acceso conserva sus cabeceras anti-caché y su política de contenido', async function() {
        const r = await fetch(base + '/', { headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(8000) });
        expect(r.status).toBe(200);
        // EXACTAMENTE las cabeceras de siempre: un solo registro de '/' y este manda
        expect(r.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate, proxy-revalidate');
        expect(r.headers.get('pragma')).toBe('no-cache');
        expect(r.headers.get('expires')).toBe('0');
        expect(r.headers.get('content-type')).toMatch(/text\/html/);
        const cuerpo = await r.text();
        expect(cuerpo).toMatch(/id="login-btn"/);
        // política de contenido intacta (nada de CDN viejos) y, desde la integración de la Fase 4,
        // tampoco fuentes de Google: todo se sirve del propio servidor
        const csp = r.headers.get('content-security-policy') || '';
        expect(csp).toMatch(/script-src 'self'/);
        expect(csp).not.toMatch(/cdn\.jsdelivr\.net/);
        expect(csp).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/);
    });

    test('B4 /uploads sirve los archivos de datos con su tipo y su caché de un día, y no lista directorios', async function() {
        const foto = await fetch(base + '/uploads/foto-muestra.jpg', { signal: AbortSignal.timeout(8000) });
        expect(foto.status).toBe(200);
        expect(foto.headers.get('content-type')).toMatch(/image\/jpeg/);
        expect(foto.headers.get('cache-control')).toBe('public, max-age=86400');

        const inexistente = await fetch(base + '/uploads/noexiste.png', { signal: AbortSignal.timeout(8000) });
        expect(inexistente.status).toBe(404);
        expect((await inexistente.json()).error).toBe('Recurso no encontrado');

        // el directorio jamás se lista: 404 JSON, sin «Index of» ni enlaces de listado
        const dir_ = await fetch(base + '/uploads/', { headers: { Accept: '*/*' }, signal: AbortSignal.timeout(8000) });
        expect(dir_.status).toBe(404);
        const cuerpo = await dir_.text();
        expect(cuerpo).not.toMatch(/Index of|foto-muestra/);
        expect(dir_.headers.get('content-type')).toMatch(/application\/json/);
    });

    test('B4 /uploads/photos/<archivo> sirve las fotos del álbum guardadas en <datos>/photos (y solo por esa dirección)', async function() {
        // La dirección que entrega la API del álbum tiene que responder 200 con la imagen.
        const foto = await fetch(base + '/uploads/photos/foto-album.jpg', { signal: AbortSignal.timeout(8000) });
        expect(foto.status).toBe(200);
        expect(foto.headers.get('content-type')).toMatch(/image\/jpeg/);
        expect(foto.headers.get('cache-control')).toBe('public, max-age=86400');
        // Y como siempre: la carpeta de fotos no cuelga también de /uploads/ sin el tramo «photos/»
        const sinPrefijo = await fetch(base + '/uploads/foto-album.jpg', { signal: AbortSignal.timeout(8000) });
        expect(sinPrefijo.status).toBe(404);
    });

    test('B4 las páginas estáticas de siempre siguen servidas (html, favicon, registro, salud y estado de registro)', async function() {
        const shell = await fetch(base + '/html/app-shell.html', { signal: AbortSignal.timeout(8000) });
        expect(shell.status).toBe(200);
        expect(shell.headers.get('cache-control')).toBe('public, max-age=86400');

        const favicon = await fetch(base + '/favicon.ico', { signal: AbortSignal.timeout(8000) });
        expect(favicon.status).toBe(200);
        expect(favicon.headers.get('cache-control')).toBe('public, max-age=3600');

        const estado = await fetch(base + '/api/signup/status', { signal: AbortSignal.timeout(8000) });
        expect(estado.status).toBe(200);
        expect(typeof (await estado.json()).enabled).toBe('boolean');

        const salud = await fetch(base + '/api/health', { signal: AbortSignal.timeout(8000) });
        expect(salud.status).toBe(200);
        expect((await salud.json()).status).toBe('ok');
    });
}, 120000);
