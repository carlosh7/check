/**
 * @jest-environment jsdom
 */
// v12.44.859 (auditoría 2026-12-28, F4-06a): un gesto del usuario = UNA ejecución de la acción.
// Antes cualquier data-act se disparaba para click+submit+input+change+focus+blur y un solo gesto
// del usuario (marcar una casilla, elegir un desplegable) llegaba como varios eventos nativos
// → la acción se ejecutaba 2-3 veces por clic. Estas pruebas despachan los eventos nativos que
// emite un navegador real en cada gesto y fijan el número de ejecuciones esperado.
// Estilo CommonJS (require) como form.test.js/dropdown.test.js: la config de eslint solo declara
// ESM en tres tests concretos. window.Event/window.MouseEvent: Event no es global de la config.
const path = require('path');

// El módulo se auto-inicializa al cargarse (registra los listeners en document una sola vez);
// NO volver a llamar initDelegatedEvents() aquí o los gestos contarían doble.
const mod = require(path.resolve(__dirname, '../public/js/modules/core/DelegatedEvents.js'));

describe('DelegatedEvents — disparo único por gesto (v12.44.859)', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        window.App = {
            acc: jest.fn(),
            padre: jest.fn(),
            hijo: jest.fn(),
            soloAlSalir: jest.fn(),
        };
    });

    const montar = (html) => {
        document.body.innerHTML = html;
        return document.body.firstElementChild;
    };

    test('el módulo exporta initDelegatedEvents y quedó registrado en document', () => {
        expect(typeof mod.initDelegatedEvents).toBe('function');
    });

    test('casilla: un clic (click+input+change nativos) ejecuta la acción 1 vez', () => {
        montar('<input type="checkbox" id="cb" data-act="call" data-call="acc" data-a1="g1" data-a2="@this.checked">');
        const cb = document.getElementById('cb');
        // UN clic del usuario: el navegador emite click y, al activar la casilla, input y change
        // (el método .click() del DOM reproduce esa misma cascada: en rojo disparaba 3 veces)
        cb.click();
        expect(window.App.acc).toHaveBeenCalledTimes(1);
        expect(window.App.acc).toHaveBeenCalledWith('g1', true); // @this.checked ya está actualizado
    });

    test('select: elegir ejecuta 1 vez al cambiar y 0 al abrir', () => {
        montar('<select id="sel" data-act="call" data-call="acc"><option value="a">A</option><option value="b">B</option></select>');
        const sel = document.getElementById('sel');
        sel.click(); // abrir el desplegable NO ejecuta nada
        sel.value = 'b';
        sel.dispatchEvent(new window.Event('input', { bubbles: true })); // el navegador también emite input
        sel.dispatchEvent(new window.Event('change', { bubbles: true }));
        expect(window.App.acc).toHaveBeenCalledTimes(1);
    });

    test('input de texto: 1 ejecución por carácter, 0 al enfocar y 0 al salir del campo', () => {
        montar('<input type="text" id="txt" data-act="call" data-call="acc">');
        const txt = document.getElementById('txt');
        txt.dispatchEvent(new window.Event('focus')); // focus no burbujea (como en el navegador)
        txt.value = 'ab';
        txt.dispatchEvent(new window.Event('input', { bubbles: true })); // tecla 1
        txt.dispatchEvent(new window.Event('input', { bubbles: true })); // tecla 2
        txt.dispatchEvent(new window.Event('change', { bubbles: true })); // al salir del campo no repite
        expect(window.App.acc).toHaveBeenCalledTimes(2);
    });

    test('botón: el clic ejecuta la acción 1 vez', () => {
        montar('<button id="btn" data-act="call" data-call="acc">x</button>');
        document.getElementById('btn').click();
        expect(window.App.acc).toHaveBeenCalledTimes(1);
    });

    test('th ordenable: el clic ejecuta la acción 1 vez (el resto de elementos → click)', () => {
        montar('<table><thead><tr><th id="th" data-act="call" data-call="acc">Nombre</th></tr></thead></table>');
        document.getElementById('th').click();
        expect(window.App.acc).toHaveBeenCalledTimes(1);
    });

    test('formulario con data-act="block": no se envía y sus controles siguen operativos', () => {
        montar('<form id="f" data-act="block"><input type="checkbox" id="cbf"></form>');
        const f = document.getElementById('f');
        const ev = new window.Event('submit', { bubbles: true, cancelable: true });
        f.dispatchEvent(ev);
        expect(ev.defaultPrevented).toBe(true); // el envío sigue cancelándose
        const clic = new window.MouseEvent('click', { bubbles: true, cancelable: true });
        document.getElementById('cbf').dispatchEvent(clic);
        expect(clic.defaultPrevented).toBe(false); // v12.44.857: los controles pasan
        expect(window.App.acc).not.toHaveBeenCalled();
    });

    test('hijo con data-act dentro de contenedor con data-act: ejecuta el hijo 1 vez y el contenedor 0', () => {
        montar('<div id="cont" data-act="call" data-call="padre"><button id="hijo" data-act="call" data-call="hijo">x</button></div>');
        document.getElementById('hijo').click();
        expect(window.App.hijo).toHaveBeenCalledTimes(1);
        expect(window.App.padre).not.toHaveBeenCalled(); // el manejo para en el primer ancestro con data-act
        // y el gesto directo sobre el contenedor sí lo ejecuta una vez
        document.getElementById('cont').click();
        expect(window.App.padre).toHaveBeenCalledTimes(1);
    });

    test('modificador data-act="call:onchange": solo change dispara, input no', () => {
        montar('<input type="text" id="t2" data-act="call:onchange" data-call="soloAlSalir">');
        const t2 = document.getElementById('t2');
        t2.dispatchEvent(new window.Event('input', { bubbles: true }));
        expect(window.App.soloAlSalir).not.toHaveBeenCalled();
        t2.dispatchEvent(new window.Event('change', { bubbles: true }));
        expect(window.App.soloAlSalir).toHaveBeenCalledTimes(1);
    });
});
