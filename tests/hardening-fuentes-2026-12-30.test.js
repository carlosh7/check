/**
 * Fase 4 de la auditoría 2026-12-28 (v12.44.859): las fuentes ya no vienen de Google.
 *
 * Las 13 páginas públicas que cargaban css2?family=… de fonts.googleapis.com (Inter en 12,
 * Plus Jakarta Sans + Manrope + Material Symbols VARIABLE de 1,1 MB en ticket.html) cargan
 * ahora /css/fonts.css, que declara los mismos @font-face sobre woff2 en public/vendor/fonts
 * (subconjuntos latin y latin-ext tal como los servía Google; Material Symbols recortada aquí
 * a las ligaduras que usan ticket.html y registro.html). registro.html además ARREGLA su icono:
 * usaba .material-symbols-outlined sin cargar la fuente en ningún sitio (salía texto crudo).
 *
 * Bytes por página (primera visita, sin caché; hojas css2 medidas 2026-12-29 con User-Agent de Chrome):
 *   página Inter típica (11): ANTES 14.826 (css2) + 48.368 (Inter latin) + 85.164 (latin-ext) = 148.358 B
 *                             DESPUÉS 4.444 (fonts.css) + 133.532 (mismos woff2, ahora locales) = 137.976 B  (−10.382 B; y 0 peticiones a terceros)
 *   landing.html (Inter 300-900): ANTES 17.297 + 133.532 = 150.829 B → DESPUÉS 137.976 B (−12.853 B)
 *   ticket.html: ANTES 10.611 (css2 PJS+Manrope) + 688 (css2 MSym) + 49.076 (PJS) + 22.056 (Manrope)
 *                    + 1.147.036 (Material Symbols variable) = 1.229.467 B
 *                DESPUÉS 4.444 + 49.076 + 22.056 + 2.864 (subconjunto MSym) = 78.440 B  (−1.151.027 B, −93,6 %)
 *   registro.html: ANTES 0 de fuentes y su icono ROTO (texto crudo «shield_checked»);
 *                  DESPUÉS 4.444 (fonts.css) + 2.864 (subconjunto MSym) + Inter si su CSS la usa (≤133.532).
 *
 * Lo que fijan estas pruebas:
 *   F1  cada @font-face de /css/fonts.css apunta a un woff2 que existe en public/vendor/fonts
 *   F2  cada carpeta de familia trae su licencia (OFL; Apache-2.0 para Material Symbols)
 *   F3  los woff2 son exactamente los descargados/generados (huella md5 fijada)
 *   F4  ninguna página HTML de public/ menciona fonts.googleapis.com / fonts.gstatic.com fuera de comentarios
 *   F5  las páginas que usan fuentes cargan /css/fonts.css (con query de versión)
 *   F6  el subconjunto de Material Symbols cubre TODAS las ligaduras que usan ticket y registro
 *       (si se añade un icono nuevo a esas páginas, esta prueba avisa de regenerar el subconjunto)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

/** Quita los comentarios: lo comentado es documentación (bloques retirados), no código en marcha. */
function sinComentarios(texto) {
    return texto.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

const htmls = [];
(function recorrer(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) recorrer(full);
        else if (e.name.endsWith('.html')) htmls.push(full);
    }
})(path.join(ROOT, 'public'));

describe('F1 — cada @font-face de /css/fonts.css apunta a un archivo que existe', () => {
    const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'fonts.css'), 'utf8');

    test('los 7 bloques declarados (2 Inter + 2 PJS + 2 Manrope + 1 Material Symbols) existen en vendor', () => {
        const bloques = css.match(/@font-face\s*\{[^}]+\}/g) || [];
        expect(bloques.length).toBe(7);
        for (const b of bloques) {
            const fam = (b.match(/font-family:\s*'([^']+)'/) || [])[1];
            const url = (b.match(/url\('([^']+)'\)/) || [])[1];
            expect([fam, Boolean(url)]).toEqual([fam, true]);
            // rutas absolutas desde public/; sin query de caché
            const archivo = path.join(ROOT, 'public', url.replace(/^\//, '').split('?')[0]);
            expect([url, fs.existsSync(archivo)]).toEqual([url, true]);
            expect([url, fs.readFileSync(archivo).subarray(0, 4).toString('ascii')]).toEqual([url, 'wOF2']);
        }
    });

    test('familias y rangos de peso: los mismos que servía la hoja css2 de Google', () => {
        const esperado = [
            ['Inter', '300 900', 2],            // variable wght 100-900; las etiquetas pedían 300-900
            ['Plus Jakarta Sans', '400 800', 2], // variable wght 200-800; pedían 400-800
            ['Manrope', '800', 2],               // peso fijo, el único que usa el billete
            ['Material Symbols Outlined', '100 700', 1] // variable FILL 0-1 / wght 100-700
        ];
        for (const [fam, pesos, n] of esperado) {
            const bloques = (css.match(new RegExp("@font-face\\s*\\{[^}]*font-family:\\s*'" + fam + "'[^}]*\\}", 'g')) || []);
            expect([fam, bloques.length]).toEqual([fam, n]);
            for (const b of bloques) {
                expect([fam, (b.match(/font-weight:\s*([^;]+);/) || [])[1].trim()]).toEqual([fam, pesos]);
                expect([fam, b]).toEqual([fam, expect.stringContaining('font-display: swap')]);
                // Material Symbols va sin unicode-range (una sola pieza), igual que la servía Google;
                // las familias de texto traen el range de sus subconjuntos latin y latin-ext.
                if (fam !== 'Material Symbols Outlined') {
                    expect([fam, b]).toEqual([fam, expect.stringContaining('unicode-range')]);
                }
            }
        }
    });

    test('la regla de clase .material-symbols-outlined va con las métricas de siempre', () => {
        expect(css).toMatch(/\.material-symbols-outlined\s*\{[^}]*font-family:\s*'Material Symbols Outlined'/s);
        expect(css).toContain('font-size: 24px');
        expect(css).toContain("-webkit-font-feature-settings: 'liga'");
    });
});

