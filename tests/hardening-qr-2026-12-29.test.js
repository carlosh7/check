/**
 * Hallazgo A27 — librerías externas rotas y códigos QR pedidos a un tercero (auditoría 2026-12-28,
 * v12.44.858). Apareció al validar la Fase 3 con navegador en producción, mirando la red de la página
 * del kiosco:
 *
 *   - kiosk.html pedía `html5-qrcode@2.3.8/dist/html5-qrcode.min.js` a jsDelivr y esa ruta no existe
 *     (404): la librería nunca cargaba y el lector de cámara del kiosco se abría mudo.
 *   - ticket.html pedía `qrcode@1.5.3/build/qrcode.min.js`: tampoco existe (el paquete no publica
 *     versión de navegador). Sin librería, el billete caía a pedir la imagen del código a
 *     api.qrserver.com —un servicio de terceros— con el identificador del asistente en la dirección.
 *   - El panel no cargaba ningún generador: «Mostrar QR» hacía lo mismo y los códigos de las
 *     credenciales quedaban en blanco.
 *
 * Lo que se arregló: las librerías van ahora en public/vendor (y las demás de las páginas públicas
 * también: leaflet, quill, html2canvas), la política de contenido deja de admitir jsDelivr, y
 * /js/modules/check-qr.js pone sobre qrcode-generator la misma firma que el código ya usaba.
 *
 * Lo que fijan estas pruebas:
 *   A27-1  ninguna página servida carga script ni hoja de estilo de fuera (v12.44.859: también las
 *          fuentes ya son locales; index.html queda pendiente del coordinador y fuera del recorrido)
 *   A27-2  las dos direcciones rotas no vuelven
 *   A27-3  ningún JS ejecutable vuelve a llamar al servicio de terceros de códigos
 *   A27-4  las copias vendor existen, traen licencia y son exactamente las verificadas (md5)
 *   A27-5  check-qr.js: matriz válida, UTF-8, opciones, dibujo, y no pisa un `QRCode` ajeno
 *   A27-6  cada página carga su librería ANTES del código que la usa
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
// v12.44.859 (Fase 4): index.html vuelve al recorrido — sus tres etiquetas de fuentes de Google
// ya fueron sustituidas por /css/fonts.css y /css/fonts-app.css (hojas propias), así que el panel
// tampoco carga nada de fuera.
const paginas = [path.join(ROOT, 'index.html')];
(function recorrer(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) recorrer(full);
        else if (e.name.endsWith('.html')) paginas.push(full);
    }
})(path.join(ROOT, 'public', 'html'));

const jsServidos = [];
(function recorrerJs(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) recorrerJs(full);
        else if (e.name.endsWith('.js')) jsServidos.push(full);
    }
})(path.join(ROOT, 'public', 'js'));

/** Quita los comentarios: lo que está comentado es documentación (bloques retirados), no código en marcha. */
function sinComentarios(texto) {
    return texto.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

/** En orden de aparición: las direcciones de los <script src> y de los <link href> de una página. */
function recursos(html) {
    const out = [];
    const re = /<(script|link)\b[^>]*?\s(?:src|href)\s*=\s*["']([^"']+)["']/gi;
    let m;
    while ((m = re.exec(html)) !== null) out.push(m[2]);
    return out;
}

describe('A27-1 — ninguna página servida carga script ni hoja de estilo de fuera', () => {
    // v12.44.859 (Fase 4 de la auditoría): la excepción de las fuentes de Google se retira —
    // Inter, Plus Jakarta Sans, Manrope y Material Symbols van en public/vendor/fonts, las
    // páginas de public/html cargan /css/fonts.css y el panel (index.html) /css/fonts.css +
    // /css/fonts-app.css (tests/hardening-fuentes-2026-12-30.test.js fija las huellas de los woff2).

    test('ni el panel ni nada de public/html se carga de fuera', () => {
        const fuera = [];
        for (const pag of paginas) {
            for (const u of recursos(sinComentarios(fs.readFileSync(pag, 'utf8')))) {
                if (/^https?:\/\//i.test(u)) fuera.push(path.relative(ROOT, pag) + ' → ' + u);
            }
        }
        expect(fuera).toEqual([]);
    });

    test('ningún JS del frontal carga a mano un script o una hoja de estilo externa (loadScript/loadStyle/src=)', () => {
        const fuera = [];
        for (const f of jsServidos) {
            const texto = sinComentarios(fs.readFileSync(f, 'utf8'));
            const re = /(?:\.(?:src|href)\s*=\s*|load(?:Script|Style)\(\s*)["'`]((?:https?:)?\/\/[^"'`\s]+(?:\.js|\.css)(?:\?[^"'`\s]*)?)/g;
            let m;
            while ((m = re.exec(texto)) !== null) {
                fuera.push(path.relative(ROOT, f) + ' → ' + m[1]);
            }
        }
        expect(fuera).toEqual([]);
    });
});

describe('A27-2 — las dos direcciones que respondían 404 no vuelven', () => {
    const RUTAS_ROTAS = [/html5-qrcode@[\d.]+\/dist\//, /npm\/qrcode@[\d.]+\/build\//];

    test('ni en las páginas ni en el JS', () => {
        const malas = [];
        for (const f of [...paginas, ...jsServidos]) {
            const texto = sinComentarios(fs.readFileSync(f, 'utf8'));
            for (const p of RUTAS_ROTAS) if (p.test(texto)) malas.push(path.relative(ROOT, f) + ' → ' + p);
        }
        expect(malas).toEqual([]);
    });
});

describe('A27-3 — el código QR nunca más se pide a un servicio de terceros', () => {
    test('ningún JS ejecutable menciona api.qrserver.com', () => {
        const malos = jsServidos.filter(f => /api\.qrserver\.com/.test(sinComentarios(fs.readFileSync(f, 'utf8'))))
            .map(f => path.relative(ROOT, f));
        expect(malos).toEqual([]);
    });
});

describe('A27-4 — las copias vendor existen, traen licencia y son las verificadas', () => {
    // md5 de los archivos tal como salieron del registro npm (huella sha512 del paquete comprobada contra
    // dist.integrity) o de node_modules; los dos que ya venían de jsDelivr tienen la misma huella que allí.
    const COPIAS = [
        ['qrcode-generator/1.4.4/qrcode.js', '6e6189e2b177b3d014321edad68fd73c'],
        ['html5-qrcode/2.3.8/html5-qrcode.min.js', 'd88d3200cb547c9e86ee972975561dcd'],
        ['qrcodejs/1.0.0/qrcode.min.js', '517b55d3688ce9ef1085a3d9632bcb97'],
        ['html2canvas/1.4.1/html2canvas.min.js', 'd7530aa0b7587e627484c49fdf8f13f2'],
        ['leaflet/1.9.4/leaflet.js', '35b48eb991f383702f153452506e07b2'],
        ['leaflet/1.9.4/leaflet.css', 'c02c12fe5e21d2493070649584ca38b7'],
        ['quill/2.0.2/quill.js', '5d1b71c75337d18663a7eb65eae70226'],
        ['quill/2.0.2/quill.snow.css', '2b0e83f1077ae61ba3a67a05b5f72fc0']
    ];

    test('huella exacta, licencia al lado y imágenes del mapa presentes', () => {
        for (const [rel, md5] of COPIAS) {
            const full = path.join(ROOT, 'public/vendor', rel);
            expect([rel, fs.existsSync(full)]).toEqual([rel, true]);
            const suma = crypto.createHash('md5').update(fs.readFileSync(full)).digest('hex');
            expect([rel, suma]).toEqual([rel, md5]);
            const lic = fs.readdirSync(path.dirname(full)).find(f => /^LICENSE/i.test(f));
            expect([rel, lic]).toEqual([rel, expect.stringMatching(/^LICENSE/i)]);
        }
        for (const img of ['marker-icon.png', 'marker-icon-2x.png', 'marker-shadow.png', 'layers.png', 'layers-2x.png']) {
            expect(fs.existsSync(path.join(ROOT, 'public/vendor/leaflet/1.9.4/images', img))).toBe(true);
        }
    });

    // v12.44.859: en una exportación del código sin historial (sin carpeta .git) no hay atributos que
    // consultar; la prueba se salta en vez de dejar la suite en rojo. En un clon normal sí corre.
    const hayRepositorioGit = fs.existsSync(path.join(ROOT, '.git'));

    (hayRepositorioGit ? test : test.skip)('git guarda estas copias byte a byte (no les convierte los saltos de línea en una descarga fresca)', () => {
        // Tres de los archivos traen saltos de línea de Windows; .gitattributes fuerza LF a *.css, *.js…
        // Sin la excepción «public/vendor/** -text», un clon nuevo daría bytes distintos y esta prueba de huellas fallaría allí.
        const { execFileSync } = require('child_process');
        for (const rel of ['leaflet/1.9.4/leaflet.css', 'leaflet/1.9.4/LICENSE', 'qrcodejs/1.0.0/LICENSE', 'qrcode-generator/1.4.4/qrcode.js']) {
            const out = execFileSync('git', ['check-attr', 'text', '--', 'public/vendor/' + rel], { cwd: ROOT, encoding: 'utf8' });
            expect([rel, out.trim()]).toEqual([rel, expect.stringMatching(/: text: unset$/m)]);
        }
    });

    test('el CSS del mapa solo refiere imágenes que existen junto a él', () => {
        const css = fs.readFileSync(path.join(ROOT, 'public/vendor/leaflet/1.9.4/leaflet.css'), 'utf8');
        const refs = Array.from(new Set(Array.from(css.matchAll(/url\(["']?([^"')]+)["']?\)/g)).map(m => m[1])));
        expect(refs.length).toBeGreaterThan(0);
        for (const r of refs) {
            // data:, direcciones y «#default#VML» (recuerdo de Internet Explorer que trae la hoja) no son archivos
            if (/^data:|^https?:|^#/.test(r)) continue;
            expect([r, fs.existsSync(path.join(ROOT, 'public/vendor/leaflet/1.9.4', r.replace(/^\.\//, '')))]).toEqual([r, true]);
        }
    });
});

describe('A27-5 — check-qr.js genera códigos válidos con la firma que el código espera', () => {
    const GENERADOR = path.join(ROOT, 'public/vendor/qrcode-generator/1.4.4/qrcode.js');
    const CHECK_QR = path.join(ROOT, 'public/js/modules/check-qr.js');
    let pintados;

    /** Lo mínimo de «document» que usa check-qr: un canvas de mentira que apunta lo que se pinta encima. */
    function cargar(qrcodeGlobal, qrCodePrevio) {
        jest.resetModules();
        pintados = [];
        global.window = {};
        if (qrcodeGlobal) window.qrcode = qrcodeGlobal;
        if (qrCodePrevio !== undefined) window.QRCode = qrCodePrevio;
        global.document = {
            createElement: function() {
                const c = { width: 0, height: 0 };
                const ctx = {
                    fillStyle: '',
                    fillRect: function(x, y, w, h) { pintados.push({ color: ctx.fillStyle, x, y, w, h }); },
                    drawImage: function(origen) { pintados.push({ dibujado: origen.width + 'x' + origen.height }); }
                };
                c.getContext = function() { return ctx; };
                c.toDataURL = function(tipo) { return 'data:' + tipo + ';base64,' + c.width + 'x' + c.height; };
                return c;
            }
        };
        require(CHECK_QR);
    }

    function esquinaBien(m, f0, c0) {
        for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
            const borde = i === 0 || i === 6 || j === 0 || j === 6;
            const centro = i >= 2 && i <= 4 && j >= 2 && j <= 4;
            if (m.esOscuro(f0 + i, c0 + j) !== (borde || centro)) return false;
        }
        return true;
    }

    beforeEach(() => { delete require.cache[GENERADOR]; pintados = []; });

    test('deja window.qrcode, window.QRCode y window.CheckQR con toDataURL', () => {
        cargar(require(GENERADOR));
        expect(typeof window.qrcode.toDataURL).toBe('function');
        expect(typeof window.QRCode.toDataURL).toBe('function');
        expect(window.qrcode).toBe(window.QRCode);
        expect(window.CheckQR).toBe(window.qrcode);
    });

    test('el código del billete (JSON con asistente y evento) da una matriz de QR bien formada', () => {
        cargar(require(GENERADOR));
        const texto = JSON.stringify({ g: '0274e90a-6f70-4905-9421-f40f3b44603b', e: '9c1c3f0a-1111-4222-8333-444455556666' });
        const m = window.CheckQR.matriz(texto, { width: 400, margin: 1, errorCorrectionLevel: 'M' });
        // lado de una versión de QR: 21, 25, 29 … (21 + 4 × (versión − 1))
        expect((m.modulos - 21) % 4).toBe(0);
        expect(m.modulos).toBeGreaterThan(21);
        expect(esquinaBien(m, 0, 0) && esquinaBien(m, 0, m.modulos - 7) && esquinaBien(m, m.modulos - 7, 0)).toBe(true);
        expect(m.margen).toBe(1);
    });

    test('texto con tildes, «ñ» y otros alfabetos se codifica como UTF-8 (antes salía convertido en otra cosa)', () => {
        cargar(require(GENERADOR));
        const ninos = window.CheckQR.matriz('Niño año 2026 — café', {});
        const latin = window.CheckQR.matriz('Nino ano 2026 - cafe', {});
        let distintos = 0;
        for (let i = 0; i < ninos.modulos; i++) for (let j = 0; j < ninos.modulos; j++) if (ninos.esOscuro(i, j) !== latin.esOscuro(i, j)) distintos++;
        expect(distintos).toBeGreaterThan(0);
        // el generador quedó configurado para UTF-8: un texto que no es Latin-1 no rompe y ocupa más bytes
        expect(() => window.CheckQR.matriz('日本語のQRコード', {})).not.toThrow();
    });

    test('nivel de corrección en minúscula vale, y «H» reserva más espacio que «L»', () => {
        cargar(require(GENERADOR));
        const texto = 'https://chek.smarteventos.co/registro.html?event=0274e90a-6f70-4905-9421-f40f3b44603b';
        const h = window.CheckQR.matriz(texto, { errorCorrectionLevel: 'h' });
        const l = window.CheckQR.matriz(texto, { errorCorrectionLevel: 'L' });
        expect(h.modulos).toBeGreaterThan(l.modulos);
    });

    test('toDataURL pinta un cuadrado que cabe en el ancho pedido, con margen claro y los módulos oscuros', async () => {
        cargar(require(GENERADOR));
        const texto = JSON.stringify({ g: 'abc', e: 'def' });
        const url = await window.qrcode.toDataURL(texto, { width: 400, margin: 2, color: { dark: '#123456', light: '#fedcba' } });
        expect(url).toMatch(/^data:image\/png;base64,/);
        const m = window.CheckQR.matriz(texto, { width: 400, margin: 2 });
        // 400 / (módulos + 4) hacia abajo, y el lado entero no pasa de 400
        const pixel = Math.floor(400 / (m.modulos + 4));
        const lado = (m.modulos + 4) * pixel;
        expect(url.endsWith(lado + 'x' + lado)).toBe(true);
        expect(lado).toBeLessThanOrEqual(400);
        const oscuros = pintados.slice(1);
        expect(oscuros.length).toBe(Array.from({ length: m.modulos }, (_, i) => Array.from({ length: m.modulos }, (_, j) => m.esOscuro(i, j)).filter(Boolean).length).reduce((a, b) => a + b, 0));
        expect(pintados[0]).toEqual({ color: '#fedcba', x: 0, y: 0, w: lado, h: lado });
        expect(oscuros.every(p => p.color === '#123456' && p.w === pixel && p.h === pixel)).toBe(true);
        // ningún módulo pisa el margen
        expect(oscuros.every(p => p.x >= 2 * pixel && p.y >= 2 * pixel && p.x + pixel <= lado - 2 * pixel)).toBe(true);
    });

    test('toCanvas dibuja en el canvas que se le pasa y le pone el tamaño del código', async () => {
        cargar(require(GENERADOR));
        const destino = { width: 0, height: 0, getContext: () => ({ drawImage: origen => pintados.push(origen.width + 'x' + origen.height) }) };
        await window.QRCode.toCanvas(destino, 'hola', { width: 200, margin: 1 });
        expect(destino.width).toBeGreaterThan(0);
        expect(destino.width).toBe(destino.height);
        expect(pintados[pintados.length - 1]).toBe(destino.width + 'x' + destino.height);
    });

    test('no pisa un QRCode que otra librería ya haya definido', () => {
        cargar(require(GENERADOR), 'QRCode ajeno');
        expect(window.QRCode).toBe('QRCode ajeno');
        expect(typeof window.qrcode.toDataURL).toBe('function');
    });

    test('si el generador no llegó a cargar, no define nada (el código sigue viendo «undefined»)', () => {
        cargar(null);
        expect(window.qrcode).toBeUndefined();
        expect(window.QRCode).toBeUndefined();
        expect(window.CheckQR).toBeUndefined();
    });
});

describe('A27-6 — cada página carga su librería ANTES del código que la usa', () => {
    const leidas = Object.fromEntries(paginas.map(p => [path.relative(ROOT, p), recursos(fs.readFileSync(p, 'utf8'))]));
    const posicion = (pag, needle) => leidas[pag].findIndex(u => u.split('?')[0].endsWith(needle));

    test('billete: generador, capa y captura de imagen antes de ticket.js', () => {
        const p = 'public/html/pages/ticket.html';
        expect(posicion(p, '/vendor/qrcode-generator/1.4.4/qrcode.js')).toBeGreaterThanOrEqual(0);
        expect(posicion(p, '/vendor/qrcode-generator/1.4.4/qrcode.js')).toBeLessThan(posicion(p, '/js/modules/check-qr.js'));
        expect(posicion(p, '/js/modules/check-qr.js')).toBeLessThan(posicion(p, '/js/pages/ticket.js'));
        expect(posicion(p, '/vendor/html2canvas/1.4.1/html2canvas.min.js')).toBeGreaterThanOrEqual(0);
    });

    test('kiosco y portal: el lector de códigos antes de su script', () => {
        expect(posicion('public/html/pages/kiosk.html', '/vendor/html5-qrcode/2.3.8/html5-qrcode.min.js'))
            .toBeLessThan(posicion('public/html/pages/kiosk.html', '/js/pages/kiosk.js'));
        expect(posicion('public/html/pages/portal.html', '/vendor/html5-qrcode/2.3.8/html5-qrcode.min.js'))
            .toBeLessThan(posicion('public/html/pages/portal.html', '/js/pages/portal.js'));
    });

    test('página pública: mapa y generador antes de landing.js', () => {
        const p = 'public/html/pages/landing.html';
        expect(leidas[p].some(u => u.split('?')[0].endsWith('/vendor/leaflet/1.9.4/leaflet.css'))).toBe(true);
        expect(posicion(p, '/vendor/leaflet/1.9.4/leaflet.js')).toBeGreaterThanOrEqual(0);
        expect(posicion(p, '/vendor/qrcodejs/1.0.0/qrcode.min.js')).toBeLessThan(posicion(p, '/js/pages/landing.js'));
    });

    test('panel: generador y capa antes de app.js (index.html no está en la lista A27-1, pero su orden sigue vigente)', () => {
        // v12.44.859 (Fase 4): index.html salió de `paginas` mientras el coordinador retira sus fuentes
        // de Google; el orden de carga del panel no cambia, así que se lee directamente.
        const urls = recursos(sinComentarios(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')));
        const pos = needle => urls.findIndex(u => u.split('?')[0].endsWith(needle));
        expect(pos('/vendor/qrcode-generator/1.4.4/qrcode.js')).toBeGreaterThanOrEqual(0);
        expect(pos('/vendor/qrcode-generator/1.4.4/qrcode.js')).toBeLessThan(pos('/js/modules/check-qr.js'));
        expect(pos('/js/modules/check-qr.js')).toBeLessThan(pos('/js/app.js'));
    });

    test('editor de texto: Quill desde /vendor', () => {
        const utils = fs.readFileSync(path.join(ROOT, 'public/js/src/frontend/utils.js'), 'utf8');
        expect(utils).toContain('/vendor/quill/2.0.2/quill.snow.css');
        expect(utils).toContain('/vendor/quill/2.0.2/quill.js');
    });
});
