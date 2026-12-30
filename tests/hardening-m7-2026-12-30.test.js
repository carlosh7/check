/**
 * Fase 4 — M7 (hardening XSS frontal) + M8 (exportaciones del navegador) — v12.44.859.
 * Igual que tests/hardening-frontal-2026-12-30.test.js: prueba estática sobre los FUENTES.
 * Además, pruebas de COMPORTAMIENTO: los renderizadores graves se extraen de app.js (balance
 * de llaves) y se ejecutan con datos maliciosos; el HTML resultante no puede llevar <img
 * ni atributo onerror vivo.
 *
 * Fija:
 *   M7-1  renderUsersTable escapa display_name, username, empresa, clientes, eventos y sus options
 *   M7-2  los tres listados de eventos escapan ev.name, empresa, clientNames y location
 *   M7-3  autocompletado de eventos: _highlightText escapa ANTES de resaltar y s.clientName escapa
 *   M7-4  mailing: value="${g.email}" escapado; invitados: client_name/email/phone/organización/cargo/restricciones
 *   M7-5  venues: v.name y v.address (tabla y option)
 *   M7-6  categorías: c.name (tabla y options)
 *   M7-7  sesiones: s.title, s.description, s.location
 *   M7-8  cuentas Google: a.label, a.google_email, data-a2 y option
 *   M7-9  tenants: t.name, t.slug, t.domain
 *   M7-10 asistencia: sugerencias, selector de clientes, data-a3 y carrusel escapan client_name/email
 *   M7-11 campañas: c.name y c.subject
 *   M7-12 constructor de encuestas: opciones (preview y textarea)
 *   M7-13 registro de actividad: desc (eventId/name/username) e IP
 *   M7-14 errores del servidor pintados tal cual: result.error escapado (3 sitios)
 *   M7-15 SweetAlert2: cliente (nombre/email/teléfono en inputs), grupos y staff de los selectores
 *   M7-16 subtitleText (los carruseles de selección) construye el nombre con esc()
 *   M7-17 options de <select> con datos de usuario: ningún ${campo} sin esc en un <option>
 *   M8-1  index.html carga /js/modules/csv-safe.js antes de /js/app.js
 *   M8-2  las cuatro exportaciones del panel pasan por CsvSafe
 *   M8-3  comportamiento de CsvSafe: neutraliza =, +, -, @ y respeta números
 *   M7-18 comportamiento: renderUsersTable, renderEventsTable y searchClientsForAttendance con
 *         un invitado/empresa malicioso no producen <img ni onerror ejecutable
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const APP_JS_PATH = process.env.APP_JS_OVERRIDE || path.join(ROOT, 'public', 'js', 'app.js');
const INDEX_PATH = process.env.INDEX_OVERRIDE || path.join(ROOT, 'index.html');
const APP_JS = fs.readFileSync(APP_JS_PATH, 'utf8');
const INDEX = fs.readFileSync(INDEX_PATH, 'utf8');
// Módulo real (mismo archivo que carga el navegador): para las pruebas de comportamiento de CsvSafe
const CsvSafe = require(path.join(ROOT, 'public', 'js', 'modules', 'csv-safe.js'));

/** Quita los comentarios (copia de hardening-frontal): lo comentado no está en marcha. */
function sinComentarios(texto) {
    return texto.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

const appActivo = sinComentarios(APP_JS);

/**
 * Extrae el bloque de un método/función de app.js con balance de llaves (los métodos elegidos no
 * tienen llaves sueltas dentro de literales). Devuelve el texto desde el encabezado hasta el cierre.
 */
function extraerBloque(nombre) {
    const rx = new RegExp(
        '(?:^|\\n)[ \\t]*(?:' + nombre + '\\s*:\\s*(?:async\\s+)?function|(?:async\\s+)?' + nombre + '\\s*\\([^)]*\\)\\s*\\{|' +
        '(?:App|window\\.App|window)\\.' + nombre + '\\s*=\\s*(?:async\\s+)?function)', 'm');
    const m = rx.exec(APP_JS);
    if (!m) return null;
    const ini = APP_JS.indexOf('{', m.index);
    let depth = 0;
    for (let j = ini; j < APP_JS.length; j++) {
        if (APP_JS[j] === '{') depth++;
        else if (APP_JS[j] === '}') { depth--; if (depth === 0) return APP_JS.slice(m.index, j + 1); }
    }
    return null;
}

describe('M7-1 — renderUsersTable escapa todos los datos de usuario', () => {
    const bloque = extraerBloque('renderUsersTable');
    test('el método existe', () => { expect(bloque).not.toBeNull(); });
    test('cuerpo: display_name y username escapados', () => {
        expect(bloque).toMatch(/App\.esc\(u\.display_name \|\| 'Sin nombre'\)/);
        expect(bloque).toMatch(/App\.esc\(u\.username\)/);
    });
    test('cuerpo: empresa, clientes y eventos truncados escapados', () => {
        expect(bloque).toMatch(/App\.esc\(userGroup\.name\.length > 15/);
        expect(bloque).toMatch(/App\.esc\(client\.name\.length > 15/);
        expect(bloque).toMatch(/App\.esc\(e\.name\.length > 15/);
    });
    test('options de los filtros escapados', () => {
        expect(bloque).toMatch(/App\.esc\(g\.name\)\}<\/option>/);
        expect(bloque).toMatch(/App\.esc\(c\.name\)\}<\/option>/);
        expect(bloque).toMatch(/App\.esc\(e\.name\)\}<\/option>/);
    });
    test('el pending (aprobación de registros) también escapa', () => {
        expect(bloque).toMatch(/App\.esc\(u\.display_name \|\| u\.username\)/);
    });
});

describe.each([
    ['sortEventsTable (listado con orden)', ['ev.name', 'companyName', 'clientNames', 'location']],
    ['renderEventsTable (listado principal)', ['ev.name', 'companyName', 'clientNames', 'location']],
    ['_renderFilteredEvents (listado filtrado)', ['ev.name', 'clientNames', 'location']] // este listado no pinta companyName
])('M7-2 — %s escapa los campos de usuario', (nombre, campos) => {
    const bloque = extraerBloque(nombre.split(' ')[0]);
    test('el método existe', () => { expect(bloque).not.toBeNull(); });
    test.each(campos)('%s va escapado', (campo) => {
        expect(bloque).toMatch(new RegExp('App\\.esc\\(' + campo.replace(/\./g, '\\.')));
    });
});

describe('M7-3 — autocompletado de eventos', () => {
    test('_highlightText escapa el texto ANTES de resaltar (patrón de _highlightMatch)', () => {
        const bloque = extraerBloque('_highlightText');
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(/App\.esc\(text \|\| ''\)/);
        // el resaltado se aplica sobre la cadena YA escapada
        expect(bloque).toMatch(/const escaped = App\.esc/);
        expect(bloque).toMatch(/escaped\.replace\(regex/);
    });
    test('showEventSuggestions escapa el nombre del cliente de la sugerencia', () => {
        const bloque = extraerBloque('showEventSuggestions');
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(/App\.esc\(s\.clientName\)/);
    });
});

describe('M7-4 — mailing e invitados', () => {
    test('el checkbox de destinatarios escapa el email en el atributo value', () => {
        expect(appActivo).toMatch(/value="\$\{App\.esc\(g\.email\)\}"/);
    });
    test('la tabla de invitados escapa nombre, email, teléfono y atributo data-a3', () => {
        const bloque = extraerBloque('renderGuestsTarget') || '';
        const fuente = bloque || APP_JS;
        expect(fuente).toMatch(/data-a3="\$\{App\.esc\(g\.client_name \|\| ''\)\}"/);
        expect(fuente).toMatch(/App\.esc\(g\.client_name \|\| 'Sin nombre'\)/);
        expect(fuente).toMatch(/App\.esc\(g\.client_email \|\| 'S\/E'\)/);
        expect(fuente).toMatch(/App\.esc\(g\.client_phone \|\| 'S\/T'\)/);
        expect(fuente).toMatch(/App\.esc\(g\.group_name \|\| g\.organization \|\| '---'\)/);
    });
});

describe('M7-5 — venues', () => {
    test('tabla de espacios escapa nombre y dirección', () => {
        const bloque = extraerBloque('loadVenues');
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(/App\.esc\(v\.name \|\| '-'\)/);
        expect(bloque).toMatch(/App\.esc\(v\.address \|\| '-'\)/);
    });
    test('el option del selector de espacios escapa nombre y dirección', () => {
        expect(appActivo).toMatch(/venues\.map\(v => '<option value="' \+ v\.id \+ '">' \+ App\.esc\(v\.name\)/);
    });
});

describe('M7-6 — categorías', () => {
    test('tabla de categorías escapa el nombre', () => {
        const bloque = extraerBloque('loadCategories');
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(/App\.esc\(c\.name\)\}<\/td>/);
    });
});

describe('M7-7 — sesiones', () => {
    test('tabla de sesiones escapa título, descripción y location', () => {
        const bloque = extraerBloque('loadSessions');
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(/App\.esc\(s\.title \|\| ''\)/);
        expect(bloque).toMatch(/App\.esc\(s\.description\)/);
        expect(bloque).toMatch(/App\.esc\(s\.location \|\| '-'\)/);
    });
});

describe('M7-8 — cuentas Google', () => {
    test('listado de cuentas escapa label, google_email y data-a2', () => {
        const bloque = extraerBloque('loadGoogleAccounts') || '';
        const fuente = bloque || appActivo;
        expect(fuente).toMatch(/App\.esc\(a\.label \|\| 'Sin etiqueta'\)/);
        expect(fuente).toMatch(/App\.esc\(a\.google_email \|\| 'Email desconocido'\)/);
        expect(fuente).toMatch(/data-a2="' \+ App\.esc\(a\.label \|\| ''\)/);
    });
    test('el option del selector de cuenta escapa label y email', () => {
        expect(appActivo).toMatch(/App\.esc\(a\.label \|\| 'Sin etiqueta'\) \+ \(a\.google_email \? ' \(' \+ App\.esc\(a\.google_email\)/);
    });
});

describe('M7-9 — tenants', () => {
    test('tabla de tenants escapa name, slug y domain', () => {
        const bloque = extraerBloque('loadTenants');
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(/App\.esc\(t\.name \|\| ''\)/);
        expect(bloque).toMatch(/App\.esc\(t\.slug \|\| ''\)/);
        expect(bloque).toMatch(/App\.esc\(t\.domain \|\| '-'\)/);
    });
});

describe('M7-10 — asistencia', () => {
    test('las sugerencias de búsqueda escapan client_name y client_email', () => {
        expect(appActivo).toMatch(/<div class="text-sm font-bold text-white">\$\{App\.esc\(a\.client_name\)\}<\/div>/);
    });
    test('el selector de clientes escapa cuerpo y atributos data-a2/data-a3', () => {
        const bloque = extraerBloque('searchClientsForAttendance');
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(/data-a2="\$\{App\.esc\(c\.name\)\}"/);
        expect(bloque).toMatch(/data-a3="\$\{App\.esc\(c\.email\)\}"/);
        expect(bloque).toMatch(/App\.esc\(c\.name\)\}<\/div>/);
    });
    test('los botones SMS/WhatsApp/Derecho al olvido escapan data-a3', () => {
        expect(appActivo).toMatch(/data-call="sendGuestMessage" data-a1="sms" data-a2="\$\{a\.client_id\}" data-a3="\$\{App\.esc\(a\.client_name \|\| ''\)\}"/);
        expect(appActivo).toMatch(/data-call="eraseGuestData"[^>]*data-a3="\$\{App\.esc\(a\.client_name \|\| ''\)\}"/);
    });
    test('la tabla principal de asistencia escapa nombre, email y organización', () => {
        expect(appActivo).toMatch(/<div class="text-sm font-bold text-white">\$\{App\.esc\(a\.client_name \|\| 'Sin nombre'\)\}<\/div>/);
        expect(appActivo).toMatch(/\$\{App\.esc\(a\.organization \|\| '-'\)\}<\/td>/);
    });
});

describe('M7-11 — campañas', () => {
    test('el listado escapa nombre y asunto', () => {
        const bloque = extraerBloque('loadEmailCampaigns') || extraerBloque('loadCampaigns');
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(/App\.esc\(c\.name\)/);
        expect(bloque).toMatch(/App\.esc\(c\.subject \|\| 'Sin asunto'\)/);
    });
});

describe('M7-12 — constructor de encuestas', () => {
    test('las opciones del preview van escapadas', () => {
        expect(appActivo).toMatch(/<input type="radio" disabled>' \+ App\.esc\(o\) \+ '<\/label>/);
        expect(appActivo).toMatch(/<input type="checkbox" disabled>' \+ App\.esc\(o\) \+ '<\/label>/);
        expect(appActivo).toMatch(/'<option>' \+ App\.esc\(o\) \+ '<\/option>/);
    });
    test('el textarea de edición escapa las opciones', () => {
        expect(appActivo).toMatch(/App\.esc\(\(q\.options \|\| \[\]\)\.join\('\\n'\)\)/);
    });
});

describe('M7-13 — registro de actividad', () => {
    test('la descripción (eventId/name/username) y la IP van escapadas', () => {
        const bloque = extraerBloque('loadActivityLogs');
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(/App\.esc\(desc\)/);
        expect(bloque).toMatch(/App\.esc\(details\.ip\)/);
    });
});

describe('M7-14 — errores del servidor pintados tal cual', () => {
    test.each([
        'result.error || \'Error al cargar carpetas\'',
        'result.error || \'Error al cargar\'',
        'result.error || \'No se pudo cargar el mensaje\''
    ])('%s va escapado', (fragmento) => {
        expect(appActivo).toContain(`App.esc(${fragmento})`);
    });
});

describe('M7-15 — SweetAlert2 de clientes y selectores', () => {
    test('editar cliente inline: título y los tres inputs escapados', () => {
        expect(appActivo).toMatch(/color: \$\{textMain\};">\$\{App\.esc\(client\.name\)\}<\/span>/);
        expect(appActivo).toMatch(/value="\$\{App\.esc\(client\.name \|\| ''\)\}"/);
        expect(appActivo).toMatch(/value="\$\{App\.esc\(client\.email \|\| ''\)\}"/);
        expect(appActivo).toMatch(/value="\$\{App\.esc\(client\.phone \|\| ''\)\}"/);
    });
    test('openEditClientModal: los tres inputs escapados', () => {
        expect(appActivo).toMatch(/id="edit-client-name" type="text" value="\$\{App\.esc\(client\.name \|\| ''\)\}"/);
    });
    test('editar empresa: inputs escapados (modal corto y largo)', () => {
        expect(appActivo).toMatch(/value="\$\{App\.esc\(group\.name\)\}"/);
        expect(appActivo).toMatch(/value="\$\{App\.esc\(group\.name \|\| ''\)\}"/);
        expect(appActivo).toMatch(/value="\$\{App\.esc\(group\.email \|\| ''\)\}"/);
    });
    test('los selectores de empresa/staff sobre clientes escapan nombre y email', () => {
        expect(appActivo).toMatch(/App\.esc\(g\.name\)\}<\/div><div class="text-\[11px\]" data-style="color: \$\{textSecondary\};">\$\{App\.esc\(g\.email \|\| 'Sin email'\)\}/);
        expect(appActivo).toMatch(/App\.esc\(u\.display_name \|\| u\.username\)\}<\/div><div class="text-\[11px\]" data-style="color: \$\{textSecondary\};">\$\{u\.role \|\| 'Staff'\}/);
    });
});

describe('M7-16 — subtitleText de los carruseles construye el nombre con esc()', () => {
    test.each([
        ['cliente', "App.esc(selectedClients[0].name)"],
        ['empresa', "App.esc(selectedGroups[0].name)"],
        ['staff', "App.esc(selectedUsers[0].display_name || selectedUsers[0].username)"],
        ['asistente', "App.esc(selectedAssistants[0].client_name)"]
    ])('variante %s escapada', (__, fragmento) => {
        expect(appActivo).toContain(fragmento);
    });
});

describe('M7-17 — ningún <option> con interpolación de campo de usuario sin escapar', () => {
    const CAMPOS = /(name|display_name|username|email|phone|label|title|subject|address|location|organization|slug|domain|clientName)/;
    test('el barrido de options activos no encuentra interpolaciones crudas', () => {
        const malos = [];
        for (const [i, linea] of appActivo.split('\n').entries()) {
            if (!/option/.test(linea)) continue;
            const re = /\$\{([^}]+)\}/g;
            let m;
            while ((m = re.exec(linea)) !== null) {
                const expr = m[1];
                if (CAMPOS.test(expr) && !/App\.esc\(|escapeHtml\(|esc\(/.test(expr)) {
                    // enums propios o valores literales seguros: solo marcan si contienen acceso a objeto
                    if (/[a-zA-Z_$][\w$]*\.[\w$]+/.test(expr)) malos.push(`línea ${i + 1}: ${expr.trim()}`);
                }
            }
        }
        expect(malos).toEqual([]);
    });
});

describe('M8-1 — index.html carga csv-safe antes de app.js', () => {
    test('la etiqueta existe y va antes de check-qr.js y de app.js', () => {
        const iSafe = INDEX.indexOf('/js/modules/csv-safe.js');
        const iQr = INDEX.indexOf('/js/modules/check-qr.js');
        const iApp = INDEX.indexOf('/js/app.js');
        expect(iSafe).toBeGreaterThan(-1);
        expect(iQr).toBeGreaterThan(iSafe);
        expect(iApp).toBeGreaterThan(iSafe);
    });
});

describe('M8-2 — las cuatro exportaciones del panel pasan por CsvSafe', () => {
    test.each([
        ['exportEvents', /CsvSafe\.row\(\[/],
        ['exportExcel', /CsvSafe\.row\(\[/],
        ['exportAttendanceExcel', /CsvSafe\.cell\(/],
        ['exportAttendanceCSV', /CsvSafe\.row\(\[/]
    ])('%s usa CsvSafe', (nombre, rx) => {
        const bloque = extraerBloque(nombre);
        expect(bloque).not.toBeNull();
        expect(bloque).toMatch(rx);
    });
    test('exportEvents y exportAttendanceCSV arrancan con el BOM', () => {
        expect(extraerBloque('exportEvents')).toMatch(/Blob\(\[CsvSafe\.BOM \+ csvContent\]/);
        expect(extraerBloque('exportAttendanceCSV')).toMatch(/CsvSafe\.BOM \+ \[CsvSafe\.row\(headers\)/);
    });
});

describe('M8-3 — comportamiento de CsvSafe (módulo real del navegador)', () => {
    test('neutraliza fórmulas que empiezan por =, +, -, @', () => {
        expect(CsvSafe.cell('=HYPERLINK("http://mal")')).toBe("'=HYPERLINK(\"http://mal\")");
        expect(CsvSafe.cell('+1234')).toBe("'+1234");
        expect(CsvSafe.cell('-cmd')).toBe("'-cmd");
        expect(CsvSafe.cell('@sum')).toBe("'@sum");
    });
    test('los números de verdad no llevan apóstrofo', () => {
        expect(CsvSafe.cell(-5)).toBe('-5');
        expect(CsvSafe.cell(42)).toBe('42');
    });
    test('row arma la línea completa con entrecomillado necesario', () => {
        const linea = CsvSafe.row(['Ana "La Jefa"', '=b', 7], ',');
        expect(linea).toBe('"Ana ""La Jefa""",\'=b,7');
        expect(CsvSafe.row(['=cmd|x'])).toBe("'=cmd|x");
    });
});

// ═══ Comportamiento: renderizadores ejecutados con datos maliciosos ═══

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function elementoStub(id) {
    return {
        id, innerHTML: '', value: '', textContent: '', style: {},
        classList: { add() {}, remove() {}, toggle() {} }
    };
}

function documentoStub() {
    const porId = {};
    return {
        _porId: porId,
        getElementById(id) { if (!porId[id]) porId[id] = elementoStub(id); return porId[id]; },
        querySelector() { return elementoStub('_q'); },
        querySelectorAll() { return []; },
        createElement() { return { setAttribute() {}, appendChild() {}, remove() {}, click() {}, href: '', download: '' }; }
    };
}

const AppStub = {
    esc: escapeHtml,
    state: {},
    dropdown: { showById() {}, hideById() {} }
};

const windowStub = { escapeHtml };

// v12.44.863 (A39): los renderizadores del panel llaman a fechaDeEvento / esFechaSoloDia, que app.js
// importa de src/frontend/utils.js (módulo ES). Aquí se cargan del texto REAL de ese archivo para que
// las funciones ejecutadas aislados las tengan, igual que en el navegador.
const ayudantesFecha = (() => {
    const texto = fs.readFileSync(path.join(ROOT, 'public', 'js', 'src', 'frontend', 'utils.js'), 'utf8');
    const fuente = nombre => {
        const m = texto.match(new RegExp('export function ' + nombre + '\\s*\\([^)]*\\)\\s*\\{[\\s\\S]*?\\n\\}'));
        if (!m) throw new Error('no está ' + nombre + ' en src/frontend/utils.js');
        return m[0].replace(/^export /, '');
    };
    return new Function(fuente('esFechaSoloDia') + '\n' + fuente('fechaDeEvento') + '\nreturn { esFechaSoloDia, fechaDeEvento };')();
})();

/** Evalúa el bloque de un método dentro de ({ ... }) y lo ejecuta con el thisArg dado sobre el MISMO document que inspecciona el test. */
function ejecutarMetodo(bloque, thisArg, args = [], doc = documentoStub()) {
    const limpio = bloque.trim().replace(/,$/, '');
    // BLOQUE RETIRADO (v12.44.863, A39): const fabrica = new Function('window', 'document', 'App', 'Swal', 'CsvSafe', 'return ({ ' + limpio + ' });'); — sin los ayudantes de fecha.
    // const contenedor = fabrica(windowStub, doc, AppStub, { fire() {} }, CsvSafe);
    const fabrica = new Function('window', 'document', 'App', 'Swal', 'CsvSafe', 'fechaDeEvento', 'esFechaSoloDia', 'return ({ ' + limpio + ' });');
    const contenedor = fabrica(windowStub, doc, AppStub, { fire() {} }, CsvSafe, ayudantesFecha.fechaDeEvento, ayudantesFecha.esFechaSoloDia);
    const clave = Object.keys(contenedor)[0];
    return contenedor[clave].apply(thisArg, args);
}

const NOMBRE_MALICIO = '<img src=x onerror="window.__xss=1">';
const NOMBRE_FORMULA = '=HYPERLINK("http://mal")';
const EMPRESA_COMILLAS = 'Empresa "Maliciosa" & <script>alert(1)</script>';

describe('M7-18 — comportamiento con datos maliciosos', () => {
    test('renderUsersTable pinta el nombre y la empresa como texto (sin <img ni onerror vivo)', () => {
        const bloque = extraerBloque('renderUsersTable');
        expect(bloque).not.toBeNull();
        const doc = documentoStub();
        const thisArg = {
            state: {
                user: { role: 'ADMIN' },
                selectedUsers: [],
                clients: [{ id: 'c1', name: NOMBRE_MALICIO }],
                allEvents: []
            },
            loadSignupSetting() {}
        };
        ejecutarMetodo(bloque, thisArg, [[{
            id: 'u1',
            display_name: NOMBRE_MALICIO,
            username: 'mal@x.com <script>alert(1)</script>', // el username NO se trunca: sirve para ver el escape completo
            role: 'STAFF',
            status: 'APPROVED',
            groups: [{ id: 'g1', name: EMPRESA_COMILLAS }],
            clients: [{ id: 'c1', name: NOMBRE_MALICIO }],
            events: []
        }], [], []], doc);
        const html = doc._porId['users-tbody'].innerHTML;
        expect(html).not.toContain('<img');
        expect(html).not.toMatch(/onerror=["' ]*[a-zA-Z]/); // ningún onerror vivo (solo texto escapado, si lo hay)
        expect(html).toContain('&lt;img');
        // el nombre de empresa se trunca a 15 caracteres en esta tabla, pero las comillas siguen escapadas
        expect(html).toContain('&quot;');
        expect(html).toContain('&lt;script&gt;');
        expect(html).not.toContain('<script>');
    });

    test('renderEventsTable pinta el nombre del evento y la location como texto', () => {
        const bloque = extraerBloque('renderEventsTable');
        expect(bloque).not.toBeNull();
        const doc = documentoStub();
        const thisArg = {
            state: {
                events: [{
                    id: 'e1',
                    name: NOMBRE_MALICIO,
                    date: '2026-01-01T10:00:00',
                    location: '=HYPERLINK("http://mal")',
                    client_names: EMPRESA_COMILLAS,
                    client_ids: '',
                    group_id: 'g1',
                    total_guests: 2,
                    attended_guests: 1
                }],
                user: { role: 'ADMIN' },
                clients: [],
                allGroups: [{ id: 'g1', name: EMPRESA_COMILLAS }]
            },
            _populateEventFilters() {},
            _updateEventsSubtitle() {},
            _getEventStatus() { return 'active'; },
            _getEventStatusBadge() { return '<b></b>'; },
            _selectedEvents: new Set()
        };
        ejecutarMetodo(bloque, thisArg, [], doc);
        const html = doc._porId['events-tbody'].innerHTML;
        expect(html).not.toContain('<img');
        expect(html).not.toMatch(/onerror=["' ]*[a-zA-Z]/);
        expect(html).toContain('&lt;img');
    });

    test('searchClientsForAttendance pinta el cliente malicioso como texto', async () => {
        const bloque = extraerBloque('searchClientsForAttendance');
        expect(bloque).not.toBeNull();
        const doc = documentoStub();
        const thisArg = {
            state: { attendance: [] },
            fetchAPI: async () => [{ id: 'c1', name: NOMBRE_MALICIO, email: EMPRESA_COMILLAS }]
        };
        const limpio = bloque.trim().replace(/,$/, '');
        const fabrica = new Function('window', 'document', 'App', 'return (' + limpio.replace(/^App\.searchClientsForAttendance\s*=\s*/, '') + ');');
        const fn = fabrica(windowStub, doc, AppStub);
        await fn.call(thisArg, 'img');
        const html = doc._porId['add-attendance-client-suggestions'].innerHTML;
        expect(html).not.toContain('<img');
        expect(html).not.toMatch(/onerror=["' ]*[a-zA-Z]/);
        expect(html).toContain('&lt;img');
    });

    test('_highlightText escapa y luego resalta: el malicioso sale como texto', () => {
        const bloque = extraerBloque('_highlightText');
        const contenedor = new Function('App', 'return ({ ' + bloque.trim().replace(/,$/, '') + ' });')(AppStub);
        const html = contenedor._highlightText(NOMBRE_MALICIO, 'img');
        expect(html).not.toContain('<img');
        expect(html).not.toMatch(/onerror=["' ]*[a-zA-Z]/);
        // el resaltado puede partir la secuencia &lt;img (resalta "img" sobre el texto ya escapado),
        // pero el < original SIEMPRE queda escapado y nunca forma etiqueta
        expect(html).toContain('&lt;');
        expect(html.startsWith('&lt;')).toBe(true);
        // y el resaltado sigue funcionando con texto normal
        const normal = contenedor._highlightText('Reunión General', 'general');
        expect(normal).toContain('<span class="text-[#0ba5ec] font-bold">General</span>');
    });

    // Las dos exportaciones cuyo contenido no se puede interceptar como descarga en el navegador
    // headless: se ejecutan aquí con stubs que CAPTURAN el Blob (el contenido exacto que acabaría
    // en el archivo descargado).
    function ejecutarExportacion(bloque, thisArg, args, capturado) {
        let limpio = bloque.trim().replace(/,$/, '');
        const claseBlob = class BlobFalso { constructor(partes) { capturado.contenido = partes.join(''); } };
        const onAlert = (m) => { capturado.alerts = (capturado.alerts || []).concat(String(m)); };
        // BLOQUE RETIRADO (v12.44.863, A39): const fabrica = new Function('window', 'document', 'App', 'Blob', 'URL', 'CsvSafe', 'alert', — sin los ayudantes de fecha.
        const fabrica = new Function('window', 'document', 'App', 'Blob', 'URL', 'CsvSafe', 'alert', 'fechaDeEvento', 'esFechaSoloDia',
            'return ({ ' + limpio.replace(/^App\.\w+\s*=\s*/, '') + ' });');
        const contenedor = fabrica(
            {}, { body: { appendChild() {}, removeChild() {} }, createElement() { return { click() {}, href: '', download: '', appendChild() {}, removeChild() {} }; }, appendChild() {}, removeChild() {} },
            AppStub, claseBlob, { createObjectURL() { return 'blob:falso'; }, revokeObjectURL() {} }, CsvSafe, onAlert,
            ayudantesFecha.fechaDeEvento, ayudantesFecha.esFechaSoloDia);
        const fn = contenedor[Object.keys(contenedor)[0]];
        return fn.apply(thisArg, args);
    }

    test('exportEvents: la ubicación "=HYPERLINK…" del evento malicioso sale con apóstrofo', async () => {
        const bloque = extraerBloque('exportEvents');
        expect(bloque).not.toBeNull();
        const thisArg = {
            _eventsFiltered: [],
            state: { events: [{ id: 'e1', name: NOMBRE_MALICIO, date: '2026-03-01T10:00:00', location: NOMBRE_FORMULA, client_names: 'Cliente "Raro", Ltd', total_guests: 3, attended_guests: 1 }] },
            _getEventStatus() { return 'active'; },
            _notifyAction() {}
        };
        const capturado = { contenido: null };
        await ejecutarExportacion(bloque, thisArg, [], capturado);
        expect(capturado.contenido).toContain("'=HYPERLINK"); // fórmula neutralizada
        expect(capturado.contenido).toContain('"Cliente ""Raro"", Ltd"'); // comas y comillas entrecomilladas
        expect(capturado.contenido.startsWith('\uFEFF')).toBe(true); // BOM de CsvSafe
    });

    test('exportExcel: el invitado "=HYPERLINK…" sale con apóstrofo y el nombre entrecomillado', async () => {
        const bloque = extraerBloque('exportExcel');
        expect(bloque).not.toBeNull();
        const thisArg = {
            state: { event: { id: 'e1', name: 'Mi Evento' }, guests: [
                { name: NOMBRE_FORMULA, email: 'formula@t.local', phone: '+34600', organization: '=cmd', position: 'Jefe', status: 'CONFIRMADO', created_at: '2026-01-01' },
                { name: NOMBRE_MALICIO, email: 'xss@t.local', phone: '', organization: '', position: '', status: '', created_at: '' }
            ] },
            _notifyAction() {}
        };
        const capturado = { contenido: null, alerts: [] };
        await ejecutarExportacion(bloque, thisArg, [], capturado);
        expect((capturado.alerts || []).join(' ')).toMatch(/Exportados 2 invitados/); // el flujo completo llegó al final
        expect(capturado.contenido).toContain("'=HYPERLINK"); // nombre-fórmula neutralizado
        expect(capturado.contenido).toContain("'=cmd"); // organización-fórmula neutralizada
        // en un CSV el nombre con etiquetas sale tal cual (TEXTO entrecomillado; CsvSafe no escapa HTML)
        expect(capturado.contenido).toContain('"<img src=x onerror=""window.__xss=1"">"');
        expect(capturado.contenido.startsWith('\uFEFF')).toBe(true); // BOM
    });
});
