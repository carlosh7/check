/**
 * v12.44.864 (auditoría 2026-12-28, A42): las importaciones ENTRE módulos del navegador llevan el
 * número de versión, igual que las etiquetas <script> del HTML.
 *
 * Por qué: los archivos de /js se cachean un día (navegador y Cloudflare). Si un módulo se importa
 * por una ruta fija («./src/frontend/utils.js») y en una versión nueva ese módulo gana una
 * exportación, el navegador puede recibir el app.js NUEVO (pedida con ?v=) y el utils.js VIEJO
 * (de la caché): el enlace de módulos falla con «does not provide an export named…» y el panel no
 * arranca. Ocurrió en producción con la v12.44.863. Con «?v=<versión>» cada versión estrena
 * direcciones nuevas y no puede haber mezcla de versiones en el grafo de módulos.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(RAIZ, 'package.json'), 'utf8')).version;
const DIR_JS = path.join(RAIZ, 'public', 'js');

function listarJs(dir, acc = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (e.name !== 'vendor') listarJs(p, acc); } else if (p.endsWith('.js')) acc.push(p);
    }
    return acc;
}

/** Importaciones relativas (empiezan por punto) de un archivo: estáticas y dinámicas. */
function importaciones(texto) {
    const sal = [];
    for (const m of texto.matchAll(/\bfrom\s+(['"])(\.{1,2}\/[^'"\n]+?)\1/g)) sal.push(m[2]);
    for (const m of texto.matchAll(/\bimport\s+(['"])(\.{1,2}\/[^'"\n]+?)\1/g)) sal.push(m[2]);
    for (const m of texto.matchAll(/\bimport\(\s*(['"])(\.{1,2}\/[^'"\n]+?)\1/g)) sal.push(m[2]);
    return sal;
}

describe('A42 (v12.44.864): las importaciones entre módulos llevan la versión', () => {
    const archivos = listarJs(DIR_JS);

    test('1. ninguna importación relativa entre módulos propios queda sin versión', () => {
        const sinVersion = [];
        for (const f of archivos) {
            for (const spec of importaciones(fs.readFileSync(f, 'utf8'))) {
                if (!/\?v=\d+\.\d+\.\d+$/.test(spec)) sinVersion.push(path.relative(RAIZ, f) + ' → ' + spec);
            }
        }
        expect(sinVersion).toEqual([]);
    });

    test('2. la versión de cada importación es la de package.json (el bump las mantiene al día)', () => {
        const desfasadas = [];
        for (const f of archivos) {
            for (const spec of importaciones(fs.readFileSync(f, 'utf8'))) {
                const m = /\?v=(\d+\.\d+\.\d+)$/.exec(spec);
                if (m && m[1] !== VERSION) desfasadas.push(path.relative(RAIZ, f) + ' → ' + spec + ' (paquete ' + VERSION + ')');
            }
        }
        expect(desfasadas).toEqual([]);
    });

    test('3. el archivo que exporta fechaDeEvento se importa siempre con la misma dirección (una sola instancia en el navegador)', () => {
        const urls = new Set();
        for (const f of archivos) {
            for (const spec of importaciones(fs.readFileSync(f, 'utf8'))) {
                if (/frontend\/utils\.js\?v=/.test(spec)) {
                    urls.add(path.posix.normalize(path.posix.join(path.posix.dirname('/js/' + path.relative(DIR_JS, f).split(path.sep).join('/')), spec)));
                }
            }
        }
        expect(urls.size).toBe(1);
        expect([...urls][0]).toBe('/js/src/frontend/utils.js?v=' + VERSION);
    });

    test('4. el app.js que carga el HTML también va con la versión (no puede mezclarse con módulos sin ella)', () => {
        const html = fs.readFileSync(path.join(RAIZ, 'index.html'), 'utf8') + fs.readFileSync(path.join(RAIZ, 'public', 'html', 'app-shell.html'), 'utf8');
        expect(html).toContain('app.js?v=' + VERSION);
        expect(html).not.toMatch(/["']\/?js\/app\.js["']/);
    });

    test('5. la utilidad que más cambia se sirve con caché de un día: por eso la versión es obligatoria', () => {
        // Documenta la condición que hace necesario el arreglo: /js se cachea 1 día en el servidor.
        const server = fs.readFileSync(path.join(RAIZ, 'server.js'), 'utf8');
        expect(server).toMatch(/app\.use\('\/js',\s*express\.static\([\s\S]{0,200}?maxAge:\s*'1d'/);
    });
});
