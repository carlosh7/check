#!/usr/bin/env node
/**
 * bump-version.js — incrementa la versión y actualiza TODAS sus referencias de una vez.
 *
 * Uso:
 *   node scripts/bump-version.js             → sube el último dígito (12.44.845 → 12.44.846)
 *   node scripts/bump-version.js 12.44.900   → fija una versión concreta
 *   node scripts/bump-version.js --dry-run   → muestra qué tocaría, SIN escribir nada
 *
 * Nunca asume la versión: siempre la lee de package.json. Actualiza:
 *   - package.json
 *   - public/js/app.js            (constante VERSION e imports con ?v=)
 *   - public/js/i18n.js           (query del fetch de los JSON de idioma)
 *   - public/js/modules/app-theme.js (import de Theme.js?v=)
 *   - public/html/app-shell.html  (texto "Check Pro vX" y todos los ?v=)
 *   - index.html                  (todos los ?v= y el texto con la versión anterior)
 *   - public/html/pages/*.html    (etiquetas ?v= de scripts y hojas de estilo)
 *   - src/docs/swagger.js
 *   - barrido de seguridad: cualquier OTRO .js bajo public/js con referencias ?v=
 *
 * Motivo (auditoría 2026-11-25, G1): con el bump manual quedaban decenas de versiones distintas
 * de ?v= en el mismo archivo. El navegador trataba cada URL como un módulo distinto y cargaba
 * varias copias de State, Toast o Router, además de precargar direcciones que nadie usaba.
 * Motivo (auditoría 2026-12-28, M6): public/js/i18n.js y public/js/modules/app-theme.js quedaban
 * FUERA del script y se cambiaban a mano en cada versión (lo recordaba scripts/qa/README.md);
 * si se olvidaba una, el navegador tomaba el módulo por OTRO (Theme.js llegaba a cargarse dos
 * veces con ?v= distinto). Ahora están nombrados en la lista Y hay un barrido genérico que
 * alcanza cualquier ?v= futuro de public/js; el modo --dry-run permite auditar la cobertura
 * sin escribir nada (lo demuestra tests/hardening-vendor-2026-12-29.test.js).
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkgFile = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
const current = String(pkg.version);
const parsed = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
if (!parsed) {
    console.error('Versión con formato inesperado en package.json:', current);
    process.exit(1);
}
// v12.44.858 (auditoría 2026-12-28, M6): --dry-run puede venir en cualquier posición; la
// versión concreta sigue siendo el primer argumento que no sea la bandera.
const DRY_RUN = process.argv.slice(2).includes('--dry-run');
const versionArg = process.argv.slice(2).find(function (a) { return a !== '--dry-run'; });
const next = versionArg ? String(versionArg) : parsed[1] + '.' + parsed[2] + '.' + (Number(parsed[3]) + 1);
if (!/^\d+\.\d+\.\d+$/.test(next)) {
    console.error('Versión destino no válida (formato X.Y.Z):', next);
    process.exit(1);
}

const ANY = /\d+\.\d+\.\d+/g;
const QUERY = /\?v=\d+\.\d+\.\d+/g;
const rules = [
    ['public/js/app.js', [
        [/^const VERSION = '\d+\.\d+\.\d+';/m, "const VERSION = '" + next + "';"],
        [QUERY, '?v=' + next]
    ]],
    // v12.44.858 (auditoría 2026-12-28, M6): las dos referencias que antes quedaban fuera del
    // script y se cambiaban a mano en cada versión.
    ['public/js/i18n.js', [[QUERY, '?v=' + next]]],
    ['public/js/modules/app-theme.js', [[QUERY, '?v=' + next]]],
    ['public/html/app-shell.html', [
        [QUERY, '?v=' + next],
        [/Check Pro \d+\.\d+\.\d+/g, 'Check Pro ' + next],
        [/Check Pro v\d+\.\d+\.\d+/g, 'Check Pro v' + next]
    ]],
    ['index.html', [
        [QUERY, '?v=' + next],
        [new RegExp(current.replace(/\./g, '\\.'), 'g'), next]
    ]],
    ['src/docs/swagger.js', [
        [/version: '\d+\.\d+\.\d+'/g, "version: '" + next + "'"]
    ]]
];
for (const page of fs.readdirSync(path.join(root, 'public/html/pages')).filter(f => f.endsWith('.html'))) {
    rules.push(['public/html/pages/' + page, [[QUERY, '?v=' + next]]]);
}

let total = 0;
for (const [rel, list] of rules) {
    const file = path.join(root, rel);
    let text = fs.readFileSync(file, 'utf8');
    let count = 0;
    for (const [pattern, replacement] of list) {
        text = text.replace(pattern, function () { count++; return replacement; });
    }
    // v12.44.858 (auditoría 2026-12-28, M6): con --dry-run se calcula y reporta lo mismo pero
    // nada se escribe, así se audita la cobertura del bump sin mover la versión del árbol.
    if (count > 0 && !DRY_RUN) fs.writeFileSync(file, text);
    total += count;
    console.log(String(count).padStart(5) + '  ' + rel);
}

// v12.44.858 (auditoría 2026-12-28, M6): barrido de seguridad — cualquier otro .js servido bajo
// public/js con una referencia ?v= que ninguna regla anterior haya cubierto. La lista de arriba
// sigue mandando (aquí solo quedan ficheros nuevos futuros); el patrón exacto "?v=X.Y.Z" solo
// puede ser una versión de la app, así que el reemplazo no puede colarse en otra cadena.
const ruledFiles = new Set(rules.map(function (r) { return r[0]; }));
function sweepJs(dir) {
    let swept = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { swept += sweepJs(full); continue; }
        if (!entry.name.endsWith('.js')) continue;
        const rel = path.relative(root, full).split(path.sep).join('/');
        if (ruledFiles.has(rel)) continue;
        let text = fs.readFileSync(full, 'utf8');
        let count = 0;
        text = text.replace(QUERY, function () { count++; return '?v=' + next; });
        if (count > 0) {
            if (!DRY_RUN) fs.writeFileSync(full, text);
            total += count;
            swept += count;
            console.log(String(count).padStart(5) + '  ' + rel + '   (barrido public/js)');
        }
    }
    return swept;
}
sweepJs(path.join(root, 'public/js'));

// v12.44.858 (auditoría 2026-12-28, M6): la versión de package.json solo sube en modo real.
if (!DRY_RUN) {
    fs.writeFileSync(pkgFile, fs.readFileSync(pkgFile, 'utf8').replace('"version": "' + current + '"', '"version": "' + next + '"'));
}
console.log('Versión ' + current + ' → ' + next + ' (' + total + ' referencias actualizadas)'
    + (DRY_RUN ? ' — SIMULACIÓN --dry-run: nada escrito' : ''));
