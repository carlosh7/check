/**
 * Tests estáticos — auditoría 2026-12-28 (v12.44.856), paquete del frontend (app.js / app-shell.html).
 * Sin base de datos: lee ambos archivos como TEXTO y comprueba los enlaces por string que ESLint
 * no ve (data-call del HTML contra métodos del objeto App), como hace scripts/audit-page-functions.js
 * para las páginas.
 *
 * Fija:
 *   (i)   todo data-call="X" del shell tiene método X definido en App (salvo excepciones documentadas)
 *   (ii)  el botón "🗑 Borrar DB" (data-call="clearAttendanceDatabase") ya no existe en el shell (hallazgo A5)
 *   (iii) los métodos vivos de la auditoría M7 existen: approveUser, updateWizardSummary,
 *         saveEventFull, changeUserRole
 *   (iv)  los bloques HTML nuevos de la v12.44.856 no usan style=" / onclick= / <script en línea
 *         (la política de seguridad del sitio los bloquea)
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const shell = fs.readFileSync(path.join(ROOT, 'public', 'html', 'app-shell.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ¿Está definido NAME como método del objeto App / asignación sobre App / función global en app.js?
function isDefinedInApp(name) {
    const rx = escapeRe(name);
    const patterns = [
        // clave del objeto:   approveUser: async function …  |  updateWizardSummary: function …
        new RegExp('(^|[\\s{,;])' + rx + '\\s*:\\s*(async\\s*)?(function|\\(|[A-Za-z_$])'),
        // método abreviado:   async loadJsPDF() {  |  showView(viewName, …) {
        new RegExp('(^|\\n)\\s*(async\\s+)?' + rx + '\\s*\\([^)]*\\)\\s*\\{'),
        // asignación posterior:  App.clearAttendanceDatabase = …  |  window.App.switchConfigTab = …
        new RegExp('(App|window\\.App|window)\\s*\\.\\s*' + rx + '\\s*='),
        // declaración clásica:  function openLegalModal(key, title) { …
        new RegExp('function\\s+' + rx + '\\s*\\(')
    ];
    return patterns.some((re) => re.test(appJs));
}

describe('(i) cada data-call del shell apunta a un método definido en App', () => {
    // Excepciones documentadas (auditoría 2026-12-28): ninguna. Todos los data-call del shell se
    // resuelven contra definiciones de app.js (método del objeto App, asignación App.x / window.x,
    // o declaración function clásica).
    const EXCEPCIONES = [];

    const calls = [...shell.matchAll(/data-call="([A-Za-z0-9_$]+)"/g)].map((m) => m[1]);
    const unicos = [...new Set(calls)].sort();

    test('el shell tiene data-call que analizar (sanidad del propio test)', () => {
        expect(unicos.length).toBeGreaterThan(50);
    });

    test('ningún data-call apunta a un método inexistente', () => {
        const rotos = unicos.filter((n) => !EXCEPCIONES.includes(n) && !isDefinedInApp(n));
        expect(rotos).toEqual([]);
    });
});

describe('(ii) hallazgo A5: el botón "🗑 Borrar DB" salió del shell', () => {
    test('no queda ningún data-call="clearAttendanceDatabase" en el HTML', () => {
        expect(shell).not.toMatch(/data-call="clearAttendanceDatabase"/);
    });
    test('el método se conserva en app.js con aviso de retirado (regla: no borrar funciones)', () => {
        expect(appJs).toMatch(/App\.clearAttendanceDatabase\s*=/);
        expect(appJs).toMatch(/Retirado por seguridad/);
    });
});

describe('(iii) hallazgo M7: los métodos vivos llamados y no existentes ya existen', () => {
    test.each([
        ['approveUser', /(^|[\s{,;])approveUser\s*:\s*async\s+function/],
        ['updateWizardSummary', /(^|[\s{,;])updateWizardSummary\s*:\s*function/],
        ['saveEventFull', /(^|[\s{,;])saveEventFull\s*:\s*async\s+function/],
        ['changeUserRole', /(^|[\s{,;])changeUserRole\s*:\s*async\s+function/]
    ])('App.%s está definido', (nombre, re) => {
        expect(appJs).toMatch(re);
    });

    test('los 17 nombres del informe M7 tienen definición o quedaron documentados como código muerto', () => {
        const informe = ['approveUser', 'changeUserRole', 'closeMailView', 'closeTemplateEditor',
            'loadJsPDF', 'loadSystemUsers', 'loadUsers', 'processGuestCheckin', 'saveEventFull',
            'saveEventWithTemplate', 'showEventSelectorForCompany', 'showGroupSelector',
            'showLegalModal', 'switchTemplateEditorTab', 'updateMailingSummaryUI',
            'updateWizardSummary', '_formatFileSize'];
        // updateMailingSummaryUI es la única muerta demostrada (su única referencia ya estaba
        // comentada en el código desde antes de la auditoría) — no se implementa.
        const muertasPermitidas = ['updateMailingSummaryUI'];
        const sinDefinir = informe.filter((n) => !muertasPermitidas.includes(n) && !isDefinedInApp(n));
        expect(sinDefinir).toEqual([]);
        // y la muerta sigue documentada con nota de auditoría
        expect(appJs).toMatch(/updateMailingSummaryUI.*\/\//);
        expect(appJs).toMatch(/\/\/ v12\.44\.856 \(auditoría 2026-12-28\): única referencia de updateMailingSummaryUI/);
    });
});

describe('(iv) los bloques HTML nuevos de v12.44.856 no llevan estilos ni scripts en línea', () => {
    // Extrae las líneas entre el comentario de la v12.44.856 (inicio) y el marcador de fin.
    function seccion(inicio, fin) {
        const lines = shell.split('\n');
        const i = lines.findIndex((l) => l.includes(inicio));
        const j = lines.findIndex((l) => l.includes(fin));
        expect(i).toBeGreaterThan(-1);
        expect(j).toBeGreaterThan(i);
        return lines.slice(i, j).join('\n');
    }

    const bloquesNuevos = {
        'pestaña Pre-inscripciones (A3)': seccion(
            'v12.44.856 (auditoría 2026-12-28, A3): la pestaña era una carcasa',
            '<!-- CONTENIDO: MAILING -->'
        ),
        'tarjeta Revisión de registros en Ajustes (A3)': seccion(
            'v12.44.856 (auditoría 2026-12-28, A3): revisión de pre-inscripciones',
            '<!-- Información del Evento -->'
        ),
        'retiro del botón Borrar DB (A5)': seccion(
            'v12.44.856 (auditoría 2026-12-28, A5)',
            'btn-toggle-analytics'
        )
    };

    test.each(Object.entries(bloquesNuevos))('%s: sin style="/onclick=/<script en línea', (_nombre, html) => {
        expect(html).not.toMatch(/style="/);
        expect(html).not.toMatch(/onclick=/);
        expect(html).not.toMatch(/<script/i);
    });

    test('la pestaña nueva incluye filtros por estado y tbody conectado con app.js', () => {
        expect(bloquesNuevos['pestaña Pre-inscripciones (A3)']).toMatch(/data-call="setPreRegStatusFilter"/);
        expect(bloquesNuevos['pestaña Pre-inscripciones (A3)']).toMatch(/id="config-pre-reg-tbody"/);
    });

    test('el interruptor de pre-registraciones existe y carga/guarda por su id', () => {
        expect(shell).toMatch(/id="evs-pre-registration-enabled"/);
        expect(appJs).toMatch(/setCheck\('evs-pre-registration-enabled', ev\.pre_registration_enabled == 1\)/);
        expect(appJs).toMatch(/pre_registration_enabled:\s*getCheck\('evs-pre-registration-enabled'\) === true/);
    });
});