describe('F2 — cada familia trae su licencia', () => {
    const CARPETAS = ['inter', 'plus-jakarta-sans', 'manrope', 'material-symbols'];
    test('LICENSE al lado de los woff2, con su texto de licencia', () => {
        for (const carpeta of CARPETAS) {
            const lic = path.join(ROOT, 'public', 'vendor', 'fonts', carpeta, 'LICENSE');
            expect([carpeta, fs.existsSync(lic)]).toEqual([carpeta, true]);
            const texto = fs.readFileSync(lic, 'utf8');
            const ok = carpeta === 'material-symbols'
                ? /Apache License/i.test(texto)      // Material Symbols NO es OFL: es Apache-2.0
                : /SIL Open Font License/i.test(texto);
            expect([carpeta, ok]).toEqual([carpeta, true]);
        }
    });
});

describe('F3 — los woff2 son exactamente los descargados o generados (md5)', () => {
    // Descarga 2026-12-29 de las hojas css2 con User-Agent de Chrome (Inter v21, Material Symbols v391);
    // los dos subconjuntos de Material Symbols se generaron aquí con fontTools (GSUB solo con las ligaduras
    // pedidas). Procedencia y detalle en public/vendor/README.md.
    const HUELLAS = {
        'inter/inter-variable-latin.woff2': '773c6eebe6f67fd0dc9d4eb8437f4762',
        'inter/inter-variable-latin-ext.woff2': '9513e5b33214e67878c03f80e724be16',
        'plus-jakarta-sans/plus-jakarta-sans-variable-latin.woff2': '7660bd9909fb097989b19471a75f1b7a',
        'plus-jakarta-sans/plus-jakarta-sans-variable-latin-ext.woff2': '341687eeeb6afd29502e2277d9762c7e',
        'manrope/manrope-800-latin.woff2': '3b71630c038f910300084164a79bcc42',
        'manrope/manrope-800-latin-ext.woff2': 'cc62c429b3aad00f40a08ab1c3c2cb5e',
        'material-symbols/material-symbols-outlined-pages.woff2': '0927c056526791ca6fbb0390251f3df6',
        'material-symbols/material-symbols-outlined-app.woff2': '71173b59689914474abe0a75f1ae05f3'
    };
    test('huella byte a byte', () => {
        for (const [rel, md5] of Object.entries(HUELLAS)) {
            const full = path.join(ROOT, 'public', 'vendor', 'fonts', rel);
            expect([rel, fs.existsSync(full)]).toEqual([rel, true]);
            const suma = crypto.createHash('md5').update(fs.readFileSync(full)).digest('hex');
            expect([rel, suma]).toEqual([rel, md5]);
        }
    });
});

describe('F4 — ninguna página HTML de public/ pide fuentes a Google', () => {
    test('fonts.googleapis.com y fonts.gstatic.com solo aparecen en comentarios (bloques retirados)', () => {
        const malas = [];
        for (const f of htmls) {
            const vivo = sinComentarios(fs.readFileSync(f, 'utf8'));
            if (/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(vivo)) malas.push(path.relative(ROOT, f));
        }
        expect(malas).toEqual([]);
    });
});

describe('F5 — las páginas que usan fuentes cargan /css/fonts.css', () => {
    // Las 12 que cargaban Inter + ticket.html (PJS/Manrope/Symbols) + registro.html (icono arreglado)
    const PAGINAS = ['landing.html', 'fortuna.html', 'fortuna-play.html', 'slot.html', 'slot-play.html',
                     'portal.html', 'trivia.html', 'trivia-play.html', 'wheel.html', 'quiz.html',
                     'raspa.html', 'raspa-play.html', 'ticket.html', 'registro.html'];
    test('todas tienen el link con query de versión', () => {
        for (const pag of PAGINAS) {
            const vivo = sinComentarios(fs.readFileSync(path.join(ROOT, 'public', 'html', 'pages', pag), 'utf8'));
            expect([pag, /<link[^>]*href="\/css\/fonts\.css\?v=[\d.]+"/.test(vivo)]).toEqual([pag, true]);
        }
    });
});

describe('F6 — el subconjunto de Material Symbols cubre las ligaduras que usan ticket y registro', () => {
    // Lista cerrada con la que se generó material-symbols-outlined-pages.woff2 (GSUB solo con estas).
    const LIGADURAS = ['download', 'error', 'event', 'location_on', 'share', 'shield_checked'];
    const FUENTES = ['public/html/pages/ticket.html', 'public/html/pages/registro.html', 'public/js/pages/ticket.js'];
    test('ningún icono nuevo se queda sin ligadura', () => {
        for (const rel of FUENTES) {
            const texto = sinComentarios(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
            const usados = [];
            const re = /class="[^"]*material-symbols[^"]*"[^>]*>([a-z_0-9]+)</gi;
            let m;
            while ((m = re.exec(texto)) !== null) usados.push(m[1]);
            for (const icono of [...new Set(usados)].sort()) {
                expect([rel, icono, LIGADURAS.includes(icono)]).toEqual([rel, icono, true]);
            }
        }
    });
});
