/**
 * Fase 4 (hardening frontal) de la auditoría integral — v12.44.859. Prueba estática sobre los
 * archivos servidos (mismo enfoque que tests/hardening-qr-2026-12-29.test.js). Lo que fija:
 *
 *   F4-1  app-shell.html: ningún atributo id= sin comilla de apertura (los botones «Guardar
 *         Política/Términos» eran invisibles para cl(): su id real en el DOM acababa en comilla)
 *   F4-2  existen los anclas del arreglo: btn-save-policy, btn-save-terms, btn-config-show-qr,
 *         qr-display, modal-qr y btn-download-qr
 *   F4-3  btn-create-survey tiene UN solo camino (el builder por data-call; no también el modal
 *         de una pregunta por enlace directo)
 *   F4-4  sys-nav-db tiene UN solo camino (el data-act de la fila; no también el enlace directo)
 *   F4-5  los 10 casos muertos del dispatcher data-action no vuelven a estar activos
 *   F4-6  lecturas y formularios muertos jubilados: ev-email-template en saveEventShort,
 *         check-show-legal-login, sf('create-event-form') y sf('public-reg-form')
 *   F4-7  la casilla ev-has-own-db ya no está activa (base propia por evento obligatoria) y en su
 *         lugar queda la línea informativa
 *   F4-8  el panel pide la ruta REAL de etiquetas de invitados (GET /api/guests/:eventId/tags,
 *         que sirve intelligence.routes.js montado en /api sin prefijo propio)
 *   F4-9  los legales se guardan y se leen por la misma puerta: saveLegalText usa PUT /settings/legal
 *         (claves legal_policy/legal_terms) y tras guardar recarga la vista
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP_SHELL = fs.readFileSync(path.join(ROOT, 'public/html/app-shell.html'), 'utf8');
const APP_JS = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');

/** Quita los comentarios: lo que está comentado es documentación (bloques retirados), no código en marcha. */
function sinComentarios(texto) {
    return texto.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

const shellActivo = sinComentarios(APP_SHELL);
const appActivo = sinComentarios(APP_JS);

describe('F4-1 — ningún id= sin comilla de apertura en app-shell.html', () => {
    test('todos los atributos id= están correctamente entrecomillados', () => {
        const malos = [];
        for (const [i, linea] of shellActivo.split('\n').entries()) {
            // id= seguido de algo que no es comilla, y el «valor» acaba en comilla: falta la de apertura
            const re = /\bid\s*=\s*([^"'>\s][^\s>]*["'])/g;
            let m;
            while ((m = re.exec(linea)) !== null) malos.push(`línea ${i + 1}: id=${m[1]}`);
        }
        expect(malos).toEqual([]);
    });
});

describe('F4-2 — las anclas del arreglo existen y están activas', () => {
    test.each([
        'btn-save-policy',
        'btn-save-terms',
        'btn-config-show-qr',
        'qr-display',
        'modal-qr',
        'btn-download-qr'
    ])('id "%s" presente en app-shell.html activo', (id) => {
        expect(shellActivo).toContain(`id="${id}"`);
    });

    test('el modal de QR se cierra con su botón y la descarga está enlazada', () => {
        expect(appActivo).toMatch(/cl\('btn-close-qr'/);
        expect(appActivo).toMatch(/cl\('btn-download-qr'/);
    });
});

describe('F4-3 — btn-create-survey: un solo camino', () => {
    test('el builder por data-call en el HTML o el enlace directo en app.js, no ambos', () => {
        const boton = shellActivo.split('\n').find(l => l.includes('id="btn-create-survey"')) || '';
        const viaHtml = /data-call="openSurveyBuilder"/.test(boton) ? 1 : 0;
        const viaJs = /cl\('btn-create-survey'/.test(appActivo) ? 1 : 0;
        expect({ viaHtml, viaJs, total: viaHtml + viaJs }).toEqual({ viaHtml: 1, viaJs: 0, total: 1 });
    });
});

describe('F4-4 — sys-nav-db: un solo camino', () => {
    test('el data-act de la fila de pestañas o el enlace directo, no ambos', () => {
        const boton = shellActivo.split('\n').find(l => l.includes('id="sys-nav-db"')) || '';
        const viaHtml = /data-call="switchSystemTab"/.test(boton) ? 1 : 0;
        const viaJs = /cl\('sys-nav-db'/.test(appActivo) ? 1 : 0;
        expect({ viaHtml, viaJs, total: viaHtml + viaJs }).toEqual({ viaHtml: 1, viaJs: 0, total: 1 });
    });
});

describe('F4-5 — los casos muertos del dispatcher data-action no vuelven', () => {
    // Ninguno de estos data-action lo genera plantilla alguna del repo (verificado 2026-12-30) y
    // ninguno tenía método detrás: el clic no hacía nada o reventaba en silencio.
    const CASOS_MUERTOS = [
        'insertVariable',
        'removeUserGroup',
        'assignUserGroupFromSelector',
        'editAccount',
        'deleteAccount',
        'testAccountSMTP',
        'viewMailDetail',
        'showTemplateEditor',
        'showTicket',
        'editGuest'
    ];

    test.each(CASOS_MUERTOS)('case \'%s\' sin código activo en app.js', (caso) => {
        expect(appActivo).not.toContain(`case '${caso}'`);
    });
});

describe('F4-6 — lecturas y formularios muertos jubilados', () => {
    test('saveEventShort ya no lee #ev-email-template ni llama a saveEventWithTemplate', () => {
        expect(appActivo).not.toMatch(/querySelector\('#ev-email-template'\)/);
        expect(appActivo).not.toMatch(/await\s+App\.saveEventWithTemplate\(/);
    });

    test('el conmutador check-show-legal-login ya no se lee', () => {
        expect(appActivo).not.toContain('check-show-legal-login');
    });

    test('los sf() de formularios inexistentes ya no están', () => {
        expect(appActivo).not.toContain("sf('create-event-form'");
        expect(appActivo).not.toContain("sf('public-reg-form'");
    });
});

describe('F4-7 — la casilla ev-has-own-db ya no está activa', () => {
    test('fuera del formulario y con la línea informativa en su lugar', () => {
        expect(shellActivo).not.toContain('ev-has-own-db');
        expect(shellActivo).toContain('Cada evento guarda sus datos en su propia base de datos');
    });
});

describe('F4-8 — la ruta de etiquetas de invitados que se pide existe', () => {
    test('GET /api/guests/:eventId/tags (sin el prefijo /intelligence que respondía 404)', () => {
        expect(appActivo).not.toContain('/intelligence/guests/');
        expect(appActivo).toContain("/guests/' + eId + '/tags'");
    });
});

describe('F4-9 — legales: guardar y leer por la misma puerta', () => {
    test('saveLegalText usa PUT /settings/legal y tras guardar recarga la vista', () => {
        const cuerpo = appActivo.match(/saveLegalText: async function\(type\) \{[\s\S]*?\n\s{4}\},/);
        expect(cuerpo).not.toBeNull();
        expect(cuerpo[0]).toContain("'/settings/legal'");
        expect(cuerpo[0]).toMatch(/method:\s*'PUT'/);
        expect(cuerpo[0]).toContain('loadLegalTexts');
    });

    test('la carga del editor lee las claves que escribe el guardado (legal_policy/legal_terms)', () => {
        expect(appActivo).toContain('legal_policy');
        expect(appActivo).toContain('legal_terms');
    });
});
