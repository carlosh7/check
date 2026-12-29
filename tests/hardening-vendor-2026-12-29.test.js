/**
 * Tests del paquete "librerías auto-alojadas y versionado sin huecos" — auditoría 2026-12-28
 * (hallazgo M6, paquete v12.44.858). Fija tres garantías:
 *
 *   M6a — SweetAlert2 (y jsPDF/autoTable, que se cargan bajo demanda) viven en public/vendor/
 *         con su licencia; ningún HTML servido ni JS del frontend los pide a un CDN. La copia
 *         JS de SweetAlert2 es la variante SIN CSS embebido (sweetalert2.min.js), que no
 *         inyecta <style> en línea (la CSP lo bloquea y ensuciaba la consola en cada prueba).
 *   M6b — toda referencia ?v= de los archivos servidos (HTML y JS del frontend) lleva la
 *         MISMA versión que package.json; el navegador no puede tratar un mismo módulo como
 *         dos distintos por una versión desactualizada.
 *   M6c — scripts/bump-version.js cubre TODAS esas referencias (incluidas public/js/i18n.js
 *         y public/js/modules/app-theme.js, que antes se cambiaban a mano) y tiene modo
 *         --dry-run que no escribe nada. Se demuestra con un bump REAL sobre una copia del
 *         proyecto en una carpeta temporal, nunca sobre el árbol de trabajo.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const VERSION = String(pkg.version);

// URLs de CDN de las librerías objetivo (SweetAlert2 + jsPDF/autoTable). Las de las páginas públicas y el lector de
// códigos (html5-qrcode, qrcode-generator, leaflet, quill, html2canvas) las vigila el hallazgo A27 en
// tests/hardening-qr-2026-12-29.test.js, que ya no deja cargar NADA de fuera salvo las fuentes de Google.
const CDN_PATTERNS = [
    /cdn\.jsdelivr\.net\/npm\/sweetalert2/,
    /cdn\.jsdelivr\.net\/npm\/jspdf/,
    /unpkg\.com\/sweetalert2/,
    /unpkg\.com\/jspdf/,
    /cdnjs\.cloudflare\.com\/.*sweetalert2/,
    /cdnjs\.cloudflare\.com\/.*jspdf/
];

function walk(dir, exts, acc) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'vendor') continue; // las copias vendor son locales por definición
            walk(full, exts, acc);
        } else if (exts.some(e => entry.name.endsWith(e))) {
            acc.push(full);
        }
    }
    return acc;
}

describe('M6a — librerías auto-alojadas en public/vendor con licencia', () => {
    const vendorFiles = [
        'public/vendor/sweetalert2/11.14.5/sweetalert2.min.js',
        'public/vendor/sweetalert2/11.14.5/sweetalert2.min.css',
        'public/vendor/jspdf/2.5.2/jspdf.umd.min.js',
        'public/vendor/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js'
    ];

    test('los ficheros vendor existen, no están vacíos y traen su licencia', () => {
        for (const rel of vendorFiles) {
            const full = path.join(root, rel);
            expect(fs.existsSync(full)).toBe(true);
            expect(fs.statSync(full).size).toBeGreaterThan(1000);
            const lic = fs.readdirSync(path.dirname(full))
                .find(f => /^LICENSE/i.test(f));
            expect(lic).toBeDefined();
            expect(fs.statSync(path.join(path.dirname(full), lic)).size).toBeGreaterThan(80);
        }
    });

    test('la variante JS de SweetAlert2 NO lleva el CSS embebido (no inyecta <style> en línea)', () => {
        const js = fs.readFileSync(path.join(root, 'public/vendor/sweetalert2/11.14.5/sweetalert2.min.js'), 'utf8');
        // El bundle "all" (el que servía el CDN por defecto) inyecta el CSS con createElement('style');
        // la variante normal va con el CSS aparte por <link>, que la CSP sí permite.
        expect(js).not.toMatch(/createElement\(['"]style['"]\)/);
        expect(js).not.toMatch(/sweetalert2\.all/);
    });
});

describe('M6a — ningún HTML/JS servido pide esas librerías a un CDN', () => {
    const served = [
        path.join(root, 'index.html'),
        ...walk(path.join(root, 'public', 'html'), ['.html'], []),
        ...walk(path.join(root, 'public', 'js'), ['.js'], [])
    ];

    test('cero referencias CDN a SweetAlert2/jsPDF/autoTable en el frontend', () => {
        const offenders = [];
        for (const file of served) {
            const text = fs.readFileSync(file, 'utf8');
            for (const pattern of CDN_PATTERNS) {
                if (pattern.test(text)) offenders.push(path.relative(root, file) + ' → ' + pattern);
            }
        }
        expect(offenders).toEqual([]);
    });
});

describe('M6b — todas las referencias ?v= servidas llevan la versión de package.json', () => {
    test('cero ?v= desfasados en HTML y JS del frontend', () => {
        const served = [
            path.join(root, 'index.html'),
            ...walk(path.join(root, 'public', 'html'), ['.html'], []),
            ...walk(path.join(root, 'public', 'js'), ['.js'], [])
        ];
        const stale = [];
        const re = /\?v=(\d+\.\d+\.\d+)/g;
        for (const file of served) {
            const text = fs.readFileSync(file, 'utf8');
            let m;
            while ((m = re.exec(text)) !== null) {
                if (m[1] !== VERSION) stale.push(path.relative(root, file) + ': ?v=' + m[1]);
            }
        }
        expect(stale).toEqual([]);
    });
});

describe('M6c — bump-version.js cubre TODAS las referencias (demostración real en copia temporal)', () => {
    // Copia mínima de lo que el script toca: nunca se ejecuta el bump sobre el árbol de trabajo.
    function makeSandbox(tag) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-bump-m6-' + tag + '-'));
        for (const rel of [
            'package.json',
            'index.html',
            'src/docs/swagger.js',
            'public/js/app.js',
            'public/js/i18n.js',
            'public/js/modules/app-theme.js',
            'public/html/app-shell.html'
        ]) {
            const src = path.join(root, rel);
            const dst = path.join(tmp, rel);
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
        }
        fs.mkdirSync(path.join(tmp, 'public/html/pages'), { recursive: true });
        for (const f of fs.readdirSync(path.join(root, 'public/html/pages'))) {
            if (f.endsWith('.html')) fs.copyFileSync(path.join(root, 'public/html/pages', f), path.join(tmp, 'public/html/pages', f));
        }
        fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
        fs.copyFileSync(path.join(root, 'scripts/bump-version.js'), path.join(tmp, 'scripts/bump-version.js'));
        return tmp;
    }

    test('un bump real actualiza también public/js/i18n.js y public/js/modules/app-theme.js', () => {
        const tmp = makeSandbox('real');
        execFileSync(process.execPath, [path.join(tmp, 'scripts/bump-version.js'), '12.44.999'], { cwd: tmp });
        expect(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).toContain('"version": "12.44.999"');
        expect(fs.readFileSync(path.join(tmp, 'public/js/i18n.js'), 'utf8')).toContain('?v=12.44.999');
        expect(fs.readFileSync(path.join(tmp, 'public/js/modules/app-theme.js'), 'utf8')).toContain('?v=12.44.999');
        // el resto de la cadena sigue intacta: el shell y una página también suben
        expect(fs.readFileSync(path.join(tmp, 'public/html/app-shell.html'), 'utf8')).toContain('?v=12.44.999');
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    test('el modo --dry-run reporta el conteo SIN escribir nada', () => {
        const tmp = makeSandbox('dry');
        const out = execFileSync(process.execPath, [path.join(tmp, 'scripts/bump-version.js'), '--dry-run'], { cwd: tmp, encoding: 'utf8' });
        // reporta los dos archivos que antes quedaban fuera
        expect(out).toMatch(/public\/js\/i18n\.js/);
        expect(out).toMatch(/public\/js\/modules\/app-theme\.js/);
        // y no ha tocado ni una sola referencia ni la versión
        expect(fs.readFileSync(path.join(tmp, 'package.json'), 'utf8')).toContain('"version": "' + VERSION + '"');
        expect(fs.readFileSync(path.join(tmp, 'public/js/i18n.js'), 'utf8')).toContain('?v=' + VERSION);
        expect(fs.readFileSync(path.join(tmp, 'public/js/modules/app-theme.js'), 'utf8')).toContain('?v=' + VERSION);
        fs.rmSync(tmp, { recursive: true, force: true });
    });
});
